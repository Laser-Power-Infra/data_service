// Input of the Card No. 3 planner (plan.ts): the same shape as data.py in KGP_Card_No3_Reference_Logic.zip.
// Balances are SFG line balances (PLANNER_LOGIC.md section 0); machines per order are the routes (routes.csv);
// the md block holds the MD decisions plan.py writes in its code, kept here so they can be edited as rules.

/** A core size of an LT order: type (FULL / HALF / MSGR / LIGHTING), size ("300 sq mm"), cores per cable km,
 *  conductor balance, insulation balance (core km), conductor BOM, insulation BOM, SFG conductor name (MD 10-Dec-26: shape, taping). */
export type LtPart = [t: string, sz: string, r: number, balC: number, balI: number, bomC: string | null, bomI: string | null, cn?: string];

export type LtOrder = {
  k: string; po: string; mc: string; party: string; cable: string; lot: string;
  /** Big cable (laying 5 km/day, armouring 7 km/day) or small. */
  big: boolean;
  parts: LtPart[];
  /** Laying, inner sheath, armouring and outer sheath balances (km). */
  L: number; N: number; A: number; F: number;
  /** Conductor machine, per core type where it differs (pcond); insulation machine (default Extruder 22). */
  cond?: string; pcond?: Record<string, string>; insm?: string;
  /** Cores per cable (3.5 for 3.5 core). */
  cores?: number;
  /** Laying machine (Laying 5 / Laying 7 / DT-9 / ABC), sheath extruder, armour type. */
  lay?: string; sh?: string; arm: string;
  bomL?: string | null; bomN?: string | null; bomA?: string | null; bomF?: string | null;
  /** Insulation compound (XLPE / PVC). */
  ins?: string;
  taped?: boolean;
  /** AB cable; oc = BOM of the PVC outer core per core type. */
  abc?: boolean; oc?: Record<string, string>;
  route?: string;
};
export type HtOrder = {
  k: string; po: string; mc: string; party: string; cable: string; lot: string;
  kv: number; sz: string; C: number; I: number; bomC?: string | null; bomI: string | null;
  /** SFG conductor name. */
  cn?: string;
};
export type AcsrOrder = {
  k: string; po: string; mc: string; party: string; cable: string; lot: string;
  bal: number; m: string; bom: string;
  /** FG drum size and metres per drum (RAW MATERIALS REQUIREMENT sheet). */
  drum: string; mpd: number;
};

/** MD decisions plan.py carries in its code. */
export type No3Md = {
  /** MD 03-Dec-26: this party first at every stage, no stock limits. */
  prioParty: string; prioLabel: string;
  /** MD 08-Dec-26: lots taken to the front, with their decimal run order. */
  prioLots: Record<string, number>; prioLotLabel: string;
  /** MS-14: orders already running, first after the priority party. */
  ms14First: string[];
  /** The AB cable order whose 19-wire phase conductor is made on Skip (12+7)-1 from a Skip 10 7-wire core. */
  skip1Order: string | null;
  /** Skip 10 makes that 7-wire core only after these ACSR orders are finished. */
  skip10CoreAfter: string[];
  /** ACSR machine → the order it starts with (in this order: Skip 8, then Skip 10). */
  acsrFirst: Record<string, string>;
  /** MD rule update 10-Dec-26 in force (MS-11 / MS-19, wires from IS 8130, DT-9). Off for Card No. 3 as issued. */
  dec10?: boolean;
  /** MD 10-Dec-26: the only orders still laid on Laying 5; every other Laying 5 order goes to DT-9. */
  laying5?: string[];
  /** MD rule 11-Dec-26 (A–L) in force: armour size campaign, stock limits, no idle machine, MS-11 / MS-19 capacities. */
  dec11?: boolean;
  /** MD rule 11-Dec-26 (L): the only machines that stop – the MD marked them "not to run". No breakdown is assumed. */
  notToRun?: string[];
};

export type No3Input = {
  dataTime: string;
  bom: Record<string, [material: string, kgPerKm: number][]>;
  lotRun: Record<string, number>;
  lt: LtOrder[];
  ht: HtOrder[];
  htSeq: string[];
  acsr: AcsrOrder[];
  men: Record<string, number | string>;
  md: No3Md;
};

/** The MD decisions as plan.py has them for Card No. 3 (08/09-Dec-26). */
export const CARD3_MD: No3Md = {
  prioParty: "G.R. Infra",
  prioLabel: "Priority · MD 03-Dec-26",
  prioLots: { "PL-037": 25.1, "PL-043": 25.2, "PL-044": 25.3, "PL-045": 25.4 },
  prioLotLabel: "Priority · MD 08-Dec-26",
  ms14First: ["294"],
  skip1Order: "308",
  skip10CoreAfter: ["321", "300"],
  acsrFirst: { "Skip 8": "300", "Skip 10": "321" },
};
