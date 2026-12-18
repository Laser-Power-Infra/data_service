// Ported from laser-tender lib/profitBand.ts (eeec942). Profit threshold (Puja, 10 Dec 2026; MD sir to confirm): VA = MFG % + PROF %
// (+ approved special VA %). 6 % or more = OK (green), 3 % up to 6 % = Puja review (amber), below 3 % = MD approval (red).
// ONE master: the limits live in setting flow_rules (va.okPct / va.reviewPct, in %), the same ones Business Flow reads
// (lib/flow/rules.ts), instead of laser-tender's app_setting va_green_min_pct / va_amber_min_pct. Here they are fractions.
import { DEFAULT_RULES, FLOW_RULES_KEY, rulesFrom } from "../../flow/rules.ts";
import type { Db } from "./run.ts";

// laser-tender lib/profitBand.ts:6 – defaults 6 % / 3 %, the same as Business Flow's DEFAULT_RULES.va
export const DEFAULT_BANDS = { green: DEFAULT_RULES.va.okPct / 100, amber: DEFAULT_RULES.va.reviewPct / 100 };
export type Bands = typeof DEFAULT_BANDS;
export type Band = "GREEN" | "AMBER" | "RED";
export const BAND_TEXT: Record<Band, string> = { GREEN: "OK", AMBER: "Puja review", RED: "MD approval" };

// laser-tender lib/profitBand.ts:11
export function vaBand(va: number, b: Bands = DEFAULT_BANDS): Band {
  return va >= b.green - 1e-9 ? "GREEN" : va >= b.amber - 1e-9 ? "AMBER" : "RED";
}

/** flow_rules value -> limits as fractions; a missing or invalid limit keeps the default (laser-tender lib/profitBand.ts:16). */
export function bandsFrom(value: unknown): Bands {
  const { okPct, reviewPct } = rulesFrom(value).va;
  const ok = (v: number) => Number.isFinite(v) && v >= 0 && v < 100;
  const green = ok(okPct) ? okPct / 100 : DEFAULT_BANDS.green, amber = ok(reviewPct) ? reviewPct / 100 : DEFAULT_BANDS.amber;
  return amber <= green ? { green, amber } : DEFAULT_BANDS;
}

export async function readBands(db: Db): Promise<Bands> {
  return bandsFrom((await db.query("SELECT value FROM settings WHERE key = $1", [FLOW_RULES_KEY])).rows[0]?.value);
}

/** Saves the limits, given in % ("6" = 6 %), into flow_rules.va (other flow_rules fields kept); amber must not be above green.
 *  Throws a message fit for the page (laser-tender lib/profitBand.ts:24). */
export async function saveBands(db: Db, greenPct: number, amberPct: number, actor: string): Promise<void> {
  if (!(greenPct >= 0 && greenPct < 100 && amberPct >= 0 && amberPct < 100)) throw new Error("Limits are percentages between 0 and 100");
  if (amberPct > greenPct) throw new Error("The amber limit cannot be above the green limit");
  const va = JSON.stringify({ okPct: greenPct, reviewPct: amberPct });
  await db.query(
    `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, jsonb_build_object('va', $2::jsonb), $3, now())
     ON CONFLICT (key) DO UPDATE SET value = settings.value || jsonb_build_object('va', coalesce(settings.value->'va', '{}'::jsonb) || $2::jsonb),
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [FLOW_RULES_KEY, va, actor]);
}
