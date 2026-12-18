// Poly Park (Dhulagori) Club & Run orders from SFG, by the Poly Park rules (codes PCR-…): which orders come in, their
// stage balances, and the ERP BOM their armour size is read from. Nothing is taken from Jayanta's sheet (PCR-B-02..06).
// Lots, run order, approval and Supply from are the MD's and are never touched.
import { doneOf, stageOf, type Clone } from "../cards/clone.ts";
import { BAL_FIELDS, CLUB_UNAPPROVED, parseFgItem, pendingFrom, STAGE_FIELD, type Bal } from "../club/club.ts";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { PP_HT_LOTS, storePpLotTotals, type SheetLots } from "./lot-sheet.ts";

/** Poly Park production orders: the series alone decides the plant. */
export const PP_SERIES = "P126Y";
/** L4 series MC numbers are never considered in planning (PCR-D-08). */
const L4_MC = /^L426Y/i;
/** Railway signalling and quad cable are deferred (PCR-G-04). */
const DEFERRED = /RAILWAY|QUAD/i;
/** Less than this share of a line left, with the rest made, is leftover and not balance production (PCR-J-02). */
const LEFTOVER = 0.01;

const text = (v: unknown) => String(v ?? "").trim();
const num = (v: unknown) => (Number.isFinite(Number(v)) && text(v) !== "" ? Number(v) : 0);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export type Left = { l4: number; deferred: number; unarmoured: number; done: number };

/** Orders, lines and armouring BOMs of the armoured Poly Park cable still to make, and how many orders each rule left out. */
export function polyParkTables(c: Clone) {
  const inputs = new Map(c.inputs.map((x) => [text(x.line_id), x]));
  const byOrder = Map.groupBy(c.feed.filter((r) => text(r.PORD_NO).startsWith(PP_SERIES)), (r) => text(r.PORD_NO));
  const left: Left = { l4: 0, deferred: 0, unarmoured: 0, done: 0 };
  const orders = [];
  const lines = [];
  for (const [prodOrder, rows] of byOrder) {
    const r = rows[0];
    if (rows.some((x) => L4_MC.test(text(x.MC_NO)))) { left.l4++; continue; }
    if (DEFERRED.test(text(r.FG_LEVEL_4_NAME))) { left.deferred++; continue; }
    const ls = [...new Map(rows.map((x) => {
      const netQty = num(x.SFG_NET_ORD_QTY);
      const doneQty = doneOf(x, c, inputs);
      const bal = netQty - doneQty;
      const l = {
        prodOrder, fgType: text(x.FG_LEVEL_4_NAME) || null, stage: stageOf(text(x.SFG_LEVEL_3_NAME), text(x.SFG_LEVEL_4_NAME)), sfgCode: text(x.SFG_CODE), sfgItem: text(x.SFG_NAME),
        netQty, doneQty, balance: doneQty > 0 && bal < LEFTOVER * netQty ? 0 : bal, scope: "Poly Park",
        sfgBom: text(x.SFG_BOM) || null, fgItemCode: text(x.FGITEMCODE) || null, contractNo: text(x.CONTRACT_VRNO) || null, sfgLevel4: text(x.SFG_LEVEL_4_NAME) || null,
      };
      return [`${l.stage}|${l.sfgCode}`, l] as const; // the feed repeats a few lines: one per key
    })).values()];
    // PCR-G-02 replaced (MD 16-Dec-26): unarmoured items (covered conductor, AB cable, LT unarmoured) now get lots on
    // their own rules (PCR-L-03, L-04); they are counted, not left out.
    if (!ls.some((l) => l.stage === "ARMOURING")) left.unarmoured++;
    if (!ls.some((l) => l.balance > 0.05)) { left.done++; continue; }
    const bal = Object.fromEntries(BAL_FIELDS.map((f) => [f, 0])) as Bal;
    for (const l of ls) {
      const f = STAGE_FIELD[l.stage as keyof typeof STAGE_FIELD];
      if (f && l.balance > 0) bal[f] = r3(bal[f] + l.balance);
    }
    const d = /^\d{4}-\d{2}-\d{2}/.exec(text(r.PORD_DATE));
    const cable = text(r.FG_ITEM_NAME) || null;
    const arm = ls.find((l) => l.stage === "ARMOURING" && l.sfgBom);
    orders.push({
      prodOrder, mcNo: text(r.MC_NO) || null, party: text(r.ACC_NAME) || null, cable, orderDate: d ? new Date(`${d[0]}T00:00:00Z`) : null,
      approved: text(r.APPROVE_STATUS) === "APPROVED", armourBom: arm?.sfgBom ?? null, ...parseFgItem(cable), bal,
    });
    lines.push(...ls);
  }
  const boms = new Set(lines.filter((l) => l.stage === "ARMOURING" && l.sfgBom).map((l) => l.sfgBom!));
  const bom = [...new Map(c.bom.filter((b) => boms.has(text(b.BOM_ID))).map((b) => {
    const l = { sfgBom: text(b.BOM_ID), lineNo: num(b.SLNO), materialCode: text(b.BOM_ITEM_CODE), material: text(b.RM_NAME), kgPerKm: num(b.QTYUNIT) };
    return [`${l.sfgBom}|${l.lineNo}`, l] as const;
  })).values()];
  return { orders, lines, bom, left };
}

/** The armour material of a BOM as the Club & Run loader reads it: a strip or armour-wire line, never a wire rod. */
/** B7 (MD 12-Dec-26): "Aluminium Wire Rod" is aluminium wire armour, taken when the BOM names no other strip or wire. */
const armourOf = (bom: { sfgBom: string; material: string }[]) => {
  const rod = (m: string) => /ROD/i.test(m);
  const arm = bom.filter((b) => /STRIP|WIRE/i.test(b.material));
  return new Map([...arm.filter((b) => rod(b.material) && /ALUMIN/i.test(b.material)), ...arm.filter((b) => !rod(b.material))].map((b) => [b.sfgBom, b.material]));
};

/** Stores the pull in the plant's own tables. `db` must be the Dhulagori client (dbFor("dhulagori")). */
export async function syncPolyParkClub(db: PrismaClient, c: Clone, now = new Date()) {
  const t = polyParkTables(c);
  const armour = armourOf(t.bom);
  return db.$transaction(
    async (tx) => {
      // Orders the MD removed are not brought back.
      const removed = new Set((await tx.clubChange.findMany({ where: { tbl: "order", field: "removed" }, select: { key: true } })).map((x) => x.key));
      const have = await tx.kgpOrder.findMany({ select: { prodOrder: true, pendingFrom: true } });
      const known = new Set(have.map((o) => o.prodOrder));
      const row = (o: (typeof t.orders)[number]) => ({ mcNo: o.mcNo, party: o.party, cable: o.cable, orderDate: o.orderDate, approved: o.approved ? "Yes" : "No", armour: (o.armourBom && armour.get(o.armourBom)) || null, ...o.bal, pendingFrom: pendingFrom(o.bal) });
      // An order goes into a lot only after ERP approval (PCR-D-07): until then it is listed apart, not added.
      const added = t.orders.filter((o) => o.approved && !known.has(o.prodOrder) && !removed.has(o.prodOrder));
      const unapproved = t.orders.filter((o) => !o.approved && !known.has(o.prodOrder)).map((o) => ({ prodOrder: o.prodOrder, party: o.party, cable: o.cable, orderDate: o.orderDate?.toISOString().slice(0, 10) ?? null }));
      await tx.setting.upsert({ where: { key: CLUB_UNAPPROVED }, create: { key: CLUB_UNAPPROVED, value: unapproved, updatedBy: "sync" }, update: { value: unapproved, updatedBy: "sync" } });
      if (added.length) {
        await tx.kgpOrder.createMany({ data: added.map((o) => ({ prodOrder: o.prodOrder, sizeSqmm: o.sizeSqmm, cores: o.cores, insulation: o.insulation, addedAt: now, ...row(o) })) });
        await tx.clubChange.createMany({ data: added.map((o) => ({ by: "sync", tbl: "order", key: o.prodOrder, field: "added", newValue: `${o.party ?? ""} · ${o.cable ?? ""}` })) });
      }
      const fresh = new Map(t.orders.map((o) => [o.prodOrder, o]));
      const zero = Object.fromEntries(BAL_FIELDS.map((f) => [f, 0]));
      for (const o of have) {
        const f = fresh.get(o.prodOrder);
        // An order SFG no longer lists as open has nothing left.
        const data = f ? row(f) : { ...zero, pendingFrom: "Done" };
        await tx.kgpOrder.update({ where: { prodOrder: o.prodOrder }, data });
        if (data.pendingFrom === "Done" && o.pendingFrom !== "Done") await tx.clubChange.create({ data: { by: "sync", tbl: "order", key: o.prodOrder, field: "finished", oldValue: o.pendingFrom, newValue: "Done" } });
      }
      const mine = new Set([...known, ...added.map((o) => o.prodOrder)]);
      await tx.kgpOrderLine.deleteMany();
      await tx.kgpOrderLine.createMany({ data: t.lines.filter((l) => mine.has(l.prodOrder)).map((l) => ({ ...l, pulledAt: now })) });
      await tx.bomLine.deleteMany();
      await tx.bomLine.createMany({ data: t.bom });
      // B9: an order split over lots on the lot sheet is counted part by part in its lots.
      const sheet = (await tx.setting.findUnique({ where: { key: PP_HT_LOTS }, select: { value: true } }))?.value as SheetLots | undefined;
      await storePpLotTotals(tx, sheet?.orders ?? []);
      return { pulledAt: c.pulledAt, orders: mine.size, added: added.length, unapproved: unapproved.length, leftOut: t.left };
    },
    { timeout: 300_000, maxWait: 20_000 },
  );
}
