// B9 (MD, 15-Dec-26) on the Club & Run screen: an order the lot sheet splits over lots ("P126Y-01037 (part 2)") is shown
// part by part, each part in its own lot with its share of the order. The share of a part = its km on the sheet over the
// km of all its parts. Only for Poly Park (Dhulagori); the app's tables keep one row per order, so the parts are made
// here from the lot sheet read last (PP_HT_LOTS), never written back.
import type { PlanMeta } from "./ht-plan.ts";

export type OrderPart = { prodOrder: string; part: number; lotNo: string; runOrderInLot: number | null; share: number };

/** "P126Y-01037 (part 2)": the name of a part on the screen, the cards and the HT plan. */
export const partName = (prodOrder: string, part: number) => `${prodOrder} (part ${part})`;

/** The parts of every order the sheet splits over lots, with each part's share (0–1). */
export function orderParts(sheetOrders: PlanMeta[]): Map<string, OrderPart[]> {
  const out = new Map<string, OrderPart[]>();
  for (const [po, ms] of Map.groupBy(sheetOrders.filter((m) => m.part && m.lotNo), (m) => m.prodOrder)) {
    const parts = [...ms].sort((a, b) => a.part! - b.part!);
    const total = parts.reduce((s, m) => s + Math.max(0, m.partKm ?? 0), 0);
    out.set(po, parts.map((m) => ({ prodOrder: po, part: m.part!, lotNo: m.lotNo!, runOrderInLot: m.runOrderInLot, share: total > 0 ? Math.max(0, m.partKm ?? 0) / total : 1 / parts.length })));
  }
  return out;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const scale = (v: number | null | undefined, k: number) => (v === null || v === undefined ? (v ?? null) : r3(v * k));
/** Balance fields of a Club & Run order (km), shared out by the part's share. */
const BAL = /Bal(Core)?Km$/;

type Row = { prodOrder: string; lotNo: string | null; runOrderInLot: number | null };
type Prof = { prodOrder: string; km: number; leftKm: number; stages: Partial<Record<string, { done: number; net: number }>> };

/**
 * The orders and profiles of the Club & Run screen with every split order replaced by its parts: one row per part, in
 * the part's lot, with the order's km, balances and stage figures times the part's share. Orders not split are as they were.
 */
export function splitOrders<O extends Row, P extends Prof>(orders: O[], profiles: Map<string, P>, parts: Map<string, OrderPart[]>) {
  const rows: O[] = [];
  const profs = new Map(profiles);
  for (const o of orders) {
    const ps = parts.get(o.prodOrder);
    if (!ps?.length) {
      rows.push(o);
      continue;
    }
    const base = profiles.get(o.prodOrder);
    profs.delete(o.prodOrder);
    for (const p of ps) {
      const name = partName(o.prodOrder, p.part);
      const row = { ...o, prodOrder: name, lotNo: p.lotNo, runOrderInLot: p.runOrderInLot ?? o.runOrderInLot } as O;
      for (const k of Object.keys(row) as (keyof O & string)[]) if (BAL.test(k)) (row as Record<string, unknown>)[k] = scale(row[k] as number | null, p.share);
      rows.push(row);
      if (base)
        profs.set(name, {
          ...base, prodOrder: name, km: r3(base.km * p.share), leftKm: r3(base.leftKm * p.share),
          stages: Object.fromEntries(Object.entries(base.stages).map(([s, v]) => [s, v && { done: r3(v.done * p.share), net: r3(v.net * p.share) }])),
        });
    }
  }
  return { orders: rows, profiles: profs };
}
