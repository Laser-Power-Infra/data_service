// The P0 tally sheet (guide sections 4, 8 and 10: "for the 30-Oct-26 data cut, each headline in 01 Project Context
// section 3 must match exactly"). The review's figures are here for that one check only and are never shown as data.
// Pure: scripts/dist-import.ts prints it after loading the 30-Oct cut.
import { retentionReceivable, unallocated, type Totals } from "./data.ts";
import { actualOs, balanceToBill } from "./formulas.ts";

/** Power BI review of 30-Oct-2026, Rs crore (01 Project Context section 3). */
export const REVIEW_30_OCT = {
  actualOs: 980.44, billWiseOs: 856.57, billedOpen: 2262.66, allocatedOpen: 1406.09, retention: 479.52, retInterim: 205.9, retFinal: 228.43, retErection: 45.19, creditNotes: 319.76, debitNotes: 69.28,
  unallocated: 355.65, advance: 47.25, jv: 195.31, jvP: 135.65, jvNp: 59.66, netInvestment: 965.28, paidContractors: 675.25, received: 3589.04, loa: 6033.89, billed: 4442.24, toBill: 1593.66,
} as const;

export type TallyLine = { line: string; review: number; ours: number | null; diff: number | null; note?: string };
const CR = 1e7;
const cr = (rupees: number) => Math.round(rupees / (CR / 100)) / 100;

/** Line by line: the review's figure, ours for the same cut (Rs crore, two decimals) and the difference. `ours: null` = cannot be worked out yet, with why. */
export function tallyLines(t: Totals): TallyLine[] {
  const R = REVIEW_30_OCT;
  const line = (name: string, review: number, rupees: number | null, note?: string): TallyLine => {
    const ours = rupees === null ? null : cr(rupees);
    return { line: name, review, ours, diff: ours === null ? null : Math.round((ours - review) * 100) / 100, ...(note && { note }) };
  };
  const parts = { billWise: t.billWiseOs, retention: retentionReceivable(t), unallocated: unallocated(t), advance: 0 };
  return [
    line("Bill-wise OS (balance debit)", R.billWiseOs, t.billWiseOs),
    line("Total billed (open bills)", R.billedOpen, t.billedOpen, "read as the open bills' amount: 2,262.66 − 1,406.09 = 856.57 – to confirm"),
    line("Allocated (open bills)", R.allocatedOpen, t.allocatedOpen),
    line("Retention receivable", R.retention, parts.retention),
    line("Retention – Interim", R.retInterim, t.retInterim),
    line("Retention – Final", R.retFinal, t.retFinal),
    line("Retention – Erection-Final", R.retErection, t.retErection),
    line("Credit notes", R.creditNotes, t.cn + t.pvCn, "CN + PV-CN – to confirm whether the review counts PV notes"),
    line("Debit notes", R.debitNotes, t.dn + t.pvDn, "DN + PV-DN – to confirm"),
    line("Unallocated balance", R.unallocated, parts.unallocated),
    line("Advance with client", R.advance, null, "not in the guide's data model: no table carries it"),
    line("Deduction JVs", R.jv, t.jvP + t.jvNp),
    line("Deduction JVs – P JV", R.jvP, t.jvP),
    line("Deduction JVs – NP JV", R.jvNp, t.jvNp),
    line("Actual OS", R.actualOs, actualOs(parts, false), "bill-wise OS + retention − unallocated; the guide's formula also takes off the advance (then 933.19 on the review's own figures) – to confirm"),
    line("Net investment", R.netInvestment, null, "formula to confirm (guide section 4)"),
    line("Total paid to contractors", R.paidContractors, t.paidContractors),
    line("Cumulative payment received", R.received, t.received),
    line("LOA value", R.loa, t.loa),
    line("Billed (all bills)", R.billed, t.billed),
    line("Balance to bill", R.toBill, balanceToBill(t.loa, t.billed), "LOA − billed; the review's own figures give 6,033.89 − 4,442.24 = 1,591.65, not 1,593.66 – to confirm"),
  ];
}
