// The Card No. 3 cover checks stored with each card issue (CardIssue.checks): render.py "# 1 Summary".
import type { No3Plan } from "./plan.ts";
import { MD_RULES_11DEC, PROPOSED_AFTER_11DEC, PROPOSED_LIMITS } from "./rows.ts";

export type ExtruderDay = { machine: string; day: string; used: number; why: string[]; status: "full" | "limit" | "feed" | "ERROR" };
import type { EmbossingCheck } from "../embossing.ts";

export type No3Checks = {
  /** The two inputs of a card (MD 09-Dec-26, A1): day 0 and the time of the SFG data it was planned from; on every page. */
  d0: string;
  sfgAsOf: string;
  /** On a machine, a job of an earlier lot run after a job of a later one: ERROR, card not issued. */
  lotBreaks: { machine: string; stage: string; day: string; order: string; after: string }[];
  /** Per extruder: working days, full (≥ 0.97 of capacity), stopped by a stock limit, short of feed / compound change /
   *  balance finished, anything else = ERROR; average t/day. Machine names as planned (Extruder 35 / 51 apart). */
  extruders: { machine: string; days: number; full: number; limit: number; feed: number; error: number; tPerDay: number }[];
  /** Extruder days below capacity with no reason (the ERROR days). */
  errorDays: ExtruderDay[];
  /** The planner's stock limits: "Proposed – awaiting MD OK". */
  proposed: { value: string; where: string }[];
  /** MD rule 11-Dec-26 (A–L), on cards planned under it. */
  mdRules?: { value: string; where: string }[];
  /** Balance the 120-day plan could not finish. */
  left: Record<string, number>;
  /** Required embossing of the card's orders (MD 09-Dec-26, E), from the GTP Embossing Register; set at card build. */
  embossing?: EmbossingCheck;
  /** MD 10-Dec-26: MS-11 jobs, 37-wire need a day and the MS-11 mode; on cards planned under that rule update. */
  ms11?: No3Plan["ms11"];
  /** A card taken back (kept in history, never deleted): why, when, by whom and the card that replaces it. */
  withdrawn?: { why: string; at: string; by: string; replacedBy?: number | null };
};


export function no3Checks(plan: No3Plan, d0: string, sfgAsOf: string, dayOf: (d: number) => string): No3Checks {
  const errorDays: ExtruderDay[] = [];
  for (const [key, x] of plan.xday) {
    if (x.used <= 0.0005) continue;
    const i = key.lastIndexOf("|");
    const why = [...x.why].sort();
    const status = x.used >= 0.97 ? "full" : x.why.has("LIMIT") ? "limit" : why.some((w) => ["FEED", "CHANGE", "BAL"].includes(w)) ? "feed" : "ERROR";
    if (status === "ERROR") errorDays.push({ machine: key.slice(0, i), day: dayOf(Number(key.slice(i + 1))), used: +x.used.toFixed(3), why, status });
  }
  return {
    d0, sfgAsOf,
    lotBreaks: plan.lotBreaks.map(([machine, stage, day, order, after]) => ({ machine, stage, day, order, after })),
    extruders: Object.entries(plan.xchk).sort(([a], [b]) => (a < b ? -1 : 1)).map(([machine, x]) => ({ machine, days: x.days, full: x.full, limit: x.limit, feed: x.feed, error: x.other, tPerDay: +(x.kg / x.days / 1000).toFixed(2) })),
    errorDays,
    // The IS 8130 wire rule (7 / 19 / 37 / 61) was approved by the MD on 10-Dec-26 (card1_rules v2): not proposed any more.
    proposed: plan.dec11 ? PROPOSED_AFTER_11DEC : PROPOSED_LIMITS,
    ...(plan.dec11 ? { mdRules: MD_RULES_11DEC } : {}),
    left: plan.left,
    ...(plan.ms11 ? { ms11: plan.ms11 } : {}),
  };
}
