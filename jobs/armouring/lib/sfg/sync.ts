// Pure helpers for scripts/sfg-sync.ts: find the tables in a clone file, name them, type their columns.

type Row = Record<string, unknown>;
export type Table = { name: string; rows: Row[] };

const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
// Nested values are kept as JSON text: one cell, one value.
const flat = (r: Row): Row => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v !== null && typeof v === "object" ? JSON.stringify(v) : v]));

/** Rows held under one key: a list of objects, a map of objects (key → "_key"), or a map of object lists (each item gets "_key"). */
function rowsUnder(v: unknown): Row[] | null {
  if (Array.isArray(v)) return v.length && v.every(isObj) ? (v as Row[]) : null;
  if (!isObj(v)) return null;
  const vals = Object.values(v);
  if (!vals.length) return null;
  if (vals.every(isObj)) return Object.entries(v).map(([k, r]) => ({ _key: k, ...(r as Row) }));
  if (vals.every((x) => Array.isArray(x) && x.every(isObj))) return Object.entries(v).flatMap(([k, list]) => (list as Row[]).map((r) => ({ _key: k, ...r })));
  return null;
}

/**
 * Every table in one clone file. A plain list, or an Oracle query file (named by its query), is one table.
 * Otherwise each top-level key holding rows is a table; with more than one such key they are named file_key.
 * A file with no object rows but a list of plain values (e.g. person names) becomes one table of "value".
 * An empty row list is still a table (0 rows), so an emptied SFG list empties ours.
 */
export function tablesOf(file: string, j: unknown): Table[] {
  const stem = slug(file.replace(/\.json$/, ""));
  if (Array.isArray(j)) return j.every(isObj) ? [{ name: stem, rows: (j as Row[]).map(flat) }] : [];
  if (!isObj(j)) return [];
  if (typeof j.query_name === "string" && Array.isArray(j.rows)) return [{ name: `oracle_${slug(j.query_name)}`, rows: (j.rows as Row[]).map(flat) }];

  const found: { key: string; rows: Row[] }[] = [];
  for (const [key, v] of Object.entries(j)) {
    const rows = rowsUnder(v);
    if (rows) found.push({ key, rows });
  }
  if (!found.length) {
    const empty = Object.entries(j).find(([k, v]) => Array.isArray(v) && v.length === 0 && ["rows", "data", "records", "items"].includes(k));
    if (empty) return [{ name: stem, rows: [] }];
    const scalars = Object.entries(j).find(([, v]) => Array.isArray(v) && v.length && v.every((x) => !isObj(x) && !Array.isArray(x)));
    return scalars ? [{ name: stem, rows: (scalars[1] as unknown[]).map((value) => ({ value })) }] : [];
  }
  return found.map(({ key, rows }) => ({ name: found.length === 1 ? stem : `${stem}_${slug(key)}`, rows: rows.map(flat) }));
}

/** numeric when every value present is a JSON number, else text. Columns in first-seen order. */
export function columnTypes(rows: Row[]): Map<string, "numeric" | "text"> {
  const types = new Map<string, "numeric" | "text">();
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (v !== null && v !== undefined && typeof v !== "number") types.set(k, "text");
      else if (!types.has(k)) types.set(k, "numeric");
    }
  }
  return types;
}

/** A quoted SQL identifier. Names come from SFG's files, so quotes inside are doubled. */
export const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
