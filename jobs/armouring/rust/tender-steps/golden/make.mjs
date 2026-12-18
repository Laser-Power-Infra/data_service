// Makes golden.json: what the OLD functions return for the inputs the Rust tests use. Run from anywhere with Node 22+:
//   node jobs/armouring/rust/tender-steps/golden/make.mjs
// The old files are loaded as they are, except gsheets.ts and costing.ts, whose googleapis / relative imports are stubbed in a copy
// under the temp folder (googleapis is not installed here and nothing in these tests calls it).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Date.parse reads a date with no zone as local time: the Rust port assumes UTC, so the answers must be made in UTC.
if (new Date(0).getTimezoneOffset() !== 0) throw new Error("run with TZ=UTC");
const lib = resolve(here, "../../../lib/tender");
const stubs = join(tmpdir(), "tender-steps-golden");
mkdirSync(stubs, { recursive: true });
const url = (p) => pathToFileURL(p).href;

async function loadStubbed(file, name) {
  let src = readFileSync(join(lib, file), "utf8");
  src = src.replace(/import \{ google, type sheets_v4 \} from "googleapis";/, "const google: any = {}; type sheets_v4 = any;").replace(/sheets_v4\.Sheets/g, "any");
  src = src.replace(/from "(\.\.?\/[^"]+)"/g, (_, rel) => `from "${rel.endsWith("/gsheets.ts") ? url(join(stubs, "gsheets.ts")) : url(resolve(lib, dirname(file), rel))}"`);
  const out = join(stubs, name);
  writeFileSync(out, src);
  return import(url(out));
}

const logistics = await import(url(join(lib, "logistics.ts")));
const typed = await import(url(join(lib, "sync/typed-tables.ts")));
const gsheets = await loadStubbed("sync/gsheets.ts", "gsheets.ts");
const costing = await loadStubbed("sync/costing.ts", "costing.ts");
const J = (v) => JSON.stringify(v);
const golden = {};

// ---- gsheets.ts rowsToSnapshot ----
const grids = {
  plain: [["A", "B", "C"], ["1", 2, true], ["", null, ""], [], ["x"], ["p", "q", "r", "extra"]],
  repeated: [["Name", "Name", " ", "Name", "", "Name_2"], ["a", "b", "c", "d", "e", "f"]],
  header2: [["title"], ["DATE", "RM A", "RM A"], ["1-Jan-2021", 1.5, "2"], [null, null], ["2-Jan-2021", "", 3]],
  numbers: [["N", "M"], [1e21, 0.1], [1234567.891, -0], [100, 1e-7]],
  empty: [],
  ints: [["a", "10", "2", "b"], ["x", "y", "z", "w"]],
};
golden.rowsToSnapshot = [
  ...[["plain", 1, false], ["plain", 1, true], ["repeated", 1, false], ["header2", 2, false], ["header2", 2, true], ["numbers", 1, false], ["empty", 1, false], ["ints", 1, false]].map(([g, h, all]) => ({ grid: grids[g], header: h, all, want: J(gsheets.rowsToSnapshot(grids[g], h, all)) })),
];

// ---- typed-tables.ts ----
const row = (n, data) => ({ row_no: n, data });
const snap = {
  rm: [row(2, { DATE: "UOM", "AL-59": "kg", "CU": " MT ", "ZN": "", CU_2: "x" }), row(3, { DATE: "5-Aug-2021", "AL-59": "2,492.00", CU: "0", ZN: "#N/A", CU_2: "9" }), row(4, { DATE: "05-aug-2021", "AL-59": "300.5", CU: "12", "10": "7", NEW_3: "4" }), row(5, { DATE: "x", "AL-59": "5" }), row(6, { DATE: "31-Feb-2021", "AL-59": "1e3" }), row(7, { DATE: " 1-Dec-2021 ", "AL-59": " 0x10 " })],
  bom: [row(4, { "FG Item": " FG1 ", "ITEM SCHEDULE": "s", "BOM Code": " B1 ", TOTAL: "5", "AL": "1.5", "CU": "0", "NOT FOUND IN MRP/IS": "3", "NOT FOUND IN MRP/IS_2": "3", ST: "2" }), row(5, { "BOM Code": "", AL: "1" }), row(6, { "BOM Code": "B1", AL: "2", FG: "-" }), row(7, { "BOM Code": "B2", "FG Item": " ", AL: "x", CU: "4" })],
  freight: [
    row(2, { FROM: "KGP", TO_LOC: "Delhi", TO_PIN: "110001", VEHICLE: "TRAILER", LAST_FO_DATE: "2026-01-05", LAST_FO: "FO1", BASIS: "older than 6 months", LAST_RATE_PER_TRUCK: "100", MEDIAN_RATE_PER_TRUCK: "99", RATE_FOR_COSTING_PER_TRUCK: "105" }),
    row(3, { FROM: "KGP", TO_LOC: "Pune", VEHICLE: "TRUCK", LAST_FO_DATE: " 2026-02-06 ", LAST_FO: "FO2", BASIS: "Older", LAST_RATE_PER_TRUCK: "50", MEDIAN_RATE_PER_TRUCK: "80", RATE_FOR_COSTING_PER_TRUCK: "84" }),
    row(4, { FROM: "A", TO_LOC: "B", LAST_FO_DATE: "2026-03-07", BASIS: "last", LAST_RATE_PER_TRUCK: "x", MEDIAN_RATE_PER_TRUCK: "10.4", RATE_FOR_COSTING_PER_TRUCK: "11" }),
    row(5, { LAST_FO_DATE: "2026-3-7", RATE_FOR_COSTING_PER_TRUCK: "11" }), row(6, { LAST_FO_DATE: "2026-03-07", RATE_FOR_COSTING_PER_TRUCK: "0" }), row(7, { LAST_FO_DATE: "2026-03-08", RATE_FOR_COSTING_PER_TRUCK: "20" }),
  ],
  abnormal: [row(2, { FO: "F9", DOC: "D9", TYPE: "detention", FO_DATE: "2026-04-01", TO_LOC: " Goa ", TO_PIN: "1", VEHICLE: "V", FREIGHT: "1,000" }), row(3, { FO_DATE: "bad", FREIGHT: "5" }), row(4, { FO_DATE: "2026-04-02", FREIGHT: "" }), row(5, { FO_DATE: "2026-04-03", FREIGHT: "-5" })],
  drums: [
    row(2, { "Drum Code": " D1 ", "Drum Type": "WOOD", "Drum Size (F x b x t x Ft)": "36 X 14 X 23 X 2", "Drum Cost per Drum (Rs) w.e.f. 1-Jan": "1,500", "BOM Drum Cost (Rs) w.e.f. 5-Feb": "1400.5" }),
    row(3, { "Drum Code": "D2", "Drum Type": "STEEL", "Drum Size (F x b x t x Ft)": "1200 X 800" }), row(4, { "Drum Code": "D3", "Drum Type": "WOOD", "Drum Size (F x b x t x Ft)": " 36.5x14" }), row(5, { "Drum Code": "", "Drum Type": "WOOD" }),
    row(6, { "Drum Code": "D1", "Drum Type": "WOOD", "Drum Size (F x b x t x Ft)": "40 x 2" }), row(7, { "Drum Code": "D4" }), row(8, { "Drum Code": "D5", "Drum Type": "WOOD", "Drum Size (F x b x t x Ft)": "ABC X" }),
  ],
  perTruck: [row(2, { TRUCK_TYPE: "TRAILER", DRUM_TYPE: "WOOD", DRUM_SIZE: "36 X 14", MAX_DRUMS_PER_TRUCK: "12.7" }), row(3, { TRUCK_TYPE: "TRAILER", DRUM_TYPE: "WOOD", DRUM_SIZE: "36 X 14", MAX_DRUMS_PER_TRUCK: "9" }), row(4, { TRUCK_TYPE: "TRUCK", DRUM_SIZE: "20", MAX_DRUMS_PER_TRUCK: "3" }), row(5, { TRUCK_TYPE: "X", DRUM_SIZE: "20", MAX_DRUMS_PER_TRUCK: "0" }), row(6, { DRUM_SIZE: "20", MAX_DRUMS_PER_TRUCK: "3" })],
  cars: [
    row(2, { "CAR NUMBER": "wb 24 bb 0618", "MAKE & MODEL": " Swift ", OWNER: "Co", "REG. DATE": "01/02/2020", REMARKS: "" }), row(3, { "CAR NUMBER": "  " }), row(4, { "CAR NUMBER": "WB24BB0618", OWNER: "Other" }), row(5, { "MAKE & MODEL": "no number" }), row(6, { "CAR NUMBER": "ka 01 x\t9" , PUC: "ok", "ALL DOCS AVAILABLE": "yes"}),
  ],
};
golden.typedInput = snap;
golden.typed = {
  rmDate: J(typed.rmRatesFromTab(snap.rm, "DAILY RM RATES", "DATE")),
  rmMkt: J(typed.rmRatesFromTab(snap.rm.map((r) => ({ ...r, data: Object.fromEntries(Object.entries(r.data).map(([k, v]) => [k === "DATE" ? "RM ITEM NAME" : k, v])) })), "DAILY MKT CP", "RM ITEM NAME")),
  bom: J(typed.nonChainBomFromTab(snap.bom)),
  freight: J(typed.freightRatesFromTab(snap.freight)),
  abnormal: J(typed.freightAbnormalFromTab(snap.abnormal)),
  drums: J(typed.drumMasterFromTab(snap.drums)),
  perTruck: J(typed.drumsPerTruckFromTab(snap.perTruck)),
  cars: J(typed.carsFromTab(snap.cars)),
};
golden.sheetDate = ["5-Aug-2021", "05-aug-2021", " 1-Dec-2021 ", "31-Feb-2021", "5-Abc-2021", "1-1-2021", "", null, "12-Dec-21", "1-JAN-2021 "].map((s) => ({ s, want: typed.sheetDate(s) }));
golden.sheetNumber = ["2,492.00", "", "  ", "#N/A", "1e3", " 0x10 ", "-5", "1_0", ".5", "5.", "Infinity", "12 kg", null, "+3", "0b11", "1,2,3"].map((s) => ({ s, want: typed.sheetNumber(s) }));

// ---- costing.ts ----
golden.docket = ["ENQ-12345", "enq_77", " 22345 ", "FNO-9 / 123456", "Docket 1234567", "abc 123", "-", "  ", "", null, "ENG-", "12 3456", "ENC_007x", "12345678", "No 12345 and 999999", "00123", "\u0663\u0664\u0665\u0666"].map((s) => ({ s, want: costing.extractNumericDocket(s) }));
const mainTab = [[" Docket No ", "x", "ATTACHMENT url", null], ["ENQ-100", "", "http://a"], ["ENQ-100", "", "http://b"], ["101", "", "-"], ["", "", "http://c"], ["ENQ-102"], ["103", "", "  http://d  "], [1045, "", "http://n"], [" ", "", "http://sp"], ["ENQ-200", "", ""]];
const uploadTab = [["t", "tm", "docket", "link"], ["", "", "100", "http://u100"], ["", "", "ENQ-300", "http://u300"], ["", "", "300", "http://later"], ["", "", "201"], ["", "", "  ", "http://x"], ["", "", "202", "-"], ["", "", "ENQ-200", "http://u200"], ["", "", 777777, "http://num"]];
const links = (m, u) => [...costing.costingLinks(m, u)].sort((a, b) => (a[0] < b[0] ? -1 : 1));
golden.costingLinks = { main: mainTab, upload: uploadTab, want: J(links(mainTab, uploadTab)), wantMainOnly: J(links(mainTab, [])), wantNoRows: J(links(mainTab.slice(0, 1), uploadTab)) };
try { costing.costingLinks([["a", "b"], ["1", "2"]], []); } catch (e) { golden.costingLinks.noHeaderError = e.message; }
try { costing.costingLinks([[null, "docketno"], ["1", "2"]], []); } catch (e) { golden.costingLinks.nullHeaderError = e.message; }

// ---- supply-history.ts: the source URL ----
golden.supplyUrl = ["postgresql://u:p@10.0.0.5:5432/laser?sslmode=disable", "postgres://u:p@host", "postgres://u:p%40x@host:5432/db#frag", "postgresql://u@h/d?x=1&y=2", "postgresql://u:pa ss@h/d", "postgresql://u:p@[::1]:5432/d", "postgresql://u:p@h:5432/a/b/c?z", "postgresql://u:p@h:5432?sslmode=x", "postgresql://us er:p^w|d:x@h/d?a=b c#fr ag", "postgres://u:@h/d", "postgres://:p@h/d", "postgres://u%40x:p%3Ay@h:5432/d", "postgres://u:p@w@h/d", "postgres://u:pé@h/d", "postgres://h/d", "not a url", ""].map((u) => {
  try { const x = new URL(u); x.pathname = "/tender-executive-dashboard-production"; return { u, want: x.href }; } catch (e) { return { u, error: e.message }; }
});

// ---- logistics.ts ----
const today = "2026-12-17";
const C = (o) => ({ VRNO: null, SLNO: "1", ITEM_CODE: "I", FREIGHT_BASIS: "FOR", UNIT_FREIGHT_RATE: "0", ORDER_PLAN_SCH: null, BILLED: "0", DELIVERY_TERMS: null, NET_QTYORDER: "100", CLOSED_FLAG: null, ACC_NAME: "Party", ITEM_NAME: " Item ", UM: "KM", ...o });
const contracts = [
  C({ VRNO: "C1", ITEM_CODE: "I1", ORDER_PLAN_SCH: "28-FEB-27-25.7,30-APR-27-94.238", BILLED: "10", NET_QTYORDER: "120", ACC_NAME: "Zeta Power" }),
  C({ VRNO: "C2", FREIGHT_BASIS: "EX FACTORY", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C3", FREIGHT_BASIS: "EX", UNIT_FREIGHT_RATE: "5", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C4", FREIGHT_BASIS: "CIF", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C5", SLNO: "2", FREIGHT_BASIS: "", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C6", DELIVERY_TERMS: "WITHIN 05-01-2027 OF LC", NET_QTYORDER: "50", ACC_NAME: "alpha traders" }),
  C({ VRNO: "C7", CLOSED_FLAG: "Y", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C8", ORDER_PLAN_SCH: "10-NOV-26-5", NET_QTYORDER: "5", ACC_NAME: "\u00c1lpha Co" }),
  C({ VRNO: "C9", ORDER_PLAN_SCH: "15-DEC-26-9.5,20-DEC-26-1", BILLED: "9.5", NET_QTYORDER: "10.5", ACC_NAME: "Beta Ltd" }),
  C({ VRNO: "C10", ORDER_PLAN_SCH: "17-DEC-26-3", NET_QTYORDER: "3", ACC_NAME: "beta ltd" }),
  C({ VRNO: "C11", FREIGHT_BASIS: " for rail ", ORDER_PLAN_SCH: "19-DEC-26-4, 24-DEC-26-1", NET_QTYORDER: "5" }),
  C({ VRNO: "C12", ORDER_PLAN_SCH: "1-JAN-27-1.2.3,5-XYZ-27-4,3-FEB-27-2", NET_QTYORDER: "9" }),
  C({ VRNO: null, SLNO: "9", ORDER_PLAN_SCH: "01-JAN-27-5" }),
  C({ VRNO: "C1", ITEM_CODE: "I1", ORDER_PLAN_SCH: "28-FEB-27-25.7", BILLED: "x", NET_QTYORDER: "100", ACC_NAME: "Zeta Power" }),
  C({ VRNO: "C13", ORDER_PLAN_SCH: "20-DEC-26-5", NET_QTYORDER: "5.05", BILLED: "0", ACC_NAME: "Gamma", ITEM_NAME: null, UM: null }),
  C({ VRNO: "C14", ORDER_PLAN_SCH: "27-DEC-26-5", NET_QTYORDER: "5", ACC_NAME: "Gamma" }),
  C({ VRNO: "C15", ORDER_PLAN_SCH: "11-NOV-25-5", NET_QTYORDER: "5", ACC_NAME: "Gamma" }),
];
const dis = [
  { DI_NO: "D1Y-100", DI_DATE: "2026-12-10T00:00:00", CONTRACT_NO: "C1", CONTRACT_SLNO: "1", ACC_NAME: "Zeta Power", ITEM_NAME: " Item A ", DI_QTY: "5", BAL_TO_SALE: "2.5", AUM: "KM" },
  { DI_NO: "D1Y-200", DI_DATE: "2026-12-12", CONTRACT_NO: "C6", CONTRACT_SLNO: "1", ACC_NAME: "alpha traders", ITEM_NAME: "B", DI_QTY: "x", BAL_TO_SALE: null, AUM: "M" },
  { DI_NO: "d1y-300", DI_DATE: "2026-12-01", CONTRACT_NO: "C2", CONTRACT_SLNO: "1", ACC_NAME: "Cust", ITEM_NAME: "C", DI_QTY: "1", BAL_TO_SALE: "1" },
  { DI_NO: "D1Y-400", DI_DATE: "", CONTRACT_NO: "C404", CONTRACT_SLNO: "1", ACC_NAME: "Lost", ITEM_NAME: "D", DI_QTY: "7" },
  { DI_NO: "D1Y-500", DI_DATE: "garbage", CONTRACT_NO: "C3", CONTRACT_SLNO: "1", ACC_NAME: "Chk", ITEM_NAME: "E", DI_QTY: "3" },
  { DI_NO: "D1Y-600", DI_DATE: "2026-12-16", CONTRACT_NO: "C11", CONTRACT_SLNO: "1", ACC_NAME: "Rail", ITEM_NAME: "F", DI_QTY: "2" },
  { DI_NO: null, DI_DATE: "2026-12-15", CONTRACT_NO: "C9", CONTRACT_SLNO: "1", ACC_NAME: "Nodi", ITEM_NAME: "G", DI_QTY: "2" },
  { DI_NO: "D1Y-700", DI_DATE: "2026-12-14", CONTRACT_NO: "C4", CONTRACT_SLNO: "1", ACC_NAME: "Exp", ITEM_NAME: "H", DI_QTY: "2" },
  { DI_NO: "D1Y-800", DI_DATE: "2026-12-14", CONTRACT_NO: null, CONTRACT_SLNO: "9", ACC_NAME: "NullKey", ITEM_NAME: "I", DI_QTY: "2" },
  { DI_NO: "D1Y-900", DI_DATE: "2026-12-14", CONTRACT_NO: "C5", CONTRACT_SLNO: "2", ACC_NAME: "Unk", ITEM_NAME: "J", DI_QTY: "2" },
];
const holidays = [{ ENTITY: "LP", HOLIDAY_DATE: "2026-12-25T00:00:00" }, { ENTITY: "LP", HOLIDAY_DATE: "2026-12-18" }, { ENTITY: "XX", HOLIDAY_DATE: "2026-12-19" }, { ENTITY: "LP", HOLIDAY_DATE: null }, { ENTITY: "LP", HOLIDAY_DATE: "2027-01-01" }];
const insp = [
  { ENTITY_CODE: null, MC_VRNO: "M1", MC_SLNO: "1", ITEM_CODE: "I1", INSPECTION_DATE: "2026-12-05", BAL_DI_QTY: "4", UM: "KM", LAST_DI_VRNO: "D1Y-1", DI_STATUS: "OPEN", ACC_NAME: "Zeta Power", ITEM_NAME: " X " },
  { ENTITY_CODE: "LP", MC_VRNO: "M2", MC_SLNO: "1", ITEM_CODE: "I", INSPECTION_DATE: "2026-12-01T00:00:00", BAL_DI_QTY: "x", ACC_NAME: "alpha" },
  { ENTITY_CODE: "KG", MC_VRNO: "M1", MC_SLNO: "1", ITEM_CODE: "I1", INSPECTION_DATE: "2026-12-02" },
  { ENTITY_CODE: "LP", MC_VRNO: "M9", MC_SLNO: "1", ITEM_CODE: "I1", INSPECTION_DATE: "", ACC_NAME: "Nomc" },
  { MC_VRNO: "M3", MC_SLNO: "1", ITEM_CODE: "I", INSPECTION_DATE: "2026-12-05", ACC_NAME: "Same day" },
];
const mcs = [{ VRNO: "M1", SLNO: "1", CONTRACT_VRNO: "C1" }, { VRNO: "M2", SLNO: "1", CONTRACT_VRNO: "C2" }, { VRNO: "M3", SLNO: "1", CONTRACT_VRNO: null }];
const sales = [
  { CONTRACT_VRNO: "C8", CONTRACT_SLNO: "1", SALE_BILL_DATE: "4-Jun-2025", DI_DATE: "2026-10-01" },
  { CONTRACT_VRNO: "C8", CONTRACT_SLNO: "1", SALE_BILL_DATE: "03-DEC-26", DI_DATE: "2026-09-01T00:00:00" },
  { CONTRACT_VRNO: "C14", CONTRACT_SLNO: "1", SALE_BILL_DATE: "garbage", DI_DATE: null },
];
const merge = [
  { col_1: "LP", "REQ NO": " R1 ", "LOADING AREA(ERP)": "KGP", "UNLOADING AREA (ERP)": "Delhi", "NO OF TRUCKS": "2", "TRUCK TYPE\n(ERP)": "TRAILER", URGENCY: "HIGH", "CANCELLATION STATUS": " pending ", "REQUIREMENT DATE": "18-Dec-2026", "REQUISITION BY": "Ram", "ERP DI NO": "d1y-100, D1Y-200 and d1y-100", "PARTY NAME": "Zeta Power", ITEMS: "cable", "NO OF DRUMS": "4", "APPROX MATERIAL WAIT(MT)": "9", "LOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": "\"Plot 1,\n  KGP  9876543210\"", "CONTACT PERSON NAME@NUMBER": "Ram@9876543210", "UNLOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": "Delhi yard", "CONTACT PERSON NAME@NUMBER_2": "Shyam@ 98111 22233", "DRUM TYPE": "WOOD", "DRUM SIZE": "36", "WEIGHT PER DRUM(APPROX) KG": "500", "DALA LENGTH (FT)": "6" },
  { col_1: "LP", "REQ NO": "R2", "CANCELLATION STATUS": "PENDING", "REQUIREMENT DATE": "20-Dec-26", "REQUISITION BY": "Ram", "ERP DI NO": "D1Y-300", "PROJECT NAME": "Proj", "FO NO": "", "FO NO (USE @ IF MULTIPLE)": "", "CONTACT PERSON NAME@NUMBER": "Sita@", "LOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": "" },
  { col_1: "LP", "REQ NO": "R3", "CANCELLATION STATUS": "CANCELLED", "REQUIREMENT DATE": "10-Dec-2026", "ERP DI NO": "D1Y-500", "FO NO": " FO-9 " },
  { col_1: "LP", "REQ NO": "R4", "CANCELLATION STATUS": "PENDING", "REQUIREMENT DATE": "bad", "ERP DI NO": "D1Y-600 D1Y-700", "FO NO (USE @ IF MULTIPLE)": "FO-1@FO-2", "REQUISITION BY": "Ram" },
  { col_1: "LP", "REQ NO": "R5", "CANCELLATION STATUS": "PENDING", "REQUIREMENT DATE": "17-Dec-2026", "ERP DI NO": "", "PARTY NAME": "" },
  { col_1: "LP", "REQ NO": "", "CANCELLATION STATUS": "PENDING" },
  { col_1: "LP", "REQ NO": "R6", "CANCELLATION STATUS": "PENDING", "REQUIREMENT DATE": "21-Dec-2026", "REQUISITION BY": "Amy", "ERP DI NO": "D1Y-100", "UNLOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": "X 9876543210", "CONTACT PERSON NAME@NUMBER_2": "Z@9876543210" },
  { col_1: "LP", "REQ NO": "R7", "CANCELLATION STATUS": "PENDING", "REQUIREMENT DATE": "18-Dec-2026", "REQUISITION BY": "Bob" },
];
const reqVsFo = [{ b: "R2", "FO NO": "FO-1" }, { b: " R2 ", "FO NO": " FO-2 " }, { b: "R5", "FO NO": "" }, { b: "", "FO NO": "FO-X" }, { b: "R7", "FO NO": "FO-7" }];
const off = logistics.holidays(holidays);
const reqs = logistics.requisitions(merge, reqVsFo);
const byDi = logistics.requisitionsByDi(reqs);
golden.logistics = {
  today, contracts, dis, holidays, insp, mcs, sales, merge, reqVsFo,
  off: J([...off]),
  requisitions: J(reqs),
  ready: J(logistics.readyToShip(dis, contracts, today, off, byDi)),
  readyNoSheet: J(logistics.readyToShip(dis, contracts, today, off, undefined)),
  planning: J(logistics.planning(reqs, today)),
  preplan: J(logistics.preplan(insp, mcs, contracts)),
  deadlines: J(logistics.bookingDeadlines(contracts, today, off)),
  overdue: J(logistics.scheduleOverdue(contracts, today, sales, dis)),
  schedule: ["28-FEB-25-25.7,30-APR-25-94.238", "1-JAN-27-1.2.3,5-XYZ-27-4,3-FEB-27-2", "", null, "x 31-dec-99-0.5 y 2-jan-00-7", "01-JAN-27-5,01-JAN-26-5"].map((s) => ({ s, want: J(logistics.parseSchedule(s)) })),
  nextDue: [["28-FEB-27-25.7,30-APR-27-94.238", 10, null], ["28-FEB-27-25.7,30-APR-27-94.238", 25.7, null], ["28-FEB-27-25.7,30-APR-27-94.238", 1000, "x"], [null, 0, "WITHIN 05-01-2027"], [null, 0, "due 5/1/0099"], [null, 0, "nothing"], ["", 0, "31.12.2026 and 1-1-2027"], ["x", 0, null]].map(([s, b, t]) => ({ s, b, t, want: J(logistics.nextDue(s, b, t)) })),
  dmy: ["4-Jun-2025", "3-Dec-26", "04-DEC-2026", " 4-Jun-2025 ", "4-Jun-25x", "4-Xyz-2025", "", null, "4-jun-0099", "123-Jun-2025", "4-Jun-205"].map((s) => ({ s, want: J(logistics.parseDmy(s)) })),
  days: [["2026-12-17", 1], ["2026-12-17", -1], ["2026-02-28", 1], ["2026-03-01", -1], ["2026-02-31", 0], ["2026-12-17", 400]].map(([d, n]) => ({ d, n, want: logistics.addDays(d, n) })),
  between: [["2026-12-10", "2026-12-17"], ["2026-12-17", "2026-12-10"], ["garbage", "2026-12-17"], ["2026-02-31", "2026-03-03"], ["04-DEC-2026", "2026-12-17"]].map(([a, b]) => ({ a, b, want: J(logistics.daysBetween(a, b)) })),
  truck: ["2026-12-27", "2026-12-26", "2026-12-25", "2026-12-20", "2026-12-18", "2026-12-19", "2027-01-02"].map((d) => ({ d, truckNeeded: logistics.truckNeededBy(d, off), bookBy: logistics.bookBy(d, off) })),
  decision: [[undefined, false], [{ FREIGHT_BASIS: "for" }, false], [{ FREIGHT_BASIS: "EX", UNIT_FREIGHT_RATE: "0.5" }, true], [{ FREIGHT_BASIS: "EX" }, true], [{ FREIGHT_BASIS: "cif" }, false], [{ FREIGHT_BASIS: "xyz" }, true], [{}, false], [undefined, true], [{ FREIGHT_BASIS: "FOR" }, true]].map(([c, r]) => ({ c: c ?? null, r, want: J(logistics.bookingDecision(c, r)) })),
};

// the collation the sorts use: ICU's own order of these strings
const words = ["b", "a", "B", "A", "\u00e9", "e", "Z", "z", "1", "-", " ", "_", "ab", "a b", "a-b", "AB", "\u00c1lpha", "alpha", "Beta", "beta", "10", "9", "2026-12-04", "2026-12-05", "", "\u00df", "ss", "\u00e4", "ae", "a\u0308"];
// truck-sheet cells that are null (the old code keeps the null: ?? and || pass over it; a later header that collapses to the same text replaces an earlier value, a null too)
const mergeNull = [
  { "REQ NO": "Q1", "PARTY NAME": null, "PROJECT NAME": "Proj8", "CANCELLATION STATUS": "pending", "REQUIREMENT DATE": "18-Dec-26", "LOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": "A-1 Road", "CONTACT PERSON NAME@NUMBER": null, "UNLOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)": null, "CONTACT PERSON NAME@NUMBER_2": "Raj@9876543210", "FO NO": null, "FO NO (USE @ IF MULTIPLE)": "FO-5", ITEMS: null, col_1: null },
  { "REQ NO": null, "PARTY NAME": "dropped" },
  { "REQ NO": "Q2", "PARTY NAME": "A", "PARTY  NAME": null, "PROJECT NAME": "Proj9", "FO NO": "", "ERP DI NO": null },
];
const reqVsFoNull = [{ b: "Q2", "FO NO": null }, { b: null, "FO NO": "X" }, { b: "Q2", "FO NO": "FO-9" }];
golden.logistics.mergeNull = mergeNull;
golden.logistics.reqVsFoNull = reqVsFoNull;
golden.logistics.requisitionsNull = J(logistics.requisitions(mergeNull, reqVsFoNull));
// ERP key fields that are JSON numbers (the old code hands them on as they are)
golden.logistics.preplanNumbers = J(logistics.preplan([{ MC_VRNO: 5, MC_SLNO: "1", ITEM_CODE: "I1", ENTITY_CODE: null, ITEM_NAME: "x" }], [{ VRNO: 5, SLNO: "1", CONTRACT_VRNO: 77 }], [{ VRNO: 77, SLNO: "1", ITEM_CODE: "I1", FREIGHT_BASIS: "FOR" }]));
golden.logistics.readyNumbers = J(logistics.readyToShip([{ DI_NO: "D1Y-1", DI_DATE: "2026-12-10", CONTRACT_NO: 77, CONTRACT_SLNO: "1", ITEM_NAME: "x" }], [{ VRNO: 77, SLNO: "1", FREIGHT_BASIS: "FOR" }], "2026-12-17", new Set()));
// Date.parse(s) in days; "fraction" where it is a time of day (not read by the Rust port)
const dateShapes = ["2026-12-04", "2026-12-4", "2026-12-1", " 2026-12-1", "2026-12-04 ", "2026-12", "2026", "2026-02-31", "2026-13-01", "2026-00-10", "2026-12-32", "0099-01-01", "+002026-12-04", "-000001-01-01", "+000000-01-01", "2026/12/04", "2026/1/4", "4/12/2026", "12/4/26", "12/4", "4-Dec-26", "4-Dec-2026", "04-DEC-2026", "04-DEC-202", "4-Dec-202", "Dec 4 2026", "Dec 4", "4 Dec", "4 Dec 26", "4 December 2026", "4-dec-99", "4-dec-49", "4-dec-50", "4-dec-00", "2026.12.04", "12.4.2026", "26-12-04", "04-12-2026", "4--Dec-2026", "4 - Dec - 2026", "(x) 2026-12-04", "2026-12-04 (c)", "garbage", "", " ", "x 2026-12-04", "2026-12-04x", "Foo 4 Dec 2026", "4 Dec 2026 foo", "1 1 1", "1-1-1", "31-31-31", "1/31/2026", "2/30/2026", "4 Dec 2026 UTC", "4 Dec 2026 Z", "4 Dec 2026 EST", "10:30", "2026-12-04T", "2026-12-04 10:30", "999999999-1-1", "275760-09-13", "275761-01-01", "Mon 4 Dec 2026", "Decx 4 2026", "4 Dec 26 26", "1 2 3 4", "2026-12-04-", "+2026-12-04"];
golden.dateDays = dateShapes.map((s) => { const ms = Date.parse(s); const d = ms / 864e5; return { s, days: Number.isNaN(ms) ? null : Number.isInteger(d) ? d : "fraction" }; });
golden.logistics.days.push(...[[" 2026-12-1", 3], ["4-Dec-26", 1], ["2026/12/04", -1], ["04-DEC-202", 1]].map(([d, n]) => ({ d, n, want: logistics.addDays(d, n) })));
golden.logistics.between.push(...[[" 2026-12-1", "2026-12-17"], ["4-Dec-26", "2026-12-17"], ["2026/12/04", "2026-12-17"], ["04-DEC-202", "2026-12-17"], ["12/4/2026", "2026-12-17"]].map(([a, b]) => ({ a, b, want: J(logistics.daysBetween(a, b)) })));
golden.collation = { words, sorted: [...words].sort((x, y) => x.localeCompare(y)) };

writeFileSync(join(here, "golden.json"), JSON.stringify(golden, null, 1) + "\n");
console.log("golden.json written");
