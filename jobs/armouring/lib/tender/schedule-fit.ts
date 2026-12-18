// Company interest per item schedule (Puja, 15-Dec-26): which schedules yield the most profit and load the plant least, as one colour
// code used on the item-schedule tiles and on the quotation follow-up (prospective dockets).
//
// - Profit: the purchase-enquiry value of the last year at today's price list price (lib/tender/schedule-tiles.ts) times the margin in
//   that price, VA / (100 + VA), where VA % is the price list's proposed VA % of each line's ERP item. Ranked across schedules:
//   top third "High", middle third "Medium", the rest "Low".
// - Load: Club & Run (Kharagpur production plan, kgp_orders) open finishing balance km of the schedule's orders, divided by the plant's
//   slowest cable-km step (machine_speeds km/day summed per step; core-km steps left out) = days of work already booked.
//   Up to 15 days "Low", up to 45 "Medium", more "High". A schedule with no order in Club & Run is "Capacity not recorded": it is not
//   made at Kharagpur or not yet in the plan, so its load is not known.
// - Fit: "Best fit" = High or Medium profit with Low load; "Good fit" = High profit with Medium load, Medium with Medium, or Low
//   profit with Low load; else "Low fit". Without load: "Capacity not recorded".
import { scheduleLinesSql } from "./schedule-tiles.ts";

export type Fit = "Best fit" | "Good fit" | "Low fit" | "Overbooked" | "Capacity not recorded";
export const FIT_TONES = { "Best fit": "good", "Good fit": "accent", "Low fit": "warning", Overbooked: "critical", "Capacity not recorded": "neutral" } as const;
export const FIT_NOTE =
  "Colour = company interest. Profit: last year's purchase-enquiry value at today's price list price x the margin in it (VA / (100 + VA)), " +
  "ranked: top third High. Load: Club & Run open finishing km of the schedule / the Kharagpur plant's slowest step km per day = days booked " +
  "(up to 15 Low, up to 45 Medium). Best fit = High or Medium profit with Low load. Good fit = High profit with Medium load, Medium with " +
  "Medium, or Low profit with Low load. Overbooked (red) = more than 45 days of work already booked, whatever the profit. Capacity not recorded = " +
  "no Club & Run order of that schedule (not made at Kharagpur or not in the plan). Where the price list has no proposed VA % for an item, " +
  "a 10 % margin is assumed so value still ranks.";

const num = (s: string) => `NULLIF(regexp_replace(coalesce(${s}, ''), '[^0-9.]', '', 'g'), '')::numeric`;

/** One row per schedule: profit, profitTier, openKm, loadDays, loadTier, fit. `today` is SQL text. */
export const scheduleFitSql = (today: string) => `
  WITH pl AS (
    SELECT upper(btrim(data->>'Item Code')) AS code, upper(btrim(data->>'Item Name')) AS name, nullif(btrim(data->>'Item Level 3 Name'), '') AS level3,
           (SELECT ${num("v")} FROM jsonb_each_text(data) j(k, v) WHERE k ~* 'propos' ORDER BY k LIMIT 1) AS va
      FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = 'price list' AND btrim(coalesce(data->>'Item Code', '')) <> ''),
  lines AS (${scheduleLinesSql(today)}),
  profit AS (
    SELECT l.schedule, sum(l.value * va.v / (100 + va.v))::float8 AS profit
      FROM lines l
      LEFT JOIN LATERAL (SELECT max(CASE WHEN pl.va < 1 AND pl.va > 0 THEN pl.va * 100 ELSE pl.va END) AS v0 FROM pl WHERE pl.code = upper(btrim(split_part(l.item, '@', 2)))) x ON true
      CROSS JOIN LATERAL (SELECT coalesce(nullif(x.v0, 0), 10) AS v) va
     GROUP BY l.schedule),
  cap AS (
    SELECT min(km) AS km_per_day FROM (SELECT stage, sum(km_per_day) AS km FROM machine_speeds
      WHERE stage IS NOT NULL AND stage !~* '(insul|conduct|core)' GROUP BY stage) s WHERE km > 0),
  -- A Club & Run order's schedule: the item schedule most often recorded on enquiry lines of the same ERP item name (the tiles' own
  -- names), else the price list's Level 3 of that item name.
  hist AS (
    SELECT DISTINCT ON (nm) nm, sch FROM (
      SELECT upper(btrim(split_part(i.propose_erp_item, '@', 1))) AS nm, btrim(i.item_schedule) AS sch, count(*) AS n
        FROM enquiry_item i WHERE i.deleted_at IS NULL AND nullif(btrim(i.item_schedule), '') IS NOT NULL AND nullif(btrim(i.propose_erp_item), '') IS NOT NULL
       GROUP BY 1, 2) h ORDER BY nm, n DESC),
  club AS (
    SELECT coalesce(h.sch, pl.level3) AS schedule, sum(coalesce(o.finish_bal_km, 0))::float8 AS open_km
      FROM kgp_orders o
      LEFT JOIN hist h ON h.nm = upper(btrim(o.cable))
      LEFT JOIN (SELECT DISTINCT ON (name) name, level3 FROM pl WHERE level3 IS NOT NULL ORDER BY name) pl ON pl.name = upper(btrim(o.cable))
     WHERE NOT coalesce(o.on_hold, false) AND coalesce(h.sch, pl.level3) IS NOT NULL GROUP BY 1),
  s AS (
    SELECT coalesce(p.schedule, c.schedule) AS schedule, coalesce(p.profit, 0) AS profit, c.open_km,
           CASE WHEN c.schedule IS NOT NULL AND (SELECT km_per_day FROM cap) > 0 THEN round((c.open_km / (SELECT km_per_day FROM cap))::numeric, 1)::float8 END AS load_days
      FROM profit p FULL JOIN club c ON c.schedule = p.schedule),
  t AS (
    SELECT *, CASE WHEN profit <= 0 THEN 'Low' WHEN ntile(3) OVER (ORDER BY profit DESC) = 1 THEN 'High' WHEN ntile(3) OVER (ORDER BY profit DESC) = 2 THEN 'Medium' ELSE 'Low' END AS profit_tier,
           CASE WHEN load_days IS NULL THEN NULL WHEN load_days <= 15 THEN 'Low' WHEN load_days <= 45 THEN 'Medium' ELSE 'High' END AS load_tier
      FROM s)
  SELECT schedule, profit, profit_tier AS "profitTier", open_km AS "openKm", load_days AS "loadDays", load_tier AS "loadTier",
         CASE WHEN load_tier IS NULL THEN 'Capacity not recorded'
              WHEN load_tier = 'High' THEN 'Overbooked'
              WHEN profit_tier IN ('High', 'Medium') AND load_tier = 'Low' THEN 'Best fit'
              WHEN (profit_tier = 'High' AND load_tier = 'Medium') OR (profit_tier = 'Medium' AND load_tier = 'Medium') OR (profit_tier = 'Low' AND load_tier = 'Low') THEN 'Good fit'
              ELSE 'Low fit' END AS fit
    FROM t`;

/** Docket-level fit for the follow-up: Overbooked (red) if any of its schedules is overbooked, else the best fit among them. */
export const docketFitSql = (today: string) => `
  WITH f AS (${scheduleFitSql(today)}),
  pl AS (SELECT DISTINCT ON (upper(btrim(data->>'Item Code'))) upper(btrim(data->>'Item Code')) AS code, nullif(btrim(data->>'Item Level 3 Name'), '') AS level3
           FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = 'price list' AND btrim(coalesce(data->>'Item Code', '')) <> '' ORDER BY 1, row_no),
  ds AS (SELECT DISTINCT i.docket_no, coalesce(nullif(btrim(i.item_schedule), ''), pl.level3) AS schedule
           FROM enquiry_item i LEFT JOIN pl ON pl.code = upper(btrim(split_part(i.propose_erp_item, '@', 2))) WHERE i.deleted_at IS NULL)
  SELECT DISTINCT ON (ds.docket_no) ds.docket_no, f.fit, f.schedule
    FROM ds JOIN f ON f.schedule = ds.schedule
   ORDER BY ds.docket_no, CASE f.fit WHEN 'Overbooked' THEN 0 WHEN 'Best fit' THEN 1 WHEN 'Good fit' THEN 2 WHEN 'Low fit' THEN 3 ELSE 4 END`;
