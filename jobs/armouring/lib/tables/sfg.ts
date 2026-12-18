import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, SqlTableDef } from "./defs.ts";
import type { SqlClient } from "./query.ts";

// The SFG tables as scripts/sfg-sync.ts stores them (Postgres schema "sfg"), shown on the SFG tab.
// They are not in the fixed list of lib/tables/defs.ts: a table and its columns are taken from the database's own
// catalogue, so a name from a request reaches SQL only after it was found there.

export const SFG_PREFIX = "sfg.";

/** Raw ERP rows (stock, rates, sales): only these roles see them, on the page and through /api/tables. */
export const SFG_ROLES: readonly string[] = ["admin"];

const quoted = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** The table "sfg.<name>" as the dashboard's tables are defined, or null when the sync has stored no such table (or no column yet). */
export async function sfgDef(table: string, client: SqlClient): Promise<SqlTableDef | null> {
  const name = table.slice(SFG_PREFIX.length);
  // "_sources" is the sync's own list, not an SFG table.
  if (!table.startsWith(SFG_PREFIX) || name.startsWith("_")) return null;
  const found = await client.$queryRaw<{ column: string; numeric: boolean }[]>(
    Prisma.sql`SELECT column_name::text AS "column", data_type = 'numeric' AS "numeric" FROM information_schema.columns
               WHERE table_schema = 'sfg' AND table_name = ${name} ORDER BY ordinal_position`,
  );
  // lib/tables/query.ts quotes a column key as it is: a name with a quote in it is left out.
  const columns = found.filter((c) => !c.column.includes('"'));
  if (!columns.length) return null;
  // Numbers as float8: Prisma's Decimal cannot be passed to the browser. The sync keeps number columns to 15 digits.
  const select = columns.map((c) => (c.numeric ? `"${c.column}"::float8 AS "${c.column}"` : `"${c.column}"`)).join(", ");
  // The tables have no key: the row's place in the table keeps paging stable (a table is replaced whole by each sync).
  const order = Prisma.sql`"__row" ASC`;
  return {
    name: table,
    title: name,
    source: () => Prisma.raw(`(SELECT ctid AS "__row", ${select} FROM sfg.${quoted(name)}) t`),
    columns: columns.map((c): ColumnDef => (c.numeric ? { key: c.column, label: c.column, kind: "number", format: "plain" } : { key: c.column, label: c.column, kind: "text" })),
    defaultOrder: order,
    defaultSort: null,
    tiebreak: order,
    defaultSize: 25,
  };
}
