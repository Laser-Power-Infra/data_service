// armouring's master-sheets job (app/api/jobs/master-sheets/route.ts) run outside the web app:
// the same function, with an exit code where the route gave an HTTP status.
import { db } from "../lib/db.ts";
import { syncMasterSheets } from "../lib/master/sync.ts";
import { switchedOff } from "../lib/connectors.ts";

// The route's Connectors page switch (1bc8bba): switched off, it answers the skipped reply (HTTP 200) and runs nothing.
const off = await switchedOff("master-sheets");
if (off) {
  console.log(JSON.stringify(await off.json(), null, 2));
  await db.$disconnect();
  process.exit(0);
}

const tabs = await syncMasterSheets(db);
const ok = tabs.every((t) => t.ok);
console.log(JSON.stringify({ ok, tabs }, null, 2));
await db.$disconnect();
process.exit(ok ? 0 : 1);
