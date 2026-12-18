// Ported from laser-gtp-generation lib/auto-gtp/sources.ts, working tree of 14-Dec-26 (with its uncommitted changes). Same logic; changes are noted where made.
import { google } from "googleapis";
import { splitNameCode } from "./parse-item.ts";
import { enquiryMailFiles as mailFiles } from "../enquiry-mails.ts";
import { gtpEnv } from "../env.ts";
import { gtpFileBytes } from "../files.ts";

// Every source here is read-only (spec v1.1 §9).
// Changed for this app: the Google Sheets login is the tender sync's (TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY,
// lib/tender/sync/gsheets.ts), the SFG API is SFG_DATA_API_URL (+ SFG_DATA_API_KEY), and the enquiry mails are read from
// our own database (lib/gtp/enquiry-mails.ts) instead of over HTTP from the Enquiry dashboard, which is this app now.
// shortcut: the ERP item lists, the three master sheets and the SFG BOM rows are still read live, as the old app did.
// The synced copies here (enquiry_item, sheet_snapshot, mc_boms) do not carry every column and row the draft reads
// (mc_boms keeps known contracts only); switch a source over once its copy is checked to be equal.

const SMARTSHEET = "https://api.smartsheet.com/2.0";
// Laser's item lists are named "SALES ENQUIRY ITEM LIST ERP <n>" (ERP 2 to ERP 11 so far, two sheets for ERP 10).
// The name must start like this: "UIC SALES ENQUIRY ITEM LIST ERP" and "DELETED SALES ENQ ITEM LIST" are other things.
const ITEM_SHEET_NAME = /^SALES ENQUIRY ITEM LIST ERP\b\s*(\d*)/i;

/** The three master sheets a draft reads. */
export const SHEETS = {
  specMaster: { id: "1lxHsPTGTHm4Qq6RpcnmkB-Lm2udZgOTO_PaDEDOJPv4", tab: "Specification Master", keyCol: "C", headerRow: 1 },
  bom: { id: "1pdw9cLlIS2JsS-5zQxnW2sEtM5THrIF6hPra6mmOGb8", tab: "MRP/IS", keyCol: "C", headerRow: 2 },
  typeTest: { id: "1WQxiamMK48ibN2WZlGdpIK4O3Ngyrn30jskHSklZAio", tab: "TYPE TESTS AVAILABLE", keyCol: "J", headerRow: 1 },
} as const;

const upper = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
/** Mails write "ENQ- 22389-25-26"; the sheets may too. */
export const normDocket = (s: unknown) => String(s ?? "").replace(/\s+/g, "").toUpperCase();
const titleKey = (title: string) => title.toUpperCase().replace(/[^A-Z0-9]/g, "");

// ---------- Smartsheet ----------

/** laser-gtp-generation lib/smartsheet.ts fetchWithRetry (the rest of that file, the docket sync, is not ported: dockets come from the enquiry table). */
async function fetchWithRetry(url: string, init: RequestInit, maxRetries = 3): Promise<Response> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!res.ok) {
        const body = await res.text();
        console.error("[Smartsheet] API error:", res.status, res.statusText, body);
        throw new Error(`Smartsheet API error: ${res.status} ${res.statusText}`);
      }

      return res;
    } catch (err) {
      clearTimeout(timeoutId);

      const isNetworkError =
        err instanceof TypeError ||
        err instanceof DOMException ||
        (err instanceof Error && err.message?.includes("UND_ERR_CONNECT_TIMEOUT"));

      if (attempt < maxRetries && isNetworkError) {
        const delay = Math.pow(2, attempt - 1) * 1000;
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      throw new Error(
        `Smartsheet API unreachable after ${maxRetries} attempts: ${err instanceof Error ? err.message : err}`
      );
    }
  }

  throw new Error("Unreachable");
}

async function smartsheet(path: string) {
  const token = gtpEnv("SMARTSHEET_API_TOKEN");
  if (!token) throw new Error("GTP_SMARTSHEET_API_TOKEN is not set");
  const res = await fetchWithRetry(`${SMARTSHEET}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  return res.json();
}

interface DocketRow { rowId: number; rowNumber: number; sheetName: string; cells: Record<string, string> }

type SheetCell = { columnId: number; value?: unknown; displayValue?: string };

/**
 * The rows of one docket, with the cells whose column title starts with one of `wanted`
 * (compared without spaces and punctuation: the ERP sheets write "Conductor." and "DOCKET NO.").
 * Found through Smartsheet's search: reading a whole item list takes minutes (10,000 rows).
 * shortcut: a row added in the last few minutes may not be in the search index yet, so run again a little later.
 */
async function docketRows(sheetId: string, docket: string, wanted: string[]): Promise<DocketRow[]> {
  const found = await smartsheet(`/search/sheets/${sheetId}?query=${encodeURIComponent(`"${docket.trim()}"`)}`);
  const rowIds = (found.results as { objectType: string; objectId: number }[] ?? []).filter((r) => r.objectType === "row").map((r) => r.objectId);
  return rowsById(sheetId, rowIds, docket, wanted);
}

async function rowsById(sheetId: string | number, ids: number[], docket: string, wanted: string[]): Promise<DocketRow[]> {
  const rowIds = [...new Set(ids)].slice(0, 200);
  if (rowIds.length === 0) return [];

  const sheet = await smartsheet(`/sheets/${sheetId}?rowIds=${rowIds.join(",")}`);
  const columns: { id: number; title: string }[] = sheet.columns;
  const docketCol = columns.find((c) => titleKey(c.title).startsWith("DOCKETNO"));
  if (!docketCol) throw new Error(`Sheet ${sheet.name} has no docket column`);
  const keyOf = new Map<number, string>();
  for (const c of columns) {
    const key = wanted.find((w) => titleKey(c.title).startsWith(w));
    if (key) keyOf.set(c.id, key);
  }

  const rows: DocketRow[] = [];
  for (const row of sheet.rows as { id: number; rowNumber: number; cells: SheetCell[] }[]) {
    // The search also finds the docket number quoted in other columns (remarks, matching docket).
    const docketCell = row.cells.find((c) => c.columnId === docketCol.id);
    if (normDocket(docketCell?.value) !== normDocket(docket)) continue;
    const cells: Record<string, string> = {};
    for (const c of row.cells) {
      const key = keyOf.get(c.columnId);
      const text = String(c.displayValue ?? c.value ?? "").trim();
      // "DUPLICATE ITEM" and "DUPLICATE ITEM 2" share a key: the first filled one counts.
      if (key && text && !cells[key]) cells[key] = text;
    }
    rows.push({ rowId: row.id, rowNumber: row.rowNumber, sheetName: sheet.name, cells });
  }
  return rows;
}

export interface ErpItem {
  /** Sheet name and row, for the source column. */
  ref: string;
  partyItemName: string;
  erpName: string;
  erpCode: string;
  conductor: string;
  armouring: string;
  voltage: string;
  stdLength: string;
  qty: string;
  unit: string;
  /** Set when the row is not to get a GTP; says why. */
  skipped?: string;
  /** The row names the party's item but nobody has proposed an ERP item for it yet. */
  unproposed?: boolean;
}

const ITEM_COLUMNS = [
  "PARTYITEMNAME", "CONDUCTOR", "ARMOURING", "VOLTAGEGRADE", "STDLENGTH", "PROPOSEERPITEMNAME",
  "REMARKSOFPROPOSER", "COMMENTOFMDSIR", "DUPLICATEITEM", "QTY", "UNIT",
];

/** The docket's items from the newest ERP item list that has the docket. */
export async function fetchItems(docket: string): Promise<ErpItem[]> {
  // One search over every sheet the token can see, then only the item lists are kept.
  const found = await smartsheet(`/search?query=${encodeURIComponent(`"${docket.trim()}"`)}`);
  const bySheet = new Map<number, { erp: number; rowIds: number[] }>();
  for (const r of (found.results ?? []) as { objectType: string; objectId: number; parentObjectId: number; parentObjectName?: string }[]) {
    const name = r.objectType === "row" ? ITEM_SHEET_NAME.exec(r.parentObjectName ?? "") : null;
    if (!name) continue;
    const sheet = bySheet.get(r.parentObjectId) ?? { erp: Number(name[1]) || 0, rowIds: [] };
    sheet.rowIds.push(r.objectId);
    bySheet.set(r.parentObjectId, sheet);
  }
  const newestFirst = [...bySheet.entries()].sort((a, b) => b[1].erp - a[1].erp);
  const perSheet = await Promise.all(newestFirst.map(([sheetId, sheet]) => rowsById(sheetId, sheet.rowIds, docket, ITEM_COLUMNS)));
  for (const rows of perSheet) {
    if (rows.length === 0) continue;
    return rows.map((row) => {
      const c = row.cells;
      const { name, code } = splitNameCode(c.PROPOSEERPITEMNAME ?? "");
      const notOurs = /NO ERP CODE|NOT OUR PRODUCT/i.test(
        [c.PROPOSEERPITEMNAME, c.REMARKSOFPROPOSER, c.COMMENTOFMDSIR].join(" ")
      );
      const duplicate = c.DUPLICATEITEM && !/^(false|no|0)$/i.test(c.DUPLICATEITEM);
      return {
        ref: `${row.sheetName} row ${row.rowNumber}`,
        partyItemName: c.PARTYITEMNAME ?? "",
        erpName: name,
        erpCode: code,
        conductor: c.CONDUCTOR ?? "",
        armouring: c.ARMOURING ?? "",
        voltage: c.VOLTAGEGRADE ?? "",
        stdLength: c.STDLENGTH ?? "",
        qty: c.QTY ?? "",
        unit: c.UNIT ?? "",
        unproposed: !duplicate && !notOurs && !name && !!c.PARTYITEMNAME,
        skipped: duplicate
          ? "Marked DUPLICATE ITEM"
          : notOurs || !name
            ? c.REMARKSOFPROPOSER || c.COMMENTOFMDSIR || "No ERP item proposed"
            : undefined,
      };
    });
  }
  return [];
}

export interface SourceFile {
  name: string;
  /** Where it came from, for the run log. */
  source: string;
  download: () => Promise<Buffer>;
}

/** The files attached to the docket's row in Sales Enquiry 3. */
export async function fetchRowAttachments(docket: string): Promise<SourceFile[]> {
  const sheetId = gtpEnv("SMARTSHEET_SHEET_ID");
  if (!sheetId) throw new Error("GTP_SMARTSHEET_SHEET_ID is not set");
  const files: SourceFile[] = [];
  for (const row of await docketRows(sheetId, docket, [])) {
    const list = await smartsheet(`/sheets/${sheetId}/rows/${row.rowId}/attachments?includeAll=true`);
    for (const a of list.data as { id: number; name: string; attachmentType: string }[]) {
      if (a.attachmentType !== "FILE") continue;
      files.push({
        name: a.name,
        source: `Sales Enquiry 3 row ${row.rowNumber}`,
        download: async () => {
          // The download URL is short-lived, so it is asked for only when needed.
          const { url } = await smartsheet(`/sheets/${sheetId}/attachments/${a.id}`);
          const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
          if (!res.ok) throw new Error(`Download failed (${res.status})`);
          return Buffer.from(await res.arrayBuffer());
        },
      });
    }
  }
  return files;
}

// ---------- Google Sheets (service account, read-only) ----------

let sheetsApi: ReturnType<typeof google.sheets> | null = null;
function sheets() {
  if (sheetsApi) return sheetsApi;
  const email = process.env.TENDER_GOOGLE_CLIENT_EMAIL;
  const key = (process.env.TENDER_GOOGLE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").replace(/^"|"$/g, "");
  if (!email || !key) throw new Error("TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY are not set");
  const auth = new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  return (sheetsApi = google.sheets({ version: "v4", auth }));
}

export interface SheetRow {
  /** "MASTER BOM ACTUAL › MRP/IS row 12", for the source column. */
  ref: string;
  data: Record<string, string>;
}

/** Rows of a tab whose key-column cell passes `match`, as header -> value. Reads the key column, then only the hits. */
async function lookupRows(
  where: { id: string; tab: string; keyCol: string; headerRow: number },
  match: (cell: string) => boolean
): Promise<SheetRow[]> {
  const api = sheets().spreadsheets;
  const { tab, keyCol, headerRow } = where;
  const keys = await api.values.get({ spreadsheetId: where.id, range: `'${tab}'!${keyCol}:${keyCol}` });
  const hits: number[] = [];
  (keys.data.values ?? []).forEach((row, i) => {
    if (i + 1 > headerRow && match(String(row[0] ?? "")) && hits.length < 300) hits.push(i + 1);
  });
  if (hits.length === 0) return [];

  const got = await api.values.batchGet({
    spreadsheetId: where.id,
    ranges: [headerRow, ...hits].map((n) => `'${tab}'!A${n}:AZ${n}`),
  });
  const [header, ...rows] = (got.data.valueRanges ?? []).map((r) => (r.values?.[0] ?? []).map(String));
  return rows.map((row, i) => {
    const data: Record<string, string> = {};
    header.forEach((h, col) => {
      const name = h.replace(/\s+/g, " ").trim();
      if (name && !(name in data)) data[name] = (row[col] ?? "").trim();
    });
    return { ref: `${tab} row ${hits[i]}`, data };
  });
}

export interface MasterRows { spec: SheetRow[]; bom: SheetRow[]; typeTests: SheetRow[] }

/** Every master row of the given items: three sheet lookups in all, however many items there are. */
export async function fetchMasterRows(items: { erpName: string; erpCode: string }[]): Promise<MasterRows> {
  // An item without an ERP name must not match the sheets' blank cells.
  const names = new Set(items.filter((i) => i.erpName).flatMap((i) => [upper(i.erpName), upper(`${i.erpName}@${i.erpCode}`)]));
  const codes = new Set(items.map((i) => upper(i.erpCode)).filter(Boolean));
  const [spec, bom, typeTests] = await Promise.all([
    lookupRows(SHEETS.specMaster, (cell) => names.has(upper(cell))),
    lookupRows(SHEETS.bom, (cell) => codes.has(upper(cell))),
    lookupRows(SHEETS.typeTest, (cell) => codes.has(upper(cell))),
  ]);
  return { spec, bom, typeTests };
}

/** Specification Master row of an item; the docket's own utility is preferred. `otherUtility` says when it was not found. */
export function pickSpecRow(
  rows: SheetRow[], erpName: string, erpCode: string, utility: string
): (SheetRow & { otherUtility: boolean }) | null {
  const wanted = [upper(erpName), upper(`${erpName}@${erpCode}`)];
  const mine = rows.filter((r) => wanted.includes(upper(r.data["PROPOSE ERP ITEM NAME @ CODE"])));
  if (mine.length === 0) return null;
  const u = upper(utility);
  const own = u
    ? mine.find((r) => { const ru = upper(r.data.Utility); return ru && (ru.includes(u) || u.includes(ru)); })
    : undefined;
  return { ...(own ?? mine[0]), otherUtility: !own };
}

export const rowsWithCode = (rows: SheetRow[], header: string, erpCode: string) =>
  rows.filter((r) => upper(r.data[header]) === upper(erpCode));

// ---------- SFG data API ----------

export interface SfgBom { bom_id: string; contract_no: string; drum_code: string; drum_name: string; item_code: string; packing_leanth: string }

/** Factory BOM rows (drum and packing length actually used). Null when the API cannot be reached. */
export async function fetchSfgBoms(): Promise<SfgBom[] | null> {
  // The public tunnel host: reachable from Vercel as well as from the office network.
  const base = (process.env.SFG_DATA_API_URL || "https://sfg-api.gmdalui.co.in").replace(/\/$/, "");
  const key = process.env.SFG_DATA_API_KEY;
  try {
    const res = await fetch(`${base}/load_bom_data?limit=20000`, { headers: key ? { "x-api-key": key } : undefined, signal: AbortSignal.timeout(20_000), cache: "no-store" });
    return res.ok ? ((await res.json()) as SfgBom[]) : null;
  } catch {
    return null;
  }
}

// ---------- Office apps (Tenders app, Match Emails) and our own enquiry mails ----------

type OfficeApp = "TENDERS" | "EMAILS";

/** GET on one office app's /api/gtp routes. Null when that app is not configured in .env. */
async function office(app: OfficeApp, path: string): Promise<Response | null> {
  const base = process.env[`GTP_${app}_URL`];
  const key = process.env[`GTP_${app}_KEY`];
  if (!base || !key) return null;
  const headers: Record<string, string> = { "x-api-key": key };
  // The apps sit behind Cloudflare Access; a service token lets a machine caller through.
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    headers["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  const res = await fetch(`${base.replace(/\/$/, "")}${path}`, { headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${app} app answered ${res.status} for ${path.split("?")[0]}`);
  return res;
}

/** The files of the docket's enquiry mails, from our database. The client is imported when used so the pure checks do not load it. */
const enquiryMailFiles = async (docket: string) => mailFiles((await import("../../db.ts")).db, docket);

/** A tender file kept at a plain link. Drive answers 200 with an HTML page when it will not serve the file. */
async function downloadUrl(url: string): Promise<Buffer> {
  const driveId = url.match(/drive\.google\.com\/.*(?:\/d\/|[?&]id=)([A-Za-z0-9_-]{10,})/)?.[1];
  const res = await fetch(driveId ? `https://drive.google.com/uc?export=download&id=${driveId}&confirm=t` : url, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  if (driveId && res.headers.get("content-type")?.includes("text/html")) throw new Error("Drive file is not shared by link");
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Tender files the office apps hold for a docket. Each app's route answers `{ files: [...] }`; a file has
 * either `url` (a plain link) or `path` (a download route of that app, or of the app named in `app`).
 * `notes` says which apps were skipped or failed; a failing app never stops the run.
 */
export async function fetchOfficeFiles(docket: string): Promise<{ files: SourceFile[]; notes: string[] }> {
  const files: SourceFile[] = [];
  const notes: string[] = [];
  const q = encodeURIComponent(docket);
  const routes: [OfficeApp, string, string][] = [
    ["TENDERS", "Tenders app", `/api/external/gtp?docket=${q}`],
    ["EMAILS", "Match Emails", `/api/gtp/docket-emails?docket_no=${q}`],
  ];
  // The enquiry mails are in this app's database; their attachments are served by the Match Emails app (`app: "EMAILS"`) or are in our private store (`app: "STORE"`).
  type Listing = { files?: { name: string; url?: string; path?: string; app?: OfficeApp | "STORE" }[] } | null;
  const lookups: [OfficeApp, string, () => Promise<Listing>][] = [
    ...routes.map(([app, label, path]): [OfficeApp, string, () => Promise<Listing>] => [app, label, async () => (await office(app, path))?.json() ?? null]),
    ["EMAILS", "Enquiry dashboard", async () => ({ files: await enquiryMailFiles(docket) })],
  ];
  for (const [app, label, read] of lookups) {
    try {
      const body = await read();
      if (!body) { notes.push(`${label}: not connected`); continue; }
      for (const f of body.files ?? []) {
        files.push({
          name: f.name,
          source: label,
          download: async () => {
            if (f.url && /^https?:\/\//i.test(f.url)) return downloadUrl(f.url);
            if (f.app === "STORE") {
              if (label !== "Enquiry dashboard") throw new Error("no link"); // another app's list may not name a file of our store
              return gtpFileBytes(f.path ?? "");
            }
            // The path is appended to our own base URL (which carries the key), so it must be a plain path.
            if (!f.path?.startsWith("/")) throw new Error("no link");
            // Mail attachments live in Drive and are served by the Match Emails app.
            const r = await office(f.app ?? app, f.path);
            if (!r) throw new Error(`${f.app ?? app} app is not connected`);
            return Buffer.from(await r.arrayBuffer());
          },
        });
      }
    } catch (error) {
      notes.push(`${label}: ${error instanceof Error ? error.message : "failed"}`);
    }
  }
  return { files, notes };
}

// ---------- GTP files already attached in Smartsheet (for comparing by eye, never an AUTO GTP input) ----------

const GTP_NAME = /gtp|guaranteed|technical.?particular/i;

/** Every Sales Enquiry row attachment whose file name says GTP, with the row it hangs on. */
export async function fetchGtpAttachments(): Promise<{ id: string; name: string; rowId: number }[]> {
  const sheetId = gtpEnv("SMARTSHEET_SHEET_ID");
  if (!sheetId) throw new Error("GTP_SMARTSHEET_SHEET_ID is not set");
  const first = await smartsheet(`/sheets/${sheetId}/attachments?pageSize=5000&page=1`);
  const more = await Promise.all(
    Array.from({ length: (first.totalPages ?? 1) - 1 }, (_, i) => smartsheet(`/sheets/${sheetId}/attachments?pageSize=5000&page=${i + 2}`))
  );
  return [first, ...more]
    .flatMap((page) => (page.data ?? []) as { id: number; name: string; attachmentType: string; parentType: string; parentId: number }[])
    .filter((a) => a.parentType === "ROW" && a.attachmentType === "FILE" && GTP_NAME.test(a.name))
    .map((a) => ({ id: String(a.id), name: a.name, rowId: a.parentId }));
}

/** A fresh download link for one attachment of the Sales Enquiry sheet. It expires in minutes. */
export async function attachmentUrl(id: string): Promise<string | undefined> {
  return (await smartsheet(`/sheets/${gtpEnv("SMARTSHEET_SHEET_ID")}/attachments/${id}`)).url;
}
