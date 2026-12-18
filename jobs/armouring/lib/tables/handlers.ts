import { z, ZodError } from "zod";
import { fullAccess, onlyPath } from "../access/roles.ts";
import { FILTER_KINDS, isTableName, TABLES, withColumns, type ColumnDef, type TableDef } from "./defs.ts";
import { parseTableParams, requestText } from "./params.ts";
import type { fetchFacet, fetchRows, QueryEnv } from "./query.ts";
import type { Row } from "./shared.ts";

// The request handlers behind /api/tables, kept free of Next so they run in plain tests.
// The dashboard is readable without login, and these return only what it already shows.

export type TableDeps = {
  env: () => Promise<QueryEnv>;
  fetchRows: typeof fetchRows;
  fetchFacet: typeof fetchFacet;
  /** Tables outside TABLES that need their own access check (e.g. sfgFor): a definition, or null to answer "Unknown table". */
  extra?: (table: string) => Promise<TableDef | null>;
  /** The reader's role: "" when signed in without one, null when not signed in. Needed for tables with `roles`. */
  role?: () => Promise<string | null>;
};

/** May this reader see the table? A restricted table reads as unknown to anyone else, so its name leaks nothing either. */
export async function mayRead(def: TableDef, role?: () => Promise<string | null>): Promise<boolean> {
  if (!def.roles) return true;
  const r = role ? await role() : null;
  // [] = any signed-in reader, except a role kept to one desk (asset): it reads only tables that name it.
  return r !== null && (def.roles.length === 0 ? !onlyPath(r) : fullAccess(r) || def.roles.includes(r));
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function guarded(table: string, deps: TableDeps, run: (def: TableDef) => Promise<unknown>): Promise<Response> {
  try {
    const def = isTableName(table) ? TABLES[table] : ((await deps.extra?.(table)) ?? null);
    if (!def || !(await mayRead(def, deps.role))) return json({ error: "Unknown table" }, 404);
    const out = await run(await withColumns(def));
    return out instanceof Response ? out : json(out);
  } catch (e) {
    if (e instanceof ZodError) return json({ error: "Bad request" }, 400);
    // The cause stays in the server log; the browser gets a message it can show.
    console.error(`[tables] ${table}`, e);
    return json({ error: "Could not load" }, 500);
  }
}

/** One page of a table. */
export function handleRows(table: string, sp: URLSearchParams, deps: TableDeps): Promise<Response> {
  return guarded(table, deps, async (def) => {
    const params = parseTableParams(def, sp);
    return deps.fetchRows(def, params, await deps.env());
  });
}

/** The choices for one column's filter dropdown. */
export function handleFacets(table: string, sp: URLSearchParams, deps: TableDeps): Promise<Response> {
  return guarded(table, deps, async (def) => {
    const params = parseTableParams(def, sp);
    const filterable = def.columns.filter((c) => FILTER_KINDS.includes(c.kind)).map((c) => c.key);
    const { column, oq, offset } = z
      .object({
        column: z.string().refine((c) => filterable.includes(c)),
        oq: requestText.transform((s) => s.trim()).default(""),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
      })
      .parse(Object.fromEntries(["column", "oq", "offset"].flatMap((k) => (sp.has(k) ? [[k, sp.get(k)]] : []))));
    return deps.fetchFacet(def, column, params, oq, offset, await deps.env());
  });
}

/** Most rows one export gives. shortcut: the file is built in memory; stream it if a table ever passes this. */
export const EXPORT_MAX = 50_000;

/** One cell as Excel should read it: numbers as numbers, yes/no in the column's words, the rest as text. */
function cellValue(c: ColumnDef, v: Row[string] | undefined): string | number {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? c.words?.[0] || "Yes" : c.words?.[1] || "No";
  return v;
}

/** The sheet as rows of cells: the shown columns' labels, then one line per row, in table order. */
export const sheetRows = (columns: ColumnDef[], rows: Row[]): (string | number)[][] => {
  const shown = columns.filter((c) => !c.hidden);
  return [shown.map((c) => c.label), ...rows.map((r) => shown.map((c) => cellValue(c, r[c.key])))];
};

/** Every row under the current search, filters and sort, as an .xlsx download (laser-tender components/FilterTable.tsx:63-68 "Export to Excel"). */
export function handleExport(table: string, sp: URLSearchParams, deps: TableDeps): Promise<Response> {
  return guarded(table, deps, async (def) => {
    const params = { ...parseTableParams(def, sp), page: 1, size: EXPORT_MAX };
    const { rows } = await deps.fetchRows(def, params, await deps.env());
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows(def.columns, rows)), "Data");
    const file = `${def.title.replace(/[^A-Za-z0-9 ._-]+/g, " ").trim() || def.name} ${new Date().toISOString().slice(0, 10)}.xlsx`;
    return new Response(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${file}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
