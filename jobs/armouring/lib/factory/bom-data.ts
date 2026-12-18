// BOM checks for the pages: every production order with work left, or one order.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { checkOrder, type BomCheck } from "./bom-check.ts";

const group = <T, V>(rows: T[], k: (r: T) => string, v: (r: T) => V) => {
  const m = new Map<string, V[]>();
  for (const r of rows) m.set(k(r), [...(m.get(k(r)) ?? []), v(r)]);
  return m;
};

export async function loadBomChecks(db: PrismaClient, prodOrder?: string): Promise<BomCheck[]> {
  const lines = await db.kgpOrderLine.findMany({ where: prodOrder ? { prodOrder } : undefined, select: { prodOrder: true, stage: true, sfgCode: true, sfgBom: true, fgItemCode: true, contractNo: true, netQty: true } });
  const chainIds = [...new Set(lines.map((l) => l.sfgBom).filter((b): b is string => !!b))];
  const [mcBoms, map, nonChain, chain] = await Promise.all([
    db.mcBom.findMany(),
    db.bomChainMap.findMany(),
    db.nonChainBomLine.findMany(),
    db.bomLine.findMany({ where: { sfgBom: { in: chainIds } } }),
  ]);
  const mcBomOf = new Map(mcBoms.map((b) => [`${b.contractNo}|${b.itemCode}`, b]));
  const chainOf = group(map, (m) => m.mrpBom, (m) => m.prodBom);
  const nonChainBoms = group(nonChain, (b) => b.bomId, (b) => ({ bom: b.bomId, materialCode: b.materialCode, material: b.material, qty: b.qty, um: b.um }));
  const chainBoms = group(chain, (b) => b.sfgBom, (b) => ({ bom: b.sfgBom, materialCode: b.materialCode, material: b.material, qty: b.kgPerKm }));
  const byOrder = group(lines, (l) => l.prodOrder, (l) => l);
  return [...byOrder.values()].flatMap((ls) => checkOrder(ls, mcBomOf, chainOf, nonChainBoms, chainBoms) ?? []).sort((a, b) => a.prodOrder.localeCompare(b.prodOrder));
}

/** Changes logged in the MC-stage BOM of these contract items, newest first. */
export async function bomChangesFor(db: PrismaClient, keys: { contractNo: string; itemCode: string }[]) {
  if (!keys.length) return [];
  return db.mcBomChange.findMany({ where: { OR: keys }, orderBy: { at: "desc" } });
}
