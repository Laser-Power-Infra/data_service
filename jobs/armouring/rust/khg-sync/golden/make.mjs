// Makes this crate's golden files from the OLD code. Run it again when the old code (lib/khg) changes:
//   MSYS_NO_PATHCONV=1 docker run --rm -v "<repo>/jobs/armouring/rust/khg-sync/golden:/golden" -w /app/jobs/armouring \
//     data_service-data-service node /golden/make.mjs
// It writes, beside itself:
//   sheets/<sheetId>.json    made-up reads of the seven sheets, [{tab, rows}]; rows the khg tables accept, so a real run loads them
//   edge/<sheetId>.json      more reads, of cases the tables would refuse
//   plan_load.json, plan_tracker.json, plan_tracker_edge.json    JSON.stringify of what the old planLoad / planTracker make of them
//   pure.json                [{fn, in, out}]: the old small functions on the inputs listed below
// src/tests.rs asserts the Rust gives the same, to the letter.
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const lib = (f) => import(pathToFileURL(`${process.cwd()}/lib/khg/${f}`).href);
const P = await lib("parse.ts");
const { planLoad } = await lib("sync.ts");
const T = await lib("trackers.ts");

const T1 = "1a1592fc7a160c85", T2 = "1b2592fc7a160c86", T3 = "1c3592fc7a160c87", T4 = "1d4592fc7a160c88";

// ---------------------------------------------------------------- the Capital Goods Vendor Master
const capital = [
  {
    tab: "Cable Machinery",
    rows: [
      ["S.No", "Company", "City", "State", "Phone", "Email", "Website", "Contact person", "Address", "Source", "Found via", "Added by", "Machines made", "Priority", "Status", "Remarks", "Turnover", "2026", "Phone found", "Source link", "Contact source", " Spooler "],
      ["1", "Supermac Industries Pvt. Ltd.", " Kolkata ", "West Bengal", "+91 98300 12345", "sales@supermac.example", "https://supermac.example", "R. Sen", "12 Park St", "https://indiamart.example/supermac", "Firecrawl", "Claude (contacts 13-Dec)", "CCV lines; extruders", "A – local", "Email ready", "good", "50 cr", "yes", "033-2222-1111", "IndiaMART", "HTTPS://second.example", "Yes"],
      ["2", "Zhejiang Wire Machines Co", "Hangzhou", "Zhejiang", "08012345678", "Not found", "", "", "", "IndiaMART", "", "ChatGPT", "Drawing machines", "High", "New lead", "", "", "", "", "", ""],
      ["x3", "Supermac Industries Pvt Ltd", "", "", "", "", "", "", "", "", "", "", "dup", "", "", ""],
      ["", "", "Pune", "Maharashtra"],
      ["4", "---", "Pune"],
      ["5", "Shanghai Cable Tech", "", "", "+86 21 5555 0000", "#ERROR!", "", "", "", "", "", "", "", "", "", ""],
      ["6", "Delhi Extruders", "New Delhi", "", "#ERROR!", "info@delhiext.example", "", "", "", "", "", "manual entry", "", "", "", "Not found", "", "", "+91-7912345678"],
      ["", "", ""],
      ["7", "Not found"],
      ["8", "Unknown Place Works", "Springfield", "", "12345", "", "", "", "", "", ""],
      ["007", "Seven & Sons \"Quoted\"", "Chennai", "Tamil Nadu", "", "", "", "", "line1\nline2", "ftp://not-a-url", "second source", "", "", "", "", "", "", "", "", "third source"],
    ],
  },
  {
    tab: "Screw Barrel Vendors – Excluded",
    rows: [
      ["Old S.No", "Vendor", "Location", "State/Province", "Phone found", "Email found", "Products", "Reason excluded", "Source page", "Added by"],
      ["12", "SUPERMAC INDUSTRIES PVT LTD", "Howrah", "WB", "9000000001", "alt@supermac.example", "Screws", "Too small", "https://x.example/1", "claude"],
      ["13", "Unknown Place Works", "Rajkot", "Gujarat", "", "", "Barrels", "", "IndiaMART", "ChatGPT"],
      ["", "New Barrel Co", "Rajkot", "Gujarat", "079-12345678", "", "", "", "", ""],
      ["14", "Tianjin Screw", "", "Tianjin ", "", "", "Screws", "dup of 12", "", ""],
      ["15", "Delhi Extruders", "", "Delhi", "011-4000-1111", "", "", "", "https://delhiext.example/about", ""],
    ],
  },
  { tab: "EOT Cranes", rows: [["Company", "Remarks"]] },
  { tab: "Empty Vendor Tab", rows: [] },
  { tab: "Call List – Avirup", rows: [["Company"], ["Not a vendor row"]] },
  { tab: "Trade Fairs", rows: [["Fair"], ["Wire India"]] },
  {
    tab: "Extruder Service Engineers",
    rows: [
      ["Name", "City", "State", "Current / last company", "Skills – extruder related (as stated by them)", "Experience", "Phone", "Email", "Source / profile link", "Fit for our CCV extruder job", "Remarks", "Added by"],
      ["A. Kumar", "Pune", "MH", "Supermac", "CCV screw change", "12 yrs", "08098765432", "ak@example.com", "https://linkedin.example/ak", "Good", "", ""],
      ["", "Pune"],
      [" B. Das ", "", "", "", "", "", "+91 90000 00002", "Not found", "", "", "call later", "ChatGPT via search"],
    ],
  },
  {
    tab: "Mail Log",
    rows: [
      ["S.No", "Date & time (IST)", "Company", "Sent to", "Mail type", "Sent from", "Status", "Gmail thread ID", "Reply status", "Date & time", "Notes", "Date & time"],
      ["1", "20-Oct-2026 15:51", "Supermac Industries Pvt. Ltd.", "sales@supermac.example", "RFQ – CCV Line", "purchase3@laserpowerinfra.com", "Sent", T1, "Replied 28-Oct-2026 15:15 – from sales@supermac.example", "", "", ""],
      ["2", "21-Oct-2026 9:05 IST", "Zhejiang Wire Machines Co", "z@zj.example", "RFQ - Extruder", "", "", T2, "replied", "01-Jan-2026 01:01", "", "29-Oct-2026, 10:00"],
      ["3", "", "No Thread Co", "n@x.example", "Intro – Batch 1", "p@l.example", "Failed", "", "Bounced", "", "", ""],
      ["4", "22-Oct-2026", "Dup Thread", "d@x.example", "RFQ – CCV Line", "", "", T1, "", "", ""],
      ["5", "23-Oct-2026 10:00", "", "e@x.example", "RFQ – CCV Line"],
      ["6", "bad date", "Shanghai Cable Tech", "s@sh.example", "RFQ–Spooler DIN 500", "", "Sent", T3, "not applicable", "", "", ""],
      ["7", "24-Oct-2026 11:11", "Delhi Extruders", "info@delhiext.example", "RFQ – CCV Line", "", "", T4, "Awaiting reply", "", "", ""],
      ["8", "25-Oct-2026 12:00", "Another", "a@x.example", "RFQ   CCV"],
    ],
  },
  {
    tab: "App – Requirement Site",
    rows: [
      ["Requirement", "Plant / site", "Updated on", "Updated by"],
      ["CCV Line", " Kharagpur plant ", "12-Dec-2026", "MD"],
      ["Extruder", "Polypark Dhulagori", "13-Dec-2026 10:00", ""],
      ["Spooler DIN 500", "GMD unit", "", ""],
      [" Odd one ", "somewhere else", "x", "Not found"],
      ["No site", "", "", ""],
      ["", "Kharagpur"],
    ],
  },
  {
    tab: "App – RFQ Vendors",
    rows: [
      ["Thread", "Company", "Mail type", "Our status", "Offer price", "Next action", "Remarks", "Updated on", "Updated by", "Last reminder", "Delivery", "Payment", "Item prices", "Representative"],
      [T1, "Supermac", "RFQ – CCV Line", "Offer received", "Rs. 1,08,50,000", "Negotiate", "ok", "30-Oct-2026 16:00", "Puja", "29-Oct-2026 09:00", "12 weeks", "30% advance", "Pay-off | 2 | 4,50,000 ; Take-up | 1 | 5,00,000.50; Pay-off | 3 | 1 ; bad | x | 5 ; zero | 0 | 9 ; only|two ; | 1 | 2", "Mr Sen – 9830012345"],
      ["ffffffffffffffff", "Unknown", "", "", "", "", "", "", "", "", "", "", "A | 1 | 2", ""],
      [T2, "Zhejiang", "", "Shortlisted", "abc", "", "", "", "", "", "", "", "", ""],
      [T1, "Supermac again", "", "Rejected", "5"],
    ],
  },
  {
    tab: "App – Quotations",
    rows: [
      ["Thread", "Company", "Mail type", "File", "Link", "Received", "From", "Text"],
      [` ${T1} `, "Supermac", "", "quote.pdf", "https://drive.example/q1", "31-Oct-2026 12:30", "sales@supermac.example", "Dear Sir, our offer…"],
      ["nope", "x", "", "f.pdf"],
    ],
  },
  {
    tab: "App – Vendor Contacts",
    rows: [
      ["Thread", "Company", "From", "Mail text end"],
      [T1, "Supermac", "R Sen <sales@supermac.example>", "Regards\nR Sen\n+91 98300 12345"],
      [T1, "Supermac", "dup", ""],
      ["0000", "?", "", ""],
    ],
  },
  {
    tab: "App – Pending Items",
    rows: [
      ["ID", "Pending item", "Vendor", "RFQ", "Status", "Decision / note", "Updated", "Subject", "Type", "Mail draft", "WhatsApp draft", "Send choice", "MD decision", "MD suggestion"],
      ["P1", "Reply to Supermac query", "Supermac Industries Pvt Ltd", "CCV Line", "Reminder sent 01-Nov", `Asked about voltage. Thread ${T1}.`, "01-Nov-2026 10:10", "Voltage", "Vendor asked us – we must reply", "Dear Sir, [md input: voltage?]", "Hi", "Mail only", "SEND – confirmed by MD 13-Dec-2026 10:41 – Mail only", "use 415V"],
      ["P2", "", "Nobody", "Extruder", "waiting for vendor", "⚠ Needs MD input on price", "", "", "no reply from vendor – send reminder", "", "", "mail + whatsapp", "redraft with MD suggestion: shorter", ""],
      ["X3", "bad id", "", "", "", "", "", "", "Our own work"],
      ["P4", "bad type", "", "", "", "", "", "", "Something else"],
      ["P5", "Own work item", "", "", "Done", "Thread 1ffffffffffffffa unknown", "bad", "", "Our own work", "", "", "Skip", "NO FURTHER REMINDER – MD", ""],
      ["P6", "Short row", "", "", "", "", "", "", "Our own work"],
      ["P1", "dup id", "", "", "Open", "", "", "", "Our own work"],
      ["P7", "Dropped one", "", "", "Dropped", "", "", "", "Our own work", "", "", "", "dropped – MD said so", ""],
      ["P8", "x", "", "", "", "", "", "", "Our own work", "", "", "", "APPROVED", ""],
      ["P9", "y", "", "", "", "", "", "", "Our own work", "", "", "", "unknown words", ""],
      ["P10", "z", "", "", "", "", "", "", "Our own work", "", "", "", "Sent – MD said send", ""],
      ["P11", "w", "", "", "", "", "", "", "Our own work", "", "", "", "REDRAFT please", ""],
    ],
  },
  {
    tab: "App – MD Checklist",
    rows: [
      ["ID", "Part", "Item", "Subject", "Date", "Ticked", "Ticked on", "Note"],
      ["G1", "Given by MD", "Approve crane vendor", "Cranes", "10-Dec-2026", "Yes", "11-Dec-2026 09:30", "done"],
      ["R2", "md to come back", "Decide voltage", "", "", "no", "", ""],
      ["Z3", "Given by MD", "bad id"],
      ["G4", "Other part", "x"],
      ["G5", "Given by MD", ""],
      ["G6", "Given by MD", "Ticked lower", "", "", " yes"],
      ["G7", "Given by MD", "Ticked upper", "", "", "YES – today"],
    ],
  },
  {
    tab: "App – Call Log",
    rows: [
      ["Logged", "Thread", "Company", "Contact", "Phone", "Result", "Promised", "Vendor said", "Called by", "Copied"],
      ["02-Nov-2026 11:00", T1, "Supermac", "Sen", "+91 98300 12345", "Quotation promised", "05-Nov-2026", "will send", "Avirup", "02-Nov-2026 11:05"],
      ["", T2, "Zhejiang", "", "", "call back later", "", "", "Avirup", ""],
      ["03-Nov-2026", "nope", "", "", "", "Wrong number", "", "", "Avirup"],
      ["", T1, "", "", "", "Maybe", "", "", "Avirup"],
      ["", T1, "", "", "", "Not interested", "", "", ""],
    ],
  },
  {
    tab: "App – Alerts",
    rows: [
      ["At", "Type", "Message", "Source"],
      ["04-Nov-2026 08:00", "Daily refresh", "Refreshed 42 rows", "n8n call list job"],
      ["", "", "Stop switch is ON", ""],
      ["05-Nov-2026", "x", "", ""],
    ],
  },
];

// ---------------------------------------------------------------- the six trackers
const ACT = ["Activity ID", "Gate (auto)", "Activity / Milestone", "Workstream", "Department", "Area / Zone", "Priority", "Scope / Immediate Next Step", "Responsible Person", "Vendor / Agency", "Depends On (Activity ID)", "Needs (main blocker type)", "Planned Start", "Planned Finish", "Actual Start", "Actual Finish", "Status", "Completed Qty", "Unit", "Blocker / Delay Reason", "Next Action", "Target Date for Next Action", "Source Ref (meeting topic)", "Remarks", "Confirmed by Responsible Person?", "Last Meeting Update"];
const blank = (n) => Array(n).fill("");
const expansion = [
  { tab: "Gate Master", rows: [["Gate", "Name", "Covers"], ["G1", "Land & approvals", "Land, permits"], ["G3", "Lean-to shed", ""], ["", "No code"], ["G4", "Utilities"]] },
  {
    tab: " Tracker ",
    rows: [
      ACT,
      ["G1-01", "Gate 1 – Land", "Buy land", "Civil", "Projects", "North", "High", "Sign deed", "Deepak Goel", "ABC Infra", "", "Approval", "16-Sep-26", "22-Oct-2026", "23.11.2026", "21-Nov-2026 (recd 03-Dec)", "in progress", "1,250.5", "sqm", "Rain", "Follow up", "10-Nov2026", "Topic 4", "Watch", "Yes", "Discussed 01-Dec"],
      ["G3-01", "", "Lean-to columns", "Shed", "", "", "", "", "New Person", "", "G1-01, G2-5; LF11 x-1 12", ...blank(5), "Done", ...blank(9)],
      ["G2-01", "Gate 2 – Design", "Layout drawing", ...blank(5), "Deepak Goel", ...blank(7), "Cancelled by MD", ...blank(7), "No", ""],
      ["G1-01", "", "dup id"],
      ["", "", "no id title"],
      ["", "", ""],
      ["G4-02", "Gate 4", "Shed utilities", ...blank(13), "Weird", ...blank(9)],
      ["X9", "", "No gate at all", ...blank(9), "32.13.2026", "5.6.2026 and 7.8.2026", "", "", "Blocked", "abc", ...blank(8)],
    ],
  },
  {
    tab: "Items Required",
    rows: [
      ["Item No", "Item / Requirement", "Linked Activity ID", "Specification", "Available / actual (filled by plant)", "Unit", "Required Qty", "Available Qty", "Confirmed Rate Rs", "Required By", "Procurement Status", "Expected Arrival", "Responsible Person", "Vendor / Agency", "Remarks"],
      ["I01", "Cement", "G1-01", "OPC 53", "20 bags", "bag", "1,000", "200", "₹ 350", "30-Nov-2026", "Ordered", "05-Dec-26", "Sanjay", "UltraTech", "urgent"],
      ["I01", "Sand", "G3-01", "", "", "cum", "50", ...blank(8)],
      ["", "Steel", "G9-99", "", "", "t", "5", ...blank(8)],
      ["", "Bricks", "", "", "", "nos", ...blank(9)],
      ["", "", "G1-01"],
      ["", "Gravel", ...blank(13)],
    ],
  },
  {
    tab: "Meeting Updates",
    rows: [
      ["Date", "Activity ID", "Activity", "Update", "Approve", "Approved by", "Applied on"],
      ["01-Dec-2026", "G1-01", "Buy land", "Deed signed", "TRUE", "MD", "Applied 16-Nov-2026 15:50"],
      ["02-Dec-2026", "G3-01", "", "Columns cast", " true ", "", ""],
      ["no date", "G1-01", "", "Something", "", "", ""],
      ["03-Dec-2026", "", "", "no aid"],
      ["04-Dec-2026", "SUMMARY", "Summary", "All good", "FALSE", "", "Added as MTG-12 04-Dec-2026"],
    ],
  },
  {
    tab: "Questions & Answers",
    rows: [
      ["Date Asked", "Asked By", "Activity ID (optional)", "Question – type here", "Answer (filled by Claude)", "Follow-up Answer (filled by Claude)", "Answered On"],
      ["05-Dec-2026", "MD", "G3-02", "When does shed start?", "Next week", "After rains", "06-Dec-2026"],
      ["", "Site", "", "Any blockers?", "", "", ""],
      ["07-Dec-2026", "x", "", "", "ans", "", ""],
    ],
  },
];
const building = [
  { tab: "Gate Master", rows: [["Gate", "Name"], ["G1", "Foundation"]] },
  {
    tab: "Tracker",
    rows: [
      ["Activity ID", "Gate", "Activity / milestone", "Area", "Contractor / Vendor", "Delay / Blocker Reason", "Next Action Due", "Source Ref", "Status", "Responsible Person"],
      ["B-1", "Gate 1", "Piling", "Bay A", "L&T", "", "12-Dec-2026", "Ref 1", "Completed", "Praveen"],
      ["MTG-5", "", "Meeting item", "", "", "", "", "", "On hold", "Praveen"],
    ],
  },
  { tab: "Items Required", rows: [["Item ID", "Item / service", "Related Activity ID", "Suggested type & specification (Claude – to confirm)", "Vendor / Source"], ["IT-1", "Crane hire", "B-1", "20T", "ABC Cranes"]] },
];
const extruder = [
  {
    tab: "Tracker",
    rows: [
      ["Activity ID", "Activity / Milestone", "Status", "Contractor", "Blocker / clarification", "Gate"],
      ["E1", "Screw change", "Not started", "Supermac", "Need drawing", ""],
      ["G2-07", "Trial run", "In Progress", "", "", "Gate 2 – Trials"],
      ["G2-08", "Second trial", "", "", "", "Gate 2 – Trials (rev)"],
    ],
  },
  {
    tab: "Discussion Notes",
    rows: [
      ["Note ID", "Date", "Topic", "Linked Activity / Item ID", "What was discussed / decided", "Decision status", "Owner", "Next step", "Source"],
      ["D01", "01-Nov-2026", "Screw", "E1, I01;X2", "Use bimetallic screw", "Decided", "MD", "Order", "Call"],
      ["D02", "02-Nov-2026", "Screw", "", "This SUPERSEDES  d01 fully", "", "", "", ""],
      ["D03", "sometime", "x", "", "no date", "", "", "", ""],
      ["", "03-Nov-2026", "", "", "no id"],
      ["D01", "04-Nov-2026", "dup", "", "dup note", "", "", "", ""],
    ],
  },
];
const landfill = [
  { tab: "Activities", rows: [["Activity ID", "Gate", "Activity / Milestone", "Status", "Responsible Person"], ["LF11", "Gate 1 – Filling", "GSB layer", "In Progress", "Gautam Das"], ["LF12", "Gate 1 – Filling again", "Sand layer", "", ""]] },
  { tab: "Requirements", rows: [["Activity ID", "Item / service", "Unit", "Required Qty", "Confirmed Rate Rs"], ["LF11", "GSB", "cum", "1000", "850"], ["LF11", "GSB transport", "trip", "10", "1,500"]] },
  {
    tab: "Daily Entries",
    rows: [
      ["Date", "Activity ID", "Material / service", "Cost classification", "Supplier / contractor", "Vehicle / bill reference", "Quantity", "Unit", "Rate Rs per unit", "Separate freight Rs", "Responsible Person", "Evidence link", "Remarks"],
      ["10-Nov2026", "LF11", "GSB", "Material", "XYZ", "WB12A1234", "12.5", "cum", "850", "Rs 500", "Gautam Das", "https://drive.example/e1", "ok"],
      ["11-Nov-2026", "LF11", "GSB", "", "", "", "10", "cum", "850", "", "", "", ""],
      ["12-Nov-2026", "LF99", "GSB", "", "", "", "10", "cum", "850"],
      ["13-Nov-2026", "LF11", "GSB", "", "", "", "10", "25", "850"],
      ["", "", "", ""],
      ["14-Nov-2026", "LF11", "", "", "", "", "10", "cum", "850"],
    ],
  },
  { tab: "Meeting Updates", rows: [["Date", "Activity ID", "Activity", "Update"], ["15-Nov-2026", "LF11", "GSB", "Half done"]] },
  { tab: "GSB ENTRY", rows: [["x"], ["never read"]] },
];
const wall = [
  {
    tab: "Segment Survey",
    rows: [
      ["Segment No.", "From (pillar / landmark)", "To (pillar / landmark)", "Length (m)", "Height (m)", "Side", "Wall exists today?", "Wall type", "Condition", "Foundation visible?", "Action", "Photo link", "Remarks"],
      ["1", "P1", "P2", "120.5", "2.4", "North", "Yes", "Brick", "Good", "no", "Repair", "https://p.example/1", "ok"],
      ["2", "P2", "P3", "80", "", "East", "", "", "", "", "Paint", "", ""],
      ["", "P3", "P4", ...blank(10)],
      ["3", "P4", "P5", "x"],
      ["", "", ""],
    ],
  },
  {
    tab: "Quotations",
    rows: [
      ["Vendor", "Quotation date", "Wall type", "Length quoted (m)", "Total amount (Rs)", "GST included?", "Validity (days)", "Completion time (days)", "Quotation file link", "Remarks"],
      ["Wall Co", "22-Oct-2026", "Precast", "500", "12,50,000", "Yes", "30", "45.5", "https://d.example/w1", "best"],
      ["Other Wall", "sometime in Nov", "Brick", "", "", "", "-0.4", "", "", ""],
      ["", "23-Oct-2026"],
      ["Third", ...blank(9)],
    ],
  },
  { tab: "Summary", rows: [["never read"]] },
];
const cages = [
  {
    tab: "Cage Work",
    rows: [
      ["Cage ID", "Stage", "Work Description", "Contractor", "Responsible Person", "Start Date", "Target Date", "Status", "Done Date", "Remarks", "Last Meeting Update"],
      ["A", "bed compaction", "Compact bed", "RK", "Mohit", "01-Nov-2026", "10-Nov-2026", "in progress", "", "", ""],
      ["B", "Unknown stage", "", "", "", "", "", "??", "", "", ""],
      ["MTG-3", "Cage fabrication", "Weld cage M", "RK", "Cage Person", "02-Nov-2026", "12-Nov-2026", "Done", "11-Nov-2026", "fine", "upd"],
      ["MTG-3", "", "dup", ...blank(8)],
      ["MTG-4", ...blank(6), "Cancelled", "", "", ""],
      ["", "Other"],
    ],
  },
  { tab: "Meeting Updates", rows: [["Date", "Activity ID", "Activity", "Update", "Approve", "Approved by", "Applied on"], ["20-Nov-2026", "A", "Cage A", "Compaction done", "TRUE", "MD", "Applied 21-Nov-2026 9:05"]] },
];

// Cases the khg tables would refuse (a gate with no name, a segment no that is not whole, a cage row in another sheet).
const edgeLandfill = [
  { tab: "Tracker", rows: [["Activity ID", "Activity / Milestone", "Status"], ["G1-01", "Gate from the id only", "done"], ["2026", "Number id", "on hold"]] },
  { tab: "Activities", rows: [["Activity ID", "Activity / Milestone"], ["LF1", "never read: Tracker comes first"]] },
  { tab: "Requirements", rows: [["Item / service", "Activity ID"], ["First of the two tabs", "G1-01"]] },
  { tab: "Items Required", rows: [["Item / Requirement"], ["never read"]] },
  { tab: "Cage Work", rows: [["Cage ID", "Status", "Responsible Person"], ["M", "DONE", "Not found"], ["MTG-9", "done", "Edge Person"], ["c", "", ""]] },
  { tab: "Meeting Updates", rows: [] },
  { tab: "Daily Entries", rows: [["Date", "Activity ID", "Material / service", "Quantity", "Unit", "Rate Rs per unit"], ["1.2.2026", "G1-01", "Soil", "1", "trip", "2"], ["x", "G1-01", "Soil", "1", "trip", "2"]] },
];
const edgeWall = [
  { tab: "Segment Survey", rows: [["Segment No.", "Length (m)", "Wall exists today?", "Action"], ["1.5", "-3", "yes please", "New wall"], ["2", "Rs. 1,000", "N", "new wall"]] },
  { tab: "Quotations", rows: [["Vendor", "Quotation date", "Validity (days)", "Completion time (days)", "Remarks"], ["V", "5 Mar 2026", "2.5", "-2.5", "r"], ["W", "Not found", "", "", ""]] },
];

const ids = T.TRACKER;
const sheets = { [P.CG_SHEET_ID]: capital, [ids.expansion]: expansion, [ids.building]: building, [ids.extruder]: extruder, [ids.landfill]: landfill, [ids.wall]: wall, [ids.cages]: cages };
const edge = { [ids.landfill]: edgeLandfill, [ids.wall]: edgeWall, "not-a-tracker-sheet": landfill };

const write = (name, text) => writeFileSync(`${here}/${name}`, text + "\n");
for (const [dir, set] of Object.entries({ sheets, edge })) {
  mkdirSync(`${here}/${dir}`, { recursive: true });
  for (const [id, grids] of Object.entries(set)) write(`${dir}/${id}.json`, JSON.stringify(grids, null, 1));
}
write("plan_load.json", JSON.stringify(planLoad(capital)));
const fold = (set) => Object.keys(set).reduce((plan, id) => T.planTracker(id, set[id], plan), undefined);
write("plan_tracker.json", JSON.stringify(fold(Object.fromEntries(Object.values(ids).map((id) => [id, sheets[id]])))));
write("plan_tracker_edge.json", JSON.stringify(fold(edge)));

// ---------------------------------------------------------------- the small functions
const LISTS = { REPLY_STATUS: P.REPLY_STATUS, PENDING_TYPE: P.PENDING_TYPE, PENDING_STATUS: P.PENDING_STATUS, SEND_CHOICE: P.SEND_CHOICE, CHECKLIST_PART: P.CHECKLIST_PART, CALL_RESULT: P.CALL_RESULT };
const one = {
  istTime: ["20-Oct-2026 15:51", "20-Oct-2026 17:02 IST", "12-Dec-2026", " 1-jan-2026, 9:05", "32-Foo-2026", "", null, "2026-10-20", "5-MAY-2026 7:5", "05-May-26", "١٢-Dec-2026", " 3-Mar-2026  08:30", "3-Mar-2026T08:30", "﻿4-Apr-2026 , 1:23x"],
  istDate: ["20-Oct-2026 15:51", "12-Dec-2026", "x", null],
  companyKey: ["Supermac Industries Pvt. Ltd.", "---", "Ünïcode Çø 9", ""],
  addedBy: ["Claude (contacts 13-Dec)", " chatgpt", "ChatGPT", "", null, "manual", "CLAUDE"],
  isIndiamartVirtual: ["08012345678", "+91 8012345678", "+91-07912345678", "8012345678", "9812345678", "080123456789", "079-12345678", "08012345678\n", "+918012345678"],
  phoneOf: ["08012345678", "+91 8012345678", "079-12345678", "#ERROR!", "Not Found", " +91 98300 12345 ", "", null, "# 5"],
  textOf: ["  x ", "", null, "not found", "NOT FOUND", "Not found.", "#ERROR!", "#N/A", "﻿ y  ", "ſ", "#ERROR: x", " #error"],
  isVendorTab: ["Mail Log", "App – Alerts", "App - Alerts", "Cable Machinery", "Trade Fairs", "Trade Fairs "],
  itemPrices: ["Pay-off | 2 | 4,50,000 ; Take-up | 1 | 5,00,000.50", "a|1|2;a|1|2", "x | 0 | 5", "x | -1 | 5", "x | 1e2 | 0x10", " | 1 | 2", "a|b", "", null, "a | 1 | Infinity", "a |  | 5", "a| 1 |", "a|1|2|3", "a | 1,0 | 2.5.1"],
  numberOf: ["4200000", "1,08,50,000", "Rs. 500", "₹ 1 200.50", "Rs 5", "-12.5", "12.", "abc", "", null, "1e5", "Rs.Rs.7", "R s 5", "+5", "0012", "１２", "rs 5", " 7﻿", "--5", "5Rs"],
  plantSite: ["Kharagpur plant", "POLYPARK", "Dhulagori", "GMD unit", "elsewhere", "", " ", null, "KGP"],
  threadIn: ["Thread 1a1592fc7a160c85.", "x1a1592fc7a160c85", "1a1592fc7a160c85f", "no", null, "1A1592FC7A160C85", "é1a1592fc7a160c85é", "2a1592fc7a160c85 then 1b1592fc7a160c85", "_1a1592fc7a160c85"],
  pendingStatus: ["Reminder sent 01-Nov", "reminder SENT", "open", "Waiting for vendor", "", null, "whatever", "done", " Reminder sent"],
  mdDecision: ["SEND – confirmed by MD", "Sent – MD said", "redraft with md suggestion", "REDRAFT", "no further reminder – MD", "approved", "Dropped – x", "", null, "unknown", " send", "redrafted"],
  replyOf: ["Replied 28-Oct-2026 15:15 – from x", "replied", "REPLIED 29-Oct-2026", "Bounced", "not applicable", "", null, "something", "Repliedx 1-Jan-2026", "Replied1-Jan-2026 5:06"],
  dayOf: ["16-Sep-26", "22-Oct-2026", "23.11.2026", "21-Nov-2026 (recd 03-Dec)", "10-Nov2026", "5 Mar 2026", "32.13.2026", "1.1.2026x", "x1.1.2026", "12-Foo-2026 then 3.4.2025", "", null, "2026-11-22", "7-Dec-20261", "7-Dec-202", "1-jan-26.", "recd 03-Dec", "3-Decem-26", "11-Nov-26th", "9.9.99", "123-Nov-2026", "1-Nov-26é", "01.02.2026 then 3-Mar-26", "0.0.2026", "5.012.2026"],
  timeIn: ["Applied 16-Nov-2026 15:50", "Added as MTG-12 04-Dec-2026 19:09", "04-Dec-2026", "no date 15:50", "", null, "1-Jan-2026 9:5", "1-Jan-2026 9:05:33", "23.11.2026 7:30", "at 7:30 on 2-Feb-26"],
  actStatus: ["in progress", "Done", "DONE ", "Cancelled by MD", "cancel", "Weird", "", " ", null, "not started", "On Hold", "Completed", "done.", "BLOCKED"],
};
const many = {
  countryOf: [["Zhejiang ", null, null], ["zhejiang province", null, null], [null, " +86 21", null], [null, "+91 98", null], ["West Bengal", null, null], [null, null, "New Delhi"], [null, null, null], ["Goa", "+86 1", null], ["", "", ""], ["Texas", "12", "Austin"], ["İndia", null, null], ["SHANXI", "+91 1", "Mumbai, India"]],
  enumOf: [["REPLY_STATUS", " replied "], ["PENDING_STATUS", "WAITING FOR VENDOR"], ["SEND_CHOICE", "mail + whatsapp"], ["CALL_RESULT", "Wrong number"], ["CHECKLIST_PART", "x"], ["PENDING_TYPE", "our own work"], ["PENDING_TYPE", "No reply from vendor - send reminder"], ["SEND_CHOICE", null], ["SEND_CHOICE", ""]],
};
const pure = [];
for (const [fn, inputs] of Object.entries(one)) for (const v of inputs) pure.push({ fn, in: v, out: (T[fn] ?? P[fn])(v) });
for (const [fn, inputs] of Object.entries(many)) for (const args of inputs) pure.push({ fn, in: args, out: fn === "enumOf" ? P.enumOf(LISTS[args[0]], args[1]) : P[fn](...args) });
write("pure.json", JSON.stringify(pure, null, 1));

// The old code stops on a tab that has no rows at all, where it reads the header (asserted in src/tests.rs).
for (const tab of ["Tracker", "Cage Work", "Questions & Answers"]) {
  let threw = false;
  try {
    T.planTracker(ids.building, [{ tab, rows: [] }]);
  } catch {
    threw = true;
  }
  if (!threw) throw new Error(`the old planTracker no longer stops on an empty "${tab}" tab: change tests.rs`);
}
console.log("golden files written:", pure.length, "small cases");
