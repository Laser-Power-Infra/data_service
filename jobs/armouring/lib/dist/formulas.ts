// Distribution Projects formulas (docs/distribution-projects/03-Developer-Guide.md section 4, MD mail 14-Dec-26). Pure;
// worked numbers in tests/dist/formulas.test.ts. The guide marks these "to confirm against the Power BI measures": a
// measure that is not confirmed is shown as "to confirm" on the page, never as a guessed figure. Money in rupees.

export const TO_CONFIRM = "To confirm";
export const DATA_CHECK = "Data check";
export const RATE_MISSING = "Rate missing";
const DAY = 86_400_000;

/** Bill balance as the guide proposes it: amount − allocated − CN + DN. To confirm (how JVs enter; whether notes are already in "allocated"): the pages show the ERP balance and this beside it. */
export const billBalance = (b: { amount: number; allocated: number; cn: number; dn: number }) => b.amount - b.allocated - b.cn + b.dn;

/** Bill-wise OS: the sum of the bill balances above zero. */
export const billWiseOs = (balances: readonly number[]) => balances.reduce((a, b) => a + (b > 0 ? b : 0), 0);

/**
 * Actual OS. `lessAdvance: true` is the guide's proposed formula (bill-wise OS + retention receivable − unallocated
 * balance − advance with client); without the advance it is the variant that gives the review's own 980.44 Cr from its
 * other headlines. Neither is confirmed: only the tally sheet (lib/dist/tally.ts) uses this, the pages say "to confirm".
 */
export const actualOs = (p: { billWise: number; retention: number; unallocated: number; advance: number }, lessAdvance: boolean) =>
  p.billWise + p.retention - p.unallocated - (lessAdvance ? p.advance : 0);

/** Days open: today − bill date (both yyyy-mm-dd). */
export const daysOpen = (today: string, billDate: string) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${billDate}T00:00:00Z`)) / DAY);

/** Balance to bill: LOA value − total billed. */
export const balanceToBill = (loaValue: number, billed: number) => loaValue - billed;

/**
 * Value-add %: (sale − cost) ÷ cost × 100. A missing sale rate reads "rate missing", never −100% (guide section 4,
 * data fault 2); no cost gives no % (the 159,600,351% of the Power BI came from dividing by next to nothing).
 */
export function valueAddPct(sale: number | null, cost: number | null): number | typeof RATE_MISSING | null {
  if (sale === null) return RATE_MISSING;
  if (cost === null || !(cost > 0)) return null;
  return ((sale - cost) / cost) * 100;
}

/** Contractor gap, item-wise: contractor billed qty − ERP consumed qty. Above zero = billed more than consumed (DP-B-01). */
export const contractorGap = (billedQty: number, consumedQty: number) => billedQty - consumedQty;

/** Contractor excess paid: paid − bills received, when above zero (DP-B-02). */
export const excessPaid = (paid: number, billed: number) => Math.max(0, paid - billed);

/** Fund requirement for a contractor: what is billed and not yet paid; 0 for one paid beyond his bills (DP-B-02). */
export const fundRequirement = (billed: number, paid: number) => Math.max(0, billed - paid);

/** DP-E-01: a total below zero is not shown (the page says "data check"). */
export const checkedTotal = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) || v < 0 ? null : v);

/** DP-E-01: a share of a whole is between 0 and 100%, or it is not shown (the Overhead Tank "% of billing" summed to 2190%). */
export function sharePct(part: number, whole: number): number | null {
  if (!(whole > 0) || part < 0) return null;
  const p = (part / whole) * 100;
  return p > 100 + 1e-9 ? null : p;
}
