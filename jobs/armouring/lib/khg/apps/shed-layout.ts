// Shed A, B, C full layout app (reference/khg-apps/shed-layout.html) – its data and pure logic. The source app reads no
// Google Sheet: REVS, OPEN, B and GATES are typed into its script, so they stay typed in here, text unchanged
// (docs/khg-apps-rules.md section 6). A change to the drawing is a new revision here. Read only; pure.
//
// Coordinates in metres. x: 0 = far end of Shed A, Shed C runs x 82.8 (grid 15) to 188.52 (grid 1).
// y: 0 = road side of Shed C (grid A); grid N = 65.26. Shed A and B: y 48.36 (grid H) to 65.26 (grid N).

/** Block kind, the source's CSS class: m machine, s store / WIP, c CCV line, n suggested, x to decide, p drum handling. */
export type BlockKind = "m" | "s" | "c" | "n" | "x" | "p";
/** id, label, shed / bay, x, y, w (length), h (width), kind, note. */
export type Block = readonly [id: string, label: string, bay: string, x: number, y: number, w: number, h: number, kind: BlockKind, note: string];
/** x, y, w, h, label, new (1 = dashed, not in Utkarsh R8). */
export type Gate = readonly [x: number, y: number, w: number, h: number, label: string, isNew: 0 | 1];
/** Revision name, what changed. */
export type Rev = readonly [name: string, text: string];

export const REVS: readonly Rev[] = [
 ["Rev A, 13-Dec-2026","First full drawing of A, B and C together, on Praveen's CCV route and the 11-Dec drum plan."],
 ["Rev B, 13-Dec-2026","Decided by you: F–L bay split into two fixed crane zones. 7.5 T single girder only over the grid 15 end (CCV take-ups, core drums, copper taping), and only if a full 2600 core drum stays under 7.5 T, else dropped. 15 T over the grid 1 end (drum twister 3600 take-up, strander take-up). The two cranes never work in the same column span."],
 ["Rev B, 13-Dec-2026","Decided by you: CCV take-up stays 2600 mm. Praveen's 3200 proposal dropped: no benefit for us, as taping and drum twister pay-offs are 2600."]
,
 ["Rev C, 13-Dec-2026","Rough sketch after the full discussion of Praveen's points: strander in C with take-up in Shed B next to the CCV pay-offs; CCV take-ups (2600) moved to the F–H side; HV test bay moved; crane zones kept; 630 sq mm 3-core as largest cable; fouls marked in the list."],
 ["Rev C1, 13-Dec-2026","Your correction: conductor goes from the CCV pay-offs in B vertically up to the 3rd floor of A, through the extruders, then down the catenary tube (overhead in B) to the pull-out capstans in C."],
 ["Rev C2 (trial), 13-Dec-2026","Trial for foul 1: CCV take-ups moved beside the pull-out capstans (H–L side, grid 1 end), so the CCV cable no longer crosses the strander. Core drum buffer and HV bay shifted to the grid 15 end of F–H. Rev C1 kept as a copy."]];
export const OPEN: readonly string[] = [
 "17-Dec agenda: cold water trough after the pull-out capstans is not in Praveen's drawing; need, length (about 15–20 m) and place to be confirmed.",
 "Trial fix for foul 1: CCV take-ups beside the capstans (grid 1 end, H–L side). Core drums then travel about 40–60 m by the 15 T crane to the taping buffer.",
 "FOUL: Shed B has only crane brackets. A crane in B is needed for the 2600 strander take-up drum (10–11 t).",
 "Opening in the grid 15 wall on the H–L side for the strander: tell Utkarsh before fabrication.",
 "No space left for a second sheathing line (only a 24 × 2.6 m strip in B).",
 "Drawn wire bobbins travel from wire drawing (A–C) to the strander pay-off across two crane bays: forklift route needed.",
 "Shed A floors: what goes on ground, 6.4 m and 12.2 m (extruders, compound feed, tower base)? Needs Praveen.",
 "Full 2600 core drum weight must be under 7.5 T for the 7.5 T zone; 3600 drum weight table from Praveen.",
 "Two road-side gates (rod in, dispatch): Utkarsh must be told before steel fabrication."
];
export const B: readonly Block[] = [
 // Shed A
 ["A1","CCV tower: extruders on 3rd floor (12.2 m)","A, ground to 3rd floor",3,50,10,8,"c","Your correction 13-Dec: conductor from the pay-offs in B travels vertically up to the third floor of A, through the extruders (triple head), then down the catenary tube to the pull-out capstans in C."],
 ["A2","XLPE compound feed (6.4 m floor)","A first floor 6.4 m",15,49.5,13,4.5,"m","Your instruction: XLPE compound goes to the first floor of A."],
 ["A3","Stair and lift","A",15,59,6,5,"s","Utkarsh asked stair location and width (30-Mar)."],
 ["A4","Electrical / control room","A ground",22,59,7,5,"n","Suggested; position to confirm."],
 // Shed B
 ["B1","CCV pay-off 1","B",34,49.5,9,7,"c","Praveen: pay-offs in Shed B. 2600 conductor drums straight from the strander take-up next door."],
 ["B2","CCV pay-off 2","B",45,49.5,9,7,"c","Second pay-off for continuous run."],
 ["B3","Strander take-up","B (H–L side, at grid 15 wall)",72,49.5,9,6,"m","Decided 13-Dec: strander starts in C, take-up directly in B. Needs an opening in the grid 15 wall and a crane in B (brackets only today) for the 10–11 t drum."],
 ["B4","Full conductor drums waiting (2)","B",57,49.5,13,6,"s","Moves only a few metres to the CCV pay-offs."],
 ["B5","Empty drum return","B",34,58.5,20,5,"s",""],
 ["B6","Spare strip (second sheathing does not fit)","B",57,62,24,2.6,"x","The only free strip left in B; too small for a second sheathing line now."],
 // Shed C, road-side bay A–C (5 T)
 ["C1","Rod store, at rod gate","C · A–C",175,1,12,5,"s","Aluminium rod in through new road-side gate."],
 ["C2","Wire drawing (new, aluminium)","C · A–C",152,1,21,5,"m","Coils 3–4 t on the 5 T crane."],
 ["C3","Drawn wire bobbins (WIP)","C · A–C",134,1,16,5,"s","Bobbins go to the strander pay-off by forklift across C–F and F–L (see open points)."],
 ["C4","Armour wire store","C · A–C",116,1,16,5,"s","Close to armouring across grid C."],
 ["C5","Tape and compound store","C · A–C",98,1,16,5,"s","Copper tape, PVC/PE for sheathing."],
 ["C6","Finished drum store / dispatch","C · A–C",84,6,30,5.5,"s","Outer sheath cut at 500 m, dispatch drums about 10 t: forklift, not the 5 T crane."],
 // C–F (15 T)
 ["C7","Sheathing line 150/200 mm (inner + outer)","C · C–F",92,14,80,6.5,"m","One line for inner and outer sheath. Pay-off at grid 1 end, take-up / 500 m cut towards grid 15."],
 ["C8","Armouring, 84 bobbin","C · C–F",126,26,46,6.5,"m","Pay-off fed by 3600 drum from drum twister; take-up 4200 onto the portals."],
 ["C9","4200 travelling portals (4) on 2 rails","C · C–F",174,14,13,18.5,"p","Armouring take-up and sheathing pay-off face to face; portals shift only when a length is complete. Never lifted by crane."],
 ["C10","Rewinding 1","C · C–F",84,26,12,6.5,"m","May need fewer: outer sheath cuts at 500 m directly."],
 ["C11","Rewinding 2","C · C–F",98,26,12,6.5,"m",""],
 ["C12","Sheathed drums (WIP)","C · C–F",112,26,12,6.5,"s",""],
 // F–L, F–H part
 ["C13","Drum twister (laying-up), 3600 take-up","C · F–L, 15 T zone",150,35.5,37,5.5,"m","Take-up at grid 1 end, next to armouring pay-off: short 15 T crane lift (about 11–12.5 t per km)."],
 ["C14","Copper taping 1","C · F–L, 7.5 T zone",128,35.5,19,5.5,"m","2600 drums."],
 ["C15","Copper taping 2","C · F–L, 7.5 T zone",107,35.5,19,5.5,"m",""],
 ["C16","Taped cores (WIP, 2600)","C · F–L, 7.5 T zone",84,35.5,21,5.5,"s","Feeds drum twister pay-offs."],
 ["C19","CCV take-up 1 (2600)","C · F–L (H–L side), 15 T zone",165,49.5,10.5,6,"c","Trial: beside the pull-out capstans at the grid 1 end, so the cable runs straight with no crossing. 2600 standard, 3200 capable."],
 ["C20","CCV take-up 2 (2600)","C · F–L (H–L side), 15 T zone",176.5,49.5,10.5,6,"c","Core drums go by the 15 T crane down the bay to copper taping."],
 ["C21","Insulated core drums (after CCV)","C · F–L, 7.5 T zone",84,42.5,24,5,"s","Buffer in front of copper taping; drums arrive by crane from the CCV take-ups at the grid 1 end."],
 ["C18","HV test bay (11/33/66 kV, PD)","C · F–L",110,42.5,24,5,"n","Shielded room, suggested."],
 ["C29","Spare","C · F–L",136,42.5,28,5,"n","Freed by moving the CCV take-ups."],
 ["C17","Laid-up drums (WIP, 3600)","C · F–L, 15 T zone",166,42.5,21,5,"s","2 holding positions before armouring."],
 // H–L side
 ["C22","91-wire strander (runs into Shed B)","C · F–L (H–L side)",84,49.5,55,6,"m","Decided 13-Dec: machine in C, take-up through the grid 15 wall into Shed B. No crane lift of full drums in C."],
 ["C27","Strander bobbin feed / WIP","C · F–L (H–L side)",141,49.5,22,6,"s","Drawn wire bobbins staged at the strander pay-off end."],
  // L–N (no crane)
 ["C23","CCV catenary / cooling tube","C · L–N",83,58.5,77,2.2,"c","Starts at the extruders on the 3rd floor of A, comes down over Shed B (overhead) and runs along the Jindal side to the pull-out capstans."],
 ["C24","CCV pull-out capstans","C · L–N",158,57.5,9,4,"c","About 80 m into C (Praveen). Trial: the take-ups are right beside, on the H–L side at the grid 1 end."],
 ["C25","Empty drum store","C · L–N",170,57.5,17,6.5,"s","Near grid 1 gates for drums in."],
 ["C26","Floor route C to B (small material)","C · L–N",83,61.6,74,2.6,"p","Conductor drums no longer cross; route kept for forklift and small material."]
];
export const GATES: readonly Gate[] = [
 [187.7,18,1.6,6,"Grid 1 gate",0],[187.7,40,1.6,6,"Grid 1 gate",0],
 [82,20,1.6,6,"Grid 15 gate",0],[82,40,1.6,6,"Grid 15 gate",0],
 [175,-0.8,6,1.6,"Rod gate (new)",1],[95,-0.8,6,1.6,"Dispatch gate (new)",1],
 [81.9,51,1.6,5,"to B",0],[29.5,54,1.6,5,"B to A",0]
];

// ===== DRAWING (the source's constants and arithmetic) =====

/** Shed C: x of grid 15, length, width; H = y of grid H (the road-side wall of Sheds A and B). */
export const CX = 82.8, CL = 105.72, CW = 65.264, H = 48.36;
/** The drawing's viewBox width in metres (viewBox "-3 -9 214 80"). */
export const VIEW_W = 214;
export const VIEW_BOX = "-3 -9 214 80";

/** Dashed grid lines C, F, H, L: y and where the line starts (H runs through Sheds A and B too). */
export const GRID_LINES: readonly (readonly [y: number, x1: number])[] = [12.318, 34.318, H, 56.318].map((y) => [y, y >= H ? 0 : CX] as const);
/** Grid letters at the grid 1 end. */
export const GRID_LETTERS: readonly (readonly [y: number, letter: string])[] = [[0, "A"], [12.318, "C"], [34.318, "F"], [H, "H"], [56.318, "L"], [CW, "N"]];
/** y of the column marks on every grid 1–15. */
export const COLUMN_YS: readonly number[] = [0, 12.318, 34.318, 56.318, CW];
/** x of column grid `n` (1 at the far end, 15 at the Shed B wall; equal spacing assumed). */
export const gridX = (n: number): number => CX + CL - ((n - 1) * CL) / 14;

/** Crane rails of the A–C and C–F bays: y of the two rails and the label (the source prints the part before " ("). */
export const CRANE_BAYS: readonly (readonly [a: number, b: number, label: string])[] = (
  [[0.5, 11.8, "5 T crane (A–C)"], [12.8, 33.8, "15 T crane (C–F)"]] as const
).map(([a, b, t]) => [a, b, t.split(" (")[0]] as const);

/** One printed line of a block's name: text, y, font size in px (SVG user units). */
export type NameLine = { text: string; y: number; size: string };
/**
 * The block's name inside its rectangle, as the source fits it: one line when it fits at 1.15 px or more, else two lines
 * split near the middle (when they fit at 1.0 px and the block is 3.6 m deep), else only the block's id at 1.6 px.
 */
export function nameLines(b: Block): NameLine[] {
  const [id, l, , , y, w, h] = b;
  const fit = (txt: string) => Math.min(1.75, (w - 1) / (0.56 * txt.length));
  let fs = fit(l);
  if (fs >= 1.15) return [{ text: l, y: y + h / 2 + 0.6, size: fs.toFixed(2) }];
  const a: string[] = [], b2: string[] = [];
  for (const wd of l.split(" ")) (a.join(" ").length < l.length / 2 ? a : b2).push(wd);
  const L1 = a.join(" "), L2 = b2.join(" ");
  fs = Math.min(fit(L1), fit(L2));
  if (fs >= 1.0 && h >= 3.6)
    return [
      { text: L1, y: y + h / 2 - 0.3, size: fs.toFixed(2) },
      { text: L2, y: y + h / 2 + fs + 0.1, size: fs.toFixed(2) },
    ];
  return [{ text: id, y: y + h / 2 + 0.6, size: "1.6" }];
}

/** The two rails and four travelling portals drawn on block C9 (nothing when the revision has no C9). */
export function portals(blocks: readonly Block[] = B): { rails: { x: number; y1: number; y2: number }[]; boxes: { x: number; y: number }[] } {
  const c9 = blocks.find((b) => b[0] === "C9");
  if (!c9) return { rails: [], boxes: [] };
  const [, , , x, y, , h] = c9;
  return {
    rails: [0, 1].map((j) => ({ x: x + 3 + j * 7, y1: y + 0.5, y2: y + h - 0.5 })),
    boxes: [0, 1, 2, 3].map((j) => ({ x: x + 1.5 + (j % 2) * 7, y: y + 2 + Math.floor(j / 2) * 9 + (j % 2) * 2 })),
  };
}

// ===== INFO BOX, LISTS =====

export const blockOf = (id: string, blocks: readonly Block[] = B): Block | undefined => blocks.find((b) => b[0] === id);
/** The info box of a tapped block: title, meta line, note. */
export const infoOf = (b: Block): { title: string; meta: string; note: string } => ({ title: `${b[0]} · ${b[1]}`, meta: `${b[2]} · ${b[5]} × ${b[6]} m`, note: b[8] || "" });
/** The pill in the header: the latest revision. */
export const revTag = (revs: readonly Rev[] = REVS): string => (revs.length ? `${revs[revs.length - 1][0]} · draft for discussion` : "");
/** Revisions, newest first, as the list at the bottom shows them. */
export const revsNewestFirst = (revs: readonly Rev[] = REVS): Rev[] => revs.slice().reverse();

// ===== ZOOM =====

/** Width of the drawing at zoom 1: 1400 px, or the canvas when that is wider. */
export const baseWidth = (canvasWidth: number): number => Math.max(1400, canvasWidth);
export const zoomIn = (z: number): number => Math.min(3, z * 1.3);
export const zoomOut = (z: number): number => Math.max(0.4, z / 1.3);
/** "Fit": the whole drawing in the canvas width. */
export const zoomFit = (canvasWidth: number): number => canvasWidth / baseWidth(canvasWidth);
/** Where the canvas scrolls to (left, px) so a tapped block comes to the middle. */
export const scrollLeftFor = (b: Block, drawingWidth: number, canvasWidth: number): number => Math.max(0, (b[3] + 6) * (drawingWidth / VIEW_W) - canvasWidth / 2);

/** The layer buttons: key (the source's data-l) and label. */
export const LAYERS = [["crane", "Cranes"], ["ccv", "CCV line"], ["names", "Names"]] as const;
export type LayerKey = (typeof LAYERS)[number][0];
