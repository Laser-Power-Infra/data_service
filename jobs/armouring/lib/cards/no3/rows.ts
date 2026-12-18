// Card No. 3 planner lines → card rows (render.py lines 1–35 and 63–68 of KGP_Card_No3_Reference_Logic.zip):
// Extruder 35 jobs shown under Extruder 22 and Extruder 51 jobs under Extruder 52 (not the AB cable orders, which stay on
// Extruder 51), one line per day + machine + order + job + core, lines below 0.05 dropped, and WD14 / WD17 working on
// the days the machines they feed work.
import { addDays } from "../calendar.ts";
import type { Day, Feed, PlanRow } from "../sheet.ts";
import type { No3Input } from "./input.ts";
import type { No3Plan, No3Row } from "./plan.ts";

/** MD decision 30-Nov-26: Extruder 35 and Extruder 51 not used; same jobs, same dates on Extruder 22 / Extruder 52. */
export const MOVE: Record<string, string> = { "Extruder 35": "Extruder 22", "Extruder 51": "Extruder 52" };
/** WD14 / WD17 run on the days their machines run. */
export const WD_FEEDS: [string, string[]][] = [
  ["WD14", ["MS-14", "MS-11", "MS-19", "Skip (12+7)-1", "Skip (12+7)-2", "Skip 10", "Skip 11", "Buncher 4"]],
  ["WD17", ["Skip 8", "Skip 10"]],
];
/** The planner's stock limits, on the cover as "Proposed – awaiting MD OK" (PLANNER_LOGIC.md section 3). */
export const PROPOSED_LIMITS: { value: string; where: string }[] = [
  { value: "21 core km", where: "MS-14 / Skip 11: conductor waiting per order" },
  { value: "32 core km", where: "MS-14: all conductor waiting for Extruder 22" },
  { value: "36 core km", where: "Skip (12+7)-2 taped: own conductor waiting" },
  { value: "40 core km", where: "Skip (12+7)-2: conductor waiting for Extruder 35 · Skip (12+7)-1: own conductor waiting" },
  { value: "60 core km", where: "Skip (12+7)-2 compact / Skip 11 AB cable: own conductor waiting" },
  { value: "90 core km", where: "Buncher 4: conductor waiting" },
  { value: "44 core km", where: "Extruder 35 / Extruder 22: insulated core waiting for Laying 7" },
  { value: "26 core km", where: "Extruder 22: insulated core waiting for Laying 5" },
  { value: "22 km", where: "Laying 5 / Laying 7: laid + inner-sheathed waiting" },
  { value: "9 km / 16 km", where: "Extruder 51 / 52 inner sheath: inner-sheathed waiting (first / second pass)" },
  { value: "0.1 core km / 0.06 km", where: "Small balance = 0: below 0.1 core km (conductor, insulation), below 0.06 km (laying, inner, armouring, outer)" },
  { value: "½ day", where: "Extruder 22 stays on one compound while it has at least half a day of work" },
];

/** MD rule 11-Dec-26: the values the MD fixed (A–L); they replace the proposed limits they cover. */
export const MD_RULES_11DEC: { value: string; where: string }[] = [
  { value: "7 / 10 km/day", where: "A · Armouring 5: big cable 7, small cable 10 – never the actual production average" },
  { value: "Size campaign", where: "B · Armouring 5 keeps the running armour size while cable of it is ready or coming (about half a day's stop accepted)" },
  { value: "Running size first", where: "C · Extruder 51 / 52 inner sheath: cable of the armour size running on Armouring 5 first" },
  { value: "Run order, B first", where: "D · Armouring lots in Club & Run run order within the running size; next size = earliest pending lot's" },
  { value: "20 km per armour size", where: "E · Inner-sheathed stock ahead of Armouring 5" },
  { value: "No limit", where: "F · Laid cable waiting" },
  { value: "No limit", where: "G · Insulated core waiting" },
  { value: "32 / 40 core km", where: "H · Conductor waiting: Extruder 22 32 · Extruder 35 40" },
  { value: "Ready cable runs", where: "I · DT-9, Laying 5, Laying 7, Skip 1602, Extruder 51 / 52: no idle machine – \"Rule I · ready cable run\"" },
  { value: "14 | 12 | 12 | 12.6", where: "J · Core km/day: MS-11 full | MS-19 | MS-11 split | MS-14 · same day MS-11 full OR (MS-19 + MS-11 split)" },
  { value: "≥ 50 % left · 70–80 km / 500 km", where: "K · Lot clubbing at approval (Club & Run): same cable joins if conductor not started or ≥ 50 % still to make" },
  { value: "MD \"not to run\" only", where: "L · No breakdown or maintenance assumed" },
];
/** The proposed limits still proposed under MD rule 11-Dec-26 (the rest are replaced by it). */
export const PROPOSED_AFTER_11DEC = PROPOSED_LIMITS.filter((x) => /Small balance|compound/.test(x.where));

export type No3Labels = { labels: string[] };
export type CardRow = PlanRow & No3Labels & { d: number };

const halt = (r: No3Row) => r.k === "halt";

/** The card's job lines (render.py JOBS): relabelled, merged, lines below 0.05 dropped (halts kept). */
export function cardJobs(plan: No3Plan, input: Pick<No3Input, "lt">): No3Row[] {
  const ab = new Set(input.lt.filter((o) => o.insm === "Extruder 51").map((o) => o.po));
  const moved = plan.rows.map((r) => {
    if (ab.has(r.po)) return { ...r, mat: { ...r.mat } };
    const swap = (v: string) => Object.entries(MOVE).reduce((s, [a, b]) => s.replaceAll(a, b), v);
    const out = { ...r, mat: { ...r.mat } } as No3Row;
    for (const k of Object.keys(out) as (keyof No3Row)[]) if (typeof out[k] === "string") (out as Record<string, unknown>)[k] = swap(out[k] as string);
    return out;
  });
  const m = new Map<string, No3Row>();
  for (const r of moved) {
    const key = JSON.stringify([r.d, r.machine, r.k, r.job, r.core]);
    const t = m.get(key);
    if (t) {
      t.qty += r.qty;
      for (const [a, b] of Object.entries(r.mat)) t.mat[a] = (t.mat[a] ?? 0) + b;
    } else m.set(key, r);
  }
  return [...m.values()].filter((r) => r.qty >= 0.05 || halt(r));
}

const kgText = (kg: number) => Math.round(kg).toLocaleString("en-US");
const splitPc = (pc: string) => {
  const i = pc.indexOf(" · ");
  return i < 0 ? { customer: pc, cable: pc } : { customer: pc.slice(0, i), cable: pc.slice(i + 3) };
};
/** "Conductor · MS-14 · 10 Dec" / "Insulated core · In stock" → the feed as an object. */
function feedOf(feed: string, d0: Day): Feed[] {
  const parts = feed.split(" · ");
  const item = parts[0];
  const at = /^(\d{2}) ([A-Z][a-z]{2})$/.exec(parts.at(-1) ?? "");
  if (parts[1] === "In stock") return [{ item, source: "STOCK" }];
  if (parts[1] === "None") return [{ item, source: "STOCK" }];
  if (at && parts.length >= 3) {
    const year = Number(d0.slice(0, 4));
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mo = months.indexOf(at[2]);
    const y = mo < Number(d0.slice(5, 7)) - 1 ? year + 1 : year;
    const day = `${y}-${String(mo + 1).padStart(2, "0")}-${at[1]}`;
    return [{ item, source: "MACHINE", fromMachine: parts.slice(1, -1).join(" · "), firstDay: day, lastDay: day }];
  }
  if (/WD1[47]/.test(feed)) return [{ item: parts.slice(0, -1).join(" · ") || item, source: "MACHINE", fromMachine: parts.at(-1)! }];
  return [{ item: feed, source: "STOCK" }];
}

/**
 * Card rows in the dashboard's shape. `group` gives a machine's process group (rules); labels carry plan.py's row
 * text (Compound change, Strip change, Day shift only, n shifts, FG drums…, then to Poly Park, Priority · MD …).
 */
export function cardRows(plan: No3Plan, input: Pick<No3Input, "lt">, d0: Day, group: (m: string) => string): (PlanRow & No3Labels)[] {
  const jobs = cardJobs(plan, input);
  const rows: CardRow[] = jobs.map((r) => {
    const mats = Object.entries(r.mat).filter(([, kg]) => kg !== 0);
    const { customer, cable } = splitPc(r.pc);
    const acsr = r.job === "ACSR on FG drums";
    return {
      d: r.d, version: "", rowNo: 0, day: addDays(d0, r.d), process: group(r.machine), machine: r.machine, prodOrder: r.po, mc: r.mc, partyCable: r.pc, lot: r.lot,
      qty: +r.qty.toFixed(2), unit: r.unit, sizeCore: r.core, material: mats.length ? mats.map(([m, kg]) => `${m} ${kgText(kg)} kg`).join(" · ") : "–",
      feed: r.feed, feedStatus: halt(r) ? "halt" : acsr ? "drum" : "ok", job: r.job, drumNote: acsr ? r.extra : null,
      materials: mats.map(([material, kg]) => ({ material, kg: Math.round(kg * 100) / 100 })), timeUsed: 0,
      customer: halt(r) ? "–" : customer, cable: halt(r) ? r.pc : cable, jobSpec: r.job, change: /change$/i.test(r.extra), feeds: halt(r) ? [{ item: "Halt", source: "HALT" }] : feedOf(r.feed, d0),
      labels: r.extra ? [r.extra] : [],
    };
  });
  // WD14 / WD17: a line on each day a machine they feed works; quantity = the rod those jobs use (kg).
  for (const [wd, feeds] of WD_FEEDS) {
    const fed = rows.filter((x) => feeds.includes(x.machine) && x.feedStatus !== "halt");
    for (const [d, list] of Map.groupBy(fed, (x) => x.d)) {
      const rod = new Map<string, number>();
      for (const x of list) for (const m of x.materials ?? []) if (/\brod\b/i.test(m.material)) rod.set(m.material, (rod.get(m.material) ?? 0) + m.kg);
      const by = feeds.filter((f) => list.some((x) => x.machine === f));
      rows.push({
        d, version: "", rowNo: 0, day: addDays(d0, d), process: group(wd), machine: wd, prodOrder: [...new Set(list.map((x) => x.prodOrder))].join(", "), mc: "",
        partyCable: `Drawn aluminium wire · ${by.join(" · ")}`, lot: "–", qty: +[...rod.values()].reduce((s, k) => s + k, 0).toFixed(2), unit: "kg rod", sizeCore: "–",
        material: rod.size ? [...rod].map(([m, k]) => `${m} ${kgText(k)} kg`).join(" · ") : "–", feed: "Aluminium rod · store", feedStatus: "ok", job: "Wire drawing",
        drumNote: null, materials: [], timeUsed: 0, customer: "–", cable: `Drawn aluminium wire · ${by.join(" · ")}`, jobSpec: "Wire drawing", change: false,
        feeds: [...rod.keys()].map((m) => ({ item: m, source: "RM_STORE" as const })), labels: ["Day shift only"],
      });
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- d is only the sort key
  return rows.toSorted((a, b) => a.d - b.d).map(({ d, ...r }, i) => ({ ...r, rowNo: i + 1 }));
}
