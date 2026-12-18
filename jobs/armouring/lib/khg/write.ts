// The one way the Cable mfg unit new apps write a KHG sheet (docs/khg-apps-rules.md sections 3 and 4). Pure: the sheet
// client is passed in (lib/khg/sheet-io.ts on the server, a fake in tests), so every rule here is tested without a sheet.
//   - One action = one write-set: every target is read first; all its writes happen, or none (written cells are put back).
//   - Rows are found by KEY (a header's value), never by row number; a key found twice is refused, never guessed.
//   - Before each update the row is read again: if a cell the page showed has changed since, the action is refused.
//   - No duplicates: a row is appended only when a fresh read shows its key absent; the same action id twice writes nothing.
//   - Only allow-listed sheets and tabs; Mail Log is never written (rule L8: n8n only).
//   - Every write is logged in CAPGOODS 'App – Change Log': time IST, sheet › tab, row key, field, user, action id, old, new.
import { KHG_SHEETS, type KhgSheet } from "./live.ts";

/** The tabs the apps may write (docs/khg-sheet-map.md names, en dash kept). Anything else is refused. */
export const WRITE_TABS: Record<KhgSheet, readonly string[]> = {
  CAPGOODS: ["App – RFQ Vendors", "App – Pending Items", "App – MD Checklist", "App – Requirement Site", "App – Alerts", "App – Change Log"],
  CALLLIST: ["Call Log", "Control"],
  MASTER: ["Tracker", "Meeting Updates"],
  CCVBLDG: [],
  EXTRUDER: ["Tracker", "Items Required", "Discussion Notes", "Meeting Updates"],
  LANDFILL: ["Daily Entries"],
  WALL: [],
  CAGES: ["Cage Work"],
  LINTUCIV: [],
  LINTUBOQ: [],
};
export const LOG = { sheet: "CAPGOODS", tab: "App – Change Log" } as const;
export const LOG_HEAD = ["Date & time", "Tab", "Key", "What changed", "Old", "New"] as const;

export type OutCell = { col: number; value: string; entered?: boolean };
/** What the engine needs from a sheet. `row` and `col` are 0-based; values are written as plain text (never as a formula). */
export type SheetIO = {
  /** A whole tab as shown (FORMATTED_VALUE), every cell a string. */
  read(sheet: KhgSheet, tab: string): Promise<string[][]>;
  /** Cells of one row, written as plain text. */
  /** `entered`: the cell is a date or a number and goes in as a person would type it, so the sheet's own formulas can use it. */
  write(sheet: KhgSheet, tab: string, row: number, cells: OutCell[]): Promise<void>;
  /** New rows after the tab's last row, all in ONE call (the sheet makes room: two writers never take the same row).
   *  Returns the 0-based row of the first one. */
  append(sheet: KhgSheet, tab: string, rows: OutCell[][]): Promise<number>;
};

type Target = {
  sheet: KhgSheet;
  tab: string;
  /** 0-based row of the header row (default 0). */
  headerRow?: number;
  /** More headers of the key: the row must match these too (a key of two cells, e.g. Call ID + Logged at). */
  and?: Record<string, string>;
  /** Headers whose cells hold a date or a number: written as typed (a real date / number), never as text. Any other
   *  value in such a cell – and every other cell – is written as plain text, so nothing typed can run as a formula. */
  typed?: readonly string[];
};
/** Change cells of the row whose `key.header` cell equals `key.value`. `expect`: what the page showed (stale check). */
export type SetOp = Target & { kind: "set"; key: { header: string; value: string }; set: Record<string, string>; expect?: Record<string, string> };
/** Add a row, only if no row has this key yet (present = nothing written: the follow-up already happened). */
export type AppendOp = Target & { kind: "append"; key: { header: string; value: string }; row: Record<string, string> };
/** A key-value tab (label in column A, value in column B), e.g. CALLLIST 'Control'. */
export type KvOp = { kind: "kv"; sheet: KhgSheet; tab: string; label: string; value: string; expect?: string };
export type WriteOp = SetOp | AppendOp | KvOp;

export type WriteSet = { actionId: string; user: string; ops: WriteOp[]; now?: Date };
export type WriteResult =
  | { ok: true; already: boolean; written: number; /** Saved, but something needs a look (a key now there twice). */ warning?: string }
  | { ok: false; reason: "refused" | "stale" | "failed"; message: string };

export const STALE = "Changed by someone else – reload";
const norm = (h: string) => h.replace(/\s+/g, " ").trim();
const refuse = (message: string): WriteResult => ({ ok: false, reason: "refused", message });

/** Time in India as the sheets write it: 15-Dec-2026 14:05. */
export function istStamp(d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour === "24" ? "00" : p.hour}:${p.minute}`;
}

/** The next free id of a family (P07, G12, D3 …): highest number in use + 1, never "count + 1"; padded like the ids in use. */
export function nextId(ids: readonly string[], prefix: string, minPad = 2): string {
  let max = 0, pad = minPad;
  for (const id of ids) {
    const m = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`).exec(id.trim());
    if (!m) continue;
    max = Math.max(max, Number(m[1]));
    pad = Math.max(pad, m[1].length);
  }
  return prefix + String(max + 1).padStart(pad, "0");
}

/** Is this target on the allow-list? (Mail Log and every tab not listed are refused.) */
export const mayWrite = (sheet: string, tab: string) => Object.hasOwn(KHG_SHEETS, sheet) && (WRITE_TABS[sheet as KhgSheet] ?? []).includes(tab);

type Cell = { sheet: KhgSheet; tab: string; row: number; col: number; old: string; value: string; key: string; field: string; typed?: boolean };
/** A new row of an append op: its cells (their `row` is only where the plan pictures it) and how to find it again. */
type NewRow = { op: AppendOp; cells: Cell[] };

const NUMBER = /^-?\d{1,3}(,\d{2,3})*(\.\d+)?$|^-?\d+(\.\d+)?$/;
const DATE = /^\d{1,2}-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}|\d{4})( \d{1,2}:\d{2})?$/;
/** May this text go in "as typed"? Only a plain number or a d-Mon-yy / dd-Mon-yyyy [hh:mm] date – never anything else. */
export const isTypedValue = (v: string) => NUMBER.test(v.trim()) || DATE.test(v.trim());

const headCols = (rows: string[][], headerRow: number) => new Map((rows[headerRow] ?? []).map((h, i) => [norm(h), i] as const).filter(([h]) => h));
const firstFree = (rows: string[][]) => {
  let last = -1;
  rows.forEach((r, i) => { if (r.some((c) => c.trim())) last = i; });
  return last + 1;
};

/** The cells an op would write, from a fresh read of its tab; or the reason it may not. `null` cells = nothing to do. */
function plan(op: WriteOp, rows: string[][], pictured: Set<number>): { cells: Cell[]; append?: boolean } | { error: WriteResult } {
  const at = { sheet: op.sheet, tab: op.tab };
  if (op.kind === "kv") {
    const hits = rows.map((r, i) => [norm(r[0] ?? ""), i] as const).filter(([l]) => l === norm(op.label));
    if (hits.length !== 1) return { error: refuse(`${op.tab}: "${op.label}" ${hits.length ? "is there more than once" : "not found"}.`) };
    const row = hits[0][1], old = rows[row][1] ?? "";
    if (op.expect !== undefined && old !== op.expect) return { error: { ok: false, reason: "stale", message: STALE } };
    return { cells: old === op.value ? [] : [{ ...at, row, col: 1, old, value: op.value, key: op.label, field: op.label }] };
  }
  const headerRow = op.headerRow ?? 0;
  const cols = headCols(rows, headerRow);
  const keyCol = cols.get(norm(op.key.header));
  if (keyCol === undefined) return { error: refuse(`${op.tab}: column "${op.key.header}" not found.`) };
  if (!op.key.value.trim()) return { error: refuse(`${op.tab}: no key given.`) };
  const and: [number, string][] = [];
  for (const [h, v] of Object.entries(op.and ?? {})) {
    const c = cols.get(norm(h));
    if (c === undefined) return { error: refuse(`${op.tab}: column "${h}" not found.`) };
    and.push([c, v.trim()]);
  }
  const hits = rows.map((r, i) => i).filter((i) => i > headerRow && (rows[i][keyCol] ?? "").trim() === op.key.value.trim() && and.every(([c, v]) => (rows[i][c] ?? "").trim() === v));
  const fields = Object.entries(op.kind === "set" ? op.set : op.row);
  const typedHeads = new Set((op.typed ?? []).map(norm));
  for (const [h] of fields) if (!cols.has(norm(h))) return { error: refuse(`${op.tab}: column "${h}" not found.`) };
  if (op.kind === "append") {
    if (hits.length) return { cells: [] }; // the key is there: the row was added before; never a second one
    if ((op.row[op.key.header] ?? "").trim() !== op.key.value.trim() || Object.entries(op.and ?? {}).some(([h, v]) => (op.row[h] ?? "").trim() !== v.trim())) return { error: refuse(`${op.tab}: the new row must carry its key.`) };
    const row = firstFree(rows);
    return { append: true, cells: fields.filter(([, v]) => v !== "").map(([h, v]) => ({ ...at, row, col: cols.get(norm(h))!, old: "", value: v, key: op.key.value, field: h, typed: typedHeads.has(norm(h)) })) };
  }
  if (hits.length !== 1) return { error: refuse(`${op.tab}: ${op.key.value} ${hits.length ? "is there more than once" : "not found"}.`) };
  const row = hits[0];
  // A row added by an earlier op of this same set has no place in the sheet yet: its cells belong in that append.
  if (pictured.has(row)) return { error: refuse(`${op.tab}: ${op.key.value} is added in this same action – put its cells in the new row.`) };
  for (const [h, v] of Object.entries(op.expect ?? {})) {
    const c = cols.get(norm(h));
    if (c === undefined) return { error: refuse(`${op.tab}: column "${h}" not found.`) };
    if ((rows[row][c] ?? "") !== v) return { error: { ok: false, reason: "stale", message: STALE } };
  }
  return { cells: fields.map(([h, v]) => ({ ...at, row, col: cols.get(norm(h))!, old: rows[row][cols.get(norm(h))!] ?? "", value: v, key: op.key.value, field: h, typed: typedHeads.has(norm(h)) })).filter((c) => c.old !== c.value) };
}

const byRow = (cells: Cell[]) => {
  const m = new Map<string, Cell[]>();
  for (const c of cells) m.set(`${c.sheet}\n${c.tab}\n${c.row}`, [...(m.get(`${c.sheet}\n${c.tab}\n${c.row}`) ?? []), c]);
  return [...m.values()];
};

const out = (c: Cell, value = c.value): OutCell => ({ col: c.col, value, entered: !!c.typed && isTypedValue(value) });
const keyCount = (rows: string[][], op: AppendOp) => {
  const cols = headCols(rows, op.headerRow ?? 0);
  const want = [[op.key.header, op.key.value], ...Object.entries(op.and ?? {})].map(([h, v]) => [cols.get(norm(h)), v.trim()] as const);
  return rows.filter((r, i) => i > (op.headerRow ?? 0) && want.every(([c, v]) => c !== undefined && (r[c] ?? "").trim() === v)).length;
};

/**
 * Runs one action's write-set. Reads every target, checks every op, then writes: changed rows first, new rows next, the
 * log lines last (one call, so the action id is in the log only when the whole set is). A failed step puts back what
 * was written and reports it. The same action id a second time writes nothing (`already: true`).
 */
export async function runWriteSet(io: SheetIO, ws: WriteSet): Promise<WriteResult> {
  if (!ws.actionId.trim() || !ws.user.trim()) return refuse("No action id or user.");
  for (const op of ws.ops) if (!mayWrite(op.sheet, op.tab) || op.tab === LOG.tab) return refuse(`${op.sheet} › ${op.tab} is not a tab the apps may write.`);
  const tabs = new Map<string, string[][]>();
  const pictured = new Map<string, Set<number>>();
  const read = async (sheet: KhgSheet, tab: string) => {
    const k = `${sheet}\n${tab}`;
    if (!tabs.has(k)) tabs.set(k, await io.read(sheet, tab));
    return tabs.get(k)!;
  };
  let sets: Cell[] = [];
  const news: NewRow[] = [];
  let log: string[][];
  try {
    log = await read(LOG.sheet, LOG.tab);
    const what = headCols(log, 0).get("What changed");
    if (what === undefined) return refuse("The change log has no 'What changed' column.");
    if (log.some((r) => (r[what] ?? "").includes(`action ${ws.actionId}]`))) return { ok: true, already: true, written: 0 };
    for (const op of ws.ops) {
      const k = `${op.sheet}\n${op.tab}`;
      const rows = await read(op.sheet, op.tab);
      if (!pictured.has(k)) pictured.set(k, new Set());
      const p = plan(op, rows, pictured.get(k)!);
      if ("error" in p) return p.error;
      // a later op of the same set must see what an earlier one does (a row already added is never added again)
      for (const c of p.cells) {
        while (rows.length <= c.row) rows.push([]);
        rows[c.row] = [...rows[c.row]];
        while (rows[c.row].length <= c.col) rows[c.row].push("");
        rows[c.row][c.col] = c.value;
      }
      if (p.append && p.cells.length && op.kind === "append") {
        pictured.get(k)!.add(p.cells[0].row);
        news.push({ op, cells: p.cells });
      } else sets = sets.concat(p.cells);
    }
  } catch {
    return { ok: false, reason: "failed", message: "The sheet could not be read just now. Nothing was written." };
  }
  // one cell is changed once per action: two ops on the same cell would leave the first value for a put-back
  const seen = new Set<string>();
  for (const c of sets) {
    const k = `${c.sheet}\n${c.tab}\n${c.row}\n${c.col}`;
    if (seen.has(k)) return refuse(`${c.tab}: ${c.key} – "${c.field}" is changed twice in one action.`);
    seen.add(k);
  }
  const cells = [...sets, ...news.flatMap((n) => n.cells)];
  if (!cells.length) return { ok: true, already: true, written: 0 };

  const done: Cell[][] = [];
  const added: { n: NewRow; row: number }[] = [];
  try {
    for (const group of byRow(sets)) {
      done.push(group); // before the call: a call that fails half-way is put back too
      await io.write(group[0].sheet, group[0].tab, group[0].row, group.map((c) => out(c)));
    }
    for (const n of news) added.push({ n, row: await io.append(n.op.sheet, n.op.tab, [n.cells.map((c) => out(c))]) });
    const stamp = istStamp(ws.now ?? new Date());
    const cols = headCols(log, 0);
    const lines = cells.map((c) => {
      const line: Record<(typeof LOG_HEAD)[number], string> = { "Date & time": stamp, Tab: c.sheet === LOG.sheet ? c.tab : `${c.sheet} › ${c.tab}`, Key: c.key, "What changed": `${c.field} [by ${ws.user}; action ${ws.actionId}]`, Old: c.old, New: c.value };
      return LOG_HEAD.filter((h) => cols.has(h)).map((h) => ({ col: cols.get(h)!, value: line[h] }));
    });
    await io.append(LOG.sheet, LOG.tab, lines);
  } catch {
    let restored = true;
    const back = async (f: () => Promise<void>) => {
      try {
        await f();
      } catch {
        restored = false;
      }
    };
    for (const { n, row } of added.reverse()) await back(() => io.write(n.op.sheet, n.op.tab, row, n.cells.map((c) => out(c, ""))));
    for (const group of done.reverse()) await back(() => io.write(group[0].sheet, group[0].tab, group[0].row, group.map((c) => out(c, c.old))));
    return { ok: false, reason: "failed", message: restored ? "The sheet could not be written. Nothing was changed." : "The sheet could not be written and part of the change could not be put back – check the sheet." };
  }
  // Two people adding the same key in the same moment both get their row (nothing is lost); say so, so it is put right.
  let warning: string | undefined;
  for (const { n } of added) {
    try {
      if (keyCount(await io.read(n.op.sheet, n.op.tab), n.op) > 1) warning = `${n.op.tab}: ${n.op.key.value} is now there twice (someone added it in the same moment) – check the sheet.`;
    } catch {
      /* the write is done; the check is only a courtesy */
    }
  }
  return { ok: true, already: false, written: cells.length, ...(warning ? { warning } : {}) };
}
