// The AI costing as a Google Sheet (Puja, 15-Dec-26): the costing team's format (team-format.ts) written as tabs of one Google Sheet,
// made on the first open of each run and kept (costing_run.drive_file_id = "<spreadsheet>#gid=<tab>"). Every Laser user may view it;
// admin and management (Puja, Deepakji, Devesh ji, Akshat ji) edit, through the folder's access.
// Needs: the app's Google service account as an editor of the costing spreadsheet (COSTING_SHEETS_SPREADSHEET_ID overrides the default).
import { google } from "googleapis";
import type { Db } from "../sql.ts";
import { readCostingRuns } from "./run.ts";
import { teamFormatWorkbook } from "./team-format.ts";

export const DEFAULT_EDITORS = ["puja.agarwal@laserpowerinfra.com", "deepak@laserpowerinfra.com", "devesh@laserpowerinfra.com", "akshat@laserpowerinfra.com"];
const DOMAIN = "laserpowerinfra.com";
const sheetUrl = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`;

export const driveAccount = () => (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ? process.env.COSTING_DRIVE_USER?.trim() || process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL : process.env.TENDER_GOOGLE_CLIENT_EMAIL) ?? "";


export type SheetResult = { url: string } | { error: string; xlsx?: Buffer; name?: string };

/** The run's Google Sheet, made now if it has none. Without Drive set up: the team-format workbook to download, and why. */
// Service accounts have no Drive storage (Google refuses their uploads), so the sheets are tabs of ONE Google Sheet that Puja owns
// ("AI Costing Sheets - Laser", in her folder, the app's account an editor): each run adds its two tabs, "<docket> R<rev>" (AUTO
// CALCULATION SHEET) and "<docket> R<rev> L" (layer-wise Sheet1), written with their formulas. Puja, 15-Dec-26.
const TEMPLATE = () => process.env.COSTING_TEMPLATE_SPREADSHEET_ID?.trim() || "1d-lYhN_MkvlNAlK1aiv4lAav9g6LhXzfdFpZ8W9UoPY";
const MASTER = () => process.env.COSTING_SHEETS_SPREADSHEET_ID?.trim() || "171GssM60bMr_Z1Gd5bJliB4tRCSR91rHkROqIE4Xwnk";
/** Raised when the format changes: tabs made by an older format are written again on their next open. */
const FORMAT = "v5";
const tabUrl = (held: string) => { const [id, rest] = held.split("#gid="); const gid = rest?.split("#")[0]; return gid ? `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}` : sheetUrl(id); };

function sheetsClient() {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || process.env.TENDER_GOOGLE_CLIENT_EMAIL;
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || process.env.TENDER_GOOGLE_PRIVATE_KEY)?.replace(/\\n/g, "\n");
  const subject = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ? process.env.COSTING_DRIVE_USER?.trim() || undefined : undefined;
  if (!email || !key) return null;
  const auth = new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/drive"], subject });
  return { sheets: google.sheets({ version: "v4", auth }), drive: google.drive({ version: "v3", auth }) };
}

/** An ExcelJS sheet as rows for the Sheets API: formulas as "=...", dates as YYYY-MM-DD, the AUTO tab's name swapped for the new one. */
function grid(ws: import("exceljs").Worksheet, swap: [string, string][]): (string | number)[][] {
  const out: (string | number)[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    const cells: (string | number)[] = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      const v = cell.value as unknown;
      let x: string | number = "";
      if (v && typeof v === "object" && "formula" in (v as object)) {
        x = "=" + String((v as { formula: string }).formula);
        for (const [from, to] of swap) x = x.split(from).join(to);
      } else if (v instanceof Date) x = v.toISOString().slice(0, 10);
      else if (typeof v === "number" || typeof v === "string") x = v;
      else if (v != null && typeof v === "object" && "result" in (v as object)) x = String((v as { result: unknown }).result ?? "");
      cells[c - 1] = x;
    });
    out[r - 1] = Array.from(cells, (x) => x ?? "");
  });
  return Array.from(out, (x) => x ?? []);
}

/** The run's tab in the costing Google Sheet, made now if it has none. Without Google access: the team-format workbook to download. */
export async function costingDriveSheet(db: Db, runId: string): Promise<SheetResult> {
  const held = (await db.query("SELECT drive_file_id, docket_no, revision FROM costing_run WHERE id::text = $1", [runId])).rows[0];
  if (!held) return { error: "Costing run not found" };
  if (held.drive_file_id && String(held.drive_file_id).endsWith(`#${FORMAT}`)) return { url: tabUrl(held.drive_file_id) };
  const [run] = await readCostingRuns(db, "id", runId);
  const { buffer } = await teamFormatWorkbook(run);
  const name = `${run.docket_no}_Costing_Claude R${run.revision}`;
  const g = sheetsClient();
  if (!g) return { error: "No Google service account is set: the sheet is downloaded instead", xlsx: buffer, name };
  try {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const { itemNotes, docketNotes } = await teamFormatWorkbook(run);
    // the costing sheet naming rule (LASER_Costing_Instructions_Summary §4): ENQ-<docket>_Costing_Claude, plus the revision
    const base = `${run.docket_no}_Costing_Claude R${run.revision}`.slice(0, 95);
    const id = MASTER();
    // The team's own sheet (Puja, 16-Dec-26: "open one existing cost format, the lines, borders and formulas the same"): the template
    // spreadsheet's AUTO CALCULATION tab (Touhid's Costing_22345 converted to Google Sheets) is copied, its item row repeated per line.
    const tpl = await g.sheets.spreadsheets.get({ spreadsheetId: TEMPLATE(), fields: "sheets.properties" });
    const tplAuto = (tpl.data.sheets ?? []).find((x) => /^AUTO CALCULATION/i.test(x.properties?.title ?? ""))!.properties!.sheetId!;
    const meta = await g.sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets.properties" });
    const old = (meta.data.sheets ?? []).find((x) => x.properties?.title === base)?.properties?.sheetId;
    const copied = await g.sheets.spreadsheets.sheets.copyTo({ spreadsheetId: TEMPLATE(), sheetId: tplAuto, requestBody: { destinationSpreadsheetId: id } });
    const gid = copied.data.sheetId!;
    const n = run.items.length;
    await g.sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [
      ...(old != null ? [{ deleteSheet: { sheetId: old } }] : []),
      { updateSheetProperties: { properties: { sheetId: gid, title: base, index: 1 }, fields: "title,index" } },
      // the template ends at column CZ (104): DA (other RM cost) and DB (notes) are added, else the write fails and the link downloads
      ...((copied.data.gridProperties?.columnCount ?? 0) < 106 ? [{ appendDimension: { sheetId: gid, dimension: "COLUMNS", length: 106 - (copied.data.gridProperties?.columnCount ?? 0) } }] : []),
      // one item row in the template (row 4): repeated with its borders and formats for every further line
      ...(n > 1 ? [{ insertDimension: { range: { sheetId: gid, dimension: "ROWS", startIndex: 4, endIndex: 3 + n }, inheritFromBefore: true } }] : []),
    ] } });
    const q = (t: string) => `'${t.replace(/'/g, "''")}'`;
    const rows = grid(wb.getWorksheet("AUTO CALCULATION SHEET (2)")!, []);
    const last = 3 + n; // last item row (1-based)
    await g.sheets.spreadsheets.values.batchClear({ spreadsheetId: id, requestBody: { ranges: [`${q(base)}!A3:DB${last + 1}`] } });
    const note = (i: number) => itemNotes[i].join("\n");
    await g.sheets.spreadsheets.values.batchUpdate({ spreadsheetId: id, requestBody: { valueInputOption: "USER_ENTERED", data: [
      { range: `${q(base)}!A3`, values: rows.slice(2, last + 1) },
      { range: `${q(base)}!DA1`, values: [["RMs with no template column, see notes", "AI COSTING NOTES (per line)"], ["OTHER RM COST (AI)", "Notes, flags and sources for this line"]] },
      { range: `${q(base)}!DB4`, values: run.items.map((_, i) => [note(i)]) },
      { range: `${q(base)}!E${last + 1}`, values: [[" TOTAL =  ", "", `=SUMPRODUCT(G4:G${last},K4:K${last})`, "", "", "", "", "", `=SUM(M4:M${last})`]] },
      { range: `${q(base)}!A${last + 3}`, values: [["AI costing notes (docket)"], ...docketNotes.map((x) => [x])] },
    ] } });
    const grid1 = (r0: number, r1: number, c0: number, c1: number) => ({ sheetId: gid, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
    const line = { style: "SOLID", width: 1, colorStyle: { rgbColor: { red: 0, green: 0, blue: 0 } } };
    await g.sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [
      // notes column (DB = index 105): bordered and wrapped like the rest of the table
      { updateDimensionProperties: { range: { sheetId: gid, dimension: "COLUMNS", startIndex: 105, endIndex: 106 }, properties: { pixelSize: 480 }, fields: "pixelSize" } },
      { repeatCell: { range: grid1(0, last, 104, 106), cell: { userEnteredFormat: { wrapStrategy: "WRAP", verticalAlignment: "TOP", textFormat: { fontSize: 9 } } }, fields: "userEnteredFormat(wrapStrategy,verticalAlignment,textFormat)" } },
      { repeatCell: { range: grid1(0, 2, 104, 106), cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
      { updateBorders: { range: grid1(0, last + 1, 104, 106), top: line, bottom: line, left: line, right: line, innerHorizontal: line, innerVertical: line } },
      { repeatCell: { range: grid1(last + 2, last + 3, 0, 1), cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
    ] } });
    await g.drive.permissions.create({ fileId: id, supportsAllDrives: true, requestBody: { type: "domain", domain: DOMAIN, role: "reader", allowFileDiscovery: false } }).catch(() => undefined);
    const key = `${id}#gid=${gid}#${FORMAT}`;
    await db.query("UPDATE costing_run SET drive_file_id = $2 WHERE id::text = $1", [runId, key]);
    return { url: tabUrl(key) };
  } catch (e) {
    return { error: `Could not write the Google Sheet as ${driveAccount()} (${(e as Error).message}): the sheet is downloaded instead`, xlsx: buffer, name };
  }
}
