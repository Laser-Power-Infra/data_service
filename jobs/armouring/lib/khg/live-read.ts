// Live read of the KHG Google Sheets for the Cable mfg unit new apps (docs/khg-apps-rules.md section 3): the app's
// read-only service account, only the allow-listed sheets, cached at most 30 s. Read only: nothing here writes a sheet.
// Server only (googleapis): browser code takes the types and pure helpers from lib/khg/live.ts.
import { google } from "googleapis";
import { KHG_SHEETS, type KhgSheet, type LiveRead } from "./live.ts";

export const LIVE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: Promise<LiveRead> }>();

const configured = () => !!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && !!process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

async function fetchTabs(sheet: KhgSheet, tabs: readonly string[]): Promise<LiveRead> {
  if (!configured()) return { ok: false, reason: "not-configured", message: "Not configured: the Google service account is not set on this server." };
  try {
    const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY!.replace(/\\n/g, "\n");
    const auth = new google.auth.JWT({ email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
    const s = google.sheets({ version: "v4", auth });
    const spreadsheetId = KHG_SHEETS[sheet];
    const meta = await s.spreadsheets.get({ spreadsheetId, fields: "sheets.properties.title" });
    const have = new Set((meta.data.sheets ?? []).map((x) => x.properties!.title!));
    const want = tabs.filter((t) => have.has(t));
    if (!want.length) return { ok: true, at: new Date(), tabs: [] };
    const r = await s.spreadsheets.values.batchGet({ spreadsheetId, ranges: want.map((t) => `'${t.replace(/'/g, "''")}'`), valueRenderOption: "FORMATTED_VALUE" });
    return { ok: true, at: new Date(), tabs: (r.data.valueRanges ?? []).map((v, i) => ({ tab: want[i], rows: (v.values ?? []).map((row) => row.map((c) => String(c ?? ""))) })) };
  } catch (e) {
    const code = (e as { code?: number })?.code;
    if (code === 403 || code === 404) return { ok: false, reason: "not-shared", message: "This sheet is not shared with the app's Google service account yet." };
    return { ok: false, reason: "error", message: "The sheet could not be read just now." };
  }
}

/** The cookie a write leaves for a short time: this reader's next page loads read the sheet afresh, on any server. */
export const FRESH_COOKIE = "khg-fresh";
export const FRESH_SECONDS = 45;

/** Did this reader just write? (Then the 30 s cache of whichever server answers is skipped.) Outside a request: no. */
async function justWrote(): Promise<boolean> {
  try {
    const { cookies } = await import("next/headers");
    return !!(await cookies()).get(FRESH_COOKIE);
  } catch {
    return false;
  }
}

/**
 * The named tabs of an allow-listed sheet, live, cached at most 30 s – but never from the cache for a reader who has
 * just written (FRESH_COOKIE), so the page shows their change at once whichever server answers. Never throws; any other
 * sheet key is refused.
 */
export async function liveTabs(sheet: KhgSheet, tabs: readonly string[]): Promise<LiveRead> {
  if (!Object.hasOwn(KHG_SHEETS, sheet)) return { ok: false, reason: "error", message: "Sheet not on the allow-list." };
  const k = [sheet, ...[...tabs].sort()].join("|");
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < LIVE_TTL_MS && !(await justWrote())) return hit.value;
  const value = fetchTabs(sheet, tabs);
  cache.set(k, { at: Date.now(), value });
  return value;
}

/** Forget every cached read on this server: called after a write. */
export const clearLive = () => cache.clear();
