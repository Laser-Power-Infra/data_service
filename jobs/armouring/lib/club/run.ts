// Run Club & Run (user, 12-Dec-26): the app makes the lots itself from the plant's rules and the latest SFG data, and
// proposes them; the MD approves each lot (approveLot), and only approved lots go to the plan and the cards.
// The rules are the lot checks: CR-E for Kharagpur, the Poly Park rules for a plant on them (lotChecks picks).
// Lots already made (the sheet's one-time sync, the MD's own) are never touched: only orders in no lot are lotted.
// A new run replaces the proposals the MD has not approved yet, so they always follow the latest SFG data.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { failed, isStock, lotChecks, type Check, type LotIn, type OrderIn, type Profile } from "./insight.ts";
import { loadClub, plantToday } from "./load.ts";

/** Status of a lot the run proposed and the MD has not approved yet. */
export const PROPOSED = "Proposed";

export type Proposal = { orders: string[]; whatClubbed: string | null; /** set: the order failed the rules even alone, so it runs in a lot of its own */ alone: Check[] | null };

const time = (d: Date | null) => d?.getTime() ?? Infinity;

/**
 * The lots to propose. Orders in no lot (or in an earlier proposal), not on hold, made here and not finished, in turn:
 * urgent first, then the customer's date, then when the order came. Each joins the first proposed lot whose rule checks
 * all pass, else starts a new one. An order that fails a rule even in an empty lot gets a lot of its own, closed to
 * others, with the failed checks shown to the MD.
 */
export function proposeLots(orders: OrderIn[], lots: Pick<LotIn, "lotNo" | "status" | "approvedByMd">[], profiles: Map<string, Profile>): Proposal[] {
  const proposed = new Set(lots.filter((l) => l.status === PROPOSED && !l.approvedByMd).map((l) => l.lotNo));
  const todo = orders
    .filter((o) => (!o.lotNo || proposed.has(o.lotNo)) && !o.onHold && !isStock(o) && profiles.get(o.prodOrder) && profiles.get(o.prodOrder)!.pending !== "Done")
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || time(a.customerDate) - time(b.customerDate) || time(a.addedAt) - time(b.addedAt) || a.prodOrder.localeCompare(b.prodOrder));
  const out: (Proposal & { members: Profile[] })[] = [];
  for (const o of todo) {
    const p = profiles.get(o.prodOrder)!;
    const alone = failed(lotChecks(p, [], false));
    const fit = alone.length ? undefined : out.find((l) => !l.alone && failed(lotChecks(p, l.members, false)).length === 0);
    if (fit) {
      fit.orders.push(o.prodOrder);
      fit.members.push(p);
    } else out.push({ orders: [o.prodOrder], members: [p], whatClubbed: o.cable, alone: alone.length ? alone : null });
  }
  return out.map(({ orders, whatClubbed, alone }) => ({ orders, whatClubbed, alone }));
}

/**
 * Runs Club & Run on the plant's database: drops the unapproved proposals, stores the new ones as Proposed lots after
 * every other lot in run order, and logs each change. Returns how many lots and orders were proposed.
 */
export async function runClub(db: PrismaClient, by: string) {
  const { orders, profiles, polyPark } = await loadClub(db);
  const all = await db.kgpLot.findMany({ select: { lotNo: true, status: true, approvedByMd: true, runOrder: true } });
  const props = proposeLots(orders, all, profiles);
  const dropped = all.filter((l) => l.status === PROPOSED && !l.approvedByMd).map((l) => l.lotNo);
  const kept = all.filter((l) => !dropped.includes(l.lotNo));
  let n = Math.max(0, ...kept.map((l) => Number(/(\d+)$/.exec(l.lotNo)?.[1] ?? 0)));
  let run = Math.floor(Math.max(0, ...kept.map((l) => l.runOrder)));
  // Poly Park lots are "PL-nn", numbered on from the last with no gap (MD 09-Dec-26 and 15-Dec-26: never "PP").
  const lotName = (k: number) => (polyPark ? `PL-${String(k).padStart(2, "0")}` : `PL-${String(k).padStart(3, "0")}`);
  const made = props.map((p) => ({ ...p, lotNo: lotName(++n), runOrder: ++run }));
  const created = new Date(plantToday());
  await db.$transaction(async (tx) => {
    await tx.kgpOrder.updateMany({ where: { lotNo: { in: dropped } }, data: { lotNo: null, runOrderInLot: null } });
    await tx.kgpLot.deleteMany({ where: { lotNo: { in: dropped } } });
    await tx.kgpLot.createMany({
      data: made.map((l) => ({
        lotNo: l.lotNo, runOrder: l.runOrder, approvedByMd: false, sentToPlant: null, status: PROPOSED, created, whatClubbed: l.whatClubbed,
        remarks: l.alone ? `Own lot: fails ${l.alone.map((c) => `${c.code} ${c.label} (${c.order})`).join("; ")}` : null,
      })),
    });
    for (const l of made) for (const [i, o] of l.orders.entries()) await tx.kgpOrder.update({ where: { prodOrder: o }, data: { lotNo: l.lotNo, runOrderInLot: i + 1 } });
    await tx.clubChange.createMany({
      data: [
        ...dropped.map((key) => ({ by, tbl: "lot", key, field: "removed", oldValue: PROPOSED, newValue: "replaced by Run Club & Run" })),
        ...made.map((l) => ({ by, tbl: "lot", key: l.lotNo, field: "created", newValue: `Run Club & Run: ${l.orders.join(", ")}` })),
      ],
    });
  }, { timeout: 60_000, maxWait: 20_000 });
  return { lots: made.length, orders: made.reduce((a, l) => a + l.orders.length, 0), replaced: dropped.length };
}
