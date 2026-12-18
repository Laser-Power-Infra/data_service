// IS tables for the GTP value-source rule (Puja, 11-Dec-26, project doc claude/GTP_VALUE_SOURCE_RULE.md): when the tender spec
// gives no value, the referenced standard's table decides; thickness rows are picked by the CALCULATED diameter under that layer
// (IS 10462-1). Only tables verified from the standard are here (IS 7098-2:2011, HT XLPE); any other standard is left blank and
// flagged, never guessed.

export interface IsValue { value: string; ref: string }

/** IS 7098-2 Table 4: nominal insulation thickness by voltage grade (kV, Uo/U as written in the grade). Min = tn - (0.1 + 0.1 tn). */
const T4: { match: RegExp; tn: number; grade: string }[] = [
  { match: /^6\.35\s*\/\s*11\b/, tn: 3.6, grade: "6.35/11 kV" },
  { match: /^11\s*\/\s*11\b/, tn: 5.5, grade: "11/11 kV (UE)" },
  { match: /^12\.7\s*\/\s*22\b/, tn: 6.0, grade: "12.7/22 kV" },
  { match: /^19\s*\/\s*33\b/, tn: 8.8, grade: "19/33 kV" },
];
const r2 = (v: number) => Math.round(v * 100) / 100;

export function insulationThickness(grade: string): IsValue | null {
  const g = grade.replace(/\s*kv\b/i, "").trim();
  // A bare "11" or "33" names U only: the earthed grade (6.35/11, 19/33) is the usual one but is not written, so it is not assumed.
  const row = T4.find((t) => t.match.test(g));
  if (!row) return null;
  const min = r2(row.tn - (0.1 + 0.1 * row.tn));
  return { value: `${row.tn} (nominal) / ${min} (minimum)`, ref: `IS 7098-2 Table 4, ${row.grade}; min = tn - (0.1 + 0.1 tn)` };
}

/** IS 7098-2 Table 5: inner sheath minimum by the calculated diameter over the laid-up cores. */
export function innerSheath(diaOverLaidUp: number): IsValue {
  const rows: [number, number, string][] = [[25, 0.3, "<= 25"], [35, 0.4, "25-35"], [45, 0.5, "35-45"], [55, 0.6, "45-55"], [Infinity, 0.7, "> 55"]];
  const [, t, band] = rows.find(([up]) => diaOverLaidUp <= up)!;
  return { value: `${t} (minimum)`, ref: `IS 7098-2 Table 5, dia over laid-up cores ${diaOverLaidUp} mm (${band})` };
}

/** IS 7098-2 Table 6: armour by the calculated diameter under armour. Both methods are permitted; the tender decides which. */
export function armour(diaUnder: number, kind: "strip" | "wire"): IsValue {
  const rows: [number, number | null, number, string][] = [
    [13, null, 1.4, "<= 13"], [25, 0.8, 1.6, "13-25"], [40, 0.8, 2.0, "25-40"], [55, 1.4, 2.5, "40-55"], [70, 1.4, 3.15, "55-70"], [Infinity, 1.4, 4.0, "> 70"],
  ];
  const [, strip, wire, band] = rows.find(([up]) => diaUnder <= up)!;
  const v = kind === "wire" || strip == null ? `${wire} round wire` : `${strip} x 4 strip`;
  return { value: v, ref: `IS 7098-2 Table 6, dia under armour ${diaUnder} mm (${band}), ${kind === "wire" || strip == null ? "round wire" : "flat strip"}` };
}

/** IS 7098-2 Table 7 (cl. 18.3.2, armoured): outer sheath minimum by the calculated diameter under the sheath. */
export function outerSheath(diaUnder: number): IsValue {
  const rows: [number, number, string][] = [
    [15, 1.24, "i"], [25, 1.4, "ii"], [35, 1.56, "iii"], [40, 1.72, "iv"], [45, 1.88, "v"], [50, 2.04, "vi"], [55, 2.2, "vii"],
    [60, 2.36, "viii"], [65, 2.52, "ix"], [70, 2.68, "x"], [75, 2.84, "xi"], [Infinity, 3.0, "xii"],
  ];
  const [, t, row] = rows.find(([up]) => diaUnder <= up)!;
  return { value: `${t} (minimum)`, ref: `IS 7098-2 Table 7 row ${row}, dia under sheath ${diaUnder} mm` };
}

/** The standard the draft may read tables from: IS 7098-2 only (HT XLPE). */
export const usesIs7098Part2 = (standard: string, insulation: string, kv: string) =>
  /7098\s*(\(|-|part)?\s*(2|ii)\b/i.test(standard) || (/xlpe/i.test(insulation) && parseFloat(kv) > 1.1 && parseFloat(kv) <= 33 && !standard);

/** "97.5 mm", "approx 45" -> 97.5; anything without one clear number -> null. */
export const mm = (text: string | undefined): number | null => {
  const m = String(text ?? "").match(/(\d+(?:\.\d+)?)/g);
  return m && m.length === 1 ? Number(m[0]) : null;
};

// IS 7098 (Part 1):1988, LT XLPE (up to 1.1 kV), read from the Laser copy (BIS Standards - Master, Drive) on 16-Dec-26.
// Thickness rows are picked by the calculated diameter under the layer (IS 10462-1); Amendment: armoured outer sheath = col 5 minimum.
const T3P1: [number, number, number][] = [ // area, single-core armoured, single-core unarmoured and multi-core (nominal, mm)
  [1.5, 1.0, 0.7], [2.5, 1.0, 0.7], [4, 1.0, 0.7], [6, 1.0, 0.7], [10, 1.0, 0.7], [16, 1.0, 0.7], [25, 1.2, 0.9], [35, 1.2, 0.9],
  [50, 1.3, 1.0], [70, 1.4, 1.1], [95, 1.4, 1.1], [120, 1.5, 1.2], [150, 1.7, 1.4], [185, 1.9, 1.6], [240, 2.0, 1.7], [300, 2.1, 1.8],
  [400, 2.4, 2.0], [500, 2.6, 2.2], [630, 2.8, 2.4], [800, 3.1, 2.6], [1000, 3.3, 2.8],
];
/** IS 7098-1 Table 3: nominal insulation thickness by conductor area. */
export function lt7098Insulation(area: number, singleArmoured: boolean): IsValue | null {
  const row = T3P1.find(([a]) => a === area);
  if (!row) return null;
  return { value: String(singleArmoured ? row[1] : row[2]), ref: `IS 7098-1 Table 3, ${area} sq mm, ${singleArmoured ? "single core armoured" : "multi-core / single core unarmoured"} (nominal)` };
}
/** IS 7098-1 Table 2: reduced neutral conductor of 3.5-core cables. */
export function lt7098ReducedNeutral(area: number): IsValue | null {
  const t: Record<number, number> = { 25: 16, 35: 16, 50: 25, 70: 35, 95: 50, 120: 70, 150: 70, 185: 95, 240: 120, 300: 150, 400: 185, 500: 240, 630: 300 };
  return t[area] ? { value: String(t[area]), ref: `IS 7098-1 Table 2, main conductor ${area} sq mm` } : null;
}
/** IS 7098-1 Table 5 (same rows as Part 2): inner sheath minimum by the calculated diameter over the laid-up cores. */
export const lt7098InnerSheath = (dia: number): IsValue => { const v = innerSheath(dia); return { value: v.value, ref: v.ref.replace("IS 7098-2", "IS 7098-1") }; };
/** IS 7098-1 Table 6: armour strip thickness / round wire diameter by the calculated diameter under armour. */
export function lt7098Armour(dia: number, kind: "strip" | "wire"): IsValue {
  const rows: [number, number | null, number, string][] = [[13, null, 1.4, "<= 13"], [25, 0.8, 1.6, "13-25"], [40, 0.8, 2.0, "25-40"], [55, 1.4, 2.5, "40-55"], [70, 1.4, 3.15, "55-70"], [Infinity, 1.4, 4.0, "> 70"]];
  const [, strip, wire, band] = rows.find(([up]) => dia <= up)!;
  const useWire = kind === "wire" || strip == null;
  return { value: useWire ? `${wire} round wire` : `4 x ${strip} strip`, ref: `IS 7098-1 Table 6, dia under armour ${dia} mm (${band}), ${useWire ? "round wire" : "flat strip"}` };
}
/** IS 7098-1 Table 8: outer sheath by the calculated diameter under it. Nominal (col 3) used for costing - production practice, not the minimum. */
export function lt7098OuterSheath(dia: number, armoured: boolean): IsValue {
  const rows: [number, number, number][] = [[15, 1.8, 1.24], [25, 2.0, 1.4], [35, 2.2, 1.56], [40, 2.4, 1.72], [45, 2.6, 1.88], [50, 2.8, 2.04], [55, 3.0, 2.2], [60, 3.2, 2.36], [65, 3.4, 2.52], [70, 3.6, 2.68], [75, 3.8, 2.84], [Infinity, 4.0, 3.0]];
  const [up, nom, min] = rows.find(([u]) => dia <= u)!;
  return { value: String(nom), ref: `IS 7098-1 Table 8, dia under sheath ${dia} mm (up to ${up === Infinity ? "above 75" : up}): nominal ${nom}, minimum ${min}${armoured ? " (armoured: col 5 minimum " + min + "; nominal used as production practice)" : ""}` };
}

/**
 * The voltage grade for the IS 7098-2 tables (Puja, 16-Dec-26: "refer IS when the spec is silent"). A grade written as Uo/U is used as
 * written; a bare U ("11 KV") is read as the earthed-system grade of IS 7098-2 Table 4 (6.35/11, 12.7/22, 19/33), and says so.
 */
export function htGrade(kvText: string, erpName = ""): { grade: string; assumed: boolean } | null {
  const src = `${kvText} ${erpName}`.toUpperCase();
  const pair = src.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(?:KV|\b)/);
  if (pair && Number(pair[2]) > 1.1) return { grade: `${pair[1]}/${pair[2]}`, assumed: false };
  const u = Number(src.match(/(\d+(?:\.\d+)?)\s*KV/)?.[1] ?? kvText.match(/^\s*(\d+(?:\.\d+)?)\s*$/)?.[1]);
  const earthed: Record<string, string> = { "11": "6.35/11", "22": "12.7/22", "33": "19/33" };
  return earthed[String(u)] ? { grade: earthed[String(u)], assumed: true } : null;
}

/**
 * IS 7098-2 cl. 11 and 13 require the conductor screen, insulation screen and metallic screen on cables above 1.9/3.3 kV but give
 * no thickness. Where the spec is silent, Laser's approved practice is used (GTP 11828, SBPDCL 3C x 300 11 kV, approved 2024):
 * conductor screen 0.40 mm, insulation screen 0.40 mm, copper tape 0.03 mm; each such value is marked for the tech team's check.
 */
export const HT_SCREEN_PRACTICE = {
  condScreen: { value: "0.4", ref: "IS 7098-2 cl. 11 gives no thickness: Laser approved practice 0.40 mm (GTP 11828, SBPDCL)" },
  insScreen: { value: "0.4", ref: "IS 7098-2 cl. 13.3 gives no thickness: Laser approved practice 0.40 mm (GTP 11828, SBPDCL)" },
  metalScreen: { value: "copper tape 0.03 mm", ref: "IS 7098-2 cl. 13.4 gives no thickness: Laser approved practice copper tape 0.03 mm (GTP 11828, SBPDCL)" },
} as const;
