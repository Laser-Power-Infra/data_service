// Land filling and barricading app (Cable mfg unit new, section 3.5) – data loading and the app's own logic, ported from
// reference/khg-apps/land-filling.html. Read only: the LANDFILL and WALL sheets through lib/khg/live.ts, columns found by
// header name. A sheet that cannot be read gives its reason line and empty data – never invented rows.
import { records, tabOf, type LiveRead } from "../live.ts";

type Rec = Record<string, string>;
type Pat = string | RegExp;

/** Tabs the app reads. The rate tab's name ends in five spaces in the sheet (as the source app reads it). */
export const LF_TABS = { activities: "Activities", daily: "Daily Entries", meetings: "Meeting Updates", requirements: "Requirements", rates: "LAND FILLING RATE     " } as const;
export const WALL_TABS = { quotations: "Quotations" } as const;
/** 0-based header row of the LAND FILLING RATE tab (the source skips the first three rows). */
export const RATE_HEADER_ROW = 2;

// ---- hard-coded in the source (text unchanged) ----
export const TITLE = "Land filling, barricading and boundary wall";
export const SUBTITLE = "Kharagpur land filling area · read live from the tracker sheets";
export const QUESTIONS: { head: string; text: string }[] = [
  { head: "Boundary wall:", text: " quotations: Bose precast ₹8.96 L + GST, Mallick brick ₹30.29 L, and Arya Construction precast (amount not entered in the rate tab yet). Do you approve Bose, or wait for Arya's figure? Bose quote still lacks completion time, footing details and barbed wire cost." },
  { head: "Land filling:", text: " fly ash, compaction and GSB dates have all passed. Should Anupam give a new finish date at Tuesday's review?" },
  { head: "Barricading layout:", text: " the cemented barricading layout you mentioned was not found. Is it the drawing Mohit sent on WhatsApp on 10-Nov (LF11, still not approved in the sheet)?" },
  { head: "Barricading vendor:", text: " two quotes for precast fencing posts (344 posts): Arya Construction ₹1,300 per post and Bose ₹1,658.78 per post. Which one do you approve, after the drawing (LF11)?" },
];
export const QUESTIONS_NOTE = "These are not sent to anyone. Answer in the chat and the sheets get updated.";
export const LINKS: { label: string; href: string }[] = [
  { label: "Land filling sheet", href: "https://docs.google.com/spreadsheets/d/1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o/edit" },
  { label: "Boundary wall sheet", href: "https://docs.google.com/spreadsheets/d/1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ/edit" },
  { label: "Precast wall drawing", href: "https://drive.google.com/file/d/1lL9mEq6Toaa3Cnt4gBwIfSZnY8IVRcIK/view" },
];
/** Activities the "next review" list leaves out of its late points (they are in the fixed points). */
export const AGENDA_SKIP = ["LF11", "LF12", "LF17", "LF18"];

// ---- types (plain values only: they cross from the server component to the client component) ----
/** A calendar day as UTC-midnight milliseconds. */
export type Day = number;
export type Activity = { id: string; group: string; title: string; owner: string; vendor: string; finish: string; status: string; blocker: string; next: string; nextDue: string; lastUpdate: string };
export type Vehicle = { d: Day; m: string; s: string; q: number; amt: number };
export type Quote = { vendor: string; date: string; type: string; length: string; amount: string; perM: string; gst: string; file: string; remarks: string };
export type Meeting = { d: Day; t: string };
export type Requirement = { item: string; est: string };
export type Rate = { it: string; qty: string; v: string; rate: string; st: string; doc: string; rem: string };
export type LandfillData = { act: Activity[]; veh: Vehicle[]; quo: Quote[]; mtgs: Meeting[]; req: Requirement[]; rates: Rate[] };
export type LandfillLoad = { data: LandfillData; today: Day; updated: string | null; notices: string[] };
export const EMPTY: LandfillData = { act: [], veh: [], quo: [], mtgs: [], req: [], rates: [] };

// ---- dates and numbers (as the source) ----
export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const DAY = 864e5;
/** "22-Oct-2026" or "10-Nov2026" → the day; anything else → null. */
export function pd(t: unknown): Day | null {
  const m = String(t || "").match(/(\d{1,2})-(\w{3})-?(\d{4})/);
  if (!m) return null;
  const i = MON.indexOf(m[2]);
  return i < 0 ? null : Date.UTC(+m[3], i, +m[1]);
}
/** Today's date in India as a day. */
export function istToday(now: Date): Day {
  const p = new Date(now.getTime() + 5.5 * 3600e3);
  return Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
}
export const late = (t: unknown, today: Day) => {
  const d = pd(t);
  return d !== null && d < today;
};
export const fmtD = (d: Day) => {
  const x = new Date(d);
  return `${String(x.getUTCDate()).padStart(2, "0")}-${MON[x.getUTCMonth()]}`;
};
export const num = (v: unknown) => {
  const n = parseFloat(String(v ?? "").replace(/[^\d.\-]/g, ""));
  return isNaN(n) ? 0 : n;
};
/** Rupees in lakh from a sheet cell: "₹8.96 L"; "—" when the cell has no number. */
export const lk = (v: unknown) => {
  const n = parseFloat(String(v).replace(/[^\d.]/g, ""));
  return isNaN(n) ? "—" : "₹" + (n / 1e5).toFixed(2) + " L";
};
/** Rupees in lakh from a number. */
export const lakh = (n: number) => "₹" + (n / 1e5).toFixed(2) + " L";
export const inr = (n: number) => n.toLocaleString("en-IN");

// ---- status ----
export const CLOSED = /^(completed|done|cancelled)/i;
export const isClosed = (a: Activity) => CLOSED.test(a.status);
/** Left-border colour of an activity card by status. */
export const statusColour = (s: string) => (/^(completed|done)/i.test(s) ? "var(--ok)" : /cancel/i.test(s) ? "#9aa6b2" : /hold|to confirm|not started/i.test(s) ? "#f2c14e" : "#2a6fdb");
/** Chip class of a status. */
export const statusChip = (s: string): "ok" | "grey" | "amb" | "" => (/^(completed|done)/i.test(s) ? "ok" : /cancel/i.test(s) ? "grey" : /hold|confirm|not started/i.test(s) ? "amb" : "");

// ---- reading the tabs by header name ----
/** A record's value under the first header that matches (text: same words, any case; or a pattern). */
export function field(r: Rec, ...pats: Pat[]): string {
  const keys = Object.keys(r);
  for (const p of pats) {
    const k = keys.find((x) => (typeof p === "string" ? x.toLowerCase() === p.toLowerCase() : p.test(x)));
    if (k !== undefined) return r[k] ?? "";
  }
  return "";
}

export function parseActivities(rows: Rec[]): Activity[] {
  return rows
    .map((r) => ({
      id: field(r, "Activity ID"),
      group: field(r, "Workstream", "Area", "Area / Zone"),
      title: field(r, "Activity / milestone", "Activity / Milestone"),
      owner: field(r, "Responsible Person"),
      vendor: field(r, "Contractor", "Contractor / Vendor", "Vendor / Agency"),
      finish: field(r, "Planned Finish"),
      status: field(r, "Status"),
      blocker: field(r, "Blocker / clarification", "Blocker / Delay Reason", "Delay / Blocker Reason"),
      next: field(r, "Next Action"),
      nextDue: field(r, "Next Action Due", "Target Date for Next Action"),
      lastUpdate: field(r, "Last Meeting Update"),
    }))
    .filter((a) => a.id);
}

/** Daily Entries: one row = one vehicle; rows without a vehicle / bill reference or a readable date are left out. */
export function parseVehicles(rows: Rec[]): Vehicle[] {
  const out: Vehicle[] = [];
  for (const r of rows) {
    const d = pd(field(r, "Date"));
    if (!field(r, "Vehicle / bill reference") || d === null) continue;
    out.push({ d, m: String(field(r, "Material / service") || "Other").trim().toUpperCase(), s: field(r, "Supplier / contractor").trim(), q: parseFloat(field(r, "Quantity")) || 0, amt: num(field(r, "Amount Rs", "Amount", /^amount/i)) });
  }
  return out;
}

/** Meeting Updates: only the SUMMARY rows with a readable date; "Meeting summary –" is cut from the text. */
export function parseMeetings(rows: Rec[]): Meeting[] {
  const out: Meeting[] = [];
  for (const r of rows) {
    const d = pd(field(r, "Meeting Date", "Date", /date/i));
    if (field(r, "Activity ID", /activity id/i) !== "SUMMARY" || d === null) continue;
    out.push({ d, t: String(field(r, "Activity", /^activity(?!\s*id)/i) || "").replace(/^Meeting summary\s*[–-]?\s*/, "") });
  }
  return out;
}

export function parseRequirements(rows: Rec[]): Requirement[] {
  return rows.map((r) => ({ item: field(r, "Item / service", "Item / Requirement"), est: field(r, /estimated purchase/i) })).filter((x) => x.item);
}

/** LAND FILLING RATE: the item name is written once and carried down to its vendors; rows without a vendor are left out. */
export function parseRates(rows: Rec[]): Rate[] {
  let it = "";
  return rows
    .map((r) => {
      const item = field(r, /^item/i, /particular/i, /description/i, /^work/i, /material/i);
      if (item) it = item;
      return { it, qty: field(r, /qty|quantity/i), v: field(r, /vendor/i, /supplier/i, /party/i, /contractor/i, /agency/i), rate: field(r, /^rate/i, /rate/i), st: field(r, /status/i), doc: field(r, /document/i, /\bdoc\b/i, /quotation/i, /file/i, /link/i), rem: field(r, /remark/i) };
    })
    .filter((x) => x.v);
}

export function parseQuotes(rows: Rec[]): Quote[] {
  return rows
    .map((r) => ({ vendor: field(r, "Vendor"), date: field(r, "Quotation date"), type: field(r, "Wall type"), length: field(r, "Length quoted (m)"), amount: field(r, "Total amount (Rs)"), perM: field(r, "Per metre (Rs)"), gst: field(r, "GST included?"), file: field(r, "Quotation file link"), remarks: field(r, "Remarks") }))
    .filter((q) => q.vendor);
}

/** What the two live reads give the app: the data it could read, and one notice line per sheet it could not. */
export function build(lf: LiveRead, wall: LiveRead, now: Date): LandfillLoad {
  const notices: string[] = [];
  if (!lf.ok) notices.push(`Land filling sheet: ${lf.message}`);
  if (!wall.ok) notices.push(`Boundary wall sheet: ${wall.message}`);
  const rec = (r: LiveRead, tab: string, headerRow = 0) => records(tabOf(r, tab), headerRow);
  const data: LandfillData = {
    act: parseActivities(rec(lf, LF_TABS.activities)),
    veh: parseVehicles(rec(lf, LF_TABS.daily)),
    mtgs: parseMeetings(rec(lf, LF_TABS.meetings)),
    req: parseRequirements(rec(lf, LF_TABS.requirements)),
    rates: parseRates(rec(lf, LF_TABS.rates, RATE_HEADER_ROW)),
    quo: parseQuotes(rec(wall, WALL_TABS.quotations)),
  };
  const at = lf.ok ? lf.at : wall.ok ? wall.at : null;
  const updated = at ? "Updated " + at.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : null;
  return { data, today: istToday(now), updated, notices };
}

// The live read of both sheets is in components/khg/apps/land-filling/index.tsx (server only); the browser part imports this file.

// ---- the app's computed views ----
export const landOf = (act: Activity[]) => act.filter((a) => a.group !== "Boundary wall" && a.group !== "Barricading");
export const wallOf = (act: Activity[]) => act.filter((a) => a.group === "Boundary wall");
export const barOf = (act: Activity[]) => act.filter((a) => a.group === "Barricading");
/** Open activities of a list, and those of them past their next-action date or planned finish. */
export function cnt(list: Activity[], today: Day) {
  const o = list.filter((a) => !isClosed(a));
  return { o, ld: o.filter((a) => late(a.nextDue, today) || late(a.finish, today)) };
}
/** Land filling activities with the closed ones last (sheet order kept inside each part). */
export const landSorted = (act: Activity[]) => [...landOf(act)].sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)));
/** The date an activity card shows, and whether it is late. */
export function dueOf(a: Activity, today: Day) {
  const due = a.nextDue || a.finish;
  return { due, lt: !isClosed(a) && late(due, today) };
}

export const last7 = (veh: Vehicle[], today: Day) => veh.filter((x) => x.d >= today - 6 * DAY && x.d <= today);
export type Tally = { n: number; q: number };
export function grp(list: Vehicle[], k: "m" | "s"): [string, Tally][] {
  const g = new Map<string, Tally>();
  for (const x of list) {
    const o = g.get(x[k]) ?? { n: 0, q: 0 };
    o.n++;
    o.q += x.q;
    g.set(x[k], o);
  }
  return [...g];
}
/** The "vehicles in last 7 days" lines of the land filling tile. */
export function wk(veh: Vehicle[], today: Day) {
  const L = last7(veh, today);
  return { count: L.length, tonnes: inr(Math.round(L.reduce((a, x) => a + x.q, 0))), byMaterial: grp(L, "m").map(([m, o]) => `${m} ${o.n}`).join(" · ") || "No entries" };
}
export const matColour = (m: string) => (/FLY/.test(m) ? "#8d6e3f" : /GSB/.test(m) ? "#2a6fdb" : "#455a64");
/** Vehicles for filling – last 7 days: one bar per day split by material, suppliers, and entries dated after today. */
export function wkDet(veh: Vehicle[], today: Day) {
  const L = last7(veh, today);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = today - i * DAY;
    const x = L.filter((v) => v.d === d);
    days.push({ d, n: x.length, parts: grp(x, "m").map(([m, o]) => ({ m, n: o.n })) });
  }
  const mx = Math.max(1, ...days.map((o) => o.n));
  const sup = grp(L, "s").sort((a, b) => b[1].n - a[1].n);
  return { days, mx, mats: [...new Set(L.map((x) => x.m))], bySupplier: sup.map(([s, o]) => `${s} ${o.n} (${Math.round(o.q)} t)`).join(" · ") || "—", fut: veh.filter((x) => x.d > today).length };
}

/** Material name of a Daily Entries / Requirements row for the cost view. */
export const MAT = (m: string) => (/FLY/.test(m) ? "Fly ash" : /GSB/.test(m) ? "GSB" : /STONE/.test(m) ? "Stone dust" : m.charAt(0) + m.slice(1).toLowerCase());
export type Cost = { n: number; q: number; a: number };
function agg(list: Vehicle[], key: (x: Vehicle) => string): Map<string, Cost> {
  const g = new Map<string, Cost>();
  for (const x of list) {
    const k = key(x);
    const o = g.get(k) ?? { n: 0, q: 0, a: 0 };
    o.n++;
    o.q += x.q;
    o.a += x.amt;
    g.set(k, o);
  }
  return g;
}
export const costAgg = (list: Vehicle[]) => agg(list, (x) => MAT(x.m));
/** Budget per material = Estimated Purchase of the Requirements tab. */
export function budget(req: Requirement[]): Map<string, number> {
  const g = new Map<string, number>();
  for (const r of req) {
    const k = MAT(r.item.toUpperCase());
    g.set(k, (g.get(k) ?? 0) + num(r.est));
  }
  return g;
}
/** The lines of the "Land filling cost" tile. Entries dated after today are left out. */
export function costTile(d: LandfillData, today: Day) {
  const all = d.veh.filter((x) => x.d <= today);
  const t = all.reduce((a, x) => a + x.amt, 0), w = last7(d.veh, today).reduce((a, x) => a + x.amt, 0), b = [...budget(d.req).values()].reduce((a, x) => a + x, 0);
  return { spent: lakh(t), budget: b ? lakh(b) : null, week: lakh(w), byMaterial: [...costAgg(all)].map(([k, o]) => `${k} ${lakh(o.a)}`).join(" · ") };
}
/** One card per material of the cost view. */
export function costRows(d: LandfillData, today: Day) {
  const all = d.veh.filter((x) => x.d <= today), g = costAgg(all), w = costAgg(last7(d.veh, today)), b = budget(d.req);
  const keys = [...new Set([...g.keys(), ...b.keys()])];
  return keys.map((k) => {
    const o = g.get(k) ?? { n: 0, q: 0, a: 0 }, bb = b.get(k) ?? 0, pc = bb ? Math.round((100 * o.a) / bb) : 0;
    const sup = [...agg(all.filter((x) => MAT(x.m) === k), (x) => x.s)].sort((p, q) => q[1].a - p[1].a);
    const wkk = w.get(k);
    return {
      k,
      over: pc > 100,
      spent: `${lakh(o.a)} · ${o.n} vehicles · ${inr(Math.round(o.q))} t${o.q ? ` · avg ₹${inr(Math.round(o.a / o.q))}/t` : ""}`,
      budget: bb ? `${lakh(bb)} · ${pc}% used` : "not set in Requirements tab",
      bar: bb ? Math.min(100, pc) : null,
      bySupplier: sup.map(([sp, x]) => `${sp} ${lakh(x.a)} (${x.n} veh, ${Math.round(x.q)} t)`).join(" · ") || "—",
      week: wkk ? `${lakh(wkk.a)} · ${wkk.n} vehicles` : "nothing",
    };
  });
}

/** The rate cards: every item of the rate tab, or only the items whose name matches. */
export function rateCards(rates: Rate[], re?: RegExp): { it: string; qty: string; rows: (Rate & { ok: boolean; showQty: boolean })[] }[] {
  if (re) {
    const L = rates.filter((r) => re.test(r.it));
    return L.length ? [card(L)] : [];
  }
  return [...new Set(rates.map((r) => r.it))].map((i) => card(rates.filter((r) => r.it === i)));
}
function card(L: Rate[]) {
  return { it: L[0].it, qty: L[0].qty, rows: L.map((r, i) => ({ ...r, ok: /PO DONE|WORK ODER|WORK ORDER/i.test(r.st), showQty: !!r.qty && i > 0 })) };
}

/** Quotation amounts of the boundary wall, with each bar's width and the lowest one marked. */
export function quoDet(quo: Quote[]) {
  const L = quo.map((q) => ({ q, n: parseFloat(q.amount.replace(/[^\d.]/g, "")) || 0 }));
  const mx = Math.max(1, ...L.map((x) => x.n)), mn = Math.min(...L.map((x) => x.n));
  return L.map((x) => {
    const pm = x.q.perM ? (num(x.q.perM) ? inr(num(x.q.perM)) : x.q.perM) : "";
    return { ...x.q, width: (100 * x.n) / mx, lowest: x.n === mn, total: lk(x.q.amount), perMText: pm ? `₹${pm} per m · ` : "", gstText: x.q.gst || "not stated", fileHref: /^https:\/\//.test(x.q.file) ? x.q.file : null };
  });
}
/** "Bose ₹8.96 L · Mallick ₹30.29 L" with the given separator. */
export const quoLine = (quo: Quote[], sep: string) => quo.map((q) => `${q.vendor} ${lk(q.amount)}`).join(sep);

const lfMeetings = (mtgs: Meeting[]) => mtgs.filter((m) => /land fill/i.test(m.t)).sort((a, b) => b.d - a.d);
/** The "Last review" badge: red when the last land filling review is more than 7 days old. */
export function lastRev(mtgs: Meeting[], today: Day): { text: string; background: string | null } {
  const m = lfMeetings(mtgs)[0];
  if (!m) return { text: "Last review: none found", background: null };
  const ago = Math.round((today - m.d) / DAY);
  return { text: `Last land filling review: ${fmtD(m.d)} (${ago} day${ago === 1 ? "" : "s"} ago)`, background: ago > 7 ? "var(--bad)" : "var(--acc)" };
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The "Next review" box: when it is due, the three fixed points and one point per late open activity. */
export function agenda(d: LandfillData, today: Day) {
  const m = lfMeetings(d.mtgs)[0];
  let due = m ? m.d + 7 * DAY : today;
  const over = due <= today;
  if (over) due = today + DAY;
  const v = last7(d.veh, today), g = grp(v, "m");
  const fixed: { head: string; text: string }[] = [
    { head: "Boundary wall:", text: ` compare the ${d.quo.length} quotations (${quoLine(d.quo, " vs ")}); decide on approval; wall starts only after compaction – date? (Anupam, Gautam)` },
    { head: "Barricading of filled area:", text: ` drawing (LF11) still not approved; quotes in: ${d.rates.filter((r) => /BARRIC/i.test(r.it)).map((r) => `${r.v} ₹${r.rate}/post`).join(" vs ") || "none"} – decide vendor and start date (Mohit, Anupam)` },
    { head: "Vehicles last 7 days:", text: ` ${v.length} (${g.map(([k, o]) => `${k} ${o.n}`).join(", ") || "none"}). Is this enough to finish fly ash and GSB? New finish date.` },
  ];
  const open = [...landOf(d.act), ...barOf(d.act), ...wallOf(d.act)].filter((a) => !isClosed(a));
  const lateOnes = open.filter((a) => late(a.nextDue, today) || late(a.finish, today)).sort((a, b) => (pd(a.nextDue || a.finish) || 0) - (pd(b.nextDue || b.finish) || 0));
  const points = lateOnes
    .filter((a) => !AGENDA_SKIP.includes(a.id))
    .map((a) => ({ head: `${a.id} ${a.title}`, text: ` – late since ${a.nextDue || a.finish}. Ask ${a.owner || "owner"}: ${String(a.next || "status and new date").split("\n")[0].replace(/^•\s*/, "")}` }));
  return {
    heading: `Next land filling review: ${over ? "due now – hold by " : "by "}${WD[new Date(due).getUTCDay()]} ${fmtD(due)}`,
    why: `Reviews were held about weekly${m ? "; the last was " + fmtD(m.d) : ""}. No land filling review is booked in the calendar. Suggested points:`,
    items: [...fixed, ...points],
  };
}
