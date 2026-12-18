// Editing a delivery on the Rate chart page (user, 16-Dec-26): the fields the transporter app let its users edit (all but
// DI no). Pure: a table column and the typed value -> the field to write, or why it is refused. Used by app/logistics/rate-chart/actions.ts.
import { day, drums, nos, transporterName } from "./delivery-import.ts";

/** Table column (lib/tables/defs-logistics.ts) -> what it writes. */
export const EDITABLE = {
  invoiceNo: "invoice", invoiceDate: "date", foNo: "fo", buyer: "text", item: "text", drums: "drums", transporter: "transporter",
  truckNo: "text", driverPhone: "text", lrNo: "text", toPlace: "text", address: "text", status: "status", reachedOn: "date",
  deliveredOn: "date", remarks: "text", deliveryRemarks: "text", storeRemarks: "text", storeOther: "text",
} as const;
export type EditableColumn = keyof typeof EDITABLE;

const FIELD: Record<EditableColumn, string> = {
  invoiceNo: "invoiceNo", invoiceDate: "invoiceDate", foNo: "foNo", buyer: "buyerName", item: "itemName", drums: "drums",
  transporter: "transporterId", truckNo: "truckNo", driverPhone: "driverPhone", lrNo: "lrNo", toPlace: "toPlace", address: "address",
  status: "status", reachedOn: "vehicleReachedOn", deliveredOn: "deliveredOn", remarks: "remarks", deliveryRemarks: "deliveryRemarks",
  storeRemarks: "storeRemarks", storeOther: "storeOther",
};

export type Edit = { field: string; kind: (typeof EDITABLE)[EditableColumn]; value: string | number | null };

/** The value as it is to be stored ("" clears it), or the reason it cannot be. */
export function parseEdit(column: string, raw: string): Edit | { error: string } {
  if (!(column in EDITABLE)) return { error: "This column cannot be changed." };
  const kind = EDITABLE[column as EditableColumn], field = FIELD[column as EditableColumn], v = raw.trim();
  if (kind === "status") return /^(pending|delivered)$/i.test(v) ? { field, kind, value: v.toLowerCase() } : { error: "Status is Pending or Delivered." };
  if (!v) return { field, kind, value: null };
  if (kind === "date") return day(v) ? { field, kind, value: day(v) } : { error: "Give the date as dd-mm-yyyy." };
  if (kind === "drums") return drums(v) !== null ? { field, kind, value: drums(v) } : { error: "Give the number of drums." };
  if (kind === "invoice" || kind === "fo") {
    const n = nos(v);
    return n.length === 1 ? { field, kind, value: n[0] } : { error: "Give one number." };
  }
  if (kind === "transporter") return { field, kind, value: transporterName(v) };
  return { field, kind, value: v };
}
