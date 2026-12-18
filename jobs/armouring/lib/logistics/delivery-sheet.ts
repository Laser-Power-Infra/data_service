// The transporter delivery Google Sheet (19oxRDn6…, gid 0) as it is (user, 16-Dec-26): all 39 columns, not the 20 the old app
// read. Pure: CSV text -> rows -> our fields. Columns are taken by position and the header row is checked, so a moved
// column stops the sync instead of filling the wrong field. Used by scripts/sync-delivery-sheet.ts.
import { toDelivery, type SourceDelivery } from "./delivery-import.ts";

export const SHEET_URL = "https://docs.google.com/spreadsheets/d/19oxRDn6uiERIB97Jjz75aR2cEjzdWCFMWsnQJpDX2qg/export?format=csv&gid=0";

/** RFC 4180: quoted cells may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Header (whitespace collapsed, upper case) of each position -> the field it fills. Base fields as the old app named them. */
export const COLUMNS: [string, string][] = [
  ["EXTRA CHARGES", "extraCharges"], ["DI NO", "diNo"], ["INVOICE NO", "invoiceNo"], ["DATE", "date"], ["BUYER NAME", "buyerName"],
  ["TRANSPORTER NAME", "transporterName"], ["TRUCK NUMBER", "truckNumber"], ["DRIVER CONTACT NO", "driverContactNo"], ["LR. NO", "lrNo"],
  ["FREIGHT ORDER", "freightOrder"], ["TO PLACE NAME", "toPlaceName"], ["ADDRESS", "address"], ["ITEM NAME", "itemName"], ["DRUM QTY", "drumQty"],
  ["DELIVERY STATUS", "statusText"], ["REMARKS", "remarks"], ["DELIVERY REMARKS", "deliveryRemarks"], ["VEHICLE REACHED DATE", "vehicleReachedDate"],
  ["DELIVERY DATE", "deliveryDate"], ["NO. OF DAYS DETAIN", "detainDays"], ["APPROVED BY", "approvedBy"], ["RATE PER DAY/ PER DRUM/PER VEHICLE", "rate"],
  ["TOTAL AMOUNT", "totalAmount"], ["REMARKS", "rateRemarks"], ["REMARK 2", "remark2"], ["BILL NO", "billNo"], ["BILL DTD", "billDate"],
  ["AMOUNT", "billAmount"], ["PAID", "paid"], ["", "paidNote"], ["TRANSPORTER BILL NUMBER", "transporterBillNo"], ["DATE OF SUBMIT", "submittedOn"],
  ["HANDOVER TO", "handoverTo"], ["REMARKS", "handoverRemarks"], ["HANDOVER FOR BILL BOOKING", "handoverForBooking"], ["RECEIVED REMARKS", "receivedRemarks"],
  ["A/C VOUCHER NO", "voucherNo"], ["A/C VRDATE", "voucherDate"], ["FILE NO", "fileNo"],
];
/** The columns the old app never read: kept as written (amounts like "4000 + 18 %", dates in several forms). */
export const EXTRA_FIELDS = ["extraCharges", "statusText", "detainDays", "approvedBy", "rate", "totalAmount", "rateRemarks", "remark2", "billNo", "billDate",
  "billAmount", "paid", "paidNote", "transporterBillNo", "submittedOn", "handoverTo", "handoverRemarks", "handoverForBooking", "receivedRemarks",
  "voucherNo", "voucherDate", "fileNo"] as const;

const norm = (h: string) => h.replace(/\s+/g, " ").trim().toUpperCase();

/** The data rows as field -> text, or why the sheet's layout is not the one expected. */
export function sheetRows(rows: string[][]): Record<string, string>[] | { error: string } {
  const at = rows.findIndex((r) => r.some((c) => norm(c) === "INVOICE NO"));
  if (at < 0) return { error: "No header row with INVOICE NO." };
  const head = rows[at].map(norm);
  const moved = COLUMNS.findIndex(([h], i) => head[i] !== h);
  if (moved >= 0) return { error: `Column ${moved + 1} is "${head[moved]}", expected "${COLUMNS[moved][0]}".` };
  return rows.slice(at + 1).filter((r) => (r[2] ?? "").trim()).map((r) => Object.fromEntries(COLUMNS.map(([, f], i) => [f, (r[i] ?? "").trim()])));
}

/** One sheet row -> our base fields (as the import makes them) and the extra columns (null when blank). */
export function fromSheet(r: Record<string, string>) {
  const d = toDelivery(r as SourceDelivery);
  const extra = Object.fromEntries(EXTRA_FIELDS.map((f) => [f, r[f] && r[f] !== "-" ? r[f] : null])) as Record<(typeof EXTRA_FIELDS)[number], string | null>;
  return { ...d, extra };
}

/** What finds a sheet row's delivery: invoice, LR, item, drums and date (the old app's key, truck left out: it blanked some). */
export const matchKey = (x: { invoiceNo: string | null; lrNo: string | null; itemName: string | null; drums: number | null; invoiceDate: string | null }) =>
  [x.invoiceNo, x.lrNo, x.itemName, x.drums, x.invoiceDate].map((v) => String(v ?? "").toUpperCase()).join("|");
