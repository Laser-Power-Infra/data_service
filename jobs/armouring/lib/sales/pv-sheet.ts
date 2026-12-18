// PV data from the Circulars Google Sheet (read-only): the monthly IEEMA index (circular and provisional months), each open
// variable contract line's PV factors and base-date prices ("PV PROV open contracts"), and the ERP PV code date rules
// ("PV DATE RULE MAP"). Copied as settings by the order-chain job; the Offers page works out the favourable offer date from them.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { billDay } from "./sale-bills.ts";

export const PV_SHEET = {
  id: "1qATwj8rCRpyzpto_-ErKEbjKrEVEfAp0DLGJE7K47Go",
  name: "Circulars",
  ranges: ["'PV INDEX MONTHLY'!A1:AZ", "'PV PROV open contracts'!A1:BZ", "'PV DATE RULE MAP'!A1:F30"],
} as const;
export const PV_DATA_KEY = "pv_sheet_data";

/** PV factor families of the contract sheet, in its column order ("AL FACTOR", "AL FACTOR- PRICE ON BASE DATE"). */
export const PV_FAMILIES = ["AL", "COPPER", "STEEL", "POLYMER", "PVC", "XLPE", "ZINC", "LABOUR"] as const;
export type PvFamily = (typeof PV_FAMILIES)[number];

/** Index columns a family may be priced on; the right one is the column whose base-month value is the line's base price. */
const FAMILY_COLUMNS: Record<PvFamily, RegExp> = {
  AL: /\bAL\b/i,
  COPPER: /\bCU\b|COPPER/i,
  STEEL: /STEEL|\bFE\b/i,
  POLYMER: /\bPE\b|POLYMER|\bSC\b/i,
  PVC: /PVC/i,
  XLPE: /XLPE/i,
  ZINC: /ZINC/i,
  LABOUR: /LABOUR/i,
};

export type IndexMonth = { month: string; provisional: boolean; values: Record<string, number> };
export type PvLine = {
  contractNo: string; itemCode: string; lot: string; offered: boolean; baseDate: string | null; basePrice: number | null; source: string | null;
  factors: Partial<Record<PvFamily, number>>; basePrices: Partial<Record<PvFamily, number>>;
};
export type PvDateRule = { code: string; event: string; days: number };
export type PvData = { index: IndexMonth[]; lines: PvLine[]; rules: PvDateRule[] };

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown) => {
  const s = text(v).replace(/,/g, "");
  return s === "" || !Number.isFinite(Number(s)) ? null : Number(s);
};
/** A Sheets serial day (46357), "1-Nov-2026", "01-Dec-24" or "12/1/2026" (m/d/yyyy, as Sheets writes some rows) → yyyy-mm-dd. */
export function sheetDay(v: unknown): string | null {
  // batchGet reads dates as Sheets serial numbers (e.g. 46357), so a number is a serial day, not text.
  if (typeof v === "number") {
    const d = billDay(v);
    return d ? d.toISOString().slice(0, 10) : null;
  }
  const s = text(v);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  const d = us ? new Date(Date.UTC(+us[3], +us[1] - 1, +us[2])) : billDay(s);
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

export function parseIndex(values: unknown[][]): IndexMonth[] {
  const [head, ...rows] = values;
  if (!head) return [];
  const names = head.map(text);
  const typeAt = names.findIndex((n) => /^TYPE/i.test(n));
  return rows.flatMap((r) => {
    const day = sheetDay(r[0]);
    if (!day) return [];
    const vals: Record<string, number> = {};
    names.forEach((n, i) => {
      const v = i > 0 && i !== typeAt ? num(r[i]) : null;
      if (n && v !== null) vals[n] = v;
    });
    return [{ month: monthOf(day), provisional: /PROVISIONAL/i.test(text(r[typeAt])), values: vals }];
  });
}

export function parsePvLines(values: unknown[][]): PvLine[] {
  const [head, ...rows] = values;
  if (!head) return [];
  const at = new Map(head.map((h, i) => [text(h).toUpperCase().replace(/\s+/g, " "), i]));
  const col = (r: unknown[], name: string) => (at.has(name) ? r[at.get(name)!] : undefined);
  return rows.flatMap((r) => {
    const contractNo = text(col(r, "CONTRACT NUMBER")).toUpperCase();
    const itemCode = text(col(r, "ITEM CODE")).toUpperCase();
    if (!contractNo || !itemCode) return [];
    const factors: PvLine["factors"] = {};
    const basePrices: PvLine["basePrices"] = {};
    for (const f of PV_FAMILIES) {
      const k = num(col(r, `${f} FACTOR`));
      const b = num(col(r, `${f} FACTOR- PRICE ON BASE DATE`));
      if (k) factors[f] = k;
      if (b !== null) basePrices[f] = b;
    }
    return [{
      contractNo, itemCode,
      lot: text(col(r, "LOT REVIEWED")) || "1st lot",
      offered: !/NOT OFFERED/i.test(text(col(r, "PV OFFER DATE"))) && !!sheetDay(col(r, "PV OFFER DATE")),
      baseDate: sheetDay(col(r, "PV BASE DATE")),
      basePrice: num(col(r, "BASE PRICE/ PO PRICE WITHOUT FREIGHT/ GST")),
      source: text(col(r, "IEEMA/ CACMAI")) || null,
      factors, basePrices,
    }];
  });
}

/** Section A of the rule map: ERP code, event and signed days (index date = event date + days). */
export function parseDateRules(values: unknown[][]): PvDateRule[] {
  return values.flatMap((r) => {
    const code = text(r[0]).toUpperCase();
    const days = num(r[5]);
    const event = text(r[3]).toLowerCase();
    return /^PV[0-9A-Z]$/.test(code) && days !== null && event ? [{ code, event, days }] : [];
  });
}

export async function syncPvSheet(db: PrismaClient, read: () => Promise<unknown[][][]> = () => batchGet(PV_SHEET.id, [...PV_SHEET.ranges])) {
  const [idx = [], prov = [], rules = []] = await read();
  const data: PvData = { index: parseIndex(idx), lines: parsePvLines(prov), rules: parseDateRules(rules) };
  if (!data.index.length || !data.lines.length) throw new Error(`${PV_SHEET.name}: no PV index or contract rows read; the old copy is kept`);
  const value = JSON.parse(JSON.stringify(data));
  await db.setting.upsert({
    where: { key: PV_DATA_KEY },
    create: { key: PV_DATA_KEY, value, description: "PV index, contract factors and date rules from the Circulars sheet", updatedBy: "sync" },
    update: { value, updatedBy: "sync" },
  });
  return { months: data.index.length, provisional: data.index.filter((m) => m.provisional).map((m) => m.month), lines: data.lines.length, rules: data.rules.length };
}

export async function loadPvData(db: PrismaClient): Promise<(PvData & { pulledAt: Date }) | null> {
  const s = await db.setting.findUnique({ where: { key: PV_DATA_KEY } });
  return s ? { ...(s.value as unknown as PvData), pulledAt: s.updatedAt } : null;
}

/** The index column each priced family uses: the one whose value in the base month equals the line's base price (±0.5%). */
export function familyColumns(line: PvLine, index: IndexMonth[]): { cols: Partial<Record<PvFamily, string>>; unmapped: PvFamily[] } {
  const base = line.baseDate ? index.find((m) => m.month === monthOf(line.baseDate!)) : undefined;
  const cols: Partial<Record<PvFamily, string>> = {};
  const unmapped: PvFamily[] = [];
  for (const f of Object.keys(line.factors) as PvFamily[]) {
    const price = line.basePrices[f];
    const hit = base && price ? Object.entries(base.values).find(([n, v]) => FAMILY_COLUMNS[f].test(n) && Math.abs(v - price) <= price * 0.005) : undefined;
    if (hit) cols[f] = hit[0];
    else unmapped.push(f);
  }
  return { cols, unmapped };
}
