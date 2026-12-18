// Financial year, April to March ("2026-27"). Default: the year today falls in.

export function fyOf(d = new Date()): string {
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

/** This year and the four before it, newest first. */
export function fyChoices(d = new Date()): string[] {
  const first = Number(fyOf(d).slice(0, 4));
  return Array.from({ length: 5 }, (_, i) => fyOf(new Date(Date.UTC(first - i, 5, 1))));
}

export const isFy = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}$/.test(v) && (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5));

/** First and last day (yyyy-mm-dd) of a financial year. */
export function fyRange(fy: string): { from: string; to: string } {
  const y = Number(fy.slice(0, 4));
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}

export const inFy = (date: string | null | undefined, fy: string) => {
  if (!date) return false;
  const { from, to } = fyRange(fy);
  const d = date.slice(0, 10);
  return d >= from && d <= to;
};
