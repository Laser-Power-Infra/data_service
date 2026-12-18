// npm run tender:copy – copy the laser-tender (LASERPOWER ENQUIRY) database into this app's database, exactly.
// Runs on the office LAN (the source is 192.168.1.190), needs pg_dump and psql (PostgreSQL 17+ client) on PATH:
//   node scripts/tender-copy.ts            copy, then check
//   node scripts/tender-copy.ts --check    only compare row counts and checksums
// Env: TENDER_DATABASE_URL (source, read-only use) and DATABASE_URL (this app; Neon direct host is derived).
//
// Until the cutover laser-tender is the master of these tables and this app never writes them, so each run replaces
// them as a whole in ONE transaction (truncate + COPY + sequence values): it either all lands or nothing changes.
// Never run it after the cutover (docs/order-chain-merge-base.md). Their "User" table is never copied.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}

/** Tables (and the free-standing sequences) of migrations 20261211120000_laser_tender_enquiry 20261212100000 (costing_item_input) and 20261214120000 (tender_assignee). */
export const TENDER_TABLES = [
  "CostingScanRun", "SalesContract", "SmartsheetTender", "SupplyHistory", "_CertSupplyHistory", "app_setting", "attachment",
  "audit_log", "car", "costing_review", "costing_run", "drum_master", "drums_per_truck", "enquiry", "enquiry_item",
  "enquiry_mail", "erp_snapshot", "freight_rate", "item_costing", "logistics_history", "non_chain_bom", "page_summary",
  "performance_certificates", "price_quote", "price_quote_event", "ref_erp_item", "ref_party", "ref_picklist",
  "ref_utility", "rm_detail", "rm_rate", "sheet_snapshot", "sync_log", "sync_state", "costing_item_input", "tender_assignee",
];
const SEQUENCES = ["docket_counter", "pending_docket_counter"];

const src = process.env.TENDER_DATABASE_URL;
const dst = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL)?.replace("-pooler.", ".");
if (!src || !dst) throw new Error("TENDER_DATABASE_URL and DATABASE_URL must be set");

const q = (t: string) => `public."${t}"`;
function run(cmd: string, args: string[], input?: string): string {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", maxBuffer: 1 << 30, env: { ...process.env, PGTZ: "UTC", PGDATESTYLE: "ISO" } });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} failed (${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}
const psql = (url: string, sql: string, extra: string[] = []) => run("psql", [url, "-X", "-At", "-v", "ON_ERROR_STOP=1", ...extra], sql);

// After the cut-over our own syncs (lib/tender/sync, npm run sync:tender) own these tables: a copy would overwrite them.
// Refused while settings key tender_copy_disabled holds anything but false/null; --check only reads and still runs.
const disabled = psql(dst, "SELECT value::text FROM settings WHERE key = 'tender_copy_disabled'").trim();
if (!process.argv.includes("--check") && disabled && disabled !== "false" && disabled !== "null") {
  console.error(`tender:copy is disabled (settings tender_copy_disabled = ${disabled}): our syncs own the tender tables now. Nothing copied.`);
  process.exit(1);
}

/** Row count and an order-free checksum per table: the same text form on both sides (UTC, ISO dates). */
function fingerprint(url: string): Map<string, string> {
  const sql = TENDER_TABLES.map((t) => `SELECT '${t}', count(*), coalesce(sum(hashtextextended(x::text, 0)), 0) FROM ${q(t)} x;`).join("\n");
  const seq = SEQUENCES.map((s) => `SELECT '${s}', last_value, is_called FROM public.${s};`).join("\n");
  return new Map(psql(url, `${sql}\n${seq}`).trim().split("\n").map((l) => { const [k, ...v] = l.split("|"); return [k, v.join(" ")]; }));
}

function check(): boolean {
  const a = fingerprint(src!), b = fingerprint(dst!);
  let ok = true;
  for (const [k, v] of a) {
    const same = b.get(k) === v;
    ok &&= same;
    console.log(`${same ? "ok  " : "DIFF"} ${k.padEnd(26)} source ${v}${same ? "" : `   here ${b.get(k)}`}`);
  }
  return ok;
}

if (!process.argv.includes("--check")) {
  const t0 = Date.now();
  // Whole dump to a file first, so a dump that breaks half-way is never loaded.
  const file = join(mkdtempSync(join(tmpdir(), "tender-copy-")), "data.sql");
  run("pg_dump", ["--data-only", "--no-owner", "--no-privileges", "--file", file, ...[...TENDER_TABLES, ...SEQUENCES].flatMap((t) => ["--table", q(t)]), src]);
  // Truncate and COPY in one transaction (-1, stop on the first error): a failure rolls everything back.
  run("psql", [dst, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-1", "-c", `TRUNCATE ${TENDER_TABLES.map(q).join(", ")}`, "-f", file]);
  rmSync(file);
  console.log(`copied in ${Math.round((Date.now() - t0) / 1000)} s`);
}
const ok = check();
console.log(ok ? "All tables match the source." : "Some tables differ from the source (see DIFF lines).");
process.exit(ok ? 0 : 1);
