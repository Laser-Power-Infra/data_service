// Extruder assembly (Cable mfg unit new) – data and pure logic of the app ported from
// reference/khg-apps/extruder-assembly.html. Reads the EXTRUDER sheet's tabs Tracker, Items Required,
// Discussion Notes and Responsible Person Master, live through lib/khg/live.ts, columns by HEADER NAME
// (docs/khg-sheet-map.md). Dates stay as the sheet stores them (d-Mon-yy). Nothing in this file writes a sheet:
// Save is planned in lib/khg/links-tracker.ts and run by components/khg/apps/extruder-assembly/actions.ts.
// No value import of lib/khg/live.ts here: the client components import this file, and the reader (googleapis) is
// server only. The live read itself is made in components/khg/apps/extruder-assembly/index.tsx.
import type { LiveRead } from "../live.ts";

/** The tabs the app reads (the source: Tracker!A2:Z60, 'Items Required'!A2:O60, 'Responsible Person Master'!A2:A100, 'Discussion Notes'!A2:I200). */
export const TABS = { tracker: "Tracker", items: "Items Required", notes: "Discussion Notes", people: "Responsible Person Master" } as const;

// Hard-coded in the source, text unchanged.
export const HEADER = { title: "Extruder assembly", sub: "CCV line · tap any card to update it. Changes save straight to the tracker sheet." } as const;
/** Activity status buttons (source ST). */
export const ST = ["Not Started", "In Progress", "Blocked", "On Hold", "Completed"] as const;
/** Procurement status list (source PS). */
export const PS = ["To check", "Available in stock", "Available – needs repair", "To buy", "Ordered", "Received", "Not required"] as const;
/** Note decision status list (source NS). */
export const NS = ["Discussed", "To confirm", "Decided", "Closed"] as const;
/** Item phase list. */
export const PHASES = ["Not decided", "Current phase", "Next phase"] as const;

export type TabKey = "A" | "I" | "N";
export type Filter = readonly [key: string, label: string];
/** Filter chips of the Activities tab (source AF). */
export const AF: readonly Filter[] = [["all", "All"], ["disc", "Discussed"], ["nodisc", "Not discussed"], ["open", "Can start now"], ["red", "Red"], ["wait", "Waiting / locked"], ["done", "Completed"]];
/** Filter chips of the Items needed tab (source IF). */
export const IF: readonly Filter[] = [["all", "All"], ["vend", "Vendors discussed"], ["cur", "Current phase"], ["next", "Next phase"], ["nd", "Phase not decided"], ["disc", "Discussed"], ["nodisc", "Not discussed"], ["check", "To check"], ["buy", "To buy / ordered"], ["ok", "Available / received"]];
/** Filter chips of the Notes tab (source NF); "new" opens the new-note sheet, it is not a filter. */
export const NF: readonly Filter[] = [["all", "All"], ["new", "+ Add note"], ["conf", "To confirm"], ["dec", "Decided"]];
export const filtersOf = (tab: TabKey): readonly Filter[] => (tab === "A" ? AF : tab === "I" ? IF : NF);

/** One Tracker row. `text` = every cell of the row joined, what the search box looks in (as the source). */
export type Activity = {
  id: string; gate: string; activity: string; department: string; scope: string; owner: string; dependsOn: string;
  plannedStart: string; plannedFinish: string; actualStart: string; actualFinish: string; status: string; gateCheck: string;
  delayStatus: string; daysDelay: string; rag: string; blocker: string; nextAction: string; nextActionDate: string; remarks: string; text: string;
};
/** One Items Required row. */
export type Item = {
  id: string; activityId: string; item: string; suggested: string; actual: string; unit: string; requiredQty: string; availableQty: string;
  status: string; requiredBy: string; owner: string; remarks: string; phase: string; text: string;
};
/** One Discussion Notes row. */
export type Note = { id: string; date: string; topic: string; linked: string; discussed: string; status: string; owner: string; nextStep: string; source: string; text: string };

export type ExtruderData = { acts: Activity[]; items: Item[]; notes: Note[]; people: string[] };
export const EMPTY: ExtruderData = { acts: [], items: [], notes: [], people: [] };

type Rec = Record<string, string>;
const v = (r: Rec, h: string) => r[h] ?? "";
const textOf = (r: Rec) => Object.values(r).join(" ");

/** Tracker records → activities; a row without an Activity / Milestone is left out (as the source). */
export const activitiesOf = (rows: Rec[]): Activity[] =>
  rows
    .filter((r) => v(r, "Activity / Milestone"))
    .map((r) => ({
      id: v(r, "Activity ID"), gate: v(r, "Gate (auto)"), activity: v(r, "Activity / Milestone"), department: v(r, "Department"),
      scope: v(r, "Scope / Immediate Next Step"), owner: v(r, "Responsible Person"), dependsOn: v(r, "Depends On (Activity ID)"),
      plannedStart: v(r, "Planned Start"), plannedFinish: v(r, "Planned Finish"), actualStart: v(r, "Actual Start"), actualFinish: v(r, "Actual Finish"),
      status: v(r, "Status"), gateCheck: v(r, "Gate Check (auto)"), delayStatus: v(r, "Delay Status (auto)"), daysDelay: v(r, "Days Delay (auto)"),
      rag: v(r, "RAG (auto)"), blocker: v(r, "Delay / Blocker Reason"), nextAction: v(r, "Next Action"),
      nextActionDate: v(r, "Target Date for Next Action"), remarks: v(r, "Remarks"), text: textOf(r),
    }));

/** Items Required records → items; a row without an Item / Requirement is left out. */
export const itemsOf = (rows: Rec[]): Item[] =>
  rows
    .filter((r) => v(r, "Item / Requirement"))
    .map((r) => ({
      id: v(r, "Item ID"), activityId: v(r, "Related Activity ID"), item: v(r, "Item / Requirement"),
      suggested: v(r, "Suggested type & specification (Claude – to confirm)"), actual: v(r, "Available / actual (filled by plant)"),
      unit: v(r, "Unit"), requiredQty: v(r, "Required Qty"), availableQty: v(r, "Available Qty"), status: v(r, "Procurement Status"),
      requiredBy: v(r, "Required By"), owner: v(r, "Responsible Person"), remarks: v(r, "Remarks / Vendor"), phase: v(r, "Phase"), text: textOf(r),
    }));

/** Discussion Notes records → notes; a row with neither a Note ID nor a discussion text is left out. */
export const notesOf = (rows: Rec[]): Note[] =>
  rows
    .filter((r) => v(r, "Note ID") || v(r, "What was discussed / decided"))
    .map((r) => ({
      id: v(r, "Note ID"), date: v(r, "Date"), topic: v(r, "Topic"), linked: v(r, "Linked Activity / Item ID"),
      discussed: v(r, "What was discussed / decided"), status: v(r, "Decision status"), owner: v(r, "Owner"), nextStep: v(r, "Next step"),
      source: v(r, "Source"), text: textOf(r),
    }));

/** Responsible Person Master records → the names. */
export const peopleOf = (rows: Rec[]): string[] => rows.map((r) => v(r, "Responsible Person")).filter(Boolean);

/** The tabs' records (lib/khg/live.ts `records`) → the app's data; a missing tab gives an empty list, never invented rows. */
export const dataOf = (t: { tracker: Rec[]; items: Rec[]; notes: Rec[]; people: Rec[] }): ExtruderData => ({
  acts: activitiesOf(t.tracker),
  items: itemsOf(t.items),
  notes: notesOf(t.notes),
  people: peopleOf(t.people),
});

/** The line under the search box: the source's "Updated hh:mm · …" on a good read, the reader's reason line otherwise. */
export function messageOf(read: LiveRead, d: ExtruderData): string {
  if (!read.ok) return read.message;
  const t = read.at.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
  return `Updated ${t} · ${d.acts.length} activities, ${d.items.length} items, ${d.notes.length} notes`;
}

// ── Pure logic of the source ────────────────────────────────────────────────────────────────────────────────────

/** The ids a note names in "Linked Activity / Item ID" (split on spaces and commas). */
export const noteIds = (linked: string): string[] => (linked || "").split(/[ ,]+/).filter(Boolean);
/** The notes that name an activity / item id. */
export const linkedNotes = (notes: readonly Note[], id: string): Note[] => notes.filter((n) => noteIds(n.linked).includes(id));
export const noteCount = (notes: readonly Note[], id: string): number => linkedNotes(notes, id).length;
/** True when a note naming the id says "vendor" in its topic or text. */
export const vendorsDiscussed = (notes: readonly Note[], id: string): boolean =>
  notes.some((n) => noteIds(n.linked).includes(id) && /vendor/i.test(`${n.topic || ""} ${n.discussed || ""}`));
/** Text of the amber note chip: "1 discussion note" / "2 discussion notes". */
export const noteTagText = (count: number): string => `${count} discussion note${count > 1 ? "s" : ""}`;

/** Chip class of a Gate Check value. */
export function gcClass(g: string): "" | "gc-Open" | "gc-Lock" | "gc-Wait" | "gc-Warn" {
  g = g || "";
  return g.startsWith("Open") ? "gc-Open" : g.startsWith("Locked") ? "gc-Lock" : g.startsWith("Waiting") ? "gc-Wait" : g.includes("Started before") ? "gc-Warn" : "";
}
/** Chip class of a status: st- + its first word (st-Completed, st-Blocked, st-In are coloured). */
export const stClass = (status: string): string => `st-${(status || "").split(" ")[0]}`;
/** Left-border class of an activity card: its RAG, only the three the app colours. */
export const ragClass = (rag: string): "" | "Red" | "Amber" | "Green" => (rag === "Red" || rag === "Amber" || rag === "Green" ? rag : "");

/** The gates in the order they first appear in the Tracker. */
export const gatesOf = (acts: readonly Activity[]): string[] => [...new Set(acts.map((a) => a.gate))];
export const doneOf = (acts: readonly Activity[]): number => acts.filter((a) => a.status === "Completed").length;
/** Width of a gate's progress bar, whole per cent. */
export const pctOf = (done: number, all: number): number => (all ? Math.round((done / all) * 100) : 0);

const hit = (text: string, q: string) => !q || text.toLowerCase().includes(q);
const norm = (q: string) => q.trim().toLowerCase();

export function filterActs(acts: readonly Activity[], notes: readonly Note[], o: { gate: string; filt: string; q: string }): Activity[] {
  const q = norm(o.q);
  return acts.filter((a) => {
    const g = a.gateCheck || "";
    if (o.gate && a.gate !== o.gate) return false;
    if (o.filt === "open" && !(g.startsWith("Open") && a.status !== "Completed")) return false;
    if (o.filt === "red" && a.rag !== "Red") return false;
    if (o.filt === "wait" && !(g.startsWith("Locked") || g.startsWith("Waiting"))) return false;
    if (o.filt === "done" && a.status !== "Completed") return false;
    if (o.filt === "disc" && !noteCount(notes, a.id)) return false;
    if (o.filt === "nodisc" && noteCount(notes, a.id)) return false;
    return hit(a.text, q);
  });
}

export function filterItems(items: readonly Item[], notes: readonly Note[], o: { filt: string; q: string }): Item[] {
  const q = norm(o.q);
  return items.filter((x) => {
    const s = x.status || "";
    if (o.filt === "disc" && !noteCount(notes, x.id)) return false;
    if (o.filt === "nodisc" && noteCount(notes, x.id)) return false;
    if (o.filt === "vend" && !vendorsDiscussed(notes, x.id)) return false;
    const ph = x.phase || "Not decided";
    if (o.filt === "cur" && ph !== "Current phase") return false;
    if (o.filt === "next" && ph !== "Next phase") return false;
    if (o.filt === "nd" && ph !== "Not decided") return false;
    if (o.filt === "check" && s !== "To check") return false;
    if (o.filt === "buy" && !(s === "To buy" || s === "Ordered")) return false;
    if (o.filt === "ok" && !(s.startsWith("Available") || s === "Received" || s === "Not required")) return false;
    return hit(x.text, q);
  });
}

/** The notes list: filtered, newest (last in the sheet) first. */
export function filterNotes(notes: readonly Note[], o: { filt: string; q: string }): Note[] {
  const q = norm(o.q);
  return notes
    .filter((n) => {
      const s = n.status || "";
      if (o.filt === "conf" && s !== "To confirm") return false;
      if (o.filt === "dec" && s !== "Decided") return false;
      return hit(n.text, q);
    })
    .reverse();
}

/** Left-border class of an item card, from its procurement status (blank = To check). */
export function itemColour(status: string): "Red" | "Amber" | "Green" {
  const s = status || "To check";
  return s === "To buy" ? "Red" : s === "To check" || s.includes("repair") ? "Amber" : "Green";
}
/** Left-border class of a note card, from its decision status (blank = Discussed). */
export function noteColour(status: string): "" | "Amber" | "Green" {
  const s = status || "Discussed";
  return s === "To confirm" ? "Amber" : s === "Decided" ? "Green" : "";
}
/** The phase chip of an item: class and text. */
export function phaseTag(phase: string): { cls: "st-In" | "nn" | "gc-Wait"; text: string } {
  const p = phase || "";
  return { cls: p === "Current phase" ? "st-In" : p === "Next phase" ? "nn" : "gc-Wait", text: p && p !== "Not decided" ? p : "Phase not decided" };
}


const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** A day as the sheet stores it, d-Mon-yy, in IST (e.g. 5-Dec-26). */
export function sheetDate(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return `${ist.getUTCDate()}-${MONTHS[ist.getUTCMonth()]}-${String(ist.getUTCFullYear() % 100).padStart(2, "0")}`;
}
