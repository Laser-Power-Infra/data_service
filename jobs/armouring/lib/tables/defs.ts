import { Prisma } from "../generated/prisma/client.ts";
import { SUPPLY_FROM } from "../club/club.ts";
import type { PageSize, Row, Tone } from "./shared.ts";
import { FACTORY_A_TABLES } from "./defs-factory-a.ts";
import { FACTORY_B_TABLES } from "./defs-factory-b.ts";
import { PRODUCTION_TABLES } from "./defs-production.ts";
import { OTHER_TABLES } from "./defs-other.ts";
import { OFFERS_TABLES } from "./defs-offers.ts";
import { FLOW_TABLES } from "./defs-flow.ts";
import { MISC_TABLES } from "./defs-misc.ts";
import { HT_TABLES } from "./defs-ht.ts";
import { DRUM_TABLES } from "./defs-drum.ts";
import { CARD_ACCESS_TABLES } from "./defs-card-access.ts";
import { KHG_TABLES } from "./defs-khg.ts";
import { TENDER_TABLES } from "./defs-tender.ts";
import { STANDARD_TABLES } from "./defs-standard.ts";
import { COSTING_TABLES } from "./defs-costing.ts";
import { PRICE_MOVE_TABLES } from "./defs-price-move.ts";
import { ENQUIRY_WRITE_TABLES } from "./defs-enquiry-write.ts";
import { MARKETING_TABLES } from "./defs-marketing.ts";
import { DIST_TABLES } from "./defs-dist.ts";
import { GTP_TABLES } from "./defs-gtp.ts";
import { CONTACT_TABLES } from "./defs-contacts.ts";
import { LOGISTICS_TABLES } from "./defs-logistics.ts";
import { FREIGHT_TABLES } from "./defs-freight.ts";

// The whitelist. Table names, column names and SQL sources reach the database only from this file;
// request input is only ever matched against it and bound as values.
//
// HOW TO ADD A TABLE (one definition + one line in TABLES below):
//   1. Write the definition. Two kinds, same API (/api/tables/<name>, /facets) and same UI:
//      - SQL:      { name, title, columns, source: (scope) => Prisma.sql`(SELECT ... AS "colKey" ...) t`,
//                    defaultOrder: Prisma.sql`"km" DESC`, tiebreak: Prisma.sql`"prodOrder" ASC`, defaultSort, defaultSize }
//                  Paged, sorted, searched and faceted in Postgres. Every column key must be an alias of the source.
//      - Computed: { name, title, columns, rows: async (scope) => Row[], defaultSort, defaultSize }
//                  For rows built in TypeScript (planner, Club & Run insight, joins). The function returns every row
//                  of the scope; lib/tables/memory.ts pages, sorts, searches and facets them on the server, so the
//                  browser still gets one page. Read through the cached loaders (lib/cached.ts, e.g. clubData) so a
//                  page turn does not rebuild everything; values must be string | number | boolean | null.
//      `scope.machine` is the `machine` param (a machine code, or the plant upper-cased for plant-wide tables).
//   2. Add `"<name>": def,` to TABLES. A def kept in another file is imported here (type-only imports back from
//      this file are fine). Then render it: <ServerTable name="<name>" machineCode=... /> (components/table/server-table).
// Column kinds decide the controls: text = value list with counts + "contains" box; bool = Any/Yes/No;
// day ("YYYY-MM-DD" text) = date range; number = min/max range; time = sort only. No whole-table search
// (user, 15-Dec-26): a column's "contains" box is the search. Formatting is `format`; nothing page-specific goes into the table component.
//
// MORE (column fields, ServerTable props):
//   - Text edit: { key: "loiNo", ..., editText: true } -> with an EditSpec (as for `edit` dropdowns) its pencil opens a text box; Enter or leaving it saves.
//             editText: "multiline" -> a text area (Enter = new line, Ctrl/Cmd+Enter or leaving it saves). Every edit opens by its pencil.
//   - Link:   { key: "prodOrder", ..., href: "/factory/orders" }  -> /<plant>/factory/orders/<value>. `hrefKey: "id"` links
//             by another column's value; give that column `hidden: true` if it is not to be shown (it is still fetched).
//   - Web link: { key: "driveLink", ..., link: true } -> an http(s) value shows as "Open" (new tab); the export keeps the address.
//   - Copy:   { key: "docketNumber", ..., copy: true } -> a copy button beside the value (also beside a custom or edit cell).
//   - Tones:  { key: "status", ..., tones: { Late: "critical", "Due soon": "warning", Done: "good" } } -> badge per value.
//   - Scope:  <ServerTable name="order-drums" machineCode="KGP" scopeKey={prodOrder} /> -> `scope.key` in source/rows,
//             always bound: source: ({ key }) => Prisma.sql`(... WHERE prod_order = ${key}) t`. `machine` stays the plant.
//   - Start:  <ServerTable ... initialFilters={{ status: ["Open"] }} initialSort={{ key: "km", dir: "desc" }} />
//             e.g. from ?status=; checked against the whitelist like a request (an invalid start is dropped).
//   - Access: roles: [] = signed-in readers only (e.g. Business Flow), roles: ["admin"] = those roles only; absent = public
//             like the rest of the dashboard. Anyone else gets "Unknown table" from /api/tables (lib/tables/handlers.ts mayRead).
//   - Custom cells / row actions: write a small "use client" wrapper and render
//             <ServerDataTable {...props} cells={{ status: (row) => <MyBadge .../> }} rowActions={{ header: "", cell: (row) => <form action={act}>...</form> }} />
//             with props = await tableProps({ name, machineCode, ... }) from components/table/server-table (server side).

/** text, bool, day: filter values with counts. number, day: range. time: sort only. */
export type ColumnKind = "text" | "bool" | "day" | "number" | "time";
export const FILTER_KINDS: readonly ColumnKind[] = ["text", "bool", "day"];
/** Kinds with a typed "contains" filter, and kinds with a from/to range. */
export const TEXT_KINDS: readonly ColumnKind[] = ["text"];
export const RANGE_KINDS: readonly ColumnKind[] = ["number", "day"];

export type ColumnDef = {
  /** Also the column's alias in the table's source query. */
  key: string;
  label: string;
  kind: ColumnKind;
  /** One row can hold several values; the source also exposes them as the array "<key>Arr". SQL tables only. */
  array?: boolean;
  /** How a number is shown: km with two decimals, a whole number, bobbins still to wind, or as stored; phone: each number a badge that dials. */
  format?: "km" | "bal" | "int" | "toWind" | "plain" | "phone"; // bal: km, below 0.05 shown as "–" (Club & Run, MD 08-Dec-26)
  /** A copy button beside the value (docket no., quotation no.); its click never opens the row. */
  copy?: boolean;
  /** A yes/no column's words for yes and no, in cells and in its filter. Default "Yes" / "No". */
  words?: readonly [string, string];
  /** Editable by an admin through a dropdown of these values (a bool column: "true" / "false"). */
  edit?: readonly string[];
  /** Editable as free text by a reader given an EditSpec (a text column): pencil, type, Enter or click away saves.
   *  "multiline": a text area, Enter is a new line, Ctrl/Cmd+Enter or click away saves; the cell keeps the line breaks. */
  editText?: boolean | "multiline";
  /** The cell links to `/<plant>${href}/<value>` (href without the plant, e.g. "/factory/orders"); an href without the leading
   *  slash is from the site root, no plant (e.g. "quotation/costing" -> /quotation/costing/<value>). */
  href?: string;
  /** With `href`: link by this column's value instead of the cell's own (e.g. an id behind a readable label). */
  hrefKey?: string;
  /** The value is a web address: an http(s) value shows as "Open" and opens in a new tab; any other value stays plain text. */
  link?: boolean;
  /** The cell is a status word: its badge tone by value. Status is always a word, never colour alone. */
  tones?: Readonly<Record<string, Tone>>;
  /** Fetched and usable by `hrefKey` or a custom cell, but not shown and not in the column picker. */
  hidden?: boolean;
  /** Another column's value shown small under this cell, also while it is edited (e.g. when a status was last updated). */
  note?: string;
  /** Long text (party item names): wider column, wrapped, three lines shown and the rest scrolls inside the cell; rows keep one height (user, 16-Dec-26). */
  wrap?: boolean;
  /** The column's width in px, when its custom cell needs more than the label gives (a picture and a name, a meter). */
  width?: number;
  /** A hidden "day" column whose date shows in this cell (as its note): its From / To filter goes in this column's filter. */
  rangeOf?: string;
  /** Hidden "number" columns whose Min / Max filters go in this column's filter (user, 16-Dec-26). */
  ranges?: readonly { key: string; label: string }[];
  /** Neighbouring columns of one group show as a single column with this name; the dropdown in its header opens all of them (user, 16-Dec-26). */
  group?: string;
};

const YES_NO_EDIT = ["true", "false"] as const;

export type TableScope = {
  machine: string;
  /** first shift day of the latest-entries window */
  since: Date;
  /** The `key` param ("" when none): the one order / item / lot a detail page's list belongs to. Bind it; never an identifier. Always set by the server; optional only so older test scopes still type-check. */
  key?: string;
};

type BaseDef = {
  name: string;
  title: string;
  unit?: string;
  columns: ColumnDef[];
  /** The default order as the table header shows it; null when it is not a single visible column. */
  defaultSort: { key: string; dir: "asc" | "desc" } | null;
  defaultSize: PageSize;
  /** Who may read it through /api/tables. Absent: anyone (the dashboard is public). [] = any signed-in user; a list = only these roles. */
  roles?: readonly string[];
  /** The full column list, read when the table is served (e.g. headers a Google Sheet adds later); `columns` are the known ones. */
  columnsFor?: () => Promise<ColumnDef[]>;
};

export type SqlTableDef = BaseDef & {
  /** A relation aliased `t` whose columns are the column keys, already limited to this table's fixed scope. */
  source: (scope: TableScope) => Prisma.Sql;
  /** Order when the reader has not chosen one. Constant SQL. */
  defaultOrder: Prisma.Sql;
  /** Appended to every ORDER BY so paging is stable. Constant SQL. */
  tiebreak: Prisma.Sql;
  /** Figures over the rows that match (search and filters), shown as tiles above the table: an aggregate over `t`, constant SQL. */
  stats?: readonly { label: string; sql: Prisma.Sql; /** A line under the figure. */ note?: string;
    /** A click on the figure filters the table: these values of this column (empty values = clear the columns of the other figures). */
    filter?: { key: string; values: readonly string[] } }[];
};

export type RowsTableDef = BaseDef & {
  /** Every row of the scope, in the order shown when neither the reader nor `defaultSort` picks one. */
  rows: (scope: TableScope) => Promise<Row[]>;
};

export type TableDef = SqlTableDef | RowsTableDef;
export const isRowsDef = (def: TableDef): def is RowsTableDef => "rows" in def;
/** The definition with its columns as of now (`columnsFor`), for every request and the first page. */
export const withColumns = async <D extends TableDef>(def: D): Promise<D> => (def.columnsFor ? { ...def, columns: await def.columnsFor() } : def);

const orderColumns: ColumnDef[] = [
  { key: "prodOrder", label: "Order", kind: "text" },
  { key: "customer", label: "Customer", kind: "text" },
  { key: "cable", label: "Cable", kind: "text" },
  { key: "km", label: "km", kind: "number", format: "km" },
];

/** Biggest first in every table (md §7.4). */
const biggestFirst = { defaultOrder: Prisma.sql`"km" DESC`, defaultSort: { key: "km", dir: "desc" }, tiebreak: Prisma.sql`"prodOrder" ASC` } as const;

const waiting = (name: string, step: string, title: string, defaultSize: PageSize, unit?: string): SqlTableDef => ({
  name,
  title,
  unit,
  source: () => Prisma.sql`(SELECT prod_order AS "prodOrder", customer, cable, km FROM order_waiting WHERE step = ${step}) t`,
  columns: unit ? orderColumns.map((c) => (c.key === "km" ? { ...c, label: unit } : c)) : orderColumns,
  ...biggestFirst,
  defaultSize,
});

export const TABLES = {
  "cable-ready": waiting("cable-ready", "armouring", "Cable ready for armouring", 10),
  "wait-inner": waiting("wait-inner", "inner", "Waiting for inner sheath", 5),
  "wait-laying": waiting("wait-laying", "laying", "Cores waiting for laying", 5),
  "wait-insulation": waiting("wait-insulation", "insulation", "Conductor waiting for insulation", 5, "core km"),
  "wait-outer": waiting("wait-outer", "outer", "Armoured, waiting for outer sheath", 5),
  "work-left": {
    name: "work-left",
    title: "Work left",
    source: () => Prisma.sql`(SELECT prod_order AS "prodOrder", customer, cable, km, approved, in_plan AS "inPlan" FROM armouring_pending) t`,
    columns: [
      ...orderColumns,
      { key: "approved", label: "Approved", kind: "bool", words: ["Approved", "Not approved"] },
      { key: "inPlan", label: "In plan", kind: "bool", words: ["In plan", "Not planned"] },
    ],
    ...biggestFirst,
    defaultSize: 10,
  },
  lots: {
    name: "lots",
    title: "Lots",
    source: ({ machine }) => Prisma.sql`(
      SELECT lot_no AS "lotNo", cable_item AS "cableItem", armour_type AS "armourType", armour_size AS "armourSize",
             bobbins_needed AS "bobbinsNeeded", bobbins_wound AS "bobbinsWound", bobbins_needed - bobbins_wound AS "balance",
             approved, priority
      FROM lots WHERE machine_code = ${machine} AND NOT completed) t`,
    columns: [
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "cableItem", label: "Cable", kind: "text" },
      { key: "armourType", label: "Armour", kind: "text" },
      { key: "armourSize", label: "Size", kind: "text" },
      { key: "bobbinsNeeded", label: "Needed", kind: "number", format: "int" },
      { key: "bobbinsWound", label: "Wound", kind: "number", format: "int" },
      { key: "balance", label: "To wind", kind: "number", format: "toWind" },
      { key: "approved", label: "Approved", kind: "bool", words: ["Approved", "Not approved"] },
    ],
    // Job order: the running job first, then the next ones.
    defaultOrder: Prisma.sql`"priority" ASC NULLS LAST`,
    defaultSort: null,
    tiebreak: Prisma.sql`"lotNo" ASC`,
    defaultSize: 10,
  },
  entries: {
    name: "entries",
    title: "Latest production entries",
    source: ({ machine, since }) => Prisma.sql`(
      SELECT id, to_char(shift_day, 'YYYY-MM-DD') AS "shiftDay", shift, entered_at AS "enteredAt",
             array_to_string(prod_orders, ', ') AS "prodOrders", prod_orders AS "prodOrdersArr",
             cable, drum_no AS "drumNo", qty_m AS "qtyM", entered_by AS "enteredBy", is_duplicate AS "isDuplicate"
      FROM production_entries WHERE machine_code = ${machine} AND shift_day >= ${since}) t`,
    columns: [
      { key: "shiftDay", label: "Shift day", kind: "day" },
      { key: "shift", label: "Shift", kind: "text" },
      { key: "enteredAt", label: "Time", kind: "time" },
      // One entry may carry two order numbers: its filter matches either.
      { key: "prodOrders", label: "Order", kind: "text", array: true },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "drumNo", label: "Drum", kind: "text" },
      { key: "qtyM", label: "Metres", kind: "number", format: "int" },
      { key: "enteredBy", label: "Entered by", kind: "text" },
      { key: "isDuplicate", label: "Duplicate", kind: "bool", words: ["Entered twice", "Entered once"] },
    ],
    defaultOrder: Prisma.sql`"enteredAt" DESC`,
    defaultSort: { key: "enteredAt", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  },
  // Club & Run sheet as stored by the cards sync. Plant-wide: the machine scope is not used.
  "club-lots": {
    name: "club-lots",
    title: "Club & Run – Lots",
    source: () => Prisma.sql`(
      SELECT run_order AS "runOrder", lot_no AS "lotNo", what_clubbed AS "whatClubbed", to_char(created, 'YYYY-MM-DD') AS "created",
             orders, balance_km AS "balanceKm", conductor_pending_core_km AS "conductorPending", insulation_pending_core_km AS "insulationPending",
             approved_by_md AS "approvedByMd", sent_to_plant AS "sentToPlant", status, remarks
      FROM kgp_lots) t`,
    columns: [
      { key: "runOrder", label: "Run order", kind: "number", format: "int" },
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "whatClubbed", label: "What is clubbed", kind: "text" },
      { key: "created", label: "Created", kind: "day" },
      { key: "orders", label: "Orders", kind: "number", format: "int" },
      { key: "balanceKm", label: "Balance to finish km", kind: "number", format: "km" },
      { key: "conductorPending", label: "Conductor pending core km", kind: "number", format: "km" },
      { key: "insulationPending", label: "Insulation pending core km", kind: "number", format: "km" },
      { key: "approvedByMd", label: "Approved by MD", kind: "bool", edit: YES_NO_EDIT },
      { key: "sentToPlant", label: "Sent to plant", kind: "bool", edit: YES_NO_EDIT },
      { key: "status", label: "Status", kind: "text" },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"runOrder" ASC`,
    defaultSort: { key: "runOrder", dir: "asc" },
    tiebreak: Prisma.sql`"lotNo" ASC`,
    defaultSize: 10,
  },
  "club-orders": {
    name: "club-orders",
    title: "Club & Run – Orders",
    source: () => Prisma.sql`(
      SELECT prod_order AS "prodOrder", mc_no AS "mcNo", party, cable, size_sqmm AS "sizeSqmm", cores, armour, insulation,
             to_char(order_date, 'YYYY-MM-DD') AS "orderDate", approved,
             conductor_bal_core_km AS "conductorBal", insulation_bal_core_km AS "insulationBal", laying_bal_km AS "layingBal",
             inner_bal_km AS "innerBal", armouring_bal_km AS "armouringBal", finish_bal_km AS "finishBal",
             pending_from AS "pendingFrom", lot_no AS "lotNo", run_order_in_lot AS "runOrderInLot", remarks,
             supply_from AS "supplyFrom", suggested_lot AS "suggestedLot", to_confirm::text AS "toConfirm",
             on_hold AS "onHold", urgent, to_char(customer_date, 'YYYY-MM-DD') AS "customerDate", to_char(promised_on, 'YYYY-MM-DD') AS "promisedOn"
      FROM kgp_orders) t`,
    columns: [
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "mcNo", label: "MC no", kind: "text" },
      { key: "party", label: "Party", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "sizeSqmm", label: "Size sq mm", kind: "number" },
      { key: "cores", label: "Cores", kind: "number" },
      { key: "armour", label: "Armour", kind: "text" },
      { key: "insulation", label: "Insulation", kind: "text" },
      { key: "orderDate", label: "Order date", kind: "day" },
      { key: "approved", label: "Approved", kind: "text" },
      { key: "conductorBal", label: "Conductor bal core km", kind: "number", format: "bal" },
      { key: "insulationBal", label: "Insulation bal core km", kind: "number", format: "bal" },
      { key: "layingBal", label: "Laying bal km", kind: "number", format: "bal" },
      { key: "innerBal", label: "Inner bal km", kind: "number", format: "bal" },
      { key: "armouringBal", label: "Armouring bal km", kind: "number", format: "bal" },
      { key: "finishBal", label: "Finish bal km", kind: "number", format: "bal" },
      { key: "pendingFrom", label: "Pending from", kind: "text" },
      { key: "lotNo", label: "Lot", kind: "text" },
      { key: "runOrderInLot", label: "Run order", kind: "number", format: "int" },
      { key: "remarks", label: "Remarks", kind: "text" },
      { key: "supplyFrom", label: "Supply from", kind: "text", edit: SUPPLY_FROM },
      { key: "suggestedLot", label: "Suggested lot", kind: "text" },
      { key: "toConfirm", label: "To confirm (SFG figures)", kind: "text" },
      { key: "onHold", label: "On hold", kind: "bool" },
      { key: "urgent", label: "Urgent", kind: "bool" },
      { key: "customerDate", label: "Customer date", kind: "day" },
      { key: "promisedOn", label: "Promised FG", kind: "day" },
    ],
    defaultOrder: Prisma.sql`"lotNo" ASC NULLS LAST, "runOrderInLot" ASC NULLS LAST`,
    defaultSort: null,
    tiebreak: Prisma.sql`"prodOrder" ASC`,
    defaultSize: 10,
  },
  ...FACTORY_A_TABLES,
  ...FACTORY_B_TABLES,
  ...PRODUCTION_TABLES,
  ...OTHER_TABLES,
  ...OFFERS_TABLES,
  ...FLOW_TABLES,
  ...MISC_TABLES,
  ...LOGISTICS_TABLES,
  ...FREIGHT_TABLES,
  ...HT_TABLES,
  ...DRUM_TABLES,
  ...CARD_ACCESS_TABLES,
  ...KHG_TABLES,
  ...TENDER_TABLES,
  ...STANDARD_TABLES,
  ...COSTING_TABLES,
  ...PRICE_MOVE_TABLES,
  ...ENQUIRY_WRITE_TABLES,
  ...MARKETING_TABLES,
  ...DIST_TABLES,
  ...GTP_TABLES,
  ...CONTACT_TABLES,
} satisfies Record<string, TableDef>;

export type TableName = keyof typeof TABLES;
export const isTableName = (s: string): s is TableName => Object.hasOwn(TABLES, s);

/** What the browser needs to draw the table. No SQL crosses to the client. */
export type ClientColumn = Pick<ColumnDef, "key" | "label" | "kind" | "format" | "copy" | "words" | "edit" | "editText" | "href" | "hrefKey" | "link" | "tones" | "hidden" | "note" | "wrap" | "width" | "rangeOf" | "ranges" | "group">;
export const clientColumns = (def: TableDef): ClientColumn[] =>
  def.columns.map(({ key, label, kind, format, copy, words, edit, editText, href, hrefKey, link, tones, hidden, note, wrap, width, rangeOf, ranges, group }) => ({ key, label, kind, format, copy, words, edit, editText, href, hrefKey, link, tones, hidden, note, wrap, width, rangeOf, ranges, group }));
