// Drum purchase requirement board (guide 5 and phase 2): per plant and flange item, the need of the drums still to make,
// against stock here, free stock at the other plant (transfer before buying), and the open requisitions. Pure.
//   toBuy    = need − stock here − transfer in            (what the card calls "BUY")
//   purchase = toBuy − open requisition balance           (still to arrange)
//   spare    = stock + transfer + open − need             (requisitions above the current plan)
import { addDays } from "../cards/calendar.ts";
import { leadDays, type DpPlant, type DpSettings, type LeadRule } from "./settings.ts";

/** Drums still to make that need a flange; `window`: "card" = the issued card, "plan" = a known later line. */
export type NeedLine = { plant: DpPlant; flange: string; drums: number; perDrum: number; readyBy: string | null; window: "card" | "plan"; ref: string };
export type FlangeIn = { code: string; name: string; stock: Record<DpPlant, number | null> };
export type OpenReq = { reqNo: number; plant: DpPlant; flange: string; balance: number };

export type BoardRow = {
  code: string; name: string; cardNeed: number; planNeed: number; need: number;
  stock: number | null; otherStock: number | null; otherNeed: number; transferIn: number; toBuy: number;
  open: number; purchase: number; spare: number; readyBy: string | null; needBy: string | null; orderBy: string | null; leadDays: number | null;
  status: "Covered" | "Above plan" | "Short" | "Short – late" | "Short – order today" | "Stock unknown"; refs: string;
};

const other = (p: DpPlant): DpPlant => (p === "kgp" ? "dhulagori" : "kgp");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function netFlanges(plant: DpPlant, flanges: FlangeIn[], lines: NeedLine[], open: OpenReq[], o: { today: string; settings: DpSettings; rule?: (code: string) => LeadRule }): BoardRow[] {
  const rows: BoardRow[] = [];
  for (const f of flanges) {
    const mine = lines.filter((n) => n.flange === f.code && n.plant === plant);
    const theirs = lines.filter((n) => n.flange === f.code && n.plant === other(plant));
    const q = (ns: NeedLine[]) => sum(ns.map((n) => n.drums * n.perDrum));
    const cardNeed = q(mine.filter((n) => n.window === "card"));
    const planNeed = q(mine.filter((n) => n.window === "plan"));
    const need = cardNeed + planNeed;
    const openQty = sum(open.filter((r) => r.flange === f.code && r.plant === plant).map((r) => Math.max(0, r.balance)));
    if (!need && !openQty) continue;
    const stock = f.stock[plant];
    const otherStock = f.stock[other(plant)];
    const otherNeed = q(theirs);
    // Free stock at the other plant, above its own need, moves before anything is bought (guide 1, 5).
    const surplus = Math.floor(Math.max(0, (otherStock ?? 0) - otherNeed)); // whole flanges move
    const transferIn = Math.min(Math.max(0, need - (stock ?? 0)), surplus);
    const toBuy = Math.max(0, need - (stock ?? 0) - transferIn);
    const purchase = Math.max(0, toBuy - openQty);
    const spare = Math.max(0, (stock ?? 0) + transferIn + openQty - need);
    const readyBy = mine.map((n) => n.readyBy).filter((d): d is string => !!d).sort()[0] ?? null;
    const needBy = readyBy ? addDays(readyBy, -(o.settings.assemblyDays[plant] + o.settings.receiveDays)) : null;
    const lead = purchase > 0 ? leadDays(purchase, o.rule?.(f.code) ?? null, "flange", o.settings) : null;
    const orderBy = needBy && lead !== null ? addDays(needBy, -lead) : null;
    const status: BoardRow["status"] =
      !need ? (openQty ? "Above plan" : "Covered")
      : stock === null ? "Stock unknown"
      : purchase > 0 ? (orderBy && orderBy < o.today ? "Short – late" : orderBy === o.today ? "Short – order today" : "Short")
      : openQty > toBuy ? "Above plan"
      : "Covered";
    rows.push({ code: f.code, name: f.name, cardNeed, planNeed, need, stock, otherStock, otherNeed, transferIn, toBuy, open: openQty, purchase, spare, readyBy, needBy, orderBy, leadDays: lead, status, refs: [...new Set(mine.map((n) => n.ref))].join(", ") });
  }
  const rank = (r: BoardRow) => ["Short – late", "Short – order today", "Short", "Stock unknown", "Above plan", "Covered"].indexOf(r.status);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.needBy ?? "9").localeCompare(b.needBy ?? "9") || b.purchase - a.purchase);
}

/**
 * Plan-backed or extra (guide 5): open requisitions of a flange, oldest first, are plan-backed while their running
 * total stays within what the plan needs to buy; the rest is above the current plan.
 */
export function planBacked(reqs: OpenReq[], toBuy: Map<string, number>): Map<number, boolean> {
  const used = new Map<string, number>();
  const out = new Map<number, boolean>();
  for (const r of [...reqs].sort((a, b) => a.reqNo - b.reqNo)) {
    const k = `${r.plant}|${r.flange}`;
    const total = (used.get(k) ?? 0) + Math.max(0, r.balance);
    used.set(k, total);
    out.set(r.reqNo, total <= (toBuy.get(k) ?? 0) + 1e-9);
  }
  return out;
}
