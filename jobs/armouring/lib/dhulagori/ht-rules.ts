// Poly Park (Dhulagarh) HT cable rules of the MD (Deepak Goel), version of 12-Dec-2026:
// docs/polypark_ht_planning_rules_12-Dec-26.md → prisma/data/polypark_ht_rules.json.
// Pure functions: for one order and one stage, the machines in order of choice and the rule rate on each. Nothing is
// filled from Kharagpur records or past output: a machine or rate the rules do not give is "to confirm" (Q…), and the
// K points of the rules are shown, never built in as final logic.
import rules from "../../prisma/data/polypark_ht_rules.json" with { type: "json" };
import type { Armour } from "../club/polypark.ts";

export const HT_RULES = rules;
export const HT_RULESET = `${rules.ruleset} v${rules.version} (${rules.approvedBy}, ${rules.date})`;

/**
 * The HT stages the plan runs (A6). SFG's CONDUCTING TAPE stage is done with the conductor on the conductor machine,
 * no separate time and never on a taping machine (C12), so it is no stage of its own here.
 */
export const HT_STAGES = ["CONDUCTOR", "INSULATION", "TAPING", "LAYING", "INNER", "ARMOURING", "FINISH"] as const;
export type HtStage = (typeof HT_STAGES)[number];
export const STAGE_LABEL: Record<HtStage, string> = {
  CONDUCTOR: "Conductor", INSULATION: "Insulation", TAPING: "Taping", LAYING: "Laying", INNER: "Inner sheath", ARMOURING: "Armouring", FINISH: "Outer sheath",
};
/** J3: core km up to taping; cable km from laying. */
export const CORE_STAGES = new Set<HtStage>(["CONDUCTOR", "INSULATION", "TAPING"]);
export const unitOf = (s: HtStage) => (CORE_STAGES.has(s) ? "core km" : "cable km");

/** Codes of what cannot be planned. K… = the MD's own to-confirm points; Q… = a value the rules or SFG do not give. */
export const HOLD = { B6: "B6", E2: "E2", K2: "K2", K3: "K3", K4: "K4", K6: "K6", noRate: "Q1", noMachine: "Q2", noData: "Q3", count: "Q5" } as const;
export const HOLD_TEXT: Record<string, string> = {
  ...Object.fromEntries(rules.toConfirm.map(([c, t]) => [c, t])),
  E2: "Core of this item is made only on Sioplas 4 (KGP): it comes into the Poly Park plan only through the HOD rule (E2), and the SFG HOD of this order is not Kharagpur.",
  B6: "Aluminium armour size and count come from the IS (B6): the diameter under armour (B6b) and the armour for it (B6c) need the IS construction tables, not loaded in the app yet.",
  Q1: "Rate to confirm: the rules give no rate, or two different rates, for this item on this machine.",
  Q2: "Machine to confirm: no machine rule covers this item.",
  Q3: "Not in SFG: the item name or BOM does not give what the rule needs.",
  Q5: "Wire / strip count to confirm: none filled on the Strip-Wire Count tab (B5).",
};

export type Hold = { code: string; text: string };
export type Choice = { machine: string; rate: number | null; why: string };
export type Route = { stage: HtStage; classes: string[]; rule: string; choices: Choice[]; hold: Hold | null };

type Table = { classes: Record<string, string>; choice: { code: string; classes: string[]; machines: string[]; over?: string[]; /** E3: core made only on Sioplas 4 (KGP), not planned at Poly Park (MD 14-Dec-26) */ kgpOnly?: boolean }[]; rates: (string | number)[][]; /** a class whose rate replaces another's on the same machine (D11) */ rateOver?: Record<string, string[]> };

const hold = (code: string, extra?: string): Hold => ({ code, text: extra ? `${HOLD_TEXT[code] ?? code} ${extra}` : (HOLD_TEXT[code] ?? code) });

/**
 * The machines of a set of classes: every choice row whose classes match, less the rows another matching row replaces
 * ("over": 300 sq mm over 37 strands, taping over 19 strands, GI wire over size); a machine must be in every row left.
 */
export function machinesOf(t: Table, classes: string[]) {
  const hit = t.choice.filter((r) => r.classes.some((c) => classes.includes(c)));
  const left = hit.filter((r) => !hit.some((o) => o.over?.includes(r.code)));
  if (!left.length) return null;
  return { codes: left.map((r) => r.code), machines: left[0].machines.filter((m) => left.every((r) => r.machines.includes(m))) };
}

/** The rule rate of a machine for a set of classes: one value, or null when none or two different ones apply (D11 settles two). */
export function rateOf(t: Table, machine: string, classes: string[]): { rate: number | null; why: string } {
  const hit = t.rates.filter(([m, c]) => m === machine && classes.includes(String(c)));
  const replaced = new Set(hit.flatMap(([, c]) => t.rateOver?.[String(c)] ?? []));
  const rows = hit.filter(([, c]) => !replaced.has(String(c)));
  const values = [...new Set(rows.map((r) => Number(r[2])))];
  const label = (c: unknown) => t.classes[String(c)] ?? String(c);
  if (values.length === 1) return { rate: values[0], why: rows.map((r) => label(r[1])).join(" · ") };
  if (!values.length) return { rate: null, why: "no rate given" };
  return { rate: null, why: `rates differ: ${rows.map((r) => `${r[2]} (${label(r[1])})`).join(" or ")}` };
}

function route(stage: HtStage, t: Table, classes: string[], drop: string[] = []): Route {
  const m = machinesOf(t, classes);
  const machines = (m?.machines ?? []).filter((x) => !drop.includes(x));
  if (!m || !machines.length) return { stage, classes, rule: m?.codes.join(" + ") ?? "–", choices: [], hold: hold(HOLD.noMachine, classes.map((c) => t.classes[c] ?? c).join(" · ")) };
  const choices = machines.map((machine) => ({ machine, ...rateOf(t, machine, classes) }));
  const first = choices[0];
  return { stage, classes, rule: m.codes.join(" + "), choices, hold: first.rate === null ? hold(HOLD.noRate, `${first.machine}: ${first.why}.`) : null };
}

// ── What the SFG names and BOMs say (read, never worked out from anything else) ──────────────────────────────

/** "3 CORE X 400 SQ. MM. AL/ARM - STRIP (XLPE) - 33 KV" → 33. */
export const kvOf = (cable: string | null) => {
  const m = /(\d+(?:\.\d+)?)\s*KV\b/i.exec(cable ?? "");
  return m ? Number(m[1]) : null;
};
export const sqmmOf = (text: string | null) => {
  const m = /(\d+(?:\.\d+)?)\s*SQ\.?\s*MM/i.exec(text ?? "");
  return m ? Number(m[1]) : null;
};
export const coresOf = (cable: string | null) => {
  const m = /(\d+(?:\.\d+)?)\s*CORE/i.exec(cable ?? "");
  return m ? Number(m[1]) : null;
};

export type Taping = "THREE" | "COPPER" | "COPPER_WS" | "COPPER_SC" | "SC_ONLY";
/** F1: the taping variety from the taping-stage BOM. null = a mix the rules do not name. */
export function tapingOf(bom: string[]): Taping | null {
  const has = (re: RegExp) => bom.some((b) => re.test(b));
  const copper = has(/COPPER\s*TAPE/i);
  const ws = has(/WATER\s*SWELL/i);
  const sc = bom.some((b) => /SEMI\s*CONDUCT/i.test(b) && !/WATER\s*SWELL/i.test(b));
  const poly = has(/POLYE?STER/i);
  if (copper && ws && poly && !sc) return "THREE";
  if (poly) return null;
  if (copper && ws && !sc) return "COPPER_WS";
  if (copper && sc && !ws) return "COPPER_SC";
  if (copper && !ws && !sc) return "COPPER";
  if (!copper && sc && !ws) return "SC_ONLY";
  return null;
}

/** B6a: the IS and Part of an item, by backward mapping from the FG item name (XLPE … 33 KV → IS 7098 Part 2). null = not mapped. */
export function isOfItem(cable: string | null) {
  const kv = kvOf(cable);
  return /XLPE/i.test(cable ?? "") && kv !== null && kv >= 3.3 && kv <= 33 ? "IS 7098 Part 2" : null;
}

/** C6 "taping over the conductor (from BOM)": a tape line in the conductor-stage BOM. */
export const conductorTaped = (bom: string[]) => bom.some((b) => /TAPE/i.test(b));
/** E2: a Kharagpur HOD (Mukesh Sharma, Kamalesh Sharma) up to core. */
export const kgpHod = (hod: string | null | undefined) => /MUKESH|KAM+A?LESH/i.test(hod ?? "");

// ── Routes per stage ──────────────────────────────────────────────────────────────────────────────────────────────

/** What a route needs to know about an HT cable order. */
export type HtItem = {
  cable: string | null;
  kv: number | null;
  sqmm: number | null;
  cores: number | null;
  /** Materials of each stage's BOM. */
  bom: Partial<Record<HtStage, string[]>>;
  armour: Armour | null;
  armourMaterial: string | null;
  /** Wire / strip count from the Strip-Wire Count tab (B5), else null. */
  count: number | null;
  /** SFG party (H3 / H6: TATA Power single core); absent = not known. */
  party?: string | null;
  /** Project of a Laser Power & Infra order, from its Party Ref No. (B8); absent = not known. */
  project?: string | null;
};

/** A7: wires of an HT cable conductor – up to 150 sq mm 19, 185 to 300 37, 400 and above 61. */
export const htWires = (sqmm: number) => (sqmm <= 150 ? 19 : sqmm <= 300 ? 37 : 61);

/** C + D: the classes of an HT cable conductor. */
export function conductorClasses(sqmm: number, taped: boolean) {
  const w = htWires(sqmm);
  const c: string[] = [];
  if (w === 61) c.push("S61");
  if (w === 37) c.push("S37");
  if (w === 19) c.push(taped ? "S19_TAPED" : "S19_CABLE");
  if (sqmm === 300) c.push("SQ300");
  if (sqmm <= 300) c.push("HT_LE300");
  if (w >= 37) c.push("HT_37_61");
  return { wires: w, classes: c };
}

const conductorRoute = (it: HtItem): Route => {
  if (it.sqmm === null) return { stage: "CONDUCTOR", classes: [], rule: "A7", choices: [], hold: hold(HOLD.noData, "Size not in the item name.") };
  return route("CONDUCTOR", rules.conductor, conductorClasses(it.sqmm, conductorTaped(it.bom.CONDUCTOR ?? [])).classes);
};

/** E3 + E4. */
export function insulationClasses(kv: number, sqmm: number) {
  if (kv === 33) return ["KV33", sqmm < 240 ? "KV33_LT240" : sqmm <= 400 ? "KV33_240_400" : "KV33_GT400"];
  if (kv === 11) return ["KV11", sqmm > 400 ? "KV11_GT400" : sqmm === 400 ? "KV11_400" : "KV11_LT400", sqmm > 185 ? "KV11_GT185" : "KV11_LE185"];
  return [];
}
/** E3 (MD 14-Dec-26): Sioplas 3 / 4 (KGP) are no choice in the Poly Park plan; an item made only on Sioplas 4 comes in through E2. */
const insulationRoute = (it: HtItem): Route => {
  if (it.kv === null || it.sqmm === null) return { stage: "INSULATION", classes: [], rule: "E3", choices: [], hold: hold(HOLD.noData, "kV or size not in the item name.") };
  const classes = insulationClasses(it.kv, it.sqmm);
  const r = route("INSULATION", rules.insulation, classes);
  const kgp = (rules.insulation.choice as Table["choice"]).filter((c) => c.kgpOnly && c.classes.some((x) => classes.includes(x)));
  return !r.choices.length && kgp.length ? { ...r, rule: kgp.map((c) => c.code).join(" + "), hold: hold(HOLD.E2) } : r;
};

/** F3 + F4: one pass on one machine; Taping No-3 takes 33 kV only up to 185 sq mm. */
const tapingRoute = (it: HtItem): Route => {
  const v = tapingOf(it.bom.TAPING ?? []);
  if (!v) return { stage: "TAPING", classes: [], rule: "F1", choices: [], hold: hold(HOLD.noData, `Taping BOM: ${(it.bom.TAPING ?? []).join(" · ") || "none"}.`) };
  if (it.kv !== 11 && it.kv !== 33) return { stage: "TAPING", classes: [], rule: "F3", choices: [], hold: hold(HOLD.noData, "kV not in the item name.") };
  const cls = v === "COPPER" ? (it.kv === 11 ? "COPPER_11" : "COPPER_33") : v;
  const no3 = it.kv === 33 && (it.sqmm === null || it.sqmm > rules.taping.no3Max33kvSqmm);
  return route("TAPING", rules.taping, [cls], no3 ? ["Taping No-3"] : []);
};

/** G2 + G4; PP filler items follow the same rule on DT-3 and DT-4 (G3). */
const layingRoute = (it: HtItem): Route => {
  if (it.kv === null || it.sqmm === null) return { stage: "LAYING", classes: [], rule: "G2", choices: [], hold: hold(HOLD.noData, "kV or size not in the item name.") };
  const size = it.kv === 11 ? (it.sqmm <= 300 ? "KV11_LE300" : "KV11_GT300") : it.kv === 33 ? (it.sqmm <= 185 ? "KV33_LE185" : "KV33_GT185") : null;
  return route("LAYING", rules.laying, size ? [size] : []);
};

/** H6: RC tape on the outer sheath, from the outer-sheath (or inner-sheath) BOM. */
export const rcTapeOf = (it: Pick<HtItem, "bom">) => [...(it.bom.FINISH ?? []), ...(it.bom.INNER ?? [])].some((b) => /\bR\.?\s?C\.?\s*TAPE|RUBBERI[SZ]ED\s+COTTON/i.test(b));
/** H3 / H6: a TATA Power single core cable. */
export const tataSingleCore = (it: Pick<HtItem, "party" | "cores">) => it.cores === 1 && /TATA\s*POWER/i.test(it.party ?? "");
/** H8 (MD 15-Dec-26): Laser Power & Infra orders of the UHBVN RDSS Haryana and NTPC projects – outer sheath always on Extruder 36. */
export const laserExt36 = (it: Pick<HtItem, "party" | "project">) => /LASER POWER/i.test(it.party ?? "") && /UHBVN|HARYANA|NTPC/i.test(it.project ?? "");
/** H3 (MD 14-Dec-26): Extruder 60 runs inner and outer only up to 300 sq mm 11 kV, or 33 kV single core up to 400 sq mm. */
const ext60Size = (it: HtItem) => it.sqmm !== null && ((it.kv === 11 && it.sqmm <= 300) || (it.kv === 33 && it.cores === 1 && it.sqmm <= 400));
/** H3: Extruder 59 outer only up to 300 sq mm 11 kV. */
const ext59Outer = (it: HtItem) => it.sqmm !== null && it.kv === 11 && it.sqmm <= 300;

/** H3 + H5. Extruder 36 is the last choice and takes inner only on a day it has no outer load (the planner checks). Pressure
 *  inner sheath cannot be recognised yet (K4), so its rule is not applied. */
const innerRoute = (it: HtItem): Route => {
  if (it.sqmm === null) return { stage: "INNER", classes: [], rule: "H5", choices: [], hold: hold(HOLD.noData, "Size not in the item name.") };
  return route("INNER", rules.inner, [it.sqmm <= 185 ? "LE185" : "GT185"], ext60Size(it) ? [] : ["Extruder 60"]);
};

/** H3 + H6 + H7: STEEL WIRE armour in the BOM is GI wire armour. A job never goes on an extruder that cannot run it;
 *  up to 185 sq mm that neither Ext 60 nor Ext 59 can run moves to Ext 36 at the same 4 km/day. */
const outerRoute = (it: HtItem): Route => {
  if (it.sqmm === null) return { stage: "FINISH", classes: [], rule: "H6", choices: [], hold: hold(HOLD.noData, "Size not in the item name.") };
  const a = it.armour;
  const rc = rcTapeOf(it);
  const tata = tataSingleCore(it);
  const classes = [it.sqmm <= 185 ? "LE185" : "GT185"];
  if (a?.kind === "strip" && it.sqmm > 185) classes.push("GT185_STRIP");
  if (a?.kind === "wire" && !a.aluminium) classes.push("GI_WIRE");
  if (a?.kind === "wire" && a.aluminium) classes.push("AL_WIRE");
  if (rc) classes.push("RC_TAPE");
  if (it.kv === 33 && it.cores === 3) classes.push("KV33_3C");
  if (tata) classes.push("TATA_1C");
  if (laserExt36(it)) classes.push("LASER_36");
  const drop = [...(ext60Size(it) && !rc && !tata ? [] : ["Extruder 60"]), ...(ext59Outer(it) && !rc ? [] : ["Extruder 59"])];
  if (it.sqmm <= 185 && drop.length === 2) {
    if (it.kv === null) return { stage: "FINISH", classes, rule: "H3", choices: [], hold: hold(HOLD.noData, "kV not in the item name.") };
    classes.push("TO36");
  }
  return route("FINISH", rules.outer, classes, drop);
};

/** B3, B4, I1: armouring machines in order of choice for an armour and its wire / strip count. */
export function armouringRoute(a: Armour | null, count: number | null): Route {
  const R = rules.armouring;
  const base = { stage: "ARMOURING" as const, classes: a ? [a.kind] : [] };
  const no = (code: string, extra?: string): Route => ({ ...base, rule: "B3 / B4", choices: [], hold: hold(code, extra) });
  if (!a || a.kind === "tape") return no(HOLD.noData, "Armour (wire / strip) not in the armouring BOM.");
  if (count === null) return no(HOLD.count);
  // I1: No-1 / No-4 wire 5, strip 7; Armouring No-6 and Multistrand 6 15 for wire and strip (MD 14-Dec-26).
  const own = R.machineRates as Record<string, { wire: number; strip: number }>;
  const rateOn = (m: string) => (own[m] ?? R.rates)[a.kind === "wire" ? "wire" : "strip"];
  const ch = (rule: string, ms: string[]): Route => ({ ...base, rule, choices: ms.map((machine) => ({ machine, rate: rateOn(machine), why: `${a.kind} armouring (I1)` })), hold: null });
  if (count > R.no4MaxCount) return no(HOLD.noMachine, `${count} wires / strips: above ${R.no4MaxCount}.`);
  if (a.aluminium) return count <= R.aluminiumSmallMax ? ch("B4", ["Armouring No-6", "Multistrand 6"]) : count <= R.no1MaxCount ? ch("B4", ["Armouring No-1"]) : ch("B4", ["Armouring No-4"]);
  if (a.kind === "strip") return count <= R.no1MaxCount ? ch("B3", ["Armouring No-1"]) : ch("B3", ["Armouring No-4"]);
  const mm = Number(a.size);
  if (!a.size || !Number.isFinite(mm)) return no(HOLD.noData, "Wire size not in the armouring BOM.");
  if (mm > R.no4MaxWireMm) return no(HOLD.noMachine, `${mm} mm wire: above ${R.no4MaxWireMm} mm.`);
  // What No-1 can run is not put on No-4.
  return mm <= R.no1MaxWireMm && count <= R.no1MaxCount ? ch("B3", ["Armouring No-1"]) : ch("B3", ["Armouring No-4"]);
}

/** Every stage's route for an order, for the stages it has (laying 3 core only). */
export function htRoutes(it: HtItem, stages: Set<HtStage>): Route[] {
  const out: Route[] = [];
  if (stages.has("CONDUCTOR")) out.push(conductorRoute(it));
  if (stages.has("INSULATION")) out.push(insulationRoute(it));
  if (stages.has("TAPING")) out.push(tapingRoute(it));
  if (stages.has("LAYING") && it.cores === 3) out.push(layingRoute(it));
  if (stages.has("INNER")) out.push(innerRoute(it));
  if (stages.has("ARMOURING")) out.push(armouringRoute(it.armour, it.count));
  if (stages.has("FINISH")) out.push(outerRoute(it));
  return out;
}

/** Rule-rate rows of every table, for the rules page. */
export function rateRows() {
  const unit = (stage: string) => (["Conductor", "Insulation", "Taping"].includes(stage) ? "core km/day" : "cable km/day");
  const t = (stage: string, tbl: Table) =>
    tbl.rates.map(([m, c, r]) => ({ stage, machine: String(m), item: tbl.classes[String(c)] ?? String(c), rate: Number(r), unit: unit(stage) }));
  return [
    ...t("Conductor", rules.conductor), ...t("Insulation", rules.insulation), ...t("Taping", rules.taping), ...t("Laying", rules.laying),
    ...t("Inner sheath", rules.inner), ...t("Outer sheath", rules.outer),
    { stage: "Armouring", machine: "Armouring No-1 / No-4", item: "Wire armouring", rate: rules.armouring.rates.wire, unit: "cable km/day" },
    { stage: "Armouring", machine: "Armouring No-1 / No-4", item: "Strip armouring", rate: rules.armouring.rates.strip, unit: "cable km/day" },
    ...Object.entries(rules.armouring.machineRates).flatMap(([machine, r]) => [
      { stage: "Armouring", machine, item: "Wire armouring", rate: r.wire, unit: "cable km/day" },
      { stage: "Armouring", machine, item: "Strip armouring", rate: r.strip, unit: "cable km/day" },
    ]),
  ];
}

/** Machine-choice rows of every table, for the rules page. */
export function choiceRows() {
  const t = (stage: string, tbl: Table) => tbl.choice.map((r) => ({ stage, rule: r.code, item: r.classes.map((c) => tbl.classes[c] ?? c).join(" · "), machines: r.machines.join(" → "), over: r.over?.join(", ") ?? null }));
  return [...t("Conductor", rules.conductor), ...t("Insulation", rules.insulation), ...t("Taping", rules.taping), ...t("Laying", rules.laying), ...t("Inner sheath", rules.inner), ...t("Outer sheath", rules.outer)];
}
