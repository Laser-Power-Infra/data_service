// npm run import:drum-purchase -- --req=<file> --samrat-a=<file> --samrat-b=<file>
// One-time import for the Drum purchase module (guide 1A, phase 1; Puja 12-Dec-26). The files are the sheets' values as
// read once through the Google connector ({ values: rows }); the sheets are never written. Imports:
//   - item master, drum BOM and vendor matrix from prisma/data/dp_drum_bom_import.json ("wooden  drum requirement" tab);
//   - ERP stock of drum material at both plants from the SFG Data API (LAN only; skipped when SFG_DATA_API_URL is not set);
//   - requisitions from "Drum Requisition for delivery" (numbers kept; doubtful rows imported with a note, existing numbers left alone);
//   - per contract + item from the Samrat–Vinay–Dhiraj sheet: A key, AO pack length, AQ drum type, AR drum code, AS drum
//     name, AU outer batten flag (blank = not decided). FINANCIAL CLEARANCE (BL) is not read.
import { readFileSync } from "node:fs";
import { dbFor } from "../lib/db.ts";
import { itemFields, syncDrumStock } from "../lib/drum-purchase/erp-stock.ts";
import { matchItem } from "../lib/drum-purchase/data.ts";
import { parseRequisitions } from "../lib/drum-purchase/import.ts";
import { DEFAULT_SETTINGS, DP_SETTINGS } from "../lib/drum-purchase/settings.ts";
import bom from "../prisma/data/dp_drum_bom_import.json" with { type: "json" };

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const values = (f: string | undefined) => (f ? ((JSON.parse(readFileSync(f, "utf8")) as { values: unknown[][] }).values ?? []) : null);
const db = dbFor("kgp"); // the drum purchase tables live in the main schema, with a plant column
const BY = "import";
const out: Record<string, unknown> = {};

// 1. Item master, drum BOM, vendor matrix.
for (const [code, name] of bom.items as [string, string][]) {
  const data = { name, ...itemFields(name) };
  await db.dpItem.upsert({ where: { code }, create: { code, ...data }, update: data });
}
let bomRows = 0;
for (const [drumCode, drumName, lines] of bom.drums as [string, string, [string, number][]][])
  for (const [itemCode, qty] of lines) {
    await db.dpDrumBom.upsert({ where: { drumCode_itemCode: { drumCode, itemCode } }, create: { drumCode, drumName, itemCode, qtyPerDrum: qty, source: "sheet: wooden drum requirement" }, update: {} });
    bomRows++;
  }
for (const [vendor, itemGroup, plant, priority, speed, moq, note] of bom.vendors as [string, string, string, number, string | null, number | null, string | null][]) {
  await db.dpVendor.upsert({ where: { name: vendor }, create: { name: vendor }, update: {} });
  // A rule already in the app (lead days typed in) is kept.
  await db.dpVendorRule.upsert({ where: { vendor_itemGroup_plant: { vendor, itemGroup, plant } }, create: { vendor, itemGroup, plant, priority, speed, moq, moqUnit: moq ? "CFT" : null, note, updatedBy: BY }, update: {} });
}
out.master = { items: bom.items.length, bomRows, vendorRules: bom.vendors.length };

// 2. ERP stock (LAN).
const sfg = process.env.SFG_DATA_API_URL;
out.erpStock = sfg ? await syncDrumStock(db, sfg.replace(/\/?$/, "/")) : "skipped: SFG_DATA_API_URL not set";

// 3. Requisitions.
const reqRows = values(arg("req"));
if (reqRows) {
  const { reqs, skipped } = parseRequisitions(reqRows);
  const items = await db.dpItem.findMany();
  const have = new Set((await db.dpRequisition.findMany({ select: { reqNo: true } })).map((r) => r.reqNo));
  const fresh = reqs.filter((r) => !have.has(r.reqNo));
  await db.dpRequisition.createMany({
    data: fresh.map((r) => ({
      reqNo: r.reqNo, date: r.date ? new Date(`${r.date}T00:00:00Z`) : null, requester: r.requester, plant: r.plant, itemText: r.itemText, itemCode: matchItem(r.itemText, items),
      mcNo: r.mcNo, qty: r.qty, delivered: r.delivered, status: r.status, approval: r.approval, approvedBy: r.approval ? "SANJAY SIR / SAMBHU SIR (sheet)" : null,
      remarks: r.remarks, source: "sheet", importNote: r.notes.join("; ") || null, createdBy: BY,
    })),
  });
  if (fresh.length) await db.dpChange.create({ data: { by: BY, tbl: "requisition", key: `${fresh[0].reqNo}–${fresh.at(-1)!.reqNo}`, field: "imported", oldValue: null, newValue: `${fresh.length} rows from the Drum Requirement sheet` } });
  out.requisitions = { read: reqs.length, imported: fresh.length, alreadyIn: reqs.length - fresh.length, withNote: reqs.filter((r) => r.notes.length).length, skipped, flangeMatched: fresh.filter((r) => matchItem(r.itemText, items)).length };
}

// 4. Drum per contract + item (Samrat–Vinay–Dhiraj), header on row 2.
const a = values(arg("samrat-a"));
const b = values(arg("samrat-b"));
if (a && b) {
  const cell = (v: unknown) => String(v ?? "").trim() || null;
  const rows = new Map<string, { key: string; packLength: number | null; drumType: string | null; drumCode: string | null; drumName: string | null; outerFlag: string | null }>();
  for (let i = 2; i < a.length; i++) {
    const key = cell(a[i]?.[0]);
    if (!key) continue;
    const r = b[i] ?? [];
    const len = Number(cell(r[0])?.replace(/,/g, ""));
    rows.set(key, { key, packLength: Number.isFinite(len) && len > 0 ? len : null, drumType: cell(r[2]), drumCode: cell(r[3]), drumName: cell(r[4]), outerFlag: cell(r[6]) }); // AO AP AQ AR AS AT AU
  }
  await db.$transaction([db.dpOrderDrum.deleteMany({}), db.dpOrderDrum.createMany({ data: [...rows.values()] })]);
  const flags = Map.groupBy([...rows.values()], (r) => r.outerFlag ?? "(blank: not decided)");
  out.orderDrums = { rows: rows.size, outerFlag: Object.fromEntries([...flags].map(([k, v]) => [k, v.length])) };
}

// 5. Settings with their defaults, once.
if (!(await db.setting.findUnique({ where: { key: DP_SETTINGS } })))
  await db.setting.create({ data: { key: DP_SETTINGS, value: DEFAULT_SETTINGS, description: "Drum purchase: ready-by days, batten fitting, assembly days, delivery-time defaults, approvers", updatedBy: BY } });

console.log(JSON.stringify(out, null, 2));
await db.$disconnect();
