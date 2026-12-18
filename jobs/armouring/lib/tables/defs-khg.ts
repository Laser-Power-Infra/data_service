// Cable mfg unit new – the KHG website database (schema khg, the MD's khg-website-db.sh of 14-Dec-26), loaded from the
// Capital Goods Vendor Master by npm run khg:sync. Read only here: no approve, send or edit (MD rule: nothing goes to a
// vendor without his word; the sheet stays the source of truth). Admin and directors only; the Capital goods purchase tables also "capgoods".
// Tables scoped by vendor tab take `scope.key` = tab names joined by "|" (blank = every tab).
import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, SqlTableDef, TableScope } from "./defs.ts";
import { KHG_LAYOUT_TABLES, KHG_SITE_TABLES } from "./defs-khg-sites.ts";

const ROLES = ["admin", "director"] as const;
const def = (d: Omit<SqlTableDef, "roles">): SqlTableDef => ({ ...d, roles: ROLES });
// The Capital goods purchase page (/kgp/khg-unit/capital-goods) also opens to the view-only "capgoods" login (Puja, 14-Dec-26):
// only the tables that page shows. Every other KHG table stays admin and directors.
export const KHG_PURCHASE_ROLES = [...ROLES, "capgoods"] as const;
const purchase = (d: Omit<SqlTableDef, "roles">): SqlTableDef => ({ ...d, roles: KHG_PURCHASE_ROLES });
const tabs = (s: TableScope) => s.key ?? "";
/** Vendors listed in the scope's tabs (all vendors when the scope is blank). */
const inTabs = (s: TableScope) =>
  Prisma.sql`(${tabs(s)} = '' OR EXISTS (SELECT 1 FROM khg.vendor_listing l2 JOIN khg.vendor_category c2 USING (category_id)
              WHERE l2.vendor_id = v.vendor_id AND c2.tab_name = ANY(string_to_array(${tabs(s)}, '|'))))`;
const istDay = (col: string) => Prisma.raw(`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`);

const REPLY_TONES = { Replied: "good", "Awaiting reply": "warning", Bounced: "critical", "Not applicable": "neutral" } as const;

export const KHG_TABLES = {
  "khg-items": purchase({
    name: "khg-items",
    title: "Purchase / service items (vendor tabs)",
    source: () => Prisma.sql`(SELECT tab_name AS tab, grp AS "group", vendors::int, mailed::int, replied::int, coalesce(note, '') AS note FROM khg.v_item_tiles) t`,
    columns: [
      { key: "tab", label: "Vendor tab", kind: "text" },
      { key: "group", label: "Group", kind: "text" },
      { key: "vendors", label: "Vendors", kind: "number", format: "int" },
      { key: "mailed", label: "Mailed", kind: "number", format: "int" },
      { key: "replied", label: "Replied", kind: "number", format: "int" },
      { key: "note", label: "Note", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"vendors" DESC`,
    defaultSort: { key: "vendors", dir: "desc" },
    tiebreak: Prisma.sql`"tab" ASC`,
    defaultSize: 25,
  }),
  "khg-vendors": purchase({
    name: "khg-vendors",
    title: "Vendors",
    source: (s) => Prisma.sql`(
      SELECT l.listing_id::text AS id, v.company, c.tab_name AS tab, coalesce(v.city, '') AS city, coalesce(v.state, '') AS state,
             khg.region_of(v.state, v.country)::text AS region, coalesce(v.phone, '') AS phone, coalesce(v.email, '') AS email,
             coalesce(l.what_they_make, '') AS makes, coalesce(l.priority, '') AS priority, coalesce(l.status, '') AS status,
             l.added_by::text AS "addedBy", EXISTS (SELECT 1 FROM khg.mail_log m WHERE m.vendor_id = v.vendor_id) AS mailed,
             EXISTS (SELECT 1 FROM khg.mail_log m WHERE m.vendor_id = v.vendor_id AND m.reply_status = 'Replied') AS replied
      FROM khg.vendor_listing l JOIN khg.vendor v USING (vendor_id) JOIN khg.vendor_category c USING (category_id)
      WHERE c.excluded_of IS NULL AND (${tabs(s)} = '' OR c.tab_name = ANY(string_to_array(${tabs(s)}, '|')))) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "company", label: "Company", kind: "text" },
      { key: "tab", label: "Vendor tab", kind: "text" },
      { key: "city", label: "City", kind: "text" },
      { key: "state", label: "State", kind: "text" },
      { key: "region", label: "Region", kind: "text" },
      { key: "makes", label: "Makes / does", kind: "text" },
      { key: "phone", label: "Phone", kind: "text", format: "phone" },
      { key: "email", label: "Email", kind: "text" },
      { key: "priority", label: "Priority", kind: "text" },
      { key: "status", label: "Status in sheet", kind: "text" },
      { key: "mailed", label: "Mailed", kind: "bool" },
      { key: "replied", label: "Replied", kind: "bool" },
      { key: "addedBy", label: "Added by", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"company" ASC`,
    defaultSort: { key: "company", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-mails": purchase({
    name: "khg-mails",
    title: "Mails sent (Mail Log)",
    source: (s) => Prisma.sql`(
      SELECT m.sno::text AS id, ${istDay("m.first_mail_at")} AS day, m.first_mail_at AS "sentAt", m.company, m.sent_to AS "sentTo", m.mail_type AS "mailType",
             m.status, m.reply_status::text AS reply, m.reply_at AS "replyAt", coalesce(r.name, '') AS requirement, coalesce(ps.name, '') AS site
      FROM khg.v_mail m LEFT JOIN khg.requirement r USING (requirement_id) LEFT JOIN khg.plant_site ps ON ps.code = r.plant_site
      LEFT JOIN khg.vendor v ON v.vendor_id = m.vendor_id
      WHERE ${tabs(s)} = '' OR (m.vendor_id IS NOT NULL AND ${inTabs(s)})) t`,
    columns: [
      { key: "id", label: "S.No", kind: "text", hidden: true },
      { key: "day", label: "Sent on", kind: "day" },
      { key: "sentAt", label: "Sent at", kind: "time" },
      { key: "company", label: "Company", kind: "text" },
      { key: "sentTo", label: "Sent to", kind: "text" },
      { key: "mailType", label: "Mail type", kind: "text" },
      { key: "requirement", label: "Requirement", kind: "text" },
      { key: "site", label: "Plant / site", kind: "text" },
      { key: "status", label: "Status", kind: "text", tones: { Sent: "good", Failed: "critical" } },
      { key: "reply", label: "Reply", kind: "text", tones: REPLY_TONES },
      { key: "replyAt", label: "Replied at", kind: "time" },
    ],
    defaultOrder: Prisma.sql`"sentAt" DESC NULLS LAST`,
    defaultSort: { key: "sentAt", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 25,
  }),
  "khg-offers": purchase({
    name: "khg-offers",
    title: "Offers (RFQ vendors)",
    source: () => Prisma.sql`(
      SELECT r.gmail_thread_id AS id, m.company, m.mail_type AS "mailType", coalesce(r.our_status, '') AS status, r.offer_price::float8 AS price,
             coalesce(r.delivery_period, '') AS delivery, coalesce(r.payment_terms, '') AS payment, coalesce(r.representative, '') AS representative,
             coalesce(r.next_action, '') AS "nextAction", ${istDay("r.updated_on")} AS updated,
             (SELECT count(*)::int FROM khg.quotation q WHERE q.gmail_thread_id = r.gmail_thread_id) AS quotations
      FROM khg.rfq_vendor r JOIN khg.mail_log m USING (gmail_thread_id)) t`,
    columns: [
      { key: "id", label: "Thread", kind: "text", hidden: true },
      { key: "company", label: "Company", kind: "text" },
      { key: "mailType", label: "RFQ", kind: "text" },
      { key: "status", label: "Our status", kind: "text" },
      { key: "price", label: "Offer Rs (ex-GST)", kind: "number", format: "int" },
      { key: "delivery", label: "Delivery", kind: "text" },
      { key: "payment", label: "Payment terms", kind: "text" },
      { key: "representative", label: "Representative", kind: "text" },
      { key: "nextAction", label: "Next action", kind: "text" },
      { key: "quotations", label: "Quotation files", kind: "number", format: "int" },
      { key: "updated", label: "Updated", kind: "day" },
    ],
    defaultOrder: Prisma.sql`"updated" DESC NULLS LAST`,
    defaultSort: { key: "updated", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-compare": purchase({
    name: "khg-compare",
    title: "Compare – rate per piece",
    source: () => Prisma.sql`(
      SELECT coalesce(requirement, '') || ' · ' || item || ' · ' || company AS id, coalesce(requirement, '') AS requirement, item, company, qty::float8 AS qty,
             rate_each::float8 AS rate, price_rank::int AS rank, offers::int AS offers,
             CASE WHEN offers = 1 THEN 'Only offer' WHEN price_rank = 1 THEN 'Lowest' WHEN price_rank = offers THEN 'Highest' ELSE 'Between' END AS band,
             coalesce(delivery_period, '') AS delivery, coalesce(payment_terms, '') AS payment
      FROM khg.v_compare) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "requirement", label: "Requirement", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "company", label: "Company", kind: "text" },
      { key: "qty", label: "Qty", kind: "number", format: "plain" },
      { key: "rate", label: "Rate each Rs (ex-GST)", kind: "number", format: "int" },
      { key: "rank", label: "Rank (1 = lowest)", kind: "number", format: "int" },
      { key: "band", label: "Price", kind: "text", tones: { Lowest: "good", Highest: "critical", Between: "warning", "Only offer": "neutral" } },
      { key: "delivery", label: "Delivery", kind: "text" },
      { key: "payment", label: "Payment terms", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"item" ASC, "rank" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-pending": purchase({
    name: "khg-pending",
    title: "Pending items",
    source: () => Prisma.sql`(
      SELECT p.pending_id AS id, substr(p.pending_id, 2)::int AS no, p.title, p.ptype::text AS type, p.status::text AS status,
             coalesce(p.md_decision::text, '') AS decision, coalesce(p.send_choice::text, '') AS channel, p.needs_md_input AS "needsMd",
             coalesce(r.name, '') AS requirement, coalesce(v.company, '') AS vendor, ${istDay("p.updated_on")} AS updated,
             (p.status = 'Open' AND (p.md_decision IS NULL OR p.md_decision IN ('REDRAFT','REDRAFT WITH MD SUGGESTION'))) AS "forMd"
      FROM khg.pending_item p LEFT JOIN khg.requirement r USING (requirement_id) LEFT JOIN khg.vendor v USING (vendor_id)) t`,
    columns: [
      { key: "id", label: "ID", kind: "text" },
      { key: "no", label: "No", kind: "number", hidden: true },
      { key: "title", label: "Pending item", kind: "text" },
      { key: "type", label: "Type", kind: "text" },
      { key: "status", label: "Status", kind: "text", tones: { Open: "warning", "Waiting for vendor": "accent", Sent: "good", Done: "good", Dropped: "neutral" } },
      { key: "forMd", label: "Needs the MD", kind: "bool" },
      { key: "needsMd", label: "MD input in draft", kind: "bool" },
      { key: "decision", label: "MD decision", kind: "text" },
      { key: "channel", label: "Channel (MD)", kind: "text" },
      { key: "requirement", label: "Requirement", kind: "text" },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "updated", label: "Updated", kind: "day" },
    ],
    defaultOrder: Prisma.sql`"no" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-checklist": purchase({
    name: "khg-checklist",
    title: "MD checklist",
    source: () => Prisma.sql`(
      SELECT item_id AS id, part::text AS part, item, coalesce(subject, '') AS subject, to_char(item_date, 'YYYY-MM-DD') AS day, ticked, coalesce(note, '') AS note
      FROM khg.md_checklist) t`,
    columns: [
      { key: "id", label: "ID", kind: "text" },
      { key: "part", label: "Part", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "subject", label: "Subject", kind: "text" },
      { key: "day", label: "Date", kind: "day" },
      { key: "ticked", label: "Ticked (MD)", kind: "bool" },
      { key: "note", label: "Note", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"day" DESC, "id" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-quotations": purchase({
    name: "khg-quotations",
    title: "Quotation files",
    source: () => Prisma.sql`(
      SELECT q.quotation_id::text AS id, m.company, m.mail_type AS "mailType", coalesce(q.file_name, '') AS file, coalesce(q.file_link, '') AS link,
             ${istDay("q.received_on")} AS day, coalesce(q.from_addr, '') AS "from"
      FROM khg.quotation q JOIN khg.mail_log m USING (gmail_thread_id)) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "company", label: "Company", kind: "text" },
      { key: "mailType", label: "RFQ", kind: "text" },
      { key: "file", label: "File", kind: "text" },
      { key: "link", label: "Drive link", kind: "text", link: true },
      { key: "day", label: "Received", kind: "day" },
      { key: "from", label: "From", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"day" DESC NULLS LAST`,
    defaultSort: { key: "day", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-requirements": purchase({
    name: "khg-requirements",
    title: "Requirements (RFQs)",
    source: () => Prisma.sql`(
      SELECT r.requirement_id::text AS id, r.name, coalesce(r.mail_type, '') AS "mailType", coalesce(ps.name, 'Not set') AS site, coalesce(to_char(r.quotes_due, 'YYYY-MM-DD'), '') AS due,
             r.on_hold AS "onHold", (SELECT count(*)::int FROM khg.mail_log m WHERE m.requirement_id = r.requirement_id) AS mails,
             (SELECT count(*)::int FROM khg.mail_log m WHERE m.requirement_id = r.requirement_id AND m.reply_status = 'Replied') AS replies
      FROM khg.requirement r LEFT JOIN khg.plant_site ps ON ps.code = r.plant_site) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "name", label: "Requirement", kind: "text" },
      { key: "mailType", label: "Mail type", kind: "text" },
      { key: "site", label: "Plant / site", kind: "text", tones: { "Not set": "warning" } },
      { key: "due", label: "Quotes due", kind: "day" },
      { key: "onHold", label: "On hold", kind: "bool" },
      { key: "mails", label: "Mails", kind: "number", format: "int" },
      { key: "replies", label: "Replies", kind: "number", format: "int" },
    ],
    defaultOrder: Prisma.sql`"mails" DESC`,
    defaultSort: { key: "mails", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-engineers": def({
    name: "khg-engineers",
    title: "Extruder service engineers",
    source: () => Prisma.sql`(
      SELECT engineer_id::text AS id, name, coalesce(city, '') AS city, coalesce(last_company, '') AS company, coalesce(skills, '') AS skills,
             coalesce(experience, '') AS experience, coalesce(fit, '') AS fit, added_by::text AS "addedBy"
      FROM khg.service_engineer) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "name", label: "Name", kind: "text" },
      { key: "city", label: "City", kind: "text" },
      { key: "company", label: "Current / last company", kind: "text" },
      { key: "skills", label: "Skills (as stated)", kind: "text" },
      { key: "experience", label: "Experience", kind: "text" },
      { key: "fit", label: "Fit for our job", kind: "text" },
      { key: "addedBy", label: "Added by", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"name" ASC`,
    defaultSort: { key: "name", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-calls-due": def({
    name: "khg-calls-due",
    title: "Calls due",
    source: () => Prisma.sql`(
      SELECT call_id AS id, company, coalesce(contact_person, '') AS contact, coalesce(phone, '') AS phone, rfq, mail_sent_to AS "sentTo",
             to_char(first_mail_on, 'YYYY-MM-DD') AS "firstMail", coalesce(to_char(reminder_sent_on, 'YYYY-MM-DD'), '') AS reminder,
             days_since_last_mail::int AS days, why_on_list AS why, coalesce(last_call_result::text, '') AS "lastResult", (phone IS NOT NULL AND phone <> '') AS "hasPhone"
      FROM khg.v_calls_due) t`,
    columns: [
      { key: "id", label: "Call ID", kind: "text", hidden: true },
      { key: "company", label: "Company", kind: "text" },
      { key: "contact", label: "Contact", kind: "text" },
      { key: "phone", label: "Phone", kind: "text", format: "phone" },
      { key: "hasPhone", label: "Has phone", kind: "bool" },
      { key: "rfq", label: "RFQ", kind: "text" },
      { key: "sentTo", label: "Mail sent to", kind: "text" },
      { key: "firstMail", label: "First mail", kind: "day" },
      { key: "reminder", label: "Reminder sent", kind: "day" },
      { key: "days", label: "Days since last mail", kind: "number", format: "int" },
      { key: "why", label: "Why on list", kind: "text" },
      { key: "lastResult", label: "Last call result", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"days" DESC`,
    defaultSort: { key: "days", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-not-responding": def({
    name: "khg-not-responding",
    title: "Not responding (3 or more times)",
    source: () => Prisma.sql`(
      SELECT gmail_thread_id AS id, company, rfq, sent_to AS "sentTo", times_not_responding::int AS times, ${istDay("last_call_on")} AS "lastCall"
      FROM khg.v_not_responding) t`,
    columns: [
      { key: "id", label: "Call ID", kind: "text", hidden: true },
      { key: "company", label: "Company", kind: "text" },
      { key: "rfq", label: "RFQ", kind: "text" },
      { key: "sentTo", label: "Mail sent to", kind: "text" },
      { key: "times", label: "Times not responding", kind: "number", format: "int" },
      { key: "lastCall", label: "Last call", kind: "day" },
    ],
    defaultOrder: Prisma.sql`"times" DESC`,
    defaultSort: { key: "times", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "khg-call-log": def({
    name: "khg-call-log",
    title: "Call log",
    source: () => Prisma.sql`(
      SELECT c.call_log_id::text AS id, c.logged_at AS at, ${istDay("c.logged_at")} AS day, m.company, m.mail_type AS rfq, coalesce(c.phone_called, '') AS phone,
             c.result::text AS result, coalesce(to_char(c.promised_date, 'YYYY-MM-DD'), '') AS promised, coalesce(c.vendor_said, '') AS said, c.called_by AS "by"
      FROM khg.call_log c JOIN khg.mail_log m USING (gmail_thread_id)) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "Logged at", kind: "time" },
      { key: "company", label: "Company", kind: "text" },
      { key: "rfq", label: "RFQ", kind: "text" },
      { key: "phone", label: "Phone called", kind: "text", format: "phone" },
      { key: "result", label: "Result", kind: "text", tones: { "Not responding": "critical", "Quotation sent": "good", "Quotation promised": "good" } },
      { key: "promised", label: "Promised / call back", kind: "day" },
      { key: "said", label: "What the vendor said", kind: "text" },
      { key: "by", label: "Called by", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 25,
  }),
  "khg-alerts": def({
    name: "khg-alerts",
    title: "Alerts",
    source: () => Prisma.sql`(SELECT alert_id::text AS id, at, ${istDay("at")} AS day, atype AS type, message, source FROM khg.alert) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "Time", kind: "time" },
      { key: "type", label: "Type", kind: "text" },
      { key: "message", label: "Alert", kind: "text" },
      { key: "source", label: "Source", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 25,
  }),
  ...KHG_SITE_TABLES,
  ...KHG_LAYOUT_TABLES,
};

export const KHG_TABLE_NAMES = Object.keys(KHG_TABLES) as (keyof typeof KHG_TABLES)[];
export type { ColumnDef };
