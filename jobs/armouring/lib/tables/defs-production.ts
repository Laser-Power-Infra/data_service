import { Prisma } from "../generated/prisma/client.ts";
import { CLUB_UNAPPROVED } from "../club/club.ts";
import type { TableDef } from "./defs.ts";

// Tables of the production pages (09-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// All read the plant's own database (getTableEnv picks it from the machine param = the plant upper-cased), so plants never mix.

/** PPC_ORDERS in lib/cards/load.ts, written by the sync. Not imported: that module pulls the whole sync into this registry. */
const PPC_ORDERS = "ppc_orders";

/** IST "YYYY-MM-DD HH:MM": readable, and sorts in time order as text. */
const ist = (col: string) => Prisma.raw(`to_char(${col} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`);

/** A JSON value that should be an array, as one (an empty one when it is not). */
const arr = (col: string) => Prisma.raw(`(CASE WHEN jsonb_typeof(${col}) = 'array' THEN ${col} ELSE '[]'::jsonb END)`);

export const PRODUCTION_TABLES = {
  // PPC page: orders over 99% done, as the last sync stored them.
  "ppc-orders": {
    name: "ppc-orders",
    title: "Pending production issue (PPC)",
    source: () => Prisma.sql`(
      SELECT r->>'prodOrder' AS "prodOrder", r->>'party' AS party, r->>'fgItem' AS "fgItem",
             (r->>'lowestPct')::float8 AS "lowestPct", (r->>'erpPct')::float8 AS "erpPct", r->>'lot' AS lot, r->>'clubStatus' AS "clubStatus",
             (SELECT string_agg(x, ' · ') FROM jsonb_array_elements_text(${arr("r->'left'")}) x) AS "left"
      FROM settings s, jsonb_array_elements(${arr("s.value->'rows'")}) r WHERE s.key = ${PPC_ORDERS}) t`,
    columns: [
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "party", label: "Customer", kind: "text" },
      { key: "fgItem", label: "FG item", kind: "text" },
      // "km" = two decimals, as the page showed the percentages.
      { key: "lowestPct", label: "SFG lowest stage done %", kind: "number", format: "km" },
      { key: "erpPct", label: "ERP FG produced %", kind: "number", format: "km" },
      { key: "lot", label: "Lot", kind: "text" },
      { key: "clubStatus", label: "Club & Run", kind: "text" },
      { key: "left", label: "SFG stages still open", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"prodOrder" ASC`,
    defaultSort: { key: "prodOrder", dir: "asc" },
    tiebreak: Prisma.sql`"prodOrder" ASC`,
    defaultSize: 25,
  },
  // Club & Run inbox: orders in SFG not yet approved in ERP (stored by the sync).
  "club-unapproved": {
    name: "club-unapproved",
    title: "ERP approval pending",
    source: () => Prisma.sql`(
      SELECT u->>'prodOrder' AS "prodOrder", u->>'party' AS party, u->>'cable' AS cable, left(u->>'orderDate', 10) AS "orderDate"
      FROM settings s, jsonb_array_elements(${arr("s.value")}) u WHERE s.key = ${CLUB_UNAPPROVED}) t`,
    columns: [
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "party", label: "Party", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "orderDate", label: "Order date", kind: "day" },
    ],
    defaultOrder: Prisma.sql`"prodOrder" ASC`,
    defaultSort: { key: "prodOrder", dir: "asc" },
    tiebreak: Prisma.sql`"prodOrder" ASC`,
    defaultSize: 10,
  },
  // Club & Run inbox: when each new order came, what was proposed, what the MD chose, promised against actual FG.
  "club-record": {
    name: "club-record",
    title: "New-order record",
    source: () => Prisma.sql`(
      SELECT o.prod_order AS "prodOrder", o.added_at AS "addedAt",
             CASE WHEN o.added_at IS NULL THEN 'from sheet' ELSE ${ist("o.added_at")} END AS "came",
             o.suggested_lot AS "proposed",
             coalesce(o.lot_no, CASE WHEN o.supply_from ~* '(dead|old|free)' THEN o.supply_from WHEN o.on_hold THEN 'Hold' END) AS "chose",
             (SELECT ${ist("c.at")} || ' · ' || c."by" FROM club_changes c
               WHERE c.tbl = 'order' AND c.key = o.prod_order AND c.field IN ('lotNo', 'supplyFrom', 'onHold') ORDER BY c.at DESC, c.id DESC LIMIT 1) AS "decided",
             to_char(o.promised_on, 'YYYY-MM-DD') AS "promised",
             to_char(f.at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "actual",
             (f.at AT TIME ZONE 'UTC')::date - o.promised_on AS "offBy"
      FROM kgp_orders o
      LEFT JOIN LATERAL (SELECT c.at FROM club_changes c WHERE c.tbl = 'order' AND c.key = o.prod_order AND c.field = 'finished' ORDER BY c.at, c.id LIMIT 1) f ON TRUE
      WHERE o.added_at IS NOT NULL OR o.promised_on IS NOT NULL) t`,
    columns: [
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "came", label: "Came (IST)", kind: "text" },
      { key: "proposed", label: "Proposed", kind: "text" },
      { key: "chose", label: "MD chose", kind: "text" },
      { key: "decided", label: "Decided (IST · by)", kind: "text" },
      { key: "promised", label: "Promised FG", kind: "day" },
      { key: "actual", label: "Actual FG", kind: "day" },
      { key: "offBy", label: "Days late (minus = early)", kind: "number", format: "int" },
    ],
    // Newest first; orders from the sheet after them.
    defaultOrder: Prisma.sql`"addedAt" DESC NULLS LAST`,
    defaultSort: null,
    tiebreak: Prisma.sql`"prodOrder" ASC`,
    defaultSize: 10,
  },
  // Card 1 rules page: every version with who, when, why and what changed.
  "cards-rules": {
    name: "cards-rules",
    title: "Card 1 rule changes",
    source: () => Prisma.sql`(
      SELECT version, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS "at", "by", why,
             (SELECT string_agg((c->>'path') || ': ' || coalesce(c->'old', 'null'::jsonb)::text || ' → ' || coalesce(c->'new', 'null'::jsonb)::text, '; ')
                FROM jsonb_array_elements(${arr("changes")}) c) AS "changes"
      FROM card1_rules) t`,
    columns: [
      { key: "version", label: "Version", kind: "number", format: "int" },
      { key: "at", label: "When (UTC)", kind: "text" },
      { key: "by", label: "By", kind: "text" },
      { key: "why", label: "Why", kind: "text" },
      { key: "changes", label: "What changed", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"version" DESC`,
    defaultSort: { key: "version", dir: "desc" },
    tiebreak: Prisma.sql`"version" ASC`,
    defaultSize: 25,
  },
} satisfies Record<string, TableDef>;
