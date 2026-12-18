// Cost and margin sources for the Order P&L (read-only Google Sheets, service account). Cables / conductors only.
//
// 1. Power BI Master Data (powerbi.ts), per contract + item, for lines still open:
//    TDR COST = RM cost per unit at TODAY's RM rates (BOM qty × "Today's Rate", see tab "CONT EX 2 - HOME - BOM_ID SLNO"),
//    WR COST  = RM cost per unit at the WORKING RM rate (mostly 0 = not filled),
//    T VA % / W VA % = (sale rate incl. PV − that cost) / that cost. It is an RM-only value addition, not a full margin.
//    HOME covers lines with MC still to make; TVA covers lines with qty still to bill (T VA % only, no cost).
// 2. CLAUDE COSTINGS, tab "ITEM COSTING": the quotation-stage cost per enquiry docket + ERP item, Claude's and
//    Touhid's side by side (RM cost/km, drum/km, MFG %, ex-works/km, freight/km, price). Recent quotations only.
import { batchGet } from "../../sheets/client.ts";
import { parsePowerBiHome, parsePowerBiTva, POWER_BI_SHEET } from "./powerbi.ts";
import { docNo, num, requireColumns, text } from "./util.ts";

export type ContractCost = {
  contractNo: string;
  itemCode: string;
  todayRateCost: number | null; // TDR COST, Rs per unit
  workingRateCost: number | null; // WR COST, Rs per unit (null when the sheet has 0 = not filled)
  todayVaPct: number | null; // T VA % as a fraction (1.48 = 148 %)
  workingVaPct: number | null;
  saleRateIncPv: number | null;
  pvRate: number | null;
  source: "home" | "tva";
};

/** HOME rows (cost + VA) first; TVA adds lines that only have a T VA % and PV rate. */
export function contractCosts(homeValues: unknown[][], tvaValues: unknown[][]): ContractCost[] {
  const out = new Map<string, ContractCost>();
  for (const h of parsePowerBiHome(homeValues)) {
    out.set(`${h.contractNo}|${h.itemCode}`, {
      contractNo: h.contractNo,
      itemCode: h.itemCode,
      todayRateCost: h.todayRateCost || null,
      workingRateCost: h.workingRateCost || null,
      todayVaPct: h.todayRateCost ? h.todayVaPct : null,
      workingVaPct: h.workingRateCost ? h.workingVaPct : null,
      saleRateIncPv: h.saleRateIncPv,
      pvRate: h.pvRate,
      source: "home",
    });
  }
  for (const t of parsePowerBiTva(tvaValues)) {
    const k = `${t.contractNo}|${t.itemCode}`;
    if (out.has(k)) continue;
    out.set(k, { contractNo: t.contractNo, itemCode: t.itemCode, todayRateCost: null, workingRateCost: null, todayVaPct: t.todayVaPct, workingVaPct: null, saleRateIncPv: null, pvRate: t.pvRate, source: "tva" });
  }
  return [...out.values()];
}

export async function readContractCosts() {
  const [home, tva] = await batchGet(POWER_BI_SHEET.id, [`'${POWER_BI_SHEET.tabs.home}'!A1:AD`, `'${POWER_BI_SHEET.tabs.tva}'!A1:P`]);
  return contractCosts(home, tva);
}

export const CLAUDE_COSTINGS = { id: "108aUfQhqlXK1c7Lb9Gea7d4UqW2INuACfZv2186Onus", name: "CLAUDE COSTINGS", tab: "ITEM COSTING" } as const;

type CostSide = { rmCostPerKm: number | null; rmKgPerKm: number | null; drumPerKm: number | null; mfgPct: number | null; profitPct: number | null; exWorksPerKm: number | null; freightPerKm: number | null; priceInclGstFreightPerKm: number | null; totalValue: number | null };

/** Quotation-stage costing of one enquiry item. `claude` and `touhid` are the two costings (Touhid's is the approved one). */
export type QuotedCost = {
  itemId: string;
  docket: string | null; // "ENQ-21330" (the terminal docket without its -25-26 year suffix)
  party: string | null;
  utility: string | null;
  quotationNo: string | null; // LQ26Y-… (blank until quoted)
  itemCode: string | null;
  itemName: string | null;
  qtyKm: number | null;
  category: string | null;
  claude: CostSide;
  touhid: CostSide;
};

export function parseQuotedCosts(values: unknown[][]): QuotedCost[] {
  const t = requireColumns(values, CLAUDE_COSTINGS.tab, ["Item ID", "ENQ Docket", "Quotation No", "ERP code", "RM cost/km (Claude)", "EXW/km (Touhid)"]);
  const side = (r: unknown[], who: "Claude" | "Touhid"): CostSide => ({
    rmCostPerKm: num(t.get(r, `RM cost/km (${who})`)),
    rmKgPerKm: num(t.get(r, `RM kg/km total (${who})`)),
    drumPerKm: num(t.get(r, who === "Claude" ? "Drum/km (Claude - input)" : "Drum/km (Touhid)")),
    mfgPct: num(t.get(r, `MFG % (${who})`)),
    profitPct: num(t.get(r, `PROF % (${who})`)),
    exWorksPerKm: num(t.get(r, `EXW/km (${who})`)),
    freightPerKm: num(t.get(r, who === "Claude" ? "Freight/km (Claude - input)" : "Freight/km (Touhid)")),
    priceInclGstFreightPerKm: num(t.get(r, `Price incl GST & freight/km (${who})`)),
    totalValue: num(t.get(r, who === "Claude" ? "Total value (Claude)" : "Total value (Touhid, at enquiry qty)")),
  });
  return t.rows.flatMap((r) => {
    const itemId = text(t.get(r, "Item ID"));
    if (!itemId) return [];
    return [{
      itemId,
      docket: text(t.get(r, "ENQ Docket")),
      party: text(t.get(r, "Party")),
      utility: text(t.get(r, "Utility")),
      quotationNo: docNo(t.get(r, "Quotation No")),
      itemCode: text(t.get(r, "ERP code"))?.toUpperCase() ?? null,
      itemName: text(t.get(r, "ERP item")),
      qtyKm: num(t.get(r, "Qty (km)")),
      category: text(t.get(r, "Category")),
      claude: side(r, "Claude"),
      touhid: side(r, "Touhid"),
    }];
  });
}

export async function readQuotedCosts() {
  const [values] = await batchGet(CLAUDE_COSTINGS.id, [`'${CLAUDE_COSTINGS.tab}'!A1:AV`]);
  return parseQuotedCosts(values);
}
