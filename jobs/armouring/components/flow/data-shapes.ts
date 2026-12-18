// The shapes the Business Flow pages expect from lib/flow/data.ts (BASELINE owns that file). Each page annotates the
// result with these types, so if the real functions return something else, `tsc` points at the exact field.
// Assumed signatures:
//   flowHome(): Promise<FlowHomeData>
//   flowTenders(): Promise<FlowList<TenderRow>>
//   flowEnquiries(): Promise<FlowList<EnquiryRow>>
//   flowQuotations(): Promise<FlowList<QuotationLine>>
//   flowContracts(): Promise<FlowList<ContractRow>>
//   flowChain(key: string): Promise<FlowChainData | null>   (null = no document with that number)
//   flowProfit({ fy, by }): Promise<FlowProfitData>
//   flowClocks({ stage?, ball? }): Promise<FlowClocksData>
//   flowAccountability({ person?, function? }): Promise<FlowAccountabilityData>
import type { Escalation, Handoff, HeldItem, HolderSummary } from "@/lib/flow/accountability";
import type { Ball, ClockRow, ClockStatus, StageLimit } from "@/lib/flow/clocks";
import type { ProfitBy, ProfitRow, ProfitSource, ProfitStatus } from "@/lib/flow/profit";
import type { ContractLine, EnquiryRow, QuotationLine, SyncStatus, TenderRow } from "@/lib/flow/types";

// Row types BASELINE already wrote (lib/flow/clocks.ts, accountability.ts, profit.ts) are used as they are.
export type { Ball, ClockRow, ClockStatus, Escalation, Handoff, HeldItem, HolderSummary, ProfitBy, ProfitRow, ProfitSource, ProfitStatus, StageLimit };

/** Every Phase A list row says who holds it now ("Held by"); optional until the backend fills it. */
export type Held = { heldBy?: string | null };
export type FlowList<T> = { rows: (T & Held)[]; lastSynced: SyncStatus[] };

/** Stage 3 line with the SFG (live ERP) execution progress and the line's mapped mails. Optional until the source has them. */
export type ContractRow = ContractLine & {
  mcQty?: number | null;
  offeredQty?: number | null;
  inspectedQty?: number | null;
  diQty?: number | null;
  billedQty?: number | null; // falls back to invoiceQty
  mailCount?: number | null;
};

export type FlowHomeStage = {
  stage: 0 | 1 | 2 | 3;
  label: string;
  count: number;
  km: number | null;
  rupees: number | null;
  red: number;
  /** Items at this stage past their stage limit. */
  late: number;
  /** Items at this stage waiting on us (ball holder "Us"), not on the customer. */
  ballWithUs: number;
  /** What makes an item red at this stage, in words (e.g. "Enquiry with no quotation after 7 days"). */
  redWhy: string | null;
};
export type FlowHomeData = {
  stages: FlowHomeStage[];
  /** Items with a broken golden thread (e.g. a contract line with no quotation, a quotation with no enquiry). */
  unlinked: number;
  /** Items whose quantities do not match between two stages. */
  leaks: number;
  lastSynced: SyncStatus[];
};

/** One mail mapped to an order (Mail Documents mapping). */
export type FlowMail = {
  orderKey: string;
  keyType: string;
  mailDate: string | null;
  subject: string | null;
  sender: string | null;
  docType: string | null;
  link: string | null;
};

export type FlowChainData = {
  key: string;
  tender: TenderRow | null;
  enquiries: (EnquiryRow & Held)[];
  quotations: (QuotationLine & Held)[];
  contracts: (ContractRow & Held)[];
  mails: FlowMail[];
  lastSynced: SyncStatus[];
};

export type FlowProfitData = {
  rows: ProfitRow[];
  /** Minimum margin % for "Enough profit"; null until the MD gives it. */
  threshold: number | null;
  thresholdLabel?: string | null; // draft VA bands when the MD has not set a threshold
  lastSynced: SyncStatus[];
};

export type FlowClocksData = { rows: ClockRow[]; limits: StageLimit[]; lastSynced: SyncStatus[] };

export type FlowAccountabilityData = {
  people: HolderSummary[];
  functions: HolderSummary[];
  items: HeldItem[];
  /** Open items with no holder. */
  unheld: HeldItem[];
  handoffs: Handoff[];
  /** Stage owners (same rows as the Response time page); null fields = MD to give. */
  limits: StageLimit[];
  lastSynced: SyncStatus[];
};
