// The OLD order chain with the sheets of sheets.json in Google's place: entries/order-chain.ts line for line, except
// that every sheet step is given its `read`. Its dry-run report is compared with the one of the Rust test
// `parity_run_with_fixture_sheets`, which runs the rewrite on the same sheets. How (database arm_chain seeded with
// seed.sql, fake SFG Data API serving sfg.json):
//   old:  docker run ... -e DRY_RUN=1 -e DRY_TEST_PG=1 -e DRY_PLAN=/out/old.jsonl -e SHEETS=/fx/sheets.json
//           -v <this folder>/old-chain.ts:/app/jobs/armouring/entries/old-chain.ts:ro -v <this folder>:/fx:ro
//           -w /app/jobs/armouring data_service-data-service node --import /app/jobs/node-dry/register.mjs entries/old-chain.ts
//   new:  cargo test -p armouring-order-chain --no-run, then run the test binary it names with
//           DRY_RUN=1 DRY_PLAN=/out/new.jsonl  <binary> --ignored --exact tests::parity_run_with_fixture_sheets
//   then: data_service compare /out/old.jsonl /out/new.jsonl
import { readFileSync } from "node:fs";
import { db, dbFor } from "../lib/db.ts";
import { SPOOLING_LOG, syncBobbinLog } from "../lib/factory/bobbin-log.ts";
import { STATUS_RANGES, syncBobbinStatus } from "../lib/factory/bobbin-status.ts";
import { syncRmLedger, syncStageCosts } from "../lib/factory/cost-sync.ts";
import { relinkBobbins } from "../lib/factory/entry.ts";
import { syncItems } from "../lib/factory/items.ts";
import { syncMcBoms } from "../lib/factory/mc-bom-sync.ts";
import { PLANNING_RANGE, syncSpoolLots } from "../lib/factory/spool-lots.ts";
import { PLANTS, type PlantId } from "../lib/plants.ts";
import { PV_SHEET, syncPvSheet } from "../lib/sales/pv-sheet.ts";
import { SALE_BILL, syncSaleBills } from "../lib/sales/sale-bills.ts";
import { syncSales } from "../lib/sales/sync.ts";

const grids = JSON.parse(readFileSync(process.env.SHEETS!, "utf8")) as Record<string, unknown[][]>;
const sheet = (ranges: readonly string[]) => async () => ranges.map((r) => grids[r] ?? []);
const one = (range: string) => async () => grids[range] ?? [];

const step = <T extends object>(p: Promise<T>) => p.then((v) => ({ ok: true, ...v }), (e: Error) => ({ ok: false, error: e.message }));

const sales = await syncSales(db);
const items = await Promise.all(
  (Object.keys(PLANTS) as PlantId[]).map((p) => syncItems(dbFor(p)).then((n) => ({ plant: p, ok: true, rows: n }), (e: Error) => ({ plant: p, ok: false, error: e.message }))),
);
const spoolLots = await step(syncSpoolLots(db, one(PLANNING_RANGE)));
const bobbinStatus = await step(syncBobbinStatus(db, sheet(STATUS_RANGES)));
const bobbinLog = await step(syncBobbinLog(db, one(SPOOLING_LOG.range)).then(async (b) => ({ ...b, coilBobbinsLinked: await relinkBobbins(db) })));
const saleBills = await step(syncSaleBills(db, sheet(SALE_BILL.ranges)));
const mcBoms = await step(syncMcBoms(db));
const costs = await step(syncRmLedger(db).then(async (l) => ({ ...l, stages: await syncStageCosts(db) })));
const pv = await step(syncPvSheet(db, sheet(PV_SHEET.ranges)));

const ok = sales.ok && items.every((i) => i.ok) && spoolLots.ok && bobbinStatus.ok && bobbinLog.ok && saleBills.ok && mcBoms.ok && costs.ok && pv.ok;
console.log(JSON.stringify({ ...sales, mailLinks: "left out here, see entries/order-chain.ts", items, spoolLots, bobbinStatus, bobbinLog, saleBills, mcBoms, costs, pv }, null, 2));
await db.$disconnect();
process.exit(ok ? 0 : 1);
