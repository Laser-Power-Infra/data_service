import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, SqlTableDef } from "./defs.ts";

// The AUTO GTP draft and the comparison shown in the Enquiry desk's windows. Registered in TABLES (defs.ts); signed-in readers only (roles: []).
// Column names inside the SQL are the source's (migration 20261214180000_gtp).
const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const word = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });

/** A run still "running" after this long stopped with its server (laser-gtp-generation app/api/auto-gtp/route.ts STALE_MS). */
export const GTP_RUN_STALE_MINUTES = 10;

export const GTP_TABLES = {
  // The AUTO GTP pane of the preview window (app/enquiry/_gtp-preview.tsx): the values of the docket's newest finished draft, one
  // row per value, in the draft's order. `scope.key` is the docket's id. The same run the Draft download is built from
  // (lib/gtp/generate-for-record.ts) and the same Source / Tender Requirement text (lib/gtp/auto/draft.ts).
  "gtp-auto-values": {
    name: "gtp-auto-values",
    title: "AUTO GTP draft",
    columns: [
      text("item", "Item"),
      word("sl", "Sl. No."),
      text("particulars", "Particulars"),
      word("unit", "Unit"),
      text("value", "Guaranteed Value"),
      text("source", "Source"),
      text("tender", "Tender Requirement"),
      text("flag", "Reason"),
      { key: "n", label: "n", kind: "number", format: "int", hidden: true },
    ],
    source: ({ key }) => Prisma.sql`(
      SELECT (i.ord * 100000 + v.ord)::int AS "n", coalesce(i.item->>'title', '') AS "item", coalesce(v.val->>'sl', '') AS "sl",
        coalesce(v.val->>'particulars', '') AS "particulars", coalesce(v.val->>'unit', '') AS "unit", coalesce(v.val->>'value', '') AS "value",
        CASE WHEN coalesce(v.val->>'sourceType', '') = '' THEN '' ELSE (v.val->>'sourceType') || ': ' || coalesce(v.val->>'sourceRef', '') END AS "source",
        CASE WHEN coalesce(v.val->>'tenderValue', '') = '' THEN '' ELSE (v.val->>'tenderValue') || coalesce(' (' || (v.val->>'tenderRef') || ')', '') END AS "tender",
        coalesce(v.val->>'flag', '') AS "flag"
      FROM (SELECT x."result" FROM gtp_auto_run x WHERE x."recordId" = ${key ?? ""} AND x.status = 'done' ORDER BY x."createdAt" DESC LIMIT 1) r
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r."result"->'items') = 'array' THEN r."result"->'items' ELSE '[]'::jsonb END) WITH ORDINALITY AS i(item, ord)
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.item->'values') = 'array' THEN i.item->'values' ELSE '[]'::jsonb END) WITH ORDINALITY AS v(val, ord)
    ) t`,
    defaultOrder: Prisma.sql`"n" ASC`,
    tiebreak: Prisma.sql`"n" ASC`,
    defaultSort: null,
    defaultSize: 100,
    roles: [],
  } satisfies SqlTableDef,
  // The Compare window (app/enquiry/_gtp-compare.tsx): the rows of the docket's newest stored comparison of its Real GTP file with
  // its AUTO GTP draft (lib/gtp/compare.ts, written by lib/gtp/desk.ts runCompare), in the Real GTP's order. Only the
  // mismatches: matching rows are left out and counted in the window's summary (user, 15-Dec-26). `scope.key` is the
  // docket's id. Nothing else reads gtp_compare (migration 20261214210000_gtp_compare).
  "gtp-compare-rows": {
    name: "gtp-compare-rows",
    title: "Values that differ",
    columns: [
      text("product", "Item"),
      text("particulars", "Particulars"),
      word("unit", "Unit"),
      text("real", "Real GTP value"),
      text("auto", "AUTO GTP value"),
      word("result", "Difference", { tones: { Different: "critical", "Blank in AUTO": "warning", "Blank in Real": "neutral", "Only in Real": "warning", "Only in AUTO": "accent" } }),
      text("reason", "Why"),
      { key: "n", label: "n", kind: "number", format: "int", hidden: true },
    ],
    // The Real GTP value is the offered one when the file has it, else the required one.
    source: ({ key }) => Prisma.sql`(
      SELECT v.ord::int AS "n", coalesce(v.val->>'product', '') AS "product", coalesce(v.val->>'particulars', '') AS "particulars", coalesce(v.val->>'unit', '') AS "unit",
        coalesce(nullif(trim(v.val->>'offered'), ''), v.val->>'required', '') AS "real", coalesce(v.val->>'auto', '') AS "auto",
        coalesce(v.val->>'result', '') AS "result", coalesce(v.val->>'reason', '') AS "reason"
      FROM (SELECT c."rows" FROM gtp_compare c WHERE c."recordId" = ${key ?? ""} ORDER BY c."createdAt" DESC, c."id" DESC LIMIT 1) r
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r."rows") = 'array' THEN r."rows" ELSE '[]'::jsonb END) WITH ORDINALITY AS v(val, ord)
      WHERE coalesce(v.val->>'result', '') <> 'Match'
    ) t`,
    defaultOrder: Prisma.sql`"n" ASC`,
    tiebreak: Prisma.sql`"n" ASC`,
    defaultSort: null,
    defaultSize: 100,
    roles: [],
  } satisfies SqlTableDef,
};
