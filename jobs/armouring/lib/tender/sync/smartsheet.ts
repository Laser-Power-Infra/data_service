// Smartsheet -> "SmartsheetTender" (laser-tender lib/smartsheet-sync.ts + services/databaseSmartsheetService.js:434) and the four
// enquiry sheets -> enquiry, enquiry_item, sync_state, sync_log (laser-tender sync/smartsheet_sync.ts, sync/lib.ts:76-132).
// Read straight from Smartsheet (SMARTSHEET_API_TOKEN, SMARTSHEET_SHEET_ID), never through laser-tender.
// `dryRun`: reads Smartsheet and our tables, returns what would change, writes nothing.
import { coerce, inTransaction, loadColumns, type Db, type SheetKind, type ColMap } from "../sql.ts";
import config from "./sheets.config.json" with { type: "json" };

const API = "https://api.smartsheet.com/2.0";

export interface SsCell { columnId: number | string; value?: unknown; displayValue?: string }
export interface SsRow { id: number | string; rowNumber?: number; createdAt?: string; modifiedAt?: string; cells: SsCell[] }
export interface SsColumn { id: number | string; title: string; type?: string; index?: number }
export interface SsSheet { id?: number | string; name?: string; columns: SsColumn[]; rows: SsRow[] }
export type SheetCfg = { key: string; kind: SheetKind; sheetId: string; name: string; itemList?: string };
export const SMARTSHEETS = config.smartsheet as SheetCfg[];

// TENDER_SMARTSHEET_* first (user, 14-Dec-26): the deployment's existing SMARTSHEET_* values are left as they are; the plain name is the fallback.
const env = (name: string) => process.env[`TENDER_${name}`]?.trim() || process.env[name]?.trim();
export function token(): string {
  const t = env("SMARTSHEET_API_TOKEN");
  if (!t) throw new Error("TENDER_SMARTSHEET_API_TOKEN is not set");
  return t;
}

// laser-tender sync/smartsheet_sync.ts:14 – retries the rate limit (300 requests/min/token) and 5xx.
export async function ssGet(path: string, tok: string, attempt = 0): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${tok}` }, cache: "no-store" });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 6) throw new Error(`Smartsheet ${res.status} on ${path} after retries`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    return ssGet(path, tok, attempt + 1);
  }
  if (!res.ok) throw new Error(`Smartsheet ${res.status} on ${path}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

/** laser-tender sync/smartsheet_sync.ts:26. Whole sheet, all pages; `since` = only rows modified after it. */
export async function fetchSheet(tok: string, sheetId: string, since?: string): Promise<SsSheet> {
  const pageSize = 2000;
  let page = 1;
  let sheet: SsSheet | null = null;
  for (;;) {
    const q = `?pageSize=${pageSize}&page=${page}` + (since ? `&rowsModifiedSince=${encodeURIComponent(since)}` : "");
    const j = await ssGet(`/sheets/${sheetId}${q}`, tok);
    if (!sheet) sheet = { id: j.id, name: j.name, columns: j.columns, rows: [] };
    sheet.rows.push(...(j.rows ?? []));
    // GET /sheets/{id} gives no totalPages: stop on the first short page.
    if ((j.rows ?? []).length < pageSize) break;
    page++;
  }
  return sheet!;
}

// ---------------------------------------------------------------- mapping (laser-tender sync/lib.ts:31, :68-94)
export const normTitle = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();

export interface MappedRow { record: Record<string, unknown>; legacy: Record<string, unknown>; unmappedTitles: string[]; smartsheetRowId: string; modifiedAt: string | null }

export function mapRow(kind: SheetKind, sheet: SsSheet, row: SsRow, cols: ColMap[] = loadColumns()[kind].filter((c) => !c.app_only)): MappedRow {
  const byTitle = new Map(cols.map((c) => [normTitle(c.smartsheet_title), c]));
  const colById = new Map<string, SsColumn>(sheet.columns.map((c) => [String(c.id), c]));
  const record: Record<string, unknown> = {};
  const legacy: Record<string, unknown> = {};
  const unmapped = new Set<string>();
  for (const c of cols) record[c.db_column] = c.pg_type === "boolean" ? false : null;
  for (const cell of row.cells) {
    const sc = colById.get(String(cell.columnId));
    if (!sc) continue;
    const cm = byTitle.get(normTitle(sc.title));
    if (cell.value === undefined && cell.displayValue === undefined) continue;
    legacy[sc.title.trim()] = cell.displayValue ?? cell.value;
    if (!cm) {
      unmapped.add(sc.title.trim());
      continue;
    }
    // CONTACT_LIST: Smartsheet gives the e-mail in `value`, the name in `displayValue`; the e-mail is kept.
    record[cm.db_column] = coerce(cell.value ?? cell.displayValue, cm.pg_type);
  }
  return { record, legacy, unmappedTitles: [...unmapped], smartsheetRowId: String(row.id), modifiedAt: row.modifiedAt ?? null };
}

// ---------------------------------------------------------------- upserts (laser-tender sync/lib.ts:96-132)
// Rows with master='dashboard' are never overwritten; docket_no is never changed by the import.
const IMPORT_SKIP_ON_UPDATE = new Set(["docket_no"]);

export async function upsertEnquiry(db: Db, sourceSheetId: string, m: MappedRow): Promise<"inserted" | "updated" | "skipped"> {
  const cols = loadColumns().sales_enquiry.filter((c) => !c.app_only).map((c) => c.db_column);
  if (!m.record.docket_no) return "skipped";
  const names = [...cols, "smartsheet_row_id", "source_sheet_id", "legacy"];
  const vals = [...cols.map((c) => m.record[c]), m.smartsheetRowId, sourceSheetId, JSON.stringify(m.legacy)];
  const ph = names.map((n, i) => (n === "legacy" ? `$${i + 1}::jsonb` : `$${i + 1}`));
  // A type picked in the app for a docket Smartsheet left blank stays until Smartsheet gives one (Puja, 15-Dec-26).
  const sets = names.filter((n) => !IMPORT_SKIP_ON_UPDATE.has(n))
    .map((n) => (n === "enquiry_category" ? `${n} = coalesce(nullif(btrim(EXCLUDED.${n}), ''), enquiry.${n})` : `${n} = EXCLUDED.${n}`))
    // a type from Smartsheet is Smartsheet's: the app's own mark on it (auto-filled, picked here) goes (16-Dec-26)
    .concat(`field_source = CASE WHEN nullif(btrim(EXCLUDED.enquiry_category), '') IS NOT NULL THEN enquiry.field_source - 'enquiry_category' ELSE enquiry.field_source END`).join(", ");
  const r = await db.query(
    `INSERT INTO enquiry (${names.join(", ")}) VALUES (${ph.join(", ")})
     ON CONFLICT (docket_no) DO UPDATE SET ${sets}, updated_at = now(), row_version = enquiry.row_version + 1
       WHERE enquiry.master = 'smartsheet'
     RETURNING (xmax = 0) AS inserted`,
    vals,
  );
  if (r.rows.length === 0) return "skipped"; // dashboard-owned
  return r.rows[0].inserted ? "inserted" : "updated";
}

export async function upsertItem(db: Db, sourceSheetId: string, itemList: string, m: MappedRow): Promise<"inserted" | "updated" | "skipped"> {
  const cols = loadColumns().item_list.filter((c) => !c.app_only).map((c) => c.db_column); // app-only PV columns are never blanked by the import
  if (!m.record.docket_no) return "skipped";
  const names = [...cols, "item_list", "smartsheet_row_id", "source_sheet_id", "legacy"];
  const vals = [...cols.map((c) => m.record[c]), itemList, m.smartsheetRowId, sourceSheetId, JSON.stringify(m.legacy)];
  const ph = names.map((n, i) => (n === "legacy" ? `$${i + 1}::jsonb` : `$${i + 1}`));
  const sets = names.filter((n) => n !== "smartsheet_row_id" && n !== "source_sheet_id").map((n) => `${n} = EXCLUDED.${n}`).join(", ");
  const r = await db.query(
    `INSERT INTO enquiry_item (${names.join(", ")}) VALUES (${ph.join(", ")})
     ON CONFLICT (source_sheet_id, smartsheet_row_id) WHERE smartsheet_row_id IS NOT NULL
     DO UPDATE SET ${sets}, updated_at = now(), row_version = enquiry_item.row_version + 1
       WHERE enquiry_item.master = 'smartsheet'
     RETURNING (xmax = 0) AS inserted`,
    vals,
  );
  if (r.rows.length === 0) return "skipped";
  return r.rows[0].inserted ? "inserted" : "updated";
}

export interface SyncResult { read: number; inserted: number; updated: number; skipped: number; unmappedTitles: string[]; maxModified: string | null }

/** laser-tender sync/smartsheet_sync.ts:43. One sheet in one transaction. */
export async function syncSheet(db: Db, cfg: SheetCfg, sheet: SsSheet): Promise<SyncResult> {
  const res: SyncResult = { read: sheet.rows.length, inserted: 0, updated: 0, skipped: 0, unmappedTitles: [], maxModified: null };
  const unmapped = new Set<string>();
  await inTransaction(db, async () => {
    for (const row of sheet.rows) {
      const m = mapRow(cfg.kind, sheet, row);
      m.unmappedTitles.forEach((t) => unmapped.add(t));
      if (m.modifiedAt && (!res.maxModified || m.modifiedAt > res.maxModified)) res.maxModified = m.modifiedAt;
      const out = cfg.kind === "sales_enquiry" ? await upsertEnquiry(db, cfg.sheetId, m) : await upsertItem(db, cfg.sheetId, cfg.itemList ?? "ERP 11", m);
      res[out]++;
    }
  });
  res.unmappedTitles = [...unmapped];
  return res;
}

/** What syncSheet would do, from our current keys (dashboard-owned and docket-less rows are skipped). */
async function drySheet(db: Db, cfg: SheetCfg, sheet: SsSheet): Promise<SyncResult & { current: number }> {
  const res = { read: sheet.rows.length, inserted: 0, updated: 0, skipped: 0, unmappedTitles: [] as string[], maxModified: null, current: 0 };
  const enq = cfg.kind === "sales_enquiry";
  const have = new Map<string, string>(
    (enq
      ? await db.query("SELECT docket_no AS k, master FROM enquiry")
      : await db.query("SELECT smartsheet_row_id AS k, master FROM enquiry_item WHERE source_sheet_id = $1 AND smartsheet_row_id IS NOT NULL", [cfg.sheetId])
    ).rows.map((r) => [String(r.k), r.master]),
  );
  res.current = have.size;
  const unmapped = new Set<string>();
  const seen = new Set<string>();
  for (const row of sheet.rows) {
    const m = mapRow(cfg.kind, sheet, row);
    m.unmappedTitles.forEach((t) => unmapped.add(t));
    if (!m.record.docket_no) { res.skipped++; continue; }
    const k = enq ? String(m.record.docket_no) : m.smartsheetRowId;
    const master = have.get(k) ?? (seen.has(k) ? "smartsheet" : undefined);
    seen.add(k);
    if (master === undefined) res.inserted++;
    else if (master === "smartsheet") res.updated++;
    else res.skipped++;
  }
  res.unmappedTitles = [...unmapped];
  return res;
}

/** laser-tender sync/smartsheet_sync.ts:64. `full` reads every row (the daily job); else rows modified since the sync_state cursor. */
export async function runSmartsheetSync(db: Db, want = "all", opts: { since?: string; full?: boolean; dryRun?: boolean } = {}): Promise<Record<string, SyncResult & { current?: number }>> {
  const tok = token();
  const cfg = SMARTSHEETS.filter((s) => want === "all" || s.key === want);
  if (!cfg.length) throw new Error(`no sheet '${want}' in sheets.config.json`);
  const out: Record<string, SyncResult & { current?: number }> = {};
  for (const c of cfg) {
    const started = new Date();
    const stateKey = `smartsheet:${c.key}`;
    const since = opts.full || opts.dryRun ? undefined : (opts.since ?? (await db.query("SELECT last_modified_cursor FROM sync_state WHERE job=$1", [stateKey])).rows[0]?.last_modified_cursor?.toISOString?.());
    const sheet = await fetchSheet(tok, c.sheetId, since);
    if (opts.dryRun) {
      out[c.key] = await drySheet(db, c, sheet);
      continue;
    }
    const r = await syncSheet(db, c, sheet);
    out[c.key] = r;
    console.log(`[${c.key}] read=${r.read} inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped}` + (r.unmappedTitles.length ? ` UNMAPPED COLUMNS: ${r.unmappedTitles.join(" | ")}` : ""));
    await db.query(
      `INSERT INTO sync_state(job,last_success_at,last_modified_cursor,detail) VALUES ($1,now(),$2::timestamptz,$3::jsonb)
       ON CONFLICT (job) DO UPDATE SET last_success_at=now(), last_modified_cursor=coalesce($2::timestamptz, sync_state.last_modified_cursor), detail=$3::jsonb`,
      [stateKey, r.maxModified, JSON.stringify(r)],
    );
    await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written,message) VALUES ($1,$2,now(),true,$3,$4,$5)", [
      stateKey, started, r.read, r.inserted + r.updated, r.unmappedTitles.length ? `unmapped: ${r.unmappedTitles.join(", ")}` : null,
    ]);
  }
  return out;
}

// ---------------------------------------------------------------- legacy "SmartsheetTender" (laser-tender lib/smartsheet-sync.ts:20-91)
export interface TenderRecord {
  enquiryDate: string | null; partyName: string | null; docketNumber: string | null; utility: string | null; quotationNumber: string | null;
  quotationDate: string | null; accountHolder: string | null; tenderPurchase: string | null; emailId: string | null; emailSubjectLine: string | null; contactNo: string | null;
}
const COLUMN_MAP: Record<keyof TenderRecord, string> = {
  enquiryDate: "Enquiry Date(MM-DD-YY)  (Debosmita Nath)",
  partyName: "Party Name  (Debosmita Nath)",
  docketNumber: "Docket No  (Debosmita Nath)",
  utility: "Utility (Marketing Team)",
  quotationNumber: "Quotation No. (Dipankar)",
  quotationDate: "Quotation DateFORMAT(MM-DD-YY) (Dipankar)",
  accountHolder: "Account Holder",
  tenderPurchase: "Tender/ Purchase/Bugetary/ Laser Tender (Marketing",
  emailId: "Enquiry from Email id  (Debosmita Nath)",
  emailSubjectLine: "Email Subject Line  (Debosmita Nath)",
  contactNo: "Enquiry From Contact No.",
};
// Filled only while ours is empty (laser databaseSmartsheetService.js:500-502).
const FILL_EMPTY_ONLY = new Set<keyof TenderRecord>(["emailId", "emailSubjectLine", "contactNo"]);

/** Pure: one sheet -> records, by column title (spaces and case ignored), display value first. */
export function tenderRecords(sheet: SsSheet): TenderRecord[] {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const idByTitle = new Map(sheet.columns.filter((c) => c.title).map((c) => [norm(c.title), String(c.id)]));
  return sheet.rows.map((row) => {
    const byId = new Map(row.cells.map((c) => [String(c.columnId), c]));
    const get = (title: string) => {
      const cell = byId.get(idByTitle.get(norm(title)) ?? "");
      const v = cell?.displayValue ?? cell?.value;
      return v === undefined || v === null ? null : String(v).trim() || null;
    };
    return Object.fromEntries(Object.entries(COLUMN_MAP).map(([k, t]) => [k, get(t)])) as unknown as TenderRecord;
  });
}

/** Pure: one record per docket. A repeated docket is applied in sheet order as laser's row-by-row upserts did: later non-empty values win, except the fill-empty fields. */
export function mergeByDocket(records: TenderRecord[]): TenderRecord[] {
  const out = new Map<string, TenderRecord>();
  for (const r of records) {
    const docket = r.docketNumber?.trim();
    if (!docket) continue;
    const prev = out.get(docket);
    if (!prev) { out.set(docket, { ...r, docketNumber: docket }); continue; }
    for (const k of Object.keys(COLUMN_MAP) as (keyof TenderRecord)[]) if (r[k] && (!FILL_EMPTY_ONLY.has(k) || !prev[k])) prev[k] = r[k];
  }
  return [...out.values()];
}

const FIELDS = Object.keys(COLUMN_MAP).filter((k) => k !== "docketNumber") as (keyof TenderRecord)[];
const q = (k: string) => `"${k}"`;
// Insert all; on update keep ours where Smartsheet is empty, and fill the three editable fields only while ours is empty.
const UPSERT = `INSERT INTO "SmartsheetTender" AS t (id, "createdAt", "updatedAt", "lastSyncedAt", "docketNumber", ${FIELDS.map(q).join(", ")})
  SELECT gen_random_uuid()::text, now(), now(), now(), x."docketNumber", ${FIELDS.map((k) => `x.${q(k)}`).join(", ")}
  FROM jsonb_to_recordset($1::jsonb) AS x("docketNumber" text, ${FIELDS.map((k) => `${q(k)} text`).join(", ")})
  ON CONFLICT ("docketNumber") DO UPDATE SET "lastSyncedAt" = now(), "updatedAt" = now(), ${FIELDS.map((k) =>
    FILL_EMPTY_ONLY.has(k)
      ? `${q(k)} = CASE WHEN coalesce(t.${q(k)}, '') = '' AND coalesce(EXCLUDED.${q(k)}, '') <> '' THEN EXCLUDED.${q(k)} ELSE t.${q(k)} END`
      : `${q(k)} = coalesce(nullif(EXCLUDED.${q(k)}, ''), t.${q(k)})`,
  ).join(", ")}
  RETURNING (xmax = 0) AS inserted`;

export interface TenderUpsert { inserted: number; updated: number; skipped: number; failed: number; current?: number }

/** laser-tender services/databaseSmartsheetService.js:434. Batches of 100; a failing batch falls back to row by row (failed rows counted). */
export async function upsertSmartsheetTenders(db: Db, records: TenderRecord[], dryRun = false): Promise<TenderUpsert> {
  const valid = mergeByDocket(records);
  const res: TenderUpsert = { inserted: 0, updated: 0, skipped: records.filter((r) => r.docketNumber?.trim()).length - valid.length, failed: 0 };
  if (dryRun) {
    const have = new Set((await db.query(`SELECT "docketNumber" AS d FROM "SmartsheetTender"`)).rows.map((r) => r.d));
    res.current = have.size;
    for (const r of valid) res[have.has(r.docketNumber) ? "updated" : "inserted"]++;
    return res;
  }
  const count = (rows: { inserted: boolean }[]) => rows.forEach((r) => res[r.inserted ? "inserted" : "updated"]++);
  for (let i = 0; i < valid.length; i += 100) {
    const batch = valid.slice(i, i + 100);
    try {
      count((await db.query(UPSERT, [JSON.stringify(batch)])).rows);
    } catch (e) {
      console.error(`[SmartsheetSync] Batch ${i / 100 + 1} FAILED:`, e instanceof Error ? e.message : e);
      for (const r of batch) {
        try {
          count((await db.query(UPSERT, [JSON.stringify([r])])).rows);
        } catch (rowErr) {
          res.failed++;
          console.error(`[SmartsheetSync]   Row FAILED ${r.docketNumber}:`, rowErr instanceof Error ? rowErr.message : rowErr);
        }
      }
    }
  }
  return res;
}

// laser-tender lib/smartsheet-sync.ts:119 – on globalThis: one sync at a time across every bundled copy.
const globalForSync = globalThis as unknown as { tenderSmartsheetSync?: Promise<unknown> | null };

export interface SmartsheetRun { tender?: TenderUpsert; enquiry?: Record<string, SyncResult & { current?: number }>; enquiryError?: string; reconcile?: { paired: string[] } }

/** What "Refresh data" on the enquiry list tells the user: the counts, or why nothing was refreshed (laser-tender app/page.tsx:465-472 only alerted on an error). */
export function refreshSummary(run: SmartsheetRun): { success: boolean; text: string } {
  const t = run.tender;
  if (!t) return { success: false, text: "Not refreshed: Smartsheet is not connected here, did not answer, or sent no docket." };
  if (t.failed > 0 && t.inserted + t.updated === 0) return { success: false, text: `Not refreshed: all ${t.failed} rows failed to save.` };
  // The upsert rewrites every docket it reads, so "updated" there is not "changed": say how many were read and how many are new.
  const counts = [`${t.inserted + t.updated} dockets read`, `${t.inserted} new`, ...(t.skipped ? [`${t.skipped} duplicate rows left out`] : []), ...(t.failed ? [`${t.failed} failed`] : [])];
  // The enquiry and item sheets are read by modified date, so these are the rows that changed since the last run.
  const sheets = Object.values(run.enquiry ?? {});
  const sum = (k: "inserted" | "updated") => sheets.reduce((a, s) => a + s[k], 0);
  const detail = run.enquiryError ? ` The enquiry sheets were not refreshed: ${run.enquiryError}` : sheets.length ? ` Enquiry and item sheets: ${sum("inserted")} new rows, ${sum("updated")} changed.` : "";
  return { success: true, text: `Refreshed from Smartsheet: ${counts.join(", ")}.${detail}` };
}

/**
 * laser-tender lib/smartsheet-sync.ts:124 syncSmartsheetToDb. "SmartsheetTender" first (its counts decide the daily job), then the
 * enquiry tables and the late-duplicate check of mail enquiries, which never fail the run. Returns `tender` undefined when the
 * legacy sync could not finish (env missing, Smartsheet down, no docket at all), as laser returned nothing then.
 */
export async function syncSmartsheet(db: Db, opts: { full?: boolean; dryRun?: boolean } = {}): Promise<SmartsheetRun> {
  if (globalForSync.tenderSmartsheetSync && !opts.dryRun) return globalForSync.tenderSmartsheetSync as Promise<SmartsheetRun>;
  const sheetId = env("SMARTSHEET_SHEET_ID");
  if (!env("SMARTSHEET_API_TOKEN") || !sheetId) {
    console.warn("[SmartsheetSync] TENDER_SMARTSHEET_API_TOKEN or TENDER_SMARTSHEET_SHEET_ID not set, skipping sync");
    return {};
  }
  const run = (async () => {
    const out: SmartsheetRun = {};
    try {
      const records = tenderRecords(await fetchSheet(token(), sheetId));
      if (!records.some((r) => r.docketNumber)) console.warn("[SmartsheetSync] No records with docket number found, nothing to sync");
      else out.tender = await upsertSmartsheetTenders(db, records, opts.dryRun);
    } catch (err) {
      console.error("[SmartsheetSync] Sync failed:", err instanceof Error ? err.message : err);
    }
    // laser-tender lib/smartsheet-sync.ts:94 syncEnquiryTables: never throws.
    try {
      out.enquiry = await runSmartsheetSync(db, "all", { full: !!opts.full, dryRun: opts.dryRun });
      if (!opts.dryRun) {
        const { istToday, reconcileMailEnquiries } = await import("../mail-ingest.ts");
        const late = await reconcileMailEnquiries(db, istToday());
        out.reconcile = late;
        if (late.paired.length) console.log("[MailIngest] paired with Smartsheet dockets:", JSON.stringify(late));
      }
    } catch (err) {
      out.enquiryError = err instanceof Error ? err.message : String(err);
      console.error("[SmartsheetSync] Enquiry sync failed:", out.enquiryError);
    }
    return out;
  })();
  if (opts.dryRun) return run;
  globalForSync.tenderSmartsheetSync = run;
  try {
    return await run;
  } finally {
    globalForSync.tenderSmartsheetSync = null;
  }
}
