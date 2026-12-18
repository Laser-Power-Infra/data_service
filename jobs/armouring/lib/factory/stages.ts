// Factory part, phase 1 (build plan of 07-Dec-26): the stage bar of an order and the automatic drawing links.
// Pure functions only: the pages load the rows (lib/factory/data.ts) and pass them in.

/** SFG stage codes, in the order a cable is made (as in lib/club). */
export const SFG_STAGES = ["CONDUCTOR", "INSULATION", "LAYING", "INNER", "ARMOURING", "FINISH"] as const;
export type SfgStage = (typeof SFG_STAGES)[number];

/** Every step of the stage bar. RM in, Testing and Dispatch have no data source until later phases. */
export const FACTORY_STAGES = [
  { key: "rm", label: "RM in", sfg: null },
  { key: "conductor", label: "Conductor", sfg: "CONDUCTOR" },
  { key: "insulation", label: "Insulation", sfg: "INSULATION" },
  { key: "laying", label: "Laying", sfg: "LAYING" },
  { key: "inner", label: "Inner sheath", sfg: "INNER" },
  { key: "armouring", label: "Armouring", sfg: "ARMOURING" },
  { key: "outer", label: "Outer sheath", sfg: "FINISH" },
  { key: "testing", label: "Testing", sfg: null },
  { key: "dispatch", label: "Dispatch", sfg: null },
] as const;
export type StageKey = (typeof FACTORY_STAGES)[number]["key"];
export const isStageKey = (s: string): s is StageKey => FACTORY_STAGES.some((f) => f.key === s);

/** Status is always a word; the tone only repeats it in colour. */
export type StageState = "Done" | "In progress" | "Not started" | "Not tracked yet";
export type Tone = "good" | "warning" | "neutral" | "critical";
export const TONE: Record<StageState, Tone> = { Done: "good", "In progress": "warning", "Not started": "neutral", "Not tracked yet": "neutral" };

/** Which later phase brings the data of a step that has none yet. */
export const NOT_TRACKED: Partial<Record<StageKey, string>> = {
  rm: "Material receipts are entered from phase 2 (photo entry).",
  testing: "Cut-section samples and IS sampling come in phase 3.",
  dispatch: "No dispatch data source is connected yet.",
};

export type Line = { stage: string; sfgItem: string; sfgCode: string; netQty: number; doneQty: number; balance: number; sfgBom: string | null; fgItemCode: string | null };

export type StageView = {
  key: StageKey;
  label: string;
  state: StageState;
  /** km made and ordered at this stage (SFG); null for steps without SFG data. */
  done: number | null;
  net: number | null;
  lines: Line[];
};

const EPS = 0.005;
const r2 = (v: number) => Math.round(v * 100) / 100;
const sum = (ls: Line[], f: (l: Line) => number) => ls.reduce((a, l) => a + f(l), 0);

/**
 * The stage bar of one order from its SFG lines. A stage the order does not go through (no SFG line, e.g. an
 * unarmoured cable has no Armouring, a conductor order has only Conductor) is left out of the bar.
 */
export function stageBar(lines: Line[]): StageView[] {
  return FACTORY_STAGES.flatMap((f): StageView[] => {
    if (!f.sfg) return [{ key: f.key, label: f.label, state: "Not tracked yet", done: null, net: null, lines: [] }];
    const ls = lines.filter((l) => l.stage === f.sfg);
    if (!ls.length) return [];
    const done = r2(sum(ls, (l) => l.doneQty));
    const net = r2(sum(ls, (l) => l.netQty));
    const left = ls.some((l) => l.balance > EPS);
    const state: StageState = !left ? "Done" : done > EPS ? "In progress" : "Not started";
    return [{ key: f.key, label: f.label, state, done, net, lines: ls }];
  });
}

/** The first SFG stage with work left; "All stages done" when none; "No SFG lines" when the order has none. */
export function currentStage(bar: StageView[]): string {
  const sfg = bar.filter((s) => s.net !== null);
  if (!sfg.length) return "No SFG lines";
  return sfg.find((s) => s.state !== "Done")?.label ?? "All stages done";
}

/** The stage the order page opens on: the asked one if the order has it, else the current one, else the first. */
export function openStage(bar: StageView[], asked: string | undefined): StageKey {
  if (asked && bar.some((s) => s.key === asked)) return asked as StageKey;
  return (bar.find((s) => s.net !== null && s.state !== "Done") ?? bar.find((s) => s.net !== null) ?? bar[0]).key;
}

/** km still to make at the last stage the order has (outer sheath for a cable, conductor for a conductor order). */
export function kmLeft(bar: StageView[]): number {
  const last = bar.filter((s) => s.net !== null).at(-1);
  return last ? r2(sum(last.lines, (l) => Math.max(0, l.balance))) : 0;
}

// ---- Drawings -------------------------------------------------------------------------------------------------

/** How a drawing finds its orders: by the FG item code in SFG, or by the cable name in Club & Run. */
export const MATCH_KINDS = ["fg_item", "cable"] as const;
export type MatchKind = (typeof MATCH_KINDS)[number];
export const MATCH_LABEL: Record<MatchKind, string> = { fg_item: "FG item code", cable: "Cable (Club & Run name)" };

export type Drawing = { id: number; title: string; url: string; matchKind: string; matchValue: string };

/** Case, spaces and punctuation do not matter: "1.1KV 4C x 300 sqmm" = "1.1 kV 4C X 300 SQMM". */
export const matchKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The drawings that link to an order, each with how it was linked. */
export function drawingsFor(order: { cable: string | null; fgItemCodes: string[] }, drawings: Drawing[]): (Drawing & { via: string })[] {
  const fg = new Set(order.fgItemCodes.map(matchKey));
  const cable = order.cable ? matchKey(order.cable) : "";
  return drawings.flatMap((d) => {
    const v = matchKey(d.matchValue);
    if (!v) return [];
    if (d.matchKind === "fg_item" && fg.has(v)) return [{ ...d, via: `FG item code ${d.matchValue}` }];
    if (d.matchKind === "cable" && cable === v) return [{ ...d, via: `Cable ${d.matchValue}` }];
    return [];
  });
}

/** A drawing link must be a plain https address (a Drive or SharePoint link), never a script or a local path. */
export function checkUrl(url: string): string | null {
  try {
    const u = new URL(url.trim());
    return u.protocol === "https:" ? null : "The link must start with https://";
  } catch {
    return "This is not a web link. Paste the full https:// address of the drawing.";
  }
}
