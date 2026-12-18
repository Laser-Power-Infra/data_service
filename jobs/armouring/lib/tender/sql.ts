// The laser-tender SQL helpers the enquiry write and mail ingest need (laser-tender sync/lib.ts:6 Db, :34 loadColumns,
// :43 coerce, :134 inTransaction), plus prismaDb(): the same `Db` over our Prisma client, so the ported SQL runs unchanged.
import type { PrismaClient } from "../generated/prisma/client.ts";
// laser-columns.json = laser-tender db/columns.json unchanged (./enquiry-columns.json is a slimmer copy for the detail page)
import columnsJson from "./laser-columns.json" with { type: "json" };

/** laser-tender sync/lib.ts:6. PGlite (tests) and prismaDb() both fit. */
export interface Db {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** prismaDb only: run `fn` in one Prisma transaction; db.query inside it goes to that transaction. */
  prismaTx?<T>(fn: () => Promise<T>): Promise<T>; // not `transaction`: PGlite has one of that name with another meaning
}

export type SheetKind = "sales_enquiry" | "item_list";

/** laser-tender sync/lib.ts:12 (db/columns.json is copied as ./laser-columns.json). */
export interface ColMap {
  index: number;
  smartsheet_title: string;
  smartsheet_column_id: string | null;
  smartsheet_type: string | null;
  system_column: string | null;
  db_column: string;
  pg_type: string;
  is_picklist: boolean;
  hidden: boolean;
  owner_hint: string | null;
  formula?: boolean;
  /** Column that exists only in the app (no Smartsheet column): the Smartsheet import never writes it. */
  app_only?: boolean;
  /** Label shown in the app when it differs from the Smartsheet title (the import still matches on smartsheet_title). */
  display_title?: string;
}

// laser-tender sync/lib.ts:34
export function loadColumns(): Record<SheetKind, ColMap[]> {
  return columnsJson as unknown as Record<SheetKind, ColMap[]>;
}

/** laser-tender sync/lib.ts:43. Coerce one value to the Postgres type of the target column. Never throws; bad values become null. */
export function coerce(value: unknown, pgType: string): unknown {
  if (value === undefined || value === null) return pgType === "boolean" ? false : null;
  if (typeof value === "string" && value.trim() === "" && pgType !== "text") return pgType === "boolean" ? false : null;
  switch (pgType) {
    case "date": {
      const m = typeof value === "string" ? value.match(/^(\d{4}-\d{2}-\d{2})/) : null;
      return m ? m[1] : null;
    }
    case "timestamptz": {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    case "boolean":
      return value === true || String(value).toLowerCase() === "true" || String(value).toLowerCase() === "yes";
    case "numeric":
    case "integer": {
      const n = Number(String(value).replace(/[,\s%]/g, ""));
      if (!Number.isFinite(n)) return null;
      return pgType === "integer" ? Math.round(n) : n;
    }
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

/** laser-tender sync/lib.ts:134. A prismaDb runs it as a Prisma transaction; PGlite with BEGIN/COMMIT. */
export async function inTransaction<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  if (db.prismaTx) return db.prismaTx(fn);
  await db.query("BEGIN");
  try {
    const out = await fn();
    await db.query("COMMIT");
    return out;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  }
}

type Tx = Pick<PrismaClient, "$queryRawUnsafe">;

/**
 * laser-tender passed one pg connection (pool.connect()) so BEGIN/COMMIT stayed on it. Our client is Prisma over Neon,
 * so a transaction is a Prisma interactive transaction and queries inside it are routed to it. Make one per request or
 * run: the open transaction is held on this object.
 */
/** `timeout`: longest transaction in ms (the syncs replace tables of tens of thousands of rows in one). */
export function prismaDb(client: PrismaClient, timeout = 30_000): Db {
  let tx: Tx | null = null;
  return {
    query: async (text, params = []) => ({ rows: await (tx ?? client).$queryRawUnsafe(text, ...params) }),
    async prismaTx(fn) {
      if (tx) return fn(); // nested: already in one
      return client.$transaction(
        async (t) => {
          tx = t;
          try {
            return await fn();
          } finally {
            tx = null;
          }
        },
        { timeout, maxWait: 30_000 },
      );
    },
  };
}
