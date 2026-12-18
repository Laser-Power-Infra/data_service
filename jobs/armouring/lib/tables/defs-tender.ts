import { scheduleLinesSql } from "../tender/schedule-tiles.ts";
import { docketFitSql, FIT_TONES, scheduleFitSql } from "../tender/schedule-fit.ts";
import { Prisma } from "../generated/prisma/client.ts";

/** A utility name reduced for matching: lower case, the bracketed short name, punctuation and Ltd / Limited / Pvt / Private / Co dropped. */
const UTIL_KEY = (col: string) => `btrim(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(${col}, '')), '\\([^)]*\\)', ' ', 'g'), '[^a-z0-9 ]', ' ', 'g'), '\\m(ltd|limited|pvt|private|co|company|the)\\M|\\s+', ' ', 'g'))`;
import { rolesWith } from "../access/roles.ts";
import type { ColumnDef, RowsTableDef, SqlTableDef } from "./defs.ts";
import type { PageSize, Row } from "./shared.ts";
import { anyDay } from "../marketing/sheet-day.ts";
import { istToday, standardCsdCodes, typeTestedCodes } from "../tender/standard/index.ts";
import { LEDGER_TILL, validity } from "../tender/standard/type-test-validity.ts";
import { STANDING_TONES, standingCells } from "./defs-standard.ts";
import { ON_OFFICE_SERVER } from "../tender/attachment.ts";
import { requiredSql } from "../tender/item-docs-rules.ts";

// Tables of the enquiry → quotation pages merged from laser-tender (LASERPOWER ENQUIRY), 11-Dec-26. Registered in TABLES
// (defs.ts) by one spread. Same columns as laser-tender's pages (app/page.tsx, lib/reports.ts, app/enquiries/mails,
// app/quotations/price-move is in defs-price-move.ts); its own table components are not used (docs/order-chain-merge-base.md).
// Company level and commercial: signed-in readers only (roles: []). The tables are the migration
// 20261211120000_laser_tender_enquiry copies, filled by scripts/tender-copy.ts.

/** The dropdown choice that empties an editable cell (the page's save sends null for it). */
/** An enquiry tab's docket opens its docket page, which holds everything of it (Enquiries is one page, user 15-Dec-26). */
const DOCKET = "enquiry/docket";

export const CLEAR_EDIT = "Clear";
const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const num = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "plain" });
const dayCol = (key: string, label: string): ColumnDef => ({ key, label, kind: "day" });
const hidden = (key: string): ColumnDef => ({ key, label: key, kind: "number", hidden: true });
/** A day column's value: the date as YYYY-MM-DD text. */
const ymd = (col: string) => Prisma.raw(`to_char(${col}, 'YYYY-MM-DD')`);
/** A number kept as text ("1,234.5", "12%"), as laser-tender app/sales-contract/page.tsx:75-81 parseNumeric; anything else NULL. */
const textNum = (col: string) => {
  const v = `rtrim(replace(btrim("${col}"), ',', ''), '%')`;
  return Prisma.raw(`(CASE WHEN ${v} ~ '^-?([0-9]+(\.[0-9]*)?|\.[0-9]+)$' THEN ${v}::float8 END)`);
};
/** A date kept as text, "7-May-2026" / "1-June-26", as YYYY-MM-DD; anything else, or no such day, NULL (never an error). */
const textDay = (col: string) => {
  const part = (n: number) => `split_part(btrim("${col}"), '-', ${n})`;
  const m = `((position(lower(left(${part(2)}, 3)) in 'janfebmaraprmayjunjulaugsepoctnovdec') + 2) / 3)`;
  const y = `(CASE WHEN length(${part(3)}) = 2 THEN 2000 + ${part(3)}::int ELSE ${part(3)}::int END)`;
  return Prisma.raw(`(CASE WHEN btrim("${col}") ~ '^[0-9]{1,2}-[A-Za-z]{3,9}-([0-9]{2}|(19|20)[0-9]{2})$'
      AND position(lower(left(${part(2)}, 3)) in 'janfebmaraprmayjunjulaugsepoctnovdec') % 3 = 1 THEN
    CASE WHEN ${part(1)}::int BETWEEN 1 AND extract(day FROM make_date(${y}, ${m}, 1) + interval '1 month - 1 day')
      THEN to_char(make_date(${y}, ${m}, ${part(1)}::int), 'YYYY-MM-DD') END END)`);
};

const def = (d: Omit<SqlTableDef, "roles" | "defaultSize"> & { defaultSize?: PageSize; roles?: readonly string[] }): SqlTableDef => ({ defaultSize: 25, roles: [], ...d });
const rowsDef = (d: Omit<RowsTableDef, "roles" | "defaultSize"> & { defaultSize?: PageSize; roles?: readonly string[] }): RowsTableDef => ({ defaultSize: 25, roles: [], ...d });
/** Asset pages: laser-tender kept them to its ASSET role and admins; here the asset role and the roles that may view everything. */
const ASSET_ROLES = [...new Set([...rolesWith("view.asset"), ...rolesWith("view.all")])];
/** The company copy (Kharagpur's database) and loaders, imported inside `rows` so the plain table tests do not load the database. */
const kgpDb = async () => (await import("../db.ts")).db;

/** A header of a Google Sheet tab as a column key: letters and digits only, camel-cased. */
export const keyOf = (header: string) =>
  header
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
    .join("") || "col";

/**
 * A page straight from one synced Google Sheet tab (sheet_snapshot), as laser-tender's snap(): its headers as columns,
 * in sheet order (`newestFirst`: highest row first, for appended form responses). `labels` renames a header on the page.
 */
function snap(name: string, title: string, sheet: string, tab: string, headers: string[], o: { newestFirst?: boolean; labels?: (h: string) => string; roles?: readonly string[]; /** headers holding a web link */ links?: readonly string[] } = {}): SqlTableDef {
  const keys = headers.map(keyOf);
  if (new Set(keys).size !== keys.length) throw new Error(`${name}: two headers give the same key`);
  const cols = headers.map((h, i) => Prisma.sql`data->>${h} AS ${Prisma.raw(`"${keys[i]}"`)}`);
  return def({
    name,
    title,
    source: () => Prisma.sql`(SELECT row_no AS "rowNo", ${Prisma.join(cols)} FROM sheet_snapshot WHERE sheet_key = ${sheet} AND tab_name = ${tab}) t`,
    columns: [hidden("rowNo"), ...headers.map((h, i) => text(keys[i], o.labels ? o.labels(h) : h, o.links?.includes(h) ? { link: true } : {}))],
    defaultOrder: Prisma.raw(`"rowNo" ${o.newestFirst ? "DESC" : "ASC"}`),
    defaultSort: null,
    tiebreak: Prisma.sql`"rowNo" ASC`,
    ...(o.roles ? { roles: o.roles } : {}),
  });
}

/** An ERP dump tab of the TENDER DUMP sheet (laser-tender's dump()): newest first by `dateCol` ("21-dec-2018"; anything else sorts last). */
function dump(name: string, title: string, tab: string, dateCol: string, headers: string[]): SqlTableDef {
  const keys = headers.map(keyOf);
  const cols = headers.map((h, i) => Prisma.sql`data->>${h} AS ${Prisma.raw(`"${keys[i]}"`)}`);
  return def({
    name,
    title,
    source: () => Prisma.sql`(
      SELECT row_no AS "rowNo", CASE WHEN data->>${dateCol} ~* '^[0-9]{1,2}-[a-z]{3}-[0-9]{4}$' THEN to_char(to_date(data->>${dateCol}, 'DD-Mon-YYYY'), 'YYYY-MM-DD') END AS "day",
             ${Prisma.join(cols)}
      FROM sheet_snapshot WHERE sheet_key = 'TENDER_DUMP' AND tab_name = ${tab}) t`,
    columns: [hidden("rowNo"), dayCol("day", "Date"), ...headers.map((h, i) => text(keys[i], h))],
    defaultOrder: Prisma.sql`"day" DESC NULLS LAST`,
    defaultSort: { key: "day", dir: "desc" },
    tiebreak: Prisma.sql`"rowNo" ASC`,
  });
}

/** A computed table from plain records: every value as text or number, keys as the columns give them. */
const cells = (cols: ColumnDef[], r: Record<string, unknown>): Row =>
  Object.fromEntries(cols.map((c) => [c.key, typeof r[c.key] === "number" ? (r[c.key] as number) : r[c.key] == null || r[c.key] === "" ? null : String(r[c.key])]));
const logistics = (name: string, title: string, view: keyof typeof import("../tender/logistics-data.ts").LOGISTICS, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"] = null) =>
  rowsDef({
    name,
    title,
    columns,
    defaultSort,
    rows: async () => {
      const { LOGISTICS, todayIst } = await import("../tender/logistics-data.ts");
      const list = (await LOGISTICS[view](await kgpDb(), todayIst())) as unknown as Record<string, unknown>[];
      return list.map((r) => cells(columns, { ...r, diNos: Array.isArray(r.diNos) ? (r.diNos as string[]).join(", ") : r.diNos }));
    },
  });
const BOOK_TONES = { Laser: "accent", "Laser booking": "accent", Customer: "neutral", "Check terms": "warning" } as const;

// The Car Maintenance sheet (sync key CAR_MAINTENANCE): its other tabs, columns in sheet order (laser-tender app/asset/cars).
// merge: another tab of the same kind shown in this one, its headers renamed. A column the sheet adds later is shown after ours (columnsFor).
type CarTab = { name: string; tab: string; title: string; cols: readonly string[]; merge?: { tab: string; rename: Readonly<Record<string, string>> } };
const CAR_TABS = [
  { name: "tq-car-new-service", tab: "NEW SERVICE RECORD", title: "New service record", cols: ["SL NO", "CAR MODEL", "REG NO.", "LAST SERVICE DATE", "NEXT SERVICE DATE", "REMARKS", "Contact No. & Name", "Service Workshop Location", "RSA NUMBER"] },
  { name: "tq-car-old-service", tab: "OLD SERVICE RECORD", title: "Old service record", cols: ["Car Model", "RC NO.", "WORK", "PICK UP\nDATE", "KM", "NEXT SERVICING", "RETURN DATE", "AMOUNT", "REMARKS", "INSURANCE CLAIM BY DRIVER", "year", "periodic service", "VENDOR", "CONTACT NO", "Owner of the Car", "Location", "From tab"],
    merge: { tab: "Sheet4", rename: { "JOB DETAILS": "WORK", "LASE SERVICE DATE": "PICK UP\nDATE" } } },
  { name: "tq-car-service-cost", tab: "Pivot Table 1", title: "Service cost by year", cols: ["Car Model", "periodic service", "2022", "2023", "2024", "2025", "Grand Total"] },
  { name: "tq-car-problem", tab: "CAR PROBLEM", title: "Car problem", cols: ["col_1", "PROBLEM NOTED", "col_3", "col_4", "col_5", "col_6", "col_7"] },
  { name: "tq-car-frequency", tab: "Sheet3", title: "Service frequency (old register)", cols: ["Car Model", "RC NO.", "Owner of the Car", "Location", "Year of Purchase Shyamasree", "Policy No. (Shyamasree)", "Insurace expired on Shyamasree", "ROAD TAX PAID UP", "last Service", "km", "Frequency", "Exp. 18-19", "col_13", "col_14"] },
  { name: "tq-car-allotment", tab: "Sheet13", title: "Car allotment by department", cols: ["CAR MODEL", "REGISTRATION NO.", "USED BY", "DEPT"] },
  { name: "tq-car-vendor", tab: "SERVICE VENDOR", title: "Service vendor", cols: ["Car Model", "RC NO.", "Owner of the Car", "Location", "VENDOR", "VENDOR_2", "VENDOR_3", "#N/A"] },] as const satisfies readonly CarTab[];
/** "col_7" (a column with no header in the sheet) → "Column G". */
const colLabel = (h: string) => h.replace(/^col_(\d+)$/, (m, n) => (Number(n) <= 26 ? `Column ${String.fromCharCode(64 + Number(n))}` : m)).replace(/\n/g, " ");
const carTab = (t: CarTab): RowsTableDef => {
  const columns = t.cols.map((h) => text(keyOf(h), colLabel(h)));
  /** The tab's records by header (the merged tab's headers renamed), as laser-tender app/asset/cars/page.tsx:48-53. */
  const records = async () => {
    const db = await kgpDb();
    const tabs = [t.tab, t.merge?.tab ?? t.tab];
    const raw = await db.$queryRaw<{ tab_name: string; data: Record<string, string> }[]>`
      SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'CAR_MAINTENANCE' AND tab_name = ANY(${tabs}) ORDER BY tab_name <> ${t.tab}, row_no`;
    return raw.map((r) => ({
      ...Object.fromEntries(Object.entries(r.data).map(([k, v]) => [r.tab_name === t.merge?.tab ? (t.merge.rename[k] ?? k) : k, v])),
      ...(t.merge ? { "From tab": r.tab_name } : {}),
    }));
  };
  /** Headers the sheet added later, after ours, sorted (laser-tender app/asset/cars/page.tsx:54); one whose key we already show is left out. */
  const extra = (recs: Record<string, unknown>[]) => {
    const seen = new Set(columns.map((c) => c.key));
    const out: string[] = [];
    for (const h of [...new Set(recs.flatMap((r) => Object.keys(r)))].sort()) {
      if (seen.has(keyOf(h))) continue;
      seen.add(keyOf(h));
      out.push(h);
    }
    return out;
  };
  return rowsDef({
    name: t.name,
    title: t.title,
    columns,
    columnsFor: async () => [...columns, ...extra(await records()).map((h) => text(keyOf(h), colLabel(h)))],
    defaultSort: null,
    roles: ASSET_ROLES,
    rows: async () =>
      (await records()).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [keyOf(k), v == null || v === "" ? null : String(v)]))),
  });
};

/** Raw materials with a rate on the enquiry (laser-tender home "Raw Materials / Rate (₹/kg)"). */
const RM_RATES: [string, string][] = [
  ["Al", "aluminiumPrice"], ["Al Alloy", "aluminiumAlloyPrice"], ["Cu", "copperTapePrice"], ["Semicon", "extrudedSemiconductivePrice"],
  ["XLPE", "htXlpePrice"], ["ST-2", "pvcTypeSt2Price"], ["Steel", "galvanisedSteelFlatStripPrice"], ["Filler", "fillerPrice"],
];
const rmRates = Prisma.raw(
  `nullif(concat_ws(' | ', ${RM_RATES.map(([l, c]) => `CASE WHEN t."${c}" IS NOT NULL THEN '${l}: ' || t."${c}" END`).join(", ")}), '')`,
);
/** App-edited fields (SmartsheetTender) win over the synced enquiry (laser-tender lib/enquiryRead.ts). */
const edited = (tCol: string, eCol: string) => Prisma.raw(`coalesce(nullif(btrim(t."${tCol}"), ''), nullif(btrim(e.${eCol}), ''))`);

/** A docket's real and compared documents as words (alias e = enquiry), for the list's columns and the filters above it. Uncorrelated INs: each is read once, not per docket. */
const drawingIn = (re: string) => `e.docket_no IN (SELECT a.docket_no FROM attachment a WHERE a.filename ~* '${re}')`;
const madeIn = (kind: "CSD" | "DD") => `e.docket_no IN (SELECT x.docket_no FROM item_document x WHERE x.kind = '${kind}' AND x.status = 'GENERATED')`;
const words = (test: string, yes: string, no: string) => `(CASE WHEN ${test} THEN '${yes}' ELSE '${no}' END)`;
const CSD_FILE = "(\\mcsd\\M|cross[ ._-]?section)", DD_FILE = "drum";
/** The files behind "Available" in the Real columns, per docket as JSON [{id, name}], newest first: the docket row links them (Puja, 16-Dec-26). */
const filesOf = (re: string) => `(SELECT a.docket_no, json_agg(json_build_object('id', a.id::text, 'name', a.filename) ORDER BY a.uploaded_at DESC, a.id DESC)::text AS files FROM attachment a WHERE a.filename ~* '${re}' GROUP BY 1)`;
const GTP_FILES = `(SELECT "docketNumber" AS docket_no, json_agg(json_build_object('id', "id", 'name', "name") ORDER BY "name")::text AS files FROM gtp_smartsheet_file GROUP BY 1)`;
/** Each party's saved contacts (master_contact) as "Name: +number", by UTIL_KEY; those marked Verify are left out (user, 16-Dec-26).
 *  The marks a phone cell splits on are dropped from the name. */
const PARTY_PHONES = `(SELECT ${UTIL_KEY("party_company")} AS key, array_agg(btrim(regexp_replace(contact_name, '[,;/:\\s]+', ' ', 'g')) || ': +' || whatsapp_no ORDER BY contact_name, whatsapp_no) AS phones
         FROM master_contact WHERE match_status IS DISTINCT FROM 'Verify' GROUP BY 1)`;
/** A pre-approved GTP's utility is the enquiry's: matched loosely, see tq-item-docs. */
const sameUtility = (pUtil: string, eUtil: string) => `(${UTIL_KEY(pUtil)} = ${UTIL_KEY(eUtil)}
                   OR upper(btrim(${pUtil})) = upper(substring(${eUtil} FROM '\\(([^)]+)\\)'))
                   OR upper(substring(${pUtil} FROM '\\(([^)]+)\\)')) = upper(coalesce(substring(${eUtil} FROM '\\(([^)]+)\\)'), btrim(${eUtil}))))`;
/** Dockets whose item lines have a pre-approved GTP (the same match as tq-item-docs, read once for all dockets): lines that need a GTP, those with a pre-approved one, and of these the ones whose AI GTP is ready. */
const ITEM_GTPS = `(
  WITH p AS MATERIALIZED (SELECT upper(btrim(data->>'ITEM CODE')) AS code, upper(btrim(data->>'Item Name')) AS name, data->>'Utility' AS util
         FROM sheet_snapshot WHERE sheet_key = 'PRE_APPROVED_GTP' AND nullif(btrim(data->>'GTP ATTACHMENT'), '') IS NOT NULL),
       l AS MATERIALIZED (SELECT i.id, i.docket_no, e.utility, upper(btrim(split_part(i.propose_erp_item, '@', 2))) AS code, upper(btrim(split_part(i.propose_erp_item, '@', 1))) AS name
         FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL WHERE i.deleted_at IS NULL AND ${requiredSql("GTP")}),
       c AS MATERIALIZED (SELECT l.id, l.utility, p.util FROM l JOIN p ON p.code = l.code UNION SELECT l.id, l.utility, p.util FROM l JOIN p ON p.name = l.name),
       d AS MATERIALIZED (SELECT DISTINCT utility, util FROM c), -- each pair of names is matched once
       u AS MATERIALIZED (SELECT * FROM d WHERE ${sameUtility("util", "utility")}),
       m AS MATERIALIZED (SELECT DISTINCT c.id FROM c JOIN u ON u.utility = c.utility AND u.util = c.util),
       g AS (SELECT DISTINCT ON (x.item_id) x.item_id, (x.status = 'GENERATED' OR (x.status = 'GENERATING' AND r."status" = 'done')) AS ready
         FROM item_document x LEFT JOIN gtp_auto_run r ON r."id" = x.gtp_run_id WHERE x.kind = 'GTP' ORDER BY x.item_id, x.id DESC)
  SELECT l.docket_no, count(*)::int AS need, count(m.id)::int AS pre, (count(*) FILTER (WHERE m.id IS NOT NULL AND g.ready))::int AS ready
    FROM l LEFT JOIN m ON m.id = l.id LEFT JOIN g ON g.item_id = l.id GROUP BY 1 HAVING count(m.id) > 0)`;
const OWN_GTP = `e.docket_no IN (SELECT "docketNumber" FROM gtp_smartsheet_file) OR e.smartsheet_docket_no IN (SELECT "docketNumber" FROM gtp_smartsheet_file)`;
const realGtpWord = (onItems: string) => `(CASE WHEN ${OWN_GTP} THEN 'Available' WHEN ${onItems} THEN 'Pre-approved on items' ELSE 'Not available' END)`;
/** The comparison's word (alias cc = costing_compare). Compared, but no line has a price on both sides: said, not left blank (user, 16-Dec-26). */
const GAP_WORD = `CASE WHEN cc.docket_no IS NULL THEN NULL WHEN cc.status = 'error' THEN 'Not read' WHEN cc.max_diff_pct IS NULL THEN 'No price to compare' WHEN abs(cc.max_diff_pct) <= 0.005 THEN 'Within 0.5%' WHEN abs(cc.max_diff_pct) <= 0.03 THEN 'Within 3%' ELSE 'Over 3%' END`;
// Laser's standard CSD of an item is its Real CSD, and every item shows its one valid type test (user, 17-Dec-26): the lists are in the
// app (lib/tender/standard), so their ERP codes go into the SQL as an array.
const LINE_CODE = `upper(btrim(split_part(i.propose_erp_item, '@', 2)))`;
const codeList = (codes: string[]) => `'{${codes.filter((c) => /^[A-Z0-9]+$/.test(c)).join(",")}}'::text[]`;
const HAS_STANDARD_CSD = `${LINE_CODE} = ANY(${codeList(standardCsdCodes())})`;
const hasTypeTest = (today: string) => `(${LINE_CODE} = ANY(${codeList(typeTestedCodes(today))}) OR ${LINE_CODE} IN (SELECT upper(btrim(data->>'ERP Code')) FROM sheet_snapshot
  WHERE sheet_key = 'TYPE_TEST_LEDGER' AND tab_name = 'TTR JIST' AND nullif(btrim(data->>'ERP Code'), '') IS NOT NULL AND ${LEDGER_TILL} >= '${today}'))`;
const REAL_CSD = `(${drawingIn(CSD_FILE)} OR e.docket_no IN (SELECT i.docket_no FROM enquiry_item i WHERE i.deleted_at IS NULL AND ${HAS_STANDARD_CSD}))`;
export const DOC_STATES = {
  realGtp: realGtpWord(`e.docket_no IN (SELECT x.docket_no FROM ${ITEM_GTPS} x)`),
  compareGtp: words(`e.docket_no IN (SELECT gd."docketNumber" FROM gtp_compare gc JOIN gtp_docket gd ON gd."id" = gc."recordId")`, "Compared", "Not compared"),
  csdDims: words(madeIn("CSD"), "Generated", "Not generated"),
  realCsd: words(REAL_CSD, "Available", "Not available"),
  compareCsd: words(`${madeIn("CSD")} AND ${REAL_CSD}`, "Both available", "Not comparable yet"),
  autoDd: words(madeIn("DD"), "Generated", "Not generated"),
  realDd: words(drawingIn(DD_FILE), "Available", "Not available"),
  compareDd: words(`${madeIn("DD")} AND ${drawingIn(DD_FILE)}`, "Both available", "Not comparable yet"),
  gap: `(SELECT ${GAP_WORD} FROM costing_compare cc WHERE cc.docket_no = e.docket_no)`,
} as const;

const ITEM_COSTING_COLS = ["Item ID", "ENQ Docket", "Party", "Utility", "Quotation No", "Party item name", "ERP item", "ERP code", "Qty (km)", "Category", "Design basis (Claude)",
  "Touhid key", "RM cost/km (Claude)", "RM cost/km (Touhid)", "RM kg/km total (Claude)", "RM kg/km total (Touhid)", "Drum/km (Claude - input)", "Drum/km (Touhid)", "Extra cons %",
  "MFG % (Claude)", "MFG % (Touhid)", "PROF % (Claude)", "PROF % (Touhid)", "1st EXW/km (Claude)", "1st EXW/km (Touhid)", "Intt % (Claude)", "Intt % (Touhid)", "Insp % (Claude)",
  "Insp % (Touhid)", "TTR % (Claude)", "TTR % (Touhid)", "EXW/km (Claude)", "EXW/km (Touhid)", "Diff EXW/km (Claude - Touhid)", "Diff %", "Freight/km (Claude - input)",
  "Freight/km (Touhid)", "Price incl freight/km (Claude)", "GST %", "Price incl GST & freight/km (Claude)", "Price incl GST & freight/km (Touhid)", "Total value (Claude)",
  "Total value (Touhid, at enquiry qty)"];
const TYPE_TEST_COLS = ["Sr No", "Laboratory", "Test Certificate No", "Cable/Conductor Size", "Type", "Voltage Grade", "Issued", "Expire", "Cerificate Available", "ERP Code",
  "Item Name", "Item Level 3 Name", "File No", "Hard copy"];

export const TENDER_TABLES = {
  // laser-tender home: every enquiry, its app-edited fields from SmartsheetTender.
  "tq-enquiries": def({
    name: "tq-enquiries",
    title: "Enquiries",
    source: () => Prisma.sql`(
      SELECT btrim(e.docket_no) AS "docketNumber", ${ymd("e.enquiry_date")} AS "enquiryDate", to_char(e.enquiry_date, 'DD Mon YYYY') AS "enquiryDateShort", to_char(e.quotation_date, 'DD Mon YYYY') AS "quotationDateShort", nullif(btrim(e.party_name), '') AS "partyName",
             nullif(btrim(e.utility), '') AS "utility", nullif(btrim(e.quotation_no), '') AS "quotationNumber", t."contractNo" AS "contractNo",
             -- laser-tender app/page.tsx:100-111,157-163: a contract makes it "Awarded", whatever was set.
             CASE WHEN nullif(btrim(t."contractNo"), '') IS NOT NULL THEN 'Awarded' ELSE nullif(btrim(t."LostStillScope"), '') END AS "lostStillScope", ${ymd("e.quotation_date")} AS "quotationDate", nullif(btrim(e.account_holder), '') AS "accountHolder",
             t."allocatedTo" AS "allocatedTo", t.status AS "status",
             -- laser-tender app/page.tsx:37,775-781: Allocated To may hold several names ("A, B"); its filter offers and matches each name
             ARRAY(SELECT btrim(x) FROM unnest(string_to_array(coalesce(t."allocatedTo", ''), ',')) x WHERE btrim(x) <> '') AS "allocatedToArr", ${edited("emailId", "enquiry_from_email")} AS "emailId",
             ${edited("emailSubjectLine", "email_subject")} AS "emailSubjectLine", ${edited("contactNo", "enquiry_contact_no")} AS "contactNo",
             array_to_string(pc.phones, ', ') AS "partyPhones", coalesce(pc.phones, '{}') AS "partyPhonesArr",
             t."reverseAuctionApplicable" AS "reverseAuction", t."cvaValue" AS "cvaValue", nullif(btrim(e.enquiry_category), '') AS "tenderPurchase",
             -- a type the app filled or a person picked here (lib/tender/enquiry-type.ts), not Smartsheet's: it can be changed on the list
             e.field_source->'enquiry_category'->>'source' AS "typeSource",
             CASE WHEN e.field_source->'enquiry_category'->>'source' = 'auto'
                        AND coalesce(nullif(btrim(e.enquiry_category), ''), '') = coalesce(e.field_source->'enquiry_category'->>'value', '') THEN e.field_source->'enquiry_category'->>'note' END AS "typeNote",
             -- Item Name / Tender Qty: the app-edited fields when set, else the docket's own item lines (15-Dec-26: new dockets showed blank)
             coalesce(nullif(btrim(t."proposedErpItemName"), ''), il."items") AS "itemName",
             coalesce(nullif(btrim(t."proposedQty"::text), ''), il."qtys") AS "tenderQty", t."priceBasis" AS "priceBasis",
             -- an encrypted office file-server path is never sent to the page or the export (lib/tender/attachment.ts)
             CASE WHEN btrim(t."attachmentUrl") LIKE 'ENC1.%' THEN ${ON_OFFICE_SERVER} ELSE nullif(btrim(t."attachmentUrl"), '') END AS "attachment",
             ${rmRates} AS "rawMaterials", t."aluminiumPrice" AS "aluminiumRate", t."copperTapePrice" AS "copperRate",
             -- parallel run (15-Dec-26): app docket (ENQ-<n>-<fy>-A) and Smartsheet docket of the same enquiry, shown on both rows
             CASE e.master WHEN 'dashboard' THEN 'App' ELSE 'Smartsheet' END AS "createdIn",
             -- no quotation no. = not quoted yet; no costing = not costed yet (Puja, 15-Dec-26)
             CASE WHEN nullif(btrim(e.quotation_no), '') IS NOT NULL THEN 'Quoted'
                  WHEN EXISTS (SELECT 1 FROM costing_run cr WHERE cr.docket_no = e.docket_no) THEN 'Costed, not quoted'
                  ELSE 'Not costed' END AS "stage",
             (SELECT l.note FROM pending_run_log l WHERE l.docket_no = e.docket_no AND l.outcome = 'NOT COSTED') AS "notCostedWhy",
             -- last status update (audit_log has every status save: list edits and WhatsApp follow-ups) and the AI next step (Puja, 15-Dec-26)
             (SELECT to_char(a.at AT TIME ZONE 'Asia/Kolkata', 'DD Mon, HH24:MI')
                     || coalesce(' · ' || initcap(split_part(split_part(replace(a.actor, ' (WhatsApp follow-up)', ''), '@', 1), '.', 1))
                     || CASE WHEN a.actor ILIKE '%(WhatsApp follow-up)%' THEN ' (WA)' ELSE '' END, '') FROM audit_log a
               WHERE a.table_name = 'SmartsheetTender' AND a.pk = e.docket_no AND a.changes ? 'status' ORDER BY a.at DESC, a.id DESC LIMIT 1) AS "statusUpdated",
             (SELECT g.suggestion FROM status_suggestion g WHERE g.docket_no = e.docket_no ORDER BY g.id DESC LIMIT 1) AS "nextStep",
             il."qtys" AS "lineQty", il.std_lengths AS "lineStdLength", lp.prices AS "linePrice",
             array_to_string(coalesce(il.party_items, ARRAY[]::text[]), '; ') AS "linePartyItem", coalesce(il.party_items, ARRAY[]::text[]) AS "linePartyItemArr",
             array_to_string(coalesce(il.erp_items, ARRAY[]::text[]), '; ') AS "lineErpItem", coalesce(il.erp_items, ARRAY[]::text[]) AS "lineErpItemArr",
             array_to_string(coalesce(il.offer_bases, ARRAY[]::text[]), '; ') AS "lineOfferBasis", coalesce(il.offer_bases, ARRAY[]::text[]) AS "lineOfferBasisArr",
             array_to_string(coalesce(il.gtp_req, ARRAY[]::text[]), '; ') AS "lineGtp", coalesce(il.gtp_req, ARRAY[]::text[]) AS "lineGtpArr",
             array_to_string(coalesce(il.csd_req, ARRAY[]::text[]), '; ') AS "lineCsd", coalesce(il.csd_req, ARRAY[]::text[]) AS "lineCsdArr",
             array_to_string(coalesce(il.dd_req, ARRAY[]::text[]), '; ') AS "lineDd", coalesce(il.dd_req, ARRAY[]::text[]) AS "lineDdArr",
             -- beside each AI document (user, 16-Dec-26): whether the docket has the real one, and the comparison
             ${Prisma.raw(realGtpWord("ig.docket_no IS NOT NULL"))} AS "realGtp", ig.need AS "gtpItems", ig.pre AS "gtpItemsPre", ig.ready AS "gtpItemsReady", ${Prisma.raw(DOC_STATES.compareGtp)} AS "compareGtp",
             CASE WHEN il.type_tested > 0 THEN 'Available' ELSE 'Not available' END AS "typeTest", il.type_tested AS "typeTestItems", il.std_csd AS "stdCsdItems", il.lines AS "lineCount",
             ${Prisma.raw(DOC_STATES.csdDims)} AS "csdDims", ${Prisma.raw(DOC_STATES.csdDims)} AS "csdPlain", ${Prisma.raw(DOC_STATES.realCsd)} AS "realCsd", ${Prisma.raw(DOC_STATES.compareCsd)} AS "compareCsd",
             ${Prisma.raw(DOC_STATES.realDd)} AS "realDd", ${Prisma.raw(DOC_STATES.compareDd)} AS "compareDd",
             coalesce(rg.files, rt.files) AS "realGtpFiles", rc.files AS "realCsdFiles", rd.files AS "realDdFiles", ra.files AS "attachmentFiles",
             dg.record_id AS "autoGtpRecord", dg.status AS "autoGtpStatus", dg.message AS "autoGtpMessage",
             coalesce(nullif(btrim(e.smartsheet_docket_no), ''),
               (SELECT a.docket_no FROM enquiry a WHERE a.smartsheet_docket_no = btrim(e.docket_no) AND a.deleted_at IS NULL LIMIT 1)) AS "parallelDocket",
             -- costing comparison (Puja, 15-Dec-26): the AI sheet, the costing team's sheet ("Cost" upload) and the differences with reasons
             (SELECT '/api/costing-run/' || r.id || '/sheet' FROM costing_run r WHERE r.docket_no = e.docket_no ORDER BY r.revision DESC LIMIT 1) AS "aiCosting",
             (SELECT 'Rev ' || r.revision || ', ' || to_char(r.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY') FROM costing_run r WHERE r.docket_no = e.docket_no ORDER BY r.revision DESC LIMIT 1) AS "aiCostingNote",
             tc.link AS "teamCosting", tc.at AS "teamCostingNote",
             cc.summary AS "costingDiff",
             ${Prisma.raw(GAP_WORD)} AS "costingGap"
      FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no)
      LEFT JOIN ${Prisma.raw(PARTY_PHONES)} pc ON pc.key = ${Prisma.raw(UTIL_KEY("e.party_name"))} AND pc.key <> ''
      LEFT JOIN costing_compare cc ON cc.docket_no = e.docket_no
      -- each read once and joined: looked up per docket, their filters took 30 to 60 s (user, 16-Dec-26)
      LEFT JOIN (SELECT DISTINCT ON (upper(btrim(u.data->>'ENQ Docket No'))) upper(btrim(u.data->>'ENQ Docket No')) AS docket, btrim(u.data->>'Upload Costing Sheet') AS link, u.data->>'Timestamp' AS at
                   FROM sheet_snapshot u WHERE u.sheet_key = 'COST_UPLOAD' AND u.tab_name = 'Cost' AND btrim(coalesce(u.data->>'Upload Costing Sheet', '')) <> ''
                  ORDER BY upper(btrim(u.data->>'ENQ Docket No')), u.row_no DESC) tc ON tc.docket = upper(btrim(e.docket_no))
      LEFT JOIN (SELECT i.docket_no, string_agg(coalesce(trim(to_char(p.price_ex_gst, 'FM99999999990.00')), '-'), '; ' ORDER BY i.id) AS prices
                   FROM enquiry_item i LEFT JOIN (SELECT DISTINCT ON (c.item_id) c.item_id, c.price_ex_gst FROM item_costing c JOIN costing_run r ON r.id = c.run_id
                                                   ORDER BY c.item_id, r.revision DESC, c.id DESC) p ON p.item_id = i.id
                  WHERE i.deleted_at IS NULL GROUP BY 1) lp ON lp.docket_no = e.docket_no
      LEFT JOIN ${Prisma.raw(GTP_FILES)} rg ON rg.docket_no = e.docket_no
      LEFT JOIN ${Prisma.raw(GTP_FILES)} rt ON rt.docket_no = e.smartsheet_docket_no
      LEFT JOIN ${Prisma.raw(filesOf(CSD_FILE))} rc ON rc.docket_no = e.docket_no
      LEFT JOIN ${Prisma.raw(filesOf(DD_FILE))} rd ON rd.docket_no = e.docket_no
      LEFT JOIN ${Prisma.raw(filesOf("."))} ra ON ra.docket_no = e.docket_no
      LEFT JOIN ${Prisma.raw(ITEM_GTPS)} ig ON ig.docket_no = e.docket_no
      -- the docket's newest GTP request and how its run ended (the same words as tq-item-docs)
      LEFT JOIN (SELECT DISTINCT ON (x.docket_no) x.docket_no, x.gtp_record_id AS record_id, r."message" AS message,
                        CASE WHEN x.status <> 'GENERATING' THEN x.status WHEN r."status" = 'done' THEN 'GENERATED' WHEN r."status" = 'failed' THEN 'FAILED' ELSE 'GENERATING' END AS status
                   FROM item_document x LEFT JOIN gtp_auto_run r ON r."id" = x.gtp_run_id WHERE x.kind = 'GTP' ORDER BY x.docket_no, x.id DESC) dg ON dg.docket_no = e.docket_no
      LEFT JOIN LATERAL (
        SELECT string_agg(coalesce(nullif(btrim(i.propose_erp_item), ''), nullif(btrim(i.party_item_name), ''), '-'), '; ' ORDER BY i.id) AS "items",
               string_agg(coalesce(trim(to_char(i.qty, 'FM999999990.###')) || coalesce(' ' || nullif(btrim(i.unit), ''), ''), '-'), '; ' ORDER BY i.id) AS "qtys",
               -- the nested lines' fields, one array per field, so the list filters dockets by any of their lines (Puja, 15-Dec-26)
               string_agg(coalesce(nullif(btrim(i.std_length::text), ''), '-'), '; ' ORDER BY i.id) AS std_lengths,
               string_agg(coalesce(trim(to_char(i.pv_ceiling_pct * 100, 'FM9990.##')), '-'), '; ' ORDER BY i.id) FILTER (WHERE i.pv_ceiling_pct IS NOT NULL) AS ceilings,
               array_remove(array_agg(DISTINCT nullif(btrim(i.party_item_name), '')), NULL) AS party_items,
               array_remove(array_agg(DISTINCT nullif(btrim(i.propose_erp_item), '')), NULL) AS erp_items,
               array_remove(array_agg(DISTINCT coalesce(i.offer_basis, CASE WHEN e.price_basis ~* '(variation|variable|(^|[^a-z])pv([^a-z]|$))' THEN 'VARIABLE' WHEN e.price_basis ~* 'firm' THEN 'FIRM' END)), NULL) AS offer_bases,
               array_remove(array_agg(DISTINCT to_char(i.base_date, 'YYYY-MM-DD')), NULL) AS base_dates,
               array_remove(array_agg(DISTINCT i.pv_formula), NULL) AS pv_formulas,
               array_remove(array_agg(DISTINCT nullif(btrim(concat_ws(' / ', nullif(btrim(i.pv_terms), ''), nullif(btrim(i.pv_index_rule), ''))), '')), NULL) AS pv_terms,
               count(*)::int AS lines, (count(*) FILTER (WHERE ${Prisma.raw(HAS_STANDARD_CSD)}))::int AS std_csd, (count(*) FILTER (WHERE ${Prisma.raw(hasTypeTest(istToday()))}))::int AS type_tested,
               array_remove(array_agg(DISTINCT CASE WHEN ${Prisma.raw(requiredSql("GTP"))} THEN 'Required' ELSE 'Not required' END), NULL) AS gtp_req,
               array_remove(array_agg(DISTINCT CASE WHEN ${Prisma.raw(requiredSql("CSD"))} THEN 'Required' ELSE 'Not required' END), NULL) AS csd_req,
               array_remove(array_agg(DISTINCT CASE WHEN ${Prisma.raw(requiredSql("DD"))} THEN 'Required' ELSE 'Not required' END), NULL) AS dd_req
        FROM enquiry_item i WHERE i.docket_no = e.docket_no AND i.deleted_at IS NULL) il ON true
      WHERE e.deleted_at IS NULL) t`,
    columns: [
      // Docket number and enquiry date in one column (Puja, 15-Dec-26): the date small under the docket (and its parallel docket).
      text("docketNumber", "Docket Number / Enquiry Date", { copy: true, wrap: true, width: 200, note: "enquiryDateShort", rangeOf: "enquiryDate" }),
      // beside the docket (user, 16-Dec-26)
      text("quotationNumber", "Quotation Number / Date", { copy: true, note: "quotationDateShort", rangeOf: "quotationDate" }),
      text("contactNo", "Contact No", { editText: true }),
      // the party's contacts saved in WhatsApp, beside the enquiry's own number (user, 16-Dec-26); not editable here: they come from the sheet
      text("partyPhones", "Party phone numbers", { format: "phone", array: true, width: 300 }),
      { key: "enquiryDate", label: "Enquiry Date", kind: "day", hidden: true }, { key: "enquiryDateShort", label: "Enquiry date", kind: "text", hidden: true }, { key: "quotationDateShort", label: "Quotation date", kind: "text", hidden: true },
      text("partyName", "Party Name", { copy: true }),
      text("stage", "Stage", { tones: { Quoted: "good", "Costed, not quoted": "accent", "Not costed": "warning" } }),
      text("utility", "Location / Utility"),
      { key: "contractNo", label: "Contract Number", kind: "text", hidden: true }, // not required on the list (Puja, 15-Dec-26)
      text("lostStillScope", "Lost / Still Scope", { tones: { Awarded: "good", Lost: "warning", "Still Scope": "neutral" }, edit: ["Lost", "Still Scope", CLEAR_EDIT] }),
      { key: "quotationDate", label: "Quotation Date", kind: "day", hidden: true }, // not required on the list (Puja, 15-Dec-26)
      text("accountHolder", "Account Holder"),
      // laser-tender app/page.tsx:1652-1960: the list's own edits (lib/tender/enquiry-edit.ts EDIT_COLUMNS); the page gives the names.
      text("allocatedTo", "Allocated To", { edit: [], array: true }),
      text("status", "Status", { editText: "multiline", note: "statusUpdated" }), // last update, short, under the comment (Puja, 15-Dec-26)
      text("nextStep", "Next step (AI)"),
      text("reverseAuction", "Reverse Auction", { edit: ["yes", "no", CLEAR_EDIT] }),
      text("tenderPurchase", "Tender / Purchase / Budgetary / Laser Tender", { edit: ["Laser Tender", "Purchase", "Tender", "Budgetary", CLEAR_EDIT], note: "typeNote" }),
      { key: "typeSource", label: "Type filled by", kind: "text", hidden: true }, { key: "typeNote", label: "Type note", kind: "text", hidden: true },
      // Each item line's own fields, as columns (Puja, 15-Dec-26): the docket row shows all its lines' values (a value common to all
      // lines once); opened, each line is its own row in these columns. A filter here finds every docket with a line that matches.
      // No PV columns here (Puja, 15-Dec-26): a variable docket shows its lines' PV terms in its opened panel; a firm one shows none.
      text("linePartyItem", "Party item", { array: true, wrap: true }),
      text("lineQty", "Qty"),
      text("lineErpItem", "ERP item (proposed)", { array: true, wrap: true }),
      { key: "aluminiumRate", label: "Aluminium (Rs/kg)", kind: "number", hidden: true }, { key: "copperRate", label: "Copper (Rs/kg)", kind: "number", hidden: true },
      // laser-tender app/page.tsx:1501-1545: aluminium and copper rate, min and max, in this column's filter (user, 16-Dec-26)
      text("rawMaterials", "Raw materials / rate (Rs/kg)", { wrap: true, ranges: [{ key: "aluminiumRate", label: "Aluminium (Rs/kg)" }, { key: "copperRate", label: "Copper (Rs/kg)" }] }), text("cvaValue", "CVA value", { wrap: true }),
      text("lineStdLength", "Std length (m)"),
      text("lineOfferBasis", "Offer basis", { array: true, tones: { FIRM: "neutral", VARIABLE: "accent" } }),
      text("linePrice", "Draft price ex GST"),
      // Each document is one column; its header's dropdown opens Auto, Real and Compare (user, 16-Dec-26).
      { key: "realGtpFiles", label: "Real GTP files", kind: "text", hidden: true }, { key: "realCsdFiles", label: "Real CSD files", kind: "text", hidden: true }, { key: "realDdFiles", label: "Real drum drawing files", kind: "text", hidden: true }, { key: "attachmentFiles", label: "Attached files", kind: "text", hidden: true },
      { key: "gtpItems", label: "Items that need a GTP", kind: "number", hidden: true }, { key: "gtpItemsPre", label: "Items with a pre-approved GTP", kind: "number", hidden: true }, { key: "gtpItemsReady", label: "Items ready to compare", kind: "number", hidden: true },
      { key: "autoGtpRecord", label: "AUTO GTP record", kind: "text", hidden: true }, { key: "autoGtpStatus", label: "AUTO GTP status", kind: "text", hidden: true }, { key: "autoGtpMessage", label: "AUTO GTP message", kind: "text", hidden: true },
      text("lineGtp", "Auto GTP", { array: true, wrap: true, group: "GTP" }), text("realGtp", "Real GTP", { wrap: true, group: "GTP" }), text("compareGtp", "Compare GTP", { wrap: true, group: "GTP" }),
      // one valid type test per item, after the GTP (user, 17-Dec-26)
      text("typeTest", "Type test", { wrap: true, width: 240 }), { key: "typeTestItems", label: "Items with a valid type test", kind: "number", hidden: true }, { key: "stdCsdItems", label: "Items with a standard CSD", kind: "number", hidden: true }, { key: "lineCount", label: "Item lines", kind: "number", hidden: true },
      text("lineCsd", "Auto CSD", { array: true, wrap: true, group: "CSD" }), text("csdDims", "CSD with dimensions", { wrap: true, group: "CSD" }), text("csdPlain", "CSD without dimensions", { wrap: true, group: "CSD" }), text("realCsd", "Real CSD", { wrap: true, group: "CSD" }), text("compareCsd", "Compare CSD", { wrap: true, group: "CSD" }),
      text("lineDd", "Auto drum drawing", { array: true, wrap: true, group: "Drum drawing" }), text("realDd", "Real drum drawing", { wrap: true, group: "Drum drawing" }), text("compareDd", "Compare drum drawing", { wrap: true, group: "Drum drawing" }),
      text("aiCosting", "Auto costing", { link: true, note: "aiCostingNote", group: "Costing" }),
      text("teamCosting", "Real costing", { link: true, note: "teamCostingNote", group: "Costing" }),
      text("costingGap", "Compare costing", { wrap: true, note: "costingDiff", group: "Costing", tones: { "Within 0.5%": "good", "Within 3%": "accent", "Over 3%": "warning", "Not read": "neutral", "No price to compare": "neutral" } }),
      { key: "costingDiff", label: "Costing differences and reasons", kind: "text", hidden: true },
      { key: "aiCostingNote", label: "AI costing revision", kind: "text", hidden: true }, { key: "teamCostingNote", label: "Team sheet uploaded", kind: "text", hidden: true },
      text("emailId", "Email Id", { editText: true }),
      text("emailSubjectLine", "Email Subject Line", { editText: true }),
      // Item lines are nested under each docket (Puja, 15-Dec-26); its attachments open from the paperclip at its number (user, 16-Dec-26).
      { key: "itemName", label: "Item Name", kind: "text", hidden: true }, { key: "tenderQty", label: "Tender Qty", kind: "text", hidden: true },
      { key: "attachment", label: "Attachment", kind: "text", hidden: true }, { key: "priceBasis", label: "Price Basis", kind: "text", hidden: true },
      { key: "notCostedWhy", label: "Why not costed", kind: "text", hidden: true }, { key: "statusUpdated", label: "Status updated", kind: "text", hidden: true }, { key: "createdIn", label: "Created in", kind: "text", hidden: true },
      { key: "parallelDocket", label: "Parallel docket (App / Smartsheet)", kind: "text", hidden: true }, // shown under the docket number (Puja, 15-Dec-26)
    ],
    defaultOrder: Prisma.sql`"enquiryDate" DESC NULLS LAST`,
    defaultSort: { key: "enquiryDate", dir: "desc" },
    tiebreak: Prisma.sql`"docketNumber" DESC`,
    // laser-tender app/page.tsx:1073-1078,1090-1111: the type holds the word (so "Laser Tender" is a tender); Unclassified = the rest
    // (budgetary or blank), by subtraction as there. There over every enquiry; here over the rows that match, as every stats tile.
    stats: [
      // A click on a figure filters the list (Puja, 15-Dec-26); Total Records clears those filters.
      { label: "Total Records", sql: Prisma.sql`count(*)`, filter: { key: "tenderPurchase", values: [] } },
      { label: "Tenders", note: "incl. Laser Tender", sql: Prisma.sql`count(*) FILTER (WHERE "tenderPurchase" ILIKE '%tender%')`, filter: { key: "tenderPurchase", values: ["Laser Tender", "Tender"] } },
      { label: "Purchases", sql: Prisma.sql`count(*) FILTER (WHERE "tenderPurchase" ILIKE '%purchase%')`, filter: { key: "tenderPurchase", values: ["Purchase"] } },
      { label: "Unclassified", note: "Budgetary or blank type", sql: Prisma.sql`count(*) - count(*) FILTER (WHERE "tenderPurchase" ILIKE '%tender%') - count(*) FILTER (WHERE "tenderPurchase" ILIKE '%purchase%')`, filter: { key: "tenderPurchase", values: ["Budgetary", "Bugetary", ""] } },
      { label: "With Quotation", sql: Prisma.sql`count(*) FILTER (WHERE "quotationNumber" <> '')`, filter: { key: "stage", values: ["Quoted"] } },
    ],
  }),
  // app/enquiries/mails: one list, the page's views are the Status filter.
  "tq-enquiry-mails": def({
    name: "tq-enquiry-mails",
    title: "Enquiry mails",
    source: () => Prisma.sql`(
      SELECT thread_id AS "threadId", to_char(mail_date, 'YYYY-MM-DD HH24:MI') AS "mailDate",
             CASE status WHEN 'review' THEN 'To review' WHEN 'created' THEN 'Created' WHEN 'linked' THEN 'Linked' WHEN 'new' THEN 'Waiting'
               WHEN 'ignored' THEN 'Ignored' ELSE status END AS "status",
             first_from AS "from", subject, msg_count AS "messages", attach_names AS "files", docket_no AS "enquiry", reason AS "why",
             attach_links AS "links", candidates::text AS "candidates"
      FROM enquiry_mail) t`,
    columns: [
      { key: "mailDate", label: "Mail date", kind: "time" },
      text("status", "Status", { tones: { "To review": "warning", Created: "good", Linked: "good", Waiting: "neutral", Ignored: "neutral" } }),
      text("from", "From"),
      text("subject", "Subject"),
      { key: "messages", label: "Messages", kind: "number", format: "int" },
      text("files", "Files"),
      text("enquiry", "Enquiry"),
      text("why", "Why"),
      { key: "threadId", label: "Thread", kind: "text", hidden: true },
      // for the mails page's cells and actions (app/enquiry/mails): attachment links, dockets it may belong to (JSON)
      { key: "links", label: "Links", kind: "text", hidden: true },
      { key: "candidates", label: "Candidates", kind: "text", hidden: true },
    ],
    defaultOrder: Prisma.sql`"mailDate" DESC NULLS LAST`,
    defaultSort: { key: "mailDate", dir: "desc" },
    tiebreak: Prisma.sql`"threadId" ASC`,
  }),
  "tq-items": def({
    name: "tq-items",
    title: "Item wise breakup",
    source: () => Prisma.sql`(
      SELECT i.id, i.docket_no AS "docket", e.party_name AS "party", coalesce(nullif(btrim(i.utility), ''), e.utility) AS "utility",
             i.party_item_name AS "partyItemName", i.propose_erp_item AS "proposedErpItem", i.qty::float8 AS "qty", i.unit,
             coalesce(nullif(btrim(i.quotation_no), ''), e.quotation_no) AS "quotationNo"
      FROM enquiry_item i LEFT JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL
      WHERE i.deleted_at IS NULL) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: DOCKET }), text("party", "Party", { copy: true }), text("utility", "Utility"), text("partyItemName", "Party item name", { wrap: true }),
      text("proposedErpItem", "Proposed ERP item"), num("qty", "Qty"), text("unit", "Unit"), text("quotationNo", "Quotation no.", { copy: true })],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // Parallel run (Puja, 15-Dec-26): each item line with the item Smartsheet proposed for the same line of the paired Smartsheet
  // docket (matched on the party item text), and whether the two agree. Also the item lines shown under a docket in the Enquiries list.
  "tq-item-compare": def({
    name: "tq-item-compare",
    title: "Item proposal: app vs Smartsheet",
    source: () => Prisma.sql`(
      SELECT i.id, i.docket_no AS "docket", CASE e.master WHEN 'dashboard' THEN 'App' ELSE 'Smartsheet' END AS "createdIn",
             e.smartsheet_docket_no AS "smartsheetDocket", e.party_name AS "party", i.party_item_name AS "partyItemName",
             i.propose_erp_item AS "appItem", s.propose_erp_item AS "smartsheetItem", i.qty::float8 AS "qty", i.unit, i.std_length AS "stdLength",
             i.remarks_of_proposer AS "howProposed", i.proposal_compare_note AS "whyDifferent",
             (SELECT c.price_ex_gst::float8 FROM item_costing c JOIN costing_run r ON r.id = c.run_id WHERE c.item_id = i.id ORDER BY r.revision DESC, c.id DESC LIMIT 1) AS "priceExGst",
             CASE WHEN e.master <> 'dashboard' THEN 'Smartsheet docket'
                  WHEN nullif(btrim(e.smartsheet_docket_no), '') IS NULL THEN 'Not in Smartsheet yet'
                  WHEN s.id IS NULL THEN 'Line not in Smartsheet'
                  WHEN nullif(btrim(s.propose_erp_item), '') IS NULL THEN 'Not proposed in Smartsheet'
                  WHEN nullif(btrim(i.propose_erp_item), '') IS NULL THEN 'Not proposed in app'
                  WHEN upper(btrim(split_part(i.propose_erp_item, '@', 2))) = upper(btrim(split_part(s.propose_erp_item, '@', 2)))
                       AND btrim(split_part(i.propose_erp_item, '@', 2)) <> '' THEN 'Same'
                  WHEN upper(btrim(i.propose_erp_item)) = upper(btrim(s.propose_erp_item)) THEN 'Same'
                  ELSE 'Different' END AS "match"
      FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL
      LEFT JOIN LATERAL (
        SELECT x.id, x.propose_erp_item FROM enquiry_item x
         WHERE x.docket_no = e.smartsheet_docket_no AND x.deleted_at IS NULL
           AND upper(regexp_replace(coalesce(x.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g'))
         ORDER BY x.id LIMIT 1) s ON true
      WHERE i.deleted_at IS NULL) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: DOCKET }), text("createdIn", "Created in"), text("smartsheetDocket", "Smartsheet docket", { copy: true }),
      text("party", "Party"), text("partyItemName", "Party item name", { wrap: true }), text("appItem", "Item proposed (app)"), text("smartsheetItem", "Item proposed (Smartsheet)"),
      text("match", "Match", { tones: { Same: "good", Different: "critical", "Line not in Smartsheet": "warning", "Not proposed in Smartsheet": "warning", "Not proposed in app": "warning", "Not in Smartsheet yet": "neutral", "Smartsheet docket": "neutral" } }),
      text("whyDifferent", "Why different (app vs Smartsheet)"), num("qty", "Qty"), text("unit", "Unit"), text("stdLength", "Std length"), text("howProposed", "How proposed"), num("priceExGst", "Draft price ex GST")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // Status history of a docket (every save is in audit_log) with the AI next steps (Puja, 15-Dec-26): shown in the nested part.
  // The Compare window of a docket's costing (app/enquiry/_costing-compare.tsx; user, 16-Dec-26): one row per reason of each item line,
  // from the docket's stored comparison (lib/tender/costing-compare.ts). `scope.key` is the docket.
  "tq-costing-diff": def({
    name: "tq-costing-diff",
    title: "Auto costing against real costing",
    source: ({ key }) => Prisma.sql`(
      SELECT i.ord::int * 1000 + coalesce(w.ord, 0)::int AS "n", i.val->>'itCode' AS "line", concat_ws(' - ', nullif(i.val->>'itemCode', ''), nullif(i.val->>'erpName', '')) AS "item",
             (i.val->>'ai')::float8 AS "auto", (i.val->>'team')::float8 AS "real", round((i.val->>'diffPct')::numeric * 100, 2)::float8 AS "gap", w.what AS "what", w.rs AS "effect"
        FROM costing_compare c CROSS JOIN LATERAL jsonb_array_elements(coalesce(c.detail->'items', '[]'::jsonb)) WITH ORDINALITY i(val, ord)
        CROSS JOIN LATERAL (
          SELECT 0 AS ord, coalesce(i.val->>'note', 'No difference in rates, weights or percentages') AS what, NULL::float8 AS rs
           WHERE i.val->>'note' IS NOT NULL OR coalesce(jsonb_array_length(i.val->'reasons'), 0) = 0
          UNION ALL SELECT x.ord, x.r->>'what', (x.r->>'rsPerKm')::float8 FROM jsonb_array_elements(coalesce(i.val->'reasons', '[]'::jsonb)) WITH ORDINALITY x(r, ord)) w
       WHERE btrim(c.docket_no) = ${key ?? ""}) t`,
    columns: [
      text("line", "Line"), text("item", "Item", { wrap: true, width: 260 }), num("auto", "Auto price (Rs/km)"), num("real", "Real price (Rs/km)"), num("gap", "Gap (%)"),
      text("what", "Why (auto vs real)", { wrap: true, width: 360 }), num("effect", "Effect (Rs/km)"), hidden("n"),
    ],
    defaultOrder: Prisma.sql`"n" ASC`,
    defaultSort: null,
    defaultSize: 100,
    tiebreak: Prisma.sql`"n" ASC`,
  }),
  "tq-status-history": def({
    name: "tq-status-history",
    title: "Status history",
    source: () => Prisma.sql`(
      SELECT 'S' || a.id AS id, a.pk AS "docket", 'Status' AS "kind", a.changes->'status'->>'new' AS "text", NULL::text AS "why", a.actor AS "by",
             a.at AS "atTs", to_char(a.at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI') AS "at"
        FROM audit_log a WHERE a.table_name = 'SmartsheetTender' AND a.changes ? 'status'
      UNION ALL
      SELECT 'G' || g.id, g.docket_no, 'Next step (AI)', g.suggestion, g.why, g.model, g.created_at, to_char(g.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY, HH24:MI')
        FROM status_suggestion g) t`,
    columns: [hidden("id"), text("docket", "Docket"), text("kind", "Kind"), text("text", "Status / next step"), text("why", "Why"),
      text("by", "By"), text("at", "At"), { key: "atTs", label: "atTs", kind: "time", hidden: true }],
    defaultOrder: Prisma.sql`"atTs" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // Every attachment of a docket: the Smartsheet files and links annexed by the attachments sync (Puja, 15-Dec-26), and uploads.
  "tq-docket-attachments": def({
    name: "tq-docket-attachments",
    title: "Docket attachments",
    source: () => Prisma.sql`(
      SELECT a.id::text AS id, a.docket_no AS "docket", e.party_name AS "party", a.filename AS "file", a.kind AS "kind",
             CASE WHEN a.item_id IS NULL THEN 'Docket' ELSE 'Item line' END AS "attachedTo",
             i.party_item_name AS "item", CASE a.source WHEN 'smartsheet' THEN 'Smartsheet' WHEN 'upload' THEN 'Upload' ELSE a.source END AS "source",
             round(a.bytes / 1024.0)::float8 AS "kb", a.uploaded_by AS "by", to_char(a.uploaded_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "added",
             '/api/enquiry/attachment?id=' || a.id AS "href"
        FROM attachment a LEFT JOIN enquiry e ON e.docket_no = a.docket_no LEFT JOIN enquiry_item i ON i.id = a.item_id
      UNION ALL
      -- Sunilji's GTP of this docket (Real GTP list, from the GTP sheet's Drive links): only the docket's own (Puja, 15-Dec-26)
      SELECT 'R' || f."id", e.docket_no, e.party_name, f."name", 'GTP (factory)', 'Docket', NULL, 'Sunilji GTP', NULL, NULL, NULL,
             '/api/gtp/real?id=' || f."id"
        FROM gtp_smartsheet_file f JOIN enquiry e ON f."docketNumber" IN (e.docket_no, e.smartsheet_docket_no) AND e.deleted_at IS NULL) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true }), text("party", "Party"), text("file", "File"),
      text("kind", "Type"), text("attachedTo", "Attached to"), text("item", "Item line"),
      text("source", "Source"), num("kb", "Size (KB)"), text("by", "Added by"), dayCol("added", "Added on"), hidden("href")],
    defaultOrder: Prisma.sql`"docket" DESC, "id"`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
    stats: [
      { label: "Attachments", sql: Prisma.sql`count(*)` },
      { label: "Dockets", sql: Prisma.sql`count(DISTINCT "docket")` },
    ],
  }),
  // A tile of "Purchase enquiries by item schedule" opened (Puja, 15-Dec-26): the prospective parties, one row per enquiry line,
  // filterable and sortable by quantity or date. Same lines and prices as the tiles (lib/tender/schedule-tiles.ts).
  "tq-schedule-lines": def({
    name: "tq-schedule-lines",
    title: "Prospective parties by item schedule",
    // All purchase lines (any date) so a chosen date range can reach back further than a year; "Within" says 1 month / 6 months / 1 year / Older.
    // Fit = the company-interest colour of the line's schedule (lib/tender/schedule-fit.ts).
    source: () => Prisma.sql`(
      SELECT l.id::text AS id, l.schedule AS "schedule", ${ymd("l.d")} AS "enquiryDate", l.docket_no AS "docket", l.party_name AS "party",
             l.utility AS "utility", l.account_holder AS "accountHolder", l.item AS "item", round(l.km, 3)::float8 AS "km",
             round(l.value)::float8 AS "value", CASE WHEN l.quotation_no IS NOT NULL THEN 'Quoted' ELSE 'Not quoted' END AS "quoted",
             coalesce(f.fit, 'Capacity not recorded') AS "fit",
             CASE WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '1 year' THEN ARRAY['1 year'] ELSE ARRAY['Older'] END
               || CASE WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '6 months' THEN ARRAY['6 months'] ELSE ARRAY[]::text[] END
               || CASE WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '1 month' THEN ARRAY['1 month'] ELSE ARRAY[]::text[] END AS "periodArr",
             CASE WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '1 month' THEN '1 month'
                  WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '6 months' THEN '6 months' WHEN l.d > (now() AT TIME ZONE 'Asia/Kolkata')::date - interval '1 year' THEN '1 year' ELSE 'Older' END AS "period"
        FROM (${Prisma.raw(scheduleLinesSql("(now() AT TIME ZONE 'Asia/Kolkata')::date", "'2000-01-01'::date"))}) l
        LEFT JOIN (${Prisma.raw(scheduleFitSql("(now() AT TIME ZONE 'Asia/Kolkata')::date"))}) f ON f.schedule = l.schedule) t`,
    columns: [hidden("id"), text("schedule", "Item schedule"), dayCol("enquiryDate", "Enquiry date"), text("docket", "Docket", { copy: true, href: DOCKET }),
      text("party", "Party", { copy: true }), text("utility", "Utility"), text("accountHolder", "Account holder"), text("item", "Item", { wrap: true }),
      num("km", "Qty (km)"), num("value", "Value at today's price (Rs, ex GST)"), text("quoted", "Quoted"),
      text("fit", "Company interest", { tones: FIT_TONES }),
      text("period", "Within", { array: true })],
    defaultOrder: Prisma.sql`"enquiryDate" DESC, "id"`,
    defaultSort: { key: "enquiryDate", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    stats: [
      { label: "Lines", sql: Prisma.sql`count(*)` },
      { label: "Parties", sql: Prisma.sql`count(DISTINCT "party")` },
      { label: "Km", sql: Prisma.sql`round(coalesce(sum("km"), 0))` },
    ],
  }),
  // GTP, CSD and drum drawing per item line (Puja, 15-Dec-26): required or not, the latest click's status, and what Sunilji provided before
  // (only this docket's own Real GTP, or its Smartsheet twin's: never another docket's, Puja 15-Dec-26; Real GTP list = GTP sheet's Drive links).
  "tq-item-docs": def({
    name: "tq-item-docs",
    title: "GTP, CSD and drum drawing per item line",
    // Sunilji's GTP as a hash join over the few dockets that have one (a LATERAL per line was 15 s to count 23k lines, 15-Dec-26).
    source: () => Prisma.sql`(
      WITH sun AS MATERIALIZED (SELECT DISTINCT ON ("docketNumber") "docketNumber" AS docket_no, "id", "name" FROM gtp_smartsheet_file ORDER BY "docketNumber", "name")
      SELECT i.id, i.docket_no AS "docket", e.party_name AS "party", i.party_item_name AS "partyItemName", i.propose_erp_item AS "appItem",
             CASE WHEN ${Prisma.raw(requiredSql("GTP"))} THEN 'Required' ELSE 'Not required' END AS "gtpRequired",
             CASE WHEN ${Prisma.raw(requiredSql("CSD"))} THEN 'Required' ELSE 'Not required' END AS "csdRequired",
             CASE WHEN ${Prisma.raw(requiredSql("DD"))} THEN 'Required' ELSE 'Not required' END AS "ddRequired",
             CASE WHEN g.id IS NULL THEN NULL WHEN g.status <> 'GENERATING' THEN g.status
                  WHEN r."status" = 'done' THEN 'GENERATED' WHEN r."status" = 'failed' THEN 'FAILED' ELSE 'GENERATING' END AS "gtpStatus",
             g.gtp_record_id AS "gtpRecordId", coalesce(r."message", g.note) AS "gtpNote",
             c.status AS "csdStatus", c.id::text AS "csdDocId", d.status AS "ddStatus", d.id::text AS "ddDocId", pre.link AS "preGtp", substring(pre.link FROM '(?:/d/|[?&]id=)([A-Za-z0-9_-]{20,})') AS "preGtpFileId", coalesce(pre.note, CASE WHEN nullif(btrim(e.utility), '') IS NOT NULL THEN 'Never approved for ' || btrim(e.utility) END) AS "preGtpNote",
             coalesce(own.docket_no, tw.docket_no) AS "sunilDocket", coalesce(own."name", tw."name") AS "sunilFile", coalesce(own."id", tw."id") AS "sunilFileId",
             -- AI document, existing document and the differences (Puja, 15-Dec-26). GTP: the newest Compare of the line's AUTO GTP with the Real GTP.
             (SELECT 'Match ' || coalesce(gc."summary"->'counts'->>'Match', '0') || ' of ' || coalesce(gc."summary"->>'rows', '0') || ' rows'
                     || coalesce('; ' || (SELECT string_agg((x->>'reason') || ' (' || (x->>'count') || ')', '; ') FROM jsonb_array_elements(gc."summary"->'reasons') x), '')
                FROM gtp_compare gc WHERE gc."recordId" = g.gtp_record_id ORDER BY gc."createdAt" DESC LIMIT 1) AS "gtpDiff",
             (SELECT a.id::text FROM attachment a WHERE a.docket_no = i.docket_no AND (a.item_id IS NULL OR a.item_id = i.id)
                 AND a.filename ~* '(\\mcsd\\M|cross[ ._-]?section)' ORDER BY a.item_id NULLS LAST, a.uploaded_at DESC LIMIT 1) AS "csdFileId",
             (SELECT a.filename FROM attachment a WHERE a.docket_no = i.docket_no AND (a.item_id IS NULL OR a.item_id = i.id)
                 AND a.filename ~* '(\\mcsd\\M|cross[ ._-]?section)' ORDER BY a.item_id NULLS LAST, a.uploaded_at DESC LIMIT 1) AS "csdFile",
             (SELECT a.id::text FROM attachment a WHERE a.docket_no = i.docket_no AND (a.item_id IS NULL OR a.item_id = i.id)
                 AND a.filename ~* 'drum' ORDER BY a.item_id NULLS LAST, a.uploaded_at DESC LIMIT 1) AS "ddFileId",
             (SELECT a.filename FROM attachment a WHERE a.docket_no = i.docket_no AND (a.item_id IS NULL OR a.item_id = i.id)
                 AND a.filename ~* 'drum' ORDER BY a.item_id NULLS LAST, a.uploaded_at DESC LIMIT 1) AS "ddFile"
        FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL
        LEFT JOIN LATERAL (SELECT * FROM item_document x WHERE x.item_id = i.id AND x.kind = 'GTP' ORDER BY x.id DESC LIMIT 1) g ON true
        LEFT JOIN gtp_auto_run r ON r."id" = g.gtp_run_id
        LEFT JOIN LATERAL (SELECT id, status FROM item_document x WHERE x.item_id = i.id AND x.kind = 'CSD' ORDER BY x.id DESC LIMIT 1) c ON true
        LEFT JOIN LATERAL (SELECT id, status FROM item_document x WHERE x.item_id = i.id AND x.kind = 'DD' ORDER BY x.id DESC LIMIT 1) d ON true
        LEFT JOIN sun own ON own.docket_no = i.docket_no
        LEFT JOIN sun tw ON tw.docket_no = e.smartsheet_docket_no
        -- No existing GTP: the pre-approved GTP of the same utility (Puja, 16-Dec-26), the same ERP item first, then the same item name;
        -- none: "Never approved for <utility>" (16-Dec-26: no similar-item stand-in). The utility is matched loosely ("TP Western Odisha
        -- Distribution Ltd" vs "...Ltd. (TPWODL)"): case, punctuation, Ltd / Limited / Pvt and the bracketed short name are ignored, and the
        -- short name alone also matches.
        LEFT JOIN LATERAL (SELECT p.data->>'GTP ATTACHMENT' AS link, concat_ws(', ', 'Pre-approved GTP', p.data->>'Utility', nullif(p.data->>'Contract Number', ''),
                                  nullif(p.data->>'APPROVAL STATUS', ''), nullif(p.data->>'ITEM CODE', '')) AS note
             FROM sheet_snapshot p
             CROSS JOIN LATERAL (SELECT CASE
                 WHEN upper(btrim(p.data->>'ITEM CODE')) = upper(btrim(split_part(i.propose_erp_item, '@', 2))) THEN 1
                 WHEN upper(btrim(p.data->>'Item Name')) = upper(btrim(split_part(i.propose_erp_item, '@', 1))) THEN 2
                 END AS tier) m
            WHERE p.sheet_key = 'PRE_APPROVED_GTP' AND nullif(btrim(p.data->>'GTP ATTACHMENT'), '') IS NOT NULL AND m.tier IS NOT NULL
              AND ${Prisma.raw(sameUtility("p.data->>'Utility'", "e.utility"))}
            ORDER BY m.tier, p.row_no DESC LIMIT 1) pre ON true
       WHERE i.deleted_at IS NULL) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: DOCKET }), text("party", "Party"), text("partyItemName", "Party item name", { wrap: true }), text("appItem", "ERP item"),
      text("gtpRequired", "GTP required", { tones: { Required: "accent", "Not required": "neutral" } }),
      text("gtpStatus", "GTP (AI)", { tones: { GENERATED: "good", GENERATING: "accent", FAILED: "critical" } }), text("gtpNote", "GTP note"),
      text("csdRequired", "CSD required", { tones: { Required: "accent", "Not required": "neutral" } }),
      text("csdStatus", "CSD (AI)", { tones: { "NOT BUILT": "warning", GENERATED: "good" } }), { key: "csdDocId", label: "CSD document", kind: "text", hidden: true },
      text("ddRequired", "Drum drawing required", { tones: { Required: "accent", "Not required": "neutral" } }),
      text("ddStatus", "Drum drawing (AI)", { tones: { "NOT BUILT": "warning" } }),
      text("sunilDocket", "Sunilji's GTP: docket", { copy: true }), text("sunilFile", "Sunilji's GTP: file"),
      text("gtpDiff", "GTP: AI vs existing", { wrap: true }), text("csdFile", "Existing CSD"), text("ddFile", "Existing drum drawing"),
      { key: "gtpRecordId", label: "gtpRecordId", kind: "text", hidden: true }, text("preGtp", "Pre-approved GTP (same utility)", { link: true, note: "preGtpNote" }), { key: "preGtpNote", label: "Pre-approved GTP note", kind: "text", hidden: true }, { key: "preGtpFileId", label: "Pre-approved GTP file", kind: "text", hidden: true }, { key: "ddDocId", label: "Drum drawing document", kind: "text", hidden: true }, { key: "sunilFileId", label: "sunilFileId", kind: "text", hidden: true },
      { key: "csdFileId", label: "csdFileId", kind: "text", hidden: true }, { key: "ddFileId", label: "ddFileId", kind: "text", hidden: true }],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  // Offer basis and PV clause per item line (Puja, 15-Dec-26): separate columns, base date per line, and the base-date check / client mail.
  "tq-pv-terms": def({
    name: "tq-pv-terms",
    title: "Offer basis and PV terms per item line",
    source: () => Prisma.sql`(
      SELECT i.id, i.docket_no AS "docket", e.party_name AS "party", coalesce(nullif(btrim(i.party_item_name), ''), i.propose_erp_item) AS "item",
             coalesce(i.offer_basis, CASE WHEN e.price_basis ~* '(variation|variable|(^|[^a-z])pv([^a-z]|$))' THEN 'VARIABLE' WHEN e.price_basis ~* 'firm' THEN 'FIRM' END) AS "offerBasis",
             CASE WHEN i.offer_basis IS NOT NULL THEN 'Line' WHEN e.price_basis IS NOT NULL THEN 'Docket price basis' ELSE 'Not stated' END AS "basisFrom",
             i.pv_formula AS "pvFormula", to_char(i.base_date, 'YYYY-MM-DD') AS "baseDate", i.base_date_source AS "baseDateSource",
             i.pv_terms AS "pvTerms", i.pv_index_rule AS "pvIndexRule", round(i.pv_ceiling_pct * 100, 2)::float8 AS "pvCeiling",
             q.status AS "baseDateCheck", q.note AS "checkNote", to_char(q.sent_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "mailedOn",
             i.qty::float8 AS "qty", i.unit
        FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL
        LEFT JOIN LATERAL (SELECT status, note, sent_at FROM pv_base_date_query x WHERE x.docket_no = i.docket_no ORDER BY x.id DESC LIMIT 1) q ON true
       WHERE i.deleted_at IS NULL) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: DOCKET }), text("party", "Party"), text("item", "Item"),
      text("offerBasis", "Offer basis", { tones: { FIRM: "neutral", VARIABLE: "accent" } }), text("basisFrom", "Basis from"),
      text("pvFormula", "PV formula"), dayCol("baseDate", "Base date"), text("baseDateSource", "Base date source"),
      text("pvTerms", "PV terms"), text("pvIndexRule", "Index rule (days code)"), num("pvCeiling", "Ceiling %"),
      text("baseDateCheck", "Base date check", { tones: { FOUND: "good", SENT: "accent", HELD: "warning", ERROR: "critical" } }),
      text("checkNote", "Check note"), text("mailedOn", "Client mailed on"), num("qty", "Qty"), text("unit", "Unit")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
    stats: [
      { label: "Variable lines", sql: Prisma.sql`count(*) FILTER (WHERE "offerBasis" = 'VARIABLE')` },
      { label: "Variable without base date", sql: Prisma.sql`count(*) FILTER (WHERE "offerBasis" = 'VARIABLE' AND "baseDate" IS NULL)` },
      { label: "Client asked", sql: Prisma.sql`count(DISTINCT "docket") FILTER (WHERE "baseDateCheck" = 'SENT')` },
    ],
  }),
  // PV calculation sheet: today's realisation of each variable line against today's firm price (lib/tender/pv-realisation.ts).
  "tq-pv-realisation": rowsDef({
    name: "tq-pv-realisation",
    title: "PV realisation today: variable offers",
    columns: [
      text("docket", "Docket"), text("item", "Item"), text("formula", "PV formula"), dayCol("baseDate", "Base date"),
      text("terms", "PV terms"), text("indexRule", "Index rule"), num("ceiling", "Ceiling %"), dayCol("applicableMonth", "Index month used"),
      num("basePrice", "Base price (base date rates)"), num("pvToday", "PV today"), num("realisation", "Realisation today"),
      num("todayPrice", "Firm price today"), num("rmMove", "RM cost move"), num("gap", "Realisation less today's price"), num("gapPct", "Gap %"),
      text("status", "Status", { tones: { OK: "good", "BELOW TODAY": "critical", "NOT COMPUTED": "neutral" } }), text("notes", "Notes"),
    ],
    defaultSort: null,
    rows: async () => {
      const [{ realisationSheet }, { prismaDb }, { todayIst }, client] = await Promise.all([
        import("../tender/pv-realisation.ts"), import("../tender/sql.ts"), import("../tender/logistics-data.ts"), kgpDb()]);
      return (await realisationSheet(prismaDb(client), todayIst())).map((r) => ({
        docket: `${r.docket} rev ${r.revision}`, item: `${r.itCode} · ${r.item}`, formula: r.formula, baseDate: r.baseDate, terms: r.terms, indexRule: r.indexRule,
        ceiling: r.ceilingPct == null ? null : Math.round((r.ceilingPct > 1 ? r.ceilingPct : r.ceilingPct * 100) * 100) / 100, applicableMonth: r.applicableMonth,
        basePrice: r.basePrice, pvToday: r.pvToday, realisation: r.realisation, todayPrice: r.todayPrice, rmMove: r.rmMove, gap: r.gap, gapPct: r.gapPct,
        status: r.status, notes: r.notes.join(" | ") || null,
      }));
    },
  }),
  "tq-no-erp-code": def({
    name: "tq-no-erp-code",
    title: "No ERP code",
    source: () => Prisma.sql`(
      SELECT i.id, i.docket_no AS "docket", e.party_name AS "party", i.party_item_name AS "partyItemName", i.propose_erp_item AS "proposedErpItem",
             i.remarks_of_proposer AS "remarksOfProposer", i.comment_of_md_no_erp_code AS "commentOfMd", i.qty::float8 AS "qty", i.unit
      FROM enquiry_item i LEFT JOIN enquiry e ON e.docket_no = i.docket_no AND e.deleted_at IS NULL
      WHERE i.deleted_at IS NULL AND (coalesce(btrim(i.propose_erp_item), '') = '' OR i.propose_erp_item ILIKE '%NO ERP CODE%')) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: DOCKET }), text("party", "Party", { copy: true }), text("partyItemName", "Party item name", { wrap: true }), text("proposedErpItem", "Proposed ERP item"),
      text("remarksOfProposer", "Remarks of proposer"), text("commentOfMd", "Comment of MD Sir"), num("qty", "Qty"), text("unit", "Unit")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  "tq-quotations": def({
    name: "tq-quotations",
    title: "Quotation history",
    source: () => Prisma.sql`(
      SELECT e.quotation_no AS "quotationNo", ${ymd("e.quotation_date")} AS "quotationDate", e.docket_no AS "docket", e.party_name AS "party", e.utility,
             e.account_holder AS "accountHolder", coalesce(f.fit, 'Capacity not recorded') AS "fit", f.schedule AS "fitSchedule",
             nullif(btrim(e.enquiry_category), '') AS "enquiryType", ${ymd("e.enquiry_date")} AS "enquiryDate",
             concat_ws(' · ', to_char(e.quotation_date, 'DD Mon YYYY'), e.docket_no) AS "quoteNote"
      FROM enquiry e LEFT JOIN (${Prisma.raw(docketFitSql("(now() AT TIME ZONE 'Asia/Kolkata')::date"))}) f ON f.docket_no = e.docket_no
      WHERE e.deleted_at IS NULL AND coalesce(btrim(e.quotation_no), '') <> '') t`,
    // Company interest (Puja, 15-Dec-26): the same colour as the item-schedule tiles, for the docket's best-fitting schedule.
    // Quotation no., its date and the docket in one column (Puja, 15-Dec-26); the date's From / To sits in that column's filter.
    columns: [text("quotationNo", "Quotation no. / Date / Docket", { copy: true, note: "quoteNote", rangeOf: "quotationDate" }),
      { key: "quoteNote", label: "Quotation date and docket", kind: "text", hidden: true },
      { ...dayCol("quotationDate", "Quotation date"), hidden: true }, { ...text("docket", "Docket", { copy: true }), hidden: true },
      text("enquiryType", "Enquiry type"), dayCol("enquiryDate", "Enquiry date"), text("party", "Party", { copy: true }),
      text("utility", "Utility"), text("accountHolder", "Account holder"),
      text("fit", "Company interest", { tones: FIT_TONES, note: "fitSchedule" }), { key: "fitSchedule", label: "Schedule (interest)", kind: "text", hidden: true }],
    defaultOrder: Prisma.sql`"quotationDate" DESC NULLS LAST`,
    defaultSort: { key: "quotationDate", dir: "desc" },
    tiebreak: Prisma.sql`"docket" DESC`,
  }),
  // The latest rate per raw material and source tab (DAILY RM RATES / DAILY MKT CP carry different prices).
  "tq-rates": def({
    name: "tq-rates",
    title: "Today's rate chart",
    source: () => Prisma.sql`(
      SELECT DISTINCT ON (rm_name, source_tab) rm_name AS "rawMaterial", rate::float8 AS "rate", rate_unit AS "unit", ${ymd("rate_date")} AS "rateDate",
             source_tab AS "sourceTab"
      FROM rm_rate ORDER BY rm_name, source_tab, rate_date DESC) t`,
    columns: [text("rawMaterial", "Raw material"), num("rate", "Rate"), text("unit", "Unit"), dayCol("rateDate", "Rate date"), text("sourceTab", "Source tab")],
    defaultOrder: Prisma.sql`"rawMaterial" ASC`,
    defaultSort: { key: "rawMaterial", dir: "asc" },
    tiebreak: Prisma.sql`"sourceTab" ASC`,
    defaultSize: 50,
  }),
  // The ITEM COSTING tab of the Claude costing sheet, newest first; its "Touhid" side is called "As per spec master" on the page.
  "tq-auto-quotation": snap("tq-auto-quotation", "Auto quotation", "CLAUDE_COSTINGS", "ITEM COSTING", ITEM_COSTING_COLS, {
    newestFirst: true,
    labels: (h) => h.replace(/Touhid/g, "As per spec master"),
  }),
  "tq-cost-sheet": def({
    name: "tq-cost-sheet",
    title: "Cost calculation sheet",
    source: () => Prisma.sql`(
      SELECT i.id, r.docket_no AS "docket", r.revision AS "revision", i.it_code AS "item", i.erp_item AS "erpItem", i.qty::float8 AS "qty", i.unit,
             i.bom_id AS "bomId", i.rm_cost::float8 AS "rmCost", i.drum_cost::float8 AS "drumCost", i.freight::float8 AS "freight",
             i.ex_works::float8 AS "exWorks", i.price_ex_gst::float8 AS "priceExGst", i.gst::float8 AS "gst", i.price_incl_gst::float8 AS "priceInclGst"
      FROM item_costing i JOIN costing_run r ON r.id = i.run_id) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true, href: "quotation/costing" }), { key: "revision", label: "Revision", kind: "number", format: "int" }, text("item", "Item"), text("erpItem", "ERP item"),
      num("qty", "Qty"), text("unit", "Unit"), text("bomId", "BOM ID"), num("rmCost", "RM cost"), num("drumCost", "Drum cost"), num("freight", "Freight"),
      num("exWorks", "Ex-works"), num("priceExGst", "Price ex GST"), num("gst", "GST"), num("priceInclGst", "Price incl GST")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  "tq-quotation-review": def({
    name: "tq-quotation-review",
    title: "Quotation export and review",
    source: () => Prisma.sql`(
      SELECT c.id, r.docket_no AS "docket", r.revision AS "revision", r.status::text AS "runStatus", c.author, c.comment, ${ymd("c.created_at")} AS "date"
      FROM costing_review c JOIN costing_run r ON r.id = c.run_id) t`,
    columns: [hidden("id"), text("docket", "Docket", { copy: true }), { key: "revision", label: "Revision", kind: "number", format: "int" }, text("runStatus", "Run status"),
      text("author", "Author"), text("comment", "Comment"), dayCol("date", "Date")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
  }),
  "tq-bom-master": def({
    name: "tq-bom-master",
    title: "BOM master",
    source: () => Prisma.sql`(SELECT bom_id AS "bomId", erp_code AS "erpCode", rm_name AS "rawMaterial", consumption::float8 AS "consumption", unit FROM non_chain_bom) t`,
    columns: [text("bomId", "BOM ID"), text("erpCode", "ERP code"), text("rawMaterial", "Raw material"), num("consumption", "Consumption"), text("unit", "Unit")],
    defaultOrder: Prisma.sql`"bomId" ASC`,
    defaultSort: { key: "bomId", dir: "asc" },
    tiebreak: Prisma.sql`"rawMaterial" ASC`,
  }),
  "tq-dd-master": snap("tq-dd-master", "DD master", "DRUM_INDENT", "DRUM TYPE/STOCK", ["CODE", "DRUM NAME", "DRUM REQ", "STOCK", "FINAL DRUM REQ"]),
  "tq-drums-per-truck": snap("tq-drums-per-truck", "Drums per truck master", "CLAUDE_COSTINGS", "DRUMS PER TRUCK MASTER", ["TRUCK_TYPE", "DRUM_TYPE", "DRUM_SIZE",
    "MAX_DRUMS_PER_TRUCK", "TYPICAL_DRUMS_PER_TRUCK", "REQS_SEEN", "MAX_SEEN_IN_REQ", "FO_NOS", "DRUMS_IN_REQ", "TRUCKS_PLACED", "WT_PER_DRUM_KG", "LOAD_AT_MAX_T",
    "TRUCK_CAP_T", "RAW_MAX_INCL_OVERLOAD", "CHECK"]),
  "tq-item-master": snap("tq-item-master", "Item master", "ITEM_MASTER", "laser Item master", ["Item Code", "Item Name", "Proposed Item Name", "Item Level 1 Name",
    "Item Level 2 Name", "Item Level 3 Name", "Item Nature Name", "Main UM"]),
  "tq-spec-master": snap("tq-spec-master", "Specification master", "SPEC_MASTER", "Specification Master", ["ITEM SCHEDULE", "PROPOSE ERP ITEM NAME @ CODE", "Utility",
    "STATE", "Country", "Voltage Grade", "Conductor", "Insulation", "Armouring", "Inner Sheath", "Outer Sheath", "PROPOSE DRUM TYPE", "FIRST DOCKET NO", "Source", "Availibility"]),
  // shortcut: the certificate number does not open the PDF yet (laser-tender serves it from the office file server, app/api/type-test/file); add that route when the files move.
  // Validity as the rule gives it (user, 16-Dec-26): 5 years from issue, and the Covid extension as CEA's letter gives it (lib/tender/standard/type-test-validity.ts).
  "tq-type-test": rowsDef({
    name: "tq-type-test",
    title: "Type test",
    columns: [
      ...TYPE_TEST_COLS.slice(0, 8).map((h) => text(keyOf(h), h)),
      text("standing", "Validity today", { tones: STANDING_TONES, note: "covidNote" }), { key: "covidNote", label: "With Covid letter", kind: "text", hidden: true }, text("letter", "Covid letter", { link: true }),
      ...TYPE_TEST_COLS.slice(8).map((h) => text(keyOf(h), h)),
    ],
    defaultSort: null,
    rows: async () => {
      const [{ todayIst }, client] = await Promise.all([import("../tender/logistics-data.ts"), kgpDb()]);
      const list = await client.$queryRaw<{ data: Record<string, string> }[]>`SELECT data FROM sheet_snapshot WHERE sheet_key = 'TYPE_TEST_LEDGER' AND tab_name = 'TTR JIST' ORDER BY row_no`;
      const today = todayIst();
      return list.map(({ data }) => ({ ...Object.fromEntries(TYPE_TEST_COLS.map((h) => [keyOf(h), data[h] || null])), ...standingCells(validity(anyDay(data["Issued"]), anyDay(data["Expire"])), today) }));
    },
  }),
  "tq-approved-gtp": snap("tq-approved-gtp", "Pre-approved GTP", "PRE_APPROVED_GTP", "Pree approved GTP", ["ITEM CODE", "Item Name", "Utility", "STATE", "Country",
    "Project schem", "APPROVAL STATUS", "STATUS", "Attachment Type", "Contract Number", "GTP ATTACHMENT", "Timestamp"], { newestFirst: true, links: ["GTP ATTACHMENT"] }),
  "tq-mail-documents": snap("tq-mail-documents", "Mail documents", "MAIL_DOCUMENTS", "→ Asmita Mallick", ["Mail date", "Company", "Type", "Status", "File name", "Client",
    "Mail subject", "Docket no.", "PO no.", "App", "Drive link", "Mail link"], { links: ["Drive link", "Mail link"] }),
  // Touhid's link: the newest row for the same docket in the costing upload form (COST_UPLOAD); without one, the text from Claude's sheet.
  "tq-costing-sheets": def({
    name: "tq-costing-sheets",
    title: "Attachment of costing sheet",
    source: () => Prisma.sql`(
      SELECT c.row_no AS "rowNo", c.data->>'ENQ Docket No' AS "docket", c.data->>'Party' AS "party", c.data->>'Utility' AS "utility",
             c.data->>'Quotation No' AS "quotationNo", c.data->>'Items costed' AS "itemsCosted",
             CASE WHEN coalesce(c.data->>'Drive file id', '') <> '' THEN 'https://drive.google.com/file/d/' || (c.data->>'Drive file id') || '/view' END AS "claudeSheet",
             coalesce(u.link, c.data->>'Touhid costing sheet (link)') AS "touhidSheet", c.data->>'Touhid approval' AS "touhidApproval",
             c.data->>'Touhid remarks / review status' AS "reviewStatus"
      FROM sheet_snapshot c
      LEFT JOIN (SELECT DISTINCT ON (upper(btrim(data->>'ENQ Docket No'))) upper(btrim(data->>'ENQ Docket No')) AS docket, btrim(data->>'Upload Costing Sheet') AS link
          FROM sheet_snapshot WHERE sheet_key = 'COST_UPLOAD' AND tab_name = 'Cost' AND btrim(coalesce(data->>'ENQ Docket No', '')) <> ''
            AND btrim(coalesce(data->>'Upload Costing Sheet', '')) <> ''
          ORDER BY 1, row_no DESC) u ON u.docket = upper(btrim(c.data->>'ENQ Docket No'))
      WHERE c.sheet_key = 'CLAUDE_COSTINGS' AND c.tab_name = 'CLAUDE COSTING SHEETS' AND coalesce(c.data->>'ENQ Docket No', '') <> '') t`,
    columns: [hidden("rowNo"), text("docket", "Docket", { copy: true }), text("party", "Party", { copy: true }), text("utility", "Utility"), text("quotationNo", "Quotation no.", { copy: true }),
      text("itemsCosted", "Items costed"), text("claudeSheet", "Claude costing sheet", { link: true }),
      text("touhidSheet", "Touhid costing sheet", { link: true }), text("touhidApproval", "Touhid approval"), text("reviewStatus", "Review status")],
    defaultOrder: Prisma.sql`"rowNo" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"rowNo" DESC`,
  }),
  // Quantities and dates only, never rates or amounts. Rows without a proper FY are left out (as in laser-tender).
  "tq-supply-history": def({
    name: "tq-supply-history",
    title: "Supply history",
    source: () => Prisma.sql`(
      SELECT id, fy, "saleBillNumber" AS "saleBillNo", to_char(d, 'YYYY-MM-DD') AS "saleBillDate", "partyName" AS "party", utility,
             "docketNo" AS "docket", "itemCode" AS "itemCode", "itemSchedule" AS "itemSchedule", "itemName" AS "itemName", "invoiceQty" AS "invoiceQty",
             "lrNo" AS "lrNo", "truckNo" AS "truckNo", "partyRefNo" AS "partyRefNo", "partyRefDate" AS "partyRefDate", "contractVrNo" AS "contractNo",
             "quotationNo" AS "quotationNo"
      FROM (SELECT *, CASE WHEN "saleBillDate" ~ '^[0-9]{1,2}-[A-Za-z]{3}-[0-9]{2}$' THEN to_date("saleBillDate", 'DD-Mon-YY')
              WHEN "saleBillDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$' THEN ("saleBillDate"::timestamptz AT TIME ZONE 'Asia/Kolkata')::date END AS d
            FROM "SupplyHistory" WHERE fy ~ '^[0-9]{2}-[0-9]{2}$') s) t`,
    columns: [{ key: "id", label: "id", kind: "text", hidden: true }, text("fy", "FY"), text("saleBillNo", "Sale bill no."), dayCol("saleBillDate", "Sale bill date"),
      text("party", "Party", { copy: true }), text("utility", "Utility"), text("docket", "Docket", { copy: true }), text("itemCode", "Item code"), text("itemSchedule", "Item schedule"),
      text("itemName", "Item name"), num("invoiceQty", "Invoice qty"), text("lrNo", "LR no."), text("truckNo", "Truck no."), text("partyRefNo", "Party ref no."),
      text("partyRefDate", "Party ref date"), text("contractNo", "Contract no."), text("quotationNo", "Quotation no.", { copy: true })],
    defaultOrder: Prisma.sql`"saleBillDate" DESC NULLS LAST`,
    defaultSort: { key: "saleBillDate", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
  }),
  "tq-performance": def({
    name: "tq-performance",
    title: "Performance history",
    source: () => Prisma.sql`(
      SELECT p.serial, p."certificateName" AS "certificate", CASE WHEN p."certificateUrl" ~ '^https?://' THEN p."certificateUrl" END AS "certificateUrl",
             p."partyName" AS "party", p."utilityOrClient" AS "utilityOrClient", p."utilityNames" AS "utilityNames", p."itemSchedule" AS "itemSchedule",
             p."useNotUse" AS "useNotUse",
             to_char(p."issueDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "issueDate",
             to_char(p."signingDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "signingDate",
             p."partyReferenceNo" AS "partyReferenceNo", o.serial AS "duplicateOf",
             (SELECT nullif(count(DISTINCT s."saleBillNumber"), 0) FROM "_CertSupplyHistory" l JOIN "SupplyHistory" s ON s.id = l."B" WHERE l."A" = p.id)::int AS "saleBills"
      FROM performance_certificates p LEFT JOIN performance_certificates o ON o.id = p."duplicateOfId") t`,
    columns: [{ key: "serial", label: "Serial", kind: "number", format: "int" }, text("certificate", "Certificate"), text("certificateUrl", "Certificate file", { link: true }),
      text("party", "Party", { copy: true }), text("utilityOrClient", "Utility / client"), text("utilityNames", "Utility names"), text("itemSchedule", "Item schedule"),
      text("useNotUse", "Use / not use"), dayCol("issueDate", "Issue date"), dayCol("signingDate", "Signing date"),
      text("partyReferenceNo", "Party reference no."), { key: "duplicateOf", label: "Duplicate of", kind: "number", format: "int" },
      { key: "saleBills", label: "Sale bills", kind: "number", format: "int" }],
    defaultOrder: Prisma.sql`"serial" ASC`,
    defaultSort: { key: "serial", dir: "asc" },
    tiebreak: Prisma.sql`"serial" ASC`,
  }),
  // ── Contract side (laser-tender Sales contract, PV, Reports → ERP lists) ──
  "tq-sales-contract": def({
    name: "tq-sales-contract",
    title: "Sales contract",
    source: () => Prisma.sql`(
      SELECT id, "contractNumber", "quotationNumber", ${textDay("contractDate")} AS "contractDate", "customerName", "partyOrderNo",
             ${textDay("partyOrderDate")} AS "partyOrderDate", "itemCode", "itemName", "priceBasis", ${textDay("deliveryDate")} AS "deliveryDate", "contractQty",
             "netContractQty", rate, "mfgClrnQty", "balanceContractQty", "pendingOfferAgainstMC", "pendingDIAgainstInspection", "pendingDIAgainstContract",
             "balanceDispatchQty", "cancelledQty", "invoiceQty",
             -- laser-tender app/sales-contract/page.tsx:83-93 shouldShortClose: balance < 0.5 and < 2% of the contract qty
             CASE WHEN ${textNum("balanceDispatchQty")} < 0.5 AND ${textNum("balanceDispatchQty")} < 0.02 * ${textNum("contractQty")} THEN 'TO BE SHORT CLOSED'
               ELSE "percentBalContractQty" END AS "percentBalContractQty",
             "closedFlag", "itemScheduleName", "ourStaffName", "accountClass",
             round((${textNum("basicValue")} / 1e7)::numeric, 4)::float8 AS "basicValue", "createdAt"
      FROM "SalesContract") t`,
    columns: [
      { key: "id", label: "id", kind: "text", hidden: true }, { key: "createdAt", label: "Added", kind: "time", hidden: true },
      text("contractNumber", "Contract No"), text("quotationNumber", "Quotation Number / Date", { copy: true, note: "quotationDateShort", rangeOf: "quotationDate" }), dayCol("contractDate", "Contract Date"),
      text("customerName", "Customer Name", { copy: true }), text("partyOrderNo", "Party Order No"), dayCol("partyOrderDate", "Party Order Date"),
      text("itemCode", "Item Code"), text("itemName", "Item Name"), text("priceBasis", "Price Basis"), dayCol("deliveryDate", "Delivery Date"),
      text("contractQty", "Contract Qty"), text("netContractQty", "Net Contract Qty"), text("rate", "Rate"),
      text("mfgClrnQty", "Mfg Clrn Qty"), text("balanceContractQty", "Balance Contract Qty"),
      text("pendingOfferAgainstMC", "Pending Offer MC"), text("pendingDIAgainstInspection", "Pending DI Insp"),
      text("pendingDIAgainstContract", "Pending DI Cont"), text("balanceDispatchQty", "Balance Dispatch Qty"),
      text("cancelledQty", "Cancelled Qty"), text("invoiceQty", "Invoice Qty"), text("percentBalContractQty", "% Bal Contract Qty"),
      text("closedFlag", "Closed Flag"), text("itemScheduleName", "Item Schedule Name"), text("ourStaffName", "Our Staff Name"),
      text("accountClass", "Account Class"), num("basicValue", "Basic Value (Cr.)"),
    ],
    defaultOrder: Prisma.sql`"createdAt" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    // laser-tender app/sales-contract/page.tsx:366-371: over the rows that match
    stats: [
      { label: "Total Records", sql: Prisma.sql`count(*)` },
      { label: "With Rate", sql: Prisma.sql`count(*) FILTER (WHERE rate IS NOT NULL AND rate <> '')` },
      { label: "With Balance Qty", sql: Prisma.sql`count(*) FILTER (WHERE "balanceContractQty" IS NOT NULL AND "balanceContractQty" <> '')` },
    ],
  }),
  // PV PROV open contracts: our PV per unit next to the sheet's own PV VALUE (laser-tender lib/pvSheet.ts, Circulars tabs).
  "tq-pv": rowsDef({
    name: "tq-pv",
    title: "PV per unit: sheet vs computed",
    columns: [
      text("contract", "Contract"), text("item", "Item"), text("lot", "Lot"), dayCol("baseDate", "Base date"), dayCol("applicableDate", "Applicable date"),
      text("sheetPv", "Sheet PV"), num("pv", "Computed PV"), num("diff", "Difference"), num("pctPv", "% PV"),
      text("status", "Status", { tones: { MATCH: "good", DIFFER: "critical", COMPUTED: "accent", "NOT COMPUTED": "neutral" } }),
      text("recommendation", "Recommendation"), text("warnings", "Warnings"),
    ],
    defaultSort: null,
    rows: async () => {
      const [{ mapPvRows }, { todayIst }, db] = await Promise.all([import("../tender/pv-sheet.ts"), import("../tender/logistics-data.ts"), kgpDb()]);
      const tabs = ["PV PROV open contracts", "PV ITEM FACTORS", "PV INDEX MONTHLY"];
      const raw = await db.$queryRaw<{ tab_name: string; data: Record<string, string> }[]>`
        SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = ANY(${tabs}) ORDER BY row_no`;
      const [contracts, factors, index] = tabs.map((t) => raw.filter((r) => r.tab_name === t).map((r) => r.data));
      if (!contracts.length || !factors.length || !index.length) return [];
      return mapPvRows(contracts, factors, index, todayIst()).map((r) => ({
        contract: r.contract, item: `${r.itemCode} · ${r.itemName}`, lot: r.lot || null, baseDate: r.baseDate, applicableDate: r.applicableDate,
        sheetPv: r.sheetPv == null ? r.sheetPvText || null : r.sheetPv.toLocaleString("en-IN"), pv: r.pvCapped, diff: r.diff,
        pctPv: r.pctPv == null ? null : Math.round(r.pctPv * 10000) / 100, status: r.status,
        recommendation: [r.advice, r.sheetAdvice && `sheet: ${r.sheetAdvice}`].filter(Boolean).join(" | ") || null,
        warnings: [r.note, ...r.warnings, r.ceilingApplied ? `ceiling applied (uncapped ${r.pv?.toLocaleString("en-IN")})` : ""].filter(Boolean).join(" | ") || null,
      }));
    },
  }),
  "tq-erp-tenders": dump("tq-erp-tenders", "ERP tenders", "TENDER DUMP", "VRDATE",
    ["VRNO", "VRDATE", "UTILITY NAME", "CUSTOMER NAME", "TENDER DESC", "TENDER REFNO", "TENDER TYPE NAME", "DUE DATE", "BID SUBMITTED DATE", "MIN QTN AMT (LAKHS)", "MAX QTN AMT (LAKHS)"]),
  "tq-erp-quotations": dump("tq-erp-quotations", "ERP quotation lines", "QTN DUMP", "QUOTATION_DATE",
    ["QUOTATION_NO", "QUOTATION_DATE", "SLNO", "TENDER_VRNO", "ENQUIRY_NO", "CLIENT", "ITEM_CODE", "ITEM_NAME", "UM", "QUOTATION_QTY", "RATE", "QUOTATION_VALUE", "CONTRACT_NO", "CONTRACT_QTY"]),
  "tq-erp-contracts": dump("tq-erp-contracts", "ERP contract lines", "CONT DUMP", "CONTRACT_DATE",
    ["CONTRACT_NO", "CONTRACT_DATE", "CUSTOMER_CODE", "PARTY_ORDER_NO", "ITEM_CODE", "ITEM_NAME", "UM", "RATE", "CONTRACT_QTY", "INVOICE_QTY", "BALANCE", "CONT_VALUE", "QUOTATION_NO", "FREIGHT_BASIS", "TENDER_VRNO"]),

  // ── Logistics (laser-tender /logistics, Puja's guides 00, 01, 13): computed from the ERP copy and the truck sheet ──
  "tq-log-ready": logistics("tq-log-ready", "DIs not yet invoiced", "ready", [
    text("gap", "Gap", { tones: { "NO REQUISITION": "critical", "NO FO YET": "warning", "CHECK TERMS": "warning" } }), text("diNo", "DI no"), dayCol("diDate", "DI date"),
    { key: "daysSinceDi", label: "Days since DI", kind: "number", format: "int" }, text("party", "Party", { copy: true }), text("item", "Item"), text("contract", "Contract"),
    text("freightBasis", "Freight basis"), text("who", "Who books truck", { tones: BOOK_TONES }), text("source", "Decided from"),
    text("reqNo", "Requisition"), text("requisitionBy", "Requisition by"), text("fo", "FO"), dayCol("truckNeeded", "Truck needed"), dayCol("bookBy", "Book by"),
    num("diQty", "DI qty"), num("balance", "Balance to invoice"), text("um", "UM"),
  ]),
  "tq-log-planning": logistics("tq-log-planning", "Requisitions to plan: pending, no FO, needed by tomorrow", "planning", [
    text("company", "Company"), text("reqNo", "REQ NO"), text("reqDateText", "Requirement date"), text("urgency", "Urgency"),
    text("loading", "Loading"), text("loadingAddress", "Loading full address and contact", { wrap: true, copy: true }),
    text("unloading", "Unloading"), text("unloadingAddress", "Unloading full address and contact", { wrap: true, copy: true }),
    text("trucks", "Trucks"), text("truckType", "Truck type"), text("dalaLengthFt", "Dala length (ft)"),
    text("weightMt", "Approx weight (MT)"), text("items", "Items"), text("drums", "No. of drums"), text("drumType", "Drum type"),
    text("drumSize", "Drum size"), text("weightPerDrumKg", "Weight per drum (kg)"), text("diNos", "ERP DI no"),
    text("party", "Party", { copy: true }), text("requisitionBy", "Requisition by"),
  ]),
  "tq-log-preplan": logistics("tq-log-preplan", "Inspected, DI not yet made (tentative)", "preplan", [
    text("party", "Party", { copy: true }), text("item", "Item"), text("mc", "MC"), text("contract", "Contract"), dayCol("inspectionDate", "Inspection date"), num("balDiQty", "Balance DI qty"),
    text("um", "UM"), text("lastDi", "Last DI"), text("diStatus", "DI status"), text("freightBasis", "Freight basis"),
    text("who", "Who books truck", { tones: BOOK_TONES }), text("source", "Decided from"),
  ]),
  "tq-log-deadlines": logistics("tq-log-deadlines", "Open FOR contracts due from today: book the truck by", "deadlines", [
    text("contract", "Contract"), text("party", "Party", { copy: true }), text("item", "Item"), num("balance", "Balance qty"), text("um", "UM"), dayCol("due", "Next due date"),
    dayCol("truckNeeded", "Truck needed"), dayCol("bookBy", "Book truck by"), { key: "daysLeft", label: "Days left", kind: "number", format: "int" },
    text("flag", "Flag", { tones: { OVERDUE: "critical", "BOOK NOW": "warning" } }),
  ]),
  "tq-log-overdue": logistics("tq-log-overdue", "Schedule overdue – verify (not treated as backlog until the Laser team checks them)", "overdue", [
    text("party", "Customer", { copy: true }), text("contract", "Contract"), text("item", "Item"), num("balance", "Balance qty"), text("um", "UM"), dayCol("due", "Scheduled date"),
    { key: "daysPast", label: "Days past schedule", kind: "number", format: "int" }, text("bucket", "Age"), text("lastInvoice", "Last invoice"),
    text("lastDi", "Last DI"),
  ]),
  "tq-log-gaps": logistics("tq-log-gaps", "Gap list as saved each day, last 7 days", "gaps", [
    dayCol("day", "Day"), text("gap", "Gap"), text("diNo", "DI no"), dayCol("diDate", "DI date"), text("party", "Party", { copy: true }), text("contract", "Contract"),
    text("who", "Who books truck"), text("reqNo", "Requisition"), text("requisitionBy", "Requisition by"), text("fo", "FO"), dayCol("bookBy", "Book by"),
  ]),

  // ── Asset (laser-tender Asset → Car maintenance): Full Car List from table car, the other tabs from the sheet copy ──
  "tq-cars": def({
    name: "tq-cars",
    title: "Full Car List",
    roles: ASSET_ROLES,
    source: () => Prisma.sql`(
      SELECT row_no AS "rowNo", car_number AS "carNumber", make_model AS "makeModel", used_by AS "usedBy", location, state_location AS "state",
             vehicle_status AS "vehicleStatus", insurance_expiry AS "insuranceExpiry", road_tax_upto AS "roadTaxUpto", puc, all_docs_available AS "allDocs",
             remarks, owner, insurer, policy_no AS "policyNo", reg_date AS "regDate", mfg_date AS "mfgDate", purchase_date AS "purchaseDate", vendor,
             engine_no AS "engineNo", chassis_no AS "chassisNo"
      FROM car) t`,
    columns: [
      hidden("rowNo"), text("carNumber", "Car number"), text("makeModel", "Make & model"), text("usedBy", "Used by"), text("location", "Location"), text("state", "State"),
      text("vehicleStatus", "Vehicle status"), text("insuranceExpiry", "Insurance expiry (own damage)"),
      text("roadTaxUpto", "Road tax paid upto"), text("puc", "PUC"), text("allDocs", "All docs available"),
      text("remarks", "Remarks"), text("owner", "Owner"), text("insurer", "Insurer"), text("policyNo", "Policy no"), text("regDate", "Reg. date"),
      text("mfgDate", "Mfg date"), text("purchaseDate", "Date of purchase"), text("vendor", "Vendor"), text("engineNo", "Engine no"),
      text("chassisNo", "Chassis no"),
    ],
    defaultOrder: Prisma.sql`"rowNo" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"rowNo" ASC`,
  }),
  ...(Object.fromEntries(CAR_TABS.map((t) => [t.name, carTab(t)])) as Record<(typeof CAR_TABS)[number]["name"], RowsTableDef>),

  // laser-tender app/reports/page.tsx ?tab=status (:17-35): every desk page with its summary; the admin edits it (/admin/page-status).
  "tq-page-status": rowsDef({
    name: "tq-page-status",
    title: "Page status",
    roles: rolesWith("edit.users"),
    columns: [text("page", "Page"), text("desk", "Desk"), text("group", "Group"), text("path", "Path"), text("summary", "Summary"),
      text("editedBy", "Edited by"), dayCol("editedAt", "Edited on"), text("draft", "Draft summary")],
    defaultSort: null,
    rows: async () => {
      const { TENDER_PAGES } = await import("../tender/pages.ts");
      const { summaryKey } = await import("../tender/page-summary.ts");
      const saved = new Map((await (await kgpDb()).pageSummary.findMany()).map((r) => [r.href, r]));
      return TENDER_PAGES.map((p) => {
        const path = summaryKey(p);
        const s = saved.get(path);
        return { page: p.label, desk: p.stage, group: p.group, path, summary: s?.text ?? p.summary, editedBy: s?.edited_by ?? null,
          editedAt: s ? new Date(s.edited_at.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : null, draft: p.summary };
      });
    },
  }),
} satisfies Record<string, SqlTableDef | RowsTableDef>;
