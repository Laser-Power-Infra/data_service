// Factory part, phase 1: what the Factory pages read. Server only. Orders and stages come from the tables the sync
// already fills (Club & Run orders, SFG order lines, BOM, RM stock); drawings from factory_drawings.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { receivedKg } from "./entry-data.ts";
import { currentStage, drawingsFor, kmLeft, stageBar, type Drawing, type Line } from "./stages.ts";

const lineSelect = { prodOrder: true, stage: true, sfgItem: true, sfgCode: true, netQty: true, doneQty: true, balance: true, sfgBom: true, fgItemCode: true, pulledAt: true } as const;

export type OrderRow = {
  prodOrder: string;
  party: string;
  cable: string;
  size: number | null;
  cores: number | null;
  insulation: string;
  lot: string;
  stage: string;
  kmLeft: number;
  drawing: string;
  /** Whether an order-copy mail is traced to this order (phase 1b). */
  orderCopy: string;
};

/** One row per Club & Run order: where it is in the stage bar and whether a drawing is linked. */
export async function loadOrders(db: PrismaClient): Promise<{ rows: OrderRow[]; pulledAt: Date | null }> {
  const [orders, lines, drawings, mailLinks] = await Promise.all([
    db.kgpOrder.findMany({ select: { prodOrder: true, party: true, cable: true, sizeSqmm: true, cores: true, insulation: true, lotNo: true } }),
    db.kgpOrderLine.findMany({ select: lineSelect }),
    loadDrawings(db),
    db.orderMailLink.findMany({ select: { prodOrder: true }, distinct: ["prodOrder"] }),
  ]);
  const withMail = new Set(mailLinks.map((l) => l.prodOrder));
  const byOrder = new Map<string, Line[]>();
  for (const l of lines) byOrder.set(l.prodOrder, [...(byOrder.get(l.prodOrder) ?? []), l]);
  const pulledAt = lines.reduce<Date | null>((a, l) => (l.pulledAt && (!a || l.pulledAt > a) ? l.pulledAt : a), null);
  const rows = orders.map((o): OrderRow => {
    const ls = byOrder.get(o.prodOrder) ?? [];
    const bar = stageBar(ls);
    const linked = drawingsFor({ cable: o.cable, fgItemCodes: fgCodes(ls) }, drawings);
    return {
      prodOrder: o.prodOrder,
      party: o.party ?? "",
      cable: o.cable ?? "",
      size: o.sizeSqmm,
      cores: o.cores,
      insulation: o.insulation ?? "",
      lot: o.lotNo ?? "",
      stage: currentStage(bar),
      kmLeft: kmLeft(bar),
      drawing: linked.length ? "Linked" : "No drawing",
      orderCopy: withMail.has(o.prodOrder) ? "Found" : "Not found",
    };
  });
  return { rows, pulledAt };
}

const fgCodes = (ls: Line[]) => [...new Set(ls.map((l) => l.fgItemCode).filter((c): c is string => !!c))];

export async function loadDrawings(db: PrismaClient): Promise<(Drawing & { addedBy: string; addedAt: Date })[]> {
  return db.factoryDrawing.findMany({ orderBy: { title: "asc" } });
}

export type Material = { code: string; name: string; kgPerKm: number; needKg: number; stockKg: number | null; receivedKg: number | null };

/** One order: its Club & Run row, SFG lines, stage bar, linked drawings and the raw materials its BOM still needs. */
export async function loadOrder(db: PrismaClient, prodOrder: string) {
  const [order, lines, drawings] = await Promise.all([
    db.kgpOrder.findUnique({ where: { prodOrder } }),
    db.kgpOrderLine.findMany({ where: { prodOrder }, select: lineSelect, orderBy: [{ stage: "asc" }, { sfgCode: "asc" }] }),
    loadDrawings(db),
  ]);
  if (!order) return null;
  const bar = stageBar(lines);
  const boms = [...new Set(lines.filter((l) => l.sfgBom && l.balance > 0).map((l) => l.sfgBom!))];
  const bomLines = boms.length ? await db.bomLine.findMany({ where: { sfgBom: { in: boms } } }) : [];
  const stock = bomLines.length ? await db.rmStock.findMany({ where: { itemCode: { in: [...new Set(bomLines.map((b) => b.materialCode))] } } }) : [];
  const stockOf = new Map(stock.map((s) => [s.itemCode, s.qtyForPlanning]));
  // kg still needed = kg per km of each BOM line × km left on the SFG lines that use that BOM.
  const need = new Map<string, Material>();
  for (const l of lines) {
    if (!l.sfgBom || l.balance <= 0) continue;
    for (const b of bomLines.filter((x) => x.sfgBom === l.sfgBom)) {
      const m = need.get(b.materialCode) ?? { code: b.materialCode, name: b.material, kgPerKm: b.kgPerKm, needKg: 0, stockKg: stockOf.get(b.materialCode) ?? null, receivedKg: null };
      m.needKg += b.kgPerKm * l.balance;
      need.set(b.materialCode, m);
    }
  }
  // Phase 2: kg received in the last 30 days through Material in, by the same item code.
  const received = await receivedKg(db, [...need.keys()]);
  const materials = [...need.values()].map((m) => ({ ...m, needKg: Math.round(m.needKg), receivedKg: received.get(m.code) ?? null })).sort((a, b) => b.needKg - a.needKg);
  return {
    order,
    bar,
    current: currentStage(bar),
    kmLeft: kmLeft(bar),
    drawings: drawingsFor({ cable: order.cable, fgItemCodes: fgCodes(lines) }, drawings),
    materials,
    pulledAt: lines.reduce<Date | null>((a, l) => (l.pulledAt && (!a || l.pulledAt > a) ? l.pulledAt : a), null),
  };
}

/** The values a drawing can be matched on, to offer while typing (FG item codes in SFG, cable names in Club & Run). */
export async function matchValues(db: PrismaClient) {
  const [fg, cable] = await Promise.all([
    db.kgpOrderLine.findMany({ where: { fgItemCode: { not: null } }, select: { fgItemCode: true }, distinct: ["fgItemCode"] }),
    db.kgpOrder.findMany({ where: { cable: { not: null } }, select: { cable: true }, distinct: ["cable"] }),
  ]);
  return { fg_item: fg.map((r) => r.fgItemCode!).sort(), cable: cable.map((r) => r.cable!).sort() };
}

/** For each drawing, how many orders it links to now. */
export async function drawingOrderCounts(db: PrismaClient, drawings: Drawing[]): Promise<Map<number, number>> {
  const [orders, lines] = await Promise.all([
    db.kgpOrder.findMany({ select: { prodOrder: true, cable: true } }),
    db.kgpOrderLine.findMany({ where: { fgItemCode: { not: null } }, select: { prodOrder: true, fgItemCode: true }, distinct: ["prodOrder", "fgItemCode"] }),
  ]);
  const fg = new Map<string, string[]>();
  for (const l of lines) fg.set(l.prodOrder, [...(fg.get(l.prodOrder) ?? []), l.fgItemCode!]);
  const counts = new Map(drawings.map((d) => [d.id, 0]));
  for (const o of orders) for (const d of drawingsFor({ cable: o.cable, fgItemCodes: fg.get(o.prodOrder) ?? [] }, drawings)) counts.set(d.id, (counts.get(d.id) ?? 0) + 1);
  return counts;
}
