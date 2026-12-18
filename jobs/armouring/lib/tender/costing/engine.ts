// Ported from laser-tender costing/engine.ts (eeec942, 12-Dec-26) as it is; laser-tender line numbers = this file's minus 1.
// Costing engine: one item -> full breakdown. DRAFT ONLY: the engine never sends quotations, never fills a Quotation No.
// and never changes a quoted price (instructions section 9). It only produces numbers + sources for Touhid's review (column L).
import { type RmLine, type RateRow, type RmPolicy, rmRateFor, round2, interestPct, type InterestInput } from './rules.ts';   // `type`: node strips types (scripts run lib code directly)

export interface ItemInput {
  qty: number; unit: string;
  rmLines: RmLine[];                         // from resolveConsumption()
  rmRates: RateRow[]; rmPolicy: RmPolicy; baseDate?: string | null; today: string;
  drumCostPerUnit: number;                   // already per unit of qty (drum cost / length etc. - see COSTING_RULES.md TO VERIFY)
  freightPerUnit: number;                    // from freightTotal().total / qty
  pct: { mfg: number; profit: number; insp: number; ttr: number; gst: number; extra?: number };   // fractions, e.g. 0.18; extra = extra consumption
  interest: InterestInput;                   // pct is derived: 1% / 30 days
  specialVaPct?: number | null;              // only if DVG approval is present (caller enforces)
}
export interface RmDetailOut { rm_name: string; consumption: number; unit?: string; rate: number | null; rate_date: string | null; amount: number | null; consumption_source: string; source_ref: string; formula: string; rate_note: string }
export interface ItemOutput {
  rm_cost: number; drum_cost: number; freight: number; ex_works: number; price_ex_gst: number; gst: number; price_incl_gst: number;
  interest: { pct: number; days: number; basis: string };
  rm_detail: RmDetailOut[]; warnings: string[]; markup_order: 'TOUHID_SHEETS_PARTIAL';
}

/** Markup order, taken from Touhid's own costings (CLAUDE COSTINGS sheet, tab "TOUHID ITEMS", 265 costed items, read 24 Nov 2026):
 *    cost      = RM cost + drum cost (per km)                       - "Total RM cost/km" = RM heads + "Drum/km" on every item
 *    1st EXW   = cost x (1 + MFG %)                                  - exact on 265 of 265
 *    EXW       = 1st EXW x (1 + Intt % + Insp % [+ TTR %])           - additive, exact on the 3 items that carry Intt/Insp
 *    price     = EXW x (1 + GST %)                                   - exact on 260 of 265
 *  Confirmed by the costing template (TM26Y-00549 TOTAL COST ATTACHMENT, ENQ-22415, 11 Dec 2026, "AUTO CALCULATION SHEET (2)"):
 *    extra consumption value = cost x extra %   (1.5% on control cables, 1% on power cables there: "Extra 15 mtr for control & 10 mtr for power")
 *    1st EXW = cost + extra + cost x MFG % + cost x PROF %;  EXW = 1st EXW x (1 + Intt % + Insp % + TTR %);  price = (EXW + freight) x (1 + GST %).
 *  FIRM % is not used by the template's formulas. Special VA % stays with PROF % (not in the template). */
export function applyMarkups(base: { rm: number; drum: number }, pct: ItemInput['pct'], interestPct: number, vaPct: number) {
  const cost = base.rm + base.drum;
  const extra = cost * (pct.extra ?? 0);
  const mfg = cost * pct.mfg;
  const profit = cost * (pct.profit + vaPct);
  const firstExw = cost + extra + mfg + profit;
  const insp = firstExw * pct.insp;
  const ttr = firstExw * pct.ttr;
  const interest = firstExw * (interestPct / 100);
  return { exWorks: firstExw + insp + ttr + interest, parts: { extra, mfg, insp, ttr, profit, interest } };
}

export function costItem(i: ItemInput): ItemOutput {
  const warnings: string[] = [];
  const rm_detail: RmDetailOut[] = i.rmLines.map(l => {
    const r = rmRateFor(i.rmRates, l.rm_name, i.rmPolicy, i.today, i.baseDate);
    if (r.rate == null) warnings.push(`${l.rm_name}: ${r.note}`);
    else if (r.note.includes('FLAG')) warnings.push(`${l.rm_name}: ${r.note}`);
    return { rm_name: l.rm_name, consumption: l.consumption, unit: l.unit, rate: r.rate, rate_date: r.rate_date, amount: r.rate == null ? null : round2(l.consumption * r.rate),
      consumption_source: l.source, source_ref: l.source_ref, formula: `${l.formula} | amount = consumption x rate`, rate_note: r.note };
  });
  if (rm_detail.some(d => d.amount == null)) warnings.push('RM cost incomplete: at least one RM has no rate');
  const rm = rm_detail.reduce((a, d) => a + (d.amount ?? 0), 0);
  const ip = interestPct(i.interest);
  const m = applyMarkups({ rm, drum: i.drumCostPerUnit }, i.pct, ip.pct, i.specialVaPct ?? 0);
  // EXW rounded to Rs 10: ROUND(..,-1) in Touhid's sheets (TM26Y-00549 TOUHID tab, Costing_22401 AUTO tab E4)
  const exWorks = Math.round(m.exWorks / 10) * 10;
  const priceEx = exWorks + i.freightPerUnit;
  const gst = priceEx * i.pct.gst;
  return {
    rm_cost: round2(rm), drum_cost: round2(i.drumCostPerUnit), freight: round2(i.freightPerUnit), ex_works: round2(exWorks),
    price_ex_gst: round2(priceEx), gst: round2(gst), price_incl_gst: round2(priceEx + gst),
    interest: ip, rm_detail, warnings, markup_order: 'TOUHID_SHEETS_PARTIAL',
  };
}
