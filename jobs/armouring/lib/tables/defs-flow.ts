import type { ColumnDef, RowsTableDef, TableDef, TableScope } from "./defs.ts";
import type { PageSize, Row } from "./shared.ts";
import type { Handoff, HeldItem, HolderSummary } from "../flow/accountability.ts";
import type { ClockRow, StageLimit } from "../flow/clocks.ts";
import type { ProfitBy, ProfitRow } from "../flow/profit.ts";
import type { ContractLine, EnquiryRow, QuotationLine, TenderRow } from "../flow/types.ts";
import { itemId } from "../sales/status.ts";
import { fyOf, isFy } from "../../components/flow/fy.ts";
import { inPeriod, periodOf, periodStart } from "../../components/flow/period.ts";
import { CLOCK_TONES, ESCALATION_TONES, MD_TO_GIVE, PROFIT_TONES } from "../../components/flow/words.ts";
import { shownAttachment } from "../tender/attachment.ts"; // never the encrypted office path in the Attachment column

// Tables of the Business Flow pages (10-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// Every table is for signed-in readers only (roles: []), as app/flow/_auth.ts. Company level: `machine` is not used.
// A page's view (?period=, ?tab=, ?fy=, ?ball=, ?person=, a chain number) travels as the scope key, a query string (flowKey).
// Loaders are imported inside `rows`: they pull in Next and the database, which the plain table tests must not load.

/** The scope key for a view: its set values as a query string. */
export const flowKey = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
const view = (s: TableScope) => new URLSearchParams(s.key ?? "");
const startOf = (s: TableScope) => periodStart(periodOf(view(s).get("period")));
const data = () => import("../flow/data.ts");

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const num = (key: string, label: string, format: ColumnDef["format"] = "plain"): ColumnDef => ({ key, label, kind: "number", format });
const dayCol = (key: string, label: string): ColumnDef => ({ key, label, kind: "day" });
/** "YYYY-MM-DD" from the start of the text, else blank: day columns must hold days. */
export const day = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const r3 = (v: number | null | undefined) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : null);
const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
const r0 = (v: number | null) => (v === null ? null : Math.round(v));

function def(
  name: string,
  title: string,
  columns: ColumnDef[],
  rows: (s: TableScope) => Promise<Row[]>,
  defaultSort: RowsTableDef["defaultSort"],
  defaultSize: PageSize = 25,
): RowsTableDef {
  return { name, title, columns, rows, defaultSort, defaultSize, roles: [] };
}

// ── Stage 0 · Tenders ─────────────────────────────────────────────────────────────────────────────────────────────

export const NC = "Not connected";
export const yes = (v: string | null | undefined) => !!v && /^\s*y/i.test(v);
export const resultOf = (t: TenderRow) => (t.won === true ? "Won" : t.won === false ? "Lost" : "Open");
/** The Tender Executive Dashboard has something for this tender (else it is not connected yet, or not found there). */
export const connected = (t: TenderRow) =>
  [t.aiRelevance, t.approvals, t.assignedTo, t.participation, t.participationReason, t.result, t.emd, t.docketNo, t.ourValue, t.deadline, t.nextAction].some(
    (v) => v !== null && v !== undefined,
  );
/** The tender dashboard's own tabs (baseline (1), "Tender dashboard (Stage 0)"). */
export const TENDER_TABS = [
  { value: "all", label: "All" },
  { value: "pre", label: "Pre participation" },
  { value: "post", label: "Post participation" },
  { value: "not", label: "Not participated" },
  { value: "qtn", label: "Quotation pending" },
  { value: "ai", label: "AI relevance Yes" },
] as const;
export type TenderTab = (typeof TENDER_TABS)[number]["value"];
export const tabOf = (v: string | null | undefined): TenderTab => TENDER_TABS.find((t) => t.value === v)?.value ?? "all";
export const tenderInPeriod = (t: TenderRow, start: string | null) => inPeriod(t.vrDate ?? t.deadline ?? null, start);

/** Each tab's test. Quotation pending (until the tender dashboard sends its own flag): APM yes, taking part, no quotation no. on its docket yet. */
export function tenderTabs(enquiries: Pick<EnquiryRow, "docketNo" | "quotationNo">[]) {
  const docketHasQuote = new Map(enquiries.map((e) => [e.docketNo, !!e.quotationNo]));
  const quotationPending = (t: TenderRow) => yes(t.approvals?.apm) && t.participation !== "Not participated" && !(t.docketNo && docketHasQuote.get(t.docketNo));
  const inTab: Record<TenderTab, (t: TenderRow) => boolean> = {
    all: () => true,
    pre: (t) => t.participation === "Pre",
    post: (t) => t.participation === "Post",
    not: (t) => t.participation === "Not participated",
    qtn: quotationPending,
    ai: (t) => yes(t.aiRelevance),
  };
  return { quotationPending, inTab };
}

export function tenderRow(t: TenderRow & { heldBy?: string | null }): Row {
  const on = connected(t);
  const nc = (v: string | null | undefined) => (on ? (v ?? null) : NC);
  const ncNum = (v: number | null | undefined) => (on ? (v ?? null) : null);
  return {
    tenderVrno: t.tenderVrno, kitKey: t.tenderRefNo ?? t.tenderVrno, tenderRefNo: t.tenderRefNo, heldBy: t.heldBy ?? null, vrDate: day(t.vrDate), customer: t.customer, utility: t.utility,
    location: nc(t.location), description: t.description, tenderType: t.tenderType, deadline: on ? day(t.deadline) : null, dueDate: day(t.dueDate),
    bidSubmitted: t.bidSubmitted, value: ncNum(t.value), minQtnLakh: t.minQtnLakh, maxQtnLakh: t.maxQtnLakh,
    aiRelevance: nc(t.aiRelevance), app: nc(t.approvals?.app), aps: nc(t.approvals?.aps), apm: nc(t.approvals?.apm), assignedTo: nc(t.assignedTo),
    participation: nc(t.participation), participationReason: nc(t.participationReason), result: resultOf(t),
    ourRank: nc(t.result?.ourRank), ourValue: ncNum(t.ourValue), l1: nc(t.result?.l1), l2: nc(t.result?.l2), diffPct: ncNum(t.diffPct),
    competitors: nc(t.result?.competitors), emd: nc(t.emd?.emd), bg: nc(t.emd?.bg), utr: nc(t.emd?.utr),
    docketNo: t.docketNo ?? null, contractNo: t.contractNo ?? null, loiPoNo: nc(t.loiPoNo), nextAction: nc(t.nextAction),
  };
}

const tenderColumns: ColumnDef[] = [
  text("tenderVrno", "Tender (ERP)"),
  text("kitKey", "Tender kit", { hidden: true }),
  text("tenderRefNo", "Tender ref. no."),
  text("heldBy", "Held by"),
  dayCol("vrDate", "Date"),
  text("customer", "Organisation"),
  text("utility", "Utility"),
  text("location", "Location"),
  text("description", "Tender brief"),
  text("tenderType", "Type"),
  dayCol("deadline", "Deadline"),
  dayCol("dueDate", "Due (ERP)"),
  text("bidSubmitted", "Bid submitted"),
  num("value", "Tender value (₹)"),
  num("minQtnLakh", "Min. quote (₹ lakh)"),
  num("maxQtnLakh", "Max. quote (₹ lakh)"),
  text("aiRelevance", "AI relevance"),
  text("app", "APP"),
  text("aps", "APS"),
  text("apm", "APM"),
  text("assignedTo", "Assigned to"),
  text("participation", "Participation", { tones: { Pre: "neutral", Post: "good", "Not participated": "neutral" } }),
  text("participationReason", "Reason"),
  text("result", "Result", { tones: { Won: "good", Lost: "warning", Open: "neutral" } }),
  text("ourRank", "Our rank"),
  num("ourValue", "Our value (₹)"),
  text("l1", "L1"),
  text("l2", "L2"),
  num("diffPct", "Difference vs L1 (%)"),
  text("competitors", "Competitors"),
  text("emd", "EMD"),
  text("bg", "BG"),
  text("utr", "UTR"),
  text("docketNo", "Docket no. (enquiry)", { copy: true }),
  text("contractNo", "Contract no."),
  text("loiPoNo", "LOI / PO no."),
  text("nextAction", "Next action"),
];

// ── Stage 1 · Enquiries ───────────────────────────────────────────────────────────────────────────────────────────

export const UNALLOCATED = "Unallocated";
export function enquiryRow(e: EnquiryRow & { heldBy?: string | null }): Row {
  return {
    docketNo: e.docketNo, heldBy: e.heldBy ?? null, enquiryDate: day(e.enquiryDate), party: e.party, utility: e.utility, type: e.type, item: e.item, tenderQty: e.tenderQty,
    priceBasis: e.priceBasis, alRate: e.alRate, cuRate: e.cuRate, quotationNo: e.quotationNo, quotationDate: day(e.quotationDate), contractNo: e.contractNo,
    lostOrScope: e.lostOrScope, accountHolder: e.accountHolder, allocatedTo: e.allocatedTo ?? UNALLOCATED, status: e.status,
    reverseAuction: e.reverseAuction === null ? null : e.reverseAuction ? "Yes" : "No", cvaValue: e.cvaText ?? (e.cvaValue === null ? null : String(e.cvaValue)), tenderRefNo: e.tenderRefNo,
    emailId: e.emailId, emailSubject: e.emailSubject, contactNo: e.contactNo, attachment: shownAttachment(e.attachment), alAlloyRate: e.alAlloyRate ?? null, semiconRate: e.semiconRate ?? null,
    xlpeRate: e.xlpeRate ?? null, st2Rate: e.st2Rate ?? null, steelRate: e.steelRate ?? null, fillerRate: e.fillerRate ?? null,
    source: e.source === "mail" ? "Enquiry mail" : "Terminal",
  };
}
export const waitingRow = (e: EnquiryRow): Row => ({
  docketNo: e.docketNo, enquiryDate: day(e.enquiryDate), why: e.needsHumanWhy ?? "Not said", emailSubject: e.emailSubject, emailId: e.emailId, party: e.party, item: e.item,
});
/** The period's enquiries; doubtful enquiry mails (waiting for a person) only with `waiting`. */
async function enquiriesOf(s: TableScope, waiting: boolean) {
  const { flowEnquiries } = await data();
  const start = startOf(s);
  return (await flowEnquiries()).rows.filter((e) => inPeriod(e.enquiryDate, start) && e.needsHuman === waiting);
}

// ── Stage 2 / 3 · Quotations, contracts ───────────────────────────────────────────────────────────────────────────

export const quotationRow = (q: QuotationLine & { heldBy?: string | null }): Row => ({
  quotationNo: q.quotationNo, slno: q.slno, heldBy: q.heldBy ?? null, quotationDate: day(q.quotationDate), client: q.client, projectName: q.projectName,
  itemName: q.itemName, itemCode: q.itemCode, um: q.um, qty: q.qty, rate: q.rate, value: q.value, tenderVrno: q.tenderVrno, enquiryNo: q.enquiryNo,
  staffCode: q.staffCode, closed: q.closed, contractNo: q.contractNo, contractQty: q.contractQty,
});

type Progress = { mcQty?: number | null; offeredQty?: number | null; inspectedQty?: number | null; diQty?: number | null; billedQty?: number | null; mailCount?: number; heldBy?: string | null };
export function contractRow(c: ContractLine & Progress): Row {
  return {
    contractNo: c.contractNo, slno: c.slno, heldBy: c.heldBy ?? null, contractDate: day(c.contractDate), customerCode: c.customerCode, partyOrderNo: c.partyOrderNo,
    partyOrderDate: day(c.partyOrderDate), itemName: c.itemName, um: c.um, rate: c.rate, value: c.value, contractQty: r3(c.contractQty), mcQty: r3(c.mcQty),
    offeredQty: r3(c.offeredQty), inspectedQty: r3(c.inspectedQty), diQty: r3(c.diQty), billedQty: r3(c.billedQty ?? c.invoiceQty),
    cancelledQty: r3(c.cancelledQty), balance: r3(c.balance), mails: c.mailCount ?? null, quotationNo: c.quotationNo, tenderVrno: c.tenderVrno,
    // The plant's order chain (Factory › Ordered items) holds open lines only.
    itemId: itemId(c.contractNo, c.slno),
    plantChain: (c.balance ?? 0) > 0 ? "Open at Kharagpur" : null,
  };
}

// ── Profit ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PROFIT_BY: { value: ProfitBy; label: string }[] = [
  { value: "contract", label: "Contract" },
  { value: "party", label: "Party" },
  { value: "tender", label: "Tender" },
  { value: "item", label: "Item" },
];
/** Worst first: losses, then below threshold, then the ones we cannot judge yet, then enough profit. */
const RANK: Record<string, number> = { Loss: 0, "Below threshold": 1, "Cost incomplete": 2, "Threshold not set – MD to give": 3, "No revenue": 4, "Enough profit": 5 };
export function profitRows(rows: ProfitRow[]): Row[] {
  return [...rows]
    .sort((a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || (a.margin ?? Infinity) - (b.margin ?? Infinity))
    .map((r) => ({
      key: r.key,
      label: r.label,
      revenue: r0(r.revenue),
      rmCost: r0(r.rmCost),
      freight: r0(r.freight),
      margin: r0(r.margin),
      marginPct: r1(r.marginPct),
      quotedMarginPct: r1(r.quotedMarginPct),
      vsQuoted: r.marginPct !== null && r.quotedMarginPct !== null ? r1(r.marginPct - r.quotedMarginPct) : null,
      coveragePct: r1(r.coveragePct),
      status: r.status,
      sources: r.sources.map((x) => x.text || x.ref).join(" · ") || null,
    }));
}
const profitDef = (by: ProfitBy, label: string) =>
  def(
    `flow-profit-${by}`,
    `Profit by ${label.toLowerCase()}`,
    [
      text("label", label),
      text("key", "Chain", { hidden: true }),
      text("status", "Status", { tones: PROFIT_TONES }),
      num("revenue", "Revenue (₹)"),
      num("rmCost", "RM cost (₹)"),
      num("freight", "Freight (₹)"),
      num("margin", "Gross margin (₹)"),
      num("marginPct", "Gross margin %"),
      num("quotedMarginPct", "Quoted margin %"),
      num("vsQuoted", "Actual vs quoted (% points)"),
      num("coveragePct", "Cost coverage %"),
      text("sources", "Sources"),
    ],
    async (s) => {
      const fy = view(s).get("fy");
      return profitRows((await (await data()).flowProfit({ fy: isFy(fy) ? fy : fyOf(), by })).rows);
    },
    null,
  );

// ── Response time ─────────────────────────────────────────────────────────────────────────────────────────────────

export const STAGE_NAME = ["Tender", "Enquiry", "Quotation", "Sales contract"];
const stageName = (n: number) => `${n} ${STAGE_NAME[n] ?? ""}`.trim();
export const BALL = [
  { value: "all", label: "All" },
  { value: "Us", label: "With us" },
  { value: "Customer", label: "With the customer" },
] as const;
export const ballOf = (v: string | null | undefined) => BALL.find((b) => b.value === v)?.value ?? "all";

/** Nearest-rank percentile of sorted numbers. */
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);
const stats = (rows: ClockRow[]) => {
  const d = rows.map((r) => r.days).sort((a, b) => a - b);
  return { n: d.length, median: pct(d, 50), p90: pct(d, 90) };
};
/** Enquiry → quotation closed this month: overall, and per person slowest first. */
export function responseStats(rows: ClockRow[], month = new Date().toISOString().slice(0, 7)) {
  const done = rows.filter((r) => r.gapId === "enqToQuote" && !r.open && r.to?.startsWith(month));
  const people = [...new Set(done.map((r) => r.owner ?? "No one"))]
    .map((p) => ({ p, ...stats(done.filter((r) => (r.owner ?? "No one") === p)) }))
    .sort((a, b) => (b.median ?? 0) - (a.median ?? 0));
  return { all: stats(done), people };
}
export const gapRow = (r: ClockRow): Row => ({
  key: r.key,
  gap: r.gap,
  stage: stageName(r.stage),
  party: r.party,
  from: day(r.from),
  to: day(r.to),
  state: r.open ? "Open" : "Closed",
  days: Math.round(r.days * 10) / 10,
  ball: r.ball === "Us" ? "Us" : "Customer",
  owner: r.owner,
  limitDays: r.limitDays === null ? MD_TO_GIVE : String(r.limitDays),
  status: r.status,
});
export const limitRow = (l: StageLimit): Row => ({
  stage: `${l.stage} ${l.label}`,
  standardDays: l.standardDays === null ? MD_TO_GIVE : String(l.standardDays),
  owner: l.owner ?? MD_TO_GIVE,
  backup: l.backup ?? MD_TO_GIVE,
  hod: l.hod ?? MD_TO_GIVE,
});
const toGive = { [MD_TO_GIVE]: "warning" } as const;

// ── Who holds what ────────────────────────────────────────────────────────────────────────────────────────────────

export const NO_ONE = "No one";
export const itemRow = (i: HeldItem): Row => ({
  key: i.key,
  what: i.what,
  stage: stageName(i.stage),
  party: i.party,
  holder: i.holder ?? NO_ONE,
  function: i.function,
  sinceDays: Math.round(i.sinceDays),
  late: i.late ? "Late" : "On time",
  escalation: i.escalation,
});
export const handoffRow = (h: Handoff): Row => ({
  key: h.key,
  from: h.from,
  to: h.to,
  days: Math.round(h.days),
  holder: h.holder ?? NO_ONE,
  limitDays: h.limitDays === null ? MD_TO_GIVE : String(h.limitDays),
  status: h.status,
});
/** Most late first, then most held. */
export const holderRows = (rows: HolderSummary[]): Row[] =>
  [...rows]
    .sort((a, b) => b.late - a.late || b.held - a.held)
    .map((r) => ({ name: r.name, function: r.function, held: r.held, late: r.late, oldestDays: r.oldestDays === null ? null : Math.round(r.oldestDays), escalation: r.escalation }));

const held = async (s: TableScope) => {
  const v = view(s);
  return (await data()).flowAccountability({ person: v.get("person") || undefined, function: v.get("function") || undefined });
};
const itemColumns: ColumnDef[] = [
  text("key", "Item"),
  text("what", "What"),
  text("stage", "Stage"),
  text("party", "Party", { copy: true }),
  text("holder", "Held by", { tones: { [NO_ONE]: "critical" } }),
  text("function", "Function"),
  num("sinceDays", "Days held", "int"),
  text("late", "Late?", { tones: { Late: "critical", "On time": "good" } }),
  text("escalation", "Escalation reached", { tones: ESCALATION_TONES }),
];
const handoffColumns: ColumnDef[] = [
  text("key", "Item"),
  text("from", "From"),
  text("to", "To"),
  num("days", "Days waiting", "int"),
  text("holder", "Held by", { tones: { [NO_ONE]: "critical" } }),
  text("limitDays", "Limit (days)"),
  text("status", "Escalation reached", { tones: ESCALATION_TONES }),
];
const holderColumns = (person: boolean): ColumnDef[] => [
  text("name", person ? "Person" : "Function"),
  ...(person ? [text("function", "Function")] : []),
  num("held", "Held", "int"),
  num("late", "Late", "int"),
  num("oldestDays", "Oldest (days)", "int"),
  text("escalation", "Escalation reached", { tones: ESCALATION_TONES }),
];
const handoffDef = (kind: Handoff["kind"], title: string) =>
  def(`flow-handoffs-${kind}`, title, handoffColumns, async (s) => (await held(s)).handoffs.filter((h) => h.kind === kind).map(handoffRow), { key: "days", dir: "desc" }, 10);

// ── Item chain ────────────────────────────────────────────────────────────────────────────────────────────────────

export const chainLineRow = (l: ContractLine & Progress): Row => ({
  slno: l.slno,
  itemName: l.itemName,
  contractQty: r3(l.contractQty),
  mcQty: r3(l.mcQty),
  offeredQty: r3(l.offeredQty),
  inspectedQty: r3(l.inspectedQty),
  diQty: r3(l.diQty),
  billedQty: r3(l.billedQty ?? l.invoiceQty),
  cancelledQty: r3(l.cancelledQty),
  balance: r3(l.balance),
  itemId: itemId(l.contractNo, l.slno),
  plantChain: (l.balance ?? 0) > 0 ? "MC → production order" : null, // closed lines are not in the plant's chain
});
type Mail = { orderKey: string; keyType: string; mailDate: string | null; subject: string | null; sender: string | null; docType: string | null; link: string | null };
export const mailRow = (m: Mail): Row => ({
  mailDate: day(m.mailDate),
  subject: m.subject,
  sender: m.sender,
  docType: m.docType,
  order: `${m.orderKey} (${m.keyType})`,
  link: m.link && /^https?:\/\//i.test(m.link) ? m.link : null,
});
const chainOf = async (s: TableScope) => {
  const key = view(s).get("chain");
  return key ? (await data()).flowChain(key) : null;
};

// ── Registry ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const FLOW_TABLES = {
  "flow-tenders": def(
    "flow-tenders",
    "Tenders",
    tenderColumns,
    async (s) => {
      const { flowEnquiries, flowTenders } = await data();
      const [tenders, enq] = await Promise.all([flowTenders(), flowEnquiries()]);
      const start = startOf(s);
      const inTab = tenderTabs(enq.rows).inTab[tabOf(view(s).get("tab"))];
      return tenders.rows.filter((t) => tenderInPeriod(t, start) && inTab(t)).map(tenderRow);
    },
    { key: "vrDate", dir: "desc" },
  ),
  "flow-enquiries": def(
    "flow-enquiries",
    "Enquiries",
    [
      text("docketNo", "Docket", { copy: true }),
      text("heldBy", "Held by"),
      dayCol("enquiryDate", "Date"),
      text("party", "Party", { copy: true }),
      text("utility", "Utility"),
      text("type", "Type"),
      text("item", "Item"),
      num("tenderQty", "Qty"),
      text("priceBasis", "Price basis"),
      num("alRate", "AL rate (₹/kg)"),
      num("cuRate", "CU rate (₹/kg)"),
      // laser-tender's other raw-material rates (TenderDetailSheet.tsx:117-126), 12-Dec-26
      num("alAlloyRate", "AL alloy rate (₹/kg)"),
      num("semiconRate", "Semicon rate (₹/kg)"),
      num("xlpeRate", "XLPE rate (₹/kg)"),
      num("st2Rate", "ST-2 rate (₹/kg)"),
      num("steelRate", "Steel rate (₹/kg)"),
      num("fillerRate", "Filler rate (₹/kg)"),
      text("quotationNo", "Quotation no.", { copy: true }),
      dayCol("quotationDate", "Quotation date"),
      text("contractNo", "Contract no."),
      text("lostOrScope", "Lost / Still Scope", { tones: { Awarded: "good", Lost: "warning", "Still Scope": "neutral" } }),
      text("accountHolder", "Account holder"),
      text("allocatedTo", "Allocated to", { tones: { [UNALLOCATED]: "warning" } }),
      text("status", "Status"),
      text("emailId", "Email Id"),
      text("emailSubject", "Email subject"),
      text("contactNo", "Contact no."),
      text("attachment", "Attachment"),
      text("reverseAuction", "Reverse auction"),
      text("cvaValue", "CVA value"), // as typed, several lines (laser-tender)
      text("tenderRefNo", "Tender ref. no."),
      text("source", "Came from"),
    ],
    async (s) => (await enquiriesOf(s, false)).map(enquiryRow),
    { key: "enquiryDate", dir: "desc" },
  ),
  "flow-enquiries-waiting": def(
    "flow-enquiries-waiting",
    "Mails waiting for a person",
    [
      text("docketNo", "Docket", { copy: true }),
      dayCol("enquiryDate", "Date"),
      text("why", "Why it waits"),
      text("emailSubject", "Mail subject"),
      text("emailId", "From"),
      text("party", "Party", { copy: true }),
      text("item", "Item"),
    ],
    async (s) => (await enquiriesOf(s, true)).map(waitingRow),
    { key: "enquiryDate", dir: "asc" },
    10,
  ),
  "flow-quotations": def(
    "flow-quotations",
    "Quotation lines",
    [
      text("quotationNo", "Quotation no.", { copy: true }),
      num("slno", "Line", "int"),
      text("heldBy", "Held by"),
      dayCol("quotationDate", "Date"),
      text("client", "Client"),
      text("projectName", "Project"),
      text("itemName", "Item"),
      text("itemCode", "Item code"),
      text("um", "Unit"),
      num("qty", "Qty"),
      num("rate", "Rate (₹)"),
      num("value", "Value (₹)"),
      text("tenderVrno", "Tender (ERP)"),
      text("enquiryNo", "ERP enquiry no."),
      text("staffCode", "Staff"),
      text("closed", "Closed"),
      text("contractNo", "Contract no."),
      num("contractQty", "Contract qty"),
    ],
    async (s) => {
      const start = startOf(s);
      return (await (await data()).flowQuotations()).rows.filter((q) => inPeriod(q.quotationDate, start)).map(quotationRow);
    },
    { key: "quotationDate", dir: "desc" },
  ),
  "flow-contracts": def(
    "flow-contracts",
    "Contract lines",
    [
      text("contractNo", "Contract no."),
      num("slno", "Line", "int"),
      text("heldBy", "Held by"),
      dayCol("contractDate", "Date"),
      text("customerCode", "Customer"),
      text("partyOrderNo", "LOI / PO no."),
      dayCol("partyOrderDate", "LOI / PO date"),
      text("itemName", "Item"),
      text("um", "Unit"),
      num("rate", "Rate (₹)"),
      num("value", "Value (₹)"),
      num("contractQty", "Contract qty"),
      num("mcQty", "MC"),
      num("offeredQty", "Offered"),
      num("inspectedQty", "Inspected"),
      num("diQty", "DI"),
      num("billedQty", "Billed"),
      num("cancelledQty", "Cancelled"),
      num("balance", "Balance"),
      num("mails", "Mails", "int"),
      text("quotationNo", "Quotation no.", { copy: true }),
      text("tenderVrno", "Tender (ERP)"),
      text("itemId", "Item id", { hidden: true }),
      text("plantChain", "MC → production order", { href: "/factory/items", hrefKey: "itemId" }),
    ],
    async (s) => {
      const start = startOf(s);
      return (await (await data()).flowContracts()).rows.filter((c) => inPeriod(c.contractDate, start)).map(contractRow);
    },
    { key: "contractDate", dir: "desc" },
  ),
  "flow-profit-contract": profitDef("contract", "Contract"),
  "flow-profit-party": profitDef("party", "Party"),
  "flow-profit-tender": profitDef("tender", "Tender"),
  "flow-profit-item": profitDef("item", "Item"),
  "flow-gaps": def(
    "flow-gaps",
    "Gaps",
    [
      text("key", "Item"),
      text("gap", "Gap"),
      text("stage", "Stage"),
      text("party", "Party", { copy: true }),
      dayCol("from", "Clock started"),
      dayCol("to", "Clock stopped"),
      text("state", "Open / closed"),
      num("days", "Days open / taken"),
      text("ball", "Ball with"),
      text("owner", "Held by"),
      text("limitDays", "Limit (days)"),
      text("status", "Status", { tones: CLOCK_TONES }),
    ],
    async (s) => {
      const ball = ballOf(view(s).get("ball"));
      const rows = (await (await data()).flowClocks({})).rows;
      return (ball === "all" ? rows : rows.filter((r) => r.ball === ball)).map(gapRow);
    },
    { key: "days", dir: "desc" },
  ),
  "flow-response-people": def(
    "flow-response-people",
    "Enquiry → quotation by person, this month",
    [text("person", "Person"), num("quotations", "Quotations", "int"), num("median", "Median days"), num("p90", "90% within (days)")],
    async () => responseStats((await (await data()).flowClocks({})).rows).people.map((p) => ({ person: p.p, quotations: p.n, median: p.median, p90: p.p90 })),
    null,
    10,
  ),
  "flow-costing-check": def(
    "flow-costing-check",
    "Costing check – VA band and validity",
    [
      text("docket", "Docket", { copy: true }),
      text("party", "Party", { copy: true }),
      text("itemName", "Item"),
      num("qtyKm", "Qty km"),
      text("quotationNo", "Quotation no.", { copy: true }),
      num("vaPct", "VA % (MFG + profit)"),
      text("vaFrom", "Costing"),
      text("band", "VA band", { tones: { OK: "good", "Puja review": "warning", "MD approval": "critical" } }),
      dayCol("enquiryDate", "Enquiry date"),
      text("priceBasis", "Price basis"),
      num("validityDays", "Validity days", "int"),
      dayCol("expiresOn", "Valid till"),
      text("action", "Validity action"),
      text("suggestion", "Suggestion"),
    ],
    async () => (await (await data()).flowCostingCheck()).rows,
    { key: "expiresOn", dir: "asc" },
  ),
  "flow-rule-steps": def(
    "flow-rule-steps",
    "Enquiry → quotation steps",
    [text("step", "Step"), text("owner", "Owner"), text("limit", "Limit (working days)"), text("note", "Note")],
    async () => {
      const r = await (await data()).flowRules();
      return [
        ...r.steps.map((s) => ({ key: s.key, step: s.label, owner: s.owner, limit: s.days === 0 ? "Same day" : String(s.days), note: s.note ?? null })),
        { key: "followUp", step: "Follow-up (open quotation)", owner: r.followUpOwner, limit: `Every ${r.followUpEveryDays}`, note: null },
        { key: "calendar", step: "Working days", owner: "HR holiday list", limit: "Mon–Sat", note: r.holidays.length ? `${r.holidays.length} holidays` : "Holiday list not given yet – Pending Decisions #9" },
      ];
    },
    null,
    10,
  ),
  "flow-stage-limits": def(
    "flow-stage-limits",
    "Stage limits",
    [
      text("stage", "Stage"),
      text("standardDays", "Standard days", { tones: toGive }),
      text("owner", "Owner", { tones: toGive }),
      text("backup", "Backup", { tones: toGive }),
      text("hod", "HOD", { tones: toGive }),
    ],
    async () => (await (await data()).flowClocks({})).limits.map(limitRow),
    null,
    10,
  ),
  "flow-holders-person": def("flow-holders-person", "By person", holderColumns(true), async (s) => holderRows((await held(s)).people), null, 10),
  "flow-holders-function": def("flow-holders-function", "By function", holderColumns(false), async (s) => holderRows((await held(s)).functions), null, 10),
  "flow-unheld": def("flow-unheld", "No one holds this", itemColumns, async (s) => (await held(s)).unheld.map(itemRow), { key: "sinceDays", dir: "desc" }, 10),
  "flow-handoffs-function": handoffDef("function", "Waiting between functions"),
  "flow-handoffs-position": handoffDef("position", "Waiting between positions"),
  "flow-held-items": def("flow-held-items", "All open items and their holders", itemColumns, async (s) => (await held(s)).items.map(itemRow), { key: "sinceDays", dir: "desc" }),
  "flow-chain-lines": def(
    "flow-chain-lines",
    "Contract lines",
    [
      num("slno", "Line", "int"),
      text("itemName", "Item"),
      num("contractQty", "Contract"),
      num("mcQty", "MC"),
      num("offeredQty", "Offered"),
      num("inspectedQty", "Inspected"),
      num("diQty", "DI"),
      num("billedQty", "Billed"),
      num("cancelledQty", "Cancelled"),
      num("balance", "Balance"),
      text("itemId", "Item id", { hidden: true }),
      text("plantChain", "Plant chain", { href: "/factory/items", hrefKey: "itemId" }),
    ],
    async (s) => {
      const contract = view(s).get("contract");
      return ((await chainOf(s))?.contracts ?? []).filter((l) => l.contractNo === contract).map(chainLineRow);
    },
    null,
    10,
  ),
  "flow-chain-quote-lines": def(
    "flow-chain-quote-lines",
    "Quotation lines",
    [num("slno", "Line", "int"), text("itemName", "Item"), num("qty", "Qty"), text("um", "Unit"), text("contractNo", "Contract no.")],
    async (s) => {
      const quotation = view(s).get("quotation");
      return ((await chainOf(s))?.quotations ?? [])
        .filter((l) => l.quotationNo === quotation)
        .map((l) => ({ slno: l.slno, itemName: l.itemName, qty: r3(l.qty), um: l.um, contractNo: l.contractNo }));
    },
    null,
    10,
  ),
  "flow-chain-mails": def(
    "flow-chain-mails",
    "Mail trail",
    [
      dayCol("mailDate", "Date"),
      text("subject", "Subject"),
      text("sender", "Sender"),
      text("docType", "Document", { tones: {} }),
      text("order", "Order"),
      text("link", "Mail"),
    ],
    async (s) => ((await chainOf(s))?.mails ?? []).map(mailRow),
    { key: "mailDate", dir: "desc" },
    10,
  ),
} satisfies Record<string, TableDef>;
