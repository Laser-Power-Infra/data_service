// Drum purchase settings (guide 5A.3, 5B.3; Puja 12-Dec-26): rules kept as values, not code.
import type { PlantId } from "../plants.ts";

export const DP_SETTINGS = "dp_settings";
export type DpPlant = Extract<PlantId, "kgp" | "dhulagori">;
export const DP_PLANTS: readonly DpPlant[] = ["kgp", "dhulagori"];
export const PLANT_NAME: Record<DpPlant, string> = { kgp: "Kharagpur", dhulagori: "Poly Park" };

export type DpSettings = {
  /** Drum ready-by: days before the outer sheath date (cable) and before the run date (ACSR Raccoon). */
  readyByCableDays: number;
  readyByRaccoonDays: number;
  /** Outer batten fitting: 1 day per this many CFT, rounded up. */
  battenCftPerDay: number;
  /** Drum assembly days (A) per plant: to be set from the past assembly times of each plant (Puja 12-Dec-26). */
  assemblyDays: Record<DpPlant, number>;
  /** Receiving buffer (R): receipts are entered the next day. */
  receiveDays: number;
  /** Default delivery time per item group when the master has no row: `days` per `perQty` (blank = flat). */
  defaultLead: Record<string, { days: number; perQty: number | null }>;
  /** Grace days added to every delivery time (Puja 12-Dec-26: 2 days). */
  graceDays: number;
  /** Who approves requisitions besides the MD's "approve" right (emails). Sanjay and Sambhu (Puja 12-Dec-26). */
  approvers: string[];
  /** Plan-backed requisitions approve themselves (later, "based on BOM and delivery requirement"): off for now. */
  autoApprovePlanBacked: boolean;
  /** Weekly consolidated mail of drum production-entry flags (Puja 12-Dec-26). */
  flagMailTo: string[];
};

export const DEFAULT_SETTINGS: DpSettings = {
  readyByCableDays: 4,
  readyByRaccoonDays: 1,
  battenCftPerDay: 1500,
  assemblyDays: { kgp: 1, dhulagori: 1 },
  receiveDays: 1,
  defaultLead: { flange: { days: 5, perQty: 100 } },
  graceDays: 2,
  approvers: [],
  autoApprovePlanBacked: false,
  flagMailTo: ["deepak@laserpowerinfra.com", "sambhu@laserpowerinfra.com"],
};

export const withDefaults = (v: unknown): DpSettings => {
  const s = (v ?? {}) as Partial<DpSettings>;
  return { ...DEFAULT_SETTINGS, ...s, assemblyDays: { ...DEFAULT_SETTINGS.assemblyDays, ...s.assemblyDays }, defaultLead: { ...DEFAULT_SETTINGS.defaultLead, ...s.defaultLead } };
};

export type LeadRule = { leadDays: number | null; perQty: number | null } | null;

/** Days from order to material at the plant: the master's row, else the default for the group; plus the grace days. null = not known. */
export function leadDays(qty: number, rule: LeadRule, group: string, s: DpSettings): number | null {
  const r = rule?.leadDays != null ? { days: rule.leadDays, perQty: rule.perQty } : s.defaultLead[group];
  if (!r) return null;
  const base = r.perQty ? r.days * Math.max(1, Math.ceil(qty / r.perQty)) : r.days;
  return base + s.graceDays;
}

/** Outer batten fitting days: 1 day per `battenCftPerDay` CFT, rounded up. */
export const fittingDays = (cft: number, s: DpSettings) => (cft > 0 ? Math.ceil(cft / s.battenCftPerDay) : 0);
