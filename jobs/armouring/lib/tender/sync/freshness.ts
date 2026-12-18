// "last synced …" of a tender desk page (laser-tender lib/reports.ts:232 lastSync, lib/logisticsData.ts:47 lastLogisticsSync).
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { lastLogisticsSync } from "./logistics.ts";

// laser-tender lib/reports.ts REPORTS[key].from, keyed by our table name (tq-<its key>). Pages made in the app have none.
const FROM: Record<string, string> = {
  "tq-items": "smartsheet", "tq-no-erp-code": "smartsheet", "tq-quotations": "smartsheet", "tq-rates": "CIRCULARS",
  "tq-approved-gtp": "PRE_APPROVED_GTP", "tq-mail-documents": "MAIL_DOCUMENTS", "tq-erp-tenders": "TENDER_DUMP", "tq-erp-quotations": "TENDER_DUMP",
  "tq-erp-contracts": "TENDER_DUMP", "tq-auto-quotation": "CLAUDE_COSTINGS", "tq-bom-master": "MASTER_BOM_ACTUAL", "tq-dd-master": "DRUM_INDENT",
  "tq-drums-per-truck": "CLAUDE_COSTINGS", "tq-item-master": "ITEM_MASTER", "tq-spec-master": "SPEC_MASTER", "tq-type-test": "TYPE_TEST_LEDGER",
  "tq-costing-sheets": "CLAUDE_COSTINGS", "tq-supply-history": "SUPPLY_HISTORY", "tq-performance": "SUPPLY_HISTORY",
};
// laser-tender lib/reports.ts:229 – read from their "Copy - auto sync" copies: only as fresh as the copy.
const COPIES = new Set(["TENDER_DUMP", "PRE_APPROVED_GTP"]);

const ist = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** When the data of a page was last synced ("12 Dec 2026, 6:05 am", shown as "Updated …") for a page whose table comes from a synced source; "" when none or never synced. */
export async function deskFreshness(db: Pick<PrismaClient, "$queryRaw">, table: string): Promise<string> {
  if (table.startsWith("tq-log-")) {
    const at = await lastLogisticsSync(db);
    return at ? ist(at) : "";
  }
  const from = FROM[table];
  if (!from) return "";
  const [r] =
    from === "smartsheet"
      ? await db.$queryRaw<{ at: Date | null }[]>`SELECT max(last_success_at) AS at FROM sync_state WHERE job LIKE 'smartsheet:%'`
      : await db.$queryRaw<{ at: Date | null }[]>`SELECT max(finished_at) AS at FROM sync_log WHERE ok AND job LIKE ${`%:${from}:%`}`;
  return r?.at ? `${ist(new Date(r.at))}${COPIES.has(from) ? " from the “Copy - auto sync” sheet" : ""}` : "";
}
