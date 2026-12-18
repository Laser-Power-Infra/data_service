import { Prisma } from "../generated/prisma/client.ts";
import { DEFAULT_RULES, MARKETING_RULES_KEY, type RuleKey } from "../marketing/rules.ts";
import { PRE_BID_STAGES } from "../marketing/stages.ts";
import type { ColumnDef, SqlTableDef, TableScope } from "./defs.ts";

// The Marketing module's lists (MD mail 14-Dec-26, docs/marketing/03-Developer-Guide.md §2, §10). Registered in TABLES
// (defs.ts) by one spread. Company level and commercial: signed-in readers only (roles: []). The guide's GET endpoints
// (/api/marketing/tenders, /certificates, /followup, /bg-emd) are these tables at /api/tables/<name>.
// Tables: migrations 2026121413…_marketing*; performance_certificates and "SupplyHistory" are the laser-tender copies.

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const num = (key: string, label: string, format: ColumnDef["format"] = "plain"): ColumnDef => ({ key, label, kind: "number", format });
const dayCol = (key: string, label: string): ColumnDef => ({ key, label, kind: "day" });
const hiddenId: ColumnDef = { key: "id", label: "id", kind: "text", hidden: true };
const def = (d: Omit<SqlTableDef, "roles" | "defaultSize">): SqlTableDef => ({ defaultSize: 25, roles: [], ...d });

/** R5: a threshold as SQL, read from settings on every query (so a change needs no deploy), else the guide's default. */
export const rule = (key: RuleKey) => Prisma.sql`coalesce((SELECT (value->>${key}::text)::numeric FROM settings WHERE key = ${MARKETING_RULES_KEY}), ${DEFAULT_RULES[key]})`;
/** Today in India. A page passes it as the table's key (so the cached first page turns over at midnight IST); else the database clock. */
export const today = ({ key }: TableScope) => (key && /^\d{4}-\d{2}-\d{2}$/.test(key) ? Prisma.sql`${key}::date` : Prisma.sql`(now() AT TIME ZONE 'Asia/Kolkata')::date`);
const day = (col: string) => Prisma.raw(`to_char(${col}, 'YYYY-MM-DD')`);
const stamp = (col: string) => Prisma.raw(`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`);
const GMAIL = "https://mail.google.com/mail/u/0/#all/";
const preBid = Prisma.join([...PRE_BID_STAGES]);

export const DUE_TONES = { Red: "critical", Amber: "warning", OK: "good" } as const;
const FIT_TONES = { Fit: "good", Gap: "warning", "Not fit": "critical", "Not checked": "neutral" } as const;
const MATCH_TONES = { Met: "good", Partly: "warning", "Not met": "critical", Unchecked: "neutral" } as const;
/** A tender's own lines when the table's key is its id; every tender's otherwise (a list page passes today's date). */
const ofTender = ({ key }: TableScope, col: string) => Prisma.sql`(${key ?? ""}::text !~ '^[0-9]+$' OR ${Prisma.raw(col)}::text = ${key ?? ""})`;

/** §5.1: days left = last submission date − today (IST), while the bid is not in yet; red / amber by the rules. */
const tenderList = (name: string, title: string, exportOnly: boolean): SqlTableDef =>
  def({
    name,
    title,
    source: (scope) => Prisma.sql`(
      SELECT x.*, CASE WHEN x."daysLeft" IS NULL THEN NULL WHEN x."daysLeft" <= ${rule("days_left_red")} THEN 'Red'
                       WHEN x."daysLeft" <= ${rule("days_left_amber")} THEN 'Amber' ELSE 'OK' END AS "due"
      FROM (SELECT id::text AS "id", tender_ref AS "tenderRef", source AS "source",
                   CASE WHEN source = 'Export' OR country <> 'India' THEN 'Export' ELSE 'Domestic' END AS "market",
                   nit_no AS "nitNo", client_name AS "client", work_description AS "work", product_group AS "productGroup",
                   quantity::float8 AS "quantity", unit AS "unit", country AS "country", funding AS "funding", export_fit AS "exportFit",
                   ${day("last_submission_date")} AS "lastDate",
                   CASE WHEN stage IN (${preBid}) THEN last_submission_date - ${today(scope)} END AS "daysLeft",
                   stage AS "stage", fit_result AS "fit", emd_amount::float8 AS "emd", currency AS "currency", owner AS "owner"
            FROM mkt_tender) x
      ${exportOnly ? Prisma.sql`WHERE x."market" = 'Export'` : Prisma.empty}) t`,
    columns: [
      hiddenId,
      text("tenderRef", "Tender ref"),
      text("source", "Source"),
      ...(exportOnly ? [] : [text("market", "Domestic / export")]),
      text("client", "Client"),
      text("nitNo", "Tender / NIT no."),
      text("work", "Work / item"),
      text("productGroup", "Product"),
      num("quantity", "Qty"),
      text("unit", "Unit"),
      text("country", "Country"),
      ...(exportOnly ? [text("funding", "Funding"), text("exportFit", "Fit", { tones: { High: "good", Medium: "warning", Low: "neutral", Check: "accent" } })] : []),
      dayCol("lastDate", "Last date"),
      num("daysLeft", "Days left", "int"),
      text("due", "Due", { tones: DUE_TONES }),
      text("stage", "Stage"),
      text("fit", "QR fit", { tones: FIT_TONES }),
      num("emd", "EMD"),
      text("currency", "Currency"),
      text("owner", "Owner"),
    ],
    defaultOrder: Prisma.sql`"daysLeft" ASC NULLS LAST, "lastDate" DESC NULLS LAST`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
  });

export const MARKETING_TABLES = {
  "mkt-tenders": tenderList("mkt-tenders", "Tenders", false),
  "mkt-export": tenderList("mkt-export", "Live export tenders", true),
  "mkt-export-buyers": def({
    name: "mkt-export-buyers",
    title: "Repeat buyers (watchlist)",
    source: () => Prisma.sql`(SELECT id::text AS "id", country AS "country", utility AS "utility", last_purchase AS "lastPurchase", last_tender_status AS "lastTenderStatus",
      register_status AS "registerStatus", note AS "note", link AS "link" FROM mkt_export_buyer) t`,
    columns: [hiddenId, text("country", "Country"), text("utility", "Utility"), text("lastPurchase", "Last purchase"), text("lastTenderStatus", "Last tender status"),
      text("registerStatus", "Registration status"), text("note", "Note"), text("link", "Link")],
    defaultOrder: Prisma.sql`"country" ASC, "utility" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // §3.5: the certificates on record (tender executive database copy) with their source and verification (R7).
  "mkt-certificates": def({
    name: "mkt-certificates",
    title: "Performance certificates",
    source: () => Prisma.sql`(
      SELECT p.id AS "id", p.serial AS "serial", p."certificateName" AS "certificate", p."partyName" AS "party", p."utilityOrClient" AS "utilityOrClient",
             p."itemSchedule" AS "itemSchedule", to_char(p."issueDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "issueDate",
             coalesce(v.verification_status, 'Received') AS "status", v.verified_by AS "verifiedBy", ${day("v.verified_on")} AS "verifiedOn",
             v.verification_method AS "method", v.received_via AS "receivedVia", v.issuer_name AS "issuer",
             CASE WHEN v.source_mail_id <> '' THEN ${GMAIL} || v.source_mail_id END AS "mail"
      FROM performance_certificates p LEFT JOIN mkt_cert_verification v ON v.certificate_id = p.id) t`,
    columns: [hiddenId, num("serial", "Serial", "int"), text("certificate", "Certificate"), text("party", "Customer", { copy: true }), text("utilityOrClient", "Utility / client"),
      text("itemSchedule", "Product (item schedule)"), dayCol("issueDate", "Issue date"),
      text("status", "Verification", { tones: { Verified: "good", "Verification sent": "warning", Received: "neutral", Rejected: "critical" } }),
      text("verifiedBy", "Verified by"), dayCol("verifiedOn", "Verified on"), text("method", "How verified"), text("receivedVia", "Received via"),
      text("issuer", "Issued by"), text("mail", "Mail")],
    defaultOrder: Prisma.sql`"serial" ASC`,
    defaultSort: { key: "serial", dir: "asc" },
    tiebreak: Prisma.sql`"serial" ASC`,
  }),
  // §3.6: the collection drive. Reminder due: asked, and certificate_reminder_days gone since the request or the last reminder.
  "mkt-cert-requests": def({
    name: "mkt-cert-requests",
    title: "Certificate collection drive",
    source: (scope) => Prisma.sql`(
      SELECT id::text AS "id", party_name AS "party", party_ref_no AS "partyRefNo", item_schedule AS "itemSchedule", customer_contact AS "contact", status AS "status",
             ${day("requested_on")} AS "requestedOn", reminder_count AS "reminders", ${day("last_reminder_on")} AS "lastReminderOn",
             (status IN ('Requested', 'Reminder sent') AND coalesce(last_reminder_on, requested_on) + ${rule("certificate_reminder_days")}::int <= ${today(scope)}) AS "reminderDue",
             owner AS "owner", CASE WHEN request_mail_id <> '' THEN ${GMAIL} || request_mail_id END AS "mail"
      FROM mkt_cert_request) t`,
    columns: [hiddenId, text("party", "Customer", { copy: true }), text("partyRefNo", "PO / party ref no."), text("itemSchedule", "Product (item schedule)"), text("contact", "Customer contact"),
      text("status", "Status", { tones: { Received: "good", Requested: "accent", "Reminder sent": "warning", Refused: "critical", "Not reachable": "critical", "To request": "neutral" } }),
      dayCol("requestedOn", "Requested on"), num("reminders", "Reminders", "int"), dayCol("lastReminderOn", "Last reminder"),
      { key: "reminderDue", label: "Reminder due", kind: "bool" }, text("owner", "Owner"), text("mail", "Request mail")],
    defaultOrder: Prisma.sql`"reminderDue" DESC, "party" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // §3.15: replaces the Management Action Tracker tab of the Tender Tracking Management Report.
  "mkt-actions": def({
    name: "mkt-actions",
    title: "Management Action Tracker",
    source: () => Prisma.sql`(SELECT id::text AS "id", area AS "area", action AS "action", owner AS "owner", amount_or_count AS "amountOrCount", age_trigger AS "ageTrigger",
      next_action AS "nextAction", ${day("due_date")} AS "dueDate", status AS "status", management_note AS "managementNote" FROM mkt_action) t`,
    columns: [hiddenId, text("area", "Area"), text("action", "Action"), text("owner", "Owner"), text("amountOrCount", "Amount / count"), text("ageTrigger", "Age trigger"),
      text("nextAction", "Next action"), dayCol("dueDate", "Due date"),
      text("status", "Status", { tones: { Pending: "warning", "In progress": "accent", Completed: "good", "On hold": "neutral" } }), text("managementNote", "Management note")],
    defaultOrder: Prisma.sql`"dueDate" ASC NULLS LAST`,
    defaultSort: { key: "dueDate", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // One tender's history (R8) and the mails that moved it (R6); key = the tender's id.
  "mkt-tender-history": def({
    name: "mkt-tender-history",
    title: "History",
    source: ({ key }) => Prisma.sql`(
      SELECT a.id::text AS "id", ${stamp("a.at")} AS "at", a.actor AS "who", a.action AS "action",
             CASE WHEN a.action = 'TRANSITION' THEN (a.changes#>>'{stage,old}') || ' → ' || (a.changes#>>'{stage,new}')
                  ELSE (SELECT string_agg(e.key || ': ' || coalesce(e.value->>'old', '–') || ' → ' || coalesce(e.value->>'new', '–'), '; ') FROM jsonb_each(a.changes) e WHERE jsonb_typeof(e.value) = 'object') END AS "what",
             a.changes->>'note' AS "note", CASE WHEN a.changes->>'mail_id' <> '' THEN ${GMAIL} || (a.changes->>'mail_id') END AS "mail"
      FROM audit_log a
      WHERE (a.table_name = 'mkt_tender' AND a.pk = ${key ?? ""})
         OR (a.table_name = 'mkt_bid_decision' AND a.pk IN (SELECT id::text FROM mkt_bid_decision WHERE tender_id::text = ${key ?? ""}))
         OR (a.table_name = 'mkt_tender_cert' AND a.pk LIKE ${`${(key ?? "").replace(/[\\%_]/g, "\\$&")}/%`})) t`,
    columns: [hiddenId, { key: "at", label: "When", kind: "time" }, text("who", "Who"), text("action", "Action"), text("what", "What changed"), text("note", "Note"),
      text("mail", "Mail")],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // Certificates going with one bid (R7: only verified ones get here); key = the tender's id.
  "mkt-tender-certs": def({
    name: "mkt-tender-certs",
    title: "Certificates with this bid",
    source: ({ key }) => Prisma.sql`(
      SELECT p.serial AS "serial", p."certificateName" AS "certificate", p."partyName" AS "party", p."itemSchedule" AS "itemSchedule", v.verified_by AS "verifiedBy",
             ${day("v.verified_on")} AS "verifiedOn", c.attached_by AS "attachedBy", ${stamp("c.attached_at")} AS "attachedAt"
      FROM mkt_tender_cert c JOIN performance_certificates p ON p.id = c.certificate_id LEFT JOIN mkt_cert_verification v ON v.certificate_id = c.certificate_id
      WHERE c.tender_id::text = ${key ?? ""}) t`,
    columns: [num("serial", "Serial", "int"), text("certificate", "Certificate"), text("party", "Customer", { copy: true }), text("itemSchedule", "Product (item schedule)"), text("verifiedBy", "Verified by"),
      dayCol("verifiedOn", "Verified on"), text("attachedBy", "Attached by"), { key: "attachedAt", label: "Attached", kind: "time" }],
    defaultOrder: Prisma.sql`"serial" ASC`,
    defaultSort: { key: "serial", dir: "asc" },
    tiebreak: Prisma.sql`"serial" ASC`,
  }),

  // ── Phase 2 (migration 20261214170000_marketing_qr) ──
  // §3.3 QR lines: one tender's (key = its id) or, on the workbench, every tender's.
  "mkt-qr-lines": def({
    name: "mkt-qr-lines",
    title: "QR lines",
    source: (scope) => Prisma.sql`(
      SELECT q.id::text AS "id", t.tender_ref AS "tenderRef", t.client_name AS "client", q.qr_type AS "qrType", q.category AS "category", q.requirement_text AS "requirement",
             q.min_value::float8 AS "minValue", q.value_unit AS "valueUnit", q.period_years AS "periodYears", q.item_match AS "itemMatch", q.proof_required AS "proofRequired",
             q.certificate_required AS "certificateRequired", q.mandatory AS "mandatory", q.match_status AS "status",
             (SELECT string_agg(e, '; ') FROM jsonb_array_elements_text(coalesce(q.matched_evidence, '[]'::jsonb)) e) AS "evidence", q.gap_note AS "gap"
      FROM mkt_qr_line q JOIN mkt_tender t ON t.id = q.tender_id WHERE ${ofTender(scope, "q.tender_id")}) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), text("qrType", "QR type"), text("category", "Category"),
      text("requirement", "Requirement"), num("minValue", "Minimum"), text("valueUnit", "Unit"), num("periodYears", "Years", "int"), text("itemMatch", "Counts: item containing"),
      text("proofRequired", "Proof required"), { key: "certificateRequired", label: "Certificate demanded", kind: "bool" }, { key: "mandatory", label: "Mandatory", kind: "bool" },
      text("status", "Status", { tones: MATCH_TONES }), text("evidence", "Evidence"), text("gap", "Gap")],
    defaultOrder: Prisma.sql`"tenderRef" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // R4: issued QR reports, as issued. The lines of one report are in its snapshot (shown on the tender's page).
  "mkt-qr-reports": def({
    name: "mkt-qr-reports",
    title: "Issued QR reports",
    source: (scope) => Prisma.sql`(
      SELECT r.id::text AS "id", t.tender_ref AS "tenderRef", t.client_name AS "client", ${stamp("r.issued_at")} AS "issuedAt", r.issued_by AS "issuedBy", r.fit_result AS "fit",
             jsonb_array_length(r.snapshot->'lines') AS "lines",
             (SELECT string_agg((l->>'requirement_text') || ': ' || (l->>'match_status'), '; ') FROM jsonb_array_elements(r.snapshot->'lines') l) AS "asIssued",
             (SELECT string_agg(m, '; ') FROM jsonb_array_elements_text(r.snapshot->'missing') m) AS "missing"
      FROM mkt_qr_report r JOIN mkt_tender t ON t.id = r.tender_id WHERE ${ofTender(scope, "r.tender_id")}) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), { key: "issuedAt", label: "Issued", kind: "time" }, text("issuedBy", "Issued by"),
      text("fit", "Fit as issued", { tones: FIT_TONES }), num("lines", "Lines", "int"), text("asIssued", "Lines as issued"), text("missing", "Missing documents as issued")],
    defaultOrder: Prisma.sql`"issuedAt" DESC`,
    defaultSort: { key: "issuedAt", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // §3.4 Credentials Master: the two lists kept here. Past supplies and type tests are the Supply history and Type test pages.
  "mkt-financial-years": def({
    name: "mkt-financial-years",
    title: "Financial years",
    source: () => Prisma.sql`(SELECT id::text AS "id", fy AS "fy", turnover::float8 AS "turnover", net_worth::float8 AS "netWorth", audited AS "audited", file AS "file" FROM mkt_financial_year) t`,
    columns: [hiddenId, text("fy", "Financial year"), num("turnover", "Turnover"), num("netWorth", "Net worth"), { key: "audited", label: "Audited", kind: "bool" }, text("file", "File", { link: true })],
    defaultOrder: Prisma.sql`"fy" DESC`,
    defaultSort: { key: "fy", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  "mkt-company-certs": def({
    name: "mkt-company-certs",
    title: "Company certificates",
    source: () => Prisma.sql`(SELECT id::text AS "id", name AS "name", cert_no AS "certNo", products AS "products", ${day("valid_from")} AS "validFrom", ${day("valid_until")} AS "validUntil", file AS "file"
      FROM mkt_company_certificate) t`,
    columns: [hiddenId, text("name", "Certificate"), text("certNo", "Number"), text("products", "Products"), dayCol("validFrom", "Valid from"), dayCol("validUntil", "Valid until"),
      text("file", "File", { link: true })],
    defaultOrder: Prisma.sql`"validUntil" ASC NULLS LAST`,
    defaultSort: { key: "validUntil", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // §3.7 the trial log of Puja's QR route.
  "mkt-qr-trial": def({
    name: "mkt-qr-trial",
    title: "QR trial log",
    source: () => Prisma.sql`(
      SELECT x.id::text AS "id", x.trial_no AS "trialNo", t.tender_ref AS "tenderRef", t.client_name AS "client", t.fit_result AS "fit", x.time_taken_hours::float8 AS "hours",
             x.gaps_found AS "gapsFound", x.report_accepted_by_team AS "accepted", x.client_query_on_qr AS "clientQuery", x.remarks AS "remarks", x.reviewed_by AS "reviewedBy"
      FROM mkt_qr_trial x JOIN mkt_tender t ON t.id = x.tender_id) t`,
    columns: [hiddenId, num("trialNo", "Trial no.", "int"), text("tenderRef", "Tender ref"), text("client", "Client"), text("fit", "QR fit", { tones: FIT_TONES }), num("hours", "Time taken (h)"),
      text("gapsFound", "Gaps found"), { key: "accepted", label: "Report accepted by team", kind: "bool" }, { key: "clientQuery", label: "Client query on QR", kind: "bool" }, text("remarks", "Remarks"),
      text("reviewedBy", "Reviewed by")],
    defaultOrder: Prisma.sql`"trialNo" ASC`,
    defaultSort: { key: "trialNo", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    stats: [
      { label: "Entries", sql: Prisma.sql`count(*)` },
      { label: "Average time (h)", sql: Prisma.sql`coalesce(avg("hours"), 0)` },
      { label: "Reports accepted", sql: Prisma.sql`count(*) FILTER (WHERE "accepted")` },
      { label: "Client queries on QR", sql: Prisma.sql`count(*) FILTER (WHERE "clientQuery")` },
    ],
  }),
  // §5.4: price bid not opened price_unopened_days after submission, result still awaited; flagged when the bid validity has run out.
  "mkt-price-unopened": def({
    name: "mkt-price-unopened",
    title: "Price bid not opened",
    source: (scope) => Prisma.sql`(
      SELECT id::text AS "id", tender_ref AS "tenderRef", client_name AS "client", nit_no AS "nitNo", ${day("submitted_on")} AS "submittedOn", ${today(scope)} - submitted_on AS "daysSince",
             bid_validity_days AS "bidValidityDays", ${day("submitted_on + bid_validity_days")} AS "validUntil", coalesce(submitted_on + bid_validity_days < ${today(scope)}, false) AS "validityExpired",
             emd_amount::float8 AS "emd"
      FROM mkt_tender WHERE stage = 'Submitted' AND result = 'Awaiting' AND ${today(scope)} - submitted_on > ${rule("price_unopened_days")}) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), text("nitNo", "Tender / NIT no."), dayCol("submittedOn", "Submitted on"), num("daysSince", "Days since", "int"),
      num("bidValidityDays", "Bid validity (days)", "int"), dayCol("validUntil", "Bid valid until"), { key: "validityExpired", label: "Validity expired", kind: "bool" }, num("emd", "EMD")],
    defaultOrder: Prisma.sql`"daysSince" DESC`,
    defaultSort: { key: "daysSince", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  "mkt-l1-pending": def({
    name: "mkt-l1-pending",
    title: "We are L1, order pending",
    source: (scope) => Prisma.sql`(
      SELECT id::text AS "id", tender_ref AS "tenderRef", client_name AS "client", nit_no AS "nitNo", ${day("result_date")} AS "resultDate", ${today(scope)} - result_date AS "daysSince",
             our_price::float8 AS "ourPrice", currency AS "currency", owner AS "owner"
      FROM mkt_tender WHERE stage = 'L1') t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), text("nitNo", "Tender / NIT no."), dayCol("resultDate", "L1 on"), num("daysSince", "Days since", "int"),
      num("ourPrice", "Our price"), text("currency", "Currency"), text("owner", "Owner")],
    defaultOrder: Prisma.sql`"daysSince" DESC NULLS LAST`,
    defaultSort: { key: "daysSince", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // §3.11: every bid that went in and has no viability review yet.
  "mkt-viability-pending": def({
    name: "mkt-viability-pending",
    title: "Viability review pending",
    source: () => Prisma.sql`(
      SELECT t.id::text AS "id", t.tender_ref AS "tenderRef", t.client_name AS "client", t.price_type AS "priceType", t.stage AS "stage", t.result AS "result", ${day("t.submitted_on")} AS "submittedOn"
      FROM mkt_tender t WHERE t.submitted_on IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mkt_viability v WHERE v.tender_id = t.id)) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), text("priceType", "Price type"), text("stage", "Stage"),
      text("result", "Result"), dayCol("submittedOn", "Submitted on")],
    defaultOrder: Prisma.sql`"submittedOn" ASC`,
    defaultSort: { key: "submittedOn", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  "mkt-viability": def({
    name: "mkt-viability",
    title: "Viability reviews",
    source: (scope) => Prisma.sql`(
      SELECT v.id::text AS "id", t.tender_ref AS "tenderRef", t.client_name AS "client", v.price_type AS "priceType", v.viable AS "viable", v.reason AS "reason", v.reviewed_by AS "reviewedBy",
             ${day("v.reviewed_on")} AS "reviewedOn"
      FROM mkt_viability v JOIN mkt_tender t ON t.id = v.tender_id WHERE ${ofTender(scope, "v.tender_id")}) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("client", "Client"), text("priceType", "Price type"),
      text("viable", "Viable", { tones: { Viable: "good", "Not viable": "critical" } }), text("reason", "Reason"), text("reviewedBy", "Reviewed by"), dayCol("reviewedOn", "Reviewed on")],
    defaultOrder: Prisma.sql`"reviewedOn" DESC NULLS LAST`,
    defaultSort: { key: "reviewedOn", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),

  // ── Phase 3 (migration 20261214200000_marketing_bg_emd) ──
  // §5.5: refund application due = more than bg_refund_days after expiry and not released. "Locked" = not released.
  "mkt-bg": def({
    name: "mkt-bg",
    title: "Bank guarantees",
    source: (scope) => Prisma.sql`(
      SELECT b.id::text AS "id", b.bg_no AS "bgNo", b.bank AS "bank", b.amount::float8 AS "amount", b.beneficiary AS "beneficiary", b.purpose AS "purpose", t.tender_ref AS "tenderRef",
             b.contract_ref AS "contractRef", ${day("b.issue_date")} AS "issueDate", to_char(b.issue_date, 'YYYY') AS "year", ${day("b.expiry_date")} AS "expiryDate",
             b.hard_copy_received AS "hardCopy", ${day("b.refund_applied_on")} AS "refundAppliedOn", ${day("b.released_on")} AS "releasedOn",
             CASE WHEN b.released_on IS NOT NULL THEN 'Released' WHEN b.expiry_date < ${today(scope)} THEN 'Expired, not released' ELSE 'Live' END AS "state",
             coalesce(b.released_on IS NULL AND ${today(scope)} - b.expiry_date > ${rule("bg_refund_days")}, false) AS "refundDue",
             b.owner AS "owner", b.status AS "status"
      FROM mkt_bg b LEFT JOIN mkt_tender t ON t.id = b.tender_id) t`,
    columns: [hiddenId, text("bgNo", "BG no."), text("bank", "Bank"), num("amount", "Amount"), text("beneficiary", "Beneficiary"), text("purpose", "Purpose"),
      text("tenderRef", "Tender ref"), text("contractRef", "Contract ref"), text("year", "Year"), dayCol("issueDate", "Issued"), dayCol("expiryDate", "Expiry"),
      text("state", "State", { tones: { Released: "good", "Expired, not released": "critical", Live: "neutral" } }),
      { key: "refundDue", label: "Refund application due", kind: "bool" }, { key: "hardCopy", label: "Hard copy back", kind: "bool" }, dayCol("refundAppliedOn", "Refund applied"),
      dayCol("releasedOn", "Released"), text("owner", "Owner"), text("status", "Status")],
    defaultOrder: Prisma.sql`"refundDue" DESC, "expiryDate" ASC NULLS LAST`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    stats: [
      { label: "BGs", sql: Prisma.sql`count(*)` },
      { label: "Amount", sql: Prisma.sql`coalesce(sum("amount"), 0)` },
      { label: "Amount not released", sql: Prisma.sql`coalesce(sum("amount") FILTER (WHERE "releasedOn" IS NULL), 0)` },
      { label: "Refund application due", sql: Prisma.sql`count(*) FILTER (WHERE "refundDue")` },
    ],
  }),
  "mkt-emd": def({
    name: "mkt-emd",
    title: "EMD",
    source: () => Prisma.sql`(
      SELECT e.id::text AS "id", t.tender_ref AS "tenderRef", coalesce(e.beneficiary, t.client_name) AS "beneficiary", e.mode AS "mode", e.amount::float8 AS "amount",
             ${day("e.paid_on")} AS "paidOn", to_char(e.paid_on, 'YYYY') AS "year", ${day("e.refund_due_on")} AS "refundDueOn", ${day("e.refunded_on")} AS "refundedOn",
             CASE WHEN e.refunded_on IS NOT NULL THEN 'Refunded' WHEN e.written_off_in_erp THEN 'Written off in ERP' ELSE 'Locked' END AS "state",
             e.recovery_status AS "recoveryStatus", e.owner AS "owner"
      FROM mkt_emd e LEFT JOIN mkt_tender t ON t.id = e.tender_id) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), text("beneficiary", "Paid to"), text("mode", "Mode"), num("amount", "Amount"), text("year", "Year"),
      dayCol("paidOn", "Paid on"), dayCol("refundDueOn", "Refund due"), dayCol("refundedOn", "Refunded"),
      text("state", "State", { tones: { Refunded: "good", "Written off in ERP": "critical", Locked: "warning" } }), text("recoveryStatus", "Recovery status"), text("owner", "Owner")],
    defaultOrder: Prisma.sql`"paidOn" ASC NULLS LAST`,
    defaultSort: { key: "paidOn", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    stats: [
      { label: "EMDs", sql: Prisma.sql`count(*)` },
      { label: "Amount", sql: Prisma.sql`coalesce(sum("amount"), 0)` },
      { label: "Amount not refunded", sql: Prisma.sql`coalesce(sum("amount") FILTER (WHERE "refundedOn" IS NULL), 0)` },
    ],
  }),
  // §5.6: renewal due from reg_renewal_days before valid_until.
  "mkt-registrations": def({
    name: "mkt-registrations",
    title: "Registrations",
    source: (scope) => Prisma.sql`(
      SELECT id::text AS "id", utility_name AS "utility", registration_type AS "type", products AS "products", reg_no AS "regNo", ${day("valid_from")} AS "validFrom",
             ${day("valid_until")} AS "validUntil", valid_until - ${today(scope)} AS "daysLeft",
             CASE WHEN valid_until IS NULL THEN NULL WHEN valid_until < ${today(scope)} THEN 'Expired' WHEN valid_until - ${rule("reg_renewal_days")}::int <= ${today(scope)} THEN 'Renewal due' ELSE 'Valid' END AS "state",
             renewal_owner AS "renewalOwner", file AS "file"
      FROM mkt_registration) t`,
    columns: [hiddenId, text("utility", "Utility"), text("type", "Type"), text("products", "Products"), text("regNo", "Registration no."), dayCol("validFrom", "Valid from"),
      dayCol("validUntil", "Valid until"), num("daysLeft", "Days left", "int"), text("state", "State", { tones: { Expired: "critical", "Renewal due": "warning", Valid: "good" } }),
      text("renewalOwner", "Renewal owner"), text("file", "File", { link: true })],
    defaultOrder: Prisma.sql`"validUntil" ASC NULLS LAST`,
    defaultSort: { key: "validUntil", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  // §5.7: flag when |quoted − standard| ÷ standard is above cost_variance_pct, for drum or inspection cost. No standard
  // (empty or 0) = no percentage and no flag: there is nothing to compare with.
  "mkt-costing": def({
    name: "mkt-costing",
    title: "Costing check",
    source: (scope) => Prisma.sql`(
      SELECT x.*, round(x."dv", 2)::float8 AS "drumVariancePct", round(x."iv", 2)::float8 AS "inspectionVariancePct", coalesce(x."dv" > ${rule("cost_variance_pct")} OR x."iv" > ${rule("cost_variance_pct")}, false) AS "varianceFlag"
      FROM (SELECT c.id::text AS "id", t.tender_ref AS "tenderRef", c.drum_cost_quoted::float8 AS "drumQuoted", c.drum_cost_standard::float8 AS "drumStandard",
                   abs(c.drum_cost_quoted - c.drum_cost_standard) / nullif(c.drum_cost_standard, 0) * 100 AS "dv",
                   c.inspection_cost_quoted::float8 AS "inspectionQuoted", c.inspection_cost_standard::float8 AS "inspectionStandard",
                   abs(c.inspection_cost_quoted - c.inspection_cost_standard) / nullif(c.inspection_cost_standard, 0) * 100 AS "iv",
                   c.blocked_price_hit AS "blockedHit", c.blocked_items AS "blockedItems"
            FROM mkt_costing_check c JOIN mkt_tender t ON t.id = c.tender_id WHERE ${ofTender(scope, "c.tender_id")}) x) t`,
    columns: [hiddenId, text("tenderRef", "Tender ref"), num("drumQuoted", "Drum cost quoted"), num("drumStandard", "Drum cost standard"), num("drumVariancePct", "Drum variance %"),
      num("inspectionQuoted", "Inspection cost quoted"), num("inspectionStandard", "Inspection cost standard"), num("inspectionVariancePct", "Inspection variance %"),
      { key: "varianceFlag", label: "Variance above the rule", kind: "bool" }, { key: "blockedHit", label: "Blocked price", kind: "bool" }, text("blockedItems", "Blocked items")],
    defaultOrder: Prisma.sql`"tenderRef" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
  }),
} satisfies Record<string, SqlTableDef>;
