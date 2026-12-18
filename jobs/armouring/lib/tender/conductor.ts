// Bare overhead conductors (ACSR / AAAC / AAC) for the CSD, the drum drawing and the costing (Puja, 16-Dec-26: a drum drawing failed
// with "cable OD unknown" on ACSR Panther). The stranding comes from the spec / GTP value, else the ERP name's brackets
// ("(30/7/3.00)" = 30 aluminium + 7 steel wires of 3.00 mm; "(19/3.94)" = 19 wires of 3.94 mm), else the IS 398 table of the code name.
// Layers are concentric: 1, 6, 12, 18, 24 ... wires; OD = wire dia x (2 x layers + 1) for equal wires (IS 398 calculation).
import { parseItem } from "../gtp/auto/parse-item.ts";

export interface Strands { kind: "ACSR" | "AAAC" | "AAC"; alN: number; alD: number; stN: number; stD: number; od: number; kgAl: number; kgSt: number; ref: string; standard: string }

/** IS 398 code names with their stranding (Part 2 ACSR, Part 4 AAAC), used only when neither the spec nor the name gives it. */
const IS398: Record<string, { kind: Strands["kind"]; alN: number; alD: number; stN: number; stD: number; ref: string }> = {
  "ACSR SQUIRREL": { kind: "ACSR", alN: 6, alD: 2.11, stN: 1, stD: 2.11, ref: "IS 398-2" }, "ACSR WEASEL": { kind: "ACSR", alN: 6, alD: 2.59, stN: 1, stD: 2.59, ref: "IS 398-2" },
  "ACSR RABBIT": { kind: "ACSR", alN: 6, alD: 3.35, stN: 1, stD: 3.35, ref: "IS 398-2" }, "ACSR RACCOON": { kind: "ACSR", alN: 6, alD: 4.09, stN: 1, stD: 4.09, ref: "IS 398-2" },
  "ACSR DOG": { kind: "ACSR", alN: 6, alD: 4.72, stN: 7, stD: 1.57, ref: "IS 398-2" }, "ACSR WOLF": { kind: "ACSR", alN: 30, alD: 2.59, stN: 7, stD: 2.59, ref: "IS 398-2" },
  "ACSR PANTHER": { kind: "ACSR", alN: 30, alD: 3.0, stN: 7, stD: 3.0, ref: "IS 398-2" }, "ACSR ZEBRA": { kind: "ACSR", alN: 54, alD: 3.18, stN: 7, stD: 3.18, ref: "IS 398-2" },
  "ACSR MOOSE": { kind: "ACSR", alN: 54, alD: 3.53, stN: 7, stD: 3.53, ref: "IS 398-2" },
};

const r2 = (v: number) => Math.round(v * 100) / 100;

export function conductorStrands(erpName: string, gtpStranding?: string): Strands | null {
  const fam = parseItem(erpName);
  if (fam.type !== "conductor") return null;
  const kind = (fam.conductor === "ACSR" || fam.conductor === "AAAC" || fam.conductor === "AAC" ? fam.conductor : "AAAC") as Strands["kind"];
  const text = gtpStranding || fam.stranding;
  let alN = 0, alD = 0, stN = 0, stD = 0, ref = "";
  const three = text.match(/(\d+)\s*\/\s*(\d+)\s*\/\s*(\d*\.?\d+)/), two = text.match(/^(\d+)\s*\/\s*(\d*\.?\d+)$/);
  if (three) { alN = +three[1]; stN = +three[2]; alD = stD = +three[3]; ref = gtpStranding ? "spec / GTP stranding" : "ERP item name stranding"; }
  else if (two) { alN = +two[1]; alD = +two[2]; ref = gtpStranding ? "spec / GTP stranding" : "ERP item name stranding"; }
  else {
    const t = IS398[`${kind} ${fam.codeName}`.toUpperCase()];
    if (!t) return null;
    ({ alN, alD, stN, stD } = t); ref = `${t.ref}, ${kind} ${fam.codeName}`;
  }
  if (kind !== "ACSR") { stN = 0; stD = 0; }
  const rings = ringsOf(alN, alD, stN, stD);
  const last = rings[rings.length - 1];
  const od = 2 * (last.r + last.d / 2);
  const lay = 1.02;
  const kgAl = alN * (Math.PI * alD * alD) / 4 * 2.703 * lay, kgSt = stN * (Math.PI * stD * stD) / 4 * 7.8 * lay;
  const standard = kind === "ACSR" ? "IS 398 (Part 2)" : kind === "AAAC" ? "IS 398 (Part 4)" : "IS 398 (Part 1)";
  return { kind, alN, alD, stN, stD, od: r2(od), kgAl: r2(kgAl), kgSt: r2(kgSt), ref, standard };
}

/** Concentric rings: steel first (ACSR), then aluminium; a ring holds as many wires as fit round its radius (6, 12, 18 ... for equal wires). */
function ringsOf(alN: number, alD: number, stN: number, stD: number): { r: number; n: number; steel: boolean; d: number }[] {
  const rings: { r: number; n: number; steel: boolean; d: number }[] = [];
  let outer = 0;
  const fill = (count: number, d: number, steel: boolean) => {
    let left = count;
    while (left > 0) {
      const r = rings.length === 0 ? 0 : outer + d / 2;
      const fit = r === 0 ? 1 : Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, d / 2 / r)) + 0.02));
      const n = Math.min(left, fit);
      rings.push({ r, n, steel, d }); left -= n; outer = r + d / 2;
    }
  };
  if (stN) fill(stN, stD, true);
  fill(alN, alD, false);
  return rings;
}

/** Wire centres for the drawing: per layer, ring radius (in wire diameters from the centre) and count. */
export function strandRings(s: Strands): { r: number; n: number; steel: boolean; d: number }[] { return ringsOf(s.alN, s.alD, s.stN, s.stD); }
