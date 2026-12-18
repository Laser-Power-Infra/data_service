// Values the 8 cards share (guides v1, 3.2, 3.3 and rule A), computed from one stored issue. Pure.
import type { Feed, PlanRow } from "../sheet.ts";
import type { Card5Data } from "./data.ts";
import { addDays, asOf, dayIndex, dddDMon, dMon, esc, one, TO_CONFIRM, type Action } from "./html.ts";

export type LoadCode = "BOTTLENECK" | "NO_WORK" | "LOW" | "NORMAL";
export type Shift = "D+N" | "D" | "?" | "";
/** render.py load(): the slowest step of a Card No. 3 issue when none is stored, and its four load texts. */
export const NO3_BOTTLENECK = "Armouring 5";
const NO3_LOAD: Record<LoadCode, string> = { BOTTLENECK: "Slowest step", NO_WORK: "No work", LOW: "Low", NORMAL: "Normal" };
/** MD 02-Dec-26: AB cable laying on Skip 1602 runs the day shift only (render.py DAY_ONLY). */
export const DAY_ONLY = new Set(["Skip 1602"]);
/** render.py shift_code: the shifts of one machine day from its rows' labels – "D" when a row says "Day shift only" and
 * none says "n shifts" (Skip 1602 always), else "D+N"; "" = no job that day. */
export function shiftCode(machine: string, rows: Pick<PlanRow, "qty" | "feedStatus" | "labels">[], wd = false): Shift {
  const rs = rows.filter((r) => r.feedStatus !== "halt" && (r.qty > 0 || wd));
  if (!rs.length) return "";
  if (DAY_ONLY.has(machine)) return "D";
  const labels = rs.flatMap((r) => r.labels ?? []);
  return labels.includes("Day shift only") && !labels.some((l) => l.endsWith("shifts")) ? "D" : "D+N";
}
export type MachineView = {
  seq: number; name: string; grp: string; section: string; shift: string;
  /** Every stored row of the machine in rowNo order (halt rows included). */
  rows: PlanRow[];
  isWd: boolean;
  workDays: Set<string>;
  workingDays: number;
  jobLines: number;
  /** Σ qty 1 dp, or "–" (WD machine, no job). */
  planned: string;
  unit: string;
  qtyByDay: Map<string, number>;
  /** Card No. 3 issues (issue.checks set): the shift of each working day from the row labels. */
  shiftByDay: Map<string, Shift> | null;
  load: LoadCode;
  loadLabel: string;
  /** Men per shift as printed; `menTbc` = "to confirm" (orange). */
  men: string;
  menTbc: boolean;
  feedFrom: string[];
  actions: Action[];
};

export type Model = ReturnType<typeof buildModel>;

/** Day text of a feed: "d Mon", "d Mon–d Mon", or a fixed text as stored. */
const dayText = (f: Feed) => {
  const iso = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? dMon(s) : (s ?? ""));
  const [a, b] = [iso(f.firstDay), iso(f.lastDay)];
  return a && b && a !== b ? `${a}–${b}` : a || b;
};
const isDay = (s?: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** "From · date · stock" cell of one feed (3.2), as the template prints it: "WD14 · same day", "Skip 7 · 27 Nov",
 * "6.00 core km", "43×15×28×2.25 · 2,500 m · Assemble D-1". `jobDay` turns a same-day feed into "same day". */
export const feedFromText = (f: Feed, jobDay?: string) => {
  const dated = isDay(f.firstDay) || isDay(f.lastDay);
  const when = dated && jobDay && f.firstDay === jobDay && (f.lastDay ?? jobDay) === jobDay ? "same day" : dated ? dayText(f) : "";
  return [f.fromMachine, when, f.stockQty != null ? `${f.stockQty.toFixed(2)} ${f.unit ?? ""}`.trim() : "", f.drumName ? `${f.drumName} · ${(f.drumMetres ?? 0).toLocaleString("en-US")} m` : "", dated ? "" : dayText(f)]
    .filter(Boolean)
    .join(" · ");
};

export function buildModel(d: Card5Data) {
  const { issue, jobs, r2 } = d;
  const d0 = issue.d0;
  /** Built by the Card No. 3 planner: rows carry plan.py's labels and the issue its cover checks. */
  const no3 = issue.checks != null;
  const work = jobs.filter((j) => j.qty > 0);
  const periodEnd = issue.periodEnd ?? (work.map((j) => j.day).sort().at(-1) ?? d0);
  const nDays = dayIndex(periodEnd, d0) + 1;
  const days = Array.from({ length: nDays }, (_, i) => addDays(d0, i));
  const label = (k: string, fallback = "") => r2.label.get(k) ?? fallback;
  const lowDays = no3 ? 3 : Number(label("format:lowLoadDays", "3"));
  const byTime = `${dMon(d0)} ${label("format:actionByTime", "08:00")}`;
  const bottleneck = no3 ? (issue.bottleneck ?? NO3_BOTTLENECK) : issue.bottleneck;
  const feedLabel = (code: string) => label(`feed:${code}`, code);
  const actionLabel = (code: string) => label(`action:${code}`, code);
  const owner = (code: string) => r2.owners.get(code) ?? TO_CONFIRM;

  const rowsBy = Map.groupBy(jobs, (j) => j.machine);
  const workDaysOf = (m: string) => new Set((rowsBy.get(m) ?? []).filter((j) => j.qty > 0).map((j) => j.day));

  const machines: MachineView[] = r2.machines.map((c) => {
    const rows = rowsBy.get(c.machine) ?? [];
    const from = d.workDaysFrom[c.machine];
    const isWd = !!from;
    const workDays = isWd ? new Set(from.flatMap((m) => [...workDaysOf(m)])) : workDaysOf(c.machine);
    const live = rows.filter((j) => j.qty > 0);
    const qtyByDay = new Map<string, number>();
    for (const j of live) qtyByDay.set(j.day, (qtyByDay.get(j.day) ?? 0) + j.qty);
    const unit = live[0]?.unit ?? "";
    const byDay = Map.groupBy(rows, (j) => j.day);
    // A WD machine with no row of its own on a working day draws wire for the day shift only (render.py MACH).
    const shiftByDay = no3 ? new Map([...workDays].map((day): [string, Shift] => [day, byDay.has(day) ? shiftCode(c.machine, byDay.get(day)!, isWd) || (isWd ? "D" : "") : isWd ? "D" : ""])) : null;
    const load: LoadCode = c.machine === bottleneck ? "BOTTLENECK" : workDays.size === 0 ? "NO_WORK" : workDays.size <= lowDays ? "LOW" : "NORMAL";
    const menN = d.men[c.machine];
    const men = menN != null ? String(menN) : workDays.size === 0 ? "–" : TO_CONFIRM;
    const feedFrom: string[] = [];
    for (const f of rows.flatMap((j) => j.feeds ?? [])) {
      const v = (f.source === "MACHINE" || f.source === "STOCK_MACHINE") && f.fromMachine ? f.fromMachine : feedLabel(f.source);
      if (!feedFrom.includes(v)) feedFrom.push(v);
    }
    if (!rows.length) feedFrom.push(...c.feedFromIfNoJobs);

    // Rule A (section-card guides): A1 change, A2 FG drum, A3 voltage halt, A4 men, A5 low load. Duplicates removed.
    const actions: Action[] = [];
    const add = (a: Action) => {
      if (!actions.some((x) => x.item === a.item && x.action === a.action && x.by === a.by)) actions.push(a);
    };
    for (const [spec, list] of Map.groupBy(rows.filter((j) => j.change), (j) => j.jobSpec ?? j.job)) {
      const ds = [...new Set(list.map((j) => j.day))];
      add({ item: `${c.machine} · Change to ${spec} · ${ds.length} day(s)`, action: actionLabel("SETUP_CHANGE"), who: owner("SETUP_CHANGE"), by: ds.map(dMon).join(", ") });
    }
    for (const j of rows) for (const f of j.feeds ?? []) if (f.source === "DRUM_YARD")
      add({ item: `${dddDMon(j.day)} · ${j.prodOrder} · ${f.drumName ?? TO_CONFIRM} · ${(f.drumMetres ?? 0).toLocaleString("en-US")} m`, action: actionLabel("ASSEMBLE_FG_DRUM"), who: owner("ASSEMBLE_FG_DRUM"), by: dMon(addDays(j.day, -1)) });
    for (const h of d.issue.halts ?? []) if (h.machine === c.machine) add({ item: `${dddDMon(h.day)} · ${h.note} · ${h.detail}`, action: actionLabel("VOLTAGE_HALT"), who: owner("VOLTAGE_HALT"), by: dMon(h.day) });
    for (const j of rows) if (j.feedStatus === "halt") add({ item: `${dddDMon(j.day)} · ${j.prodOrder}`, action: actionLabel("VOLTAGE_HALT"), who: owner("VOLTAGE_HALT"), by: dMon(j.day) });
    if (men === TO_CONFIRM) add({ item: `${c.machine} · Men per shift`, action: actionLabel("FILL_MEN"), who: owner("FILL_MEN"), by: byTime });
    if (load === "LOW" || load === "NO_WORK") add({ item: `${c.machine} · Labour on non-working days`, action: actionLabel("LABOUR_OTHER_USE"), who: owner("LABOUR_OTHER_USE"), by: byTime });

    return {
      seq: c.seq, name: c.machine, grp: c.grp, section: c.section, shift: c.shift, rows, isWd, workDays,
      workingDays: workDays.size, jobLines: live.length,
      planned: isWd || !live.length ? "–" : one(live.reduce((s, j) => s + j.qty, 0)),
      unit, qtyByDay, shiftByDay, load, loadLabel: no3 ? NO3_LOAD[load] : label(`load:${load}`, load), men, menTbc: men === TO_CONFIRM, feedFrom, actions,
    };
  });

  // Card-level counts (guide 1, section 4).
  const madeFeed = (f: Feed) => f.source === "MACHINE" || f.source === "STOCK_MACHINE";
  // Card No. 2 reference (30-Nov-26): a line fed by any machine, WD wire included, is "from previous machine"; the rest in stock.
  const inStock = work.filter((j) => (j.feeds ?? []).length > 0 && !(j.feeds ?? []).some(madeFeed));
  const drumRows = work.filter((j) => (j.feeds ?? []).some((f) => f.source === "DRUM_YARD"));
  const counts = {
    n: work.length,
    s: inStock.length,
    sameDay: work.filter((j) => (j.feeds ?? []).some((f) => madeFeed(f) && !(f.fromMachine ?? "").startsWith("WD") && f.lastDay === j.day)).length,
    missing: work.filter((j) => !(j.feeds ?? []).length).length,
    working: machines.filter((m) => m.workingDays > 0).length,
    drumLines: drumRows.length,
    drumMachines: [...new Set(drumRows.map((j) => j.machine))],
  };

  return {
    d, issue, d0, periodEnd, nDays, days, machines, bottleneck, counts, byTime, label, feedLabel, actionLabel, owner, no3,
    /** "SFG data as of" (MD 09-Dec-26, A1): the cover checks' time, else the SFG pull of the issue; null = not known. */
    sfgAsOf: (issue.checks?.sfgAsOf ? (asOf(issue.checks.sfgAsOf) ?? issue.checks.sfgAsOf) : null) ?? asOf(issue.s8PulledAt),
    watermark: issue.checks?.withdrawn ? `WITHDRAWN – ${issue.checks.withdrawn.why}` : label("format:watermark", "FOR REVIEW PURPOSE ONLY"),
    /** "Data as of": the SFG pull, "dd-Mon-yy HH:mm"; null = not known. */
    asOf: asOf(issue.s8PulledAt),
    /** Period fields shared by several field blocks. */
    period: { from: d0, to: periodEnd, days: nDays, asOf: issue.s8PulledAt },
    esc,
  };
}
