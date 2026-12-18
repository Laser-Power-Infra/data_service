// The enquiry → quotation pages merged from laser-tender (its lib/pages.ts: labels, groups, hover summaries), 11-Dec-26.
// Each page is one shared table (lib/tables/defs-tender.ts) at /enquiry/<slug> or /quotation/<slug>. No SQL here: the
// navigation bundles this file into the browser.
import type { IconName, SideItem } from "../nav.ts";
import { rolesWith } from "../access/roles.ts";

/** Asset pages: the asset role and the roles that may view everything (laser-tender: its ASSET role and admins). */
const ASSET = [...new Set([...rolesWith("view.asset"), ...rolesWith("view.all")])];

/** Each stage is a route: /enquiry, /quotation, /contract, /logistics, /asset. */
export type TenderStage = "enquiry" | "quotation" | "masters" | "contract" | "logistics" | "asset";
export const TENDER_STAGES: readonly TenderStage[] = ["enquiry", "quotation", "masters", "contract", "logistics", "asset"];
export type TenderPage = { slug: string; table: string; label: string; group: string; stage: TenderStage; icon: IconName; summary: string; /** Roles that may open it (lib/access/roles.ts); absent = any signed-in user. */ roles?: readonly string[] };

export const TENDER_PAGES: TenderPage[] = [
  { slug: "enquiries", table: "tq-enquiries", label: "Enquiries", group: "Enquiry", stage: "enquiry", icon: "home",
    summary: "Control view of all enquiries: party, docket, quotation and contract numbers, allocation, status and raw material rates." },
  // the list of app-made enquiries; the form is the "New enquiry" dialog (app/enquiry/_desk.tsx); edit at /enquiry/edit/<docket>
  { slug: "new", table: "tq-enquiries-new", label: "Created in app", group: "Enquiry", stage: "enquiry", icon: "file-text",
    summary: "Enquiries created in the dashboard (the app issues the docket ENQ-n-yy-yy-A); add one with New enquiry." },
  { slug: "mails", table: "tq-enquiry-mails", label: "Enquiry mails", group: "Enquiry", stage: "enquiry", icon: "mail",
    summary: "Enquiry mails as they arrive: which became a new enquiry, which belong to an existing one, and which need a person to decide." },
  { slug: "items", table: "tq-items", label: "Item wise breakup", group: "Enquiry", stage: "enquiry", icon: "layers",
    summary: "Item-wise view of enquiries, quotations and contracts: how an ERP item has been quoted and ordered across parties." },
  { slug: "item-check", table: "tq-item-compare", label: "Item check (app vs Smartsheet)", group: "Enquiry", stage: "enquiry", icon: "layers",
    summary: "Parallel run: the item the app proposed against the item Smartsheet proposed for the same line; differences highlighted." },
  { slug: "attachments", table: "tq-docket-attachments", label: "Docket attachments", group: "Enquiry", stage: "enquiry", icon: "file-text",
    summary: "Every file and link attached to a docket in Smartsheet (row and comment attachments of Sales Enquiry and the item lists), annexed here daily; a click opens the file." },
  { slug: "item-docs", table: "tq-item-docs", label: "GTP, CSD and drum drawing", group: "Enquiry", stage: "enquiry", icon: "file-text",
    summary: "Per item line: whether a GTP, CSD or drum drawing is required (line, else docket), the AI document made on a click, and the GTP Sunilji provided before for the same item." },
  { slug: "pv-terms", table: "tq-pv-terms", label: "Offer basis and PV terms", group: "Enquiry", stage: "enquiry", icon: "file-text",
    summary: "Each item line: firm or variable offer, PV formula, base date and where it came from, PV terms, index rule and ceiling. A variable line with no base date is checked twice in the mail; the client is mailed only when both checks find nothing." },
  { slug: "no-erp-code", table: "tq-no-erp-code", label: "No ERP code", group: "Enquiry", stage: "enquiry", icon: "help",
    summary: "Items in enquiries that have no ERP code yet, with the proposal status and spec source." },

  { slug: "standard-csd", table: "standard-csd", label: "Standard CSD", group: "Standard documents", stage: "enquiry", icon: "layers",
    summary: "Laser's standard cross-sectional drawing of each ERP item, checked against the item's code and name: what does not match, and what to correct in its title block." },
  { slug: "type-test-reports", table: "type-test-reports", label: "Type test reports", group: "Standard documents", stage: "enquiry", icon: "file-text",
    summary: "Every type test report with the tests it covers and how long it is valid: 5 years from issue, and up to 30-09-2022 by CEA's Covid letter for one that ran out from 23-03-2020." },

  { slug: "history", table: "tq-quotations", label: "Quotation history", group: "Follow-up and triggers", stage: "quotation", icon: "file-signature",
    summary: "All past quotations with date, party, item and status." },
  { slug: "auto-quotation", table: "tq-auto-quotation", label: "Auto quotation", group: "Quotation tools", stage: "masters", icon: "file-text",
    summary: "Item-wise costing from the Claude costing sheet, set against the specification master: raw material cost, ex-works, freight and price for each item." },
  { slug: "cost-sheet", table: "tq-cost-sheet", label: "Cost calculation sheet", group: "Quotation tools", stage: "masters", icon: "file-text",
    summary: "Step-by-step cost build-up for a docket." },
  { slug: "review", table: "tq-quotation-review", label: "Quotation export and review", group: "Quotation tools", stage: "masters", icon: "message",
    summary: "Quotations ready to export, with review status and reviewer remarks." },
  { slug: "pv-realisation", table: "tq-pv-realisation", label: "PV realisation today", group: "Follow-up and triggers", stage: "quotation", icon: "trophy",
    summary: "Variable offers: base price at the base-date rates plus today's PV (IEEMA formula, ceiling applied) against the same item costed at today's rates." },
  { slug: "price-move", table: "tq-price-move", label: "Price-move trigger", group: "Follow-up and triggers", stage: "quotation", icon: "timer",
    summary: "Firm quotations watched against the aluminium price: a 2% rise withdraws and re-quotes, a 2% fall offers 20% of it." },
  { slug: "rates", table: "tq-rates", label: "RM rate master", group: "Masters", stage: "masters", icon: "trophy",
    summary: "Today's raw material rates and how they have moved, from the Circulars sheet." },

  { slug: "bom-master", table: "tq-bom-master", label: "BOM master", group: "Masters", stage: "masters", icon: "book",
    summary: "Approved factory bill of materials for each cable item, used to check consumption in costings." },
  { slug: "dd-master", table: "tq-dd-master", label: "DD master", group: "Masters", stage: "masters", icon: "cylinder",
    summary: "Drum standards: drum types, requirement and stock, from the Drum Indent sheet." },
  { slug: "drums-per-truck", table: "tq-drums-per-truck", label: "Drums per truck", group: "Masters", stage: "masters", icon: "cylinder",
    summary: "How many drums of each type and size go on each kind of truck, from past freight orders in the Claude costing sheet." },
  { slug: "item-master", table: "tq-item-master", label: "Item master", group: "Masters", stage: "masters", icon: "book",
    summary: "Every ERP item with its code, name, category levels and unit, from the Laser Item Master sheet." },
  { slug: "spec-master", table: "tq-spec-master", label: "Specification master", group: "Masters", stage: "masters", icon: "book",
    summary: "Specifications already evaluated, by utility and item: construction, voltage grade and the ERP item proposed." },

  { slug: "type-test", table: "tq-type-test", label: "Type test", group: "Attachments and Approvals", stage: "masters", icon: "file-text",
    summary: "Available type test reports by product and voltage grade, for sending with offers." },
  { slug: "standard-csd", table: "standard-csd", label: "Standard CSD", group: "Attachments and Approvals", stage: "masters", icon: "layers",
    summary: "Laser's standard cross-sectional drawing of each ERP item, checked against the item's code and name: what does not match, and what to correct in its title block." },
  { slug: "type-test-reports", table: "type-test-reports", label: "Type test reports", group: "Attachments and Approvals", stage: "masters", icon: "file-text",
    summary: "Every type test report with the tests it covers and how long it is valid: 5 years from issue, and up to 30-09-2022 by CEA's Covid letter for one that ran out from 23-03-2020." },
  { slug: "approved-gtp", table: "tq-approved-gtp", label: "Pre-approved GTP", group: "Attachments and Approvals", stage: "masters", icon: "file-text",
    summary: "GTPs already approved by utilities, available to attach to offers." },
  { slug: "costing-sheets", table: "tq-costing-sheets", label: "Costing sheets", group: "Attachments and Approvals", stage: "masters", icon: "file-text",
    summary: "Claude's and Touhid's costing sheet for each docket, side by side." },
  { slug: "mail-documents", table: "tq-mail-documents", label: "Mail documents", group: "Attachments and Approvals", stage: "masters", icon: "mail",
    summary: "GTPs, QAPs, drawings and tender papers received by mail and saved on Drive, with the source mail." },

  { slug: "supply-history", table: "tq-supply-history", label: "Supply history", group: "Supply and Performance", stage: "masters", icon: "inbox",
    summary: "Past supplies by party and product (quantities and dates; never prices) for requirements that ask for supply records." },
  { slug: "performance", table: "tq-performance", label: "Performance history", group: "Supply and Performance", stage: "masters", icon: "trophy",
    summary: "Performance certificates on record, by party and utility, with the supplies they cover." },
  { slug: "sales-contract", table: "tq-sales-contract", label: "Sales contract", group: "Contract Execution", stage: "contract", icon: "file-signature",
    summary: "Contracts and orders received, with their quantities, pending offers / DIs and dispatch balance." },
  { slug: "pv", table: "tq-pv", label: "PV", group: "Contract Execution", stage: "contract", icon: "trophy",
    summary: "Price variation for every docket with a PV clause: terms, base date, indices, calculated against the sheet." },
  { slug: "erp-tenders", table: "tq-erp-tenders", label: "ERP tenders", group: "Reports", stage: "contract", icon: "file-text",
    summary: "Tenders as recorded in ERP, newest first. Read from a copy of the Tender Dump sheet." },
  { slug: "erp-quotations", table: "tq-erp-quotations", label: "ERP quotation lines", group: "Reports", stage: "contract", icon: "file-text",
    summary: "Quotation lines as recorded in ERP, newest first. Read from a copy of the Tender Dump sheet." },
  { slug: "erp-contracts", table: "tq-erp-contracts", label: "ERP contract lines", group: "Reports", stage: "contract", icon: "file-text",
    summary: "Contract lines as recorded in ERP, newest first. Read from a copy of the Tender Dump sheet." },

  { slug: "ready", table: "tq-log-ready", label: "Ready to ship", group: "Logistics", stage: "logistics", icon: "inbox",
    summary: "DIs made but not yet invoiced: who books the truck, the requisition and FO for each, and gaps where Laser must book but no requisition or FO exists." },
  { slug: "planning", table: "tq-log-planning", label: "Planning", group: "Logistics", stage: "logistics", icon: "calendar",
    summary: "Truck requisitions to plan today: pending, no freight order yet, needed by tomorrow or earlier. From the truck requirement sheet." },
  { slug: "auction", table: "tq-log-auction", label: "Freight auction", group: "Logistics", stage: "logistics", icon: "timer",
    summary: "Truck loads auctioned to transporters: start the auction, see the bids live, allot, and keep the FO and truck numbers. Loads come from the truck requirement sheet (Laser manufacturing sale)." },
  { slug: "preplan", table: "tq-log-preplan", label: "Pre-planning", group: "Logistics", stage: "logistics", icon: "layers",
    summary: "Inspected stock with no DI yet: trucks to plan ahead before the DI arrives. Tentative. From the ERP copy." },
  { slug: "deadlines", table: "tq-log-deadlines", label: "Booking deadlines", group: "Logistics", stage: "logistics", icon: "timer",
    summary: "Open FOR contracts due from today: the date the truck is needed and the working day to book it by." },
  { slug: "overdue", table: "tq-log-overdue", label: "Schedule overdue", group: "Logistics", stage: "logistics", icon: "help",
    summary: "Open FOR contracts already past their schedule, by customer and age, with the last invoice and DI: to verify, not yet treated as backlog." },
  { slug: "gaps", table: "tq-log-gaps", label: "Gap list (7 days)", group: "Logistics", stage: "logistics", icon: "message",
    summary: "The Ready to ship gaps as saved each day for the last week, for the weekly review. Nothing is sent to anyone." },

  ...([
    ["cars", "tq-cars", "Full car list", "Every car: users, insurance, road tax, PUC, documents (Car Maintenance sheet)."],
    ["new-service", "tq-car-new-service", "New service record", "Service record of the Car Maintenance sheet."],
    ["old-service", "tq-car-old-service", "Old service record", "Old service jobs, with the 2021-22 jobs of Sheet4."],
    ["service-cost", "tq-car-service-cost", "Service cost by year", "Service cost per car and year."],
    ["car-problem", "tq-car-problem", "Car problem", "Problems noted per car."],
    ["service-frequency", "tq-car-frequency", "Service frequency", "The old car register: last service, km, frequency."],
    ["allotment", "tq-car-allotment", "Car allotment", "Who uses each car, by department."],
    ["service-vendor", "tq-car-vendor", "Service vendor", "Service vendors per car."],
  ] as const).map(([slug, table, label, summary]): TenderPage => ({ slug, table, label, group: "Car maintenance", stage: "asset", icon: "wrench", summary, roles: ASSET })),
];

export const tenderPage = (stage: TenderStage, slug: string) => TENDER_PAGES.find((p) => p.stage === stage && p.slug === slug) ?? null;

/** The sidebar of one stage's desk: its pages, grouped as in laser-tender. */
export function tenderSide(stage: TenderStage, role?: string | null): SideItem[] {
  const all = TENDER_PAGES.filter((p) => p.stage === stage && (role === undefined || !p.roles || (!!role && p.roles.includes(role))));
  // The enquiry desk is one page, Enquiries; a docket's items, documents, PV terms and mails are in its row's dropdown (user, 15-Dec-26).
  const pages = stage === "enquiry" ? all.slice(0, 1) : all;
  // Masters desk: the master data first (user, 15-Dec-26: the Quotation desk keeps only follow-up and price triggers).
  const groups = [...new Set(pages.map((p) => p.group))].sort((a, b) => Number(b === "Masters") - Number(a === "Masters"));
  const item = (p: TenderPage): SideItem => ({ label: p.label, path: `/${stage}/${p.slug}`, icon: p.icon, abs: true });
  // The stage's own group is listed flat; every other group is one entry (opening its first page) with its pages under it.
  return groups.flatMap((g, i) => {
    const inGroup = pages.filter((p) => p.group === g).map(item);
    return i === 0 ? inGroup : [{ ...inGroup[0], label: g, children: inGroup }];
  });
}
