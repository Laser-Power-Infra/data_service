import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, SqlTableDef } from "./defs.ts";

// The enquiry create / edit pages' lists (app/enquiry/new, app/enquiry/edit/[docket]; laser-tender app/enquiries/**), 12-Dec-26.
// Registered in TABLES (defs.ts). Commercial: signed-in readers only (roles: []).

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });

export const ENQUIRY_WRITE_TABLES = {
  // "Created in the dashboard": laser-tender lib/enquiryRead.ts:100-116 (NEW_ENQUIRY_COLS, readNewEnquiries; there newest 500 only)
  "tq-enquiries-new": {
    name: "tq-enquiries-new",
    title: "Created in the dashboard",
    source: () => Prisma.sql`(
      SELECT docket_no AS "docket", party_name AS "party", to_char(enquiry_date, 'YYYY-MM-DD') AS "enquiryDate", email_subject AS "subject",
             enquiry_status AS "status", created_by AS "createdBy", to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "created",
             -- the mirror to Smartsheet is not switched on (not ported): every row made here reads "Not sent"
             CASE WHEN nullif(btrim(smartsheet_docket_no), '') IS NOT NULL THEN 'Also in Smartsheet as ' || smartsheet_docket_no
                  WHEN docket_no LIKE 'PENDING-%' THEN 'Not sent to Smartsheet (temporary docket)' WHEN mirrored_at IS NULL THEN 'Not in Smartsheet yet'
                  ELSE 'Sent to Smartsheet ' || to_char(mirrored_at AT TIME ZONE 'Asia/Kolkata', 'DD-Mon-YYYY HH24:MI') END AS "smartsheet"
      FROM enquiry WHERE master = 'dashboard' AND deleted_at IS NULL) t`,
    columns: [
      text("docket", "Docket", { copy: true }),
      text("party", "Party", { copy: true }),
      { key: "enquiryDate", label: "Enquiry date", kind: "day" },
      text("subject", "Subject"),
      text("status", "Status"),
      text("createdBy", "Created by"),
      { key: "created", label: "Created", kind: "time" },
      text("smartsheet", "Smartsheet"),
    ],
    defaultOrder: Prisma.sql`"created" DESC NULLS LAST`,
    defaultSort: { key: "created", dir: "desc" },
    tiebreak: Prisma.sql`"docket" DESC`,
    defaultSize: 25,
    roles: [],
  },
  // "Item lines" of one docket (scope.key = docket): laser-tender lib/enquiryWrite.ts:163 listItems, app/enquiries/[docket]/edit/page.tsx:142-172
  "tq-enquiry-lines": {
    name: "tq-enquiry-lines",
    title: "Item lines",
    source: ({ key }) => Prisma.sql`(
      SELECT id::int AS "id", '#' || id AS "line", party_item_name AS "partyItemName", propose_erp_item AS "proposedErpItem", qty::float8 AS "qty", unit,
             CASE WHEN master = 'dashboard' THEN 'Dashboard' ELSE 'Smartsheet ' || coalesce(item_list, '') || ' (read-only)' END AS "source", master
      FROM enquiry_item WHERE docket_no = ${key ?? ""} AND deleted_at IS NULL) t`,
    columns: [
      { key: "id", label: "Line no", kind: "number", format: "int", hidden: true },
      text("line", "Line"),
      text("partyItemName", "Party item name", { wrap: true }),
      text("proposedErpItem", "Proposed ERP item"),
      { key: "qty", label: "Qty", kind: "number", format: "plain" },
      text("unit", "Unit"),
      text("source", "Source"),
      { key: "master", label: "master", kind: "text", hidden: true },
    ],
    defaultOrder: Prisma.sql`"id" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 50,
    roles: [],
  },
} satisfies Record<string, SqlTableDef>;
