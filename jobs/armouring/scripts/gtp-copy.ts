// npm run gtp:copy – copy the Laser GTP Generation Dashboard's database into this app's gtp_ tables, exactly.
//   node scripts/gtp-copy.ts            copy, then check
//   node scripts/gtp-copy.ts --check    only compare row counts and checksums
// Env: GTP_DATABASE_URL (source, opened read-only) and DATABASE_URL (this app; the Neon direct host is derived).
//
// Until the cutover the old GTP app is the master of these tables and this app's /gtp page is not used, so each run
// replaces them as a whole in ONE transaction (truncate + insert): it either all lands or nothing changes.
// Never run it after people have started working on /gtp here: set settings key gtp_copy_disabled to true at the cutover.
// Its Clerk "User" table is never copied. The mapping and the SQL are in lib/gtp/copy.ts (tests/gtp/copy.test.ts).
import postgres from "postgres";
import { checkTables, copyDisabled, copyTables, type Run } from "../lib/gtp/copy.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}

const srcUrl = process.env.GTP_DATABASE_URL;
const dstUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)?.replace("-pooler.", ".");
if (!srcUrl || !dstUrl) throw new Error("GTP_DATABASE_URL and DATABASE_URL must be set");

// One connection each; the source can only be read.
const src = postgres(srcUrl, { max: 1, connection: { default_transaction_read_only: true } });
const dst = postgres(dstUrl, { max: 1 });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (sql: postgres.Sql | postgres.TransactionSql): Run => (text, params = []) => sql.unsafe(text, params as any[]) as unknown as Promise<Record<string, unknown>[]>;

const checkOnly = process.argv.includes("--check");
let ok = false;
try {
  const [setting] = await dst`SELECT value::text AS v FROM settings WHERE key = 'gtp_copy_disabled'`;
  if (!checkOnly && copyDisabled(setting?.v)) {
    console.error(`gtp:copy is disabled (settings gtp_copy_disabled = ${setting.v}): this app owns the GTP tables now. Nothing copied.`);
    process.exit(1);
  }
  if (!checkOnly) {
    const t0 = Date.now();
    await dst.begin((tx) => copyTables(run(src), run(tx), console.log));
    console.log(`copied in ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  const result = await checkTables(run(src), run(dst));
  for (const r of result) console.log(`${r.same ? "ok  " : "DIFF"} ${r.table.padEnd(22)} source ${r.source}${r.same ? "" : `   here ${r.here}`}`);
  ok = result.every((r) => r.same);
  console.log(ok ? "All tables match the source." : "Some tables differ from the source (see DIFF lines).");
} finally {
  await Promise.all([src.end(), dst.end()]);
}
process.exit(ok ? 0 : 1);
