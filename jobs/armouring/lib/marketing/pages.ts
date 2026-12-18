// The Marketing module's pages (MD mail 14-Dec-26, docs/marketing/03-Developer-Guide.md §2): label, summary and the
// shared tables each shows. No SQL here: the navigation bundles this file into the browser.
import type { IconName, SideItem } from "../nav.ts";

export type MarketingPanel = {
  /** A table of lib/tables/defs-marketing.ts. */
  table: string;
  note?: string;
  /** A row opens this register's form (lib/marketing/registers.ts). */
  edit?: string;
  /** "Add" opens this register's empty form; `preset` fills fields. */
  add?: { register: string; label: string; preset?: Record<string, string> };
  /** A row opens `${rowPath}/<id>` instead of a form. */
  rowPath?: string;
  /** Columns holding a link (a mail in Gmail). */
  links?: string[];
};
export type MarketingPage = { slug: string; label: string; icon: IconName; summary: string; /** The database table the page cannot do without. */ needs: string; migration: string; /** Pages elsewhere that hold part of the subject (a page is listed once). */ see?: { label: string; href: string }[]; panels: MarketingPanel[] };

const M1 = "20261214130000_marketing";
const M2 = "20261214170000_marketing_qr";
const M3 = "20261214200000_marketing_bg_emd";

export const MARKETING_PAGES: MarketingPage[] = [
  { slug: "tenders", label: "Tenders", icon: "file-text", needs: "mkt_tender", migration: M1,
    summary: "Every tender, domestic and export, with days left (red and amber by the rules), stage and QR fit. A row opens the tender.",
    panels: [{ table: "mkt-tenders", rowPath: "/marketing/tenders", add: { register: "tender", label: "Add tender" } }] },
  { slug: "certificates", label: "Certificates", icon: "trophy", needs: "mkt_cert_verification", migration: M1,
    summary: "Performance certificates on record with their source and verification, and the collection drive. Only a certificate verified with the customer can go with a bid.",
    panels: [
      { table: "mkt-certificates", edit: "cert", links: ["mail"], note: "A row opens its source and verification. The certificates themselves come from the tender executive database." },
      { table: "mkt-cert-requests", edit: "cert-request", links: ["mail"], add: { register: "cert-request", label: "Add request" },
        note: "One line per past supply (customer, PO, product) without a certificate. Nothing is sent from here: write the mail yourself and note its Gmail id on the line." },
    ] },
  { slug: "export", label: "Export", icon: "layers", needs: "mkt_tender", migration: M1,
    summary: "Live overseas tenders with days left and fit, and the repeat buyers to watch and register with.",
    panels: [
      { table: "mkt-export", rowPath: "/marketing/tenders", add: { register: "tender", label: "Add export tender", preset: { source: "Export" } } },
      { table: "mkt-export-buyers", edit: "export-buyer", add: { register: "export-buyer", label: "Add buyer" } },
    ] },
  { slug: "actions", label: "Action tracker", icon: "user-check", needs: "mkt_action", migration: M1,
    summary: "Management Action Tracker: area, action, owner, next action, due date and status. Kept here in place of the Google Sheet.",
    panels: [{ table: "mkt-actions", edit: "action", add: { register: "action", label: "Add action" } }] },
  // Phase 2
  { slug: "qr", label: "QR check", icon: "user-check", needs: "mkt_qr_line", migration: M2,
    summary: "QR workbench: every tender's qualification lines against what Laser has (Met, Partly, Not met), and the QR reports issued. Lines are added and checked on the tender's own page.",
    panels: [{ table: "mkt-qr-lines", edit: "qr-line" }, { table: "mkt-qr-reports" }] },
  { slug: "credentials", label: "Credentials", icon: "book", needs: "mkt_financial_year", migration: M2,
    summary: "Credentials Master: turnover and net worth by year, and company certificates. Past supplies, type tests and performance history stay on their own pages, read from ERP and the ledgers.",
    see: [{ label: "Supply history", href: "/masters/supply-history" }, { label: "Type test", href: "/masters/type-test" }, { label: "Performance history", href: "/masters/performance" }],
    panels: [
      { table: "mkt-financial-years", edit: "financial-year", add: { register: "financial-year", label: "Add year" } },
      { table: "mkt-company-certs", edit: "company-certificate", add: { register: "company-certificate", label: "Add certificate" } },
    ] },
  { slug: "trial", label: "QR trial", icon: "timer", needs: "mkt_qr_trial", migration: M2,
    summary: "The trial of the new QR route: one entry per tender (time taken, gaps found, report accepted, client query). After the set number of entries the log is locked for the MD's decision.",
    panels: [{ table: "mkt-qr-trial", edit: "trial", add: { register: "trial", label: "Add entry" }, note: "An entry is best added from the tender's page, which fills in the tender." }] },
  { slug: "followup", label: "Follow-up", icon: "timer", needs: "mkt_viability", migration: M2,
    summary: "After submission: price bids not opened, L1 tenders waiting for the order, and bids waiting for the viability review. A row opens the tender.",
    panels: [
      { table: "mkt-price-unopened", rowPath: "/marketing/tenders" },
      { table: "mkt-l1-pending", rowPath: "/marketing/tenders" },
      { table: "mkt-viability-pending", rowPath: "/marketing/tenders" },
    ] },
  // Phase 3
  { slug: "bg-emd", label: "BG and EMD", icon: "layers", needs: "mkt_bg", migration: M3,
    summary: "Bank guarantees and EMDs: what is still locked, BGs due for a refund application, and what has come back. Filter by owner, year or status on the columns.",
    panels: [
      { table: "mkt-bg", edit: "bg", add: { register: "bg", label: "Add BG" } },
      { table: "mkt-emd", edit: "emd", add: { register: "emd", label: "Add EMD" } },
    ] },
  { slug: "registrations", label: "Registrations", icon: "book", needs: "mkt_registration", migration: M3,
    summary: "Vendor registrations, enlistments and empanelments with their validity. Renewal shows as due the set number of days before expiry.",
    panels: [{ table: "mkt-registrations", edit: "registration", add: { register: "registration", label: "Add registration" } }] },
];

export const marketingPage = (slug: string) => MARKETING_PAGES.find((p) => p.slug === slug) ?? null;

/** The Marketing sidebar: home, the list pages, the rules. */
export const marketingSide = (): SideItem[] => [
  { label: "Marketing home", path: "/marketing", icon: "home", abs: true, exact: true },
  ...MARKETING_PAGES.map((p): SideItem => ({ label: p.label, path: `/marketing/${p.slug}`, icon: p.icon, abs: true })),
  { label: "Marketing rules", path: "/marketing/rules", icon: "book", abs: true },
];
