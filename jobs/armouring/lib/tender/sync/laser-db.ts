// laser-tender's own database -> ours (user, 14-Dec-26): until the cut-over people still work in laser-tender, so what it holds
// and no source sheet does has to come across: the fields people edit on a tender row, the assignees' phone numbers, the
// costing results, and its copy of the ERP logistics tables with the day's history (both LAN-only there).
// A merge, never a replace (scripts/tender-copy.ts is the replace): rows we lack are added by primary key, the edited fields
// take laser-tender's value, and the only table replaced whole is erp_snapshot, which every logistics sync replaces anyway.
// The enquiry, item, sheet and rate tables are left to their own syncs, which are as fresh or fresher here. One transaction.
// After the cut-over (settings tender_copy_disabled, as tender:copy) people edit here, and this step refuses to run.
import { inTransaction, type Db } from "../sql.ts";

export const LASER_DB_JOB = "laser-db:merge";

/** Tender-row fields people edit in laser-tender's list (lib/tender/enquiry-edit.ts EDIT_COLUMNS): its value wins, an emptied field too. */
const EDITED = ["allocatedTo", "status", "LostStillScope", "contactNo", "emailId", "emailSubjectLine", "reverseAuctionApplicable"];
/**
 * Tender-row fields its costing jobs fill and nothing here does: the costing sheet link, and what its office parsing queue reads out
 * of the costing sheet (laser-tender lib/costingMapping.mjs: CVA, item, quantity, price basis, raw-material rates). Its value when
 * it has one; never emptied.
 */
const FILLED = ["attachmentUrl", "costingScanAttemptedAt", "cvaValue", "proposedErpItemName", "proposedQty", "priceBasis", "aluminiumPrice", "aluminiumAlloyPrice",
  "copperTapePrice", "extrudedSemiconductivePrice", "htXlpePrice", "pvcTypeSt2Price", "galvanisedSteelFlatStripPrice", "fillerPrice"];
/** Tables whose missing rows are added by primary key, parents first. */
const ADD: { table: string; key: string }[] = [
  { table: "app_setting", key: "key" },
  { table: "CostingScanRun", key: "id" },
  { table: "costing_run", key: "id" },
  { table: "item_costing", key: "id" },
  { table: "rm_detail", key: "id" },
  { table: "logistics_history", key: "snapshot_date, view, row_no" },
];
const REPLACED = "erp_snapshot";
/** laser-tender's ERP read is logged here under its own jobs, so the logistics pages show its time (logistics.ts lastLogisticsSync). */
const ERP_JOBS = "(job LIKE 'sfg:%' OR job LIKE 'tender-executive:%')";

export type LaserDbResult = { success: boolean; dryRun?: boolean; error?: string; counts: Record<string, number> };

const q = (name: string) => `"${name}"`;
const columns = async (db: Db, table: string): Promise<string[]> =>
  (await db.query(`SELECT column_name::text AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table])).rows.map((r) => r.c);
const rowsOf = async (src: Db, table: string, where = "true") => (await src.query(`SELECT row_to_json(x) AS j FROM ${q(table)} x WHERE ${where}`)).rows.map((r) => r.j);

/** Source rows into our table on the columns both sides have; returns how many were added. */
async function add(db: Db, table: string, cols: string[], rows: unknown[], conflict: string): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const res = await db.query(
      `WITH ins AS (INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) SELECT ${cols.map(q).join(", ")} FROM json_populate_recordset(null::${q(table)}, $1::text::json) ${conflict} RETURNING 1) SELECT count(*)::int AS n FROM ins`,
      [JSON.stringify(rows.slice(i, i + 500))],
    );
    n += res.rows[0].n;
  }
  return n;
}

/** `src`: laser-tender's database (read only). `db`: ours. `dryRun`: everything is done and counted, then rolled back. */
export async function syncLaserDb(src: Db, db: Db, opts: { dryRun?: boolean } = {}): Promise<LaserDbResult> {
  const counts: Record<string, number> = {};
  const started = new Date();
  try {
    const off = (await db.query(`SELECT value::text AS v FROM settings WHERE key = 'tender_copy_disabled'`)).rows[0]?.v;
    if (off && off !== "false" && off !== "null") throw new Error(`settings tender_copy_disabled = ${off}: people edit here now, nothing is brought from laser-tender`);
    // Read before the transaction: what both sides have, and the source rows.
    const common: Record<string, string[]> = {};
    for (const t of [...ADD.map((a) => a.table), REPLACED]) {
      const ours = await columns(db, t);
      common[t] = (await columns(src, t)).filter((c) => ours.includes(c));
    }
    const tenders = (await src.query(`SELECT row_to_json(x) AS j FROM (SELECT "docketNumber", ${[...EDITED, ...FILLED].map(q).join(", ")} FROM "SmartsheetTender" WHERE "docketNumber" IS NOT NULL) x`)).rows.map((r) => r.j);
    const assignees = await rowsOf(src, "tender_assignee");
    const source: Record<string, unknown[]> = {};
    for (const { table } of ADD) source[table] = await rowsOf(src, table);
    const erp = await rowsOf(src, REPLACED);
    const erpLog = (await src.query(`SELECT job, started_at::text AS s, finished_at::text AS f, ok, rows_read, rows_written, message FROM sync_log WHERE ${ERP_JOBS} AND finished_at > now() - interval '7 days'`)).rows;
    // item_costing points at enquiry_item by id: a costing is only brought when that id is the same item on both sides.
    const itemKey = `SELECT id::text AS id, md5(btrim(docket_no) || chr(31) || btrim(coalesce(primary_column, ''))) AS h FROM enquiry_item WHERE id = ANY($1::bigint[])`;
    const itemIds = [...new Set((source.item_costing as { item_id: unknown }[]).map((r) => String(r.item_id)))];
    const theirs = new Map((await src.query(itemKey, [itemIds])).rows.map((r) => [r.id, r.h]));

    const ROLLBACK = new Error("dry run");
    await inTransaction(db, async () => {
      // By docket: a row's id differs between the two databases.
      const next = (c: string) => (EDITED.includes(c) ? `r.${q(c)}` : `coalesce(r.${q(c)}, t.${q(c)})`);
      const all = [...EDITED, ...FILLED];
      counts.tenderRows = (await db.query(
        `WITH up AS (UPDATE "SmartsheetTender" t SET ${all.map((c) => `${q(c)} = ${next(c)}`).join(", ")}
           FROM json_populate_recordset(null::"SmartsheetTender", $1::text::json) AS r
           WHERE t."docketNumber" = r."docketNumber" AND (${all.map((c) => `t.${q(c)}`).join(", ")}) IS DISTINCT FROM (${all.map(next).join(", ")}) RETURNING 1) SELECT count(*)::int AS n FROM up`,
        [JSON.stringify(tenders)])).rows[0].n;
      counts.assignees = (await db.query(
        `WITH up AS (INSERT INTO tender_assignee (name, phone) SELECT name, phone FROM json_to_recordset($1::text::json) AS r(name text, phone text)
           ON CONFLICT (name) DO UPDATE SET phone = excluded.phone WHERE tender_assignee.phone IS DISTINCT FROM excluded.phone RETURNING 1) SELECT count(*)::int AS n FROM up`,
        [JSON.stringify(assignees)])).rows[0].n;
      const ours = new Map((await db.query(itemKey, [itemIds])).rows.map((r) => [r.id, r.h]));
      const sameItem = (r: { item_id: unknown }) => theirs.get(String(r.item_id)) === ours.get(String(r.item_id));
      const costings = (source.item_costing as { id: unknown; item_id: unknown }[]).filter(sameItem);
      counts.itemCostingSkipped = source.item_costing.length - costings.length;
      // a raw-material line comes only with its costing: the one brought now, or one already here
      const parents = new Set([...costings.map((r) => String(r.id)), ...(await db.query(`SELECT id::text AS id FROM item_costing`)).rows.map((r) => r.id)]);
      for (const { table, key } of ADD) {
        const rows = table === "item_costing" ? costings : table === "rm_detail" ? (source.rm_detail as { item_costing_id: unknown }[]).filter((r) => parents.has(String(r.item_costing_id))) : source[table];
        counts[table] = await add(db, table, common[table], rows, `ON CONFLICT (${key}) DO NOTHING`);
      }
      // ids came with the rows: the next one made here must be above them
      for (const t of ["costing_run", "item_costing", "rm_detail"]) await db.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), greatest((SELECT max(id) FROM ${t}), 1))`);
      if (erp.length) {
        await db.query(`DELETE FROM ${REPLACED}`);
        counts[REPLACED] = await add(db, REPLACED, common[REPLACED], erp, "");
        counts.erpLog = (await db.query(
          `WITH ins AS (INSERT INTO sync_log (job, started_at, finished_at, ok, rows_read, rows_written, message)
             SELECT job, s::timestamptz, f::timestamptz, ok, rows_read, rows_written, message FROM json_to_recordset($1::text::json) AS r(job text, s text, f text, ok boolean, rows_read int, rows_written int, message text)
             WHERE NOT EXISTS (SELECT 1 FROM sync_log l WHERE l.job = r.job AND l.finished_at = r.f::timestamptz) RETURNING 1) SELECT count(*)::int AS n FROM ins`,
          [JSON.stringify(erpLog)])).rows[0].n;
      }
      if (opts.dryRun) throw ROLLBACK;
    }).catch((e) => {
      if (e !== ROLLBACK) throw e;
    });
    const written = Object.entries(counts).reduce((n, [k, v]) => (k === "itemCostingSkipped" ? n : n + v), 0);
    if (!opts.dryRun) await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$4)", [LASER_DB_JOB, started, tenders.length, written]);
    return { success: true, dryRun: opts.dryRun || undefined, counts };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (!opts.dryRun) await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [LASER_DB_JOB, started, error.slice(0, 500)]).catch(() => {});
    return { success: false, error, counts };
  }
}
