// The 8 cards of one issue (guides v1, 26-Nov-26): card number → its HTML, and the PDF file name of each.
import { forPlant, PLANTS, type PlantId } from "../../plants.ts";
import type { Card5Data } from "./data.ts";
import { renderGlance } from "./glance.ts";
import { buildModel } from "./model.ts";
import { renderRaw } from "./raw.ts";
import { renderInspection, renderMachineCard, renderSectionHead } from "./no2.ts";
import { renderSummary } from "./summary.ts";
import { renderDrumAssembly3, type DrumInput } from "./drum3.ts";
import { renderRmj, renderSupplyPlan, type SupplyInput } from "./supply3.ts";

/** Part 3 views besides the issue card: tab label, `view`, and the file name (Card No. 3 names). "rmj" takes `machine` = an rmjList key. */
export const PART3 = [
  { view: "drum", label: "Drum assembly", file: (no: number | null, plant: PlantId) => forPlant(plant, `3_KGP_Drum_Assembly_Card_No${no ?? "–"}`) },
  { view: "supply", label: "Supply plan", file: (no: number | null) => `RM_Supply_Plan_Card_No${no ?? "–"}` },
] as const;

/** Tabs of the production page: card number, short label, file key and zip folder of parts 1–3 (cards 4–8 take theirs from R2 sections). */
export const CARDS5 = [
  { no: 1, label: "Summary", fileKey: "Summary", folder: "Summary" },
  { no: 2, label: "All machines", fileKey: "All_Machines_at_a_Glance", folder: "All machines at a glance" },
  { no: 3, label: "Raw material", fileKey: "Raw_Material_Issue", folder: "Raw material" },
  { no: 4, label: "Drawing & Conductor", fileKey: "Drawing_Conductor" },
  { no: 5, label: "Insulation & Sheath", fileKey: "Insulation_Sheath" },
  { no: 6, label: "Sioplas", fileKey: "Sioplas" },
  { no: 7, label: "Laying", fileKey: "Laying" },
  { no: 8, label: "Armouring", fileKey: "Armouring" },
] as const;

/** One card on the production page: CARDS5, plus `shown` = the number printed for it when it is not its own `no`. */
export type CardTab = { no: number; label: string; fileKey: string; folder?: string; shown?: string };
/**
 * The cards of a plant. Poly Park (MD, 15-Dec-26): taping is its own card, "6A. HT Taping" (card 61 inside the app), after
 * the HT insulation card; it is no longer printed on the Sioplas card. Kharagpur keeps the 8 cards.
 */
export function cardsFor(plant: PlantId): CardTab[] {
  if (plant !== "dhulagori") return [...CARDS5];
  return [...CARDS5.slice(0, 6).map((c) => (c.no === 6 ? { ...c, label: "HT Insulation" } : c)), { no: 61, label: "HT Taping", fileKey: "Taping", shown: "6A" }, ...CARDS5.slice(6)];
}
/** The number printed for a card: "6A" for the Poly Park taping card, else its own number. */
export const shownNo = (plant: PlantId, no: number) => cardsFor(plant).find((c) => c.no === no)?.shown ?? String(no);

/** Cards 4–8 (Card No. 2 layout): `view` "machine" = the machine card of `machine`, "insp" = the inspection card, else the section-head card. */
export function renderCard5(data: Card5Data, no: number, view?: string | null, machine?: string | null, extra: { drums?: DrumInput; supply?: SupplyInput } = {}): string {
  const m = buildModel(data);
  if (no === 1) return renderSummary(m);
  if (no === 2) return renderGlance(m);
  if (no === 3) {
    // Part 3 (Card No. 3 layout): the issue card, then the drum assembly, supply plan and one justification per material.
    if (view === "drum" && extra.drums) return renderDrumAssembly3(m, extra.drums);
    if (view === "supply" && extra.supply) return renderSupplyPlan(m, extra.supply);
    if (view === "rmj" && extra.supply) return renderRmj(m, extra.supply, machine ?? "");
    return renderRaw(m);
  }
  if (view === "machine") return renderMachineCard(m, no, machine ?? "");
  if (view === "insp") return renderInspection(m, no);
  return renderSectionHead(m, no);
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ddMon = (d: string) => `${+d.slice(8)}${MON[+d.slice(5, 7) - 1]}`;
/** "1_KGP_Summary_Card_No3_27Nov-16Dec" (ground rule 6), without ".pdf". */
export function card5File(no: number, data: Pick<Card5Data, "issue" | "r2">, plant: PlantId) {
  const key = data.r2.sections.find((s) => s.cardNo === no)?.fileKey ?? CARDS5.find((c) => c.no === no)?.fileKey ?? `Card${no}`;
  const { cardNo, d0, periodEnd } = data.issue;
  return `${shownNo(plant, no)}_${PLANTS[plant].code}_${key}_Card_No${cardNo ?? "–"}_${ddMon(d0)}-${ddMon(periodEnd ?? d0)}`;
}
