// Business Flow – Order P&L for a financial year (Apr–Mar): which business done in the year yielded enough profit.
// Pure; tests in tests/flow/chain.test.ts. Every figure carries its sources (bill nos., stage cost rows, BOM and rates,
// quotation costing, plan).
//   Revenue = invoice lines dated in the FY ("LASER MFG SALE BILL", lib/sales/sale-bills.ts).
//   Freight = freight rate × billed qty of the same lines (a cost).
//   RM cost per invoiced line, in this order:
//     1. FIFO stage cost (lib/factory/cost-data.ts orderCosts) of the item's production orders (production order → MC →
//        contract line), per km of FG, for as many km as those orders made with every material priced;
//     2. else "RM cost at bill-date rates": the MC-stage non-chain BOM (mc_boms → non_chain_bom_lines, per unit of the
//        item) × the RM rate in force on the bill date (SFG date_wise_rm_rate) – the ERP / Power BI "TDR COST" logic.
//     A line with neither (no BOM, a material without a rate) is not priced.
//   Conversion (machine / labour / power) is not connected yet: shown as such, never invented.
// Margin is shown only when the RM cost covers all invoiced value; less = "Cost incomplete", never shown as profit.
// "Enough profit" = margin % ≥ the MD's threshold (settings flow_profit_threshold_pct); no threshold = ranked only.
import { PV_RULES } from "../sales/pv.ts";
import type { ChainItem, McRef, ProdOrderRef } from "./chain.ts";
import { docketOf, norm } from "./chain.ts";

export const PROFIT_THRESHOLD_KEY = "flow_profit_threshold_pct";
export const THRESHOLD_NOT_SET = "Threshold not set – MD to give";
export const CONVERSION = "not connected";
export type ProfitBy = "contract" | "party" | "tender" | "item";
export type ProfitStatus = "Enough profit" | "Below threshold" | "Loss" | "Cost incomplete" | typeof THRESHOLD_NOT_SET | "No revenue";

/** One invoice line. `amount` = INVOICE_AMT; `materialAmt` = MATERIAL_AMT (the sale value used when given); `rate` = billed rate per unit. */
export type BillLine = { billNo: string; billDate: string | null; contractNo: string; itemCode: string; um: string | null; qty: number | null; amount: number | null; freightRate: number | null; rate?: number | null; materialAmt?: number | null };
/** Price terms of a contract item: FIRM / VARIABLE, the ERP PV code, the contract (base) rate. */
export type PriceTerms = { contractNo: string; itemCode: string; rateType: string | null; pvType: string | null; contractRate: number | null };
/** One production order's RM cost (orderCosts): `full` Rs for `fgQty` km of FG. */
export type OrderCost = {
  prodOrder: string;
  contractNo: string | null;
  fgItemCode: string | null;
  fgQty: number | null;
  full: number;
  unpriced: string[];
  stages: { stage: string; sfgCode: string; perUnit: number; status: string }[];
};
/** MC-stage BOM of a contract item and its materials per unit of the item. */
export type BomRef = { contractNo: string; itemCode: string; bomId: string };
export type BomLine = { bomId: string; materialCode: string; material: string; qty: number };
/** RM rate in force from `fromDate` to `toDate` (date_wise_rm_rate). */
export type RmRate = { itemCode: string; fromDate: string; toDate: string | null; rate: number | null };
/** Planned RM cost per contract item (Power BI CONT EX 2). VA % in % = (sale rate incl. PV − cost) / cost. */
export type PlanCost = { contractNo: string; itemCode: string; todayRateCost: number | null; workingRateCost: number | null; todayVaPct: number | null; workingVaPct: number | null; saleRateIncPv?: number | null; pvRate?: number | null };
/** Quotation-stage costing per enquiry item (CLAUDE COSTINGS; Touhid's side is the approved one). */
export type QuotedCostRef = { itemId: string; docket: string | null; quotationNo: string | null; itemCode: string | null; who: "Touhid" | "Claude"; rmCostPerKm: number | null; exWorksPerKm: number | null };

export type ProfitSource = { kind: "bill" | "stageCost" | "bom" | "quotation" | "plan" | "note"; ref: string; text: string };
export type ProfitRow = {
  key: string; // chain key for the drill-down: a contract no. (group rows: their largest contract)
  label: string;
  contracts: string[]; // contract no.|item behind the row
  revenue: number; // sale value incl. the PV actually billed (+ a Power BI PV estimate only where the bill has no rate)
  invoicedQty: number;
  basis: string; // "Firm", "Variable · PVD (offer)", "Variable · PV code not known", "Not known"
  pvBilled: number | null; // Rs; null = none billed yet on a variable line ("PV pending") or firm
  pvBasis: string | null; // how pvBilled was found, or "PV pending" / "Firm – no PV"
  rmCost: number | null; // priced part only
  rmMethod: string | null; // "FIFO stage cost", "RM cost at bill-date rates", or both
  freight: number | null;
  conversion: typeof CONVERSION;
  margin: number | null; // revenue − RM − freight, only when the cost is complete
  marginPct: number | null;
  quotedMarginPct: number | null;
  quotedBasis: string | null;
  coveragePct: number | null; // share of invoiced value with a priced RM cost
  status: ProfitStatus;
  enough: boolean | null; // null = threshold not set or cost incomplete
  sources: ProfitSource[];
};
export type ProfitLine = Omit<ProfitRow, "status" | "enough"> & { complete: boolean; party: string | null; tender: string | null; itemCode: string; itemName: string | null };

export type ProfitInput = {
  fy: string;
  bills: BillLine[];
  fifo: OrderCost[];
  prodOrders: ProdOrderRef[];
  mcs: McRef[];
  items: ChainItem[];
  plans: PlanCost[];
  boms: BomRef[];
  bomLines: BomLine[];
  rates: RmRate[];
  quoted: QuotedCostRef[];
  terms?: PriceTerms[];
};

/** "Firm" / "Variable · <PV code> (<event> …)" from the ERP rate type and PV code (lib/sales/pv.ts PV_RULES). */
export function priceBasis(t: PriceTerms | undefined): string {
  if (!t || !t.rateType) return t?.pvType ? `Variable · ${t.pvType}` : "Not known";
  if (/^FIRM/i.test(t.rateType)) return "Firm";
  if (!t.pvType) return "Variable · PV code not known";
  const r = PV_RULES[t.pvType.toUpperCase()];
  return `Variable · ${t.pvType}${r ? ` (${r.event}${r.offsetDays !== null ? ` ${r.offsetDays >= 0 ? "+" : ""}${r.offsetDays} days` : ""})` : " (rule not known)"}`;
}

/** "2026-27" → 1-Apr-2026 … 31-Mar-2027. */
export function fyRange(fy: string): { from: string; to: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(fy.trim());
  if (!m) throw new Error(`Financial year must look like 2026-27, not "${fy}"`);
  const y = Number(m[1]);
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}
/** The FY a day falls in (yyyy-mm-dd). */
export function fyOf(day: string): string {
  const y = Number(day.slice(0, 4));
  const start = Number(day.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Bill unit → km (the FIFO stage cost is per km of FG); null when the unit cannot be converted. */
export function kmFactor(um: string | null): number | null {
  const u = (um ?? "").trim().toUpperCase().replace(/\./g, "");
  if (/^(KM|KMS|KILOMET(RE|ER)S?)$/.test(u)) return 1;
  if (/^(M|MTR|MTRS|MT|METRE|METER|METRES|METERS|RM|RMT)$/.test(u)) return 0.001;
  return null;
}

/** The rate in force on `day`: the latest range starting on or before it. */
export function rateOn(rates: RmRate[], day: string): RmRate | null {
  let best: RmRate | null = null;
  for (const r of rates) if (r.rate !== null && r.fromDate <= day && (!best || r.fromDate > best.fromDate)) best = r;
  return best;
}

/** RM cost per unit of an item from its BOM at the rates in force on `day`; null when a material has no rate. */
export function bomCostOn(lines: BomLine[], rates: Map<string, RmRate[]>, day: string): { perUnit: number | null; missing: string[]; parts: string[] } {
  const missing: string[] = [];
  const parts: string[] = [];
  let sum = 0;
  for (const l of lines) {
    const r = rateOn(rates.get(l.materialCode) ?? [], day);
    if (!r || r.rate === null) {
      missing.push(l.materialCode);
      continue;
    }
    sum += l.qty * r.rate;
    parts.push(`${l.material || l.materialCode} ${round(l.qty, 4)} × ${r.rate} (from ${r.fromDate})`);
  }
  return { perUnit: lines.length && !missing.length ? sum : null, missing, parts };
}

const COMPLETE = 0.999;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const r2 = (n: number) => round(n, 2);
const k = (c: string | null | undefined, i: string | null | undefined) => `${norm(c)}|${(i ?? "").trim().toUpperCase()}`;

/** Contract-item rows of one FY. */
export function profitLines(input: ProfitInput): ProfitLine[] {
  const { from, to } = fyRange(input.fy);
  type Group = { contractNo: string; itemCode: string; bills: BillLine[]; item: ChainItem | null; fifo: OrderCost[] };
  const groups = new Map<string, Group>();
  for (const b of input.bills) {
    const d = b.billDate?.slice(0, 10);
    if (!d || d < from || d > to) continue;
    const g = groups.get(k(b.contractNo, b.itemCode)) ?? { contractNo: b.contractNo, itemCode: b.itemCode, bills: [], item: null, fifo: [] };
    g.bills.push(b);
    groups.set(k(b.contractNo, b.itemCode), g);
  }
  // Production order → contract item: the order's own contract / FG, else the SFG chain tables (direct, or via its MC).
  const mcContract = new Map(input.mcs.map((m) => [m.mcNo, m.contractNo]));
  const links = new Map<string, Set<string>>();
  const link = (prodOrder: string, contractNo: string | null | undefined, item: string | null | undefined) => {
    if (contractNo && item) links.set(prodOrder, (links.get(prodOrder) ?? new Set()).add(k(contractNo, item)));
  };
  for (const c of input.fifo) link(c.prodOrder, c.contractNo, c.fgItemCode);
  for (const p of input.prodOrders) link(p.prodOrder, p.contractNo || mcContract.get(p.mcNo), p.fgItemCode);
  for (const c of input.fifo) for (const key of links.get(c.prodOrder) ?? []) groups.get(key)?.fifo.push(c);
  for (const i of input.items) for (const c of i.contractLines) {
    const g = groups.get(k(c.contractNo, c.itemCode));
    if (g && !g.item) g.item = i;
  }
  const bomOf = new Map(input.boms.map((b) => [k(b.contractNo, b.itemCode), b.bomId]));
  const bomLines = new Map<string, BomLine[]>();
  for (const l of input.bomLines) bomLines.set(l.bomId, [...(bomLines.get(l.bomId) ?? []), l]);
  const rates = new Map<string, RmRate[]>();
  for (const r of input.rates) rates.set(r.itemCode, [...(rates.get(r.itemCode) ?? []), r]);
  const planOf = new Map(input.plans.map((p) => [k(p.contractNo, p.itemCode), p]));
  const termsOf = new Map((input.terms ?? []).map((t) => [k(t.contractNo, t.itemCode), t]));

  return [...groups.values()].map((g) => {
    const sources: ProfitSource[] = [];
    const bills = [...g.bills].sort((a, b) => (a.billDate ?? "").localeCompare(b.billDate ?? ""));
    // FIFO: as many km as the fully priced production orders made, at their average Rs per km.
    const priced = g.fifo.filter((c) => !c.unpriced.length && (c.fgQty ?? 0) > 0);
    let fifoKmLeft = priced.reduce((s, c) => s + (c.fgQty ?? 0), 0);
    const fifoPerKm = fifoKmLeft > 0 ? priced.reduce((s, c) => s + c.full, 0) / fifoKmLeft : null;
    for (const c of g.fifo)
      sources.push({ kind: "stageCost", ref: c.prodOrder, text: `${c.prodOrder}: RM Rs ${Math.round(c.full)} for ${c.fgQty ?? "?"} km FG (${c.stages.filter((s) => s.status === "Fixed").length}/${c.stages.length} stages fixed)${c.unpriced.length ? `, unpriced ${c.unpriced.join(", ")} – not counted` : ""}` });
    const bomId = bomOf.get(k(g.contractNo, g.itemCode)) ?? null;
    const lines = bomId ? (bomLines.get(bomId) ?? []) : [];

    let revenue = 0, qty = 0, freight = 0, rmCost = 0, pricedRevenue = 0, freightMissing = 0;
    const methods = new Set<string>();
    // PV: billed = (bill rate − contract base rate) × qty on a variable line; where a bill has no rate, the Power BI
    // SALE RATE INC PV gives an estimate (marked). A variable line with nothing billed above the base is "PV pending".
    const terms = termsOf.get(k(g.contractNo, g.itemCode));
    const basis = priceBasis(terms);
    const variable = basis.startsWith("Variable");
    const planPv = planOf.get(k(g.contractNo, g.itemCode));
    const baseRate = terms?.contractRate ?? g.item?.contractLines[0]?.rate ?? null;
    let pvBilled = 0, pvEstimate = 0, pvFromBills = false, pvEstimated = false;
    for (const b of bills) {
      let amt = b.materialAmt ?? b.amount ?? 0;
      if (variable && baseRate !== null && b.qty !== null) {
        if (b.rate != null) {
          pvBilled += (b.rate - baseRate) * b.qty;
          pvFromBills = true;
        } else if (planPv?.saleRateIncPv != null) {
          const est = (planPv.saleRateIncPv - baseRate) * b.qty;
          pvEstimate += est;
          pvEstimated = true;
          amt += est;
        }
      }
      revenue += amt;
      qty += b.qty ?? 0;
      if (b.freightRate !== null && b.qty !== null) freight += b.freightRate * b.qty;
      else freightMissing++;
      let cost: number | null = null;
      let how = "not priced";
      const km = b.qty !== null && kmFactor(b.um) !== null ? b.qty * kmFactor(b.um)! : null;
      if (fifoPerKm !== null && km !== null && fifoKmLeft >= km - 1e-9) {
        cost = km * fifoPerKm;
        fifoKmLeft -= km;
        how = `FIFO stage cost Rs ${r2(fifoPerKm)}/km`;
        methods.add("FIFO stage cost");
      } else if (lines.length && b.billDate && b.qty !== null) {
        const c = bomCostOn(lines, rates, b.billDate.slice(0, 10));
        if (c.perUnit !== null) {
          cost = c.perUnit * b.qty;
          how = `BOM ${bomId} at ${b.billDate.slice(0, 10)} rates: Rs ${r2(c.perUnit)}/${b.um ?? "unit"}`;
          methods.add("RM cost at bill-date rates");
        } else how = `BOM ${bomId}: no rate for ${c.missing.join(", ")} on ${b.billDate.slice(0, 10)}`;
      } else how = lines.length ? "no bill date / qty" : "no MC-stage BOM and no priced production order";
      if (cost !== null) {
        rmCost += cost;
        pricedRevenue += amt;
      }
      sources.push({ kind: "bill", ref: b.billNo, text: `Bill ${b.billNo} ${b.billDate ?? ""}: ${b.qty ?? "?"} ${b.um ?? ""}, Rs ${r2(amt)}${b.freightRate !== null ? `, freight ${b.freightRate}/unit` : ""}; RM ${cost === null ? "–" : `Rs ${r2(cost)}`} (${how})` });
    }
    const pvKnown = pvFromBills && Math.abs(pvBilled) > 0.5;
    const pv = !variable
      ? { billed: null, basis: basis === "Firm" ? "Firm – no PV" : null }
      : pvKnown ? { billed: r2(pvBilled + pvEstimate), basis: pvEstimated ? "Bill rate − contract rate; Power BI SALE RATE INC PV estimate where a bill has no rate" : "Bill rate − contract rate" }
      : pvEstimated ? { billed: r2(pvEstimate), basis: "Power BI SALE RATE INC PV (estimate, not billed)" }
      : { billed: null, basis: "PV pending" };
    if (variable) sources.push({ kind: "note", ref: "pv", text: `${basis}: contract rate ${baseRate ?? "?"}; PV ${pv.billed === null ? "pending" : `Rs ${pv.billed}`} (${pv.basis})` });
    if (bomId && lines.length) sources.push({ kind: "bom", ref: bomId, text: `MC-stage BOM ${bomId}: ${lines.length} materials` });
    if (freightMissing) sources.push({ kind: "note", ref: "freight", text: `${freightMissing} bill line(s) without a freight rate: counted as no freight` });

    // Quoted (planned) RM margin on the sale: the quotation costing, else the Power BI VA % turned into a margin on sale.
    const c = g.item?.contractLines[0];
    const q = g.item?.quotationLines[0] ?? null;
    const docket = docketOf(g.item?.enquiry?.docketNo);
    const qc =
      input.quoted.find((x) => x.itemCode === g.itemCode && ((q && norm(x.quotationNo) === norm(q.quotationNo)) || (docket && docketOf(x.docket) === docket) || norm(x.quotationNo) === norm(c?.quotationNo))) ?? null;
    if (q) sources.push({ kind: "quotation", ref: `${q.quotationNo}/${q.slno}`, text: `Quotation ${q.quotationNo}/${q.slno}: rate ${q.rate ?? "?"}, value ${q.value ?? "?"}` });
    if (qc) sources.push({ kind: "quotation", ref: qc.itemId, text: `CLAUDE COSTINGS ${qc.itemId} (${qc.who}): RM ${qc.rmCostPerKm ?? "–"}/km, ex-works ${qc.exWorksPerKm ?? "–"}/km` });
    const plan = planOf.get(k(g.contractNo, g.itemCode)) ?? null;
    if (plan) sources.push({ kind: "plan", ref: `${plan.contractNo}|${plan.itemCode}`, text: `CONT EX 2: TDR COST ${plan.todayRateCost ?? "–"}, WR COST ${plan.workingRateCost ?? "–"}, T VA % ${plan.todayVaPct ?? "–"}, W VA % ${plan.workingVaPct ?? "–"}` });
    const vaToMargin = (va: number) => r2((va / (100 + va)) * 100);
    const quoted =
      qc && qc.exWorksPerKm && qc.rmCostPerKm !== null ? { pct: r2(((qc.exWorksPerKm - qc.rmCostPerKm) / qc.exWorksPerKm) * 100), basis: `Quotation costing (${qc.who}): ex-works vs RM per km` }
      : plan?.workingVaPct != null ? { pct: vaToMargin(plan.workingVaPct), basis: "W VA % (Power BI CONT EX 2) as margin on sale" }
      : plan?.todayVaPct != null ? { pct: vaToMargin(plan.todayVaPct), basis: "T VA % (Power BI CONT EX 2, today's RM rate) as margin on sale" }
      : null;

    const row = finishRow({ revenue, rmCost: pricedRevenue > 0 ? r2(rmCost) : null, freight: r2(freight), coverage: revenue > 0 ? pricedRevenue / revenue : null, sources, quotedMarginPct: quoted?.pct ?? null, quotedBasis: quoted?.basis ?? null, rmMethod: [...methods].join(" + ") || null });
    return {
      ...row,
      key: g.contractNo,
      label: `${g.contractNo} · ${c?.itemName ?? g.itemCode}`,
      contracts: [`${g.contractNo}|${g.itemCode}`],
      invoicedQty: r2(qty),
      basis,
      pvBilled: pv.billed,
      pvBasis: pv.basis,
      party: g.item?.party ?? null,
      tender: g.item?.tender?.tenderRefNo ?? g.item?.tender?.tenderVrno ?? c?.tenderVrno ?? null,
      itemCode: g.itemCode,
      itemName: c?.itemName ?? null,
    };
  });
}

function finishRow(x: { revenue: number; rmCost: number | null; freight: number; coverage: number | null; sources: ProfitSource[]; quotedMarginPct: number | null; quotedBasis: string | null; rmMethod: string | null }) {
  const complete = x.coverage !== null && x.coverage >= COMPLETE;
  const margin = complete && x.rmCost !== null ? r2(x.revenue - x.rmCost - x.freight) : null;
  const marginPct = margin !== null && x.revenue > 0 ? r2((margin / x.revenue) * 100) : null;
  return {
    revenue: r2(x.revenue),
    rmCost: x.rmCost,
    rmMethod: x.rmMethod,
    freight: x.freight,
    conversion: CONVERSION as typeof CONVERSION,
    margin,
    marginPct,
    quotedMarginPct: x.quotedMarginPct,
    quotedBasis: x.quotedBasis,
    coveragePct: x.coverage === null ? null : r2(x.coverage * 100),
    sources: x.sources,
    complete,
  };
}

function judge<T extends { revenue: number; margin: number | null; marginPct: number | null; complete: boolean }>(r: T, threshold: number | null): T & { status: ProfitStatus; enough: boolean | null } {
  if (r.revenue <= 0) return { ...r, status: "No revenue", enough: null };
  if (!r.complete) return { ...r, status: "Cost incomplete", enough: null };
  if ((r.margin ?? 0) < 0) return { ...r, status: "Loss", enough: false };
  if (threshold === null) return { ...r, status: THRESHOLD_NOT_SET, enough: null };
  const enough = (r.marginPct ?? -Infinity) >= threshold;
  return { ...r, status: enough ? "Enough profit" : "Below threshold", enough };
}

/** The FY's P&L grouped by contract, party, tender or item, ranked by margin % (rows without a margin last). */
export function profitRows(lines: ProfitLine[], by: ProfitBy, threshold: number | null): ProfitRow[] {
  const keyOf = (l: ProfitLine) => (by === "contract" ? l.key : by === "party" ? (l.party ?? "Party not known") : by === "tender" ? (l.tender ?? "No tender") : l.itemCode);
  const groups = new Map<string, ProfitLine[]>();
  for (const l of lines) groups.set(keyOf(l), [...(groups.get(keyOf(l)) ?? []), l]);
  const rows = [...groups].map(([g, ls]) => {
    const revenue = ls.reduce((s, l) => s + l.revenue, 0);
    const covered = ls.reduce((s, l) => s + l.revenue * ((l.coveragePct ?? 0) / 100), 0);
    const rmKnown = ls.filter((l) => l.rmCost !== null);
    const quotedRev = ls.filter((l) => l.quotedMarginPct !== null).reduce((s, l) => s + l.revenue, 0);
    const row = finishRow({
      revenue,
      rmCost: rmKnown.length ? r2(rmKnown.reduce((s, l) => s + (l.rmCost ?? 0), 0)) : null,
      freight: r2(ls.reduce((s, l) => s + (l.freight ?? 0), 0)),
      coverage: revenue > 0 ? covered / revenue : null,
      sources: ls.flatMap((l) => l.sources),
      quotedMarginPct: quotedRev > 0 ? r2(ls.reduce((s, l) => s + (l.quotedMarginPct ?? 0) * l.revenue, 0) / quotedRev) : null,
      quotedBasis: [...new Set(ls.map((l) => l.quotedBasis).filter(Boolean))].join("; ") || null,
      rmMethod: [...new Set(ls.flatMap((l) => (l.rmMethod ?? "").split(" + ").filter(Boolean)))].join(" + ") || null,
    });
    const top = ls.reduce((a, b) => (b.revenue > a.revenue ? b : a));
    const label = by === "contract" ? (ls.length > 1 ? `${g} (${ls.length} items)` : top.label) : by === "item" ? `${g} · ${top.itemName ?? ""}`.trim() : g;
    const { complete: _complete, ...rest } = judge(row, threshold);
    void _complete;
    const bases = [...new Set(ls.map((l) => l.basis))];
    const pvs = ls.filter((l) => l.pvBilled !== null);
    const pending = ls.some((l) => l.pvBasis === "PV pending");
    return {
      ...rest,
      key: top.key,
      label,
      contracts: ls.flatMap((l) => l.contracts),
      invoicedQty: r2(ls.reduce((s, l) => s + l.invoicedQty, 0)),
      basis: bases.length === 1 ? bases[0] : "Mixed",
      pvBilled: pvs.length ? r2(pvs.reduce((s, l) => s + (l.pvBilled ?? 0), 0)) : null,
      pvBasis: [...new Set(ls.map((l) => l.pvBasis).filter(Boolean))].join("; ") || (pending ? "PV pending" : null),
    };
  });
  return rows.sort((a, b) => ((a.marginPct === null) !== (b.marginPct === null) ? (a.marginPct === null ? 1 : -1) : (b.marginPct ?? 0) - (a.marginPct ?? 0) || b.revenue - a.revenue));
}
