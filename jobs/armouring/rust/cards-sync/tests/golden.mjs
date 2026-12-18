// Makes tests/a/*.golden.json: what the OLD code returns for the inputs beside them. Run it in the old image:
//   docker run --rm -v <this crate>/tests:/t -v <this file>:/g/golden.mjs:ro -w /app/jobs/armouring data_service-data-service node /g/golden.mjs [bal]
import { readFileSync, writeFileSync } from "node:fs";
const A = "/t/a";
const rd = (f) => JSON.parse(readFileSync(`${A}/${f}`, "utf8"));
const { parseSources } = await import("/app/jobs/armouring/lib/cards/sources.ts");
const { withClone } = await import("/app/jobs/armouring/lib/cards/clone.ts");
const club = await import("/app/jobs/armouring/lib/club/club.ts");
const ed = rd("ed-prod_sums.json");
const clone = { pulledAt: "2026-12-17 14:27 IST", feed: rd("feed.json"), inputs: rd("input_api.json"), ed, splits: rd("load-splits.json").splits, bom: rd("oracle_bom_rm_master.json"), bomData: rd("load_bom_data.json"), rmStock: rd("oracle_rm_stock.json") };
const sheet = parseSources({ rm: [], men: rd("s4.json"), lines: [], bom: [], readme: "", rmReq: [] });
const t = withClone(sheet, clone, new Set(["P126Y-0006", "P726Y-0010"]));
writeFileSync(`${A}/with-clone.golden.json`, JSON.stringify(t));
if (process.argv[2] === "bal") console.log(JSON.stringify([...club.sfgBalances(t.lines)]));
const orders = JSON.parse(readFileSync(`${A}/orders.json`, "utf8"));
const lots = JSON.parse(readFileSync(`${A}/lots.json`, "utf8"));
const snake = (k) => k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const lt = club.lotTotals(lots, orders).map((u) => [u.lotNo, Object.fromEntries(Object.entries(u.data).map(([k, v]) => [snake(k), v]))]);
writeFileSync(`${A}/club.golden.json`, JSON.stringify({ balances: [...club.sfgBalances(t.lines)].sort((a, b) => (a[0] < b[0] ? -1 : 1)), orders: club.refreshOrders(orders, t.lines), lots: lt }));

// ---- sync.rs: men, collation, pullCheck, inputChanges
const { pullCheck, istTime } = await import("/app/jobs/armouring/lib/cards/sources.ts");
const { inputChanges } = await import("/app/jobs/armouring/lib/cards/snapshot.ts");
const more = [
  ["Mach A", "", "", "TRUE", "", 3, "Day: mostly 9"],
  ["Mach B", "", "", " true ", "", "1,0,0", ""],
  ["Mach C", "", "", true, "", "-", "Day:\u00a0mostly 007 men"],
  ["Mach D", "", "", 1, "", "1e2", "day : mostly 5"],
  ["Mach E", "", "", "yes", "", "0x10", "DAY:MOSTLY12"],
  ["Mach F", "", "", "", "", " ", "Day: mostly"],
  ["Mach G", "", "", "", "", "Infinity", "Day: mostly 4"],
  ["\u00a0Mach H\ufeff", "", "", "", "", "   2.50  ", ""],
  [" "],
  [3.5, "", "", "", "", 0, "Day: mostly 1"],
  ["Mach A", "", "", "", "", null, "Day: mostly 11"],
  ["Mach I", "", "", false, "", "", "Day: mostly 99999999999999999999"],
  ["Mach J", "", "", "TRUE", "", "-0"],
  ["Mach K", "", "", "", "", ".5"],
  ["Mach L", "", "", "", "", "5."],
  ["Mach M", "", "", "", "", "1_000"],
  ["Mach N", "", "", "", "", "١٢"],
];
writeFileSync(`${A}/s4-more.json`, JSON.stringify(more));
writeFileSync(`${A}/men-more.golden.json`, JSON.stringify(parseSources({ rm: [], men: more, lines: [], bom: [], readme: "", rmReq: [] }).men));
const ids = ["P726Y-0010", "P126Y-0006", "p726y-0001", "P726Y-0001", "P726Y-001", "P726Y_0001", "P726Y 0001", "P726YA", "P726Y-0001 ", "P7", "", "A-1", "a-1", "A-10", "a-2", "B", "b", "P726Y.0001", "P726Y/0001", "P726Y0001", "ab", "Ab", "aB", "AB"];
writeFileSync(`${A}/sort.golden.json`, JSON.stringify({ ids, sorted: [...ids].sort((a, b) => a.localeCompare(b)) }));
const pulls = [["2026-12-17 14:27 IST", "2026-12-18T08:27:00.000Z"], ["2026-12-17 14:27 IST", "2026-12-18T08:28:00.000Z"], ["2026-12-17 14:27 IST", "2026-12-17T14:27:00.000Z"], ["2026-12-17 00:00 IST", "2026-12-20T00:00:00.123Z"], ["load Skipped 2026-12-17 14:27 IST", "2026-12-17T14:27:00.000Z"], ["no time here", "2026-12-17T14:27:00.000Z"], ["x".repeat(80), "2026-12-17T14:27:00.000Z"], ["2026-12-17 14:27 IST failed", "2026-12-17T14:27:00.000Z"], ["2024-02-29 23:59 IST", "2024-03-01T07:00:00.000Z"]];
writeFileSync(`${A}/pull.golden.json`, JSON.stringify(pulls.map(([r, n]) => [r, n, pullCheck(r, new Date(n)), istTime(r)?.getTime() ?? null])));
const before = rd("input_api.json");
const after = [
  { ...before[0], done: "1" },
  { ...before[1], prod_done: "2", updated_at: "2026-12-17 09:00", updated_by: "u2" },
  { ...before[2], prod_done: "1,5" },
  { ...before[3], prod_done: 6.94, done: 0 },
  { ...before[4], prod_done: 0.5 },
  { ...before[5], done: "1", updated_at: "", updated_by: null },
  { line_id: "NEW||1||2||3", prod_done: "1", done: "" },
  { ...before[8], done: undefined },
  { ...before[9], prod_done: "5.960" },
  before[10],
  { line_id: null, prod_done: "3" },
  { line_id: null, prod_done: "4" },
];
writeFileSync(`${A}/changes-before.json`, JSON.stringify(before));
writeFileSync(`${A}/changes-after.json`, JSON.stringify(after));
writeFileSync(`${A}/changes.golden.json`, JSON.stringify(inputChanges(before, JSON.parse(JSON.stringify(after)))));
