// One-time move of the transporter delivery log (DeliveryDB "Delivery", D:\transporter_delivery_logs_dashboard) into
// deliveries (user, 16-Dec-26; docs/delivery-log-merge-plan.md). Run on the office network:
//   DELIVERY_DB_URL=postgresql://... node --env-file=.env scripts/import-delivery-log.ts [--dry]
// Every row comes in. Each DI / invoice / FO no gets its row (seen_only) so the FK holds; invoices and FOs our sale bill
// lines hold are then marked known (seen_only = false, contract and date filled). Refuses when deliveries is not empty.
import pg from "pg";
import { db } from "../lib/db.ts";
import { toDelivery, type SourceDelivery } from "../lib/logistics/delivery-import.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const url = process.env.DELIVERY_DB_URL;
if (!url) throw new Error("Set DELIVERY_DB_URL (the old app's DeliveryDB)");
const dry = process.argv.includes("--dry");

const src = new pg.Client({ connectionString: url });
await src.connect();
const rows = (await src.query<SourceDelivery>(`SELECT * FROM "Delivery" ORDER BY "createdAt", id`)).rows;
await src.end();

const mapped = rows.map(toDelivery);
const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
const invoices = uniq(mapped.flatMap((m) => m.invoiceNos)), dis = uniq(mapped.flatMap((m) => m.diNos)), fos = uniq(mapped.flatMap((m) => m.foNos));
const transporters = uniq(mapped.map((m) => m.transporter));
const unread = (k: "invoiceDate" | "deliveredOn", raw: string) => rows.filter((r, i) => (r[raw] ?? "").trim() && !mapped[i].row[k]).length;
console.log({ rows: rows.length, invoices: invoices.length, dis: dis.length, fos: fos.length, transporters: transporters.length,
  unreadInvoiceDate: unread("invoiceDate", "date"), unreadDeliveredOn: unread("deliveredOn", "deliveryDate") });
if (dry) process.exit(0);

if ((await db.delivery.count()) > 0) throw new Error("deliveries is not empty: the import runs once");
const date = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

await db.$transaction(async (tx) => {
  await tx.dispatchInstruction.createMany({ data: dis.map((diNo) => ({ diNo })), skipDuplicates: true });
  await tx.invoice.createMany({ data: invoices.map((invoiceNo) => ({ invoiceNo })), skipDuplicates: true });
  await tx.freightOrder.createMany({ data: fos.map((foNo) => ({ foNo })), skipDuplicates: true });
  await tx.transporter.createMany({ data: transporters.map((name) => ({ name })), skipDuplicates: true });
  const ids = new Map((await tx.transporter.findMany()).map((t) => [t.name, t.id]));
  const data = mapped.map(({ row, transporter }) => ({
    ...row, invoiceDate: date(row.invoiceDate), vehicleReachedOn: date(row.vehicleReachedOn), deliveredOn: date(row.deliveredOn),
    transporterId: transporter ? ids.get(transporter) ?? null : null, syncedAt: new Date(),
  }));
  for (let i = 0; i < data.length; i += 2000) await tx.delivery.createMany({ data: data.slice(i, i + 2000) });
  // What our sale bill lines already hold is known, not seen only.
  const inv = await tx.$executeRaw`UPDATE invoices i SET seen_only = false, contract_no = s.contract_no, invoice_date = s.bill_date
    FROM (SELECT DISTINCT ON (upper(bill_no)) upper(bill_no) AS no, contract_no, bill_date FROM sale_bill_lines ORDER BY upper(bill_no), id) s
    WHERE i.invoice_no = s.no`;
  const fo = await tx.$executeRaw`UPDATE freight_orders f SET seen_only = false
    WHERE EXISTS (SELECT 1 FROM sale_bill_lines s WHERE upper(s.fo_no) = f.fo_no)`;
  console.log({ deliveries: data.length, invoicesInErp: inv, fosInErp: fo });
}, { timeout: 300_000, maxWait: 30_000 });
process.exit(0);
