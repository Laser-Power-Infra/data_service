// Card 2 of 8 – All machines at a glance, in the Card No. 3 layout (2_KGP_All_Machines_at_a_Glance_Card_No3, 08-Dec-26):
// the actions and every machine, then the shifts each working machine runs per day, for labour planning.
import { cardTitle } from "../data.ts";
import { esc, TO_CONFIRM, type Action } from "./html.ts";
import type { MachineView, Model, Shift } from "./model.ts";
import { actionPanel, actionRef, b, C3, chunk, dd, doc, h2, sub, table, td, tr, type PageHead } from "./no3.ts";
import { responsible } from "./summary.ts";

const MACHINE_ROWS = 17;
const GRID_FIRST = 21;
const GRID_ROWS = 30;

/** The shifts `mv` runs on `day`, "" = off. A Card No. 3 issue reads it per day from the row labels (render.py
 * shift_code); an older issue gives every working day the machine's R2 shift ("?" = an R2 shift the card does not know). */
export const shiftOn = (mv: MachineView, day: string): Shift =>
  !mv.workDays.has(day) ? "" : mv.shiftByDay ? (mv.shiftByDay.get(day) ?? "") : mv.shift === "Day + Night" ? "D+N" : mv.shift === "Day" ? "D" : "?";
const SHIFTS = { "D+N": 2, D: 1, "?": 0, "": 0 } as const;

export function renderGlance(m: Model): string {
  const sections = m.d.r2.sections;
  const secNo = (mv: MachineView) => sections.findIndex((s) => s.section === mv.section);
  // Section by section as the issued card lists them; within a section the R2 machine order.
  const machines = m.machines.toSorted((a, c) => secNo(a) - secNo(c));
  const count = (mv: MachineView, s: Shift) => m.days.filter((d) => shiftOn(mv, d) === s).length;

  // The slowest step runs every day; then every Low / No-work machine, and men per shift still to fill.
  const actions: Action[] = [
    ...machines.filter((mv) => mv.load === "BOTTLENECK").map((mv) => ({ item: mv.name, action: m.actionLabel("RUN_BOTTLENECK"), who: sections[secNo(mv)]?.supervisors ?? TO_CONFIRM, by: m.label("by:RUN_BOTTLENECK", TO_CONFIRM) })),
    ...machines.filter((mv) => mv.load === "LOW" || mv.load === "NO_WORK").map((mv) => ({ item: mv.name, action: `${mv.loadLabel} · ${m.actionLabel("LABOUR_OTHER_USE")}`, who: m.owner("LABOUR_OTHER_USE"), by: m.byTime })),
    ...machines.filter((mv) => mv.menTbc).map((mv) => ({ item: `${mv.name} · Men per shift`, action: m.actionLabel("FILL_MEN"), who: m.owner("FILL_MEN"), by: m.byTime })),
  ];

  const load = (mv: MachineView) => (mv.load === "NORMAL" ? esc(mv.loadLabel) : b(mv.loadLabel, mv.load === "BOTTLENECK" ? "cr" : "co"));
  const shift = (mv: MachineView) => {
    const [dn, day] = [count(mv, "D+N"), count(mv, "D")];
    if (count(mv, "?")) return b(TO_CONFIRM, "co");
    if (dn && day) return `${b(`Day shift only ${day} days`, "co")} · D+N ${dn} days`;
    return day ? b("Day shift only", "co") : dn ? "D+N" : "";
  };
  const machinePages = chunk(machines, MACHINE_ROWS).map((list) =>
    table(
      [{ head: "Machine", w: 13.6 }, { head: "Group", w: 11.8 }, { head: "Section", w: 17.1 }, { head: "Working days", w: 13.3, cls: "r" }, { head: "Planned", w: 15.2, cls: "r" }, { head: "Load", w: 14 }, { head: "Shift", w: 15 }],
      list.map((mv) =>
        tr([td(b(mv.name)), td(esc(mv.grp)), td(esc(sections[secNo(mv)]?.title ?? mv.section)), td(`${mv.workingDays} of ${m.nDays}`, "r"), td(esc(mv.planned === "–" ? "–" : `${mv.planned} ${mv.unit}`), "r"), td(load(mv)), td(shift(mv))]),
      ),
    ),
  );

  // Date × working machine; a column as wide as its name needs.
  const working = machines.filter((mv) => mv.workingDays > 0);
  const weight = working.reduce((n, mv) => n + mv.name.length + 3, 0) || 1;
  const cols = [{ head: "Date", w: 6 }, ...working.map((mv) => ({ head: mv.name, w: +((94 * (mv.name.length + 3)) / weight).toFixed(2) }))];
  const cell = (s: Shift) => (s ? td(b(s, s === "D+N" ? "cn" : "co"), "c", `background:${s === "D+N" ? C3.navyTint : C3.orangeTint}`) : td(""));
  const total = tr([td(b("Total shifts", "cn")), ...working.map((mv) => td(b(m.days.reduce((n, d) => n + SHIFTS[shiftOn(mv, d)], 0), "cn"), "c"))], `background:${C3.total}`);
  // Card No. 3 (render.py shift_grid): from the first to the last day a working machine has a job.
  const jobDays = m.days.filter((d) => working.some((mv) => mv.qtyByDay.get(d)));
  const gridDays = m.no3 && jobDays.length ? m.days.filter((d) => d >= jobDays[0] && d <= jobDays.at(-1)!) : m.days;
  const dayRows = gridDays.map((d) => tr([td(b(dd(d))), ...working.map((mv) => cell(shiftOn(mv, d)))]));
  const grids = [dayRows.slice(0, GRID_FIRST), ...(dayRows.length > GRID_FIRST ? chunk(dayRows.slice(GRID_FIRST), GRID_ROWS) : [])].map((rows, i) =>
    table(cols, i ? rows : [total, ...rows], "--ph:1pt;--lh:8.55pt;--fs:7.12pt;--hfs:6.75pt;--pv:.3pt"),
  );
  const gridHead = h2("Shifts per day – for labour planning") + sub("D = day shift only · D+N = day and night shift · blank = off");

  // The grid starts under the last machine rows when that page is not the action page, as issued.
  const share = machinePages.length > 1;
  const bodies = [
    ...machinePages.map((t, i) => (i ? actionRef(1) : actionPanel(actions)) + t + (share && i === machinePages.length - 1 ? gridHead + grids[0] : "")),
    ...grids.slice(share ? 1 : 0).map((g, i) => actionRef(1) + (!share && i === 0 ? gridHead : "") + g),
  ];
  const head: PageHead = { left: "All machines at a glance", forWho: responsible(m), title: "All machines at a glance", label: m.label("page:All machines at a glance") };
  return doc(m, `All machines at a glance – ${cardTitle(m.issue)}`, head, bodies);
}
