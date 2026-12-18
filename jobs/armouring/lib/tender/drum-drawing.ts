// Drum drawing generator (Puja, 16-Dec-26: "the drum drawing generation logic is missing"). Rule: project doc DRUM_CAPACITY_STANDARD.md
// (14-Dec-26): freeboard 50 mm, winding efficiency 95 %, layers n = floor((F - B - 2 x 50) / (2 d)), turns per layer m = floor(T / d),
// capacity = sum(i = 0..n-1) pi x (B + d (2i + 1)) x m / 1000 x 0.95 m. A drum fixed by the GTP / tender is kept and only the length
// per drum is reconsidered; otherwise the item's standard drum (STD DRUM MAP) is checked first, then the smallest drum of the drum
// cost master that holds the length. d = the cable's overall diameter (CSD / spec assessment).
import { drawingSheet, fitInto } from "./drawing-sheet.ts";
import type { Db } from "./sql.ts";
import { parseDrumSize, type DrumSize } from "./costing/export.ts";

export const FREEBOARD_MM = 50;
export const WINDING_EFF = 0.95;
const IN = 25.4;
const r1 = (v: number) => Math.round(v * 10) / 10;

export interface DrumFit { code: string; size: string; drum: DrumSize; layers: number; turns: number; capacityM: number; holds: boolean }

/** Capacity of a drum for a cable of overall diameter d (mm). */
export function drumCapacity(drum: DrumSize, d: number): { layers: number; turns: number; capacityM: number } {
  const F = drum.flangeIn * IN, B = drum.barrelIn * IN, T = drum.traverseIn * IN;
  const layers = Math.max(0, Math.floor((F - B - 2 * FREEBOARD_MM) / (2 * d)));
  const turns = Math.max(0, Math.floor(T / d));
  let m = 0;
  for (let i = 0; i < layers; i++) m += (Math.PI * (B + d * (2 * i + 1)) * turns) / 1000;
  return { layers, turns, capacityM: Math.floor(m * WINDING_EFF) };
}

/** The drum masters: STD DRUM COST rows (code, "F x B x T x flange thk" in inches). */
export async function drumMasters(db: Db): Promise<{ code: string; size: string; drum: DrumSize }[]> {
  const rows = (await db.query(`SELECT data->>'DRUM CODE' AS code, data->>'DRUM SIZE' AS size FROM sheet_snapshot
     WHERE sheet_key = 'CIRCULARS' AND tab_name = 'STD DRUM COST' AND nullif(btrim(data->>'DRUM CODE'), '') IS NOT NULL`)).rows;
  return rows.flatMap((r) => { const drum = parseDrumSize(r.size); return drum ? [{ code: String(r.code).trim(), size: String(r.size).trim(), drum }] : []; });
}

/** The drum for the line: the fixed one (GTP / tender), else the standard drum if it holds the length, else the smallest that does. */
export function chooseDrum(masters: { code: string; size: string; drum: DrumSize }[], od: number, lengthM: number, opts: { fixed?: string; standard?: string }): { fit: DrumFit | null; note: string } {
  const fitOf = (x: { code: string; size: string; drum: DrumSize }): DrumFit => { const c = drumCapacity(x.drum, od); return { ...x, ...c, holds: c.capacityM >= lengthM }; };
  if (opts.fixed) {
    const drum = parseDrumSize(opts.fixed);
    if (drum) {
      const f = fitOf({ code: "as per GTP / tender", size: opts.fixed, drum });
      return { fit: f, note: f.holds ? `drum fixed by the GTP / tender holds ${f.capacityM} m` : `drum fixed by the GTP / tender holds only ${f.capacityM} m against ${lengthM} m: reconsider the length per drum (up to 50 % tolerance allowed)` };
    }
  }
  const std = opts.standard ? masters.find((m) => m.code === opts.standard) : undefined;
  if (std) { const f = fitOf(std); if (f.holds) return { fit: f, note: `standard drum ${std.code} (STD DRUM MAP) holds ${f.capacityM} m` }; }
  const vol = (x: DrumSize) => x.flangeIn * x.flangeIn * x.traverseIn;
  const best = masters.map(fitOf).filter((f) => f.holds).sort((a, b) => vol(a.drum) - vol(b.drum))[0];
  if (best) return { fit: best, note: `${std ? `standard drum ${std.code} holds only ${fitOf(std).capacityM} m; ` : ""}smallest drum that holds ${lengthM} m: ${best.code} (${best.capacityM} m)` };
  return { fit: null, note: `no drum in the drum cost master holds ${lengthM} m of ${od} mm cable: split the length or choose a bigger drum` };
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * GA drawing (Puja, 16-Dec-26: "a GA drawing with all components highlighted; the type of wood not mentioned; the same for steel
 * drums"): front view (flange with arbor hole, drive holes, bolts and cable-end slot) and side elevation (flanges, barrel, tie rods,
 * cable space within the freeboard), every component numbered and listed; dimensions in inch and mm; no material grade or wood type.
 */
export function drumSvg(f: DrumFit, info: { docket: string; item: string; code?: string; od: number; lengthM: number; note: string; date: string; steel?: boolean }, template?: string): string {
  // A drum size drawn once is reused for every later docket (Puja, 16-Dec-26): only the capacity working and title change.
  const ga = template ?? drumGa(f, !!info.steel);
  const work: [string, string][] = [
    ["Drum", `${f.code} - ${f.size} (F x B x T x flange thk, inch)${info.steel ? " - steel drum" : ""}`], ["Cable overall diameter (d)", `${info.od} mm`], ["Length per drum required", `${info.lengthM} m`],
    ["Freeboard / winding efficiency", `${FREEBOARD_MM} mm / ${WINDING_EFF * 100} %`], ["Layers n = floor((F - B - 2 x 50) / 2d)", String(f.layers)],
    ["Turns per layer m = floor(T / d)", String(f.turns)], ["Capacity = sum pi (B + d(2i+1)) m / 1000 x 0.95", `${f.capacityM} m`], ["Result", info.note],
  ];
  const name = `GENERAL ARRANGEMENT (GA) DRAWING OF ${info.steel ? "STEEL " : ""}DRUM ${f.code} (${f.size})`;
  // the stored GA is the picture plus its component list: the picture goes on the sheet, the list below it
  const pic = ga.match(/<svg[\s\S]*<\/svg>/)?.[0] ?? "";
  const parts = ga.match(/<table class="layers">[\s\S]*<\/table>/)?.[0] ?? "";
  const sheet = drawingSheet(fitInto(pic), { title: name, product: `${name} FOR ${info.item}`, drgNo: info.code ? `${info.code}-DD` : f.code, date: info.date, dims: true });
  return `<div class="dd"><div class="sheet">${sheet}</div>${parts}<table class="layers"><tr><th>Capacity working</th><th>Value</th></tr>${work.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>
  <p class="draftnote">Docket ${esc(info.docket)}. DRAFT for technical review (rule: DRUM_CAPACITY_STANDARD, 14-Dec-26). Dimensions in inch (mm).</p></div>`;
}

/** The drum's own GA (views and component list), the same for every docket using this drum size. */
export function drumGa(f: DrumFit, steel: boolean): string {
  const info = { steel };
  const { drum } = f, F = drum.flangeIn * IN, B = drum.barrelIn * IN, T = drum.traverseIn * IN, t = drum.flangeThkIn * IN;
  const W = T + 2 * t;
  const s = Math.min(300 / F, 300 / W);
  const fx = 190, fy = 220, R = (F * s) / 2;                       // front view centre
  const sx = 430, sy = 220 - R;                                     // side view top-left
  const fullCable = F - 2 * FREEBOARD_MM, arbor = Math.max(Math.min(B * 0.25, 90), 60);
  const balloon = (n: number, x: number, y: number, tx: number, ty: number) =>
    `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="#1f3a8a" stroke-width="0.8"/><circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="9" fill="#fff" stroke="#1f3a8a"/><text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" font-family="Arial" font-size="10" text-anchor="middle" fill="#1f3a8a">${n}</text>`;
  const dim = (x1: number, y1: number, x2: number, y2: number, label: string, dx = 0, dy = 0) =>
    `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#c00" stroke-width="0.8" marker-start="url(#a)" marker-end="url(#a)"/>
     <text x="${((x1 + x2) / 2 + dx).toFixed(1)}" y="${((y1 + y2) / 2 + dy).toFixed(1)}" font-family="Arial" font-size="10" fill="#c00" text-anchor="middle">${esc(label)}</text>`;
  const bolts = Array.from({ length: 8 }, (_, i) => { const ang = (i * Math.PI) / 4, r = (B * s) / 2 + 10; return `<circle cx="${(fx + r * Math.cos(ang)).toFixed(1)}" cy="${(fy + r * Math.sin(ang)).toFixed(1)}" r="2.5" fill="#333"/>`; }).join("");
  const front = `
    <circle cx="${fx}" cy="${fy}" r="${R.toFixed(1)}" fill="${info.steel ? "#c9ced6" : "#d8c3a0"}" stroke="#222"/>
    ${info.steel ? "" : Array.from({ length: 5 }, (_, i) => { const y = fy - R + ((i + 1) * 2 * R) / 6; const half = Math.sqrt(Math.max(R * R - (y - fy) ** 2, 0)); return `<line x1="${(fx - half).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(fx + half).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#8b6b3e" stroke-width="0.7"/>`; }).join("")}
    <circle cx="${fx}" cy="${fy}" r="${((B * s) / 2).toFixed(1)}" fill="none" stroke="#555" stroke-dasharray="4 3"/>
    <circle cx="${fx}" cy="${fy}" r="${((arbor * s) / 2).toFixed(1)}" fill="#fff" stroke="#222"/>
    <circle cx="${(fx + (B * s) / 2 * 0.6).toFixed(1)}" cy="${fy}" r="4" fill="#fff" stroke="#222"/><circle cx="${(fx - (B * s) / 2 * 0.6).toFixed(1)}" cy="${fy}" r="4" fill="#fff" stroke="#222"/>
    ${bolts}
    <rect x="${(fx - 3).toFixed(1)}" y="${(fy - (B * s) / 2 - 18).toFixed(1)}" width="6" height="14" fill="#fff" stroke="#222"/>
    ${dim(fx - R, fy + R + 18, fx + R, fy + R + 18, `F ${drum.flangeIn}" (${Math.round(F)} mm)`, 0, 14)}
    <text x="${fx}" y="${fy - R - 12}" font-family="Arial" font-size="11" font-weight="bold" text-anchor="middle">FRONT VIEW</text>`;
  const r = (x: number, y: number, w: number, h: number, fill: string) => `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" stroke="#222"/>`;
  const cyS = sy + R;
  const side = `
    ${r(sx + t * s, cyS - (fullCable * s) / 2, T * s, fullCable * s, "#dfe6ee")}
    ${r(sx + t * s, cyS - (B * s) / 2, T * s, B * s, info.steel ? "#aab2bc" : "#c4a574")}
    ${r(sx, sy, t * s, F * s, info.steel ? "#8f98a3" : "#a9875a")}${r(sx + (t + T) * s, sy, t * s, F * s, info.steel ? "#8f98a3" : "#a9875a")}
    <line x1="${sx - 12}" y1="${cyS - (B * s) / 2 + 8}" x2="${(sx + W * s + 12).toFixed(1)}" y2="${cyS - (B * s) / 2 + 8}" stroke="#333" stroke-width="1.6"/>
    <line x1="${sx - 12}" y1="${cyS + (B * s) / 2 - 8}" x2="${(sx + W * s + 12).toFixed(1)}" y2="${cyS + (B * s) / 2 - 8}" stroke="#333" stroke-width="1.6"/>
    <line x1="${sx - 20}" y1="${cyS}" x2="${(sx + W * s + 20).toFixed(1)}" y2="${cyS}" stroke="#555" stroke-dasharray="6 3"/>
    ${dim(sx + W * s + 30, cyS - (B * s) / 2, sx + W * s + 30, cyS + (B * s) / 2, `B ${drum.barrelIn}"`, 18, 4)}
    ${dim(sx + t * s, sy + F * s + 18, sx + (t + T) * s, sy + F * s + 18, `T ${drum.traverseIn}" (${Math.round(T)} mm)`, 0, 14)}
    ${dim(sx, sy - 10, sx + W * s, sy - 10, `W ${r1(W / IN)}" (${Math.round(W)} mm)`, 0, -6)}
    ${dim(sx + (t + T) * s + 6, sy, sx + (t + T) * s + 6, sy + (FREEBOARD_MM * s), `${FREEBOARD_MM}`, 14, 4)}
    <text x="${(sx + (W * s) / 2).toFixed(1)}" y="${(sy - 28).toFixed(1)}" font-family="Arial" font-size="11" font-weight="bold" text-anchor="middle">SIDE ELEVATION</text>`;
  const parts: [string, string][] = [
    ["Flange (2 nos)", `dia ${drum.flangeIn}" (${Math.round(F)} mm), thickness ${drum.flangeThkIn}" (${r1(t)} mm)`],
    ["Barrel", `dia ${drum.barrelIn}" (${Math.round(B)} mm)`],
    ["Traverse (between flanges)", `${drum.traverseIn}" (${Math.round(T)} mm)`],
    ["Arbor / spindle hole", "centre of each flange"],
    ["Drive holes", "2 per flange"],
    ["Tie rods / through bolts with nuts", "8 per flange, round the barrel"],
    ["Cable end slot", "in the flange, at the barrel"],
    ["Cable space", `kept ${FREEBOARD_MM} mm below the flange rim`],
    ...(info.steel ? [] as [string, string][] : [["Flange battens", "across each flange"] as [string, string]]),
  ];
  const balloons = [
    balloon(1, fx + R * 0.7, fy - R * 0.7, fx + R + 20, fy - R - 6), balloon(2, sx + (t + T / 2) * s, cyS + (B * s) / 4, sx + (t + T / 2) * s, sy + F * s + 50),
    balloon(3, sx + (t + T * 0.85) * s, sy + F * s + 18, sx + W * s + 40, sy + F * s + 40), balloon(4, fx, fy, fx - R - 24, fy - 30),
    balloon(5, fx + (B * s) / 2 * 0.6, fy, fx + R + 22, fy + 30), balloon(6, fx + (B * s) / 2 + 10, fy, fx + R + 22, fy + 70),
    balloon(7, fx, fy - (B * s) / 2 - 11, fx - R - 24, fy - R + 10), balloon(8, sx + (t + T * 0.7) * s, cyS - (fullCable * s) / 2 + 20, sx + W * s + 60, sy + 30),
    ...(info.steel ? [] : [balloon(9, fx - R * 0.5, fy - R + ((2 * R) / 6), fx - R - 24, fy + 60)]),
  ].join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 520" width="760" height="520">
  <defs><marker id="a" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#c00"/></marker></defs>
  ${front}${side}${balloons}</svg>`;
  return `<div>${svg}</div><div><table class="layers"><tr><th>No.</th><th>Component</th><th>Details</th></tr>${parts.map(([a, b], i) => `<tr><td>${i + 1}</td><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table>`;
}

/** The template key of a drum: its size (F x B x T x flange thk) and kind. */
export const drumKey = (f: DrumFit, steel: boolean) => `${steel ? "STEEL " : ""}${f.drum.flangeIn}x${f.drum.barrelIn}x${f.drum.traverseIn}x${f.drum.flangeThkIn}`;
