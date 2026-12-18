// One docket for the enquiry detail page, ported from laser-tender: its home-page row (lib/enquiryRead.ts:21-48 TENDERS_SQL,
// one docket) and readEnquiryDetail (lib/enquiryRead.ts:72-98): every non-empty Smartsheet column of the enquiry and of
// each of its items. Labels from laser-tender db/columns.json (copied to ./enquiry-columns.json: db column, sheet title).
import type { PrismaClient } from "../generated/prisma/client.ts";
import columns from "./enquiry-columns.json" with { type: "json" };

type Db = Pick<PrismaClient, "$queryRaw">;

/** The docket in laser-tender's SmartsheetTender shape (types/smartsheetTender.ts), as its detail sheet reads it. */
export type TenderRow = {
  docketNumber: string;
  enquiryDate: string | null;
  partyName: string | null;
  utility: string | null;
  quotationNumber: string | null;
  quotationDate: string | null;
  accountHolder: string | null;
  tenderPurchase: string | null;
  emailId: string | null;
  emailSubjectLine: string | null;
  contactNo: string | null;
  allocatedTo: string | null;
  status: string | null;
  reverseAuctionApplicable: string | null;
  cvaValue: string | null;
  attachmentUrl: string | null;
  proposedErpItemName: string | null;
  proposedQty: string | null;
  priceBasis: string | null;
  aluminiumPrice: number | null;
  aluminiumAlloyPrice: number | null;
  copperTapePrice: number | null;
  extrudedSemiconductivePrice: number | null;
  htXlpePrice: number | null;
  pvcTypeSt2Price: number | null;
  galvanisedSteelFlatStripPrice: number | null;
  fillerPrice: number | null;
  contractNo: string | null;
  LostStillScope: string | null;
  /** A SmartsheetTender row exists: the inline edits need one ("Record not found" otherwise, as in laser-tender). */
  hasTenderRow: boolean;
};

export type LabelValue = { label: string; value: string };
export type EnquiryDetail = { enquiry: LabelValue[]; items: LabelValue[][] };

/** One docket's row; null when the enquiry does not exist (or is deleted). */
export async function readTenderRow(db: Db, docket: string): Promise<TenderRow | null> {
  const rows = await db.$queryRaw<TenderRow[]>`
    SELECT btrim(e.docket_no) AS "docketNumber", to_char(e.enquiry_date, 'YYYY-MM-DD') AS "enquiryDate",
           NULLIF(btrim(e.party_name), '') AS "partyName", NULLIF(btrim(e.utility), '') AS "utility",
           NULLIF(btrim(e.quotation_no), '') AS "quotationNumber", to_char(e.quotation_date, 'YYYY-MM-DD') AS "quotationDate",
           NULLIF(btrim(e.account_holder), '') AS "accountHolder", NULLIF(btrim(e.enquiry_category), '') AS "tenderPurchase",
           COALESCE(NULLIF(btrim(t."emailId"), ''), NULLIF(btrim(e.enquiry_from_email), '')) AS "emailId",
           COALESCE(NULLIF(btrim(t."emailSubjectLine"), ''), NULLIF(btrim(e.email_subject), '')) AS "emailSubjectLine",
           COALESCE(NULLIF(btrim(t."contactNo"), ''), NULLIF(btrim(e.enquiry_contact_no), '')) AS "contactNo",
           t."allocatedTo", t.status, t."reverseAuctionApplicable", t."cvaValue", t."attachmentUrl", t."proposedErpItemName", t."proposedQty",
           t."priceBasis", t."aluminiumPrice", t."aluminiumAlloyPrice", t."copperTapePrice", t."extrudedSemiconductivePrice", t."htXlpePrice",
           t."pvcTypeSt2Price", t."galvanisedSteelFlatStripPrice", t."fillerPrice", t."contractNo", t."LostStillScope", (t.id IS NOT NULL) AS "hasTenderRow"
      FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no)
     WHERE e.deleted_at IS NULL AND btrim(e.docket_no) = ${docket.trim()}
     LIMIT 1`;
  return rows[0] ?? null;
}

type Kind = keyof typeof columns;
// enquiryRead.ts:75-82: row arrives as jsonb, so dates are already 'YYYY-MM-DD'. Unticked checkboxes count as empty.
export function labelled(kind: Kind, row: Record<string, unknown>): LabelValue[] {
  return (columns[kind] as string[][]).flatMap(([col, label]) => {
    const v = row[col];
    if (v === null || v === undefined || v === false || String(v).trim() === "") return [];
    return [{ label, value: v === true ? "Yes" : String(v) }];
  });
}

// enquiryRead.ts:84-98
export async function readEnquiryDetail(db: Db, docketNumber: string): Promise<EnquiryDetail> {
  const docket = docketNumber.trim();
  const [e, i] = await Promise.all([
    db.$queryRaw<{ j: Record<string, unknown> }[]>`SELECT to_jsonb(e) AS j FROM enquiry e WHERE btrim(e.docket_no) = ${docket} AND e.deleted_at IS NULL`,
    db.$queryRaw<{ j: Record<string, unknown> }[]>`SELECT to_jsonb(i) AS j FROM enquiry_item i WHERE btrim(i.docket_no) = ${docket} AND i.deleted_at IS NULL ORDER BY i.id`,
  ]);
  return { enquiry: e[0] ? labelled("sales_enquiry", e[0].j) : [], items: i.map((r) => labelled("item_list", r.j)) };
}

/** laser-tender actions/tenders.ts:58-62 getAssigneeNames: the Allocated To dropdown's choices (table tender_assignee). */
export async function allocatedToOptions(db: Db): Promise<string[]> {
  return (await db.$queryRaw<{ name: string }[]>`SELECT name FROM tender_assignee ORDER BY name`).map((r) => r.name);
}

/** TenderDetailSheet.tsx:117-126: the raw-material rates that are set and not 0. */
export function activeRates(t: TenderRow) {
  return [
    { label: "Al", price: t.aluminiumPrice },
    { label: "Al Alloy", price: t.aluminiumAlloyPrice },
    { label: "Cu", price: t.copperTapePrice },
    { label: "Semicon", price: t.extrudedSemiconductivePrice },
    { label: "XLPE", price: t.htXlpePrice },
    { label: "ST-2", price: t.pvcTypeSt2Price },
    { label: "Steel", price: t.galvanisedSteelFlatStripPrice },
    { label: "Filler", price: t.fillerPrice },
  ].filter((m) => m.price !== null && m.price !== undefined && m.price !== 0);
}
