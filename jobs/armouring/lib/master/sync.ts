import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { isoDay } from "../flow/sources/util.ts";
import { MASTER_SHEET, MASTER_TABS, type MasterTab } from "./tabs.ts";

type Cell = string | number | boolean | null;
export type ParsedTab = { headers: string[]; rows: { rowNo: number; data: Record<string, Cell> }[] };

// Day columns come from the sheet as serial days (46325); they are stored as yyyy-mm-dd. Text in them is kept as it is.
const isDayColumn = (h: string) => /DATE/i.test(h);

/** One tab's values (header row first) as rows keyed by header. Throws when a needed column is missing. Pure. */
export function parseTab(def: MasterTab, values: unknown[][]): ParsedTab {
  const headers = (values[0] ?? []).map((h) => String(h ?? "").trim());
  const missing = def.columns.filter((c) => !headers.includes(c));
  if (missing.length) throw new Error(`missing column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`);
  const rows: ParsedTab["rows"] = [];
  values.slice(1).forEach((r, i) => {
    const data: Record<string, Cell> = {};
    let any = false;
    headers.forEach((h, c) => {
      if (!h) return;
      let v = r[c] === undefined || r[c] === "" ? null : (r[c] as Cell);
      if (v !== null) any = true;
      if (typeof v === "number" && isDayColumn(h)) v = isoDay(v) ?? v;
      data[h] = typeof v === "string" ? v.trim() : v;
    });
    if (any) rows.push({ rowNo: i + 2, data });
  });
  return { headers: headers.filter(Boolean), rows };
}

export type TabResult = { key: string; ok: boolean; rows?: number; problem?: string };

/**
 * Copy every master tab into master_sheet_rows: one read of the sheet, then each tab replaced in its own transaction.
 * A tab that fails (read or columns) keeps its last good rows; the problem is saved on master_sheet_tabs.
 */
export async function syncMasterSheets(db: PrismaClient): Promise<TabResult[]> {
  const ranges = MASTER_TABS.map((t) => `'${t.tab.replace(/'/g, "''")}'`);
  const all = await batchGet(MASTER_SHEET.id, ranges);
  const out: TabResult[] = [];
  for (const [i, def] of MASTER_TABS.entries()) {
    try {
      const { headers, rows } = parseTab(def, all[i] ?? []);
      await db.$transaction(
        async (tx) => {
          await tx.masterSheetRow.deleteMany({ where: { key: def.key } });
          for (let s = 0; s < rows.length; s += 2000) {
            await tx.masterSheetRow.createMany({ data: rows.slice(s, s + 2000).map((r) => ({ key: def.key, rowNo: r.rowNo, data: r.data })) });
          }
          const state = { tab: def.tab, headers, rows: rows.length, syncedAt: new Date(), checkedAt: new Date(), problem: null };
          await tx.masterSheetTab.upsert({ where: { key: def.key }, create: { key: def.key, ...state }, update: state });
        },
        { timeout: 120_000 },
      );
      out.push({ key: def.key, ok: true, rows: rows.length });
    } catch (e) {
      const problem = (e as Error).message.slice(0, 500);
      await db.masterSheetTab.upsert({
        where: { key: def.key },
        create: { key: def.key, tab: def.tab, headers: [], checkedAt: new Date(), problem },
        update: { checkedAt: new Date(), problem },
      });
      out.push({ key: def.key, ok: false, problem });
    }
  }
  return out;
}
