// Loads everything the Club & Run plan view, lot checks and new-order inbox need, in one place.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { countOf, lotMachine, machineFor, PP_COUNTS, PP_RULESET, ppExtra, ppMergeHints } from "./polypark.ts";
import { dayOf, expectedDates, isStock, lotViews, profileOf, type Eta, type LineIn, type PlanIn, type Profile } from "./insight.ts";
import { PP_HT_LOTS, type SheetLots } from "../dhulagori/lot-sheet.ts";
import { orderParts, splitOrders } from "../dhulagori/order-parts.ts";

/** Today in plant time (IST). */
export const plantToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The plant whose database this is follows the Poly Park rules: its rulebook holds that ruleset. */
export const isPolyPark = (db: Pick<PrismaClient, "setting">) => db.setting.findUnique({ where: { key: PP_RULESET }, select: { key: true } }).then(Boolean);

export async function loadClub(db: PrismaClient, now = new Date()) {
  const today = plantToday(now);
  const [allOrders, lots, lines, issue, polyPark] = await Promise.all([
    db.kgpOrder.findMany(),
    db.kgpLot.findMany({ orderBy: { runOrder: "asc" } }),
    db.kgpOrderLine.findMany({ select: { prodOrder: true, fgType: true, stage: true, sfgItem: true, netQty: true, doneQty: true, balance: true, sfgBom: true } }),
    db.cardIssue.findFirst({ orderBy: [{ issueDate: "desc" }, { rev: "desc" }], select: { id: true, version: true, d0: true, s8PulledAt: true, loadedAt: true } }),
    isPolyPark(db),
  ]);
  const boms = [...new Set(lines.filter((l) => l.stage === "ARMOURING" && l.sfgBom).map((l) => l.sfgBom!))];
  const [armourRows, planRows, drumRows] = await Promise.all([
    db.bomLine.findMany({ where: { sfgBom: { in: boms }, OR: [{ material: { contains: "STRIP", mode: "insensitive" } }, { material: { contains: "WIRE", mode: "insensitive" } }] }, select: { sfgBom: true, material: true } }),
    issue ? db.cardPlan.findMany({ where: { issueId: issue.id }, orderBy: { rowNo: "asc" } }) : Promise.resolve([]),
    issue ? db.cardDrumNeed.findMany({ where: { issueId: issue.id }, select: { prodOrder: true, drumSize: true, drumsNeeded: true, fromStock: true, toAssemble: true, late: true } }) : Promise.resolve([]),
  ]);
  // A wire-rod line is not armour: keep strip and armour-wire materials only. Poly Park (MD 12-Dec-26, B7): "Aluminium Wire
  // Rod" in the armouring BOM is aluminium wire armour (no size in the BOM), taken when the BOM names no other armour.
  const alRod = (m: string) => polyPark && /ALUMIN/i.test(m) && /ROD/i.test(m);
  const armourOf = new Map([...armourRows.filter((r) => alRod(r.material)), ...armourRows.filter((r) => !/ROD/i.test(r.material))].map((r) => [r.sfgBom, r.material]));
  const plan: PlanIn[] = planRows.map((r) => ({ ...r, day: r.day.toISOString().slice(0, 10) }));
  let orders = allOrders;
  let profiles = new Map<string, Profile>(orders.map((o) => [o.prodOrder, profileOf(o.prodOrder, lines as LineIn[], armourOf, o.finishBalKm ?? 0)]));
  // Poly Park, B9 (MD 15-Dec-26): an order the lot sheet splits over lots is shown part by part, each in its own lot.
  if (polyPark) {
    const sheet = (await db.setting.findUnique({ where: { key: PP_HT_LOTS }, select: { value: true } }))?.value as SheetLots | undefined;
    const split = splitOrders(orders, profiles, orderParts(sheet?.orders ?? []));
    orders = split.orders;
    profiles = split.profiles;
  }
  const counts = polyPark ? await ppCounts(db) : {};
  if (polyPark)
    for (const o of orders) {
      const p = profiles.get(o.prodOrder)!;
      p.insulation ??= o.insulation; // an HT core line does not name its insulation; the finished cable does
      // General / IS from the conductor name in SFG (MD 15-Dec-26); a part of a split order reads its order's lines.
      const base = o.prodOrder.replace(/\s*\(part \d+\)$/i, "");
      const cond = lines.filter((l) => l.prodOrder === base && l.stage === "CONDUCTOR").sort((a, b) => b.netQty - a.netQty)[0];
      const fg = lines.find((l) => l.prodOrder === base && l.fgType)?.fgType ?? null;
      p.pp = ppExtra(o.mcNo, p, countOf(counts, o.cable), cond?.sfgItem ?? null, { fg, cable: o.cable });
    }
  const etas: Map<string, Eta> = expectedDates(orders, lots, profiles, plan, today);
  const views = lotViews(lots, orders, profiles, etas, plan, today);
  // Rule 8 (MD 15-Dec-26): lots that every rule allows to run as one are shown with the lot they can merge with.
  if (polyPark) {
    const hints = ppMergeHints(views.filter((v) => v.state !== "DONE").map((v) => ({ lotNo: v.lotNo, members: orders.filter((o) => o.lotNo === v.lotNo).map((o) => profiles.get(o.prodOrder)!).filter(Boolean) })));
    for (const v of views) {
      const h = hints.get(v.lotNo);
      if (h) v.reason = [v.reason, `Can merge with ${h.join(", ")} – all rules pass, MD to decide`].filter(Boolean).join(" · ");
    }
  }
  return { polyPark, today, orders, lots, lines: lines as LineIn[], plan, drums: drumRows, issue, profiles, etas, views };
}

export type ClubData = Awaited<ReturnType<typeof loadClub>>;

/** Wire / strip count per armoured cable item (the cable's name), as the MD filled them. */
export const ppCounts = async (db: Pick<PrismaClient, "setting">) => ((await db.setting.findUnique({ where: { key: PP_COUNTS } }))?.value ?? {}) as Record<string, number>;

/**
 * Poly Park, when a lot comes up for approval (PCR-I-01, I-02): every item's wire / strip count is asked first; with
 * the counts filled, the lot's armouring machine is decided.
 */
export async function ppLotMachine(db: PrismaClient, lotNo: string): Promise<{ machine: string | null } | { error: string }> {
  const [d, counts] = await Promise.all([loadClub(db), ppCounts(db)]);
  // Covered conductor, AB and unarmoured LT have no armouring: no count and no armouring machine (PCR-L-03, L-04).
  const mine = d.orders.filter((o) => o.lotNo === lotNo && !isStock(o) && d.profiles.get(o.prodOrder)?.armoured !== false);
  if (!mine.length) return { machine: null };
  const ask = [...new Set(mine.filter((o) => !countOf(counts, o.cable)).map((o) => o.cable ?? o.prodOrder))];
  if (ask.length) return { error: `How many wires or strips? Fill the count on the Strip-Wire Count tab for: ${ask.join("; ")}.` };
  const machines = mine.map((o) => {
    const a = d.profiles.get(o.prodOrder)?.pp?.armour;
    return { o, machine: a ? machineFor(a, countOf(counts, o.cable)!) : null };
  });
  const none = machines.filter((m) => !m.machine);
  if (none.length) return { error: `No armouring machine takes: ${none.map((m) => `${m.o.cable} (${m.o.armour ?? "armour not in the ERP BOM"}, count ${countOf(counts, m.o.cable)})`).join("; ")}.` };
  const machine = lotMachine(machines.map((m) => m.machine!));
  // B1 (MD 12-Dec-26): lots are made on armour size and armouring machine only – one machine per lot.
  if (!machine) return { error: `One lot, one armouring machine (B1): ${machines.map((m) => `${m.o.cable} → ${m.machine}`).join("; ")}.` };
  return { machine };
}

/** The latest snapshot of expected FG dates before today, so the page can show how far each date moved (plan 3.7). */
export async function prevEtas(db: PrismaClient, today: string) {
  const prevDay = await db.clubEta.findFirst({ where: { day: { lt: new Date(today) } }, orderBy: { day: "desc" }, select: { day: true } });
  const prev = prevDay ? await db.clubEta.findMany({ where: { day: prevDay.day } }) : [];
  return new Map(prev.map((p) => [p.prodOrder, dayOf(p.fgReady)]));
}

/** Stores today's expected FG dates once a day; later calls the same day change nothing. */
export async function storeEtas(db: PrismaClient, today: string, etas: Map<string, Eta>) {
  if (!etas.size || (await db.clubEta.count({ where: { day: new Date(today) } }))) return;
  await db.clubEta.createMany({
    data: [...etas.values()].map((e) => ({ day: new Date(today), prodOrder: e.prodOrder, fgReady: e.fgReady ? new Date(e.fgReady) : null, estimated: e.estimated })),
    skipDuplicates: true,
  });
}
