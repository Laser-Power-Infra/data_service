// Cards 3 and 4 built in the app: the drum need from the Card 1 plan (Card 3 guide v4, 4.1), then the drums to
// assemble and their flanges (Card 4 guide v1, 4.1), with the drum size source update of 24-Nov-26: each order's
// drum comes from the RAW MATERIALS REQUIREMENT sheet (table RaccoonDrum), and S7 gives stock and flanges by drum code.
import { batchGet } from "../sheets/client.ts";
import { addDays, dayIndex } from "./calendar.ts";
import { DRUM_DAYS, heldUp, MISSING, raccoonNote } from "./drums.ts";
import { codeOf, parseDrumStock, type Day, type DrumAssemblyRow, type DrumNeedRow, type DrumStockRow, type PlanRow } from "./sheet.ts";

export const DRUM_SHEETS = {
  S7: { id: "1AwxIYC73AGS2hLL0MEuXAdt2vhE7IWZEu5ELDTp-XBE", name: "KGP Finished Goods Drum Stock & Alternative", tab: "Drum Stock" },
} as const;

/** The grid starts at its header row. */
export type DrumGrids = { stock: unknown[][] };
/** The drum of a production order (RaccoonDrum). */
export type OrderDrum = { prodOrder: string; drumCode: string; drumSize: string; drumKm: number };

export async function readDrumSources(): Promise<DrumGrids> {
  const { id, name, tab } = DRUM_SHEETS.S7;
  const [stock] = await batchGet(id, [`'${tab}'`]).catch((e) => {
    throw new Error(`Cannot read S7 "${name}", tab "${tab}" (${id}): ${e?.message ?? e} – share it with ${process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL} as Viewer`);
  });
  return { stock: stock ?? [] };
}

const whole = (n: number | null) => (n === null ? null : Math.round(n));
/**
 * Guide 3.1: RM AS "DRUM - 48 X 20 X 28 X 2.25 - RDSO" → "48×20×28×2.25 RDSO". A leading "DRUM - " / "DRUM " goes;
 * "STEEL DRUM - …" stays.
 */
export const sizeText = (s: string) =>
  s.replace(/\s+/g, " ").trim().replace(/^DRUM -? ?/i, "").replace(/ X /gi, "×").replace(/\+ EXTRA SEGMENT/i, "+ extra segment").replace(/ - RDSO/i, " RDSO");

/** The last stage of a cable on its FG drum (drumj.py): on a Card No. 3 row (it carries `labels`) the job "Outer sheath"
 * on any machine or "AB cable laying" (Skip 1602); rows of the older planner say "OUTER sheath" in the core column of
 * Extruder 51 / 52. */
const CABLE_JOBS = new Set(["Outer sheath", "AB cable laying"]);
const isCable = (r: PlanRow) =>
  Array.isArray(r.labels) ? CABLE_JOBS.has(r.job) : (r.machine === "Extruder 51" || r.machine === "Extruder 52") && r.sizeCore === "OUTER sheath";
const kind = (r: PlanRow) => (r.feedStatus === "drum" ? "raccoon" : isCable(r) ? "cable" : null);

/**
 * `days`: how many days from day 0 a drum may be due ready and still be counted. Default: the whole card period for a
 * Card No. 3 plan (its rows carry `labels`, drum_asm.py), else the 15 days of the Card 3 / 4 guides.
 */
export function planDrums(plan: PlanRow[], g: DrumGrids, d0: Day, drums: OrderDrum[], days?: number): { need: DrumNeedRow[]; assembly: DrumAssemblyRow[]; stock: DrumStockRow[] } {
  const lastDay = plan.reduce((a, r) => (r.day > a ? r.day : a), d0);
  const window = days ?? (plan.some((r) => Array.isArray(r.labels)) ? dayIndex(lastDay, d0) + 1 : DRUM_DAYS);
  // One row per drum code (the table's key); figures are whole numbers.
  let parsed: DrumStockRow[];
  try {
    parsed = parseDrumStock(g.stock, true);
  } catch (e) {
    throw new Error(`S7 "${DRUM_SHEETS.S7.name}", tab "${DRUM_SHEETS.S7.tab}": ${(e as Error).message}`);
  }
  const stock = [...new Map(parsed.map((s) => [s.drumCode, { ...s, drums: whole(s.drums), flangesKgp: whole(s.flangesKgp), flangesPp: whole(s.flangesPp) }])).values()];
  const drumOf = new Map(drums.map((d) => [d.prodOrder, d]));

  // Guide 4.1 steps 1–4. Sorting keeps the plan's order within a day.
  const picked = plan.filter(kind).sort((a, b) => a.day.localeCompare(b.day));
  const cum = new Map<string, number>();
  const counted = new Map<string, number>();
  const rows = picked.flatMap((r): Omit<DrumNeedRow, "rowNo">[] | DrumNeedRow[] => {
    const drum = drumOf.get(r.prodOrder);
    const raccoon = kind(r) === "raccoon";
    const readyBy = addDays(r.day, raccoon ? -1 : -4);
    if (readyBy >= addDays(d0, window)) return [];
    const base = { version: "", rowNo: 0, usedOn: r.day, readyBy, late: readyBy < d0, fromStock: 0, toAssemble: 0, prodOrder: r.prodOrder, partyCable: r.partyCable, lot: r.lot };
    // No drum in the RM sheet: no drums counted. One row of 0 drums is kept so Card 3 can list the order (MISSING).
    if (!drum) {
      if (counted.has(r.prodOrder)) return [];
      counted.set(r.prodOrder, 0);
      return [{ ...base, drumSize: MISSING, drumCode: null, drumsNeeded: 0, note: null }];
    }
    const km = (cum.get(r.prodOrder) ?? 0) + r.qty;
    cum.set(r.prodOrder, km);
    // drum_asm.py: drums so far = ceil(metres so far ÷ packing length), every day; rounded to 6 dp first so that
    // 0.3 / 0.1 counts as 3 and not as 3.0000…04.
    const total = Math.ceil(Math.round((km / drum.drumKm) * 1e6) / 1e6);
    const drumsNeeded = total - (counted.get(r.prodOrder) ?? 0);
    if (drumsNeeded <= 0) return [];
    counted.set(r.prodOrder, total);
    // AB cable is wound on its drum at laying: the note names the job, as the drum card prints "used on".
    return [{ ...base, drumSize: drum.drumSize, drumCode: drum.drumCode, drumsNeeded, note: raccoon ? raccoonNote(r.machine) : r.job === "AB cable laying" ? `AB cable laying: ${r.machine}` : null }];
  });

  // Step 5, stock first, in the row order of the guide, per drum code (a code not in S7 has none).
  const left = new Map(stock.map((s) => [s.drumCode, s.drums ?? 0]));
  const need: DrumNeedRow[] = rows
    .sort((a, b) => a.readyBy.localeCompare(b.readyBy) || a.usedOn.localeCompare(b.usedOn) || a.drumSize.localeCompare(b.drumSize) || a.prodOrder.localeCompare(b.prodOrder))
    .map((r, rowNo) => {
      const key = codeOf(r);
      const fromStock = Math.min(left.get(key) ?? 0, r.drumsNeeded);
      left.set(key, (left.get(key) ?? 0) - fromStock);
      return { ...r, rowNo, fromStock, toAssemble: r.drumsNeeded - fromStock };
    });

  // Card 4 guide 3 and 4.1: one row per need row still to assemble, by assemble-by date; late rows are due on day 0.
  const toMake: DrumAssemblyRow[] = need
    .filter((r) => r.toAssemble > 0)
    .map((r) => ({ version: "", rowNo: 0, assembleBy: r.late ? d0 : r.readyBy, was: r.late ? r.readyBy : null, drumSize: r.drumSize, drumCode: r.drumCode, drums: r.toAssemble, flangesNeeded: 2 * r.toAssemble, flangesFrom: "", prodOrder: r.prodOrder, partyCable: r.partyCable, lot: r.lot, usedOn: r.usedOn }))
    .sort((a, b) => a.assembleBy.localeCompare(b.assembleBy))
    .map((r, rowNo) => ({ ...r, rowNo }));
  const checked = heldUp(toMake, stock);
  return { need, assembly: toMake.map((r, i) => ({ ...r, flangesFrom: checked[i].flangesFrom })), stock };
}
