// The "Power BI Master Data" Google Sheet (read-only, service account): table visuals exported from the Power BI
// report behind the terminal's Contract Execution pages. Secondary source: a cross-check of the SFG Data API
// (sfg-contracts.ts), which is THE live source. Checked 09-Dec-26: every quantity matched OPEN_CONTRACT exactly.
//
// Tabs used (cables / conductors only; the PROJ – / PH – tabs, incl. "PH - CEEBUILD & DAILMER", are never read):
//   "CONT EX 2 - HOME - CONT NO VRDATE"  one row per contract + item with MC still to make (BAL MC > 0): order qty,
//        MC, BAL MC, OFFER, INSP, DI, BAL DI, BILLED, BAL BILL, values in Rs crore, rate, PV, RM cost per unit at
//        today's and working RM rates (TDR / WR COST) and value addition % (T VA % / W VA %)
//   "CONT EX 2 - TVA - ACC_NAME CONT NO"  one row per contract + item with qty still to bill (S-series contracts):
//        balance to bill (qty, Rs crore), today's PV rate, T VA %, TVA value
// Neither tab has the contract SLNO: two lines of one item in a contract are summed into one row.
import { batchGet } from "../../sheets/client.ts";
import { docNo, isoDay, num, requireColumns, text } from "./util.ts";

export const POWER_BI_SHEET = {
  id: "1tvNGq3F4zridjgrZdk3YqIcC9WkBBk9k4MPo59rEql4",
  name: "Power BI Master Data",
  tabs: { home: "CONT EX 2 - HOME - CONT NO VRDATE", tva: "CONT EX 2 - TVA - ACC_NAME CONT NO" },
} as const;

const CRORE = 1e7;
const rs = (v: unknown) => {
  const n = num(v);
  return n === null ? null : Math.round(n * CRORE);
};

/** One contract + item from the HOME tab. Values in Rs (the sheet's crore figures × 10^7, so rounded to ~Rs 1 lakh). */
export type PowerBiExecutionLine = {
  contractNo: string;
  contractDate: string | null;
  itemCode: string;
  itemName: string | null;
  qtyOrdered: number | null;
  orderValueRs: number | null;
  qtyMc: number | null;
  qtyMcBalance: number | null;
  qtyOffered: number | null;
  qtyInspected: number | null;
  qtyDi: number | null;
  qtyDiBalance: number | null;
  qtyBilled: number | null;
  qtyBillBalance: number | null;
  balBillValueRs: number | null;
  rate: number | null; // Rs per unit (KM)
  freightRate: number | null;
  pvRate: number | null; // Today's PV Rate (Rs per unit)
  saleRateIncPv: number | null;
  todayRateCost: number | null; // "TDR COST": RM cost per unit at today's RM rates (BOM qty × Today's Rate)
  todayVaPct: number | null; // "T VA %": (sale rate incl. PV − TDR cost) / TDR cost, as a fraction
  workingRateCost: number | null; // "WR COST": RM cost per unit at the working RM rate (0 = not filled)
  workingVaPct: number | null; // "W VA %"
  pvApplicableDate: string | null;
};

export function parsePowerBiHome(values: unknown[][]): PowerBiExecutionLine[] {
  const t = requireColumns(values, POWER_BI_SHEET.tabs.home, ["CONT NO", "ITEM_CODE", "MC QTY", "BAL MC", "OFFER", "INSP", "DI QTY", "BILLED"]);
  const out = new Map<string, PowerBiExecutionLine>();
  for (const r of t.rows) {
    const contractNo = docNo(t.get(r, "CONT NO"));
    const itemCode = text(t.get(r, "ITEM_CODE"));
    if (!contractNo || !itemCode) continue;
    out.set(`${contractNo}|${itemCode}`, {
      contractNo,
      contractDate: isoDay(t.get(r, "VRDATE")),
      itemCode,
      itemName: text(t.get(r, "ITEM_NAME")),
      qtyOrdered: num(t.get(r, "Sum of NET_QTYORDER")),
      orderValueRs: rs(t.get(r, "ORDER_VAL")),
      qtyMc: num(t.get(r, "MC QTY")),
      qtyMcBalance: num(t.get(r, "BAL MC")),
      qtyOffered: num(t.get(r, "OFFER")),
      qtyInspected: num(t.get(r, "INSP")),
      qtyDi: num(t.get(r, "DI QTY")),
      qtyDiBalance: num(t.get(r, "BAL_DI")),
      qtyBilled: num(t.get(r, "BILLED")),
      qtyBillBalance: num(t.get(r, "BAL_BILL")),
      balBillValueRs: rs(t.get(r, "BAL_BILL_VAL")),
      rate: num(t.get(r, "RATE")),
      freightRate: num(t.get(r, "FREIGHT_RATE")),
      pvRate: num(t.get(r, "Today's PV Rate")),
      saleRateIncPv: num(t.get(r, "SALE RATE INC PV")),
      todayRateCost: num(t.get(r, "TDR COST")),
      todayVaPct: num(t.get(r, "T VA %")),
      workingRateCost: num(t.get(r, "WR COST")),
      workingVaPct: num(t.get(r, "W VA %")),
      pvApplicableDate: isoDay(t.get(r, "PV Applicable Date")),
    });
  }
  return [...out.values()];
}

/** One contract + item from the TVA tab (balance to bill and its value addition). */
export type PowerBiTvaLine = {
  contractNo: string;
  itemCode: string;
  party: string | null;
  contractDate: string | null;
  balMcValueRs: number | null;
  pvRate: number | null;
  qtyBillBalance: number | null;
  balBillValueRs: number | null;
  todayVaPct: number | null;
  tvaValueRs: number | null;
};

export function parsePowerBiTva(values: unknown[][]): PowerBiTvaLine[] {
  const t = requireColumns(values, POWER_BI_SHEET.tabs.tva, ["CONT NO", "ITEM_CODE", "BAL_BILL_QTY", "T VA %"]);
  const out = new Map<string, PowerBiTvaLine>();
  for (const r of t.rows) {
    const contractNo = docNo(t.get(r, "CONT NO"));
    const itemCode = text(t.get(r, "ITEM_CODE"));
    if (!contractNo || !itemCode) continue;
    out.set(`${contractNo}|${itemCode}`, {
      contractNo,
      itemCode,
      party: text(t.get(r, "ACC_NAME")),
      contractDate: isoDay(t.get(r, "VRDATE")),
      balMcValueRs: rs(t.get(r, "BAL_MC_VAL")),
      pvRate: num(t.get(r, "Today's PV Rate")),
      qtyBillBalance: num(t.get(r, "BAL_BILL_QTY")),
      balBillValueRs: rs(t.get(r, "BAL_BILL_VAL_CR")),
      todayVaPct: num(t.get(r, "T VA %")),
      tvaValueRs: rs(t.get(r, "TVA VALUE")),
    });
  }
  return [...out.values()];
}

export async function readPowerBiExecution() {
  const [home, tva] = await batchGet(POWER_BI_SHEET.id, [`'${POWER_BI_SHEET.tabs.home}'!A1:AD`, `'${POWER_BI_SHEET.tabs.tva}'!A1:P`]);
  return { home: parsePowerBiHome(home), tva: parsePowerBiTva(tva) };
}
