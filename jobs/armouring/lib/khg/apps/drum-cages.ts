// Drum storage cages app (reference/khg-apps/drum-cages.html) – data loading and pure logic. Read only.
// Sheet CAGES, tab "Cage Work", columns found by header name (docs/khg-sheet-map.md). The client component imports
// only TYPES from this file (the live reader pulls in googleapis, server only).
import { records, tabOf, type LiveRead } from "../live";
import { liveTabs } from "../live-read";

export const CAGE_TAB = "Cage Work";
export const SHEET_URL = "https://docs.google.com/spreadsheets/d/1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34/edit";

/** Typed into the source app (not in the sheet): tile colour, handover date and note of each cage. Goes stale. */
export type Cage = { id: string; c: string; ho: string; note: string };
export const CAGES: readonly Cage[] = [
  { id: "A", c: "#2e7d32", ho: "01-Dec-2026", note: "Handed to Suman Sarkar" },
  { id: "B", c: "#1f5fbf", ho: "15-Dec-2026", note: "Morseda contractor" },
  { id: "C", c: "#8e44ad", ho: "14-Dec-2026", note: "Moved from 13-Dec at 10-Dec review" },
  { id: "M", c: "#b35c00", ho: "10-Dec-2026", note: "Handed to Suman Sarkar" },
];

/** Typed into the source app. Goes stale. */
export const NEXT_REVIEW = "Next review: Tue 15-Dec, 3 PM";
/** Typed into the source app ("Questions for Deepak ji"). Goes stale. */
export const QUESTIONS: readonly { lead: string; text: string }[] = [
  { lead: "Cage C:", text: "the 10-Dec review moved handover to 14-Dec, but the sheet still shows paver laying in progress and locking not started. Should Mohit confirm a firm date before Tuesday?" },
  { lead: "Cage B:", text: "the review said handover 15-Dec, the sheet says locking by 18-Dec. Which date should the tracker hold?" },
  { lead: "Damage after handover:", text: "agenda point 1 on 15-Dec. The person the cage was handed to watches over it, reports and gets repairs done, and gets a show cause notice issued to whoever caused it (tracker MTG-33)." },
];
export const QUESTIONS_NOTE = "Nothing is sent to anyone. Answer in the chat and the sheet gets updated.";

/** One row of "Cage Work" (a cage stage, or a meeting item whose Cage ID is MTG-…). */
export type WorkRow = {
  cageId: string;
  stage: string;
  work: string;
  contractor: string;
  person: string;
  target: string;
  status: string;
  doneDate: string;
  remarks: string;
  lastMeeting: string;
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "15-Dec-2026" (anywhere in the text) as a day number (UTC ms of that calendar day), else null – the source's pd(). */
export function parseDay(t: string | undefined | null): number | null {
  const m = String(t || "").match(/(\d{1,2})-(\w{3})-(\d{4})/);
  if (!m) return null;
  const i = MON.indexOf(m[2]);
  return i < 0 ? null : Date.UTC(+m[3], i, +m[1]);
}

/** Today's calendar day in India as a day number comparable with parseDay. */
export function todayIST(now: Date = new Date()): number {
  const d = new Date(now.getTime() + 5.5 * 3600_000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export const isDone = (s: string | undefined | null): boolean => /^(done|completed)/i.test(s || "");

export function isLate(r: Pick<WorkRow, "status" | "target">, today: number): boolean {
  const d = parseDay(r.target);
  return !isDone(r.status) && d !== null && d < today;
}

/** Records of the "Cage Work" tab (keyed by header) as rows; rows without a Cage ID are left out. */
export function toRows(recs: Record<string, string>[]): WorkRow[] {
  return recs
    .filter((x) => x["Cage ID"])
    .map((x) => ({
      cageId: x["Cage ID"] ?? "",
      stage: x["Stage"] ?? "",
      work: x["Work Description"] ?? "",
      contractor: x["Contractor"] ?? "",
      person: x["Responsible Person"] ?? "",
      target: x["Target Date"] ?? "",
      status: x["Status"] ?? "",
      doneDate: x["Done Date"] ?? "",
      remarks: x["Remarks"] ?? "",
      lastMeeting: x["Last Meeting Update"] ?? "",
    }));
}

/** Stage rows (Cage ID A, B, C or M) and meeting rows (Cage ID starts MTG). */
export function split(all: WorkRow[]): { rows: WorkRow[]; mtg: WorkRow[] } {
  return { rows: all.filter((x) => /^[ABCM]$/.test(x.cageId.trim())), mtg: all.filter((x) => /^MTG/i.test(x.cageId)) };
}

export const stagesOf = (rows: WorkRow[], id: string): WorkRow[] => rows.filter((r) => r.cageId.trim() === id);

/** The cage a meeting item names ("… cage B …"), else "". */
export function cageOf(t: string): string {
  const m = String(t).match(/cages?\s+([ABCM])\b/i);
  return m ? m[1].toUpperCase() : "";
}

export type CageInfo = { S: WorkRow[]; d: number; all: boolean; L: WorkRow[]; hoLate: boolean; red: boolean; cur: WorkRow | undefined };

export function info(c: Cage, rows: WorkRow[], today: number): CageInfo {
  const S = stagesOf(rows, c.id);
  const d = S.filter((r) => isDone(r.status)).length;
  const all = S.length > 0 && d === S.length;
  const L = S.filter((r) => isLate(r, today));
  const ho = parseDay(c.ho);
  const hoLate = !all && ho !== null && ho < today;
  return { S, d, all, L, hoLate, red: L.length > 0 || hoLate, cur: S.find((r) => !isDone(r.status)) };
}

/** Rule L16 (computed, never typed): a cage's State is "Handed over" only when all its stages are Done. */
export const cageState = (x: Pick<CageInfo, "all">): "Handed over" | "In progress" => (x.all ? "Handed over" : "In progress");

// ───────────── view model (plain data for the client component) ─────────────

export type StepClass = "d" | "l" | "p" | "";
export type TileVM = {
  id: string;
  /** --tc of the tile: the cage colour, or var(--bad) when red. */
  tc: string;
  red: boolean;
  done: number;
  total: number;
  steps: { cls: StepClass; title: string }[];
  all: boolean;
  hoLate: boolean;
  /** "Handover 15-Dec" chip text. */
  handover: string;
  line: string;
  /** L16. */
  state: "Handed over" | "In progress";
};
export type CardVM = {
  /** --sc of the card. */
  sc: string;
  title: string;
  sub: string;
  status: string;
  statusCls: "ok" | "bad" | "";
  second: { text: string; cls: "bad" | "" } | null;
  remarks: string;
  lastMeeting: string;
};
export type DetailVM = { id: string; c: string; stages: CardVM[]; meeting: CardVM[] };
export type OpenItem = { lead: string; text: string; chip?: string };
export type CagesModel = { tiles: TileVM[]; details: DetailVM[]; open: OpenItem[] };

const stepClass = (r: WorkRow, today: number): StepClass => (isDone(r.status) ? "d" : isLate(r, today) ? "l" : /progress/i.test(r.status) ? "p" : "");

export function tileOf(c: Cage, rows: WorkRow[], today: number): TileVM {
  const x = info(c, rows, today);
  const now = x.all ? c.note : x.cur ? `Now: ${x.cur.stage} · ${x.cur.status}` : "";
  const past = x.L.length ? ` · ${x.L.length} stage${x.L.length > 1 ? "s" : ""} past date` : "";
  return {
    id: c.id,
    tc: x.red ? "var(--bad)" : c.c,
    red: x.red,
    done: x.d,
    total: x.S.length,
    steps: x.S.map((r) => ({ cls: stepClass(r, today), title: r.stage })),
    all: x.all,
    hoLate: x.hoLate,
    handover: `Handover ${c.ho.slice(0, 6)}`,
    line: now + past,
    state: cageState(x),
  };
}

export function cardOf(r: WorkRow, today: number): CardVM {
  const lt = isLate(r, today);
  const dn = isDone(r.status);
  return {
    sc: dn ? "var(--ok)" : lt ? "var(--bad)" : /progress/i.test(r.status) ? "var(--acc)" : "var(--amb)",
    title: r.stage || r.work,
    sub: `${r.contractor}${r.person ? " · " + r.person : ""}`,
    status: r.status || "—",
    statusCls: dn ? "ok" : lt ? "bad" : "",
    second: dn && r.doneDate ? { text: `done ${r.doneDate}`, cls: "" } : r.target ? { text: `${lt ? "Late · " : ""}target ${r.target}`, cls: lt ? "bad" : "" } : null,
    remarks: r.remarks,
    lastMeeting: r.lastMeeting,
  };
}

export function detailOf(c: Cage, rows: WorkRow[], mtg: WorkRow[], today: number): DetailVM {
  const M = mtg.filter((r) => cageOf(r.work) === c.id && !isDone(r.status));
  return {
    id: c.id,
    c: c.c,
    stages: stagesOf(rows, c.id).map((r) => cardOf(r, today)),
    // A meeting item's card is headed by its id (MTG-…) and shows no "Last meeting update", as in the source.
    meeting: M.map((r) => cardOf({ ...r, stage: r.cageId, lastMeeting: "" }, today)),
  };
}

export function openItems(rows: WorkRow[], mtg: WorkRow[], today: number): OpenItem[] {
  const L: OpenItem[] = [];
  for (const c of CAGES) {
    const x = info(c, rows, today);
    if (x.hoLate) L.push({ lead: `Cage ${c.id}:`, text: `handover date ${c.ho} has passed and ${x.S.length - x.d} stage(s) still open.` });
    for (const r of x.L) L.push({ lead: `Cage ${c.id} · ${r.stage}:`, text: `${r.status}, target ${r.target} passed.` });
  }
  for (const r of mtg) if (!isDone(r.status)) L.push({ lead: `${r.cageId}:`, text: r.work.replace(/\s*\(\d\d:\d\d\)\s*$/, ""), chip: r.status || "—" });
  return L;
}

export function buildModel(all: WorkRow[], today: number): CagesModel {
  const { rows, mtg } = split(all);
  return {
    tiles: CAGES.map((c) => tileOf(c, rows, today)),
    details: CAGES.map((c) => detailOf(c, rows, mtg, today)),
    open: openItems(rows, mtg, today),
  };
}

/** What the page shows: the model, or (live read failed) the reader's reason line and no rows. */
export type CagesData = { ok: true; updated: string; model: CagesModel } | { ok: false; message: string };

export function fromRead(read: LiveRead, now: Date = new Date()): CagesData {
  if (!read.ok) return { ok: false, message: read.message };
  const model = buildModel(toRows(records(tabOf(read, CAGE_TAB), 0)), todayIST(now));
  const updated = read.at.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
  return { ok: true, updated: `Updated ${updated}`, model };
}

export async function loadCages(): Promise<CagesData> {
  return fromRead(await liveTabs("CAGES", [CAGE_TAB]));
}
