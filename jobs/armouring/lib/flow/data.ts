// Business Flow – Phase A: what the /flow pages read. Server only. Pages read only the app's own tables (flow_* written
// by the LAN sync, sales_* written by lib/sales/sync.ts, stage costs, sale bills); never the LAN.
// Cached like the other reads (lib/cached.ts: 'use cache: remote', tag "db", at most 30 minutes old) and tagged "flow".
// Every result is plain serialisable data (dates as yyyy-mm-dd / ISO text) with `lastSynced` for its sources.
import { cacheTag } from "next/cache";
import { life } from "../cached.ts";
import { plantToday } from "../club/load.ts";
import { db } from "../db.ts";
import { orderCosts } from "../factory/cost-data.ts";
import { loadPvData } from "../sales/pv-sheet.ts";
import { parseSaleBills, SALE_BILL } from "../sales/sale-bills.ts";
import { batchGet } from "../sheets/client.ts";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { accountability, approvalsStuck, pendingApproval, summarise, type Escalation, type Handoff, type HeldItem, type HolderSummary } from "./accountability.ts";
import { buildChain, chainNumbers, contractsOf, docketOf, FLOW_STAGES, itemsFor, norm, stageCounts, type ChainInput, type ChainItem, type FlowStage, type Leak, type LiveLine, type McRef, type ProdOrderRef, type StageCounts, type Unlinked } from "./chain.ts";
import { buildClocks, CLOCK_GAPS, responseSummary, type Ball, type ClockRow, type ResponseStat, type StageLimit } from "./clocks.ts";
import { CONVERSION, fyOf, fyRange, kmFactor, PROFIT_THRESHOLD_KEY, profitLines, profitRows, THRESHOLD_NOT_SET, type BillLine, type OrderCost, type PriceTerms, type ProfitBy, type ProfitRow, type QuotedCostRef } from "./profit.ts";
import { lastSynced } from "./store.ts";
import { enquiryToQuoteDays, FLOW_RULES_KEY, recostState, RULES_STATUS, rulesFrom, uicSuggestion, vaBand, vaBandsText, vaOf, validityDays, type FlowRules } from "./rules.ts";
import type { ContractLine, EnquiryRow, QuotationLine, SyncStatus, TenderRow } from "./types.ts";

export type { ChainItem, FlowStage, Leak, Unlinked, StageCounts, ClockRow, StageLimit, HeldItem, Handoff, HolderSummary, ProfitRow, ProfitBy, ResponseStat };

// ── Shapes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ListOptions = { since?: string; limit?: number }; // since = yyyy-mm-dd on the row's own date; limit = newest first
export type FlowList<T> = { rows: (T & { heldBy: string | null; gone: boolean })[]; total: number; truncated: boolean; lastSynced: SyncStatus[] };
export type FlowTenderRow = TenderRow & { lost: boolean; lostWhy: string | null; inErp: boolean; inDashboard: boolean };
/** Stage 3 line: CONT DUMP line, or the live SFG line when CONT DUMP does not have it yet, with live execution progress. */
export type ContractRow = ContractLine & {
  mcQty: number | null; // open MC qty (sales_mc_lines)
  offeredQty: number | null;
  inspectedQty: number | null;
  diQty: number | null;
  billedQty: number | null; // live; falls back to CONT DUMP invoice qty
  mailCount: number;
  source: "both" | "contDump" | "live";
  owner: string | null; // EMP_NAME (live)
  leak: string | null; // leak checks of this line, in words
};
export type FlowMail = { orderKey: string; keyType: string; mailDate: string | null; subject: string | null; sender: string | null; docType: string | null; link: string | null; source: string | null };

export type FlowHomeStage = {
  stage: 0 | 1 | 2 | 3;
  label: string;
  count: number;
  km: number | null;
  rupees: number | null;
  red: number;
  late: number;
  ballWithUs: number;
  lost: number;
  redWhy: string | null;
};
export type WinLoss = { total: number; won: number; lost: number; notParticipated: number; resultPending: number; winPct: number | null };
export type FlowHomeData = {
  stages: FlowHomeStage[];
  beyond: { mc: number; prodOrder: number }; // Stage 3 items that already have an MC / production order (counted in stage 3)
  noStage: number; // items on no stage (rule 1 red): doubtful mails waiting for a person
  unlinked: number;
  leaks: number;
  unlinkedList: Unlinked[]; // first 200
  twoSourcesDiffer: number; // baseline rule 5: CONT DUMP vs live SFG, tender dashboard vs ERP
  twoSourcesList: Unlinked[]; // first 200
  leakList: Leak[]; // first 200, largest difference first
  winLoss: WinLoss;
  emdLocked: { total: number; tenders: number; unreadable: number }; // EMD / BG amounts in tenders (Finance cost centre figure)
  response: ResponseStat[]; // Enquiry → Quotation response days per month (latest first)
  quotationOpenDays: number | null; // settings flow_quotation_open_days; null = "Quotation validity not set – MD to give" (every quotation without a contract stays open)
  limits: StageLimit[];
  counts: StageCounts;
  today: string;
  lastSynced: SyncStatus[];
};
export type FlowChainData = {
  key: string;
  items: ChainItem[];
  tender: TenderRow | null;
  tenders: TenderRow[];
  enquiries: (EnquiryRow & { heldBy: string | null })[];
  quotations: (QuotationLine & { heldBy: string | null })[];
  contracts: (ContractRow & { heldBy: string | null })[];
  mails: FlowMail[]; // every key of the chain, newest first
  clocks: ClockRow[];
  holders: HeldItem[];
  leaks: Leak[];
  unlinked: Unlinked[];
  limits: StageLimit[];
  lastSynced: SyncStatus[];
};
export type FlowProfitData = {
  fy: string;
  fyOptions: string[];
  by: ProfitBy;
  rows: ProfitRow[];
  threshold: number | null; // settings flow_profit_threshold_pct; null = MD to give
  thresholdLabel: string | null;
  conversion: typeof CONVERSION;
  billsNote: string | null; // set when the invoice sheet could not be read
  totals: { revenue: number; rmCost: number; freight: number; coveragePct: number | null };
  lastSynced: SyncStatus[];
};
export type FlowClocksData = {
  rows: ClockRow[];
  limits: StageLimit[];
  byMonth: ResponseStat[]; // Enquiry → Quotation (customer response time)
  byPerson: ResponseStat[];
  tenderByPerson: ResponseStat[];
  today: string;
  lastSynced: SyncStatus[];
};
export type FlowAccountabilityData = {
  people: HolderSummary[];
  functions: HolderSummary[];
  items: HeldItem[];
  unheld: HeldItem[];
  handoffs: Handoff[];
  approvals: { level: "APP" | "APS" | "APM"; count: number; oldestDays: number | null }[];
  limits: StageLimit[];
  today: string;
  lastSynced: SyncStatus[];
};

// ── Loading (not cached; each cached read below calls these) ────────────────────────────────────────────────────────

const LIMIT = 20_000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
type Row = Record<string, unknown>;
const pick = <T>(r: Row, fields: readonly string[]) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])) as T;

const TENDER_FIELDS = ["tenderVrno", "tenderRefNo", "vrDate", "utility", "customer", "description", "tenderType", "dueDate", "bidSubmitted", "minQtnLakh", "maxQtnLakh", "aiRelevance", "approvals", "assignedTo", "participation", "participationReason", "result", "emd", "won", "docketNo", "contractNo", "loiPoNo", "ourValue", "diffPct", "location", "value", "deadline", "nextAction", "extra"] as const;
const DASH_FIELDS = ["aiRelevance", "approvals", "assignedTo", "participation", "participationReason", "result", "emd", "won", "docketNo", "contractNo", "loiPoNo", "ourValue", "diffPct", "location", "value", "deadline", "nextAction", "extra"] as const;
const ENQUIRY_FIELDS = ["docketNo", "enquiryDate", "party", "utility", "quotationNo", "contractNo", "lostOrScope", "quotationDate", "accountHolder", "allocatedTo", "status", "emailId", "emailSubject", "contactNo", "reverseAuction", "cvaValue", "type", "item", "tenderQty", "priceBasis", "alRate", "cuRate", "tenderRefNo", "cvaText", "attachment", "alAlloyRate", "semiconRate", "xlpeRate", "st2Rate", "steelRate", "fillerRate", "source", "needsHuman", "needsHumanWhy"] as const;
const QUOTATION_FIELDS = ["quotationNo", "slno", "quotationDate", "tenderVrno", "enquiryNo", "enquirySlno", "accCode", "client", "projectName", "itemCode", "itemName", "um", "qty", "value", "rate", "staffCode", "closed", "contractNo", "contractQty"] as const;
const CONTRACT_FIELDS = ["contractNo", "slno", "contractDate", "customerCode", "itemCode", "itemName", "partyOrderNo", "partyOrderDate", "quotationNo", "quotationSlno", "tenderVrno", "um", "rate", "contractQty", "cancelledQty", "invoiceQty", "mfgClearanceQty", "balance", "value"] as const;

type Kept<T> = T & { gone: boolean };
type TenderKept = Kept<TenderRow> & { inErp: boolean; inDashboard: boolean };

/** A tender the dashboard gave before the ERP had it (REF:<ref no.>) is folded into the ERP row with the same ref. no. */
export function mergeTenders(rows: TenderKept[]): TenderKept[] {
  const erpByRef = new Map<string, TenderKept>();
  for (const t of rows) if (t.inErp && norm(t.tenderRefNo)) erpByRef.set(norm(t.tenderRefNo)!, t);
  const out: TenderKept[] = [];
  for (const t of rows) {
    const erp = t.tenderVrno.startsWith("REF:") && norm(t.tenderRefNo) ? erpByRef.get(norm(t.tenderRefNo)!) : undefined;
    if (!erp) {
      out.push(t);
      continue;
    }
    for (const f of DASH_FIELDS) if ((erp as Row)[f] === null || (erp as Row)[f] === undefined) (erp as Row)[f] = (t as Row)[f];
    erp.inDashboard = true;
  }
  return out;
}

async function loadTenders(d: PrismaClient): Promise<TenderKept[]> {
  const rows = await d.flowTender.findMany({ orderBy: [{ vrDate: "desc" }, { tenderVrno: "desc" }] });
  return mergeTenders(rows.map((r) => ({ ...pick<TenderRow>(r as Row, TENDER_FIELDS), gone: !!r.goneAt, inErp: r.inErp, inDashboard: r.inDashboard }) as TenderKept));
}
async function loadEnquiries(d: PrismaClient): Promise<Kept<EnquiryRow>[]> {
  const rows = await d.flowEnquiry.findMany({ orderBy: [{ enquiryDate: "desc" }, { docketNo: "desc" }] });
  return rows.map((r) => ({ ...pick<EnquiryRow>(r as Row, ENQUIRY_FIELDS), gone: !!r.goneAt }));
}
async function loadQuotations(d: PrismaClient): Promise<Kept<QuotationLine>[]> {
  const rows = await d.flowQuotationLine.findMany({ orderBy: [{ quotationDate: "desc" }, { quotationNo: "desc" }, { slno: "asc" }] });
  return rows.map((r) => ({ ...pick<QuotationLine>(r as Row, QUOTATION_FIELDS), gone: !!r.goneAt }));
}
async function loadContracts(d: PrismaClient): Promise<Kept<ContractLine>[]> {
  const rows = await d.flowContractLine.findMany({ orderBy: [{ contractDate: "desc" }, { contractNo: "desc" }, { slno: "asc" }] });
  return rows.map((r) => ({ ...pick<ContractLine>(r as Row, CONTRACT_FIELDS), gone: !!r.goneAt }));
}
/** The live SFG contract lines (lib/sales/sync.ts): the source for contracts in hand and their progress. */
async function loadLive(d: PrismaClient): Promise<LiveLine[]> {
  const rows = await d.salesContractLine.findMany({
    select: { contractNo: true, slno: true, contractDate: true, accCode: true, party: true, poNo: true, quotationNo: true, tenderNo: true, owner: true, itemCode: true, itemName: true, um: true, rate: true, qtyOrdered: true, qtyOffered: true, qtyInspected: true, qtyDi: true, qtyBilled: true },
  });
  return rows.map((r) => ({ ...r, contractDate: iso(r.contractDate) }));
}
const loadMcs = (d: PrismaClient): Promise<McRef[]> => d.salesMcLine.findMany({ select: { mcNo: true, slno: true, contractNo: true, itemCode: true, qty: true } });
const loadProdOrders = (d: PrismaClient): Promise<ProdOrderRef[]> => d.salesProdOrder.findMany({ select: { prodOrder: true, mcNo: true, contractNo: true, fgItemCode: true } });

/** Business Flow rules (settings flow_rules over the defaults of lib/flow/rules.ts). */
export async function loadRules(d: PrismaClient): Promise<FlowRules> {
  return rulesFrom((await d.setting.findUnique({ where: { key: FLOW_RULES_KEY } }))?.value);
}
async function loadLimits(d: PrismaClient): Promise<StageLimit[]> {
  const [rows, rules] = await Promise.all([d.flowStageLimit.findMany({ orderBy: { stageNo: "asc" } }), loadRules(d)]);
  return rows.map((r) => {
    const limit = { stage: r.stageNo, label: r.stageName, standardDays: r.standardDays, owner: r.owner, backup: r.backupOwner, hod: r.hod, escalateTo: r.escalateTo };
    // Stage 2 (enquiry → quotation): no MD limit yet → the sum of the step limits in working days (rules, draft).
    if (r.stageNo === 2 && r.standardDays === null) return { ...limit, standardDays: enquiryToQuoteDays(rules), owner: r.owner ?? `Touhid Alam (costing) / marketing – ${RULES_STATUS}`, hod: r.hod ?? "Puja Agarwal", escalateTo: r.escalateTo ?? "MD Sir (red cases)" };
    return limit;
  });
}
async function loadStaff(d: PrismaClient) {
  const rows = await d.flowStaff.findMany({ select: { staffCode: true, name: true } });
  return new Map(rows.filter((r) => r.name).map((r) => [r.staffCode, r.name!]));
}

type Loaded = Omit<ChainInput, "tenders" | "enquiries" | "quotations" | "contracts"> & { rules: FlowRules; tenders: TenderKept[]; enquiries: Kept<EnquiryRow>[]; quotations: Kept<QuotationLine>[]; contracts: Kept<ContractLine>[] };
export const QUOTATION_OPEN_DAYS_KEY = "flow_quotation_open_days";
async function numberSetting(d: PrismaClient, key: string): Promise<number | null> {
  const v = (await d.setting.findUnique({ where: { key } }))?.value as unknown;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : null;
  return n !== null && Number.isFinite(n) && n > 0 ? n : null;
}
async function loadInput(d: PrismaClient): Promise<Loaded> {
  const [tenders, enquiries, quotations, contracts, live, mcs, prodOrders, openDays, rules] = await Promise.all([loadTenders(d), loadEnquiries(d), loadQuotations(d), loadContracts(d), loadLive(d), loadMcs(d), loadProdOrders(d), numberSetting(d, QUOTATION_OPEN_DAYS_KEY), loadRules(d)]);
  // No MD setting yet → the longest validity of the rules (PV offer, 30 days; draft).
  const quotationOpenDays = openDays ?? rules.validity.pvDays;
  return { tenders, enquiries, quotations, contracts, live, mcs, prodOrders, quotationOpenDays, rules, today: plantToday() };
}

function since<T>(rows: T[], date: (r: T) => string | null, o: ListOptions | undefined) {
  const kept = o?.since ? rows.filter((r) => (date(r) ?? "") >= o.since!) : rows;
  const limit = Math.max(1, Math.min(o?.limit ?? LIMIT, LIMIT));
  return { rows: kept.slice(0, limit), total: kept.length, truncated: kept.length > limit };
}

// "Held by" on list rows, from the row itself (lib/flow/accountability.ts gives the full holder per chain item).
const tenderHeld = (t: TenderRow) => t.assignedTo ?? (t.approvals && pendingApproval({ tender: t } as ChainItem) ? `${pendingApproval({ tender: t } as ChainItem)} approval` : null);
const enquiryHeld = (e: EnquiryRow) => (e.needsHuman ? null : (e.allocatedTo ?? e.accountHolder));
const quotationHeld = (q: QuotationLine, staff: Map<string, string>) => (q.staffCode ? (staff.get(q.staffCode) ?? q.staffCode) : null);

function contractRows(input: ChainInput, chainItems: ChainItem[] | null, mailCounts: Map<string, number>): ContractRow[] {
  const live = new Map((input.live ?? []).map((l) => [`${norm(l.contractNo)}/${l.slno}`, l]));
  const inDump = new Set(input.contracts.map((c) => `${norm(c.contractNo)}/${c.slno}`));
  const mcQty = new Map<string, number>();
  for (const m of input.mcs ?? []) if (m.contractNo) mcQty.set(`${norm(m.contractNo)}|${m.itemCode}`, (mcQty.get(`${norm(m.contractNo)}|${m.itemCode}`) ?? 0) + m.qty);
  const leaks = new Map<string, string>();
  for (const i of chainItems ?? []) if (i.leaks.length && i.contractLines[0]) leaks.set(`${norm(i.contractLines[0].contractNo)}/${i.contractLines[0].slno}`, i.leaks.map((l) => l.why).join("; "));
  return contractsOf(input).map((c) => {
    const k = `${norm(c.contractNo)}/${c.slno}`;
    const l = live.get(k);
    return {
      ...c,
      // For an open line the live SFG copy wins; CONT DUMP keeps history and closed lines (differences: "Two sources differ").
      ...(l ? { rate: l.rate ?? c.rate, partyOrderNo: l.poNo ?? c.partyOrderNo, itemName: l.itemName ?? c.itemName, um: l.um ?? c.um } : {}),
      mcQty: mcQty.get(`${norm(c.contractNo)}|${c.itemCode}`) ?? null,
      offeredQty: l?.qtyOffered ?? null,
      inspectedQty: l?.qtyInspected ?? null,
      diQty: l?.qtyDi ?? null,
      billedQty: l?.qtyBilled ?? c.invoiceQty,
      mailCount: mailCounts.get(norm(c.contractNo)!) ?? 0,
      source: l && inDump.has(k) ? "both" : l ? "live" : "contDump",
      owner: l?.owner ?? null,
      leak: leaks.get(k) ?? null,
    };
  });
}

async function mailCountsFor(d: PrismaClient, keyType: string) {
  const rows = await d.flowMailTrail.groupBy({ by: ["orderKey"], where: { keyType }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.orderKey, r._count._all]));
}

const qtyKm = (qty: number | null | undefined, um: string | null | undefined) => {
  const f = kmFactor(um ?? null);
  return f !== null && qty != null ? qty * f : null;
};
function itemKm(i: ChainItem): number | null {
  const c = i.contractLines[0];
  if (c) return qtyKm(i.live?.qtyOrdered ?? c.contractQty, c.um);
  const q = i.quotationLines[0];
  if (q) return qtyKm(q.qty, q.um);
  return null;
}

/** Amount written in a tender's EMD / BG cell ("Rs 1,20,000", "120000"); null when no number is in it. */
export function amountOf(s: string | null | undefined): number | null {
  const m = /-?\d[\d,]*(\.\d+)?/.exec((s ?? "").replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

const RED_WHY: Record<0 | 1 | 2 | 3, string> = {
  0: "Two sources disagree on the tender's place in the chain",
  1: "Doubtful mail waiting for a person, or the terminal names a quotation / contract the ERP does not have",
  2: "QTN DUMP or the terminal names a contract that CONT DUMP does not have",
  3: "Quantities do not add up (leak), or a lost tender / enquiry has a contract",
};
const PHASE: Record<FlowStage, 0 | 1 | 2 | 3> = { tender: 0, enquiry: 1, quotation: 2, contract: 3, mc: 3, prodOrder: 3 };

// ── Reads for the pages ──────────────────────────────────────────────────────────────────────────────────────────────

function tag() {
  life();
  cacheTag("flow");
}

/** Stage 0 – tenders (ERP + Tender Executive Dashboard), newest first. Lost tenders are kept, marked lost. */
export async function flowTenders(opts?: ListOptions): Promise<FlowList<FlowTenderRow>> {
  "use cache: remote";
  tag();
  const [tenders, enquiries, synced] = await Promise.all([loadTenders(db), loadEnquiries(db), lastSynced(db)]);
  const enqByDocket = new Map(enquiries.map((e) => [norm(e.docketNo)!, e]));
  const rows = tenders.map((t) => {
    const e = t.docketNo ? (enqByDocket.get(norm(t.docketNo)!) ?? null) : null;
    const lostWhy = t.won === false ? "Not won" : t.participation === "Not participated" ? `Not participated${t.participationReason ? ` (${t.participationReason})` : ""}` : e && /\blost\b/i.test(e.lostOrScope ?? "") ? `Enquiry ${e.docketNo} marked Lost` : null;
    return { ...t, lost: !!lostWhy, lostWhy, heldBy: tenderHeld(t) };
  });
  return { ...since(rows, (t) => t.vrDate, opts), lastSynced: synced };
}

/** Stage 1 – enquiries (terminal / enquiry mails), newest first. */
export async function flowEnquiries(opts?: ListOptions): Promise<FlowList<EnquiryRow>> {
  "use cache: remote";
  tag();
  const [rows, synced] = await Promise.all([loadEnquiries(db), lastSynced(db)]);
  return { ...since(rows.map((e) => ({ ...e, heldBy: enquiryHeld(e) })), (e) => e.enquiryDate, opts), lastSynced: synced };
}

/** Stage 2 – quotation lines (QTN DUMP), newest first. */
export async function flowQuotations(opts?: ListOptions): Promise<FlowList<QuotationLine>> {
  "use cache: remote";
  tag();
  const [rows, staff, synced] = await Promise.all([loadQuotations(db), loadStaff(db), lastSynced(db)]);
  return { ...since(rows.map((q) => ({ ...q, heldBy: quotationHeld(q, staff) })), (q) => q.quotationDate, opts), lastSynced: synced };
}

/** Stage 3 – contract lines: CONT DUMP (history, closed) + live SFG lines, with live progress, MC qty, leaks and mail count. */
export async function flowContracts(opts?: ListOptions): Promise<FlowList<ContractRow> & { liveSyncedAt: string | null; twoSourcesDiffer: Unlinked[] }> {
  "use cache: remote";
  tag();
  const [input, mails, synced, sales] = await Promise.all([loadInput(db), mailCountsFor(db, "contract"), lastSynced(db), db.salesSyncRun.findFirst({ where: { ok: true }, orderBy: { id: "desc" }, select: { finishedAt: true } })]);
  const { items, unlinked } = buildChain(input);
  const gone = new Set(input.contracts.filter((c) => c.gone).map((c) => `${norm(c.contractNo)}/${c.slno}`));
  const rows = contractRows(input, items, mails)
    .map((c) => ({ ...c, heldBy: c.owner, gone: gone.has(`${norm(c.contractNo)}/${c.slno}`) }))
    .sort((a, b) => ((b.contractDate ?? "") > (a.contractDate ?? "") ? 1 : (b.contractDate ?? "") < (a.contractDate ?? "") ? -1 : a.contractNo.localeCompare(b.contractNo) || a.slno - b.slno));
  return { ...since(rows, (c) => c.contractDate, opts), lastSynced: synced, liveSyncedAt: sales?.finishedAt?.toISOString() ?? null, twoSourcesDiffer: unlinked.filter((u) => u.kind === "sourceMismatch" && u.key.startsWith("SC:")) };
}

/**
 * One item's golden thread, by any document number on it (item key SC:/QT:/ENQ:/TM:, contract, quotation, tender VRNO
 * or ref. no., docket, LOI/PO, MC, production order). Null when no document has that number.
 */
export async function flowChain(key: string): Promise<FlowChainData | null> {
  "use cache: remote";
  tag();
  const [input, limits, staff, synced] = await Promise.all([loadInput(db), loadLimits(db), loadStaff(db), lastSynced(db)]);
  const { items: all, unlinked } = buildChain(input);
  const items = itemsFor(all, key);
  if (!items.length) return null;
  const today = plantToday();
  const numbers = new Set<string>();
  for (const i of items) for (const n of chainNumbers(i)) numbers.add(n);
  const keys = new Set(items.map((i) => i.key));
  const [mailRows, mails] = await Promise.all([
    db.flowMailTrail.findMany({ where: { orderKey: { in: [...numbers] } }, orderBy: [{ mailDate: "desc" }, { mailKey: "asc" }], take: 500 }),
    mailCountsFor(db, "contract"),
  ]);
  const uniq = <T>(xs: T[], k: (x: T) => string) => [...new Map(xs.map((x) => [k(x), x])).values()];
  const tenders = uniq(items.flatMap((i) => (i.tender ? [i.tender] : [])), (t) => t.tenderVrno);
  const contractKeys = new Set(items.flatMap((i) => i.contractLines.map((c) => `${norm(c.contractNo)}/${c.slno}`)));
  const { items: held } = accountability(items, limits, staff, today);
  const clockKeys = new Set([...numbers]);
  return {
    key,
    items,
    tender: tenders[0] ?? null,
    tenders,
    enquiries: uniq(items.flatMap((i) => (i.enquiry ? [i.enquiry] : [])), (e) => e.docketNo).map((e) => ({ ...e, heldBy: enquiryHeld(e) })),
    quotations: uniq(items.flatMap((i) => i.quotationLines), (q) => `${q.quotationNo}/${q.slno}`).map((q) => ({ ...q, heldBy: quotationHeld(q, staff) })),
    contracts: contractRows({ ...input, contracts: input.contracts.filter((c) => contractKeys.has(`${norm(c.contractNo)}/${c.slno}`)), live: (input.live ?? []).filter((l) => contractKeys.has(`${norm(l.contractNo)}/${l.slno}`)) }, items, mails).map((c) => ({ ...c, heldBy: c.owner })),
    mails: mailRows.map((m) => ({ orderKey: m.orderKey, keyType: m.keyType, mailDate: m.mailDate, subject: m.subject, sender: m.sender, docType: m.docType, link: m.link, source: m.source })),
    clocks: buildClocks(input, limits, today, input.rules).filter((c) => clockKeys.has(norm(c.key)!)),
    holders: held,
    leaks: items.flatMap((i) => i.leaks),
    unlinked: unlinked.filter((u) => keys.has(u.key)),
    limits,
    lastSynced: synced,
  };
}

/** Flow Home: Phase A stage boxes (items, km, Rs, red, late, ball with us), unlinked, leaks, win / loss, EMD locked. */
export async function flowHome(): Promise<FlowHomeData> {
  "use cache: remote";
  tag();
  const [input, limits, staff, synced] = await Promise.all([loadInput(db), loadLimits(db), loadStaff(db), lastSynced(db)]);
  const today = plantToday();
  const { items, unlinked, leaks } = buildChain(input);
  const counts = stageCounts(items);
  const { items: held } = accountability(items, limits, staff, today);
  const heldByKey = new Map(held.map((h) => [h.key, h]));
  const stages: FlowHomeStage[] = ([0, 1, 2, 3] as const).map((n) => {
    const xs = items.filter((i) => i.stage && PHASE[i.stage] === n);
    const open = xs.filter((i) => !i.lost);
    const km = open.map(itemKm).filter((v): v is number => v !== null);
    return {
      stage: n,
      label: FLOW_STAGES[n].name,
      count: open.length,
      km: km.length ? Math.round(km.reduce((a, b) => a + b, 0) * 1000) / 1000 : null,
      rupees: open.length ? Math.round(open.reduce((s, i) => s + (i.value ?? 0), 0)) : null,
      red: xs.filter((i) => i.red).length,
      late: open.filter((i) => heldByKey.get(i.key)?.late).length,
      ballWithUs: open.filter((i) => heldByKey.get(i.key)?.ball === "Us").length,
      lost: xs.length - open.length,
      redWhy: RED_WHY[n],
    };
  });
  const t = input.tenders;
  const won = t.filter((x) => x.won === true).length;
  const lost = t.filter((x) => x.won === false).length;
  const emd = t.filter((x) => x.emd && (x.emd.emd || x.emd.bg));
  const amounts = emd.map((x) => amountOf(x.emd!.emd) ?? amountOf(x.emd!.bg));
  return {
    stages,
    beyond: { mc: counts.mc.items, prodOrder: counts.prodOrder.items },
    noStage: counts.none.items + counts.none.lost,
    unlinked: unlinked.filter((u) => u.kind !== "sourceMismatch").length,
    leaks: leaks.length,
    unlinkedList: unlinked.filter((u) => u.kind !== "sourceMismatch").slice(0, 200),
    twoSourcesDiffer: unlinked.filter((u) => u.kind === "sourceMismatch").length,
    twoSourcesList: unlinked.filter((u) => u.kind === "sourceMismatch").slice(0, 200),
    leakList: [...leaks].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 200),
    winLoss: {
      total: t.length,
      won,
      lost,
      notParticipated: t.filter((x) => x.participation === "Not participated").length,
      resultPending: t.filter((x) => x.won === null && x.participation !== "Not participated").length,
      winPct: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null,
    },
    emdLocked: { total: amounts.reduce<number>((s, a) => s + (a ?? 0), 0), tenders: emd.length, unreadable: amounts.filter((a) => a === null).length },
    response: responseSummary(buildClocks(input, limits, today, input.rules), "enqToQuote", "month").slice(0, 12),
    quotationOpenDays: input.quotationOpenDays ?? null,
    limits,
    counts,
    today,
    lastSynced: synced,
  };
}

/** The Business Flow rules (items 4–6), for the steps table. */
export async function flowRules(): Promise<FlowRules> {
  "use cache: remote";
  tag();
  return loadRules(db);
}

export type CostingCheckRow = {
  itemId: string; docket: string | null; party: string | null; quotationNo: string | null; itemName: string | null; qtyKm: number | null;
  vaPct: number | null; vaFrom: string; band: string | null; enquiryDate: string | null; priceBasis: string | null; validityDays: number;
  expiresOn: string | null; action: string; suggestion: string | null;
};
/**
 * Item 4 + 5 (Puja 10-Dec-26, MD to confirm): each costed enquiry item's VA band (Touhid's costing, else Claude's) and its
 * validity: not sent (no quotation no.) and past validity → recost draft at today's DAILY RM RATES; sent → never touched.
 */
export async function flowCostingCheck(): Promise<{ rows: CostingCheckRow[]; rules: FlowRules; lastSynced: SyncStatus[] }> {
  "use cache: remote";
  tag();
  const [costs, enquiries, rules, synced] = await Promise.all([db.flowQuotedCost.findMany({ where: { goneAt: null } }), loadEnquiries(db), loadRules(db), lastSynced(db)]);
  const today = plantToday();
  const enqOf = new Map(enquiries.map((e) => [docketOf(e.docketNo), e]));
  type Side = { mfgPct?: number | null; profitPct?: number | null; exWorksPerKm?: number | null; rmCostPerKm?: number | null; drumPerKm?: number | null } | null;
  const rows = costs.map((c): CostingCheckRow => {
    const t = c.touhid as Side;
    const cl = c.claude as Side;
    const useT = t && (t.mfgPct != null || t.profitPct != null);
    const side = useT ? t : cl;
    const vaPct = vaOf(side?.mfgPct, side?.profitPct);
    // Below break-even (draft: ex-works below the RM cost, until Touhid / Puja fix which cost – Pending Decisions #4).
    const floor = side?.rmCostPerKm ?? 0;
    const below = !!side?.exWorksPerKm && floor > 0 && side.exWorksPerKm < floor;
    const e = enqOf.get(docketOf(c.docket)) ?? null;
    const start = e?.enquiryDate?.slice(0, 10) ?? null;
    const days = validityDays(e?.priceBasis, null, rules);
    const sent = !!c.quotationNo;
    const r = start ? recostState(start, sent, today, days) : null;
    return {
      itemId: c.itemId, docket: c.docket, party: c.party, quotationNo: c.quotationNo, itemName: c.itemName, qtyKm: c.qtyKm,
      vaPct, vaFrom: useT ? "Touhid" : cl ? "Claude" : "–", band: vaBand(vaPct, below, rules),
      enquiryDate: start, priceBasis: e?.priceBasis ?? null, validityDays: days, expiresOn: r?.expiresOn ?? null,
      action: sent ? "Sent – never touched" : r ? r.action : "Enquiry date not known (enquiries not connected)",
      suggestion: uicSuggestion([c.party, c.itemName, e?.item].filter(Boolean).join(" "), rules),
    };
  });
  return { rows, rules, lastSynced: synced };
}

/** Response clocks of the Phase A gaps, filtered by stage (0 tender, 2 enquiry → quotation, 3 quotation → SC) and ball. */
export async function flowClocks(opts: { stage?: number; ball?: Ball } = {}): Promise<FlowClocksData> {
  "use cache: remote";
  tag();
  const [input, limits, synced] = await Promise.all([loadInput(db), loadLimits(db), lastSynced(db)]);
  const today = plantToday();
  const all = buildClocks(input, limits, today, input.rules);
  const rows = all.filter((r) => (opts.stage === undefined || r.stage === opts.stage) && (!opts.ball || r.ball === opts.ball));
  return {
    rows: rows.sort((a, b) => Number(b.late) - Number(a.late) || Number(b.open) - Number(a.open) || b.days - a.days),
    limits,
    byMonth: responseSummary(all, "enqToQuote", "month"),
    byPerson: responseSummary(all, "enqToQuote", "person"),
    tenderByPerson: responseSummary(all, "tender", "person"),
    today,
    lastSynced: synced,
  };
}

/** Who holds each open item, per person / function, items with no holder, cross-function / cross-position handoffs. */
export async function flowAccountability(opts: { person?: string; function?: string } = {}): Promise<FlowAccountabilityData> {
  "use cache: remote";
  tag();
  const [input, limits, staff, synced] = await Promise.all([loadInput(db), loadLimits(db), loadStaff(db), lastSynced(db)]);
  const today = plantToday();
  const { items: chain } = buildChain(input);
  const { items, handoffs } = accountability(chain, limits, staff, today);
  const keep = (h: HeldItem) => (!opts.person || (h.holder ?? "No one holds this") === opts.person) && (!opts.function || h.function === opts.function);
  const held = items.filter(keep).sort((a, b) => Number(b.late) - Number(a.late) || b.sinceDays - a.sinceDays);
  const keys = new Set(held.map((h) => h.key));
  return {
    people: summarise(held, "person"),
    functions: summarise(held, "function"),
    items: held,
    unheld: held.filter((h) => !h.holder),
    handoffs: handoffs.filter((h) => keys.has(h.key)).sort((a, b) => b.days - a.days),
    approvals: approvalsStuck(chain, today),
    limits,
    today,
    lastSynced: synced,
  };
}

/** The MD's threshold (settings flow_profit_threshold_pct); none set → the VA "OK" band of the rules (draft, labelled). */
async function threshold(d: PrismaClient): Promise<{ pct: number | null; label: string | null }> {
  const own = await thresholdSetting(d);
  if (own !== null) return { pct: own, label: null };
  const rules = await loadRules(d);
  return { pct: rules.va.okPct, label: `${vaBandsText(rules)} (${rules.status})` };
}
async function thresholdSetting(d: PrismaClient): Promise<number | null> {
  const s = await d.setting.findUnique({ where: { key: PROFIT_THRESHOLD_KEY } });
  const v = s?.value as unknown;
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : v && typeof v === "object" && "pct" in v ? Number((v as { pct: unknown }).pct) : null;
  return n !== null && Number.isFinite(n) ? n : null;
}

/**
 * The FY's invoice lines: the whole "LASER MFG SALE BILL" sheet (every contract, open or closed); if it cannot be read,
 * the app's copy (sale_bill_lines, open contracts only) with a note.
 */
async function billsOf(from: string, to: string): Promise<{ bills: BillLine[]; note: string | null }> {
  const inFy = (d: string | null) => !!d && d >= from && d <= to;
  try {
    const tabs = await batchGet(SALE_BILL.id, [...SALE_BILL.ranges]);
    // RATE and MATERIAL_AMT are read here by header (lib/sales/sale-bills.ts keeps only what the order chain needs):
    // the billed rate gives the PV billed, the material amount the sale value without tax.
    const extra = new Map<string, { rate: number | null; materialAmt: number | null }>();
    const n = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" || !Number.isFinite(Number(String(v).replace(/,/g, ""))) ? null : Number(String(v).replace(/,/g, "")));
    for (const [head, ...rows] of tabs) {
      if (!head) continue;
      const at = new Map(head.map((h, i) => [String(h ?? "").trim().toUpperCase(), i]));
      const col = (r: unknown[], name: string) => (at.has(name) ? r[at.get(name)!] : undefined);
      for (const r of rows) extra.set(`${String(col(r, "SALE_BILL_NUMBER") ?? "").trim()}|${String(col(r, "CONTRACT_VRNO") ?? "").trim().toUpperCase()}|${String(col(r, "ITEM_CODE") ?? "").trim().toUpperCase()}`, { rate: n(col(r, "RATE")), materialAmt: n(col(r, "MATERIAL_AMT")) });
    }
    const bills = tabs.flatMap(parseSaleBills).map((b) => ({ billNo: b.billNo, billDate: iso(b.billDate), contractNo: b.contractNo, itemCode: b.itemCode, um: b.um, qty: b.qty, amount: b.amount, freightRate: b.freightRate, ...(extra.get(`${b.billNo}|${b.contractNo}|${b.itemCode}`) ?? {}) }));
    if (bills.length) return { bills: bills.filter((b) => inFy(b.billDate)), note: null };
  } catch {}
  const rows = await db.saleBillLine.findMany({ where: { billDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } }, select: { billNo: true, billDate: true, contractNo: true, itemCode: true, um: true, qty: true, amount: true, freightRate: true } });
  return { bills: rows.map((b) => ({ ...b, billDate: iso(b.billDate) })), note: `${SALE_BILL.name} could not be read: bills of open contracts only (sale_bill_lines)` };
}

/** Order P&L of a financial year (default: the current one), by contract / party / tender / item. */
export async function flowProfit(opts: { fy?: string; by?: ProfitBy } = {}): Promise<FlowProfitData> {
  "use cache: remote";
  tag();
  const today = plantToday();
  const fy = opts.fy ?? fyOf(today);
  const by = opts.by ?? "contract";
  const { from, to } = fyRange(fy);
  const [input, { bills, note }, plans, quotedRows, rates, limit, synced, saleTerms, pvData] = await Promise.all([
    loadInput(db),
    billsOf(from, to),
    db.flowContractPlan.findMany({ select: { contractNo: true, itemCode: true, todayRateCost: true, workingRateCost: true, todayVaPct: true, workingVaPct: true, saleRateIncPv: true, pvRate: true } }),
    db.flowQuotedCost.findMany({ select: { itemId: true, docket: true, quotationNo: true, itemCode: true, claude: true, touhid: true } }),
    db.flowRmRate.findMany({ select: { itemCode: true, fromDate: true, toDate: true, rate: true } }),
    threshold(db),
    lastSynced(db),
    db.salesContractLine.findMany({ select: { contractNo: true, itemCode: true, rateType: true, pvType: true, rate: true } }),
    loadPvData(db),
  ]);
  // Price terms: the live SFG line (FIRM / VARIABLE + PV code); a line in the PV sheet's open variable contracts is
  // variable; the base rate falls back to CONT DUMP.
  const terms = new Map<string, PriceTerms>();
  for (const c of input.contracts) if (c.itemCode) terms.set(`${norm(c.contractNo)}|${c.itemCode}`, { contractNo: c.contractNo, itemCode: c.itemCode, rateType: null, pvType: null, contractRate: c.rate });
  for (const p of pvData?.lines ?? []) {
    const k = `${norm(p.contractNo)}|${p.itemCode}`;
    terms.set(k, { ...(terms.get(k) ?? { contractNo: p.contractNo, itemCode: p.itemCode, pvType: null, contractRate: null }), rateType: "VARIABLE" });
  }
  for (const t of saleTerms) {
    const k = `${norm(t.contractNo)}|${t.itemCode}`;
    terms.set(k, { contractNo: t.contractNo, itemCode: t.itemCode, rateType: t.rateType, pvType: t.pvType, contractRate: t.rate ?? terms.get(k)?.contractRate ?? null });
  }
  const billedKeys = [...new Set(bills.map((b) => b.contractNo))];
  const billed = new Set(billedKeys.map((c) => norm(c)));
  const boms = await db.mcBom.findMany({ where: { contractNo: { in: billedKeys } }, select: { contractNo: true, itemCode: true, bomId: true } });
  const bomLines = await db.nonChainBomLine.findMany({ where: { bomId: { in: [...new Set(boms.map((b) => b.bomId))] } }, select: { bomId: true, materialCode: true, material: true, qty: true } });
  // Production orders of the billed contracts: the SFG chain tables, and Kharagpur's own order lines.
  const own = await db.kgpOrderLine.findMany({ where: { contractNo: { in: billedKeys } }, select: { prodOrder: true }, distinct: ["prodOrder"] });
  const viaMc = new Set((input.mcs ?? []).filter((m) => billed.has(norm(m.contractNo))).map((m) => m.mcNo));
  const linked = (input.prodOrders ?? []).filter((p) => billed.has(norm(p.contractNo)) || viaMc.has(p.mcNo));
  const orders = [...new Set([...own.map((o) => o.prodOrder), ...linked.map((p) => p.prodOrder)])];
  const fifo: OrderCost[] = orders.length
    ? (await orderCosts(db, orders)).map((c) => ({
        prodOrder: c.prodOrder,
        contractNo: c.contractNo,
        fgItemCode: c.fgItemCode,
        fgQty: c.stages.find((s) => s.sfgCode === c.fgItemCode)?.netQty ?? null,
        full: c.full,
        unpriced: c.unpriced,
        stages: c.stages.map((s) => ({ stage: s.stage, sfgCode: s.sfgCode, perUnit: s.perUnit, status: s.status })),
      }))
    : [];
  const side = (j: unknown) => (j && typeof j === "object" ? (j as { rmCostPerKm?: number | null; exWorksPerKm?: number | null }) : null);
  const quoted: QuotedCostRef[] = quotedRows.flatMap((q) => {
    const t = side(q.touhid);
    const c = side(q.claude);
    const use = t?.exWorksPerKm ? { who: "Touhid" as const, s: t } : c?.exWorksPerKm ? { who: "Claude" as const, s: c } : null;
    return use ? [{ itemId: q.itemId, docket: q.docket, quotationNo: q.quotationNo, itemCode: q.itemCode, who: use.who, rmCostPerKm: use.s.rmCostPerKm ?? null, exWorksPerKm: use.s.exWorksPerKm ?? null }] : [];
  });
  const { items } = buildChain(input);
  const lines = profitLines({ fy, bills, fifo, prodOrders: input.prodOrders ?? [], mcs: input.mcs ?? [], items, plans, boms, bomLines, rates, quoted, terms: [...terms.values()] });
  const limitPct = limit.pct;
  const rows = profitRows(lines, by, limitPct);
  const revenue = lines.reduce((s, l) => s + l.revenue, 0);
  const startYear = Number(fyOf(today).slice(0, 4));
  return {
    fy,
    fyOptions: [0, 1, 2, 3].map((n) => `${startYear - n}-${String((startYear - n + 1) % 100).padStart(2, "0")}`),
    by,
    rows,
    threshold: limitPct,
    thresholdLabel: limitPct === null ? THRESHOLD_NOT_SET : limit.label,
    conversion: CONVERSION,
    billsNote: note,
    totals: {
      revenue: Math.round(revenue),
      rmCost: Math.round(lines.reduce((s, l) => s + (l.rmCost ?? 0), 0)),
      freight: Math.round(lines.reduce((s, l) => s + (l.freight ?? 0), 0)),
      coveragePct: revenue > 0 ? Math.round((lines.reduce((s, l) => s + l.revenue * ((l.coveragePct ?? 0) / 100), 0) / revenue) * 1000) / 10 : null,
    },
    lastSynced: synced,
  };
}

/** Clock gap labels and stage limit for the pages' legends. */
export const FLOW_CLOCK_GAPS = CLOCK_GAPS;
export type { Escalation };
