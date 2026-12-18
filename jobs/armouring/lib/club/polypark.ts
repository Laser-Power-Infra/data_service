// Poly Park (Dhulagori) Club & Run rules of 8-Dec-26: prisma/data/polypark_club_and_run_rules_v1.json, codes PCR-….
// Pure functions. A plant follows them when its rulebook holds that ruleset (lib/club/load.ts).
import type { Check, Profile } from "./insight.ts";

/** Settings key of the Poly Park rulebook header, written by scripts/seed-rules.ts. */
export const PP_RULESET = "ruleset:Poly Park Club & Run";
/** Settings key: wire / strip count per armoured cable item, filled by the MD (PCR-I-01..03). */
export const PP_COUNTS = "pp_strip_wire_counts";
/** Item names are matched without regard to spacing or case ("AL/ARM WIRE" = "AL/ARM  WIRE"). */
export const countKey = (cable: string | null | undefined) => (cable ?? "").replace(/\s+/g, " ").trim().toUpperCase();
/** The wire / strip count of a cable item (B5), or null. */
export function countOf(counts: Record<string, number>, cable: string | null | undefined): number | null {
  if (!cable) return null;
  if (counts[cable] !== undefined) return counts[cable];
  const k = countKey(cable);
  for (const [c, n] of Object.entries(counts)) if (countKey(c) === k) return n;
  return null;
}
/** Lot size limits in km of armouring left (PCR-E-03, PCR-E-04). */
export const PP_LOT_KM = { wire: 20, strip: 30 };
/**
 * MD rules 16-Dec-26 (PCR-L-02..04): LT with aluminium armour 200 km of armouring left; covered conductor 400 km of
 * insulation left; AB cable 200 km of cable left to finish.
 */
export const PP_LOT_KM_16DEC = { ltAluminium: 200, covered: 400, ab: 200 };

/** The product of a Poly Park order, from the SFG FG category (FG_LEVEL_4_NAME). HT, LT, covered conductor and AB are never in one lot (PCR-L-01). */
export type PpKind = "HT" | "LT" | "COVERED" | "AB";
export function kindOf(fg: string | null | undefined): PpKind | null {
  const s = (fg ?? "").toUpperCase();
  if (/^HT POWER CABLE/.test(s)) return "HT";
  if (/COVERED CONDUCTOR/.test(s)) return "COVERED";
  if (/\bABC\b|AB CABLE|AERIAL BUNCH/.test(s)) return "AB";
  if (/POWER CABLE/.test(s)) return "LT";
  return null;
}
/** "33 KV" / "- 11KV" / "1.1 KV" in an item name; null when the name has none. */
export function kvOf(name: string | null | undefined): number | null {
  const m = /(\d+(?:\.\d+)?)\s*KV\b/i.exec(name ?? "");
  return m ? Number(m[1]) : null;
}
/** A name compared without case, spacing or dashes ("AL-59-ACS-DOG" = "AL-59 ACS DOG"). */
const norm = (s: string) => s.toUpperCase().replace(/[-–]/g, " ").replace(/\s+/g, " ").trim();
/**
 * The covered conductor of an order (PCR-L-03): its SFG conductor name without the kV and without brackets that hold no
 * figure ("(GENERAL)", "(IS)", "(TPWODL)"): "AL-59 ACS DOG (6/1/4.72) - 33 KV (IS)" -> "AL 59 ACS DOG (6/1/4.72)".
 */
export function coveredConductorOf(conductorItem: string | null | undefined): string | null {
  const s = (conductorItem ?? "").replace(/\([^()\d]*\)/g, " ").replace(/[-–]?\s*\d+(?:\.\d+)?\s*KV\b/gi, " ");
  return norm(s) || null;
}
/** The AB cable item of an order (PCR-L-04): the finished item name without the kV. */
export const abItemOf = (cable: string | null | undefined) => norm((cable ?? "").replace(/[-–]?\s*\d+(?:\.\d+)?\s*KV\b/gi, " ")) || null;
export const COUNT_MAX = 84;

export type Armour = { kind: "strip" | "wire" | "tape"; aluminium: boolean; /** "4×0.6", "1.6"; null = the BOM names no size */ size: string | null };
export type PpExtra = {
  series: "L" | "SP" | null;
  /** Normal ("General") or IS conductor, read from the conductor name in SFG (MD 15-Dec-26); null = the name says neither. */
  grade: "General" | "IS" | null;
  armour: Armour | null;
  armLeftKm: number;
  feedMissing: boolean;
  /** Armouring machine from the wire / strip count (C1–C3); null = count not filled */ machine: string | null;
  /** HT, LT, covered conductor or AB (SFG FG category); null = no lot rule for this product. */
  kind: PpKind | null;
  kv: number | null;
  /** What a lot of this product is made on besides the kind (PCR-L-03, L-04): conductor or item; null for armoured cable. */
  lotItem: string | null;
  /** km counted against the lot limit: armouring left (HT, LT), insulation left (covered conductor), cable left to finish (AB). */
  lotKm: number;
};

/** "400 SQ. MM. COMPACT CONDUCTOR - GENERAL (RDSS8)" -> General; "... - IS ..." -> IS (MD 15-Dec-26, PCR-D-03). */
export function gradeOf(conductorItem: string | null | undefined): "General" | "IS" | null {
  const s = (conductorItem ?? "").toUpperCase();
  return /\bGENERAL\b/.test(s) ? "General" : /\bIS\b/.test(s) ? "IS" : null;
}

/** "STEEL STRIP 4*0.60 MM (N)" -> steel strip 4×0.6. The grade in brackets is not part of the size. */
export function parseArmour(material: string | null): Armour | null {
  const s = (material ?? "").toUpperCase();
  const kind = /STRIP/.test(s) ? "strip" : /WIRE/.test(s) ? "wire" : /TAPE/.test(s) ? "tape" : null;
  if (!kind) return null;
  const m = /(\d+(?:\.\d+)?)(?:\s*[*X]\s*(\d+(?:\.\d+)?))?\s*MM/.exec(s);
  return { kind, aluminium: /ALUMIN/.test(s), size: m ? [m[1], m[2]].filter(Boolean).map(Number).join("×") : null };
}
export const armourText = (a: Armour | null) => (a ? `${a.aluminium ? "aluminium" : "steel"} ${a.kind} ${a.size ?? "(size not in BOM)"}` : null);

const EPS = 1e-6;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** What the Poly Park checks need beyond the shared profile. */
export function ppExtra(mcNo: string | null, p: Profile, count: number | null = null, conductorItem: string | null = null, item: { fg?: string | null; cable?: string | null } = {}): PpExtra {
  const arm = p.stages.ARMOURING;
  const armLeftKm = arm ? r2(Math.max(0, arm.net - arm.done)) : 0;
  // Feed of armouring = what the stage before has made and armouring has not yet taken.
  const prev = p.stages.INNER ?? p.stages.LAYING;
  const armour = parseArmour(p.armour);
  // Inputs stored before 16-Dec-26 carry no FG category: an order with an HT category on its profile is HT, else LT.
  const kind = item.fg !== undefined ? kindOf(item.fg) : p.category === "HT" ? "HT" : "LT";
  // MD 16-Dec-26: a lot is made on the stages still left. Covered conductor and AB: cable left to finish; armoured
  // cable: armouring left, or, once armouring is done, the cable left to finish (outer sheath).
  const lotKm = kind === "COVERED" || kind === "AB" ? p.leftKm : armLeftKm > EPS ? armLeftKm : p.leftKm;
  return {
    kind,
    kv: kvOf(item.cable),
    lotItem: kind === "COVERED" ? coveredConductorOf(conductorItem) : kind === "AB" ? abItemOf(item.cable) : null,
    lotKm,
    series: /^SP/i.test(mcNo ?? "") ? "SP" : /^L/i.test(mcNo ?? "") ? "L" : null,
    grade: gradeOf(conductorItem),
    armour,
    armLeftKm,
    feedMissing: armLeftKm > EPS && (!prev || prev.done - (arm?.done ?? 0) <= EPS),
    machine: armour && count ? machineFor(armour, count) : null,
  };
}

const show = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "not known" : String(v));

/** MD rules of 12-Dec-26 (B2): 10 to 20 percent over the lot limit is allowed and is no reason to split a lot. */
export const PP_LOT_TOLERANCE = 0.2;

/**
 * The Poly Park check table before an order joins a lot. Lots are made on armour size and armouring machine (B1); kV and
 * XLPE / PVC are no lot condition. MD rules 15-Dec-26 (the developer's "these checks are not made" is removed):
 * - HT and LT are never in one lot (SFG FG category "HT POWER CABLE …"); from 16-Dec-26 HT, LT, covered conductor and AB
 *   are four products never mixed (PCR-L-01), each with its own lot rule and limit (PCR-L-02..04).
 * - General and IS conductor are never in one lot (PCR-D-03), read from the conductor name in SFG, not from the MC series.
 * - Same material in one lot, conductor made or not; a lot made earlier whose conductor is all made takes no new order
 *   (PCR-L-06, MD 16-Dec-26; replaces PCR-D-06).
 * - Feed missing → not into a running lot; an order whose conductor is made can become ready while the lot runs: shown (PCR-J-01).
 * Aluminium armour has its machines (B4); its size and count come from the IS standard (B6), whose tables are not in the app yet.
 */
export function ppChecks(o: Profile, lot: Profile[], running = false): Check[] {
  const x = o.pp!;
  const first = lot.find((p) => p.pp?.armour) ?? lot[0];
  const same = (code: string, label: string, pick: (p: Profile) => string | null): Check => {
    const mine = pick(o);
    const theirs = first ? pick(first) : null;
    return { code, label, ok: mine !== null && (!first || mine === theirs), order: show(mine), lot: first ? show(theirs) : "new lot", blocking: true };
  };
  const a = x.armour;
  const unarmoured = x.kind === "COVERED" || x.kind === "AB" || (x.kind === "LT" && !o.armoured);
  // LT with aluminium armour (PCR-L-02): lots on aluminium strip / wire and machine, the IS size is not a lot condition.
  const ltAl = x.kind === "LT" && !!a?.aluminium;
  const [limit, what] =
    x.kind === "COVERED" ? [PP_LOT_KM_16DEC.covered, "covered conductor, insulation left"]
    : x.kind === "AB" ? [PP_LOT_KM_16DEC.ab, "AB cable, cable left to finish"]
    : ltAl ? [PP_LOT_KM_16DEC.ltAluminium, "LT aluminium armour"]
    : a?.kind === "wire" ? [PP_LOT_KM.wire, "wire"] : [PP_LOT_KM.strip, "strip"];
  const max = r2(limit * (1 + PP_LOT_TOLERANCE));
  const total = r2(lot.reduce((s, p) => s + (p.pp?.lotKm ?? 0), 0) + x.lotKm);
  // shortcut: an order is in one lot only, so an order bigger than the limit with its tolerance is let alone into a new
  // lot and marked "to split" into parts of about the limit (B9: order 1037, 72 km → lots of about 25 km).
  const parts = Math.ceil(x.lotKm / limit);
  const alone = !lot.length && x.lotKm > max + EPS;
  const machine = same("B1 machine", "Armouring machine: one per lot (B1, B3, B4)", (p) => p.pp?.machine ?? null);
  const size = ltAl
    ? same("B1", "Armour (ERP BOM): aluminium strip or wire, one per lot (PCR-L-02)", (p) => (p.pp?.armour?.aluminium && p.pp.armour.kind !== "tape" ? `aluminium ${p.pp.armour.kind}` : null))
    : same("B1", "Armour size (ERP BOM): one per lot, strip and wire apart", (p) => (p.pp?.armour?.size && p.pp.armour.kind !== "tape" ? armourText(p.pp.armour) : null));
  const lotKm: Check = {
    code: "B2",
    label: `Lot km (limit ${limit} km ${what}, up to ${max} km with the tolerance)`,
    ok: total <= max + EPS || alone,
    order: alone ? `${x.lotKm} km: split into ${parts} lots of about ${r2(x.lotKm / parts)} km` : `${x.lotKm} km`,
    lot: `${total} km with this order`,
    blocking: true,
  };
  // Covered conductor: same conductor and kV (PCR-L-03); AB cable: same item and kV, small and big apart (PCR-L-04).
  // LT unarmoured cable: no lot rule given yet.
  const product: Check[] =
    x.kind === "COVERED" || x.kind === "AB"
      ? [
          same("PCR-L-03/04", x.kind === "COVERED" ? "Covered conductor: same conductor, one per lot (PCR-L-03)" : "AB cable: same item, one per lot (PCR-L-04)", (p) => p.pp?.lotItem ?? null),
          // An item name without a kV (most AB cable names) is compared as "kV not in the item name".
          same("kV", "Same kV in one lot (PCR-L-03, L-04)", (p) => (p.pp ? (p.pp.kv === null ? "kV not in the item name" : `${p.pp.kv} kV`) : null)),
          ...(x.kind === "AB" ? [same("PCR-D-04", "Small and big ABC never in one lot", (p) => (p.category === "BIG" || p.category === "SMALL" ? p.category : null))] : []),
        ]
      : [{ code: "PCR-L", label: "Lot rule for this product", ok: false, order: "LT unarmoured: no lot rule given yet – MD to give", lot: first ? "–" : "new lot", blocking: true }];
  return [
    ...(unarmoured
      ? [...product, lotKm]
      : [
          // Strip and wire, and two sizes, are never together: the whole armour text must match. A size missing from the BOM
          // fails; HT aluminium armour gets its size from the IS standard (B6): IS construction tables not in the app yet.
          a?.aluminium && !a.size && !ltAl ? { ...size, order: `${armourText(a)} – size from the IS standard (B6), IS tables not in the app yet` } : size,
          lotKm,
          // The machine is known once the MD has filled the wire / strip count (Strip-Wire Count tab); until then it is shown, not stopped.
          x.machine && (!first || first.pp?.machine) ? machine : { ...machine, ok: true, blocking: false, order: x.machine ?? "count not filled" },
        ]),
    same("HT / LT", "HT, LT, covered conductor and AB never in one lot (SFG FG category; PCR-L-01)", (p) => p.pp?.kind ?? null),
    x.grade
      ? same("PCR-D-03", "General / IS conductor: one per lot (conductor name in SFG; MD 15-Dec-26)", (p) => p.pp?.grade ?? null)
      : { code: "PCR-D-03", label: "General / IS conductor: one per lot (conductor name in SFG; MD 15-Dec-26)", ok: false, order: "General / IS not in conductor name – to confirm", lot: first ? show(first.pp?.grade) : "new lot", blocking: true },
    // MD 16-Dec-26 (PCR-L-06, replaces PCR-D-06 "conductor not started: no lot"): orders of the same material go into one
    // lot whether their conductor is made or not – the card plans each from the stage it has reached. Only a lot made
    // earlier whose conductor is all made takes no new production order.
    {
      code: "PCR-L-06",
      label: "A lot made earlier whose conductor is all made takes no new order",
      ok: !(running && lot.length > 0 && lot.every((p) => p.conductorLeftPct === 0)),
      order: o.conductorStarted ? "conductor started" : `conductor not started (${show(o.conductorSize)} sq mm)`,
      lot: running ? (lot.length && lot.every((p) => p.conductorLeftPct === 0) ? "running · conductor all made" : "running · conductor still to make") : "new lot",
      blocking: true,
    },
    ...(unarmoured
      ? []
      : [{
          code: "PCR-J-01",
          label: "Feed for armouring (a running lot takes no order whose feed is missing)",
          ok: !(running && x.feedMissing),
          order: x.feedMissing ? (o.conductorStarted ? "feed coming – can be ready while the lot runs" : "feed missing") : "feed ready",
          lot: running ? "running" : "not running",
          // An order whose conductor is made can become ready while the lot's armouring runs: shown, not stopped (PCR-J-01).
          blocking: !o.conductorStarted,
        }]),
  ];
}

const NO1 = "Armouring No-1";
const NO4 = "Armouring No-4";

/** The armouring machine of one item from its wire / strip count (PCR-H-01, H-02, H-05, H-06). null = no machine takes it. */
export function machineFor(a: Armour, count: number): string | null {
  if (!(count >= 1 && count <= COUNT_MAX) || a.kind === "tape") return null;
  if (a.aluminium) return count <= 18 ? "Armouring No-6 (or Multistrand 6)" : count <= 48 ? NO1 : NO4;
  if (a.kind === "strip") return count <= 48 ? NO1 : NO4;
  const mm = Number(a.size);
  if (!a.size || !(mm <= 4)) return null;
  // Anything No-1 can make is not run on No-4: wire up to 2.5 mm and up to 48 wires.
  return mm <= 2.5 && count <= 48 ? NO1 : NO4;
}

/** B1 (MD 12-Dec-26, replaces PCR-H-03 / H-04): lots are made on armour size and armouring machine, so a lot has one machine; two = null. */
export const lotMachine = (machines: string[]) => (new Set(machines).size === 1 ? machines[0] : null);

/** The checks that decide whether two whole lots may run as one: armour size, machine, lot km, HT / LT, General / IS. */
const MERGE_CODES = new Set(["B1", "B1 machine", "B2", "HT / LT", "PCR-D-03", "PCR-L-03/04", "kV", "PCR-D-04", "PCR-L"]);
// PCR-L-06 is not a merge condition: two lots made the same day are merged whatever their conductor.

/**
 * Rule 8 (MD, 15-Dec-26): small lots are merged when every rule allows. For each pair of lots not finished, the lots that
 * could run as one – every order of one passes the merge checks against all the orders of both. Shown to the MD; the
 * app does not merge (the MD's lot sheet does, A5). Returns, per lot, "PL-06 (21.07 km together)".
 */
export function ppMergeHints(lots: { lotNo: string; members: Profile[] }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const open = lots.filter((l) => l.members.length && l.members.some((p) => p.pp && p.pp.lotKm > EPS));
  for (const [i, a] of open.entries())
    for (const b of open.slice(i + 1)) {
      const all = [...a.members, ...b.members];
      const ok = all.every((m) => ppChecks(m, all.filter((x) => x !== m)).every((c) => c.ok || !c.blocking || !MERGE_CODES.has(c.code)));
      if (!ok) continue;
      const km = r2(all.reduce((s, p) => s + (p.pp?.lotKm ?? 0), 0));
      out.set(a.lotNo, [...(out.get(a.lotNo) ?? []), `${b.lotNo} (${km} km together)`]);
      out.set(b.lotNo, [...(out.get(b.lotNo) ?? []), `${a.lotNo} (${km} km together)`]);
    }
  return out;
}
