//! SFG Data API -> erp_snapshot, then the day's logistics views -> logistics_history.
//! Rewritten from lib/tender/sync/logistics.ts, lib/tender/logistics-data.ts and the rules in lib/tender/logistics.ts.

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{anyhow, bail, Result};
use chrono::NaiveDate;
use icu_collator::{options::CollatorOptions, Collator, CollatorBorrowed};
use job_base::{js, json, Db, Value};
use regex::Regex;

use crate::{
    gsheets::{count, finish},
    v8date::date_days,
    jsv::{array_of, slice16, Obj, J},
    obj,
};

pub const ERP_TABLES: [&str; 6] = ["oracle_open_contract", "oracle_balance_inv_ag_di", "oracle_balance_di_ag_ic", "oracle_open_mc", "oracle_hr_holiday", "oracle_last_3_month_sale"];
/// The pages saved each day (gaps is read from this history, not saved).
const VIEWS: [&str; 5] = ["ready", "planning", "preplan", "deadlines", "overdue"];
const MONTHS: [&str; 12] = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// ---- JavaScript's way with the pieces the rules use ----

/// `a.localeCompare(b)` on Node's default locale (ICU root collation).
static COLLATOR: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| Collator::try_new(Default::default(), CollatorOptions::default()).expect("collation data"));

fn locale_compare(a: &str, b: &str) -> Ordering {
    COLLATOR.compare(a, b)
}

/// What a sort callback's number means: NaN counts as 0.
fn by_number(d: f64) -> Ordering {
    if d > 0.0 {
        Ordering::Greater
    } else if d < 0.0 {
        Ordering::Less
    } else {
        Ordering::Equal
    }
}

/// `addDays(d, n)`: `new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10)`; an unreadable `d` throws "Invalid time value".
fn add_days(d: &str, n: i64) -> Result<String> {
    let days = date_days(d).ok_or_else(|| anyhow!("Invalid time value"))? + n;
    let day = NaiveDate::from_num_days_from_ce_opt((days + 719_163) as i32).ok_or_else(|| anyhow!("Invalid time value"))?;
    Ok(day.format("%Y-%m-%d").to_string())
}

/// `daysBetween(from, to)`: `Math.round((Date.parse(to) - Date.parse(from)) / 864e5)`; NaN when a date is unreadable.
fn days_between(from: &str, to: &str) -> f64 {
    match (date_days(from), date_days(to)) {
        (Some(a), Some(b)) => (b - a) as f64,
        _ => f64::NAN,
    }
}

fn pad(n: i64) -> String {
    format!("{n:0>2}")
}

fn iso(y: i64, m: i64, d: i64) -> String {
    format!("{y}-{}-{}", pad(m), pad(d))
}

/// `isoDate(v)`: `v ? v.slice(0, 10) : ""`.
fn iso_date(v: Option<String>) -> String {
    v.filter(|s| !s.is_empty()).map(|s| slice16(&s, 10)).unwrap_or_default()
}

// ---- reading a row as the rules read `r.COLUMN` ----

fn get<'a>(r: &'a Value, k: &str) -> Option<&'a Value> {
    r.get(k).filter(|v| !v.is_null())
}

/// `r.K` where the old code goes on with `?? ""` or a test for null: None when absent or null.
fn st(r: &Value, k: &str) -> Option<String> {
    get(r, k).map(js::text)
}

fn st_or(r: &Value, k: &str) -> String {
    st(r, k).unwrap_or_default()
}

/// `r.K ?? ""` handed on as it is: a number stays a number in the saved page.
fn keep(r: &Value, k: &str) -> J {
    get(r, k).and_then(|v| J::parse(&v.to_string()).ok()).unwrap_or_else(|| J::Str(String::new()))
}

/// `${r.K}` in a template string.
fn tpl(r: &Value, k: &str) -> String {
    match r.get(k) {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(v) => js::text(v),
    }
}

/// `num(r.K)`: `Number(v ?? 0) || 0`.
fn num(r: &Value, k: &str) -> f64 {
    let n = get(r, k).map(js::number).unwrap_or(0.0);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

/// `if (r.K)`.
fn truthy(r: &Value, k: &str) -> bool {
    match r.get(k) {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

// ---- logistics.ts: the rules ----

struct Decision {
    who: String,
    source: String,
    mismatch: String,
}

/// Who books the truck: Laser on FOR, or when freight is in the price; the customer only on EX with freight excluded.
fn booking_decision(contract: Option<&Value>, has_requisition: bool) -> Decision {
    let b = contract.map(|c| st_or(c, "FREIGHT_BASIS")).unwrap_or_default();
    let b = js::trim(&b).to_uppercase();
    let freight_in_price = contract.is_some_and(|c| num(c, "UNIT_FREIGHT_RATE") > 0.0);
    let (who, source): (String, &str) = if contract.is_none() {
        ("Contract not open in ERP".into(), "")
    } else if b.starts_with("FOR") {
        ("Laser".into(), "contract")
    } else if b.starts_with("EX") {
        if freight_in_price {
            ("Check terms".into(), "contract EX, freight in price")
        } else {
            ("Customer".into(), "contract")
        }
    } else if b == "CIF" {
        ("Export".into(), "contract")
    } else {
        (format!("Unknown ({})", if b.is_empty() { "no basis" } else { &b }), "contract")
    };
    if has_requisition {
        let mismatch = if who == "Laser" { String::new() } else { format!("TERMS SAY {}", who.to_uppercase()) };
        return Decision { who: "Laser booking".into(), source: "requisition".into(), mismatch };
    }
    Decision { who, source: source.into(), mismatch: String::new() }
}

struct Lot {
    date: String,
    qty: f64,
}

/// ORDER_PLAN_SCH "28-FEB-25-25.7,30-APR-25-94.238" -> lots sorted by date.
fn parse_schedule(sch: Option<&str>) -> Vec<Lot> {
    static LOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)([0-9]{1,2})-([A-Z]{3})-([0-9]{2})-([0-9.]+)").unwrap());
    let mut out: Vec<Lot> = LOT
        .captures_iter(sch.unwrap_or(""))
        .filter_map(|m| {
            let mon = MONTHS.iter().position(|x| x.eq_ignore_ascii_case(&m[2]))? as i64 + 1;
            Some(Lot { date: iso(2000 + m[3].parse::<i64>().ok()?, mon, m[1].parse().ok()?), qty: js::to_number(&m[4]) })
        })
        .collect();
    out.sort_by(|a, b| locale_compare(&a.date, &b.date));
    out
}

/// The next delivery date not yet covered by what is billed. Falls back to "WITHIN dd-mm-yyyy" in DELIVERY_TERMS.
fn next_due(sch: Option<&str>, billed: f64, delivery_terms: Option<&str>) -> Option<String> {
    static TERMS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([0-9]{1,2})[-./]([0-9]{1,2})[-./]([0-9]{4})").unwrap());
    let lots = parse_schedule(sch);
    let mut cum = 0.0;
    for l in &lots {
        cum += l.qty;
        if cum > billed + 1e-6 {
            return Some(l.date.clone());
        }
    }
    if let Some(l) = lots.last() {
        return Some(l.date.clone());
    }
    let m = TERMS.captures(delivery_terms.unwrap_or(""))?;
    Some(iso(m[3].parse().ok()?, m[2].parse().ok()?, m[1].parse().ok()?))
}

/// Laser's off days besides Sundays: the LP holiday list.
fn holidays(rows: &[Value]) -> HashSet<String> {
    rows.iter().filter(|r| r["ENTITY"].as_str() == Some("LP")).map(|r| iso_date(st(r, "HOLIDAY_DATE"))).collect()
}

fn workday_on_or_before(d: String, off: &HashSet<String>) -> Result<String> {
    let mut d = d;
    // an unreadable date is never a Sunday there (`new Date(d).getUTCDay()` is NaN)
    while date_days(&d).is_some_and(|days| (days + 4).rem_euclid(7) == 0) || off.contains(&d) {
        d = add_days(&d, -1)?;
    }
    Ok(d)
}

/// Puja, 4 Dec: truck needed = delivery date, moved back over Sundays and holidays (in-transit days are 0).
fn truck_needed_by(delivery: &str, off: &HashSet<String>) -> Result<String> {
    workday_on_or_before(add_days(delivery, 0)?, off)
}

/// Book by = the working day before the truck is needed.
fn book_by(truck_needed: &str, off: &HashSet<String>) -> Result<String> {
    workday_on_or_before(add_days(truck_needed, -1)?, off)
}

fn by_key<'a>(rows: &'a [Value], key: impl Fn(&Value) -> String) -> HashMap<String, &'a Value> {
    rows.iter().map(|r| (key(r), r)).collect()
}

/// "4-Jun-2025" / "3-Dec-26" / "04-DEC-2026" -> ISO, or "" when unreadable.
fn parse_dmy(v: Option<&str>) -> String {
    static DMY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{1,2})-(?i-u:([a-z]{3}))-([0-9]{2}|[0-9]{4})$").unwrap());
    let t = js::trim(v.unwrap_or(""));
    let Some(m) = DMY.captures(t) else { return String::new() };
    let Some(mon) = MONTHS.iter().position(|x| x.eq_ignore_ascii_case(&m[2])) else { return String::new() };
    let year: i64 = m[3].parse().unwrap_or(0);
    iso(if m[3].len() == 2 { 2000 + year } else { year }, mon as i64 + 1, m[1].parse().unwrap_or(0))
}

/// One row of a sheet tab as the rules read it: headers with their white space collapsed ("TRUCK TYPE\n(ERP)").
type Cols = HashMap<String, String>;

/// `s.replace(/\s+/g, " ")`.
fn collapse(s: &str) -> String {
    let mut out = String::new();
    let mut in_space = false;
    for c in s.chars() {
        if js::is_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

fn cols(d: &Obj) -> Cols {
    let mut out = Cols::new();
    for (k, v) in &d.0 {
        // a later header that collapses to the same text replaces the earlier one; a null stays null in JavaScript, and `??` and `||` pass over it as over a missing key
        let k = js::trim(&collapse(k)).to_string();
        match v {
            J::Null => out.remove(&k),
            v => out.insert(k, v.js_string()),
        };
    }
    out
}

struct Requisition {
    company: String,
    req_no: String,
    loading: String,
    unloading: String,
    trucks: String,
    truck_type: String,
    urgency: String,
    status: String,
    req_date: String,
    req_date_text: String,
    requisition_by: String,
    di_nos: Vec<String>,
    party: String,
    items: String,
    drums: String,
    weight_mt: String,
    loading_address: String,
    unloading_address: String,
    drum_type: String,
    drum_size: String,
    weight_per_drum_kg: String,
    dala_length_ft: String,
    fo: String,
}

impl Requisition {
    fn to_j(&self) -> J {
        J::Obj(obj! {
            "company" => self.company.as_str(), "reqNo" => self.req_no.as_str(), "loading" => self.loading.as_str(), "unloading" => self.unloading.as_str(),
            "trucks" => self.trucks.as_str(), "truckType" => self.truck_type.as_str(), "urgency" => self.urgency.as_str(), "status" => self.status.as_str(),
            "reqDate" => self.req_date.as_str(), "reqDateText" => self.req_date_text.as_str(), "requisitionBy" => self.requisition_by.as_str(),
            "diNos" => self.di_nos.clone(), "party" => self.party.as_str(), "items" => self.items.as_str(), "drums" => self.drums.as_str(), "weightMt" => self.weight_mt.as_str(),
            "loadingAddress" => self.loading_address.as_str(), "unloadingAddress" => self.unloading_address.as_str(),
            "drumType" => self.drum_type.as_str(), "drumSize" => self.drum_size.as_str(), "weightPerDrumKg" => self.weight_per_drum_kg.as_str(), "dalaLengthFt" => self.dala_length_ft.as_str(),
            "fo" => self.fo.as_str(),
        })
    }
}

/// A full address and its contact (name@number) in one cell; the contact is not repeated when the address already holds it.
fn with_contact(address: Option<&str>, contact: Option<&str>) -> String {
    let mut a = collapse(address.unwrap_or(""));
    if let Some(rest) = a.strip_prefix('"') {
        a = rest.to_string();
    }
    if let Some(rest) = a.strip_suffix('"') {
        a = rest.to_string();
    }
    let a = js::trim(&a).to_string();
    let k = js::trim(&collapse(&contact.unwrap_or("").replace('@', " "))).to_string();
    let ascii_digits = |s: &str| s.chars().filter(char::is_ascii_digit).collect::<String>();
    let digits = ascii_digits(&k);
    if k.is_empty() || (digits.len() >= 10 && ascii_digits(&a).contains(&digits[digits.len() - 10..])) {
        return a;
    }
    if a.is_empty() {
        format!("Contact: {k}")
    } else {
        format!("{a} | Contact: {k}")
    }
}

/// MERGE ALL REQUIREMENT rows of the truck sheet; FO from the row itself or from REQ VS FREIGHT ORDER (first column = REQ NO).
fn requisitions(merge: &[Obj], req_vs_fo: &[Obj]) -> Vec<Requisition> {
    static DI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"D[0-9]+Y-[0-9]+").unwrap());
    let mut fo_by_req: HashMap<String, String> = HashMap::new();
    for r in req_vs_fo {
        let c = cols(r);
        let req = js::trim(c.get("b").map(String::as_str).unwrap_or("")).to_string();
        if let Some(fo) = c.get("FO NO").filter(|f| !f.is_empty()).filter(|_| !req.is_empty()) {
            let joined = [fo_by_req.get(&req).cloned().unwrap_or_default(), js::trim(fo).to_string()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
            fo_by_req.insert(req, joined);
        }
    }
    merge
        .iter()
        .map(cols)
        .filter(|c| c.get("REQ NO").is_some_and(|r| !r.is_empty()))
        .map(|c| {
            let g = |k: &str| c.get(k).cloned().unwrap_or_default();
            let req_no = js::trim(&c["REQ NO"]).to_string();
            let first = |k: &str| c.get(k).filter(|v| !v.is_empty()).cloned();
            let fo = first("FO NO").or_else(|| first("FO NO (USE @ IF MULTIPLE)")).or_else(|| fo_by_req.get(&req_no).filter(|v| !v.is_empty()).cloned()).unwrap_or_default();
            Requisition {
                company: g("col_1"),
                loading: g("LOADING AREA(ERP)"),
                unloading: g("UNLOADING AREA (ERP)"),
                trucks: g("NO OF TRUCKS"),
                truck_type: g("TRUCK TYPE (ERP)"),
                urgency: g("URGENCY"),
                status: js::trim(&g("CANCELLATION STATUS")).to_uppercase(),
                req_date: parse_dmy(c.get("REQUIREMENT DATE").map(String::as_str)),
                req_date_text: g("REQUIREMENT DATE"),
                requisition_by: g("REQUISITION BY"),
                di_nos: DI.find_iter(&g("ERP DI NO").to_uppercase()).map(|m| m.as_str().to_string()).collect(),
                party: c.get("PARTY NAME").or_else(|| c.get("PROJECT NAME")).cloned().unwrap_or_default(),
                items: g("ITEMS"),
                drums: g("NO OF DRUMS"),
                weight_mt: g("APPROX MATERIAL WAIT(MT)"),
                // the sheet's two "CONTACT PERSON NAME@NUMBER" columns: the first beside loading, the second (stored as _2) beside unloading
                loading_address: with_contact(c.get("LOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)").map(String::as_str), c.get("CONTACT PERSON NAME@NUMBER").map(String::as_str)),
                unloading_address: with_contact(c.get("UNLOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)").map(String::as_str), c.get("CONTACT PERSON NAME@NUMBER_2").map(String::as_str)),
                drum_type: g("DRUM TYPE"),
                drum_size: g("DRUM SIZE"),
                weight_per_drum_kg: g("WEIGHT PER DRUM(APPROX) KG"),
                dala_length_ft: g("DALA LENGTH (FT)"),
                fo: js::trim(&fo).to_string(),
                req_no,
            }
        })
        .collect()
}

/// guide 00 §5.1 planning filter: CANCELLATION STATUS = PENDING, FO NO blank, REQUIREMENT DATE tomorrow or earlier. Oldest first.
fn planning(reqs: &[Requisition], today: &str) -> Result<Vec<J>> {
    let mut out: Vec<&Requisition> = Vec::new();
    for r in reqs {
        if r.status == "PENDING" && r.fo.is_empty() && !r.req_date.is_empty() && r.req_date <= add_days(today, 1)? {
            out.push(r);
        }
    }
    out.sort_by(|a, b| locale_compare(&a.req_date, &b.req_date));
    Ok(out.into_iter().map(Requisition::to_j).collect())
}

/// The requisition(s) that name a DI. Cancelled ones do not count.
fn requisitions_by_di(reqs: &[Requisition]) -> HashMap<String, Vec<&Requisition>> {
    let mut m: HashMap<String, Vec<&Requisition>> = HashMap::new();
    for r in reqs.iter().filter(|r| !r.status.starts_with("CANCEL")) {
        for di in &r.di_nos {
            m.entry(di.clone()).or_default().push(r);
        }
    }
    m
}

/// DIs made but not yet invoiced, with who books the truck and the requisition that names the DI.
fn ready_to_ship(dis: &[Value], contracts: &[Value], today: &str, off: &HashSet<String>, req_by_di: Option<&HashMap<String, Vec<&Requisition>>>) -> Result<Vec<J>> {
    let c = by_key(contracts, |r| format!("{}|{}", tpl(r, "VRNO"), tpl(r, "SLNO")));
    struct Row {
        dated: String,
        who: String,
        gap: String,
        obj: Obj,
    }
    let mut rows = Vec::new();
    for d in dis {
        let k = c.get(&format!("{}|{}", tpl(d, "CONTRACT_NO"), tpl(d, "CONTRACT_SLNO"))).copied();
        let di_date = iso_date(st(d, "DI_DATE"));
        let reqs: &[&Requisition] = req_by_di.and_then(|m| m.get(&st_or(d, "DI_NO").to_uppercase())).map(Vec::as_slice).unwrap_or(&[]);
        let Decision { who, source, mismatch } = booking_decision(k, !reqs.is_empty());
        let fo = reqs.iter().map(|r| r.fo.as_str()).filter(|f| !f.is_empty()).collect::<Vec<_>>().join(", ");
        let req_date = reqs.iter().map(|r| r.req_date.as_str()).filter(|f| !f.is_empty()).min();
        let due = k.and_then(|k| next_due(st(k, "ORDER_PLAN_SCH").as_deref(), num(k, "BILLED"), st(k, "DELIVERY_TERMS").as_deref()));
        let truck_needed = match (req_date, &due) {
            (Some(r), _) => r.to_string(),
            (None, Some(due)) if !due.is_empty() && who.starts_with("Laser") => truck_needed_by(due, off)?,
            _ => String::new(),
        };
        let mut gaps: Vec<String> = Vec::new();
        if req_by_di.is_some() {
            if who == "Laser" {
                gaps.push("NO REQUISITION".into());
            }
            if !reqs.is_empty() && fo.is_empty() {
                gaps.push("NO FO YET".into());
            }
            if who == "Check terms" {
                gaps.push("CHECK TERMS".into());
            }
            gaps.push(mismatch);
        }
        let gap = gaps.into_iter().filter(|g| !g.is_empty()).collect::<Vec<_>>().join("; ");
        let mut seen = HashSet::new();
        let requisition_by = reqs.iter().map(|r| r.requisition_by.as_str()).filter(|f| !f.is_empty() && seen.insert(*f)).collect::<Vec<_>>().join(", ");
        let obj = obj! {
            "diNo" => st_or(d, "DI_NO"), "diDate" => di_date.as_str(), "daysSinceDi" => if di_date.is_empty() { 0.0 } else { days_between(&di_date, today) },
            "party" => st_or(d, "ACC_NAME"), "item" => js::trim(&st_or(d, "ITEM_NAME")), "contract" => keep(d, "CONTRACT_NO"),
            "freightBasis" => k.map(|k| st_or(k, "FREIGHT_BASIS")).unwrap_or_default(), "who" => who.as_str(), "source" => source,
            "diQty" => num(d, "DI_QTY"), "balance" => num(d, "BAL_TO_SALE"), "um" => st_or(d, "AUM"),
            "reqNo" => reqs.iter().map(|r| r.req_no.as_str()).collect::<Vec<_>>().join(", "), "requisitionBy" => requisition_by, "fo" => fo,
            "truckNeeded" => truck_needed.as_str(), "bookBy" => if truck_needed.is_empty() { String::new() } else { book_by(&truck_needed, off)? }, "gap" => gap.as_str(),
        };
        rows.push(Row { dated: di_date, who, gap, obj });
    }
    let rank = |r: &Row| if r.gap.contains("NO REQUISITION") { 0 } else if !r.gap.is_empty() { 1 } else if r.who.starts_with("Laser") { 2 } else { 3 };
    rows.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| locale_compare(&a.dated, &b.dated)));
    Ok(rows.into_iter().map(|r| J::Obj(r.obj)).collect())
}

/// Inspected but no DI yet: trucks to plan ahead, tentative. Contract found through the MC.
fn preplan(insp: &[Value], mcs: &[Value], contracts: &[Value]) -> Vec<J> {
    let mc = by_key(mcs, |r| format!("{}|{}", tpl(r, "VRNO"), tpl(r, "SLNO")));
    let c = by_key(contracts, |r| format!("{}|{}", tpl(r, "VRNO"), tpl(r, "ITEM_CODE")));
    let mut rows: Vec<(String, J)> = insp
        .iter()
        .filter(|r| get(r, "ENTITY_CODE").is_none() || r["ENTITY_CODE"].as_str() == Some("LP"))
        .map(|r| {
            let contract = mc.get(&format!("{}|{}", tpl(r, "MC_VRNO"), tpl(r, "MC_SLNO"))).map_or_else(|| J::Str(String::new()), |m| keep(m, "CONTRACT_VRNO"));
            let k = c.get(&format!("{}|{}", contract.js_string(), tpl(r, "ITEM_CODE"))).copied();
            let inspection_date = iso_date(st(r, "INSPECTION_DATE"));
            let Decision { who, source, mismatch } = booking_decision(k, false);
            let row = obj! {
                "party" => st_or(r, "ACC_NAME"), "item" => js::trim(&st_or(r, "ITEM_NAME")), "mc" => keep(r, "MC_VRNO"), "contract" => contract, "inspectionDate" => inspection_date.as_str(),
                "balDiQty" => num(r, "BAL_DI_QTY"), "um" => st_or(r, "UM"), "lastDi" => st_or(r, "LAST_DI_VRNO"), "diStatus" => st_or(r, "DI_STATUS"),
                "freightBasis" => k.map(|k| st_or(k, "FREIGHT_BASIS")).unwrap_or_default(), "who" => who, "source" => source, "mismatch" => mismatch,
            };
            (inspection_date, J::Obj(row))
        })
        .collect();
    rows.sort_by(|a, b| locale_compare(&a.0, &b.0));
    rows.into_iter().map(|(_, j)| j).collect()
}

struct OpenLot<'a> {
    k: &'a Value,
    due: String,
    balance: f64,
}

/// Open contracts where Laser books the truck and quantity is still to bill, with the next delivery date.
fn open_laser_lots(contracts: &[Value]) -> Vec<OpenLot<'_>> {
    contracts
        .iter()
        .filter_map(|k| {
            if booking_decision(Some(k), false).who != "Laser" || truthy(k, "CLOSED_FLAG") {
                return None;
            }
            let (net, billed) = (num(k, "NET_QTYORDER"), num(k, "BILLED"));
            let balance = net - billed;
            if balance <= 0.01 * net {
                return None; // within 1 % is the usual cable length tolerance, not a pending lot
            }
            let due = next_due(st(k, "ORDER_PLAN_SCH").as_deref(), billed, st(k, "DELIVERY_TERMS").as_deref())?;
            Some(OpenLot { k, due, balance: js::round(balance * 1000.0) / 1000.0 })
        })
        .collect()
}

/// Laser-booked contracts whose next delivery date is today or later: when the truck must be booked by. Soonest first.
fn booking_deadlines(contracts: &[Value], today: &str, off: &HashSet<String>) -> Result<Vec<J>> {
    let mut rows: Vec<(f64, J)> = Vec::new();
    for OpenLot { k, due, balance } in open_laser_lots(contracts).into_iter().filter(|l| l.due.as_str() >= today) {
        let truck_needed = truck_needed_by(&due, off)?;
        let by = book_by(&truck_needed, off)?;
        let days_left = days_between(today, &by);
        let flag = if days_left < 0.0 { "OVERDUE" } else if days_left <= 3.0 { "BOOK NOW" } else { "" };
        let row = obj! {
            "contract" => format!("{}/{}", tpl(k, "VRNO"), tpl(k, "SLNO")), "party" => st_or(k, "ACC_NAME"), "item" => js::trim(&st_or(k, "ITEM_NAME")), "balance" => balance,
            "um" => st_or(k, "UM"), "due" => due, "truckNeeded" => truck_needed, "bookBy" => by, "daysLeft" => days_left, "flag" => flag,
        };
        rows.push((days_left, J::Obj(row)));
    }
    rows.sort_by(|a, b| by_number(a.0 - b.0));
    Ok(rows.into_iter().map(|(_, j)| j).collect())
}

/// "Schedule overdue - verify": Laser-booked contracts already past their schedule, by customer and age, with the last
/// invoice and DI dates.
fn schedule_overdue(contracts: &[Value], today: &str, sales: &[Value], dis_not_invoiced: &[Value]) -> Vec<J> {
    let mut latest: HashMap<String, (String, String)> = HashMap::new();
    let mut note = |key: String, inv: String, di: String| {
        let (li, ld) = latest.get(&key).cloned().unwrap_or_default();
        latest.insert(key, (if inv > li { inv } else { li }, if di > ld { di } else { ld }));
    };
    for s in sales {
        note(format!("{}|{}", tpl(s, "CONTRACT_VRNO"), tpl(s, "CONTRACT_SLNO")), parse_dmy(st(s, "SALE_BILL_DATE").as_deref()), iso_date(st(s, "DI_DATE")));
    }
    for d in dis_not_invoiced {
        note(format!("{}|{}", tpl(d, "CONTRACT_NO"), tpl(d, "CONTRACT_SLNO")), String::new(), iso_date(st(d, "DI_DATE")));
    }
    let mut rows: Vec<(String, f64, J)> = open_laser_lots(contracts)
        .into_iter()
        .filter(|l| l.due.as_str() < today)
        .map(|OpenLot { k, due, balance }| {
            let days_past = days_between(&due, today);
            let l = latest.get(&format!("{}|{}", tpl(k, "VRNO"), tpl(k, "SLNO")));
            let party = st_or(k, "ACC_NAME");
            let bucket = if days_past < 30.0 { "under 30 days" } else if days_past <= 90.0 { "30 to 90 days" } else { "over 90 days" };
            let or_none = |s: Option<&String>| s.filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| "none in 3 months".into());
            let row = obj! {
                "party" => party.as_str(), "contract" => format!("{}/{}", tpl(k, "VRNO"), tpl(k, "SLNO")), "item" => js::trim(&st_or(k, "ITEM_NAME")), "balance" => balance,
                "um" => st_or(k, "UM"), "due" => due, "daysPast" => days_past, "bucket" => bucket, "lastInvoice" => or_none(l.map(|l| &l.0)), "lastDi" => or_none(l.map(|l| &l.1)),
            };
            (party, days_past, J::Obj(row))
        })
        .collect();
    rows.sort_by(|a, b| locale_compare(&a.0, &b.0).then_with(|| by_number(a.1 - b.1)));
    rows.into_iter().map(|(_, _, j)| j).collect()
}

// ---- logistics-data.ts: the views, read from our copy of the tables ----

async fn erp(db: &Db, table: &str) -> Result<Vec<Value>> {
    Ok(db.rows("SELECT data FROM erp_snapshot WHERE table_name = $1 ORDER BY row_no", &[json!(table)]).await?.into_iter().map(|r| r["data"].clone()).collect())
}

async fn off_days(db: &Db) -> Result<HashSet<String>> {
    Ok(holidays(&erp(db, "oracle_hr_holiday").await?))
}

/// The truck requirement sheet as last copied; None = never copied.
async fn sheet_requisitions(db: &Db) -> Result<Option<Vec<Requisition>>> {
    // data as text: its keys keep the order the database lists them in
    let rows = db
        .rows("SELECT tab_name, data::text AS data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name IN ('MERGE ALL REQUIREMENT', 'REQ VS FREIGHT ORDER') ORDER BY row_no", &[])
        .await?;
    let tab = |t: &str| -> Result<Vec<Obj>> {
        rows.iter()
            .filter(|r| r["tab_name"].as_str() == Some(t))
            .map(|r| Ok(J::parse(r["data"].as_str().unwrap_or("{}"))?.as_obj().cloned().unwrap_or_default()))
            .collect()
    };
    let merge = tab("MERGE ALL REQUIREMENT")?;
    Ok(if merge.is_empty() { None } else { Some(requisitions(&merge, &tab("REQ VS FREIGHT ORDER")?)) })
}

async fn view(db: &Db, name: &str, today: &str) -> Result<Vec<J>> {
    match name {
        "ready" => {
            let (dis, contracts) = (erp(db, "oracle_balance_inv_ag_di").await?, erp(db, "oracle_open_contract").await?);
            let reqs = sheet_requisitions(db).await?;
            let off = off_days(db).await?;
            let by_di = reqs.as_ref().map(|r| requisitions_by_di(r));
            ready_to_ship(&dis, &contracts, today, &off, by_di.as_ref())
        }
        "planning" => planning(&sheet_requisitions(db).await?.unwrap_or_default(), today),
        "preplan" => Ok(preplan(&erp(db, "oracle_balance_di_ag_ic").await?, &erp(db, "oracle_open_mc").await?, &erp(db, "oracle_open_contract").await?)),
        "deadlines" => {
            let contracts = erp(db, "oracle_open_contract").await?;
            booking_deadlines(&contracts, today, &off_days(db).await?)
        }
        "overdue" => Ok(schedule_overdue(&erp(db, "oracle_open_contract").await?, today, &erp(db, "oracle_last_3_month_sale").await?, &erp(db, "oracle_balance_inv_ag_di").await?)),
        _ => bail!("no such view {name}"),
    }
}

// ---- sync/logistics.ts ----

/// lib/dhulagori/source.ts readTable, keeping each row's keys in the order the API sent them (the rows are stored as sent).
async fn read_table(table: &str) -> Result<Vec<J>> {
    const PAGE: usize = 50_000;
    let url = std::env::var("SFG_DATA_API_URL").ok().filter(|u| !u.is_empty()).ok_or_else(|| anyhow!("SFG_DATA_API_URL is not set"))?;
    let base = if url.ends_with('/') { url } else { format!("{url}/") };
    let key = std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty());
    let http = job_base::http();
    let mut out = Vec::new();
    for offset in (0..).step_by(PAGE) {
        let mut req = http.get(format!("{base}{table}?limit={PAGE}&offset={offset}"));
        if let Some(k) = &key {
            req = req.header("x-api-key", k);
        }
        let res = req.send().await.map_err(|_| anyhow!("fetch failed"))?;
        if !res.status().is_success() {
            bail!("{table}: HTTP {}", res.status().as_u16());
        }
        let J::Arr(page) = J::parse(&res.text().await?)? else { bail!("{table}: not a list of rows") };
        let last = page.len() < PAGE;
        out.extend(page);
        if last {
            break;
        }
    }
    Ok(out)
}

/// Empty answer = far more likely a fault: keep the old rows.
async fn replace_erp_table(db: &Db, table: &str, rows: &[J]) -> Result<usize> {
    if rows.is_empty() {
        bail!("{table}: the ERP data API returned no rows, our copy is kept");
    }
    db.begin().await?;
    let done = async {
        db.exec("DELETE FROM erp_snapshot WHERE table_name = $1", &[json!(table)]).await?;
        for (n, chunk) in rows.chunks(2000).enumerate() {
            db.exec(
                "INSERT INTO erp_snapshot (table_name, row_no, data)
                 SELECT $1, (x.ord + $2)::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)",
                &[json!(table), json!(n * 2000), json!(array_of(&chunk.iter().map(J::stringify).collect::<Vec<_>>()))],
            )
            .await?;
        }
        Ok(())
    }
    .await;
    finish(db, done).await?;
    Ok(rows.len())
}

/// Today's rows of every view (a rerun the same day replaces them).
async fn save_history(db: &Db, today: &str) -> Result<Obj> {
    let mut out = Obj::default();
    for name in VIEWS {
        let rows = view(db, name, today).await?;
        db.begin().await?;
        let done = async {
            db.exec("DELETE FROM logistics_history WHERE snapshot_date = $1::date AND view = $2", &[json!(today), json!(name)]).await?;
            if !rows.is_empty() {
                db.exec(
                    "INSERT INTO logistics_history (snapshot_date, view, row_no, data)
                     SELECT $1::date, $2, x.ord::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)",
                    &[json!(today), json!(name), json!(J::Arr(rows.clone()).stringify())],
                )
                .await?;
            }
            Ok(())
        }
        .await;
        finish(db, done).await?;
        out.set(name, rows.len());
    }
    Ok(out)
}

/// runLogisticsSync: every ERP table (each logged in sync_log), then the day's history. `dry_run`: reads every table,
/// returns current vs new row counts, writes nothing (history is not worked out).
pub async fn run(db: &Db, dry_run: bool) -> Result<Obj> {
    let mut failed: Vec<String> = Vec::new();
    let mut counts = Obj::default();
    let mut tables = 0usize;
    for t in ERP_TABLES {
        let started = js::now_iso();
        let job = format!("sfg:{t}");
        let done: Result<()> = async {
            let rows = read_table(t).await?;
            if dry_run {
                let current = count(db, "SELECT count(*)::int AS n FROM erp_snapshot WHERE table_name = $1", &[json!(t)]).await?;
                counts.set(t, obj! { "current" => current, "next" => rows.len() });
                if rows.is_empty() {
                    failed.push(t.to_string());
                } else {
                    tables += 1;
                }
                return Ok(());
            }
            let n = replace_erp_table(db, t, &rows).await?;
            db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", &[json!(job), json!(started), json!(n)]).await?;
            tables += 1;
            Ok(())
        }
        .await;
        if let Err(e) = done {
            failed.push(t.to_string());
            if !dry_run {
                db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", &[json!(job), json!(started), json!(slice16(&crate::jsv::errmsg(&e), 500))]).await?;
            }
        }
    }
    if dry_run {
        return Ok(obj! { "tables" => tables, "failed" => failed, "counts" => counts });
    }
    Ok(obj! { "tables" => tables, "failed" => failed, "history" => save_history(db, &js::today_ist()).await? })
}

#[cfg(test)]
mod tests;
