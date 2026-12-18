// The costing team's sheet (uploaded through the "Cost" form, Google Sheet COST_UPLOAD): the AUTO CALCULATION SHEET template.
// Layout (Costing_22345 - Touhid Sk.xlsx, 9-Dec-26): row 1 group headers (RM groups, DRUM COST PER KM, TOTAL RM COST, ...),
// row 2 headers, row 3 the rate of each RM column, one row per item from row 4, then a "TOTAL = " row.
import * as XLSX from "xlsx";

export interface TeamRm { group: string; name: string; rate: number | null; kg: number }
export interface TeamItem {
  itemCode: string; erpName: string; exWorks: number | null; freight: number | null; priceExGst: number | null; qty: number | null; unit: string;
  drumType: string; drumPerKm: number | null; rmTotal: number | null; stdLength: number | null;
  pct: { extra: number | null; mfg: number | null; prof: number | null; intt: number | null; insp: number | null; ttr: number | null };
  rms: TeamRm[];
}
export interface TeamSheet { tab: string; baseDate: string | null; items: TeamItem[] }

const key = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toUpperCase();
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s₹]/g, "").replace(/%$/, ""));
  return Number.isFinite(n) ? n : null;
};

export function parseTeamSheet(bytes: Buffer | ArrayBuffer): TeamSheet {
  const wb = XLSX.read(bytes, { type: "buffer", cellDates: true });
  // the template tab ("AUTO CALCULATION SHEET", sometimes "(2)"); else the first tab with the template's headers
  const names = [...wb.SheetNames.filter((n) => /AUTO CALCULATION/i.test(n)), ...wb.SheetNames.filter((n) => !/AUTO CALCULATION/i.test(n))];
  for (const tab of names) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[tab], { header: 1, raw: true, defval: null });
    const h = rows.findIndex((r) => r.some((v) => key(v) === "PROPOSE ERP ITEM NAME") && r.some((v) => key(v).startsWith("EX-WORKS")));
    if (h < 0) continue;
    const head = rows[h].map(key), group = (rows[h - 1] ?? []).map(key), rates = rows[h + 1] ?? [];
    // a column's name: its header, else the group header above it (DRUM COST PER KM, TOTAL RM COST, ... sit in the group row)
    const name = (j: number) => head[j] || group[j] || "";
    const at = (label: string) => head.findIndex((_, j) => name(j) === label);
    const atStart = (prefix: string) => head.findIndex((_, j) => name(j).startsWith(prefix));
    const c = {
      code: at("ITEM CODE"), erp: at("PROPOSE ERP ITEM NAME"), exw: atStart("EX-WORKS"), freight: at("FREIGHT PER KM"), price: atStart("PRICE INCLUDING FREIGHT"),
      qty: at("QTY"), unit: at("UNIT"), total: atStart("TOTAL PRICE OF FULL QTY"), drumType: atStart("PROPOSE DRUM TYPE"), stdLen: atStart("PARTY STANDARD LENGTH"),
      drum: at("DRUM COST PER KM"), rmTotal: at("TOTAL RM COST"), extra: at("EXTRA CONSUMPTION"), mfg: at("MFG%"), prof: at("PROF%"),
      intt: at("INTT %"), insp: at("INSP%"), ttr: at("TTR CHARGES%"), base: at("BASE DATE"),
    };
    // RM columns: after the full-qty total, before the drum columns
    const rmFrom = c.total + 1, rmTo = [c.drumType, c.drum].filter((x) => x > rmFrom).sort((a, b) => a - b)[0] ?? head.length;
    let g = "";
    const rmCols = [];
    for (let j = rmFrom; j < rmTo; j++) { if (group[j]) g = group[j]; if (head[j]) rmCols.push({ j, group: g, name: head[j] }); }
    const items: TeamItem[] = [];
    let baseDate: string | null = null;
    for (const r of rows.slice(h + 2)) {
      if (r.some((v) => /^TOTAL\s*=?/i.test(String(v ?? "").trim()))) break;
      const code = String(r[c.code] ?? "").trim(), erp = String(r[c.erp] ?? "").trim();
      if (!code && !erp) continue;
      const v = (j: number) => (j >= 0 ? num(r[j]) : null);
      if (!baseDate && c.base >= 0 && r[c.base] instanceof Date) baseDate = new Date((r[c.base] as Date).getTime() + 12 * 3600e3).toISOString().slice(0, 10); // the sheet's date read at local midnight
      items.push({
        itemCode: code, erpName: erp, exWorks: v(c.exw), freight: v(c.freight), priceExGst: v(c.price), qty: v(c.qty), unit: String(r[c.unit] ?? "").trim(),
        drumType: String(r[c.drumType] ?? "").trim(), drumPerKm: v(c.drum), rmTotal: v(c.rmTotal), stdLength: v(c.stdLen),
        pct: { extra: v(c.extra), mfg: v(c.mfg), prof: v(c.prof), intt: v(c.intt), insp: v(c.insp), ttr: v(c.ttr) },
        rms: rmCols.map(({ j, group, name }) => ({ group, name, rate: num(rates[j]), kg: num(r[j]) ?? 0 })).filter((x) => x.kg > 0),
      });
    }
    return { tab, baseDate, items };
  }
  throw new Error("no AUTO CALCULATION SHEET layout found (no header row with PROPOSE ERP ITEM NAME and EX-WORKS)");
}
