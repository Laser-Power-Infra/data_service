// The 8 cards' "Not planned" and "To confirm" rows (guide 1, section 3), made at build time from the planner output and R2.
import type { Card1Plan, NotPlanned5 } from "../plan.ts";
import type { Rules } from "../rules.ts";
import type { R2 } from "./rules.ts";

export type NotPlannedRow = { customer: string; orders: string; lot: string; reasonCode: string | null; crQty: number | null; sfgQty: number | null };
export type ToConfirmRow = { machine: string; orderRef: string; field: string; valueUsed: string; who: string };

const KIND_CODE: Partial<Record<NotPlanned5["kind"], string>> = { supply: "SUPPLY_FREE_STOCK", mismatch: "BALANCE_MISMATCH", noLot: "NOT_IN_LOT", lotNotApproved: "NOT_IN_APPROVED_LOT", mdComplete: "COMPLETE_MD" };

/** "P726Y-00247, 250, 251, 271, 282–290": first order in full, the rest by last 3 digits, runs of 3 or more as a range. */
export function joinOrders(orders: string[]): string {
  const sorted = [...new Set(orders)].sort();
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    const n = (k: number) => Number(sorted[k].slice(-5));
    while (j + 1 < sorted.length && sorted[j + 1].slice(0, -5) === sorted[i].slice(0, -5) && n(j + 1) === n(j) + 1) j++;
    const name = (k: number) => (k === 0 ? sorted[k] : sorted[k].slice(-3));
    parts.push(j - i >= 2 ? `${name(i)}–${sorted[j].slice(-3)}` : name(i));
    if (j - i === 1) parts.push(name(j));
    i = j + 1;
  }
  return parts.join(", ");
}

/** Code of each not-planned order: the MD's order reason first (C5OrderReason), else from the planner's reason. */
export function notPlannedRows(list: NotPlanned5[], r2: R2): NotPlannedRow[] {
  // The dashboard's stage-wise MD mark (CR-B-08) first, else the stages R2 names.
  const stagesOf = (n: NotPlanned5) => n.stages ?? r2.orderReasons.get(n.prodOrder)?.stagesText;
  const code = (n: NotPlanned5) => (n.kind === "mdComplete" ? KIND_CODE.mdComplete! : (r2.orderReasons.get(n.prodOrder)?.reasonCode ?? KIND_CODE[n.kind] ?? null));
  // A finished order shows only when the MD listed it (C5OrderReason, e.g. COMPLETE_MD).
  const groups = Map.groupBy(list.filter((n) => n.kind !== "complete" || r2.orderReasons.has(n.prodOrder)), (n) => `${n.customer}|${n.lot}|${code(n)}|${stagesOf(n) ?? ""}`);
  return [...groups.values()].map((g) => {
    const stages = stagesOf(g[0]);
    const mismatch = code(g[0]) === "BALANCE_MISMATCH";
    return {
      customer: g[0].customer,
      orders: [joinOrders(g.map((n) => n.prodOrder)), stages].filter(Boolean).join(" "),
      lot: g[0].lot || "–",
      reasonCode: code(g[0]),
      crQty: mismatch ? (g.every((n) => n.crQty != null) ? +g.reduce((s, n) => s + n.crQty!, 0).toFixed(1) : null) : null,
      sfgQty: mismatch ? 0 : null,
    };
  });
}

/** R2 toConfirm rows, then the autoToConfirm rules: one row for all machines with no men per shift, BOM and drum misses. */
export function toConfirmRows(plan: Pick<Card1Plan, "bomMissing" | "drumMissing" | "doubtful">, r2: R2, r1: Rules, men: { machine: string; menPerShift: number | null }[]): ToConfirmRow[] {
  // MD 10-Dec-26 (card1_rules v2): conductor wires from IS 8130 Table 2 – 150 sq mm 19-wire, 185 / 240 / 300 sq mm 37-wire,
  // 7-wire core from Skip 8 / Skip 10 only. The rule file's "MS-14 · 240, 300 sq mm · Wire construction · 19-wire" is answered by it.
  const rows: ToConfirmRow[] = r2.toConfirm
    .filter((t) => !(t.field === "Wire construction" && /MS-14/.test(t.machine)))
    .map(({ machine, orderRef, field, valueUsed, who }) => ({ machine, orderRef, field, valueUsed, who }));
  // CR-D-19: doubtful SFG entries, against Mukesh.
  for (const x of plan.doubtful) rows.push({ machine: x.stages, orderRef: x.prodOrder, field: "SFG entry", valueUsed: x.valueUsed, who: "Mukesh" });
  const s4 = new Map(r1.machines.map((m) => [m.machine, m.s4Name]));
  const noMen = r2.machines.filter((m) => men.find((x) => x.machine === (s4.get(m.machine) ?? m.machine))?.menPerShift == null).map((m) => m.machine);
  if (noMen.length) rows.push({ machine: noMen.join(", "), orderRef: "–", field: "Men per shift", valueUsed: "blank", who: "MD" });
  const seen = new Set<string>();
  for (const [list, field, valueUsed] of [[plan.bomMissing, "BOM", "not in ERP BOM"], [plan.drumMissing, "Drum size", "not in RM Requirement sheet"]] as const) {
    for (const x of list) {
      const key = `${field}|${x.machine}|${x.prodOrder}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ machine: x.machine, orderRef: x.prodOrder, field, valueUsed, who: "Samrat" });
    }
  }
  return rows;
}
