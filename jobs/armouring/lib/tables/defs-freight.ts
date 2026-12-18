import { FO_DAYS } from "../freight/rules.ts";
import { Prisma } from "../generated/prisma/client.ts";
import type { SqlTableDef } from "./defs.ts";

// Freight auction (user, 16-Dec-26): the tables of /logistics/auction, one per inner tab. Read live: a bid changes them at any
// moment, so the page passes the definition itself (tableProps({ def })), which is not cached.
const sqlDef = (d: SqlTableDef) => d;
const ist = (col: string) => Prisma.raw(`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH12:MI AM')`);

export const FREIGHT_TABLES = {
  "tq-log-auction": sqlDef({
    name: "tq-log-auction",
    title: "Loads for auction",
    roles: [],
    source: () => Prisma.sql`(
      SELECT l.id::text AS id, l.req_no AS "reqNo",
             CASE l.stage WHEN 'NEW' THEN CASE WHEN l.closed_in_sheet THEN 'FO already made' ELSE 'New' END WHEN 'ALLOTMENT' THEN CASE WHEN x.transporters IS NULL THEN 'Accept or reject' ELSE 'Make FO' END WHEN 'FO_TRUCK' THEN 'Truck number' WHEN 'DONE' THEN 'Done' WHEN 'CANCELLED' THEN 'Cancelled'
               ELSE CASE WHEN a.starts_at > now() THEN 'Scheduled' ELSE 'Live' END END AS stage,
             l.loading, l.unloading, l.party, l.truck_type AS "truckType", l.trucks_needed AS trucks, l.required_date AS "requiredDate",
             CASE WHEN l.stage <> 'NEW' THEN ${ist("a.starts_at")} END AS "startsAt", CASE WHEN l.stage <> 'NEW' THEN ${ist("a.ends_at")} END AS "endsAt",
             CASE WHEN l.stage <> 'NEW' THEN b.bids END AS bids, CASE WHEN l.stage <> 'NEW' THEN b.l1 END AS "l1Rate", CASE WHEN l.stage <> 'NEW' THEN b.n1 END AS "l1Name",
             CASE WHEN l.stage <> 'NEW' THEN b.l2 END AS "l2Rate", CASE WHEN l.stage <> 'NEW' THEN b.n2 END AS "l2Name",
             coalesce(x.transporters, s.tp) AS "allottedTo", coalesce(x.fos, s.fo) AS fo, x.placed AS "truckNos", l.weight_mt AS "weightMt", l.drums, l.item, l.di_nos AS "diNos",
             CASE WHEN l.sheet_changed THEN 'Changed in the sheet after the auction started' ELSE nullif(l.stage_reason, '') END AS note
      FROM fd_load l
      LEFT JOIN LATERAL (SELECT * FROM fd_auction WHERE load_id = l.id ORDER BY id DESC LIMIT 1) a ON true
      LEFT JOIN LATERAL (SELECT count(*)::int AS bids, max(rate) FILTER (WHERE n = 1) AS l1, max(name) FILTER (WHERE n = 1) AS n1, max(rate) FILTER (WHERE n = 2) AS l2, max(name) FILTER (WHERE n = 2) AS n2 FROM (
        SELECT c.rate, t.name, row_number() OVER (ORDER BY c.rate, c.id) AS n FROM (
          SELECT DISTINCT ON (transporter_id) id, transporter_id, rate FROM fd_bid WHERE auction_id = a.id AND voided_at IS NULL ORDER BY transporter_id, id DESC) c JOIN fd_transporter t ON t.id = c.transporter_id) r) b ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT t.name, ', ') AS transporters, string_agg(DISTINCT f.fo_no, ', ') AS fos,
          (SELECT string_agg(k.truck_no, ', ' ORDER BY k.id) FROM fd_truck k JOIN fd_allotment m ON m.id = k.allotment_id WHERE m.load_id = l.id AND m.cancelled_at IS NULL) AS placed
        FROM fd_allotment m JOIN fd_transporter t ON t.id = m.transporter_id LEFT JOIN fd_fo f ON f.id = m.fo_id WHERE m.load_id = l.id AND m.cancelled_at IS NULL) x ON true
      LEFT JOIN (SELECT btrim(data->>'b') AS req, string_agg(DISTINCT btrim(data->>'FO NO'), ', ') AS fo, string_agg(DISTINCT btrim(data->>'TP NAME', E' \\r\\n'), ', ') AS tp
        FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name = 'REQ VS FREIGHT ORDER' AND btrim(data->>'b') IN (SELECT req_no FROM fd_load WHERE stage = 'NEW' AND closed_in_sheet)
          AND btrim(data->>'FO NO') <> '' GROUP BY 1) s ON s.req = l.req_no AND l.stage = 'NEW' AND l.closed_in_sheet
      WHERE NOT (l.stage = 'NEW' AND l.closed_in_sheet) OR (s.fo IS NOT NULL AND initcap(l.required_date) IN (
        SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date + d, 'DD-Mon-YYYY') FROM generate_series(${-FO_DAYS}::int, 60) d))) t`,
    columns: [
      { key: "reqNo", label: "Requisition", kind: "text", copy: true },
      { key: "stage", label: "Stage", kind: "text", tones: { New: "accent", "FO already made": "neutral", Scheduled: "accent", Live: "critical", "Accept or reject": "warning", "Make FO": "warning", "Truck number": "warning", Done: "good", Cancelled: "neutral" } },
      { key: "loading", label: "Loading", kind: "text" },
      { key: "unloading", label: "Unloading", kind: "text" },
      { key: "party", label: "Party", kind: "text" },
      { key: "truckType", label: "Truck type", kind: "text" },
      { key: "trucks", label: "Trucks", kind: "number", format: "int" },
      { key: "requiredDate", label: "Requirement date", kind: "text" },
      { key: "startsAt", label: "Auction starts", kind: "text" },
      { key: "endsAt", label: "Auction ends", kind: "text" },
      { key: "bids", label: "Bidders", kind: "number", format: "int" },
      { key: "l1Name", label: "L1 transporter", kind: "text" },
      { key: "l1Rate", label: "L1 rate per truck", kind: "number", format: "int" },
      { key: "l2Name", label: "L2 transporter", kind: "text" },
      { key: "l2Rate", label: "L2 rate per truck", kind: "number", format: "int" },
      { key: "allottedTo", label: "Allotted to", kind: "text" },
      { key: "fo", label: "FO", kind: "text", copy: true },
      { key: "truckNos", label: "Truck numbers", kind: "text" },
      { key: "weightMt", label: "Weight (MT)", kind: "text" },
      { key: "drums", label: "Drums", kind: "text" },
      { key: "item", label: "Items", kind: "text" },
      { key: "diNos", label: "ERP DI no", kind: "text" },
      { key: "note", label: "Note", kind: "text" },
      { key: "id", label: "Row", kind: "time", hidden: true },
    ],
    defaultOrder: Prisma.sql`array_position(ARRAY['Live', 'Scheduled', 'Accept or reject', 'Make FO', 'Truck number', 'New', 'FO already made', 'Done', 'Cancelled'], "stage")`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id"::int DESC`,
    defaultSize: 50,
    stats: [
      { label: "All loads", sql: Prisma.sql`count(*)`, filter: { key: "stage", values: [] } },
      { label: "New", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'New')`, filter: { key: "stage", values: ["New"] } },
      { label: "FO already made", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'FO already made')`, filter: { key: "stage", values: ["FO already made"] } },
      { label: "In auction", sql: Prisma.sql`count(*) FILTER (WHERE "stage" IN ('Scheduled', 'Live'))`, filter: { key: "stage", values: ["Scheduled", "Live"] } },
      { label: "Accept or reject", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'Accept or reject')`, filter: { key: "stage", values: ["Accept or reject"] } },
      { label: "Make FO", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'Make FO')`, filter: { key: "stage", values: ["Make FO"] } },
      { label: "Truck number", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'Truck number')`, filter: { key: "stage", values: ["Truck number"] } },
      { label: "Done", sql: Prisma.sql`count(*) FILTER (WHERE "stage" = 'Done')`, filter: { key: "stage", values: ["Done"] } },
    ],
  }),
  "tq-log-auction-transporters": sqlDef({
    name: "tq-log-auction-transporters",
    title: "Transporters for auctions",
    roles: [],
    source: () => Prisma.sql`(
      SELECT t.id::text AS id, t.name, c.mobiles, t.trusted, t.active, t.routes, t.truck_types AS "truckTypes", t.remarks,
             (SELECT count(DISTINCT auction_id)::int FROM fd_bid WHERE transporter_id = t.id) AS bids,
             (SELECT count(*)::int FROM fd_allotment WHERE transporter_id = t.id AND cancelled_at IS NULL) AS won
      FROM fd_transporter t
      LEFT JOIN LATERAL (SELECT string_agg(mobile, ', ' ORDER BY id) AS mobiles FROM fd_contact WHERE transporter_id = t.id AND active) c ON true) t`,
    columns: [
      { key: "name", label: "Transporter", kind: "text" },
      { key: "mobiles", label: "Mobile numbers", kind: "text", format: "phone" },
      { key: "trusted", label: "Trusted", kind: "bool" },
      { key: "active", label: "Active", kind: "bool" },
      { key: "routes", label: "Routes", kind: "text" },
      { key: "truckTypes", label: "Truck types", kind: "text" },
      { key: "bids", label: "Auctions bid in", kind: "number", format: "int" },
      { key: "won", label: "Loads won", kind: "number", format: "int" },
      { key: "remarks", label: "Remarks", kind: "text" },
      { key: "id", label: "Row", kind: "time", hidden: true },
    ],
    defaultOrder: Prisma.sql`"name" ASC`,
    defaultSort: { key: "name", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 50,
  }),
  "tq-log-auction-history": sqlDef({
    name: "tq-log-auction-history",
    title: "Auction history",
    roles: [],
    source: () => Prisma.sql`(
      SELECT id::text AS id, ${ist("created_at")} AS "when", to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, actor, initcap(replace(action, '_', ' ')) AS action, req_no AS "reqNo", detail
      FROM fd_audit) t`,
    columns: [
      { key: "when", label: "When", kind: "time" },
      { key: "day", label: "Day", kind: "day" },
      { key: "actor", label: "By", kind: "text" },
      { key: "action", label: "What", kind: "text" },
      { key: "reqNo", label: "Requisition", kind: "text" },
      { key: "detail", label: "Detail", kind: "text", wrap: true },
      { key: "id", label: "Row", kind: "time", hidden: true },
    ],
    defaultOrder: Prisma.sql`"id"::int DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id"::int DESC`,
    defaultSize: 50,
  }),
};
