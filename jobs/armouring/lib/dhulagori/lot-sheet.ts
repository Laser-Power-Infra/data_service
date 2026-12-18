// A5 (MD rules 12-Dec-26): the Poly Park lots come from the Club & Run working sheet, tabs "Lots (Armour-wise)" and
// "Lot Orders (Armour-wise)", PL-01 … PL-11. Read only – never written to. Only the MD approves a lot (column K); the
// app never ticks it. The sheet is read by `npm run sync:polypark` and stored; the HT plan reads what was stored.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { HT_RULES } from "./ht-rules.ts";
import type { PlanLot, PlanMeta } from "./ht-plan.ts";
import { lotTotals } from "../club/club.ts";
import { orderParts, splitOrders } from "./order-parts.ts";

/** Settings key of the lots last read from the A5 sheet. */
export const PP_HT_LOTS = "pp_ht_lots";
export type SheetLots = { readAt: string | null; lots: PlanLot[]; orders: PlanMeta[]; skipped: string[]; lastError: string | null; lastTry: string };

const S = HT_RULES.lotSheet;
const cell = (v: unknown) => String(v ?? "").trim();
const LOT = /^PL-?\s*(\d+)$/i;
/** "P126Y-01037 (part 2)": a part of an order split over lots (B9). */
const PART = /\s*\(part\s*(\d+)\)\s*$/i;
/** The km column of the "Lot Orders" tab: a part's share of the order (B9). */
const KM_HEAD = /armouring balance/i;
/** Column K, counted from A. */
const APPROVED_COL = S.approvedColumn.toUpperCase().charCodeAt(0) - 65;
const ticked = (v: unknown) => v === true || /^(TRUE|YES|Y|APPROVED|✓|✔|☑)$/i.test(cell(v));
const lotOf = (row: unknown[]) => {
  for (const v of row) {
    const m = LOT.exec(cell(v));
    if (m) return { lotNo: `PL-${m[1].padStart(2, "0")}`, n: Number(m[1]) };
  }
  return null;
};

/**
 * The lots and their orders from the two tabs, by cell value, not by header: a lot row has a PL-nn cell, approval is
 * column K (A5); an order row has a PL-nn cell and a production order of the series. Lot order = PL number; order in a
 * lot = row order on the tab.
 */
export function parseLotSheet(lotRows: unknown[][], orderRows: unknown[][], series: string) {
  const lots = new Map<string, PlanLot>();
  for (const r of lotRows) {
    const l = lotOf(r);
    if (l && !lots.has(l.lotNo)) lots.set(l.lotNo, { lotNo: l.lotNo, runOrder: l.n, approvedByMd: ticked(r[APPROVED_COL]) });
  }
  const order = new RegExp(`^${series}-\\d+$`, "i");
  const orders: PlanMeta[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const inLot = new Map<string, number>();
  const head = orderRows.find((r) => r.some((v) => KM_HEAD.test(cell(v))));
  const kmCol = head ? head.findIndex((v) => KM_HEAD.test(cell(v))) : -1;
  orderRows.forEach((r, i) => {
    const l = lotOf(r);
    if (!l) return;
    const raw = r.map(cell).find((v) => order.test(v.replace(PART, "")));
    if (!raw) return void skipped.push(`Row ${i + 1}: ${l.lotNo} without a ${series} production order`);
    const po = raw.replace(PART, "").toUpperCase();
    const part = PART.exec(raw);
    // B9 (MD): a large order split over lots ("P126Y-01037 (part 2)") is planned part by part, each part in its own lot
    // with its share (km column of the tab). An order written twice without "(part n)" is taken once.
    const key = part ? `${po}|${part[1]}` : po;
    if (seen.has(key) || (!part && seen.has(`${po}|*`))) return void skipped.push(`Row ${i + 1}: ${po} is in a lot already`);
    seen.add(key);
    seen.add(`${po}|*`);
    const n = (inLot.get(l.lotNo) ?? 0) + 1;
    inLot.set(l.lotNo, n);
    const km = kmCol >= 0 ? Number(cell(r[kmCol])) : NaN;
    orders.push(part ? { prodOrder: po, lotNo: l.lotNo, runOrderInLot: n, part: Number(part[1]), partKm: Number.isFinite(km) ? km : null } : { prodOrder: po, lotNo: l.lotNo, runOrderInLot: n });
    if (!lots.has(l.lotNo)) skipped.push(`Row ${i + 1}: ${l.lotNo} is not on the "${S.lotsTab}" tab`);
  });
  return { lots: [...lots.values()].sort((a, b) => a.runOrder - b.runOrder), orders, skipped };
}

/** Reads the sheet and stores it; on a failed read the lots read last stay, with the error. */
export async function syncLotSheet(db: Pick<PrismaClient, "setting">, series: string, now = new Date()) {
  const prev = (await db.setting.findUnique({ where: { key: PP_HT_LOTS } }))?.value as SheetLots | undefined;
  let value: SheetLots;
  try {
    const [lotRows, orderRows] = await batchGet(S.id, [`'${S.lotsTab}'!A1:Z500`, `'${S.ordersTab}'!A1:Z3000`]);
    value = { readAt: now.toISOString(), ...parseLotSheet(lotRows, orderRows, series), lastError: null, lastTry: now.toISOString() };
  } catch (e) {
    value = { readAt: prev?.readAt ?? null, lots: prev?.lots ?? [], orders: prev?.orders ?? [], skipped: prev?.skipped ?? [], lastError: (e as Error).message.slice(0, 300), lastTry: now.toISOString() };
  }
  const json = JSON.parse(JSON.stringify(value));
  await db.setting.upsert({
    where: { key: PP_HT_LOTS },
    create: { key: PP_HT_LOTS, value: json, description: `Poly Park lots read from the Club & Run working sheet (A5, read only): ${S.title}`, updatedBy: "sync" },
    update: { value: json, updatedBy: "sync" },
  });
  return { lots: value.lots.length, approved: value.lots.filter((l) => l.approvedByMd).length, orders: value.orders.length, skipped: value.skipped.length, error: value.lastError };
}

type ClubDb = Pick<PrismaClient, "kgpLot" | "kgpOrder" | "clubChange" | "$transaction">;

/**
 * The sheet's lots into the plant's Club & Run tables (kgp_lots, kgp_orders.lotNo), so /dhulagori/club-run shows the
 * same lots as the HT plan, in the Kharagpur layout. Approval is the MD's tick in column K, copied as is. Only orders
 * already in the app (ERP-approved, from the SFG sync) are placed; app lots not on the sheet are left alone. Every
 * change is logged in club_changes.
 */
/**
 * B9 (MD, 15-Dec-26): the calculated lot columns (orders, balance to finish, conductor and insulation pending) with every
 * order the sheet splits over lots counted part by part, each part in its own lot with its share. Poly Park only.
 */
export async function storePpLotTotals(db: Pick<PrismaClient, "kgpLot" | "kgpOrder">, sheetOrders: PlanMeta[]) {
  const [orders, lots] = await Promise.all([db.kgpOrder.findMany(), db.kgpLot.findMany()]);
  const split = splitOrders(orders, new Map(), orderParts(sheetOrders));
  for (const u of lotTotals(lots, split.orders)) await db.kgpLot.update({ where: { lotNo: u.lotNo }, data: u.data });
}

export async function mirrorSheetLots(db: ClubDb, sheet: Pick<SheetLots, "lots" | "orders">, by = "sheet import") {
  const allOrders = sheet.orders;
  const [lots, orders] = await Promise.all([db.kgpLot.findMany(), db.kgpOrder.findMany({ select: { prodOrder: true, lotNo: true, runOrderInLot: true } })]);
  // The app's Club & Run tables hold one lot per order: a split order (B9) is placed with its first part there; the HT
  // plan and the cards plan every part in its own lot.
  const firstPart = new Set<string>();
  sheet = { ...sheet, orders: sheet.orders.filter((o) => !firstPart.has(o.prodOrder) && !!firstPart.add(o.prodOrder)) };
  const lotNow = new Map(lots.map((l) => [l.lotNo, l]));
  const orderNow = new Map(orders.map((o) => [o.prodOrder, o]));
  const count = Map.groupBy(sheet.orders.filter((o) => orderNow.has(o.prodOrder)), (o) => o.lotNo);
  const log: { by: string; tbl: string; key: string; field: string; oldValue: string | null; newValue: string | null }[] = [];
  const missing = sheet.orders.filter((o) => !orderNow.has(o.prodOrder)).map((o) => o.prodOrder);
  await db.$transaction(async (tx) => {
    for (const l of sheet.lots) {
      const was = lotNow.get(l.lotNo);
      const status = l.approvedByMd ? "Approved" : "Proposed";
      const data = { runOrder: l.runOrder, approvedByMd: l.approvedByMd, status, orders: count.get(l.lotNo)?.length ?? 0 };
      if (!was) {
        await tx.kgpLot.create({ data: { lotNo: l.lotNo, ...data, remarks: `From the Club & Run working sheet (${S.title})` } });
        log.push({ by, tbl: "lot", key: l.lotNo, field: "created", oldValue: null, newValue: status });
      } else if (was.runOrder !== data.runOrder || was.approvedByMd !== data.approvedByMd || was.orders !== data.orders) {
        await tx.kgpLot.update({ where: { lotNo: l.lotNo }, data });
        if (was.approvedByMd !== l.approvedByMd) log.push({ by, tbl: "lot", key: l.lotNo, field: "approvedByMd", oldValue: String(was.approvedByMd), newValue: String(l.approvedByMd) });
      }
    }
    for (const o of sheet.orders) {
      const was = orderNow.get(o.prodOrder);
      if (!was || (was.lotNo === o.lotNo && was.runOrderInLot === o.runOrderInLot)) continue;
      await tx.kgpOrder.update({ where: { prodOrder: o.prodOrder }, data: { lotNo: o.lotNo, runOrderInLot: o.runOrderInLot } });
      if (was.lotNo !== o.lotNo) log.push({ by, tbl: "order", key: o.prodOrder, field: "lotNo", oldValue: was.lotNo, newValue: o.lotNo });
    }
    // Rule 8 (MD 15-Dec-26): lots merged or renumbered on the sheet leave no gap here – an app lot no longer on the sheet
    // and holding no order is removed (logged).
    const onSheet = new Set(sheet.lots.map((l) => l.lotNo));
    const held = new Set((await tx.kgpOrder.findMany({ where: { lotNo: { not: null } }, select: { lotNo: true } })).map((o) => o.lotNo));
    const gone = lots.filter((l) => /^PL-\d+$/.test(l.lotNo) && !onSheet.has(l.lotNo) && !held.has(l.lotNo)).map((l) => l.lotNo);
    if (gone.length) {
      await tx.kgpLot.deleteMany({ where: { lotNo: { in: gone } } });
      log.push(...gone.map((key) => ({ by, tbl: "lot", key, field: "removed", oldValue: "lot", newValue: "not on the lot sheet any more (merged or renumbered)" })));
    }
    if (log.length) await tx.clubChange.createMany({ data: log });
    await storePpLotTotals(tx, allOrders);
    // 49 lots and 100+ orders (16-Dec-26) take longer than the default 5 s: one write per changed row.
  }, { timeout: 120_000, maxWait: 20_000 });
  return { lots: sheet.lots.length, placed: sheet.orders.length - missing.length, changes: log.length, notInApp: missing };
}
