// Export costing: outer lagging, export drum cost and container (FOB) planning.
// Rules: Puja 14/15-Dec-26 (ENQ-22200 Mozambique), project doc claude/DRUM_CAPACITY_STANDARD.md, docs/ENQUIRY_PARALLEL_RUN_RULES.md §10.

export const LAGGING = { plankMm: 22, ratePerCft: 340, rateRef: "PF26Y-00643, 31 Oct 2026", woodKgPerM3: 650 } as const;
export const EXPORT_DRUM_FACTOR = 1.5;
const CFT_PER_M3 = 35.315;
const LASHING_MM = 100;
/** Light drums may be laid flat (axis vertical), at most 2 tiers. "Light" = gross up to this weight (to confirm). */
const FLAT_MAX_KG = 1000;

export type ContainerType = "40HC" | "20HC";
export interface Container { label: string; lengthMm: number; widthMm: number; heightMm: number; doorMm: number; payloadKg: number; fobRs: number }
export const CONTAINERS: Record<ContainerType, Container> = {
  "40HC": { label: "40 ft HQ", lengthMm: 12030, widthMm: 2350, heightMm: 2690, doorMm: 2585, payloadKg: 26000, fobRs: 40000 },
  // 20 ft HQ inside size and payload are standard figures, not yet confirmed by Puja.
  "20HC": { label: "20 ft HQ", lengthMm: 5898, widthMm: 2352, heightMm: 2698, doorMm: 2585, payloadKg: 26000, fobRs: 35000 },
};

export interface DrumSize { flangeIn: number; barrelIn: number; traverseIn: number; flangeThkIn: number }

/** "28 X 14 X 23 X 2", "DRUM - 48 X 14 X 36 X 2.25", "56×24×36×2 Lombu" -> inches (F x B x T x flange thickness). */
export function parseDrumSize(text: string | null | undefined): DrumSize | null {
  const n = String(text ?? "").match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
  if (!n) return null;
  const [flangeIn, barrelIn, traverseIn, flangeThkIn] = n.slice(1).map(Number);
  return flangeIn > 0 && traverseIn > 0 ? { flangeIn, barrelIn, traverseIn, flangeThkIn } : null;
}

/** Outer lagging: 22 mm planks round the full flange periphery. */
export function lagging(d: DrumSize) {
  const flangeM = d.flangeIn * 0.0254, widthM = (d.traverseIn + 2 * d.flangeThkIn) * 0.0254;
  const cft = Math.PI * flangeM * widthM * (LAGGING.plankMm / 1000) * CFT_PER_M3;
  return {
    cft: round(cft, 3), costRs: round(cft * LAGGING.ratePerCft, 2), woodKg: round(cft / CFT_PER_M3 * LAGGING.woodKgPerM3, 1),
    laggedDiaMm: round(d.flangeIn * 25.4 + 2 * LAGGING.plankMm, 1), widthMm: round(widthM * 1000, 1),
    formula: `CFT = pi x ${round(flangeM, 4)} m x ${round(widthM, 4)} m x 0.022 x 35.315 = ${round(cft, 3)}; x Rs ${LAGGING.ratePerCft}/CFT (${LAGGING.rateRef})`,
  };
}

/** Export drum cost per drum = (drum BOM cost + lagging) x 1.5. */
export const exportDrumCost = (drumRs: number, laggingRs: number) => round((drumRs + laggingRs) * EXPORT_DRUM_FACTOR, 2);

/** Drums one container takes of one drum: lower of the space limit and the weight limit. */
export function perContainer(diaMm: number, widthMm: number, grossKg: number, c: Container) {
  const len = c.lengthMm - LASHING_MM;
  const standing = diaMm <= c.doorMm
    ? Math.max(Math.floor(len / diaMm) * Math.floor(c.widthMm / widthMm), Math.floor(len / widthMm) * Math.floor(c.widthMm / diaMm)) : 0;
  const flat = grossKg <= FLAT_MAX_KG && widthMm <= c.doorMm
    ? Math.floor(len / diaMm) * Math.floor(c.widthMm / diaMm) * Math.min(2, Math.floor(c.heightMm / widthMm)) : 0;
  const space = Math.max(standing, flat);
  const weight = grossKg > 0 ? Math.floor(c.payloadKg / grossKg) : Infinity;
  return { space, weight, drums: Math.min(space, weight), how: flat > standing ? "laid flat" : "standing on flanges", limit: weight < space ? "weight" : "space" };
}

export interface ExportLine { key: string; qtyKm: number; lengthM: number; laggedDiaMm: number; widthMm: number; grossKgPerDrum: number }
export interface LinePlan { key: string; drums: number; perContainer: Record<ContainerType, number>; aloneContainers: Record<ContainerType, number>; fobPerKm: number; share: number }
export interface ExportPlan { lines: LinePlan[]; choice: string; containers: Record<ContainerType, number>; aloneTotal: number; fobRs: number; notes: string[] }

/**
 * One lot: mixed loading of all its lines (heavy weight-limited drums with light space-limited ones).
 * Containers needed >= sum(drums / space limit) and >= sum(drum weight) / payload; the larger, rounded up.
 * Cheapest of: all 40 ft HQ, all 20 ft HQ, or 40 ft HQ with the remainder in 20 ft HQ. FOB is shared by each line's load.
 */
export function planExport(lines: ExportLine[]): ExportPlan {
  const notes: string[] = [];
  const types = Object.keys(CONTAINERS) as ContainerType[];
  const rows = lines.map(l => {
    const drums = l.lengthM > 0 ? Math.ceil(l.qtyKm * 1000 / l.lengthM) : 0;
    const fit = Object.fromEntries(types.map(t => [t, perContainer(l.laggedDiaMm, l.widthMm, l.grossKgPerDrum, CONTAINERS[t])])) as Record<ContainerType, ReturnType<typeof perContainer>>;
    // load of the line in containers of each type: space share or weight share, whichever is larger
    const load = Object.fromEntries(types.map(t => {
      const c = CONTAINERS[t];
      return [t, fit[t].space > 0 ? Math.max(drums / fit[t].space, drums * l.grossKgPerDrum / c.payloadKg) : Infinity];
    })) as Record<ContainerType, number>;
    return { l, drums, fit, load };
  });
  const sum = (t: ContainerType) => {
    const space = rows.reduce((s, r) => s + (r.fit[t].space > 0 ? r.drums / r.fit[t].space : Infinity), 0);
    const weight = rows.reduce((s, r) => s + r.drums * r.l.grossKgPerDrum, 0) / CONTAINERS[t].payloadKg;
    return Math.max(space, weight);
  };
  const load40 = sum("40HC"), load20 = sum("20HC");
  const opts: { choice: string; containers: Record<ContainerType, number> }[] = [];
  if (Number.isFinite(load40)) opts.push({ choice: "all 40 ft HQ", containers: { "40HC": ceil(load40), "20HC": 0 } });
  if (Number.isFinite(load20)) opts.push({ choice: "all 20 ft HQ", containers: { "40HC": 0, "20HC": ceil(load20) } });
  if (Number.isFinite(load40) && Number.isFinite(load20) && load40 > 1) {
    const full = Math.floor(load40), rest = load40 - full;
    if (rest > 1e-9) opts.push({ choice: "40 ft HQ, remainder in 20 ft HQ", containers: { "40HC": full, "20HC": ceil(rest * load20 / load40) } });
  }
  const cost = (o: Record<ContainerType, number>) => o["40HC"] * CONTAINERS["40HC"].fobRs + o["20HC"] * CONTAINERS["20HC"].fobRs;
  if (!opts.length) {
    notes.push("a drum does not fit a 40 ft or 20 ft HQ container (lagged diameter above the door height): FOB not costed");
    return { lines: rows.map(r => ({ key: r.l.key, drums: r.drums, perContainer: { "40HC": r.fit["40HC"].drums, "20HC": r.fit["20HC"].drums }, aloneContainers: { "40HC": 0, "20HC": 0 }, fobPerKm: 0, share: 0 })), choice: "none", containers: { "40HC": 0, "20HC": 0 }, aloneTotal: 0, fobRs: 0, notes };
  }
  const best = opts.reduce((a, b) => (cost(b.containers) < cost(a.containers) ? b : a));
  const fobRs = cost(best.containers);
  const basis: ContainerType = best.containers["40HC"] > 0 ? "40HC" : "20HC";
  const totalLoad = rows.reduce((s, r) => s + (Number.isFinite(r.load[basis]) ? r.load[basis] : 0), 0);
  const plans = rows.map(r => {
    const share = totalLoad > 0 ? r.load[basis] / totalLoad : 0;
    return {
      key: r.l.key, drums: r.drums, share: round(share, 4),
      perContainer: { "40HC": r.fit["40HC"].drums, "20HC": r.fit["20HC"].drums },
      aloneContainers: { "40HC": r.fit["40HC"].drums > 0 ? Math.ceil(r.drums / r.fit["40HC"].drums) : 0, "20HC": r.fit["20HC"].drums > 0 ? Math.ceil(r.drums / r.fit["20HC"].drums) : 0 },
      fobPerKm: r.l.qtyKm > 0 ? round(fobRs * share / r.l.qtyKm, 2) : 0,
    };
  });
  const aloneTotal = plans.reduce((s, p) => s + p.aloneContainers["40HC"], 0);
  return { lines: plans, choice: best.choice, containers: best.containers, aloneTotal, fobRs, notes };
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const ceil = (v: number) => Math.ceil(v - 1e-9);
