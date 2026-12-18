// Parts 4–8 in the Card No. 3 layout (Production_Card_No3_HTML_Parts_1-8, 08-Dec-26): per section the process-head card,
// one machine card per working machine and the inspection card. Fixed wording is kept as issued; every value comes from
// the stored issue (plan rows, men) and the R2 tables (sections, machines, rates, labels, owners).
import { cardTitle } from "../data.ts";
import type { PlanRow } from "../sheet.ts";
import { CHECKS } from "./checks.ts";
import { embossingText } from "../embossing.ts";
import { addDays, esc, one, TO_CONFIRM, type Action } from "./html.ts";
import type { MachineView, Model } from "./model.ts";
import { actionPanel, actionRef, b, C3, dd, doc, h2, NO3_CSS, runheadRight, sub, table, td, tr, type Col } from "./no3.ts";
import { CARD5_CSS } from "./style.ts";

type Section = Model["d"]["r2"]["sections"][number];
const FONT = CARD5_CSS.match(/@font-face\{[^}]*\}/g)?.join("") ?? "";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
const live = (rows: PlanRow[]) => rows.filter((j) => j.qty > 0);
/** Qty as the cards print it: 2 dp, thousands ",". */
const qty = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const small = (text: string) => `<span style="font-size:7.2pt">${esc(text)}</span>`;
const cb = (pt = 9.7) => `<span class="cb" style="width:${pt}pt;height:${pt}pt"></span>`;
const tbc = (v: string) => (v === TO_CONFIRM ? b(v, "co") : esc(v));

// ---- values from the plan and R2 ----
const sectionOf = (m: Model, no: number) => {
  const s = m.d.r2.sections.find((x) => x.cardNo === no);
  if (!s) throw new Error(`No card ${no} in the rules`);
  return { s, list: m.machines.filter((mv) => mv.section === s.section).toSorted((a, b) => a.seq - b.seq) };
};
const party = (j: PlanRow) => [j.customer, j.cable].filter((x) => x && x !== "–").join(" · ") || j.partyCable;
const spec = (j: PlanRow) => j.jobSpec ?? j.job;
/** R2 rates of a machine: "40 km/day", "Adani 12 core km/day · Other 11 t Al/day"; "All" prints no condition. */
const rate = (m: Model, mv: MachineView) =>
  m.d.r2.rates.filter((r) => r.machine === mv.name).toSorted((a, b) => a.seq - b.seq).map((r) => [r.condition === "All" ? "" : r.condition, r.value, r.unit].filter(Boolean).join(" ")).join(" · ") || "–";
/** "Section In-charge: … | Supervisor: …" of the For bar: the in-charge from R2 owner SECTION_INCHARGE_<card no> (left out
 * when R2 has none), the supervisors' names from the section's supervisors text. */
const people = (m: Model, s: Section) => {
  const inCharge = m.d.r2.owners.get(`SECTION_INCHARGE_${s.cardNo}`);
  return [inCharge ? `Section In-charge: ${inCharge}` : "", `Supervisor: ${s.supervisors.split(" · ").slice(1).join(" · ") || s.supervisors}`].filter(Boolean).join(" | ");
};

/** Days of mv with a job change: a job whose spec differs from the machine's previous job, or change = true. */
function changeDays(mv: MachineView) {
  const out = new Set<string>();
  let prev: string | null = null;
  for (const j of live(mv.rows)) {
    if (j.change || (prev !== null && spec(j) !== prev)) out.add(j.day);
    prev = spec(j);
  }
  return out;
}

/** To-confirm rows of this issue that name the machine, as actions (who from the row, by the action time). */
const confirms = (m: Model, mv: MachineView): Action[] =>
  m.d.toConfirm
    .filter((t) => t.machine.split(/ · |, /).includes(mv.name))
    .map((t) => ({ item: `${mv.name} · ${t.orderRef}`, action: `${m.actionLabel("CONFIRM")} · ${t.field} · ${t.valueUsed}`, who: t.who, by: m.byTime }));

// ---- 1 For process head ----
type Block = { title: string; cols: Col[]; rows: string[]; /** Height of one row, pt. */ rowPt: number; headPt?: number; vars?: string };
/** Page bodies of tables that follow one another: a table is cut where the sheet is full and goes on, "(continued)", on
 * the next page under the red bar. Heights are estimates in pt (`used` = taken on page 1); a sheet may still grow. */
function flow(first: string, used: number, blocks: Block[], cap = 400) {
  const pages: string[] = [];
  let cur = first;
  let left = cap - used;
  for (const bl of blocks) {
    const head = (bl.title ? 20 : 4) + (bl.headPt ?? 16.5);
    for (let rest = bl.rows, part = 0; rest.length; part++) {
      let n = Math.floor((left - head) / bl.rowPt);
      if (n < Math.min(4, rest.length)) {
        pages.push(cur);
        cur = actionRef(1);
        left = cap;
        n = Math.floor((left - head) / bl.rowPt);
      }
      // "\n" in a column head is its line break.
      cur += (bl.title ? h2(`${bl.title}${part ? " (continued)" : ""}`) : "") + table(bl.cols, rest.slice(0, n), bl.vars).replaceAll("\n", "<br>");
      left -= head + Math.min(n, rest.length) * bl.rowPt;
      rest = rest.slice(n);
    }
  }
  return [...pages, cur];
}

export function renderSectionHead(m: Model, no: number): string {
  const { s, list } = sectionOf(m, no);
  const responsible = m.label(`for:${s.section}`, s.head);
  const max = Number(m.label("format:sectionOverviewMaxActions", "12"));
  const all: Action[] = [{ item: s.title, action: m.actionLabel("RUN_MACHINE_PAGES"), who: s.supervisors, by: m.label("by:RUN_MACHINE_PAGES") }, ...list.flatMap((mv) => [...mv.actions, ...confirms(m, mv)])];
  const acts = all.length > max ? [...all.slice(0, max), { item: `+ ${all.length - max} more`, action: "See machine cards", who: "–", by: "–" }] : all;

  const menSum = (xs: MachineView[]) => (xs.some((x) => x.menTbc) ? b(TO_CONFIRM, "co") : b(xs.reduce((n, x) => n + (Number(x.men) || 0), 0), "cn"));
  const total = (text: string, xs: MachineView[]) => `<tr style="background:${C3.total}"><td colspan="6">${b(`${text} (${xs.length})`, "cn")}</td>${td(menSum(xs), "r")}<td></td></tr>`;
  const machines: Block = {
    title: "",
    cols: [{ head: "Machine", w: 13 }, { head: "Group", w: 12 }, { head: "Section", w: 18 }, { head: "Working days", w: 10, cls: "r" }, { head: "Planned", w: 13, cls: "r" }, { head: "Load", w: 11 }, { head: "Men / shift", w: 10, cls: "r" }, { head: "Shift", w: 13 }],
    rows: [
      ...list.map((mv) =>
        tr([
          td(b(mv.name)), td(esc(mv.grp)), td(esc(mv.section)), td(`${mv.workingDays} of ${m.nDays}`, "r"), td(esc(mv.planned === "–" ? "–" : `${mv.planned} ${mv.unit}`), "r"),
          td(mv.load === "NORMAL" ? esc(mv.loadLabel) : b(mv.loadLabel, mv.load === "BOTTLENECK" ? "cr" : "co")), td(tbc(mv.men), "r"), td(esc(mv.workingDays > 0 ? mv.shift : "")),
        ]),
      ),
      total("Grand total – working machines", list.filter((mv) => mv.workingDays > 0)),
      total("Grand total – all machines", list),
    ],
    rowPt: 15.7,
  };

  // Date-wise: one column per machine with a job line, one total per unit; only days with work.
  // MD 11-Dec-26: a unit's Total only when 2 or more machine columns have that unit (no repeated total); after Armouring 5
  // a column with that day's armour size · order no. (last 3 digits) · cable · km, one line per size.
  const made = list.filter((mv) => !mv.isWd && mv.jobLines > 0);
  const units = uniq(made.map((mv) => mv.unit)).filter((u) => made.filter((mv) => mv.unit === u).length >= 2);
  const sum = (unit: string, of: (mv: MachineView) => number) => made.filter((mv) => mv.unit === unit).reduce((n, mv) => n + of(mv), 0);
  const all0 = (mv: MachineView) => [...mv.qtyByDay.values()].reduce((n, x) => n + x, 0);
  const armSizes = (mv: MachineView, d: string) =>
    [...Map.groupBy(live(mv.rows).filter((j) => j.day === d), (j) => spec(j).replace(/^Armouring · /, "")).entries()]
      .map(([size, js]) => [size, uniq(js.map((j) => j.prodOrder.slice(-3))).join(", "), uniq(js.map((j) => j.cable ?? "")).join(", "), qty(js.reduce((n, j) => n + j.qty, 0))].filter(Boolean).join(" · "))
      .map(esc)
      .join("<br>") || "–";
  const machineCols = (mv: MachineView): Col[] => [{ head: `${mv.name}\n${mv.unit}`, cls: "r" }, ...(mv.name === "Armouring 5" ? [{ head: "Armour size · order · cable · km", w: 26 }] : [])];
  const machineCells = (mv: MachineView, d: string) => [td(mv.qtyByDay.get(d) ? qty(mv.qtyByDay.get(d)!) : "–", "r"), ...(mv.name === "Armouring 5" ? [td(armSizes(mv, d))] : [])];
  const dateWise: Block = {
    title: "Date-wise planned qty",
    cols: [{ head: "Date", w: 9 }, ...made.flatMap(machineCols), ...units.map((u) => ({ head: `Total\n${u}`, cls: "r" as const }))],
    rows: made.length
      ? [
          ...m.days.filter((d) => made.some((mv) => mv.qtyByDay.get(d))).map((d) =>
            tr([td(b(dd(d))), ...made.flatMap((mv) => machineCells(mv, d)), ...units.map((u) => td(b(qty(sum(u, (mv) => mv.qtyByDay.get(d) ?? 0))), "r"))]),
          ),
          tr([td("Grand total"), ...made.flatMap((mv) => [td(qty(all0(mv)), "r"), ...(mv.name === "Armouring 5" ? [td("")] : [])]), ...units.map((u) => td(qty(sum(u, all0)), "r"))]),
        ]
      : [],
    rowPt: 15.7,
    headPt: 26.25,
    vars: "--hh:26.25pt",
  };

  // Item-wise: per machine (by name, as issued) one row per order · item · lot, with its qty and first – last day.
  const itemWise: Block = {
    title: "Item-wise planned qty",
    cols: [{ head: "Machine", w: 9 }, { head: "Production order · MC", w: 13 }, { head: "Party · cable · job", w: 31 }, { head: "Core", w: 17 }, { head: "Lot", w: 6 }, { head: "Planned qty", w: 8, cls: "r" }, { head: "Unit", w: 6 }, { head: "Dates", w: 10 }],
    rows: made
      .toSorted((x, y) => (x.name < y.name ? -1 : 1))
      .flatMap((mv) =>
        [...Map.groupBy(live(mv.rows), (j) => [j.prodOrder, j.mc, party(j), spec(j), j.sizeCore, j.lot, j.unit].join("|")).values()].map((rows) => {
          const j = rows[0];
          const days = rows.map((r) => r.day).sort();
          const [from, to] = [days[0], days.at(-1)!];
          return tr([
            td(b(mv.name)), td(`${esc(j.prodOrder)}${j.mc ? `<br>${small(j.mc)}` : ""}`), td(`${esc(party(j))}<br>${small(spec(j))}`), td(esc(j.sizeCore)), td(esc(j.lot)),
            td(b(qty(rows.reduce((n, r) => n + r.qty, 0))), "r"), td(esc(j.unit)), td(from === to ? dd(from) : `${dd(from)} – ${dd(to)}`),
          ]);
        }),
      ),
    rowPt: 26.2,
  };

  return doc(
    m,
    `${s.title} · ${cardTitle(m.issue)}`,
    { left: s.title, forWho: `Responsible: ${responsible} | ${people(m, s)}`, title: `${s.title} – section card`, label: `FOR ACTION – ${responsible} · shift supervisors` },
    flow(actionPanel(acts), 17 + acts.length * 22, [machines, dateWise, itemWise]),
  );
}

// ---- 2 For machine · 3 For inspection: the portrait sheet ----
type Sheet = { left: string; forWho: string; /** The date box, built HTML. */ tile: string; tileColour?: string; title: string; sub: string; label: string; body: string };
/** A card file of portrait sheets: orange "For:" bar, the date box at the right of the title, navy label. */
function sheets(m: Model, fileTitle: string, list: Sheet[]) {
  const right = runheadRight(m);
  const pages = list.map(
    (p, i) => `<section class="page port">${m.issue.review ? `<div class="wm">${esc(m.watermark)}</div>` : ""}
<header class="runhead" style="font-size:7.6pt;gap:6pt"><span>${esc(p.left)} · ${cardTitle(m.issue)} · Page ${i + 1} of ${list.length}</span><span>${right}</span></header>
<div class="bar ctr" style="background:${C3.orange};font-size:11.5pt;padding:5pt 6pt">For: ${esc(p.forWho)}</div>
<div class="tiles" style="float:right;margin:6pt 0 0"><div class="tile big" style="font-size:16pt;padding:3pt 10pt;border-color:${p.tileColour ?? C3.navy}"><div class="val">${p.tile}</div></div></div>
<h1 style="font-size:19.5pt">${b(p.title)}</h1>
${sub(p.sub)}
<div class="pill" style="background:${C3.navy}">${b(p.label)}</div>
${p.body}
</section>`,
  );
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(fileTitle)}</title>\n<style>\n${FONT}\n${NO3_CSS}\n</style></head><body>\n${pages.join("\n")}\n</body></html>`;
}
const span7 = (text: string, cls: string) => `<span class="w7 ${cls}">${esc(text)}</span>`;
/** Label | value rows without a header row. */
const info = (rows: [string, string][], vars: string) =>
  `<table style="${vars}"><colgroup><col style="width:20.7%"><col></colgroup><tbody>${rows.map(([k, v]) => tr([td(b(k), "", `background:${C3.total}`), td(v)])).join("")}</tbody></table>`;

/** No machine card (Card No. 3, PARTS 1-14): the wire drawing machines run to the machines they feed, Boiler 7 cures what Sioplas 4 made. */
const NO_MACHINE_CARD = new Set(["WD14", "WD17", "Boiler 7"]);
/** Machines with a machine card: every machine of the section with a job line, but the WD machines and Boiler 7. */
export const machineCards = (m: Model, no: number) => sectionOf(m, no).list.filter((mv) => !mv.isWd && !NO_MACHINE_CARD.has(mv.name) && mv.jobLines > 0);

/** mcard.py: one action per row label of the day – "<machine> · <order>", the label (FG drums without "· assemble …"),
 * the shift supervisor, the same date. Duplicates removed. */
const labelActions = (mv: MachineView, rows: PlanRow[], date: string): Action[] => {
  const out: Action[] = [];
  for (const j of rows)
    for (const l of j.labels ?? []) {
      const a = { item: `${mv.name} · ${j.prodOrder}`, action: l.split(" · assemble")[0], who: "Shift supervisor", by: date };
      if (!out.some((x) => x.item === a.item && x.action === a.action)) out.push(a);
    }
  return out;
};

export function renderMachineCard(m: Model, no: number, name: string): string {
  const { s } = sectionOf(m, no);
  const mv = machineCards(m, no).find((x) => x.name === name);
  if (!mv) throw new Error(`No machine card for ${name}`);
  const chg = changeDays(mv);
  const vars = "--fs:9pt;--hfs:8.25pt;--pv:2.5pt";
  const blank = (n: number) => Array.from({ length: n }, () => td(""));
  const list = m.days.map((day): Sheet => {
    const rows = live(mv.rows.filter((j) => j.day === day));
    const date = dd(day);
    const acts: Action[] = [
      { item: mv.name, action: "Run jobs · order below", who: "Machine operator", by: date },
      { item: mv.name, action: "Tick · actual qty · stoppage", who: "Machine operator", by: `${date} · shift end` },
      { item: mv.name, action: "Check · sign · ERP entry", who: "Shift supervisor", by: `${date} · shift end` },
      // A Card No. 3 issue: the row labels; an older issue: job changes and FG drums.
      ...(m.no3
        ? labelActions(mv, rows, date)
        : [
            ...(chg.has(day) ? uniq(rows.map(spec)).map((x) => ({ item: mv.name, action: `${m.actionLabel("SETUP_CHANGE")} · ${x}`, who: m.owner("SETUP_CHANGE"), by: date })) : []),
            ...rows.filter((j) => j.drumNote).map((j) => ({ item: `${mv.name} · ${j.prodOrder}`, action: j.drumNote!, who: m.owner("ASSEMBLE_FG_DRUM"), by: dd(addDays(day, -1)) })),
          ]),
      ...(m.d.issue.halts ?? []).filter((h) => h.machine === mv.name && h.day === day).map((h) => ({ item: `${mv.name} · ${h.note}`, action: `${m.actionLabel("VOLTAGE_HALT")} · ${h.detail}`, who: m.owner("VOLTAGE_HALT"), by: date })),
    ];
    const totals = uniq(rows.map((j) => j.unit)).map((u) => `${qty(rows.filter((j) => j.unit === u).reduce((n, j) => n + j.qty, 0))} ${u}`).join(" · ");
    const jobRows = rows.length
      ? rows.map((j, k) =>
          tr([
            td(String(k + 1)), td(`${b(j.prodOrder)}<br>${small(j.mc)}`), td(`${esc(party(j))}<br>${small([spec(j), j.sizeCore === "–" ? "" : j.sizeCore, `lot ${j.lot}`].filter(Boolean).join(" · "))}`),
            td(`${b(qty(j.qty))} ${esc(j.unit)}`, "r"), td(`${cb()} Yes<br>${cb()} No`), ...blank(2),
          ]),
        )
      : [`<tr><td class="c" colspan="7" style="font-size:11.25pt">${span7("No work", "co")}</td></tr>`];
    return {
      left: `${mv.name} · Machine Card`,
      forWho: `Paste on machine – operator | ${people(m, s)}`,
      tile: rows.length ? span7(`${date} · `, "cn") + span7(`Total ${totals}`, "co") : span7(`${date} · No work`, "co"),
      tileColour: rows.length ? C3.navy : C3.orange,
      title: mv.name,
      sub: `Machine card · ${s.title}`,
      label: "FOR ACTION – machine operator · shift supervisor",
      body: [
        actionPanel(acts),
        info([["Machine group", esc(mv.grp)], ["Rate / limit", tbc(rate(m, mv))], ["Men per shift", tbc(mv.men)], ["Shift", `${cb()} Day ${cb()} Night`]], vars),
        h2(`Jobs planned – ${date}`),
        table([{ head: "#", w: 2.4 }, { head: "Production order · MC", w: 14.8 }, { head: "Party · cable · job", w: 37.5 }, { head: "Planned qty", w: 12.2, cls: "r" }, { head: "Ran?", w: 7.1 }, { head: "Actual qty", w: 13 }, { head: "Drum no.", w: 13 }], jobRows, rows.length ? "--fs:7.5pt;--hfs:8.25pt;--pv:1.4pt" : vars),
        h2("Other item run on this machine"),
        table([{ head: "#", w: 8.6 }, { head: "Production order", w: 45.5 }, { head: "Item", w: 15.8 }, { head: "Qty", w: 15 }, { head: "Drum no.", w: 15.1 }], [1, 2].map((n) => tr([td(String(n)), ...blank(4)], "height:22pt")), vars),
        h2("Stoppage"),
        table([{ head: "Reason", w: 69.9 }, { head: "From", w: 15 }, { head: "To", w: 15.1 }], ["Repair / breakdown", "No material", "No power", "No man", "Setup change", "Other"].map((r) => tr([td(`${cb()} ${r}`), ...blank(2)])), vars),
        table([{ head: "Operator name · sign", w: 48.8 }, { head: "Shift supervisor · sign", w: 51.2 }], [tr(blank(2), "height:27.7pt")], vars),
      ].join("\n"),
    };
  });
  return sheets(m, `${mv.name} · Machine Card · ${cardTitle(m.issue)}`, list);
}

// ---- 3 For inspection ----
/** One job in "Planned today" as the issued inspection cards print it (insp_all.py): Drawing & Conductor order · party ·
 * core; Insulation & Sheath order · party · job · core (none when "–"); Sioplas and Armouring order · party · job · qty;
 * Laying order · party · qty. Party = the customer. */
export function plannedToday(no: number, j: PlanRow) {
  const who = j.customer && j.customer !== "–" ? j.customer : party(j);
  const q = `${one(j.qty)} ${j.unit}`;
  const parts =
    no === 4 ? [j.prodOrder, who, j.sizeCore]
    : no === 5 ? [j.prodOrder, who, spec(j), j.sizeCore === "–" ? "" : j.sizeCore]
    : no === 7 ? [j.prodOrder, who, q]
    : [j.prodOrder, who, spec(j), q];
  return parts.filter(Boolean).join(" · ");
}
/** One page per day per machine of the section that has an inspection checklist (R2 machines.inspection) and works that day. */
export function inspectionPages(m: Model, no: number) {
  const { list } = sectionOf(m, no);
  const review = m.label("format:inspectionReviewTime");
  return m.days.flatMap((day) =>
    list
      .filter((mv) => mv.workDays.has(day) && m.d.r2.machines.find((x) => x.machine === mv.name)?.inspection)
      .map((mv) => ({
        machine: mv.name,
        variant: m.d.r2.machines.find((x) => x.machine === mv.name)!.inspection!,
        date: dd(day),
        reviewBy: `${dd(addDays(day, 1))} · ${review}`,
        ...(mv.isWd
          ? { planLabel: "Feeds", planText: (m.d.workDaysFrom[mv.name] ?? []).filter((x) => m.machines.find((y) => y.name === x)?.workDays.has(day)).join(" · ") }
          : { planLabel: "Planned today", planText: live(mv.rows.filter((j) => j.day === day)).map((j) => plannedToday(no, j)).join(" · ") }),
        emboss: embossLines(m, mv.rows.filter((j) => j.day === day)),
      })),
  );
}

/**
 * Embossing to check on every cable (MD 09-Dec-26, E): each order with an outer sheath job that day, with the GTP
 * Embossing Register's required embossing, sequential length marking and other marking (status where not filled).
 * null = not a card built with the register (issues before it) or no outer sheath that day.
 */
export function embossLines(m: Model, jobs: PlanRow[]): string[] | null {
  const reg = m.issue.checks?.embossing;
  const orders = [...new Set(live(jobs).filter((j) => /outer sheath/i.test(j.job ?? "")).map((j) => j.prodOrder))];
  if (!reg || !orders.length) return null;
  if (reg.problem) return orders.map((o) => `${o}: ${TO_CONFIRM} – ${reg.source} could not be read`);
  return orders.map((o) => `${o}: ${embossingText(reg.orders[o])}`);
}

export function renderInspection(m: Model, no: number): string {
  const { s } = sectionOf(m, no);
  const vars = "--fs:7.85pt;--hfs:8.25pt;--pv:2.4pt;--hh:15.7pt";
  const cols: Col[] = [{ head: "Check", w: 30.4 }, ...["Day · check 1", "Day · check 2", "Night · check 1", "Night · check 2"].map((head) => ({ head, cls: "c" as const }))];
  const x4 = (cell: string) => Array.from({ length: 4 }, () => td(cell));
  const key = (text: string) => td(b(text), "", `background:${C3.total}`);
  const opts = (o: string[]) => o.map((x) => `${cb(8.6)} ${esc(x)}`).join(" ");
  // The QC inspectors of the two shifts: R2 owners QC_DAY and QC_NIGHT.
  const forWho = `Inspection (QC) – Day shift: ${m.owner("QC_DAY")} | Night shift: ${m.owner("QC_NIGHT")}`;
  const list = inspectionPages(m, no).map((pg): Sheet => {
    const checks = (CHECKS[pg.variant] ?? []).map((c) =>
      c.length === 1 ? `<tr style="background:${C3.total}"><td colspan="5">${b(c[0], "cn")}</td></tr>` : tr([key(c[0]), ...x4(c[1] === "m" ? b(pg.machine) : typeof c[1] === "string" ? "" : opts(c[1]))]),
    );
    return {
      left: `${pg.machine} · Inspection Card · ${s.title}`,
      forWho,
      tile: span7(pg.date, "cn"),
      title: pg.machine,
      sub: `Inspection card · ${pg.variant}`,
      label: "FOR ACTION – QC inspector · QC head",
      body: [
        actionPanel([
          { item: pg.machine, action: "Check · 2 times per shift · fill all rows", who: "QC inspector on shift", by: `${pg.date} · each shift` },
          { item: pg.machine, action: "Not OK · stop · inform shift supervisor", who: "QC inspector on shift", by: "Same time" },
          { item: pg.machine, action: "Review · sign", who: "QC head", by: pg.reviewBy },
        ]),
        `<p class="sub" style="margin-top:5pt">${b(`${pg.planLabel}:`, "ct")}<span class="ct"> ${esc(pg.planText || "–")}</span></p>`,
        ...(pg.emboss ? [`<p class="sub" style="margin-top:3pt">${b("Embossing – check on every cable (GTP) · preview, layout awaiting MD OK:", "ct")}</p>${pg.emboss.map((x) => `<p class="sub ct" style="margin-left:6pt">${esc(x)}</p>`).join("")}`] : []),
        table(cols, checks, vars),
        table(cols, [tr([key("Time (hh:mm)"), ...x4("")]), tr([key("Result"), ...x4(opts(["OK", "Not OK"]))]), tr([key("QC inspector name · sign"), ...x4("")])], `${vars};--pv:3pt`),
      ].join("\n"),
    };
  });
  return sheets(m, `Inspection Card · ${s.title} · ${cardTitle(m.issue)}`, list);
}

const ddMon = (d: string) => `${+d.slice(8)}${MON[+d.slice(5, 7) - 1]}`;
/** PDF names as the issued files: "1_Machine_Card_Skip_12-7-1_Card_No3", "Inspection_Card_Drawing_Conductor_04Dec-16Jan_Card_No3". */
export function no2File(m: Model, no: number, view: "machine" | "insp", name = "") {
  const { s } = sectionOf(m, no);
  const n = m.issue.cardNo ?? "–";
  if (view === "machine") return `${machineCards(m, no).findIndex((x) => x.name === name) + 1}_Machine_Card_${name.replace(/[()]/g, "").replaceAll("+", "-").replaceAll(" ", "_")}_Card_No${n}`;
  return `Inspection_Card_${s.fileKey}_${ddMon(m.d0)}-${ddMon(m.periodEnd)}_Card_No${n}`;
}
