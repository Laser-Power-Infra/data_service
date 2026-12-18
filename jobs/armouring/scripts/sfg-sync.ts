// Copies the SFG clone into Postgres schema "sfg": one table per clone file, every row, columns as SFG names them.
// Runs on the LAN box (it can reach the clone); writes to the database the live app reads.
//
//   node scripts/sfg-sync.ts --db=test|app                 every table
//   node scripts/sfg-sync.ts --db=app feed input_api       only these (names as in sfg._sources)
//
// Each table is replaced whole inside one transaction, so readers see the old rows or the new, never half.
// Columns are only ever added, never dropped: a view built on a column keeps working if SFG stops sending it.
// shortcut: full reload every run (STK_MOVEMENT_FY ~121k rows, a few seconds); switch to incremental if it gets slow.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { tablesOf, columnTypes, ident, type Table } from "../lib/sfg/sync.ts";

try {
  process.loadEnvFile(".env");
} catch {}

const target = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
const url = target === "test" ? process.env.TEST_DATABASE_URL : target === "app" ? process.env.DATABASE_URL : undefined;
const base = process.env.SFG_CLONE_URL;
const only = new Set(process.argv.slice(2).filter((a) => !a.startsWith("--")));
if (!url || !base) {
  console.error("Usage: node scripts/sfg-sync.ts --db=test|app [table ...]   (needs SFG_CLONE_URL and the database URL in .env)");
  process.exit(1);
}
const dataUrl = new URL("data/", base.endsWith("/") ? base : base + "/");

// Clone files that hold no table (status pings, per-user info) or that the MD excluded.
const SKIP = new Set(["app-build", "whoami", "oracle_TMP_PROBE", "workongrid-data"]);
const BATCH = 2000;

const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: url }) });

async function listFiles(): Promise<string[]> {
  const html = await (await fetch(dataUrl, { signal: AbortSignal.timeout(30_000) })).text();
  return [...html.matchAll(/href="([^"]+\.json)"/g)].map((m) => decodeURIComponent(m[1])).filter((f) => !SKIP.has(f.replace(/\.json$/, "")));
}

async function syncFile(file: string) {
  const r = await fetch(new URL(encodeURIComponent(file), dataUrl), { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const fileAt = new Date(r.headers.get("last-modified") ?? Date.now());
  const tables = tablesOf(file, await r.json()).filter((t) => !only.size || only.has(t.name));
  const done: Table[] = [];
  for (const t of tables) {
    await syncTable(file, fileAt, t);
    done.push(t);
  }
  return done;
}

async function syncTable(file: string, fileAt: Date, { name, rows }: Table) {
  const types = columnTypes(rows);
  // Postgres cuts names at 63 bytes; a cut name would no longer match the JSON key it is filled from.
  const long = [...types.keys()].find((c) => Buffer.byteLength(c) > 63);
  if (long) throw new Error(`${name}: column name over 63 bytes: ${long}`);
  const t = `sfg.${ident(name)}`;

  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS ${t} ()`);
      const have = new Map(
        (
          await tx.$queryRawUnsafe<{ column_name: string; data_type: string }[]>(
            `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'sfg' AND table_name = $1`,
            name,
          )
        ).map((c) => [c.column_name, c.data_type]),
      );
      for (const [col, type] of types) {
        if (!have.has(col)) await tx.$executeRawUnsafe(`ALTER TABLE ${t} ADD COLUMN ${ident(col)} ${type}`);
        // A column that was all numbers and now carries text becomes text; never the other way.
        else if (type === "text" && have.get(col) === "numeric") await tx.$executeRawUnsafe(`ALTER TABLE ${t} ALTER COLUMN ${ident(col)} TYPE text`);
      }
      await tx.$executeRawUnsafe(`TRUNCATE ${t}`);
      for (let i = 0; i < rows.length; i += BATCH) {
        await tx.$executeRawUnsafe(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(null::${t}, $1::json)`, JSON.stringify(rows.slice(i, i + BATCH)));
      }
      await tx.$executeRawUnsafe(
        `INSERT INTO sfg._sources (name, file, rows, file_at, loaded_at) VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (name) DO UPDATE SET file = EXCLUDED.file, rows = EXCLUDED.rows, file_at = EXCLUDED.file_at, loaded_at = now()`,
        name,
        file,
        rows.length,
        fileAt,
      );
    },
    { timeout: 900_000, maxWait: 30_000 },
  );
}

const started = new Date();
let failed = 0;
let total = 0;
try {
  await db.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS sfg`);
  await db.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS sfg._sources (name text PRIMARY KEY, file text NOT NULL, rows int NOT NULL, file_at timestamptz NOT NULL, loaded_at timestamptz NOT NULL)`,
  );
  for (const file of await listFiles()) {
    try {
      for (const t of await syncFile(file)) {
        total += t.rows.length;
        console.log(`OK   ${t.name.padEnd(32)} ${t.rows.length}`);
      }
    } catch (e) {
      failed++;
      console.error(`FAIL ${file.padEnd(28)} ${(e as Error).message.slice(0, 200)}`);
    }
  }
} finally {
  // One line per run in refresh_log, which the Connectors page reads.
  await db.refreshLog.create({
    data: {
      job: "sfg-sync",
      source: "SFG clone",
      startedAt: started,
      finishedAt: new Date(),
      rows: total,
      status: failed ? "error" : "ok",
      error: failed ? `${failed} file(s) failed` : null,
      triggeredBy: only.size ? [...only].join(",") : "all",
    },
  });
  await db.$disconnect();
}
if (failed) process.exit(1);
