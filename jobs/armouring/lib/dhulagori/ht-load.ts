// The Poly Park HT plan as the page and its tables read it: the HT input the Poly Park sync stored from a fresh SFG read
// (A2), the lots of the Club & Run working sheet (A5; the app's own Club & Run lots until the sheet has been read), and
// the wire / strip counts the MD filled (B5).
import { dbFor } from "../db.ts";
import { plantToday, ppCounts } from "../club/load.ts";
import { PP_HT_INPUT, planHt, type HtInput, type HtPlan } from "./ht-plan.ts";
import { PP_HT_LOTS, type SheetLots } from "./lot-sheet.ts";
import { PP_KGP_TRANSFERS, type KgpTransfers } from "./kgp-transfers.ts";

/** Where the lots came from: the A5 sheet once read, else the app's Club & Run. */
export type LotSource = { kind: "sheet" | "app"; readAt: string | null; lastTry: string | null; error: string | null; skipped: string[] };
export type HtLoad = { plan: HtPlan | null; lots: { total: number; approved: number }; source: LotSource; transfers: { readAt: string | null; error: string | null }; pulledAt: string | null; input: HtInput | null };

let memo: { key: string; value: HtLoad } | null = null;

/**
 * Worked out per request from small reads; the same inputs give the same plan, kept until any of them changes. `d0`:
 * the first plan day (default the plant's today); a card made again on the same data keeps the day of that data.
 */
export async function loadHtPlan(now = new Date(), d0Of?: string, at?: Date): Promise<HtLoad> {
  const db = dbFor("dhulagori");
  const [inp, appLots, appOrders, counts, sheetRow, trRow] = await Promise.all([
    // `at`: the HT input in force then (the newest stored read taken at or before it), else the latest.
    at
      ? db.sourceSnapshot.findFirst({ where: { takenAt: { lte: at } }, orderBy: { takenAt: "desc" }, select: { data: true, takenAt: true } }).then((s) => s && { value: s.data, updatedAt: s.takenAt })
      : db.setting.findUnique({ where: { key: PP_HT_INPUT }, select: { value: true, updatedAt: true } }),
    db.kgpLot.findMany({ select: { lotNo: true, runOrder: true, approvedByMd: true } }),
    db.kgpOrder.findMany({ select: { prodOrder: true, lotNo: true, runOrderInLot: true } }),
    ppCounts(db),
    db.setting.findUnique({ where: { key: PP_HT_LOTS }, select: { value: true } }),
    db.setting.findUnique({ where: { key: PP_KGP_TRANSFERS }, select: { value: true } }),
  ]);
  const tr = (trRow?.value ?? null) as KgpTransfers | null;
    const sheet = (sheetRow?.value ?? null) as SheetLots | null;
  const fromSheet = !!sheet?.readAt;
  const lots = fromSheet ? sheet.lots : appLots;
  const orders = fromSheet ? sheet.orders : appOrders;
  const source: LotSource = { kind: fromSheet ? "sheet" : "app", readAt: sheet?.readAt ?? null, lastTry: sheet?.lastTry ?? null, error: sheet?.lastError ?? null, skipped: sheet?.skipped ?? [] };
  const d0 = d0Of ?? plantToday(now);
  const base = { source, transfers: { readAt: tr?.readAt ?? null, error: tr?.lastError ?? null }, lots: { total: lots.length, approved: lots.filter((l) => l.approvedByMd).length } };
  if (!inp) return { ...base, plan: null, pulledAt: null, input: null };
  const input = inp.value as unknown as HtInput;
  const key = JSON.stringify([inp.updatedAt, lots, orders, counts, d0, tr?.readAt]);
  if (memo?.key === key) return memo.value;
  const value: HtLoad = { ...base, pulledAt: input.pulledAt, input, plan: planHt({ input, lots, orders, counts, d0 }) };
  // J4 (MD, 15-Dec-26): Kharagpur core is taken as available; the transfer-challan feed (developer's own rule) is not used.
  memo = { key, value };
  return value;
}
