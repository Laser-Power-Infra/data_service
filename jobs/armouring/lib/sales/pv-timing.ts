// The favourable inspection offer date of a variable-price line whose PV index is fixed by the offer date: of the offer
// dates from today up to the schedule end, the one whose index month gives the highest PV per unit. The latest month's
// index may be provisional (IEEMA's provisional rates); later months are not known yet, so they are not guessed.
// PV per unit = Σ factor × (index of the month − base-date price), held within ±20% of the base price when it is known.
import { familyColumns, type IndexMonth, type PvDateRule, type PvFamily, type PvLine } from "./pv-sheet.ts";

export const PV_CEILING = 0.2;
const DAY = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const monthOf = (d: Date) => `${ymd(d).slice(0, 7)}-01`;
const nextMonth = (m: string) => { const d = new Date(`${m}T00:00:00Z`); return ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))); };

export type PvTiming = {
  status: "ok" | "Factors not mapped" | "No index for the month";
  /** Index month and PV per unit if offered today. */
  todayMonth: string;
  pvToday: number | null;
  /** The favourable offer date (today when nothing later is better), its index month and PV per unit. */
  bestDate: string;
  bestMonth: string;
  pvBest: number | null;
  provisional: boolean;
  note: string;
};

export function pvPerUnit(line: PvLine, cols: Partial<Record<PvFamily, string>>, month: IndexMonth | undefined): number | null {
  if (!month) return null;
  let pv = 0;
  for (const [f, k] of Object.entries(line.factors) as [PvFamily, number][]) {
    const v = month.values[cols[f]!];
    const b = line.basePrices[f];
    if (v === undefined || b === undefined) return null;
    pv += k * (v - b);
  }
  const cap = line.basePrice ? line.basePrice * PV_CEILING : null;
  const held = cap === null ? pv : Math.max(-cap, Math.min(cap, pv));
  return Math.round(held * 100) / 100;
}

/** `days`: the rule's signed days (index date = offer date + days). `lastDay`: the schedule end, past which no offer is planned. */
export function favourableOffer(line: PvLine, index: IndexMonth[], days: number, today: Date, lastDay: Date | null): PvTiming {
  const todayMonth = monthOf(new Date(today.getTime() + days * DAY));
  const base = { todayMonth, bestDate: ymd(today), bestMonth: todayMonth, pvToday: null, pvBest: null, provisional: false };
  const { cols, unmapped } = familyColumns(line, index);
  if (unmapped.length) return { ...base, status: "Factors not mapped", note: `No index column matches the base-date price of ${unmapped.join(", ")}: PV not worked out.` };
  const byMonth = new Map(index.map((m) => [m.month, m]));
  const latest = index.reduce((a, m) => (m.month > a ? m.month : a), "");
  const pvToday = pvPerUnit(line, cols, byMonth.get(todayMonth));
  if (pvToday === null) return { ...base, status: "No index for the month", note: `The ${todayMonth.slice(0, 7)} index is not out yet (latest ${latest.slice(0, 7)}): no later month to compare.` };

  let best = { date: ymd(today), month: todayMonth, pv: pvToday };
  for (let m = nextMonth(todayMonth); m <= latest; m = nextMonth(m)) {
    const on = new Date(new Date(`${m}T00:00:00Z`).getTime() - days * DAY);
    if (lastDay && on > lastDay) break;
    const pv = pvPerUnit(line, cols, byMonth.get(m));
    if (pv !== null && pv > best.pv + 0.005) best = { date: ymd(on), month: m, pv };
  }
  const provisional = !!byMonth.get(best.month)?.provisional;
  const tag = (m: string) => `${m.slice(0, 7)}${byMonth.get(m)?.provisional ? " (provisional)" : ""}`;
  const note =
    best.date === ymd(today)
      ? `Offer today: ${tag(todayMonth)} index gives PV ₹${pvToday}/unit, no later known month is better.`
      : `Hold the offer till ${best.date}: ${tag(best.month)} index gives PV ₹${best.pv}/unit against ₹${pvToday} on ${tag(todayMonth)} today (+₹${Math.round((best.pv - pvToday) * 100) / 100}/unit).`;
  return { ...base, status: "ok", pvToday, bestDate: best.date, bestMonth: best.month, pvBest: best.pv, provisional, note };
}

/** The signed days of an ERP PV code when its index date is fixed by the offer; null for other events or unknown codes. */
export const offerDays = (code: string | null, rules: PvDateRule[]) => {
  const r = rules.find((x) => x.code === code?.trim().toUpperCase());
  return r && r.event === "offer" ? r.days : null;
};
