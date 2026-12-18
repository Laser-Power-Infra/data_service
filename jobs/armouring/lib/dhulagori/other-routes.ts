// Poly Park routing of covered conductor, LT power cable and AB cable – the MD's rules of 16-Dec-26 (C7, M, N, O of
// prisma/data/polypark_ht_rules.json, from Jayanta's routing lists). Pure functions, like ht-rules.ts: a machine or a
// rate the rules do not give is held with its code (K6 rates, K8 Skip 3 / 4 names, K9 LT inner / laying, Q3 not in
// SFG), never filled from records. HT power cable is not routed here.
import rules from "../../prisma/data/polypark_ht_rules.json" with { type: "json" };
import { armouringRoute, HOLD_TEXT, rateOf, rcTapeOf, laserExt36, type HtItem, type HtStage, type Route } from "./ht-rules.ts";

/** The product of a Poly Park order, from the SFG FG category (FG_LEVEL_4_NAME) and, for AB cable, the kV. */
export type Product = "HT" | "LT" | "AB_SMALL" | "AB_HT" | "COVERED";

/** null = a category no rule covers yet (railway, control, bare conductor …): not taken into the plan. */
export function productOf(category: string | null | undefined, cable?: string | null): Product | null {
  const c = (category ?? "").toUpperCase();
  if (/^HT POWER CABLE/.test(c)) return "HT";
  if (/COVERED CONDUCTOR/.test(c)) return "COVERED";
  if (/\bABC\b|AERIAL BUNCH/.test(c)) {
    const kv = /(\d+(?:\.\d+)?)\s*KV\b/i.exec(cable ?? "")?.[1];
    return kv && Number(kv) >= 6 ? "AB_HT" : "AB_SMALL";
  }
  if (/POWER CABLE/.test(c)) return "LT";
  return null;
}

type H = { code: string; text: string };
const held = (code: string, extra?: string): H => ({ code, text: extra ? `${HOLD_TEXT[code] ?? code} ${extra}` : (HOLD_TEXT[code] ?? code) });

/** A route with machines in order of choice; each machine's rate from the rule tables when given for these classes. */
function pick(stage: HtStage, rule: string, machines: string[], table: Parameters<typeof rateOf>[0] | null, classes: string[], noRate = "K6"): Route {
  const choices = machines.map((machine) => (table ? { machine, ...rateOf(table, machine, classes) } : { machine, rate: null, why: "no rate given" }));
  const first = choices[0];
  return { stage, classes, rule, choices, hold: !first ? held("Q2") : first.rate === null ? held(noRate, `${first.machine}: no rate given yet.`) : null };
}
const hold = (stage: HtStage, rule: string, code: string, extra?: string): Route => ({ stage, classes: [], rule, choices: [], hold: held(code, extra) });

/** Strands of a conductor written in its name: "(6/1/4.72)" = 7, "19/3.15" = 19, "61 STRAND" = 61; else null. */
export function strandsInName(name: string | null | undefined): number | null {
  const s = name ?? "";
  const st = /(\d+)\s*STRAND/i.exec(s);
  if (st) return Number(st[1]);
  const three = /\b(\d+)\s*\/\s*(\d+)\s*\/\s*\d+(?:\.\d+)?/.exec(s); // "6/1/4.72": 6 aluminium + 1 steel
  if (three) return Number(three[1]) + Number(three[2]);
  const two = /\b(\d+)\s*\/\s*\d+\.\d+/.exec(s); // "7/3.15": 7 wires of 3.15 mm
  return two ? Number(two[1]) : null;
}
/** A7 (MD 11-Dec-26): wires of a stranded cable conductor from IS 8130 – the smallest of 7 / 19 / 37 / 61 at or above the minimum. */
export const cableWires = (sqmm: number) => (sqmm <= 50 ? 7 : sqmm <= 150 ? 19 : sqmm <= 300 ? 37 : 61);

const conductorName = (it: HtItem) => [...(it.bom.CONDUCTOR ?? [])].join(" ") + " " + (it.cable ?? "");
const isAcs = (s: string) => /\bACS\b|ACSR|STEEL/i.test(s);
const isAlloy = (s: string) => /AAAC|AL-?\s?59|ALLOY/i.test(s);
const isPlain = (s: string) => /\bCG\b|\bEC\b|\bAAC\b|PLAIN ALUMIN/i.test(s);

/** C7: covered conductor – 7-strand plain aluminium only or alloy only → Skip 6; ACS / mixed or above 7 strands → MST-7. */
function coveredConductor(it: HtItem, condItem: string | null): Route {
  const name = `${condItem ?? ""} ${conductorName(it)}`;
  if (isAcs(name)) return pick("CONDUCTOR", "C7", ["MST-7"], rules.conductor, ["COVERED"]);
  const n = strandsInName(condItem) ?? strandsInName(it.cable);
  if (n === null) return hold("CONDUCTOR", "C7", "Q3", "Strands of the covered conductor are not in the SFG name (7 strands → Skip 6, more → MST-7).");
  if (n > 7) return pick("CONDUCTOR", "C7", ["MST-7"], rules.conductor, ["COVERED"]);
  // plain only or alloy only → Skip 6; plain and alloy mixed → MST-7 (C7)
  if (isPlain(name) && isAlloy(name)) return pick("CONDUCTOR", "C7", ["MST-7"], rules.conductor, ["COVERED"]);
  if (isPlain(name) || isAlloy(name)) return pick("CONDUCTOR", "C7", ["Skip 6"], null, ["COVERED_S7_PLAIN"], "K6");
  return hold("CONDUCTOR", "C7", "Q3", "Material (plain aluminium / alloy / ACS) not in the SFG name.");
}

/** M1–M3 (LT) and N1 (AB): conductor by strands. */
function cableConductor(it: HtItem, rule: string, condItem: string | null, ab: boolean): Route {
  const n = strandsInName(condItem) ?? (it.sqmm !== null && !ab ? cableWires(it.sqmm) : null);
  if (n === null) return hold("CONDUCTOR", rule, "Q3", "Strands not in the SFG conductor name.");
  if (n === 7) return pick("CONDUCTOR", rule, ["Skip 6", "Skip 7"], rules.conductor, [it.sqmm !== null && it.sqmm > 50 ? "S7_CABLE_GT50" : "S7_CABLE_LE50"]);
  if (n >= 12 && n <= 19) return hold("CONDUCTOR", rule, "K8", ab ? "Skip 3, then Skip 4, then Skip 12 (N1)." : "Skip 3, then Skip 4 (M2).");
  if (!ab && n === 37) return pick("CONDUCTOR", "M3 (C2)", ["MST-2", "MST-7", "MST-1", "MST-6"], rules.conductor, ["S37"]);
  if (!ab && n === 61) return pick("CONDUCTOR", "M3 (C1)", ["MST-1"], rules.conductor, ["S61"]);
  return hold("CONDUCTOR", rule, ab ? "Q2" : "K10", `${n} strands: no rule given.`);
}

/** M6: LT outer sheath – RC tape → Extruder 36 only; no RC tape up to 185 as HT (Ext 60, 59), 186–300 Ext 60 only, above 300 Ext 36; H8. */
function ltOuter(it: HtItem): Route {
  if (it.sqmm === null) return hold("FINISH", "M6", "Q3", "Size not in the item name.");
  const classes = [it.sqmm <= 185 ? "LE185" : "GT185"];
  if (it.armour?.kind === "strip" && it.sqmm > 185) classes.push("GT185_STRIP");
  if (it.armour?.kind === "wire" && !it.armour.aluminium) classes.push("GI_WIRE");
  const rc = rcTapeOf(it);
  if (rc) classes.push("RC_TAPE");
  const machines = rc || laserExt36(it) || it.sqmm > 300 ? ["Extruder 36"] : it.sqmm <= 185 ? ["Extruder 60", "Extruder 59"] : ["Extruder 60"];
  return pick("FINISH", rc ? "M6 (RC tape)" : laserExt36(it) ? "M6 (H8)" : "M6", machines, rules.outer, classes, "Q1");
}

/**
 * The routes of a covered conductor, LT or AB order for the stages it has in SFG. `condItem` = the SFG name of the
 * conductor stage. Stages the rules do not give a machine for are held with their code.
 */
export function otherRoutes(product: Exclude<Product, "HT">, it: HtItem, stages: Set<HtStage>, condItem: string | null): Route[] {
  const out: Route[] = [];
  const has = (s: HtStage) => stages.has(s);
  if (product === "COVERED") {
    if (has("CONDUCTOR")) out.push(coveredConductor(it, condItem));
    if (has("INSULATION")) out.push(pick("INSULATION", "O3", ["Sioplass Line 2"], rules.insulation, ["COVERED"]));
    // O4 curing on Boiler 2, then O5 rewinding (finish) on Rewinding 24.
    if (has("FINISH")) out.push(pick("FINISH", "O4 + O5 (Boiler 2, Rewinding 24)", ["Rewinding 24"], null, [], "K6"));
    return out;
  }
  if (product === "LT") {
    if (has("CONDUCTOR")) out.push(cableConductor(it, "M1–M3", condItem, false));
    if (has("INSULATION")) out.push(pick("INSULATION", "M4", it.sqmm !== null && it.sqmm > 150 ? ["Extruder 60"] : ["Extruder 24"], null, [], "K6"));
    if (has("LAYING")) out.push(hold("LAYING", "K9", "K9"));
    if (has("INNER")) out.push(hold("INNER", "K9", "K9"));
    if (has("ARMOURING")) out.push({ ...armouringRoute(it.armour, it.count), rule: "M5 (B3 / B4)" });
    if (has("FINISH")) out.push(ltOuter(it));
    return out;
  }
  // AB cable (N1–N4)
  if (has("CONDUCTOR")) out.push(cableConductor(it, "N1", condItem, true));
  if (has("INSULATION"))
    out.push(product === "AB_HT"
      ? pick("INSULATION", "N4 (5+2 = Sioplas Line 2)", ["Sioplass Line 2"], null, [], "K6")
      : pick("INSULATION", "N2", ["Extruder 24", "Extruder 40", "Extruder 23", "Extruder 41"], null, [], "K6"));
  if (has("FINISH")) out.push(hold("FINISH", product === "AB_HT" ? "N4" : "N3", "Q3", "AB laying / rewinding (Skip 1600, DT-7, DT-3, Rewinding 15 / 17 / 2 / 20): which SFG stage is which is to confirm."));
  return out;
}
