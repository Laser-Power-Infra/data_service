// Pure rules for loading the Capital Goods Vendor Master (Google Sheet, read only) into schema khg (the MD's KHG website
// database, 14-Dec-26). No I/O here; lib/khg/sync.ts reads the sheet and writes the database.

export const CG_SHEET_ID = "1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0";

/** Tabs that are not vendor tabs: app/working tabs, the Mail Log, and retired working lists (sheet_map "(retired)"). */
export const NON_VENDOR_TABS = new Set(["Mail Log", "Call List – Avirup", "Email Found – Batch 2", "No Email – 72", "Extruder Service Engineers", "Trade Fairs"]);
export const isVendorTab = (tab: string) => !tab.startsWith("App – ") && !NON_VENDOR_TABS.has(tab);

const MON: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** "20-Oct-2026 15:51" / "20-Oct-2026 17:02 IST" → ISO time in IST; "12-Dec-2026" → "2026-12-12"; anything else → null. */
export function istTime(v: unknown): string | null {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/.exec(String(v ?? ""));
  const mon = m && MON[m[2].toLowerCase()];
  if (!m || !mon) return null;
  const day = `${m[3]}-${mon}-${m[1].padStart(2, "0")}`;
  return m[4] ? `${day}T${m[4].padStart(2, "0")}:${m[5]}:00+05:30` : day;
}
/** The date part only ("2026-12-12"), or null. */
export const istDate = (v: unknown) => istTime(v)?.slice(0, 10) ?? null;

/** The database's company key (index vendor_company_uq): lower case, letters and digits only. */
export const companyKey = (s: string) => s.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

/** "Added by" as the sheet writes it ("Claude (contacts 13-Dec)", "ChatGPT", blank) → the enum; blank = Manual. */
export function addedBy(v: unknown): "Claude" | "ChatGPT" | "Manual" {
  const s = String(v ?? "").trim().toLowerCase();
  return s.startsWith("chatgpt") ? "ChatGPT" : s.startsWith("claude") ? "Claude" : "Manual";
}

/** IndiaMART call-forward numbers (080… / 079…), refused by the database (check no_indiamart_virtual, MD rule). */
export const isIndiamartVirtual = (p: string) => /^(\+91[ -]?)?0?(80|79)[0-9]{8}$/.test(p);
/** A phone as stored: blank, "#ERROR!" or an IndiaMART call-forward number → null (never invented, never a relay). */
export function phoneOf(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!s || s.startsWith("#") || /^not found$/i.test(s)) return null;
  return isIndiamartVirtual(s) ? null : s;
}
/** Blank and "Not found" / "not found" are no value. */
export const textOf = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  return s && !/^not found$/i.test(s) && !s.startsWith("#ERROR") ? s : null;
};

const CHINA = /^(zhejiang|jiangsu|guangdong|anhui|shanghai|shandong|hebei|henan|hubei|hunan|fujian|tianjin|beijing|liaoning|jiangxi|sichuan|chongqing|shaanxi|shanxi)$/i;
const INDIA =
  /(bengal|delhi|haryana|maharashtra|gujarat|tamil|karnataka|kerala|telangana|andhra|punjab|rajasthan|uttar pradesh|uttarakhand|madhya|odisha|orissa|jharkhand|bihar|assam|goa|himachal|chhattisgarh|india)/i;
/** Country from what the row says (state/province, a +86 phone): "China", "India" or null (not stated: no guess). */
export function countryOf(state: string | null, phone: string | null, city: string | null): string | null {
  if (state && CHINA.test(state.trim())) return "China";
  if (phone?.trim().startsWith("+86")) return "China";
  if ((state && INDIA.test(state)) || (city && INDIA.test(city)) || phone?.trim().startsWith("+91")) return "India";
  return null;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);

export type VendorRow = {
  company: string;
  city: string | null;
  state: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  contact_person: string | null;
  address: string | null;
  source_url: string | null;
  found_via: string | null;
  added_by: "Claude" | "ChatGPT" | "Manual";
  /** listing fields */
  sno: number | null;
  what_they_make: string | null;
  priority: string | null;
  status: string | null;
  remarks: string | null;
  attrs: Record<string, string>;
  /** A phone the sheet gives that the database refuses (IndiaMART call-forward), kept in attrs for the record. */
  phoneRefused: boolean;
};

const FIELD: Record<string, keyof VendorRow | "source"> = {
  company: "company", vendor: "company",
  city: "city", location: "city",
  state: "state", "state/province": "state",
  phone: "phone", "phone found": "phone",
  email: "email", "email found": "email",
  website: "website",
  "contact person": "contact_person",
  address: "address",
  source: "source", "source link": "source", "source page": "source", "contact source": "source",
  "found via": "found_via",
  "added by": "added_by",
  "machines made": "what_they_make", products: "what_they_make", "product listed": "what_they_make", "products / brands": "what_they_make",
  services: "what_they_make", "what they do": "what_they_make", "what they make (as stated)": "what_they_make", "actually makes": "what_they_make", product: "what_they_make",
  priority: "priority",
  status: "status",
  remarks: "remarks", "reason excluded": "remarks",
  "s.no": "sno", "old s.no": "sno",
};

/** One row of a vendor tab, by its header names; columns the database has no field for go to `attrs` (sheet_map). */
export function vendorRow(headers: string[], row: unknown[]): VendorRow | null {
  const v: VendorRow = { company: "", city: null, state: null, country: null, phone: null, email: null, website: null, contact_person: null, address: null, source_url: null, found_via: null, added_by: "Manual", sno: null, what_they_make: null, priority: null, status: null, remarks: null, attrs: {}, phoneRefused: false };
  headers.forEach((h, i) => {
    const raw = String(row[i] ?? "").trim();
    if (!raw) return;
    const f = FIELD[h.trim().toLowerCase()];
    if (!f || (f !== "added_by" && f !== "company" && f !== "source" && f !== "sno" && v[f] !== null)) {
      v.attrs[h.trim()] = raw;
      return;
    }
    if (f === "company") v.company ||= raw;
    else if (f === "added_by") v.added_by = addedBy(raw);
    else if (f === "sno") v.sno = /^\d+$/.test(raw) ? Number(raw) : null;
    else if (f === "phone") {
      v.phone = phoneOf(raw);
      if (!v.phone && isIndiamartVirtual(raw)) {
        v.phoneRefused = true;
        v.attrs["Phone (IndiaMART call-forward, not used)"] = raw;
      }
    } else if (f === "source") {
      // "Source" is a URL in most tabs, a platform name ("IndiaMART") in some.
      if (isUrl(raw) && !v.source_url) v.source_url = raw;
      else if (!isUrl(raw) && !v.found_via) v.found_via = raw;
      else v.attrs[h.trim()] = raw;
    } else v[f] = textOf(raw) as never;
  });
  if (!textOf(v.company) || !companyKey(v.company)) return null;
  v.country = countryOf(v.state, v.phone, v.city);
  return v;
}

/** App – RFQ Vendors col M "item | qty | rate ; …" (Rs each, ex-GST) → rows; parts that do not read as numbers are skipped. */
export function itemPrices(v: unknown): { item: string; qty: number; rate: number }[] {
  return String(v ?? "")
    .split(";")
    .map((p) => p.split("|").map((x) => x.trim()))
    .filter((p) => p.length === 3 && p[0])
    .map(([item, q, r]) => ({ item, qty: Number(q.replace(/,/g, "")), rate: Number(r.replace(/,/g, "")) }))
    .filter((p) => Number.isFinite(p.qty) && p.qty > 0 && Number.isFinite(p.rate));
}

/** A number written in the sheet ("4200000", "1,08,50,000") or null. */
export function numberOf(v: unknown): number | null {
  const s = String(v ?? "").replace(/[,\s₹]|Rs\.?/g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

/** The value if it is one of the enum's values (exact, then case-insensitive), else null. */
export function enumOf<T extends string>(values: readonly T[], v: unknown): T | null {
  const s = String(v ?? "").trim();
  return values.find((x) => x === s) ?? values.find((x) => x.toLowerCase() === s.toLowerCase()) ?? null;
}

export const REPLY_STATUS = ["Awaiting reply", "Replied", "Bounced", "Not applicable"] as const;
export const PENDING_TYPE = ["Vendor asked us – we must reply", "No reply from vendor – send reminder", "Our own work"] as const;
export const PENDING_STATUS = ["Open", "Waiting for vendor", "Sent", "Dropped", "Done"] as const;
export const SEND_CHOICE = ["Mail only", "WhatsApp only", "Mail + WhatsApp", "Skip"] as const;
export const MD_DECISION = ["SEND confirmed", "REDRAFT", "REDRAFT WITH MD SUGGESTION", "NO FURTHER REMINDER", "APPROVED", "DROPPED"] as const;
export const CHECKLIST_PART = ["Given by MD", "MD to come back"] as const;
export const CALL_RESULT = ["Quotation promised", "Will reply on mail", "Call back later", "Wrong number", "Not interested", "Not responding", "Quotation sent"] as const;

/** App – Requirement Site plant names → plant_site codes. */
export function plantSite(v: unknown): string | null {
  const s = String(v ?? "").toLowerCase();
  if (!s.trim()) return null;
  if (s.includes("kharagpur")) return "KGP";
  if (s.includes("polypark") || s.includes("dhulag")) return "POLYPARK";
  if (s.includes("gmd")) return "GMD";
  return "OTHER";
}

/** A Gmail thread id written inside a note ("… Thread 1a1592fc7a160c85."). */
export const threadIn = (v: unknown) => /\b(1[0-9a-f]{15})\b/.exec(String(v ?? ""))?.[1] ?? null;

/** App – Pending Items col E as the app writes it → pending_status_t ("Reminder sent" = Sent; a draft waiting for the MD = Open). */
export function pendingStatus(v: unknown): (typeof PENDING_STATUS)[number] {
  const s = String(v ?? "").trim();
  if (/^reminder sent/i.test(s)) return "Sent";
  return enumOf(PENDING_STATUS, s) ?? "Open";
}

/** App – Pending Items col M as the app writes it ("SEND – confirmed by MD 13-Dec-2026 10:41 – Mail only",
 *  "SENT – MD said send …", "DROPPED – MD …", "NO FURTHER REMINDER – MD …") → md_decision_t; blank / unknown → null. */
export function mdDecision(v: unknown): (typeof MD_DECISION)[number] | null {
  const s = String(v ?? "").trim().toUpperCase();
  if (!s) return null;
  if (s.startsWith("SEND") || s.startsWith("SENT")) return "SEND confirmed";
  if (s.startsWith("REDRAFT WITH")) return "REDRAFT WITH MD SUGGESTION";
  for (const d of ["NO FURTHER REMINDER", "REDRAFT", "APPROVED", "DROPPED"] as const) if (s.startsWith(d)) return d;
  return null;
}

/** Mail Log reply status: "Replied 28-Oct-2026 15:15 – from …" → Replied with its time; other values as the enum. */
export function replyOf(v: unknown): { status: (typeof REPLY_STATUS)[number]; at: string | null } {
  const s = String(v ?? "").trim();
  if (/^replied/i.test(s)) return { status: "Replied", at: istTime(s.replace(/^replied\s*/i, "")) };
  return { status: enumOf(REPLY_STATUS, s) ?? "Awaiting reply", at: null };
}
