// Extruder assembly – what Save in the bottom sheet writes to the EXTRUDER sheet (docs/khg-apps-rules.md sections 4, 5
// and open point 4). Pure planners: what the dialog opened on + what it holds now → the write-set (lib/khg/write.ts),
// or the reason it is refused. No I/O here.
//   - Rows by KEY (Activity ID / Item ID / Note ID), never by row number.
//   - Only the cells a person changed are written, each with the stale check on the value the dialog opened on.
//   - Dates go in the way the sheet stores them, d-Mon-yy (15-Dec-26), never yyyy-mm-dd.
//   - L12: Status → Completed needs an Actual finish date.
//   - L14: computed columns ("(auto)" headers) are not in any list below, so they can never be written.
//   - Date and number cells are marked `typed`, so the sheet holds a real date / number and its formulas keep working.
//   - A new note takes the next free id of a fresh read (highest in use + 1) and is appended by that id.
import { NS, PHASES, PS, ST } from "./apps/extruder-assembly.ts";
import { nextId, type WriteOp } from "./write.ts";

const SHEET = "EXTRUDER" as const;
export const TRACKER_TAB = "Tracker", ITEMS_TAB = "Items Required", NOTES_TAB = "Discussion Notes";

/** The cells of a Tracker row a person edits in the app: field → header (docs/khg-sheet-map.md). */
export const ACT_COLS = {
  owner: "Responsible Person", plannedStart: "Planned Start", plannedFinish: "Planned Finish", actualStart: "Actual Start", actualFinish: "Actual Finish",
  status: "Status", blocker: "Delay / Blocker Reason", nextAction: "Next Action", nextActionDate: "Target Date for Next Action", remarks: "Remarks",
} as const;
/** The cells of an Items Required row a person edits in the app. */
export const ITEM_COLS = {
  actual: "Available / actual (filled by plant)", availableQty: "Available Qty", status: "Procurement Status", requiredBy: "Required By",
  owner: "Responsible Person", remarks: "Remarks / Vendor", phase: "Phase",
} as const;
/** The cells of a Discussion Notes row a person edits in the app (the Note ID is its key, never edited). */
export const NOTE_COLS = {
  date: "Date", topic: "Topic", linked: "Linked Activity / Item ID", discussed: "What was discussed / decided", status: "Decision status",
  owner: "Owner", nextStep: "Next step", source: "Source",
} as const;
export const NOTE_KEY = "Note ID";

export type ActFields = Record<keyof typeof ACT_COLS, string>;
export type ItemFields = Record<keyof typeof ITEM_COLS, string>;
export type NoteFields = Record<keyof typeof NOTE_COLS, string>;

const ACT_DATES: readonly (keyof ActFields)[] = ["plannedStart", "plannedFinish", "actualStart", "actualFinish", "nextActionDate"];

/** Cells that hold a date or a number, per tab: the engine writes them as a real date / number (`typed`), never as text. */
export const TYPED: Record<string, readonly string[]> = {
  [TRACKER_TAB]: ACT_DATES.map((k) => ACT_COLS[k]),
  [ITEMS_TAB]: [ITEM_COLS.availableQty, ITEM_COLS.requiredBy],
  [NOTES_TAB]: [NOTE_COLS.date],
};

export const NEEDS_FINISH = "Status Completed needs an Actual finish date. Nothing was saved.";

// ── Dates ───────────────────────────────────────────────────────────────────────────────────────────────────────
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const realDay = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d;
};

/** A stored date (d-Mon-yy, d-Mon-yyyy or yyyy-mm-dd) as the date picker wants it, yyyy-mm-dd; "" when it is not a date. */
export function toISO(stored: string): string {
  const s = String(stored || "").trim();
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mo = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase());
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (mo < 0 || !realDay(y, mo, Number(m[1]))) return "";
    return `${y}-${String(mo + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  const i = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return i && realDay(Number(i[1]), Number(i[2]) - 1, Number(i[3])) ? s : "";
}

/** The date picker's yyyy-mm-dd as the sheet stores a date: d-Mon-yy (2026-12-05 → 5-Dec-26); "" when it is not a date. */
export function isoToSheet(iso: string): string {
  const i = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
  if (!i || !realDay(Number(i[1]), Number(i[2]) - 1, Number(i[3]))) return "";
  return `${Number(i[3])}-${MONTHS[Number(i[2]) - 1]}-${i[1].slice(2)}`;
}

/** Is this text a date the way the sheet stores it (d-Mon-yy, a real day)? */
export function isSheetDate(s: string): boolean {
  const m = /^([1-9]|[12]\d|3[01])-([A-Z][a-z]{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const mo = MONTHS.indexOf(m[2] as (typeof MONTHS)[number]);
  return mo >= 0 && realDay(2000 + Number(m[3]), mo, Number(m[1]));
}

/** Is this stored text a real date in the sheet's own form (d-Mon-yy or dd-Mon-yyyy)? Any other text is not a date. */
export const isStoredDate = (s: string): boolean => /^\d{1,2}-[A-Za-z]{3}-(\d{2}|\d{4})$/.test(s.trim()) && toISO(s) !== "";

// ── Planners ────────────────────────────────────────────────────────────────────────────────────────────────────
type Change = { set: Record<string, string>; expect: Record<string, string> };

/** The cells that differ from what the dialog opened on (by header), and what it opened on for those cells. */
function changes<K extends string>(cols: Record<K, string>, shown: Record<K, string>, next: Record<K, string>): Change {
  const c: Change = { set: {}, expect: {} };
  for (const k of Object.keys(cols) as K[]) {
    if (next[k] === shown[k]) continue;
    c.set[cols[k]] = next[k];
    c.expect[cols[k]] = shown[k];
  }
  return c;
}
const badDate = (c: Change, header: string) => (header in c.set && c.set[header] !== "" && !isSheetDate(c.set[header]) ? `${header}: give the date as d-Mon-yy (e.g. 15-Dec-26). Nothing was saved.` : null);
const badChoice = (c: Change, header: string, list: readonly string[], blank: boolean) =>
  header in c.set && !(list.includes(c.set[header]) || (blank && c.set[header] === "")) ? `${header}: "${c.set[header]}" is not one of the choices. Nothing was saved.` : null;
const setOp = (tab: string, keyHeader: string, id: string, c: Change): WriteOp[] =>
  Object.keys(c.set).length ? [{ kind: "set", sheet: SHEET, tab, key: { header: keyHeader, value: id }, set: c.set, expect: c.expect, typed: TYPED[tab] }] : [];

/** Save of an activity card: Tracker row by Activity ID. */
export function planActivity(id: string, shown: ActFields, next: ActFields): WriteOp[] | string {
  if (!id.trim()) return "This activity has no Activity ID in the sheet, so it cannot be saved from here.";
  const c = changes(ACT_COLS, shown, next);
  for (const k of ACT_DATES) {
    const bad = badDate(c, ACT_COLS[k]);
    if (bad) return bad;
  }
  const bad = badChoice(c, ACT_COLS.status, ST, false);
  if (bad) return bad;
  // L12, also against a change made by someone else meanwhile: the other cell of the pair joins the stale check.
  const toDone = ACT_COLS.status in c.set && next.status === "Completed";
  const finishCleared = ACT_COLS.actualFinish in c.set && !next.actualFinish.trim();
  if (next.status === "Completed" && !next.actualFinish.trim() && (toDone || finishCleared)) return NEEDS_FINISH;
  // a real date, not just any text: the one written now (d-Mon-yy, checked above) or the one already in the row
  if (toDone && !isStoredDate(next.actualFinish)) return NEEDS_FINISH;
  if (toDone) c.expect[ACT_COLS.actualFinish] ??= shown.actualFinish;
  if (finishCleared) c.expect[ACT_COLS.status] ??= shown.status;
  return setOp(TRACKER_TAB, "Activity ID", id, c);
}

/** Save of an item card: Items Required row by Item ID. */
export function planItem(id: string, shown: ItemFields, next: ItemFields): WriteOp[] | string {
  if (!id.trim()) return "This item has no Item ID in the sheet, so it cannot be saved from here.";
  const c = changes(ITEM_COLS, shown, next);
  const bad = badDate(c, ITEM_COLS.requiredBy) ?? badChoice(c, ITEM_COLS.status, PS, true) ?? badChoice(c, ITEM_COLS.phase, PHASES, true);
  if (bad) return bad;
  if (ITEM_COLS.availableQty in c.set && !/^(\d+(\.\d+)?)?$/.test(next.availableQty)) return "Available Qty: give a number (0 or more). Nothing was saved.";
  return setOp(ITEMS_TAB, "Item ID", id, c);
}

const noteBad = (c: Change): string | null => {
  const bad = badDate(c, NOTE_COLS.date) ?? badChoice(c, NOTE_COLS.status, NS, true);
  if (bad) return bad;
  for (const h of [NOTE_COLS.topic, NOTE_COLS.discussed]) if (h in c.set && !c.set[h].trim()) return `${h} cannot be left empty. Nothing was saved.`;
  return null;
};

/** Save of a discussion note card: Discussion Notes row by its Note ID. */
export function planNote(id: string, shown: NoteFields, next: NoteFields): WriteOp[] | string {
  if (!id.trim()) return "This note has no Note ID in the sheet, so it cannot be saved from here. Give it an id in the sheet first.";
  const c = changes(NOTE_COLS, shown, next);
  return noteBad(c) ?? setOp(NOTES_TAB, NOTE_KEY, id, c);
}

type Rec = Record<string, string>;
/** The id a new note takes: the highest D-number in use + 1 (never "count + 1"), two digits at least. */
export const nextNoteId = (ids: readonly string[]): string => nextId(ids, "D");
/** Is this very note (same date, topic and text) in the tab already? */
export const noteThere = (rows: readonly Rec[], n: NoteFields): boolean =>
  rows.some((r) => (r[NOTE_COLS.date] ?? "") === n.date && (r[NOTE_COLS.topic] ?? "").trim() === n.topic.trim() && (r[NOTE_COLS.discussed] ?? "").trim() === n.discussed.trim());

/**
 * "+ Add note" → Save: one new Discussion Notes row. `rows` = a FRESH read of the tab (records by header). The id is the
 * next free one of that read; the row is appended by that id, so a repeat writes nothing. The same note (date, topic,
 * text) already in the tab = nothing to write.
 */
export function planNewNote(rows: readonly Rec[], next: NoteFields): WriteOp[] | string {
  const blank = Object.fromEntries(Object.keys(NOTE_COLS).map((k) => [k, ""])) as NoteFields;
  const c = changes(NOTE_COLS, blank, next);
  if (!next.topic.trim()) return `${NOTE_COLS.topic} cannot be left empty. Nothing was saved.`;
  if (!next.discussed.trim()) return `${NOTE_COLS.discussed} cannot be left empty. Nothing was saved.`;
  if (!next.date) return `${NOTE_COLS.date}: give the date of the note. Nothing was saved.`;
  const bad = noteBad(c);
  if (bad) return bad;
  if (noteThere(rows, next)) return [];
  const id = nextNoteId(rows.map((r) => r[NOTE_KEY] ?? ""));
  return [{ kind: "append", sheet: SHEET, tab: NOTES_TAB, key: { header: NOTE_KEY, value: id }, row: { [NOTE_KEY]: id, ...c.set }, typed: TYPED[NOTES_TAB] }];
}
