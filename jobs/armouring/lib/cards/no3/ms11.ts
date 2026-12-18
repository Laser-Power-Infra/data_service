// KGP planner rule update 10-Dec-26 (MD): MS-11 / MS-19 configurations (Praveen Paul mail 10-Dec-26), conductor shape and
// taping from the SFG conductor name and wires from IS 8130 Table 2 (both MD 10-Dec-26), and the new laying machine DT-9.

/** B: the SFG conductor name says the shape and the taping. null = name says neither – to confirm. */
export const shapeOf = (name: string | undefined): "sector" | "round" | null =>
  /SHAPED\s+CONDUCTOR/i.test(name ?? "") ? "sector" : /COMPACT\s+CONDUCTOR/i.test(name ?? "") ? "round" : null;
export const tapedOf = (name: string | undefined) => /NCWST/i.test(name ?? "");

/** C: IS 8130 Table 2, aluminium compacted / shaped conductor, minimum number of wires. */
export function wiresIsMin(sqmm: number): number {
  if (sqmm <= 50) return 6;
  if (sqmm <= 70) return 12;
  if (sqmm <= 150) return 15;
  if (sqmm <= 300) return 30;
  return 53;
}
/** C, MD-approved 10-Dec-26 (card1_rules v2): the smallest of 7 / 19 / 37 / 61 wires at or above the IS minimum. */
export const wiresOf = (sqmm: number) => [7, 19, 37, 61].find((w) => w >= wiresIsMin(sqmm)) ?? 61;

export type Ms11Config = "MS-11 full" | "MS-19" | "MS-11 split";
/** A, checks 1–3: the configurations a job can run on, first = the one used in single mode. */
export function ms11Configs(wires: number, shape: "sector" | "round" | null, taped: boolean): Ms11Config[] {
  if (wires > 37) return ["MS-11 full"];
  if (shape === "round" && !taped) return ["MS-11 full", "MS-19"];
  return ["MS-11 full", "MS-11 split"];
}
/** A, MD: MS-11 runs single; MS-19 + MS-11 split only when the 37-wire need is above 14 core km a day. */
export const ms11Mode = (need37PerDay: number) => (need37PerDay > 14 ? "MS-19 + MS-11 split" : "MS-11 single");

/** D: DT-9 minimum size – up to 4 cores 70 sq mm, above 4 cores 16 sq mm (3.5 cores counts as 4). */
export const dt9Ok = (sqmm: number, cores: number) => sqmm >= (Math.ceil(cores) > 4 ? 16 : 70);
/** D: DT-9 km a day – shaped 8, round 12; AB cable with double insulation always 12. */
export const dt9Rate = (shape: "sector" | "round" | null, abc: boolean) => (abc || shape === "round" ? 12 : 8);

/** F: the card text (no AI text) – configurations and checks as the MD gave them. */
export const MS11_CONFIG_TABLE = [
  { config: "MS-11 full", cages: "6+12+18+24", wires: "up to 61", taping: "Yes", shape: "Sector + round" },
  { config: "MS-19", cages: "6+12+18", wires: "37", taping: "No (until MD confirms taping head fitted)", shape: "Round only" },
  { config: "MS-11 split", cages: "24 cage (18 wires) + 19-wire input from Skip (12+7)-1 / -2", wires: "37", taping: "Yes", shape: "Sector + round" },
];
export const MS11_CHECKS = [
  "Wires > 37 → MS-11 full; MS-19 not available that day",
  "Wires ≤ 37, round, untaped → MS-19 (or MS-11)",
  "Wires ≤ 37, sector or taped → MS-11 split (or full); never MS-19",
  "Split job: 7-wire core on Skip 8 / Skip 10 only (not Skip 11) → 19-wire on Skip (12+7)-1 / -2 → MS-11 split",
  "Adani taped 19-wire input → Skip (12+7)-2 only",
  "Same day: MS-11 full OR (MS-19 + MS-11 split), never both",
];
export const MS11_SINGLE_RULE = "MD: run MS-11 single; MS-19 + MS-11 split only if the 37-wire need is above 14 core km a day";
/** MD rule 11-Dec-26 (J): replaces the single / split rule above on cards planned under it. */
/** MD rule 11-Dec-26 (J): why a day ran MS-11 full and not MS-19 + MS-11 split (code on the card, days counted). */
export const SPLIT_NOT_CHOSEN = {
  J1: "Day's 37-wire need (within the waiting limits) is 14 core km or less – MS-11 full makes all of it",
  J2: "MS-19 + MS-11 split would make less – jobs above 37 wires, or sector / taped jobs (MS-19 takes round untaped only, 12 a day)",
  J3: "MS-19 not to run (MD) – MS-11 split alone (12) is below MS-11 full (14)",
} as const;
export type SplitCode = keyof typeof SPLIT_NOT_CHOSEN;
export const MS11_RULE_11DEC = "MD rule 11-Dec-26: MS-11 full 14 OR MS-19 12 + MS-11 split 12 core km a day, never both; the day's need is shared within each machine's limits";
