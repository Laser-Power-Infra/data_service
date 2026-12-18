// Where each ordered item stands, for the marketing view: one contract line, its MCs, production orders, inspection
// offers and requests, worked out from the ERP copy (lib/sales/sync.ts), the plant's stage bar and Club & Run's ready dates.
import { pvAdvice, scheduleEnd, ymd } from "./pv.ts";

export type ContractLine = {
  contractNo: string; slno: number; party: string | null; poNo: string | null; owner: string | null; itemCode: string; itemName: string | null; um: string | null;
  qtyOrdered: number; qtyOffered: number; qtyInspected: number; qtyDi: number; qtyBilled: number;
  rateType: string | null; pvType: string | null; planSchedule: string | null; deliveryTerms: string | null;
};
export type McLine = { mcNo: string; slno: number; contractNo: string | null; itemCode: string; stock: number; qtyOffered?: number };
export type ProdLink = { prodOrder: string; mcNo: string; contractNo: string; fgItemCode: string };
export type Offer = { offerNo: string; slno: number; offerDate: Date | null; proposeDate: Date | null; mcNo: string | null; contractNo: string | null; contractSlno: number | null; itemCode: string; qtyOffered: number; qtyInspected: number; qtyBalance: number };
export type Request = { reqId: string; mcNo: string; itemCode: string; qty: number; proposeDate: Date | null; requestedAt: Date | null };
export type Inspection = { inspectionNo: string; mcNo: string | null; itemCode: string; qtyDiPending: number };
export type PlantOrder = { prodOrder: string; stage: string; kmLeft: number };

export const ITEM_STATUS = ["Supplied", "Inspected, DI pending", "Offered for inspection", "Call requested", "In production", "In stock", "Produced, not offered", "Production order, no stage", "No production order"] as const;
export type ItemStatus = (typeof ITEM_STATUS)[number];

export const READY = ["Offered", "In stock", "Ready by call", "Late", "No ready date", "Stock short", "No call planned"] as const;
export type Ready = (typeof READY)[number];
export const READY_TONE: Record<Ready, "good" | "warning" | "critical" | "neutral"> = {
  Offered: "good", "In stock": "good", "Ready by call": "good", Late: "critical", "No ready date": "warning", "Stock short": "critical", "No call planned": "neutral",
};

export type Chain = { mcs: McLine[]; prodOrders: ProdLink[]; offers: Offer[]; requests: Request[]; inspections: Inspection[] };

/** Everything that hangs off one contract line. Links by contract no. first, else by its MCs and the item code. */
export function chainOf(line: ContractLine, all: Chain): Chain {
  const mcs = all.mcs.filter((m) => m.contractNo === line.contractNo && m.itemCode === line.itemCode);
  const mcNos = new Set(mcs.map((m) => m.mcNo));
  const viaMc = (mcNo: string | null, itemCode: string) => !!mcNo && mcNos.has(mcNo) && itemCode === line.itemCode;
  return {
    mcs,
    prodOrders: dedupe(all.prodOrders.filter((p) => p.fgItemCode === line.itemCode && (p.contractNo === line.contractNo || mcNos.has(p.mcNo))), (p) => p.prodOrder),
    offers: all.offers.filter((o) => (o.contractNo === line.contractNo && o.contractSlno === line.slno) || (!o.contractNo && viaMc(o.mcNo, o.itemCode))),
    requests: all.requests.filter((r) => viaMc(r.mcNo, r.itemCode)),
    inspections: all.inspections.filter((i) => viaMc(i.mcNo, i.itemCode)),
  };
}

const dedupe = <T,>(xs: T[], k: (x: T) => string) => [...new Map(xs.map((x) => [k(x), x])).values()];
const DAY = 86_400_000;
const EPS = 0.001;

export type ItemView = {
  id: string;
  contract: string;
  owner: string | null;
  party: string | null;
  poNo: string | null;
  item: string;
  um: string | null;
  ordered: number;
  toSupply: number;
  status: ItemStatus;
  stage: string | null;
  kmLeft: number | null;
  stock: number;
  nextCall: string | null;
  callFrom: string | null;
  ready: Ready;
  readyNote: string;
  pv: string;
  pvText: string;
  pvCheck: boolean;
  scheduleEnd: string | null;
  prodOrders: string[];
};

/** "S426Y-00179" + 2 → "S426Y-00179_2": the item page's address. */
export const itemId = (contractNo: string, slno: number) => `${contractNo}_${slno}`;
export function parseItemId(id: string): { contractNo: string; slno: number } | null {
  const m = /^(.+)_(\d+)$/.exec(id);
  return m ? { contractNo: m[1], slno: Number(m[2]) } : null;
}

export function itemView(line: ContractLine, chain: Chain, plant: Map<string, PlantOrder>, eta: Map<string, Date | null>, today: Date): ItemView {
  const toSupply = Math.max(0, line.qtyOrdered - line.qtyBilled);
  const stock = chain.mcs.reduce((a, m) => a + m.stock, 0);
  const mine = chain.prodOrders.map((p) => plant.get(p.prodOrder)).filter((o): o is PlantOrder => !!o);
  const working = mine.filter((o) => o.kmLeft > EPS);
  const kmLeft = mine.length ? working.reduce((a, o) => a + o.kmLeft, 0) : null;
  // The stage of the order with most work left.
  const stage = working.length ? working.reduce((a, o) => (o.kmLeft > a.kmLeft ? o : a)).stage : mine.length ? "All stages done" : null;

  const openOffers = chain.offers.filter((o) => o.qtyBalance > EPS);
  // The contract's offered count can lag its MCs (S426Y-00221): take the most of the two.
  const offered = Math.max(line.qtyOffered, line.qtyInspected, line.qtyDi, line.qtyBilled, chain.mcs.reduce((a, m) => a + (m.qtyOffered ?? 0), 0));
  const toOffer = line.qtyOrdered - offered > EPS;
  // A request is a plan: one whose date is more than a week gone is stale (an offer has it now, or it was dropped).
  const fresh = new Date(today.getTime() - 7 * DAY);
  const requests = toOffer ? chain.requests.filter((r) => r.proposeDate && r.proposeDate >= fresh) : [];
  const calls = [
    ...openOffers.map((o) => ({ date: o.proposeDate ?? o.offerDate, offerDate: o.offerDate, from: `Offer ${o.offerNo}`, offered: true, qty: o.qtyBalance })),
    ...requests.map((r) => ({ date: r.proposeDate, offerDate: r.proposeDate, from: "Request", offered: false, qty: r.qty })),
  ].filter((c) => c.date) as { date: Date; offerDate: Date | null; from: string; offered: boolean; qty: number }[];
  const call = calls.sort((a, b) => a.date.getTime() - b.date.getTime())[0] ?? null;

  let status: ItemStatus;
  if (toSupply <= EPS) status = "Supplied";
  else if (chain.inspections.some((i) => i.qtyDiPending > EPS)) status = "Inspected, DI pending";
  else if (openOffers.length) status = "Offered for inspection";
  else if (requests.length) status = "Call requested";
  else if (working.length) status = "In production";
  else if (stock > EPS) status = "In stock";
  else if (mine.length) status = "Produced, not offered";
  else if (chain.prodOrders.length) status = "Production order, no stage";
  else status = "No production order";

  let ready: Ready;
  let readyNote: string;
  if (!call) [ready, readyNote] = ["No call planned", "No inspection offer or request in the ERP for this item."];
  else if (call.offered) [ready, readyNote] = ["Offered", `Already offered for inspection (${call.from}).`];
  else if (stock + EPS >= call.qty) [ready, readyNote] = ["In stock", `Stock on its MCs (${stock.toFixed(3)}) covers the ${call.qty} requested.`];
  else if (!working.length && chain.prodOrders.some((p) => !plant.has(p.prodOrder)))
    [ready, readyNote] = ["No ready date", `Stock ${stock.toFixed(3)} is short of the ${call.qty} requested; its production orders are not in this plant's plan, so there is no ready date.`];
  else if (!working.length) [ready, readyNote] = ["Stock short", `Requested ${call.qty}, stock ${stock.toFixed(3)}, and none of its production orders has work left.`];
  else {
    const dates = working.map((o) => eta.get(o.prodOrder) ?? null);
    if (dates.some((d) => !d)) [ready, readyNote] = ["No ready date", "Club & Run has no expected FG date for at least one of its orders."];
    else {
      const last = new Date(Math.max(...dates.map((d) => d!.getTime())));
      const late = Math.round((last.getTime() - call.date.getTime()) / DAY);
      [ready, readyNote] = late <= 0 ? ["Ready by call", `Club & Run expects it ready ${ymd(last)}.`] : ["Late", `Club & Run expects it ready ${ymd(last)}, ${late} days after the call.`];
    }
  }

  const end = scheduleEnd(line.planSchedule, line.deliveryTerms);
  // An existing offer has fixed its offer date; a request's proposed date is the planned offer date.
  const pv = pvAdvice(line, call ? (call.offerDate ?? call.date) : null, end);
  return {
    id: itemId(line.contractNo, line.slno),
    contract: `${line.contractNo} / ${line.slno}`,
    owner: line.owner,
    party: line.party,
    poNo: line.poNo,
    item: line.itemName ?? line.itemCode,
    um: line.um,
    ordered: line.qtyOrdered,
    toSupply,
    status,
    stage,
    kmLeft,
    stock,
    nextCall: call ? ymd(call.date) : null,
    callFrom: call?.from ?? null,
    ready,
    readyNote,
    pv: pv.short,
    pvText: pv.text,
    pvCheck: pv.check,
    scheduleEnd: end ? ymd(end) : null,
    prodOrders: chain.prodOrders.map((p) => p.prodOrder),
  };
}
