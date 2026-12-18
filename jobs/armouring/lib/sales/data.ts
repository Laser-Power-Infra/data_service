// Phase 1c: what the Items pages and the order page's chain read. Server only.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { loadClub, plantToday } from "../club/load.ts";
import { loadOrders } from "../factory/data.ts";
import { mailsForOrder } from "../mail/data.ts";
import { PV_RULES, scheduleEnd } from "./pv.ts";
import { loadPvData } from "./pv-sheet.ts";
import { favourableOffer, offerDays, type PvTiming } from "./pv-timing.ts";
import { isPartChoice, OFFER_RULES_KEY, offerPlan, offerReadiness, offerRulesFrom, OWNER_WHATSAPP_KEY, whatsappFrom, type PartChoice } from "./offer-plan.ts";
import { chainOf, itemView, type Chain, type ContractLine, type ItemView, type PlantOrder } from "./status.ts";

const lineSelect = {
  contractNo: true, slno: true, party: true, poNo: true, owner: true, itemCode: true, itemName: true, um: true,
  qtyOrdered: true, qtyOffered: true, qtyInspected: true, qtyDi: true, qtyBilled: true, rateType: true, pvType: true, planSchedule: true, deliveryTerms: true,
} as const;

async function loadChain(db: PrismaClient, where?: { contractNo: string }): Promise<Chain> {
  const mcs = await db.salesMcLine.findMany({ where, select: { mcNo: true, slno: true, contractNo: true, itemCode: true, stock: true, qtyOffered: true } });
  const mcNos = [...new Set(mcs.map((m) => m.mcNo))];
  const byMc = where ? { mcNo: { in: mcNos } } : undefined;
  const [prodOrders, offers, requests, inspections] = await Promise.all([
    db.salesProdOrder.findMany({ where: where ? { OR: [{ contractNo: where.contractNo }, byMc!] } : undefined, select: { prodOrder: true, mcNo: true, contractNo: true, fgItemCode: true } }),
    db.salesOffer.findMany({ where: where ? { OR: [{ contractNo: where.contractNo }, byMc!] } : undefined }),
    db.salesOfferRequest.findMany({ where: byMc }),
    db.salesInspection.findMany({ where: byMc }),
  ]);
  return { mcs, prodOrders, offers, requests, inspections };
}

/**
 * This plant's orders by production order, and Club & Run's expected FG date of each: the day's stored snapshot, or with
 * `live` worked out now from the current plan, so a change made in the plan today shows at once.
 */
async function plantSide(db: PrismaClient, live = false) {
  const { rows } = await loadOrders(db);
  const plant = new Map<string, PlantOrder>(rows.map((r) => [r.prodOrder, { prodOrder: r.prodOrder, stage: r.stage, kmLeft: r.kmLeft }]));
  if (live) {
    const { etas } = await loadClub(db);
    return { plant, eta: new Map([...etas.values()].map((e) => [e.prodOrder, e.fgReady ? new Date(`${e.fgReady}T00:00:00Z`) : null])), etaAsOf: new Date(), live: true };
  }
  const latest = await db.clubEta.findFirst({ orderBy: { day: "desc" }, select: { day: true } });
  const etas = latest ? await db.clubEta.findMany({ where: { day: latest.day }, select: { prodOrder: true, fgReady: true } }) : [];
  return { plant, eta: new Map(etas.map((e) => [e.prodOrder, e.fgReady])), etaAsOf: latest?.day ?? null, live: false };
}

export async function lastSalesSync(db: PrismaClient) {
  return db.salesSyncRun.findFirst({ where: { ok: true }, orderBy: { id: "desc" }, select: { finishedAt: true } });
}

/** One row per open contract line, with where it stands. */
export async function loadItems(db: PrismaClient): Promise<{ items: ItemView[]; pulledAt: Date | null; today: string }> {
  const [lines, chain, side, sync] = await Promise.all([
    db.salesContractLine.findMany({ select: lineSelect, orderBy: [{ contractNo: "asc" }, { slno: "asc" }] }),
    loadChain(db),
    plantSide(db),
    lastSalesSync(db),
  ]);
  const today = plantToday();
  const items = lines.map((l: ContractLine) => itemView(l, chainOf(l, chain), side.plant, side.eta, new Date(`${today}T00:00:00Z`)));
  return { items, pulledAt: sync?.finishedAt ?? null, today };
}

/** One contract line with its whole chain, for the item page. */
export async function loadItem(db: PrismaClient, contractNo: string, slno: number) {
  const line = await db.salesContractLine.findUnique({ where: { contractNo_slno: { contractNo, slno } } });
  if (!line) return null;
  const [chainAll, side] = await Promise.all([loadChain(db, { contractNo }), plantSide(db)]);
  const chain = chainOf(line, chainAll);
  const [mcDetail, mails] = await Promise.all([
    db.salesMcLine.findMany({ where: { mcNo: { in: chain.mcs.map((m) => m.mcNo) }, itemCode: line.itemCode }, orderBy: [{ mcNo: "asc" }, { slno: "asc" }] }),
    // Order-copy mails (phase 1b) traced to any of its production orders.
    Promise.all([...new Set(chain.prodOrders.map((p) => p.prodOrder))].map((o) => mailsForOrder(db, o))).then((ms) => [...new Map(ms.flat().map((m) => [m.url, m])).values()]),
  ]);
  return { line, chain, mcDetail, mails, view: itemView(line, chain, side.plant, side.eta, new Date(`${plantToday()}T00:00:00Z`)), plant: side.plant };
}

/** The contract lines a production order was made for (the backward chain on the order page). */
export async function itemsForOrder(db: PrismaClient, prodOrder: string) {
  const links = await db.salesProdOrder.findMany({ where: { prodOrder } });
  if (!links.length) return [];
  const contractNos = [...new Set(links.map((l) => l.contractNo).filter(Boolean))];
  const mcNos = [...new Set(links.map((l) => l.mcNo))];
  const mcs = await db.salesMcLine.findMany({ where: { mcNo: { in: mcNos } }, select: { contractNo: true } });
  const all = [...new Set([...contractNos, ...mcs.map((m) => m.contractNo).filter((c): c is string => !!c)])];
  const fg = new Set(links.map((l) => l.fgItemCode));
  const lines = await db.salesContractLine.findMany({ where: { contractNo: { in: all } }, orderBy: [{ contractNo: "asc" }, { slno: "asc" }] });
  return lines.filter((l) => fg.has(l.itemCode)).map((l) => ({ ...l, mcNos: links.filter((k) => k.fgItemCode === l.itemCode).map((k) => k.mcNo) }));
}

/** Today's inspection offers to raise, per contract (lib/sales/offer-plan.ts). */
export async function loadOfferPlan(db: PrismaClient, livePlan = false) {
  const [lines, chain, mcs, side, sync, saved, picks, pvData, waivers, entries, armour, wa] = await Promise.all([
    db.salesContractLine.findMany({ select: { ...lineSelect, rate: true }, orderBy: [{ contractNo: "asc" }, { slno: "asc" }] }),
    loadChain(db),
    db.salesMcLine.findMany({ select: { mcNo: true, slno: true, contractNo: true, itemCode: true, qty: true, qtyOffered: true, qtyBilled: true, stock: true } }),
    plantSide(db, livePlan),
    lastSalesSync(db),
    db.setting.findUnique({ where: { key: OFFER_RULES_KEY } }),
    db.offerPartChoice.findMany(),
    loadPvData(db),
    db.offerLineInspection.findMany(),
    db.offerEntry.findMany({ orderBy: { raisedAt: "desc" }, take: 500 }),
    db.kgpOrderLine.findMany({ where: { stage: "ARMOURING", doneQty: { gt: 0 } }, select: { prodOrder: true }, distinct: ["prodOrder"] }),
    db.setting.findUnique({ where: { key: OWNER_WHATSAPP_KEY } }),
  ]);
  // An offer raised here counts against its line until an ERP copy taken after it was raised (which then shows it).
  const erpAt = sync?.finishedAt ?? new Date(0);
  const raised = new Map<string, number>();
  for (const e of entries) if (!e.cancelledAt && e.raisedAt > erpAt) raised.set(`${e.contractNo}_${e.slno}`, (raised.get(`${e.contractNo}_${e.slno}`) ?? 0) + e.qty);
  const choices = new Map<string, PartChoice>(picks.filter((p) => isPartChoice(p.choice)).map((p) => [`${p.contractNo}_${p.slno}`, p.choice as PartChoice]));
  const rules = offerRulesFrom(saved?.value);
  const today = plantToday();
  const day = new Date(`${today}T00:00:00Z`);
  // PV code date rules: the sheet's map, else the ones known in code.
  const dateRules = pvData?.rules.length ? pvData.rules : Object.entries(PV_RULES).flatMap(([code, r]) => (r.offsetDays === null ? [] : [{ code, event: r.event, days: r.offsetDays }]));
  // The favourable PV offer date of a variable-price line, counted from the date its qty is ready.
  const byId = new Map(lines.map((l) => [`${l.contractNo}_${l.slno}`, l]));
  const pvAt = (id: string, from: Date): PvTiming | null => {
    const l = byId.get(id);
    if (!l || !pvData || !/^VARIABLE$/i.test(l.rateType ?? "")) return null;
    const days = offerDays(l.pvType, dateRules);
    const rows = pvData.lines.filter((p) => p.contractNo === l.contractNo && p.itemCode === l.itemCode);
    const row = rows.find((p) => !p.offered) ?? rows[0];
    return days === null || !row ? null : favourableOffer(row, pvData.index, days, from, scheduleEnd(l.planSchedule, l.deliveryTerms));
  };
  return {
    contracts: offerPlan(lines, chain, mcs, side.plant, side.eta, day, rules, choices, pvAt, {
      armoured: new Set(armour.map((a) => a.prodOrder)),
      raised,
      waived: new Set(waivers.map((w) => `${w.contractNo}_${w.slno}`)),
    }),
    entries: entries.map((e) => ({ ...e, inErp: !e.cancelledAt && e.raisedAt <= erpAt })),
    readiness: offerReadiness(lines, chain, mcs, side.plant, side.eta, day),
    whatsapp: whatsappFrom(wa?.value),
    owners: [...new Set(lines.map((l) => l.owner).filter((o): o is string => !!o))].sort(),
    pvPulledAt: pvData?.pulledAt ?? null,
    plan: { live: side.live, asOf: side.etaAsOf },
    rules,
    rulesSaved: saved ? { by: saved.updatedBy, at: saved.updatedAt } : null,
    today,
    inspectionDay: new Date(day.getTime() + rules.callLeadDays * 86_400_000).toISOString().slice(0, 10),
    pulledAt: sync?.finishedAt ?? null,
  };
}
