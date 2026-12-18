// Which godown is a Dhulagori machine, worked out from the ERP godown name alone ("assumed from data").
// User's decision (01-Dec-26): Dhulagori = the S1–S10 sheds; Kharagpur = KGP godowns and plants P0061, P0049.

export const KGP_PLANTS = new Set(["P0061", "P0049"]);

/** Machines in Dhulagori sheds that the Kharagpur dashboard also runs: left out until the MD decides. */
const SHARED_WITH_KGP: Record<string, string> = {
  ARMOURINGNO1: "Kharagpur dashboard also uses Armouring 1",
  ARMOURINGNO4: "Kharagpur dashboard also uses Armouring 4",
  ARMOURINGNO6: "Kharagpur dashboard also uses Armouring 6",
};

export type Godown =
  | { kind: "machine"; code: string; name: string; series: string; plant: string; key: string }
  | { kind: "kgp"; code: string; reason: string }
  | { kind: "unclear"; code: string; godown: string; reason: string };

/** "EXTRUDER No-23", "Extruder no.23" -> "EXTRUDERNO23": the key Grid and ERP names are matched on. */
export const machineKey = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** "P006" / "P0016" -> "P0006" / "P0016". */
const plantCode = (digits: string) => `P${digits.padStart(4, "0")}`;

/** "EXTRUDER NO-53 S4 2FL" -> "EXTRUDER"; "SKIP MACHINE (12+7) - 4" -> "SKIP MACHINE (12+7)". */
export function seriesOf(name: string) {
  const byNo = name.replace(/[\s-]*NO[.\s-]*\d+.*$/i, "");
  const s = byNo !== name ? byNo : name.replace(/[\s-]+\d+$/, "");
  return s.trim().toUpperCase() || name.toUpperCase();
}

export function classifyGodown(code: string, godownName: string): Godown {
  const g = godownName.trim();
  if (/\bKGP\b|KHARAGPUR/i.test(g)) return { kind: "kgp", code, reason: "KGP in godown name" };
  const p = [...g.matchAll(/\bP0*(\d+)\b/gi)].at(-1);
  const plant = p ? plantCode(p[1]) : null;
  if (plant && KGP_PLANTS.has(plant)) return { kind: "kgp", code, reason: `plant ${plant}` };
  if (!/\bWIP\b/i.test(g)) return { kind: "unclear", code, godown: g, reason: "Store or finished-goods godown, not one machine" };
  const name = g
    .replace(/[\s-]*\bWIP\b.*$/i, "")
    .replace(/[\s-]+$/, "")
    .trim();
  if (!name || /^WIP GODOWN$/i.test(g)) return { kind: "unclear", code, godown: g, reason: "General WIP godown, not one machine" };
  if (!plant) return { kind: "unclear", code, godown: g, reason: "No plant code in godown name" };
  if (/\(CLOSED\)/i.test(g)) return { kind: "unclear", code, godown: g, reason: "Godown marked closed" };
  const key = machineKey(name);
  if (SHARED_WITH_KGP[key]) return { kind: "unclear", code, godown: g, reason: SHARED_WITH_KGP[key] };
  return { kind: "machine", code, name: name.toUpperCase(), series: seriesOf(name), plant, key };
}
