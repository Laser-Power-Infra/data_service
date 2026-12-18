// Provisional actual cost of a production order, stage by stage: a started stage at its fixed FIFO cost, a stage not yet
// started at the FIFO price as on today. Cost so far = per unit × quantity done; in full = per unit × the stage quantity.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { plantToday } from "../club/load.ts";
import { loadLedger } from "./cost-sync.ts";
import { stagePerUnit, type StageMaterial } from "./fifo.ts";

export type StageCostRow = { stage: string; sfgCode: string; sfgBom: string | null; status: "Fixed" | "Provisional"; startedOn: Date | null; startedFrom: string | null; perUnit: number; doneQty: number; netQty: number; soFar: number; full: number; unpriced: string[]; materials: StageMaterial[] };

const r0 = (n: number) => Math.round(n);

export async function orderCosts(db: PrismaClient, prodOrders?: string[]) {
  const lines = await db.kgpOrderLine.findMany({ where: prodOrders ? { prodOrder: { in: prodOrders } } : undefined, orderBy: [{ prodOrder: "asc" }] });
  const [fixed, boms, ledgerData, contracts] = await Promise.all([
    db.stageCost.findMany({ where: { prodOrder: { in: [...new Set(lines.map((l) => l.prodOrder))] } } }),
    db.bomLine.findMany({ where: { sfgBom: { in: [...new Set(lines.map((l) => l.sfgBom).filter((b): b is string => !!b))] } } }),
    loadLedger(db),
    db.salesContractLine.findMany({ where: { contractNo: { in: [...new Set(lines.map((l) => l.contractNo).filter((c): c is string => !!c))] } }, select: { contractNo: true, itemCode: true, rate: true, um: true } }),
  ]);
  const today = new Date(`${plantToday()}T00:00:00Z`);
  const fixedOf = new Map(fixed.map((f) => [`${f.prodOrder}|${f.sfgCode}`, f]));
  const byOrder = new Map<string, typeof lines>();
  for (const l of lines) byOrder.set(l.prodOrder, [...(byOrder.get(l.prodOrder) ?? []), l]);
  return [...byOrder].map(([prodOrder, ls]) => {
    const stages: StageCostRow[] = ls.map((l) => {
      const f = fixedOf.get(`${l.prodOrder}|${l.sfgCode}`);
      const priced = f
        ? { perUnit: f.perUnit, materials: f.materials as StageMaterial[] }
        : stagePerUnit(boms.filter((b) => b.sfgBom === l.sfgBom).map((b) => ({ materialCode: b.materialCode, material: b.material, qty: b.kgPerKm })), l.netQty, today, ledgerData.layers, ledgerData.outs);
      return {
        stage: l.stage, sfgCode: l.sfgCode, sfgBom: l.sfgBom, status: f ? "Fixed" : "Provisional", startedOn: f?.startedOn ?? null, startedFrom: f?.startedFrom ?? null,
        perUnit: priced.perUnit, doneQty: l.doneQty, netQty: l.netQty, soFar: r0(priced.perUnit * l.doneQty), full: r0(priced.perUnit * l.netQty),
        unpriced: priced.materials.filter((m) => !m.priced).map((m) => m.code), materials: priced.materials,
      };
    });
    const fg = ls.find((l) => l.fgItemCode && l.sfgCode === l.fgItemCode);
    const sale = fg?.contractNo ? contracts.find((c) => c.contractNo === fg.contractNo && c.itemCode === fg.fgItemCode) : undefined;
    const saleValue = sale?.rate && fg ? r0(sale.rate * fg.netQty) : null;
    const full = stages.reduce((a, s) => a + s.full, 0);
    return {
      prodOrder, contractNo: fg?.contractNo ?? null, fgItemCode: fg?.fgItemCode ?? null, stages,
      soFar: stages.reduce((a, s) => a + s.soFar, 0), full, saleValue, rmShare: saleValue ? Math.round((full / saleValue) * 1000) / 10 : null,
      fixedStages: stages.filter((s) => s.status === "Fixed").length, unpriced: [...new Set(stages.flatMap((s) => s.unpriced))],
    };
  });
}
