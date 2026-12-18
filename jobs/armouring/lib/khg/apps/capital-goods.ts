// Capital goods purchase (Cable mfg unit new) – data shapes, the source app's hard-coded lists and its pure logic,
// ported from reference/khg-apps/capital-goods.html (docs/khg-apps-rules.md sections 6 and 7). Pure: no network, no
// sheet, no server-only import, so the app's client components and the tests can import it. The live read itself is in
// components/khg/apps/capital-goods/load.ts (lib/khg/live-read.ts). Read only: nothing here writes, sends or calls AI.

// ---- Hard-coded in the source app (reference/khg-apps/capital-goods.html), text unchanged ----
/** Mail Log "Mail type" → the RFQ name shown in the app. */
export const RFQ: Record<string, string> = { "RFQ – China: Caterpillar / Portal / Spooler": "China – Caterpillar / Portal / Spooler", "RFQ – EOT Cranes": "EOT Cranes (CCV building)", "Intro – Extruder installers": "Extruder installers (intro)", "RFQ – Geared Motor 25 HP": "Geared Motor 25 HP", "RFQ – Spooler DIN 500 (6 Nos.)": "Spooler DIN 500", "RFQ – Caterpillar + Portal Pay-off/Take-up (2+2+2)": "Caterpillar + Portal", "HV:AC": "HV test set – AC resonant", "HV:VLF": "HV test set – VLF 0.1 Hz" };
export const HVN: ReadonlySet<string> = new Set([ "HV test set – AC resonant", "HV test set – VLF 0.1 Hz" ]);
export type Spec = { subj: string; sent: string; items: string[]; note: string };
export const SPEC: Record<string, Spec> = {
  "HV test set – AC resonant": { "subj": "Enquiry – AC High Voltage Test System for HT Power Cable – Laser Power & Infra Ltd", "sent": "11 Dec 2026 (sent by Avirup from purchase3)", "items": [ "AC series resonant test system (variable inductance at 50 Hz or variable frequency), output up to about 50 kV", "HV withstand test of 11 / 22 / 33 kV XLPE cable cores (copper tape stage) and finished drums", "Lengths: 185 sq mm up to 3 km, 300 sq mm up to 2 km; test voltages as per IS 7098 (Part 2)", "Complete set: control panel, exciter transformer, reactors, divider, protections, cables", "Offer within 7 days; plant Kharagpur" ], "note": "From MD mails 11-Dec (5 + 12 vendors). NTPL already quoted – include in comparison." },
  "HV test set – VLF 0.1 Hz": { "subj": "Enquiry – VLF (0.1 Hz) AC High Voltage Test Set for 11 kV XLPE cables – Laser Power & Infra Ltd", "sent": "12 Dec 2026 (sent by Avirup from purchase3)", "items": [ "VLF AC HV test set, at least 30 kV rms (sine preferred) at 0.1 Hz, lower frequencies for higher loads", "11 kV XLPE 3-core 185 / 300 sq mm: each core at copper taping stage and finished cable", "Load about 1.5 µF per core, up to 4.5 µF with three cores", "Auto test sequence, breakdown detection, PC data logging", "Offer within 7 days; plant Kharagpur" ], "note": "From MD mail 11-Dec (14 vendors). Do not send to NTPL or Motwane." },
  "China – Caterpillar / Portal / Spooler": { "subj": "Enquiry – Caterpillar, Portal Take-up / Pay-off and Spooler (DIN 500) for cable extrusion lines", "sent": "13 Dec 2026, 11:55 AM", "items": [ "Caterpillar (belt capstan) – usable on any extruder line from 120 mm to 150 mm", "Portal type take-up and pay-off – for the same lines", "Spooler DIN 500 – wire 1.4–4 mm; strip 4 mm wide, 0.8–1.4 mm thick", "Quantity: about 2 sets of each item", "Price per set FOB China and CIF Kolkata (USD), specs, delivery, payment, warranty, installation support in India, references", "Reply by 26-Dec-2026" ], "note": "Sent to 14 China makers with email (Cable Machinery tab)." },
  "EOT Cranes (CCV building)": { "subj": "Request for Quotation – EOT Cranes, CCV Line Building, Kharagpur", "sent": "13 Dec 2026, 11:55 AM", "items": [ "Item 1: 15 T double girder EOT × 2 – Building C, 22 m span", "Item 2: 15 T double girder EOT × 1 – Building B, 16.9 m span", "Item 3: 5 T single girder EOT × 1 – Building C road-side bay, 12.318 m span", "Item 4 (optional): 7.5 T single girder, 22 m span (also quote 10 T double girder)", "IS 3177 / IS 807, M5, VFD, radio remote, DSL, overload limiter, 125% load test", "Quotes due 26-Dec-2026" ], "note": "Full RFQ: claude.ai/artifact/VxJESmQsmSfVMt7qxXSQ3C. Sent to 5 Indian crane makers with email; China crane makers not sent." },
  "Extruder installers (intro)": { "subj": "Introduction requested – extruder line installation and commissioning", "sent": "13 Dec 2026, 11:56 AM", "items": [ "Profile and location", "Extruder installation / repair experience (sizes, makes, cable / CCV lines)", "Team and availability at Kharagpur", "Indicative rates", "Contact person and mobile", "Reply by 20-Dec-2026" ], "note": "24 mailed; 6 more by WhatsApp (Urgent WhatsApp sheet U403–U408); 50 with no contact yet." },
  "Geared Motor 25 HP": { "subj": "Enquiry – 25 HP Inline Helical Geared Motor", "sent": "20–21 Oct 2026", "items": [ "Inline helical geared motor, 25 HP (18.5 kW), 4-pole, 415 V, 3-phase, IE3", "Motor mounting: IEC B5 flange on gearbox input", "Output speed: about 83 rpm", "Quantity: 40–50 units a year", "Quote with model, ratio, service factor, price, GST, freight to Dhulagarh, delivery, payment terms, warranty" ], "note": "Spec as given in the process brief and the vendors' replies; the purchase3 copy of this mail is not readable from here." },
  "Spooler DIN 500": { "subj": "Enquiry – Standalone Spooler for DIN 500 Spools, Qty 6 Nos.", "sent": "21 Oct 2026, 5:38 PM", "items": [ "Type: standalone pintle-type spooler, for rewinding (not inline)", "Spool: DIN 500 (500 mm flange), load up to about 200 kg", "Material: steel wire, steel strip and aluminium wire", "Line speed: vendor's standard, to be stated", "Quantity: 6 Nos.", "Quote with model, motor kW, max speed, traverse type, tension control, price, GST, freight to Dhulagarh, delivery, payment terms, warranty, installations in India, catalogue" ], "note": "From the RFQ text quoted in a vendor reply." },
  "Caterpillar + Portal": { "subj": "Enquiry – Caterpillar Haul-offs with Portal Pay-offs & Take-ups for Sheathing Line", "sent": "21 Oct 2026, 5:44 PM", "items": [ "Caterpillar haul-off, 2 Nos. (one on pay-off side, one on take-up side): cable dia 20–120 mm, pull about 2,500–3,000 kgf, belt contact about 3 m, max 30 m/min, pneumatic clamping with even pressure, AC motor + VFD synced with extruder", "Portal (shaftless) pay-off, 2 Nos.: drum flange up to 2,600 mm, drum weight up to 5 t", "Portal (shaftless) take-up with motorised traverse, 2 Nos.: drum flange up to 3,000 mm, drum weight up to 6 t", "For inner and outer sheath extrusion line", "Quote item-wise with model, motor kW, pulling force, speed, price, GST, freight to Dhulagarh, delivery, payment terms, warranty, installations in India, catalogue and GA drawings" ], "note": "From the RFQ text quoted in a vendor reply." },
};
export const RFQD: Record<string, string> = {
  "HV test set – AC resonant": "AC series resonant HV test system for HT XLPE cable (up to about 50 kV), Kharagpur",
  "HV test set – VLF 0.1 Hz": "VLF 0.1 Hz AC HV test set (≥30 kV) for 11 kV in-process checks, Kharagpur",
  "China – Caterpillar / Portal / Spooler": "China makers: caterpillar, portal take-up / pay-off, spooler – about 2 sets each",
  "EOT Cranes (CCV building)": "4 EOT cranes for CCV Line Building, Kharagpur (3 firm + 1 optional)",
  "Extruder installers (intro)": "Introduction request to extruder installation / repair firms and engineers",
  "Geared Motor 25 HP": "25 HP inline helical, IEC B5, IE3, about 83 rpm, 40–50 a year",
  "Spooler DIN 500": "DIN 500 spooler, 6 Nos.",
  "Caterpillar + Portal": "Caterpillar haul-off + portal pay-off / take-up (2+2+2)",
};
export const ST: readonly string[] = [ "Awaiting reply", "Query – our reply due", "Replied – no offer", "Offer received", "Under evaluation", "Shortlisted", "Negotiation", "PO placed", "Regret", "Not suitable", "Mail failed", "Query dropped", "Answered – reply sent", "RFQ not sent yet", "Not sent – MD said no" ];
export const NS: ReadonlySet<string> = new Set([ "RFQ not sent yet", "Not sent – MD said no" ]);
export const PST: readonly string[] = [ "Open", "In progress", "Waiting for MD", "Done", "Dropped" ];
export const OFFER: ReadonlySet<string> = new Set([ "Offer received", "Under evaluation", "Shortlisted", "Negotiation", "PO placed" ]);
export const SC: readonly string[] = [ "Not decided", "Mail only", "WhatsApp only", "Mail + WhatsApp", "Skip" ];
export type PType = "reply" | "remind" | "own";
export const PT: readonly (readonly [PType, string, string])[] = [ [ "reply", "Vendor asked us – we must reply", "" ], [ "remind", "No reply from vendor – send reminder", "" ], [ "own", "Our own work", "" ] ];
export const PCOL: readonly string[] = [ "#d93025", "#1a73e8", "#188038", "#e37400", "#8430ce", "#00838f", "#c2185b", "#5d4037", "#3949ab", "#7cb342", "#f4511e", "#00897b", "#6d4c41", "#ad1457", "#0277bd", "#558b2f" ];
export const PSYM: Record<string, string> = { "Premium": "", "MGM": "", "Altra": "", "Supertec": "", "Sai Extrumech": "", "Sokhi": "", "U.B.R": "", "Electro Dies": "" };
export const BASE: readonly string[] = [ "Cable Machinery", "Geared Motors", "Spoolers – DIN 500", "EOT Cranes", "PEB Shed Vendors – Lean-to", "Civil Contractors – Kharagpur", "Electrical Construction Contractors", "Email Found – Batch 2", "No Email – 72", "Call List – Avirup", "Cable Machinery – Excluded", "Geared Motors – Excluded" ];
export const SITES: readonly string[] = [ "Kharagpur", "Dhulagarh – Polypark (Kanduah)", "GMD" ];
export type Item = { n: string; t: string; g?: string; f?: string; rfq?: string; ic?: string; c?: string; cs?: 1; dist?: 1; d?: string; ref?: 1 };
export const ITEMS: readonly Item[] = [
  { "n": "25 HP inline helical geared motor", "t": "Geared Motors", "g": "parts", "rfq": "Geared Motor 25 HP", "ic": "", "c": "#2f6fd6" },
  { "n": "Spooler DIN 500 (standalone)", "t": "Spoolers – DIN 500", "g": "cable", "rfq": "Spooler DIN 500", "ic": "", "c": "#8a3ffc" },
  { "n": "Spooler (cable machinery makers)", "t": "Cable Machinery", "f": "Spooler", "g": "cable", "rfq": "Spooler DIN 500", "ic": "", "c": "#a56eff" },
  { "n": "Take-up (incl. portal take-up)", "t": "Cable Machinery", "f": "Take-up", "g": "cable", "rfq": "Caterpillar + Portal", "ic": "TU", "c": "#0f9d8a" },
  { "n": "Pay-off (incl. portal pay-off)", "t": "Cable Machinery", "f": "Pay-off", "g": "cable", "rfq": "Caterpillar + Portal", "ic": "PO", "c": "#12a150" },
  { "n": "Cable and conductor machinery (all)", "t": "Cable Machinery", "g": "cable", "ic": "", "c": "#5b6b7a" },
  { "n": "EOT cranes", "t": "EOT Cranes", "g": "plant", "ic": "", "c": "#e8a000" },
  { "n": "PEB shed (lean-to)", "t": "PEB Shed Vendors – Lean-to", "g": "plant", "ic": "PEB", "c": "#d2601a" },
  { "n": "Civil contractors, Kharagpur", "t": "Civil Contractors – Kharagpur", "g": "plant", "ic": "", "c": "#a0522d" },
  { "n": "Electrical construction contractors", "t": "Electrical Construction Contractors", "g": "plant", "ic": "", "c": "#c9a100" },
  { "n": "Extruder service engineers", "t": "Extruder Service Engineers", "g": "svc", "ic": "", "c": "#9c2f6b", "cs": 1 },
  { "n": "Extruder assembly vendors", "t": "Extruder Repair Vendors", "g": "svc", "ic": "", "c": "#455a64", "cs": 1 },
  { "n": "Precast boundary wall vendors", "t": "Precast Boundary Wall Vendors", "g": "plant", "ic": "", "c": "#6d4c41", "cs": 1, "dist": 1, "d": "Precast RCC compound wall makers – Kharagpur, West Bengal, Odisha, Jharkhand first · RFQ mailed 13-Dec, reply by 23-Dec" },
  { "n": "Drum twisters", "t": "Drum Twisters", "ic": "", "c": "#3949ab", "g": "cable" },
  { "n": "Cable stranding machines", "t": "Cable Stranding Machines", "ic": "", "c": "#00838f", "g": "cable" },
  { "n": "Cable taping machines", "t": "Cable Taping Machines", "ic": "", "c": "#6a1b9a", "g": "cable" },
  { "n": "Spark and diameter testers", "t": "Cable Spark and Diameter Testers", "ic": "", "c": "#c62828", "g": "cable" },
  { "n": "HV test set – AC resonant", "t": "HV Test Set – AC Resonant", "ic": "HV", "c": "#b71c1c", "g": "cable", "d": "AC series resonant test system for HT XLPE cable (11/22/33 kV), Kharagpur · RFQ list from MD mail 11-Dec · NTPL already quoted" },
  { "n": "HV test set – VLF 0.1 Hz", "t": "HV Test Set – VLF 0.1 Hz", "ic": "VLF", "c": "#880e4f", "g": "cable", "d": "VLF 0.1 Hz AC HV test set for 11 kV in-process checks, Kharagpur · RFQ list from MD mail 11-Dec · not to NTPL / Motwane" },
  { "n": "Extruder screw barrels", "t": "Extruder Screw Barrels", "ic": "", "c": "#37474f", "g": "parts" },
  { "n": "Extruder barrel heaters", "t": "Extruder Barrel Heaters", "ic": "", "c": "#e65100", "g": "parts" },
  { "n": "Ready precast drain vendors", "t": "Ready Drain Vendors", "ic": "", "c": "#0277bd", "g": "plant" },
  { "n": "Trade fairs (exhibitor lists)", "t": "Trade Fairs", "ic": "", "c": "#795548", "g": "ref", "ref": 1 },
];
export const GROUPS: readonly (readonly [string, string])[] = [ [ "cable", "Cable machinery" ], [ "parts", "Extruder parts" ], [ "plant", "Plant and building" ], [ "svc", "Service vendors" ], [ "ref", "Reference" ], [ "new", "New tabs (added in the sheet)" ] ];
export const WA_SENT: readonly string[] = [ "chadha", "swadhas", "modern extrusion", "kishor mhadeshwar", "badal mechanic", "terbopower" ];
export type CStat = "mail" | "wa" | "ph" | "no";
export const CSN: Record<CStat, string> = { "mail": "Mailed", "wa": "WhatsApp sent", "ph": "Phone only – not contacted", "no": "No contact found" };
export const CSC: Record<CStat, string> = { "mail": "#1f8a4c", "wa": "#128c7e", "ph": "#c77700", "no": "#8a8f98" };
const WB = /bengal|kolkata|calcutta|howrah|hooghly|hugli|kharagpur|durgapur|asansol|siliguri|medinipur|midnapore|haldia|burdwan|bardhaman|24 pargana|barasat|dankuni|uluberia|salt lake|serampore|dhulagarh|sankrail|kalyani|bally|liluah|belur|baruipur|bankura|purulia|nadia|malda/i;
const IN = /india|maharashtra|gujarat|delhi|ncr|haryana|punjab|rajasthan|uttar pradesh|\bup\b|madhya pradesh|\bmp\b|tamil nadu|karnataka|kerala|telangana|andhra|odisha|orissa|bihar|jharkhand|assam|chhattisgarh|uttarakhand|himachal|goa|mumbai|pune|ahmedabad|vadodara|surat|rajkot|faridabad|gurgaon|gurugram|noida|ghaziabad|ludhiana|jaipur|chennai|coimbatore|bengaluru|bangalore|hyderabad|nagpur|nashik|aurangabad|sambhajinagar|indore|bhopal|lucknow|kanpur|ranchi|jamshedpur|bhubaneswar|cuttack|patna|guwahati|thane|silvassa|daman|vapi|ankleshwar|sonipat|bahadurgarh|kolhapur/i;
const ABROAD = /china|chinese|shanghai|jiangsu|zhejiang|guangdong|shandong|hebei|tianjin|beijing|wuxi|suzhou|germany|italy|austria|switzerland|turkey|taiwan|korea|japan|usa|united states|\buk\b|united kingdom|spain|france|finland|uae|dubai|vietnam|thailand|malaysia|singapore/i;
export type Zone = "wb" | "in" | "out" | "unk";
export const ZN: Record<Zone, string> = { "wb": "West Bengal", "in": "India, outside Bengal", "out": "Outside India", "unk": "Location not known" };
export const ZS: Record<Zone, string> = { "wb": "Bengal", "in": "India (outside Bengal)", "out": "Outside India", "unk": "Location unknown" };
export type DBand = "d50" | "d100" | "d300" | "dfar" | "dunk";
export const DN: Record<DBand, string> = { "d50": "Within 50 km", "d100": "51–100 km", "d300": "101–300 km", "dfar": "Over 300 km", "dunk": "Distance not known" };
export const GPT_ALL = "You are a vendor-search assistant for Laser Power & Infra, power cable and conductor manufacturer at Dhulagarh, Howrah, West Bengal, India.\n\nSHEET TO POPULATE: \"Capital Goods Vendor Master\"\nhttps://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit\nFirst open the sheet and read the vendors already listed in each tab below. Do NOT repeat any company that is already there (match on company name, website or phone).\n\nTASK: For EACH category below, search the web and find NEW real vendors. Aim for 10–15 new vendors per category (India first, Eastern India / West Bengal on top; China only where marked).\n\nWHERE TO SEARCH: company websites, IndiaMART, TradeIndia, ExportersIndia, JustDial, Made-in-China, Alibaba (China only), LinkedIn company pages, industry associations (IEEMA, AIGMA, CII directories), trade fair exhibitor lists (Wire & Cable India, IEEMA Elecrama).\n\nCATEGORIES (tab name → exact columns, in this order):\n\n1. Tab \"Cable Machinery\" (cable plant machines: pay-off, take-up, caterpillar/capstan, spooler, extrusion lines; India + China)\n   S.No | Company | City | State | Machines made | Phone | Email | Website | Source | Spooler | Take-up | Pay-off | Machine evidence | Background check | Added by\n   (Spooler / Take-up / Pay-off = Yes / No / Not stated. Machine evidence = page link that shows the machine.)\n\n2. Tab \"Spoolers – DIN 500\" (DIN 500 / 630 spoolers for wire & cable)\n   S.No | Company | City | Region | Product listed | Listed price (INR) | Phone | Source | Email | Website | Address | Contact source | Added by\n   (Region = Bengal / India (outside Bengal) / Outside India.)\n\n3. Tab \"Geared Motors\" (25 HP / 18.5 kW helical & inline helical geared motors, IEC B5/B14 input)\n   S.No | Company | City | State | Type | Products / brands | IEC B5/B14 input | Inline helical | Max kW | Phone | Email | Website | Source | Priority | Remarks | Added by\n   (Type = Manufacturer / Dealer / Distributor. Priority = High / Medium / Low.)\n\n4. Tab \"EOT Cranes\"\n   S.No | Company | City | What they make (as stated) | Phone | Email | Website | Source | Found via | Priority | Status | Remarks | Added by\n   (Status = \"New lead\".)\n\n5. Tab \"PEB Shed Vendors – Lean-to\" (pre-engineered building / lean-to shed)\n   S.No | Company | City | Eastern India presence | Phone | Email | Website | Source | Found via | Priority | Status | Remarks | Added by\n\n6. Tab \"Civil Contractors – Kharagpur\" (industrial civil contractors near Kharagpur / Paschim Medinipur)\n   S.No | Company | City | What they do | Phone | Email | Website | Source | Found via | Priority | Status | Remarks | Added by\n\n7. Tab \"Electrical Construction Contractors\" (licensed electrical contractors with factory / industrial work, West Bengal)\n   S.No | Company | City | Licence (as stated) | Industrial / factory experience | Phone | Email | Website | Source | Found via | Priority | Status | Remarks | Added by\n\n8. Tab \"Extruder Repair Vendors\" (extruder assembly / repair / overhaul, screw-barrel refurbishing, gearbox repair, rewinding of cable-machine motors)\n   Company | City | State | Services | Contact person | Phone | Email | Website | Source | Remarks | Service category | Added by\n\nRULES\n- Only real companies you actually found on a web page. Never invent phone numbers, emails or names.\n- \"Source\" = the exact URL where you found the vendor (one link per vendor). \"Found via\" = site name (e.g. IndiaMART, LinkedIn, company website).\n- If a field is not found, write \"Not found\". Do not guess.\n- Phone: mobile as +91 XXXXX XXXXX; mark landlines as (L). Skip IndiaMART masked/virtual numbers.\n- Leave S.No blank (keep the column so the paste lines up); we number it.\n- No duplicates within your answer or against the sheet.\n- Last column \"Added by\" = \"ChatGPT\" in every row you return.\n- Do NOT write into the sheet yourself. Only give the tables; we paste them in.\n\nOUTPUT\n- One table per tab, headed with the exact tab name.\n- Columns exactly as listed above, same order, so each table can be pasted straight into that tab.\n- After all tables, one line per tab: \"<tab name>: <n> new vendors\".";
export const GPT_SV = "You are helping the purchase team of Laser Power & Infra Ltd, a power cable and conductor manufacturer at Dhulagarh, Howrah, West Bengal, India.\n\nTASK\nSearch the web and find vendors who can ASSEMBLE, REPAIR, OVERHAUL or RECONDITION CABLE EXTRUDERS (wire and cable extrusion lines): screw and barrel, gearbox, heaters, panels and drives, and complete line erection and commissioning.\n\nWHERE TO SEARCH\n1. IndiaMART and TradeIndia listings (\"extruder repair\", \"extruder machine repairing service\", \"extruder gearbox repair\", \"screw barrel repair\", \"extrusion line erection and commissioning\").\n2. Service partners and former service engineers of extruder makers (Rosendahl, Maillefer, Troester, Supermac, Sai Extrumech, Royle, Sarvasv and others).\n3. Local workshops in cable hubs: Kolkata/Howrah (first priority), Ahmedabad, Vadodara, Faridabad/Delhi NCR, Pune, Mumbai.\n4. LinkedIn wire & cable and plastics extrusion groups; association and exhibitor lists: Wire Association India, IEEMA, AIPMA, Wire & Cable India, Plastindia.\n\nGIVE THE RESULT AS A TABLE WITH EXACTLY THESE 11 COLUMNS, IN THIS ORDER\n| Company | City | State | Services | Contact person | Phone | Email | Website | Source | Remarks | Service category |\n\nCOLUMN RULES\n- Company: full registered or trading name.\n- City / State: from the listing or the website. For a vendor outside India, put the country in State.\n- Services: one short line on what they do on extruders.\n- Contact person: name and designation if shown, otherwise write \"Not found\".\n- Phone: a 10-digit mobile with +91 if available, else the landline with STD code. Write \"Not found\" if there is none. Do NOT invent numbers.\n- Email: exactly as shown on the source page, else leave blank.\n- Website: the company's own site (https://...), else blank.\n- Source: the exact page URL where you found the vendor (IndiaMART, TradeIndia, website, LinkedIn, exhibitor list).\n- Remarks: anything useful, e.g. \"cable extruder experience confirmed\", \"mainly plastic film extruders\", \"Kolkata – can visit plant\".\n- Service category: always write \"Extruder assembly / repair\".\n\nQUALITY RULES\n- Give at least 15 vendors. Put West Bengal (Kolkata/Howrah) vendors first, then the rest of India, then outside India.\n- Every row must have a working Source URL. Do not list a vendor you cannot verify on a real web page.\n- Skip these, which we already have: K.G Enterprise, Terbopower, Sreebangi Automation, Sumit Engineering Works, Khusi Industries, Chadha Engineers, Avni Engineering, Shree Gajanan Engineering, SB Industries, Gurukrupa Engineering, Coras Engineering.\n- Output only the table, so it can be pasted straight into Google Sheets.";
export const GPT_VERIFY = "You are a vendor-research assistant for Laser Power & Infra Ltd, a power cable and conductor manufacturer in West Bengal, India (plants at Dhulagarh, Howrah and Kharagpur).\n\nSHEET: \"Capital Goods Vendor Master\"\nhttps://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit\n\nWHY THIS UPDATE\nOur purchase team phoned vendors from this sheet and many said \"this is not our item\". The earlier search added companies only because a directory (JustDial, IndiaMART category page, trade-fair list) put them under a broad heading like \"cable machinery\". Many of them actually make wire-drawing machines, dies, general fabrication, or only trade. That is not good enough. From now on a vendor goes in only if we can SEE that they make the exact item.\n\nWHAT WE BUY (the exact items)\n- Caterpillar / belt haul-off (capstan) for cable extrusion / sheathing lines, cable dia 20–120 mm\n- Portal (gantry) pay-off and portal take-up for cable drums (flange up to 2600–3000 mm)\n- Spooler for DIN 500 spools (wire / strip rewinding)\n- Other tabs: only the item named in that tab (e.g. geared motors, EOT cranes, HV test sets)\n\nSTEP 1 – CHECK EVERY EXISTING ROW (most important)\nFor each company already in tab \"Cable Machinery\" (and any other tab I name):\n1. Open the company's OWN website (or its own product page on IndiaMART / TradeIndia / Made-in-China, not a category or city listing).\n2. Look for a product page, photo, catalogue or data sheet that shows THEM making the exact item (caterpillar, portal pay-off, portal take-up, DIN 500 spooler).\n3. Give a verdict:\n   - \"Verified – makes <item>\" + the product page link\n   - \"Not their item – they make <what they really make>\" + the link that shows it\n   - \"Trader / dealer only\" + link\n   - \"Unclear – no product page found\"\n4. Also read the \"Call Log\" tab of this second sheet; any company our team marked \"Not their item\" is final – mark it \"Not their item (confirmed by phone)\":\n   https://docs.google.com/spreadsheets/d/174Ba3ki1kPju6G8zBIA8-RZ122hPlJAaRmjjsZFPN2I/edit\n\nSTEP 2 – FIND NEW VENDORS (only after Step 1)\nFind up to 15 NEW real manufacturers of the exact items above (India first, Eastern India on top; China only if I ask). Do not repeat anyone already in the sheet (match on name, website, phone or email).\n\nSTRICT RULES (both steps)\n- A company counts ONLY if its own product page / catalogue / photo shows the exact item. A directory heading, a city listing, a trade-fair exhibitor list, or the word \"cable machinery\" alone is NOT evidence.\n- Wire-drawing machine makers, die makers, general fabricators, motor/gearbox sellers and pure traders are NOT cable-line machinery makers unless their own page shows the exact item.\n- Never invent a company, phone number, email, person or link. If something is not found, write \"Not found\".\n- Phone: +91 XXXXX XXXXX for mobiles; mark landlines (L). Skip IndiaMART virtual numbers (they start 080 / 079 and forward calls).\n- Copy emails exactly as written on the vendor's page.\n- Every row you add or check must carry one evidence link that opens to the product itself.\n\nHOW TO GIVE THE RESULT\nIf you can edit the sheet: in tab \"Cable Machinery\" write the verdict in column N \"Background check\", the evidence link in column M \"Machine evidence\", correct columns J–L (Spooler / Take-up / Pay-off = Yes / No / Not stated), and put \"ChatGPT – verified\" in column O \"Added by\". Do NOT delete any row. Add new vendors at the bottom with the same columns.\nIf you cannot edit the sheet: return two tables I can paste.\n  Table 1 \"Check of existing rows\": Company | Verdict | What they really make | Evidence link | Spooler | Take-up | Pay-off | Caterpillar\n  Table 2 \"New vendors\" in the tab's column order: S.No (blank) | Company | City | State | Machines made | Phone | Email | Website | Source | Spooler | Take-up | Pay-off | Machine evidence | Background check | Added by (= ChatGPT)\nEnd with one line: \"Checked: <n> (verified <n>, not their item <n>, trader <n>, unclear <n>). New: <n>.\"\n";
/** The ChatGPT commands screen: title and the text to copy. */
export const GPTS: readonly { t: string; x: string }[] = [
  { t: "NEW 14-Dec – Verify vendors first (removes \"not their item\" companies), then find new ones – USE THIS", x: GPT_VERIFY },
  { t: "1. All vendor tabs – find new vendors (old – use only after the verify command)", x: GPT_ALL },
  { t: "2. China cable machinery makers (pay-off, take-up, caterpillar, spooler)", x: "You are a vendor-search assistant for Laser Power & Infra, a power cable and conductor manufacturer in West Bengal, India.\n\nSHEET: \"Capital Goods Vendor Master\", tab \"Cable Machinery\"\nhttps://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit\nFirst read the China companies already listed in that tab. Do NOT repeat any company already there (match on company name, website or email).\n\nTASK: Find NEW real China manufacturers (not traders) of these cable-plant machines: pay-off / portal pay-off, take-up, caterpillar (haul-off), cutter-puller, spooler / bobbin take-up (DIN 500 / DIN 630), and extrusion line accessories. Aim for 15 to 20 new companies. Also fill any missing details for the China companies already in the tab, but show those in a separate table titled \"Updates to existing\".\n\nWHERE TO SEARCH: company websites, Made-in-China, Alibaba, Global Sources, Wire & Cable China exhibitor lists, Wire Düsseldorf exhibitor lists, LinkedIn company pages.\n\nCOLUMNS (in this exact order):\nS.No | Company | City | State (write Province) | Machines made | Phone | Email | Website | Source | Spooler | Take-up | Pay-off | Machine evidence | Background check | Added by\n(Spooler / Take-up / Pay-off = Yes / No / Not stated. Machine evidence = page link that shows the machine. Added by = ChatGPT.)\n\nRULES\n- Only real companies you actually found on a web page. Never invent phone numbers, emails or names.\n- Source = exact URL where you found the company, one link per company.\n- If a field is not found, write \"Not found\". Do not guess.\n- Phone format: +86 followed by the number. WhatsApp number if shown, mark it (WA).\n- Leave S.No blank.\n- Prefer companies that show an export email address and photos of the machine.\n- No duplicates within your answer or against the sheet.\n\nOUTPUT\n- One table \"New China vendors\" and one table \"Updates to existing\", columns exactly as above, ready to paste into the tab.\n- After the tables, one line: \"New: <n>, updated: <n>\".\n" },
  { t: "3. China / overseas EOT crane makers", x: "You are a vendor-search assistant for Laser Power & Infra, a power cable and conductor manufacturer in West Bengal, India.\n\nSHEET: \"Capital Goods Vendor Master\", tab \"EOT Cranes\"\nhttps://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit\nFirst read the companies already listed in that tab. Do NOT repeat any company already there (match on company name, website or email).\n\nTASK: Find NEW real manufacturers (not traders) of EOT / overhead travelling cranes, single and double girder, 5 T, 7.5 T and 15 T, with VFD, overload limiter and radio remote, who export to India. Search China first (aim for 15 to 20 companies), then Taiwan, Korea and Europe (about 5 more). Show China companies first.\n\nWHERE TO SEARCH: company websites, Made-in-China, Alibaba, Global Sources, LinkedIn company pages, exhibitor lists of Bauma and Hannover Messe, and export references in India.\n\nCOLUMNS (in this exact order):\nS.No | Company | City | What they make (as stated) | Phone | Email | Website | Source | Found via | Priority | Status | Remarks | Added by\n(Status = \"New lead\". Priority = High / Medium / Low. Remarks = country, any India installations, and whether they show 5 T / 7.5 T / 15 T. Added by = ChatGPT.)\n\nRULES\n- Only real companies you actually found on a web page. Never invent phone numbers, emails or names.\n- Source = exact URL where you found the company, one link per company. Found via = site name.\n- If a field is not found, write \"Not found\". Do not guess.\n- Phone: international format, WhatsApp number marked (WA).\n- Leave S.No blank.\n- No duplicates within your answer or against the sheet.\n\nOUTPUT\n- One table titled \"EOT Cranes\", columns exactly as above, ready to paste into the tab.\n- After the table, one line: \"New: <n> (China <n>, others <n>)\".\n" },
  { t: "4. Note about the renamed tab (paste after command 1 if ChatGPT asks for \"Service Vendors\")", x: "Update: the tab named \"Service Vendors\" has been renamed to \"Extruder Repair Vendors\" in the Capital Goods Vendor Master sheet. Use the new name \"Extruder Repair Vendors\" as the tab heading for that table. The columns stay exactly the same, and the \"Added by\" column should say \"ChatGPT\" for every row you return.\n" },
  { t: "5. Contacts for the 50 people / firms still with no email or mobile", x: "You are helping the purchase team of Laser Power & Infra Ltd (power cable manufacturer, West Bengal, India).\n\nSHEET: \"Capital Goods Vendor Master\"\nhttps://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit\n\nTASK\nFor each firm and person listed below, find a working EMAIL and/or MOBILE number from a real public web page (company website contact page, IndiaMART / TradeIndia / JustDial contact details, LinkedIn contact info or company page, Facebook page, Google Business listing, association or exhibitor lists).\n\nIF YOU CAN EDIT THE SHEET\n- Part A firms are in tab \"Extruder Repair Vendors\" (Phone = column F, Email = column G, Added by = column L).\n- Part B engineers are in tab \"Extruder Service Engineers\" (Phone = column G, Email = column H, Added by = column L).\n- Fill ONLY empty or \"Not found\" Phone / Email cells of these rows. Do not change any other cell, row or tab.\n- In the Added by cell of each row you filled, add \"; contacts ChatGPT\".\nIF YOU CANNOT EDIT THE SHEET, return the table below instead.\n\nRULES\n- Never invent or guess an email or phone. If you cannot see it on a real page, write \"Not found\".\n- Do not use IndiaMART call-forward numbers (080xxxxxxxx / 079xxxxxxxx). Give real mobiles as +91 XXXXX XXXXX; mark landlines (L) and WhatsApp (WA).\n- Source = the exact URL where you saw the email or phone.\n- One row per name below, same order, even if nothing is found.\n\nOUTPUT TABLE (paste-ready for Google Sheets):\n| Name | Company | City | Phone | Email | Website | Source | Added by |\n(Added by = ChatGPT in every row.)\n\nPART A – FIRMS (Company | City | where we found them)\nK.G Enterprise | Ghusuri, Howrah | https://www.tradeindia.com/products/industrial-extrusion-machine-rearing-service-c8131243.html\nSumit Engineering Works | New Delhi | https://www.sumitengineeringworks.in/extruder-machine-repairing-service.html\nAvni Engineering | Faridabad | IndiaMART\nShree Gajanan Engineering And Gear Box Sales And Service | Chinchwad, Pune | TradeIndia\nSB Industries | Kathwada, Ahmedabad | https://sbindustriesmfg.com/extruder-repairing/\nGurukrupa Engineering | Mumbai | web\nQuadra Consulting | Kolkata | https://www.indiamart.com/quadra-consulting/extruder-machine.html\nM M & Company | Kolkata | https://www.indiamart.com/m-m-company-kolkata/repairing-service.html\nKiran Extrusion Mechanics Pvt Ltd | Kolkata | https://www.justdial.com/Kolkata/Extruder-Screw-Barrel-Manufacturers/nct-11236830\nVtech Corporation | Kolkata | https://www.justdial.com/Kolkata/Extruder-Screw-Barrel-Manufacturers/nct-11236830\nJoy Engineering | Siliguri | https://www.indiamart.com/joy-engineeringwestbengal/repairing-service.html\nMajumder Engineering Works | Kalyani | https://www.indiamart.com/majumder-engineering-works-kalyani/repairing-service.html\nSun Tools Mechatronics | Howrah | https://www.suntoolsmechatronics.in/repairing-service.html\nGanesh Machines & Tools | Bengaluru | https://www.indiamart.com/proddetail/extruder-machine-repair-service-2855646831962.html\nExpert Engineering Works | Tri Nagar, Delhi | https://www.tradeindia.com/products/screw-barrel-repairing-c3276223.html\nPavan Engineering Works | Vatva, Ahmedabad | https://www.tradeindia.com/products/screw-barrel-repairing-service-4625786.html\nVital Force Engineering | Basai, Gurugram | https://www.facebook.com/ajit.prajapati.494796/videos/3306087059572416/\nThe Engineers | Howrah | https://www.tradeindia.com/products/motor-repairing-services-c2520931.html\nIntac Parts & Services | city not stated | https://www.intacps.com/\nAnnapurna Engineering Co | Bansberia, Hooghly | https://www.justdial.com/Kolkata/Extruder-Screw-Manufacturers/nct-11476743\nNps Enterprise | Kolkata | https://www.justdial.com/Kolkata/Extruder-Screw-Manufacturers/nct-11476743\nSharma Industries | Kolkata | https://www.justdial.com/Kolkata/Extruder-Screw-Barrel-Manufacturers-in-Action-Area-2d/nct-11236830\nStandard Engineering Works | Tiljala, Kolkata | https://www.justdial.com/Howrah/Injection-Moulding-Machine-Repair-Services/nct-11140740\nKolkata Machinery Import & Export | Shalimar, Howrah | https://www.justdial.com/Howrah/Extruder-Manufacturers/nct-10196386\nK.S. Machine Tech Pvt Ltd | city not stated | https://www.indiamart.com/ksmachine/extrusion-machine-repairing-job-work-services.html\nSGR Engineers & Consultants (Gnanasekar Kannappan) | Tamil Nadu | https://in.linkedin.com/in/gnanasekar-kannappan-20699735\nSK Plastomach | Jaipur | https://www.indiamart.com/sk-plastomach/repairing-service.html\n\nPART B – INDIVIDUAL ENGINEERS (Name | Company | City | profile)\nSubhankar Panda | Jainco Power Ltd | Howrah | https://in.linkedin.com/in/subhankar-panda-505a812b2\nSubrata Sarkar | ex Congo Cables | Kolkata | https://in.linkedin.com/in/subratasarkar919046786370\nSamya Ghosh | APAR Cable Solutions | Kolkata | https://in.linkedin.com/in/samya-ghosh-b00470139\nRohit Singh | cable plant | Kolkata | https://in.linkedin.com/in/rohit-singh-074a48145\nSaptarshi Halder | Patton Group | Kolkata | https://in.linkedin.com/in/saptarshi-halder-9586b113a\nSoumyadip Samanta | sales engineer | Greater Kolkata | https://in.linkedin.com/in/soumyadip-samanta-13462b1b4\nPrashant Chaudhary | Shrimaa Group | Kolkata | https://in.linkedin.com/in/prashant-chaudhary-929199193\nKaushal Kumar | Rosendahl Maschinen India | Delhi | https://in.linkedin.com/in/kaushal-kumar-953ab029\nMrunal Choube | ex Rosendahl | not stated | https://in.linkedin.com/in/mrunal-choube\nRajasekar P | ex Troester India | Kanchipuram | https://in.linkedin.com/in/rajasekar-p-48886b1a9\nSuraj Singh Patel | Supermac Industries | Gurugram | https://in.linkedin.com/in/suraj-singh-patel-3b1024146\nSanjib Patro | Royle Extrusion Systems | Pune | https://in.linkedin.com/in/sanjib-patro-b3b08a114\nPushpendra Kumar Tripathi | wire & cable plants | not stated | https://in.linkedin.com/in/pushpendra-kumar-tripathi-67aa6482\nAkash Singh | ex APAR Cable Solutions | not stated | https://in.linkedin.com/in/akash-singh-0b7b14134\nGnanasekar Kannappan | SGR Engineers & Consultants | Tamil Nadu | https://in.linkedin.com/in/gnanasekar-kannappan-20699735\nSonvir Singh | Proton Products | not stated | https://in.linkedin.com/in/sonvir-singh-8734b2110\nBandan Sagar Pradhan | Tarsons Products | Kolkata | https://in.linkedin.com/in/bandan-sagar-pradhan-07b964145\nSwarnendu Kundu | Maxflow Fans | Kolkata | https://in.linkedin.com/in/swarnendu-kundu-868903157\nSantosh Suman | Thermo Cables Ltd | not stated | https://in.linkedin.com/in/santosh-suman-8569026a\nMohd Arif | ex Parovi Machines | not stated | https://in.bold.pro/my/mohd-arif-220414034744\nPurushottam Kumar | Coperion India | not stated | https://www.coperion.com/media/m4unnxbp/11_service.pdf#page=6\nSatyam Tripathi | Coperion India | not stated | https://www.coperion.com/media/m4unnxbp/11_service.pdf#page=6\nShubham Shukla | cable-compound consultant | not stated | https://in.linkedin.com/in/shubham-shukla-8b3893159\n" },
];

// ---- Sheet rows by header name (docs/khg-sheet-map.md) ----
/** One sheet row keyed by header text (lib/khg/live.ts `records`). */
export type Rec = Record<string, string>;

/** The cell under the header `head`: the exact header, else the first header that starts with it (case ignored). */
export function col(r: Rec, head: string): string {
  if (Object.hasOwn(r, head)) return r[head] ?? "";
  const h = head.toLowerCase();
  const k = Object.keys(r).find((x) => x.toLowerCase().startsWith(h));
  return k ? (r[k] ?? "") : "";
}

/** Headers of the CAPGOODS app tabs the app reads (docs/khg-sheet-map.md). */
export const H = {
  log: { sno: "S.No", sent: "Date & time (IST)", company: "Company", to: "Sent to", type: "Mail type", status: "Status", thread: "Gmail thread ID", reply: "Reply status" },
  ov: { thread: "Gmail thread ID", rfq: "RFQ", company: "Company", status: "Our status", price: "Offer price (Rs, ex-GST)", next: "Next action", rem: "Remarks", upd: "Updated on", remind: "Last reminder sent", del: "Delivery period", pay: "Payment terms", parts: "Item-wise prices", rep: "Representative" },
  pi: { id: "ID", item: "Pending item", vendor: "Vendor", rfq: "RFQ", status: "Status", note: "Decision / note", upd: "Updated on", subject: "Subject", type: "Type", mail: "Reminder mail draft", wa: "WhatsApp draft", choice: "Reminder send choice (MD)", decision: "Draft decision (MD, from app)", suggestion: "MD suggestion for redraft" },
  qf: { thread: "Gmail thread ID", name: "File name", link: "File link", on: "Received on" },
  mc: { id: "ID", part: "Part", item: "Item", subject: "Subject", date: "Date", ticked: "Ticked (MD)", on: "Ticked on", note: "Note" },
  site: { name: "Requirement (as shown in app)", site: "Plant / site" },
  alerts: { time: "Time (IST)", type: "Type", alert: "Alert" },
} as const;

/** CAPGOODS tabs read besides the vendor tabs; names keep the en dash. */
export const APP_TABS = { log: "Mail Log", ov: "App – RFQ Vendors", pi: "App – Pending Items", qf: "App – Quotations", mc: "App – MD Checklist", site: "App – Requirement Site", alerts: "App – Alerts" } as const;
/** CALLLIST tabs read for the Alerts and Stop switch tile. */
export const CL_TABS = { how: "How to use", control: "Control" } as const;
/** Every vendor tab the app opens (Purchase / Service Items and Vendors all). */
export const VENDOR_TABS: readonly string[] = [...new Set([...ITEMS.map((i) => i.t), ...BASE])];

export const OFF_TITLE = "Switched on after Puja's OK (Task 2)";
export const GMAIL = "https://mail.google.com/mail/u/?authuser=purchase3@laserpowerinfra.com#all/";
export const SHEET_URL = "https://docs.google.com/spreadsheets/d/1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0/edit";
/** claude.ai apps the source links to → the dashboard page instead (docs/khg-apps-rules.md section 6). */
export const APP_LINKS: Record<string, string> = { AB7nFeXtb11ZDdi24wXWbx: "/kgp/khg-unit/call-list", VxJESmQsmSfVMt7qxXSQ3C: "/kgp/khg-unit/cranes" };
export const CALL_LIST_HREF = "/kgp/khg-unit/call-list";
/** A claude.ai artifact link as the dashboard page when it is one of the ported apps; any other link unchanged. */
export const appHref = (u: string) => APP_LINKS[(u.match(/claude\.ai\/artifact\/([A-Za-z0-9]+)/) || [])[1] ?? ""] ?? u;
/** A Gmail thread id (the "Open enquiry mail" link is shown only for one). */
export const isThread = (key: string) => /^[0-9a-f]{12,}$/.test(key);

// ---- Small helpers of the source ----
export const MON: readonly string[] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "12-Dec-2026 …" → "2026-12-12" (the date input of the vendor sheet). */
export function toIso(t: string): string {
  const m = String(t || "").match(/^(\d{1,2})-(\w{3})-(\d{4})/);
  if (!m) return "";
  const i = MON.indexOf(m[2]);
  return i < 0 ? "" : `${m[3]}-${String(i + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}
/** A time as the app writes it, in IST: "15-Dec-2026 14:05". */
export function stamp(d: Date): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}-${g("month").slice(0, 3)}-${g("year")} ${g("hour")}:${g("minute")}`;
}
/** "12-Dec-2026" anywhere in a text → that day, else null. */
export function dayIn(t: string): Date | null {
  const m = (t || "").match(/(\d{1,2})-([A-Z][a-z]{2})-(\d{4})/);
  if (!m) return null;
  const i = MON.indexOf(m[2]);
  return i < 0 ? null : new Date(+m[3], i, +m[1]);
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** HTML entities of a mail snippet as plain text (the source's `unent`); an unknown entity stays as written. */
export function unent(s: string): string {
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/**
 * IndiaMART call-forward numbers (080… / 079… virtual numbers) are never shown (docs/khg-apps-rules.md section 2):
 * an 11-digit number that starts 080 or 079, with or without +91, is taken out of a phone text.
 */
export function stripVirtual(s: string): string {
  return String(s ?? "")
    .replace(/(?<!\d)(?:\+?91[\s-]*)?\(?0\)?[\s-]*(?:80|79)(?:[\s-]*\d){8}(?!\d)/g, "")
    .replace(/([,;/|])\s*(?=[,;/|])/g, "")
    .replace(/^[\s,;/|]+|[\s,;/|]+$/g, "")
    .replace(/\s{2,}/g, " ");
}

export const num = (p: string | undefined | null): number | null => {
  const x = parseFloat(String(p || "").replace(/[^0-9.]/g, ""));
  return isFinite(x) && x > 0 ? x : null;
};
export type PartGroup = "spool" | "pay" | "take" | "cat" | "oth";
/** One item-wise price of an offer: item | qty | rate. */
export type Part = { n: string; q: number; r: number | null; g: PartGroup };
/** "item | qty | rate ; …" (App – RFQ Vendors, Item-wise prices) → the priced items. */
export function parts(t: string | undefined): Part[] {
  return String(t || "")
    .split(";")
    .map((x) => x.split("|").map((y) => y.trim()))
    .filter((a) => a[0] && a[2])
    .map(([n, q, r]): Part => ({ n, q: +q || 1, r: num(r), g: /spool/i.test(n) ? "spool" : /pay.?off/i.test(n) ? "pay" : /take.?up/i.test(n) ? "take" : /caterpillar/i.test(n) ? "cat" : "oth" }));
}
/** Rupees as the app shows them: lakh with up to 2 decimals from Rs 1,00,000, else Indian grouping. */
export function lakh(r: number | null): string {
  return r == null ? "" : "₹" + (r >= 1e5 ? (r / 1e5).toFixed(2).replace(/\.?0+$/, "") + " L" : r.toLocaleString("en-IN"));
}
/** Heat-map background of a rate within its column range (green = lowest, red = highest); "" when there is none. */
export function heat(r: number | null, R: readonly [number, number] | undefined): string {
  if (r == null || !R || R[1] <= R[0]) return R && r != null ? "hsl(130 55% 88%)" : "";
  const t = (r - R[0]) / (R[1] - R[0]);
  return `hsl(${Math.round(130 * (1 - t))} 70% ${t > 0.5 ? 90 : 88}%)`;
}
export const pline = (v: { parts: Part[] }) => (v.parts.length ? v.parts.map((x) => `${x.n}: ${lakh(x.r)} × ${x.q}`).join(" · ") : "");

export type RepPart = string | { tel: string; text: string };
/** A representative text cut at its phone numbers, so each can be a tel: link (the source's `repHtml`). */
export function repParts(t: string): RepPart[] {
  const out: RepPart[] = [];
  let at = 0;
  for (const m of t.matchAll(/(\+?\d[\d ]{8,}\d)/g)) {
    const d = m[0].replace(/\D/g, "");
    if (d.length < 10) continue;
    if (m.index > at) out.push(t.slice(at, m.index));
    out.push({ tel: d.length === 10 ? "+91" + d : "+" + d, text: m[0] });
    at = m.index + m[0].length;
  }
  if (at < t.length) out.push(t.slice(at));
  return out;
}

export const norm = (s: string | undefined) => String(s || "").toLowerCase().replace(/\b(pvt|private|ltd|limited|inc|india|\(india\)|co|corporation|industries|the)\b|[^a-z0-9]/g, "");
/** The first non-empty cell under a header that starts with one of `names` (the source finds columns by header). */
export const pick = (h: readonly string[], r: readonly string[], names: readonly string[]) => {
  for (const n of names) {
    const i = h.findIndex((x) => String(x).toLowerCase().startsWith(n));
    if (i >= 0 && r[i]) return r[i];
  }
  return "";
};
export const yes = (v: string | undefined) => /^\s*(yes|y)\b/i.test(String(v || ""));

// ---- RFQ vendors (Mail Log + App – RFQ Vendors + App – Quotations) ----
export type QFile = { n: string; u: string; d: string };
export type Vendor = {
  key: string;
  rfq: string;
  name: string;
  to: string;
  sent: string;
  reply: string;
  st: string;
  price: string;
  next: string;
  rem: string;
  upd: string;
  files: QFile[];
  remind: string;
  del: string;
  pay: string;
  parts: Part[];
  rep: string;
  /** Region badge, from the vendor tabs (null until they are read). */
  z?: Zone | null;
};
export type Pending = { id: string; item: string; vendor: string; rfq: string; status: string; note: string; upd: string; subject: string; type: string; mail: string; wa: string; choice: string; decision: string; suggestion: string };
export type Check = { id: string; part: string; item: string; subject: string; date: string; ticked: string; on: string; note: string };

export const pendingOf = (r: Rec): Pending => ({ id: col(r, H.pi.id), item: col(r, H.pi.item), vendor: col(r, H.pi.vendor), rfq: col(r, H.pi.rfq), status: col(r, H.pi.status), note: col(r, H.pi.note), upd: col(r, H.pi.upd), subject: col(r, H.pi.subject), type: col(r, H.pi.type), mail: col(r, H.pi.mail), wa: col(r, H.pi.wa), choice: col(r, H.pi.choice), decision: col(r, H.pi.decision), suggestion: col(r, H.pi.suggestion) });
export const checkOf = (r: Rec): Check => ({ id: col(r, H.mc.id), part: col(r, H.mc.part), item: col(r, H.mc.item), subject: col(r, H.mc.subject), date: col(r, H.mc.date), ticked: col(r, H.mc.ticked), on: col(r, H.mc.on), note: col(r, H.mc.note) });

const filesOf = (qf: readonly Rec[], key: string): QFile[] =>
  qf.filter((q) => col(q, H.qf.thread) === key && /^https:\/\//.test(col(q, H.qf.link))).map((q) => ({ n: col(q, H.qf.name), u: col(q, H.qf.link), d: col(q, H.qf.on) }));

/** The RFQ vendors list (the source's `build`): one per RFQ mail of the Mail Log, with our status and offer from App – RFQ Vendors. */
export function build(log: readonly Rec[], ov: readonly Rec[], pi: readonly Pending[], qf: readonly Rec[]): Vendor[] {
  const om = new Map<string, Rec>();
  for (const r of ov) if (col(r, H.ov.thread)) om.set(col(r, H.ov.thread), r);
  const o2 = (o: Rec | undefined, h: string) => (o ? col(o, h) : "");
  const vendors: Vendor[] = [];
  for (const r of log) {
    const rfq = RFQ[col(r, H.log.type)];
    if (!rfq) continue;
    const key = col(r, H.log.thread) || "row" + col(r, H.log.sno);
    const rep = col(r, H.log.reply);
    const st = col(r, H.log.status) === "Failed" ? "Mail failed" : rep.startsWith("Replied") ? "Replied – no offer" : "Awaiting reply";
    const o = om.get(key);
    const ans = pi.some((p) => /^(sent|done)/i.test(p.status) && p.note.includes(key) && /asked us/i.test(p.type));
    const cur = o2(o, H.ov.status) || st;
    vendors.push({
      key,
      rfq,
      name: col(r, H.log.company),
      to: col(r, H.log.to),
      sent: col(r, H.log.sent),
      reply: rep.startsWith("Replied") ? unent(rep) : "",
      st: ans && cur === "Query – our reply due" ? "Answered – reply sent" : cur,
      price: o2(o, H.ov.price),
      next: o2(o, H.ov.next),
      rem: o2(o, H.ov.rem),
      upd: o2(o, H.ov.upd),
      files: filesOf(qf, key),
      remind: o2(o, H.ov.remind),
      del: o2(o, H.ov.del),
      pay: o2(o, H.ov.pay),
      parts: parts(o2(o, H.ov.parts)),
      rep: stripVirtual(o2(o, H.ov.rep)),
    });
  }
  const used = new Set(vendors.map((v) => v.key));
  for (const r of ov) {
    const key = col(r, H.ov.thread);
    if (!key || used.has(key) || !HVN.has(col(r, H.ov.rfq))) continue;
    vendors.push({
      key,
      rfq: col(r, H.ov.rfq),
      name: col(r, H.ov.company),
      to: "",
      sent: "",
      reply: "",
      st: col(r, H.ov.status) || "Awaiting reply",
      price: col(r, H.ov.price),
      next: col(r, H.ov.next),
      rem: col(r, H.ov.rem),
      upd: col(r, H.ov.upd),
      files: filesOf(qf, key),
      remind: col(r, H.ov.remind),
      del: col(r, H.ov.del),
      pay: col(r, H.ov.pay),
      parts: parts(col(r, H.ov.parts)),
      rep: stripVirtual(col(r, H.ov.rep)),
    });
  }
  return vendors;
}

/** Quotation chip of a vendor: label and chip class. */
export const qst = (v: { st: string }): [string, string] =>
  OFFER.has(v.st) ? ["Quotation received", "qr"] : v.st === "Awaiting reply" || v.st === "Mail failed" ? ["No reply", "qn"] : v.st === "Regret" || v.st === "Not suitable" ? ["Not quoting", "qx"] : ["Quotation awaited", "qa"];
/** Chip class of our status. */
export const cls = (s: string) => (OFFER.has(s) ? (s === "PO placed" ? "po" : "offer") : s === "Query – our reply due" ? "due" : s === "Mail failed" ? "fail" : "");

/** The Vendors screen list: RFQ, status ("_offers", "_replied" or a status) and name / address search; offers first. */
export function filterVendors(vendors: readonly Vendor[], q0: string, fr: string, fs: string): Vendor[] {
  const q = q0.trim().toLowerCase();
  const order = (s: string) => (OFFER.has(s) ? 0 : s === "Query – our reply due" ? 1 : s === "Mail failed" ? 2 : s === "Awaiting reply" ? 9 : 5);
  return vendors
    .filter((v) => (!fr || v.rfq === fr) && (!fs || (fs === "_offers" ? OFFER.has(v.st) : fs === "_replied" ? v.st !== "Awaiting reply" : v.st === fs)) && (!q || v.name.toLowerCase().includes(q) || v.to.toLowerCase().includes(q)))
    .sort((a, b) => order(a.st) - order(b.st) || a.name.localeCompare(b.name));
}

// ---- Home ----
export type RfqCount = { s: number; r: number; o: number; q: number; ns: number; qd: number; qa: number };
export type Remd = { n: number; d: string };
/** Home counts per RFQ, the reminders already mailed, and the KPI totals (the source's `home0`). */
export function homeStats(vendors: readonly Vendor[], pi: readonly Pending[]) {
  const g: Record<string, RfqCount> = {};
  for (const k of Object.values(RFQ)) g[k] = { s: 0, r: 0, o: 0, q: 0, ns: 0, qd: 0, qa: 0 };
  for (const v of vendors) {
    const x = g[v.rfq];
    if (!x) continue;
    if (NS.has(v.st)) {
      x.ns++;
      continue;
    }
    x.s++;
    if (v.st !== "Awaiting reply" && v.st !== "Mail failed") x.r++;
    if (OFFER.has(v.st)) x.o++;
    if (v.st === "Query – our reply due") x.q++;
    if (v.st === "Query dropped") x.qd++;
    if (v.st === "Answered – reply sent") x.qa++;
  }
  const remd: Record<string, Remd> = {};
  const keys = Object.keys(g);
  for (const r of pi) {
    if (!(/send reminder/i.test(r.type) && /^reminder sent/i.test(r.status))) continue;
    const n = parseInt(r.vendor) || 0;
    const d = (r.note.match(/\d{1,2}-[A-Z][a-z]{2}(-\d{4})?/) || [""])[0];
    const k = keys.find((k) => k === r.rfq) || keys.find((k) => !/^china|eot|installer/i.test(k) && k.toLowerCase().includes(r.rfq.toLowerCase().split(" ")[0]));
    if (k) {
      remd[k] = remd[k] || { n: 0, d: "" };
      remd[k].n += n;
      remd[k].d = d;
    }
  }
  const tot = { o: 0, q: 0 };
  for (const x of Object.values(g)) {
    tot.o += x.o;
    tot.q += x.q;
  }
  const open = pi.filter((r) => r.id && !["Done", "Dropped"].includes(r.status)).length;
  return { g, remd, tot, open };
}
/** RFQ tile icon and colour; any new RFQ gets the box and #5b6b7a. */
export const RFQ_ICON: Record<string, readonly [string, string]> = {
  "China – Caterpillar / Portal / Spooler": ["", "#c62828"],
  "EOT Cranes (CCV building)": ["", "#e37400"],
  "Extruder installers (intro)": ["", "#455a64"],
  "Geared Motor 25 HP": ["", "#2f6fd6"],
  "Spooler DIN 500": ["", "#8a3ffc"],
  "Caterpillar + Portal": ["", "#0f9d8a"],
  "HV test set – AC resonant": ["", "#b71c1c"],
  "HV test set – VLF 0.1 Hz": ["", "#880e4f"],
};
export const rfqIcon = (k: string): readonly [string, string] => RFQ_ICON[k] ?? ["", "#5b6b7a"];
/** Vendors of an RFQ who replied on or after the day its reminder went (null: no reminder date to compare with). */
export function repliedAfter(vendors: readonly Vendor[], k: string, remd: Remd | undefined): Vendor[] | null {
  if (!remd) return null;
  const rd = dayIn(remd.d);
  if (!rd) return null;
  return vendors.filter((v) => {
    const d = v.rfq === k && v.reply ? dayIn(v.reply) : null;
    return !!d && d >= rd;
  });
}
/** "Replied 12-Dec-2026 – text" → when, and the text after the dash. */
export const replyWhen = (reply: string) => (reply.match(/Replied ([^–]+)/) || ["", ""])[1].trim();
export const replyText = (reply: string) => reply.replace(/^Replied [^–]+–\s*/, "");

// ---- Pending ----
export const ptOf = (r: Pending): PType => {
  const t = r.type.toLowerCase();
  return t.startsWith("vendor asked") ? "reply" : t.startsWith("no reply") ? "remind" : "own";
};
export const isAppr = (r: Pending) => /^approve/i.test(r.item);
export const docOf = (r: Pending) => (`${r.note} ${r.mail}`.match(/https:\/\/claude\.ai\/artifact\/[A-Za-z0-9]+/) || [""])[0];
/** The decision badge of a pending item ("" = nothing decided yet). */
export function decOf(r: Pending): string {
  const e = r.status,
    m = r.decision;
  if (/^dropped/i.test(e)) return "Dropped";
  if (/^done/i.test(e)) return "Done";
  if (/^reminder sent|^sent/i.test(e)) return "Sent";
  if (/^SEND/i.test(m)) return 'Approved to send – waiting for your final "send" word';
  if (/^RE-MAIL/i.test(m)) return "Re-mail approved";
  if (/SUGGESTION/i.test(m)) return "Your suggestion given – Claude to redraft";
  if (/^REDRAFT/i.test(m)) return "Redraft asked";
  if (/^NO FURTHER/i.test(m)) return "No further reminder";
  if (/^APPROVED/i.test(m)) return 'Approved – waiting for your final "send" word';
  if (/^HOLD/i.test(m)) return "On hold";
  return "";
}
/** Card name, icon and colour of a pending item (the colour rotates through PCOL by its number). */
export function pItem(r: Pending): [string, string, string] {
  const n = parseInt(r.id.replace(/\D/g, "")) || 0,
    co = PCOL[(n - 1 + PCOL.length) % PCOL.length];
  const v = r.vendor
    .replace(/\b(Pvt\.?|Private|Ltd\.?|Limited|Industries|Power Transmission|Machines|Engineering Works|Electrical)\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/(\s*[.,&])+\s*$/, "")
    .replace(/\s+\.\s*/g, " ")
    .trim();
  let ic = Object.entries(PSYM).find(([k]) => r.vendor.includes(k))?.[1];
  let nm: string;
  if (/asked us/i.test(r.type)) {
    nm = "Answer " + (v || "vendor");
    ic = ic || "";
  } else if (/reminder/i.test(r.type)) {
    nm = "Reminder – " + (r.subject || r.rfq || "");
    ic = ic || (/spool/i.test(r.rfq) ? "" : /cater/i.test(r.rfq) ? "" : /geared/i.test(r.rfq) ? "" : "");
  } else if (isAppr(r)) {
    nm = r.item.split(/[:(]/)[0].slice(0, 80);
    ic = ic || "";
  } else {
    nm = /call list/i.test(r.item) ? "Fix call list" : /comparison/i.test(r.item) ? "Offer comparison" : /resend/i.test(r.item) ? "Resend RFQ – " + v : /service vendors|extruder/i.test(r.item) ? "Extruder service vendors" : /tile/i.test(r.item) ? "Home tiles reminder count" : r.item.split(/[:(–]/)[0].slice(0, 50);
    ic = ic || (/call/i.test(r.item) ? "" : /comparison/i.test(r.item) ? "" : /vendor/i.test(r.item) ? "" : "");
  }
  return [nm, ic, co];
}
export const subjOf = (r: Pending) => r.subject || (r.rfq && r.rfq !== "–" && r.rfq !== "All" ? r.rfq : "General");
export const kindOf = (r: Pending) => (isAppr(r) ? "appr" : /asked us/i.test(r.type) ? "ans" : /reminder/i.test(r.type) ? "rem" : "own");
const pDone = (r: Pending) => /^(done|dropped|closed)/i.test(r.status);
export const isOpen = (r: Pending) => !pDone(r);
export const waitsVendor = (r: Pending) => !pDone(r) && /^(sent|reminder sent)/i.test(r.status);
export const isDecided = (r: Pending) => pDone(r) || (!waitsVendor(r) && !!decOf(r));
/** The MD has to act on it today: an approval, a draft, "Waiting for MD" or "needs MD input", not yet decided. */
export const needsMd = (r: Pending) => !pDone(r) && !waitsVendor(r) && !isDecided(r) && (isAppr(r) || !!r.mail || /waiting for md/i.test(r.status) || /needs md input/i.test(r.note));
/** The Pending screen's four lists: needs the MD, waiting for vendors, already decided / done, our own work. */
export function pendingLists(all: readonly Pending[]) {
  return { N: all.filter(needsMd), W: all.filter(waitsVendor), D: all.filter(isDecided), O: all.filter((x) => !needsMd(x) && !waitsVendor(x) && !isDecided(x)) };
}
export const aboutOf = (r: Pending) => {
  const v = r.vendor;
  return (v && v !== "–" ? v : "") + (r.rfq && r.rfq !== "–" && !v.includes(r.rfq) ? (v && v !== "–" ? " · " : "") + r.rfq : "");
};
export const mainLabel = (r: Pending) => {
  if (!needsMd(r)) return "Open";
  const k = kindOf(r);
  return k === "appr" ? "Approve" : k === "ans" ? "Answer" : "Decide";
};
export const ticked = (r: Check) => /^(yes|true)$/i.test(r.ticked);

// ---- Vendor tabs (Purchase / Service Items, Vendors all) ----
/** One vendor of a vendor tab, columns found by header. */
export type ItemRow = {
  n: string;
  c: string;
  addr: string;
  m: string;
  ph: string;
  em: string;
  w: string;
  cp: string;
  src: string;
  km: string;
  z: Zone;
  /** The Yes flags (Spooler / Take-up / Pay-off) of its row, in a tab that has them. */
  fl?: string[];
  /** Mail Log: 0 not mailed, 1 mailed, 2 replied. */
  ms: 0 | 1 | 2;
  cs: CStat;
};
export type BaseRow = { n: string; c: string; m: string; ph: string; em: string; w: string };

export const zone = (x: { c: string; addr: string; ph: string; w: string; em: string }): Zone => {
  const t = [x.c, x.addr, x.ph, x.w, x.em].join(" ");
  if (ABROAD.test(x.c + " " + x.addr) || /\.cn\b|\+86/.test(t)) return "out";
  if (WB.test(x.c + " " + x.addr)) return "wb";
  if (IN.test(x.c + " " + x.addr) || /\+91|\.in\b|indiamart|tradeindia/i.test(t)) return "in";
  return "unk";
};
export function dband(x: { km: string }): DBand {
  const m = String(x.km || "").replace(/,/g, "").match(/\d+/);
  if (!m) return "dunk";
  const k = +m[0];
  return k <= 50 ? "d50" : k <= 100 ? "d100" : k <= 300 ? "d300" : "dfar";
}
export const kmOf = (x: { km: string }) => {
  const m = String(x.km || "").replace(/,/g, "").match(/\d+/);
  return m ? +m[0] : 99999;
};

export type MailStat = { em: Map<string, boolean>; nm: Map<string, boolean> };
/** Who was mailed and who replied (true), by address and by company name (the source's `mstat`). */
export function mstat(log: readonly Rec[]): MailStat {
  const em = new Map<string, boolean>(),
    nm = new Map<string, boolean>();
  const put = (m: Map<string, boolean>, k: string, rep: boolean) => {
    if (k) m.set(k, (m.get(k) ?? false) || rep);
  };
  for (const r of log) {
    const rep = /^Replied/i.test(col(r, H.log.reply));
    for (const e of col(r, H.log.to).toLowerCase().split(/[\s,;]+/)) if (e.includes("@")) put(em, e, rep);
    put(nm, norm(col(r, H.log.company).replace(/\(.*\)/, "")), rep);
  }
  return { em, nm };
}
export function mrow(ms: MailStat, x: { em: string; n: string }): 0 | 1 | 2 {
  let mailed = false,
    replied = false;
  for (const e of String(x.em || "").toLowerCase().split(/[\s,;]+/))
    if (e.includes("@") && ms.em.has(e)) {
      mailed = true;
      replied = replied || ms.em.get(e) === true;
    }
  const k = norm(String(x.n || "").replace(/\(.*\)/, ""));
  if (k && ms.nm.has(k)) {
    mailed = true;
    replied = replied || ms.nm.get(k) === true;
  }
  return mailed ? (replied ? 2 : 1) : 0;
}
export type IntroSent = { sent: Set<string>; sn: Set<string> };
/** Who got an intro / precast mail, for the contact status of the service-vendor lists. */
export function introSent(log: readonly Rec[]): IntroSent {
  const sent = new Set<string>(),
    sn = new Set<string>();
  for (const r of log)
    if (/^Intro|Precast/.test(col(r, H.log.type))) {
      for (const e of col(r, H.log.to).toLowerCase().split(/[\s,;]+/)) if (e) sent.add(e);
      sn.add(norm(col(r, H.log.company).replace(/\(.*\)/, "")));
    }
  return { sent, sn };
}
export function cstat(s: IntroSent, x: { em: string; n: string; ph: string }): CStat {
  const ems = String(x.em || "").toLowerCase().split(/[\s,;]+/).filter((e) => e.includes("@"));
  if (ems.some((e) => s.sent.has(e)) || s.sn.has(norm(x.n))) return "mail";
  const nl = String(x.n).toLowerCase();
  if (WA_SENT.some((w) => nl.includes(w))) return "wa";
  if (/\d{6}/.test(String(x.ph || "").replace(/\s/g, ""))) return "ph";
  return "no";
}

const NAMES: readonly string[] = ["company", "name", "vendor", "firm", "fair"];
/** The vendors of one vendor tab (the source's `itemRows` without a flag filter), with mail and contact status. */
export function itemRows(rows: readonly (readonly string[])[], flags: readonly string[], ms: MailStat, is: IntroSent): ItemRow[] {
  const h = rows[0] || [];
  const fi = flags.map((f) => [f, h.findIndex((x) => String(x).trim().toLowerCase() === f.toLowerCase())] as const).filter(([, i]) => i >= 0);
  return rows
    .slice(1)
    .filter((r) => pick(h, r, NAMES))
    .map((r) => {
      // Phone and contact person: IndiaMART call-forward numbers are taken out before anything is shown.
      const b = {
        n: pick(h, r, NAMES),
        c: [pick(h, r, ["city"]), pick(h, r, ["state", "region", "country", "location"])].filter(Boolean).join(", "),
        addr: pick(h, r, ["address"]),
        m: pick(h, r, ["machines", "products", "product listed", "product", "type", "work", "scope", "services", "skills"]),
        ph: stripVirtual(pick(h, r, ["phone", "mobile", "contact no"])),
        em: pick(h, r, ["email"]),
        w: pick(h, r, ["website"]),
        cp: stripVirtual(pick(h, r, ["contact person"])),
        src: pick(h, r, ["source"]),
        km: pick(h, r, ["distance"]),
      };
      const fl = fi.filter(([, i]) => yes(r[i])).map(([f]) => f);
      return { ...b, z: zone(b), ...(flags.length ? { fl } : {}), ms: mrow(ms, b), cs: cstat(is, b) };
    });
}
/** The companies of a tab for the Vendors all screen (the source's `blist` columns). */
export function baseRows(rows: readonly (readonly string[])[]): BaseRow[] {
  const h = rows[0] || [];
  return rows
    .slice(1)
    .map((r) => ({
      n: pick(h, r, ["company", "name", "vendor", "firm"]),
      c: [pick(h, r, ["city"]), pick(h, r, ["state", "region"])].filter(Boolean).join(", "),
      m: pick(h, r, ["machines", "products", "product", "type", "work", "scope", "services", "skills"]),
      ph: stripVirtual(pick(h, r, ["phone", "mobile", "contact no"])),
      em: pick(h, r, ["email"]),
      w: pick(h, r, ["website"]),
    }))
    .filter((x) => x.n);
}
/** The rows of an item tile: its tab, and for a flagged item (Spooler / Take-up / Pay-off) only the rows marked Yes. */
export const rowsOfItem = (tabs: Record<string, ItemRow[] | null>, it: { t: string; f?: string }): ItemRow[] | null => {
  const d = tabs[it.t];
  if (!d) return null;
  const f = it.f;
  return f ? d.filter((x) => x.fl?.includes(f)) : d;
};
/** Company → region over every vendor tab (a known region wins over "unknown"). */
export function zmap(tabs: Record<string, ItemRow[] | null>): Map<string, Zone> {
  const m = new Map<string, Zone>();
  for (const t of new Set(ITEMS.map((i) => i.t)))
    for (const x of tabs[t] ?? []) {
      const k = norm(x.n);
      if (k && (!m.has(k) || m.get(k) === "unk")) m.set(k, x.z);
    }
  return m;
}
export function regionOf(zm: Map<string, Zone>, name: string): Zone {
  const k = norm(name);
  const hit = zm.get(k);
  if (hit) return hit;
  for (const [kk, z] of zm) if (kk.length > 4 && (k.startsWith(kk) || kk.startsWith(k))) return z;
  return "unk";
}
/** Vendors all: which RFQs went to a company, by its name. */
export function rfqSent(vendors: readonly Vendor[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const v of vendors) {
    const k = norm(v.name);
    const a = m.get(k) ?? [];
    if (!a.includes(v.rfq)) a.push(v.rfq);
    m.set(k, a);
  }
  return m;
}
/** Purchase / Service Items search: every vendor tab once (reference lists left out), on name, city, product, address, phone, email, contact. */
export function searchItems(tabs: Record<string, ItemRow[] | null>, q0: string): [string, ItemRow][] {
  const q = q0.toLowerCase(),
    seen = new Set<string>(),
    res: [string, ItemRow][] = [];
  for (const it of ITEMS) {
    if (seen.has(it.t) || it.ref) continue;
    seen.add(it.t);
    const lab = (ITEMS.find((z) => z.t === it.t && !z.f) || it).n;
    for (const x of tabs[it.t] ?? []) if ([x.n, x.c, x.m, x.addr, x.ph, x.em, x.cp].join(" ").toLowerCase().includes(q)) res.push([lab, x]);
  }
  return res;
}

// ---- Compare offers ----
export const COMPARE_GROUPS: readonly (readonly [PartGroup, string])[] = [
  ["pay", "Pay-off"],
  ["take", "Take-up"],
  ["cat", "Caterpillar"],
  ["spool", "Spooler"],
];
/** The offers of one RFQ, lowest first, with the item columns in use and each column's rate range (the source's `clist`). */
export function compare(vendors: readonly Vendor[], rfq: string) {
  const L = vendors.filter((v) => v.rfq === rfq && OFFER.has(v.st)).map((v) => ({ v, p: num(v.price) }));
  const G = COMPARE_GROUPS.filter(([g]) => L.some((x) => x.v.parts.some((y) => y.g === g)));
  const rates = (ps: readonly Part[], g: string) => ps.filter((y) => y.g === g).flatMap((y) => (y.r == null ? [] : [y.r]));
  const key = (x: (typeof L)[number]) => {
    if (G.length) {
      const r = rates(x.v.parts, G[0][0]);
      return r.length ? Math.min(...r) : 1e18;
    }
    return x.p ?? 1e18;
  };
  L.sort((a, b) => key(a) - key(b));
  const rng: Record<string, [number, number]> = {};
  for (const [g] of G) {
    const rs = rates(L.flatMap((x) => x.v.parts), g);
    if (rs.length) rng[g] = [Math.min(...rs), Math.max(...rs)];
  }
  const ps = L.flatMap((x) => (x.p == null ? [] : [x.p]));
  if (ps.length) rng.tot = [Math.min(...ps), Math.max(...ps)];
  const miss = L.filter((x) => x.p == null).length;
  const note = `${L.length} offers. All rates are per piece, ex-GST. Green = lowest rate, red = highest, within each column.` + (miss ? ` ${miss} still need the price filled in from the quotation.` : "");
  return { L, G, rng, miss, note };
}

// ---- Call list job (CALLLIST How to use / Control, CAPGOODS App – Alerts) ----
export type Alert = { time: string; type: string; alert: string };
export type CallList = { info: string; sw: string; on: string; by: string; al: Alert[] };
/** A key-value tab: the value (column B) beside the column-A label that starts with `label`, else row `at`. */
const kv = (rows: readonly (readonly string[])[], label: string, at: number) => (rows.find((r) => (r[0] ?? "").trim().toLowerCase().startsWith(label)) ?? rows[at] ?? [])[1] ?? "";
export function callList(how: readonly (readonly string[])[], control: readonly (readonly string[])[], alerts: readonly Rec[]): CallList {
  return {
    info: kv(how, "last refreshed", 0),
    sw: kv(control, "call list switch", 0),
    on: kv(control, "changed on", 1),
    by: kv(control, "changed by", 2),
    al: alerts
      .filter((r) => col(r, H.alerts.time))
      .map((r) => ({ time: col(r, H.alerts.time), type: col(r, H.alerts.type), alert: col(r, H.alerts.alert) }))
      .reverse(),
  };
}
export const callsDue = (info: string) => (info.match(/(\d+)\s*calls? due/i) || [])[1] ?? "";
export const isStopped = (sw: string) => /stop/i.test(sw);

// ---- Everything the app shows, from one read ----
export type CapData = {
  /** Why the sheet could not be read ("" when it was). */
  error: string;
  /** "Live from the sheet · refreshed …" time, IST. */
  at: string;
  vendors: Vendor[];
  pending: Pending[];
  checklist: Check[];
  /** Requirement → plant / site (App – Requirement Site). */
  sites: Record<string, string>;
  /** Vendor tab → its vendors; null when the tab could not be read. */
  tabs: Record<string, ItemRow[] | null>;
  /** Vendors all: tab → companies; null when the tab could not be read. */
  base: Record<string, BaseRow[] | null>;
  /** Intro mails that are not an RFQ: sent and replied. */
  intro: { n: number; r: number };
  /** null when the call list sheet could not be read. */
  cl: CallList | null;
};
/** The app with nothing read: every list empty, never an invented row. */
export const emptyData = (error: string): CapData => ({ error, at: "", vendors: [], pending: [], checklist: [], sites: {}, tabs: {}, base: {}, intro: { n: 0, r: 0 }, cl: null });

export type RawRead = {
  at: string;
  log: Rec[];
  ov: Rec[];
  pi: Rec[];
  qf: Rec[];
  mc: Rec[];
  site: Rec[];
  alerts: Rec[];
  /** Vendor tab → its cells as shown in the sheet, header row first (a tab the sheet does not have is left out). */
  vendorTabs: Record<string, string[][]>;
  /** null when the call list sheet could not be read. */
  call: { how: string[][]; control: string[][] } | null;
};
/** The app's data from the rows read (pure). */
export function assemble(x: RawRead): CapData {
  const pending = x.pi.map(pendingOf).filter((p) => p.id);
  const ms = mstat(x.log),
    is = introSent(x.log);
  const tabs: Record<string, ItemRow[] | null> = {};
  for (const t of new Set(ITEMS.map((i) => i.t))) {
    const rows = x.vendorTabs[t];
    tabs[t] = rows ? itemRows(rows, ITEMS.flatMap((i) => (i.t === t && i.f ? [i.f] : [])), ms, is) : null;
  }
  const base: Record<string, BaseRow[] | null> = {};
  for (const t of BASE) base[t] = x.vendorTabs[t] ? baseRows(x.vendorTabs[t]) : null;
  const zm = zmap(tabs);
  const vendors = build(x.log, x.ov, pending, x.qf).map((v) => ({ ...v, z: regionOf(zm, v.name) }));
  const intro = x.log.filter((r) => col(r, H.log.type).startsWith("Intro") && !RFQ[col(r, H.log.type)]);
  const sites: Record<string, string> = {};
  for (const r of x.site) if (col(r, H.site.name)) sites[col(r, H.site.name)] = col(r, H.site.site);
  return {
    error: "",
    at: x.at,
    vendors,
    pending,
    checklist: x.mc.map(checkOf).filter((c) => c.id),
    sites,
    tabs,
    base,
    intro: { n: intro.length, r: intro.filter((r) => col(r, H.log.reply).startsWith("Replied")).length },
    cl: x.call ? callList(x.call.how, x.call.control, x.alerts) : null,
  };
}
