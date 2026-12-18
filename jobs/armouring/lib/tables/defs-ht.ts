import type { RowsTableDef, TableScope } from "./defs.ts";
import type { Row } from "./shared.ts";
import type { HtPlan } from "../dhulagori/ht-plan.ts";
import { choiceRows, HT_STAGES, rateRows, STAGE_LABEL } from "../dhulagori/ht-rules.ts";

// Poly Park HT cable plan and rules (MD, 12-Dec-26): Dhulagori's own tables, no rows for any other plant. The plan is
// imported inside `rows` (it pulls in the database, which the plain table tests must not load).

const dg = (d: Omit<RowsTableDef, "rows"> & { rows: (s: TableScope) => Promise<Row[]> }): RowsTableDef => ({ ...d, rows: async (s) => (s.machine === "DHULAGORI" ? d.rows(s) : []) });
const plan = async () => (await (await import("../dhulagori/ht-load.ts")).loadHtPlan()).plan;
const stage = (s: string) => STAGE_LABEL[s as keyof typeof STAGE_LABEL] ?? s;
const stageNo = (s: string) => HT_STAGES.indexOf(s as (typeof HT_STAGES)[number]);

// ---- Row builders (pure, tested in tests/dhulagori/ht-plan.test.ts) ----

export const htPlanRows = (p: HtPlan): Row[] =>
  p.rows.map((r, i) => ({
    key: `${i}`, day: r.day, machine: r.machine, stage: stage(r.stage), stageNo: stageNo(r.stage), prodOrder: r.prodOrder, lotNo: r.lotNo, party: r.party, cable: r.cable,
    qty: r.qty, unit: r.unit, rate: r.rate, dayPct: Math.round(r.share * 100), feed: r.feed, labels: r.labels.join(" · ") || null,
  }));
export const htHeldRows = (p: HtPlan): Row[] => [
  ...p.held.map((h, i) => ({ key: `h${i}`, prodOrder: h.prodOrder, lotNo: h.lotNo, party: h.party, cable: h.cable, stage: stage(h.stage), stageNo: stageNo(h.stage), left: h.left, unit: h.unit, code: h.code, text: h.text })),
  ...p.notPlanned.map((n, i) => ({ key: `n${i}`, prodOrder: n.prodOrder, lotNo: n.lotNo, party: null, cable: null, stage: "Whole order", stageNo: -1, left: null, unit: null, code: n.code, text: n.text })),
];
export const htRouteRows = (p: HtPlan): Row[] =>
  p.orders.flatMap((o) =>
    o.routes.map((r) => ({
      key: `${o.prodOrder}|${r.stage}`, prodOrder: o.prodOrder, lotNo: o.lotNo, cable: o.cable, armour: o.armour, core: o.core, stage: stage(r.stage), stageNo: stageNo(r.stage), rule: r.rule,
      machines: r.choices.map((c) => `${c.machine} ${c.rate ?? "rate to confirm"}`).join(" → ") || null, code: r.hold?.code ?? null, hold: r.hold?.text ?? null, outerEnd: o.outerEnd,
    })),
  );

const CODE_TONE = { tones: { B6: "warning", K1: "warning", K2: "warning", K3: "warning", K5: "warning", K7: "warning", A1: "neutral", Q1: "critical", Q2: "critical", Q3: "critical", Q5: "critical" } } as const;

export const HT_TABLES = {
  "dg-ht-plan": dg({
    name: "dg-ht-plan",
    title: "HT plan – day by day",
    columns: [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "machine", label: "Machine", kind: "text" },
      { key: "stage", label: "Stage", kind: "text" },
      { key: "stageNo", label: "Stage no.", kind: "number", format: "int", hidden: true },
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "party", label: "Party", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "qty", label: "Plan", kind: "number", format: "km" },
      { key: "unit", label: "Unit", kind: "text" },
      { key: "rate", label: "Rule rate / day", kind: "number", format: "plain" },
      { key: "dayPct", label: "% of day", kind: "number", format: "int" },
      { key: "feed", label: "Feed from", kind: "text" },
      { key: "labels", label: "Note", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 25,
    rows: async () => {
      const p = await plan();
      return p ? htPlanRows(p) : [];
    },
  }),
  "dg-ht-held": dg({
    name: "dg-ht-held",
    title: "HT plan – to confirm",
    columns: [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "code", label: "Code", kind: "text", ...CODE_TONE },
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "party", label: "Party", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "stage", label: "Stage", kind: "text" },
      { key: "stageNo", label: "Stage no.", kind: "number", format: "int", hidden: true },
      { key: "left", label: "Not planned", kind: "number", format: "km" },
      { key: "unit", label: "Unit", kind: "text" },
      { key: "text", label: "Why", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 25,
    rows: async () => {
      const p = await plan();
      return p ? htHeldRows(p) : [];
    },
  }),
  "dg-ht-routes": dg({
    name: "dg-ht-routes",
    title: "HT plan – machine and rate per order and stage",
    columns: [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "armour", label: "Armour (BOM)", kind: "text" },
      { key: "core", label: "Core made at", kind: "text" },
      { key: "stage", label: "Stage", kind: "text" },
      { key: "stageNo", label: "Stage no.", kind: "number", format: "int", hidden: true },
      { key: "rule", label: "Rule", kind: "text" },
      { key: "machines", label: "Machines in order of choice · rule rate", kind: "text" },
      { key: "code", label: "Code", kind: "text", ...CODE_TONE },
      { key: "hold", label: "To confirm", kind: "text" },
      { key: "outerEnd", label: "Outer sheath ends", kind: "day" },
    ],
    defaultSort: null,
    defaultSize: 25,
    rows: async () => {
      const p = await plan();
      return p ? htRouteRows(p) : [];
    },
  }),
  "dg-ht-choices": dg({
    name: "dg-ht-choices",
    title: "HT rules – machine and order of choice",
    columns: [
      { key: "stage", label: "Stage", kind: "text" },
      { key: "rule", label: "Rule", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "machines", label: "Machines in order of choice", kind: "text" },
      { key: "over", label: "Replaces", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 50,
    rows: async () => choiceRows(),
  }),
  "dg-ht-rates": dg({
    name: "dg-ht-rates",
    title: "HT rules – daily rate",
    columns: [
      { key: "stage", label: "Stage", kind: "text" },
      { key: "machine", label: "Machine", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "rate", label: "Rate", kind: "number", format: "plain" },
      { key: "unit", label: "Unit", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 50,
    rows: async () => rateRows(),
  }),
  // What the Poly Park sync reads (npm run sync:polypark, and the ERP / Grid pull): each source, when it was last read
  // without error and the last error (user, 15-Dec-26). Shown on Dhulagori's Connectors page.
  "dg-connectors": dg({
    name: "dg-connectors",
    title: "Poly Park sync sources",
    columns: [
      { key: "code", label: "Source", kind: "text" },
      { key: "href", label: "Link", kind: "text", hidden: true },
      { key: "name", label: "Sheet / table", kind: "text" },
      { key: "use", label: "Used for", kind: "text" },
      { key: "at", label: "Last refreshed", kind: "time" },
      { key: "problem", label: "Last error", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 10,
    rows: async () => {
      const [{ db, dbFor }, { PP_HT_INPUT }, { PP_HT_LOTS }, { PP_KGP_TRANSFERS, ERP_DUMP_SHEET, STOCK_TRANSFER_TAB }, { HT_RULES }] = await Promise.all([
        import("../db.ts"), import("../dhulagori/ht-plan.ts"), import("../dhulagori/lot-sheet.ts"), import("../dhulagori/kgp-transfers.ts"), import("../dhulagori/ht-rules.ts"),
      ]);
      const pp = dbFor("dhulagori");
      const [input, lots, tr, runs] = await Promise.all([
        pp.setting.findUnique({ where: { key: PP_HT_INPUT }, select: { updatedAt: true } }),
        pp.setting.findUnique({ where: { key: PP_HT_LOTS }, select: { value: true } }),
        pp.setting.findUnique({ where: { key: PP_KGP_TRANSFERS }, select: { value: true } }),
        db.dgSyncRun.findMany({ orderBy: { startedAt: "desc" }, take: 40 }), // ERP / Grid pull (lib/dhulagori/sync.ts)
      ]);
      const api = process.env.SFG_DATA_API_URL ?? "#";
      const sheet = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`;
      const read = (v: unknown) => v as { readAt?: string | null; lastError?: string | null } | null;
      const run = (source: string) => {
        const ok = runs.find((r) => r.source === source && r.ok);
        const last = runs.find((r) => r.source === source);
        return { at: (ok?.finishedAt ?? null)?.toISOString() ?? null, problem: last && !last.ok ? (last.error ?? "Did not finish") : null };
      };
      return [
        { code: "SFG", name: "SFG Data API – Poly Park HT orders", href: api, use: "HT orders: stage balances, done, HOD, BOM", at: input?.updatedAt.toISOString() ?? null, problem: null },
        { code: "Lots", name: HT_RULES.lotSheet.title, href: sheet(HT_RULES.lotSheet.id), use: "Club & Run lots and their orders", at: read(lots?.value)?.readAt ?? null, problem: read(lots?.value)?.lastError ?? null },
        { code: "Transfers", name: `ERP dump – ${STOCK_TRANSFER_TAB}`, href: sheet(ERP_DUMP_SHEET), use: "Kharagpur HT core sent to Poly Park", at: read(tr?.value)?.readAt ?? null, problem: read(tr?.value)?.lastError ?? null },
        { code: "ERP", name: "SFG Data API – ERP stock movements", href: api, use: "Production per day", ...run("ERP") },
        { code: "Grid", name: "SFG Data API – Grid production", href: api, use: "Grid production", ...run("GRID") },
      ];
    },
  }),
} satisfies Record<string, RowsTableDef>;
