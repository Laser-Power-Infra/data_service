// The Distribution Projects pages (docs/distribution-projects/03-Developer-Guide.md section 2; MD mail 14-Dec-26):
// each is shared tables (lib/tables/defs-dist.ts) under /dist/<slug>. No SQL here: the navigation bundles this file
// into the browser. `gaps` are said on the page: what the Power BI page shows that the guide's data model (section 3)
// has no table for, and what is "to confirm" – never filled with a guess.
import type { IconName, SideItem } from "../nav.ts";

export type DistPanel = { table: string; key?: string; title: string; subtitle?: string; /** Source tables it reads: not loaded yet = "not connected". */ sources: string[] };
export type DistPage = { slug: string; label: string; icon: IconName; powerBi: string; summary: string; panels: DistPanel[]; gaps?: string[] };

const BILLS = ["dist_project", "dist_bill"];

export const DIST_PAGES: DistPage[] = [
  {
    slug: "followup", label: "Bill follow-up", icon: "inbox", powerBi: "1 Payment Followup",
    summary: "One row per open bill: owner, follow-up stage, days open and the next date. Open a bill for its allocation, notes and follow-up log.",
    panels: [{ table: "dist-bills", title: "Open bills", subtitle: "Every bill with a balance, oldest first", sources: BILLS }],
  },
  {
    slug: "received", label: "Received", icon: "trophy", powerBi: "2 Payment Received",
    summary: "Receipts day-wise, month-wise, by client and by project, with what is not yet matched to bills. Sort by Received for the biggest receipts.",
    panels: [
      { table: "dist-receipts", title: "Receipts", sources: ["dist_receipt", "dist_allocation"] },
      { table: "dist-received-by", key: "month", title: "By month", sources: ["dist_receipt"] },
      { table: "dist-received-by", key: "client", title: "By client", sources: ["dist_receipt", "dist_project"] },
      { table: "dist-received-by", key: "project", title: "By project", sources: ["dist_receipt", "dist_project"] },
    ],
  },
  {
    slug: "progress", label: "Site progress", icon: "timer", powerBi: "3 Progress Report (Qty), 4 Progress Report (Value)",
    summary: "Locations surveyed, measured (JMR) and physically closed per project, and the days material was consumed. A day that is not listed had no consumption.",
    panels: [
      { table: "dist-progress", title: "By project", subtitle: "Least closed first", sources: ["dist_project", "dist_location"] },
      { table: "dist-consumption-days", title: "Daily consumption", sources: ["dist_consumption"] },
    ],
    gaps: ["Progress by value (Power BI page 4): the guide's data model has consumption quantity only, no value."],
  },
  {
    slug: "material", label: "Material", icon: "layers", powerBi: "5 Issue Control, 7 Purchase Requirement, 13 M2M BOM Not Received",
    summary: "BOQ → ordered → issued → consumed per project and item. BOQ not ordered and issued above BOQ are never below zero; an item with no sale rate says “Rate missing” instead of −100% value-add.",
    panels: [{ table: "dist-material", title: "BOQ, ordered, issued, consumed", subtitle: "Most BOQ still to order first", sources: ["dist_boq_item", "dist_po_line", "dist_issue", "dist_consumption"] }],
    gaps: [
      "Idle store stock: the data model has no store stock table. “Issued, not consumed” is shown instead.",
      "M2M BOM not received (Power BI page 13): the data model has no BOM / drawing weight table (in the Power BI the drawing weight is 0 for all items: BOM not uploaded).",
      "Value-add % per item needs the item's cost, which the data model does not carry; the sale rate check is shown.",
    ],
  },
  {
    slug: "funds", label: "Fund allocation", icon: "card", powerBi: "6 Fund Allocation Details",
    summary: "Fund allocation by advice, running and closed.",
    panels: [{ table: "dist-funds", title: "By advice", sources: ["dist_fund_allocation"] }],
  },
  {
    slug: "contractors", label: "Contractors", icon: "users", powerBi: "8 Contractor Wise, 9 Without Materials Issued Contractor, 11 Total Paid to Contractor, 16 Contractor Bill Consumption vs ERP, 18 Contractor SRN vs RA Sale",
    summary: "Per contractor and project: bills received, paid, outstanding and fund requirement. A contractor paid beyond his bills has no fund requirement (DP-B-02). Bill quantity is set against ERP consumption item by item (DP-B-01): pay only for what ERP says was consumed. “Before paying” says when the MD must be asked; the MD's yes is his waiver of the contractor's DP-B-01 flag (Red flags), with the reason, logged. It covers that contractor on that project until his bills are back within ERP consumption; if they go above it again, the MD is asked again.",
    panels: [
      { table: "dist-contractors", title: "Contractors by project", subtitle: "Most paid above bills first. Filter Material for the without-material contractors", sources: ["dist_contractor", "dist_contractor_bill", "dist_contractor_payment"] },
      { table: "dist-contractor-items", title: "Contractor bill vs ERP consumption", subtitle: "Biggest gap first", sources: ["dist_contractor_bill", "dist_consumption"] },
    ],
    gaps: [
      "Contractor SRN vs RA sale (Power BI page 18): the data model has no SRN or RA sale table.",
      "Payment hold: whether the website may put a hold on a contractor payment, or only flag it, is open point 6 – to confirm. Payments are released in ERP, so the website holds nothing by itself: it says “Ask the MD before paying” and shows what was paid after the flag.",
      "“Before paying” needs rule DP-B-01 approved (Rules) and the rule check run; until then a gap reads “not flagged yet”.",
    ],
  },
  {
    slug: "retention", label: "Retention", icon: "calendar", powerBi: "10 RA Bill vs Retention Claim",
    summary: "Retention kept back by the client, by bill and kind (interim, final, erection-final), and whether it has been claimed and released.",
    panels: [{ table: "dist-retention", title: "Retention by bill", subtitle: "Biggest first", sources: ["dist_retention", "dist_bill"] }],
    gaps: ["“Claimable” follows the claimable-from date the source gives. The rule that makes retention claimable (per RA consumption) is to confirm."],
  },
  {
    slug: "pv", label: "Price variation", icon: "file-signature", powerBi: "12 PV",
    summary: "Price variation debit and credit notes raised, by bill.",
    panels: [{ table: "dist-pv-notes", title: "PV notes raised", sources: ["dist_note", "dist_bill"] }],
    gaps: ["PV sale base and PV calculated: the data model has no table for them.", "When a PV note is due (metal price moved, DP-C-02): the rule is to confirm."],
  },
  {
    slug: "tanks", label: "Overhead tanks", icon: "cylinder", powerBi: "14 Over Head Tank",
    summary: "Overhead tank projects (RWSS): cost, sale and profit per tank.",
    panels: [],
    gaps: ["Cost, sale and profit per tank: the guide's data model (section 3) has no table for tanks or for cost booked. Shown here once the source tables are named (open point 1)."],
  },
  {
    slug: "survey", label: "Survey and JMR", icon: "user-check", powerBi: "15 JMR Done but Survey Not Done",
    summary: "Locations where the JMR is done but the survey is not (DP-D-02), and locations with no HOD / supervisor (DP-D-03).",
    panels: [
      { table: "dist-locations", key: "jmr", title: "JMR done, survey not done", sources: ["dist_location"] },
      { table: "dist-locations", key: "nosup", title: "No HOD / supervisor", sources: ["dist_location"] },
    ],
  },
];

/** Pages with their own route and forms (app/dist/flags, app/dist/rules): listed for the sidebar only. */
const OWN_PAGES: SideItem[] = [
  { label: "Red flags", path: "/dist/flags", abs: true, icon: "message" },
  { label: "Rules", path: "/dist/rules", abs: true, icon: "book" },
];

export const distPage = (slug: string) => DIST_PAGES.find((p) => p.slug === slug) ?? null;

/** The module's sidebar: the overview, then one entry per page. */
export const DIST_SIDE: SideItem[] = [{ label: "Overview", path: "/dist", abs: true, exact: true, icon: "home" }, ...DIST_PAGES.map((p): SideItem => ({ label: p.label, path: `/dist/${p.slug}`, abs: true, icon: p.icon })), ...OWN_PAGES];
