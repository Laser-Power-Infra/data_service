// The logistics views of laser-tender (its lib/logisticsData.ts), read from this app's copy of its tables: erp_snapshot (ERP
// copy) and sheet_snapshot (truck requirement sheet, key TRUCK_REQ), filled by scripts/tender-copy.ts. Same rules (logistics.ts).
import type { PrismaClient } from "../generated/prisma/client.ts";
import { addDays, bookingDeadlines, holidays, planning, preplan, readyToShip, requisitions, requisitionsByDi, scheduleOverdue, type ReadyRow, type SfgRow } from "./logistics.ts";

type Db = Pick<PrismaClient, "$queryRaw">;
type ErpTable = "oracle_open_contract" | "oracle_balance_inv_ag_di" | "oracle_balance_di_ag_ic" | "oracle_open_mc" | "oracle_hr_holiday" | "oracle_last_3_month_sale";

const erp = async (db: Db, table: ErpTable) =>
  (await db.$queryRaw<{ data: SfgRow }[]>`SELECT data FROM erp_snapshot WHERE table_name = ${table} ORDER BY row_no`).map((r) => r.data);
const offDays = async (db: Db) => holidays(await erp(db, "oracle_hr_holiday"));

/** The truck requirement sheet as last copied; null = never copied. */
async function sheetRequisitions(db: Db) {
  const rows = await db.$queryRaw<{ tab_name: string; data: Record<string, string> }[]>`
    SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name IN ('MERGE ALL REQUIREMENT', 'REQ VS FREIGHT ORDER') ORDER BY row_no`;
  const tab = (t: string) => rows.filter((r) => r.tab_name === t).map((r) => r.data);
  const merge = tab("MERGE ALL REQUIREMENT");
  return merge.length ? requisitions(merge, tab("REQ VS FREIGHT ORDER")) : null;
}

/** Today as an Indian calendar date. */
export const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

export const LOGISTICS = {
  ready: async (db: Db, today: string) => {
    const [dis, contracts, reqs, off] = [await erp(db, "oracle_balance_inv_ag_di"), await erp(db, "oracle_open_contract"), await sheetRequisitions(db), await offDays(db)];
    return readyToShip(dis, contracts, today, off, reqs ? requisitionsByDi(reqs) : undefined);
  },
  planning: async (db: Db, today: string) => planning((await sheetRequisitions(db)) ?? [], today),
  preplan: async (db: Db) => preplan(await erp(db, "oracle_balance_di_ag_ic"), await erp(db, "oracle_open_mc"), await erp(db, "oracle_open_contract")),
  deadlines: async (db: Db, today: string) => bookingDeadlines(await erp(db, "oracle_open_contract"), today, await offDays(db)),
  overdue: async (db: Db, today: string) => scheduleOverdue(await erp(db, "oracle_open_contract"), today, await erp(db, "oracle_last_3_month_sale"), await erp(db, "oracle_balance_inv_ag_di")),
  /** The gap rows of Ready to ship as saved each day (logistics_history), last 7 days, newest day first. */
  gaps: async (db: Db, today: string) =>
    (
      await db.$queryRaw<{ day: string; data: ReadyRow }[]>`
        SELECT to_char(snapshot_date, 'YYYY-MM-DD') AS day, data FROM logistics_history
        WHERE view = 'ready' AND snapshot_date > ${addDays(today, -7)}::date AND coalesce(data->>'gap', '') <> '' ORDER BY snapshot_date DESC, row_no`
    ).map((r) => ({ ...r.data, day: r.day })),
};
