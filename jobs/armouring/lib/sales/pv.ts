// PV (price variation) date rules of the ERP's PV codes, as read in the planning sheet's "PV DATE RULE MAP" tab
// (from the ERP descriptions, 7-Dec-26). The code fixes the index date: an event date plus a signed number of days.
// Only codes whose offset the sheet gives are worked out; any other code is shown as "rule not known", never guessed.

export type PvEvent = "offer" | "dispatch" | "inspection";

/** Event and offset of each code the sheet defines. PVE, PVF (offer) and PV7–PVC (inspection entry): event known, offset not yet. */
export const PV_RULES: Record<string, { event: PvEvent; offsetDays: number | null }> = {
  PVD: { event: "offer", offsetDays: -30 },
  PVG: { event: "offer", offsetDays: -15 },
  PVE: { event: "offer", offsetDays: null },
  PVF: { event: "offer", offsetDays: null },
  PV4: { event: "dispatch", offsetDays: -30 },
  ...Object.fromEntries(["PV7", "PV8", "PV9", "PVA", "PVB", "PVC"].map((c) => [c, { event: "inspection" as const, offsetDays: null }])),
};

const EVENT_TEXT: Record<PvEvent, string> = { offer: "inspection offer date", dispatch: "dispatch date", inspection: "inspection entry date" };

const DAY = 86_400_000;
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const nextMonthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const monthText = (d: Date) => d.toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

export type PvAdvice = {
  /** Short words for the list: "Firm", "PVD · Aug 2026 index", "PV4: plan dispatch", "PVX: rule not known". */
  short: string;
  /** One or two plain sentences for the item page. */
  text: string;
  indexDate: Date | null;
  /** The first call date whose index falls in the next month; null when not worked out or past the schedule end. */
  nextMonthFrom: Date | null;
  /** The ERP says variable but carries no PV code, or firm with a code: someone should check the contract. */
  check: boolean;
};

/**
 * What the PV code means for a planned inspection call. The index month is the month the index date falls in
 * (monthly IEEMA; the sheet marks this "CONFIRM"). Waiting past the schedule end does not help, so no later date is advised.
 */
export function pvAdvice(line: { rateType: string | null; pvType: string | null }, callDate: Date | null, scheduleEnd: Date | null): PvAdvice {
  const variable = /^VARIABLE$/i.test(line.rateType ?? "");
  const code = line.pvType?.trim().toUpperCase() || null;
  const none = { indexDate: null, nextMonthFrom: null };
  if (!variable && !code) return { short: "Firm", text: "Firm price: no PV.", ...none, check: false };
  if (!variable) return { short: `Firm, but ${code}`, text: `The ERP has a firm rate but PV code ${code}. Check the contract.`, ...none, check: true };
  if (!code) return { short: "Variable, no PV code in ERP", text: "Variable price, but the ERP has no PV code on this line. Check the contract.", ...none, check: true };
  const rule = PV_RULES[code];
  if (!rule) return { short: `${code}: rule not known`, text: `PV code ${code} is not in the PV date rule map yet.`, ...none, check: false };
  if (rule.event !== "offer")
    return { short: `${code}: plan the ${rule.event === "dispatch" ? "dispatch" : "inspection entry"}`, text: `PV is fixed by the ${EVENT_TEXT[rule.event]}${rule.offsetDays ? ` ${rule.offsetDays} days` : ""}, not by the call: plan that date.`, ...none, check: false };
  if (rule.offsetDays === null) return { short: `${code}: offset not known`, text: `PV is fixed by the inspection offer date; the number of days for ${code} is not in the rule map yet.`, ...none, check: false };
  if (!callDate) return { short: code, text: `PV index date = inspection offer date ${rule.offsetDays} days. No call date planned yet.`, ...none, check: false };

  const indexDate = addDays(callDate, rule.offsetDays);
  let nextMonthFrom: Date | null = addDays(nextMonthStart(indexDate), -rule.offsetDays);
  const parts = [`Offer on ${ymd(callDate)} → index date ${ymd(indexDate)} → ${monthText(monthStart(indexDate))} index.`];
  if (scheduleEnd && callDate > scheduleEnd) {
    parts.push(`The offer is after the schedule end ${ymd(scheduleEnd)}: if the contract fixes PV at the earlier of offer and schedule, the schedule end sets the index.`);
    nextMonthFrom = null;
  } else if (scheduleEnd && nextMonthFrom > scheduleEnd) {
    parts.push(`The next month's index would need an offer on or after ${ymd(nextMonthFrom)}, after the schedule end ${ymd(scheduleEnd)}: waiting does not help.`);
    nextMonthFrom = null;
  } else {
    parts.push(`Offering on or after ${ymd(nextMonthFrom)} moves it to the ${monthText(nextMonthStart(indexDate))} index.`);
  }
  return { short: `${code} · ${monthText(monthStart(indexDate))} index`, text: parts.join(" "), indexDate, nextMonthFrom, check: false };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** ORDER_PLAN_SCH "28-FEB-25-25.7,30-APR-25-94.238" → [{ date, qty }]. Unreadable parts are skipped. */
export function parseSchedule(s: string | null): { date: Date; qty: number }[] {
  if (!s) return [];
  return s.split(",").flatMap((part) => {
    const m = /^\s*(\d{1,2})-([A-Z]{3})-(\d{2})-([\d.]+)\s*$/i.exec(part);
    const mon = m ? MONTHS.indexOf(m[2].toUpperCase()) : -1;
    if (!m || mon < 0) return [];
    return [{ date: new Date(Date.UTC(2000 + Number(m[3]), mon, Number(m[1]))), qty: Number(m[4]) }];
  });
}

/** "WITHIN 30-08-2026" / "WITHIN 15.09.2026" → that date; anything else → null. */
export function deliveryDate(terms: string | null): Date | null {
  const m = /(\d{1,2})[-./](\d{1,2})[-./](\d{4})/.exec(terms ?? "");
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== Number(m[1]) ? null : d;
}

/** The last date supply is due: the latest planned schedule date, else the delivery terms' date. */
export function scheduleEnd(planSchedule: string | null, deliveryTerms: string | null): Date | null {
  const dates = parseSchedule(planSchedule).map((p) => p.date.getTime());
  return dates.length ? new Date(Math.max(...dates)) : deliveryDate(deliveryTerms);
}
