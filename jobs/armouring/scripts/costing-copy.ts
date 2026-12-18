// npm run costing:copy [-- --dry] – costing attachment links and parsed costing values from the laser-tender database into this
// app's "SmartsheetTender", by docket number (lib/tender/costing-copy.ts: only what is empty here is filled). Office LAN only.
// Env: TENDER_DATABASE_URL (laser-tender, opened read-only) and DATABASE_URL (this app; the Neon direct host is derived).
import postgres from "postgres";
import { copyCosting } from "../lib/tender/costing-copy.ts";
import type { Db } from "../lib/tender/sql.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}

const srcUrl = process.env.TENDER_DATABASE_URL;
const dstUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)?.replace("-pooler.", ".");
if (!srcUrl || !dstUrl) throw new Error("TENDER_DATABASE_URL and DATABASE_URL must be set");

const src = postgres(srcUrl, { max: 1, connection: { default_transaction_read_only: true } });
const dst = postgres(dstUrl, { max: 1 });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asDb = (sql: postgres.Sql | postgres.TransactionSql): Db => ({ query: async (text, params = []) => ({ rows: await sql.unsafe(text, params as any[]) }) });

try {
  // One transaction: every docket gets its values or none does.
  const result = await dst.begin((tx) => copyCosting(asDb(src), asDb(tx), process.argv.includes("--dry")));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await Promise.all([src.end(), dst.end()]);
}
