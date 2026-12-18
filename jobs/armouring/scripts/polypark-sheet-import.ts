// npm run import:polypark-sheet -- <file.json>: import the Poly Park Club & Run working sheet (A5) into the app's
// database once, so the app does not read the sheet each time (Puja, 12-Dec-26). The file holds the sheet's values as
// read (connector or export): { readAt, lots: rows of "Lots (Armour-wise)", orders: rows of "Lot Orders (Armour-wise)",
// counts: rows of "Strip-Wire Count (MD to fill)" }. Lots → pp_ht_lots (the HT plan's lots); counts → the app's
// Strip-Wire Count, filling items not filled in the app (a count filled in the app is kept). Read only on the sheet.
import { readFileSync } from "node:fs";
import { dbFor } from "../lib/db.ts";
import { countKey, PP_COUNTS } from "../lib/club/polypark.ts";
import { PP_SERIES } from "../lib/dhulagori/club-sync.ts";
import { parseLotSheet, PP_HT_LOTS, type SheetLots } from "../lib/dhulagori/lot-sheet.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const file = process.argv[2];
if (!file) throw new Error("Give the JSON file: npm run import:polypark-sheet -- <file.json>");
const src = JSON.parse(readFileSync(file, "utf8")) as { readAt: string; lots: unknown[][]; orders: unknown[][]; counts: unknown[][] };
const db = dbFor("dhulagori");

const parsed = parseLotSheet(src.lots, src.orders, PP_SERIES);
const lots: SheetLots = { readAt: src.readAt, ...parsed, lastError: null, lastTry: new Date().toISOString() };
const json = JSON.parse(JSON.stringify(lots));
await db.setting.upsert({
  where: { key: PP_HT_LOTS },
  create: { key: PP_HT_LOTS, value: json, description: "Poly Park lots imported from the Club & Run working sheet (A5)", updatedBy: "import" },
  update: { value: json, updatedBy: "import" },
});

const have = ((await db.setting.findUnique({ where: { key: PP_COUNTS } }))?.value ?? {}) as Record<string, number>;
const haveKey = new Map(Object.entries(have).map(([c, n]) => [countKey(c), n]));
const counts = { ...have };
const added: string[] = [];
const differ: string[] = [];
for (const r of src.counts.slice(1)) {
  const item = String(r[0] ?? "").trim();
  const n = Number(r[2]);
  if (!item || !Number.isInteger(n) || n <= 0) continue;
  const was = haveKey.get(countKey(item));
  if (was === undefined) {
    counts[item] = n;
    haveKey.set(countKey(item), n);
    added.push(`${item}: ${n}`);
  } else if (was !== n) differ.push(`${item}: app ${was}, sheet ${n} (app kept)`);
}
if (added.length)
  await db.setting.upsert({
    where: { key: PP_COUNTS },
    create: { key: PP_COUNTS, value: counts, description: "Poly Park: wire / strip count per armoured cable item", updatedBy: "import" },
    update: { value: counts, updatedBy: "import" },
  });
console.log({ lots: parsed.lots.length, approved: parsed.lots.filter((l) => l.approvedByMd).map((l) => l.lotNo), orders: parsed.orders.length, skipped: parsed.skipped, countsAdded: added.length, countsDiffer: differ });
await db.$disconnect();
