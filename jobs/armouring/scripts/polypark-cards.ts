// npm run cards:polypark: a new Poly Park card issue from the HT plan, in the Kharagpur card templates, and the sheet's
// lots into the Poly Park Club & Run. The pages pick it up when their cache refreshes (at most 30 min), or at once
// after the cards' "New version" button. `--d0 2026-12-12`: plan from that day (cards made again on the same stored data
// keep the day of that data); default the plant's today.
import { dbFor } from "../lib/db.ts";
import { makePpCards } from "../lib/dhulagori/make-cards.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const db = dbFor("dhulagori");
const at = process.argv.indexOf("--d0");
const d0 = at > 0 ? process.argv[at + 1] : undefined;
if (d0 !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d0)) throw new Error("--d0 takes a day as yyyy-mm-dd");
const r = await makePpCards(db, "cards:polypark", d0);
console.log(r.issue ? { issue: r.issue } : "Plan unchanged since the last issue: none made", { club: r.club });
await db.$disconnect();
