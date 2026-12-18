// Capital goods purchase – the writes of the PENDING screen and the MD CHECKLIST, with their link rules
// (docs/khg-apps-rules.md section 5: L1, L2, L3, L4). Pure planners: what the page showed + a fresh read (rows as records
// keyed by header) → the write-set of one action (lib/khg/write.ts), or the reason it is refused. No I/O here.
// The texts are the source app's (reference/khg-apps/capital-goods.html: draftSave, setDrop, dropVendorQ, autoSave, the
// checklist tick) – no renaming. Rows are found by key: pending P##, checklist G## / R##, Gmail thread id.
import { APP_TABS, H, PST, SC, col, isThread, type Rec } from "./apps/capital-goods.ts";
import { nextId, STALE, type WriteOp } from "./write.ts";

const PI = { sheet: "CAPGOODS", tab: APP_TABS.pi } as const;
const MC = { sheet: "CAPGOODS", tab: APP_TABS.mc } as const;
const OV = { sheet: "CAPGOODS", tab: APP_TABS.ov } as const;

/** A vendor of the RFQ list as the app shows it (capital-goods.ts `build`): thread id, RFQ, company, our status. */
export type VendorLite = { key: string; rfq: string; name: string; st: string };
/** What a fresh read gave, for the planners that follow links. */
export type Fresh = {
  pending: Rec[];
  checklist: Rec[];
  vendors: VendorLite[];
  /** Thread ids that already have a row in App – RFQ Vendors. */
  ovThreads: readonly string[];
  /** Now in IST, "15-Dec-2026 14:05" (write.ts `istStamp`). */
  stamp: string;
};
/** "15-Dec-2026 14:05" → "15-Dec". */
export const ddMon = (stamp: string) => stamp.slice(0, 6);

const pid = (r: Rec) => col(r, H.pi.id).trim();
const rowOf = (pending: readonly Rec[], id: string) => pending.find((r) => pid(r) === id.trim());
const askedUs = (r: Rec) => /asked us/i.test(col(r, H.pi.type));
/** The Gmail thread ids written in a text (the app's `isThread` pattern: 12 or more hex digits). */
export const threadsIn = (text: string): string[] => (text.match(/(?<![0-9a-z])[0-9a-f]{12,}(?![0-9a-z])/g) ?? []).filter(isThread);
const onThread = (r: Rec, th: string) => threadsIn(col(r, H.pi.note)).includes(th);
const CLOSED = /^(sent|reminder sent|done|dropped|closed)/i;
/**
 * One write per row: set ops on the same tab and key become one (the first one's `expect`, every cell, a later value
 * winning), so two follow-ups that meet on one checklist row are written once with the final note.
 */
export function mergeSets(ops: WriteOp[]): WriteOp[] {
  const out: WriteOp[] = [];
  const at = new Map<string, number>();
  for (const op of ops) {
    if (op.kind !== "set") {
      out.push(op);
      continue;
    }
    const k = [op.sheet, op.tab, op.key.header, op.key.value.trim()].join(" | ");
    const i = at.get(k);
    const first = i === undefined ? undefined : out[i];
    if (i === undefined || first?.kind !== "set") {
      at.set(k, out.length);
      out.push(op);
    } else out[i] = { ...first, set: { ...first.set, ...op.set }, ...(first.expect || op.expect ? { expect: { ...op.expect, ...first.expect } } : {}) };
  }
  return out;
}
const setPi = (id: string, set: Record<string, string>, expect?: Record<string, string>): WriteOp => ({ kind: "set", ...PI, key: { header: H.pi.id, value: id.trim() }, set, ...(expect ? { expect } : {}) });

// ---- L2: a pending status that closes the item → the MD Checklist rows that name it ----
const FOLLOW = /^(Sent \d{1,2}-[A-Z][a-z]{2}|Done|Dropped)$/;
/** The checklist note of a pending status: "Sent dd-Mon" / "Done" / "Dropped"; null for a status with no follow-up. */
export function followNote(status: string, todayDdMon: string): string | null {
  const s = status.trim();
  return /^(sent|reminder sent)$/i.test(s) ? `Sent ${todayDdMon}` : /^done$/i.test(s) ? "Done" : /^dropped$/i.test(s) ? "Dropped" : null;
}
/** The note with the follow-up text at its end: what was there is kept (it names the P##), an earlier follow-up is replaced. */
export function withFollowUp(note: string, text: string): string {
  const parts = note.split(/\s+–\s+/);
  if (FOLLOW.test(parts[parts.length - 1].trim())) parts.pop();
  const base = parts.join(" – ").trim();
  return base ? `${base} – ${text}` : text;
}
const namesPending = (r: Rec, id: string) => new RegExp(`(^|[^A-Za-z0-9])${id.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`).test(`${col(r, H.mc.item)} ${col(r, H.mc.note)}`);

/**
 * L2. Pending status → Sent / Reminder sent / Done / Dropped: every MD Checklist row naming that P## (in its Item or
 * Note) gets the note; an R row ("MD to come back") is also ticked. Any other status: nothing. `stamp` (optional) is
 * written as "Ticked on" of a row this ticks. `tick` false (the user is not the MD – rules section 1: only the MD ticks
 * the MD Checklist): the note is written and the tick is left to him.
 */
export function statusFollowUps(pendingId: string, newStatus: string, checklist: Record<string, string>[], todayDdMon: string, stamp = "", tick = true): WriteOp[] {
  const text = followNote(newStatus, todayDdMon);
  if (!text || !pendingId.trim()) return [];
  const ops: WriteOp[] = [];
  const seen = new Set<string>();
  for (const r of checklist) {
    const id = col(r, H.mc.id).trim();
    if (!id || seen.has(id) || !namesPending(r, pendingId)) continue;
    seen.add(id);
    const note = col(r, H.mc.note);
    const set: Record<string, string> = { [H.mc.note]: withFollowUp(note, text) };
    const isR = /^R\d/i.test(id) || col(r, H.mc.part).trim() === "MD to come back";
    if (tick && isR && !/^(yes|true)$/i.test(col(r, H.mc.ticked).trim())) {
      set[H.mc.ticked] = "Yes";
      if (stamp) set[H.mc.on] = stamp;
    }
    ops.push({ kind: "set", ...MC, key: { header: H.mc.id, value: id }, set, expect: { [H.mc.note]: note } });
  }
  return ops;
}

// ---- L4: RFQ vendor "Answered – reply sent" → its "Vendor asked us" pending row → Sent ----
/**
 * L4. The "Vendor asked us" Pending rows of this Gmail thread (the thread id is in their Decision / note) that are still
 * open → Status "Sent". With `checklist` and `todayDdMon` the L2 follow-ups of that status are added; `stamp` is written
 * as "Updated on".
 */
export function answeredFollowUps(threadId: string, pending: Record<string, string>[], checklist?: Record<string, string>[], todayDdMon = "", stamp = "", tick = true): WriteOp[] {
  const th = threadId.trim();
  if (!isThread(th)) return [];
  const ops: WriteOp[] = [];
  for (const r of pending) {
    const id = pid(r), status = col(r, H.pi.status);
    if (!id || !askedUs(r) || !onThread(r, th) || CLOSED.test(status.trim())) continue;
    ops.push(setPi(id, { [H.pi.status]: "Sent", ...(stamp ? { [H.pi.upd]: stamp } : {}) }, { [H.pi.status]: status }));
    if (checklist) ops.push(...statusFollowUps(id, "Sent", checklist, todayDdMon, stamp, tick));
  }
  return mergeSets(ops);
}

// ---- L1: a new MD request → a Pending row and an MD Checklist row ----
export type MdRequest = { item: string; subject?: string; vendor?: string; rfq?: string; type?: string; note?: string };
/**
 * L1. New MD request → a new Pending row with the next P## (Status "Open") and a new MD Checklist row with the next G##
 * (Part "Given by MD", the same Item, Note "tracked as Pending P##"). The source app has no control that makes one, so
 * nothing on the page calls this yet.
 */
export function mdRequestOps(req: MdRequest, f: Pick<Fresh, "pending" | "checklist" | "stamp">): WriteOp[] | string {
  const item = req.item.trim();
  if (!item) return "Type the request first.";
  const p = nextId(f.pending.map(pid), "P");
  const g = nextId(f.checklist.map((r) => col(r, H.mc.id)), "G");
  return [
    { kind: "append", ...PI, key: { header: H.pi.id, value: p }, row: { [H.pi.id]: p, [H.pi.item]: item, [H.pi.vendor]: req.vendor?.trim() ?? "", [H.pi.rfq]: req.rfq?.trim() ?? "", [H.pi.status]: "Open", [H.pi.note]: req.note?.trim() ?? "", [H.pi.upd]: f.stamp, [H.pi.subject]: req.subject?.trim() ?? "", [H.pi.type]: req.type?.trim() ?? "" } },
    { kind: "append", ...MC, key: { header: H.mc.id, value: g }, row: { [H.mc.id]: g, [H.mc.part]: "Given by MD", [H.mc.item]: item, [H.mc.subject]: req.subject?.trim() ?? "", [H.mc.date]: ddMon(f.stamp), [H.mc.note]: `tracked as Pending ${p}` } },
  ];
}

// ---- The RFQ vendor status that goes with a dropped / restored query (the source's vendStatus) ----
const DUE = "Query – our reply due", QDROP = "Query dropped";
function vendorStatusOp(v: VendorLite, st: string, ovThreads: readonly string[]): WriteOp {
  const key = { header: H.ov.thread, value: v.key };
  return ovThreads.includes(v.key)
    ? { kind: "set", ...OV, key, set: { [H.ov.status]: st }, expect: { [H.ov.status]: v.st } }
    : { kind: "append", ...OV, key, row: { [H.ov.thread]: v.key, [H.ov.rfq]: v.rfq, [H.ov.company]: v.name, [H.ov.status]: st } };
}

// ---- Drop this query / Undo drop (Pending card and, later, the Home screen) ----
export type DropInput = {
  /** From the Pending card: the P## of the row. */
  pendingId?: string;
  /** From the Home screen: the Gmail thread id of the vendor's query. */
  threadId?: string;
  undo: boolean;
  /** The Status the page showed for the pending row (stale check); left out = not checked. */
  shownStatus?: string;
};
/**
 * 🗑️ Drop this query / ↩️ Undo drop, as the source writes it. Pending row: Status "Dropped" (undo: "Open"), Updated on,
 * Draft decision "DROPPED – MD <time>" (undo: "UNDO DROP – MD <time>"). RFQ vendor of the same thread: "Query – our reply
 * due" → "Query dropped" (undo: back). A drop also makes the L2 checklist follow-ups of status Dropped.
 * Everything is checked on the fresh read and written with `expect`, so a change made meanwhile refuses the action:
 *  - by pending id (Pending card): that row (undo: only while it is Dropped); the vendors of the threads in its note, only
 *    from "Query – our reply due" (undo: from "Query dropped").
 *  - by thread id (Home screen): the vendor must still be "Query – our reply due" (undo: "Query dropped"), else stale; with
 *    it ALL the "Vendor asked us" rows of that thread that are still open (undo: all that are Dropped) – a Sent or Done
 *    row is never touched.
 */
export function dropOps(i: DropInput, f: Fresh): WriteOp[] | string {
  const from = i.undo ? QDROP : DUE, to = i.undo ? DUE : QDROP;
  const ops: WriteOp[] = [];
  const done = new Set<string>();
  const vend = (v: VendorLite) => {
    if (done.has(v.key)) return;
    done.add(v.key);
    ops.push(vendorStatusOp(v, to, f.ovThreads));
  };
  let rows: Rec[];
  if (i.pendingId?.trim()) {
    const row = rowOf(f.pending, i.pendingId);
    if (!row) return `${i.pendingId.trim()} is not in the Pending list any more – reload.`;
    const status = col(row, H.pi.status);
    if ((i.shownStatus !== undefined && i.shownStatus !== status) || (i.undo && !/^dropped/i.test(status.trim()))) return STALE;
    const ths = threadsIn(col(row, H.pi.note));
    for (const v of f.vendors) if (ths.includes(v.key) && v.st === from) vend(v);
    rows = [row];
  } else {
    const th = i.threadId?.trim() ?? "";
    if (!isThread(th)) return "No pending item or mail thread given.";
    const v = f.vendors.find((x) => x.key === th);
    if (!v) return "This vendor is not in the RFQ list any more – reload.";
    if (v.st !== from) return STALE;
    vend(v);
    rows = f.pending.filter((r) => pid(r) && askedUs(r) && onThread(r, th) && (i.undo ? /^dropped/i.test(col(r, H.pi.status).trim()) : !CLOSED.test(col(r, H.pi.status).trim())));
  }
  for (const row of rows) {
    const id = pid(row);
    ops.push(setPi(id, { [H.pi.status]: i.undo ? "Open" : "Dropped", [H.pi.upd]: f.stamp, [H.pi.decision]: `${i.undo ? "UNDO DROP" : "DROPPED"} – MD ${f.stamp}` }, { [H.pi.status]: col(row, H.pi.status) }));
    if (!i.undo) ops.push(...statusFollowUps(id, "Dropped", f.checklist, ddMon(f.stamp), f.stamp));
  }
  return mergeSets(ops);
}

// ---- The MD's decision on a draft (L3) ----
export type Decision = "approve" | "redraft" | "suggest" | "hold" | "stop";
/** The text of the decision cell, as the source app writes it. `stop` here is the reminder's "No further reminder". */
export function decisionText(d: Decision, stamp: string): string {
  return d === "approve" ? `APPROVED – by MD ${stamp} (not sent yet)` : d === "redraft" ? `REDRAFT – asked by MD ${stamp}` : d === "suggest" ? `REDRAFT WITH MD SUGGESTION – ${stamp}` : d === "hold" ? `HOLD – MD ${stamp}` : `NO FURTHER REMINDER – MD ${stamp}`;
}
export type DecisionInput = { id: string; decision: Decision; suggestion?: string; shown: { status: string; decision: string } };
/**
 * L3. The MD's decision → only the decision cell (and the suggestion cell beside it: the text of a suggestion, else
 * cleared, as in the source). Approve is not send: nothing else is written. "No further reminder" → Status "Dropped" too
 * (with its L2 follow-ups); on a "Vendor asked us" row the same button is "Drop this query" (`dropOps`).
 */
export function decisionOps(i: DecisionInput, f: Fresh): WriteOp[] | string {
  const row = rowOf(f.pending, i.id);
  if (!row) return `${i.id.trim()} is not in the Pending list any more – reload.`;
  const id = pid(row);
  if (i.decision === "stop" && askedUs(row)) return dropOps({ pendingId: id, undo: false, shownStatus: i.shown.status }, f);
  if (i.decision === "approve" && !/^approve/i.test(col(row, H.pi.item))) return "Approve is for a draft sent for approval only.";
  const sug = i.decision === "suggest" ? (i.suggestion ?? "").trim() : "";
  if (i.decision === "suggest" && !sug) return "Please type your suggestion.";
  const expect = { [H.pi.status]: i.shown.status, [H.pi.decision]: i.shown.decision };
  const set: Record<string, string> = { [H.pi.decision]: decisionText(i.decision, f.stamp), [H.pi.suggestion]: sug };
  if (i.decision !== "stop") return [setPi(id, set, expect)];
  return [setPi(id, { ...set, [H.pi.status]: "Dropped", [H.pi.upd]: f.stamp }, expect), ...statusFollowUps(id, "Dropped", f.checklist, ddMon(f.stamp), f.stamp)];
}

// ---- The other taps of a pending card: send choice, status, note ----
/** Reminder send choice (MD): the chosen text into its cell, nothing else. */
export function choiceOps(i: { id: string; choice: string; shown: string }): WriteOp[] | string {
  if (!SC.includes(i.choice)) return "Not a send choice of this app.";
  return [setPi(i.id, { [H.pi.choice]: i.choice }, { [H.pi.choice]: i.shown })];
}
/** A status that is, or was, Dropped is the MD's (rules section 1: Drop). */
export const statusNeedsMd = (from: string, to: string) => /^dropped/i.test(from.trim()) || /^dropped/i.test(to.trim());
/** A status button: Status and Updated on, plus the L2 follow-ups when the item is Done or Dropped; `md` false: the
 *  follow-up writes the checklist note only, never the MD's tick. */
export function statusOps(i: { id: string; status: string; shown: string }, f: Pick<Fresh, "checklist" | "stamp">, md = true): WriteOp[] | string {
  if (!PST.includes(i.status)) return "Not a status of this app.";
  return [setPi(i.id, { [H.pi.status]: i.status, [H.pi.upd]: f.stamp }, { [H.pi.status]: i.shown }), ...statusFollowUps(i.id.trim(), i.status, f.checklist, ddMon(f.stamp), f.stamp, md)];
}
/** Decision / note: the text into its cell, nothing else. */
export function noteOps(i: { id: string; note: string; shown: string }): WriteOp[] {
  return [setPi(i.id, { [H.pi.note]: i.note.trim() }, { [H.pi.note]: i.shown })];
}

// ---- MD Checklist tick ----
/** The MD's tick: Ticked (MD) "Yes" with the time in Ticked on; un-ticked: "No" and the time cleared (as the source). */
export function tickOps(i: { id: string; ticked: boolean; shown: string }, stamp: string): WriteOp[] {
  return [{ kind: "set", ...MC, key: { header: H.mc.id, value: i.id.trim() }, set: { [H.mc.ticked]: i.ticked ? "Yes" : "No", [H.mc.on]: i.ticked ? stamp : "" }, expect: { [H.mc.ticked]: i.shown } }];
}
