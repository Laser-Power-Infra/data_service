import { rolesWith } from "../access/roles.ts";
import type { ColumnDef, RowsTableDef } from "./defs.ts";
import type { Row } from "./shared.ts";

// The per-docket costing page (/quotation/costing/<docket>, laser-tender app/costing/[docket]/page.tsx): revisions, items with
// VA band, RM detail, BOM notes and warnings. scope.key = the docket. Readers: the roles that may view costing (admin included).
// Rows from laser-tender's readCostingRuns (lib/tender/costing/run.ts); loaded inside `rows` so table tests need no database.

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const num = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "plain" });
const rev: ColumnDef = { key: "revision", label: "Revision", kind: "number", format: "int" };
const ROLES = rolesWith("view.costing");
const n = (v: string | null) => (v == null ? null : Number(v));

async function runsOf(docket: string) {
  const [{ db }, { prismaDb }, { readCostingRuns }] = await Promise.all([import("../db.ts"), import("../tender/costing/prisma-db.ts"), import("../tender/costing/run.ts")]);
  return docket ? readCostingRuns(prismaDb(db), "docket_no", docket) : [];
}

const def = (name: string, title: string, columns: ColumnDef[], rows: (docket: string) => Promise<Row[]>): RowsTableDef =>
  ({ name, title, columns, defaultSort: null, defaultSize: 25, roles: ROLES, rows: (s) => rows(s.key ?? "") });

export const COSTING_TABLES = {
  // laser-tender app/costing/[docket]/page.tsx:96-101 – one line per revision, newest first
  "tq-costing-runs": def("tq-costing-runs", "Revisions",
    [rev, text("status", "Status", { tones: { DRAFT: "warning" } }), text("policy", "RM rates"), { key: "baseDate", label: "Base date", kind: "day" },
      text("createdBy", "Created by"), text("createdAt", "Created at"), { key: "items", label: "Items", kind: "number", format: "int" }],
    async (docket) => (await runsOf(docket)).map((r) => ({ revision: r.revision, status: r.status, policy: r.rm_rate_policy, baseDate: r.rm_base_date,
      createdBy: r.created_by, createdAt: r.created_at, items: r.items.length }))),

  // laser-tender app/costing/[docket]/page.tsx:105-134 – VA = MFG % + PROF % (+ approved special VA %), banded by flow_rules.va
  "tq-costing-items": def("tq-costing-items", "Items",
    [rev, text("item", "Item"), text("erpItem", "ERP item"), num("qty", "Qty"), text("unit", "Unit"), text("bom", "BOM ID"),
      num("rmCost", "RM cost"), num("drumCost", "Drum cost"), num("freight", "Freight"), num("exWorks", "Ex-works"), num("priceExGst", "Price ex GST"),
      num("gst", "GST"), num("priceInclGst", "Price incl GST"), num("va", "VA % (MFG+PROF)"),
      text("band", "VA band", { tones: { OK: "good", "Puja review": "warning", "MD approval": "critical" } })],
    async (docket) => {
      const [runs, { db }, { prismaDb }, band] = await Promise.all([runsOf(docket), import("../db.ts"), import("../tender/costing/prisma-db.ts"), import("../tender/costing/profit-band.ts")]);
      const bands = await band.readBands(prismaDb(db));
      return runs.flatMap((r) => r.items.map((it) => {
        const va = it.pct ? it.pct.mfg + it.pct.profit + (it.va_pct == null ? 0 : Number(it.va_pct)) : null;
        return { revision: r.revision, item: it.it_code, erpItem: it.erp_item, qty: n(it.qty), unit: it.unit, bom: it.bom_id ?? it.bom_match_note,
          rmCost: n(it.rm_cost), drumCost: n(it.drum_cost), freight: n(it.freight), exWorks: n(it.ex_works), priceExGst: n(it.price_ex_gst), gst: n(it.gst),
          priceInclGst: n(it.price_incl_gst), va: va == null ? null : Math.round(va * 1e4) / 100, band: va == null ? null : band.BAND_TEXT[band.vaBand(va, bands)] };
      }));
    }),

  // laser-tender app/costing/[docket]/page.tsx:139-145 – BOM match note and warnings per item
  "tq-costing-notes": def("tq-costing-notes", "BOM match and warnings",
    [rev, text("item", "Item"), text("kind", "Kind", { tones: { "BOM match": "critical", Warning: "warning" } }), text("note", "Note")],
    async (docket) => (await runsOf(docket)).flatMap((r) => r.items.flatMap((it) => [
      ...(it.bom_match_note ? [{ revision: r.revision, item: it.it_code, kind: "BOM match", note: it.bom_match_note }] : []),
      ...it.warnings.map((w) => ({ revision: r.revision, item: it.it_code, kind: "Warning", note: w })),
    ]))),

  // laser-tender app/costing/[docket]/page.tsx:146-164 – RM detail with source and formula
  "tq-costing-rm": def("tq-costing-rm", "RM detail",
    [rev, text("item", "Item"), text("rm", "RM"), num("consumption", "Consumption"), text("unit", "Unit"), num("rate", "Rate"),
      { key: "rateDate", label: "Rate date", kind: "day" }, num("amount", "Amount"), text("source", "Source"), text("sourceRef", "Source ref"), text("formula", "Formula")],
    async (docket) => (await runsOf(docket)).flatMap((r) => r.items.flatMap((it) => it.rm.map((x) => ({ revision: r.revision, item: it.it_code, rm: x.rm_name,
      consumption: n(x.consumption), unit: x.unit, rate: n(x.rate), rateDate: x.rate_date, amount: n(x.amount), source: x.consumption_source,
      sourceRef: x.source_ref, formula: x.formula }))))),
} satisfies Record<string, RowsTableDef>;
