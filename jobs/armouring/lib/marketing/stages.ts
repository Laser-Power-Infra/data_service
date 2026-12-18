// The tender's stage flow (docs/marketing/03-Developer-Guide.md §4) and the module's value lists (§3). Pure.
// The same lists are the CHECK constraints of prisma/migrations/20261214130000_marketing.

export const SOURCES = ["TenderTiger", "GeM", "IREPS", "Project", "Export", "Private"] as const;
export const PRODUCT_GROUPS = ["LT cable", "HT cable", "AB cable", "Covered conductor", "Bare conductor (ACSR/AAAC/AL59)", "HTLS", "EPC", "Other"] as const;
export const UNITS = ["m", "km", "MT", "lot"] as const;
export const PRICE_TYPES = ["Firm", "Variable (PV)"] as const;
export const EXPORT_FITS = ["High", "Medium", "Low", "Check"] as const;
export const EMD_MODES = ["DD", "BG", "Online", "Exempt-MSE", "Other"] as const;
export const RESULTS = ["L1", "L2", "L3+", "Lost", "Cancelled", "Awaiting"] as const;

export const STAGES = ["New", "Under review", "QR checked", "Bid proposed", "Bid approved", "No bid", "Dropped", "Costing", "Submitted", "Price opened", "L1", "Not L1", "Order received", "Contract", "Cancelled", "Bid validity expired"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (s: unknown): s is Stage => (STAGES as readonly unknown[]).includes(s);

/** §4: the allowed moves, nothing else. */
export const TRANSITIONS: Record<Stage, readonly Stage[]> = {
  New: ["Under review", "Dropped"],
  "Under review": ["QR checked", "Dropped"],
  "QR checked": ["Bid proposed"],
  "Bid proposed": ["Bid approved", "No bid"],
  "Bid approved": ["Costing"],
  Costing: ["Submitted"],
  Submitted: ["Price opened", "Cancelled", "Bid validity expired"],
  "Price opened": ["L1", "Not L1"],
  L1: ["Order received"],
  "Order received": ["Contract"],
  "No bid": [],
  Dropped: [],
  "Not L1": [],
  Contract: [],
  Cancelled: [],
  "Bid validity expired": [],
};
export const canMove = (from: Stage, to: Stage) => TRANSITIONS[from].includes(to);

/** Stages with nothing more to do on the tender. */
export const CLOSED_STAGES: readonly Stage[] = STAGES.filter((s) => TRANSITIONS[s].length === 0);
/** Before the bid goes in: the stages where days left still matters. */
export const PRE_BID_STAGES: readonly Stage[] = ["New", "Under review", "QR checked", "Bid proposed", "Bid approved", "Costing"];
/** Reached only by the approver's decision on a proposal (R9), never by a plain move. */
export const DECISION_STAGES: readonly Stage[] = ["Bid proposed", "Bid approved", "No bid"];

/** A Gmail message or thread id opened in Gmail (R6: only the id is stored). */
export const gmailLink = (id: string) => `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`;
