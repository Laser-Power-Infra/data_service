// Tender executive dashboard DB -> "SupplyHistory", performance_certificates, "_CertSupplyHistory" (laser-tender sync/supply_history_sync.ts).
// Theirs is the master; ours is a copy replaced whole in one transaction. The source is on the office LAN and read with psql
// (on PATH, as for npm run tender:copy): this app has no pg driver and Neon's driver cannot reach it.
import { spawnSync } from "node:child_process";
import { inTransaction, type Db } from "../sql.ts";

export const SUPPLY_JOB = "tender-executive:SUPPLY_HISTORY:SupplyHistory";
// In the order they are filled: the link table points at the other two.
const TABLES = ['"SupplyHistory"', "performance_certificates", '"_CertSupplyHistory"'] as const;
export type SupplyCounts = { supply: number; certificates: number; links: number; current?: { supply: number; certificates: number; links: number } };

/**
 * laser-tender sync/supply_history_sync.ts:40 sourceUrl. TENDER_EXECUTIVE_DATABASE_URL, else laser's default: the database
 * "tender-executive-dashboard-production" on laser-tender's own server with its login (here TENDER_DATABASE_URL).
 */
export function supplySourceUrl(): string {
  if (process.env.TENDER_EXECUTIVE_DATABASE_URL) return process.env.TENDER_EXECUTIVE_DATABASE_URL;
  const theirs = process.env.TENDER_DATABASE_URL;
  if (!theirs) throw new Error("TENDER_EXECUTIVE_DATABASE_URL is not set (nor TENDER_DATABASE_URL to derive it from)");
  const url = new URL(theirs);
  url.pathname = "/tender-executive-dashboard-production";
  return url.href;
}

/** Every row of one source table as Postgres's own JSON (to_jsonb keeps timestamps exactly as stored). */
function readSource(url: string, table: string): unknown[] {
  const r = spawnSync("psql", [url, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", `SELECT coalesce(json_agg(to_jsonb(s)), '[]') FROM ${table} s`], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (r.error) throw new Error(`psql: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`psql: ${(r.stderr || "").trim().slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

/** laser-tender sync/supply_history_sync.ts:19. Replace our copies; an empty supply history changes nothing (more likely a fault). */
export async function copySupplyHistory(read: (table: string) => unknown[] | Promise<unknown[]>, dst: Db, dryRun = false): Promise<SupplyCounts> {
  const supply = await read(TABLES[0]), certificates = await read(TABLES[1]), links = await read(TABLES[2]);
  if (supply.length === 0) throw new Error("the tender executive database has no supply history rows: our copy is kept");
  const n = { supply: supply.length, certificates: certificates.length, links: links.length };
  if (dryRun) {
    const c = async (t: string) => (await dst.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n as number;
    return { ...n, current: { supply: await c(TABLES[0]), certificates: await c(TABLES[1]), links: await c(TABLES[2]) } };
  }
  const insert = (table: string, rows: unknown[]) => dst.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(null::${table}, $1::jsonb)`, [JSON.stringify(rows)]);
  await inTransaction(dst, async () => {
    for (const t of [...TABLES].reverse()) await dst.query(`DELETE FROM ${t}`);
    for (let i = 0; i < supply.length; i += 2000) await insert(TABLES[0], supply.slice(i, i + 2000));
    // one statement each: a duplicate certificate may point at an original later in the list
    if (certificates.length) await insert(TABLES[1], certificates);
    if (links.length) await insert(TABLES[2], links);
  });
  return n;
}

/** laser-tender sync/supply_history_sync.ts:50. Copy and record the run in sync_log (a dry run records nothing). */
export async function runSupplyHistorySync(dst: Db, dryRun = false): Promise<SupplyCounts> {
  const started = new Date();
  try {
    const url = supplySourceUrl();
    const n = await copySupplyHistory((t) => readSource(url, t), dst, dryRun);
    const total = n.supply + n.certificates + n.links;
    if (!dryRun) await dst.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", [SUPPLY_JOB, started, total]);
    return n;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!dryRun) await dst.query("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", [SUPPLY_JOB, started, msg.slice(0, 500)]).catch(() => {});
    throw e;
  }
}
