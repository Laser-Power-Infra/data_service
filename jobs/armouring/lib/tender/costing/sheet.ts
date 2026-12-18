// Ported from laser-tender lib/costingSheet.ts (eeec942) as it is; its line N = this file's line N - 1.
// One costing run in the layout of the costing template (TM26Y-00549 TOTAL COST ATTACHMENT, tab "AUTO CALCULATION SHEET (2)"):
// row 2 headers, row 3 the rate of each RM column, one row per item from row 4, live formulas so a changed % or freight recalculates.
// Columns: docket .. total price, BOM id, one column per RM (kg per km), drum cost per km, then the markup chain of costing/engine.ts.
// The RM columns are the docket's own RMs (typed layer weights at DAILY RM RATES, or BOM RMs at DAILY MKT CP), not the template's fixed list.
import * as XLSX from "xlsx";
import type { CostingRunView } from "./run.ts";

const HEAD = ["DOCKET NO.", "BASE DATE", "ITEM CODE", "PROPOSE ERP ITEM NAME", "EX-WORKS (PER KM)", "FREIGHT PER KM", "PRICE INCLUDING FREIGHT (PER KM)",
  "GST %", "GST VALUE", "PRICE INCLUDING GST & FREIGHT (PER KM)", "QTY", "Unit", "TOTAL PRICE OF FULL QTY (INCLUDING FRIGHT & GST)", "NON CHAIN BOM ID"];
const TAIL = ["DRUM COST PER KM", "TOTAL RM COST", "EXTRA CONSUMPTION %", "EXTRA CONSUMPTION VALUE", "MFG%", "MFG VALUE", "PROF%", "PROFIT VALUE",
  "1ST EX-WORKS", "Intt %", "INTT VALUE", "insp%", "INSP VALUE", "TTR Charges%", "TTR Charges VALUE"];
const MONEY = "#,##0.00", PCT = "0.00%";

/** The costing tab, and the warnings it adds (an RM priced differently on two items keeps the first rate in row 3). */
export function costingSheet(run: CostingRunView): { ws: XLSX.WorkSheet; warnings: string[] } {
  const warnings: string[] = [];
  const rate = new Map<string, number>(), names = new Set<string>();
  for (const it of run.items) for (const r of it.rm) {
    names.add(r.rm_name);
    if (r.rate == null) continue;
    const had = rate.get(r.rm_name);
    if (had == null) rate.set(r.rm_name, Number(r.rate));
    else if (had !== Number(r.rate)) warnings.push(`${it.it_code}: ${r.rm_name} rate ${r.rate} differs from ${had} in row 3 - check this item's total`);
  }
  const rms = [...names];   // an RM with no rate keeps its column, row 3 blank: the item's total is then short (see its warnings)
  const col = (i: number) => XLSX.utils.encode_col(i);
  const c = Object.fromEntries(TAIL.map((h, i) => [h, col(HEAD.length + rms.length + i)]));
  const rmFirst = col(HEAD.length), rmLast = col(HEAD.length + rms.length - 1);

  const ws: XLSX.WorkSheet = {};
  const put = (ref: string, v: string | number | null, f?: string, z?: string) => {
    ws[ref] = { t: typeof v === "number" || f ? "n" : "s", v: v ?? "", ...(f ? { f } : {}), ...(z ? { z } : {}) };
  };
  put("A1", "DRAFT costing (laser-tender) - layout of the costing template; row 3 = RM rate (Rs/kg), RM columns = kg per km");
  [...HEAD, ...rms, ...TAIL].forEach((h, i) => put(`${col(i)}2`, h));
  rms.forEach((rm, i) => { if (rate.has(rm)) put(`${col(HEAD.length + i)}3`, rate.get(rm)!, undefined, MONEY); });

  run.items.forEach((it, n) => {
    const r = n + 4, p = it.pct ?? { mfg: 0, profit: 0, insp: 0, ttr: 0, gst: 0 };
    const [name, code] = (it.erp_item ?? "").split("@");
    const num = (v: string | null) => (v == null ? 0 : Number(v));
    const kg = (rm: string) => it.rm.filter(x => x.rm_name === rm).reduce((a, x) => a + Number(x.consumption), 0);
    // values cached next to the formulas, so a viewer that does not recalculate still shows the engine's numbers
    const drum = num(it.drum_cost), total = rms.reduce((a, rm) => a + kg(rm) * (rate.get(rm) ?? 0), 0) + drum;
    const pct = { extra: p.extra ?? 0, mfg: p.mfg, prof: p.profit + num(it.va_pct), intt: num(it.intt_pct) / 100, insp: p.insp, ttr: p.ttr };   // VA is a fraction like MFG; Intt is stored in %
    const first = total * (1 + pct.extra + pct.mfg + pct.prof), exw = Math.round(first * (1 + pct.intt + pct.insp + pct.ttr) / 10) * 10;
    const fr = num(it.freight), price = exw + fr, gst = price * p.gst;

    // the run stores no totals when an RM has no rate; here the row stays, marked, until the rate is typed into row 3
    const noRate = [...new Set(it.rm.filter(x => x.rate == null).map(x => x.rm_name))];
    if (noRate.length) warnings.push(`${it.it_code}: INCOMPLETE - no rate for ${noRate.join(", ")}; its prices are short until row 3 has the rate`);
    put(`A${r}`, run.docket_no); put(`B${r}`, run.rm_base_date ?? ""); put(`C${r}`, code ?? ""); put(`D${r}`, `${noRate.length ? "INCOMPLETE (no RM rate) - " : ""}${name ?? ""}`);
    put(`E${r}`, exw, `ROUND(${c["1ST EX-WORKS"]}${r}+${c["INTT VALUE"]}${r}+${c["INSP VALUE"]}${r}+${c["TTR Charges VALUE"]}${r},-1)`, MONEY);
    put(`F${r}`, fr, undefined, MONEY);
    put(`G${r}`, price, `E${r}+F${r}`, MONEY);
    put(`H${r}`, p.gst, undefined, PCT);
    put(`I${r}`, gst, `G${r}*H${r}`, MONEY);
    put(`J${r}`, price + gst, `G${r}+I${r}`, MONEY);
    put(`K${r}`, num(it.qty)); put(`L${r}`, it.unit ?? "");
    put(`M${r}`, (price + gst) * num(it.qty), `J${r}*K${r}`, MONEY);
    put(`N${r}`, it.bom_id ?? "");
    rms.forEach((rm, i) => { const k = kg(rm); if (k) put(`${col(HEAD.length + i)}${r}`, k); });
    const T = (h: string) => `${c[h]}${r}`;
    put(T("DRUM COST PER KM"), drum, undefined, MONEY);
    put(T("TOTAL RM COST"), total, rms.length ? `SUMPRODUCT($${rmFirst}$3:$${rmLast}$3,${rmFirst}${r}:${rmLast}${r})+${T("DRUM COST PER KM")}` : T("DRUM COST PER KM"), MONEY);
    put(T("EXTRA CONSUMPTION %"), pct.extra, undefined, PCT);
    put(T("EXTRA CONSUMPTION VALUE"), total * pct.extra, `${T("TOTAL RM COST")}*${T("EXTRA CONSUMPTION %")}`, MONEY);
    put(T("MFG%"), pct.mfg, undefined, PCT);
    put(T("MFG VALUE"), total * pct.mfg, `${T("TOTAL RM COST")}*${T("MFG%")}`, MONEY);
    put(T("PROF%"), pct.prof, undefined, PCT);
    put(T("PROFIT VALUE"), total * pct.prof, `${T("TOTAL RM COST")}*${T("PROF%")}`, MONEY);
    put(T("1ST EX-WORKS"), first, `${T("TOTAL RM COST")}+${T("EXTRA CONSUMPTION VALUE")}+${T("MFG VALUE")}+${T("PROFIT VALUE")}`, MONEY);
    put(T("Intt %"), pct.intt, undefined, PCT);
    put(T("INTT VALUE"), first * pct.intt, `${T("1ST EX-WORKS")}*${T("Intt %")}`, MONEY);
    put(T("insp%"), pct.insp, undefined, PCT);
    put(T("INSP VALUE"), first * pct.insp, `${T("1ST EX-WORKS")}*${T("insp%")}`, MONEY);
    put(T("TTR Charges%"), pct.ttr, undefined, PCT);
    put(T("TTR Charges VALUE"), first * pct.ttr, `${T("1ST EX-WORKS")}*${T("TTR Charges%")}`, MONEY);
  });
  ws["!ref"] = `A1:${col(HEAD.length + rms.length + TAIL.length - 1)}${Math.max(3, run.items.length + 3)}`;
  return { ws, warnings };
}
