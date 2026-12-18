// Drum indents are made by the system, never by hand (Puja, 12-Dec-26): whatever the plan still has to arrange for a
// flange (requirement board, "Still to arrange") becomes one indent per plant and flange, sent for approval (Sanjay /
// Sambhu). Until it is approved the indent follows the plan: its quantity is updated when the plan changes and it is
// withdrawn when nothing is left to arrange. Once approved it is an open requisition like any other and counts as
// supply. Runs after every card version and every ERP stock sync. Every change is logged in dp_changes.
import type { BoardRow } from "./netting.ts";
import type { DpPlant } from "./settings.ts";

export const AUTO_SOURCE = "auto";
export const AUTO_BY = "System (drum plan)";

type Pending = { reqNo: number; itemCode: string | null; qty: number };
export type AutoPlan = {
  create: { itemCode: string; name: string; qty: number; remarks: string | null }[];
  update: { reqNo: number; qty: number; was: number; remarks: string | null }[];
  withdraw: { reqNo: number; qty: number }[];
};

const remarksOf = (r: BoardRow) => (r.needBy ? `Needed by ${r.needBy}; order by ${r.orderBy ?? "–"} (first drum ready by ${r.readyBy ?? "–"})` : null);

/** What to do with the indents awaiting approval, given the board (which leaves those indents out of supply). Pure. */
export function autoPlan(rows: BoardRow[], pending: Pending[]): AutoPlan {
  const plan: AutoPlan = { create: [], update: [], withdraw: [] };
  const left = new Map<string, Pending[]>();
  for (const p of pending) left.set(p.itemCode ?? "", [...(left.get(p.itemCode ?? "") ?? []), p]);
  for (const r of rows) {
    const qty = Math.ceil(r.purchase - 1e-9);
    const mine = left.get(r.code) ?? [];
    left.delete(r.code);
    const [keep, ...extra] = mine.sort((a, b) => a.reqNo - b.reqNo);
    for (const e of extra) plan.withdraw.push({ reqNo: e.reqNo, qty: e.qty });
    if (qty <= 0) {
      if (keep) plan.withdraw.push({ reqNo: keep.reqNo, qty: keep.qty });
    } else if (!keep) plan.create.push({ itemCode: r.code, name: r.name, qty, remarks: remarksOf(r) });
    else if (keep.qty !== qty) plan.update.push({ reqNo: keep.reqNo, qty, was: keep.qty, remarks: remarksOf(r) });
  }
  // Flanges no longer on the board at all.
  for (const ps of left.values()) for (const p of ps) plan.withdraw.push({ reqNo: p.reqNo, qty: p.qty });
  return plan;
}

/** Raises, updates and withdraws the system indents of one plant. */
export async function raiseAutoIndents(plant: DpPlant, now = new Date()) {
  const { dbFor } = await import("../db.ts");
  const { loadBoard } = await import("./data.ts");
  const db = dbFor("kgp");
  const board = await loadBoard(plant);
  const pending = await db.dpRequisition.findMany({ where: { plant, source: AUTO_SOURCE, approval: null }, select: { reqNo: true, itemCode: true, qty: true } });
  const plan = autoPlan(board.rows, pending);
  const log = (key: number, field: string, oldValue: string | null, newValue: string | null) => db.dpChange.create({ data: { by: AUTO_BY, tbl: "requisition", key: String(key), field, oldValue, newValue } });
  let next = ((await db.dpRequisition.aggregate({ _max: { reqNo: true } }))._max.reqNo ?? 0) + 1;
  for (const c of plan.create) {
    const reqNo = next++;
    await db.dpRequisition.create({ data: { reqNo, date: now, requester: AUTO_BY, plant, itemText: c.name, itemCode: c.itemCode, qty: c.qty, planBacked: true, remarks: c.remarks, source: AUTO_SOURCE, createdBy: AUTO_BY } });
    await log(reqNo, "raised for approval", null, `${c.qty} × ${c.name}`);
  }
  for (const u of plan.update) {
    await db.dpRequisition.update({ where: { reqNo: u.reqNo }, data: { qty: u.qty, remarks: u.remarks } });
    await log(u.reqNo, "qty (plan changed)", String(u.was), String(u.qty));
  }
  for (const w of plan.withdraw) {
    await db.dpRequisition.update({ where: { reqNo: w.reqNo }, data: { approval: "CANCELLED", approvedBy: AUTO_BY, approvedAt: now, reason: "Withdrawn: no longer needed by the plan" } });
    await log(w.reqNo, "withdrawn (plan changed)", String(w.qty), null);
  }
  return { plant, raised: plan.create.length, updated: plan.update.length, withdrawn: plan.withdraw.length };
}

/** Both plants; never throws (a failure is returned, the caller's own work stands). */
export async function raiseAllAutoIndents() {
  const out: string[] = [];
  for (const p of ["kgp", "dhulagori"] as const) {
    try {
      const r = await raiseAutoIndents(p);
      out.push(`${p}: ${r.raised} raised, ${r.updated} updated, ${r.withdrawn} withdrawn`);
    } catch (e) {
      out.push(`${p}: drum indents not raised – ${(e as Error).message}`);
    }
  }
  return out.join("; ");
}
