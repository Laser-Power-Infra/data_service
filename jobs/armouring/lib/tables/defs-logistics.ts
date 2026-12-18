import { Prisma } from "../generated/prisma/client.ts";
import type { SqlTableDef } from "./defs.ts";

// 9 Dispatch instruction > Logistics > Rate chart (user, 16-Dec-26): the transporter delivery log (docs/delivery-log-merge-plan.md). One row per delivery;
// DI, invoice and FO come through their FK tables, so "ERP" says whether our side knows the invoice yet.
const sqlDef = (d: SqlTableDef) => d;

export const LOGISTICS_TABLES = {
  deliveries: sqlDef({
    name: "deliveries",
    title: "Deliveries",
    source: () => Prisma.sql`(
      SELECT d.id::text AS id, d.invoice_no AS "invoiceNo", to_char(d.invoice_date, 'YYYY-MM-DD') AS "invoiceDate",
             d.di_no AS "diNo", d.fo_no AS "foNo", coalesce(di.contract_no, i.contract_no) AS "contractNo", di.mc_no AS "mcNo",
             d.buyer_name AS buyer, d.item_name AS item, d.drums, tr.name AS transporter, d.truck_no AS "truckNo",
             d.driver_phone AS "driverPhone", d.lr_no AS "lrNo", d.to_place AS "toPlace", d.address,
             CASE d.status WHEN 'delivered' THEN 'Delivered' ELSE 'Pending' END AS status,
             to_char(d.vehicle_reached_on, 'YYYY-MM-DD') AS "reachedOn", to_char(d.delivered_on, 'YYYY-MM-DD') AS "deliveredOn",
             CASE WHEN d.invoice_no IS NULL THEN 'No invoice' WHEN i.seen_only THEN 'Not in ERP yet' ELSE 'Linked' END AS erp,
             d.remarks, d.delivery_remarks AS "deliveryRemarks", d.store_remarks AS "storeRemarks", d.store_other AS "storeOther",
             d.extra_charges AS "extraCharges", d.status_text AS "statusText", d.detain_days AS "detainDays", d.approved_by AS "approvedBy", d.rate, d.total_amount AS "totalAmount", d.rate_remarks AS "rateRemarks", d.remark2, d.bill_no AS "billNo", d.bill_date AS "billDate", d.bill_amount AS "billAmount", d.paid, d.paid_note AS "paidNote", d.transporter_bill_no AS "transporterBillNo", d.submitted_on AS "submittedOn", d.handover_to AS "handoverTo", d.handover_remarks AS "handoverRemarks", d.handover_for_booking AS "handoverForBooking", d.received_remarks AS "receivedRemarks", d.voucher_no AS "voucherNo", d.voucher_date AS "voucherDate", d.file_no AS "fileNo"
      FROM public.deliveries d
      LEFT JOIN public.invoices i ON i.invoice_no = d.invoice_no
      LEFT JOIN public.dispatch_instructions di ON di.di_no = d.di_no
      LEFT JOIN public.transporters tr ON tr.id = d.transporter_id) t`,
    columns: [
      // The transporter app's columns A–T in its order (user, 16-Dec-26), then what the links add (contract, ERP).
      { key: "diNo", label: "DI no", kind: "text", copy: true },
      { key: "invoiceNo", label: "Invoice no", kind: "text", editText: true, copy: true },
      { key: "invoiceDate", label: "Date", kind: "day", editText: true },
      { key: "buyer", label: "Buyer name", kind: "text", editText: true },
      { key: "transporter", label: "Transporter name", kind: "text", editText: true },
      { key: "truckNo", label: "Truck number", kind: "text", editText: true },
      { key: "driverPhone", label: "Driver contact no", kind: "text", editText: true, format: "phone" },
      { key: "lrNo", label: "LR no", kind: "text", editText: true },
      { key: "foNo", label: "Freight order", kind: "text", editText: true },
      { key: "toPlace", label: "To place name", kind: "text", editText: true },
      { key: "address", label: "Address", kind: "text", editText: "multiline" },
      { key: "item", label: "Item name", kind: "text", editText: true },
      { key: "drums", label: "Drum qty", kind: "number", editText: true, format: "int" },
      { key: "status", label: "Delivery status", kind: "text", edit: ["Pending", "Delivered"], tones: { Delivered: "good", Pending: "warning" } },
      { key: "remarks", label: "Remarks", kind: "text", editText: "multiline" },
      { key: "deliveryRemarks", label: "Delivery remarks", kind: "text", editText: "multiline" },
      { key: "reachedOn", label: "Vehicle reached date", kind: "day", editText: true },
      { key: "deliveredOn", label: "Delivery date", kind: "day", editText: true },
      { key: "storeRemarks", label: "Store remarks", kind: "text", editText: "multiline" },
      { key: "storeOther", label: "Store other details", kind: "text", editText: "multiline" },
      // The sheet's own columns after T, as written there (lib/logistics/delivery-sheet.ts).
      { key: "extraCharges", label: "Extra charges", kind: "text" },
      { key: "statusText", label: "Delivery status (sheet)", kind: "text" },
      { key: "detainDays", label: "Days detained", kind: "text" },
      { key: "approvedBy", label: "Approved by", kind: "text" },
      { key: "rate", label: "Rate per day / drum / vehicle", kind: "text" },
      { key: "totalAmount", label: "Total amount", kind: "text" },
      { key: "rateRemarks", label: "Rate remarks", kind: "text" },
      { key: "remark2", label: "Remark 2", kind: "text" },
      { key: "billNo", label: "Bill no", kind: "text" },
      { key: "billDate", label: "Bill date", kind: "text" },
      { key: "billAmount", label: "Bill amount", kind: "text" },
      { key: "paid", label: "Paid", kind: "text" },
      { key: "paidNote", label: "Payment note", kind: "text" },
      { key: "transporterBillNo", label: "Transporter bill no", kind: "text" },
      { key: "submittedOn", label: "Date of submit", kind: "text" },
      { key: "handoverTo", label: "Handover to", kind: "text" },
      { key: "handoverRemarks", label: "Handover remarks", kind: "text" },
      { key: "handoverForBooking", label: "Handover for bill booking", kind: "text" },
      { key: "receivedRemarks", label: "Received remarks", kind: "text" },
      { key: "voucherNo", label: "A/C voucher no", kind: "text" },
      { key: "voucherDate", label: "A/C voucher date", kind: "text" },
      { key: "fileNo", label: "File no", kind: "text" },
      { key: "contractNo", label: "Contract", kind: "text" },
      { key: "erp", label: "ERP", kind: "text", tones: { Linked: "good", "Not in ERP yet": "warning", "No invoice": "critical" } },
      { key: "mcNo", label: "MC", kind: "text", hidden: true },
      { key: "id", label: "Row", kind: "time", hidden: true },
    ],
    defaultOrder: Prisma.sql`"invoiceDate" DESC NULLS LAST`,
    defaultSort: { key: "invoiceDate", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 50,
    stats: [
      { label: "Deliveries", sql: Prisma.sql`count(*)`, filter: { key: "status", values: [] } },
      { label: "Pending", sql: Prisma.sql`count(*) FILTER (WHERE "status" = 'Pending')`, filter: { key: "status", values: ["Pending"] } },
      { label: "Delivered", sql: Prisma.sql`count(*) FILTER (WHERE "status" = 'Delivered')`, filter: { key: "status", values: ["Delivered"] } },
      { label: "Not in ERP yet", sql: Prisma.sql`count(*) FILTER (WHERE "erp" <> 'Linked')`, filter: { key: "erp", values: ["Not in ERP yet", "No invoice"] } },
    ],
  }),
};
