// Transporter delivery log -> deliveries (user, 16-Dec-26; docs/delivery-log-merge-plan.md). Pure: one source row as the
// old app stored it (all text) -> our row, with the document nos it points to. Used by scripts/import-delivery-log.ts.

export type SourceDelivery = Record<string, string | null>;

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const pad = (n: number) => String(n).padStart(2, "0");

/** "11-Jan-22", "18-05-2026", "18/05/2026", "2026-05-18" -> "2026-05-18"; anything else -> null. */
export function day(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return s;
  m = /^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[2].toUpperCase())) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(MONTHS.indexOf(m[2].toUpperCase()) + 1)}-${pad(+m[1])}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  return null;
}

/** Document nos in one cell ("LP22Y-00082 LP22Y-00084", "FO22N-00068/FO22N-00069"), upper case; "0" and "-" are none. */
export const nos = (v: string | null | undefined) => (v ?? "").toUpperCase().split(/[\s,/@]+/).filter((x) => x && x !== "0" && x !== "-");

/** "20 DRUMS", "08 DRUM", "4" -> the count; a date-looking or empty cell -> null. */
export const drums = (v: string | null | undefined) => {
  const m = /^\s*(\d+)\s*(DRUMS?\b.*)?$/i.exec(v ?? "");
  return m ? +m[1] : null;
};

const text = (v: string | null | undefined) => {
  const s = (v ?? "").trim();
  return s && s !== "-" ? s : null;
};
/** One name per transporter: trimmed, single spaces, upper case. */
export const transporterName = (v: string | null | undefined) => text(v)?.replace(/\s+/g, " ").toUpperCase() ?? null;

export function toDelivery(r: SourceDelivery) {
  const inv = nos(r.invoiceNo), di = nos(r.diNo), fo = nos(r.freightOrder);
  const odd = (raw: string | null | undefined, label: string) => text(raw) && !day(raw) && `${label}: ${text(raw)}`;
  const extra = [inv.length > 1 && `Invoices: ${inv.join(" ")}`, fo.length > 1 && `FOs: ${fo.join(" ")}`, text(r.drumQty) && drums(r.drumQty) === null && `Qty: ${text(r.drumQty)}`, odd(r.deliveryDate, "Delivery date"), odd(r.vehicleReachedDate, "Vehicle reached")].filter(Boolean).join("; ");
  return {
    invoiceNos: inv, diNos: di, foNos: fo,
    transporter: transporterName(r.transporterName),
    row: {
      invoiceNo: inv[0] ?? null, diNo: di[0] ?? null, foNo: fo[0] ?? null,
      invoiceDate: day(r.date), buyerName: text(r.buyerName), itemName: text(r.itemName), drums: drums(r.drumQty),
      truckNo: text(r.truckNumber), driverPhone: text(r.driverContactNo), lrNo: text(r.lrNo), toPlace: text(r.toPlaceName),
      address: text(r.address), status: (r.deliveryStatus ?? "").toUpperCase() === "DELIVERED" ? "delivered" : "pending",
      vehicleReachedOn: day(r.vehicleReachedDate), deliveredOn: day(r.deliveryDate),
      remarks: [text(r.remarks), extra].filter(Boolean).join(" | ") || null, deliveryRemarks: text(r.deliveryRemarks),
      storeRemarks: text(r.storeRemarks), storeOther: text(r.storeOtherDetails),
    },
  };
}
