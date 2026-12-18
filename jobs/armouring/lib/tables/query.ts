import { Prisma } from "../generated/prisma/client.ts";
import { FILTER_KINDS, isRowsDef, type SqlTableDef, type TableDef, type TableScope } from "./defs.ts";
import { memoryFacet, memoryPage } from "./memory.ts";
import { BLANK, type TableParams } from "./params.ts";
import { FACET_PAGE, type FacetOption, type Row } from "./shared.ts";

// Paging, sorting, search and filter options, all in Postgres: the browser only ever gets one page.
// Every request value is bound; identifiers come only from the table definition.
// Computed tables (a `rows` function) get the same treatment in memory, in lib/tables/memory.ts.

export { FACET_PAGE, type FacetOption, type Row };
export type SqlClient = { $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T> };
export type QueryEnv = { client: SqlClient } & Pick<TableScope, "since">;

/** A column of this table as a quoted identifier. Throws for anything the definition does not list. */
function ident(def: SqlTableDef, key: string, suffix = ""): Prisma.Sql {
  const column = def.columns.find((c) => c.key === key);
  if (!column) throw new Error(`Unknown column for ${def.name}`);
  return Prisma.raw(`"${column.key}${suffix}"`);
}

/** %, _ and \ typed by the reader are ordinary characters, not wildcards. */
const contains = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

export function buildWhere(def: SqlTableDef, p: TableParams, exceptColumn?: string): Prisma.Sql {
  const conditions: Prisma.Sql[] = [];

  for (const [key, values] of Object.entries(p.filters)) {
    const column = def.columns.find((c) => c.key === key);
    if (!column || !FILTER_KINDS.includes(column.kind)) throw new Error(`Not a filter column for ${def.name}`);
    if (key === exceptColumn || values.length === 0) continue;
    if (column.array) {
      const arr = ident(def, key, "Arr");
      const any = Prisma.sql`${arr} && ${values.filter((v) => v !== BLANK)}::text[]`;
      conditions.push(values.includes(BLANK) ? Prisma.sql`(${any} OR cardinality(${arr}) = 0)` : any);
    } else {
      // NULL and '' are one choice: "(blank)".
      conditions.push(Prisma.sql`coalesce((${ident(def, key)})::text, '') IN (${Prisma.join(values)})`);
    }
  }

  // Typed "contains" on one column, and from/to ranges. Kinds were checked by parseTableParams; ident() rechecks the key.
  for (const [key, text] of Object.entries(p.text)) {
    if (text) conditions.push(Prisma.sql`(${ident(def, key)})::text ILIKE ${contains(text)} ESCAPE '\\'`);
  }
  for (const [key, { ge, le }] of Object.entries(p.range)) {
    const number = def.columns.find((c) => c.key === key)?.kind === "number";
    const col = number ? ident(def, key) : Prisma.sql`(${ident(def, key)})::text`;
    if (ge) conditions.push(Prisma.sql`${col} >= ${number ? Number(ge) : ge}`);
    if (le) conditions.push(Prisma.sql`${col} <= ${number ? Number(le) : le}`);
  }

  return conditions.length ? Prisma.join(conditions, " AND ") : Prisma.sql`TRUE`;
}

export function buildOrderBy(def: SqlTableDef, p: TableParams): Prisma.Sql {
  const first = p.sort ? Prisma.sql`${ident(def, p.sort)} ${Prisma.raw(p.dir === "asc" ? "ASC" : "DESC")} NULLS LAST` : def.defaultOrder;
  return Prisma.sql`${first}, ${def.tiebreak}`;
}

/** One page of rows and the total that match. */
/** A bigint column (e.g. enquiry_item.id): JSON cannot carry it, so /api/tables failed with 500 ("Could not load the item lines"). */
export const bigintValue = (v: bigint): number | string => (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString());

export async function fetchRows(def: TableDef, p: TableParams, env: QueryEnv): Promise<{ rows: Row[]; total: number; stats?: { label: string; value: number; note?: string; filter?: { key: string; values: readonly string[] } }[] }> {
  if (isRowsDef(def)) return memoryPage(def, await def.rows({ machine: p.machine, since: env.since, key: p.key }), p);
  const source = def.source({ machine: p.machine, since: env.since, key: p.key });
  const where = buildWhere(def, p);
  const columns = Prisma.join(def.columns.map((c) => ident(def, c.key)));
  const stats = def.stats?.map((st, i) => Prisma.sql`, (${st.sql})::float8 AS ${Prisma.raw(`"s${i}"`)}`) ?? [];
  const [rows, [counted]] = await Promise.all([
    env.client.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT ${columns} FROM ${source} WHERE ${where} ORDER BY ${buildOrderBy(def, p)} LIMIT ${p.size} OFFSET ${(p.page - 1) * p.size}`,
    ),
    env.client.$queryRaw<Record<string, number>[]>(Prisma.sql`SELECT count(*)::int AS n ${stats.length ? Prisma.join(stats, "") : Prisma.empty} FROM ${source} WHERE ${where}`),
  ]);
  const n = counted.n;
  return {
    ...(def.stats ? { stats: def.stats.map((st, i) => ({ label: st.label, value: Number(counted[`s${i}`] ?? 0), ...(st.note && { note: st.note }), ...(st.filter && { filter: st.filter }) })) } : {}),
    rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : typeof v === "bigint" ? bigintValue(v) : (v as Row[string])]))),
    total: n,
  };
}

/**
 * The choices for one column's filter dropdown, with how many rows each would give.
 * Counted under the search and the other columns' filters, but not this column's own.
 * "(blank)" is always the first choice, with 0 beside it when no row is blank, so every filter offers it.
 */
export async function fetchFacet(
  def: TableDef,
  column: string,
  p: TableParams,
  oq: string,
  offset: number,
  env: QueryEnv,
): Promise<{ options: FacetOption[]; hasMore: boolean }> {
  if (isRowsDef(def)) return memoryFacet(def, await def.rows({ machine: p.machine, since: env.since, key: p.key }), column, p, oq, offset);
  const c = def.columns.find((x) => x.key === column);
  if (!c || !FILTER_KINDS.includes(c.kind)) throw new Error(`Not a filter column for ${def.name}`);
  const source = def.source({ machine: p.machine, since: env.since, key: p.key });
  const arr = ident(def, column, "Arr");
  const value = c.array
    ? Prisma.sql`unnest(CASE WHEN cardinality(${arr}) = 0 THEN ARRAY['']::text[] ELSE ${arr} END)`
    : Prisma.sql`coalesce((${ident(def, column)})::text, '')`;
  const values = Prisma.sql`(SELECT ${value} AS value FROM ${source} WHERE ${buildWhere(def, p, column)}) f`;
  const narrowed = oq ? Prisma.sql`AND value ILIKE ${contains(oq)} ESCAPE '\\'` : Prisma.empty;
  // Blank leads the first page of choices. It never matches a typed search.
  const leading = offset === 0 && !oq;
  const [found, blank] = await Promise.all([
    env.client.$queryRaw<FacetOption[]>(Prisma.sql`
      SELECT value, count(*)::int AS count FROM ${values}
      WHERE value <> '' ${narrowed}
      GROUP BY value ORDER BY count DESC, value ASC
      LIMIT ${FACET_PAGE + 1} OFFSET ${offset}`),
    leading ? env.client.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT count(*)::int AS count FROM ${values} WHERE value = ''`) : null,
  ]);
  const options = found.slice(0, FACET_PAGE);
  return { options: blank ? [{ value: BLANK, count: blank[0].count }, ...options] : options, hasMore: found.length > FACET_PAGE };
}
