// Parts 10–15 of the Production Card (MD 12-Dec-26, templates "10_KGP_SFG_Transfer_template.html" … "15_KGP_FG_Transfer_
// template.html"): made with every Production Card No. n from the MD's templates. A value whose source is not connected
// yet prints blank (logic file: "no number, no text"); the card fills itself once the source is connected. Only source
// values, fixed-formula numbers and fixed labels – no written text. Pure: the caller passes what was read.
import { forPlant, PLANTS, type PlantId } from "../../plants.ts";
import type { PlanRow } from "../sheet.ts";
import type { Tables } from "../sources.ts";
import type { PartDefaults, Route } from "./defaults.ts";
import { isKgp, machineKey, machineOf, type Live } from "./sfg-live.ts";

export type PartHeader = {
  cardNo: number | null;
  issueDate: string; // yyyy-mm-dd
  rev: number;
  /** Club & Run data time as the cards print it ("12-Dec-26 18:40"); null = blank. */
  dataTime: string | null;
  d0: string;
  periodEnd: string | null;
  /** Review / withdrawn mark, printed across every page; null = none. */
  watermark: string | null;
  /** Plant of the card: its name on the page header and titles; unset = Kharagpur. */
  plant?: PlantId;
};
export type PartInput = {
  header: PartHeader;
  defaults: PartDefaults;
  jobs: PlanRow[];
  /** The SFG pull the card was planned from (source snapshot); null when the issue has none. */
  tables: Pick<Tables, "sfgOrders" | "lines" | "drums" | "bom"> | null;
  /** Men per shift the card planned, by machine (the cards' own men table); absent = blank. */
  men?: Record<string, number | null>;
  /** Stock movement read live from the remote SFG (Kharagpur only); null / absent = those fields blank. */
  live?: Live | null;
  /** When that SFG pull was read, "dd-Mon-yy HH:mm"; null = blank. */
  sfgAt: string | null;
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dmy = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}-${MON[+d.slice(5, 7) - 1]}-${d.slice(2, 4)}` : "");
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const num = (n: number | null | undefined, dp = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "" : n.toFixed(dp));

// The templates' own style sheet (identical in the six templates), plus the watermark of the other cards.
export const CSS = `@page{size:A4 landscape;margin:9mm}*{box-sizing:border-box}body{font-family:Roboto,Arial,sans-serif;color:#1b2430;font-size:11.5px;margin:0;background:#fff}
.page{position:relative;padding:4px 2px 10px}.pb{break-before:page;page-break-before:always}
.wm{position:absolute;top:42%;left:0;right:0;text-align:center;font-size:54px;font-weight:900;color:rgba(28,58,107,.07);transform:rotate(-12deg);pointer-events:none;z-index:0}
.topl{display:flex;justify-content:space-between;border-bottom:2px solid #1c3a6b;padding-bottom:4px;margin-bottom:6px;font-size:11px;color:#1c3a6b;font-weight:700}
.for{background:#1c3a6b;color:#fff;font-weight:900;font-size:15px;padding:5px 10px;margin-bottom:5px}
h1{font-size:21px;margin:2px 0;color:#1c3a6b}.sub{font-size:11.5px;color:#55606e;margin-bottom:5px}
.lab{display:inline-block;font-weight:800;font-size:12px;padding:3px 8px;color:#fff;background:#c2410c;margin:2px 0 6px}
.act{border:2px solid #c0392b;margin:4px 0 8px}.ah{background:#c0392b;color:#fff;font-weight:800;padding:4px 8px;font-size:12.5px}
table{width:100%;border-collapse:collapse;margin:3px 0 8px;position:relative;z-index:1}th{background:#1c3a6b;color:#fff;text-align:left;padding:4px 5px;font-size:10.5px}
td{border:1px solid #c9d2de;padding:3px 5px;vertical-align:top;height:20px}.act td{background:#fff5f2}thead{display:table-header-group}tr{break-inside:avoid}
.n{text-align:right}.t td{background:#dfe7f3;font-weight:900}h3{color:#1c3a6b;margin:8px 0 3px}
.src td:first-child{background:#dfe7f3;font-weight:700;width:230px}.who{color:#c0392b;font-weight:800}
.tiles{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin:4px 0 6px}.tile{border:1px solid #c9d2de;padding:6px}
.tile .k{font-size:9.5px;color:#55606e;font-weight:700;text-transform:uppercase}.tile .v{font-size:16px;font-weight:900;color:#1c3a6b}.tile .s{font-size:9.5px;color:#55606e}
.red{color:#c0392b;font-weight:800}`;

type Action = [item: string, action: string, who: string, by: string];
const td = (v: unknown, cls = "") => `<td${cls ? ` class=${cls}` : ""}>${esc(v)}</td>`;
const ths = (cols: string[]) => `<thead><tr>${cols.map((c) => (c.startsWith(">") ? `<th class=n>${esc(c.slice(1))}</th>` : `<th>${esc(c)}</th>`)).join("")}</tr></thead>`;

/** A data table: header (">" = number column), rows, `blank` empty rows when there are none, optional total row. */
function table(cols: string[], rows: string[][], blank = 2, total?: string[]) {
  const n = cols.map((c) => c.startsWith(">"));
  const line = (r: string[]) => `<tr>${r.map((v, i) => td(v, n[i] ? "n" : "")).join("")}</tr>`;
  const body = rows.length ? rows.map(line) : Array.from({ length: blank }, () => line(cols.map(() => "")));
  const tot = total ? `<tr class=t>${total.map((v, i) => td(v, n[i] ? "n" : "")).join("")}</tr>` : "";
  return `<table>${ths(cols)}<tbody>${body.join("")}${tot}</tbody></table>`;
}
const sources = (rows: [string, string][]) => `<h3>Sources</h3><table class=src>${rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>`;

function page(h: PartHeader, part: string, no: number, of: number, forBar: string, title: string, label: string, actions: Action[], body: string, sub = "") {
  const top = `<div class=topl><span>${esc(part)} · Production Card No. ${esc(h.cardNo ?? "")} · Page ${no} of ${of}</span><span>${esc(PLANTS[h.plant ?? "kgp"].place)} · issued ${esc(dmy(h.issueDate))} · Rev ${esc(h.rev)} · Club &amp; Run data ${esc(h.dataTime ?? "")}</span></div>`;
  const act = `<div class=act><div class=ah>⚠ ACTION REQUIRED – who must act, and by when</div><table style="margin:0"><tr><th>#</th><th>Item</th><th>Action</th><th>Who</th><th>By when</th></tr>${actions.map(([i, a, w, b], k) => `<tr><td>${k + 1}</td><td><b>${esc(i)}</b></td><td>${esc(a)}</td><td class=who>${esc(w)}</td><td><b>${esc(b)}</b></td></tr>`).join("")}</table></div>`;
  return `${no > 1 ? "<div class=pb></div>" : ""}<div class=page>${h.watermark ? `<div class=wm>${esc(h.watermark)}</div>` : ""}${top}<div class=for>${esc(forBar)}</div><h1>${esc(title)}</h1>${sub ? `<div class=sub>${esc(sub)}</div>` : ""}<div class=lab>${esc(label)}</div>${act}${body}</div>`;
}
const doc = (title: string, pages: string[]) => `<!doctype html><html><head><meta charset=utf-8><title>${esc(title)}</title><style>${CSS}</style></head><body>${pages.join("")}</body></html>`;
const period = (h: PartHeader) => `${dmy(h.d0)} to ${dmy(h.periodEnd ?? h.d0)}`;

/** The route of a move between two machines of the card, by the route table (prefix match on the machine name). */
export function routeOf(routes: Route[], from: string, to: string): Route | null {
  const hit = (list: string[], m: string) => list.some((p) => m.toLowerCase().startsWith(p.toLowerCase()));
  return routes.find((r) => hit(r.fromMachines, from) && hit(r.toMachines, to)) ?? null;
}

export type Move = { day: string; from: string; to: string; prodOrder: string; what: string; qty: number; unit: string; drums: number | null; handling: string };

/** Part 10 planned moves: every card job fed from another machine's job (feed check). Drums stay blank until the take-up drum length is connected. */
export function plannedMoves(jobs: PlanRow[], routes: Route[]): Move[] {
  const out: Move[] = [];
  for (const j of jobs)
    for (const f of j.feeds ?? []) {
      if (f.source !== "MACHINE" && f.source !== "STOCK_MACHINE") continue;
      if (!f.fromMachine || f.fromMachine === j.machine) continue;
      out.push({ day: j.day, from: f.fromMachine, to: j.machine, prodOrder: j.prodOrder, what: [j.partyCable, j.process].filter(Boolean).join(" · "), qty: j.qty, unit: j.unit, drums: null, handling: routeOf(routes, f.fromMachine, j.machine)?.handling ?? "" });
    }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.from.localeCompare(b.from));
}

const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

/** The route a machine's moves count for: the route naming that very machine first ("MS-11" → MS-11 → Sioplas 4), else one naming its kind ("MS-"). */
export function routeOfMachine(routes: Route[], godown: string): number {
  const g = machineOf(godown);
  if (!g) return -1;
  const score = (p: string) => { const m = machineOf(p); return !m || m.kind !== g.kind ? 0 : m.no === null ? 1 : m.no === g.no ? 2 : 0; };
  let best = -1, top = 0;
  routes.forEach((r, i) => { const s = Math.max(0, ...r.fromMachines.map(score)); if (s > top) [best, top] = [i, s]; });
  return best;
}

/** Part 10 last 10 days per route (SFG M2M, one transaction = one drum): semi-finished items moved out of the route's
 *  Kharagpur machines over the 10 days to SFG's latest M2M day, Σ ÷ 10, and the peak day. null = SFG not read. */
export function m2mByRoute(routes: Route[], live: Live | null | undefined): ({ avg: number; peak: number } | null)[] {
  if (!live) return routes.map(() => null);
  const m2m = live.rows.filter((r) => r.tn === "M2M" && r.nature === "SM" && r.issued > 0 && isKgp(r.godown));
  const last = m2m.reduce((a, r) => (r.day > a ? r.day : a), "");
  const from = last ? addDays(last, -9) : "";
  const days = routes.map(() => new Map<string, number>());
  const known = new Set(live.rows.filter((r) => isKgp(r.godown)).map((r) => routeOfMachine(routes, r.godown)));
  for (const r of m2m) {
    if (r.day < from) continue;
    const i = routeOfMachine(routes, r.godown);
    if (i >= 0) days[i].set(r.day, (days[i].get(r.day) ?? 0) + r.count);
  }
  return routes.map((rt, i) => (rt.fromMachines.length && known.has(i) ? { avg: [...days[i].values()].reduce((a, b) => a + b, 0) / 10, peak: Math.max(0, ...days[i].values()) } : null));
}

function part10(x: PartInput) {
  const h = x.header;
  const who = x.defaults.inCharge ?? "";
  const forBar = `For: SFG transfer in-charge ${who} | Hydra · forklift team`;
  const moves = plannedMoves(x.jobs, x.defaults.routes);
  const sfg = m2mByRoute(x.defaults.routes, x.live);
  const routeRows = x.defaults.routes.map((r, i) => [r.from, r.to, r.handling, "", sfg[i] ? num(sfg[i].avg, 1) : "", sfg[i] ? String(sfg[i].peak) : ""]);
  const sfgTotal = x.live ? num(sfg.reduce((a, s) => a + (s?.avg ?? 0), 0), 1) : "";
  const p1 = page(h, "SFG Transfer (Machine to Machine)", 1, 2, forBar, "SFG transfer – route summary", "FOR ACTION – SFG transfer in-charge",
    [["Drum moves", "Move as per page 2 · tick Done", who, "Daily"], ["Hydra / forklift", "Keep available as per route", who, "Daily"], ["In-charge name", "Assign", "MD", ""]],
    table(["From", "To", "Handling", ">Planned drums / day (avg)", ">Last 10 days drums / day (SFG)", ">Peak day drums"], routeRows, 0, ["Total", "", "", "", sfgTotal, ""]) +
      sources([["Planned moves", "Production card job list: job on machine A feeds job on machine B (feed check)"], ["Drum length per stage", "SFG dashboard take-up drum length / RM Requirement sheet for FG"], ["Last 10 days", `SFG dashboard stock movement (M2M) · never Grid${x.live ? ` · ${x.live.at}` : ""}`], ["Handling", "Route rule MD 29-Nov-26 (fixed table)"]]),
    `${period(h)} · drums = planned qty (m) ÷ drum length (m) per order`);
  const rows = moves.map((m) => [dmy(m.day), m.from, m.to, m.prodOrder, m.what, num(m.qty), m.drums === null ? "" : String(m.drums), m.handling, ""]);
  const p2 = page(h, "SFG Transfer (Machine to Machine)", 2, 2, forBar, "SFG transfer – date-wise drum moves", "FOR ACTION – SFG transfer in-charge",
    [["Drum moves", "Move · tick Done", who, "Each date"]],
    table(["Date", "From machine", "To machine", "Production order", "Party · cable · stage", ">Qty (km / core km)", ">Drums", "Handling", "Done"], rows, 5));
  return doc("SFG Transfer", [p1, p2]);
}

/** The card's machines, in card order (Part 11: every one is "Card plan Y"). */
export const cardMachines = (jobs: PlanRow[]) => [...new Set(jobs.map((j) => j.machine))];

/** Part 11 production per card machine on SFG's latest complete production day inside the card period (SFG gives days, not shifts). */
export function producedOn(jobs: PlanRow[], live: Live | null | undefined, d0: string, end: string): { day: string | null; qty: Map<string, number>; seen: Set<string> } {
  const qty = new Map<string, number>();
  if (!live) return { day: null, qty, seen: new Set() };
  // Card machines SFG keeps a Kharagpur godown for; the others print blank.
  const godowns = new Set(live.rows.filter((r) => isKgp(r.godown)).map((r) => machineKey(r.godown)));
  const seen = new Set(cardMachines(jobs).filter((m) => machineKey(m) && godowns.has(machineKey(m))));
  const prod = live.rows.filter((r) => r.tn === "PROD" && (r.nature === "SM" || r.nature === "FG") && r.recd > 0 && isKgp(r.godown) && r.day >= d0 && r.day <= end && (!live.day || r.day < live.day));
  const day = prod.reduce((a, r) => (r.day > a ? r.day : a), "") || null;
  const keys = new Map([...seen].map((m) => [machineKey(m)!, m]));
  for (const r of prod) {
    const k = machineKey(r.godown);
    const m = r.day === day && k ? keys.get(k) : undefined;
    if (m) qty.set(m, (qty.get(m) ?? 0) + r.recd);
  }
  return { day, qty, seen };
}

function part11(x: PartInput) {
  const h = x.header;
  const forBar = "For: MD | Rule owners";
  const made = producedOn(x.jobs, x.live, h.d0, h.periodEnd ?? h.d0);
  const p1 = page(h, forPlant(h.plant ?? "kgp", "KGP Control Tower"), 1, 2, forBar, `Control Tower – ${dmy(made.day)} · shift `, "FOR ACTION – rule owners",
    [["Open exceptions", "Fix within 4 h", "Rule owner", ""], ["Escalated", "Decide", "MD", ""]],
    `<h3>Men and machines</h3>${table([">Attendance (punch)", ">Allocated to machines", ">Machines allocated", ">Machines produced", ">Men present · not on any machine"], [["", "", "", made.day ? String(made.qty.size) : "", ""]], 1)}` +
      table(["Machine", "Card plan (Y/N)", ">Men planned", ">Men allocated (ERP)", "Produced in shift (SFG)", ">Qty produced", "Code"],
        cardMachines(x.jobs).map((m) => [m, "Y", String(x.men?.[m] ?? ""), "", made.day && made.seen.has(m) ? (made.qty.has(m) ? "Y" : "N") : "", made.day && made.seen.has(m) ? num(made.qty.get(m) ?? 0, 2) : "", ""]), 2) +
      `<div class=sub>Code: OK · No production · Not on card · Men short · Men extra</div>`);
  const p2 = page(h, forPlant(h.plant ?? "kgp", "KGP Control Tower"), 2, 2, forBar, "Control Tower – rules and exception log", "FOR ACTION – rule owners",
    [["Exception log", "Close · action · reason", "Rule owner", "4 h from alert"]],
    table(["Rule", "Rule group", "Owner", ">Escalation h", ">Open today", ">Escalated"], x.defaults.controlRules.map((r) => [r.rule, r.group, r.owner, String(r.escalationH), "", ""])) +
      table(["Rule", "Date · time", "Man / machine / order", "Owner", "Alert time", "Escalation time", "Action taken", "Reason code", "Closed", "Escalated"], [], 2) +
      sources([["Rules list", "Sheet KGP Control Tower – Rules List"], ["Exception log", "Sheet KGP Control Tower – Exception Log"], ["Attendance", "Punch data (not ERP)"], ["Allocation", "ERP labour allocation"], ["Production", `SFG dashboard stock movement (PROD) per machine godown${x.live ? ` · ${x.live.at}` : ""}`], ["Plan", "Current Production Card No. folder"]]));
  return doc(forPlant(h.plant ?? "kgp", "KGP Control Tower"), [p1, p2]);
}

function part12(x: PartInput) {
  const h = x.header;
  const by = x.defaults.instructedBy.map((n) => n ?? "").join(" · ");
  const p1 = page(h, "Rewinding 22 / 23", 1, 1, `For: Rewinding 22 / 23 operators | Instruction: ${by}`, `Rewinding – instruction slips · ${period(h)}`, "FOR ACTION – Rewinding 22 / 23 · shift supervisors",
    [["Slip without sheet entry", "Do not take material", "Shift supervisor", "Before start"], ["4th instruction-giver", "Name", "MD", ""]],
    table(["Machine", ">Slips", ">Drums", ">Length m", ">Done", ">Pending"], [["Rewinding 22", "", "", "", "", ""], ["Rewinding 23", "", "", "", "", ""]]) +
      table(["Slip no.", "Date", "Machine", "Production order", "Drum no.", ">Length m", "Purpose code", "Instructed by", ">Rewound m", "Done"], [], 2, ["Total", "", "", "", "", "", "", "", "", ""]) +
      `<div class=sub>Purpose code: ${esc(x.defaults.purposeCodes.join(" · "))}</div>` +
      sources([["Slips", "Sheet KGP Rewinding Instruction Slip – Rewinding 22 / 23"], ["Rewound m", "SFG dashboard production entry"]]));
  return doc("Rewinding", [p1]);
}

/** Part 13 planned kg per material: card job list × BOM (the kg each job line carries). */
export function plannedKg(jobs: PlanRow[]) {
  const by = new Map<string, number>();
  for (const j of jobs) for (const m of j.materials ?? []) by.set(m.material, (by.get(m.material) ?? 0) + (m.kg || 0));
  return [...by].filter(([, kg]) => kg > 0).sort((a, b) => b[1] - a[1]);
}

function part13(x: PartInput) {
  const h = x.header;
  const lim = x.defaults.consumptionLimitPct;
  const mats = plannedKg(x.jobs);
  const codes = new Map<string, Set<string>>();
  for (const b of x.tables?.bom ?? []) (codes.get(b.material) ?? codes.set(b.material, new Set()).get(b.material)!).add(b.materialCode);
  const code = (m: string) => [...(codes.get(m) ?? [])].join(" · ");
  // Consumed: SFG production issues (PROD) of the material's ERP items at Kharagpur godowns in the card period.
  const used = new Map<string, number>();
  if (x.live) for (const r of x.live.rows) if (r.tn === "PROD" && r.nature === "RM" && r.issued > 0 && isKgp(r.godown) && r.day >= h.d0 && r.day <= (h.periodEnd ?? h.d0)) used.set(r.item, (used.get(r.item) ?? 0) + r.issued);
  const consumed = (m: string) => (x.live && codes.has(m) ? num([...codes.get(m)!].reduce((a, c) => a + (used.get(c) ?? 0), 0), 0) : "");
  // kg / km BOM stays blank: the card's jobs carry a material in km, core km and MT alike, so one figure per material would mislead.
  const rows = mats.map(([m, kg]) => [m, code(m), num(kg, 0), "", consumed(m), "", "", "", "", ""]);
  const total = mats.reduce((a, [, kg]) => a + kg, 0);
  const p1 = page(h, "Consumption", 1, 1, "For: Top management | Stores · Mukesh Sharma", `Raw material consumption – plan vs actual · ${period(h)}`, "FOR ACTION – Mukesh · RM store",
    [["Difference above limit", "Check · reason code", "Mukesh", ""], ["Issue vs consumption gap", "Reconcile", "RM store", ""]],
    table(["Material", "Code", ">Planned kg (card × BOM)", ">Issued kg (store)", ">Consumed kg (ERP PROD)", ">Produced qty", ">kg / km actual", ">kg / km BOM", ">Difference %", "Code"], rows, 2, ["Total", "", mats.length ? num(total, 0) : "", "", "", "", "", "", "", ""]) +
      `<h3>Order-wise (materials with difference)</h3>` +
      table(["Production order", "Machine", "Material", ">Produced km", ">BOM kg", ">Actual kg", ">Difference kg", "Code"], [], 2) +
      `<div class=sub>Code: OK · Over · Under · No issue entry</div>` +
      sources([["Planned · code", "Production card job list × ERP BOM"], ["Issued", "RM issue (daily issue plan Done)"], ["Consumed / produced", `SFG dashboard stock movement (PROD) · production entries${x.live ? ` · ${x.live.at}` : ""}`], ["Limit %", lim === null ? "" : `${lim} %`]]));
  return doc("Consumption", [p1]);
}

export type Unapproved = { prodOrder: string; date: string; mc: string; party: string; item: string; lines: number; condQty: number | null; condBal: number | null; insBal: number | null; fgQty: number | null; fgBal: number | null; days: number | null };

const stageKind = (s: string) => (/cond|draw|strand|bunch/i.test(s) ? "cond" : /insul|core/i.test(s) ? "ins" : /fg|finish|sheath|armour|pack/i.test(s) ? "fg" : "");

/** Part 14: Kharagpur production orders (P7 series) not approved in SFG, with their balances by stage. */
export function unapprovedOrders(t: PartInput["tables"], today: string): Unapproved[] {
  if (!t) return [];
  const sum = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) : null);
  return t.sfgOrders
    .filter((o) => o.prodOrder.startsWith("P7") && !/^yes$/i.test(o.approved ?? ""))
    .map((o) => {
      const ls = t.lines.filter((l) => l.prodOrder === o.prodOrder);
      const of = (k: string) => ls.filter((l) => stageKind(l.stage) === k);
      const date = o.orderDate ? new Date(o.orderDate).toISOString().slice(0, 10) : "";
      return {
        prodOrder: o.prodOrder, date, mc: o.mcNo ?? "", party: o.party ?? "", item: o.fgItem ?? "", lines: ls.length,
        condQty: sum(of("cond").map((l) => l.netQty)), condBal: sum(of("cond").map((l) => l.balance)), insBal: sum(of("ins").map((l) => l.balance)),
        fgQty: sum(of("fg").map((l) => l.netQty)), fgBal: sum(of("fg").map((l) => l.balance)),
        days: date ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000) : null,
      };
    })
    .sort((a, b) => a.prodOrder.localeCompare(b.prodOrder));
}

function part14(x: PartInput) {
  const h = x.header;
  const list = unapprovedOrders(x.tables, h.issueDate);
  const tot = (k: keyof Unapproved) => (list.length ? list.reduce((a, u) => a + ((u[k] as number | null) ?? 0), 0) : null);
  const tile = (k: string, v: string, s: string) => `<div class=tile><div class=k>${esc(k)}</div><div class=v>${esc(v)}</div><div class=s>${esc(s)}</div></div>`;
  const tiles = x.tables
    ? `<div class=tiles style="grid-template-columns:repeat(4,1fr)">${tile("Unapproved orders", String(list.length), "Kharagpur · P7 series")}${tile("Conductor balance", num(tot("condBal")), "km")}${tile("Insulation balance", num(tot("insBal")), "core km")}${tile("FG balance", num(tot("fgBal")), "cable km")}</div>`
    : "";
  const rows = list.map((u, i) => [String(i + 1), u.prodOrder, dmy(u.date), u.mc, u.party, u.item, String(u.lines), num(u.condQty), num(u.condBal), num(u.insBal), num(u.fgQty), num(u.fgBal), u.days === null ? "" : String(u.days), "UNAPPROVED"]);
  const p1 = page(h, "Unapproved Orders List", 1, 1, "For: MD", "Unapproved Orders List", `Part 14 · ${x.tables ? `${list.length} orders` : ""}`,
    [["Unapproved orders", "Approve / hold in ERP", "MD", ""]],
    tiles +
      table(["#", "Production order", "PO date", "MC no.", "Party", "Item", ">SFG lines", ">Conductor qty (km)", ">Conductor balance (km)", ">Insulation balance (core km)", ">FG qty (km)", ">FG balance (km)", ">Days since issue", "Status (SFG)"], rows, 2,
        ["", "Total", list.length ? `${list.length} orders` : "", "", "", "", list.length ? String(tot("lines")) : "", num(tot("condQty")), num(tot("condBal")), num(tot("insBal")), num(tot("fgQty")), num(tot("fgBal")), "", ""]) +
      `<table class=src><tr><td>Source</td><td>SFG dashboard · LINES_ALL · ${esc(x.sfgAt ?? "")}</td></tr><tr><td>Filter</td><td>PORD_NO series P7 · APPROVE_STATUS not APPROVED · Club &amp; Run takes only approved orders</td></tr><tr><td>Balance</td><td>SFG net order qty − production done · per SFG line · summed by stage</td></tr></table>`,
    "Kharagpur production orders · SFG status UNAPPROVED · not in the production plan");
  return doc("Unapproved Orders List", [p1]);
}

export type FgMove = { day: string; machine: string; prodOrder: string; what: string; drums: number | null; drumSize: string; lengthM: number | null; handling: "Forklift" | "Hydra" | "" };

/** Flange size of an RM-sheet drum in inch: "48×20×28×2.25 RDSO" → 48, "STEEL DRUM - 2500×1500×1400" (mm) → 98. */
export function drumInch(size: string): number | null {
  const n = Number(/(\d+(?:\.\d+)?)\s*[×x]/i.exec(size)?.[1]);
  if (!n) return null;
  return n > 200 ? Math.round(n / 25.4) : n;
}

/** Part 15: the card's jobs that make finished cable (outer sheath, ACSR on FG drums, AB cable laying) with the order's FG
 *  drum from the RAW MATERIALS REQUIREMENT sheet: drums = qty ÷ drum length, handling by the drum size. */
export function fgMoves(jobs: PlanRow[], drums: { prodOrder: string; drumSize: string; drumKm: number }[], maxInch: number): FgMove[] {
  const drum = new Map(drums.map((d) => [d.prodOrder, d]));
  return jobs
    .filter((j) => /outer sheath|on FG drums|AB cable laying/i.test(j.jobSpec ?? j.job) && j.qty > 0)
    .map((j) => {
      const d = drum.get(j.prodOrder);
      const inch = d ? drumInch(d.drumSize) : null;
      return {
        day: j.day, machine: j.machine, prodOrder: j.prodOrder, what: j.partyCable,
        drums: d && d.drumKm > 0 ? Math.ceil(j.qty / d.drumKm - 1e-9) : null, drumSize: d?.drumSize ?? "",
        lengthM: d && d.drumKm > 0 ? Math.round(d.drumKm * 1000) : null,
        handling: inch === null ? "" : inch <= maxInch ? "Forklift" : "Hydra",
      } satisfies FgMove;
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.machine.localeCompare(b.machine) || a.prodOrder.localeCompare(b.prodOrder));
}

function part15(x: PartInput) {
  const h = x.header;
  const who = x.defaults.inCharge ?? "";
  const max = x.defaults.fgForkliftMaxInch;
  const moves = fgMoves(x.jobs, x.tables?.drums ?? [], max);
  const count = (k: string) => (moves.length ? String(moves.filter((m) => m.handling === k).reduce((a, m) => a + (m.drums ?? 0), 0)) : "");
  const noDrum = [...new Set(moves.filter((m) => !m.drumSize).map((m) => m.prodOrder))];
  const rows = moves.map((m) => [dmy(m.day), m.machine, m.prodOrder, m.what, m.drums === null ? "" : `${m.drums} drum${m.drums === 1 ? "" : "s"}`, m.drumSize, m.lengthM === null ? "" : String(m.lengthM), m.handling, x.defaults.fgYard ?? "", ""]);
  const drumsTotal = moves.reduce((a, m) => a + (m.drums ?? 0), 0);
  const p1 = page(h, "FG Transfer", 1, 1, `For: FG yard · SFG transfer in-charge ${who} | Dispatch`, `Finished goods transfer to FG yard · ${period(h)}`, "FOR ACTION – SFG transfer in-charge · FG yard",
    [["FG drums", "Move to FG yard · tick Done", who, "Each date"], ["Drum not in RM sheet", noDrum.length ? `Fill drum size · ${noDrum.join(", ")}` : "Fill drum size", "Samrat", ""]],
    table(["Handling", "Rule", ">Drums"], [["Forklift", `Drum up to ${max} inch · Skip 8 ACSR 48 inch`, count("Forklift")], ["Hydra", `Drum above ${max} inch`, count("Hydra")]]) +
      table(["Date", "From machine", "Production order", "Party · item", "Drum no.", "Drum size (RM sheet)", ">Length m", "Handling", "FG yard location", "Done"], rows, 2, ["Total", "", moves.length ? `${new Set(moves.map((m) => m.prodOrder)).size} orders` : "", "", drumsTotal ? `${drumsTotal} drums` : "", "", "", "", "", ""]) +
      sources([["Drums", "Production card FG jobs (outer sheath · ACSR on FG drums · AB cable laying) ÷ drum length; SFG FG production entry (last stage) when connected"], ["Drum size", "RAW MATERIALS REQUIREMENT sheet only"], ["Handling", "Route rule MD 29-Nov-26"]]));
  return doc("FG Transfer", [p1]);
}

/** Part `no` (10–15) as its template HTML. */
export function renderPart(no: number, x: PartInput): string {
  if (no === 10) return part10(x);
  if (no === 11) return part11(x);
  if (no === 12) return part12(x);
  if (no === 13) return part13(x);
  if (no === 14) return part14(x);
  if (no === 15) return part15(x);
  throw new Error(`Part ${no} is not one of Parts 10 to 15`);
}
