// npm run khg:sync: the Capital Goods Vendor Master and the subject trackers (Google Sheets, read only) → schema khg, the
// MD's KHG website database. Nothing is written to a sheet and nothing is sent. Runs anywhere with .env.local.
// A tracker the service account cannot read yet keeps its last loaded rows. `-- --from <dir>` loads such a tracker from
// <dir>/<sheetId>.json ([{tab, rows}], a read of the sheet made by a person who can open it); the sync log says so.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dbFor } from "../lib/db.ts";
import { CG_SHEET_ID } from "../lib/khg/parse.ts";
import { readSheet, syncCapitalGoods } from "../lib/khg/sync.ts";
import { planTracker, syncTrackers, TRACKER, type Grid, type TrackerPlan } from "../lib/khg/trackers.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const fromAt = process.argv.indexOf("--from");
const from = fromAt > 0 ? process.argv[fromAt + 1] : null;
const db = dbFor("kgp");

if (!process.argv.includes("--trackers-only")) {
  const r = await syncCapitalGoods(db, await readSheet(CG_SHEET_ID));
  console.log("Capital Goods Vendor Master: loaded", r.counts, "skipped", r.skipped);
}

let plan: TrackerPlan | undefined;
const live: string[] = [], snap: string[] = [], none: string[] = [];
for (const [name, id] of Object.entries(TRACKER)) {
  let grids: Grid[] | null = null;
  try {
    grids = await readSheet(id);
    live.push(name);
  } catch {
    const f = from && join(from, `${id}.json`);
    if (f && existsSync(f)) {
      grids = JSON.parse(readFileSync(f, "utf8")) as Grid[];
      snap.push(name);
    } else none.push(name);
  }
  if (grids) plan = planTracker(id, grids, plan);
}
if (plan) {
  const source = [`Trackers`, live.length && `read by the service account: ${live.join(", ")}`, snap.length && `from a read by Puja's Google account (service account not shared yet): ${snap.join(", ")}`, none.length && `not loaded (no access): ${none.join(", ")}`].filter(Boolean).join(" · ");
  const r = await syncTrackers(db, plan, source);
  console.log(source);
  console.log("loaded", r.counts, "skipped", r.skipped);
} else console.log("Trackers: none readable", none);
await db.$disconnect();
