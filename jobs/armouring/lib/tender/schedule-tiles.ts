// Purchase enquiries per item schedule (Puja, 15-Dec-26): for the last 1 month, 6 months and 1 year, the km enquired and their value
// at today's cost with the standard VA % = the Circulars "price list" PRICE LIST FOR TODAY of the line's ERP item (the below-MOQ
// price when the line's quantity is under the item's MOQ). Purchase enquiries only.
import type { Db } from "./sql.ts";

export interface SchedulePeriod { km: number; value: number; lines: number; unpriced: number }
export interface ScheduleTile { schedule: string; m1: SchedulePeriod; m6: SchedulePeriod; y1: SchedulePeriod; range?: SchedulePeriod }
export interface DateRange { from: string; to: string }

const num = (s: string) => `NULLIF(regexp_replace(coalesce(${s}, ''), '[^0-9.]', '', 'g'), '')::numeric`;

/**
 * One row per purchase enquiry line of the last year: schedule, km, value at today's price list price. `$today` is the reference date
 * (SQL text); the tiles and the drill-down table (tq-schedule-lines) both read it.
 */
export const scheduleLinesSql = (today: string, since = `(${today})::date - interval '1 year'`) => `
  WITH pl AS (
    SELECT DISTINCT ON (upper(btrim(data->>'Item Code'))) upper(btrim(data->>'Item Code')) AS code, nullif(btrim(data->>'Item Level 3 Name'), '') AS level3,
           ${num("data->>'PRICE LIST FOR TODAY'")} AS price, ${num("data->>'PRICE LIST FOR TODAY- BELOW MOQ'")} AS price_small, ${num("data->>'MOQ (KM)'")} AS moq
      FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = 'price list' AND btrim(coalesce(data->>'Item Code', '')) <> ''
     ORDER BY upper(btrim(data->>'Item Code')), row_no),
  line AS (
    SELECT i.id, e.docket_no, e.party_name, e.utility, e.account_holder, e.enquiry_date AS d, nullif(btrim(e.quotation_no), '') AS quotation_no,
           coalesce(nullif(btrim(i.item_schedule), ''), pl.level3, 'Item schedule not recorded') AS schedule,
           coalesce(nullif(btrim(i.propose_erp_item), ''), i.party_item_name) AS item,
           CASE WHEN i.unit ~* '^\\s*k' THEN i.qty WHEN i.unit ~* '^\\s*(m|mtr|meter|metre)' THEN i.qty / 1000 END AS km,
           pl.price, pl.price_small, pl.moq
      FROM enquiry e JOIN enquiry_item i ON i.docket_no = e.docket_no AND i.deleted_at IS NULL
      LEFT JOIN pl ON pl.code = upper(btrim(split_part(i.propose_erp_item, '@', 2)))
     WHERE e.deleted_at IS NULL AND e.enquiry_category ILIKE 'purchase' AND e.enquiry_date > least((${today})::date - interval '1 year', ${since})
       AND coalesce(btrim(i.duplicate_item), '') = '')
  SELECT *, km * CASE WHEN moq IS NOT NULL AND km < moq AND price_small IS NOT NULL THEN price_small ELSE price END AS value FROM line`;

export async function scheduleTiles(db: Db, today: string, range?: DateRange): Promise<ScheduleTile[]> {
  // A chosen date range (Puja, 15-Dec-26) is a fourth period: enquiry dates From..To, both included.
  const win = ["1 month", "6 months", "1 year"].map((p) => `d > $1::date - interval '${p}' AND d <= $1::date`);
  if (range) win.push(`d >= $2::date AND d <= $3::date`);
  const { rows } = await db.query(
    `WITH priced AS (${scheduleLinesSql("$1", range ? "$2::date - 1" : undefined)})
     SELECT schedule,
       ${win.map((w, k) => `
       coalesce(sum(km) FILTER (WHERE ${w}), 0)::float8 AS km${k},
       coalesce(sum(value) FILTER (WHERE ${w}), 0)::float8 AS v${k},
       count(*) FILTER (WHERE ${w})::int AS n${k},
       count(*) FILTER (WHERE ${w} AND value IS NULL)::int AS u${k}`).join(",")}
       FROM priced GROUP BY schedule ORDER BY ${range ? "15 DESC, 14 DESC" : "3 DESC, 2 DESC"}`, range ? [today, range.from, range.to] : [today]);
  const per = (r: Record<string, number>, k: number): SchedulePeriod => ({ km: r[`km${k}`], value: r[`v${k}`], lines: r[`n${k}`], unpriced: r[`u${k}`] });
  return rows
    .map((r) => ({ schedule: r.schedule, m1: per(r, 0), m6: per(r, 1), y1: per(r, 2), ...(range ? { range: per(r, 3) } : {}) }))
    .filter((t) => !range || t.range!.lines > 0 || t.y1.lines > 0);
}
