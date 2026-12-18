// Google Sheets -> sheet_snapshot, then the typed tables and car (laser-tender sync/gsheets_sync.ts, sheets in ./sheets.config.json).
// Read with our installed googleapis client and laser-tender's service account (TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY,
// copied from its GOOGLE_*); every spreadsheet must stay shared with that account. A failed tab keeps its old rows.
import { google, type sheets_v4 } from "googleapis";
import { inTransaction, type Db } from "../sql.ts";
import { loadCars, loadTypedTables, type SnapRow } from "./typed-tables.ts";
import config from "./sheets.config.json" with { type: "json" };

export type SheetTab = { name: string; headerRow?: number; exactNumbers?: boolean; allColumns?: boolean };
export type GoogleSheet = { key: string; spreadsheetId: string; tabs: SheetTab[]; oneTime?: boolean };
export const GOOGLE_SHEETS = config.googleSheets as GoogleSheet[];
export const gsheetsJob = (key: string, tab: string) => `gsheets:${key}:${tab}`;

/** laser-tender sync/gsheets_sync.ts:14. Pure: 2-D grid -> snapshot rows; headerRow is 1-based; blank rows skipped; repeated headers get _2, _3. */
export function rowsToSnapshot(grid: unknown[][], headerRow = 1, allColumns = false): SnapRow[] {
  const head = grid[headerRow - 1] ?? [];
  const width = allColumns ? Math.max(head.length, ...grid.slice(headerRow).map((r) => r?.length ?? 0)) : head.length;
  const header = Array.from({ length: width }, (_, i) => String(head[i] ?? "").trim() || `col_${i + 1}`);
  const seen = new Map<string, number>();
  const keys = header.map((h) => {
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    return n === 1 ? h : `${h}_${n}`;
  });
  const out: SnapRow[] = [];
  for (let r = headerRow; r < grid.length; r++) {
    const row = grid[r] ?? [];
    if (row.every((c) => c === "" || c === null || c === undefined)) continue;
    const data: Record<string, string> = {};
    keys.forEach((k, i) => {
      const v = row[i];
      if (v !== undefined && v !== null && v !== "") data[k] = String(v);
    });
    out.push({ row_no: r + 1, data });
  }
  return out;
}

/** laser-tender sync/gsheets_sync.ts:32. The whole tab replaced in one transaction, 2000 rows per statement. */
export async function replaceTab(db: Db, sheetKey: string, tab: string, rows: SnapRow[]) {
  await inTransaction(db, async () => {
    await db.query("DELETE FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2", [sheetKey, tab]);
    for (let i = 0; i < rows.length; i += 2000) {
      await db.query(
        `INSERT INTO sheet_snapshot(sheet_key,tab_name,row_no,data)
         SELECT $1, $2, x.row_no, x.data FROM jsonb_to_recordset($3::jsonb) AS x(row_no integer, data jsonb)`,
        [sheetKey, tab, JSON.stringify(rows.slice(i, i + 2000))],
      );
    }
  });
  return rows.length;
}

let sheets: sheets_v4.Sheets | undefined;
function client() {
  const email = process.env.TENDER_GOOGLE_CLIENT_EMAIL;
  const key = process.env.TENDER_GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!email || !key) throw new Error("TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY are not set");
  return (sheets ??= google.sheets({ version: "v4", auth: new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] }) }));
}

/** laser-tender sync/gsheets_sync.ts:47. What people see (FORMATTED_VALUE); exactNumbers = numbers as stored, dates still text. */
export async function fetchTab(spreadsheetId: string, tab: string, exactNumbers = false): Promise<unknown[][]> {
  const res = await client().spreadsheets.values.get({
    spreadsheetId,
    range: `'${tab}'`,
    ...(exactNumbers ? { valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING" } : { valueRenderOption: "FORMATTED_VALUE" }),
  });
  return (res.data.values ?? []) as unknown[][];
}

export interface GsheetsResult { tabs: number; failed: string[]; counts?: Record<string, { current: number; next: number }>; typed?: Record<string, number>; car?: number }

/**
 * laser-tender sync/gsheets_sync.ts:61 runGsheetsSync. Every configured tab (oneTime sheets only when named), then the typed
 * tables and car. `dryRun`: reads every tab and returns current vs new row counts per tab and the typed-table counts, writes nothing.
 */
export async function runGsheetsSync(db: Db, want = "all", dryRun = false): Promise<GsheetsResult> {
  client();
  let tabs = 0;
  const failed: string[] = [];
  const fetched = new Map<string, SnapRow[]>();
  const counts: Record<string, { current: number; next: number }> = {};
  for (const s of GOOGLE_SHEETS.filter((x) => (want === "all" ? !x.oneTime : x.key === want))) {
    for (const tab of s.tabs) {
      const started = new Date();
      const job = gsheetsJob(s.key, tab.name);
      try {
        const rows = rowsToSnapshot(await fetchTab(s.spreadsheetId, tab.name, tab.exactNumbers === true), tab.headerRow ?? 1, tab.allColumns === true);
        if (dryRun) {
          fetched.set(`${s.key}\u0000${tab.name}`, rows);
          const cur = (await db.query("SELECT count(*)::int AS n FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2", [s.key, tab.name])).rows[0].n;
          counts[`${s.key}/${tab.name}`] = { current: cur, next: rows.length };
          tabs++;
          continue;
        }
        const n = await replaceTab(db, s.key, tab.name, rows);
        await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", [job, started, n]);
        console.log(`[${s.key}/${tab.name}] ${n} rows`);
        tabs++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failed.push(`${s.key}/${tab.name}`);
        if (!dryRun) await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [job, started, msg.slice(0, 500)]);
        console.error(`[${s.key}/${tab.name}] FAILED: ${msg}`);
      }
    }
  }
  // Dry run: the typed tables are counted from the tabs just read (a tab not read falls back to our current copy).
  const snap = dryRun
    ? async (k: string, t: string) =>
        fetched.get(`${k}\u0000${t}`) ?? (await db.query("SELECT row_no, data FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2 ORDER BY row_no", [k, t])).rows
    : undefined;
  const out: GsheetsResult = { tabs, failed, ...(dryRun ? { counts } : {}) };
  try {
    out.typed = await loadTypedTables(db, snap, dryRun);
    console.log("[typed tables]", out.typed);
  } catch (e) {
    failed.push("typed tables");
    console.error(`[typed tables] FAILED: ${e instanceof Error ? e.message : e}`);
  }
  try {
    out.car = await loadCars(db, snap, dryRun);
    console.log("[car]", out.car);
  } catch (e) {
    failed.push("car");
    console.error(`[car] FAILED: ${e instanceof Error ? e.message : e}`);
  }
  return out;
}
