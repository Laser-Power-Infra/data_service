// Phase 2: what the Material in and Steel to bobbin screens, Factory home's Not linked list and the order page read.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { knownDrumCodes, SOURCE_LABEL, type Source } from "./entry.ts";
import type { Point } from "./points.ts";

const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
export const NOT_LINKED = "Not linked";

/** Photos this person took at this point and has not saved in an entry yet (last 3 days): the entry picks up where it was left. */
export async function pendingPhotos(db: PrismaClient, point: Point, email: string) {
  return db.factoryPhoto.findMany({
    where: { point, takenBy: email, receiptId: null, coilId: null, takenAt: { gte: new Date(Date.now() - 3 * 86_400_000) } },
    orderBy: { id: "asc" },
    select: { id: true, name: true },
  });
}

/** One row per receipt line, newest first. */
export async function loadReceiptLines(db: PrismaClient, inhouse: boolean) {
  const [lines, drums] = await Promise.all([
    db.materialReceiptLine.findMany({
      where: { receipt: inhouse ? { source: "inhouse" } : { source: { in: ["intercompany", "bought"] } } },
      include: { receipt: { select: { id: true, source: true, party: true, docNo: true, docDate: true, savedAt: true, savedBy: true, _count: { select: { photos: true } } } } },
      orderBy: [{ receipt: { savedAt: "desc" } }, { seq: "asc" }],
      take: 2000,
    }),
    knownDrumCodes(db),
  ]);
  const names = await itemNames(db, lines.map((l) => l.itemCode));
  return lines.map((l) => ({
    key: String(l.id),
    receipt: String(l.receipt.id),
    saved: ist(l.receipt.savedAt),
    source: SOURCE_LABEL[l.receipt.source as Source] ?? l.receipt.source,
    party: l.receipt.party,
    docNo: l.receipt.docNo,
    docDate: day(l.receipt.docDate),
    item: l.itemText,
    erpItem: l.itemCode ? `${l.itemCode} ${names.get(l.itemCode) ?? ""}`.trim() : NOT_LINKED,
    qty: l.qty,
    unit: l.unit,
    weightKg: l.weightKg,
    lotNo: l.lotNo,
    drum: l.drumCode ? (drums.has(l.drumCode.toUpperCase()) ? l.drumCode : `${l.drumCode} (not a known drum code)`) : null,
    photos: l.receipt._count.photos,
    savedBy: l.receipt.savedBy,
  }));
}

async function itemNames(db: PrismaClient, codes: (string | null)[]) {
  const list = [...new Set(codes.filter((c): c is string => !!c))];
  if (!list.length) return new Map<string, string>();
  const items = await db.factoryItem.findMany({ where: { code: { in: list } }, select: { code: true, name: true } });
  return new Map(items.map((i) => [i.code, i.name]));
}

/** Production orders with work left whose BOM uses each item: a receipt line's automatic link to orders. */
async function ordersUsing(db: PrismaClient, codes: string[]) {
  if (!codes.length) return new Map<string, string[]>();
  const bom = await db.bomLine.findMany({ where: { materialCode: { in: codes } }, select: { sfgBom: true, materialCode: true } });
  const lines = await db.kgpOrderLine.findMany({ where: { sfgBom: { in: [...new Set(bom.map((b) => b.sfgBom))] }, balance: { gt: 0 } }, select: { sfgBom: true, prodOrder: true } });
  const byBom = new Map<string, Set<string>>();
  for (const l of lines) if (l.sfgBom) byBom.set(l.sfgBom, (byBom.get(l.sfgBom) ?? new Set()).add(l.prodOrder));
  const out = new Map<string, string[]>();
  for (const b of bom) out.set(b.materialCode, [...new Set([...(out.get(b.materialCode) ?? []), ...(byBom.get(b.sfgBom) ?? [])])].sort());
  return out;
}

export async function loadReceipt(db: PrismaClient, id: number) {
  const r = await db.materialReceipt.findUnique({ where: { id }, include: { lines: { orderBy: { seq: "asc" } }, photos: { orderBy: { id: "asc" }, select: { id: true, name: true, ocrCostUsd: true } } } });
  if (!r) return null;
  const codes = r.lines.map((l) => l.itemCode).filter((c): c is string => !!c);
  const [names, orders, drums] = await Promise.all([itemNames(db, codes), ordersUsing(db, codes), knownDrumCodes(db)]);
  return {
    ...r,
    lines: r.lines.map((l) => ({ ...l, itemName: l.itemCode ? (names.get(l.itemCode) ?? null) : null, orders: l.itemCode ? (orders.get(l.itemCode) ?? []) : [], drumKnown: l.drumCode ? drums.has(l.drumCode.toUpperCase()) : null })),
    costUsd: r.photos.reduce((a, p) => a + (p.ocrCostUsd ?? 0), 0),
  };
}

/** One row per bobbin (a coil with no bobbins yet still shows), newest coil first. */
export async function loadCoilRows(db: PrismaClient) {
  const coils = await db.steelCoil.findMany({ include: { bobbins: { orderBy: { bobbinNo: "asc" } }, _count: { select: { photos: true } } }, orderBy: { savedAt: "desc" }, take: 1000 });
  return coils.flatMap((c) => {
    const base = { coil: String(c.id), saved: ist(c.savedAt), coilNo: c.coilNo, heatNo: c.heatNo, coilKg: c.weightKg, size: c.itemText, photos: c._count.photos };
    if (!c.bobbins.length) return [{ ...base, key: `c${c.id}`, bobbinNo: null as string | null, bobbinKg: null as number | null, lot: "No bobbins yet" }];
    return c.bobbins.map((b) => ({ ...base, key: `b${b.id}`, bobbinNo: b.bobbinNo as string | null, bobbinKg: b.weightKg, lot: b.lotNo ?? NOT_LINKED }));
  });
}

export async function loadCoil(db: PrismaClient, id: number) {
  const c = await db.steelCoil.findUnique({ where: { id }, include: { bobbins: { orderBy: { bobbinNo: "asc" } }, photos: { orderBy: { id: "asc" }, select: { id: true, name: true, ocrCostUsd: true } } } });
  if (!c) return null;
  const lots = [...new Set(c.bobbins.map((b) => b.lotNo).filter((l): l is string => !!l))];
  // Orders: the production order nos written against each bobbin's spooling lot in Production Planning; a Club & Run
  // lot of the same no. also counts.
  const spoolLots = lots.length ? await db.lot.findMany({ where: { lotNo: { in: lots.map((l) => l.toUpperCase()) } } }) : [];
  const prodOrders = [...new Set(spoolLots.flatMap((l) => l.prodOrders))];
  const orders = lots.length || prodOrders.length
    ? await db.kgpOrder.findMany({ where: { OR: [{ prodOrder: { in: prodOrders } }, { lotNo: { in: lots } }] }, select: { prodOrder: true, lotNo: true, party: true, cable: true }, orderBy: { prodOrder: "asc" } })
    : [];
  return { ...c, orders, spoolLots, costUsd: c.photos.reduce((a, p) => a + (p.ocrCostUsd ?? 0), 0) };
}

/** What did not link by itself, for Factory home. */
export async function notLinked(db: PrismaClient) {
  const [lines, bobbins, drumLines, drums] = await Promise.all([
    db.materialReceiptLine.findMany({ where: { itemCode: null }, select: { id: true, itemText: true, receipt: { select: { id: true, party: true, docNo: true } } }, orderBy: { id: "desc" }, take: 200 }),
    db.coilBobbin.findMany({ where: { lotNo: null }, select: { id: true, bobbinNo: true, coil: { select: { id: true, coilNo: true } } }, orderBy: { id: "desc" }, take: 200 }),
    db.materialReceiptLine.findMany({ where: { drumCode: { not: null } }, select: { id: true, drumCode: true, receipt: { select: { id: true, party: true, docNo: true } } }, orderBy: { id: "desc" }, take: 500 }),
    knownDrumCodes(db),
  ]);
  return { lines, bobbins, drums: drumLines.filter((l) => !drums.has(l.drumCode!.toUpperCase())) };
}

/** kg received of each item in the last `days` days (receipt lines linked to the item), for the order page's materials. */
export async function receivedKg(db: PrismaClient, codes: string[], days = 30): Promise<Map<string, number>> {
  if (!codes.length) return new Map();
  const rows = await db.materialReceiptLine.groupBy({ by: ["itemCode"], where: { itemCode: { in: codes }, weightKg: { not: null }, receipt: { savedAt: { gte: new Date(Date.now() - days * 86_400_000) } } }, _sum: { weightKg: true } });
  return new Map(rows.map((r) => [r.itemCode!, r._sum.weightKg ?? 0]));
}

/** Steel coils whose bobbins went to this lot. */
/** Steel coils on the bobbins wound for this production order: spooling lots that name it, or its Club & Run lot no. */
export async function coilsForOrder(db: PrismaClient, prodOrder: string, clubLot: string | null) {
  const spool = await db.lot.findMany({ where: { prodOrders: { has: prodOrder } }, select: { lotNo: true } });
  const lots = [...spool.map((l) => l.lotNo), ...(clubLot ? [clubLot] : [])];
  if (!lots.length) return [];
  const bobbins = await db.coilBobbin.findMany({ where: { lotNo: { in: lots, mode: "insensitive" } }, include: { coil: { select: { id: true, coilNo: true, heatNo: true, itemText: true } } }, orderBy: { bobbinNo: "asc" } });
  return bobbins.map((b) => ({ key: String(b.id), coil: String(b.coil.id), coilNo: b.coil.coilNo, heatNo: b.coil.heatNo, size: b.coil.itemText, bobbinNo: b.bobbinNo, bobbinKg: b.weightKg }));
}
