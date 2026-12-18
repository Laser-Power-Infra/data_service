// Business Flow – Phase A (Stage 0 Tender → 1 Enquiry → 2 Quotation → 3 Sales Contract). Shared contract between the
// source adapters (lib/flow/sources/*), the store and chain (lib/flow/*.ts) and the pages (app/flow/*, components/flow/*).
// Live source for contracts in hand and execution progress, for now (Puja, 10-Dec-26): SFG dashboard data (SFG Data
// API, ERP). Mails are mapped to orders by the backend mapping (Mail Documents – Mapping Guideline).
// Baseline: docs/Business Flow Dashboard – Baseline Configuration.md (MD, 09-Dec-26). Vercel never calls the LAN: the LAN
// sync script reads the sources and writes the app's own tables; the pages read only those tables.

/** Office-LAN apps. Links open their list pages (exact page links later); they work on the office network only. */
export const LAN_LINKS = {
  tenders: { url: "http://192.168.1.190:3126/v2/tenders", name: "Tender Executive Dashboard" },
  // Laser Power & Infra document map on the office file server (Puja, 10-Dec-26: documents stay on the office server only;
  // never copied to the cloud). `${url}chain/<key>` lists the documents of that number (contract, quotation, tender…).
  docs: { url: "http://192.168.1.242:8742/", name: "Documents on office server" },
} as const;
/** Tender pages on the office file server: kit (annexures), auto-filled formats. */
export const lanTenderKit = (ref: string) => `${LAN_LINKS.docs.url}tender/${encodeURIComponent(ref)}`;
export const lanTenderForms = (ref: string) => `${LAN_LINKS.docs.url}tender/${encodeURIComponent(ref)}/forms`;
export const lanBidPack = (ref: string) => `${LAN_LINKS.docs.url}tender/${encodeURIComponent(ref)}/pack`;
/**
 * The pages of the LASERPOWER ENQUIRY terminal (laser-tender) are this app's own since the merge of 11-Dec-26
 * (lib/tender/pages.ts): same site, any network. Nothing links to the old terminal (office LAN :4173) any more.
 * No page here, so no link: the costing attachment download (/api/costing/download) and the Contract Execution report tabs.
 */
export const deskLinks = {
  enquiries: "/enquiry/enquiries",
  enquiry: (docket: string) => `/enquiry/docket/${encodeURIComponent(docket)}`,
  enquiryEdit: (docket: string) => `/enquiry/edit/${encodeURIComponent(docket)}`,
  costing: (docket: string) => `/quotation/costing/${encodeURIComponent(docket)}`,
  enquiryMails: "/enquiry/enquiries",
  quotations: "/quotation/history",
  salesContract: "/contract/sales-contract",
  report: (tab: "erp-tenders" | "erp-quotations" | "erp-contracts") => `/contract/${tab}`,
} as const;
export const LAN_TOOLTIP = "Opens on the office network only (LAN)";

/** "Last synced" turns red when older than this (agreed 09-Dec-26: 1 hour). */
export const FLOW_STALE_MS = 60 * 60 * 1000;

/** The Phase A sources; one sync-status row each. */
export const FLOW_SOURCES = {
  erpTenders: "ERP tenders (TENDER DUMP)",
  erpQuotations: "ERP quotation lines (QTN DUMP)",
  erpContracts: "ERP contract lines (CONT DUMP + OPEN_CONTRACT)",
  tenderDashboard: "Tender Executive Dashboard",
  enquiries: "Enquiries (terminal / enquiry mails)",
  mailTrail: "Mail trail per order (Mail Documents mapping)",
} as const;
export type FlowSource = keyof typeof FLOW_SOURCES;

/** Stage 0 – Tender. ERP tender (TENDER DUMP) merged with the Tender Executive Dashboard's own fields where found. */
export type TenderRow = {
  tenderVrno: string; // ERP TM..Y-xxxxx (VRNO)
  tenderRefNo: string | null; // e.g. GEM/2026/B/xxxxxxx
  vrDate: string | null; // yyyy-mm-dd
  utility: string | null;
  customer: string | null;
  description: string | null;
  tenderType: string | null; // TENDER TYPE NAME
  dueDate: string | null;
  bidSubmitted: string | null;
  minQtnLakh: number | null;
  maxQtnLakh: number | null;
  // From the Tender Executive Dashboard (null when not connected / not found):
  aiRelevance: string | null;
  approvals: { app: string | null; aps: string | null; apm: string | null } | null;
  assignedTo: string | null;
  participation: "Pre" | "Post" | "Not participated" | null;
  participationReason: string | null;
  result: { ourRank: string | null; l1: string | null; l2: string | null; competitors: string | null } | null;
  emd: { emd: string | null; bg: string | null; utr: string | null } | null;
  won: boolean | null; // null = result not known; lost tenders are kept for win/loss review
  // Tender dashboard links and figures (baseline (1), "Tender dashboard (Stage 0)"); null when not connected:
  docketNo?: string | null; // → Stage 1 Enquiry (ENQ docket)
  contractNo?: string | null; // → Stage 3
  loiPoNo?: string | null; // → Stage 3
  ourValue?: number | null;
  diffPct?: number | null; // our value vs L1, %
  location?: string | null;
  value?: number | null;
  deadline?: string | null;
  nextAction?: string | null;
  extra?: Record<string, unknown> | null; // the other tender dashboard columns, as given
};

/** Stage 1 – Enquiry, with the terminal's fields. */
export type EnquiryRow = {
  docketNo: string; // ENQ-xxxxx-25-26
  enquiryDate: string | null;
  party: string | null;
  utility: string | null; // location / utility
  quotationNo: string | null;
  contractNo: string | null;
  lostOrScope: string | null; // "Lost" / "Still Scope"
  quotationDate: string | null;
  accountHolder: string | null; // marketing
  allocatedTo: string | null; // PRITIKANA, TASHMITA, AKASH, RITWICK, ANISH KUKREJA, ANIRUDH BANNERJEE
  status: string | null;
  emailId: string | null;
  emailSubject: string | null;
  contactNo: string | null;
  reverseAuction: boolean | null;
  cvaValue: number | null;
  type: "Tender" | "Purchase" | "Budgetary" | "Laser Tender" | null;
  item: string | null;
  tenderQty: number | null;
  priceBasis: string | null;
  alRate: number | null; // RM rate Rs/kg
  cuRate: number | null;
  tenderRefNo: string | null; // Stage 0 link when known
  // laser-tender's other list columns (12-Dec-26); optional: enquiry mails do not have them.
  cvaText?: string | null; // CVA value as typed (often several lines)
  attachment?: string | null;
  alAlloyRate?: number | null;
  semiconRate?: number | null;
  xlpeRate?: number | null;
  st2Rate?: number | null;
  steelRate?: number | null;
  fillerRate?: number | null;
  source: "terminal" | "mail"; // mail = made from an enquiry mail by the "Enquiry mails" rule
  needsHuman: boolean; // doubtful mail (looks like an old enquiry, or not a cable / conductor enquiry): waits for a person
  needsHumanWhy: string | null;
};

/** Stage 2 – Quotation line (ERP QTN DUMP). */
export type QuotationLine = {
  quotationNo: string; // LQ / LT / LG / LB …
  slno: number;
  quotationDate: string | null;
  tenderVrno: string | null;
  enquiryNo: string | null; // ERP enquiry no. (E…); the terminal docket links through quotationNo
  enquirySlno: number | null;
  accCode: string | null;
  client: string | null;
  projectName: string | null;
  itemCode: string | null;
  itemName: string | null;
  um: string | null;
  qty: number | null;
  value: number | null;
  rate: number | null;
  staffCode: string | null;
  closed: string | null;
  contractNo: string | null;
  contractQty: number | null;
};

/** Stage 3 – Sales Contract line (ERP CONT DUMP; open lines also in sales_contract_lines). */
export type ContractLine = {
  contractNo: string;
  slno: number;
  contractDate: string | null;
  customerCode: string | null;
  itemCode: string | null;
  itemName: string | null;
  partyOrderNo: string | null; // LOI / PO no.
  partyOrderDate: string | null;
  quotationNo: string | null;
  quotationSlno: number | null;
  tenderVrno: string | null;
  um: string | null;
  rate: number | null;
  contractQty: number | null;
  cancelledQty: number | null;
  invoiceQty: number | null;
  mfgClearanceQty: number | null;
  balance: number | null;
  value: number | null;
};

/** One sync of one source. */
export type SyncStatus = { source: FlowSource; finishedAt: string | null; rows: number; problem: string | null };
