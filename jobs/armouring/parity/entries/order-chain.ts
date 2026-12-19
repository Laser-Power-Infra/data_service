// armouring's order-chain job (app/api/jobs/order-chain/route.ts) run outside the web app: the same steps in the
// same order, with an exit code where the route gave an HTTP status.
// Left out: the order-mail relink (relinkAll in lib/mail/sync.ts). That file imports the app's AI assistant, which
// only loads inside Next.js. The app's own order-mail job still relinks on every run.
import { db, dbFor } from "../lib/db.ts";
import { syncBobbinLog } from "../lib/factory/bobbin-log.ts";
import { syncBobbinStatus } from "../lib/factory/bobbin-status.ts";
import { syncRmLedger, syncStageCosts } from "../lib/factory/cost-sync.ts";
import { relinkBobbins } from "../lib/factory/entry.ts";
import { syncItems } from "../lib/factory/items.ts";
import { syncMcBoms } from "../lib/factory/mc-bom-sync.ts";
import { syncSpoolLots } from "../lib/factory/spool-lots.ts";
import { PLANTS, type PlantId } from "../lib/plants.ts";
import { syncPvSheet } from "../lib/sales/pv-sheet.ts";
import { syncSaleBills } from "../lib/sales/sale-bills.ts";
import { syncSales } from "../lib/sales/sync.ts";
import { switchedOff } from "../lib/connectors.ts";

/** One step: its counts with ok, or its error. A failed step does not stop the ones after it. */
const step = <T extends object>(p: Promise<T>) => p.then((v) => ({ ok: true, ...v }), (e: Error) => ({ ok: false, error: e.message }));

// The route's Connectors page switch (1bc8bba): switched off, it answers the skipped reply (HTTP 200) and runs nothing.
const off = await switchedOff("order-chain");
if (off) {
  console.log(JSON.stringify(await off.json(), null, 2));
  await db.$disconnect();
  process.exit(0);
}

const sales = await syncSales(db);
const items = await Promise.all(
  (Object.keys(PLANTS) as PlantId[]).map((p) => syncItems(dbFor(p)).then((n) => ({ plant: p, ok: true, rows: n }), (e: Error) => ({ plant: p, ok: false, error: e.message }))),
);
const spoolLots = await step(syncSpoolLots(db));
const bobbinStatus = await step(syncBobbinStatus(db));
const bobbinLog = await step(syncBobbinLog(db).then(async (b) => ({ ...b, coilBobbinsLinked: await relinkBobbins(db) })));
const saleBills = await step(syncSaleBills(db));
const mcBoms = await step(syncMcBoms(db));
const costs = await step(syncRmLedger(db).then(async (l) => ({ ...l, stages: await syncStageCosts(db) })));
const pv = await step(syncPvSheet(db));

const ok = sales.ok && items.every((i) => i.ok) && spoolLots.ok && bobbinStatus.ok && bobbinLog.ok && saleBills.ok && mcBoms.ok && costs.ok && pv.ok;
console.log(JSON.stringify({ ...sales, mailLinks: "left out here, see entries/order-chain.ts", items, spoolLots, bobbinStatus, bobbinLog, saleBills, mcBoms, costs, pv }, null, 2));
await db.$disconnect();
process.exit(ok ? 0 : 1);
