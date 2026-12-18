// The Card No. 3 layout (Production_Card_No3_HTML_Parts_1-8, 08-Dec-26): the one stylesheet every card of that issue
// shares, and its page parts – running head, "For:" bar, title, pill, tiles, ACTION REQUIRED panel and tables.
// The issued files are fixed-size sheets cut by hand; here a page is a sheet that may grow, and long tables are cut by
// a row count (`chunk`), so nothing is ever clipped.
import { cardTitle } from "../data.ts";
import { ddMonYy } from "../calendar.ts";
import { esc, type Action } from "./html.ts";
import type { Model } from "./model.ts";
import { CARD5_CSS } from "./style.ts";

const FONT = CARD5_CSS.match(/@font-face\{[^}]*\}/g)?.join("") ?? "";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The issued stylesheet as given, but a sheet grows with its content (min-height, nothing hidden). */
export const NO3_CSS = `@page land{size:842.88pt 595.92pt;margin:0}
@page port{size:595.92pt 842.88pt;margin:0}
@page{margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:#e5e7eb;font-family:Roboto,"Helvetica Neue",Arial,sans-serif;color:#1b2430;font-size:8.6pt;line-height:1.25;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{position:relative;background:#fff;margin:12pt auto;padding:20pt 27.7pt;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
@media print{body{background:#fff}.page{margin:0}}
.page.land{page:land;width:842.88pt;min-height:595.92pt}
.page.port{page:port;width:595.92pt;min-height:842.88pt}
.page.port .wm{top:390pt}
.opill{background:#fff;color:#1c3a6b;border:2.2pt solid #1c3a6b;padding:1pt 5pt}
.pill{vertical-align:middle;margin-right:2pt}
tr.ol td:first-child{border-left:2.2pt solid #1c3a6b}tr.ol td:last-child{border-right:2.2pt solid #1c3a6b}
tr.olt td{border-top:2.2pt solid #1c3a6b}tr.olb td{border-bottom:2.2pt solid #1c3a6b}
.wm{position:absolute;left:0;right:0;top:250pt;text-align:center;transform:rotate(-17deg);font-size:44pt;font-weight:700;color:rgba(28,58,107,.07);pointer-events:none;white-space:nowrap;letter-spacing:1pt;z-index:5}
.runhead{display:flex;justify-content:space-between;font-size:8.2pt;font-weight:600;color:#1c3a6b;padding-bottom:5pt;border-bottom:.7pt solid #1c3a6b}
.forbar{background:#1c3a6b;color:#fff;font-size:11.2pt;font-weight:700;padding:3.6pt 8pt;margin-top:4.5pt;min-height:21pt}
h1{font-size:15.6pt;font-weight:600;color:#1c3a6b;margin:3pt 0 0}
h2{font-size:9.7pt;font-weight:600;color:#1c3a6b;margin:6pt 0 2pt}
p.sub{font-size:8.6pt;color:#55606e;margin:1pt 0 4pt}
.pill{display:inline-block;color:#fff;font-weight:700;font-size:8.9pt;padding:2.2pt 6pt;margin:2pt 0 6pt}
.bar{color:#fff;font-weight:700;font-size:9.3pt;padding:3pt 6pt;margin-top:6pt;min-height:17.25pt}
.panel{border:1pt solid;margin-top:6pt}
.panel>.bar{margin-top:0}
.panel>table{margin-top:0}
.tiles{display:flex;gap:5.2pt;margin-top:5pt;margin-bottom:5pt}
.tile.big{border-width:1.5pt;display:flex;align-items:center;justify-content:center}
.tile.big .val{font-size:inherit}
.bar.ctr{text-align:center}
.forbar,.bar,.panel,table,h2{clear:both}
.tile{border:.7pt solid #c9d2de;padding:4pt 5pt}
.tile .lab{font-size:7.1pt;font-weight:600;color:#55606e;text-transform:uppercase;line-height:1.2}
.tile .val{font-size:14.1pt;font-weight:700;color:#1c3a6b;line-height:1.25}
.tile .sub{font-size:7.1pt;color:#55606e}
table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:1pt}
th{background:#1c3a6b;color:#fff;font-weight:600;font-size:var(--hfs,7.8pt);line-height:1.15;text-align:left;padding:0 var(--ph,4pt);height:var(--hh,16.5pt);vertical-align:middle}
td{border:.7pt solid #c9d2de;padding:var(--pv,2pt) var(--ph,4pt);vertical-align:var(--va,top);font-size:var(--fs,8.6pt);line-height:var(--lh,1.2);overflow-wrap:anywhere}
tr{break-inside:avoid}
td.r,th.r{text-align:right}td.c,th.c{text-align:center}
.chip{display:inline-block;border:.7pt solid #1c3a6b;padding:0 3pt;margin:0 2pt 1.5pt 0;border-radius:1.5pt;font-size:7.4pt;white-space:nowrap}
.cb{display:inline-block;border:.8pt solid;vertical-align:middle;background:#fff}
.w4{font-weight:400}.w6{font-weight:600}.w7{font-weight:700}
.cn{color:#1c3a6b}.cr{color:#c0392b}.co{color:#c2410c}.cg{color:#55606e}.cw{color:#fff}.ct{color:#1b2430}`;

/** The issued cards' colours, for inline row and cell backgrounds. */
export const C3 = { navy: "#1c3a6b", red: "#c0392b", orange: "#c2410c", grey: "#55606e", line: "#c9d2de", total: "#dfe7f3", action: "#fff5f2", navyTint: "#e6ecf5", orangeTint: "#fde7d9", green: "#dcfce7", blue: "#dbeafe", yellow: "#fef9c3" } as const;

/** "08 Dec", as the cards print a date. */
export const dd = (d: string) => `${d.slice(8)} ${MON[+d.slice(5, 7) - 1]}`;
/** `list` in runs of `n` (at least one run, so an empty table still gets its page). */
export const chunk = <T>(list: T[], n: number): T[][] => (list.length ? Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n)) : [[]]);

/** Bold (600) text, escaped; `cls` adds a colour class (cn navy · cr red · co orange · cg grey). */
export const b = (text: unknown, cls = "") => `<span class="w6${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
export const h2 = (text: string) => `<h2>${b(text)}</h2>`;
export const sub = (text: string) => `<p class="sub">${esc(text)}</p>`;
/** The label under the title: orange = for action, grey = for information. */
export const pill = (text: string, kind: "action" | "info" = text.startsWith("FOR ACTION") ? "action" : "info") => `<div class="pill" style="background:${kind === "action" ? C3.orange : C3.grey}">${b(text)}</div>`;

export type Col = { head: string; /** Width in % of the table. */ w?: number; cls?: "r" | "c" | "" };
/** One cell: already-built HTML, with an optional class ("r" right · "c" centre) and inline style. */
export const td = (html: string, cls = "", style = "") => `<td${cls ? ` class="${cls}"` : ""}${style ? ` style="${style}"` : ""}>${html}</td>`;
export const tr = (cells: string[], style = "") => `<tr${style ? ` style="${style}"` : ""}>${cells.join("")}</tr>`;
/** A table; `rows` are `tr(...)` strings. `vars` sets the sizes of a dense table, e.g. "--fs:7.12pt;--hfs:6.75pt;--pv:.3pt". */
export const table = (cols: Col[], rows: string[], vars = "") =>
  `<table${vars ? ` style="${vars}"` : ""}>${cols.some((c) => c.w) ? `<colgroup>${cols.map((c) => `<col${c.w ? ` style="width:${c.w}%"` : ""}>`).join("")}</colgroup>` : ""}<thead><tr>${cols
    .map((c) => `<th${c.cls ? ` class="${c.cls}"` : ""}>${esc(c.head)}</th>`)
    .join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;

export type Tile = { lab: string; val: string; sub?: string };
/** One row of tiles, equal widths. */
export const tiles = (list: Tile[]) =>
  `<div class="tiles">${list.map((t) => `<div class="tile" style="flex:1;min-height:51pt"><div class="lab">${esc(t.lab)}</div><div class="val">${esc(t.val)}</div>${t.sub ? `<div class="sub">${esc(t.sub)}</div>` : ""}</div>`).join("")}</div>`;

const ACTION_COLS: Col[] = [{ head: "#", w: 3 }, { head: "Item", w: 26 }, { head: "Action", w: 36 }, { head: "Who", w: 22 }, { head: "By when", w: 13 }];
const actionBar = (suffix = "") => `<div class="bar red" style="background:${C3.red}"><span class="w4">⚠</span>${b(` ACTION REQUIRED – who must act, and by when${suffix}`)}</div>`;
/** The ACTION REQUIRED panel of a card's first page; no rows prints one row "– · None · – · –". */
export const actionPanel = (rows: Action[]) => {
  const list = rows.length ? rows : [{ item: "–", action: "None", who: "–", by: "–" }];
  return `<div class="panel" style="border-color:${C3.red}">${actionBar()}${table(
    ACTION_COLS,
    list.map((a, i) => tr([td(String(i + 1)), td(b(a.item)), td(esc(a.action)), td(b(a.who, "cr")), td(b(a.by))], `background:${C3.action}`)),
  )}</div>`;
};
/** On every later page: the red bar that points back to the page holding the actions. */
export const actionRef = (pageNo: number) => actionBar(` · Page ${pageNo}`);

export type PageHead = {
  orient?: "land" | "port";
  /** Left of the running head, before "· Production Card No. N". */
  left: string;
  /** The "For:" bar, without "For: ". */
  forWho: string;
  title: string;
  /** Line under the title; default the card period. */
  sub?: string;
  /** The label under the title ("FOR ACTION – …" orange, else grey); none when empty. */
  label?: string;
};
/** "08 Dec 2026 – 27 Jan 2027 · 51 days" */
export const periodText = (m: Model) => `${dd(m.d0)} ${m.d0.slice(0, 4)} – ${dd(m.periodEnd)} ${m.periodEnd.slice(0, 4)} · ${m.nDays} days`;

/** The two inputs of the card (MD 09-Dec-26, A1), on every page: "Day 0 09-Dec-26 · SFG data as of 08-Dec-26 19:50". */
export const inputsText = (m: Model) => `Day 0 ${ddMonYy(m.d0)} · SFG data as of ${m.sfgAsOf ?? "to confirm"}`;
/** Right of the running head: plant, issue date, Club & Run read time, then day 0 and the SFG data time. */
export const runheadRight = (m: Model) => {
  const club = m.d.readAt.club;
  // The plant from the card rule set (Poly Park sets format:plant); the Kharagpur rule set has none, so it prints as before.
  return `${esc(m.label("format:plant", "Kharagpur"))} · issued ${ddMonYy(m.d.issue.issueDate)}${club ? ` · Club &amp; Run data ${esc(club)}` : ""} · ${esc(inputsText(m))}`;
};

/** One sheet. `no` of `total` are the card's own page numbers. */
export function page(m: Model, h: PageHead, no: number, total: number, body: string) {
  return `<section class="page ${h.orient ?? "land"}">${m.issue.review ? `<div class="wm">${esc(m.watermark)}</div>` : ""}
<header class="runhead"><span>${esc(h.left)} · ${cardTitle(m.issue)} · Page ${no} of ${total}</span><span>${runheadRight(m)}</span></header>
<div class="forbar">For: ${esc(h.forWho)}</div>
<h1>${b(h.title)}</h1>
${sub(h.sub ?? periodText(m))}
${h.label ? pill(h.label) : ""}
${body}
</section>`;
}

/** A card file from its pages: each body is given its own page number and the total. */
export function doc(m: Model, fileTitle: string, head: PageHead, bodies: (string | { head: Partial<PageHead>; body: string })[]) {
  const pages = bodies.map((x, i) => (typeof x === "string" ? page(m, head, i + 1, bodies.length, x) : page(m, { ...head, ...x.head }, i + 1, bodies.length, x.body)));
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(fileTitle)}</title>\n<style>\n${FONT}\n${NO3_CSS}\n</style></head><body>\n${pages.join("\n")}\n</body></html>`;
}
