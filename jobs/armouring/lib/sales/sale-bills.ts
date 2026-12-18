// Invoices, FO and dispatch: the "LASER MFG SALE BILL" Google Sheet (the tender app's supply history is filled from
// it). One row per invoice line: FY, SALE_BILL_NUMBER, SALE_BILL_DATE, ACC_CODE, ACC_NAME, ITEM_CODE, ITEM_NAME, ITEM_SCH,
// UM, INVOICE_QTY, RATE, INVOICE_AMT, MATERIAL_AMT, CONTRACT_VRNO, PARTYREFNO, PARTYREFDATE, TRPT_CODE, TRANSPORTER, LRNO,
// LRDATE, TRUCKNO, FROM_PLACE, FROM_PLACE_NAME, TO_PLACE, TO_PLACE_NAME, FREIGHT_ORDER_VRNO, ... Read-only.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";

export const SALE_BILL = { id: "1tXiJC9AZNiAAoL8mM_KxKuzrFqzuk-n3n16abJbaam0", name: "LASER MFG SALE BILL", ranges: ["'TILL 30-JUN-26'!A1:AB", "'ONWARDS'!A1:AB"] } as const;

export type SaleBillRow = {
  billNo: string; billDate: Date | null; contractNo: string; itemCode: string; itemName: string | null; um: string | null; qty: number | null; amount: number | null;
  poNo: string | null; foNo: string | null; transporter: string | null; lrNo: string | null; lrDate: Date | null; truckNo: string | null; toPlace: string | null;
  freightRate: number | null; freightBasis: string | null;
};

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const opt = (v: unknown) => text(v) || null;
const num = (v: unknown) => {
  const s = text(v).replace(/,/g, "");
  return s === "" || !Number.isFinite(Number(s)) ? null : Number(s);
};
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "06-dec-2026", "06-DEC-26", a Sheets serial day, or 2026-12-06. */
export function billDay(v: unknown): Date | null {
  if (typeof v === "number" && v > 30000 && v < 80000) return new Date(Date.UTC(1899, 11, 30 + Math.floor(v)));
  const s = text(v).toLowerCase();
  let m = s.match(/^(\d{1,2})-([a-z]{3})-(\d{2,4})$/);
  if (m && MON.includes(m[2])) return new Date(Date.UTC(m[3].length === 2 ? 2000 + +m[3] : +m[3], MON.indexOf(m[2]), +m[1]));
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}

/** Rows of one tab, by its header names (columns may move between tabs). Lines without a bill, contract or item are left out. */
export function parseSaleBills(values: unknown[][]): SaleBillRow[] {
  const [head, ...rows] = values;
  if (!head) return [];
  const at = new Map(head.map((h, i) => [text(h).toUpperCase(), i]));
  const col = (r: unknown[], name: string) => (at.has(name) ? r[at.get(name)!] : undefined);
  return rows.flatMap((r) => {
    const billNo = text(col(r, "SALE_BILL_NUMBER"));
    const contractNo = text(col(r, "CONTRACT_VRNO")).toUpperCase();
    const itemCode = text(col(r, "ITEM_CODE")).toUpperCase();
    if (!billNo || !contractNo || !itemCode) return [];
    return [{
      billNo, contractNo, itemCode,
      billDate: billDay(col(r, "SALE_BILL_DATE")),
      itemName: opt(col(r, "ITEM_NAME")),
      um: opt(col(r, "UM")),
      qty: num(col(r, "INVOICE_QTY")),
      amount: num(col(r, "INVOICE_AMT")),
      poNo: opt(col(r, "PARTYREFNO")),
      foNo: opt(col(r, "FREIGHT_ORDER_VRNO"))?.toUpperCase() ?? null,
      transporter: opt(col(r, "TRANSPORTER")),
      lrNo: opt(col(r, "LRNO")),
      lrDate: billDay(col(r, "LRDATE")),
      truckNo: opt(col(r, "TRUCKNO")),
      toPlace: opt(col(r, "TO_PLACE_NAME")) ?? opt(col(r, "TO_PLACE")),
      freightRate: num(col(r, "UNIT_FREIGHT_RATE")),
      freightBasis: opt(col(r, "FREIGHT_BASIS")),
    }];
  });
}

/** Copies the invoice lines of the contracts this app holds. A read with no rows at all keeps the old copy. */
export async function syncSaleBills(db: PrismaClient, read: () => Promise<unknown[][][]> = () => batchGet(SALE_BILL.id, [...SALE_BILL.ranges])) {
  const tabs = await read();
  const all = tabs.flatMap(parseSaleBills);
  if (!all.length) throw new Error(`${SALE_BILL.name}: no invoice lines read; the old copy is kept`);
  const known = new Set((await db.salesContractLine.findMany({ select: { contractNo: true }, distinct: ["contractNo"] })).map((c) => c.contractNo));
  const keep = all.filter((r) => known.has(r.contractNo));
  const pulledAt = new Date();
  await db.$transaction(async (tx) => {
    await tx.saleBillLine.deleteMany({});
    for (let i = 0; i < keep.length; i += 2000) await tx.saleBillLine.createMany({ data: keep.slice(i, i + 2000).map((r) => ({ ...r, pulledAt })) });
  }, { timeout: 60_000 });
  return { read: all.length, kept: keep.length, fos: new Set(keep.map((r) => r.foNo).filter(Boolean)).size };
}
