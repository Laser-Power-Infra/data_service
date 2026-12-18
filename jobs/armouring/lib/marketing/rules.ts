// Marketing rules (docs/marketing/03-Developer-Guide.md §5, §6; MD mail 14-Dec-26). R5: every threshold is the settings
// row `marketing_rules` (JSON), changed on /marketing/rules; a missing or malformed value keeps the guide's default.
// Pure and Node-runnable; the lists' SQL (lib/tables/defs-marketing.ts) reads the same row with the same defaults.

export const MARKETING_RULES_KEY = "marketing_rules";

/** §6 seed rules. */
export const RULE_DEFS = [
  { key: "days_left_red", label: "Days left: red at or below", default: 7 },
  { key: "days_left_amber", label: "Days left: amber at or below", default: 15 },
  { key: "price_unopened_days", label: "Price bid not opened: list after (days since submission)", default: 90 },
  { key: "bg_refund_days", label: "BG refund application: days after expiry", default: 180 },
  { key: "reg_renewal_days", label: "Registration renewal reminder: days before expiry", default: 30 },
  { key: "cost_variance_pct", label: "Costing variance flag: % from standard", default: 10 },
  { key: "certificate_reminder_days", label: "Certificate request reminder: days since the last request", default: 7 },
  { key: "qr_trial_size", label: "QR trial: number of tenders", default: 10 },
] as const;
export type RuleKey = (typeof RULE_DEFS)[number]["key"];
export type MarketingRules = Record<RuleKey, number>;

export const DEFAULT_RULES = Object.fromEntries(RULE_DEFS.map((r) => [r.key, r.default])) as MarketingRules;

/** The stored rules over the defaults; only a number of 0 or more is taken. */
export function rulesFrom(value: unknown): MarketingRules {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return Object.fromEntries(RULE_DEFS.map((r) => [r.key, typeof v[r.key] === "number" && Number.isFinite(v[r.key]) && (v[r.key] as number) >= 0 ? v[r.key] : r.default])) as MarketingRules;
}

/** Today's date in India (yyyy-mm-dd): days left changes at midnight IST, not UTC (§13.2). */
export const istToday = (now: Date = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

const DAY = 86_400_000;
/** Whole days from `from` to `to` (yyyy-mm-dd). */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** §5.1: last submission date − today, both IST dates. */
export const daysLeft = (lastSubmissionDate: string | null, today: string) => (lastSubmissionDate ? daysBetween(today, lastSubmissionDate) : null);

export type DueBand = "Red" | "Amber" | "OK";
/** §5.1: red at or below days_left_red, amber at or below days_left_amber. */
export const dueBand = (left: number | null, r: MarketingRules = DEFAULT_RULES): DueBand | null => (left === null ? null : left <= r.days_left_red ? "Red" : left <= r.days_left_amber ? "Amber" : "OK");
