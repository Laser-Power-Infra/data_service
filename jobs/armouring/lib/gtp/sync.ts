// What the old app's "Sync" button did (laser-gtp-generation app/api/records/route.ts POST), as a step of the tender daily
// job (lib/tender/sync/daily.ts): new dockets and changed docket details, and the Real GTP list (now from the GTP sheet,
// lib/gtp/real-sheet.ts). The old app read the Sales Enquiry sheet itself; here the sheet is already synced into `enquiry`, so the
// dockets come from that table (same sheet, same four fields). Only the attachment list is still asked from Smartsheet.
import type { Db } from "../tender/sql.ts";
import config from "../tender/sync/sheets.config.json" with { type: "json" };
import { replaceRealGtpsFromSheet, type RealGtp } from "./real-sheet.ts";

/** Sales Enquiry 3: the sheet the tender sync fills `enquiry` from (enquiry.source_sheet_id). */
export const SALES_ENQUIRY_SHEET = config.smartsheet.find((s) => s.kind === "sales_enquiry")!.sheetId;

// The Sales Enquiry rows this app synced from Smartsheet ($1 = the sheet id). Dashboard-made enquiries (no Smartsheet row) are not dockets yet.
const FROM_ENQUIRY = `FROM enquiry e WHERE e.source_sheet_id = $1::bigint AND e.smartsheet_row_id IS NOT NULL AND btrim(e.docket_no) <> ''`;
// The old app stored a missing cell as '' (String(cell ?? "")).
const FIELDS = `coalesce(e.utility, ''), coalesce(e.party_name, ''), coalesce(e.project_name, ''), coalesce(e.enquiry_tender_no, '')`;
const UTC_NOW = `(now() AT TIME ZONE 'UTC')`; // "updatedAt" is a timestamp without zone holding UTC, as Prisma writes it

/** Adds the dockets the GTP list does not have yet and updates utility, party, project name and tender no. where they changed. */
export async function syncDockets(db: Db, sheetId: string): Promise<{ created: number; updated: number }> {
  const updated = await db.query(
    `UPDATE gtp_docket d SET "utility" = v.utility, "partyName" = v.party, "projectRefNo" = v.project, "enquiryTenderNo" = v.tender, "updatedAt" = ${UTC_NOW}
     FROM (SELECT btrim(e.docket_no) AS docket, coalesce(e.utility, '') AS utility, coalesce(e.party_name, '') AS party, coalesce(e.project_name, '') AS project, coalesce(e.enquiry_tender_no, '') AS tender ${FROM_ENQUIRY}) v
     WHERE btrim(d."docketNumber") = v.docket AND (d."utility", d."partyName", d."projectRefNo", d."enquiryTenderNo") IS DISTINCT FROM (v.utility, v.party, v.project, v.tender)
     RETURNING d."id"`,
    [sheetId],
  );
  const created = await db.query(
    `INSERT INTO gtp_docket ("id", "docketNumber", "utility", "partyName", "projectRefNo", "enquiryTenderNo", "updatedAt")
     SELECT DISTINCT ON (btrim(e.docket_no)) gen_random_uuid()::text, btrim(e.docket_no), ${FIELDS}, ${UTC_NOW} ${FROM_ENQUIRY}
       AND NOT EXISTS (SELECT 1 FROM gtp_docket d WHERE btrim(d."docketNumber") = btrim(e.docket_no))
     RETURNING "id"`,
    [sheetId],
  );
  return { created: created.rows.length, updated: updated.rows.length };
}

export interface GtpSyncResult { status: "ok" | "partial" | "failed"; reason?: string; created?: number; updated?: number; realGtps?: number }

/**
 * The daily step. `readSheet` reads the Real GTP sheet (lib/gtp/real-sheet.ts readRealGtpSheet: Drive links by docket, user
 * 15-Dec-26; the Smartsheet attachment list it replaces was wrong). Its failure does not stop the docket sync, and keeps the old list.
 */
export async function runGtpSync(db: Db, readSheet: () => Promise<RealGtp[]>): Promise<GtpSyncResult> {
  const dockets = await syncDockets(db, SALES_ENQUIRY_SHEET);
  try {
    return { status: "ok", ...dockets, realGtps: (await replaceRealGtpsFromSheet(db, await readSheet())).listed };
  } catch (err) {
    return { status: "partial", ...dockets, reason: `Dockets synced, but the Real GTP list was not refreshed from the GTP sheet: ${err instanceof Error ? err.message : String(err)}` };
  }
}
