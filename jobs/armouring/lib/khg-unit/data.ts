// Cable Manufacturing unit New (KHG Unit-Production): the MD's project brief for the Kharagpur expansion and capacity
// enhancement, as of 14-Dec-2026 (brief "Cable-Manufacturing-unit-New.md", tab KHG Unit-Production, owner Deepak Goel). The text is the brief's own;
// each subject is tracked in its own existing sheet / app, linked here. Update this file when the brief is revised.

export type Link = { label: string; url: string };
export type Subject = {
  no: string;
  title: string;
  links: Link[];
  /** Status lines as the brief gives them, each with its heading ("Decided", "Open", "Next" …). */
  lines: [heading: string, text: string][];
};

export const KHG_UNIT = {
  title: "Cable Manufacturing unit New",
  owner: "Deepak Goel (MD)",
  asOf: "2026-12-14",
  rule: "Every subject is tracked in its own existing sheet; no new trackers are made. Nothing goes to any vendor or person without MD approval.",
} as const;

export const SUBJECTS: Subject[] = [
  {
    no: "3.1",
    title: "Shed A, B, C machine layout",
    links: [
      { label: "Layout discussion (app)", url: "https://claude.ai/artifact/9ykg7KudHf9dzXTdsmk2dA" },
      { label: "Full A+B+C layout, Rev C2 (app)", url: "https://claude.ai/artifact/1mb5V5thnPzoi7C4sVqS4E" },
    ],
    lines: [
      ["Sources", "Praveen CCV layout (10-Dec), Utkarsh R8 proposal drawing (14-May-2026); PDFs in project folder shed-abc-layout/."],
      ["Decided", "CCV take-up stays 2600 (3200 dropped); strander starts in C, take-up in B; no drum hand-over from one crane to another; no 7.5 T crane."],
      ["Open", "Grid-15 wall opening (tell Utkarsh); crane needed in Shed B (only brackets now); CCV return cable crossing strander; second sheathing space lost; cold water trough after capstans (~15–20 m); proposal to keep drum twister + armouring + sheathing in C–F bay under one 15 T crane."],
      ["Next", "Machine layout meeting Thu 17-Dec-2026, 12:00 (Sanjay, Praveen, Gautam)."],
    ],
  },
  {
    no: "3.2",
    title: "Cranes (CCV building)",
    links: [],
    lines: [
      ["Settled (11–13 Dec)", "All main cranes 15 T, non-tandem; one 15 T over the whole F–L bay of Shed C; 15 T crane in Shed B; 5 T crane in the 12.3 m road-side bay; no crane on CCV side; hook height 7.2 m, no loads over machines. VFD, overload limiter with load display and radio remote on all cranes."],
      ["RFQ", "Crane RFQ mailed 13-Dec to 37 vendors from purchase3. Revised RFQ (3 × 15 T + 1 × 5 T) is on hold until quotations arrive."],
      ["Open studies (Praveen)", "3600 drum weight table (400/630, Al/Cu); until then cap 630 sq mm runs at ~800 m per drum to stay under 15 T."],
      ["Next", "Crane follow-up meeting Wed 16-Dec-2026, 12:00."],
    ],
  },
  {
    no: "3.3",
    title: "CCV line extruder assembly",
    links: [
      { label: "CCV Line Extruder Assembly Tracker (sheet)", url: "https://docs.google.com/spreadsheets/d/1RJXMlI7NsO7Out5jFXDyEMMPJdDrGHeXm0ETG6DIkPI" },
      { label: "Extruder assembly tracker (app)", url: "https://claude.ai/artifact/HZwiZ46t1jvV5Ais9351MF" },
    ],
    lines: [
      ["Scope", "Idle extruder to be assembled from stock: screw barrels (supplier Coatwell, ordered ~1.5 years ago), gearboxes and frames."],
      ["Decided", "Screw barrel assembly at Polypark under Sumit; gearboxes + frames move to Polypark. Current phase items: I01 screw barrel, I02 gearbox, I03 base frame."],
      ["Open", "Extruder sizes (80/150/80 vs other) — confirm from order copy + PI (Nikhilesh, due 14-Dec); gearbox modifications; heater type; service engineers list."],
    ],
  },
  {
    no: "3.4",
    title: "Lintu (lean-to) shed beside Shed-D",
    links: [{ label: "Lintu shed (app)", url: "https://claude.ai/artifact/GgZfbLx6c2b3rnGckREamx" }],
    lines: [
      ["Tracker", "Rows G3-01, G3-02, G4-02 in the master tracker."],
      ["Use", "Storage only (raw material, forklift). Rafter on Shed-D columns, 7.5 m bays, no crane, no solar, closed shed."],
      ["Steel", "Utkarsh revised offer 11-Dec (70 t, ~Rs 91.7 L supply + erection); counter not sent. PEB RFQ (250 m × 9.5 m) mailed 13-Dec to 26 vendors, quotes due 26-Dec."],
      ["Civil", "MD chose Arya subject to price; written quote awaited."],
      ["Open", "Floor (fibre vs mesh); jungle clearing / filling approval; Shed-D column data (Gautam); road behind the shed; entry gate positions."],
    ],
  },
  {
    no: "3.5",
    title: "Land filling, barricading of filled area, boundary wall",
    links: [
      { label: "Land filling and barricading (app)", url: "https://claude.ai/artifact/JhhuH9TbJotZYxfRhZxjnV" },
      { label: "Land Filling and Landscaping Tracker (LF01–LF21)", url: "https://docs.google.com/spreadsheets/d/1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o" },
      { label: "Boundary Wall Assessment (Sun City side)", url: "https://docs.google.com/spreadsheets/d/1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ" },
    ],
    lines: [
      ["Boundary wall", "Bose precast 8 ft × 557 ft, Rs 8.96 L + GST; Mallick brick Rs 30.29 L. Precast RFQ mailed 13-Dec to 14 vendors, due 23-Dec."],
      ["Barricading quotes", "Arya Rs 1,300/post (344 posts), Bose Rs 1,658.78/post."],
      ["Open", "Bose wall approval; LF11 drawing not approved; land filling dates passed; ready precast drain vendors (LF20)."],
    ],
  },
  {
    no: "3.6",
    title: "Drum storage cages A, B, C, M",
    links: [
      { label: "Drum Storage Cage Tracker (sheet)", url: "https://docs.google.com/spreadsheets/d/1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34" },
      { label: "Drum storage cages (app)", url: "https://claude.ai/artifact/KugnB8Dg6WozMzCJSVE82k" },
    ],
    lines: [
      ["Status", "A done (01-Dec), M done (~10-Dec), C handover 14-Dec, B fabrication in progress (handover 15–18 Dec)."],
      ["Open", "Damaged cages — cage holder responsible for repairs, show cause to whoever caused it."],
      ["Next", "Review Tue 15-Dec-2026, 3 PM."],
    ],
  },
];

export const PURCHASE: Subject[] = [
  {
    no: "4.1",
    title: "Capital goods purchase",
    links: [{ label: "Capital goods purchase (app)", url: "https://claude.ai/artifact/2NPLh3aU8zcrHvAKQrcGWC" }],
    lines: [
      ["Sheet", "Capital Goods Vendor Master (vendor tabs by item, Mail Log, App tabs)."],
      ["Mailbox", "All enquiries go from the purchase mailbox (purchase3); contact person Avirup."],
      ["RFQs out", "Geared motor 25 HP, spooler DIN 500, caterpillar + portal (Oct); China cable machinery (13-Dec); EOT cranes (13-Dec, 37 vendors); precast boundary wall (13-Dec, due 23-Dec); Lintu PEB shed (13-Dec, due 26-Dec)."],
      ["App pages", "Home tiles, Purchase / Service Items (every vendor tab, grouped, with smart search), Pending (MD approvals, vendor queries, reminders), Compare (per-piece rates), MD Checklist, ChatGPT commands."],
      ["Rules", "Every MD request logged as a Pending item; vendor tabs carry \"Added by\" (Claude / ChatGPT); vendor search = Firecrawl + a ChatGPT prompt that MD runs himself, results merged; each requirement carries a Plant / site field (Kharagpur / Dhulagarh – Polypark / GMD / Other)."],
    ],
  },
  {
    no: "4.2",
    title: "Vendor call list (purchase team)",
    links: [{ label: "Vendor call list (app)", url: "https://claude.ai/artifact/AB7nFeXtb11ZDdi24wXWbx" }],
    lines: [
      ["Refresh", "n8n job refreshes daily at 9 AM IST (live from 14-Dec)."],
      ["List", "Vendors with no reply 2 days after mail or reminder (3 h trial until 15-Dec night). 3 × \"Not responding\" moves a vendor to a separate list. Stop switch only MD can use."],
      ["Frozen", "Rules doc and WhatsApp template approved and frozen 14-Dec. Send limit ramp: 20 → 50 → 100 per day."],
    ],
  },
];

/** The brief's section with this number (3.x subjects, 4.x purchase); null = none. */
export const sectionOf = (no: string): Subject | null => [...SUBJECTS, ...PURCHASE].find((x) => x.no === no) ?? null;
