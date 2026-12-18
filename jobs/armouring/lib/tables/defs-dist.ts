// Distribution Projects tables (docs/distribution-projects/03-Developer-Guide.md sections 2 to 4; MD mail 14-Dec-26):
// the Power BI "Project Payment Followup" pages on the shared table. Company level (machine code "DIST"); only the roles
// that may view Distribution Projects. No table opens with a filter (ground rule 6). Money in Rs lakh in the rows.
// SQL over the dist_* tables, so tests/dist/tables.test.ts runs every source on PGlite against the migration.
import { Prisma } from "../generated/prisma/client.ts";
import { rolesWith } from "../access/roles.ts";
import { ITEM_GAPS } from "../dist/rules.ts";
import type { ColumnDef, SqlTableDef } from "./defs.ts";
import type { PageSize, Tone } from "./shared.ts";

export const DIST_ROLES = rolesWith("view.dist");

const q = Prisma.sql;
/** Rupees as Rs lakh, two decimals. */
const L = (x: Prisma.Sql) => q`round((${x})::numeric / 100000, 2)::float8`;
const day = (x: Prisma.Sql) => q`to_char(${x}, 'YYYY-MM-DD')`;
/** Today in India: the bills and dates are Indian business days. */
const TODAY = q`(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const person = (alias: string) => q`coalesce(${Prisma.raw(alias)}.name, ${Prisma.raw(alias)}.email)`;

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const pick = (key: string, label: string, tones?: Record<string, Tone>): ColumnDef => ({ key, label, kind: "text", ...(tones && { tones }) });
const lakh = (key: string, label: string): ColumnDef => ({ key, label: `${label} (Rs lakh)`, kind: "number", format: "km" });
const num = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "plain" });
const int = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "int" });
const date = (key: string, label: string): ColumnDef => ({ key, label, kind: "day" });
const yes = (key: string, label: string, words?: readonly [string, string]): ColumnDef => ({ key, label, kind: "bool", ...(words && { words }) });

type Sort = { key: string; dir: "asc" | "desc" };
/** `tiebreak` is the row's own key column, so paging is stable. */
const def = (name: string, title: string, columns: ColumnDef[], sort: Sort, tiebreak: string, source: SqlTableDef["source"], defaultSize: PageSize = 25): SqlTableDef => ({
  name, title, columns, source, roles: DIST_ROLES, defaultSize, defaultSort: sort,
  defaultOrder: Prisma.raw(`"${sort.key}" ${sort.dir === "asc" ? "ASC" : "DESC"} NULLS LAST`), tiebreak: Prisma.raw(`"${tiebreak}" ASC`),
});

export const STAGE_TONES: Record<string, Tone> = { "Followup Yet To Do": "critical", Released: "good" };

const BILL_COLUMNS: ColumnDef[] = [
  text("billNo", "Bill no", { href: "dist/bill" }),
  text("project", "Project"),
  pick("state", "State"),
  date("billDate", "Bill date"),
  text("partyBillNo", "Party bill no"),
  pick("type", "Type"),
  lakh("amount", "Amount"),
  lakh("allocated", "Allocated"),
  lakh("balance", "Balance"),
  pick("stage", "Follow-up stage", STAGE_TONES),
  text("owner", "Owner"),
  int("daysOpen", "Days open"),
  date("nextDate", "Next date"),
  date("lastContact", "Last contact"),
];
/** `where`: which bills, over b (dist_bill). */
const bills = (where: Prisma.Sql) => q`(
  SELECT b.bill_no AS "billNo", p.name AS project, p.state, ${day(q`b.bill_date`)} AS "billDate", b.party_bill_no AS "partyBillNo", b.type,
         ${L(q`b.amount`)} AS amount, ${L(q`b.allocated`)} AS allocated, ${L(q`b.balance`)} AS balance, b.followup_stage AS stage, ${person("u")} AS owner,
         (${TODAY} - b.bill_date)::int AS "daysOpen", ${day(q`b.next_action_date`)} AS "nextDate", ${day(q`b.last_contact_at AT TIME ZONE 'Asia/Kolkata'`)} AS "lastContact"
  FROM dist_bill b JOIN dist_project p ON p.id = b.project_id LEFT JOIN users u ON u.id = b.owner_user_id
  WHERE ${where}) t`;

const NOTE_COLUMNS: ColumnDef[] = [text("id", "Note"), text("billNo", "Bill no", { href: "dist/bill" }), text("project", "Project"), pick("kind", "Kind"), lakh("amount", "Amount"), date("date", "Date")];
const notes = (where: Prisma.Sql) => q`(
  SELECT n.id, n.bill_no AS "billNo", p.name AS project, n.kind, ${L(q`n.amount`)} AS amount, ${day(q`n.date`)} AS "date"
  FROM dist_note n LEFT JOIN dist_bill b ON b.bill_no = n.bill_no LEFT JOIN dist_project p ON p.id = b.project_id WHERE ${where}) t`;

export const DIST_TABLES = {
  // Overview: every project with its LOA, billing and outstanding (Power BI pages 1, 17).
  "dist-projects": def(
    "dist-projects", "Projects",
    [text("name", "Project", { href: "dist/project", hrefKey: "id" }), pick("state", "State"), pick("category", "Category"), text("client", "Client"), text("hod", "HOD"), pick("status", "Status"), lakh("loa", "LOA value"), lakh("billed", "Billed"),
      lakh("toBill", "Balance to bill"), lakh("os", "Bill-wise OS"), lakh("retention", "Retention receivable"), int("openBills", "Open bills"), text("id", "Project code")],
    { key: "os", dir: "desc" }, "id",
    () => q`(
      SELECT p.id, p.name, p.state, p.category, p.client, p.status, ${person("h")} AS hod, ${L(q`p.loa_value`)} AS loa, ${L(q`b.billed`)} AS billed,
             ${L(q`p.loa_value - coalesce(b.billed, 0)`)} AS "toBill", ${L(q`b.os`)} AS os, ${L(q`r.amount`)} AS retention, coalesce(b.open, 0) AS "openBills"
      FROM dist_project p
      LEFT JOIN users h ON h.id = p.hod_user_id
      LEFT JOIN (SELECT project_id, sum(amount) AS billed, sum(balance) FILTER (WHERE balance > 0) AS os, (count(*) FILTER (WHERE balance > 0))::int AS open FROM dist_bill GROUP BY 1) b ON b.project_id = p.id
      LEFT JOIN (SELECT bl.project_id, sum(x.amount) AS amount FROM dist_retention x JOIN dist_bill bl ON bl.bill_no = x.bill_no WHERE x.released_on IS NULL GROUP BY 1) r ON r.project_id = p.id) t`,
  ),
  // OS by state or by category (scope key). A project without one reads "(not given)", never a blank unnamed row (data fault 5).
  "dist-os-by": def(
    "dist-os-by", "Outstanding by group",
    [text("grp", "Group"), int("projects", "Projects"), int("openBills", "Open bills"), lakh("os", "Bill-wise OS")],
    { key: "os", dir: "desc" }, "grp",
    ({ key }) => q`(
      SELECT coalesce(nullif(trim(CASE WHEN ${key ?? ""}::text = 'category' THEN p.category ELSE p.state END), ''), '(not given)') AS grp, count(DISTINCT p.id)::int AS projects,
             (count(b.bill_no) FILTER (WHERE b.balance > 0))::int AS "openBills", ${L(q`sum(b.balance) FILTER (WHERE b.balance > 0)`)} AS os
      FROM dist_project p LEFT JOIN dist_bill b ON b.project_id = p.id GROUP BY 1) t`,
    10,
  ),
  // Bill-wise follow-up (Power BI page 1): one row per open bill. Scope key "" = every open bill, a user id = his bills.
  "dist-bills": def("dist-bills", "Open bills", BILL_COLUMNS, { key: "daysOpen", dir: "desc" }, "billNo", ({ key }) => bills(q`b.balance > 0 AND (${key ?? ""}::text = '' OR b.owner_user_id = ${key ?? ""}::text)`)),
  // Receipts (page 2).
  "dist-receipts": def(
    "dist-receipts", "Receipts",
    [date("date", "Date"), text("project", "Project"), text("client", "Client"), lakh("amount", "Received"), lakh("allocated", "Allocated to bills"), lakh("unallocated", "Unallocated"), text("refNo", "Ref no"), text("id", "Receipt")],
    { key: "date", dir: "desc" }, "id",
    () => q`(
      SELECT r.id, ${day(q`r.date`)} AS "date", p.name AS project, coalesce(r.client, p.client) AS client, ${L(q`r.amount`)} AS amount, r.ref_no AS "refNo",
             ${L(q`coalesce(a.amount, 0)`)} AS allocated, ${L(q`r.amount - coalesce(a.amount, 0)`)} AS unallocated
      FROM dist_receipt r LEFT JOIN dist_project p ON p.id = r.project_id
      LEFT JOIN (SELECT receipt_id, sum(amount) AS amount FROM dist_allocation GROUP BY 1) a ON a.receipt_id = r.id) t`,
  ),
  // Receipts by month, client or project (scope key).
  "dist-received-by": def(
    "dist-received-by", "Received by group",
    [text("grp", "Group"), int("receipts", "Receipts"), lakh("amount", "Received")],
    { key: "grp", dir: "desc" }, "grp",
    ({ key }) => q`(
      SELECT coalesce(nullif(trim(CASE ${key ?? ""}::text WHEN 'client' THEN coalesce(r.client, p.client) WHEN 'project' THEN p.name ELSE to_char(r.date, 'YYYY-MM') END), ''), '(not given)') AS grp,
             count(*)::int AS receipts, ${L(q`sum(r.amount)`)} AS amount
      FROM dist_receipt r LEFT JOIN dist_project p ON p.id = r.project_id GROUP BY 1) t`,
    10,
  ),
  // Site progress (pages 3, 4): locations surveyed, measured and physically closed, and when material was last consumed.
  "dist-progress": def(
    "dist-progress", "Site progress by project",
    [text("project", "Project"), pick("state", "State"), int("locations", "Locations"), int("surveyDone", "Survey done"), int("jmrDone", "JMR done"), int("closed", "Physically closed"),
      num("closedPct", "Closed %"), date("lastConsumption", "Last consumption"), int("daysSince", "Days since"), text("id", "Project code")],
    { key: "closedPct", dir: "asc" }, "id",
    () => q`(
      SELECT p.id, p.name AS project, p.state, count(l.id)::int AS locations, (count(*) FILTER (WHERE l.survey_done))::int AS "surveyDone", (count(*) FILTER (WHERE l.jmr_done))::int AS "jmrDone",
             (count(*) FILTER (WHERE l.physically_closed))::int AS closed,
             CASE WHEN count(l.id) > 0 THEN round(100.0 * count(*) FILTER (WHERE l.physically_closed) / count(l.id), 1)::float8 END AS "closedPct",
             ${day(q`c.last`)} AS "lastConsumption", (${TODAY} - c.last)::int AS "daysSince"
      FROM dist_project p LEFT JOIN dist_location l ON l.project_id = p.id
      LEFT JOIN (SELECT project_id, max(date) AS last FROM dist_consumption GROUP BY 1) c ON c.project_id = p.id
      GROUP BY p.id, p.name, p.state, c.last) t`,
  ),
  // Daily consumption: the days a project consumed material (a day that is not listed had none).
  "dist-consumption-days": def(
    "dist-consumption-days", "Daily consumption",
    [date("day", "Day"), text("project", "Project"), int("items", "Items consumed"), int("lines", "Consumption entries"), text("id", "Key", { hidden: true })],
    { key: "day", dir: "desc" }, "id",
    () => q`(
      SELECT c.project_id || '|' || ${day(q`c.date`)} AS id, ${day(q`c.date`)} AS "day", coalesce(p.name, c.project_id) AS project, count(DISTINCT c.item_code)::int AS items, count(*)::int AS lines
      FROM dist_consumption c LEFT JOIN dist_project p ON p.id = c.project_id WHERE c.date IS NOT NULL GROUP BY c.project_id, c.date, p.name) t`,
    10,
  ),
  // Material (pages 5, 7): BOQ → ordered → issued → consumed, per project and item. A missing sale rate says so (data fault 2).
  "dist-material": def(
    "dist-material", "BOQ, ordered, issued, consumed",
    [text("project", "Project"), text("itemCode", "Item code"), text("item", "Item"), pick("unit", "Unit"), num("boqQty", "BOQ qty"), num("orderedQty", "Ordered"), num("toOrder", "BOQ not ordered"),
      num("issuedQty", "Issued"), num("overIssued", "Issued above BOQ"), num("consumedQty", "Consumed"), num("notConsumed", "Issued, not consumed"), num("saleRate", "Sale rate"),
      yes("rateMissing", "Rate check", ["Rate missing", "Rate given"]), lakh("boqValue", "BOQ value"), lakh("issueValue", "Issue value"), text("id", "Key", { hidden: true })],
    { key: "toOrder", dir: "desc" }, "id",
    () => q`(
      SELECT k.project_id || '|' || k.item_code AS id, coalesce(p.name, k.project_id) AS project, k.item_code AS "itemCode", b.item, b.unit, b.qty AS "boqQty", o.qty AS "orderedQty",
             CASE WHEN b.qty IS NOT NULL THEN GREATEST(b.qty - coalesce(o.qty, 0), 0) END AS "toOrder", i.qty AS "issuedQty", GREATEST(coalesce(i.qty, 0) - coalesce(b.qty, 0), 0) AS "overIssued",
             c.qty AS "consumedQty", GREATEST(coalesce(i.qty, 0) - coalesce(c.qty, 0), 0) AS "notConsumed", b.rate::float8 AS "saleRate", (b.rate IS NULL) AS "rateMissing",
             ${L(q`b.qty * b.rate`)} AS "boqValue", ${L(q`i.value`)} AS "issueValue"
      FROM (SELECT project_id, item_code FROM dist_boq_item UNION SELECT project_id, item_code FROM dist_po_line UNION SELECT project_id, item_code FROM dist_issue UNION SELECT project_id, item_code FROM dist_consumption) k
      LEFT JOIN dist_project p ON p.id = k.project_id
      LEFT JOIN (SELECT project_id, item_code, max(item) AS item, max(unit) AS unit, sum(boq_qty) AS qty, max(sale_rate) AS rate FROM dist_boq_item GROUP BY 1, 2) b USING (project_id, item_code)
      LEFT JOIN (SELECT project_id, item_code, sum(ordered_qty) AS qty FROM dist_po_line GROUP BY 1, 2) o USING (project_id, item_code)
      LEFT JOIN (SELECT project_id, item_code, sum(issued_qty) AS qty, sum(issue_value) AS value FROM dist_issue GROUP BY 1, 2) i USING (project_id, item_code)
      LEFT JOIN (SELECT project_id, item_code, sum(consumed_qty) AS qty FROM dist_consumption GROUP BY 1, 2) c USING (project_id, item_code)) t`,
  ),
  // Fund allocation details by advice (page 6).
  "dist-funds": def(
    "dist-funds", "Fund allocation by advice",
    [text("adviceNo", "Advice no"), text("project", "Project"), lakh("amount", "Amount"), pick("status", "Status"), text("id", "Key", { hidden: true })],
    { key: "adviceNo", dir: "desc" }, "id",
    () => q`(SELECT f.id, f.advice_no AS "adviceNo", coalesce(p.name, f.project_id) AS project, ${L(q`f.amount`)} AS amount, f.status FROM dist_fund_allocation f LEFT JOIN dist_project p ON p.id = f.project_id) t`,
  ),
  // Contractor-wise (pages 8, 9, 11): bills, paid, outstanding, excess paid, fund requirement (0 for one paid beyond his bills, DP-B-02).
  // Phase P3, "pay only for what ERP says was consumed": a contractor billed above ERP consumption reads "Ask the MD before paying"
  // until the MD waives his DP-B-01 flag (the MD's yes, logged); "Paid after the flag" is what ERP shows paid on a later day while the
  // flag was open – the phase's own check ("no payment released past a DP-B-01 flag without MD").
  // shortcut: the website cannot stop a payment (ERP releases it) and sets no hold by itself – open point 6; use dist_contractor_payment.on_hold when that is decided.
  "dist-contractors": def(
    "dist-contractors", "Contractors by project",
    [text("contractor", "Contractor"), yes("withMaterial", "Material", ["With material", "Without material"]), text("project", "Project"), lakh("billed", "Bills received"), lakh("paid", "Paid"),
      lakh("os", "Outstanding"), lakh("excessPaid", "Paid above bills"), lakh("fundReq", "Fund requirement"),
      pick("payCheck", "Before paying", { "Ask the MD before paying (DP-B-01)": "critical", "Billed above ERP consumption – not flagged yet": "warning", "MD approved": "good" }), text("approvedBy", "MD approval by"),
      lakh("paidAfterFlag", "Paid after the flag"), text("id", "Key", { hidden: true })],
    { key: "excessPaid", dir: "desc" }, "id",
    () => q`(
      SELECT k.contractor_id || '|' || k.project_id AS id, coalesce(c.name, k.contractor_id) AS contractor, c.with_material AS "withMaterial", coalesce(p.name, k.project_id) AS project,
             ${L(q`k.billed`)} AS billed, ${L(q`k.paid`)} AS paid, ${L(q`k.billed - k.paid`)} AS os, ${L(q`GREATEST(k.paid - k.billed, 0)`)} AS "excessPaid", ${L(q`GREATEST(k.billed - k.paid, 0)`)} AS "fundReq",
             CASE WHEN f.status = 'open' THEN 'Ask the MD before paying (DP-B-01)' WHEN f.status = 'waived' THEN 'MD approved' WHEN g.contractor_id IS NOT NULL THEN 'Billed above ERP consumption – not flagged yet' ELSE 'No gap' END AS "payCheck",
             CASE WHEN f.status = 'waived' THEN f.closed_by END AS "approvedBy",
             CASE WHEN f.status = 'open' THEN ${L(q`(SELECT sum(y.amount) FROM dist_contractor_payment y WHERE y.contractor_id = k.contractor_id AND y.project_id = k.project_id AND y.date > (f.raised_at AT TIME ZONE 'Asia/Kolkata')::date)`)} END AS "paidAfterFlag"
      FROM (SELECT contractor_id, project_id, sum(billed) AS billed, sum(paid) AS paid
            FROM (SELECT contractor_id, project_id, amount AS billed, 0 AS paid FROM dist_contractor_bill UNION ALL SELECT contractor_id, project_id, 0, amount FROM dist_contractor_payment) x GROUP BY 1, 2) k
      LEFT JOIN dist_contractor c ON c.id = k.contractor_id LEFT JOIN dist_project p ON p.id = k.project_id
      LEFT JOIN (SELECT DISTINCT contractor_id, project_id FROM ${ITEM_GAPS} i WHERE billed > consumed) g ON g.contractor_id = k.contractor_id AND g.project_id = k.project_id
      LEFT JOIN dist_flag f ON f.rule_code = 'DP-B-01' AND f.ref_key = k.contractor_id || '|' || k.project_id AND f.status <> 'done') t`,
  ),
  // Contractor bill quantity against ERP consumption, item-wise (page 16; DP-B-01).
  "dist-contractor-items": def(
    "dist-contractor-items", "Contractor bill vs ERP consumption",
    [text("contractor", "Contractor"), text("project", "Project"), text("itemCode", "Item code"), num("billedQty", "Contractor billed qty"), num("consumedQty", "ERP consumed qty"), num("gap", "Gap"),
      pick("status", "Check", { "Billed more than consumed": "critical", OK: "good" }), text("id", "Key", { hidden: true })],
    { key: "gap", dir: "desc" }, "id",
    () => q`(
      SELECT k.contractor_id || '|' || k.project_id || '|' || k.item_code AS id, coalesce(c.name, k.contractor_id) AS contractor, coalesce(p.name, k.project_id) AS project, k.item_code AS "itemCode",
             k.billed AS "billedQty", k.consumed AS "consumedQty", k.billed - k.consumed AS gap, CASE WHEN k.billed > k.consumed THEN 'Billed more than consumed' ELSE 'OK' END AS status
      FROM (SELECT contractor_id, project_id, item_code, sum(billed) AS billed, sum(consumed) AS consumed
            FROM (SELECT contractor_id, project_id, item_code, qty AS billed, 0 AS consumed FROM dist_contractor_bill WHERE item_code IS NOT NULL AND qty IS NOT NULL
                  UNION ALL SELECT contractor_id, project_id, item_code, 0, consumed_qty FROM dist_consumption WHERE contractor_id IS NOT NULL) x GROUP BY 1, 2, 3) k
      LEFT JOIN dist_contractor c ON c.id = k.contractor_id LEFT JOIN dist_project p ON p.id = k.project_id) t`,
  ),
  // Retention by bill (page 10). "Claimable" is as the source dates it: the claimable rule itself is to confirm (guide section 4).
  "dist-retention": def(
    "dist-retention", "Retention by bill",
    [text("billNo", "Bill no", { href: "dist/bill" }), text("project", "Project"), pick("kind", "Kind"), lakh("amount", "Retention"),
      pick("status", "Status", { "Claimable – not claimed": "critical", "Claimable date not given": "warning", Claimed: "neutral", Released: "good" }),
      date("claimableFrom", "Claimable from"), date("claimedOn", "Claimed on"), date("releasedOn", "Released on"), text("id", "Key", { hidden: true })],
    { key: "amount", dir: "desc" }, "id",
    () => q`(
      SELECT r.id, r.bill_no AS "billNo", p.name AS project, r.kind, ${L(q`r.amount`)} AS amount, ${day(q`r.claimable_from`)} AS "claimableFrom", ${day(q`r.claimed_on`)} AS "claimedOn", ${day(q`r.released_on`)} AS "releasedOn",
             CASE WHEN r.released_on IS NOT NULL THEN 'Released' WHEN r.claimed_on IS NOT NULL THEN 'Claimed' WHEN r.claimable_from IS NULL THEN 'Claimable date not given'
                  WHEN r.claimable_from <= ${TODAY} THEN 'Claimable – not claimed' ELSE 'Not yet claimable' END AS status
      FROM dist_retention r LEFT JOIN dist_bill b ON b.bill_no = r.bill_no LEFT JOIN dist_project p ON p.id = b.project_id) t`,
  ),
  // Price variation notes raised (page 12): PV debit and credit notes.
  "dist-pv-notes": def("dist-pv-notes", "PV notes raised", NOTE_COLUMNS, { key: "date", dir: "desc" }, "id", () => notes(q`n.kind IN ('PV-CN', 'PV-DN')`)),
  // One bill's page (/dist/bill/<bill no>, scope key = the bill no): its follow-up log, allocation, notes and every change made on the website.
  "dist-bill-log": def(
    "dist-bill-log", "Follow-up log",
    [{ key: "at", label: "When", kind: "time" }, date("day", "Day"), text("by", "By"), pick("mode", "Mode"), text("contactPerson", "Who was met or called"), text("note", "What was said"),
      pick("stageFrom", "Stage from"), pick("stageTo", "Stage to"), text("nextAction", "Next action"), date("nextDate", "Next date"), int("id", "No")],
    { key: "id", dir: "desc" }, "id", // the serial number is the order of writing; two writes can share a millisecond
    ({ key }) => q`(
      SELECT l.id::int AS id, l.at, ${day(q`l.at AT TIME ZONE 'Asia/Kolkata'`)} AS "day", coalesce(${person("u")}, l.by_user_id) AS "by", l.mode, l.contact_person AS "contactPerson", l.note,
             l.stage_from AS "stageFrom", l.stage_to AS "stageTo", l.next_action AS "nextAction", ${day(q`l.next_date`)} AS "nextDate"
      FROM dist_followup_log l LEFT JOIN users u ON u.id = l.by_user_id WHERE l.bill_no = ${key ?? ""}::text) t`,
    10,
  ),
  "dist-bill-allocations": def(
    "dist-bill-allocations", "Receipts allocated to this bill",
    [date("date", "Receipt date"), text("refNo", "Ref no"), lakh("amount", "Allocated"), lakh("receipt", "Receipt"), text("id", "Allocation")],
    { key: "date", dir: "desc" }, "id",
    ({ key }) => q`(
      SELECT a.id, ${day(q`r.date`)} AS "date", r.ref_no AS "refNo", ${L(q`a.amount`)} AS amount, ${L(q`r.amount`)} AS receipt
      FROM dist_allocation a LEFT JOIN dist_receipt r ON r.id = a.receipt_id WHERE a.bill_no = ${key ?? ""}::text) t`,
    5,
  ),
  "dist-bill-notes": def("dist-bill-notes", "Credit and debit notes on this bill", NOTE_COLUMNS, { key: "date", dir: "desc" }, "id", ({ key }) => notes(q`n.bill_no = ${key ?? ""}::text`), 5),
  // Acceptance check 4: every write appears in dist_change with old and new value.
  "dist-bill-changes": def(
    "dist-bill-changes", "Changes made on the website",
    [{ key: "at", label: "When", kind: "time" }, date("day", "Day"), text("by", "By"), pick("field", "What"), text("oldValue", "Old"), text("newValue", "New"), int("id", "No")],
    { key: "id", dir: "desc" }, "id", // the serial number is the order of writing; two writes can share a millisecond
    ({ key }) => q`(
      SELECT c.id::int AS id, c.at, ${day(q`c.at AT TIME ZONE 'Asia/Kolkata'`)} AS "day", c."by", c.field,
             CASE WHEN c.field = 'owner_user_id' THEN coalesce(${person("o")}, c.old_value) ELSE c.old_value END AS "oldValue",
             CASE WHEN c.field = 'owner_user_id' THEN coalesce(${person("n")}, c.new_value) ELSE c.new_value END AS "newValue"
      FROM dist_change c LEFT JOIN users o ON c.field = 'owner_user_id' AND o.id = c.old_value LEFT JOIN users n ON c.field = 'owner_user_id' AND n.id = c.new_value
      WHERE c.tbl = 'dist_bill' AND c.key = ${key ?? ""}::text) t`,
    5,
  ),
  // The website's own log outside one bill (scope key = the dist_change "tbl" names, comma-separated): reminder mails sent and the
  // switch ("reminder,setting"), project HODs ("dist_project"), flags, rules. Ground rule 4: every change is logged and can be seen.
  "dist-changes": def(
    "dist-changes", "Log",
    [{ key: "at", label: "When", kind: "time" }, date("day", "Day"), text("by", "By"), pick("tbl", "Of"), text("key", "Which"), pick("field", "What"), text("oldValue", "Old"), text("newValue", "New"), int("id", "No")],
    { key: "id", dir: "desc" }, "id",
    ({ key }) => q`(
      SELECT c.id::int AS id, c.at, ${day(q`c.at AT TIME ZONE 'Asia/Kolkata'`)} AS "day", c."by", c.tbl, c.key, c.field,
             coalesce(${person("o")}, c.old_value) AS "oldValue", coalesce(${person("n")}, c.new_value) AS "newValue"
      FROM dist_change c LEFT JOIN users o ON c.field LIKE '%user_id' AND o.id = c.old_value LEFT JOIN users n ON c.field LIKE '%user_id' AND n.id = c.new_value
      WHERE c.tbl = ANY(string_to_array(${key ?? ""}::text, ','))) t`,
    5,
  ),
  // Red flags (/dist/flags, phase P2). Scope key "open" = every open flag, "closed" = done and waived, a user id = his open flags.
  // "Goes to" is the rule's own "on fail"; the audit remark is the latest one written on the flag (kept in dist_change).
  "dist-flags": def(
    "dist-flags", "Red flags",
    [int("id", "No"), pick("rule", "Rule"), text("message", "Flag"), text("project", "Project"), text("ref", "Of"), text("owner", "Owner"), pick("goesTo", "Goes to"), date("raised", "Raised"), int("age", "Days open"),
      pick("status", "Status", { Open: "critical", "Waived by the MD": "warning", Done: "good" }), text("auditRemark", "Audit remark"), text("closedBy", "Closed by"), date("closedOn", "Closed on")],
    { key: "age", dir: "desc" }, "id",
    ({ key }) => q`(
      SELECT f.id::int AS id, f.rule_code AS rule, f.message, coalesce(p.name, f.project_id) AS project, f.ref_key AS ref, ${person("u")} AS owner, r.on_fail AS "goesTo",
             ${day(q`f.raised_at AT TIME ZONE 'Asia/Kolkata'`)} AS raised, CASE WHEN f.status = 'open' THEN (${TODAY} - (f.raised_at AT TIME ZONE 'Asia/Kolkata')::date)::int END AS age,
             CASE f.status WHEN 'open' THEN 'Open' WHEN 'waived' THEN 'Waived by the MD' ELSE 'Done' END AS status, a.remark AS "auditRemark", f.closed_by AS "closedBy",
             ${day(q`f.closed_at AT TIME ZONE 'Asia/Kolkata'`)} AS "closedOn"
      FROM dist_flag f LEFT JOIN dist_project p ON p.id = f.project_id LEFT JOIN users u ON u.id = f.owner_user_id
      LEFT JOIN LATERAL (SELECT on_fail FROM dist_rule x WHERE x.code = f.rule_code AND x.status <> 'replaced' ORDER BY x.id DESC LIMIT 1) r ON true
      LEFT JOIN LATERAL (SELECT new_value AS remark FROM dist_change c WHERE c.tbl = 'dist_flag' AND c.key = f.id::text AND c.field = 'audit_remark' ORDER BY c.id DESC LIMIT 1) a ON true
      WHERE CASE ${key ?? ""}::text WHEN 'open' THEN f.status = 'open' WHEN 'closed' THEN f.status <> 'open' ELSE f.status = 'open' AND f.owner_user_id = ${key ?? ""}::text END) t`,
  ),
  // The DP rules (/dist/rules). Scope key "" = the rules in force, "replaced" = their earlier versions. "Is it running" says the same as lib/dist/rules.ts ruleState.
  "dist-rules": def(
    "dist-rules", "Rules",
    [text("code", "Code"), pick("topic", "Topic"), text("rule", "Rule"), text("onFail", "On fail"), text("days", "Days"), pick("status", "Status", { Approved: "good", Proposed: "warning", Off: "neutral", Replaced: "neutral" }),
      text("running", "Is it running"), int("openFlags", "Open flags"), date("givenOn", "Given on"), int("id", "Version no"), int("replacedBy", "Replaced by")],
    { key: "code", dir: "asc" }, "id",
    ({ key }) => q`(
      SELECT r.id, r.code, r.topic, r.rule, r.on_fail AS "onFail", initcap(r.status) AS status, ${day(q`r.given_on`)} AS "givenOn", r.replaced_by AS "replacedBy",
             CASE WHEN r.condition -> 'days' IS NOT NULL THEN coalesce(r.condition ->> 'days', 'To confirm' || coalesce(' (proposed ' || (r.condition ->> 'proposedDays') || ')', '')) END AS days,
             CASE WHEN r.status = 'replaced' THEN 'Replaced'
                  WHEN r.condition ->> 'enforced' IS NOT NULL THEN 'Enforced ' || (r.condition ->> 'enforced')
                  WHEN r.condition ->> 'needs' IS NOT NULL THEN 'Cannot run yet: needs ' || (r.condition ->> 'needs')
                  WHEN r.status = 'off' THEN 'Switched off' WHEN r.status <> 'approved' THEN 'Waiting for the MD''s approval'
                  WHEN r.condition -> 'days' IS NOT NULL AND r.condition ->> 'days' IS NULL THEN 'Days to confirm' ELSE 'Running' END AS running,
             (SELECT count(*) FROM dist_flag f WHERE f.rule_code = r.code AND f.status = 'open')::int AS "openFlags"
      FROM dist_rule r WHERE (${key ?? ""}::text = 'replaced') = (r.status = 'replaced')) t`,
  ),
  // Locations (page 15). Scope key "jmr" = JMR done but survey not done (DP-D-02), "nosup" = no HOD / supervisor (DP-D-03).
  "dist-locations": def(
    "dist-locations", "Locations",
    [text("project", "Project"), pick("state", "State"), text("locCode", "Location"), text("village", "Village"), yes("surveyDone", "Survey"), yes("jmrDone", "JMR"), yes("closed", "Physically closed"),
      text("supervisor", "HOD / supervisor"), text("id", "Key", { hidden: true })],
    { key: "project", dir: "asc" }, "id",
    ({ key }) => q`(
      SELECT l.id, coalesce(p.name, l.project_id) AS project, p.state, l.loc_code AS "locCode", l.village, l.survey_done AS "surveyDone", l.jmr_done AS "jmrDone", l.physically_closed AS closed,
             coalesce(${person("u")}, l.supervisor) AS supervisor
      FROM dist_location l LEFT JOIN dist_project p ON p.id = l.project_id LEFT JOIN users u ON u.id = l.supervisor_user_id
      WHERE CASE ${key ?? ""}::text WHEN 'jmr' THEN l.jmr_done AND NOT l.survey_done WHEN 'nosup' THEN coalesce(trim(l.supervisor), '') = '' AND l.supervisor_user_id IS NULL ELSE true END) t`,
  ),
} satisfies Record<string, SqlTableDef>;
