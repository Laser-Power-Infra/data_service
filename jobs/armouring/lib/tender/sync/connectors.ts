// The tender sources on the Connectors page (Kharagpur's database holds the tender tables): each with its last good sync (sync_log, sync_state).
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { SMARTSHEETS } from "./smartsheet.ts";
import { GOOGLE_SHEETS } from "./gsheets.ts";
import { ERP_TABLES, erpJob } from "./logistics.ts";
import { SUPPLY_JOB } from "./supply-history.ts";

/** Rows for the connectors table (code, name, href, use, at). A Google sheet counts as synced at its newest good tab. */
export async function tenderConnectorRows(db: Pick<PrismaClient, "$queryRaw">) {
  // sync_state too: the mail feed records its runs only there
  const last = await db.$queryRaw<{ job: string; at: Date }[]>`
    SELECT job, max(finished_at) AS at FROM sync_log WHERE ok GROUP BY job
    UNION ALL SELECT job, last_success_at FROM sync_state WHERE last_success_at IS NOT NULL`;
  const at = (match: (job: string) => boolean) =>
    last.filter((r) => match(r.job)).reduce<Date | null>((m, r) => (!m || r.at > m ? r.at : m), null)?.toISOString() ?? null;
  const sfg = process.env.SFG_DATA_API_URL ?? "#";
  return [
    ...SMARTSHEETS.map((s) => ({ code: "Smartsheet", name: s.name, href: "https://app.smartsheet.com/", use: s.kind === "sales_enquiry" ? "Tender enquiries (enquiry, SmartsheetTender)" : `Enquiry items, ${s.itemList}`, at: at((j) => j === `smartsheet:${s.key}`) })),
    ...GOOGLE_SHEETS.filter((s) => !s.oneTime).map((s) => ({
      code: `Tender sheet ${s.key}`,
      name: s.tabs.map((t) => t.name).join(", "),
      href: `https://docs.google.com/spreadsheets/d/${s.spreadsheetId}/edit`,
      use: "Tender: rates, BOM, drums, freight, PV, ERP dumps, trucks, cars (sheet_snapshot)",
      at: at((j) => j.startsWith(`gsheets:${s.key}:`)),
    })),
    ...ERP_TABLES.map((t) => ({ code: "SFG logistics", name: t, href: sfg, use: "Tender logistics pages (erp_snapshot)", at: at((j) => j === erpJob(t)) })),
    { code: "Tender executive DB", name: "Supply history and performance certificates", href: "#", use: "Supply history (LAN database)", at: at((j) => j === SUPPLY_JOB) },
    { code: "Enquiry mail feed", name: "Email Dashboard feed", href: process.env.EMAIL_DASHBOARD_URL || "#", use: "Enquiry mails linked or made PENDING enquiries", at: at((j) => j === "mail:enquiries") },
  ];
}
