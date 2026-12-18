// Prints what the OLD parsers make of sheets.json, under the database's column names: the golden.json the Rust
// unit test compares with. Run from /app/jobs/armouring in the data-service image:
//   node /fx/golden.mjs /fx/sheets.json > golden.json
import { readFileSync } from "node:fs";
import { schemaMap } from "/app/jobs/node-dry/schema-map.mjs";

const grids = JSON.parse(readFileSync(process.argv[2], "utf8"));
const models = schemaMap(readFileSync("prisma/schema.prisma", "utf8"));
const cols = (model) => (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [models[model].fields[k], v])));
const lib = (f) => import(`/app/jobs/armouring/lib/${f}`);
const [lots, status, log, bills, pv] = await Promise.all(["factory/spool-lots.ts", "factory/bobbin-status.ts", "factory/bobbin-log.ts", "sales/sale-bills.ts", "sales/pv-sheet.ts"].map(lib));
const owned = status.parseOwned(grids["'Bobbin Status'!G2:L20"]);
console.log(JSON.stringify({
  spoolLots: cols("Lot")(lots.parseSpoolLots(grids["'Production Planning'!A1:X300"])),
  bobbinStatus: cols("BobbinStatus")(status.parseBobbinStatus(grids["'Bobbin Status'!A2:E1000"])),
  checks: cols("BobbinCountCheck")(owned.checks),
  owned: cols("BobbinsOwned")(owned.owned),
  bobbinLog: cols("BobbinLog")(log.parseBobbinLog(grids["'Bobbin Log'!A2:N"])),
  saleBills: [grids["'TILL 30-JUN-26'!A1:AB"], grids["'ONWARDS'!A1:AB"], []].map((t) => cols("SaleBillLine")(bills.parseSaleBills(t))),
  pvIndex: pv.parseIndex(grids["'PV INDEX MONTHLY'!A1:AZ"]),
  pvLines: pv.parsePvLines(grids["'PV PROV open contracts'!A1:BZ"]),
  pvRules: pv.parseDateRules(grids["'PV DATE RULE MAP'!A1:F30"]),
  prodOrders: lots.prodOrdersIn(["P726Y-00300, p726y  00301", "P726Y–00305", "XP726Y-00306 P726Y-003070 P726Y_00308", null, 7, "\u212A P726Y\u00a0-\u00a000309 P726Y-00300"]),
  days: ["46357", 46357, 30000, 80000, "7-12-26", "07.12.2026", "2026-12-07", "2026-12-07 ", "32/13/2026", "1-1-1", true, null].map((v) => [status.sheetDay(v), bills.billDay(v), pv.sheetDay(v)]),
}, null, 1));
