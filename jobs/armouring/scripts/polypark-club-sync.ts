// npm run sync:polypark: pull Poly Park (Dhulagori) Club & Run orders from the SFG Data API into the plant's own tables.
// Run on the LAN: the deployed app cannot reach the SFG Data API. `--dry` reads and counts, and writes nothing.
import { readSfg } from "../lib/cards/clone.ts";
import { dbFor } from "../lib/db.ts";
import { polyParkTables } from "../lib/dhulagori/club-sync.ts";
import { syncPolyPark } from "../lib/dhulagori/polypark-sync.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const c = await readSfg();
if (!c) throw new Error("Set SFG_DATA_API_URL in .env");
if (process.argv.includes("--dry")) {
  const t = polyParkTables(c);
  console.log({ pulledAt: c.pulledAt, orders: t.orders.length, approved: t.orders.filter((o) => o.approved).length, lines: t.lines.length, bomLines: t.bom.length, leftOut: t.left });
} else {
  const db = dbFor("dhulagori");
  console.log(await syncPolyPark(db, c, { cards: true }));
  await db.$disconnect();
}
