// Ported from laser-gtp-generation lib/auto-gtp/draft.ts, working tree of 14-Dec-26 (with its uncommitted changes). Same logic; changes are noted where made.
import type { GTPTable, GTPCell, GTPCellBorders } from "../types.ts";
import { conductorStrands } from "../../tender/conductor.ts";
import type { ItemFamily } from "./parse-item.ts";
import type { ErpItem, SheetRow, SfgBom } from "./sources.ts";
import { assessLayers, type SpecValues } from "../../tender/costing/spec-consumption.ts";

export type SourceType = "TENDER" | "UTILITY_SPEC" | "IS" | "CALC" | "LASER_PRACTICE" | "ERP" | "SPEC_MASTER" | "BOM" | "SFG" | "TYPE_TEST" | "CONSTANT";
/** OK: has a source and may be printed. FLAGGED: has a source but needs a check. MISSING: no source, left blank. */
export type Status = "OK" | "FLAGGED" | "MISSING";

export interface GtpValue {
  sl: string;
  param: string;
  particulars: string;
  unit: string;
  /** Text, never a number type: units, decimals and symbols stay exactly as the source has them. */
  value: string;
  sourceType?: SourceType;
  sourceRef?: string;
  tenderValue?: string;
  tenderRef?: string;
  status: Status;
  flag?: string;
}

export interface GtpItem {
  title: string;
  erpCode: string;
  flags: string[];
  values: GtpValue[];
}

/** One requirement read from a tender page by the AI, before it is checked. */
export interface Requirement {
  param: string;
  value: string;
  page: number;
  clause: string;
  quote: string;
  file: string;
}

export interface ClientFormatRow {
  sl: string; particulars: string; unit: string; param: string;
  /** The value the client's form itself specifies on this row, kept only when found on the page. */
  specified?: string;
  specifiedRef?: string;
}

type ParamDef = [key: string, particulars: string, unit: string];

/** Laser's name and works, as its own GTPs give them (user, 15-Dec-26). */
export const MANUFACTURER =
  "LASER POWER & INFRA LIMITED WORKS 1: -NH-6, POLY PARK, DHULOGORI, HOWRAH-711302, WEST BENGAL (INDIA) WORKS 2: VIDYASAGAR INDUSTRIAL PARK, KHARAGPUR, PASCHIM MEDINIPUR, WEST BENGAL- 721301";

const CABLE_PARAMS: ParamDef[] = [
  ["manufacturer", "Name & Address of the manufacturer", ""],
  ["standard", "Applicable standard", ""],
  ["type", "Type / designation of cable", ""],
  ["kv", "Rated voltage", ""],
  ["cores_size", "No. of cores × size", ""],
  ["cond_material", "Conductor material", ""],
  ["cond_wires", "Min. no. of wires / nominal wire diameter", "Nos. / mm"],
  ["cond_dia", "Conductor diameter (approx.)", "mm"],
  ["cond_res", "Max. DC resistance of conductor at 20 °C", "Ω/km"],
  ["cond_screen", "Conductor screen", ""],
  ["ins_material", "Insulation material", ""],
  ["ins_thk", "Insulation thickness (nominal / minimum)", "mm"],
  ["ins_screen", "Insulation screen (non-metallic)", ""],
  ["metallic_screen", "Metallic screen", ""],
  ["core_id", "Core identification", ""],
  ["filler", "Fillers", ""],
  ["inner_sheath", "Inner sheath material", ""],
  ["inner_sheath_thk", "Inner sheath thickness", "mm"],
  ["armour", "Armour type and material", ""],
  ["armour_size", "Armour wire / strip size", "mm"],
  ["outer_sheath", "Outer sheath material", ""],
  ["outer_sheath_thk", "Outer sheath thickness", "mm"],
  ["od", "Overall diameter (approx.)", "mm"],
  ["weight", "Approx. weight of cable", "kg/km"],
  ["current_rating", "Continuous current rating (ground / air)", "A"],
  ["sc_rating", "Short-circuit rating of conductor for 1 s", "kA"],
  ["bend_radius", "Minimum bending radius", "mm"],
  ["test_voltage", "High voltage test", "kV"],
  ["marking", "Marking / embossing on outer sheath", ""],
  ["drum_length", "Standard length per drum", "m"],
  ["drum", "Drum type and size", ""],
  ["type_test", "Type test report reference", ""],
];

const CONDUCTOR_PARAMS: ParamDef[] = [
  ["manufacturer", "Name & Address of the manufacturer", ""],
  ["standard", "Applicable standard", ""],
  ["code_name", "Code name / size of conductor", ""],
  ["stranding", "Stranding: no. of wires / wire diameter", "Nos. / mm"],
  ["area", "Nominal sectional area", "sq. mm"],
  ["overall_dia", "Overall diameter", "mm"],
  ["weight", "Approx. mass", "kg/km"],
  ["uts", "Ultimate tensile strength", "kN"],
  ["cond_res", "Max. DC resistance at 20 °C", "Ω/km"],
  ["modulus", "Final modulus of elasticity", ""],
  ["expansion", "Coefficient of linear expansion", ""],
  ["lay_ratio", "Lay ratio", ""],
  ["zinc", "Zinc coating of steel wires", ""],
  ["drum_length", "Standard length per drum", "m"],
  ["drum", "Drum type and size", ""],
  ["type_test", "Type test report reference", ""],
];

/** Every key the AI may map a tender requirement or a client-format row to. */
export const PARAM_KEYS = [...new Set([...CABLE_PARAMS, ...CONDUCTOR_PARAMS].map(([key]) => key))];
export const PARAM_GUIDE = [...new Map([...CABLE_PARAMS, ...CONDUCTOR_PARAMS].map(([k, p]) => [k, p])).entries()]
  .map(([key, particulars]) => `${key}: ${particulars}`)
  .join("\n");

// GTP value-source rule (Puja, 11-Dec-26; step 1b and the order confirmed 17-Dec-26: an approved GTP comes before IS only in COSTING, never
// when a GTP is being made): for EVERY value the order is 1 tender spec (cited clause), 1b what the spec of another docket of the same
// utility fixed for the same ERP item, 2 the referenced IS / IEC table
// (thickness rows by the calculated diameter under the layer), 3 calculation (marked CALC with its method), 4 Laser practice
// (Sunilji's factory values as the reference) only where neither spec nor IS fixes it, always marked for the tech team's check. No source: blank and flagged, never a guess.
// (This replaces spec v1.1 §4, where only standard, core colours, marking and drum length could come from the tender.)
/** Values of the item itself (what it is), not construction choices: they are not "Laser practice". */
const IDENTITY = new Set(["manufacturer", "standard", "type", "code_name", "kv", "cores_size", "cond_material", "area", "stranding", "drum_length", "type_test"]);
const LASER_PRACTICE = "Laser practice - not fixed by spec/IS";

const MISSING_REASON: Record<string, string> = {
  current_rating: "Laser current-rating table not available yet",
  sc_rating: "Short-circuit constants not available yet",
  od: "Not calculated: no IS table in the app for this cable, or a value it needs is missing",
  inner_sheath_thk: "Not calculated: no IS table in the app for this cable, or a value it needs is missing",
  armour_size: "Not calculated: no IS table in the app for this cable, or a value it needs is missing",
  outer_sheath_thk: "Not calculated: no IS table in the app for this cable, or a value it needs is missing",
  ins_thk: "No verified IS table for this standard / voltage grade in the app: add the table or take it from the spec",
  bend_radius: "Needs overall diameter",
  core_id: "Not stated in the tender documents read",
  marking: "Not stated in the tender documents read",
};

// ---------- quote check ----------

const norm = (s: string) => s.toLowerCase().replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();

/**
 * The rule that keeps AI-invented values out: the value must be a piece of the quote,
 * and the quote must be on the cited page of the stored tender text.
 */
export function isVerified(req: Requirement, pages: string[]): boolean {
  const page = pages[req.page - 1];
  const quote = norm(req.quote);
  const value = norm(req.value);
  if (!page || !quote || !value || !norm(page).includes(quote)) return false;
  // Whole numbers only: "200" is not in "2000 m" and "1.5" is not in "11.5". A tolerance ("± 5 %") is not the value.
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
  return new RegExp(`(?<!\\d[.,]?|±\\s?|\\+\\/-\\s?)${escaped}(?!\\d|[.,]\\d)`).test(quote);
}

// ---------- values ----------

export interface ItemData {
  erp: ErpItem;
  family: ItemFamily;
  utility: string;
  spec: (SheetRow & { otherUtility: boolean }) | null;
  bom: SheetRow | null;
  /** Null when the SFG API could not be reached. */
  sfg: SfgBom[] | null;
  typeTests: SheetRow[];
  /** Checked tender requirements of this item, by parameter key. */
  requirements: Map<string, Requirement>;
  clientFormat?: ClientFormatRow[];
  /** Values the tender of another docket of the same utility fixed for this ERP item, by parameter key (rule step 1b). */
  utilitySpec?: Record<string, UtilityValue>;
  /** Sunilji's factory values for this item (his GTP of the same item), by parameter key: the Laser-practice reference. */
  laserPractice?: Map<string, { value: string; ref: string }>;
}

export interface UtilityValue { value: string; docket: string; ref: string; /** Another docket of the utility gave another value. */ other?: string }

type Fill = Pick<GtpValue, "value" | "sourceType" | "sourceRef"> & { flag?: string };

/** A sheet row's cell by the start of its header (headers are long and vary in spacing). */
function col(row: SheetRow | null, prefix: string): string {
  if (!row) return "";
  const key = Object.keys(row.data).find((k) => k.toLowerCase().startsWith(prefix.toLowerCase()));
  return key ? row.data[key] : "";
}

function parseSheetDate(text: string): number {
  const m = text.match(/(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{2,4})/);
  return m ? Date.parse(`${m[1]} ${m[2]} ${m[3].length === 2 ? `20${m[3]}` : m[3]}`) : NaN;
}

function defaultStandard(f: ItemFamily): string {
  if (f.type === "conductor") return { AAAC: "IS 398 (Part 4)", ACSR: "IS 398 (Part 2)", AAC: "IS 398 (Part 1)" }[f.conductor] ?? "";
  if (f.type === "abc") return "IS 14255";
  // Spec v1.1 §4.1 names a default only for these; HT PVC and XLPE above 33 kV stay blank.
  const kv = parseFloat(f.kv);
  if (f.insulation === "PVC") return kv <= 1.1 ? "IS 1554 (Part 1)" : "";
  if (f.insulation === "XLPE") return kv <= 1.1 ? "IS 7098 (Part 1)" : kv <= 33 ? "IS 7098 (Part 2)" : "";
  return "";
}

function fill(key: string, d: ItemData, now: number): Fill | undefined {
  const { erp, family, spec, bom } = d;
  const fromSpec = (prefix: string): Fill | undefined => {
    const value = col(spec, prefix);
    // Spec v1.1 §3.3: the row is matched on item and utility; another utility's construction needs a check.
    const flag = spec?.otherUtility ? `From the Specification Master row of another utility (${spec.data.Utility || "blank"})` : undefined;
    return value ? { value, sourceType: "SPEC_MASTER", sourceRef: spec!.ref, flag } : undefined;
  };
  const fromErp = (value: string): Fill | undefined =>
    value ? { value, sourceType: "ERP", sourceRef: erp.ref } : undefined;
  // Spec v1.1 §4.1: screens are HT only.
  const htOnly = (prefix: string): Fill | undefined =>
    fromSpec(prefix) ??
    (parseFloat(family.kv) <= 1.1
      ? { value: "Not applicable", sourceType: "CONSTANT", sourceRef: "LT cable: screens are HT only (spec v1.1 §4.1)" }
      : undefined);

  switch (key) {
    case "manufacturer":
      // As Laser writes it in its own GTPs (user, 15-Dec-26).
      return { value: MANUFACTURER, sourceType: "CONSTANT", sourceRef: "Company name and works" };
    case "standard": {
      const value = defaultStandard(family);
      return value ? { value, sourceType: "CONSTANT", sourceRef: "By item type (spec v1.1 §4.1)" } : undefined;
    }
    case "type":
      return fromErp(erp.erpName);
    case "code_name":
      return fromErp(`${family.conductor} ${family.codeName}`.trim());
    case "kv":
      return (
        fromSpec("Voltage Grade") ??
        fromErp(erp.voltage) ??
        (/KV/i.test(erp.erpName)
          ? fromErp(family.kv)
          : { value: family.kv, sourceType: "CONSTANT", sourceRef: "No kV in item name: 1.1 kV (spec v1.1 §4.1)" })
      );
    case "cores_size":
      // The construction as the ERP name writes it, messenger included ("4 CORE X 50 SQ MM + 1 CORE X 16 SQ MM").
      return fromErp(erp.erpName.match(/^[\d.]+\s*CORE.*?SQ\.?\s*MM\.?(?:\s*\+\s*[\d.]+\s*CORE\s*X\s*[\d.]+\s*SQ\.?\s*MM\.?)*/i)?.[0] ?? "");
    case "cond_material":
      return fromSpec("Conductor") ?? fromErp(erp.conductor || family.conductor);
    case "cond_screen":
      return htOnly("Conductor Screening");
    case "ins_material":
      return fromSpec("Insulation") ?? fromErp(family.insulation);
    case "ins_screen":
      return htOnly("Insulation Screening (Non");
    case "metallic_screen":
      return htOnly("Insulation Screening (Metal");
    case "filler":
      return fromSpec("FILLER");
    case "inner_sheath":
      return fromSpec("Inner Sheath");
    case "armour":
      return fromSpec("Armouring") ?? fromErp(erp.armouring || family.armour);
    case "outer_sheath":
      return fromSpec("Outer Sheath");
    case "stranding": {
      const st = conductorStrands(erp.erpName || "");
      if (st) return { value: st.stN ? `Aluminium ${st.alN} / ${st.alD.toFixed(2)} mm, Steel ${st.stN} / ${st.stD.toFixed(2)} mm` : `${st.alN} / ${st.alD.toFixed(2)} mm`, sourceType: st.ref.startsWith("IS") ? "IS" : "ERP", sourceRef: st.ref.startsWith("IS") ? st.ref : erp.ref };
      return fromErp(family.stranding);
    }
    case "area":
      return fromErp(family.size);
    case "weight": {
      const value = col(bom, "SUM");
      return value
        ? {
            value, sourceType: "BOM", sourceRef: `MASTER BOM ACTUAL › ${bom!.ref}`,
            // Spec v1.1 §5.3: a BOM weight is not printed until it is checked against geometry.
            flag: "BOM weight, not cross-checked with geometry (densities not available yet)",
          }
        : undefined;
    }
    case "drum_length":
      return fromErp(erp.stdLength);
    case "drum": {
      const used = d.sfg?.find((b) => b.drum_code);
      if (used) {
        return {
          value: `${used.drum_name} (${used.drum_code})`,
          sourceType: "SFG",
          sourceRef: `SFG load_bom_data › BOM ${used.bom_id}, contract ${used.contract_no}`,
          flag: "Drum of an earlier factory BOM; capacity for this length not checked (needs overall diameter)",
        };
      }
      const type = fromSpec("PROPOSE DRUM TYPE");
      return type && { ...type, flag: "Drum type only; size needs overall diameter" };
    }
    case "type_test": {
      const latest = [...d.typeTests].sort((a, b) => (parseSheetDate(b.data.Expire) || 0) - (parseSheetDate(a.data.Expire) || 0))[0];
      if (!latest) return undefined;
      const t = latest.data;
      const expiry = parseSheetDate(t.Expire);
      // The sheet often holds the report's file path instead of its number.
      const fromFile = /[\\/]|\.pdf\s*$/i.test(t["Test Certificate No"] ?? "");
      const certNo = (t["Test Certificate No"] ?? "").split(/[\\/]/).pop()!.replace(/\.pdf\s*$/i, "").trim();
      return {
        value: `${t.Laboratory}, report no. ${certNo}, issued ${t.Issued}`,
        sourceType: "TYPE_TEST",
        sourceRef: `NEW TYPE TEST › ${latest.ref}`,
        flag: fromFile
          ? "Report number taken from a file name; check it"
          : Number.isNaN(expiry)
          ? "Validity date not readable; check against the tender"
          : expiry < now
            ? `Report expired on ${t.Expire}`
            : undefined,
      };
    }
  }
  return undefined;
}

/** Things about the item itself that the tech team should look at. */
function itemFlags(d: ItemData): string[] {
  const flags: string[] = [];
  const { spec, family } = d;
  if (!d.erp.erpName) return ["No ERP item proposed yet: only the tender's values are shown"];
  if (!spec) flags.push("Not found in Specification Master");
  else {
    if (spec.otherUtility) flags.push(`Specification Master row is for another utility (${spec.data.Utility || "blank"})`);
    const metal = (s: string) => (/^\s*AL/i.test(s) ? "AL" : /^\s*C(U|OP)/i.test(s) ? "CU" : "");
    const a = metal(family.conductor), b = metal(col(spec, "Conductor"));
    if (a && b && a !== b) flags.push("Item name and Specification Master disagree on conductor material");
    const specKv = parseFloat(col(spec, "Voltage Grade"));
    if (/KV/i.test(d.erp.erpName) && specKv && specKv !== parseFloat(family.kv)) {
      flags.push("Item name and Specification Master disagree on voltage grade");
    }
  }
  if (d.sfg === null) flags.push("SFG data API not reachable; drum data not read");
  return flags;
}

/** IS 398 (Part 2) final modulus of elasticity and coefficient of linear expansion of ACSR, by stranding (aluminium / steel wires). */
const ACSR_MECH: Record<string, { modulus: string; expansion: string }> = {
  "6/1": { modulus: "0.79 x 10^6 kg/sq cm", expansion: "19.1 x 10^-6 per deg C" },
  "30/7": { modulus: "0.80 x 10^6 kg/sq cm", expansion: "17.8 x 10^-6 per deg C" },
  "54/7": { modulus: "0.70 x 10^6 kg/sq cm", expansion: "19.3 x 10^-6 per deg C" },
};

function conductorIs(param: string, d: ItemData): Fill | undefined {
  const st = conductorStrands(d.erp.erpName || "");
  if (!st || st.kind !== "ACSR") return undefined;
  const mech = ACSR_MECH[`${st.alN}/${st.stN}`];
  const ref = `IS 398 (Part 2), ACSR ${st.alN}/${st.stN} stranding`;
  if (param === "modulus" && mech) return { value: mech.modulus, sourceType: "IS", sourceRef: ref };
  if (param === "expansion" && mech) return { value: mech.expansion, sourceType: "IS", sourceRef: ref };
  return undefined;
}

/** XLPE power and control cables: the IS 7098 tables with the diameters under each layer calculated from the construction, the same
 *  calculation the costing uses (spec-consumption.ts). Not for AB cable, covered conductor or another standard. */
function cableIs(d: ItemData): Map<string, Fill> {
  const out = new Map<string, Fill>(), name = d.erp.erpName || "";
  const given = (k: string) => d.requirements.get(k)?.value ?? (IDENTITY.has(k) ? undefined : d.utilitySpec?.[k]?.value);
  const standard = d.requirements.get("standard")?.value ?? "";
  if (!name || d.family.type !== "cable" || /COVERED|CONCENTRIC|SIGNAL|RAILWAY|SUBMERSIBLE/i.test(name) || !/xlpe/i.test(given("ins_material") ?? d.family.insulation) || (standard && !/7098/.test(standard))) return out;
  const sv: SpecValues = new Map();
  for (const k of ["kv", "cores_size", "cond_material", "ins_material", "cond_dia", "cond_screen", "ins_screen", "metallic_screen", "ins_thk", "inner_sheath_thk", "armour", "armour_size", "outer_sheath_thk"]) {
    const v = given(k);
    if (v) sv.set(k, { value: v, source: "given" });
  }
  if (!sv.has("kv")) { const kv = col(d.spec, "Voltage Grade") || d.erp.voltage; if (kv) sv.set("kv", { value: kv, source: "given" }); }
  // Strip or wire: the spec, the ERP name, the Specification Master; else round wire, for check (agreed rule, spec v1.1 §4.1).
  const kind = (t: string) => (/strip/i.test(t) ? "strip" : /wire/i.test(t) ? "wire" : "");
  const told = kind(sv.get("armour")?.value ?? "") || kind(name) || kind(col(d.spec, "Armouring"));
  if (!sv.has("armour") && !/UN-?AR/i.test(name)) sv.set("armour", { value: told === "strip" ? "flat strip" : "round wire", source: "given" });
  const { od, notes } = assessLayers(name, sv);
  const assumedKv = notes.some((n) => n.startsWith("voltage grade taken"));
  const CHECK = "IS row picked by a calculated diameter: tech team to check";
  for (const k of ["ins_thk", "inner_sheath_thk", "armour_size", "outer_sheath_thk"]) {
    const v = sv.get(k);
    if (!v?.source.startsWith("IS - ")) continue;
    out.set(k, { value: v.value, sourceType: "IS", sourceRef: v.source.slice(5),
      flag: k === "ins_thk" ? (assumedKv ? "Voltage grade not written in full: earthed system taken" : undefined) : k === "armour_size" && !told ? "Spec does not say strip or wire: round wire taken" : CHECK });
  }
  if (od) out.set("od", { value: String(od), sourceType: "CALC", sourceRef: "Calculated from the layers above (conductor, insulation, sheaths, armour)", flag: "Calculated, approximate: tech team to check" });
  return out;
}


export function buildItem(d: ItemData, now = Date.now()): GtpItem {
  // Mass is declared only when the tender or the client's form asks for it (Puja, 16-Dec-26).
  const massAsked = d.requirements.has("weight") || !!d.clientFormat?.some((r) => r.param === "weight");
  const defs =
    d.family.type !== "conductor"
      ? CABLE_PARAMS.filter(([key]) => key !== "weight" || massAsked)
      // Only ACSR has steel wires.
      : CONDUCTOR_PARAMS.filter(([key]) => key !== "zinc" || d.family.conductor === "ACSR");

  const cable = d.family.type === "conductor" ? null : cableIs(d);
  const standard = defs.map(([param, particulars, unit], i): GtpValue => {
    const req = d.requirements.get(param);
    const tender = req && {
      tenderValue: req.value,
      tenderRef: `${req.file} p.${req.page}${req.clause ? ` cl. ${req.clause}` : ""}`,
    };
    const base = { sl: String(i + 1), param, particulars, unit, ...tender };

    // 1. Tender spec. An ACSR stranding the tender gives for the aluminium only is completed with the steel wires (16-Dec-26).
    if (req && param === "stranding" && d.family.conductor === "ACSR" && !/steel|\d+\s*\/\s*\d+\s*\/|\+/i.test(req.value)) {
      const st = conductorStrands(d.erp.erpName || "");
      if (st?.stN) return { ...base, value: `Aluminium ${st.alN} / ${st.alD.toFixed(2)} mm, Steel ${st.stN} / ${st.stD.toFixed(2)} mm`, sourceType: "TENDER", sourceRef: `Spec ${tender!.tenderRef}; steel wires from ${st.ref}`, status: "OK" };
    }
    if (req) return { ...base, value: req.value, sourceType: "TENDER", sourceRef: `Spec ${tender!.tenderRef}`, status: "OK" };
    // 2. IS / IEC table (3. calculation feeds the diameters it needs)
    // 1b. The same utility's other docket, for the same ERP item
    const util = IDENTITY.has(param) ? undefined : d.utilitySpec?.[param];
    if (util) {
      return { ...base, value: util.value, sourceType: "UTILITY_SPEC", sourceRef: `Same utility's docket ${util.docket}: ${util.ref}`, status: util.other ? "FLAGGED" : "OK",
        ...(util.other ? { flag: `The utility's dockets differ (${util.other}): check` } : {}) };
    }
    const is = cable ? cable.get(param) : conductorIs(param, d);
    if (is) return { ...base, ...is, status: is.flag ? "FLAGGED" : "OK" };
    // 4. Laser practice: Sunilji's value first, then the factory masters
    const sun = IDENTITY.has(param) ? undefined : d.laserPractice?.get(param);
    if (sun) return { ...base, value: sun.value, sourceType: "LASER_PRACTICE", sourceRef: `${LASER_PRACTICE}; Sunilji's GTP ${sun.ref}`, status: "FLAGGED", flag: "Laser practice: tech team to check" };
    // No ERP item: nothing is read from the party's wording, so only the company name can be filled.
    const proposed = !!d.erp.erpName;
    const f = proposed || param === "manufacturer" ? fill(param, d, now) : undefined;
    if (!f) {
      return { ...base, value: "", status: "MISSING", flag: proposed ? MISSING_REASON[param] ?? "No source in spec, IS or Laser practice: left blank" : "No ERP item proposed yet" };
    }
    const practice = IDENTITY.has(param) ? f : { ...f, sourceRef: `${LASER_PRACTICE}; ${f.sourceRef ?? ""}`, flag: f.flag ?? "Not Sunilji's value: check against Laser practice" };
    return { ...base, ...practice, status: practice.flag ? "FLAGGED" : "OK" };
  });

  // The client's own format decides the rows and their order when the tender gave a blank one.
  const values = d.clientFormat?.length
    ? d.clientFormat.map((row): GtpValue => {
        const match = standard.find((v) => v.param === row.param);
        // What the form itself specifies on the row is shown as the tender requirement, never as the guaranteed value.
        const specified = row.specified ? { tenderValue: row.specified, tenderRef: row.specifiedRef } : {};
        // Rule step 1: a value the client's own form specifies is the tender's value for that row.
        if (row.specified && (!match?.value || match.sourceType !== "TENDER")) {
          return { sl: row.sl, param: row.param, particulars: row.particulars, unit: row.unit, ...specified, value: row.specified, sourceType: "TENDER", sourceRef: row.specifiedRef, status: "OK" };
        }
        return match
          ? { ...match, ...specified, sl: row.sl, particulars: row.particulars, unit: row.unit }
          : { ...specified, sl: row.sl, param: row.param, particulars: row.particulars, unit: row.unit, value: "", status: "MISSING", flag: "No matching parameter" };
      })
    : standard;

  return {
    title: [d.erp.partyItemName, d.erp.erpName].filter(Boolean).join(" – "),
    erpCode: d.erp.erpCode,
    flags: itemFlags(d),
    values,
  };
}

export function countValues(items: GtpItem[]) {
  const all = items.flatMap((i) => i.values);
  const count = (s: Status) => all.filter((v) => v.status === s).length;
  return { items: items.length, values: all.length, filled: count("OK"), flagged: count("FLAGGED"), missing: count("MISSING") };
}

// ---------- tables in the same shape the Excel upload produces ----------

const THIN: GTPCellBorders = {
  top: { style: "thin", color: "000000" },
  left: { style: "thin", color: "000000" },
  bottom: { style: "thin", color: "000000" },
  right: { style: "thin", color: "000000" },
};
const cell = (text: string, extra: Partial<GTPCell> = {}): GTPCell =>
  ({ text, borders: THIN, wrapText: true, verticalAlign: "middle", ...extra });

/**
 * One table per item. "client": Sl. no., particulars, unit and the values that are OK to print.
 * "internal": every value with its source and the tender requirement. Never a Status column: the Real GTP has none (user, 15-Dec-26);
 * a value with no source shows why in the Source cell.
 */
export function toTables(items: GtpItem[], mode: "client" | "internal"): GTPTable[] {
  const internal = mode === "internal";
  const headers = ["Sl. No.", "Particulars", "Unit", "Guaranteed Value", ...(internal ? ["Source", "Tender Requirement"] : [])];
  // v1.0 layout: Sl. no. 8 %, Particulars 52 %, Unit 12 %, Guaranteed value 28 %.
  const columnWidths = internal ? [6, 30, 8, 22, 17, 17] : [8, 52, 12, 28];

  return items.map((item, index) => ({
    sheetName: `Item ${index + 1}`,
    sourceFile: "AUTO GTP",
    columnWidths,
    rows: [
      { cells: [cell(item.title, { colspan: headers.length, bold: true, alignment: "center" })] },
      { cells: headers.map((h) => cell(h, { bold: true, alignment: "center" })) },
      ...(internal && item.flags.length
        ? [{ cells: [cell(`Check: ${item.flags.join("; ")}`, { colspan: headers.length })] }]
        : []),
      ...item.values.map((v) => ({
        cells: [
          cell(v.sl, { alignment: "center" }),
          cell(v.particulars),
          cell(v.unit, { alignment: "center" }),
          // The client never sees a value that is flagged.
          cell(internal || v.status === "OK" ? v.value : ""),
          ...(internal
            ? [
                cell(v.sourceType ? `${v.sourceType}: ${v.sourceRef ?? ""}${v.flag ? ` (${v.flag})` : ""}` : v.flag ?? ""),
                cell(v.tenderValue ? `${v.tenderValue} (${v.tenderRef})` : ""),
              ]
            : []),
        ],
      })),
    ],
  }));
}
