// The transporter delivery Google Sheet -> deliveries (user, 16-Dec-26): every one of its 39 columns, by position.
//   node --env-file=.env scripts/sync-delivery-sheet.ts [--dry]
// Updates the delivery each sheet row already has (matched on invoice, LR, item, drums, date): never inserts, so nothing is
// duplicated; an unmatched row is listed. Store remarks / store other are not in the sheet and are kept. A new DI / invoice /
// FO no gets its row (seen_only) so the FK holds. Transporters no delivery points to any more are removed.
import { db } from "../lib/db.ts";
import { fromSheet, matchKey, parseCsv, SHEET_URL, sheetRows } from "../lib/logistics/delivery-sheet.ts";

const dry = process.argv.includes("--dry");
const res = await fetch(SHEET_URL, { cache: "no-store" });
if (!res.ok) throw new Error(`Sheet: HTTP ${res.status}`);
const rows = sheetRows(parseCsv(await res.text()));
if ("error" in rows) throw new Error(`Sheet layout: ${rows.error}`);
const sheet = rows.map(fromSheet);

const have = await db.delivery.findMany({ select: { id: true, invoiceNo: true, lrNo: true, itemName: true, drums: true, invoiceDate: true } });
const queue = new Map<string, bigint[]>();
for (const d of have) {
  const k = matchKey({ ...d, invoiceDate: d.invoiceDate?.toISOString().slice(0, 10) ?? null });
  queue.set(k, [...(queue.get(k) ?? []), d.id]);
}
for (const q of queue.values()) q.sort((a, b) => (a < b ? -1 : 1));
const matched = sheet.map((s) => ({ s, id: queue.get(matchKey(s.row))?.shift() ?? null }));
const unmatched = matched.filter((m) => m.id === null);
console.log({ sheetRows: sheet.length, deliveries: have.length, matched: matched.length - unmatched.length, unmatched: unmatched.length,
  deliveriesNotInSheet: [...queue.values()].reduce((n, q) => n + q.length, 0) });
for (const u of unmatched.slice(0, 20)) console.log("  not matched:", matchKey(u.s.row));
if (dry) process.exit(0);

const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
await db.dispatchInstruction.createMany({ data: uniq(sheet.flatMap((s) => s.diNos)).map((diNo) => ({ diNo })), skipDuplicates: true });
await db.invoice.createMany({ data: uniq(sheet.flatMap((s) => s.invoiceNos)).map((invoiceNo) => ({ invoiceNo })), skipDuplicates: true });
await db.freightOrder.createMany({ data: uniq(sheet.flatMap((s) => s.foNos)).map((foNo) => ({ foNo })), skipDuplicates: true });
await db.transporter.createMany({ data: uniq(sheet.map((s) => s.transporter)).map((name) => ({ name })), skipDuplicates: true });
const tid = new Map((await db.transporter.findMany()).map((t) => [t.name, t.id]));

const date = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);
const now = new Date();
const updates = matched.filter((m) => m.id !== null).map(({ s, id }) => {
  const base: Partial<typeof s.row> = { ...s.row };
  delete base.storeRemarks; // not in the sheet: kept as entered here
  delete base.storeOther;
  return db.delivery.update({
    where: { id: id! },
    data: { ...base, ...s.extra, invoiceDate: date(s.row.invoiceDate), vehicleReachedOn: date(s.row.vehicleReachedOn), deliveredOn: date(s.row.deliveredOn),
      transporterId: s.transporter ? tid.get(s.transporter) ?? null : null, syncedAt: now },
  });
});
// Each update stands alone and is safe to repeat: 20 at a time (a transaction of many runs past Prisma's 5 s limit on Neon).
for (let i = 0; i < updates.length; i += 20) {
  await Promise.all(updates.slice(i, i + 20));
  if (i % 2000 === 0) console.log(`  updated ${i} / ${updates.length}`);
}
const gone = await db.transporter.deleteMany({ where: { deliveries: { none: {} } } });
console.log(`\n${JSON.stringify({ updated: updates.length, transportersRemoved: gone.count, transporters: await db.transporter.count() })}`);
process.exit(0);
