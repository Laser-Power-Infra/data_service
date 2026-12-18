// Stage 0 fields from the Tender Executive Dashboard (office LAN, http://192.168.1.190:3126). Read-only plain GETs.
// STANDING RULE: never open, fetch or read its "Links and Password" page (/v2/credentials) or its API (/api/credentials).
//
// What a plain GET can reach (checked 09-Dec-26, no login):
//   /api/executive-tenders  the legacy executive register (3,017 rows, imported from AppSheet; last edit 15-Jul-26):
//                           docket, NIT no., client, management decision, participated, status, L1/L2 diff %, EMD/BG/UTR.
//   /api/emd                the EMD / BG register (1,039 rows; 158 carry the ERP tender no. TM..Y-xxxxx).
// The live tender list (1,909 tenders of 2026: referenceNo, AI relevance, APP/APS/APM, assignedTo, docket / contract /
// LOI-PO no., our rank, L1/L2, competitors, CVA) is served only through Next.js server actions (POST fetchTendersPage)
// behind the app's session, so it is NOT read here. parseDashboardTender maps that row shape once a read-only GET
// export (or a read-only DB user) is given.
import type { TenderRow } from "../types.ts";
import { docNo, istDay, num, text } from "./util.ts";

export const TENDER_DASHBOARD = { base: "http://192.168.1.190:3126", list: "/v2/tenders" } as const;

const TM = /(?<![A-Z0-9])TM\d{2}Y-\d{5}\b/i;
/** Attachment URLs are percent-encoded ("…_Files_%2FTM23Y-00111.TOTAL…"). */
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** A reference no. reduced for matching: upper case, no spaces, no "NIT No.:" style prefixes. */
export function refKey(v: unknown): string | null {
  const s = text(v)?.toUpperCase();
  if (!s) return null;
  const gem = /GEM\/\d{4}\/[A-Z]\/\d+/.exec(s);
  if (gem) return gem[0];
  return s.replace(/^(TENDER\s+ENQUIRY\s+NO|TENDER\s+NO|NIT\s+NO|IFB\s+NO|TS\s+NO|NIT|RFX\s+NO)[.:\s-]*/i, "").replace(/[\s.:]+/g, "") || null;
}

/** One row of /api/executive-tenders. */
export type ExecutiveTender = {
  id: string;
  docketNo: string | null; // numeric enquiry docket ("10773" = ENQ-10773-…), "-" = none
  tenderVrno: string | null; // ERP TM..Y-xxxxx, only when the costing attachment's file name carries it
  refNo: string | null; // tenderNoNitNo
  typeOfTender: string | null;
  client: string | null;
  description: string | null;
  lastDate: string | null;
  submittedDate: string | null;
  openingDate: string | null;
  managementDecision: string | null; // YES / NO / Pending (= APM)
  participated: boolean | null;
  preparedBy: string | null;
  status: string | null; // Awarded / Not Participated / We are L1 / Rejected …
  reason: string | null;
  diffFromL1Pct: number | null; // fraction, e.g. -0.265
  diffFromL2Pct: number | null;
  loiPoNoAndDate: string | null;
  emdAmount: number | null;
  emdMode: string | null;
  bgNoUtrNo: string | null;
  reverseAuction: boolean | null;
  updatedAt: string | null;
};

export function parseExecutiveTenders(rows: Record<string, unknown>[]): ExecutiveTender[] {
  return rows.flatMap((r) => {
    const id = text(r.id);
    if (!id) return [];
    const docket = text(r.docketNo);
    return [{
      id,
      docketNo: docket && /\d/.test(docket) ? docket : null,
      tenderVrno: TM.exec(safeDecode(String(r.attachmentUrl ?? "")))?.[0].toUpperCase() ?? null,
      refNo: text(r.tenderNoNitNo),
      typeOfTender: text(r.typeOfTender),
      client: text(r.nameOfTheClient),
      description: text(r.nameOfWorkDescription),
      lastDate: istDay(r.lastDateOfSubmission),
      submittedDate: istDay(r.tenderSubmittedDate),
      openingDate: istDay(r.tenderOpeningDate),
      managementDecision: text(r.managementDecision),
      participated: typeof r.participated === "boolean" ? r.participated : null,
      preparedBy: text(r.tenderPrepareBy),
      status: text(r.currentStatus),
      reason: text(r.reason),
      diffFromL1Pct: num(r.diffPercentFromL1),
      diffFromL2Pct: num(r.diffPercentFromL2),
      loiPoNoAndDate: text(r.loiPoNoAndDate),
      emdAmount: num(r.emdAmountRs),
      emdMode: text(r.emdPaymentMode),
      bgNoUtrNo: text(r.bgNoUtrNo),
      reverseAuction: typeof r.reverseAuctionApplicable === "boolean" ? r.reverseAuctionApplicable : null,
      updatedAt: text(r.updatedAt),
    }];
  });
}

/** One row of /api/emd. Contact e-mail, phone and address are deliberately not kept. */
export type EmdRecord = {
  id: string;
  tenderVrno: string | null; // tmNo
  tenderNo: string | null;
  docketNo: string | null;
  customer: string | null;
  emdType: string | null; // CASH / BG …
  emdAmount: number | null;
  bgNo: string | null;
  bgAmount: number | null;
  bgDate: string | null;
  expiryDate: string | null;
  chequeDdNo: string | null; // cheque / DD / UTR reference as entered
  refundStatus: string | null; // statusRefundedPending
  tenderStatus: string | null;
  accountHolder: string | null;
};

export function parseEmd(rows: Record<string, unknown>[]): EmdRecord[] {
  return rows.flatMap((r) => {
    const id = text(r.id);
    if (!id) return [];
    return [{
      id,
      tenderVrno: TM.exec(String(r.tmNo ?? ""))?.[0].toUpperCase() ?? null,
      tenderNo: text(r.tenderNo),
      docketNo: text(r.docketNo),
      customer: text(r.customerName),
      emdType: text(r.emdType),
      emdAmount: num(r.emdAmt),
      bgNo: text(r.bgNo),
      bgAmount: num(r.bgAmtLocal),
      bgDate: istDay(r.bgDate),
      expiryDate: istDay(r.expiryDate),
      chequeDdNo: text(r.chDdNo),
      refundStatus: text(r.statusRefundedPending),
      tenderStatus: text(r.statusOfTender),
      accountHolder: text(r.acHolder) ?? text(r.staffName),
    }];
  });
}

/**
 * The live dashboard's tender row (field names from its column index, /api/column-indices) → the Stage 0 fields.
 * Pre / Post / Not participated: "Not participated" when participated is false with a reason or a NO decision,
 * "Post" once submitted (tenderSubmittedDate / participated), else "Pre" when management said YES.
 */
export type DashboardTender = Pick<TenderRow, "tenderRefNo" | "aiRelevance" | "approvals" | "assignedTo" | "participation" | "participationReason" | "result" | "emd" | "won"> & {
  id: string;
  docketNo: string | null;
  contractNo: string | null;
  loiPoNo: string | null;
  quotationNo: string | null;
  aiReason: string | null;
  assignedDate: string | null;
  ourValue: number | null;
  cva: string | null;
};

export function parseDashboardTender(r: Record<string, unknown>): DashboardTender | null {
  const id = text(r.id);
  if (!id) return null;
  const yn = (v: unknown) => (typeof v === "boolean" ? (v ? "Y" : "N") : text(v));
  const submitted = Boolean(text(r.tenderSubmittedDate)) || r.participated === true;
  const decision = text(r.managementDecision ?? r.apm)?.toUpperCase() ?? null;
  const participation: DashboardTender["participation"] =
    r.participated === false && (text(r.reason) || decision === "NO" || decision === "N") ? "Not participated" : submitted ? "Post" : decision === "YES" || decision === "Y" ? "Pre" : null;
  const status = text(r.currentStatus ?? r.bidStatus)?.toUpperCase() ?? "";
  const rank = text(r.ourRank);
  return {
    id,
    tenderRefNo: text(r.referenceNo) ?? text(r.tenderNoNitNo),
    aiRelevance: yn(r.aiRelevanceValid),
    aiReason: text(r.aiRelevanceReason),
    approvals: { app: yn(r.app), aps: yn(r.aps), apm: yn(r.apm) },
    assignedTo: text(r.assignedTo),
    assignedDate: istDay(r.assignedDate),
    participation,
    participationReason: text(r.reason),
    result: rank || r.nameOfRank1 || r.competitors ? { ourRank: rank, l1: text(r.nameOfRank1), l2: text(r.nameOfRank2), competitors: text(r.competitors) } : null,
    emd: r.emd || r.bgNoUtrNo ? { emd: text(r.emd), bg: text(r.emdPaymentMode), utr: text(r.bgNoUtrNo) } : null,
    won: /AWARDED|WE ARE L1/.test(status) || rank === "1" || rank?.toUpperCase() === "L1" ? true : /REJECTED|CANCELLED|NOT PARTICIPATED/.test(status) ? false : null,
    docketNo: text(r.docketNo),
    contractNo: docNo(r.contractNo),
    loiPoNo: text(r.loiPoNoAndDate),
    quotationNo: docNo(r.quotationNo),
    ourValue: num(r.ourValue),
    cva: text(r.cva),
  };
}

/** Stage 0 fields from the legacy executive register, for merging into an ERP TenderRow. */
export function executiveToTenderPatch(e: ExecutiveTender): Partial<TenderRow> {
  const status = e.status?.toUpperCase() ?? "";
  return {
    approvals: e.managementDecision ? { app: null, aps: null, apm: e.managementDecision } : null,
    assignedTo: e.preparedBy,
    participation: e.participated === false ? "Not participated" : e.participated ? "Post" : null,
    participationReason: e.reason,
    result: e.diffFromL1Pct !== null || e.diffFromL2Pct !== null || /L1/.test(status) ? { ourRank: /WE ARE L1/.test(status) ? "L1" : null, l1: e.diffFromL1Pct === null ? null : `${(e.diffFromL1Pct * 100).toFixed(2)} % from L1`, l2: e.diffFromL2Pct === null ? null : `${(e.diffFromL2Pct * 100).toFixed(2)} % from L2`, competitors: null } : null,
    emd: e.emdAmount !== null || e.bgNoUtrNo ? { emd: e.emdAmount === null ? null : String(e.emdAmount), bg: e.emdMode, utr: e.bgNoUtrNo } : null,
    won: /AWARDED|WE ARE L1/.test(status) ? true : /REJECTED|CANCELLED|NOT PARTICIPATED/.test(status) ? false : null,
  };
}

/** Merges dashboard fields into ERP tenders: by ERP no. (TM…) first, then by reference no. Returns the merged rows and the match count. */
export function mergeTenders(erp: TenderRow[], exec: ExecutiveTender[], emd: EmdRecord[] = []) {
  const byTm = new Map(exec.filter((e) => e.tenderVrno).map((e) => [e.tenderVrno!, e]));
  const byRef = new Map(exec.filter((e) => refKey(e.refNo)).map((e) => [refKey(e.refNo)!, e]));
  const emdByTm = new Map(emd.filter((e) => e.tenderVrno).map((e) => [e.tenderVrno!, e]));
  let matched = 0;
  const rows = erp.map((t) => {
    const e = byTm.get(t.tenderVrno) ?? (refKey(t.tenderRefNo) ? byRef.get(refKey(t.tenderRefNo)!) : undefined);
    const m = emdByTm.get(t.tenderVrno);
    if (!e && !m) return t;
    matched++;
    const merged: TenderRow = { ...t, ...(e ? executiveToTenderPatch(e) : {}) };
    if (m && !merged.emd) merged.emd = { emd: m.emdAmount === null ? null : String(m.emdAmount), bg: m.bgNo, utr: m.chequeDdNo };
    return merged;
  });
  return { rows, matched };
}

async function getJson(path: string): Promise<unknown> {
  if (/credential|password/i.test(path)) throw new Error("The tender dashboard's Links and Password data is never read");
  const res = await fetch(`${TENDER_DASHBOARD.base}${path}`, { signal: AbortSignal.timeout(120_000), cache: "no-store" });
  if (!res.ok) throw new Error(`Tender dashboard ${path}: HTTP ${res.status}`);
  return res.json();
}

/** LAN only. */
export async function readExecutiveTenders() {
  const j = await getJson("/api/executive-tenders");
  if (!Array.isArray(j)) throw new Error("Tender dashboard /api/executive-tenders: not a list");
  return parseExecutiveTenders(j as Record<string, unknown>[]);
}

/** LAN only. */
export async function readEmdRegister() {
  const j = (await getJson("/api/emd")) as { success?: boolean; data?: unknown };
  if (!j?.success || !Array.isArray(j.data)) throw new Error("Tender dashboard /api/emd: unexpected answer");
  return parseEmd(j.data as Record<string, unknown>[]);
}
