// BOM at MC stage vs production. At MC stage each contract item gets a non-chain (MRP) BOM: one flat list of raw
// materials per unit of the cable. The ERP predefines a chain (production) BOM for every non-chain BOM
// (load_mrp_prod_bom); a production order is made through chain BOMs, one per stage (its SFG lines). Two checks:
//   1. the order's finished-item line uses the chain BOM predefined for its MC-stage non-chain BOM;
//   2. the weights: the non-chain BOM's materials against the order's stage BOMs rolled up per unit of the cable
//      (each stage's BOM × that stage's quantity ÷ the cable's quantity). Never a chain BOM read as a non-chain one.

export type ChainStatus = "Matches" | "Different chain BOM" | "No chain BOM mapped" | "No MC BOM";
export type MaterialDiff = { materialCode: string; material: string; mc: number; prod: number; diff: number };
export type BomCheck = {
  prodOrder: string; contractNo: string | null; fgItemCode: string | null;
  mcBom: string | null; expectedChain: string[]; orderChain: string | null; chain: ChainStatus;
  mcKg: number; prodKg: number; diffKg: number; diffPct: number | null; changed: MaterialDiff[];
  drumCode: string | null; drumName: string | null; packingM: number | null;
};

type Line = { prodOrder: string; stage: string; sfgCode: string; sfgBom: string | null; fgItemCode: string | null; contractNo: string | null; netQty: number };
type BomRow = { bom: string; materialCode: string; material: string; qty: number; um?: string | null };

/** A material counts as changed when it moves by more than 2 % of the MC figure, and by more than 0.5 per unit. */
const MOVED = (mc: number, prod: number) => Math.abs(prod - mc) > Math.max(0.5, 0.02 * Math.abs(mc));
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Weights: kg lines only (other units are listed but not added up). */
const isKg = (um?: string | null) => !um || /^kg/i.test(um.trim());

export function checkOrder(
  lines: Line[],
  mcBomOf: Map<string, { bomId: string; drumCode: string | null; drumName: string | null; packingM: number | null }>,
  chainOf: Map<string, string[]>,
  nonChain: Map<string, BomRow[]>,
  chainBoms: Map<string, BomRow[]>,
): BomCheck | null {
  const fg = lines.find((l) => l.fgItemCode && l.sfgCode === l.fgItemCode);
  if (!fg) return null;
  const mc = fg.contractNo && fg.fgItemCode ? mcBomOf.get(`${fg.contractNo}|${fg.fgItemCode}`) : undefined;
  const expectedChain = mc ? [...new Set(chainOf.get(mc.bomId) ?? [])] : [];
  const chain: ChainStatus = !mc ? "No MC BOM" : !expectedChain.length ? "No chain BOM mapped" : fg.sfgBom && expectedChain.includes(fg.sfgBom) ? "Matches" : "Different chain BOM";

  const mcQty = new Map<string, { material: string; qty: number; kg: boolean }>();
  for (const b of mc ? (nonChain.get(mc.bomId) ?? []) : []) {
    const was = mcQty.get(b.materialCode);
    mcQty.set(b.materialCode, { material: b.material, qty: (was?.qty ?? 0) + b.qty, kg: isKg(b.um) });
  }
  const prodQty = new Map<string, { material: string; qty: number; kg: boolean }>();
  if (fg.netQty > 0)
    for (const l of lines)
      for (const b of l.sfgBom ? (chainBoms.get(l.sfgBom) ?? []) : []) {
        if (!/^R/i.test(b.materialCode)) continue; // raw materials only: SFG items are the stages themselves
        const was = prodQty.get(b.materialCode);
        prodQty.set(b.materialCode, { material: b.material, qty: (was?.qty ?? 0) + b.qty * (l.netQty / fg.netQty), kg: isKg(b.um) });
      }
  const codes = [...new Set([...mcQty.keys(), ...prodQty.keys()])].sort();
  const changed = codes.flatMap((c) => {
    const a = mcQty.get(c)?.qty ?? 0, b = prodQty.get(c)?.qty ?? 0;
    return mc && MOVED(a, b) ? [{ materialCode: c, material: (mcQty.get(c) ?? prodQty.get(c))!.material.trim(), mc: r2(a), prod: r2(b), diff: r2(b - a) }] : [];
  });
  const kg = (m: Map<string, { qty: number; kg: boolean }>) => [...m.values()].filter((v) => v.kg).reduce((s, v) => s + v.qty, 0);
  const mcKg = r2(kg(mcQty)), prodKg = r2(kg(prodQty));
  return {
    prodOrder: fg.prodOrder, contractNo: fg.contractNo, fgItemCode: fg.fgItemCode,
    mcBom: mc?.bomId ?? null, expectedChain, orderChain: fg.sfgBom, chain,
    mcKg, prodKg, diffKg: mc ? r2(prodKg - mcKg) : 0, diffPct: mc && mcKg > 0 ? r2(((prodKg - mcKg) / mcKg) * 100) : null, changed,
    drumCode: mc?.drumCode ?? null, drumName: mc?.drumName ?? null, packingM: mc?.packingM ?? null,
  };
}

export type McBomRow = { contractNo: string; itemCode: string; bomId: string; drumCode: string | null; drumName: string | null; packingM: number | null };

/** What changed in the MC-stage BOM between two syncs: the BOM itself, the drum, or the packing length. */
export function bomChanges(before: McBomRow[], after: McBomRow[]) {
  const old = new Map(before.map((b) => [`${b.contractNo}|${b.itemCode}`, b]));
  return after.flatMap((n) => {
    const o = old.get(`${n.contractNo}|${n.itemCode}`);
    if (!o) return [];
    const at = { contractNo: n.contractNo, itemCode: n.itemCode };
    return [
      ...(o.bomId !== n.bomId ? [{ ...at, field: "bom", oldValue: o.bomId, newValue: n.bomId }] : []),
      ...((o.drumCode ?? "") !== (n.drumCode ?? "") ? [{ ...at, field: "drum", oldValue: o.drumCode, newValue: n.drumCode }] : []),
      ...((o.packingM ?? null) !== (n.packingM ?? null) ? [{ ...at, field: "packing", oldValue: o.packingM === null ? null : String(o.packingM), newValue: n.packingM === null ? null : String(n.packingM) }] : []),
    ];
  });
}

export type BomFlag = { tone: "critical" | "warning"; text: string };

/** The flags of one order: what someone must look at. */
export function bomFlags(c: BomCheck, changes: { field: string }[] = []): BomFlag[] {
  const f: BomFlag[] = [];
  if (c.chain === "Different chain BOM") f.push({ tone: "critical", text: `Chain BOM ${c.orderChain} is not the one predefined for MC BOM ${c.mcBom} (${c.expectedChain.join(", ")})` });
  if (c.chain === "No chain BOM mapped") f.push({ tone: "warning", text: `No chain BOM is predefined for MC BOM ${c.mcBom}` });
  if (c.chain === "No MC BOM") f.push({ tone: "warning", text: "No BOM fixed at MC stage for this contract item" });
  const more = c.changed.filter((m) => m.diff > 0), less = c.changed.filter((m) => m.diff < 0 && m.prod > 0), missing = c.changed.filter((m) => m.prod === 0);
  if (more.length) f.push({ tone: "critical", text: `More than the MC BOM: ${more.map((m) => `${m.material} +${m.diff}`).join(", ")}` });
  if (less.length) f.push({ tone: "warning", text: `Less than the MC BOM: ${less.map((m) => `${m.material} ${m.diff}`).join(", ")}` });
  if (missing.length) f.push({ tone: "warning", text: `Not in the order's stage BOMs: ${missing.map((m) => m.material).join(", ")}` });
  for (const k of ["bom", "drum", "packing"]) if (changes.some((x) => x.field === k)) f.push({ tone: "warning", text: `MC-stage ${k === "bom" ? "BOM" : k === "drum" ? "drum" : "packing length"} changed since it was first copied` });
  return f;
}
