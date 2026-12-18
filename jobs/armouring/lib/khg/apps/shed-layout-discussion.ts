// The "Shed A, B, C layout discussion" app (reference/khg-apps/shed-layout-discussion.html) inside the dashboard:
// its text, drawings and lists, and the small pure logic of the page. The source app reads no sheet: every line of it is
// typed into the page (as of 13-Dec-2026), so everything below is the source's own text, unchanged, and goes stale until
// the page is next rewritten. Read only: nothing here reads or writes a sheet. Pure.

/** A run of text as the source marks it: plain, bold, a link, or a status tag (Decided / Conflict / Open …). */
export type Inline = string | { b: string } | { href: string; label: string } | { tag: "ok" | "acc" | "wait"; label: string };

/** One SVG element of a drawing, attributes as written in the source (viewBox units = metres). */
export type Shape = {
  el: "rect" | "line" | "text" | "path" | "circle";
  cls: string;
  a: Readonly<Record<string, string>>;
  anchor?: "start" | "middle" | "end";
  fontSize?: string;
  fill?: string;
  text?: string;
};
export type Drawing = { viewBox: string; label: string; shapes: readonly Shape[] };
export type Picture = { alt: string; src: string; width: number; height: number };
export type Dated = { date: string; text: readonly Inline[] };
export type Card = { title: string; points: readonly (readonly Inline[])[] };
export type NavLink = { href: string; label: string; accent?: true };
export type Head = { title: string; intro: string; kpis: readonly { value: string; label: string }[] };
export type Plan = {
  title: string;
  lead: string;
  drawing: Drawing;
  cap: string;
  r8: { title: string; img: Picture; cap: string };
  machines: { title: string; intro: string; head: readonly string[]; rows: readonly (readonly string[])[]; cap: string };
  sent: { title: string; items: readonly Dated[] };
  praveen: { title: string; img: Picture; cap: string };
};
export type Shed = { id: string; title: string; alert?: readonly Inline[]; cards: readonly Card[] };
export type Option = { title: string; sub: string; now?: true; drawing?: Drawing; note?: string; points: readonly (readonly Inline[])[] };
export type Options = { title: string; alert: readonly Inline[]; lead: string; legend: readonly { cls: string; label: string }[]; prev: string; next: string; items: readonly Option[] };
export type Question = { topic: string; question: string; recommended: string };
export type Source = { title: string; href: string; note: string };

/** Other claude.ai apps the source links to, by artifact id → the dashboard page that replaces them. */
export const APP_PAGES: Readonly<Record<string, string>> = { "1mb5V5thnPzoi7C4sVqS4E": "shed-layout" };
const KHG_UNIT_PATH = "/kgp/khg-unit/";
/** Ids of the page's sections carry this prefix, so "#sources" or "#pending" never meet an id of the dashboard page. */
export const ID_PREFIX = "sld-";
export const sectionId = (id: string) => ID_PREFIX + id;

export type LinkTarget = { kind: "anchor" | "page" | "external"; href: string } | { kind: "none" };
/**
 * Where a link of the source goes here: "#x" → the section on this page; a claude.ai app → its dashboard page, or
 * nowhere (text only) when that app has no dashboard page; anything else (mail thread, sheet, doc) → as it is.
 */
export function linkOf(href: string): LinkTarget {
  if (href.startsWith("#")) return { kind: "anchor", href: "#" + sectionId(href.slice(1)) };
  const app = /^https:\/\/claude\.ai\/artifact\/([\w-]+)/.exec(href);
  if (app) return Object.hasOwn(APP_PAGES, app[1]) ? { kind: "page", href: KHG_UNIT_PATH + APP_PAGES[app[1]] } : { kind: "none" };
  return { kind: "external", href };
}

/** Heading of a question card: "Q3 · Shed B use". */
export const questionHead = (i: number, topic: string) => `Q${i + 1} · ${topic}`;


/** Gap between two option cards (.opts gap), px. */
export const OPTION_GAP = 14;
/** How far Previous (-1) / Next (+1) scroll the options: one card and its gap. */
export const scrollStep = (cardWidth: number, dir: 1 | -1) => dir * (cardWidth + OPTION_GAP);
/** Arrow keys on the focused options strip: right = next, left = previous, any other key nothing. */
export const keyStep = (key: string): 1 | -1 | 0 => (key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0);

export const HEAD: Head = {
  title: "Shed A, B, C layout: Praveen's CCV drawing changes the base",
  intro: "Kharagpur CCV Line Building. Praveen's drawing of 10-Dec puts the CCV tower in Shed A, the pay-offs in Shed B and the take-ups at the Shed B end of Shed C. Our rough layout assumed the take-up at the far end. The next redraw has to start from his line. Everything collected so far is below, as of 13-Dec-2026.",
  kpis: [
    {"value": "188.5 m", "label": "A + B + C end to end (30.3 + 52.5 + 105.7)"},
    {"value": "7,002 m²", "label": "Shed C floor, about 75,370 sq ft"},
    {"value": "6", "label": "Layout options drawn or described so far"},
    {"value": "10", "label": "Questions for Deepak ji"},
    {"value": "17-Dec", "label": "Machine layout meeting, 12:00"},
  ],
};

export const NAV: readonly NavLink[] = [
  {"href": "#plan", "label": "Plan"},
  {"href": "#shed-a", "label": "Shed A"},
  {"href": "#shed-b", "label": "Shed B"},
  {"href": "#shed-c", "label": "Shed C"},
  {"href": "#options", "label": "Layout options"},
  {"href": "#decided", "label": "Decided"},
  {"href": "#questions", "label": "Questions"},
  {"href": "#agenda", "label": "17-Dec agenda"},
  {"href": "#pending", "label": "Pending"},
  {"href": "#sources", "label": "Sources"},
  {"href": "https://claude.ai/artifact/1mb5V5thnPzoi7C4sVqS4E", "label": "Full A+B+C drawing ↗", "accent": true},
];

export const PLAN: Plan = {
  title: "Plan of the three sheds, with the CCV line as Praveen drew it",
  lead: "Drawn to scale from Utkarsh drawing R8 and the Utkarsh offers. The CCV line positions are read off Praveen's drawing, so they are approximate. The red box is where his take-ups overlap our rough layout.",
  drawing: { viewBox: "-4 -6 222 92", label: "Plan of sheds A, B and C with bays, cranes and the CCV line", shapes: [
    {"el": "rect", "cls": "b", "a": {"x": "0", "y": "53.36", "width": "30.3", "height": "16.9"}},
    {"el": "rect", "cls": "b", "a": {"x": "30.3", "y": "53.36", "width": "52.5", "height": "16.9"}},
    {"el": "rect", "cls": "b", "a": {"x": "82.8", "y": "5", "width": "105.72", "height": "65.26"}},
    {"el": "line", "cls": "g", "a": {"x1": "82.8", "y1": "17.32", "x2": "188.52", "y2": "17.32"}},
    {"el": "line", "cls": "g", "a": {"x1": "82.8", "y1": "39.32", "x2": "188.52", "y2": "39.32"}},
    {"el": "line", "cls": "g", "a": {"x1": "82.8", "y1": "61.32", "x2": "188.52", "y2": "61.32"}},
    {"el": "line", "cls": "g", "a": {"x1": "0", "y1": "61.32", "x2": "82.8", "y2": "61.32"}},
    {"el": "rect", "cls": "z", "a": {"x": "83.3", "y": "5.5", "width": "104.7", "height": "11.3"}},
    {"el": "rect", "cls": "z", "a": {"x": "83.3", "y": "39.8", "width": "104.7", "height": "21"}},
    {"el": "text", "cls": "th", "a": {"x": "12", "y": "50.5"}, "text": "A"},
    {"el": "text", "cls": "th", "a": {"x": "54", "y": "50.5"}, "text": "B"},
    {"el": "text", "cls": "th", "a": {"x": "133", "y": "2.5"}, "text": "C"},
    {"el": "text", "cls": "tx", "a": {"x": "1", "y": "77"}, "text": "Shed A: 30.3 × 16.9 m, floors 6.4 and 12.2 m, no crane"},
    {"el": "text", "cls": "tx", "a": {"x": "31", "y": "81"}, "text": "Shed B: 52.5 × 16.9 m, 13 m high, 15 T crane (brackets only from Utkarsh)"},
    {"el": "text", "cls": "tx", "a": {"x": "84", "y": "77"}, "text": "Shed C: 105.72 × 65.26 m, clear 10.56 m"},
    {"el": "text", "cls": "tz", "a": {"x": "190", "y": "11.5"}, "text": "A–C 12.3 m · 5 T"},
    {"el": "text", "cls": "tz", "a": {"x": "190", "y": "28.5"}, "text": "C–F 22 m · 15 T"},
    {"el": "text", "cls": "tz", "a": {"x": "190", "y": "50.5"}, "text": "F–L 22 m · 15 T"},
    {"el": "text", "cls": "tz", "a": {"x": "190", "y": "66"}, "text": "L–N 8.9 m"},
    {"el": "text", "cls": "tz", "a": {"x": "86", "y": "11"}, "text": "Road side · wire drawing, rod store (rough layout)"},
    {"el": "text", "cls": "tz", "a": {"x": "86", "y": "28"}, "text": "Sheathing line and 84-bobbin armouring loop (rough layout)"},
    {"el": "text", "cls": "tz", "a": {"x": "118", "y": "44"}, "text": "Drum twister, copper taping, rewinding (rough layout)"},
    {"el": "text", "cls": "tx", "a": {"x": "84", "y": "74"}, "text": "Jindal side (grid N)"},
    {"el": "text", "cls": "tx", "a": {"x": "83", "y": "3.5"}, "text": "Grid 15"},
    {"el": "text", "cls": "tx", "a": {"x": "179", "y": "3.5"}, "text": "Grid 1"},
    {"el": "text", "cls": "tx", "a": {"x": "0", "y": "51"}, "text": "Grid H"},
    {"el": "rect", "cls": "cl", "a": {"x": "84", "y": "40.5", "width": "30", "height": "20.3"}},
    {"el": "text", "cls": "tz", "fill": "#e0115f", "a": {"x": "85", "y": "57"}, "text": "Clash: CCV take-ups"},
    {"el": "text", "cls": "tz", "fill": "#e0115f", "a": {"x": "85", "y": "59.6"}, "text": "vs strander / twister"},
    {"el": "path", "cls": "ccv", "a": {"d": "M8 60 L26 64 L48 65 L62 65.2 L120 65.5 L166 65.6"}},
    {"el": "rect", "cls": "cv", "a": {"x": "5", "y": "56", "width": "6", "height": "7", "rx": ".6"}},
    {"el": "text", "cls": "tz", "a": {"x": "2", "y": "68.6"}, "text": "Tower, accumulator"},
    {"el": "circle", "cls": "cv", "a": {"cx": "50", "cy": "62.5", "r": "1.5"}},
    {"el": "circle", "cls": "cv", "a": {"cx": "57", "cy": "62.5", "r": "1.5"}},
    {"el": "text", "cls": "tz", "a": {"x": "44", "y": "58.5"}, "text": "CCV pay-offs"},
    {"el": "circle", "cls": "cv", "a": {"cx": "95", "cy": "57.5", "r": "1.6"}},
    {"el": "circle", "cls": "cv", "a": {"cx": "105", "cy": "57.5", "r": "1.6"}},
    {"el": "text", "cls": "tz", "fill": "#e0115f", "a": {"x": "96", "y": "53.6"}, "text": "CCV take-ups"},
    {"el": "rect", "cls": "cv", "a": {"x": "158", "y": "64", "width": "3", "height": "3"}},
    {"el": "rect", "cls": "cv", "a": {"x": "164", "y": "64", "width": "3", "height": "3"}},
    {"el": "text", "cls": "tz", "a": {"x": "150", "y": "62.6"}, "text": "Pull-out capstans"},
  ] },
  cap: "The rough layout's zones (shaded) come from the 10-Dec rev 2 page. Bays across Shed C are A–C, C–F, F–L and L–N from the road side to the Jindal side. Shed A and B sit against the grid 15 wall between grids H and N.",
  r8: {"title": "Utkarsh's building drawing R8 (14-May-2026), the latest we have", "img": {"alt": "Utkarsh proposed building plan R8 for buildings A, B and C with crane lines and cross sections", "src": "/khg/shed-layout-discussion/utkarsh-r8.webp", "width": 2000, "height": 1414}, "cap": "Plan of A, B and C with grids, crane travel, bracing and the four end-wall shutters, plus cross sections of each building. It shows no machines, no CCV line and no CCV tube supports. Sent by Utkarsh with offer Rev-05 on 15-May (to you and Akshat, Praveen, Sanjay and Gautam in copy). PDF saved in the project files, shed-abc-layout folder; the .dwg is in the same mail."},
  machines: {
    title: "Machine list placed on this R8 layout",
    intro: "This is the list you gave, which Claude placed on Utkarsh's R8 grid (Shed C bays) for the rough layout page. Your first list (30-Nov) for A, B and C: CCV line, copper taping 2 lines, drum twister, inner sheath line, outer sheath line, armouring, rewinding 2 lines, and 11/33/66 kV test equipment. On 10-Dec this became seven machines in Shed C: sheathing line 150 or 200 mm (one line for inner and outer sheath), armouring 84 bobbin, drum twister, 91-wire strander with 2600 take-up, new aluminium wire drawing, copper taping 2 lines, rewinding 2 lines.",
    head: ["#", "Block on R8 (Shed C)", "Size, m (L x W, estimate)", "Bay"],
    rows: [
      ["1", "Aluminium rod store, at the rod gate", "12 x 5", "A–C"],
      ["2", "Wire drawing (new, aluminium)", "20 x 5", "A–C"],
      ["3", "Drawn wire bobbins (WIP)", "16 x 5", "A–C"],
      ["4", "91-wire strander", "55 x 5", "A–C (to move)"],
      ["5", "Conductor drums, waiting for the hydra", "8 x 5", "A–C (to move)"],
      ["6", "CCV take-up", "40 x 6", "L–N"],
      ["7", "Insulated core drums (after CCV)", "25 x 6", "L–N"],
      ["8", "Empty drum store", "34 x 6", "L–N"],
      ["9, 10", "Copper taping 1 and 2", "18 x 5 each", "F–L"],
      ["11", "Taped cores (WIP)", "38 x 6.5", "F–L"],
      ["12", "Drum twister", "35 x 5", "F–L"],
      ["13", "Laid-up drums (WIP)", "20 x 6.5", "F–L"],
      ["14", "Tape and compound store", "18 x 6.5", "F–L"],
      ["15", "HV test bay (suggested)", "21 x 6.5", "F–L"],
      ["16", "Sheathing line", "85 x 6", "C–F"],
      ["17", "Sheathed drums (WIP)", "16 x 6", "C–F"],
      ["18", "Armouring, 84 bobbin", "45 x 6", "C–F"],
      ["19", "Armoured drums (WIP)", "10 x 6", "C–F"],
      ["20, 21", "Rewinding 1 and 2", "12 x 6 each", "C–F"],
      ["22", "Armour wire store", "16 x 6", "C–F"],
      ["23", "Finished drum store, at the dispatch gate", "22 x 5", "A–C (to move)"],
    ],
    cap: "Gaps used: 6 m clear aisle gate to gate in each 15 T bay, about 2 m between blocks, 1.5 m from end walls. This placement is from before the 10/11-Dec changes and before Praveen's CCV drawing; items 4, 5 and 23 were already marked to move, and the CCV take-up (6) now clashes with Praveen's route. The two road-side gates it assumes are not in R8.",
  },
  sent: {
    title: "Every Utkarsh layout sent so far",
    items: [
      {"date": "6-Mar", "text": ["Building-1 / CCV Building proposal drawings for approval (Sanjay forwarded to you)."]},
      {"date": "12-Mar", "text": ["QRF-646 new schematic drawing for approval (to you and Praveen)."]},
      {"date": "16-Mar", "text": ["Sayantan sent Utkarsh our revised layout for the CCV PEB work."]},
      {"date": "21-Mar", "text": ["Updated drawing; Utkarsh asked whether Shed B needs a crane. Reply: quote B with and without a 15 T crane."]},
      {"date": "30-Mar", "text": ["Revised schematic per our comments. Utkarsh asked: stair location and width in A, length of the extension to the existing building and its eave height, openings for all three buildings, louvers in A and B. Openings were never specified in the mails found."]},
      {"date": "3-Apr", "text": ["Offer with proposal drawing; Sanjay accepted the building geometry on 14-Apr."]},
      {"date": "20-Apr", "text": ["Revised proposal drawing with Building A base plates and STAAD file."]},
      {"date": "15-May", "text": [{"b": "R8, the drawing above"}, ", with offer Rev-05: 9,674 m², Rs 5.67 crore supply and erection for A + B + C."]},
    ],
  },
  praveen: {"title": "Praveen's drawing, as he sent it (KGP NEW CCV LINE, 10-Dec)", "img": {"alt": "Praveen's CCV line layout drawing across sheds A, B and C, plan above and elevation below", "src": "/khg/shed-layout-discussion/praveen-ccv.webp", "width": 1600, "height": 917}, "cap": "Plan on top, elevation below. His mail: \"The line starts in Shed A (tower), runs through Shed B (payoffs) and terminates in Shed C (take-ups and pullout capstans).\" A second sheet, LASER CCV CUTOUT 23-10, shows the same route with one pay-off and one take-up labelled. Both PDFs are saved in the project files under shed-abc-layout."},
};

export const SHEDS: readonly Shed[] = [
  {
    id: "shed-a",
    title: "Shed A: the CCV tower, floors not yet planned",
    cards: [
      {"title": "Building", "points": [["30.3 m long (grid 22 to 27) × 16.9 m wide, plus an 11.9 m wide part at grid 27. Floor area 1,499 m²."], ["Clear height 18 m from floor. Two floors: 6.4 m and 12.2 m (Utkarsh offer R05). The working brief said 12.8 m, so the offer figure should be checked against drawing R8."], ["Floor (mezzanine) area 499.57 m², designed for 20 kN/m² live load, one 1.5 m stair."], ["A 6 m wide extension canopy, 30.3 m long, connects it to the existing building."], ["No crane, decided by you."]]},
      {"title": "What goes here", "points": [[{"tag": "ok", "label": "Decided"}, "CCV tower and accumulator (Praveen's drawing)."], [{"tag": "ok", "label": "Decided"}, "XLPE compound is fed on the first floor."], [{"tag": "acc", "label": "Conflict"}, "You said the CCV pay-off starts on Shed A's ground floor. Praveen's drawing puts the pay-offs in Shed B."], [{"tag": "wait", "label": "Open"}, "What sits on the ground floor, first floor and second floor apart from the tower and compound feed."], [{"tag": "wait", "label": "Open"}, "Building A stair drawing to be reviewed with Utkarsh (tracker MTG-44)."]]},
    ],
  },
  {
    id: "shed-b",
    title: "Shed B: CCV pay-offs, strander take-up and drum holding all want this 16.9 m strip",
    cards: [
      {"title": "Building", "points": [["52.5 m × 16.9 m, 7 bays of 7.5 m, 13 m clear height, mono-slope frame. Area 1,173 m²."], ["Extension canopy 6 m wide × 37.5 m long, bottom at 13 m."], ["15 T crane between grids H and N. Utkarsh fits brackets and load provision only; girder, rail and crane are ours."], ["Its crane line and Shed C's leave a gap of about 4 m: neither hook reaches across."]]},
      {"title": "What goes here", "points": [[{"tag": "ok", "label": "Praveen"}, "CCV pay-offs (two shown on his drawing)."], [{"tag": "wait", "label": "Option"}, "91-wire strander take-up ending in B, so its conductor drum lands next to the CCV pay-off. Praveen finds B congested at 16 m width and will check it."], [{"tag": "wait", "label": "Option"}, "Holding area for drums (your 10-Dec idea, as no machine was planned in B then)."], [{"tag": "ok", "label": "Decided"}, "Internal route C to B to A runs inside the buildings, with flooring on it."], [{"tag": "ok", "label": "Decided"}, "Hydra restricted on the crane floor; forklifts for small material (11-Dec)."]]},
    ],
  },
  {
    id: "shed-c",
    title: "Shed C: seven machines across four bays",
    alert: [
      {"b": "Redraw needed."},
      " The rough layout page (rev 2, 10-Dec night) still uses the all-4200 trolley basis and an assumed CCV take-up. It has to be redrawn on the 11-Dec drum plan and Praveen's CCV route.",
    ],
    cards: [
      {"title": "Building and cranes", "points": [["105.72 m (grid 15 to 1) × 65.264 m (grid A to N), clear height 10.56 m."], ["A–C 12.318 m, road side, one 5 T crane. C–F and F–L 22 m each, designed for 15 T. L–N about 8.9 m, Jindal side, no crane (CCV side)."], ["15 T design data: hook height 7.2 m (accepted), crane weight 12.25 t, max wheel load 11.39 t, non-tandem: never two cranes within one column span."], ["Four 6 × 6 m rolling shutters, all on the end walls (grid 1 and grid 15). None on the road side."], ["Utkarsh supplies girder, cantilever bracket and walkway in C; rail, electricals and cranes are ours."]]},
      {"title": "Machines you want in Shed C", "points": [["Sheathing line 150 or 200 mm, 2 portal pay-offs, 2 take-ups. One line does inner and outer sheath."], ["Armouring, 84 bobbin."], ["Drum twister (laying-up)."], ["91-wire strander, 2600 mm take-up."], ["New aluminium wire drawing machine for the strander."], ["Copper taping, 2 lines."], ["Rewinding, 2 lines (you may need fewer, as outer sheath cuts at 500 m directly)."]]},
      {"title": "Drum plan by stage (latest, 11-Dec)", "points": [["CCV take-up 2600 mm. Praveen proposes 3200; you accept only if it gives double the length."], ["Copper taping 2600 mm pay-off and take-up. Drum twister pay-offs 2600 mm."], ["Drum twister take-up to armouring pay-off: 3600 mm, about 11–12.5 t per km, lifted by the 15 T crane."], ["Armouring take-up to sheathing pay-off 2 (outer): 4200 mm on four travelling portals on two parallel rails, shifted only when a length is complete. Never lifted by crane."], ["Outer sheath cut at 500 m onto dispatch drums of about 10 t. 1 km outer sheath (about 25 t) would need a 30 T system; you are against it."]]},
    ],
  },
];

export const OPTIONS: Options = {
  title: "Layout options so far, oldest to newest",
  alert: [{"b": "Working drawing of all three sheds:"}, " the full-size A, B and C layout (Rev A, 13-Dec) is on its own page. ", {"href": "https://claude.ai/artifact/1mb5V5thnPzoi7C4sVqS4E", "label": "Open the full layout"}, "."],
  lead: "Six versions came out of the chats and meetings between 10 and 11 Dec, plus the four ways to move drums from Shed C to Shed B. Each card now has its drawing on Shed C (grid 1 left, grid 15 right, road side on top). Swipe or use the buttons. The newest basis is outlined.",
  legend: [{"cls": "lm", "label": "Machine "}, {"cls": "ls", "label": "Store / WIP "}, {"cls": "lc", "label": "CCV / drum handling "}, {"cls": "ln", "label": "Suggested "}, {"cls": "lx", "label": "Clash / does not fit"}],
  prev: "Previous",
  next: "Next",
  items: [
    {
      title: "1. First sketch",
      sub: "10-Dec morning, not to scale",
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "2.0", "y": "13.5", "width": "96", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "50.0", "y": "17.6"}, "text": "Sheathing line (full bay)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "2.0", "y": "26.6", "width": "48", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "26.0", "y": "30.7"}, "text": "Armouring"},
        {"el": "rect", "cls": "o-m", "a": {"x": "54.0", "y": "26.6", "width": "24", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "66.0", "y": "30.7"}, "text": "Rewinding 1, 2"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "35.5", "width": "36", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "22.0", "y": "39.6"}, "text": "Drum twister"},
        {"el": "rect", "cls": "o-m", "a": {"x": "44.0", "y": "35.5", "width": "20", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "54.0", "y": "39.6"}, "text": "Copper taping 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "68.0", "y": "35.5", "width": "20", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "78.0", "y": "39.6"}, "text": "Copper taping 2"},
        {"el": "rect", "cls": "o-n", "a": {"x": "20.0", "y": "48.6", "width": "40", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "40.0", "y": "52.7"}, "text": "HV test bay / 2nd sheathing (suggested)"},
        {"el": "rect", "cls": "o-c", "a": {"x": "58.0", "y": "57.0", "width": "44", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "80.0", "y": "60.8"}, "text": "CCV landing / take-up"},
        {"el": "rect", "cls": "o-m", "a": {"x": "50.0", "y": "0.7", "width": "52", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "76.0", "y": "4.0"}, "text": "91-wire strander (towards Shed B end)"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
      ] },
      note: "Not to scale in the original chat; drawn here on the real bay sizes for comparison.",
      points: [
        ["CCV landing, copper taping and drum twister together in the Jindal-side bays (F–L, L–N), so cores travel CCV, taping, twister in a short path."],
        ["Sheathing line along the full C–F bay (about 90–100 m)."],
        ["Armouring and rewinding in C–F, across the aisle."],
        ["Strander towards the Shed B end. 6 m aisle gate to gate in each 15 T bay."],
        ["Grid 1 gates for material in, grid 15 gates for finished drums out."],
        ["Suggested: HV test bay, a second sheathing line, core and finished drum stores."],
      ],
    },
    {
      title: "2. Road-side gates",
      sub: "10-Dec, after you asked about a road-side gate",
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-s", "a": {"x": "2.0", "y": "0.7", "width": "10", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "7.0", "y": "4.0"}, "text": "Rod store"},
        {"el": "rect", "cls": "o-m", "a": {"x": "14.0", "y": "0.7", "width": "22", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "25.0", "y": "4.0"}, "text": "Wire drawing"},
        {"el": "rect", "cls": "o-m", "a": {"x": "40.0", "y": "0.7", "width": "58", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "69.0", "y": "4.0"}, "text": "91-wire strander"},
        {"el": "rect", "cls": "o-m", "a": {"x": "2.0", "y": "13.5", "width": "96", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "50.0", "y": "17.6"}, "text": "Sheathing line"},
        {"el": "rect", "cls": "o-m", "a": {"x": "2.0", "y": "26.6", "width": "48", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "26.0", "y": "30.7"}, "text": "Armouring"},
        {"el": "rect", "cls": "o-m", "a": {"x": "54.0", "y": "26.6", "width": "24", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "66.0", "y": "30.7"}, "text": "Rewinding 1, 2"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "35.5", "width": "36", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "22.0", "y": "39.6"}, "text": "Drum twister"},
        {"el": "rect", "cls": "o-m", "a": {"x": "44.0", "y": "35.5", "width": "20", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "54.0", "y": "39.6"}, "text": "Taping 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "68.0", "y": "35.5", "width": "20", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "78.0", "y": "39.6"}, "text": "Taping 2"},
        {"el": "rect", "cls": "o-n", "a": {"x": "4.0", "y": "48.6", "width": "28", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "18.0", "y": "52.7"}, "text": "HV test bay"},
        {"el": "rect", "cls": "o-n", "a": {"x": "36.0", "y": "48.6", "width": "60", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "66.0", "y": "52.7"}, "text": "2nd sheathing line (space freed)"},
        {"el": "rect", "cls": "o-c", "a": {"x": "58.0", "y": "57.0", "width": "44", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "80.0", "y": "60.8"}, "text": "CCV take-up"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "3", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "6", "y": "-1.6"}, "text": "Rod gate (new)"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "48", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "51", "y": "-1.6"}, "text": "Dispatch gate (new)"},
      ] },
      points: [
        ["Two new road-side gates: one for aluminium rod, one in the middle for dispatch. Not in Utkarsh's drawing."],
        ["Wire drawing and strander moved into the road-side A–C bay, next to the rod gate; conductor goes out of the grid 15 end to B and A."],
        ["HV test bay and second sheathing line in the space freed in F–L."],
        ["Open then: finished 33 kV drums are heavier than the 5 T crane."],
      ],
    },
    {
      title: "3. First to-scale drawing",
      sub: "10-Dec",
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "0.7", "width": "25", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "14.0", "y": "4.5"}, "text": "Wire drawing 25×6"},
        {"el": "rect", "cls": "o-m", "a": {"x": "30.0", "y": "0.7", "width": "55", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "57.5", "y": "4.5"}, "text": "91-wire strander 55×6"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "13.5", "width": "95", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "49.0", "y": "17.6"}, "text": "Sheathing 95×6.5"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "26.6", "width": "50", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "26.5", "y": "30.7"}, "text": "Armouring 50×6.5"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "35.5", "width": "40", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "21.5", "y": "38.8"}, "text": "Drum twister 40×5"},
        {"el": "rect", "cls": "o-m", "a": {"x": "44.5", "y": "35.5", "width": "20", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "54.5", "y": "38.8"}, "text": "Taping 20×5"},
        {"el": "rect", "cls": "o-m", "a": {"x": "67.5", "y": "35.5", "width": "20", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "77.5", "y": "38.8"}, "text": "Taping 20×5"},
        {"el": "rect", "cls": "o-n", "a": {"x": "1.5", "y": "48.6", "width": "30", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "16.5", "y": "52.7"}, "text": "HV bay 30×6.5"},
        {"el": "rect", "cls": "o-x", "a": {"x": "34.5", "y": "48.6", "width": "65", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "67.0", "y": "52.7"}, "text": "2nd sheathing: only ~65 m left"},
        {"el": "rect", "cls": "o-c", "a": {"x": "60.0", "y": "57.0", "width": "40", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "80.0", "y": "60.8"}, "text": "CCV take-up 40×6"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "3", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "6", "y": "-1.6"}, "text": "Rod gate"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "60", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "63", "y": "-1.6"}, "text": "Dispatch"},
      ] },
      points: [
        ["Strander 55 × 6, wire drawing 25 × 6, sheathing 95 × 6.5, armouring 50 × 6.5, second sheathing 65 × 6.5, HV bay 30 × 6.5, taping 20 × 5 each, drum twister 40 × 5, CCV take-up 40 × 6 (m, estimates)."],
        ["Gaps: 6 m aisle, 1.5 m from end walls, 3 m between machines."],
        ["Finding: a full second sheathing line does not fit in F–L, only about 65 m is left."],
      ],
    },
    {
      title: "4. To scale with storage blocks",
      sub: "10-Dec, 23 numbered blocks",
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-s", "a": {"x": "1.5", "y": "0.7", "width": "12", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "7.5", "y": "4.0"}, "text": "1 Rod store"},
        {"el": "rect", "cls": "o-m", "a": {"x": "15.5", "y": "0.7", "width": "20", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "25.5", "y": "4.0"}, "text": "2 Wire drawing"},
        {"el": "rect", "cls": "o-s", "a": {"x": "37.5", "y": "0.7", "width": "16", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "45.5", "y": "4.0"}, "text": "3 Bobbins"},
        {"el": "rect", "cls": "o-x", "a": {"x": "55.5", "y": "0.7", "width": "48.2", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "79.6", "y": "4.0"}, "text": "4 Strander 55 m: does not fit"},
        {"el": "rect", "cls": "o-c", "a": {"x": "1.5", "y": "57.0", "width": "40", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "21.5", "y": "60.8"}, "text": "6 CCV take-up"},
        {"el": "rect", "cls": "o-s", "a": {"x": "43.5", "y": "57.0", "width": "25", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "56.0", "y": "60.8"}, "text": "7 Core drums"},
        {"el": "rect", "cls": "o-s", "a": {"x": "70.5", "y": "57.0", "width": "34", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "87.5", "y": "60.8"}, "text": "8 Empty drums"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "10.5", "y": "39.6"}, "text": "9 Taping 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "21.5", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "30.5", "y": "39.6"}, "text": "10 Taping 2"},
        {"el": "rect", "cls": "o-s", "a": {"x": "41.5", "y": "35.5", "width": "38", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "60.5", "y": "39.6"}, "text": "11 Taped cores"},
        {"el": "rect", "cls": "o-n", "a": {"x": "81.5", "y": "35.5", "width": "21", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "92.0", "y": "39.6"}, "text": "15 HV test"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "48.6", "width": "35", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "19.0", "y": "52.7"}, "text": "12 Drum twister"},
        {"el": "rect", "cls": "o-s", "a": {"x": "38.5", "y": "48.6", "width": "20", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "48.5", "y": "52.7"}, "text": "13 Laid-up"},
        {"el": "rect", "cls": "o-s", "a": {"x": "60.5", "y": "48.6", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "69.5", "y": "52.7"}, "text": "14 Tape, comp."},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "13.5", "width": "85", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "44.0", "y": "17.6"}, "text": "16 Sheathing line 85"},
        {"el": "rect", "cls": "o-s", "a": {"x": "88.5", "y": "13.5", "width": "16", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "96.5", "y": "17.6"}, "text": "17 Sheathed"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "26.6", "width": "45", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "24.0", "y": "30.7"}, "text": "18 Armouring 45"},
        {"el": "rect", "cls": "o-s", "a": {"x": "48.5", "y": "26.6", "width": "10", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "53.5", "y": "30.7"}, "text": "19 Arm."},
        {"el": "rect", "cls": "o-m", "a": {"x": "60.5", "y": "26.6", "width": "12", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "66.5", "y": "30.7"}, "text": "20 Rew 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "74.5", "y": "26.6", "width": "12", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "80.5", "y": "30.7"}, "text": "21 Rew 2"},
        {"el": "rect", "cls": "o-s", "a": {"x": "88.5", "y": "26.6", "width": "16", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "96.5", "y": "30.7"}, "text": "22 Arm. wire"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "3", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "6", "y": "-1.6"}, "text": "Rod gate"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "75", "y": "-0.8", "width": "6", "height": "1.6"}},
        {"el": "text", "cls": "o-gt", "anchor": "middle", "a": {"x": "78", "y": "-1.6"}, "text": "Dispatch"},
      ] },
      note: "Blocks 5 (conductor drums) and 23 (finished drum store) had no room left in A–C; they were marked \"to move\".",
      points: [
        ["Separate WIP store after each line, raw material and empty drum stores, finished drum store at the dispatch gate."],
        ["Wire drawing, bobbins, strander, conductor drums and finished drums in A–C; sheathing, armouring, rewinding and armour wire store in C–F; taping, twister, tape and compound store and HV bay in F–L; CCV take-up, core drums and empty drums in L–N."],
        ["Second sheathing line dropped: it no longer fits once storage is added."],
      ],
    },
    {
      title: "5. Rev 2: 4200 trolley loop",
      sub: "10-Dec night, the page that exists now",
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "0.7", "width": "20", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "11.5", "y": "4.0"}, "text": "Wire drawing"},
        {"el": "rect", "cls": "o-s", "a": {"x": "24.0", "y": "0.7", "width": "50", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "49.0", "y": "4.0"}, "text": "Tape, compound, armour wire stores"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "13.5", "width": "85", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "44.0", "y": "17.6"}, "text": "Sheathing (inner + outer) →"},
        {"el": "rect", "cls": "o-m", "a": {"x": "30.0", "y": "26.6", "width": "45", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "52.5", "y": "30.7"}, "text": "← Armouring"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "13.0", "y": "39.6"}, "text": "Taping 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "25.0", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "34.0", "y": "39.6"}, "text": "Taping 2"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "48.6", "width": "40", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "24.0", "y": "52.7"}, "text": "Drum twister"},
        {"el": "rect", "cls": "o-c", "a": {"x": "48.0", "y": "48.6", "width": "8", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "52.0", "y": "52.7"}, "text": "4200 TU"},
        {"el": "rect", "cls": "o-m", "a": {"x": "48.0", "y": "35.5", "width": "44", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "70.0", "y": "39.6"}, "text": "Strander (H–L side), TU in Shed B"},
        {"el": "rect", "cls": "o-c", "a": {"x": "58.0", "y": "57.0", "width": "44", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "80.0", "y": "60.8"}, "text": "CCV take-up"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
        {"el": "rect", "cls": "o-trk", "a": {"x": "1.5", "y": "21.3", "width": "100", "height": "4"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "a": {"x": "90", "y": "24.2"}, "text": "trolley track"},
        {"el": "rect", "cls": "o-trk", "a": {"x": "96", "y": "25", "width": "3", "height": "25"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "end", "a": {"x": "99", "y": "53"}, "text": "cross track"},
      ] },
      note: "The rev 2 page itself has more detail; this is the same arrangement in outline.",
      points: [
        ["One sheathing line (inner and outer) with armouring beside it running the opposite way in C–F, and a 5 m floor trolley track between."],
        ["Drum twister in F–L with a 4200 take-up at the grid 15 end; a cross track carries the drum to the sheathing pay-off."],
        ["Strander on the H–L side of F–L, take-up inside Shed B. Wire drawing stays in A–C (coils 3–4 t on the 5 T crane)."],
        ["Holding positions: 2 laid-up, 2–3 after inner sheath, 2–3 after armouring. Tape, compound and armour wire stores moved to A–C."],
        [{"href": "https://claude.ai/artifact/6br2RYL6UXdRNby7YJfquw", "label": "Open the rev 2 page"}],
      ],
    },
    {
      title: "6. 11-Dec basis, not yet drawn",
      sub: "Your decisions on 11-Dec and in the crane meeting",
      now: true,
      drawing: { viewBox: "-9 -7 124 82", label: "Shed C plan for this option", shapes: [
        {"el": "rect", "cls": "o-bd", "a": {"x": "0", "y": "0", "width": "105.72", "height": "65.264"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "7.159"}, "text": "A–C"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "12.318", "x2": "105.72", "y2": "12.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "24.317999999999998"}, "text": "C–F"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "34.318", "x2": "105.72", "y2": "34.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "46.318"}, "text": "F–L"},
        {"el": "line", "cls": "o-gl", "a": {"x1": "0", "y1": "56.318", "x2": "105.72", "y2": "56.318"}},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "-1.2", "y": "61.791"}, "text": "L–N"},
        {"el": "text", "cls": "o-bt", "a": {"x": "0", "y": "69.5"}, "text": "Grid 1"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "69.5"}, "text": "Grid 15 (to Shed B, A)"},
        {"el": "text", "cls": "o-bt", "anchor": "end", "a": {"x": "105.7", "y": "-2"}, "text": "Road side"},
        {"el": "text", "cls": "o-bt", "anchor": "middle", "a": {"x": "52", "y": "69.5"}, "text": "Jindal side (CCV)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "13.5", "width": "85", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "44.0", "y": "17.6"}, "text": "Sheathing (inner + outer)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "26.6", "width": "45", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "24.0", "y": "30.7"}, "text": "Armouring"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "13.0", "y": "39.6"}, "text": "Taping 1"},
        {"el": "rect", "cls": "o-m", "a": {"x": "25.0", "y": "35.5", "width": "18", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "34.0", "y": "39.6"}, "text": "Taping 2"},
        {"el": "rect", "cls": "o-m", "a": {"x": "4.0", "y": "48.6", "width": "40", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "24.0", "y": "52.7"}, "text": "Drum twister (3600 TU)"},
        {"el": "rect", "cls": "o-x", "a": {"x": "62.0", "y": "35.5", "width": "40", "height": "6.5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "82.0", "y": "39.6"}, "text": "? strander or CCV take-ups"},
        {"el": "rect", "cls": "o-c", "a": {"x": "40.0", "y": "57.0", "width": "62", "height": "6", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "71.0", "y": "60.8"}, "text": "CCV pull-out capstans (Praveen)"},
        {"el": "rect", "cls": "o-m", "a": {"x": "1.5", "y": "0.7", "width": "20", "height": "5", "rx": ".6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "2.3px", "anchor": "middle", "a": {"x": "11.5", "y": "4.0"}, "text": "Wire drawing"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "23.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "-0.8", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "start", "a": {"x": "1.8", "y": "45.5"}, "text": "In"},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "20", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "23.5"}, "text": ""},
        {"el": "rect", "cls": "o-gate", "a": {"x": "104.9", "y": "42", "width": "1.6", "height": "6"}},
        {"el": "text", "cls": "o-gt", "anchor": "end", "a": {"x": "103.9", "y": "45.5"}, "text": ""},
        {"el": "rect", "cls": "o-c", "a": {"x": "50", "y": "27.8", "width": "3.2", "height": "3.2", "rx": ".4"}},
        {"el": "rect", "cls": "o-c", "a": {"x": "55", "y": "27.8", "width": "3.2", "height": "3.2", "rx": ".4"}},
        {"el": "rect", "cls": "o-c", "a": {"x": "60", "y": "27.8", "width": "3.2", "height": "3.2", "rx": ".4"}},
        {"el": "rect", "cls": "o-c", "a": {"x": "65", "y": "27.8", "width": "3.2", "height": "3.2", "rx": ".4"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "58", "y": "26.6"}, "text": "4 travelling 4200 portals on 2 rails"},
        {"el": "circle", "cls": "o-c", "a": {"cx": "92", "cy": "46", "r": "1.6"}},
        {"el": "circle", "cls": "o-c", "a": {"cx": "100", "cy": "46", "r": "1.6"}},
        {"el": "text", "cls": "o-tx", "fontSize": "1.8px", "anchor": "middle", "a": {"x": "96", "y": "43.6"}, "text": "CCV take-ups (Praveen)"},
      ] },
      note: "Indicative only: this basis has not been drawn properly yet. The dashed pink box is the clash to resolve.",
      points: [
        ["3600 drums up to the armouring pay-off, lifted by crane. 4200 only from armouring take-up to outer sheath."],
        ["Four travelling portal take-up-cum-pay-offs on two parallel rails between armouring and sheathing; no separate trolley."],
        ["Armouring take-up and sheathing pay-off kept face to face, short distance."],
        ["Second crane (7.5 T) only in F–L for taping and twister, and only if the layout splits the bay about 40/60; else dropped."],
        ["No loads carried over machines: keep a drum route."],
        ["Plus Praveen's CCV route (tower A, pay-offs B, take-ups at the grid 15 end of C)."],
      ],
    },
    {
      title: "Drum transfer, Shed C to Shed B",
      sub: "11-Dec crane meeting",
      points: [
        ["A. Floor rail track with a drum trolley."],
        ["B. Drum handling rollers (needs a good floor)."],
        ["C. Drum pushers or battery stackers."],
        ["D. Strander take-up placed inside Shed B (your fourth option; Praveen to check the 16 m width)."],
      ],
    },
  ],
};

export const DECIDED: { title: string; items: readonly Dated[] } = {
  title: "Already decided",
  items: [
    {"date": "16-Nov", "text": ["What goes in Sheds A, B and C to be decided phase by phase after a capacity assessment. Sons' proposal of wire drawing, stranding and multi-stranding in the new shed to be assessed (tracker G5-03, G5-04)."]},
    {"date": "10-Dec", "text": ["Shed C machine list (seven machines above). No crane in Shed A. XLPE compound to Shed A first floor; all other raw material straight to Shed C. Internal hydra route C to B to A, with flooring."]},
    {"date": "10-Dec", "text": ["Shed C ground: only the needed soil cutting, levelling and murrum, then erection (by 29-Dec at the latest). Brick bats and GSB dropped; the floor comes back after the layout is final."]},
    {"date": "10-Dec", "text": ["Wire drawing in the 5 T bay. Strander out of the 5 T bay, take-up towards Shed B. One sheathing line does inner and outer; outer sheath cut at 500 m. Plant barrel rule about 15 × cable diameter."]},
    {"date": "11-Dec", "text": ["Drum plan 2600 / 3600 / 4200 with four travelling portals on two rails (supersedes the all-4200 trolley plan)."]},
    {"date": "11-Dec", "text": ["Cranes: both 22 m bays stay 15 T, non-tandem; 5 T only in the 12.3 m road-side bay; no crane on the CCV side or in Shed A; Shed B brackets only. VFD, overload limiter with load display and radio remote on every crane. Cranes for process work; hydra restricted, forklifts for small material."]},
    {"date": "11-Dec", "text": ["Machine order and delivery become part of the machine layout meeting on 17-Dec, 12:00."]},
    {"date": "13-Dec", "text": ["F–L bay: two fixed crane zones. 7.5 T single girder only over CCV take-ups, core drums and taping (grid 15 end), and only if a full 2600 core drum is under 7.5 T, else dropped. 15 T over drum twister and strander take-up (grid 1 end). Never two cranes in one column span."]},
    {"date": "13-Dec", "text": ["CCV take-up stays 2600 mm; Praveen's 3200 proposal dropped (no benefit, taping and twister pay-offs are 2600)."]},
    {"date": "13-Dec", "text": ["Largest cable for sizing drums, crane loads and sheathing line: 630 sq mm 33 kV 3-core. 132 kV left out for now, to be studied separately. CCV take-up to be quoted as 2600 standard, 3200 capable, as a separate option (estimate Rs 4–8 lakh extra; no supplier mail without your approval)."]},
    {"date": "13-Dec", "text": ["Drum weights: Praveen to give a 3600 drum weight table (400 and 630 sq mm, Al and Cu, 1 km after laying-up and inner sheath). Until then 630 sq mm runs about 800 m per drum, so every lift stays under 15 T."]},
    {"date": "13-Dec", "text": ["Final: no 1 km outer sheath lengths (outer sheath cut at 500 m, about 10 t). Cranes stay 15 T; 4200 drums stay on the portals and are never lifted."]},
    {"date": "13-Dec", "text": ["B–C gap: no rail track or trolley. The 91-wire strander starts in Shed C and its take-up sits directly in Shed B (as you said earlier), so conductor drums are made inside B next to the CCV pay-offs. Needs an opening in the grid 15 wall and a crane in B for the 2600 take-up drum."]},
    {"date": "13-Dec", "text": [{"b": "Changed:"}, " no 7.5 T crane. One 15 T crane over the whole F–L bay (CCV take-ups, taping, drum twister), because there must be no drum hand-over from one crane to another anywhere. Replaces the earlier F–L zone split."]},
  ],
};

export const QUESTIONS: { title: string; lead: string; items: readonly Question[] } = {
  title: "Questions for Deepak ji",
  lead: "Each has my recommendation. Answer in the thread, one at a time, and I will update this page and the tracker.",
  items: [
    {"topic": "CCV route", "question": "Should the redraw take Praveen's drawing as the fixed base: tower in Shed A, pay-offs in Shed B, take-ups at the grid 15 end of Shed C, capstans about 80 m into Shed C along the Jindal side?", "recommended": "Yes. He owns the line, and every other machine has to fit around it. Your earlier note had the pay-off on Shed A's ground floor; confirm which is right with him on 17-Dec."},
    {"topic": "Strander position", "question": "Praveen's take-ups sit on the H–L side near grid 15, where rev 2 put the strander running into Shed B. Where should the strander go now?", "recommended": "Run the strander into Shed B so its 2600 take-up ends right beside the CCV pay-offs. Ask Praveen to check whether take-ups and strander both fit at that end, or whether the strander moves to the C–F side."},
    {"topic": "Shed B use", "question": "Shed B (16.9 m wide) is wanted for CCV pay-offs, the strander take-up and drum holding. Which come first?", "recommended": "CCV pay-offs and the strander take-up first, holding only in what is left. Confirm the 15 T crane in Shed B is still needed for this."},
    {"topic": "Shed A floors", "question": "What goes on Shed A's ground, first (6.4 m) and second (12.2 m) floors beyond the tower and the XLPE feed?", "recommended": "Leave the floors to Praveen's tower layout; ask him on 17-Dec which floors the tower and accumulator use and what space remains."},
    {"topic": "Redraw basis", "question": "Should the Shed C redraw use the 11-Dec drum plan (3600 to armouring, four 4200 portals on two rails)?", "recommended": "Yes, it is your latest decision; rev 2 on the old all-4200 trolley basis should be replaced."},
    {"topic": "Second crane", "question": "With a non-tandem design, a 7.5 T and a 15 T cannot share one span. Keep the 7.5 T in F–L or drop it?", "recommended": "Keep it only if Praveen's 40/60 check shows a clean split; otherwise drop it and keep one 15 T per bay."},
    {"topic": "Road-side gates", "question": "Do you want the two new road-side gates (rod in, dispatch) and an opening in the grid 15 wall? Utkarsh must know before steel is fabricated.", "recommended": "Yes to the rod gate and the grid 15 opening; decide the dispatch gate after the finished drum store is placed. Tell Utkarsh before 29-Dec erection."},
    {"topic": "HV test bay", "question": "Should the HV test bay (shielded room) sit inside Shed C, given the NTPL test set under discussion?", "recommended": "Reserve about 21 × 6 m in F–L now; the HT lab subject decides the final set."},
    {"topic": "Rewinding", "question": "Two rewinding lines, or one, since outer sheath is cut at 500 m directly?", "recommended": "One line, freeing about 12 m in the bay; add a second later if needed."},
    {"topic": "Gautam's layout", "question": "Gautam has not replied to your 18-Nov mail asking for the complete Shed A, B, C layout and the two contracts. Chase him?", "recommended": "Yes. I can draft a short reminder for you to approve; nothing will be sent without your yes."},
  ],
};

export const AGENDA: { title: string; cards: readonly Card[] } = {
  title: "Next machine layout meeting: Thu 17-Dec, 12:00",
  cards: [
    {"title": "Items you added", "points": [["Cold water trough after the pull-out capstans: not in Praveen's drawing. Is it needed, what length (about 15–20 m), and where (Jindal side after the capstans, before the CCV take-ups)? Praveen to confirm."]]},
  ],
};

export const PENDING: { title: string; head: readonly string[]; rows: readonly (readonly string[])[] } = {
  title: "Waiting on others",
  head: ["Who", "What", "Asked", "Status"],
  rows: [
    ["Praveen", "Actual machine lengths and widths from supplier offers", "10-Dec", "Waiting"],
    ["Praveen", "Drum weight table: 3600 mm, 1 km after laying-up and inner sheath (MTG-98)", "11-Dec", "Due 16-Dec"],
    ["Praveen", "40/60 layout check for the 7.5 T crane in F–L (MTG-97)", "11-Dec", "Due 16-Dec"],
    ["Praveen", "3200 CCV take-up study; 132 kV and 630 sq mm 33 kV 3-core analysis (MTG-99 to 101)", "11-Dec", "Waiting"],
    ["Praveen", "Shed B to C drum transfer choice, 4 m crane gap (MTG-103)", "11-Dec", "Waiting"],
    ["Praveen", "CCV line layout in Sheds A, B, C", "10-Dec", "Received 10-Dec"],
    ["Gautam", "Complete layout of Sheds A, B, C and shed and civil contract copies (G1-01)", "18-Nov", "No reply found"],
    ["Utkarsh", "Openings for all buildings (asked by them on 30-Mar), grid 15 wall opening, road-side gates, CCV tube supports", "30-Mar (their question)", "To send"],
    ["Supplier", "4200 portal pay-off / take-up design, drum barrel and width", "Not yet asked", "To ask"],
  ],
};

export const SOURCES: { title: string; items: readonly Source[] } = {
  title: "Where this comes from",
  items: [
    {"title": "Utkarsh R8 drawing and Rev-05 offer, 15-May", "href": "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1865258224685402409", "note": "PDF and .dwg; the full mail chain holds every earlier revision."},
    {"title": "Praveen's CCV drawings, 10-Dec", "href": "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884187640955263456", "note": "Two A0 PDFs; copies in project files, shed-abc-layout folder."},
    {"title": "Rough layout rev 2 page", "href": "https://claude.ai/artifact/6br2RYL6UXdRNby7YJfquw", "note": "Shed C, 22 blocks, 10-Dec night."},
    {"title": "Crane meeting transcript, 11-Dec", "href": "https://docs.google.com/document/d/1n4rqMvEQN0d89DWre8wJYbkTOJBAnN3Bmhyxo8f3KRk/edit", "note": "Cleaned English; Gemini notes have errors."},
    {"title": "Machine layout meeting invite, 17-Dec 12:00", "href": "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1884184974508002770", "note": "Agenda: CCV layout, Shed C layout, sizes, gates, Utkarsh points."},
    {"title": "Utkarsh offers for Sheds A, B, C", "href": "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1879730155084418281", "note": "Gautam's 22-Oct mail with offers R05, POs, BOQs."},
    {"title": "CCV Line Building Tracker", "href": "https://docs.google.com/spreadsheets/d/1fH7tO6RNUlNsraVkMd5z3sPUEh-LzeY8e6n9QQYLDN8/edit", "note": "Civil and erection, gate-wise."},
    {"title": "Expansion tracker", "href": "https://docs.google.com/spreadsheets/d/1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo/edit", "note": "Rows G1-01, G3-07, G5-03, G5-04, MTG-44, MTG-97 to 106."},
    {"title": "Crane indent draft", "href": "https://docs.google.com/spreadsheets/d/16_9aZZ84bXJgxNr2IgR5ypyC8JxdPEN6szFhL8dX-fs/edit", "note": "To Confirm tab holds the portal and drum notes."},
    {"title": "Your request to Gautam, 18-Nov", "href": "https://mail.google.com/mail/?authuser=deepak@laserpowerinfra.com#all/thread-f:1882157718962090902", "note": "Complete layout and contracts; no reply in the thread."},
    {"title": "Working brief and kick-off transcript", "href": "#sources", "note": "Project files: knowledge/layout and knowledge/meetings; old chat \"Shed C, D & A – Required Machines List\"."},
  ],
};

export const FOOTER = "Kept separate from the Lintu shed, drum cages and land filling subjects. Building sizes are from Utkarsh's offers and drawing R8; machine sizes and drum weights are estimates until supplier and Praveen figures arrive. Updated 13-Dec-2026.";

/** Column keys of the page's two lists in the dashboard's shared table (lib/tables/defs-khg-sites.ts), in the source's column order. */
export const MACHINE_KEYS = ["no", "block", "size", "bay"] as const;
export const WAITING_KEYS = ["who", "what", "asked", "status"] as const;
/** Rows of cells → one record per row under the given keys (a missing cell is ""). */
export const keyed = <K extends string>(keys: readonly K[], rows: readonly (readonly string[])[]): Record<K, string>[] =>
  rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])) as Record<K, string>);
/** "Machine list placed on this R8 layout" (table khg-sld-machines). */
export const machineRows = () => keyed(MACHINE_KEYS, PLAN.machines.rows);
/** "Waiting on others" (table khg-sld-waiting). */
export const waitingRows = () => keyed(WAITING_KEYS, PENDING.rows);
