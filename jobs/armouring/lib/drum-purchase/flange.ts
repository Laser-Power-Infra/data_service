// Drum purchase (guide 4.3): requisitions name flanges ("WOODEN FLANGE-84*3+(1 SEG) C32"), the cards name drums
// ("84×35×38×3\"+ extra segment"). A flange is diameter × thickness × C (+ segments); drums with different barrel
// widths share one flange, so stock and need are matched by flange, never by drum. Pure functions.

export type Flange = { dia: number; thick: number; c: number | null; seg: number };
export type Kind = "flange" | "inner_batten" | "outer_batten" | "gutka" | "tie_rod" | "bush_plate" | "other";

const NUM = /\d+(?:\.\d+)?/g;

/** "WOODEN FLANGE-43\" * 2.25C 13\"G4", "wooden flange-60x3x27c", "WOODEN FLANGE - 60 X 2 X C22+1 SEG" → the flange; null if not a wooden flange. */
export function parseFlange(name: string): Flange | null {
  let s = name.toUpperCase();
  if (!/FLANGE/.test(s) || /STEEL|MOTOR|VALVE|MS |MILD|GEAR|HEATER|ALUMIN|STRAINER|NRV|SHAFT|MOUNTED/.test(s)) return null;
  s = s.slice(s.indexOf("FLANGE") + 6);
  const segM = /\(?\s*(\d+)?\s*SEG(?:MENT)?\s*\)?/.exec(s);
  const seg = segM ? Number(segM[1] ?? 1) : 0;
  if (segM) s = s.replace(segM[0], " ");
  s = s.replace(/G\d+/g, " "); // grade "G4"
  let c: number | null = null;
  const c1 = /C\s*(\d+(?:\.\d+)?)/.exec(s);
  const c2 = /(\d+(?:\.\d+)?)\s*C\b/.exec(s);
  const cm = c1 ?? (c2 && (s.match(NUM)?.length ?? 0) >= 3 ? c2 : null);
  if (cm) {
    c = Number(cm[1]);
    s = s.replace(cm[0], " ");
  }
  const n = (s.match(NUM) ?? []).map(Number);
  if (n.length < 2) return null;
  // "43*13*2.25", "54X18X2.5", "48 X 2.25 X 18": C written without its letter; the thickness is the small one (2 to 4 in).
  if (c === null && n.length >= 3) {
    const thick = [n[1], n[2]].find((x) => x <= 4);
    const cc = [n[1], n[2]].find((x) => x > 4);
    if (thick !== undefined && cc !== undefined) return { dia: n[0], thick, c: cc, seg };
  }
  return { dia: n[0], thick: n[1], c, seg };
}

const fmt = (n: number) => String(Number(n.toFixed(2)));
/** "84×3+1seg C32", "43×2.25 C13", "42×2" (C not known). */
export const flangeKey = (f: Flange) => `${fmt(f.dia)}×${fmt(f.thick)}${f.seg ? `+${f.seg}seg` : ""}${f.c !== null ? ` C${fmt(f.c)}` : ""}`;

/** "DRUM - 43 X 15 X 28 X 2.25", "84×35×38×3\"+ extra segment" → the flange it needs, C unknown (dia × thickness, segments). */
export function drumFlange(drum: string): Flange | null {
  const s = drum.toUpperCase();
  const n = (s.replace(/RDSO/g, "").match(NUM) ?? []).map(Number);
  if (n.length < 4) return null;
  return { dia: n[0], thick: n[3], c: null, seg: /SEG/.test(s) ? 1 : 0 };
}

/** What kind of drum material an item name is. */
export function kindOf(name: string): Kind {
  const s = name.toUpperCase();
  if (parseFlange(s)) return "flange";
  if (/OUTER\s*(LEGG?ING|LAGING|BATTEN)/.test(s)) return "outer_batten";
  if (/LEGG?ING|BATTEN|LAGING/.test(s)) return "inner_batten";
  if (/GUTKA|GUTKHA/.test(s)) return "gutka";
  if (/TIE ROD|^TS \(/.test(s)) return "tie_rod";
  if (/BUSH PLATE|^PLATE \(/.test(s)) return "bush_plate";
  return "other";
}

type Item = { code: string; dia: number | null; thick: number | null; c: number | null; seg: number };

/** The flange item a parsed flange is: same diameter, thickness and segments, and the same C when C is given; null unless exactly one. */
export function matchFlange(f: Flange, items: Item[]): string | null {
  const same = items.filter((i) => i.dia === f.dia && i.thick === f.thick && i.seg === f.seg);
  const hit = f.c === null ? same : same.filter((i) => i.c === f.c);
  return hit.length === 1 ? hit[0].code : null;
}
