// Copies the BOM fixed at MC stage (load_bom_data, non-chain), the non-chain -> chain BOM map (load_mrp_prod_bom) and the
// non-chain BOMs' raw materials (oracle_bom_rm_master) from the SFG Data API. Read-only. Logs every change of BOM, drum or
// packing length between two syncs.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { readTable } from "../dhulagori/source.ts";
import { bomChanges, type McBomRow } from "./bom-check.ts";

type Row = Record<string, string | null>;
const t = (v: unknown) => String(v ?? "").trim();
const n = (v: unknown) => {
  const s = t(v).replace(/,/g, "");
  return s === "" || !Number.isFinite(Number(s)) ? null : Number(s);
};

export async function syncMcBoms(db: PrismaClient, read: (table: string) => Promise<Row[]> = readTable) {
  const [data, map, rm] = await Promise.all([read("load_bom_data"), read("load_mrp_prod_bom"), read("oracle_bom_rm_master")]);
  if (!data.length || !map.length || !rm.length) throw new Error("BOM tables came back empty; the old copy is kept");
  const known = new Set((await db.salesContractLine.findMany({ select: { contractNo: true }, distinct: ["contractNo"] })).map((c) => c.contractNo));
  const rows = new Map<string, McBomRow>();
  for (const r of data) {
    const contractNo = t(r.contract_no).toUpperCase(), itemCode = t(r.item_code).toUpperCase(), bomId = t(r.bom_id);
    if (!known.has(contractNo) || !itemCode || !bomId) continue;
    rows.set(`${contractNo}|${itemCode}`, { contractNo, itemCode, bomId, drumCode: t(r.drum_code) || null, drumName: t(r.drum_name) || null, packingM: n(r.packing_leanth) });
  }
  const after = [...rows.values()];
  const chain = [...new Map(map.filter((r) => t(r.fg_mrp_bom_id) && t(r.fg_prod_bom_id)).map((r) => [`${t(r.fg_mrp_bom_id)}|${t(r.fg_prod_bom_id)}`, { mrpBom: t(r.fg_mrp_bom_id), prodBom: t(r.fg_prod_bom_id) }])).values()];
  const ids = new Set(after.map((r) => r.bomId));
  const lines = [...new Map(rm.filter((r) => ids.has(t(r.BOM_ID)) && n(r.QTYUNIT) !== null).map((r) => [`${t(r.BOM_ID)}|${t(r.SLNO)}`, {
    bomId: t(r.BOM_ID), lineNo: n(r.SLNO) ?? 0, materialCode: t(r.BOM_ITEM_CODE), material: t(r.RM_NAME), qty: n(r.QTYUNIT)!, um: t(r.UM) || null,
  }])).values()];
  const pulledAt = new Date();
  const changes = await db.$transaction(async (tx) => {
    const before = await tx.mcBom.findMany();
    const found = bomChanges(before, after);
    if (found.length) await tx.mcBomChange.createMany({ data: found });
    await tx.mcBom.deleteMany({});
    await tx.mcBom.createMany({ data: after.map((r) => ({ ...r, pulledAt })) });
    await tx.bomChainMap.deleteMany({});
    await tx.bomChainMap.createMany({ data: chain });
    await tx.nonChainBomLine.deleteMany({});
    await tx.nonChainBomLine.createMany({ data: lines });
    return found.length;
  }, { timeout: 120_000 });
  return { mcBoms: after.length, chainMaps: chain.length, nonChainLines: lines.length, changes };
}
