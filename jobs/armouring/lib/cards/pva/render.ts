// Plan vs Actual card (MD 12-Dec-26, template "KGP_Plan_vs_Actual_template.html"): page 1 "Plan vs Actual – <date>"
// (machine-wise day table, order-wise table with code, reason, remark, entered by), page 2 "Deviation reasons – period
// summary" (reason table and date-wise trend). Prints "PROVISIONAL" in the title and top line until the MD approves the
// final version. Values with no source yet print blank. Only source values, fixed formulas and the supervisor's own
// remark – no written text. Pure.
import { PLANTS, type PlantId } from "../../plants.ts";
import { dmy, esc, num, CSS } from "../parts/render.ts";
import { istStamp } from "../v5/data.ts";
import { inUnit, machineDays, mainUnit, reasonSummary, trend, type PvaRow, type PvaRules } from "./logic.ts";

export type PvaCardInput = {
  /** Plant of the card, named on the page header; unset = Kharagpur. */
  plant?: PlantId;
  day: string;
  cardNo: number | null;
  /** Review / withdrawn mark of the card the plan comes from; null = none. */
  watermark: string | null;
  /** When the actual source was read; null = blank (not connected). */
  actualAt: string | null;
  rows: PvaRow[];
  /** The month's rows up to `day`, for month-to-date %. */
  month: PvaRow[];
  /** The running card's dates up to `day`, for page 2. */
  period: { day: string; rows: PvaRow[] }[];
  rules: PvaRules;
};

const EXTRA_CSS = `.code{font-weight:800}.met{background:#dcfce7}.short{background:#fee2e2}`;
const pct = (n: number | null) => (n === null ? "" : n.toFixed(1));
const cls = (code: string) => (code === "Met" ? "met code" : code === "Short" || code === "Not run" ? "short code" : "code");
const td = (v: unknown, c = "") => `<td${c ? ` class="${c}"` : ""}>${esc(v)}</td>`;
const head = (cols: string[]) => `<thead><tr>${cols.map((c) => (c.startsWith(">") ? `<th class=n>${esc(c.slice(1))}</th>` : `<th>${esc(c)}</th>`)).join("")}</tr></thead>`;
const blankRows = (n: number, cols: number) => Array.from({ length: n }, () => `<tr>${"<td></td>".repeat(cols)}</tr>`).join("");

export function renderPva(x: PvaCardInput): string {
  const { rules } = x;
  const date = dmy(x.day);
  const byWhen = (h: number | null) => (h === null ? "" : `shift end + ${h} h`);
  const top = (no: number) =>
    `<div class=topl><span>Plan vs Actual (PROVISIONAL) · Production Card No. ${esc(x.cardNo ?? "")} · Page ${no} of 2</span><span>${esc(PLANTS[x.plant ?? "kgp"].place)} · ${esc(date)} · shift D + N · SFG data ${esc(x.actualAt ?? "")}</span></div>`;
  const act = (rows: [string, string, string, string][]) =>
    `<div class=act><div class=ah>⚠ ACTION REQUIRED – who must act, and by when</div><table style="margin:0"><tr><th>#</th><th>Item</th><th>Action</th><th>Who</th><th>By when</th></tr>${rows.map(([i, a, w, b], k) => `<tr><td>${k + 1}</td><td><b>${esc(i)}</b></td><td>${esc(a)}</td><td class=who>${esc(w)}</td><td><b>${esc(b)}</b></td></tr>`).join("")}</table></div>`;
  const wm = x.watermark ? `<div class=wm>${esc(x.watermark)}</div>` : "";
  const prov = `<span class=lab style="background:#1c3a6b">PROVISIONAL</span>`;

  const md = machineDays(x.rows, x.month, rules.metLimitPct);
  // Totals add only the main unit (WD wire is kg, the rest km); a row in another unit shows its unit.
  const unit = mainUnit(x.rows);
  const tot = inUnit(md, unit);
  const qty = (n: number | null, u: string) => (n === null ? "" : u && u !== unit ? `${num(n)} ${u}` : num(n));
  const sum = (f: (r: (typeof md)[number]) => number | null) => (tot.some((r) => f(r) !== null) ? tot.reduce((s, r) => s + (f(r) ?? 0), 0) : null);
  const [tPlan, tAct] = [tot.reduce((s, r) => s + r.plan, 0), sum((r) => r.actual)];
  const month = inUnit(x.month, unit);
  const mtdPlan = month.reduce((s, r) => s + r.plan, 0);
  const mtdAct = month.some((r) => r.actual !== null) ? month.reduce((s, r) => s + (r.actual ?? 0), 0) : null;
  const machineTable =
    `<table>${head(["Machine", "Section", ">Plan", ">Actual", ">Diff", ">Achievement %", ">Month-to-date %", "Code", ">Reasons pending"])}<tbody>` +
    (md.length
      ? md.map((r) => `<tr>${td(r.machine)}${td(r.section)}${td(qty(r.plan, r.unit), "n")}${td(qty(r.actual, r.unit), "n")}${td(qty(r.diff, r.unit), "n")}${td(pct(r.pct), "n")}${td(pct(r.mtdPct), "n")}${td(r.code, cls(r.code))}${td(r.code ? r.pending : "", "n")}</tr>`).join("")
      : blankRows(4, 9)) +
    `<tr class=t><td colspan=2>Total${unit ? ` (${esc(unit)})` : ""}</td>${td(num(tPlan), "n")}${td(num(tAct), "n")}${td(num(tAct === null ? null : tAct - tPlan), "n")}${td(pct(tAct === null || !tPlan ? null : (tAct / tPlan) * 100), "n")}${td(pct(mtdAct === null || !mtdPlan ? null : (mtdAct / mtdPlan) * 100), "n")}<td></td>${td(tAct === null ? "" : md.reduce((s, r) => s + r.pending, 0), "n")}</tr></tbody></table>`;
  const orderTable =
    `<table>${head(["Machine", "Production order", "Party · cable · stage", ">Plan", ">Actual", ">Diff", ">%", "Code", "Reason (dropdown)", "Remark", "Entered by · time"])}<tbody>` +
    (x.rows.length
      ? x.rows
          .map((r) => `<tr>${td(r.machine)}${td(r.prodOrder)}${td(r.what)}${td(qty(r.plan, r.unit), "n")}${td(qty(r.actual, r.unit), "n")}${td(qty(r.diff, r.unit), "n")}${td(pct(r.pct), "n")}${td(r.code, cls(r.code))}${td(r.reason?.reason ?? "")}${td(r.reason?.remark ?? "")}${td(r.reason ? `${r.reason.enteredBy} · ${istStamp(r.reason.enteredAt)}` : "")}</tr>`)
          .join("")
      : blankRows(4, 11)) +
    `</tbody></table>`;
  const p1 =
    `<div class=page>${wm}${top(1)}<div class=for>For: Shift supervisors | Section heads · Mukesh Sharma · Kamlesh Sharma · MD</div><h1>Plan vs Actual – ${esc(date)} ${prov}</h1><div class=lab>FOR ACTION – shift supervisors</div>` +
    act([["Short / Not run rows", "Select reason · remark", "Shift supervisor of the machine", byWhen(rules.entryLimitH)], ["Reason not entered", "Escalate", "Section head → MD", rules.entryLimitH === null ? "" : `+${rules.escalationH} h`]]) +
    `<h3>Machine-wise (day)</h3>${machineTable}<h3>Order-wise – entry by supervisor</h3>${orderTable}<div class=sub>Code: Met (≥ ${esc(rules.metLimitPct ?? "")} %) · Short · Not run · Extra · Not in plan</div></div>`;

  const rs = reasonSummary(x.period, rules.reasons);
  const top1 = [...rs].sort((a, b) => b.times - a.times)[0];
  const reasonTable =
    `<table>${head(["#", "Reason code", ">Times (period)", ">Qty lost", ">Machine-days", "Machines"])}<tbody>` +
    rs.map((r, k) => `<tr>${td(k + 1)}<td><b>${esc(r.reason)}</b></td>${td(r.times || "", "n")}${td(r.times ? num(r.qtyLost) : "", "n")}${td(r.machineDays || "", "n")}${td(r.machines.join(", "))}</tr>`).join("") +
    `<tr class=t><td colspan=2>Total</td>${td(rs.reduce((s, r) => s + r.times, 0), "n")}${td(num(rs.reduce((s, r) => s + r.qtyLost, 0)), "n")}${td(rs.reduce((s, r) => s + r.machineDays, 0), "n")}<td></td></tr></tbody></table>`;
  const tr = trend(x.period);
  const trendTable =
    `<table>${head(["Date", `>Plan${unit ? ` (${unit})` : ""}`, ">Actual", ">Achievement %", ">Rows short", ">Reasons entered", ">Reasons pending"])}<tbody>` +
    (tr.length ? tr.map((d) => `<tr>${td(dmy(d.day))}${td(num(d.plan), "n")}${td(num(d.actual), "n")}${td(pct(d.pct), "n")}${td(d.actual === null ? "" : d.short, "n")}${td(d.actual === null ? "" : d.entered, "n")}${td(d.actual === null ? "" : d.pending, "n")}</tr>`).join("") : blankRows(4, 7)) +
    `</tbody></table>`;
  const src = `<h3>Sources</h3><table class=src>${[
    ["Plan", "Latest Production Card (machine jobs of the date)"],
    ["Actual", "SFG dashboard production entry – never Grid"],
    ["Reason, remark", "Entered in the app by the shift supervisor (login by email ID)"],
    ["Met limit %", rules.metLimitPct === null ? "MD to set" : `${rules.metLimitPct} %`],
    ["Entry time limit", rules.entryLimitH === null ? "MD to set" : `shift end + ${rules.entryLimitH} h`],
  ]
    .map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`)
    .join("")}</table>`;
  const p2 =
    `<div class=pb></div><div class=page>${wm}${top(2)}<div class=for>For: Section heads · Mukesh Sharma · Kamlesh Sharma · MD</div><h1>Deviation reasons – period summary ${prov}</h1><div class=lab>FOR ACTION – section heads · MD</div>` +
    act([[top1 && top1.times ? `Top reason: ${top1.reason}` : "Top reason", "Corrective action · owner", "Section head", top1 && top1.times ? date : ""]]) +
    `<h3>Reason list (fixed dropdown)</h3>${reasonTable}<h3>Date-wise trend</h3>${trendTable}${src}</div>`;
  return `<!doctype html><html><head><meta charset=utf-8><title>Plan vs Actual (PROVISIONAL) ${esc(date)}</title><style>${CSS}${EXTRA_CSS}</style></head><body>${p1}${p2}</body></html>`;
}

/** File name of one date's card: "PvA_KGP_Card_No<n>_<dd-Mon-yy>". */
export const pvaFile = (cardNo: number | null, day: string, plant: PlantId) => `PvA_${PLANTS[plant].code}_Card_No${cardNo ?? "–"}_${dmy(day)}`;
