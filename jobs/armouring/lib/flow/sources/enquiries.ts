// Stage 1 source: the enquiries merged from laser-tender (LASERPOWER ENQUIRY) into this app's own database, 11-Dec-26
// (tables `enquiry` + "SmartsheetTender", copied by scripts/tender-copy.ts; docs/order-chain-merge-base.md). Read-only.
// The fields as laser-tender's home page shows them (its lib/enquiryRead.ts): the app-edited SmartsheetTender value wins
// over the synced enquiry row. Item and qty come from the enquiry's own item lines (enquiry_item), status falls back to Smartsheet's.
import type { EnquiryRow } from "../types.ts";
import { num, text } from "./util.ts";

/** One enquiry joined with its SmartsheetTender row, as the query below returns it. */
export type TenderEnquiry = {
  docket: string;
  enquiryDate: string | null;
  party: string | null;
  utility: string | null;
  quotationNo: string | null;
  quotationDate: string | null;
  contractNo: string | null;
  lostStillScope: string | null;
  accountHolder: string | null;
  allocatedTo: string | null;
  status: string | null;
  emailId: string | null;
  emailSubject: string | null;
  contactNo: string | null;
  reverseAuction: string | null;
  cvaValue: string | null;
  category: string | null;
  item: string | null;
  qty: string | null;
  priceBasis: string | null;
  alRate: string | null;
  cuRate: string | null;
  tenderRefNo: string | null;
  attachment: string | null;
  alAlloyRate: string | null;
  semiconRate: string | null;
  xlpeRate: string | null;
  st2Rate: string | null;
  steelRate: string | null;
  fillerRate: string | null;
};

/** laser-tender writes "Bugetary" in its category list. */
const TYPES: Record<string, EnquiryRow["type"]> = { tender: "Tender", "laser tender": "Laser Tender", purchase: "Purchase", bugetary: "Budgetary", budgetary: "Budgetary" };
/** "Lost" / "Still Scope" (SmartsheetTender), or the enquiry's LOST / STILL_SCOPE. */
const lostOrScope = (v: string | null) => (v ? ({ LOST: "Lost", STILL_SCOPE: "Still Scope" }[v.toUpperCase().replace(/\s+/g, "_")] ?? v) : null);
const yesNo = (v: string | null) => (v === null ? null : /^(y|yes|true|1)$/i.test(v) ? true : /^(n|no|false|0)$/i.test(v) ? false : null);

export function toEnquiryRow(e: TenderEnquiry): EnquiryRow {
  return {
    docketNo: e.docket,
    enquiryDate: e.enquiryDate,
    party: text(e.party),
    utility: text(e.utility),
    quotationNo: text(e.quotationNo),
    contractNo: text(e.contractNo),
    // laser-tender app/page.tsx:100-111,157-163: a contract makes it "Awarded", whatever was set.
    lostOrScope: text(e.contractNo) ? "Awarded" : lostOrScope(text(e.lostStillScope)),
    quotationDate: e.quotationDate,
    accountHolder: text(e.accountHolder),
    allocatedTo: text(e.allocatedTo),
    status: text(e.status),
    emailId: text(e.emailId),
    emailSubject: text(e.emailSubject),
    contactNo: text(e.contactNo),
    reverseAuction: yesNo(text(e.reverseAuction)),
    cvaValue: num(e.cvaValue),
    cvaText: text(e.cvaValue), // as typed, often one line per item (laser-tender shows it as text)
    type: TYPES[text(e.category)?.toLowerCase() ?? ""] ?? null,
    item: text(e.item),
    tenderQty: num(e.qty),
    priceBasis: text(e.priceBasis),
    alRate: num(e.alRate),
    cuRate: num(e.cuRate),
    tenderRefNo: text(e.tenderRefNo),
    attachment: text(e.attachment),
    alAlloyRate: num(e.alAlloyRate),
    semiconRate: num(e.semiconRate),
    xlpeRate: num(e.xlpeRate),
    st2Rate: num(e.st2Rate),
    steelRate: num(e.steelRate),
    fillerRate: num(e.fillerRate),
    source: "terminal",
    needsHuman: false,
    needsHumanWhy: null,
  };
}

const t = (col: string) => `nullif(btrim(t."${col}"), '')`;
const e = (col: string) => `nullif(btrim(e.${col}::text), '')`;
const SQL = `
  SELECT btrim(e.docket_no) AS docket, to_char(e.enquiry_date, 'YYYY-MM-DD') AS "enquiryDate", ${e("party_name")} AS party, ${e("utility")} AS utility,
         ${e("quotation_no")} AS "quotationNo", to_char(e.quotation_date, 'YYYY-MM-DD') AS "quotationDate",
         coalesce(${t("contractNo")}, ${e("contract_no")}) AS "contractNo", coalesce(${t("LostStillScope")}, ${e("lost_still_scope")}) AS "lostStillScope",
         ${e("account_holder")} AS "accountHolder", coalesce(${t("allocatedTo")}, ${e("allocated_to")}) AS "allocatedTo", coalesce(${t("status")}, ${e("enquiry_status")}) AS status,
         coalesce(${t("emailId")}, ${e("enquiry_from_email")}) AS "emailId", coalesce(${t("emailSubjectLine")}, ${e("email_subject")}) AS "emailSubject",
         coalesce(${t("contactNo")}, ${e("enquiry_contact_no")}) AS "contactNo", coalesce(${t("reverseAuctionApplicable")}, ${e("reverse_auction")}) AS "reverseAuction",
         coalesce(${t("cvaValue")}, ${e("cva_value")}) AS "cvaValue", ${e("enquiry_category")} AS category, coalesce(i.item, ${t("proposedErpItemName")}) AS item,
         coalesce(i.qty, ${t("proposedQty")}) AS qty, coalesce(${t("priceBasis")}, ${e("price_basis")}) AS "priceBasis",
         coalesce(t."aluminiumPrice"::text, ${e("rm_rate_al")}) AS "alRate", coalesce(t."copperTapePrice"::text, ${e("rm_rate_cu")}) AS "cuRate",
         ${e("enquiry_tender_no")} AS "tenderRefNo", ${t("attachmentUrl")} AS attachment,
         t."aluminiumAlloyPrice"::text AS "alAlloyRate", t."extrudedSemiconductivePrice"::text AS "semiconRate", t."htXlpePrice"::text AS "xlpeRate",
         t."pvcTypeSt2Price"::text AS "st2Rate", t."galvanisedSteelFlatStripPrice"::text AS "steelRate", t."fillerPrice"::text AS "fillerRate"
  FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no)
  -- The enquiry's own item lines: one line per item; qty summed only when every line has the same unit.
  LEFT JOIN LATERAL (
    SELECT string_agg(coalesce(nullif(btrim(ei.propose_erp_item), ''), nullif(btrim(ei.party_item_name), ''), 'Item ' || ei.id), E'\n' ORDER BY ei.id) AS item,
           CASE WHEN count(DISTINCT coalesce(ei.unit, '')) = 1 THEN sum(ei.qty)::text END AS qty
    FROM enquiry_item ei WHERE ei.docket_no = e.docket_no AND ei.deleted_at IS NULL
  ) i ON true
  WHERE e.deleted_at IS NULL`;

/** Every live enquiry (flow-sync's Stage 1 slot). Kharagpur's database holds the company copy. */
export async function readEnquiries(): Promise<EnquiryRow[]> {
  const { db } = await import("../../db.ts");
  const rows = await db.$queryRawUnsafe<TenderEnquiry[]>(SQL); // constant SQL, no input
  if (!rows.length) throw new Error("the enquiry table is empty: run npm run tender:copy first");
  return rows.map(toEnquiryRow);
}
