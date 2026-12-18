// Vendor call list (Cable mfg unit new, app "call-list") – the pure logic of reference/khg-apps/call-list.html, typed.
// No I/O here: components/khg/apps/call-list/index.tsx reads the sheet with lib/khg/live.ts and hands the records in,
// so the browser part of the app can import this file too. Read only: nothing here writes a sheet.
// Columns are found by HEADER NAME (docs/khg-sheet-map.md), never by letter.
import { isIndiamartVirtual } from "../parse.ts";

/** The sheet "Purchase – Vendor Call List" and the tabs the app reads. */
export const CALLLIST_URL = "https://docs.google.com/spreadsheets/d/174Ba3ki1kPju6G8zBIA8-RZ122hPlJAaRmjjsZFPN2I/edit";
export const CALLLIST_TABS = ["Calls Due", "Call Log", "How to use", "Not Responding", "To Verify"] as const;

/** The disabled writes of this pass (docs/khg-apps-rules.md: Task 1 is read only). */
export const WRITE_OFF = "Switched on after Puja's OK (Task 2)";

type Rec = Record<string, string>;
const g = (r: Rec, h: string) => r[h] ?? "";

/** One vendor on tab "Calls Due". */
export type Due = { id: string; rfq: string; subj: string; co: string; cp: string; ph: string; to: string; first: string; rem: string; days: string; why: string; lres: string; lon: string; prom: string; say: string };
/** One vendor on tab "Not Responding". */
export type NotResponding = { id: string; rfq: string; co: string; cp: string; ph: string; to: string; first: string; n: string; lon: string };
/** One vendor on tab "To Verify". */
export type ToVerify = { id: string; rfq: string; co: string; email: string; spooler: string; takeUp: string; payOff: string; evidence: string; check: string; why: string };
/** One row of tab "Call Log". */
export type LogRow = { at: string; id: string; co: string; rfq: string; phone: string; result: string; date: string; said: string; by: string; copied: string };

export const parseDue = (recs: Rec[]): Due[] =>
  recs.filter((r) => g(r, "Call ID")).map((r) => ({
    id: g(r, "Call ID"), rfq: g(r, "RFQ"), subj: g(r, "Our mail subject"), co: g(r, "Company"), cp: g(r, "Contact person"), ph: g(r, "Phone"),
    to: g(r, "Mail sent to"), first: g(r, "First mail on"), rem: g(r, "Reminder sent on"), days: g(r, "Days since last mail"), why: g(r, "Why on list"),
    lres: g(r, "Last call result"), lon: g(r, "Last call on"), prom: g(r, "Promised / call-back date"), say: g(r, "What to say"),
  }));

export const parseNotResponding = (recs: Rec[]): NotResponding[] =>
  recs.filter((r) => g(r, "Call ID")).map((r) => ({
    id: g(r, "Call ID"), rfq: g(r, "RFQ"), co: g(r, "Company"), cp: g(r, "Contact person"), ph: g(r, "Phone"), to: g(r, "Mail sent to"),
    first: g(r, "First mail on"), n: g(r, "Times not responding"), lon: g(r, "Last call on"),
  }));

/** "Not their item / trader" = do not call. */
export const isBad = (x: Pick<ToVerify, "why">) => /not their item|trader/i.test(x.why);

/** Tab "To Verify", the do-not-call rows first (sheet order kept inside each group). */
export function parseToVerify(recs: Rec[]): ToVerify[] {
  const rows = recs.filter((r) => g(r, "Call ID")).map((r) => ({
    id: g(r, "Call ID"), rfq: g(r, "RFQ"), co: g(r, "Company"), email: g(r, "Email"), spooler: g(r, "Spooler"), takeUp: g(r, "Take-up"), payOff: g(r, "Pay-off"),
    evidence: g(r, "Machine evidence"), check: g(r, "Background check"), why: g(r, "Why not on call list"),
  }));
  return [...rows.filter(isBad), ...rows.filter((x) => !isBad(x))];
}

/** The "Evidence / check" text: a bare link in Machine evidence is left out, as in the app. */
export const evidenceText = (x: Pick<ToVerify, "evidence" | "check">) => `${/^https?:/.test(x.evidence) ? "" : x.evidence} ${x.check}`.trim();

/** Tab "Call Log": every row with a Call ID, sheet order. */
export const parseLog = (recs: Rec[]): LogRow[] =>
  recs.filter((r) => g(r, "Call ID")).map((r) => ({
    at: g(r, "Logged at (IST)"), id: g(r, "Call ID"), co: g(r, "Company"), rfq: g(r, "RFQ"), phone: g(r, "Phone called"), result: g(r, "Result"),
    date: g(r, "Promised / call-back date"), said: g(r, "What the vendor said"), by: g(r, "Called by"), copied: g(r, "Copied to master"),
  }));

/** Call ID → result of the calls logged since the last refresh (not yet "Copied to master"); the latest row wins. */
export function loggedOf(log: LogRow[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const r of log) if (!r.copied) m[r.id] = r.result || "Logged";
  return m;
}

/** Tab "How to use": the value beside the label "Last refreshed (IST)" (found by its label; the app read the cell B1). */
export function refreshedOf(rows: string[][]): string {
  const r = rows.find((x) => (x[0] ?? "").trim() === "Last refreshed (IST)");
  return (r?.[1] ?? "").trim();
}

/** The line under the heading. */
export const stateLine = (refreshed: string) => (refreshed ? `List refreshed ${refreshed.split(" · ")[0]} IST · it refreshes every day at 9 AM` : "");

/**
 * An IndiaMART call-forward number (080… / 079… virtual number): never shown, never dialled (MD rule). The same rule
 * as the database check (lib/khg/parse.ts), on the digits only so spaces and dashes do not hide one.
 */
export function isCallForward(t: string): boolean {
  let d = t.replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("91")) d = d.slice(2);
  return isIndiamartVirtual(d);
}

const parts = (p: string) => String(p || "").split(/[;,\/]|\s{2,}/).map((x) => x.trim());

/** The phone numbers of a Phone cell (6 or more digits each), call-forward numbers left out. */
export const tels = (p: string): string[] => parts(p).filter((x) => x.replace(/\D/g, "").length >= 6 && !isCallForward(x));

/** A Phone cell as shown in text: as stored, unless it holds a call-forward number – then only the other parts. */
export const shownPhone = (p: string): string => (parts(p).some(isCallForward) ? parts(p).filter((x) => x && !isCallForward(x)).join(" / ") : p);

/** The number a "tel:" link dials. */
export const telHref = (t: string) => `tel:${t.replace(/[^\d+]/g, "")}`;

/** Call results: name, emoji, extra input ("date" / "text" / none), its label. */
export type ResKind = "date" | "text" | "";
export const RES: readonly (readonly [name: string, icon: string, kind: ResKind, label: string])[] = [
  ["Will send quote", "📄", "date", "Date they promised"],
  ["Needs details", "❓", "text", "What do they want to know?"],
  ["Not reachable", "📵", "", ""],
  ["Not responding", "🔕", "", ""],
  ["Call back later", "⏰", "date", "Call back on"],
  ["Not interested", "🚫", "", ""],
  ["Not their item", "🏷️", "text", "What do they make instead? (optional)"],
  ["Wrong number", "☎️", "", ""],
  ["Quote already sent", "✅", "text", "When / to which mail?"],
];

export type Chip = { key: string; label: string; count: number };
export type CallView = {
  /** KPI tiles. */
  toCall: number; noPhone: number; called: number;
  /** "All" and one chip per RFQ, with the vendors still to call. */
  chips: Chip[];
  /** To call (has a phone), no phone, called since the last refresh, not responding – each under the RFQ filter. */
  A: Due[]; B: Due[]; C: Due[]; N: NotResponding[];
};

/** The "To call" screen for one RFQ filter ("" = all). */
export function callView(due: Due[], logged: Record<string, string>, nrl: NotResponding[], fil: string): CallView {
  const has = (x: Due) => Object.hasOwn(logged, x.id);
  const todo = due.filter((x) => !has(x)), done = due.filter(has);
  const np = todo.filter((x) => !tels(x.ph).length);
  const rf = [...new Set(due.map((x) => x.rfq))];
  const F = (x: { rfq: string }) => !fil || x.rfq === fil;
  return {
    toCall: todo.length - np.length, noPhone: np.length, called: done.length,
    chips: [["", "All"], ...rf.map((r) => [r, r])].map(([key, label]) => ({ key, label, count: (key ? todo.filter((x) => x.rfq === key) : todo).length })),
    A: todo.filter((x) => F(x) && tels(x.ph).length > 0), B: todo.filter((x) => F(x) && !tels(x.ph).length), C: done.filter(F), N: nrl.filter(F),
  };
}

/** Everything the app shows. `notice` = why the sheet could not be read (then every list is empty). */
export type CallListData = { due: Due[]; nrl: NotResponding[]; tv: ToVerify[]; log: LogRow[]; refreshed: string; notice: string };
export const EMPTY: CallListData = { due: [], nrl: [], tv: [], log: [], refreshed: "", notice: "" };
