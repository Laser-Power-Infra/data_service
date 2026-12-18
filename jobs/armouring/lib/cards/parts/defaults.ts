// Production Card folder (MD 12-Dec-26, "KGP Production Card – Parts 10 to 15" mails): the 15 parts with the MD's exact
// names and file names, who each is for, and the fixed rule values of Parts 10–15 (logic file "KGP_Parts_10-15_Logic_and_
// Defaults_12Dec26.md"). These are the defaults every card prints; a rules version may override them under `parts`
// (rules.parts.routes / controlRules / purposeCodes / instructedBy / consumptionLimitPct / fgForkliftMaxInch / inCharge /
// fgYard), MD only. Values the MD left open stay null and print blank. Pure.
import { forPlant, type PlantId } from "../../plants.ts";


/** One entry of the folder: `key` is what the access list grants ("3.supply", "4", "pva" …). */
export type PartDef = { key: string; no: number; name: string; forWho: string; built: boolean };

/** Parts 1–15 in the MD's order and wording; Part 3 is split into its four cards (access is given per card). */
export const PARTS: readonly PartDef[] = [
  { key: "1", no: 1, name: "Part 1 – Summary", forWho: "Top management · Responsible Mukesh Sharma", built: true },
  { key: "2", no: 2, name: "Part 2 – All Machines at a Glance", forWho: "Top management · plant head", built: true },
  { key: "3.issue", no: 3, name: "Raw Material Issue (incl. daily issue plan)", forWho: "RM store (Prabhat Ranjan Pal, Santosh Ratho)", built: true },
  { key: "3.supply", no: 3, name: "RM Supply Plan", forWho: "Sanjay", built: true },
  { key: "3.drum", no: 3, name: "Drum Assembly", forWho: "V. Shrikant Rao (assembly by Dilip Singh)", built: true },
  { key: "3.rmj", no: 3, name: "Raw Material Requirement Justification", forWho: "Top management", built: true },
  { key: "4", no: 4, name: "Part 4 – Drawing & Conductor", forWho: "Mukesh Sharma", built: true },
  { key: "5", no: 5, name: "Part 5 – Insulation & Sheath", forWho: "Kamlesh Sharma", built: true },
  { key: "6", no: 6, name: "Part 6 – Sioplas & Curing", forWho: "Kamlesh Sharma", built: true },
  { key: "7", no: 7, name: "Part 7 – Laying", forWho: "Kamlesh Sharma", built: true },
  { key: "8", no: 8, name: "Part 8 – Armouring", forWho: "Kamlesh Sharma", built: true },
  { key: "9", no: 9, name: "Part 9 – Labour", forWho: "Debika Pan (roster) · plant head", built: true },
  { key: "10", no: 10, name: "Part 10 – SFG Transfer (Machine to Machine)", forWho: "SFG transfer in-charge · hydra / forklift team", built: true },
  { key: "11", no: 11, name: "Part 11 – KGP Control Tower", forWho: "MD · rule owners", built: true },
  { key: "12", no: 12, name: "Part 12 – Rewinding", forWho: "Rewinding 22 / 23 operators", built: true },
  { key: "13", no: 13, name: "Part 13 – Consumption", forWho: "Top management · stores · Mukesh Sharma", built: true },
  { key: "14", no: 14, name: "Part 14 – Unapproved Orders List", forWho: "MD", built: true },
  { key: "15", no: 15, name: "Part 15 – FG Transfer", forWho: "FG yard · SFG transfer in-charge · dispatch", built: true },
  { key: "pva", no: 16, name: "Plan vs Actual (PROVISIONAL)", forWho: "Shift supervisors | Section heads · Mukesh Sharma · Kamlesh Sharma · MD", built: true },
];
export const PART3_TITLE = "Part 3 – Raw Material";
export const PART_KEYS = PARTS.map((p) => p.key);

/** File name of Parts 10–15 (folder structure mail: "<prefix>_Card_No<n>.pdf"), without ".pdf". */
export const PART_FILE: Record<number, string> = {
  10: "10_KGP_SFG_Transfer",
  11: "11_KGP_Control_Tower",
  12: "12_KGP_Rewinding",
  13: "13_KGP_Consumption",
  14: "14_KGP_Unapproved_Orders_List",
  15: "15_KGP_FG_Transfer",
};
export const partFile = (no: number, cardNo: number | null, plant: PlantId) => forPlant(plant, `${PART_FILE[no] ?? `Part${no}`}_Card_No${cardNo ?? "–"}`);

export type Route = { from: string; to: string; handling: string; fromMachines: string[]; toMachines: string[] };
export type ControlRule = { rule: string; group: string; owner: string; escalationH: number };

/** Part 10 route / handling table (MD 29-Nov-26). `fromMachines` / `toMachines` match the card's machine names (prefix). */
export const ROUTES: readonly Route[] = [
  { from: "Conductor machine", to: "Extruder 22 / 35", handling: "Hydra", fromMachines: ["Skip", "MS-", "Buncher", "WD"], toMachines: ["Extruder 22", "Extruder 35"] },
  { from: "Extruder 22 / 35", to: "Laying 5 / 7 · DT-9 · Skip 1602", handling: "Forklift", fromMachines: ["Extruder 22", "Extruder 35"], toMachines: ["Laying 5", "Laying 7", "DT-9", "Skip 1602"] },
  { from: "Laying 5 / 7 · DT-9", to: "Extruder 51 / 52 (inner)", handling: "Hydra", fromMachines: ["Laying 5", "Laying 7", "DT-9"], toMachines: ["Extruder 51", "Extruder 52"] },
  { from: "Extruder 51 / 52 (inner)", to: "Armouring 5", handling: "Hydra", fromMachines: ["Extruder 51", "Extruder 52"], toMachines: ["Armouring 5"] },
  { from: "Armouring 5", to: "Extruder 51 / 52 (outer)", handling: "Hydra", fromMachines: ["Armouring 5"], toMachines: ["Extruder 51", "Extruder 52"] },
  { from: "MS-11", to: "Sioplas 4", handling: "Hydra", fromMachines: ["MS-11"], toMachines: ["Sioplas 4"] },
  { from: "Sioplas 4", to: "Boiler 7", handling: "Hydra", fromMachines: ["Sioplas 4"], toMachines: ["Boiler 7"] },
  { from: "Empty drum ≤ 1600", to: "Machine", handling: "By hand", fromMachines: [], toMachines: [] },
  { from: "Empty drum > 1600", to: "Machine", handling: "Hydra / forklift", fromMachines: [], toMachines: [] },
];

/** Part 11 rules (owner and escalation hours). */
export const CONTROL_RULES: readonly ControlRule[] = [
  { rule: "0", group: "Data only from SFG dashboard – never Grid", owner: "MD", escalationH: 4 },
  { rule: "R", group: "Roster", owner: "Debika Pan", escalationH: 4 },
  { rule: "A", group: "Attendance", owner: "Sujoy Chowdhury", escalationH: 4 },
  { rule: "P", group: "Production as per card", owner: "Mukesh Sharma · Kamlesh Sharma", escalationH: 4 },
  { rule: "S", group: "Plant series (P726Y / P126Y)", owner: "Jayanta · Sambhu", escalationH: 4 },
  { rule: "D", group: "Drum size from RM Requirement sheet", owner: "Samrat", escalationH: 4 },
  { rule: "E", group: "ERP allocation filled same day", owner: "Samrat", escalationH: 4 },
];

export type PartDefaults = {
  routes: Route[];
  controlRules: ControlRule[];
  purposeCodes: string[];
  /** Part 12: the fourth name is open (null = blank). */
  instructedBy: (string | null)[];
  /** Part 13: null until the MD sets it (the Code column stays blank). */
  consumptionLimitPct: number | null;
  /** Part 15: drum up to this size (inch) → forklift, above → hydra. */
  fgForkliftMaxInch: number;
  /** Part 10 / 15: SFG transfer in-charge, MD to assign. */
  inCharge: string | null;
  /** Part 15: FG yard location, until configured. */
  fgYard: string | null;
};

export const PART_DEFAULTS: PartDefaults = {
  routes: [...ROUTES],
  controlRules: [...CONTROL_RULES],
  purposeCodes: ["Length cut", "Drum change", "Fault removal", "Rewind for test", "Other"],
  instructedBy: ["Mukesh", "Debika", "Kamlesh", null],
  consumptionLimitPct: null,
  fgForkliftMaxInch: 50,
  inCharge: null,
  fgYard: null,
};

/** The defaults with whatever a rules version sets under `parts`. */
export function partDefaults(rules: unknown): PartDefaults {
  const o = (rules && typeof rules === "object" ? (rules as { parts?: Partial<PartDefaults> }).parts : null) ?? {};
  return { ...PART_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) } as PartDefaults;
}
