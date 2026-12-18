// SFG Data API -> erp_snapshot (sync_log `sfg:<table>`), then the day's logistics views -> logistics_history
// (laser-tender sync/logistics_sync.ts). Read-only towards the ERP; read through our SFG_DATA_API_URL reader (LAN only).
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { readTable } from "../../dhulagori/source.ts";
import { inTransaction, type Db } from "../sql.ts";
import { LOGISTICS, todayIst } from "../logistics-data.ts";
import type { SfgRow } from "../logistics.ts";

// laser-tender lib/logisticsData.ts:7-9
export const ERP_TABLES = ["oracle_open_contract", "oracle_balance_inv_ag_di", "oracle_balance_di_ag_ic", "oracle_open_mc", "oracle_hr_holiday", "oracle_last_3_month_sale"] as const;
export type ErpTable = (typeof ERP_TABLES)[number];
export const erpJob = (t: ErpTable) => `sfg:${t}`;
// laser-tender lib/logisticsData.ts:25 VIEWS: the pages saved each day (gaps is read from this history, not saved).
const VIEWS = ["ready", "planning", "preplan", "deadlines", "overdue"] as const;
type View = (typeof VIEWS)[number];

/** laser-tender sync/logistics_sync.ts:13. Empty answer = far more likely a fault: keep the old rows. */
export async function replaceErpTable(db: Db, table: ErpTable, rows: SfgRow[]): Promise<number> {
  if (!rows.length) throw new Error(`${table}: the ERP data API returned no rows, our copy is kept`);
  await inTransaction(db, async () => {
    await db.query("DELETE FROM erp_snapshot WHERE table_name = $1", [table]);
    for (let i = 0; i < rows.length; i += 2000) {
      await db.query(
        `INSERT INTO erp_snapshot (table_name, row_no, data)
         SELECT $1, (x.ord + $2)::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)`,
        [table, i, JSON.stringify(rows.slice(i, i + 2000))],
      );
    }
  });
  return rows.length;
}

/** laser-tender sync/logistics_sync.ts:27. Today's rows of every view (a rerun the same day replaces them). */
export async function saveHistory(db: Db, views: Pick<PrismaClient, "$queryRaw">, today: string): Promise<Record<View, number>> {
  const out = {} as Record<View, number>;
  for (const view of VIEWS) {
    const rows = await LOGISTICS[view](views, today);
    await inTransaction(db, async () => {
      await db.query("DELETE FROM logistics_history WHERE snapshot_date = $1::date AND view = $2", [today, view]);
      if (rows.length)
        await db.query(
          `INSERT INTO logistics_history (snapshot_date, view, row_no, data)
           SELECT $1::date, $2, x.ord::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)`,
          [today, view, JSON.stringify(rows)],
        );
    });
    out[view] = rows.length;
  }
  return out;
}

export interface LogisticsResult { tables: number; failed: string[]; history?: Record<View, number>; counts?: Record<string, { current: number; next: number }> }

/**
 * laser-tender sync/logistics_sync.ts:45. Every ERP table (each logged in sync_log), then the day's history.
 * `dryRun`: reads every table, returns current vs new row counts, writes nothing (history is not worked out).
 */
export async function runLogisticsSync(
  db: Db,
  views: Pick<PrismaClient, "$queryRaw">,
  opts: { dryRun?: boolean; fetchTable?: (t: ErpTable) => Promise<SfgRow[]> } = {},
): Promise<LogisticsResult> {
  const fetchTable = opts.fetchTable ?? readTable;
  const failed: string[] = [];
  const counts: Record<string, { current: number; next: number }> = {};
  let tables = 0;
  for (const t of ERP_TABLES) {
    const started = new Date();
    try {
      const rows = await fetchTable(t);
      if (opts.dryRun) {
        counts[t] = { current: (await db.query("SELECT count(*)::int AS n FROM erp_snapshot WHERE table_name = $1", [t])).rows[0].n, next: rows.length };
        if (!rows.length) failed.push(t);
        else tables++;
        continue;
      }
      const n = await replaceErpTable(db, t, rows);
      await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", [erpJob(t), started, n]);
      tables++;
    } catch (e) {
      failed.push(t);
      if (!opts.dryRun)
        await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [erpJob(t), started, String(e instanceof Error ? e.message : e).slice(0, 500)]);
    }
  }
  if (opts.dryRun) return { tables, failed, counts };
  return { tables, failed, history: await saveHistory(db, views, todayIst()) };
}

/** laser-tender lib/logisticsData.ts:47. When the logistics data was last refreshed (oldest of the tables' last good copies); null if never. */
export async function lastLogisticsSync(db: Pick<PrismaClient, "$queryRaw">): Promise<Date | null> {
  const jobs = ERP_TABLES.map(erpJob);
  const [r] = await db.$queryRaw<{ at: Date | null; n: number }[]>`
    SELECT min(at) AS at, count(*)::int AS n FROM (SELECT max(finished_at) AS at FROM sync_log WHERE ok AND job = ANY(${jobs}) GROUP BY job) x`;
  return r?.n === ERP_TABLES.length && r.at ? new Date(r.at) : null;
}
