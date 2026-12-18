// The Distribution Projects extract and how it is read (guide sections 1.3 and 7, MD mail 14-Dec-26). ERP is master:
// an import writes only the source columns below, so the website's own fields (bill owner, follow-up stage, next date,
// project HOD, payment hold) and the follow-up log are never touched, and a bill missing from a later extract is kept.
// Pure: the database side is lib/dist/store.ts, the loader scripts/dist-import.ts.
//
// THE EXTRACT (one JSON file; which ERP / Power BI tables feed it is open point 1 of the Project Context):
//   { "source": "erp" | "powerbi" | ...,        where it was taken from, kept in dist_sync_run
//     "partial": false,                           true = some rows only: nothing is removed
//     "tables": { "dist_project": [ {..}, .. ], "dist_bill": [ .. ], ... } }
//   A table that is not in the file is left as it is. Fields are the guide's names (section 3), e.g. dist_bill:
//   { "billNo", "projectId", "billDate": "2026-10-30", "partyBillNo", "type", "amount", "allocated", "balance" }.
//   Money in rupees, dates yyyy-mm-dd, yes/no as true/false (Y/N and 1/0 are read too). "id" is the source's own key
//   of the row (voucher or line no.), the same in every extract. dist_bill must hold every bill, paid ones too
//   (balance to bill = LOA − total billed). A row that cannot be read is left out and listed in dist_sync_run.note.

type Kind = "text" | "num" | "money" | "day" | "bool";
export type Col = { field: string; col: string; kind: Kind; required?: true; oneOf?: readonly string[] };
export type Spec = { table: string; key: string; cols: Col[]; /** Rows the source no longer gives are removed (never for tables that carry website fields). */ prune: boolean };

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const c = (field: string, kind: Kind = "text", o: Partial<Col> = {}): Col => ({ field, col: snake(field), kind, ...o });
const req = (field: string, kind: Kind = "text", oneOf?: readonly string[]): Col => ({ ...c(field, kind), required: true, ...(oneOf && { oneOf }) });
const spec = (table: string, prune: boolean, cols: Col[]): Spec => ({ table, key: cols[0].col, cols, prune });

export const BILL_TYPES = ["Supply", "Erection", "RA", "PV", "Final"] as const;
export const NOTE_KINDS = ["CN", "DN", "PV-CN", "PV-DN"] as const;
export const JV_KINDS = ["P JV", "NP JV"] as const;
export const RETENTION_KINDS = ["Interim", "Final", "Erection-Final"] as const;

/** The source tables in the order they are stored (projects before their bills). The first column is the key. */
export const SPECS: readonly Spec[] = [
  spec("dist_project", false, [req("id"), req("name"), c("state"), c("category"), c("client"), c("loaValue", "money"), c("status")]),
  spec("dist_contractor", false, [req("id"), req("name"), req("withMaterial", "bool")]),
  spec("dist_location", false, [req("id"), req("projectId"), req("locCode"), c("village"), req("surveyDone", "bool"), req("jmrDone", "bool"), req("physicallyClosed", "bool"), c("supervisor")]),
  spec("dist_boq_item", true, [req("id"), req("projectId"), req("itemCode"), c("item"), req("boqQty", "num"), c("unit"), c("saleRate", "money")]),
  spec("dist_po_line", true, [req("id"), req("projectId"), req("itemCode"), req("orderedQty", "num"), c("poNo"), c("poDate", "day")]),
  spec("dist_issue", true, [req("id"), req("projectId"), req("itemCode"), req("issuedQty", "num"), c("issueValue", "money"), c("date", "day")]),
  spec("dist_consumption", true, [req("id"), req("projectId"), c("contractorId"), req("itemCode"), req("consumedQty", "num"), c("date", "day")]),
  spec("dist_bill", false, [req("billNo"), req("projectId"), req("billDate", "day"), c("partyBillNo"), req("type", "text", BILL_TYPES), req("amount", "money"), req("allocated", "money"), req("balance", "money")]),
  spec("dist_receipt", true, [req("id"), c("projectId"), c("client"), req("date", "day"), req("amount", "money"), c("refNo")]),
  spec("dist_allocation", true, [req("id"), req("receiptId"), req("billNo"), req("amount", "money")]),
  spec("dist_note", true, [req("id"), req("billNo"), req("kind", "text", NOTE_KINDS), req("amount", "money"), c("date", "day")]),
  spec("dist_jv", true, [req("id"), req("projectId"), req("kind", "text", JV_KINDS), req("amount", "money"), c("date", "day")]),
  spec("dist_retention", true, [req("id"), req("billNo"), req("kind", "text", RETENTION_KINDS), req("amount", "money"), c("claimableFrom", "day"), c("claimedOn", "day"), c("releasedOn", "day")]),
  spec("dist_contractor_bill", true, [req("id"), req("contractorId"), req("projectId"), c("billNo"), c("date", "day"), c("itemCode"), c("qty", "num"), req("amount", "money")]),
  spec("dist_contractor_payment", false, [req("id"), req("contractorId"), req("projectId"), c("date", "day"), req("amount", "money")]),
  spec("dist_fund_allocation", true, [req("id"), req("adviceNo"), req("projectId"), req("amount", "money"), req("status", "text", ["running", "closed"])]),
];
export const SOURCE_TABLES = SPECS.map((s) => s.table);

export type Extract = { source: string; partial?: boolean; tables: Record<string, unknown> };
export type Value = string | number | boolean | null;

const YES = new Set(["true", "1", "y", "yes"]);
const NO = new Set(["false", "0", "n", "no"]);

/** One cell as the column needs it; `undefined` = not readable. Blank is null. */
function read(col: Col, v: unknown): Value | undefined {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  if (col.kind === "text") return typeof v === "string" || typeof v === "number" ? String(v).trim() : undefined;
  if (col.kind === "bool") {
    const s = String(v).trim().toLowerCase();
    return YES.has(s) ? true : NO.has(s) ? false : undefined;
  }
  if (col.kind === "day") {
    const m = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})(T|$)/.exec(v.trim()) : null;
    return m && !Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`)) ? m[1] : undefined;
  }
  // A number as a number: "1,23,456" typed text is not guessed at.
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** A table's rows as column → value, with the rows left out and why (a key seen twice keeps the first). */
export function normalise(s: Spec, rows: unknown): { rows: Record<string, Value>[]; skipped: string[] } {
  if (!Array.isArray(rows)) throw new Error(`${s.table}: not a list of rows`); // never read as "no rows", which would empty the table
  const out: Record<string, Value>[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const row: Record<string, Value> = {};
    const key = String(r[s.cols[0].field] ?? "").trim() || `row ${i + 1}`;
    for (const col of s.cols) {
      const v = read(col, r[col.field]);
      if (v === undefined) return void skipped.push(`${key}: ${col.field} "${String(r[col.field]).slice(0, 40)}" not readable`);
      if (v === null && col.required) return void skipped.push(`${key}: ${col.field} missing`);
      if (v !== null && col.oneOf && !col.oneOf.includes(String(v))) return void skipped.push(`${key}: ${col.field} "${String(v)}" is not one of ${col.oneOf.join(", ")}`);
      row[col.col] = v;
    }
    if (seen.has(key)) return void skipped.push(`${key}: twice in the extract – first kept`);
    seen.add(key);
    out.push(row);
  });
  return { rows: out, skipped };
}
