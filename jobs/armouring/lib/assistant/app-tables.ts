// The whole app for the assistant (Puja, 16-Dec-26: "the chatbot should be trained not just for production but for all"):
// any shared table of the app (enquiries, item lines, costing, quotations, follow-ups, GTP / CSD, tenders, contracts, MC,
// inspection, dispatch, masters, marketing, EXIM ...) read through the same definitions and access rules as the screens.
import { auth } from "@/auth";
import { canReadTable } from "@/lib/access/pages";
import { getTableEnv } from "@/lib/dashboard/data";
import { TABLES, type TableDef } from "@/lib/tables/defs";
import { mayRead } from "@/lib/tables/handlers";
import { parseTableParams } from "@/lib/tables/params";
import { fetchRows } from "@/lib/tables/query";

const all = () => Object.values(TABLES as unknown as Record<string, TableDef>);

/** Every table the asker may read: name, title, columns (key: label). */
export async function listAppTables(role: () => Promise<string | null>, find?: string) {
  const user = (await auth())?.user;
  const out: { name: string; title: string; columns: string }[] = [];
  for (const d of all()) {
    if (!canReadTable(user, d.name) || !(await mayRead(d, role))) continue;
    const title = String((d as { title?: string }).title ?? d.name);
    if (find && !`${d.name} ${title}`.toLowerCase().includes(find.toLowerCase())) continue;
    const cols = (d as { columns?: { key: string; label: string; hidden?: boolean }[] }).columns ?? [];
    out.push({ name: d.name, title, columns: cols.filter((c) => !c.hidden).map((c) => `${c.key}: ${c.label}`).join("; ") });
  }
  return out;
}

/** Rows of one table: exact-value filters (f), "contains" text (t), date / number ranges (ge / le), sort, at most 50 rows. */
export async function readAppTable(role: () => Promise<string | null>, a: { name: string; filters?: Record<string, string[]>; contains?: Record<string, string>; from?: Record<string, string>; to?: Record<string, string>; sort?: string; dir?: "asc" | "desc"; limit?: number }) {
  const def = all().find((d) => d.name === a.name);
  if (!def) return { error: `No table ${a.name}: call list_app_tables first` };
  if (!canReadTable((await auth())?.user, def.name) || !(await mayRead(def, role))) return { error: "Not allowed to read this table" };
  const sp = new URLSearchParams({ page: "1", size: String(Math.min(Math.max(a.limit ?? 20, 1), 50)), machine: "FLOW" });
  if (a.sort) { sp.set("sort", a.sort); sp.set("dir", a.dir ?? "desc"); }
  for (const [k, vs] of Object.entries(a.filters ?? {})) for (const v of vs) sp.append(`f.${k}`, v);
  for (const [k, v] of Object.entries(a.contains ?? {})) sp.set(`t.${k}`, v);
  for (const [k, v] of Object.entries(a.from ?? {})) sp.set(`ge.${k}`, v);
  for (const [k, v] of Object.entries(a.to ?? {})) sp.set(`le.${k}`, v);
  const p = parseTableParams(def, sp);
  const r = await fetchRows(def, p, await getTableEnv("FLOW"));
  return { table: a.name, total: r.total, shown: r.rows.length, rows: r.rows, ...(r.stats ? { stats: r.stats } : {}) };
}
