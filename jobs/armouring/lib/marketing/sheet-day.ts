// Dates as the office sheets write them. Pure.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Developer Guide §8: the sheets' dates are mixed, "31-Jul-2023" and "31/07/2023" (day first, IST); a time after the date is dropped. */
export function sheetDay(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9}|\d{1,2})[-/ ](\d{4}|\d{2})(?:\D.*)?$/.exec(s);
  if (!m) return null;
  const month = /^\d+$/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const day = Number(m[1]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return month >= 1 && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d.toISOString().slice(0, 10) : null;
}

/** A day as the sheets and ERP copies write it: also yyyy-mm-dd, alone or at the start of a timestamp. */
export const anyDay = (v: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(String(v ?? "").trim())?.[0] ?? sheetDay(v);
