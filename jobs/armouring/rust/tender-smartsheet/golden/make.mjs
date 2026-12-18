// Makes golden.json: what the OLD functions give for a set of inputs. The Rust unit tests replay the same inputs
// (they are stored in the file too) and must give the same. Run it again when the old code changes:
//   MSYS_NO_PATHCONV=1 docker run --rm -v "<repo>/jobs/armouring/rust/tender-smartsheet/golden:/g" \
//     -w /app/jobs/armouring data_service-data-service node /g/make.mjs
import { writeFileSync } from "node:fs";

const lib = "/app/jobs/armouring/lib/tender";
const { coerce, loadColumns } = await import(`${lib}/sql.ts`);
const ss = await import(`${lib}/sync/smartsheet.ts`);
const { syncSmartsheetAttachments } = await import(`${lib}/smartsheet-attachments.ts`);
const mm = await import(`${lib}/mail-match.ts`);
const ip = await import(`${lib}/item-propose.ts`);
const out = {};

// ---------------------------------------------------------------- coerce, normTitle
const values = [null, "", "  ", "abc", "12", "12.5", " 1,234.56 ", "45%", "%", "1e3", "0x10", "-", "Infinity", "true", "TRUE", "Yes", "yes ", "no", true, false, 0, 1, 12.5, -3.5, 2.5, -2.5, 1e21,
  "2026-12-01", "2026-12-01T10:15:30Z", "2026-12-01T10:15:30.123456+05:30", "2026-12-01T10:15:30", "12/01/2026", "garbage", "2026-13-45", "ENQ-1", "  padded  ", "5.", ".5", "+7", "1 000", " 12 "];
out.coerce = [];
for (const t of ["text", "date", "timestamptz", "boolean", "numeric", "integer"]) {
  for (const v of values) out.coerce.push([v, t, coerce(v, t)]);
  out.coerce.push([null, t, coerce(undefined, t), "undefined"]);
}
out.coerce.push([{ a: 1 }, "text", coerce({ a: 1 }, "text")], [[1, "b"], "text", coerce([1, "b"], "text")], [{ a: 1 }, "numeric", coerce({ a: 1 }, "numeric")]);
// new Date(text): the curated spellings and a seeded shuffle of date-like pieces (V8 reads far more than ISO text)
{
  const cases = new Set(["", " ", "2026", "2026-12", "2026-12-01", "2026-12-01T10:15", "2026-12-01T10:15:30", "2026-12-01T10:15:30Z", "2026-12-01 10:15:30", "Dec 1, 2026", "12/01/2026", "2026-02-30", "2026-12-01T10:15:30-0530",
    "12/01/26 10:00 AM", "12", "2026", "2026-12-01T10:15:60Z", "2026-12-01T24:00:00Z", "2026-12-01T10:15:30.123456+05:30", "+275760-09-13T00:00:00.000Z", "+275760-09-13T00:00:00.001Z", "-000001-01-01T00:00:00Z", "Mon Dec 01 2026 10:00:00 GMT+0530 (IST)"]);
  let seed = 1;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  const toks = ["2026", "12", "01", "1", "5", "26", "99", "00", "31", "32", "2026-12-01", "Dec", "December", "Mon", "T", "Z", "UTC", "GMT", "EST", "AM", "PM", "10", "10:15", "10:15:30", "10:15:30.123", "10:15:30.1", "+05:30", "-0530", "+5", "-08:00", "+", "-", "/", ",", ".", ":", " ", "(c)", "24:00", "60", "X"];
  const seps = ["", " ", "-", "/", ",", " ", "T", ":", "."];
  while (cases.size < 700) {
    let t = "";
    for (let i = 0, k = 1 + rnd(5); i < k; i++) t += toks[rnd(toks.length)] + (i < k - 1 ? seps[rnd(seps.length)] : "");
    cases.add(t);
  }
  out.dates = [...cases].map((t) => { const d = new Date(t); return [t, Number.isNaN(d.getTime()) ? null : d.toISOString()]; });
}
// JSON.stringify(JSON.parse(text)): how the legacy column of a row is written
out.jsonNumbers = ["0.0", "12345.0", "-0", "-0.0", "1234567890123456789", "1e21", "1e-7", "123456789012345678901234567890", "0.1", "[1.0,2.50,{\"a\":3.0}]", "{\"a\":\"x\\\"y\\n\\u0001\",\"b\":1.0}", "9007199254740993", "1E3", "5e-324", "1.7976931348623157e308"].map((t) => [t, JSON.stringify(JSON.parse(t))]);
// what the old code throws for a reply with no list of columns
{
  const msg = (f) => { try { f(); return null; } catch (e) { return e.message; } };
  out.typeErrors = [];
  for (const [kind, columns] of [["undefined", undefined], ["null", null], ["other", {}], ["other", "abc"]]) {
    out.typeErrors.push(["filter", kind, msg(() => ss.tenderRecords({ columns, rows: [] }))]);
    out.typeErrors.push(["map", kind, msg(() => ss.mapRow("sales_enquiry", { columns, rows: [] }, { id: 1, cells: [] }))]);
  }
}
out.normTitle = ["  Docket   No\t(X) ", "A B", "ÀB  c", "x y", "﻿Title ", "Enquiry Date(MM-DD-YY)  (Debosmita Nath)"].map((t) => [t, ss.normTitle(t)]);

// ---------------------------------------------------------------- mapRow, upsertEnquiry, upsertItem
const cols = loadColumns();
function sheetOf(kind, extra, rows) {
  const columns = cols[kind].filter((c) => c.smartsheet_column_id).map((c) => ({ id: Number(c.smartsheet_column_id), title: c.smartsheet_title, type: c.smartsheet_type }));
  const id = (title) => {
    const c = [...columns, ...extra].find((x) => x.title === title);
    if (!c) throw new Error(`no column ${title}`);
    return c.id;
  };
  return { columns: [...columns, ...extra], rows: rows.map((r) => ({ ...r, cells: r.cells.map(([title, cell]) => (typeof title === "number" ? { columnId: title, ...cell } : { columnId: id(title), ...cell })) })) };
}
const v = (value, displayValue) => (displayValue === undefined ? { value } : { value, displayValue });
const D = "Docket No  (Debosmita Nath)";
export const salesRows = [
  { id: 1001, rowNumber: 1, createdAt: "2026-12-01T10:15:30Z", modifiedAt: "2026-12-10T08:00:00Z", cells: [
    [D, v("ENQ-1001-26", "ENQ-1001-26")], ["Column1", v(5)], ["Enquiry Status (Acc Holder)", v("Open", "Open")], ["Created By", v("deb@laser.in", "Debosmita Nath")],
    ["ENTRY Date(MM-DD-YY) (Debosmita Nath)", v("2026-12-01T10:15:30Z")], ["Enquiry Date(MM-DD-YY)  (Debosmita Nath)", v("2026-12-01")], ["Difference in Days", v(3.6, "3.6")],
    ["Party Name  (Debosmita Nath)", v("ACME Power Ltd", "ACME Power Ltd")], ["Enquiry from Email id  (Debosmita Nath)", v("buyer@acme.com", "Buyer")],
    ["Email Subject Line  (Debosmita Nath)", v("RFQ for 3C x 185 sqmm XLPE cables")], ["Account Holder", v("AH One")], ["Tender/ Purchase/Bugetary/ Laser Tender (Marketing", v("Tender")],
    ["Utility (Marketing Team)", v("WBSEDCL")], ["Interest % (Marketing Team)", v("12.5%")], ["Quotation No. (Dipankar)", v("QTN-1")], ["Quotation DateFORMAT(MM-DD-YY) (Dipankar)", v("2026-12-05T00:00:00")],
    ["Modified Date", v("2026-12-10T08:00:00Z")], ["Enquiry From Contact No.", v(9830012345, "9830012345")], ["Enquiry Forwarded To UIC", v(true)], [" Extra Col ", v("x1")],
  ] },
  { id: 1002, rowNumber: 2, modifiedAt: "2026-12-11T09:00:00Z", cells: [
    [D, v("ENQ-1002-26")], ["Enquiry Date(MM-DD-YY)  (Debosmita Nath)", v("12/01/2026")], ["Due Date (Marketing Team)", v("2026-12-20")], ["Interest % (Marketing Team)", v("abc")],
    ["Difference in Days", v("1,234.5")], ["Enquiry Forwarded To UIC", v("Yes")], ["ENTRY Date(MM-DD-YY) (Debosmita Nath)", v("garbage")], ["Modified Date", { displayValue: "2026-12-11T09:00:00Z" }],
    ["Party Name  (Debosmita Nath)", { value: null, displayValue: "Shown Party" }], ["Email Subject Line  (Debosmita Nath)", v("  ")], ["Utility (Marketing Team)", v("")],
    ["Enquiry Status (Acc Holder)", {}], [123456, v("zzz")], ["Another", { displayValue: "only shown" }], [" Extra Col ", { displayValue: null }], ["Account Holder", { value: null }],
  ] },
  { id: 1003, rowNumber: 3, cells: [["Party Name  (Debosmita Nath)", v("No Docket Ltd")]] },
  { id: 1004, rowNumber: 4, modifiedAt: "2026-12-09T00:00:00Z", cells: [
    [D, v("ENQ-1001-26")], ["Party Name  (Debosmita Nath)", v("ACME Power Limited")], ["Enquiry from Email id  (Debosmita Nath)", v("other@acme.com")], ["Enquiry From Contact No.", v("111")],
    ["Enquiry Forwarded To UIC", v(false)], ["Interest % (Marketing Team)", v(7)], ["Difference in Days", v(-2.5)], ["Email Subject Line  (Debosmita Nath)", v("second subject")],
  ] },
  { id: 1005, rowNumber: 5, cells: [[D, v("APP-OWNED-1")], ["Party Name  (Debosmita Nath)", v("Dash Owner")]] },
  { id: 1006, rowNumber: 6, cells: [[D, v("")], ["Party Name  (Debosmita Nath)", v("Empty docket")]] },
  { id: 1007, rowNumber: 7, modifiedAt: "2026-12-12T00:00:00Z", cells: [
    [D, v("ENQ-1007-26")], ["Enquiry from Email id  (Debosmita Nath)", v("someone@gmail.com")], ["Email Subject Line  (Debosmita Nath)", v("Supply of ACSR Panther conductor 2026")],
    ["Party Name  (Debosmita Nath)", v("Beta Infra")], ["Enquiry Date(MM-DD-YY)  (Debosmita Nath)", v("2026-12-08")], ["Tender/ Purchase/Bugetary/ Laser Tender (Marketing", v("  ")], ["Enquiry Forwarded To UIC", v("TRUE")],
  ] },
  { id: 1008, rowNumber: 8, cells: [[D, v(12345, "12345")], ["Utility (Marketing Team)", v("  CESC  ")]] },
];
// a title spelled with other spaces and case still maps; a title the config does not know is reported
export const salesExtra = [{ id: 9001, title: " Extra Col " }, { id: 9002, title: "Another" }];
export const itemRows = [
  { id: 5001, rowNumber: 1, modifiedAt: "2026-12-10T08:00:00Z", cells: [
    ["DOCKET NO.", v("ENQ-1001-26")], ["PARTY ITEM NAME", v("3C X 185 SQMM XLPE AL ARM CABLE 1.1KV")], ["Utility", v("WBSEDCL")], ["QTY", v(1500)], ["Unit", v("MTR")], ["freight", v("2,500.50")],
    ["GST %", v("18%")], ["PROPOSE ERP ITEM NAME @ CODE", v("3CX185 A2XFY 1.1KV @ FG001")], ["Base Date", v("2026-11-30")], ["Created By", v("deb@laser.in", "Debosmita Nath")],
    ["Created", v("2026-12-02T05:00:00Z")], ["AKSHAT G APPROVAL(BOM & LG %)", v(true)], ["SPECIAL VALUE ADITION %", v(0.05)], ["PV terms (offer / dispatch / delivery basis)", v("typed in the sheet")],
  ] },
  { id: 5002, rowNumber: 2, cells: [["DOCKET NO.", v("ENQ-1001-26")], ["PARTY ITEM NAME", v("ACSR PANTHER")], ["QTY", v("abc")], ["PROPOSE ERP ITEM NAME @ CODE", v("ACSR PANTHER @ FG777")]] },
  { id: 5003, rowNumber: 3, cells: [["PARTY ITEM NAME", v("no docket on this line")]] },
  { id: 5004, rowNumber: 4, modifiedAt: "2026-12-12T08:00:00Z", cells: [["DOCKET NO.", v("ENQ-1007-26")], ["PARTY ITEM NAME", v("ACSR Panther conductor")], ["PROPOSE ERP ITEM NAME @ CODE", v("ACSR PANTHER CONDUCTOR @ FG778")], ["QTY", v("10")]] },
];
// an app-only title that turns up in the sheet is not written: the import leaves those columns alone
export const itemExtra = [{ id: 8001, title: "PV terms (offer / dispatch / delivery basis)" }];
export const sales = () => {
  const s = sheetOf("sales_enquiry", salesExtra, salesRows);
  s.columns.find((c) => c.title === D).title = " DOCKET NO   (Debosmita Nath)";
  return s;
};
export const items = (rows = itemRows) => sheetOf("item_list", itemExtra, rows);

out.mapRow = {};
for (const [kind, sheet, write] of [["sales_enquiry", sales(), (db, m) => ss.upsertEnquiry(db, "777", m)], ["item_list", items(), (db, m) => ss.upsertItem(db, "777", "ERP 10", m)]]) {
  let sql;
  const expected = [];
  for (const row of sheet.rows) {
    const m = ss.mapRow(kind, sheet, row);
    let params;
    await write({ query: async (text, p) => ((sql = text), (params = p), { rows: [{ inserted: true }] }) }, m);
    expected.push({ ...m, params });
  }
  out.mapRow[kind] = { sheet, sql, expected };
}

// ---------------------------------------------------------------- tenderRecords, mergeByDocket, UPSERT
{
  const sheet = sales();
  const records = ss.tenderRecords(sheet);
  const blank = Object.fromEntries(Object.keys(records[0]).map((k) => [k, null]));
  const loose = [
    { ...blank, docketNumber: " D1 ", partyName: "A", emailId: "" }, { ...blank, docketNumber: "D1", partyName: "", emailId: "e@x", contactNo: "1" },
    { ...blank, docketNumber: "D1", emailId: "f@x", partyName: "B", contactNo: "2", utility: "U" }, { ...blank, docketNumber: "  ", partyName: "blank docket" }, { ...blank, partyName: "no docket" },
    { ...blank, docketNumber: "D2" },
  ];
  let sql;
  await ss.upsertSmartsheetTenders({ query: async (text) => ((sql = text), { rows: [] }) }, records);
  out.tender = { sheet, records, merged: ss.mergeByDocket(records), loose, looseMerged: ss.mergeByDocket(structuredClone(loose)), sql };
}

// ---------------------------------------------------------------- syncSmartsheetAttachments
{
  const first = ss.SMARTSHEETS[0].sheetId;
  const list = [
    { id: 9001, name: "spec.pdf", attachmentType: "FILE", parentType: "ROW", parentId: 1001, sizeInKb: 12.3, createdAt: "2026-12-01T10:00:00Z", createdBy: { email: "a@x.in", name: "A" } },
    { id: 9002, name: "Drive link", attachmentType: "GOOGLE_DRIVE", parentType: "ROW", parentId: 1001, url: "https://drive.google.com/x", createdBy: { name: "Only Name" } },
    { id: 9003, name: "in comment.docx", attachmentType: "FILE", parentType: "COMMENT", parentId: 7001, sizeInKb: 0.5 },
    { id: 9004, name: "link no url", attachmentType: "LINK", parentType: "ROW", parentId: 1004 },
    { id: 9005, name: "sheet level.pdf", attachmentType: "FILE", parentType: "SHEET", parentId: 1 },
    { id: 9006, name: "row not in app", attachmentType: "FILE", parentType: "ROW", parentId: 4444 },
    { id: 9007, name: "comment unknown", attachmentType: "FILE", parentType: "COMMENT", parentId: 7999 },
    { id: 9008, name: "comment of a sheet discussion", attachmentType: "FILE", parentType: "COMMENT", parentId: 7003 },
    { id: 9009, name: "row without docket", attachmentType: "FILE", parentType: "ROW", parentId: 1003, sizeInKb: null },
  ];
  const discussions = { data: [{ parentType: "ROW", parentId: 1002, comments: [{ id: 7001 }, { id: 7002 }] }, { parentType: "SHEET", parentId: 1, comments: [{ id: 7003 }] }, { parentType: "ROW", parentId: 1004 }], totalPages: 1 };
  const dbRows = [{ row_id: "1001", docket_no: "ENQ-1001-26", item_id: null }, { row_id: "1002", docket_no: "ENQ-1002-26", item_id: null }, { row_id: "1004", docket_no: "ENQ-1001-26", item_id: 55 }, { row_id: "1003", docket_no: "", item_id: null }];
  let rowIds;
  const inserts = [];
  const get = async (path) => {
    if (path.startsWith(`/sheets/${first}/attachments`)) return { data: list, totalPages: 1 };
    if (path.startsWith(`/sheets/${first}/discussions`)) return discussions;
    throw new Error(`Smartsheet 404 on ${path}: Not Found`);
  };
  const db = { query: async (text, p) => (/^\s*SELECT/.test(text) ? ((rowIds = p[1]), { rows: dbRows }) : (inserts.push(p), { rows: [{ inserted: inserts.length % 2 === 1 }] })) };
  out.attachments = { sheetId: first, list, discussions, dbRows, result: await syncSmartsheetAttachments(db, { get }), rowIds, inserts };
}

// ---------------------------------------------------------------- mail-match (the pairing after a refresh uses "linked" only)
{
  const k = (docket_no, email_subject, enquiry_from_email, party_name, enquiry_date = null) => ({ docket_no, email_subject, enquiry_from_email, party_name, enquiry_date });
  const known = [
    k("ENQ-1", "RFQ for 3C x 185 sqmm XLPE cables", "buyer@acme.com", "ACME Power Ltd", "2026-12-01"), k("ENQ-2", "Re: RFQ for 3C x 185 sqmm XLPE cables", "other@acme.com", "ACME Power Ltd", "2026-12-05"),
    k("ENQ-3", "Supply of ACSR Panther conductor 2026", "someone@gmail.com", "Beta Infra"), k("ENQ-4", "Supply of ACSR Panther conductor 2026", "x@gamma.co.in", "Gamma", "2026-11-01"),
    k("ENQ-5", "rfq", "buyer@acme.com", "ACME Power Ltd", "2026-12-06"), k("ENQ-6", "Requirement of HT cables for substation", "Purchase <purchase@delta.com>; second@delta.com", " Delta ", "2026-10-10"),
    k("ENQ-8", "Annual rate contract for LT cables 2026-27", "old@omega.org", " Xenon ", "2026-09-09"),
    k("ENQ-9", "first enquiry of the agent this year", "agent@trader.com", "Xenon"), k("ENQ-10", "second enquiry of the agent this year", "agent@trader.com", "Xenon"),
    k("ENQ-11", "third enquiry of the agent this year", "agent@trader.com", "Xenon"), k("ENQ-12", "fourth enquiry of the agent this year", "AGENT@TRADER.COM", "Xenon"),
    k("ENQ-13", "fifth enquiry of the agent this year", "agent@trader.com", "Yttrium"), k("ENQ-14", "one of two parties behind one sender", "half@mixed.com", "P1"), k("ENQ-15", "other of two parties behind one sender", "half@mixed.com", "P2"),
    k("ENQ-16", null, null, null), k("ENQ-17", "Tie on the date of two enquiries", "a@tie.com", "Tie", "2026-01-01"), k("ENQ-18", "Tie on the date of two enquiries", "b@tie.com", "Tie", "2026-01-01"),
  ];
  const m = (thread_id, subject, first_from, first_from_email) => ({ thread_id, subject, first_from, first_from_email });
  const mails = [
    m("t1", "RE: RFQ for 3C x 185 sqmm XLPE cables", "Buyer <buyer@acme.com>", "buyer@acme.com"), m("t2", "Fwd: FW: Supply of ACSR Panther conductor 2026!!", "S", "someone@gmail.com"),
    m("t3", "Supply of ACSR Panther conductor 2026", "O", "other@gmail.com"), m("t4", "Requirement of HT cables for substation", "New", "new.person@delta.com"),
    m("t5", "Annual rate contract for LT cables 2026-27", "Agent", "agent@trader.com"), m("t6", "Annual rate contract for LT cables 2026-27", "Half", "half@mixed.com"), m("t7", "rfq", "Buyer", "buyer@acme.com"),
    m("t8", null, null, null), m("t9", "RFQ for 3C x 185 sqmm XLPE cables", "", "Buyer@ACME.com"), m("t10", "RFQ for 3C x 185 sqmm XLPE cables", "Buyer <BUYER@acme.com>", ""),
    m("t11", "Annual rate contract for LT cables 2026-27", "New", "new@trader.com"), m("t12", " re : fw:  Tie on the date of two enquiries", "x", "z@tie.com"), m("t13", "nothing like it anywhere at all", "x", "buyer@acme.com"),
  ];
  // mail-ingest.ts rowToThread (not exported there)
  const rowToThread = (r) => ({ thread_id: r.thread_id, kind: r.kind, matched_on: String(r.matched_on ?? "").split("+").filter(Boolean), date: r.mail_date ?? "", last_updated: r.feed_updated ?? "", first_from: r.first_from ?? "",
    first_from_email: r.first_from_email ?? "", latest_from: r.latest_from ?? "", message_froms: [r.first_from ?? ""], to_details: r.to_details ?? "", cc_details: r.cc_details ?? "", subject: r.subject ?? "",
    company: r.company ?? "", msg_count: r.msg_count ?? 1, attach_names: r.attach_names ?? "", attach_links: r.attach_links ?? "", body: r.body ?? "", ocr_text: r.ocr_text ?? "" });
  const ix = mm.buildIndex(known, "2026-12-17");
  const linked = (r) => { const x = mm.matchThread(rowToThread(r), ix); return x.status === "linked" ? x.docket_no : null; };
  out.mailMatch = {
    normSubject: ["RE: Fwd: RFQ - Cables!", " re : fw:  Tie on the date", "Re:Re:RE: x", "REply: not a prefix", "Ünïcode Sübject №5", "fwd:", ""].map((s) => [s, mm.normSubject(s)]),
    emailsIn: ["Purchase <Purchase@Delta.com>; second@delta.co.in, bad@x, a.b+c%d@e-f.org.", "none here", ""].map((s) => [s, mm.emailsIn(s)]),
    known, mails: mails.map((r) => [r, linked(r)]),
  };
}

// ---------------------------------------------------------------- item-propose: attrs, explainDifference
out.attrs = ["3C X 185 SQMM XLPE AL ARM CABLE 1.1KV", "3.5 CORE 300 SQ MM", "1C x 630 sq.mm 33 KV CU XLPE UNARMOURED", "4 X 16 SQMM PVC", "2×2.5 sqmm copper", "ACSR PANTHER CONDUCTOR", "AAAC 100 SQ MM AL-59",
  "AAC ANT", "COVERED CONDUCTOR 99 SQMM 11KV", "A2XFY 3CX300 6.35/11KV", "A2XWY 3X240 SQ 19/33 K.V", "AYY 4C 25", "YY 2C X 4", "2XWY 1CX1000", "ACSR RACOON", "ACSR TARANTULLA 80", "DOG", "hot dog conductor",
  "CATERPILLAR", "ACSR ZEBRA 420 MM2", "HT XLPE CABLE 3C*400 SQR MM 22KV ARD STRIP", "LT PVC UN-ARM 3.5CX95", "UN ARM cable 16 SQ.MM.", "INSULATED CONDUCTOR AL59", "AAA 55", "ALL ALUMINIUM ALLOY CONDUCTOR", "CC 50",
  "11 kV AB cable 3x95+1x80", "1.1 KV 3 CR 50", "12CORE", "CU/XLPE 1Cx10", "WIRE ARMOURED", "", "random text", "1100V", "0.5 C 1", "003C X 0185 SQMM", "3CX2.50", "10.5/11 kv", "2 x 1.50 mm", "BEAR", "GOAT WOLF",
  "3C X 185 SQ MM", "covered  conductor", "UNARD 1C", "straße 4c 10"].map((t) => [t, ip.attrs(t)]);
out.explain = [];
for (const a of [
  ["3C X 185 SQMM XLPE AL ARM CABLE 1.1KV", "3CX185 A2XFY 1.1KV @ FG001", "3CX240 A2XWY 1.1KV @ FG002", "auto: same utility – this item text was quoted as this ERP item 3 time(s)", "WBSEDCL", 3, 1],
  ["ACSR PANTHER", "ACSR PANTHER CONDUCTOR @ A1", "ACSR PANTHER CONDUCTOR @ A2", null, null, 0, 0],
  ["2x2.5 sqmm cable", "2CX2.5 CU PVC UNARMOURED @ C1", "2CX2.5 PVC ARMOURED WIRE @ C2", "auto:   from the item description", "", 0, 2],
  ["AAAC 100 sqmm AL59", "AAAC 100 SQMM @ X", "AAAC 100 SQMM AL-59 @ Y", "manual", "CESC", 1, 0],
  ["3C 300 11KV XLPE", "3CX300 11KV XLPE STRIP ARM @ P", "3.5CX300 22KV PVC @ Q", "auto: x", null, 0, 0],
  ["ACSR ZEBRA", "ACSR MOOSE @ M", "AAAC ZEBRA @ Z", "auto:", "U", 5, 5],
  ["copper 4c 16 armoured wire", "4CX16 AL STRIP ARM @ 1", "4CX16 CU WIRE ARM @ 2", "auto: past enquiries", null, 0, 0],
]) {
  const counts = [a[5], a[6]];
  out.explain.push([a, await ip.explainDifference({ query: async () => ({ rows: [{ n: BigInt(counts.shift()) }] }) }, a[0], a[1], a[2], a[3], a[4])]);
}

// ---------------------------------------------------------------- the printed result (keys in the order daily.ts sets them)
{
  const drop = (key, value) => (key === "rows" ? undefined : value);
  const sheet = (current) => ({ read: 3, inserted: 1, updated: 1, skipped: 1, unmappedTitles: ["Extra"], maxModified: null, current });
  const run = { tender: { inserted: 2, updated: 1, skipped: 0, failed: 0, current: 4 }, enquiry: { sales_enquiry: sheet(5), item_erp11: sheet(0) }, enquiryError: undefined };
  const daily = { success: false, dryRun: true, refresh: { status: "failed" }, allocate: { status: "skipped" }, durationMs: 0 };
  daily.refresh = { status: "ok", ...run.tender, enquiry: run.enquiry, enquiryError: run.enquiryError };
  daily.attachments = { sheets: 1, listed: 2, annexed: 1, updated: 0, noDocket: 1, notes: ["a note"] };
  daily.allocate = { status: "skipped", reason: "dry run" };
  daily.success = true;
  daily.durationMs = 12;
  const failed = { success: false, dryRun: undefined, refresh: { status: "failed" }, allocate: { status: "skipped" }, durationMs: 0 };
  failed.refresh.enquiryError = "no token";
  failed.attachments = { error: "boom" };
  failed.allocate = { status: "skipped", reason: "only smartsheet" };
  failed.error = "refresh did not complete";
  out.print = { daily: JSON.stringify(daily, drop, 2), failed: JSON.stringify(failed, drop, 2) };
}

if (process.argv[1] === import.meta.filename) writeFileSync(new URL("./golden.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
