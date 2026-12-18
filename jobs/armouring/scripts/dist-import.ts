// npm run import:dist -- --file=<extract.json> [--tally]
// Loads a Distribution Projects extract (format at the top of lib/dist/import.ts) into the dist_* tables: source columns
// only, each table logged in dist_sync_run; the website's follow-up, owners and log are never touched. Run it where the
// extract is made (the office machine: Vercel cannot reach ERP or the Power BI desktop file); it needs DATABASE_URL.
// --tally prints the P0 tally sheet: our totals against the Power BI review of 30-Oct-26, line by line – meaningful
// only when the file is the 30-Oct-26 cut (guide sections 4 and 10).
import { readFileSync } from "node:fs";
import { dbFor } from "../lib/db.ts";
import { distTotals } from "../lib/dist/data.ts";
import type { Extract } from "../lib/dist/import.ts";
import { runFlags } from "../lib/dist/rules.ts";
import { importExtract } from "../lib/dist/store.ts";
import { tallyLines } from "../lib/dist/tally.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const file = process.argv.find((a) => a.startsWith("--file="))?.slice(7);
if (!file || !process.env.DATABASE_URL) {
  console.error("Usage: npm run import:dist -- --file=<extract.json> [--tally]   (needs DATABASE_URL in .env)");
  process.exit(1);
}
const db = dbFor("kgp"); // company level: the dist_* tables are in the main schema
try {
  const results = await importExtract(db, JSON.parse(readFileSync(file, "utf8")) as Extract);
  console.table(results);
  console.log("Rule check:", await runFlags(db)); // the flags follow the data just loaded (approved rules only)
  if (process.argv.includes("--tally")) console.table(tallyLines(await distTotals(db)));
  if (results.some((r) => !r.ok)) process.exitCode = 1;
} finally {
  await db.$disconnect();
}
