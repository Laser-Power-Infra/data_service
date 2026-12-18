// AI costing (costing_run, made from Puja's rules) against the costing team's sheet ("Cost" upload), item by item:
// the price difference and its reasons, each with its rupee effect per km, largest first (Puja, 15-Dec-26).
import type { TeamItem } from "./team-sheet.ts";

export interface AiRm { name: string; kg: number; rate: number | null }
export interface AiItem {
  itCode: string; itemCode: string; erpName: string; priceExGst: number | null; exWorks: number | null; rmCost: number | null; drumPerKm: number | null;
  freight: number | null; pct: { extra: number; mfg: number; prof: number; intt: number; insp: number; ttr: number }; rms: AiRm[];
}
export interface Reason { what: string; rsPerKm: number }
export interface ItemCompare { itCode: string; itemCode: string; erpName: string; ai: number | null; team: number | null; diffPct: number | null; reasons: Reason[]; note?: string }
export interface CostingCompare { items: ItemCompare[]; summary: string; maxAbsDiffPct: number | null }

/** RM names as the two sheets spell them: "Alumimium ALLOY" = "ALUMINIUM ALLOY". */
export const rmKey = (s: string) => s.toLowerCase().replace(/alumimium|aluminum/g, "aluminium").replace(/coper/g, "copper").replace(/[^a-z0-9]/g, "");
const codeOf = (s: string) => s.split("@").pop()!.trim().toUpperCase();
const r0 = (v: number) => Math.round(v);
const inr = (v: number) => Math.round(v).toLocaleString("en-IN");
const pc = (v: number) => `${Math.round(v * 10000) / 100}%`;

export function compareItem(ai: AiItem | undefined, team: TeamItem | undefined): ItemCompare {
  const base = { itCode: ai?.itCode ?? "", itemCode: ai?.itemCode ?? team?.itemCode ?? "", erpName: ai?.erpName ?? team?.erpName ?? "" };
  if (!ai) return { ...base, ai: null, team: team?.priceExGst ?? null, diffPct: null, reasons: [], note: "in the team sheet only: no AI costing line for this item" };
  if (!team) return { ...base, ai: ai.priceExGst, team: null, diffPct: null, reasons: [], note: "in the AI costing only: the team sheet has no line for this item" };
  const reasons: Reason[] = [];
  // RMs: rate and weight differences, priced at the AI side's other figure so the parts add up (rate effect at team kg, kg effect at AI rate)
  const teamRms = new Map(team.rms.map((r) => [rmKey(r.name), r]));
  const seen = new Set<string>();
  // The two sheets name some RMs differently ("AL-59" / "ALUMIMIUM ALLOY", "Galvanised Steel Flat Strip" / "STEEL STRIP 4*0.80 MM"):
  // an RM left without a name match is paired with the other sheet's unmatched RM of the same weight (within 1 %).
  const unmatchedTeam = () => [...teamRms].filter(([k]) => !seen.has(k) && !ai.rms.some((a) => rmKey(a.name) === k));
  for (const a of ai.rms) {
    let k = rmKey(a.name), t = teamRms.get(k), alias = "";
    if (!t) {
      const pair = unmatchedTeam().find(([, x]) => x.kg > 0 && Math.abs(x.kg - a.kg) / x.kg <= 0.01);
      if (pair) { [k, t] = pair; alias = ` (team: ${t.name})`; }
    }
    if (!t) { reasons.push({ what: `${a.name}: only in the AI costing (${a.kg} kg/km at ${a.rate ?? "no rate"})`, rsPerKm: a.kg * (a.rate ?? 0) }); continue; }
    seen.add(k);
    if (alias && a.rate != null && t.rate != null && Math.abs(a.rate - t.rate) > 0.005) { reasons.push({ what: `${a.name}${alias} rate ${a.rate} vs ${t.rate} Rs/kg`, rsPerKm: (a.rate - t.rate) * t.kg }); if (Math.abs(a.kg - t.kg) > 0.005) reasons.push({ what: `${a.name}${alias} weight ${a.kg} vs ${t.kg} kg/km`, rsPerKm: (a.kg - t.kg) * a.rate }); continue; }
    if (alias) continue;
    if (a.rate != null && t.rate != null && Math.abs(a.rate - t.rate) > 0.005) reasons.push({ what: `${a.name} rate ${a.rate} vs ${t.rate} Rs/kg`, rsPerKm: (a.rate - t.rate) * t.kg });
    if (Math.abs(a.kg - t.kg) > 0.005) reasons.push({ what: `${a.name} weight ${a.kg} vs ${t.kg} kg/km`, rsPerKm: (a.kg - t.kg) * (a.rate ?? t.rate ?? 0) });
  }
  for (const [k, t] of teamRms) if (!seen.has(k)) reasons.push({ what: `${t.name}: only in the team sheet (${t.kg} kg/km at ${t.rate ?? "no rate"})`, rsPerKm: -t.kg * (t.rate ?? 0) });
  if (ai.drumPerKm != null && team.drumPerKm != null && Math.abs(ai.drumPerKm - team.drumPerKm) > 0.5)
    reasons.push({ what: `drum cost ${inr(ai.drumPerKm)} vs ${inr(team.drumPerKm)} per km`, rsPerKm: ai.drumPerKm - team.drumPerKm });
  // markups, priced on the team sheet's own bases
  const cost = (team.rmTotal ?? 0) + (team.drumPerKm ?? 0);
  const firstExw = team.exWorks != null ? team.exWorks / (1 + (team.pct.intt ?? 0) + (team.pct.insp ?? 0) + (team.pct.ttr ?? 0)) : cost;
  const pctRow = (label: string, a: number, t: number | null, on: number) => {
    if (t == null || Math.abs(a - t) < 0.0001) return;
    reasons.push({ what: `${label} ${pc(a)} vs ${pc(t)}`, rsPerKm: (a - t) * on });
  };
  pctRow("extra consumption", ai.pct.extra, team.pct.extra, cost);
  pctRow("MFG", ai.pct.mfg, team.pct.mfg, cost);
  pctRow("PROF", ai.pct.prof, team.pct.prof, cost);
  pctRow("interest", ai.pct.intt, team.pct.intt, firstExw);
  pctRow("inspection", ai.pct.insp, team.pct.insp, firstExw);
  pctRow("TTR", ai.pct.ttr, team.pct.ttr, firstExw);
  if (ai.freight != null && team.freight != null && Math.abs(ai.freight - team.freight) > 0.5)
    reasons.push({ what: `freight ${inr(ai.freight)} vs ${inr(team.freight)} per km`, rsPerKm: ai.freight - team.freight });
  reasons.sort((a, b) => Math.abs(b.rsPerKm) - Math.abs(a.rsPerKm));
  const diffPct = ai.priceExGst != null && team.priceExGst ? (ai.priceExGst - team.priceExGst) / team.priceExGst : null;
  return { ...base, ai: ai.priceExGst, team: team.priceExGst, diffPct, reasons: reasons.map((x) => ({ ...x, rsPerKm: r0(x.rsPerKm) })),
    note: ai.priceExGst == null ? "AI costing has no price (an RM without a rate or no consumption)" : undefined };
}

export function compareCosting(ai: AiItem[], team: TeamItem[]): CostingCompare {
  // a docket may list one item on several lines: they pair in order, and an AI line beyond the team's takes the team's last
  const teamBy = Map.groupBy(team, (t) => codeOf(t.itemCode));
  const used = new Set<TeamItem>();
  const items = ai.map((a) => {
    const same = teamBy.get(codeOf(a.itemCode));
    const t = same && (same.length > 1 ? same.shift() : same[0]);
    if (t) used.add(t);
    return compareItem(a, t);
  });
  for (const t of team) if (!used.has(t)) items.push(compareItem(undefined, t));
  const diffs = items.map((i) => i.diffPct).filter((d): d is number => d != null);
  const maxAbsDiffPct = diffs.length ? diffs.reduce((m, d) => (Math.abs(d) > Math.abs(m) ? d : m)) : null;
  const line = (i: ItemCompare) => {
    const head = `${i.itemCode || i.erpName}`;
    if (i.note && (i.ai == null || i.team == null)) return `${head}: ${i.note}`;
    const top = i.reasons.slice(0, 4).map((r) => `${r.what} (${r.rsPerKm >= 0 ? "+" : ""}${inr(r.rsPerKm)}/km)`).join("; ");
    return `${head}: AI ${inr(i.ai!)} vs team ${inr(i.team!)} per km (${i.diffPct! >= 0 ? "+" : ""}${pc(i.diffPct!)})${top ? `: ${top}` : ": no difference in rates, weights or %"}`;
  };
  return { items, summary: items.map(line).join("\n"), maxAbsDiffPct };
}
