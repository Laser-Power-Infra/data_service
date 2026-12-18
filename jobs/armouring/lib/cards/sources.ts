// Card 1 sources: reads the Google Sheets of docs/final guide for card 1.md (sections 1–3) and stores them.
// Columns are taken by letter, as the guide gives them.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { sizeText } from "./build-drums.ts";
import { refreshClub, type SfgOrder } from "../club/club.ts";

export const SHEETS = {
  S4: { id: "1EiRA3GUfM0aI7Mp1IpPDqnK41L3PBWN-nvje7AK3dWg", name: "KHG Machines to Run Daily", ranges: ["Machines!A7:N"] },
} as const;
// S3 (Opening Stock), S8 (SFG Dashboard Data) and RM (RAW MATERIAL REQUIREMENT) are no longer read: order lines, BOM,
// drums and RM stock come from the SFG clone alone, never mixed with a sheet (user's decision, 27-Nov-26).
// S1 (the Club & Run sheet) is no longer read: its one-time sync is kept, and lots are made in the app (user, 12-Dec-26).

type Grid = unknown[][];
export type Grids = { rm: Grid; men: Grid; lines: Grid; bom: Grid; readme: string; rmReq?: Grid };

/** The Club & Run columns kept only for display; the planner never reads them. */
type LotRest = { whatClubbed: string | null; created: Date | null; orders: number | null; balanceKm: number | null; conductorPendingCoreKm: number | null; insulationPendingCoreKm: number | null; sentToPlant: boolean; status: string | null; remarks: string | null };
type OrderRest = { armour: string | null; orderDate: Date | null; approved: string | null; conductorBalCoreKm: number | null; insulationBalCoreKm: number | null; layingBalKm: number | null; innerBalKm: number | null; armouringBalKm: number | null; finishBalKm: number | null; pendingFrom: string | null; remarks: string | null; suggestedLot: string | null; mdComplete: string[] };

export type Tables = {
  lots: ({ lotNo: string; runOrder: number; approvedByMd: boolean } & Partial<LotRest>)[];
  orders: ({ prodOrder: string; mcNo: string | null; party: string | null; cable: string | null; sizeSqmm: number | null; cores: number | null; insulation: string | null; lotNo: string | null; runOrderInLot: number | null; supplyFrom: string | null } & Partial<OrderRest>)[];
  lines: { prodOrder: string; fgType: string | null; stage: string; sfgCode: string; sfgItem: string; netQty: number; doneQty: number; balance: number; scope: string | null; sfgBom: string | null; fgItemCode?: string | null; contractNo?: string | null; sfgLevel4?: string | null }[];
  /** The FG drum of each production order, from the RAW MATERIALS REQUIREMENT sheet; an order with none has no row. */
  drums: { prodOrder: string; contractNo: string; drumCode: string; drumSize: string; drumKm: number }[];
  /** One row per order in the SFG pull: what a new Club & Run order is made from. */
  sfgOrders: SfgOrder[];
  bom: { sfgBom: string; lineNo: number; materialCode: string; material: string; kgPerKm: number }[];
  rm: { itemCode: string; item: string; qtyForPlanning: number }[];
  /** Men per shift by the machine's name in S4 column A (Card 1 joins it through the rules' s4Name). */
  men: { machine: string; menPerShift: number | null; mustRunDaily: boolean }[];
  /** Set when order lines, BOM, drums and RM stock were taken from the SFG clone (clone.ts) rather than S8, RM and S3. */
  via?: string;
};

/** Reads every sheet. One error names every sheet that could not be read. */
export async function readSources(): Promise<Grids> {
  const keys = Object.keys(SHEETS) as (keyof typeof SHEETS)[];
  const got = await Promise.allSettled(keys.map((k) => batchGet(SHEETS[k].id, [...SHEETS[k].ranges])));
  const failed = keys.flatMap((k, i) => (got[i].status === "rejected" ? [`${k} "${SHEETS[k].name}" (${SHEETS[k].id}): ${(got[i] as PromiseRejectedResult).reason?.message ?? got[i]}`] : []));
  if (failed.length) throw new Error(`Cannot read ${failed.length} sheet(s) – share them with ${process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL} as Viewer:\n  ${failed.join("\n  ")}`);
  const [[men]] = got.map((g) => (g as PromiseFulfilledResult<Grid[]>).value);
  // Order lines, BOM, drums, RM stock and the pull time come from the SFG clone (load.ts).
  return { rm: [], men, lines: [], bom: [], readme: "", rmReq: [] };
}

const text = (v: unknown) => String(v ?? "").trim();
const textOrNull = (v: unknown) => text(v) || null;
/** "-" or blank is no number; commas are removed. */
const num = (v: unknown) => {
  if (typeof v === "number") return v;
  const s = text(v).replace(/,/g, "");
  return s === "" || s === "-" || !Number.isFinite(Number(s)) ? null : Number(s);
};
const yes = (v: unknown) => v === true || text(v).toUpperCase() === "TRUE";
/** A Sheets serial day (counted from 30-Dec-1899); anything else is no date. */
const day = (v: unknown) => (typeof v === "number" ? new Date(Date.UTC(1899, 11, 30 + Math.floor(v))) : null);

/**
 * Drum source update of 24-Nov-26: each production order's contract (Order lines Q) and FG item (N), from any of its
 * rows, matched to RM B + E. No contract, no RM row, or AR / AO blank: no row – the cards say the size is missing.
 */
function drumsOf(lines: Grid, rmReq: Grid): Tables["drums"] {
  const rm = new Map(rmReq.filter((r) => text(r[1])).map((r) => [`${text(r[1])}|${text(r[4])}`, r]));
  const orders = new Map(lines.filter((r) => text(r[0]) && text(r[16])).map((r) => [text(r[0]), r]));
  return [...orders].flatMap(([prodOrder, r]) => {
    const m = rm.get(`${text(r[16])}|${text(r[13])}`);
    const metres = m && num(m[40]);
    return m && text(m[43]) && metres ? [{ prodOrder, contractNo: text(r[16]), drumCode: text(m[43]), drumSize: sizeText(text(m[44])), drumKm: metres / 1000 }] : [];
  });
}

/** Sync rules of the guide, 3.2. */
export function parseSources(g: Grids): Tables {
  const has = (col: number) => (r: unknown[]) => text(r[col]) !== "";
  return {
    drums: drumsOf(g.lines, g.rmReq ?? []),
    // Lots and orders are the dashboard's own (storeSources reads them back).
    lots: [],
    orders: [],
    // The SFG pull sometimes repeats a line (same order, stage and item). One line per key; adding the copies would count it twice.
    lines: [
      ...new Map(
        g.lines.filter(has(0)).map((r) => {
          const l = { prodOrder: text(r[0]), fgType: textOrNull(r[5]), stage: text(r[7]), sfgCode: text(r[8]), sfgItem: text(r[9]), netQty: num(r[10]) ?? 0, doneQty: num(r[11]) ?? 0, balance: num(r[12]) ?? 0, scope: textOrNull(r[14]), sfgBom: textOrNull(r[15]), fgItemCode: textOrNull(r[13]), contractNo: textOrNull(r[16]) };
          return [`${l.prodOrder}|${l.stage}|${l.sfgCode}`, l] as const;
        }),
      ).values(),
    ],
    sfgOrders: [
      ...new Map(
        g.lines.filter(has(0)).map((r) => [text(r[0]), { prodOrder: text(r[0]), mcNo: textOrNull(r[1]), orderDate: day(r[2]), party: textOrNull(r[3]), fgItem: textOrNull(r[4]), approved: textOrNull(r[6]) }] as const),
      ).values(),
    ],
    bom: g.bom.filter(has(0)).map((r) => ({ sfgBom: text(r[0]), lineNo: num(r[4]) ?? 0, materialCode: text(r[5]), material: text(r[6]), kgPerKm: num(r[7]) ?? 0 })),
    rm: g.rm.filter(has(2)).map((r) => ({ itemCode: text(r[2]), item: text(r[3]), qtyForPlanning: num(r[11]) ?? 0 })),
    // Every S4 row by its name in column A; Card 1 joins it to a machine page by the rules' s4Name (guide v4, 1.4).
    // Men per shift = F; if blank, the number after "Day: mostly" in G; if neither, not known.
    men: [
      ...new Map(
        g.men.filter(has(0)).map((r) => {
          const mostly = /Day:\s*mostly\s*(\d+)/i.exec(text(r[6]));
          return [text(r[0]), { machine: text(r[0]), menPerShift: num(r[5]) ?? (mostly ? Number(mostly[1]) : null), mustRunDaily: yes(r[3]) }] as const;
        }),
      ).values(),
    ],
  };
}

/** README!B2 of S8: when the SFG pull ran, and why the cards must not be built from it (guide 3.2), if so. */
export function pullCheck(readme: string, now: Date): { pulledAt: string; problem: string | null } {
  const m = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) IST/.exec(readme);
  const pulledAt = m ? m[0] : readme.slice(0, 60);
  if (/skipped|failed/i.test(readme)) return { pulledAt, problem: `the SFG pull says "${readme}"` };
  if (!m) return { pulledAt, problem: `README!B2 carries no pull time: "${readme}"` };
  const hours = (now.getTime() - istTime(pulledAt)!.getTime()) / 3_600_000;
  return { pulledAt, problem: hours > 18 ? `Balances are older than 18 hours – card not made (SFG pull of ${pulledAt}, ${hours.toFixed(1)} h old)` : null };
}

/** "2026-11-26 14:37 IST" as a time; null when the text carries none. */
export function istTime(s: string): Date | null {
  const m = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) IST/.exec(s);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 5, +m[5] - 30)) : null;
}

/**
 * Replaces each SFG/sheet table whole and logs the sync. Club & Run lots and orders are the dashboard's own: SFG
 * refreshes their balances and adds new orders (refreshClub); nothing else touches them.
 * Returns the tables to plan from, with the dashboard's lots and orders.
 */
export async function storeSources(db: PrismaClient, t: Tables, s8PulledAt: string): Promise<Tables> {
  return db.$transaction(
    async (tx) => {
      await tx.kgpOrderLine.deleteMany();
      await tx.bomLine.deleteMany();
      await tx.rmStock.deleteMany();
      await tx.machineMen.deleteMany();
      await tx.raccoonDrum.deleteMany();
      await refreshClub(tx, t.lines, t.sfgOrders);
      const pulledAt = istTime(s8PulledAt);
      await tx.kgpOrderLine.createMany({ data: t.lines.map((l) => ({ ...l, pulledAt })) });
      await tx.bomLine.createMany({ data: t.bom });
      await tx.rmStock.createMany({ data: t.rm });
      await tx.machineMen.createMany({ data: t.men });
      await tx.raccoonDrum.createMany({ data: t.drums });
      const log = (source: string, tab: string, rows: number) => ({ source, tab, rows, ok: true, s8PulledAt });
      await tx.syncRun.createMany({
        data: [log(t.via ?? "S8", t.via ? "feed + input_api + ed-prod" : "Order lines", t.lines.length), log(t.via ?? "S8", t.via ? "BOM_RM_MASTER" : "Material per item", t.bom.length), log(t.via ?? "S3", t.via ? "RM_STOCK" : "Opening Stock", t.rm.length),log("S4", "Machines", t.men.length), log(t.via ?? "RM", t.via ? "BOM Data" : "RAW MATERIALS REQUIREMENT", t.drums.length)],
      });
      const lots = (await tx.kgpLot.findMany()).map((l) => ({ ...l, sentToPlant: l.sentToPlant ?? false }));
      return { ...t, lots, orders: await tx.kgpOrder.findMany() };
    },
    { timeout: 60_000, maxWait: 20_000 }, // maxWait: a suspended Neon database takes several seconds to wake
  );
}
