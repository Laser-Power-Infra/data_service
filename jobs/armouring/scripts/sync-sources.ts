// Syncs every card source into the database and keeps a source snapshot (no card made). For a scheduler on the LAN,
// which can reach the SFG Data API: nightly and before the 11:00 card (Deepak 01-Dec-26, Part 3).
//   node scripts/sync-sources.ts --db=test|app
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { syncSources } from "../lib/cards/load.ts";

try {
  process.loadEnvFile(".env");
} catch {}

const target = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
const url = target === "test" ? process.env.TEST_DATABASE_URL : target === "app" ? process.env.DATABASE_URL : undefined;
if (!url) {
  console.error("Usage: node scripts/sync-sources.ts --db=test|app");
  process.exit(1);
}
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: url }) });
try {
  const r = await syncSources(db);
  console.log(`${new Date().toISOString()} synced, SFG load ${r.pulledAt}${r.problem ? ` – ${r.problem}` : ""}`);
} catch (e) {
  console.error(`${new Date().toISOString()} ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
