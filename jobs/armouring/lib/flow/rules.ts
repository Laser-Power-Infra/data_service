// Business Flow rules given by Puja on 10-Dec-26 (items 4, 5, 6) – "MD Sir to confirm", editable in settings
// (key flow_rules, JSON; missing fields fall back to these defaults). Pure: tests in tests/flow/rules.test.ts.
//   4  Profit / VA bands: VA = MFG % + profit % of the approved (Touhid) costing. ≥ 6 % OK (green); 3–6 % Puja review
//      (amber); < 3 % or below break-even: MD approval (red). UIC earthwire / stay / barbed purchase enquiries: suggest
//      +Rs 2–3/kg VA (a suggestion line only – UIC data is never stored in the Laser app).
//   5  Quotation validity: firm offer 15 days, PV offer 30 days, or the validity the enquiry / tender asks for. Expired
//      and not sent → recost draft at the current date's DAILY RM RATES. An offer already sent is never touched.
//   6  Enquiry → quotation steps with owner and limit in working days (Mon–Sat, HR holiday list: the SLA timer stops on
//      a holiday); follow-up every 7 days.

export const FLOW_RULES_KEY = "flow_rules";
export const RULES_STATUS = "Draft – MD Sir to confirm (Puja, 10-Dec-26)";

export type FlowStep = { key: string; label: string; owner: string; days: number; note?: string };
export type FlowRules = {
  status: string;
  va: { okPct: number; reviewPct: number; uicExtraRsPerKg: [number, number] };
  validity: { firmDays: number; pvDays: number };
  steps: FlowStep[];
  followUpEveryDays: number;
  followUpOwner: string;
  /** Working days: 1 = Monday … 6 = Saturday (Sunday off). */
  workDays: number[];
  /** HR holiday list, yyyy-mm-dd. Empty until HR's list is given (Pending Decisions #9). */
  holidays: string[];
};

export const DEFAULT_RULES: FlowRules = {
  status: RULES_STATUS,
  va: { okPct: 6, reviewPct: 3, uicExtraRsPerKg: [2, 3] },
  validity: { firmDays: 15, pvDays: 30 },
  steps: [
    { key: "entry", label: "Enquiry entry (mail → Sales Enquiry 3)", owner: "Laser entry / marketing", days: 0, note: "same day" },
    { key: "proposal", label: "Item proposal (ERP 11)", owner: "Claude draft + Soumyashree Samanta / Soumitra Dey check", days: 1 },
    { key: "costing", label: "Costing", owner: "Claude draft → Touhid Alam review", days: 2, note: "tender: 2 days before the due date" },
    { key: "approval", label: "Approval", owner: "Puja Agarwal (red cases: MD Sir)", days: 1 },
    { key: "send", label: "Quotation send + Quotation No.", owner: "Touhid Alam / marketing", days: 0, note: "same day after approval" },
  ],
  followUpEveryDays: 7,
  followUpOwner: "Pritikana Maity – in 'Laser Enquiry to Quote', tagging Touhid",
  workDays: [1, 2, 3, 4, 5, 6],
  holidays: [],
};

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** The stored rules (settings flow_rules) over the defaults; anything missing or malformed keeps the default. */
export function rulesFrom(value: unknown): FlowRules {
  const v = (value && typeof value === "object" ? value : {}) as Partial<FlowRules> & Record<string, unknown>;
  const va = (v.va ?? {}) as Partial<FlowRules["va"]>;
  const validity = (v.validity ?? {}) as Partial<FlowRules["validity"]>;
  const uic = Array.isArray(va.uicExtraRsPerKg) && va.uicExtraRsPerKg.length === 2 ? (va.uicExtraRsPerKg.map((x, i) => num(x, DEFAULT_RULES.va.uicExtraRsPerKg[i])) as [number, number]) : DEFAULT_RULES.va.uicExtraRsPerKg;
  const steps = Array.isArray(v.steps) && v.steps.every((s) => s && typeof s.key === "string" && typeof s.days === "number") ? v.steps : DEFAULT_RULES.steps;
  return {
    status: typeof v.status === "string" && v.status.trim() ? v.status : RULES_STATUS,
    va: { okPct: num(va.okPct, DEFAULT_RULES.va.okPct), reviewPct: num(va.reviewPct, DEFAULT_RULES.va.reviewPct), uicExtraRsPerKg: uic },
    validity: { firmDays: num(validity.firmDays, DEFAULT_RULES.validity.firmDays), pvDays: num(validity.pvDays, DEFAULT_RULES.validity.pvDays) },
    steps,
    followUpEveryDays: num(v.followUpEveryDays, DEFAULT_RULES.followUpEveryDays),
    followUpOwner: typeof v.followUpOwner === "string" ? v.followUpOwner : DEFAULT_RULES.followUpOwner,
    workDays: Array.isArray(v.workDays) && v.workDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ? v.workDays : DEFAULT_RULES.workDays,
    holidays: Array.isArray(v.holidays) ? v.holidays.filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) : [],
  };
}

// ── 4: VA bands ──
export type VaBand = "OK" | "Puja review" | "MD approval";
export const VA_TONES = { OK: "good", "Puja review": "warning", "MD approval": "critical" } as const;

/** VA % (MFG % + profit %) into its band. Below break-even is MD approval whatever the VA. Null VA = not known. */
export function vaBand(vaPct: number | null, belowBreakEven: boolean, r: FlowRules = DEFAULT_RULES): VaBand | null {
  if (belowBreakEven) return "MD approval";
  if (vaPct === null || !Number.isFinite(vaPct)) return null;
  if (vaPct >= r.va.okPct) return "OK";
  if (vaPct >= r.va.reviewPct) return "Puja review";
  return "MD approval";
}
/** A costing sheet percent as a percent: the sheets keep 18 % as 0.18 (a fraction), so a value of 1 or less is scaled ×100. */
export const asPct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Math.abs(v) <= 1 ? v * 100 : v);
/** VA % = MFG % + profit %, in percent whatever the sheet's form. */
export const vaOf = (mfgPct: number | null | undefined, profitPct: number | null | undefined) => {
  const m = asPct(mfgPct);
  const p = asPct(profitPct);
  return m === null && p === null ? null : Math.round(((m ?? 0) + (p ?? 0)) * 100) / 100;
};

/** UIC earthwire / stay / barbed purchase enquiry: the VA suggestion line, else null. */
export function uicSuggestion(text: string | null | undefined, r: FlowRules = DEFAULT_RULES): string | null {
  if (!text || !/\bUIC\b/i.test(text) || !/earth ?wire|stay ?wire|barbed/i.test(text)) return null;
  return `Suggestion: add Rs ${r.va.uicExtraRsPerKg[0]}–${r.va.uicExtraRsPerKg[1]}/kg VA (UIC earthwire / stay / barbed purchase enquiry)`;
}

export const vaBandsText = (r: FlowRules = DEFAULT_RULES) => `VA ≥ ${r.va.okPct}% OK · ${r.va.reviewPct}–${r.va.okPct}% Puja review · < ${r.va.reviewPct}% or below break-even: MD approval`;

// ── 6: working days ──
const DAY = 86_400_000;
const dayOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Working days from `from` to `to` (yyyy-mm-dd): days after `from` up to and including `to` that are work days and not holidays. Same day = 0. */
export function workingDaysBetween(from: string, to: string, r: Pick<FlowRules, "workDays" | "holidays"> = DEFAULT_RULES): number {
  const a = dayOf(from);
  const b = dayOf(to);
  if (!(b > a)) return 0;
  const off = new Set(r.holidays);
  let n = 0;
  for (let t = a + DAY; t <= b; t += DAY) if (r.workDays.includes(new Date(t).getUTCDay()) && !off.has(isoOf(t))) n++;
  return n;
}

/** Enquiry → quotation limit in working days: the sum of the steps. */
export const enquiryToQuoteDays = (r: FlowRules = DEFAULT_RULES) => r.steps.reduce((a, s) => a + s.days, 0);

/** Follow-up due on an open quotation: every N working days since it was sent. */
export function followUpDue(quotedOn: string, today: string, r: FlowRules = DEFAULT_RULES): boolean {
  const d = workingDaysBetween(quotedOn, today, r);
  return d >= r.followUpEveryDays;
}

// ── 5: validity and recost ──
/** Validity days of an offer: the enquiry / tender's own validity when given, else firm 15 / PV 30. */
export function validityDays(priceBasis: string | null | undefined, askedDays: number | null | undefined, r: FlowRules = DEFAULT_RULES): number {
  if (askedDays && askedDays > 0) return askedDays;
  return /variable|pv/i.test(priceBasis ?? "") ? r.validity.pvDays : r.validity.firmDays;
}

export type RecostState = { expiresOn: string; expired: boolean; action: string };
/**
 * A costing's validity from its start date (yyyy-mm-dd). Sent offers are never touched; an unsent one past its validity
 * gets a recost draft at the current date's DAILY RM RATES.
 */
export function recostState(start: string, sent: boolean, today: string, days: number): RecostState {
  const expiresOn = isoOf(dayOf(start) + days * DAY);
  const expired = today > expiresOn;
  const action = sent ? "Sent – never touched" : expired ? "Validity over, not sent: recost draft at today's DAILY RM RATES" : "Within validity";
  return { expiresOn, expired, action };
}
