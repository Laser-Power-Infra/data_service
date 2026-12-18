// Plan vs Actual (MD 12-Dec-26, "KGP dashboard – Plan vs Actual with deviation reasons (PROVISIONAL)", logic file
// "KGP_Plan_vs_Actual_Logic_and_Input_12Dec26.md"): per date, what the latest Production Card planned for each machine ·
// order · stage, what was actually produced (SFG dashboard production entry – never Grid), the fixed code, and the reason
// the shift supervisor entered. Values the MD left open (Met limit %, entry time limit, shift end times) are null and
// print blank; a code that needs the Met limit stays blank until it is set. Pure.
import type { PlanRow } from "../sheet.ts";

/** Fixed reason list (logic file 4); a rules version may change it under `pva.reasons`, MD only. */
export const PVA_REASONS: readonly string[] = [
  "No feed from previous machine",
  "Raw material not available",
  "Men short",
  "Machine breakdown",
  "Power cut",
  "Size / setup change took longer",
  "Quality reject / rework",
  "Empty drum not available",
  "Plan changed by MD",
  "Other",
];
/** The reason whose remark is mandatory. */
export const OTHER = "Other";

export type PvaRules = {
  reasons: string[];
  /** Met when achievement % ≥ this; null until the MD sets it. */
  metLimitPct: number | null;
  /** Hours after shift end that entry stays open; null = never locks (MD to set). */
  entryLimitH: number | null;
  /** Shift end "HH:mm" plant time, D and N; null until set (needed only for the lock and the escalation). */
  shiftEnd: { D: string | null; N: string | null };
  /** Section head → MD after this many hours (same as the Control Tower). */
  escalationH: number;
};

export const PVA_DEFAULTS: PvaRules = { reasons: [...PVA_REASONS], metLimitPct: null, entryLimitH: null, shiftEnd: { D: null, N: null }, escalationH: 4 };

/** The defaults with whatever a rules version sets under `pva`. */
export function pvaRules(rules: unknown): PvaRules {
  const o = (rules && typeof rules === "object" ? (rules as { pva?: Partial<PvaRules> }).pva : null) ?? {};
  return { ...PVA_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as PvaRules;
}

export type Shift = "D" | "N";
export type PvaCode = "Met" | "Short" | "Not run" | "Extra" | "Not in plan" | "";

/** Logic file 3. `actual` null = source not connected → blank. With no Met limit only the codes that need none are given. */
export function codeOf(plan: number, actual: number | null, metLimitPct: number | null): PvaCode {
  if (actual === null) return "";
  if (plan <= 0) return actual > 0 ? "Not in plan" : "";
  if (actual <= 0) return "Not run";
  if (actual > plan) return "Extra";
  if (actual === plan) return "Met";
  if (metLimitPct === null) return "";
  return (actual / plan) * 100 >= metLimitPct ? "Met" : "Short";
}
export const needsReason = (c: PvaCode) => c === "Short" || c === "Not run" || c === "Not in plan";
export const pctOf = (plan: number, actual: number | null) => (actual === null || plan <= 0 ? null : (actual / plan) * 100);

export type PlanLine = { machine: string; section: string; prodOrder: string; stage: string; what: string; plan: number; unit: string };
export type ActualLine = { machine: string; prodOrder: string; stage: string; shift: Shift; qty: number };
export type Reason = { day: string; shift: Shift; machine: string; prodOrder: string; stage: string; reason: string; remark: string; enteredBy: string; enteredAt: Date };
export type PvaRow = PlanLine & { actual: number | null; diff: number | null; pct: number | null; code: PvaCode; needs: boolean; reason: Reason | null; pending: boolean };

const key = (r: { machine: string; prodOrder: string; stage: string }) => `${r.machine}|${r.prodOrder}|${r.stage}`;

/** The card's plan for one date: its jobs of that day, summed per machine · order · stage (halted jobs plan nothing). */
export function planLines(jobs: PlanRow[], day: string, sectionOf: (machine: string) => string): PlanLine[] {
  const by = new Map<string, PlanLine>();
  for (const j of jobs) {
    if (j.day !== day || !(j.qty > 0) || j.feedStatus === "halt") continue;
    const k = key({ machine: j.machine, prodOrder: j.prodOrder, stage: j.process });
    const was = by.get(k);
    if (was) was.plan += j.qty;
    else by.set(k, { machine: j.machine, section: sectionOf(j.machine), prodOrder: j.prodOrder, stage: j.process, what: [j.partyCable, j.process].filter(Boolean).join(" · "), plan: j.qty, unit: j.unit });
  }
  return [...by.values()];
}

/**
 * One date compared: every planned line with its actual (both shifts added; the plan is per day) and code, plus the lines
 * produced but not planned. `actual` null = source not connected: every actual and code blank, no reason asked.
 */
export function compareDay(plan: PlanLine[], actual: ActualLine[] | null, reasons: Reason[], metLimitPct: number | null, sectionOf: (machine: string) => string): PvaRow[] {
  const act = new Map<string, number>();
  for (const a of actual ?? []) act.set(key(a), (act.get(key(a)) ?? 0) + a.qty);
  const why = new Map(reasons.map((r) => [key(r), r]));
  const row = (p: PlanLine): PvaRow => {
    const a = actual === null ? null : (act.get(key(p)) ?? 0);
    const code = codeOf(p.plan, a, metLimitPct);
    const reason = why.get(key(p)) ?? null;
    return { ...p, actual: a, diff: a === null ? null : a - p.plan, pct: pctOf(p.plan, a), code, needs: needsReason(code), reason, pending: needsReason(code) && !reason };
  };
  const planned = new Set(plan.map(key));
  const extra: PlanLine[] = [];
  for (const a of actual ?? []) {
    if (planned.has(key(a)) || extra.some((e) => key(e) === key(a))) continue;
    extra.push({ machine: a.machine, section: sectionOf(a.machine), prodOrder: a.prodOrder, stage: a.stage, what: a.stage, plan: 0, unit: "" });
  }
  return [...plan, ...extra].map(row).sort((x, y) => x.machine.localeCompare(y.machine) || x.prodOrder.localeCompare(y.prodOrder) || x.stage.localeCompare(y.stage));
}

export type MachineDay = { machine: string; section: string; plan: number; actual: number | null; diff: number | null; pct: number | null; mtdPct: number | null; code: PvaCode; pending: number; unit: string };

/** Machine-wise day rows (Σ of its rows) with month-to-date % (Σ actual ÷ Σ plan from the 1st, `month` = the month's rows so far). */
export function machineDays(rows: PvaRow[], month: PvaRow[], metLimitPct: number | null): MachineDay[] {
  const mtd = new Map<string, { plan: number; actual: number | null }>();
  for (const r of month) {
    const m = mtd.get(r.machine) ?? { plan: 0, actual: null };
    m.plan += r.plan;
    if (r.actual !== null) m.actual = (m.actual ?? 0) + r.actual;
    mtd.set(r.machine, m);
  }
  return [...Map.groupBy(rows, (r) => r.machine)].map(([machine, rs]) => {
    const plan = rs.reduce((s, r) => s + r.plan, 0);
    const actual = rs.some((r) => r.actual !== null) ? rs.reduce((s, r) => s + (r.actual ?? 0), 0) : null;
    const m = mtd.get(machine);
    return { machine, section: rs[0].section, plan, actual, diff: actual === null ? null : actual - plan, pct: pctOf(plan, actual), mtdPct: m ? pctOf(m.plan, m.actual) : null, code: codeOf(plan, actual, metLimitPct), pending: rs.filter((r) => r.pending).length, unit: rs.find((r) => r.unit)?.unit ?? "" };
  });
}

/** The unit most rows of a list are in ("km" on a normal day; WD wire is kg) – totals add only rows in it. */
export function mainUnit(rows: { unit: string }[]): string {
  const n = new Map<string, number>();
  for (const r of rows) if (r.unit) n.set(r.unit, (n.get(r.unit) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}
/** The rows a total may add: those in the main unit (or with none, e.g. not in plan). */
export const inUnit = <T extends { unit: string }>(rows: T[], unit = mainUnit(rows)) => rows.filter((r) => !r.unit || r.unit === unit);

export type ReasonSum = { reason: string; times: number; qtyLost: number; machineDays: number; machines: string[] };

/** Page 2 reason table: times, qty lost = Σ (plan − actual) of rows with that reason, machine-days, machines. */
export function reasonSummary(days: { day: string; rows: PvaRow[] }[], reasons: string[]): ReasonSum[] {
  const unit = mainUnit(days.flatMap((d) => d.rows));
  return reasons.map((reason) => {
    const hits = days.flatMap((d) => inUnit(d.rows, unit).filter((r) => r.reason?.reason === reason).map((r) => ({ day: d.day, r })));
    return {
      reason,
      times: hits.length,
      qtyLost: hits.reduce((s, { r }) => s + Math.max(0, r.plan - (r.actual ?? 0)), 0),
      machineDays: new Set(hits.map(({ day, r }) => `${day}|${r.machine}`)).size,
      machines: [...new Set(hits.map(({ r }) => r.machine))].sort(),
    };
  });
}

export type TrendDay = { day: string; plan: number; actual: number | null; pct: number | null; short: number; entered: number; pending: number };

/** Page 2 date-wise trend. */
export function trend(days: { day: string; rows: PvaRow[] }[]): TrendDay[] {
  const unit = mainUnit(days.flatMap((d) => d.rows));
  return days.map(({ day, rows: all }) => {
    const rows = inUnit(all, unit);
    const plan = rows.reduce((s, r) => s + r.plan, 0);
    const actual = rows.some((r) => r.actual !== null) ? rows.reduce((s, r) => s + (r.actual ?? 0), 0) : null;
    return { day, plan, actual, pct: pctOf(plan, actual), short: rows.filter((r) => r.needs).length, entered: rows.filter((r) => r.needs && r.reason).length, pending: rows.filter((r) => r.pending).length };
  });
}

/** When entry for a date · shift locks (UTC), from the shift end and the entry limit; null = open (either not set). */
export function lockAt(day: string, shift: Shift, rules: Pick<PvaRules, "shiftEnd" | "entryLimitH">): Date | null {
  const end = rules.shiftEnd[shift];
  if (rules.entryLimitH === null || !end || !/^\d{2}:\d{2}$/.test(end)) return null;
  const t = new Date(`${day}T${end}:00+05:30`);
  if (shift === "N" && +end.slice(0, 2) < 12) t.setUTCDate(t.getUTCDate() + 1); // the night shift ends the next morning
  return new Date(t.getTime() + rules.entryLimitH * 3_600_000);
}

/** Whether `machine` is one of a supervisor's machines ("*" = all; else exact name or name prefix, e.g. "Extruder"). */
export const hasMachine = (list: string[], machine: string) => list.includes("*") || list.some((p) => p && machine.toLowerCase().startsWith(p.toLowerCase()));

/** Today's date in plant time (IST), yyyy-mm-dd. */
export const istDay = (d = new Date()) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
