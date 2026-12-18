// npm run sync:tender [-- <step>] [-- --dry]: the tender daily job (lib/tender/sync/daily.ts) from an office machine. The SFG Data API,
// the tender executive database and the costing share are LAN-only, so the deployed app cannot run those steps; run this on the LAN.
//   node scripts/tender-sync.ts                 whole daily job (Smartsheet, allocation, Google Sheets, supply history, logistics, recost)
//   node scripts/tender-sync.ts logistics       one step: smartsheet | gsheets | supply | logistics
//   node scripts/tender-sync.ts gsheets --dry   read the source, print what would change, write nothing
//   node scripts/tender-sync.ts costing         the costing sheet refresh (lib/tender/sync/costing.ts): its own job, not a step of the daily one
//   node scripts/tender-sync.ts laser           what laser-tender's own database holds and we lack (lib/tender/sync/laser-db.ts; TENDER_DATABASE_URL, LAN)
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { runTenderDaily, type Step } from "../lib/tender/sync/daily.ts";
import postgres from "postgres";
import { runCostingRefresh } from "../lib/tender/sync/costing.ts";
import { syncLaserDb } from "../lib/tender/sync/laser-db.ts";
import { prismaDb } from "../lib/tender/sql.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL }) });
const STEPS: Step[] = ["smartsheet", "gsheets", "supply", "logistics"];
const only = process.argv.slice(2).find((a) => !a.startsWith("--")) as Step | "costing" | "laser" | undefined;
if (only && only !== "costing" && only !== "laser" && !STEPS.includes(only)) throw new Error(`Unknown step "${only}": one of ${STEPS.join(", ")}, costing, laser`);
const dryRun = process.argv.includes("--dry");
/** laser-tender's database, read only (TENDER_DATABASE_URL, as tender:copy); times as UTC on both sides. */
async function laser() {
  if (!process.env.TENDER_DATABASE_URL) throw new Error("TENDER_DATABASE_URL is not set");
  const sql = postgres(process.env.TENDER_DATABASE_URL, { max: 1, connect_timeout: 15, connection: { TimeZone: "UTC" } });
  try {
    return await syncLaserDb({ query: async (text, params = []) => ({ rows: await sql.unsafe(text, params as never[]) }) }, prismaDb(db, 10 * 60_000), { dryRun });
  } finally {
    await sql.end();
  }
}
const result = only === "laser" ? await laser() : only === "costing" ? await runCostingRefresh(prismaDb(db), { dryRun }) : await runTenderDaily(db, { only, dryRun });
console.log(JSON.stringify(result, (k, v) => (k === "rows" ? undefined : v), 2));
await db.$disconnect();
process.exit(result.success ? 0 : 1);
