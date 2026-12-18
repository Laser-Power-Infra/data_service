// Contracts in hand and their execution progress: THE live source (user, 09-Dec-26) is the SFG Data API on the office
// LAN (ERP views, refreshed every few minutes), read-only via lib/dhulagori/source.ts readTable. The Power BI Master
// Data sheet (powerbi.ts) is a cross-check only. LAN only: the LAN sync calls this, never Vercel.
//
// oracle_open_contract     one row per open SC line: qty ordered / cancelled / MC / offered / inspected / DI / billed,
//                          with its ENQUIRY_VRNO, QUOTATION_VRNO, TENDER_VRNO (the golden thread) and the owner (EMP_*)
// oracle_bal_mc_ag_contract same columns, lines with MC still to make (a line in both keeps the open-contract row)
// oracle_balance_insp_ag_offer  offers waiting for inspection     (offer → MC → contract line)
// oracle_balance_di_ag_ic       inspections waiting for a DI      (inspection → offer → MC)
// oracle_balance_inv_ag_di      DIs waiting for an invoice        (DI → MC → contract line)
import type { ContractLine } from "../types.ts";
import { readTable } from "../../dhulagori/source.ts";
import { docNo, int, isoDay, num, text } from "./util.ts";

type Row = Record<string, string | null>;

export const SFG_TABLES = {
  openContract: "oracle_open_contract",
  balMcAgContract: "oracle_bal_mc_ag_contract",
  offerPending: "oracle_balance_insp_ag_offer",
  diPending: "oracle_balance_di_ag_ic",
  invoicePending: "oracle_balance_inv_ag_di",
} as const;

/** One open sales contract line with its execution progress (quantities in the line's UM, usually KM). */
export type ContractExecutionLine = {
  contractNo: string;
  slno: number;
  contractDate: string | null;
  accCode: string | null;
  party: string | null;
  partyOrderNo: string | null; // PARTYREFNO (LOI / PO)
  partyOrderDate: string | null;
  enquiryNo: string | null; // ERP enquiry E…
  quotationNo: string | null; // LQ / LT / LG / LB / LD …
  quotationSlno: number | null;
  tenderVrno: string | null; // TM..Y-xxxxx
  empCode: string | null; // account holder (EMP_CODE → employees.ts)
  empName: string | null;
  itemCode: string;
  itemName: string | null;
  category: string | null; // LEVEL_3_NAME: CABLES / CONDUCTOR
  subCategory: string | null; // LEVEL_4_NAME
  um: string | null;
  priceBasis: string | null; // FIRM / VARIABLE
  rate: number | null;
  value: number | null; // BASIC_AMT (Rs, before tax)
  validUpto: string | null;
  qtyOrdered: number | null; // QTYORDER
  qtyCancelled: number | null;
  qtyNet: number | null; // NET_QTYORDER
  qtyMc: number | null; // MC made
  qtyMcBalance: number | null; // MC still to make
  qtyOffered: number | null; // INSPO_QTY
  qtyInspected: number | null; // INSPE_QTY
  qtyDi: number | null; // DIDM_QTY
  qtyBilled: number | null;
  qtyToBill: number | null; // net − billed
  mcNos: { mcNo: string; qty: number | null }[]; // from VRNO_SO "L125Y-00011(4.7),…"
  source: "open_contract" | "bal_mc_ag_contract";
};

/** "L125Y-00011(4.7),SP25Y-00125(3.4)" → [{mcNo, qty}]. */
export function parseMcList(v: unknown): { mcNo: string; qty: number | null }[] {
  const s = text(v);
  if (!s) return [];
  return s.split(",").flatMap((part) => {
    const m = /^\s*([A-Z0-9-]+)\s*(?:\(([-\d.]+)\))?\s*$/i.exec(part);
    return m ? [{ mcNo: m[1].toUpperCase(), qty: num(m[2]) }] : [];
  });
}

function executionLine(r: Row, source: ContractExecutionLine["source"]): ContractExecutionLine | null {
  const contractNo = docNo(r.VRNO);
  const slno = int(r.SLNO);
  const itemCode = text(r.ITEM_CODE);
  if (!contractNo || slno === null || !itemCode) return null;
  const net = num(r.NET_QTYORDER);
  const billed = num(r.BILLED);
  return {
    contractNo,
    slno,
    contractDate: isoDay(r.VRDATE),
    accCode: text(r.ACC_CODE),
    party: text(r.ACC_NAME),
    partyOrderNo: text(r.PARTYREFNO),
    partyOrderDate: isoDay(r.PARTYREFDATE),
    enquiryNo: docNo(r.ENQUIRY_VRNO),
    quotationNo: docNo(r.QUOTATION_VRNO),
    quotationSlno: int(r.QUOTATION_SLNO),
    tenderVrno: docNo(r.TENDER_VRNO),
    empCode: text(r.EMP_CODE),
    empName: text(r.EMP_NAME),
    itemCode,
    itemName: text(r.ITEM_NAME),
    category: text(r.LEVEL_3_NAME),
    subCategory: text(r.LEVEL_4_NAME),
    um: text(r.UM),
    priceBasis: text(r.PRICE_BASIS) ?? text(r.RATE_TYPE),
    rate: num(r.RATE),
    value: num(r.BASIC_AMT),
    validUpto: isoDay(r.VALIDUPTO_DATE),
    qtyOrdered: num(r.QTYORDER),
    qtyCancelled: num(r.QTYCANCELLED),
    qtyNet: net,
    qtyMc: num(r.MC_QTY),
    qtyMcBalance: num(r.BAL_MC_QTY),
    qtyOffered: num(r.INSPO_QTY),
    qtyInspected: num(r.INSPE_QTY),
    qtyDi: num(r.DIDM_QTY),
    qtyBilled: billed,
    qtyToBill: net === null ? null : Math.round((net - (billed ?? 0)) * 1000) / 1000,
    mcNos: parseMcList(r.VRNO_SO),
    source,
  };
}

/** Open-contract rows first; a balance-MC row for a line already seen is dropped. Only cables and conductors are kept. */
export function parseContractExecution(open: Row[], balMc: Row[] = []): ContractExecutionLine[] {
  const out = new Map<string, ContractExecutionLine>();
  const add = (rows: Row[], source: ContractExecutionLine["source"]) => {
    for (const r of rows) {
      const l = executionLine(r, source);
      if (!l || out.has(`${l.contractNo}|${l.slno}`)) continue;
      // The ERP views are Laser's; keep a line unless its category says it is not a cable or conductor.
      if (l.category && !/CABLE|CONDUCTOR/i.test(l.category)) continue;
      out.set(`${l.contractNo}|${l.slno}`, l);
    }
  };
  add(open, "open_contract");
  add(balMc, "bal_mc_ag_contract");
  return [...out.values()];
}

/** The same line in the shared ContractLine shape (for the store and for the cross-check against CONT DUMP). */
export function toContractLine(l: ContractExecutionLine): ContractLine {
  return {
    contractNo: l.contractNo,
    slno: l.slno,
    contractDate: l.contractDate,
    customerCode: l.accCode,
    itemCode: l.itemCode,
    itemName: l.itemName,
    partyOrderNo: l.partyOrderNo,
    partyOrderDate: l.partyOrderDate,
    quotationNo: l.quotationNo,
    quotationSlno: l.quotationSlno,
    tenderVrno: l.tenderVrno,
    um: l.um,
    rate: l.rate,
    contractQty: l.qtyNet,
    cancelledQty: l.qtyCancelled,
    invoiceQty: l.qtyBilled,
    mfgClearanceQty: l.qtyMc,
    balance: l.qtyMcBalance,
    value: l.value,
  };
}

/** A document still waiting for the next stage, tied back to its contract line where the ERP view gives it. */
export type PendingDoc = {
  stage: "inspection" | "di" | "invoice"; // what it waits for
  docNo: string; // offer O…, inspection S1..D.., DI D…
  docSlno: number | null;
  docDate: string | null;
  mcNo: string | null;
  contractNo: string | null;
  contractSlno: number | null;
  itemCode: string | null;
  qty: number | null; // offered / inspected / DI qty
  qtyPending: number | null;
  proposedDate: string | null; // offers: proposed inspection date
};

export function parsePendingDocs(offers: Row[], inspections: Row[], dis: Row[]): PendingDoc[] {
  const out: PendingDoc[] = [];
  for (const r of offers) {
    const no = docNo(r.OFFER_VRNO);
    if (no) out.push({ stage: "inspection", docNo: no, docSlno: int(r.SLNO), docDate: isoDay(r.OFFER_DATE), mcNo: docNo(r.MC_VRNO), contractNo: docNo(r.CONTRACT_VRNO), contractSlno: int(r.CONTRACT_SLNO), itemCode: text(r.ITEM_CODE), qty: num(r.NET_OFFER_QTY), qtyPending: num(r.BAL_INSP_QTY), proposedDate: isoDay(r.INSP_PROPOSE_DATE) });
  }
  for (const r of inspections) {
    const no = docNo(r.INSPECTION_VRNO);
    // No contract no. in this view: the store links it through the offer (ORDER_VRNO) or the MC.
    if (no) out.push({ stage: "di", docNo: no, docSlno: int(r.INSPECTION_SLNO), docDate: isoDay(r.INSPECTION_DATE), mcNo: docNo(r.MC_VRNO), contractNo: null, contractSlno: null, itemCode: text(r.ITEM_CODE), qty: num(r.INSPECTION_QTY), qtyPending: num(r.BAL_DI_QTY), proposedDate: null });
  }
  for (const r of dis) {
    const no = docNo(r.DI_NO);
    if (no) out.push({ stage: "invoice", docNo: no, docSlno: int(r.MC_SLNO), docDate: isoDay(r.DI_DATE), mcNo: docNo(r.MC_NO), contractNo: docNo(r.CONTRACT_NO), contractSlno: int(r.CONTRACT_SLNO), itemCode: text(r.ITEM_CODE), qty: num(r.DI_QTY), qtyPending: num(r.BAL_TO_SALE), proposedDate: null });
  }
  return out;
}

/** Field-by-field differences between two sources for the same contract line (baseline rule 5: two sources, one truth). */
export type SourceDiff = { contractNo: string; slno: number; field: string; a: string | number | null; b: string | number | null };

const CHECKED: (keyof ContractLine)[] = ["itemCode", "quotationNo", "tenderVrno", "partyOrderNo", "contractQty", "cancelledQty", "invoiceQty", "rate"];

/** Compares lines present in both lists (a = e.g. CONT DUMP, b = OPEN_CONTRACT). Numbers within 0.001 are equal. */
export function diffContractLines(a: ContractLine[], b: ContractLine[], fields = CHECKED): SourceDiff[] {
  const byKey = new Map(b.map((l) => [`${l.contractNo}|${l.slno}`, l]));
  const out: SourceDiff[] = [];
  for (const x of a) {
    const y = byKey.get(`${x.contractNo}|${x.slno}`);
    if (!y) continue;
    for (const f of fields) {
      const va = x[f] as string | number | null;
      const vb = y[f] as string | number | null;
      // Text: case and spaces ignored, and leading zeros of an all-digit PO no. (the sheet stores 0626… as a number).
      const norm = (v: string | number | null) => {
        const s = (v ?? "").toString().replace(/\s+/g, "").toUpperCase();
        return /^\d+$/.test(s) ? s.replace(/^0+/, "") : s;
      };
      const same = typeof va === "number" || typeof vb === "number" ? Math.abs((Number(va) || 0) - (Number(vb) || 0)) < 0.001 : norm(va) === norm(vb);
      if (!same) out.push({ contractNo: x.contractNo, slno: x.slno, field: f, a: va, b: vb });
    }
  }
  return out;
}

/** Live open contract lines with progress (LAN only). */
export async function readContractExecution(read: (table: string) => Promise<Row[]> = readTable) {
  const [open, bal] = await Promise.all([read(SFG_TABLES.openContract), read(SFG_TABLES.balMcAgContract)]);
  return parseContractExecution(open, bal);
}

/** Offers / inspections / DIs still waiting for their next stage (LAN only). */
export async function readPendingDocs(read: (table: string) => Promise<Row[]> = readTable) {
  const [o, i, d] = await Promise.all([read(SFG_TABLES.offerPending), read(SFG_TABLES.diPending), read(SFG_TABLES.invoicePending)]);
  return parsePendingDocs(o, i, d);
}
