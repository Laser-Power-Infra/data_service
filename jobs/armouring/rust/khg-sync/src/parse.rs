//! Rules for reading the Capital Goods Vendor Master's cells. Rewritten from lib/khg/parse.ts, function by function.
//! A cell is `Option<&str>`: None is the old code's `undefined` (a row shorter than the column asked for).

use std::sync::LazyLock;

use job_base::js;
use regex::Regex;

use crate::json::J;

pub const CG_SHEET_ID: &str = "1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0";

/// JavaScript's `\s`: Rust's leaves out the byte-order mark and takes in U+0085.
pub const S: &str = r"[\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

pub fn re(pattern: &str) -> Regex {
    Regex::new(&pattern.replace("{S}", S)).expect("a pattern of this crate")
}

/// `/^prefix/i.test(s)`: JavaScript's /i knows ASCII letters only.
pub fn starts_ci(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

const NON_VENDOR_TABS: [&str; 6] = ["Mail Log", "Call List – Avirup", "Email Found – Batch 2", "No Email – 72", "Extruder Service Engineers", "Trade Fairs"];

pub fn is_vendor_tab(tab: &str) -> bool {
    !tab.starts_with("App – ") && !NON_VENDOR_TABS.contains(&tab)
}

const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// "Oct" -> "10"; None when it is not a month.
pub fn month(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    MON.iter().position(|m| *m == lower).map(|i| format!("{:02}", i + 1))
}

static IST_TIME: LazyLock<Regex> = LazyLock::new(|| re(r"^{S}*([0-9]{1,2})-([A-Za-z]{3})-([0-9]{4})(?:[ ,]+([0-9]{1,2}):([0-9]{2}))?"));

/// "20-Oct-2026 15:51" -> ISO time in IST; "12-Dec-2026" -> "2026-12-12"; anything else -> None.
pub fn ist_time(v: Option<&str>) -> Option<String> {
    let m = IST_TIME.captures(v.unwrap_or(""))?;
    let day = format!("{}-{}-{:0>2}", &m[3], month(&m[2])?, &m[1]);
    Some(match m.get(4) {
        Some(hour) => format!("{day}T{:0>2}:{}:00+05:30", hour.as_str(), &m[5]),
        None => day,
    })
}

pub fn ist_date(v: Option<&str>) -> Option<String> {
    ist_time(v).map(|t| t[..10].to_string())
}

/// The database's company key (index vendor_company_uq): lower case, letters and digits only.
pub fn company_key(s: &str) -> String {
    s.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase()
}

pub fn added_by(v: Option<&str>) -> &'static str {
    let s = js::trim(v.unwrap_or("")).to_lowercase();
    if s.starts_with("chatgpt") {
        "ChatGPT"
    } else if s.starts_with("claude") {
        "Claude"
    } else {
        "Manual"
    }
}

static INDIAMART: LazyLock<Regex> = LazyLock::new(|| re(r"^(\+91[ -]?)?0?(80|79)[0-9]{8}$"));

/// IndiaMART call-forward numbers (080... / 079...), refused by the database.
pub fn is_indiamart_virtual(p: &str) -> bool {
    INDIAMART.is_match(p)
}

pub fn phone_of(v: Option<&str>) -> Option<String> {
    let s = js::trim(v.unwrap_or(""));
    (!s.is_empty() && !s.starts_with('#') && !s.eq_ignore_ascii_case("not found") && !is_indiamart_virtual(s)).then(|| s.to_string())
}

/// Blank, "Not found" and "#ERROR..." are no value.
pub fn text_of(v: Option<&str>) -> Option<String> {
    let s = js::trim(v.unwrap_or(""));
    (!s.is_empty() && !s.eq_ignore_ascii_case("not found") && !s.starts_with("#ERROR")).then(|| s.to_string())
}

static CHINA: LazyLock<Regex> = LazyLock::new(|| re(r"^(?i-u:zhejiang|jiangsu|guangdong|anhui|shanghai|shandong|hebei|henan|hubei|hunan|fujian|tianjin|beijing|liaoning|jiangxi|sichuan|chongqing|shaanxi|shanxi)$"));
static INDIA: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i-u:bengal|delhi|haryana|maharashtra|gujarat|tamil|karnataka|kerala|telangana|andhra|punjab|rajasthan|uttar pradesh|uttarakhand|madhya|odisha|orissa|jharkhand|bihar|assam|goa|himachal|chhattisgarh|india)")
});

/// Country from what the row says (state/province, a +86 phone): "China", "India" or None (not stated: no guess).
pub fn country_of(state: Option<&str>, phone: Option<&str>, city: Option<&str>) -> Option<&'static str> {
    fn filled(v: Option<&str>) -> Option<&str> {
        v.filter(|s| !s.is_empty())
    }
    let dials = |code: &str| phone.is_some_and(|p| js::trim(p).starts_with(code));
    if filled(state).is_some_and(|s| CHINA.is_match(js::trim(s))) || dials("+86") {
        return Some("China");
    }
    (filled(state).is_some_and(|s| INDIA.is_match(s)) || filled(city).is_some_and(|c| INDIA.is_match(c)) || dials("+91")).then_some("India")
}

fn is_url(s: &str) -> bool {
    starts_ci(s, "http://") || starts_ci(s, "https://")
}

#[derive(Default, Debug)]
pub struct VendorRow {
    pub company: String,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<&'static str>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub website: Option<String>,
    pub contact_person: Option<String>,
    pub address: Option<String>,
    pub source_url: Option<String>,
    pub found_via: Option<String>,
    pub added_by: &'static str,
    pub sno: Option<f64>,
    pub what_they_make: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
    pub remarks: Option<String>,
    /// columns the database has no field for, as { header: value }
    pub attrs: J,
    pub phone_refused: bool,
}

/// The field a header fills (FIELD in parse.ts), by its trimmed, lower-case name.
fn field(header: &str) -> Option<&'static str> {
    Some(match header {
        "company" | "vendor" => "company",
        "city" | "location" => "city",
        "state" | "state/province" => "state",
        "phone" | "phone found" => "phone",
        "email" | "email found" => "email",
        "website" => "website",
        "contact person" => "contact_person",
        "address" => "address",
        "source" | "source link" | "source page" | "contact source" => "source",
        "found via" => "found_via",
        "added by" => "added_by",
        "machines made" | "products" | "product listed" | "products / brands" | "services" | "what they do" | "what they make (as stated)" | "actually makes" | "product" => "what_they_make",
        "priority" => "priority",
        "status" => "status",
        "remarks" | "reason excluded" => "remarks",
        "s.no" | "old s.no" => "sno",
        _ => return None,
    })
}

impl VendorRow {
    /// The text fields the first non-blank column fills.
    fn slot(&mut self, f: &str) -> Option<&mut Option<String>> {
        Some(match f {
            "city" => &mut self.city,
            "state" => &mut self.state,
            "phone" => &mut self.phone,
            "email" => &mut self.email,
            "website" => &mut self.website,
            "contact_person" => &mut self.contact_person,
            "address" => &mut self.address,
            "found_via" => &mut self.found_via,
            "what_they_make" => &mut self.what_they_make,
            "priority" => &mut self.priority,
            "status" => &mut self.status,
            "remarks" => &mut self.remarks,
            _ => return None,
        })
    }
}

/// One row of a vendor tab, by its header names; None when it names no company.
pub fn vendor_row(headers: &[String], row: &[String]) -> Option<VendorRow> {
    let mut v = VendorRow { added_by: "Manual", attrs: J::Obj(vec![]), ..Default::default() };
    for (i, h) in headers.iter().enumerate() {
        let raw = js::trim(row.get(i).map(String::as_str).unwrap_or(""));
        if raw.is_empty() {
            continue;
        }
        let name = js::trim(h);
        let f = field(&name.to_lowercase());
        // a second column for a field already filled is kept beside it, under its own header
        let taken = f.is_some_and(|f| v.slot(f).is_some_and(|s| s.is_some()));
        match f {
            Some(_) if taken => v.attrs.set(name, raw),
            Some("company") => {
                if v.company.is_empty() {
                    v.company = raw.to_string();
                }
            }
            Some("added_by") => v.added_by = added_by(Some(raw)),
            Some("sno") => v.sno = raw.bytes().all(|b| b.is_ascii_digit()).then(|| js::to_number(raw)),
            Some("phone") => {
                v.phone = phone_of(Some(raw));
                if v.phone.is_none() && is_indiamart_virtual(raw) {
                    v.phone_refused = true;
                    v.attrs.set("Phone (IndiaMART call-forward, not used)", raw);
                }
            }
            // "Source" is a URL in most tabs, a platform name ("IndiaMART") in some.
            Some("source") => {
                if is_url(raw) && v.source_url.is_none() {
                    v.source_url = Some(raw.to_string());
                } else if !is_url(raw) && v.found_via.is_none() {
                    v.found_via = Some(raw.to_string());
                } else {
                    v.attrs.set(name, raw);
                }
            }
            Some(f) => {
                if let Some(slot) = v.slot(f) {
                    *slot = text_of(Some(raw));
                }
            }
            // JavaScript: attrs["__proto__"] = "text" sets no key (a string cannot be a prototype)
            None if name == "__proto__" => {}
            None => v.attrs.set(name, raw),
        }
    }
    if text_of(Some(&v.company)).is_none() || company_key(&v.company).is_empty() {
        return None;
    }
    v.country = country_of(v.state.as_deref(), v.phone.as_deref(), v.city.as_deref());
    Some(v)
}

/// "item | qty | rate ; ..." -> (item, qty, rate); parts that do not read as numbers are skipped.
pub fn item_prices(v: Option<&str>) -> Vec<(String, f64, f64)> {
    v.unwrap_or("")
        .split(';')
        .map(|p| p.split('|').map(js::trim).collect::<Vec<_>>())
        .filter(|p| p.len() == 3 && !p[0].is_empty())
        .map(|p| (p[0].to_string(), js::to_number(&p[1].replace(',', "")), js::to_number(&p[2].replace(',', ""))))
        .filter(|(_, qty, rate)| qty.is_finite() && *qty > 0.0 && rate.is_finite())
        .collect()
}

static NOT_NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"[,₹]|{S}|Rs\.?"));
static NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"^-?[0-9]+(\.[0-9]+)?$"));

/// A number written in the sheet ("4200000", "1,08,50,000", "Rs. 500") or None.
pub fn number_of(v: Option<&str>) -> Option<f64> {
    let s = NOT_NUMBER.replace_all(v.unwrap_or(""), "");
    NUMBER.is_match(&s).then(|| js::to_number(&s))
}

/// The value if it is one of the enum's values (exact, then whatever its case), else None.
pub fn enum_of(values: &[&'static str], v: Option<&str>) -> Option<&'static str> {
    let s = js::trim(v.unwrap_or(""));
    values.iter().find(|x| **x == s).or_else(|| values.iter().find(|x| x.to_lowercase() == s.to_lowercase())).copied()
}

pub const REPLY_STATUS: [&str; 4] = ["Awaiting reply", "Replied", "Bounced", "Not applicable"];
pub const PENDING_TYPE: [&str; 3] = ["Vendor asked us – we must reply", "No reply from vendor – send reminder", "Our own work"];
pub const PENDING_STATUS: [&str; 5] = ["Open", "Waiting for vendor", "Sent", "Dropped", "Done"];
pub const SEND_CHOICE: [&str; 4] = ["Mail only", "WhatsApp only", "Mail + WhatsApp", "Skip"];
pub const CHECKLIST_PART: [&str; 2] = ["Given by MD", "MD to come back"];
pub const CALL_RESULT: [&str; 7] = ["Quotation promised", "Will reply on mail", "Call back later", "Wrong number", "Not interested", "Not responding", "Quotation sent"];

/// App – Requirement Site plant names -> plant_site codes.
pub fn plant_site(v: Option<&str>) -> Option<&'static str> {
    let s = v.unwrap_or("").to_lowercase();
    if js::trim(&s).is_empty() {
        return None;
    }
    Some(if s.contains("kharagpur") {
        "KGP"
    } else if s.contains("polypark") || s.contains("dhulag") {
        "POLYPARK"
    } else if s.contains("gmd") {
        "GMD"
    } else {
        "OTHER"
    })
}

static THREAD: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)(1[0-9a-f]{15})(?-u:\b)"));

/// A Gmail thread id written inside a note ("... Thread 1a1592fc7a160c85.").
pub fn thread_in(v: Option<&str>) -> Option<String> {
    THREAD.captures(v.unwrap_or("")).map(|m| m[1].to_string())
}

pub fn pending_status(v: Option<&str>) -> &'static str {
    let s = js::trim(v.unwrap_or(""));
    if starts_ci(s, "reminder sent") {
        return "Sent";
    }
    enum_of(&PENDING_STATUS, Some(s)).unwrap_or("Open")
}

/// App – Pending Items col M as the app writes it -> md_decision_t; blank / unknown -> None.
pub fn md_decision(v: Option<&str>) -> Option<&'static str> {
    let s = js::trim(v.unwrap_or("")).to_uppercase();
    if s.starts_with("SEND") || s.starts_with("SENT") {
        return Some("SEND confirmed");
    }
    if s.starts_with("REDRAFT WITH") {
        return Some("REDRAFT WITH MD SUGGESTION");
    }
    ["NO FURTHER REMINDER", "REDRAFT", "APPROVED", "DROPPED"].into_iter().find(|d| s.starts_with(d))
}

/// Mail Log reply status: "Replied 28-Oct-2026 15:15 – from ..." -> Replied with its time; other values as the enum.
pub fn reply_of(v: Option<&str>) -> (&'static str, Option<String>) {
    let s = js::trim(v.unwrap_or(""));
    if starts_ci(s, "replied") {
        return ("Replied", ist_time(Some(s[7..].trim_start_matches(js::is_space))));
    }
    (enum_of(&REPLY_STATUS, Some(s)).unwrap_or("Awaiting reply"), None)
}
