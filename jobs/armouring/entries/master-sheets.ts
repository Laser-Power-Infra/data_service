// armouring's master-sheets job (app/api/jobs/master-sheets/route.ts) run outside the web app:
// the same function, with an exit code where the route gave an HTTP status.
import { db } from "../lib/db.ts";
import { syncMasterSheets } from "../lib/master/sync.ts";

const tabs = await syncMasterSheets(db);
const ok = tabs.every((t) => t.ok);
console.log(JSON.stringify({ ok, tabs }, null, 2));
await db.$disconnect();
process.exit(ok ? 0 : 1);
