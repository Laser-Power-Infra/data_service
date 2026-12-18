// Tender Status Sheet ("Form Responses 2", Puja's Google Form since 2023) → tenders: the column map of
// docs/marketing/03-Developer-Guide.md §8. Pure mapping plus the store; reading the sheet itself is not wired.
// shortcut: no spreadsheet id is in the MD's pack (14-Dec-26) and the guide's source list has no value for this sheet;
// once both are given, read the tab with lib/tender/sync/gsheets.ts and pass its rows to importStatusSheet.
import type { Db } from "../tender/sql.ts";
import type { Values } from "./registers.ts";
import type { Stage } from "./stages.ts";
import { sheetDay } from "./sheet-day.ts";
import { syncTenders, type SyncResult } from "./write.ts";

export { sheetDay };

const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[,\s₹]|Rs\.?|\/-/gi, ""));
  return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};
const text = (v: unknown) => String(v ?? "").trim() || null;

/**
 * One form response as a tender. `participated`: YES → Submitted; NO → No bid; blank → New (the guide says "else
 * Dropped/No bid" without choosing one: MD to confirm). The response's timestamp is its id in the source.
 */
export function statusSheetTender(row: Record<string, unknown>, source: string): { values: Values; stage: Stage } | null {
  const stamp = text(row["Timestamp"]);
  if (!stamp) return null;
  const yes = /^y(es)?$/i.test(String(row["tender participated"] ?? "").trim());
  const no = /^no?$/i.test(String(row["tender participated"] ?? "").trim());
  return {
    stage: yes ? "Submitted" : no ? "No bid" : "New",
    values: {
      source,
      source_id: `status-sheet:${stamp}`,
      company: text(row["Tender For"]),
      tender_type: text(row["Type of Tender"]),
      nit_no: text(row["Tender No / NIT No with Date"]),
      work_description: text(row["Name of Work / Item Description"]),
      quantity: num(row["Total Quantity in Meter"]),
      unit: num(row["Total Quantity in Meter"]) === null ? null : "m",
      client_name: text(row["Name of the Client"]),
      last_submission_date: sheetDay(row["Last Date of Submission"]),
      opening_date: sheetDay(row["Tender Opening Date"]),
      tender_fee: num(row["Cost of Tender / Tender Fee"]),
      emd_amount: num(row["EMD Amount"]),
      estimated_cost: num(row["Estimated Cost"]),
      bid_validity_days: num(row["Bid Validity (in Days)"]) === null ? null : Math.round(num(row["Bid Validity (in Days)"])!),
      contract_period_days: num(row["Contract Period in Days"]) === null ? null : Math.round(num(row["Contract Period in Days"])!),
      document_link: text(row["Website Link"]),
      costing_attached: /^y(es)?$/i.test(String(row["COSTING ATTACHED"] ?? "").trim()),
    },
  };
}

/** Stores the sheet's rows (no duplicate on a second import). Only a tender first seen here takes the sheet's stage. */
export async function importStatusSheet(db: Db, rows: Record<string, unknown>[], source: string, today: string): Promise<SyncResult> {
  const mapped = rows.flatMap((r) => statusSheetTender(r, source) ?? []);
  const before = new Set((await db.query("SELECT source_id FROM mkt_tender WHERE source = $1", [source])).rows.map((r) => r.source_id as string));
  const out = await syncTenders(db, mapped.map((m) => m.values), today, "Tender Status Sheet import");
  for (const m of mapped) if (!before.has(m.values.source_id as string) && m.stage !== "New") await db.query("UPDATE mkt_tender SET stage = $3 WHERE source = $1 AND source_id = $2", [source, m.values.source_id, m.stage]);
  return out;
}
