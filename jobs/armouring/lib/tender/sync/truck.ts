// The truck requirement sheet (TRUCK_REQ) on its own, for the logistics pages' "Refresh and sync" button and the auto refresh
// (Puja, 16-Dec-26: a requisition whose FO was entered after the last copy still showed on Planning).
import type { Db } from "../sql.ts";
import { fetchTab, GOOGLE_SHEETS, gsheetsJob, replaceTab, rowsToSnapshot } from "./gsheets.ts";

export const TRUCK_KEY = "TRUCK_REQ";

/** Copy every tab of the truck requirement sheet now; each tab logged in sync_log like the daily job. */
export async function syncTruckSheet(db: Db): Promise<{ tabs: number; failed: string[] }> {
  const s = GOOGLE_SHEETS.find((x) => x.key === TRUCK_KEY);
  if (!s) return { tabs: 0, failed: ["truck sheet not configured"] };
  let tabs = 0;
  const failed: string[] = [];
  for (const tab of s.tabs) {
    const started = new Date(), job = gsheetsJob(s.key, tab.name);
    try {
      const n = await replaceTab(db, s.key, tab.name, rowsToSnapshot(await fetchTab(s.spreadsheetId, tab.name, tab.exactNumbers === true), tab.headerRow ?? 1, tab.allColumns === true));
      await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", [job, started, n]);
      tabs++;
    } catch (e) {
      failed.push(tab.name);
      await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [job, started, String(e instanceof Error ? e.message : e).slice(0, 500)]);
    }
  }
  return { tabs, failed };
}

/** When the truck sheet was last copied (the oldest of its tabs' last good copies). */
export async function lastTruckSync(db: Db): Promise<Date | null> {
  const r = await db.query(
    `SELECT min(at) AS at FROM (SELECT max(finished_at) AS at FROM sync_log WHERE ok AND job LIKE $1 GROUP BY job) x`, [`gsheets:${TRUCK_KEY}:%`]);
  return r.rows[0]?.at ? new Date(r.rows[0].at) : null;
}
