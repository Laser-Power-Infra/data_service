// The costing sheet refresh (laser-tender lib/costing.ts:296-430 refreshCostingData, its app/api/costing/refresh and step 1 of its
// nightly run-costing-scan.cmd): each docket's costing attachment link, read from two Google Sheets, into
// "SmartsheetTender"."attachmentUrl". That is all the refresh ever changed there: its Excel reader (lib/costing.ts:46
// getCostingDetails) is called by nothing, and CVA value, item name, tender qty, price basis and the raw-material rates came from
// the office parsing queue (app/api/costing/parsed), which is not ported.
// laser-tender wrote through its whole-record upsert (services/databaseSmartsheetService.js:434), which also re-saved the e-mail,
// contact and Reverse Auction it had just read; here only attachmentUrl is written, so no person-edited field is touched.
import type { Db } from "../sql.ts";
import { fetchTab } from "./gsheets.ts";

// laser-tender lib/costing.ts:6-10
export const COSTING_SHEET = { spreadsheetId: "1m1ECaxiGYmQrvSPYOBov5YYFq8G-mVNMdPWvGcSfoHs", tab: "TENDER COSTING ATTACHMENT" };
export const UPLOAD_SHEET = { spreadsheetId: "1FK1t7FeAjQ3v4saIxJUS-5KbE6YlQv-8WFQCBRuaxDQ", tab: "Cost" };
export const COSTING_JOB = "costing:attachments";

/** laser-tender lib/costing.ts:12. "ENQ-12345" -> "12345"; digits alone as they are; else the first 4-6 digit run. */
export function extractNumericDocket(docketStr: string | null | undefined): string | null {
  if (!docketStr || docketStr.trim() === "" || docketStr.trim() === "-") return null;
  const prefixMatch = docketStr.match(/(?:ENQ|ENG|ENC|FNO)[-_](\d+)/i);
  if (prefixMatch) return prefixMatch[1];
  const pureNum = docketStr.trim();
  if (/^\d+$/.test(pureNum)) return pureNum;
  return docketStr.match(/(\d{4,6})/)?.[1] ?? null;
}

const cell = (row: unknown[] | undefined, i: number) => (row && i < row.length ? String(row[i] ?? "") : "");

/**
 * laser-tender lib/costing.ts:326-381. Numeric docket -> link. Main tab: columns found by header ("docketno", "attachmenturl",
 * spaces and case ignored), a repeated docket keeps its last row. Upload tab ("Cost"): docket in column C, link in column D,
 * used only for a docket the main tab does not have, its first row kept.
 */
export function costingLinks(main: unknown[][], upload: unknown[][] = []): Map<string, string> {
  const links = new Map<string, string>();
  if (main.length < 2) return links; // lib/costing.ts:324: nothing is matched without the main tab, the upload tab included
  const headers = main[0].map((h) => String(h).trim().toLowerCase().replace(/\s+/g, ""));
  const docketIdx = headers.indexOf("docketno");
  const urlIdx = headers.indexOf("attachmenturl");
  if (docketIdx === -1 || urlIdx === -1) throw new Error(`"${COSTING_SHEET.tab}" has no "docketno" / "attachmenturl" column`);
  for (const row of main.slice(1)) {
    const url = cell(row, urlIdx).trim();
    if (!cell(row, docketIdx) || !url || url === "-") continue;
    const docket = extractNumericDocket(cell(row, docketIdx));
    if (docket) links.set(docket, url);
  }
  for (const row of upload.slice(1)) {
    if (!row || row.length < 4) continue;
    const url = cell(row, 3).trim();
    if (!cell(row, 2).trim() || !url || url === "-") continue;
    const docket = extractNumericDocket(cell(row, 2).trim());
    if (docket && !links.has(docket)) links.set(docket, url);
  }
  return links;
}

export interface CostingRefreshResult { success: boolean; error?: string; dryRun?: boolean; total: number; matched: number; written: number; uploadSheet: "ok" | "failed" }

/**
 * laser-tender lib/costing.ts:408 refreshCostingData. A docket found in the sheets gets its link, replacing what was there
 * (an office file path too, as there); a docket not found keeps what it has. `matched` = dockets with an attachment afterwards,
 * as laser-tender counted. The main tab not read = failed, nothing written; the upload tab not read = the main tab alone, as there.
 * Rows are only updated: the Smartsheet refresh and the allocation make the "SmartsheetTender" rows.
 */
export async function runCostingRefresh(db: Db, opts: { dryRun?: boolean; fetch?: typeof fetchTab } = {}): Promise<CostingRefreshResult> {
  const { dryRun = false, fetch = fetchTab } = opts;
  const started = new Date();
  const result: CostingRefreshResult = { success: false, dryRun: dryRun || undefined, total: 0, matched: 0, written: 0, uploadSheet: "ok" };
  try {
    const main = await fetch(COSTING_SHEET.spreadsheetId, COSTING_SHEET.tab);
    const upload = await fetch(UPLOAD_SHEET.spreadsheetId, UPLOAD_SHEET.tab).catch((e) => {
      result.uploadSheet = "failed";
      console.warn(`[CostingRefresh] "${UPLOAD_SHEET.tab}" not read: ${e instanceof Error ? e.message : e}`);
      return [] as unknown[][];
    });
    const links = costingLinks(main, upload);
    const { rows } = await db.query(`SELECT id, "docketNumber", "attachmentUrl" FROM "SmartsheetTender" WHERE "docketNumber" IS NOT NULL`);
    const changes: { id: string; url: string }[] = [];
    for (const r of rows as { id: string; docketNumber: string; attachmentUrl: string | null }[]) {
      const docket = extractNumericDocket(r.docketNumber);
      const url = docket ? links.get(docket) : undefined;
      if (url || r.attachmentUrl) result.matched++;
      if (url && url !== r.attachmentUrl) changes.push({ id: r.id, url });
    }
    result.total = rows.length;
    result.written = changes.length;
    if (!dryRun) {
      for (let i = 0; i < changes.length; i += 2000) {
        await db.query(
          `UPDATE "SmartsheetTender" t SET "attachmentUrl" = x.url, "lastSyncedAt" = now(), "updatedAt" = now()
             FROM jsonb_to_recordset($1::jsonb) AS x(id text, url text) WHERE t.id = x.id`,
          [JSON.stringify(changes.slice(i, i + 2000))],
        );
      }
      await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written,message) VALUES ($1,$2,now(),true,$3,$4,$5)", [
        COSTING_JOB, started, links.size, changes.length, result.uploadSheet === "failed" ? `"${UPLOAD_SHEET.tab}" not read; main tab only` : null,
      ]);
    }
    result.success = true;
    console.log(`[CostingRefresh] ${links.size} links read, ${result.matched}/${result.total} dockets with an attachment, ${changes.length} ${dryRun ? "would change" : "changed"}`);
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
    console.error(`[CostingRefresh] FAILED: ${result.error}`);
    if (!dryRun) await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [COSTING_JOB, started, result.error.slice(0, 500)]).catch(() => {});
  }
  return result;
}
