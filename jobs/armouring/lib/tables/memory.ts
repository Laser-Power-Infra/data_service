import { FILTER_KINDS, type RowsTableDef } from "./defs.ts";
import type { TableParams } from "./params.ts";
import { BLANK, FACET_PAGE, type FacetOption, type Row } from "./shared.ts";

// Computed tables: the same paging, sort, search, filters and filter choices as lib/tables/query.ts does in
// Postgres, done here on the server over every row of the scope. The browser still receives one page.

type Value = Row[string];

/** As Postgres `coalesce(x::text, '')`: null and "" are both blank; true reads "true". */
const text = (v: Value | undefined) => (v === null || v === undefined ? "" : String(v));
const contains = (v: Value | undefined, needle: string) => text(v).toLowerCase().includes(needle.toLowerCase());

function column(def: RowsTableDef, key: string) {
  const c = def.columns.find((x) => x.key === key);
  if (!c) throw new Error(`Unknown column for ${def.name}`);
  return c;
}

function matcher(def: RowsTableDef, p: TableParams, exceptColumn?: string): (row: Row) => boolean {
  const tests: ((row: Row) => boolean)[] = [];
  for (const [key, values] of Object.entries(p.filters)) {
    if (!FILTER_KINDS.includes(column(def, key).kind)) throw new Error(`Not a filter column for ${def.name}`);
    if (key === exceptColumn || values.length === 0) continue;
    tests.push((r) => values.includes(text(r[key])));
  }
  for (const [key, needle] of Object.entries(p.text)) {
    column(def, key);
    if (needle) tests.push((r) => contains(r[key], needle));
  }
  for (const [key, { ge, le }] of Object.entries(p.range)) {
    const number = column(def, key).kind === "number";
    // Blank never falls inside a range, as NULL >= x is not true in SQL. Days are "YYYY-MM-DD", so text order is date order.
    const cmp = (r: Row, bound: string) => (number ? Number(r[key]) - Number(bound) : text(r[key]) < bound ? -1 : text(r[key]) > bound ? 1 : 0);
    if (ge) tests.push((r) => text(r[key]) !== "" && cmp(r, ge) >= 0);
    if (le) tests.push((r) => text(r[key]) !== "" && cmp(r, le) <= 0);
  }
  return (row) => tests.every((t) => t(row));
}

/** Ascending order with blanks last in both directions, as `NULLS LAST`. */
function compare(a: Value | undefined, b: Value | undefined, dir: "asc" | "desc"): number {
  const blankA = text(a) === "";
  const blankB = text(b) === "";
  if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1;
  const n = typeof a === "number" && typeof b === "number" ? a - b : text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0;
  return dir === "asc" ? n : -n;
}

/** One page of rows and the total that match. The sort is stable, so ties keep the source order and paging holds. */
export function memoryPage(def: RowsTableDef, all: Row[], p: TableParams): { rows: Row[]; total: number } {
  const found = all.filter(matcher(def, p));
  const sort = p.sort ? { key: p.sort, dir: p.dir } : def.defaultSort;
  if (sort) {
    column(def, sort.key);
    found.sort((a, b) => compare(a[sort.key], b[sort.key], sort.dir));
  }
  const start = (p.page - 1) * p.size;
  const keys = def.columns.map((c) => c.key);
  // Only the defined columns cross to the browser, as the SQL tables select only theirs.
  const rows = found.slice(start, start + p.size).map((r) => Object.fromEntries(keys.map((k) => [k, r[k] ?? null])));
  return { rows, total: found.length };
}

/** The choices for one column's filter with counts, as fetchFacet: blank first (with 0 if none), then most rows first. */
export function memoryFacet(
  def: RowsTableDef,
  all: Row[],
  key: string,
  p: TableParams,
  oq: string,
  offset: number,
): { options: FacetOption[]; hasMore: boolean } {
  if (!FILTER_KINDS.includes(column(def, key).kind)) throw new Error(`Not a filter column for ${def.name}`);
  const counts = new Map<string, number>();
  for (const r of all.filter(matcher(def, p, key))) {
    const v = text(r[key]);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const found = [...counts]
    .filter(([value]) => value !== BLANK && (!oq || contains(value, oq)))
    .sort(([va, a], [vb, b]) => b - a || (va < vb ? -1 : va > vb ? 1 : 0))
    .slice(offset, offset + FACET_PAGE + 1)
    .map(([value, count]) => ({ value, count }));
  const options = found.slice(0, FACET_PAGE);
  const leading = offset === 0 && !oq;
  return { options: leading ? [{ value: BLANK, count: counts.get(BLANK) ?? 0 }, ...options] : options, hasMore: found.length > FACET_PAGE };
}
