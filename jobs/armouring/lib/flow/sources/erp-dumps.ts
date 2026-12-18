// Stage 0 / 2 / 3 from the ERP dumps in the Google Sheet "TENDER DUMP (Copy - auto sync)" (read-only, service account).
// Tabs: TENDER DUMP (one row per ERP tender TM..Y-xxxxx), QTN DUMP (one row per quotation line), CONT DUMP (one row per
// sales contract line, all years, closed lines included). Columns are read by header name. Dates arrive as text
// ("21-dec-2018") or serial days; both are turned into yyyy-mm-dd.
import type { ContractLine, QuotationLine, TenderRow } from "../types.ts";
import { docNo, int, isoDay, num, readSheetTab, requireColumns, text } from "./util.ts";

export const ERP_DUMP_SHEET = {
  id: "1N0JX5fOqta71lKGA99iOz9OZ66MtQOn7dlGxhqtzR4w",
  name: "TENDER DUMP (Copy - auto sync)",
  tabs: { tenders: "TENDER DUMP", quotations: "QTN DUMP", contracts: "CONT DUMP" },
} as const;

/** TENDER DUMP → TenderRow, with the Tender Executive Dashboard fields left null (merged later where found). */
export function parseTenderDump(values: unknown[][]): TenderRow[] {
  const t = requireColumns(values, ERP_DUMP_SHEET.tabs.tenders, ["VRNO", "VRDATE", "TENDER REFNO"]);
  const out = new Map<string, TenderRow>();
  for (const r of t.rows) {
    const tenderVrno = docNo(t.get(r, "VRNO"));
    if (!tenderVrno) continue;
    out.set(tenderVrno, {
      tenderVrno,
      tenderRefNo: text(t.get(r, "TENDER REFNO")),
      vrDate: isoDay(t.get(r, "VRDATE")),
      utility: text(t.get(r, "UTILITY NAME")),
      customer: text(t.get(r, "CUSTOMER NAME")),
      description: text(t.get(r, "TENDER DESC")),
      tenderType: text(t.get(r, "TENDER TYPE NAME")),
      dueDate: isoDay(t.get(r, "DUE DATE")),
      bidSubmitted: isoDay(t.get(r, "BID SUBMITTED DATE")),
      minQtnLakh: num(t.get(r, "MIN QTN AMT (LAKHS)")),
      maxQtnLakh: num(t.get(r, "MAX QTN AMT (LAKHS)")),
      aiRelevance: null,
      approvals: null,
      assignedTo: null,
      participation: null,
      participationReason: null,
      result: null,
      emd: null,
      won: null,
    });
  }
  return [...out.values()];
}

/** QTN DUMP → QuotationLine (one per quotation no. + SLNO; a repeated line keeps the last row). */
export function parseQuotationDump(values: unknown[][]): QuotationLine[] {
  const t = requireColumns(values, ERP_DUMP_SHEET.tabs.quotations, ["QUOTATION_NO", "SLNO", "TENDER_VRNO", "ENQUIRY_NO", "CONTRACT_NO"]);
  const out = new Map<string, QuotationLine>();
  for (const r of t.rows) {
    const quotationNo = docNo(t.get(r, "QUOTATION_NO"));
    const slno = int(t.get(r, "SLNO"));
    if (!quotationNo || slno === null) continue;
    out.set(`${quotationNo}|${slno}`, {
      quotationNo,
      slno,
      quotationDate: isoDay(t.get(r, "QUOTATION_DATE")),
      tenderVrno: docNo(t.get(r, "TENDER_VRNO")),
      enquiryNo: docNo(t.get(r, "ENQUIRY_NO")),
      enquirySlno: int(t.get(r, "ENQUIRY_SLNO")),
      accCode: text(t.get(r, "ACC_CODE")),
      client: text(t.get(r, "CLIENT")),
      projectName: text(t.get(r, "PROJECT_NAME")),
      itemCode: text(t.get(r, "ITEM_CODE")),
      itemName: text(t.get(r, "ITEM_NAME")),
      um: text(t.get(r, "UM")),
      qty: num(t.get(r, "QUOTATION_QTY")),
      value: num(t.get(r, "QUOTATION_VALUE")),
      rate: num(t.get(r, "RATE")),
      staffCode: text(t.get(r, "OUR_STAFF_MASTER_CODE")),
      closed: text(t.get(r, "CLOSED_FLAG")),
      contractNo: docNo(t.get(r, "CONTRACT_NO")),
      contractQty: num(t.get(r, "CONTRACT_QTY")),
    });
  }
  return [...out.values()];
}

/** CONT DUMP → ContractLine (one per contract no. + SLNO). */
export function parseContractDump(values: unknown[][]): ContractLine[] {
  const t = requireColumns(values, ERP_DUMP_SHEET.tabs.contracts, ["CONTRACT_NO", "SLNO", "QUOTATION_NO", "TENDER_VRNO", "CONTRACT_QTY"]);
  const out = new Map<string, ContractLine>();
  for (const r of t.rows) {
    const contractNo = docNo(t.get(r, "CONTRACT_NO"));
    const slno = int(t.get(r, "SLNO"));
    if (!contractNo || slno === null) continue;
    out.set(`${contractNo}|${slno}`, {
      contractNo,
      slno,
      contractDate: isoDay(t.get(r, "CONTRACT_DATE")),
      customerCode: text(t.get(r, "CUSTOMER_CODE")),
      itemCode: text(t.get(r, "ITEM_CODE")),
      itemName: text(t.get(r, "ITEM_NAME")),
      partyOrderNo: text(t.get(r, "PARTY_ORDER_NO")),
      partyOrderDate: isoDay(t.get(r, "PARTY_ORDER_DATE")),
      quotationNo: docNo(t.get(r, "QUOTATION_NO")),
      quotationSlno: int(t.get(r, "QUOTATION_SLNO")),
      tenderVrno: docNo(t.get(r, "TENDER_VRNO")),
      um: text(t.get(r, "UM")),
      rate: num(t.get(r, "RATE")),
      contractQty: num(t.get(r, "CONTRACT_QTY")),
      cancelledQty: num(t.get(r, "CANCELLED_QTY")),
      invoiceQty: num(t.get(r, "INVOICE_QTY")),
      mfgClearanceQty: num(t.get(r, "MFG_CLRN_QTY")),
      balance: num(t.get(r, "BALANCE")),
      value: num(t.get(r, "CONT_VALUE")),
    });
  }
  return [...out.values()];
}

/** Columns read per tab (TENDER DUMP has 14, QTN DUMP 20, CONT DUMP 31); a few spare in case columns are added. */
export const readErpTenders = async () => parseTenderDump(await readSheetTab(ERP_DUMP_SHEET.id, ERP_DUMP_SHEET.tabs.tenders, 20));
export const readErpQuotationLines = async () => parseQuotationDump(await readSheetTab(ERP_DUMP_SHEET.id, ERP_DUMP_SHEET.tabs.quotations, 26));
export const readErpContractLines = async () => parseContractDump(await readSheetTab(ERP_DUMP_SHEET.id, ERP_DUMP_SHEET.tabs.contracts, 36));
