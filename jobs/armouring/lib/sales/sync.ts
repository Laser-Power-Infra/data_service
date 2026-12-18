// Copies the sales chain of the ordered items from the SFG Data API (ERP tables, read-only) into this app's own tables.
// Each table is replaced whole in one transaction, so a failed read keeps the last good copy.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { readTable } from "../dhulagori/source.ts";

type Row = Record<string, string | null>;

export const SALES_TABLES = {
  contract: "oracle_open_contract",
  contractBalance: "oracle_bal_mc_ag_contract",
  mc: "oracle_open_mc",
  prodOrder: "oracle_prod_ord_ag_open_mc",
  offer: "oracle_balance_insp_ag_offer",
  request: "request_for_offer",
  inspection: "oracle_balance_di_ag_ic",
} as const;

const text = (v: string | null | undefined) => (v ?? "").trim() || null;
const num = (v: string | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const int = (v: string | null | undefined) => {
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
/** "2026-09-24 00:00:00" or "2026-09-24" → that day (UTC midnight); anything else → null. */
export const day = (v: string | null | undefined) => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v ?? "");
  return m ? new Date(`${m[1]}T00:00:00Z`) : null;
};
const stamp = (v: string | null | undefined) => {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(v ?? "");
  return m ? new Date(`${m[1]}T${m[2]}Z`) : null;
};
const key = (...parts: unknown[]) => parts.join("|");

/** Contract lines from both ERP views; a line in both keeps the open-contract row. Lines without a number are dropped. */
export function contractLines(open: Row[], balance: Row[], pulledAt: Date) {
  const out = new Map<string, ReturnType<typeof contractLine>>();
  for (const r of [...open, ...balance]) {
    const l = contractLine(r, pulledAt);
    if (l && !out.has(key(l.contractNo, l.slno))) out.set(key(l.contractNo, l.slno), l);
  }
  return [...out.values()].filter((l) => l !== null);
}

function contractLine(r: Row, pulledAt: Date) {
  const contractNo = text(r.VRNO);
  const slno = int(r.SLNO);
  const itemCode = text(r.ITEM_CODE);
  if (!contractNo || slno === null || !itemCode) return null;
  const enquiry = text(r.ENQUIRY_VRNO);
  return {
    contractNo,
    slno,
    contractDate: day(r.VRDATE),
    accCode: text(r.ACC_CODE),
    party: text(r.ACC_NAME),
    poNo: text(r.PARTYREFNO),
    poDate: day(r.PARTYREFDATE),
    // "0" is the ERP's blank.
    enquiryNo: enquiry && enquiry !== "0" ? enquiry : null,
    enquiryDate: day(r.ENQUIRY_VRDATE),
    quotationNo: text(r.QUOTATION_VRNO),
    quotationDate: day(r.QUOTATION_VRDATE),
    tenderNo: text(r.TENDER_VRNO),
    owner: text(r.EMP_NAME),
    itemCode,
    itemName: text(r.ITEM_NAME),
    um: text(r.UM),
    qtyOrdered: num(r.NET_QTYORDER),
    qtyOffered: num(r.INSPO_QTY),
    qtyInspected: num(r.INSPE_QTY),
    qtyDi: num(r.DIDM_QTY),
    qtyBilled: num(r.BILLED),
    rate: r.RATE == null ? null : num(r.RATE),
    rateType: text(r.RATE_TYPE),
    pvType: text(r.PV_CAL_TYPE),
    pvDays: int(r.PV_CAL_DAYS),
    pvBaseDate: text(r.BASE_DATE),
    pvCircular: text(r.CIRCULAR),
    pvRateBasis: text(r.RATE_BASIS_PV),
    deliveryTerms: text(r.DELIVERY_TERMS),
    planSchedule: text(r.ORDER_PLAN_SCH),
    validUpto: day(r.VALIDUPTO_DATE),
    ld: text(r.LD),
    pulledAt,
  };
}

export function mcLines(rows: Row[], pulledAt: Date) {
  const out = new Map<string, NonNullable<ReturnType<typeof one>>>();
  const one = (r: Row) => {
    const mcNo = text(r.VRNO);
    const slno = int(r.SLNO);
    const itemCode = text(r.ITEM_CODE);
    if (!mcNo || slno === null || !itemCode) return null;
    return {
      mcNo,
      slno,
      contractNo: text(r.CONTRACT_VRNO),
      itemCode,
      itemName: text(r.ITEM_NAME),
      qty: num(r.NET_MC),
      qtyOffered: num(r.INSPO_SO_QTY),
      qtyInspected: num(r.INSPE_SO_QTY),
      qtyDi: num(r.DIDM_SO_QTY),
      qtyBilled: num(r.BILLED),
      stock: num(r.MC_STOCK),
      pulledAt,
    };
  };
  for (const r of rows) {
    const l = one(r);
    if (l) out.set(key(l.mcNo, l.slno), l);
  }
  return [...out.values()];
}

/** One row per distinct production order → MC → contract → FG item link (the ERP view has one row per SFG line). */
export function prodOrders(rows: Row[], pulledAt: Date) {
  const out = new Map<string, { prodOrder: string; mcNo: string; contractNo: string; fgItemCode: string; pulledAt: Date }>();
  for (const r of rows) {
    const prodOrder = text(r.PORD_NO);
    const mcNo = text(r.MC_NO);
    const fgItemCode = text(r.FGITEMCODE);
    if (!prodOrder || !mcNo || !fgItemCode) continue;
    const l = { prodOrder, mcNo, contractNo: text(r.CONTRACT_VRNO) ?? "", fgItemCode, pulledAt };
    out.set(key(prodOrder, mcNo, l.contractNo, fgItemCode), l);
  }
  return [...out.values()];
}

export function offers(rows: Row[], pulledAt: Date) {
  const out = new Map<string, NonNullable<ReturnType<typeof one>>>();
  const one = (r: Row) => {
    const offerNo = text(r.OFFER_VRNO);
    const slno = int(r.SLNO);
    const itemCode = text(r.ITEM_CODE);
    if (!offerNo || slno === null || !itemCode) return null;
    return {
      offerNo,
      slno,
      offerDate: day(r.OFFER_DATE),
      proposeDate: day(r.INSP_PROPOSE_DATE),
      mcNo: text(r.MC_VRNO),
      contractNo: text(r.CONTRACT_VRNO),
      contractSlno: int(r.CONTRACT_SLNO),
      itemCode,
      qtyOffered: num(r.NET_OFFER_QTY),
      qtyInspected: num(r.NET_INSP_ENTRY),
      qtyBalance: num(r.BAL_INSP_QTY),
      pulledAt,
    };
  };
  for (const r of rows) {
    const o = one(r);
    if (o) out.set(key(o.offerNo, o.slno), o);
  }
  return [...out.values()];
}

export function requests(rows: Row[], pulledAt: Date) {
  const out = new Map<string, NonNullable<ReturnType<typeof one>>>();
  const one = (r: Row) => {
    const reqId = text(r.req_id);
    const mcNo = text(r.vrno);
    const mcSlno = int(r.slno);
    const itemCode = text(r.item_code);
    if (!reqId || !mcNo || mcSlno === null || !itemCode) return null;
    return { reqId, mcNo, mcSlno, itemCode, qty: num(r.request_qty), proposeDate: day(r.insp_propose_date), requestedBy: text(r.requested_by), requestedAt: stamp(r.requested_at), pulledAt };
  };
  for (const r of rows) {
    const q = one(r);
    if (q) out.set(q.reqId, q);
  }
  return [...out.values()];
}

export function inspections(rows: Row[], pulledAt: Date) {
  const out = new Map<string, NonNullable<ReturnType<typeof one>>>();
  const one = (r: Row) => {
    const inspectionNo = text(r.INSPECTION_VRNO);
    const slno = int(r.INSPECTION_SLNO);
    const itemCode = text(r.ITEM_CODE);
    if (!inspectionNo || slno === null || !itemCode) return null;
    return { inspectionNo, slno, inspectionDate: day(r.INSPECTION_DATE), offerNo: text(r.ORDER_VRNO), mcNo: text(r.MC_VRNO), itemCode, qty: num(r.INSPECTION_QTY), qtyDiPending: num(r.BAL_DI_QTY), pulledAt };
  };
  for (const r of rows) {
    const i = one(r);
    if (i) out.set(key(i.inspectionNo, i.slno), i);
  }
  return [...out.values()];
}

/** Reads every table first; writes only if all were read and the contract list is not empty. */
export async function syncSales(db: PrismaClient, read: (table: string) => Promise<Row[]> = readTable) {
  const run = await db.salesSyncRun.create({ data: {} });
  try {
    const t = SALES_TABLES;
    const [open, balance, mc, po, of, rq, ins] = await Promise.all([t.contract, t.contractBalance, t.mc, t.prodOrder, t.offer, t.request, t.inspection].map((name) => read(name)));
    const pulledAt = new Date();
    const data = {
      contracts: contractLines(open, balance, pulledAt),
      mcs: mcLines(mc, pulledAt),
      prodOrders: prodOrders(po, pulledAt),
      offers: offers(of, pulledAt),
      requests: requests(rq, pulledAt),
      inspections: inspections(ins, pulledAt),
    };
    if (!data.contracts.length) throw new Error("The ERP returned no open contract lines; kept the last copy");
    await db.$transaction(
      async (tx) => {
        await tx.salesContractLine.deleteMany();
        await tx.salesContractLine.createMany({ data: data.contracts });
        await tx.salesMcLine.deleteMany();
        await tx.salesMcLine.createMany({ data: data.mcs });
        await tx.salesProdOrder.deleteMany();
        await tx.salesProdOrder.createMany({ data: data.prodOrders });
        await tx.salesOffer.deleteMany();
        await tx.salesOffer.createMany({ data: data.offers });
        await tx.salesOfferRequest.deleteMany();
        await tx.salesOfferRequest.createMany({ data: data.requests });
        await tx.salesInspection.deleteMany();
        await tx.salesInspection.createMany({ data: data.inspections });
      },
      { timeout: 60_000 },
    );
    const rows = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
    await db.salesSyncRun.update({ where: { id: run.id }, data: { ok: true, rows, finishedAt: new Date() } });
    return { ok: true as const, rows };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.salesSyncRun.update({ where: { id: run.id }, data: { error, finishedAt: new Date() } });
    return { ok: false as const, error };
  }
}
