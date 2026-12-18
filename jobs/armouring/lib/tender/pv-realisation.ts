// PV realisation sheet (Puja, 15-Dec-26): for every VARIABLE item line of the latest costing run, what the offer realises TODAY
// against what the same item costs TODAY.
//   base price      = the costed price ex GST, RM at DAILY RM RATES on the line's base date (the base rate)
//   PV today        = SUM factor x (index today - index at base month), IEEMA linear formula (lib/tender/pv.ts), capped only by a stated ceiling
//   realisation     = base price + PV today
//   today's price   = the same costing inputs, RM at today's rates (firm price today)
//   gap             = realisation - today's price  (negative = the PV formula does not cover today's cost)
// Only the IEEMA cable formula is verified: CACMAI / conductor lines show today's price and the RM move, and the PV is left blank with the reason.
import type { Db } from './sql.ts';
import { costItem, type ItemInput } from './costing/engine.ts';
import type { RateRow } from './costing/rules.ts';
import { type IndexSeries, type IndexSpec, type PvComponent, FACTOR_INDEX_MAP, firstOfMonth, indexSpecFor, pvValue } from './pv.ts';
import { indexSeriesFromRows, type SheetRow } from './pv-sheet.ts';

export interface RealisationLine {
  docket: string; revision: number; itCode: string; item: string; unit: string | null; qty: number | null;
  formula: string | null; baseDate: string | null; terms: string | null; indexRule: string | null; ceilingPct: number | null;
  basePrice: number | null; pvToday: number | null; pvUncapped: number | null; realisation: number | null; todayPrice: number | null;
  rmMove: number | null; gap: number | null; gapPct: number | null; applicableMonth: string | null;
  status: 'OK' | 'BELOW TODAY' | 'NOT COMPUTED'; notes: string[];
}

const n = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const num = (t: string | undefined) => n((t ?? '').replace(/[,₹\s]/g, ''));

function componentsFor(f: SheetRow): PvComponent[] {
  const steel = f['ARMOUR KEY'] === 'WIRE' ? 'FeW' : 'FeF';
  const cols: [string, string][] = [['AlF', 'AlF'], ['CuF', 'CuF'], ['XLF', 'XLF'], ['SMIF', 'SMIF (Cu tape)'], [steel, 'FeF / FeW'], ['CCF', 'CCF (PVC/PE)']];
  return cols.map(([name, col]) => ({ name, factor: num(f[col]) ?? 0, indexKey: FACTOR_INDEX_MAP[name] })).filter(c => c.factor !== 0);
}

/** Applicable index for today: the line's index rule with today as the event, else the latest monthly index on/before this month. */
export function applicableToday(indexRule: string | null, today: string): { spec: IndexSpec; note: string | null } {
  if (indexRule) {
    try {
      const s = indexSpecFor(indexRule, today);
      if (s.kind === 'MONTHLY') return { spec: s, note: null };
      return { spec: { kind: 'MONTHLY', month: firstOfMonth(s.kind === 'DAILY' ? s.date : s.month) }, note: `index rule ${indexRule} needs a daily index; the monthly IEEMA index of that month is used` };
    } catch { /* the rule is free text from the mail, not an ERP days code */ }
  }
  return { spec: { kind: 'MONTHLY', month: firstOfMonth(today) }, note: indexRule ? `index rule "${indexRule}" is not a days code: latest monthly index used` : 'no index rule: latest monthly index used' };
}

export interface LineIn {
  docket: string; revision: number; itCode: string; erpItem: string | null; unit: string | null; qty: number | null; priceExGst: number | null; rmCost: number | null;
  inputs: Partial<ItemInput>; offerBasis: string | null; formula: string | null; baseDate: string | null; terms: string | null; indexRule: string | null; ceilingPct: number | null;
}

/** One line. `todayRates` = latest rate on/before today for the line's RMs; `factors` = PV ITEM FACTORS row of the item, if any. */
export function realise(l: LineIn, todayRates: RateRow[], factors: SheetRow | undefined, series: IndexSeries, today: string): RealisationLine {
  const notes: string[] = [];
  const code = String(l.erpItem ?? '').split('@').pop()!.trim();
  const out: RealisationLine = {
    docket: l.docket, revision: l.revision, itCode: l.itCode, item: l.erpItem ?? '', unit: l.unit, qty: l.qty, formula: l.formula, baseDate: l.baseDate, terms: l.terms,
    indexRule: l.indexRule, ceilingPct: l.ceilingPct, basePrice: l.priceExGst, pvToday: null, pvUncapped: null, realisation: null, todayPrice: null, rmMove: null,
    gap: null, gapPct: null, applicableMonth: null, status: 'NOT COMPUTED', notes,
  };
  if (!l.baseDate) notes.push('base date missing: base price is at today\'s rates, PV not computed');
  if (l.priceExGst == null) notes.push('the costing has no price for this line (an RM without a rate, or no consumption)');

  // today's firm price from the same inputs
  if (l.inputs?.rmLines?.length) {
    const t = costItem({ ...(l.inputs as ItemInput), rmRates: todayRates, rmPolicy: 'FIRM', baseDate: null, today });
    if (t.rm_detail.every(d => d.amount != null)) { out.todayPrice = t.price_ex_gst; out.rmMove = l.rmCost == null ? null : Math.round((t.rm_cost - l.rmCost) * 100) / 100; }
    else notes.push(`today's price not computed: ${t.warnings.filter(w => /no rate/.test(w)).join('; ')}`);
  } else notes.push('no costing inputs stored for this line');

  // contractual PV today
  const formula = (l.formula ?? 'IEEMA').toUpperCase();
  if (!l.baseDate) { /* noted above */ }
  else if (formula !== 'IEEMA') notes.push(`${formula} formula not verified: PV not computed`);
  else if (!factors) notes.push(`item ${code} not in PV ITEM FACTORS: PV not computed`);
  else if (/CONDUCTOR|MVCC/i.test(factors['PV FAMILY'] ?? '')) notes.push(`${factors['PV FAMILY']} formula not verified: PV not computed`);
  else {
    if (l.unit && !/^k\.?m/i.test(l.unit.trim())) notes.push(`item unit ${l.unit}: PV ITEM FACTORS are per km - check the unit`);
    const app = applicableToday(l.indexRule, today); if (app.note) notes.push(app.note);
    out.applicableMonth = app.spec.kind === 'MONTHLY' ? app.spec.month : null;
    const ceil = l.ceilingPct == null ? undefined : l.ceilingPct > 1 ? l.ceilingPct / 100 : l.ceilingPct;
    const o = pvValue({ components: componentsFor(factors), series, baseSpec: { kind: 'MONTHLY', month: firstOfMonth(l.baseDate) }, applicableSpec: app.spec, basePrice: l.priceExGst, ceilingPct: ceil });
    notes.push(...o.notes);
    if (o.provisionalUsed) notes.push('provisional index used for main metals');
    if (o.pv != null) { out.pvUncapped = o.pv; out.pvToday = o.pvCapped; if (o.status === 'CEILING APPLIED') notes.push(`ceiling applied (uncapped ${o.pv})`); }
  }

  if (out.basePrice != null && out.pvToday != null) {
    out.realisation = Math.round((out.basePrice + out.pvToday) * 100) / 100;
    if (out.todayPrice != null) {
      out.gap = Math.round((out.realisation - out.todayPrice) * 100) / 100;
      out.gapPct = out.todayPrice ? Math.round((out.gap / out.todayPrice) * 10000) / 100 : null;
      out.status = out.gap < 0 ? 'BELOW TODAY' : 'OK';
    }
  }
  return out;
}

/** All VARIABLE lines of each docket's latest costing run. */
export async function realisationSheet(db: Db, today: string): Promise<RealisationLine[]> {
  const lines = (await db.query(`
    WITH latest AS (SELECT DISTINCT ON (docket_no) id, docket_no, revision FROM costing_run ORDER BY docket_no, revision DESC)
    SELECT l.docket_no, l.revision, c.it_code, c.erp_item, c.unit, c.qty::float8 AS qty, c.price_ex_gst::float8 AS price, c.rm_cost::float8 AS rm_cost, c.inputs,
           i.offer_basis, i.pv_formula, to_char(coalesce(c.rm_base_date, i.base_date), 'YYYY-MM-DD') AS base_date, i.pv_terms, i.pv_index_rule, i.pv_ceiling_pct::float8 AS ceil
      FROM latest l JOIN item_costing c ON c.run_id = l.id LEFT JOIN enquiry_item i ON i.id = c.item_id
     WHERE c.rm_rate_policy = 'PV' OR i.offer_basis = 'VARIABLE'
     ORDER BY l.docket_no DESC, c.it_code`)).rows;
  if (!lines.length) return [];
  const snap = (await db.query(`SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = ANY($1) ORDER BY row_no`, [['PV ITEM FACTORS', 'PV INDEX MONTHLY']])).rows;
  const factors = new Map(snap.filter(r => r.tab_name === 'PV ITEM FACTORS').map(r => [String(r.data['ITEM CODE'] ?? '').trim(), r.data as SheetRow]));
  const series = indexSeriesFromRows(snap.filter(r => r.tab_name === 'PV INDEX MONTHLY').map(r => r.data as SheetRow));

  const out: RealisationLine[] = [];
  for (const r of lines) {
    const inputs = (r.inputs ?? {}) as Partial<ItemInput>;
    const names = (inputs.rmLines ?? []).map(x => x.rm_name);
    const tab = (inputs.rmLines ?? []).some(x => String(x.source) === 'NON_CHAIN_BOM') ? 'DAILY MKT CP' : 'DAILY RM RATES';
    const rates = names.length ? (await db.query(
      `SELECT DISTINCT ON (rm_name) rm_name, to_char(rate_date, 'YYYY-MM-DD') AS rate_date, rate::float8 AS rate FROM rm_rate
        WHERE source_tab = $1 AND rate_date <= $2::date AND lower(regexp_replace(btrim(rm_name), '\\s+', ' ', 'g')) = ANY($3)
        ORDER BY rm_name, rate_date DESC`, [tab, today, names.map(x => x.trim().replace(/\s+/g, ' ').toLowerCase())])).rows : [];
    const todayRates: RateRow[] = rates.map(x => ({ rm_name: names.find(nm => nm.trim().replace(/\s+/g, ' ').toLowerCase() === String(x.rm_name).trim().replace(/\s+/g, ' ').toLowerCase())!, rate_date: x.rate_date, rate: Number(x.rate) }));
    const code = String(r.erp_item ?? '').split('@').pop()!.trim();
    out.push(realise({
      docket: r.docket_no, revision: Number(r.revision), itCode: r.it_code, erpItem: r.erp_item, unit: r.unit, qty: n(r.qty), priceExGst: n(r.price), rmCost: n(r.rm_cost), inputs,
      offerBasis: r.offer_basis, formula: r.pv_formula, baseDate: r.base_date, terms: r.pv_terms, indexRule: r.pv_index_rule, ceilingPct: n(r.ceil),
    }, todayRates, factors.get(code), series, today));
  }
  return out;
}
