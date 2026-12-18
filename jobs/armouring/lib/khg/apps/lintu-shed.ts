// Lintu shed app (reference/khg-apps/lintu-shed.html) – data loading and pure logic. Read only: the open points come
// live from the MASTER sheet's Tracker tab (rule L11: rows G3-01, G3-02, G4-02 live there), by header name. The text
// typed into the app (KPIs, area facts, questions, agenda, decided points, links) stays as typed, unchanged.
import { records, tabOf, type LiveRead } from "../live.ts";
import { liveTabs } from "../live-read.ts";

// ── Typed into the source app (goes stale; docs/khg-apps-rules.md section 8 point 5) ─────────────────────────────

export const TITLE = "Lintu shed";
export const SUB = "Kharagpur · lean-to beside Shed-D · about 9.5 m × 250 m (≈25,500 sq ft) · storage only · open points read live from the Kharagpur Expansion tracker";
export const REVIEW = "No review booked. Last lintu meeting: 03-Dec civil review";

export const KPIS: readonly { value: string; label: string }[] = [
  { value: "₹91.7 L", label: "Utkarsh steel, supply + erection, 70 t (+GST)" },
  { value: "₹66.5 L", label: "Arya civil part (excl. floor & filling); target ₹55 L" },
  { value: "10 + 8", label: "PEB and civil enquiries given to Avirup on 11-Dec" },
  { value: "8.85 t/m²", label: "Soil bearing at 2 m: footing ≈2.1 × 2.1 m" },
];

/** One bar of a quotation comparison: label, ₹ lakh without GST, colour. */
export type Bar = readonly [label: string, lakh: number, colour: string];
/** One area tile: fixed facts (from mails and meetings) + the tracker rows matched by Activity ID. */
export type Area = { k: string; n: string; c: string; ids: readonly string[]; now: string; facts: readonly string[]; bars?: readonly Bar[] };

export const AREAS: readonly Area[] = [
  {
    k: "S", n: "Steel structure", c: "#1f5fbf", ids: ["G3-01", "MTG-33", "MTG-43", "MTG-76"],
    now: "Utkarsh revised offer 11-Dec: 70 t, ₹81 L supply + ₹10.7 L erection. Counter not sent yet.",
    facts: [
      "Weight 69.4 t = steel 44.7 t + sheeting 24.7 t. Frames 34 × 650 kg, all bays 7.5 m.",
      "Supply rate went up ₹1.00 → ₹1.16 L/t. At old rate, 70 t supply + erection ≈ ₹79.8 L, about ₹12 L less.",
      "Not accepted yet: weight cap, minus-only tolerance, removing steel escalation clause. Design basis pages still show solar load and a 15 m bay. Offer valid 48 hours only.",
      "Purlins only 7.65 t vs our 23 t estimate: ask purlin size, spacing and confirm 50 m/s wind. Gable / end wall frames show 0: ask what carries the gable.",
      "Payment 30 / 30 / 40 (or LC). Supply 8–12 weeks after GA approval, erection 10–14 weeks more.",
      "Competing PEB offers: RFQ to 10 vendors (Droit, Kedia, Interarch, Pennar, Tata BlueScope, Unitech, Amiya, Dolswap, Webcon, Concept) given to Avirup on 11-Dec, quotes wanted in 7 days (by about 18-Dec).",
    ],
    bars: [["Old offer", 92.35, "#9aa6b2"], ["New offer", 91.7, "#1f5fbf"], ["At ₹1 L/t", 79.8, "#0a7a45"]],
  },
  {
    k: "C", n: "Civil contractor", c: "#8e44ad", ids: ["G3-02", "MTG-34", "MTG-55"],
    now: "Arya chosen subject to price. Written revised quote awaited from Gautam.",
    facts: [
      "Quotes on same BOQ (excl. GST): BSP ₹1.15 Cr, Arya ₹1.55 Cr, ARCM ₹1.91 Cr (₹2.21 Cr as quoted). Mallick ₹1.59 Cr came 12-Dec.",
      "Civil part only (no floor, no filling): BSP ₹57.8 L, Arya ₹66.5 L, ARCM ₹80.1 L. Our estimate ₹65 L.",
      "Your mail 11-Dec: stage 1 get Arya to ₹55 L on rates; stage 2 cut foundation steel from 20 t to about 13 t using the consultant's bar bending schedule; then a meeting with Arya and you.",
      "Gautam 12-Dec: talking to Arya to match L1, written quote expected that evening. Not received in mail yet.",
      "BSP is a 2024 company with ₹1 L capital, Arya a 2016 Kharagpur firm, ARCM a 2024 Kharagpur company. See a running site before ordering.",
      "Civil indent to 8 more contractors (JIBA, Islam, TIARA, Rainbow, Webcon, Adhish, S.S. Civil, Samrul) given to Avirup on 11-Dec.",
    ],
    bars: [["BSP", 57.8, "#9aa6b2"], ["Target", 55, "#0a7a45"], ["Arya", 66.5, "#8e44ad"], ["ARCM", 80.1, "#9aa6b2"]],
  },
  {
    k: "F", n: "Floor", c: "#b35c00", ids: ["MTG-54"],
    now: "To be discussed separately from the rest of the civil work.",
    facts: [
      "Decided 03-Dec: 175 mm M30 RMC, VDF with hardener, storage only (PVC bags, steel coils ~500 kg, aluminium coils 2–3 t, 3 t forklift).",
      "Conflict: civil consultant wants single mesh and thinner slab, no fibre. BSP fibre spec / mix design not received.",
      "Floor quotes incl. GSB base (GSB, RMC, mesh, VDF, hardener, joints): BSP ≈₹57 L, Arya ≈₹79 L on the same BOQ.",
      "Fibre type (steel or synthetic) to be decided on RMC suppliers' advice.",
    ],
  },
  {
    k: "P", n: "Site preparation", c: "#2e7d32", ids: ["MTG-75"],
    now: "Jungle clearing and levels not approved yet.",
    facts: [
      "Shed area is about 1 m below ground level, so filling is needed.",
      "Clear jungle (about 1 week), take levels, then approve filling quantity.",
      "Fly-ash filling below brick bat not decided: Arya ₹9.3 L, BSP quoted ₹0 (missing), ARCM ₹42 L.",
      "Foundation can start before filling while the site is dry.",
    ],
  },
  {
    k: "D", n: "Design inputs", c: "#455a64", ids: ["G4-02", "MTG-55"],
    now: "Soil report in (4-Dec). Footing must grow or go deeper.",
    facts: [
      "Safe bearing 8.85 t/m² at 2 m, 10.85 t/m² at 2.5 m. Clay to 7 m, water at 8–9.7 m.",
      "Footing about 2.1 × 2.1 m (or 2.5 m deep). 34 footings ≈ ₹13.5–14 L.",
      "Shed-D column data (size, base, bolts) still not given by Gautam. Utkarsh says local strengthening at connections.",
      "Tie beam joints along 250 m and washroom location still open with Das Babu.",
    ],
  },
];

/** A list point: an optional bold lead, then the text. */
export type Point = { b?: string; t: string };

export const QUESTIONS: readonly Point[] = [
  { b: "Utkarsh price:", t: " weight came down 81 → 70 t but supply stayed ₹81 L (₹1.16 L/t). Shall Gautam counter at the old ₹1 L/t (₹70 L supply) and ask for the 1-Dec promises in writing: weight cap, minus-only tolerance, no steel escalation, design basis without solar and 15 m bay?" },
  { b: "Review meeting:", t: " Mon 14-Dec 3 PM was suggested on 11-Dec but never booked, and that slot now has the HTLS and HV meetings. Which day and time for the lintu shed review?" },
  { b: "Tracker conflict:", t: " G3-01 and G4-02 still say the shed is for the inner / outer sheathing line. You decided storage only. Shall the tracker be corrected?" },
  { b: "Civil quotes:", t: " Arya's written revised quote was expected on 12-Dec evening and is not in the mail yet. Mallick sent a new quote of ₹1.59 Cr on 12-Dec. Add Mallick to the item-wise comparison?" },
  { b: "Floor:", t: " fibre RMC (your decision) or single mesh (civil consultant)? BSP's fibre spec still not received." },
  { b: "Site:", t: " approve jungle clearing (about one week) so levels can be taken and filling quantity, including fly-ash below brick bat, can be fixed?" },
];
export const QUESTIONS_NOTE = "Nothing is sent to anyone. Answer in the chat and the sheet gets updated.";

export const AGENDA: readonly string[] = [
  "Is there a road beyond / behind the Lintu shed or not?",
  "Where will the entry gates of the Lintu shed be? (Access mostly from inside Shed-D; outside gate, if any, decided later.)",
];
export const AGENDA_NOTE = "Added by Deepak ji on 13-Dec. Meeting not booked yet.";

export const DECIDED: readonly string[] = [
  "Rafter rests on existing Shed-D columns, all bays 7.5 m, no new column on B line.",
  "No solar ever, no hoist, only lights, cable tray and 1–2 fans. Shed closed.",
  "Access mostly from inside Shed-D (13-Dec). Most likely no outside gate; if one is built, decided later. Shed-D side must stay open between columns, so no bracing or wall there.",
  "Steel by Utkarsh. Anchor bolts 4 × M20 × 700 per column.",
  "Floor 175 mm M30 RMC with VDF and hardener; base brick bat + top 150 mm GSB, compacted.",
  "Civil: go with Arya subject to price (11-Dec mail). Stage 1 rates to ₹55 L, stage 2 cut foundation steel 20 → about 13 t.",
  "Sequence (03-Dec): finalise Utkarsh → jungle clearing → foundation (before filling, site dry) → filling → brick bat, GSB, compaction → erection.",
];

export const LINKS: readonly { label: string; href: string }[] = [
  { label: "Kharagpur Expansion tracker", href: "https://docs.google.com/spreadsheets/d/1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo/edit" },
  { label: "Civil quotes item-wise", href: "https://docs.google.com/spreadsheets/d/1TWv282SHUIrbRtLKLhG3CMEzEt14qGH4bKHFCWTU2lI/edit" },
  { label: "Utkarsh revised offer mail", href: "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884270081649921081" },
  { label: "Civil quotes mail (Gautam)", href: "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884271994215471732" },
  { label: "PEB enquiry to Avirup", href: "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884272372783292519" },
  { label: "Civil indent to Avirup", href: "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884272338564216563" },
  { label: "03-Dec civil review transcript", href: "https://docs.google.com/document/d/137c53G4OC1lUwN0YYqneSiYmYEgpPqWrqSZdKj3VKS0/edit" },
  { label: "01-Dec Utkarsh review transcript", href: "https://docs.google.com/document/d/1qAc0BKz-Gh4AzjqGsFmf_dedpZQ3VoIRkTQaU-cf6BA/edit" },
];

// ── Tracker rows (MASTER › Tracker, header row 1; headers as in docs/khg-sheet-map.md) ──────────────────────────

export const TRACKER_TAB = "Tracker";
export const H = {
  id: "Activity ID",
  activity: "Activity / Milestone",
  workstream: "Workstream",
  owner: "Responsible Person",
  vendor: "Vendor / Agency",
  plannedFinish: "Planned Finish",
  status: "Status",
  blockers: "Blocker / Delay Reason",
  next: "Next Action",
  target: "Target Date for Next Action",
  lastUpdate: "Last Meeting Update",
} as const;

/** The tracker rows the app always takes, by Activity ID. */
export const IDS: readonly string[] = ["G3-01", "G3-02", "G4-02", "MTG-33", "MTG-34", "MTG-43", "MTG-54", "MTG-55", "MTG-75", "MTG-76"];
/** A meeting row (MTG…) is taken too when its activity names the lintu shed. */
const LINTU_WORDS = /lean|linto|lintu|shed d|shed-d|das babu|akshat.s structural/i;

export type TrackerRow = {
  id: string;
  /** Activity / Milestone as in the sheet. */
  activity: string;
  workstream: string;
  owner: string;
  vendor: string;
  plannedFinish: string;
  status: string;
  blockers: string;
  next: string;
  target: string;
  lastUpdate: string;
};

export const toRow = (r: Record<string, string>): TrackerRow => ({
  id: r[H.id] ?? "",
  activity: r[H.activity] ?? "",
  workstream: r[H.workstream] ?? "",
  owner: r[H.owner] ?? "",
  vendor: r[H.vendor] ?? "",
  plannedFinish: r[H.plannedFinish] ?? "",
  status: r[H.status] ?? "",
  blockers: r[H.blockers] ?? "",
  next: r[H.next] ?? "",
  target: r[H.target] ?? "",
  lastUpdate: r[H.lastUpdate] ?? "",
});

/** A lintu shed row: one of the fixed ids, a meeting row naming the shed, or workstream "lean-to". */
export const isLintuRow = (r: TrackerRow): boolean =>
  IDS.includes(r.id.trim()) || (/^MTG/i.test(r.id) && LINTU_WORDS.test(r.activity)) || /lean-to/i.test(r.workstream);

export const lintuRows = (recs: readonly Record<string, string>[]): TrackerRow[] => recs.map(toRow).filter(isLintuRow);

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A sheet date like 12-Dec-26 or 12-Dec-2026 (found anywhere in the text) as [year, month 0–11, day]; null when there is none. */
export function parseDate(t: string): [number, number, number] | null {
  const m = String(t || "").match(/(\d{1,2})-(\w{3})-(\d{2,4})/);
  if (!m) return null;
  const i = MON.indexOf(m[2]);
  let y = +m[3];
  if (y < 100) y += 2000;
  return i < 0 ? null : [y, i, +m[1]];
}
const dayNo = ([y, m, d]: [number, number, number]) => Date.UTC(y, m, d);

/** Today in India as [year, month 0–11, day]. */
export function todayIST(now: Date = new Date()): [number, number, number] {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const n = (k: string) => +(p.find((x) => x.type === k)?.value ?? 0);
  return [n("year"), n("month") - 1, n("day")];
}

export const isDone = (status: string): boolean => /^(done|completed|closed)/i.test(status || "");
/** The date a row is held to: the target date of the next action, else the planned finish. */
export const targetOf = (r: TrackerRow): string => r.target || r.plannedFinish;
/** Late: not done and its target date is before today. */
export function isLate(r: TrackerRow, today: [number, number, number]): boolean {
  if (isDone(r.status)) return false;
  const d = parseDate(targetOf(r));
  return !!d && dayNo(d) < dayNo(today);
}
/** The activity without the meeting time stamps at its end, e.g. " (12:05, 14:30)". */
export const cleanActivity = (t: string): string => String(t).replace(/\s*\(\d\d:\d\d(, \d\d:\d\d)*\)\s*$/, "");

// ── What the screen shows ───────────────────────────────────────────────────────────────────────────────────

/** One tracker row as a card. */
export type CardView = {
  id: string;
  title: string;
  /** "Owner not set" when the sheet has none. */
  owner: string;
  /** Vendor / agency, left out when blank or In-house. */
  vendor: string;
  /** Status as in the sheet, "—" when blank. */
  status: string;
  done: boolean;
  late: boolean;
  /** Left border colour of the card. */
  colour: string;
  target: string;
  blockers: string;
  next: string;
  lastUpdate: string;
};

export function cardOf(r: TrackerRow, today: [number, number, number]): CardView {
  const late = isLate(r, today), status = r.status || "—", done = isDone(status);
  return {
    id: r.id,
    title: cleanActivity(r.activity),
    owner: r.owner || "Owner not set",
    vendor: r.vendor && r.vendor !== "In-house" ? r.vendor : "",
    status,
    done,
    late,
    colour: done ? "var(--ok)" : late ? "var(--bad)" : /progress/i.test(status) ? "var(--acc)" : "var(--amb)",
    target: targetOf(r),
    blockers: r.blockers,
    next: r.next,
    lastUpdate: r.lastUpdate,
  };
}

/** One area tile with its detail. */
export type AreaView = Area & {
  /** Its tracker rows, in the order of its ids. */
  cards: CardView[];
  /** Bar widths in % of the largest, one per bar. */
  widths: number[];
  open: number;
  late: number;
  red: boolean;
};

export function areaViews(rows: readonly TrackerRow[], today: [number, number, number]): AreaView[] {
  return AREAS.map((a) => {
    const R = a.ids.map((id) => rows.find((r) => r.id.trim() === id)).filter((r): r is TrackerRow => !!r);
    const open = R.filter((r) => !isDone(r.status));
    const late = open.filter((r) => isLate(r, today)).length;
    return { ...a, cards: R.map((r) => cardOf(r, today)), widths: a.bars ? barWidths(a.bars) : [], open: open.length, late, red: late > 0 };
  });
}

/** One line of "Open points in the tracker". */
export type OpenPoint = { id: string; text: string; status: string; late: boolean; owner: string };

/** Every row not done, the late ones first (sheet order kept within each). */
export function openPoints(rows: readonly TrackerRow[], today: [number, number, number]): OpenPoint[] {
  const O = rows.filter((r) => !isDone(r.status)).map((r) => ({ id: r.id, text: cleanActivity(r.activity), status: r.status || "—", late: isLate(r, today), owner: r.owner }));
  return O.sort((x, y) => Number(y.late) - Number(x.late));
}

/** Bar widths in % of the largest. */
export const barWidths = (bars: readonly Bar[]): number[] => {
  const mx = Math.max(...bars.map((b) => b[1]));
  return bars.map((b) => (b[1] / mx) * 100);
};

// ── Load ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The two lintu sheets the app links to; not shared with the service account yet (docs/khg-sheet-map.md). */
export const SIDE_SHEETS = [
  { sheet: "LINTUCIV", name: "Lintu shed civil comparison" },
  { sheet: "LINTUBOQ", name: "Lintu shed PEB BOQ" },
] as const;

export type LintuData = {
  /** True when the tracker was read. */
  loaded: boolean;
  /** The status line beside Refresh, and whether it is an error. */
  state: string;
  err: boolean;
  /** Reason lines of the sheets that could not be read (LINTUCIV, LINTUBOQ while not shared). */
  notes: string[];
  areas: AreaView[];
  open: OpenPoint[];
};

/** The screen's data from the reads; a failed read gives its reason line and no rows. */
export function build(tracker: LiveRead, sides: readonly { name: string; read: LiveRead }[], now: Date = new Date()): LintuData {
  const today = todayIST(now);
  const rows = tracker.ok ? lintuRows(records(tabOf(tracker, TRACKER_TAB), 0)) : [];
  const state = tracker.ok
    ? "Updated " + tracker.at.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })
    : tracker.message;
  const notes = sides.flatMap((s) => (s.read.ok ? [] : [`${s.name}: ${s.read.message}`]));
  return { loaded: tracker.ok, state, err: !tracker.ok, notes, areas: areaViews(rows, today), open: openPoints(rows, today) };
}

export async function loadLintu(): Promise<LintuData> {
  const [tracker, ...sides] = await Promise.all([liveTabs("MASTER", [TRACKER_TAB]), ...SIDE_SHEETS.map((s) => liveTabs(s.sheet, []))]);
  return build(tracker, SIDE_SHEETS.map((s, i) => ({ name: s.name, read: sides[i] })));
}
