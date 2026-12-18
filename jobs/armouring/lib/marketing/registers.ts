// The Marketing module's registers (docs/marketing/03-Developer-Guide.md §3): what a person may type into each table.
// One description per register drives the one entry form (app/marketing/edit) and the one save (lib/marketing/write.ts
// saveRecord). Table and column names reach SQL only from here. Pure.
import { MATCH_STATUSES, QR_CATEGORIES, QR_TYPES } from "./qr.ts";
import { EMD_MODES, EXPORT_FITS, PRICE_TYPES, PRODUCT_GROUPS, RESULTS, SOURCES, UNITS } from "./stages.ts";

export type FieldType = "text" | "long" | "number" | "int" | "date" | "bool" | "select" | "json";
export type FieldDef = { name: string; label: string; type: FieldType; options?: readonly string[]; required?: boolean; group?: string; /** Written by the sync only; not on the form. */ syncOnly?: boolean };
export type Values = Record<string, unknown>;
export type Register = {
  key: string;
  table: string;
  title: string;
  /** The page shown after a save. */
  back: string;
  fields: FieldDef[];
  /** Primary key column (default "id", a serial). */
  pk?: string;
  /** The key is given (another table's id): the first save creates the row. */
  upsert?: boolean;
  /** A tender's own lines (field tender_id): after a save, back to that tender. */
  parent?: boolean;
  /** No "new" form: rows come from elsewhere (a sync, a bulk action). */
  noCreate?: boolean;
  /** Columns the system sets from the typed values; may throw to refuse the save. */
  derive?: (next: Values, old: Values | null, actor: string, today: string) => Values;
};

const t = (name: string, label: string, o: Partial<FieldDef> = {}): FieldDef => ({ name, label, type: "text", ...o });
const sel = (name: string, label: string, options: readonly string[], o: Partial<FieldDef> = {}): FieldDef => ({ name, label, type: "select", options, ...o });

export const CERT_STATUSES = ["Received", "Verification sent", "Verified", "Rejected"] as const;
export const REQUEST_STATUSES = ["To request", "Requested", "Reminder sent", "Received", "Refused", "Not reachable"] as const;
export const ACTION_AREAS = ["BG", "EMD", "Tender review", "Registration", "Tender search", "Post participation", "Costing", "Private enquiry", "AI development"] as const;
export const ACTION_STATUSES = ["Pending", "In progress", "Completed", "On hold"] as const;

/** The tender a line belongs to: filled by the tender page that opens the form. */
const TENDER_ID: FieldDef = { name: "tender_id", label: "Tender (internal id, from the tender page)", type: "int", required: true };
const MONEY ="Dates and money";
const SUB = "Submission";
const RES = "Result";

export const REGISTERS: Record<string, Register> = {
  // §3.1, §3.10. Stage moves only through the stage flow, fit only through the QR check: neither is on the form.
  tender: {
    key: "tender",
    table: "mkt_tender",
    title: "Tender",
    back: "/marketing/tenders",
    fields: [
      sel("source", "Source", SOURCES, { required: true }),
      t("source_id", "ID in the source", { syncOnly: true }),
      t("nit_no", "Tender / NIT no. with date"),
      t("client_name", "Client"),
      t("client_id", "ERP customer code"),
      t("company", "Tender for (company)"),
      t("tender_type", "Type of tender"),
      t("work_description", "Name of work / item description", { type: "long" }),
      sel("product_group", "Product group", PRODUCT_GROUPS),
      t("quantity", "Quantity", { type: "number" }),
      sel("unit", "Unit", UNITS),
      t("country", "Country"),
      t("funding", "Funding (export)"),
      sel("export_fit", "Fit (export)", EXPORT_FITS),
      t("owner", "Owner"),
      t("document_link", "Tender document link"),
      t("last_submission_date", "Last date of submission", { type: "date", group: MONEY }),
      t("opening_date", "Tender opening date", { type: "date", group: MONEY }),
      t("tender_fee", "Tender fee", { type: "number", group: MONEY }),
      t("emd_amount", "EMD amount", { type: "number", group: MONEY }),
      t("estimated_cost", "Estimated cost", { type: "number", group: MONEY }),
      t("currency", "Currency", { group: MONEY }),
      t("bid_validity_days", "Bid validity (days)", { type: "int", group: MONEY }),
      t("contract_period_days", "Contract period (days)", { type: "int", group: MONEY }),
      sel("price_type", "Price type", PRICE_TYPES, { group: MONEY }),
      t("costing_attached", "Costing attached", { type: "bool", group: MONEY }),
      t("extraction", "Extraction", { type: "json", syncOnly: true }),
      t("submitted_on", "Submitted on", { type: "date", group: SUB }),
      sel("emd_mode", "EMD mode", EMD_MODES, { group: SUB }),
      t("emd_ref", "EMD reference", { group: SUB }),
      t("submission_mail_id", "Submission mail (Gmail id)", { group: SUB }),
      sel("result", "Result", RESULTS, { group: RES }),
      t("result_date", "Result date", { type: "date", group: RES }),
      t("our_price", "Our price", { type: "number", group: RES }),
      t("l1_price", "L1 price", { type: "number", group: RES }),
    ],
    // country, currency and result are NOT NULL with a default: an emptied box means the default.
    derive: (next) => ({
      ...("country" in next && next.country === null ? { country: "India" } : {}),
      ...("currency" in next && next.currency === null ? { currency: "INR" } : {}),
      ...("result" in next && next.result === null ? { result: "Awaiting" } : {}),
    }),
  },
  // §3.5, R7: the certificate itself comes from the tender executive database (performance_certificates); only its
  // source and verification are entered here. Verified = the signed-in person, today, with the method.
  cert: {
    key: "cert",
    table: "mkt_cert_verification",
    title: "Certificate verification",
    back: "/marketing/certificates",
    pk: "certificate_id",
    upsert: true,
    noCreate: true,
    fields: [
      t("issuer_name", "Issued by (name)"),
      t("issuer_designation", "Issuer's designation"),
      sel("received_via", "Received via", ["Email", "Courier", "Hand", "Portal"]),
      t("source_mail_id", "Mail it came with (Gmail id)"),
      sel("verification_status", "Verification status", CERT_STATUSES, { required: true }),
      t("verification_method", "How it was verified with the customer"),
    ],
    derive: (next, old, actor, today) => {
      if (next.verification_status !== "Verified") return { verified_by: null, verified_on: null };
      if (!next.verification_method) throw new Error("Verified needs how it was verified with the customer");
      return old?.verification_status === "Verified" ? {} : { verified_by: actor, verified_on: today };
    },
  },
  // §3.6
  "cert-request": {
    key: "cert-request",
    table: "mkt_cert_request",
    title: "Certificate request",
    back: "/marketing/certificates",
    fields: [
      t("party_name", "Customer", { required: true }),
      t("party_ref_no", "PO / party ref no."),
      t("item_schedule", "Product (item schedule)"),
      t("customer_contact", "Customer contact"),
      sel("status", "Status", REQUEST_STATUSES, { required: true }),
      t("requested_on", "Requested on", { type: "date" }),
      t("request_mail_id", "Request mail (Gmail id)"),
      t("reminder_count", "Reminders sent", { type: "int" }),
      t("last_reminder_on", "Last reminder on", { type: "date" }),
      t("owner", "Owner"),
    ],
    derive: (next) => ({
      ...("party_ref_no" in next && next.party_ref_no === null ? { party_ref_no: "" } : {}),
      ...("item_schedule" in next && next.item_schedule === null ? { item_schedule: "" } : {}),
      ...("reminder_count" in next && next.reminder_count === null ? { reminder_count: 0 } : {}),
    }),
  },
  // §3.14
  "export-buyer": {
    key: "export-buyer",
    table: "mkt_export_buyer",
    title: "Repeat buyer",
    back: "/marketing/export",
    fields: [
      t("country", "Country", { required: true }),
      t("utility", "Utility", { required: true }),
      t("last_purchase", "Last purchase"),
      t("last_tender_status", "Last tender status"),
      t("register_status", "Registration status"),
      t("link", "Link"),
      t("note", "Note", { type: "long" }),
    ],
  },
  // §3.15
  action: {
    key: "action",
    table: "mkt_action",
    title: "Action",
    back: "/marketing/actions",
    fields: [
      sel("area", "Area", ACTION_AREAS, { required: true }),
      t("action", "Action", { type: "long", required: true }),
      t("owner", "Owner"),
      t("amount_or_count", "Amount or count"),
      t("age_trigger", "Age trigger"),
      t("next_action", "Next action"),
      t("due_date", "Due date", { type: "date" }),
      sel("status", "Status", ACTION_STATUSES, { required: true }),
      t("management_note", "Management note", { type: "long" }),
    ],
  },
  // §3.3. The automatic check (lib/marketing/qr.ts) sets the status of the categories it has a formula for; the others
  // (capacity, ISO/BIS, other) are set here by hand.
  "qr-line": {
    key: "qr-line",
    table: "mkt_qr_line",
    title: "QR line",
    back: "/marketing/qr",
    parent: true,
    fields: [
      TENDER_ID,
      sel("qr_type", "QR type", QR_TYPES, { required: true }),
      sel("category", "Category", QR_CATEGORIES, { required: true }),
      sel("product_group", "Product group", PRODUCT_GROUPS),
      t("item_match", "Counts: item schedule / item name containing"),
      t("requirement_text", "Requirement (exact wording from the tender)", { type: "long", required: true }),
      t("min_value", "Minimum value", { type: "number" }),
      t("value_unit", "Unit of the value"),
      t("period_years", "Look-back (years)", { type: "int" }),
      t("proof_required", "Proof required"),
      t("certificate_required", "Performance certificate demanded", { type: "bool" }),
      t("mandatory", "Mandatory line", { type: "bool" }),
      sel("match_status", "Status (set by hand where there is no automatic check)", MATCH_STATUSES),
      t("gap_note", "Gap note", { type: "long" }),
    ],
    derive: (next) => ("match_status" in next && next.match_status === null ? { match_status: "Unchecked" } : {}),
  },
  // §3.4
  "financial-year": {
    key: "financial-year",
    table: "mkt_financial_year",
    title: "Financial year",
    back: "/marketing/credentials",
    fields: [t("fy", "Financial year (2025-26)", { required: true }), t("turnover", "Turnover", { type: "number" }), t("net_worth", "Net worth", { type: "number" }), t("audited", "Audited", { type: "bool" }), t("file", "File link")],
  },
  "company-certificate": {
    key: "company-certificate",
    table: "mkt_company_certificate",
    title: "Company certificate",
    back: "/marketing/credentials",
    fields: [t("name", "Certificate (ISO, BIS licence …)", { required: true }), t("cert_no", "Number"), t("products", "Products covered"), t("valid_from", "Valid from", { type: "date" }), t("valid_until", "Valid until", { type: "date" }), t("file", "File link")],
  },
  // §3.7. The entry's number is given by the system; after qr_trial_size entries the log is locked (write.ts saveRegister).
  trial: {
    key: "trial",
    table: "mkt_qr_trial",
    title: "QR trial entry",
    back: "/marketing/trial",
    fields: [
      TENDER_ID,
      t("trial_no", "Trial no.", { type: "int", syncOnly: true }),
      t("time_taken_hours", "Time taken (hours)", { type: "number" }),
      t("gaps_found", "Gaps found", { type: "long" }),
      t("report_accepted_by_team", "Report accepted by the team", { type: "bool" }),
      t("client_query_on_qr", "Client raised a query on QR", { type: "bool" }),
      t("remarks", "Remarks", { type: "long" }),
      t("reviewed_by", "Reviewed by"),
    ],
  },
  // §3.11: who and when are the signed-in person and today.
  viability: {
    key: "viability",
    table: "mkt_viability",
    title: "Viability review",
    back: "/marketing/followup",
    parent: true,
    fields: [TENDER_ID, sel("price_type", "Price type", PRICE_TYPES, { required: true }), sel("viable", "Viable or not", ["Viable", "Not viable"], { required: true }), t("reason", "Reason", { type: "long", required: true })],
    derive: (_next, _old, actor, today) => ({ reviewed_by: actor, reviewed_on: today }),
  },
  // §3.12. The tender is optional: older BGs and EMDs belong to tenders that are not in the list.
  bg: {
    key: "bg",
    table: "mkt_bg",
    title: "Bank guarantee",
    back: "/marketing/bg-emd",
    fields: [
      t("bg_no", "BG no.", { required: true }),
      t("bank", "Bank"),
      t("amount", "Amount", { type: "number" }),
      t("beneficiary", "Beneficiary"),
      sel("purpose", "Purpose", ["Project", "Manufacturing", "Bid"]),
      { ...TENDER_ID, label: "Tender (internal id, if in the list)", required: false },
      t("contract_ref", "Contract ref"),
      t("issue_date", "Issue date", { type: "date" }),
      t("expiry_date", "Expiry date", { type: "date" }),
      t("hard_copy_received", "Hard copy received back", { type: "bool" }),
      t("refund_applied_on", "Refund applied on", { type: "date" }),
      t("released_on", "Released on", { type: "date" }),
      t("owner", "Owner"),
      t("status", "Status"),
    ],
  },
  emd: {
    key: "emd",
    table: "mkt_emd",
    title: "EMD",
    back: "/marketing/bg-emd",
    fields: [
      { ...TENDER_ID, label: "Tender (internal id, if in the list)", required: false },
      t("beneficiary", "Paid to (client)"),
      sel("mode", "Mode", EMD_MODES),
      t("amount", "Amount", { type: "number" }),
      t("paid_on", "Paid on", { type: "date" }),
      t("refund_due_on", "Refund due on", { type: "date" }),
      t("refunded_on", "Refunded on", { type: "date" }),
      t("written_off_in_erp", "Written off in ERP", { type: "bool" }),
      t("recovery_status", "Recovery status"),
      t("owner", "Owner"),
    ],
  },
  // §3.13
  registration: {
    key: "registration",
    table: "mkt_registration",
    title: "Registration",
    back: "/marketing/registrations",
    fields: [
      t("utility_name", "Utility", { required: true }),
      sel("registration_type", "Type", ["Vendor", "Enlistment", "Empanelment", "Renewal"]),
      t("products", "Products"),
      t("reg_no", "Registration no."),
      t("valid_from", "Valid from", { type: "date" }),
      t("valid_until", "Valid until", { type: "date" }),
      t("renewal_owner", "Renewal owner"),
      t("file", "File link"),
    ],
  },
  // §3.9: one per tender. shortcut: the standard drum and inspection costs are typed, the pack names no source for
  // them; read them from the costing module once the MD says which figure is the standard.
  costing: {
    key: "costing",
    table: "mkt_costing_check",
    title: "Costing check",
    back: "/marketing/tenders",
    parent: true,
    fields: [
      TENDER_ID,
      t("drum_cost_quoted", "Drum cost quoted", { type: "number" }),
      t("drum_cost_standard", "Drum cost standard", { type: "number" }),
      t("inspection_cost_quoted", "Inspection cost quoted", { type: "number" }),
      t("inspection_cost_standard", "Inspection cost standard", { type: "number" }),
      t("blocked_price_hit", "An item is at a blocked price", { type: "bool" }),
      t("blocked_items", "Blocked items", { type: "long" }),
    ],
  },
};

const CAST: Record<FieldType, string> = { text: "text", long: "text", select: "text", number: "numeric", int: "int", date: "date", bool: "boolean", json: "jsonb" };
export const castOf = (f: FieldDef) => CAST[f.type];

/** One typed value as its column takes it; "" is empty (null). Throws, naming the field, when it does not fit. */
export function coerceField(f: FieldDef, v: unknown): unknown {
  if (f.type === "bool") return v === true || v === "on" || v === "true";
  if (f.type === "json") return v == null ? null : JSON.stringify(v);
  const s = v == null ? "" : String(v).trim();
  if (s === "") return null;
  const bad = (what: string) => new Error(`${f.label}: ${what}`);
  switch (f.type) {
    case "number":
    case "int": {
      const n = Number(s.replace(/,/g, ""));
      if (!Number.isFinite(n) || (f.type === "int" && !Number.isInteger(n))) throw bad(f.type === "int" ? "a whole number is needed" : "a number is needed");
      return n;
    }
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw bad("a date is needed");
      return s;
    case "select":
      if (!f.options!.includes(s)) throw bad(`"${s}" is not one of ${f.options!.join(", ")}`);
      return s;
    default:
      return s;
  }
}
