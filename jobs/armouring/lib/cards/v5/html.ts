// Parts every page of the 8 cards shares (guides v1, 5.0 and 6): the template CSS as given, the page frame, field block,
// action box and table helpers. Fixed code only: the same issue always gives the same page.
import { addDays, dayIndex, dMon } from "../calendar.ts";
import type { Day } from "../sheet.ts";
import { CARD5_CSS } from "./style.ts";

export const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** kg: 0 dp, thousands ",". */
export const kg = (n: number) => Math.round(n).toLocaleString("en-US");
export const one = (n: number) => n.toFixed(1);
export const two = (n: number) => n.toFixed(2);
export const TO_CONFIRM = "to confirm";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const utc = (d: Day) => new Date(`${d}T00:00:00Z`);
/** "27 Nov 2026" */
export const dMonY = (d: Day) => `${dMon(d)} ${d.slice(0, 4)}`;
/** "Fri 27 Nov" */
export const dddDMon = (d: Day) => `${WD[utc(d).getUTCDay()]} ${dMon(d)}`;
export const weekday = (d: Day) => utc(d).getUTCDay();
export { addDays, dayIndex, dMon };
/** "26-Nov-26 15:23" from the stored pull time "2026-11-26 15:23 IST". */
export const asOf = (s: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/.exec(s ?? "");
  return m ? `${m[3]}-${MON[+m[2] - 1]}-${m[1].slice(2)} ${m[4]}` : null;
};
/** A missing value shows "to confirm" in orange (ground rule 5). */
export const orTbc = (v: string | null | undefined) => (v == null || v === "" ? `<span class=att>${TO_CONFIRM}</span>` : esc(v));

export type Cell = [label: string, value: string, att?: boolean];
/** div.kv: label | value cells, 6 per row. Values are already-escaped HTML. */
export const kv = (section: string, cells: Cell[]) =>
  `<div class=kv data-section='${section}' style='grid-template-columns:repeat(6,1fr)'>${cells.map(([l, v, att]) => `<div><b>${esc(l)}</b><span class='${att ? "att" : ""}'>${v}</span></div>`).join("")}</div>`;

export type Action = { item: string; action: string; who: string; by: string };
/** ACTION REQUIRED box; no rows prints one row "– · None · – · –". */
export const actbox = (rows: Action[]) => {
  const list = rows.length ? rows : [{ item: "–", action: "None", who: "–", by: "–" }];
  return `<div class=actbox data-section='action'><div class=t>ACTION REQUIRED – who must act, and by when</div><table><thead><tr><th style='width:34%'>Item</th><th>Action</th><th style='width:18%'>Who</th><th style='width:13%'>By when</th></tr></thead><tbody>${list
    .map((r) => `<tr><td>${esc(r.item)}</td><td class=att>${esc(r.action)}</td><td>${esc(r.who)}</td><td>${esc(r.by)}</td></tr>`)
    .join("")}</tbody></table></div>`;
};

export type Col = { head: string; cls?: string; style?: string };
/** A table with the "(continued)" row and its header; `body` is the already-built tbody HTML. */
export const table = (section: string, name: string, cols: Col[], body: string, cls = "", colgroup = "") =>
  `<table class='${cls}' data-section='${section}'>${colgroup}<thead><tr class=cont><th colspan=${cols.length}>${esc(name)} (continued)</th></tr><tr>${cols
    .map((c) => `<th class='${c.cls ?? ""}'${c.style ? ` style='${c.style}'` : ""}>${c.head}</th>`)
    .join("")}</tr></thead>${body}</table>`;
/** One row; cells are [html, class]. */
export const tr = (cells: [string, string?][]) => `<tr>${cells.map(([v, c]) => `<td class='${c ?? ""}'>${v}</td>`).join("")}</tr>`;
export const h3 = (t: string) => `<h3>${esc(t)}</h3>`;
/** Tag: "" blue outline · "s" orange outline · "f" filled orange · "p" filled blue. */
export const tag = (t: string, kind: "" | "s" | "f" | "p" = "") => `<span class='tag${kind ? ` ${kind}` : ""}'>${esc(t)}</span>`;
export const BOX = "<span class=box></span>";

export type Page = { title: string; label: string; headCls?: "" | "bn" | "low"; chips?: string; body: string };
/** The whole card file: every page a `section.page` with the top line, head band, chips and watermark. */
export function doc(cardName: string, cardNo: number | null, review: boolean, watermark: string, pages: Page[]) {
  const no = `Production Card No. ${cardNo ?? "–"}`;
  const top = `${cardName} · ${no}`;
  const body = pages
    .map((p, i) => {
      const at = `Page ${i + 1} of ${pages.length}`;
      const chip = p.label.startsWith("FOR ACTION") ? "act" : "info";
      return `<section class=page style='--top:${esc(JSON.stringify(`${top} · ${at}`))}'>${review ? `<div class=wm>${esc(watermark)}</div>` : ""}<div class=topline><span>${esc(top)}</span><span>${at}</span></div><div class='head ${p.headCls ?? ""}'><h1>${esc(p.title)}</h1>${p.chips ?? ""}<span class='chip solid'>${esc(no)}</span><span class='chip ${chip}'>${esc(p.label)}</span></div>${p.body}</section>`;
    })
    .join("\n");
  return `<!DOCTYPE html><html><head><meta charset=utf-8><title>${esc(top)}</title><style>${CARD5_CSS}</style></head><body>\n${body}\n</body></html>`;
}
