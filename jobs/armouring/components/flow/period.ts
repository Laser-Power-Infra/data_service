// The period a Business Flow list shows (?period=). The lists can run to thousands of ERP lines, and the whole period is
// sent to the browser for sorting and filtering, so the default is the last 12 months; "All" is one tap away.
export const PERIODS = [
  { value: "3m", label: "3 months", months: 3 },
  { value: "12m", label: "12 months", months: 12 },
  { value: "all", label: "All", months: null },
] as const;
export type Period = (typeof PERIODS)[number]["value"];

export const periodOf = (v: unknown): Period => (PERIODS.some((p) => p.value === v) ? (v as Period) : "12m");

/** First day shown (yyyy-mm-dd), or null for all. Rows with no date stay in, so nothing hides for want of a date. */
export function periodStart(p: Period, today = new Date()): string | null {
  const months = PERIODS.find((x) => x.value === p)!.months;
  if (!months) return null;
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - months, today.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

export const inPeriod = (date: string | null, start: string | null) => !start || !date || date.slice(0, 10) >= start;

/** Links for the period switch, keeping the page's other query values. */
export function periodOptions(path: string, sp: Record<string, string | string[] | undefined>) {
  return PERIODS.map((p) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (k !== "period" && typeof v === "string") q.set(k, v);
    if (p.value !== "12m") q.set("period", p.value);
    const s = q.toString();
    return { value: p.value, label: p.label, href: s ? `${path}?${s}` : path };
  });
}

/** One query value as a string, or undefined. */
export const one = (sp: Record<string, string | string[] | undefined>, k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

export const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (typeof x === "number" && Number.isFinite(x) ? x : 0), 0);
