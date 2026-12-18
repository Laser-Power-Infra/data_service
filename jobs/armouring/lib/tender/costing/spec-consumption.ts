// Consumption assessed from the specification (Puja, 16-Dec-26: "the weights will not come from the price list; the AI assesses them
// from the specs"). The construction values are those the AUTO GTP read for the item: tender spec first, then the IS table, then a
// calculation, each with its source (project docs GTP_VALUE_SOURCE_RULE.md, LASER_Costing_Instructions_Summary.md §5: docket spec >
// same utility's other docket spec > IS calculated practically, never guessed). Each layer's kg/km is then calculated from the
// geometry (LASER_GTP_AUTO_GENERATION_developer_spec.md §5.2 / 5.3): area x density for the conductor, the annulus
// pi x (Dout^2 - Din^2) / 4 x density for each extruded layer, and the strip / wire count for the armour. A missing thickness is
// never guessed: the item is then not costed and the missing values are named.
import type { Db } from "../sql.ts";
import { armour as htArmour, innerSheath as htInner, insulationThickness as htIns, lt7098Armour, lt7098InnerSheath, lt7098Insulation, lt7098OuterSheath, lt7098ReducedNeutral, outerSheath as htOuter, htGrade, HT_SCREEN_PRACTICE } from "../../gtp/auto/is-tables.ts";

export interface SpecValue { value: string; source: string }
export type SpecValues = Map<string, SpecValue>;
export interface SpecLayer { role: string; material: string; kg: number; formula: string; source: string }
export interface SpecAssessment { layers: SpecLayer[]; missing: string[]; notes: string[]; od: number | null }

/** Densities, g/cc (Laser practice / material data; the costing team may change them here). */
export const DENSITY = { aluminium: 2.703, copper: 8.89, xlpe: 0.92, pvc: 1.45, semicon: 1.15, steel: 7.85 } as const;
const STRANDING = 1.02;      // stranding lay-up on conductor weight
const ARMOUR_LAY = 1.05;     // armour lay-up
const ARMOUR_COVER = 0.9;    // IS 7098 / 1554: armour covers at least 90 %
const STRIP_WIDTH = 4;       // mm, flat strip
const TAPE_OVERLAP = 0.2;    // copper tape overlap

const num = (v: string | undefined) => { const m = String(v ?? "").match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const r2 = (v: number) => Math.round(v * 100) / 100;
const annulus = (dOut: number, dIn: number, rho: number) => (Math.PI * (dOut * dOut - dIn * dIn)) / 4 * rho; // kg/km from mm and g/cc
/** Laid-up diameter over n round cores of diameter d (3.5 cores taken as 4). */
const layUp = (n: number, d: number) => d * (n <= 1 ? 1 : n === 2 ? 2 : n === 3 ? 2.155 : n <= 4 ? 2.414 : n === 5 ? 2.7 : n <= 7 ? 3 : 1 + 2 * Math.sqrt(n / Math.PI) * 1.1);

/** The AUTO GTP values of the item: this docket's draft first, else the same utility's other docket draft for the same ERP item
 *  (tender values only there). Value "" = not read. */
export async function specValues(db: Db, docketNo: string, erpCode: string, itemId?: string): Promise<SpecValues> {
  const out: SpecValues = new Map();
  // values a person typed in the line's CSD fields (from the tender / GTP) come first
  // (tables checked first: a failed query would abort the run's transaction)
  const has = (await db.query(`SELECT to_regclass('item_document') IS NOT NULL AS doc, to_regclass('gtp_auto_run') IS NOT NULL AND to_regclass('gtp_docket') IS NOT NULL AS gtp`)).rows[0] ?? {};
  if (itemId && has.doc && (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'item_document' AND column_name = 'inputs'`)).rows.length) {
    const typed = (await db.query(`SELECT inputs FROM item_document WHERE item_id::text = $1 AND kind = 'CSD' AND inputs IS NOT NULL ORDER BY id DESC LIMIT 1`, [itemId])).rows[0]?.inputs ?? {};
    const map: Record<string, string> = { insThk: "ins_thk", innerThk: "inner_sheath_thk", outerThk: "outer_sheath_thk", armour: "armour_size", condScreen: "cond_screen",
      insScreen: "ins_screen", metalScreen: "metallic_screen", conductorDia: "cond_dia", conductor: "cond_material", insulation: "ins_material", kv: "kv" };
    for (const [k, p] of Object.entries(map)) if (typeof typed[k] === "string" && typed[k].trim()) out.set(p, { value: typed[k].trim(), source: "typed in the CSD fields" });
    if (typed.cores && typed.size) out.set("cores_size", { value: `${typed.cores} x ${typed.size}`, source: "typed in the CSD fields" });
  }
  if (!erpCode) return out;
  if (!has.gtp) return out;
  const drafts = (await db.query(
    `SELECT d."docketNumber" AS docket, r."result" AS result
       FROM gtp_auto_run r JOIN gtp_docket d ON d."id" = r."recordId"
      WHERE r."status" = 'done' AND (d."docketNumber" = $1 OR d."utility" = (SELECT utility FROM enquiry WHERE docket_no = $1 AND nullif(btrim(utility), '') IS NOT NULL))
      ORDER BY (d."docketNumber" = $1) DESC, r."createdAt" DESC LIMIT 20`, [docketNo])).rows;
  for (const d of drafts) {
    const res = typeof d.result === "string" ? JSON.parse(d.result) : d.result;
    const item = (Array.isArray(res?.items) ? res.items : []).find((i: { erpCode?: string }) => String(i?.erpCode ?? "").trim().toUpperCase() === erpCode.toUpperCase());
    if (!item) continue;
    const own = d.docket === docketNo;
    for (const v of item.values ?? []) {
      if (!v?.value || out.has(v.param)) continue;
      if (!own && v.sourceType !== "TENDER") continue; // another docket gives only what its tender fixed
      out.set(v.param, { value: String(v.value), source: `${own ? "" : `docket ${d.docket} (same utility): `}${v.sourceType ?? ""}${v.sourceRef ? ` - ${v.sourceRef}` : ""}` });
    }
  }
  return out;
}

/** Layer weights from the construction. `erpName` gives cores, size, materials when the spec values do not. */
export function assessLayers(erpName: string, sv: SpecValues): SpecAssessment {
  const name = erpName.toUpperCase();
  const missing: string[] = [], notes: string[] = [], layers: SpecLayer[] = [];
  const get = (k: string) => sv.get(k);
  const src = (k: string, fallback: string) => get(k)?.source ?? fallback;
  const cs = get("cores_size")?.value ?? "";
  const cores = num(cs.match(/([\d.]+)\s*(c|core|x)/i)?.[1]) ?? num(name.match(/([\d.]+)\s*CORE/)?.[1]);
  const size = num(cs.match(/x\s*([\d.]+)/i)?.[1]) ?? num(name.match(/CORE\s*X\s*([\d.]+)\s*SQ/)?.[1]);
  if (!cores || !size) return { layers, missing: ["no. of cores x size"], notes, od: null };
  const copper = /cop|\bcu\b/i.test(get("cond_material")?.value ?? "") || (/\bCU\b/.test(name) && !/\bAL\b/.test(name));
  const xlpe = /xlpe/i.test(get("ins_material")?.value ?? "") || /XLPE/.test(name);
  const kv = num(get("kv")?.value ?? name.match(/([\d.]+)\s*KV/)?.[1] ?? "1.1") ?? 1.1;
  const armoured = !/UN-?AR/.test(name) && !/^none|unarm/i.test(get("armour")?.value ?? "");
  const wire = /wire/i.test(get("armour")?.value ?? "") || /WIRE/.test(name);
  const full = Math.floor(cores), half = cores - full > 0;
  // 3.5 cores: the reduced neutral is half the phase size unless the spec says otherwise (flagged)
  const rn = half ? lt7098ReducedNeutral(size) : null;
  const neutral = half ? (rn ? Number(rn.value) : size / 2) : 0;
  if (half) notes.push(rn ? `reduced neutral ${neutral} sq mm (${rn.ref})` : `reduced neutral taken as ${neutral} sq mm (half the phase size; no IS row): check the spec`);

  // conductor
  const rhoC = copper ? DENSITY.copper : DENSITY.aluminium;
  const condKg = (full * size + neutral) * rhoC * STRANDING;
  layers.push({ role: "conductor", material: copper ? "copper" : "aluminium", kg: r2(condKg), formula: `(${full} x ${size}${half ? ` + ${neutral}` : ""}) sq mm x ${rhoC} x ${STRANDING} stranding`, source: src("cores_size", "ERP item name") });
  const dc = num(get("cond_dia")?.value) ?? r2(Math.sqrt((4 * size) / (Math.PI * 0.92)));
  if (!get("cond_dia")) notes.push(`conductor diameter ${dc} mm calculated (round compacted, fill 0.92)`);

  // A thickness the spec does not give comes from the IS table (Puja, 16-Dec-26): IS 7098-1 for LT XLPE, IS 7098-2 for HT XLPE, the
  // row picked by the calculated diameter under that layer. Only what neither gives is missing.
  const lt = kv <= 1.1 && xlpe, ht = kv > 1.1 && xlpe;
  const isUsed: string[] = [];
  const thk = (k: string, label: string, required: boolean, fromIs?: () => { value: string; ref: string } | null) => {
    const v = num(get(k)?.value);
    if (v != null) return v;
    const f = fromIs?.();
    const n = f ? num(f.value.match(/x\s*([\d.]+)/i)?.[1] ?? f.value) : null;
    if (f && n != null) { sv.set(k, { value: f.value, source: `IS - ${f.ref}` }); isUsed.push(`${label}: ${f.value} (${f.ref})`); return n; }
    if (required) missing.push(label);
    return 0;
  };
  // HT: the grade from the spec or the ERP name, a bare "11 KV" read as IS 7098-2's earthed grade 6.35/11 (16-Dec-26)
  const grade = ht ? htGrade(get("kv")?.value ?? "", name) : null;
  if (grade?.assumed) notes.push(`voltage grade taken as ${grade.grade} kV (earthed system, IS 7098-2 Table 4): the spec names U only`);
  const condScr = kv > 1.1 ? thk("cond_screen", "conductor screen thickness", true, () => HT_SCREEN_PRACTICE.condScreen) : 0;
  const ins = thk("ins_thk", "insulation thickness", true, () => lt ? lt7098Insulation(size, cores === 1 && armoured) : grade ? htIns(grade.grade) : null);
  const insScr = kv > 1.1 ? thk("ins_screen", "insulation screen thickness", true, () => HT_SCREEN_PRACTICE.insScreen) : 0;
  const d1 = dc + 2 * condScr, d2 = d1 + 2 * ins, d3 = d2 + 2 * insScr;
  if (condScr) layers.push({ role: "conductor screen", material: "semicon", kg: r2(annulus(d1, dc, DENSITY.semicon) * cores), formula: `pi/4 x (${r2(d1)}^2 - ${dc}^2) x ${DENSITY.semicon} x ${cores} cores`, source: src("cond_screen", "") });
  if (ins) layers.push({ role: "insulation", material: xlpe ? (kv > 1.1 ? "HT-XLPE" : "LT-XLPE") : "PVC insulation", kg: r2(annulus(d2, d1, xlpe ? DENSITY.xlpe : DENSITY.pvc) * cores), formula: `pi/4 x (${r2(d2)}^2 - ${r2(d1)}^2) x ${xlpe ? DENSITY.xlpe : DENSITY.pvc} x ${cores} cores`, source: src("ins_thk", "") });
  if (insScr) layers.push({ role: "insulation screen", material: "semicon", kg: r2(annulus(d3, d2, DENSITY.semicon) * cores), formula: `pi/4 x (${r2(d3)}^2 - ${r2(d2)}^2) x ${DENSITY.semicon} x ${cores} cores`, source: src("ins_screen", "") });
  let core = d3;
  if (kv > 1.1 && !get("metallic_screen")) {
    sv.set("metallic_screen", { value: HT_SCREEN_PRACTICE.metalScreen.value, source: HT_SCREEN_PRACTICE.metalScreen.ref });
    isUsed.push(`metallic screen: ${HT_SCREEN_PRACTICE.metalScreen.value} (${HT_SCREEN_PRACTICE.metalScreen.ref})`);
  }
  const ms = get("metallic_screen")?.value ?? "";
  const tape = num(ms.match(/(\d*\.\d+)\s*mm/i)?.[1] ?? ms.match(/(\d*\.\d+)/)?.[1]);
  if (kv > 1.1) {
    if (tape) {
      const kg = Math.PI * core * tape * DENSITY.copper / (1 - TAPE_OVERLAP) * cores;
      layers.push({ role: "metallic screen", material: `copper tape ${tape} mm`, kg: r2(kg), formula: `pi x ${r2(core)} x ${tape} x ${DENSITY.copper} / (1 - ${TAPE_OVERLAP} overlap) x ${cores} cores`, source: src("metallic_screen", "") });
      core += 2 * tape * 2;
    } else missing.push("metallic screen (copper tape thickness)");
  }

  const laid = layUp(Math.ceil(cores), core);
  const innerT = armoured || cores > 1 ? thk("inner_sheath_thk", "inner sheath thickness", armoured, () => lt ? lt7098InnerSheath(r2(laid)) : ht ? htInner(r2(laid)) : null) : 0;
  const dInner = laid + 2 * innerT;
  if (innerT) {
    layers.push({ role: "inner sheath", material: "PVC inner sheath", kg: r2(annulus(dInner, laid, DENSITY.pvc)), formula: `pi/4 x (${r2(dInner)}^2 - ${r2(laid)}^2) x ${DENSITY.pvc}`, source: src("inner_sheath_thk", "") });
    notes.push("fillers between the cores are not weighed separately (the inner sheath is taken as the annulus over the laid-up cores)");
  }
  let dArm = dInner;
  if (armoured) {
    if (!get("armour_size")) {
      const f = lt ? lt7098Armour(r2(dInner), wire ? "wire" : "strip") : ht ? htArmour(r2(dInner), wire ? "wire" : "strip") : null;
      if (f) { sv.set("armour_size", { value: f.value, source: `IS - ${f.ref}` }); isUsed.push(`armour: ${f.value} (${f.ref})`); }
    }
    const a = get("armour_size")?.value ?? "";
    if (wire) {
      const d = num(a);
      if (!d) missing.push("armour wire diameter");
      else {
        const n = Math.ceil((ARMOUR_COVER * Math.PI * (dInner + d)) / d);
        layers.push({ role: "armour", material: "galvanised steel round wire", kg: r2(n * (Math.PI * d * d) / 4 * DENSITY.steel * ARMOUR_LAY), formula: `${n} wires (90 % cover) x pi/4 x ${d}^2 x ${DENSITY.steel} x ${ARMOUR_LAY} lay`, source: src("armour_size", "") });
        dArm = dInner + 2 * d;
      }
    } else {
      const t = num(a.match(/x\s*(\d*\.?\d+)/i)?.[1] ?? a.match(/(\d*\.\d+)/)?.[1]);
      if (!t) missing.push("armour strip thickness");
      else {
        const n = Math.ceil((ARMOUR_COVER * Math.PI * dInner) / STRIP_WIDTH);
        layers.push({ role: "armour", material: `galvanised steel flat strip ${STRIP_WIDTH} x ${t}`, kg: r2(n * STRIP_WIDTH * t * DENSITY.steel * ARMOUR_LAY), formula: `${n} strips (90 % cover) x ${STRIP_WIDTH} x ${t} x ${DENSITY.steel} x ${ARMOUR_LAY} lay`, source: src("armour_size", "") });
        dArm = dInner + 2 * t;
      }
    }
  }
  const outerT = thk("outer_sheath_thk", "outer sheath thickness", true, () => lt ? lt7098OuterSheath(r2(dArm), armoured) : ht ? htOuter(r2(dArm)) : null);
  const od = dArm + 2 * outerT;
  if (outerT) layers.push({ role: "outer sheath", material: "PVC outer sheath", kg: r2(annulus(od, dArm, DENSITY.pvc)), formula: `pi/4 x (${r2(od)}^2 - ${r2(dArm)}^2) x ${DENSITY.pvc}`, source: src("outer_sheath_thk", "") });
  if (isUsed.length) notes.push(`not in the spec, taken from the IS table (or Laser practice where IS gives no figure) - ${isUsed.join("; ")}`);
  // anything else the spec asks for (tapes, fillers, water blocking...) that is not weighed here is named, so it is not silently left out
  const extra = [...sv.entries()].filter(([k]) => !["manufacturer", "standard", "type", "marking", "type_test", "drum", "drum_length", "current_rating", "sc_rating", "bend_radius", "test_voltage", "od", "weight", "cond_res", "core_id"].includes(k))
    .map(([, v]) => v.value).join(" ");
  for (const [re, what] of [[/water\s*(block|swell)/i, "water blocking tape / yarn"], [/binder/i, "binder tape"], [/(separator|poly(ester)?\s*tape|mylar)/i, "separator / polyester tape"], [/semi.?cond\w*\s*tape/i, "semi-conducting tape"], [/copper\s*wire/i, "copper wire screen"], [/filler/i, "fillers"], [/bitum/i, "bitumen"], [/glass/i, "glass tape"]] as [RegExp, string][])
    if (re.test(extra)) notes.push(`the spec asks for ${what}: not weighed in this assessment - add its weight under Costing inputs`);
  return { layers, missing, notes, od: missing.length ? null : r2(od) };
}

/** The DAILY RM RATES material for a layer, from the names held (the item's own price-list materials first). */
export function rateName(layer: SpecLayer, names: string[], preferred: string[]): string | null {
  const m = layer.material.toLowerCase();
  const test: RegExp = m === "aluminium" ? /^(alu|alum)/i
    : m === "copper" ? /^cop+er(?!.*(tape|wire))/i
    : m === "semicon" ? /semi/i
    : m === "ht-xlpe" ? /ht.?xlpe/i : m === "lt-xlpe" ? /lt.?xlpe/i
    : m === "pvc insulation" ? /pvc.*(type.?a|insul)/i
    : m === "pvc inner sheath" ? /pvc.*st.?1|inner/i
    : m === "pvc outer sheath" ? /pvc.*st.?2|outer/i
    : m.startsWith("copper tape") ? new RegExp(`cop+er\\s*tape.*${String(num(m)).replace(".", "\\.")}0*\\b`, "i")
    : m.includes("round wire") ? /(steel|gi|galv).*wire/i
    : m.includes("strip") ? /(steel|gi|galv).*strip/i : /$^/;
  return preferred.find((n) => test.test(n)) ?? names.find((n) => test.test(n)) ?? null;
}
