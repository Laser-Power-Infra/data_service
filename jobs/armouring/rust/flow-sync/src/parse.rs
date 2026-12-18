//! What each source gives, turned into rows. No I/O here.
//! Rewritten from armouring-dashboard lib/flow/sources/util.ts, erp-dumps.ts, terminal.ts, employees.ts,
//! tender-dashboard.ts, enquiries.ts, mail-trail.ts, contract-cost.ts, powerbi.ts and the row building inside
//! scripts/flow-sync.ts READERS. Rows keep the old code's field names; the store turns them into column names.

use std::{collections::HashMap, sync::LazyLock};

use anyhow::{bail, Result};
use job_base::{js, json, Value};
use regex::Regex;
use serde_json::Map;

pub type Row = Map<String, Value>;

static NULL: Value = Value::Null;

/// A JavaScript regex as Rust's: \d, \w and \b know ASCII only there, and \s is JavaScript's white space.
pub fn re(pattern: &str) -> Regex {
    let p = pattern.replace(r"\d", "[0-9]").replace(r"\w", "[0-9A-Za-z_]").replace(r"\s", r"[\s\x{FEFF}--\x{85}]").replace(r"\b", r"(?-u:\b)");
    Regex::new(&p).unwrap_or_else(|e| panic!("{pattern}: {e}"))
}

macro_rules! rx {
    ($name:ident, $pattern:expr) => {
        static $name: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| $crate::parse::re($pattern));
    };
}
pub(crate) use rx;

/// A JavaScript Map with text keys: a key set again keeps its first place and takes the new value.
pub struct Keyed<T> {
    at: HashMap<String, usize>,
    pub items: Vec<(String, T)>,
}

impl<T> Default for Keyed<T> {
    fn default() -> Self {
        Keyed { at: HashMap::new(), items: Vec::new() }
    }
}

impl<T> Keyed<T> {
    pub fn set(&mut self, key: String, value: T) {
        match self.at.get(&key) {
            Some(&i) => self.items[i].1 = value,
            None => {
                self.at.insert(key.clone(), self.items.len());
                self.items.push((key, value));
            }
        }
    }
    pub fn get(&self, key: &str) -> Option<&T> {
        self.at.get(key).map(|&i| &self.items[i].1)
    }
    pub fn has(&self, key: &str) -> bool {
        self.at.contains_key(key)
    }
    pub fn into_values(self) -> Vec<T> {
        self.items.into_iter().map(|(_, v)| v).collect()
    }
}

/// `String(v)`: a list is its items joined with commas, an object is "[object Object]".
pub fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        other => js::text(other),
    }
}

/// JavaScript truthiness of a JSON value.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// The first `n` UTF-16 units of a text, as `s.slice(0, n)` counts them.
pub fn slice16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

pub fn s(v: Option<String>) -> Value {
    v.map(Value::String).unwrap_or(Value::Null)
}

pub fn n(v: Option<f64>) -> Value {
    v.map(|f| json!(f)).unwrap_or(Value::Null)
}

fn obj(v: Value) -> Row {
    match v {
        Value::Object(m) => m,
        _ => Row::new(),
    }
}

/// Trimmed text, or None for blank / null.
pub fn text(v: &Value) -> Option<String> {
    if v.is_null() {
        return None;
    }
    let full = js_string(v);
    let t = js::trim(&full);
    (!t.is_empty()).then(|| t.to_string())
}

/// A number (commas allowed), or None for blank / not a number.
pub fn num(v: &Value) -> Option<f64> {
    if let Value::Number(x) = v {
        return x.as_f64().filter(|f| f.is_finite());
    }
    let t = text(v)?.replace(',', "");
    if t.is_empty() {
        return None;
    }
    Some(js::to_number(&t)).filter(|f| f.is_finite())
}

/// `Number(v)` of a JSON value: a list is its text read as a number (`[]` is 0, `[7]` is 7).
pub fn number(v: &Value) -> f64 {
    match v {
        Value::Array(_) => js::to_number(&js_string(v)),
        _ => js::number(v),
    }
}

/// A whole number, or None.
pub fn int(v: &Value) -> Option<f64> {
    num(v).filter(|f| f.fract() == 0.0)
}

/// The ERP writes "0" (and sometimes "NA") for an empty document number.
pub fn doc_no(v: &Value) -> Option<String> {
    text(v).map(|t| t.to_uppercase()).filter(|t| !matches!(t.as_str(), "0" | "NA" | "-"))
}

/// flow-sync.ts `pct`: a fraction as a percentage with two decimals.
pub fn pct(v: Option<f64>) -> Option<f64> {
    v.map(|f| js::round(f * 10000.0) / 100.0)
}

const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
rx!(DAY_MON, r"^(\d{1,2})-([a-z]{3})-(\d{2}|\d{4})$");
rx!(DAY_ISO, r"^(\d{4})-(\d{2})-(\d{2})(?:[ t]\d{2}:\d{2}(?::\d{2})?)?$");
rx!(DAY_NUM, r"^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$");
rx!(DIGITS, r"^\d+(\.\d+)?$");

fn serial_day(v: f64) -> Option<String> {
    if v > 20000.0 && v < 80000.0 {
        js::sheet_day(v)
    } else {
        None
    }
}

/// A day as yyyy-mm-dd from a Sheets serial day, "21-dec-2018", "2025-01-07 00:00:00" or "07.01.2025" (day first).
pub fn iso_day(v: &Value) -> Option<String> {
    if let Value::Number(x) = v {
        return serial_day(x.as_f64()?);
    }
    let t = text(v)?.to_lowercase();
    if let Some(m) = DAY_MON.captures(&t) {
        if let Some(i) = MON.iter().position(|x| *x == &m[2]) {
            let year = if m[3].len() == 2 { format!("20{}", &m[3]) } else { m[3].to_string() };
            return Some(format!("{year}-{:02}-{:02}", i + 1, m[1].parse::<u32>().unwrap_or(0)));
        }
    }
    if let Some(m) = DAY_ISO.captures(&t) {
        return Some(format!("{}-{}-{}", &m[1], &m[2], &m[3]));
    }
    if let Some(m) = DAY_NUM.captures(&t) {
        let (day, month) = (m[1].parse::<u32>().unwrap_or(0), m[2].parse::<u32>().unwrap_or(0));
        if (1..=12).contains(&month) && (1..=31).contains(&day) {
            return Some(format!("{}-{month:02}-{day:02}", &m[3]));
        }
    }
    if DIGITS.is_match(&t) {
        return serial_day(js::to_number(&t));
    }
    None
}

/// An ISO timestamp (an Indian midnight stored in UTC) as the Indian calendar day; any other text `Date.parse` reads
/// is read the same way. Fails for a time beyond the Date range, as the old code's toISOString does.
pub fn ist_day(v: &Value) -> Result<Option<String>> {
    let Some(t) = text(v) else { return Ok(None) };
    match crate::jsdate::parse(&t) {
        Some(ms) => crate::jsdate::ist_day_of(ms).map(Some),
        None => Ok(iso_day(&Value::String(t))),
    }
}

/// A sheet tab read by header NAME (columns may move). A missing column or a short row gives null.
pub struct Tab<'a> {
    at: HashMap<String, usize>,
    pub rows: &'a [Vec<Value>],
}

impl<'a> Tab<'a> {
    pub fn new(values: &'a [Vec<Value>]) -> Tab<'a> {
        let (head, rows) = values.split_first().map(|(h, r)| (h.as_slice(), r)).unwrap_or((&[], &[]));
        let name = |h: &Value| js::trim(&if h.is_null() { String::new() } else { js_string(h) }).to_uppercase();
        Tab { at: head.iter().enumerate().map(|(i, h)| (name(h), i)).collect(), rows }
    }
    pub fn has(&self, name: &str) -> bool {
        self.at.contains_key(&name.to_uppercase())
    }
    pub fn get<'r>(&self, row: &'r [Value], name: &str) -> &'r Value {
        self.at.get(&name.to_uppercase()).and_then(|&i| row.get(i)).unwrap_or(&NULL)
    }
}

/// Fails when a tab lacks a column the parser needs, so a renamed column is a loud failure, not silent nulls.
pub fn require_columns<'a>(values: &'a [Vec<Value>], tab: &str, names: &[&str]) -> Result<Tab<'a>> {
    let t = Tab::new(values);
    let missing: Vec<&str> = names.iter().copied().filter(|c| !t.has(c)).collect();
    if !missing.is_empty() {
        bail!("{tab}: column(s) not found: {}", missing.join(", "));
    }
    Ok(t)
}

/// Column letter for a 1-based column number (27 -> AA).
pub fn col_letter(mut i: usize) -> String {
    let mut out = String::new();
    while i > 0 {
        out.insert(0, (b'A' + ((i - 1) % 26) as u8) as char);
        i = (i - 1) / 26;
    }
    out
}

rx!(COMPANY_ADDRESS, r"(?i)[A-Za-z0-9._%+-]+@laserpowerinfra\.com");
/// Keeps @laserpowerinfra.com addresses; any other sender becomes "external".
pub fn company_sender(from: &Value) -> Option<String> {
    let t = text(from)?;
    Some(COMPANY_ADDRESS.find(&t).map(|m| m.as_str().to_lowercase()).unwrap_or_else(|| "external".into()))
}

rx!(OTHER_BUSINESS_RE, r"(?i)\b(GMD|CEEBUILD|CEE ?BUILD|UIC|DAIL?MER|GMDALUI)\b");
/// GMD, Ceebuild, UIC and Dailmer are never read in.
pub fn other_business(text: &str) -> bool {
    OTHER_BUSINESS_RE.is_match(text)
}

// ---- erp-dumps.ts ----

pub const ERP_DUMP_SHEET: &str = "1N0JX5fOqta71lKGA99iOz9OZ66MtQOn7dlGxhqtzR4w";
pub const TENDER_TAB: &str = "TENDER DUMP";
pub const QUOTATION_TAB: &str = "QTN DUMP";
pub const CONTRACT_TAB: &str = "CONT DUMP";

/// TENDER DUMP -> tender rows, the dashboard's fields left null.
pub fn parse_tender_dump(values: &[Vec<Value>]) -> Result<Vec<Row>> {
    let t = require_columns(values, TENDER_TAB, &["VRNO", "VRDATE", "TENDER REFNO"])?;
    let mut out = Keyed::default();
    for r in t.rows {
        let Some(vrno) = doc_no(t.get(r, "VRNO")) else { continue };
        let row = json!({
            "tenderVrno": vrno,
            "tenderRefNo": text(t.get(r, "TENDER REFNO")),
            "vrDate": iso_day(t.get(r, "VRDATE")),
            "utility": text(t.get(r, "UTILITY NAME")),
            "customer": text(t.get(r, "CUSTOMER NAME")),
            "description": text(t.get(r, "TENDER DESC")),
            "tenderType": text(t.get(r, "TENDER TYPE NAME")),
            "dueDate": iso_day(t.get(r, "DUE DATE")),
            "bidSubmitted": iso_day(t.get(r, "BID SUBMITTED DATE")),
            "minQtnLakh": num(t.get(r, "MIN QTN AMT (LAKHS)")),
            "maxQtnLakh": num(t.get(r, "MAX QTN AMT (LAKHS)")),
            "aiRelevance": null, "approvals": null, "assignedTo": null, "participation": null, "participationReason": null, "result": null, "emd": null, "won": null,
        });
        out.set(vrno, obj(row));
    }
    Ok(out.into_values())
}

/// QTN DUMP -> one row per quotation no. + SLNO; a repeated line keeps the last row.
pub fn parse_quotation_dump(values: &[Vec<Value>]) -> Result<Vec<Row>> {
    let t = require_columns(values, QUOTATION_TAB, &["QUOTATION_NO", "SLNO", "TENDER_VRNO", "ENQUIRY_NO", "CONTRACT_NO"])?;
    let mut out = Keyed::default();
    for r in t.rows {
        let (Some(no), Some(slno)) = (doc_no(t.get(r, "QUOTATION_NO")), int(t.get(r, "SLNO"))) else { continue };
        let row = json!({
            "quotationNo": no,
            "slno": slno,
            "quotationDate": iso_day(t.get(r, "QUOTATION_DATE")),
            "tenderVrno": doc_no(t.get(r, "TENDER_VRNO")),
            "enquiryNo": doc_no(t.get(r, "ENQUIRY_NO")),
            "enquirySlno": int(t.get(r, "ENQUIRY_SLNO")),
            "accCode": text(t.get(r, "ACC_CODE")),
            "client": text(t.get(r, "CLIENT")),
            "projectName": text(t.get(r, "PROJECT_NAME")),
            "itemCode": text(t.get(r, "ITEM_CODE")),
            "itemName": text(t.get(r, "ITEM_NAME")),
            "um": text(t.get(r, "UM")),
            "qty": num(t.get(r, "QUOTATION_QTY")),
            "value": num(t.get(r, "QUOTATION_VALUE")),
            "rate": num(t.get(r, "RATE")),
            "staffCode": text(t.get(r, "OUR_STAFF_MASTER_CODE")),
            "closed": text(t.get(r, "CLOSED_FLAG")),
            "contractNo": doc_no(t.get(r, "CONTRACT_NO")),
            "contractQty": num(t.get(r, "CONTRACT_QTY")),
        });
        out.set(format!("{no}|{}", js::num_str(slno)), obj(row));
    }
    Ok(out.into_values())
}

/// CONT DUMP -> one row per contract no. + SLNO.
pub fn parse_contract_dump(values: &[Vec<Value>]) -> Result<Vec<Row>> {
    let t = require_columns(values, CONTRACT_TAB, &["CONTRACT_NO", "SLNO", "QUOTATION_NO", "TENDER_VRNO", "CONTRACT_QTY"])?;
    let mut out = Keyed::default();
    for r in t.rows {
        let (Some(no), Some(slno)) = (doc_no(t.get(r, "CONTRACT_NO")), int(t.get(r, "SLNO"))) else { continue };
        let row = json!({
            "contractNo": no,
            "slno": slno,
            "contractDate": iso_day(t.get(r, "CONTRACT_DATE")),
            "customerCode": text(t.get(r, "CUSTOMER_CODE")),
            "itemCode": text(t.get(r, "ITEM_CODE")),
            "itemName": text(t.get(r, "ITEM_NAME")),
            "partyOrderNo": text(t.get(r, "PARTY_ORDER_NO")),
            "partyOrderDate": iso_day(t.get(r, "PARTY_ORDER_DATE")),
            "quotationNo": doc_no(t.get(r, "QUOTATION_NO")),
            "quotationSlno": int(t.get(r, "QUOTATION_SLNO")),
            "tenderVrno": doc_no(t.get(r, "TENDER_VRNO")),
            "um": text(t.get(r, "UM")),
            "rate": num(t.get(r, "RATE")),
            "contractQty": num(t.get(r, "CONTRACT_QTY")),
            "cancelledQty": num(t.get(r, "CANCELLED_QTY")),
            "invoiceQty": num(t.get(r, "INVOICE_QTY")),
            "mfgClearanceQty": num(t.get(r, "MFG_CLRN_QTY")),
            "balance": num(t.get(r, "BALANCE")),
            "value": num(t.get(r, "CONT_VALUE")),
        });
        out.set(format!("{no}|{}", js::num_str(slno)), obj(row));
    }
    Ok(out.into_values())
}

// ---- terminal.ts ----

rx!(DOCKET_WHOLE, r"^(?:ENQ[\s-]*)?(\d{4,6})(?:[\s-]+\d{2}[\s-]+\d{2})?$");
rx!(DOCKET_INSIDE, r"\bENQ[\s-]*(\d{4,6})\b");
/// A docket in any written form -> "ENQ-20799" (the key without the financial-year suffix).
pub fn docket_key(v: &Value) -> Option<String> {
    let t = text(v)?.to_uppercase();
    let m = DOCKET_WHOLE.captures(&t).or_else(|| DOCKET_INSIDE.captures(&t))?;
    Some(format!("ENQ-{}", &m[1]))
}

// ---- employees.ts ----

pub const EMPLOYEE_TABLE: &str = "oracle_f0e2d745"; // Oracle: EMP_MASTER

/// Laser (entity LP) staff with a code and a name; a code given twice keeps the last row.
pub fn parse_employees(rows: &[Value]) -> Vec<Row> {
    let mut out = Keyed::default();
    for r in rows {
        let (Some(code), Some(name)) = (text(&r["EMP_CODE"]), text(&r["EMP_NAME"])) else { continue };
        if text(&r["ENTITY_CODE"]).unwrap_or_else(|| "LP".into()) != "LP" {
            continue;
        }
        let row = json!({ "empCode": code, "name": name, "department": text(&r["DEPT_NAME"]), "designation": text(&r["DESIG_NAME"]), "costCentre": text(&r["COST_NAME"]), "category": text(&r["CATEGORY"]) });
        out.set(code, obj(row));
    }
    out.into_values()
}

/// flow-sync.ts READERS.staff.
pub fn staff_rows(employees: &[Row]) -> Vec<Row> {
    employees.iter().map(|e| obj(json!({ "staffCode": e["empCode"], "name": e["name"], "department": e["department"], "designation": e["designation"] }))).collect()
}

// ---- flow-sync.ts READERS.rmRates ----

rx!(LEADING_DAY, r"^(\d{4}-\d{2}-\d{2})");

/// `r.col?.trim()`: JavaScript fails on a value that is neither text nor null, and that failure is the source's problem.
fn trimmed(r: &Value, col: &str) -> Result<Option<String>> {
    match r.get(col) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(t)) => Ok(Some(js::trim(t).to_string())),
        Some(_) => bail!("r.{col}?.trim is not a function"),
    }
}

/// RM rate by date (SFG Data API date_wise_rm_rate).
pub fn rm_rate_rows(rows: &[Value]) -> Result<Vec<Row>> {
    let day = |v: Option<&Value>| -> Option<String> {
        let t = match v {
            None | Some(Value::Null) => String::new(),
            Some(x) => js_string(x),
        };
        LEADING_DAY.captures(&t).map(|m| m[1].to_string())
    };
    let mut out = Vec::new();
    for r in rows {
        let item_code = trimmed(r, "item_code")?.filter(|c| !c.is_empty());
        let from_date = day(r.get("from_date"));
        let (Some(item_code), Some(from_date)) = (item_code, from_date) else { continue };
        // `r.rate !== null && Number.isFinite(Number(r.rate))`: a missing rate is undefined, which is not a number
        let rate = r.get("rate").filter(|v| !v.is_null()).map(number).filter(|f| f.is_finite());
        let item_name = trimmed(r, "item_name")?.filter(|x| !x.is_empty());
        out.push(obj(json!({ "itemCode": item_code, "fromDate": from_date, "toDate": day(r.get("to_date")), "rate": rate, "itemName": item_name })));
    }
    Ok(out)
}

// ---- tender-dashboard.ts ----

rx!(TM_NO, r"(?i)TM\d{2}Y-\d{5}\b");
/// The first ERP tender no. (TM26Y-00111) in a text that does not follow a letter or digit, upper case.
fn tm_no(text: &str) -> Option<String> {
    let mut from = 0;
    while let Some(m) = TM_NO.find_at(text, from) {
        if !text[..m.start()].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric()) {
            return Some(m.as_str().to_uppercase());
        }
        from = m.start() + 1;
    }
    None
}

/// `decodeURIComponent`, or the text as it is when it is not well formed.
fn safe_decode(text: &str) -> String {
    let b = text.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        if b[i] == b'%' {
            let Some(hex) = text.get(i + 1..i + 3).filter(|h| h.bytes().all(|c| c.is_ascii_hexdigit())) else { return text.to_string() };
            out.push(u8::from_str_radix(hex, 16).unwrap_or(0));
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

fn or_empty(v: &Value) -> String {
    if v.is_null() {
        String::new()
    } else {
        js_string(v)
    }
}

fn boolean(v: &Value) -> Value {
    if v.is_boolean() {
        v.clone()
    } else {
        Value::Null
    }
}

/// Rows of /api/executive-tenders.
pub fn parse_executive_tenders(rows: &[Value]) -> Result<Vec<Row>> {
    let mut out = Vec::new();
    for r in rows {
        let Some(id) = text(&r["id"]) else { continue };
        let docket = text(&r["docketNo"]).filter(|d| d.bytes().any(|c| c.is_ascii_digit()));
        out.push(obj(json!({
            "id": id,
            "docketNo": docket,
            "tenderVrno": tm_no(&safe_decode(&or_empty(&r["attachmentUrl"]))),
            "refNo": text(&r["tenderNoNitNo"]),
            "typeOfTender": text(&r["typeOfTender"]),
            "client": text(&r["nameOfTheClient"]),
            "description": text(&r["nameOfWorkDescription"]),
            "lastDate": ist_day(&r["lastDateOfSubmission"])?,
            "submittedDate": ist_day(&r["tenderSubmittedDate"])?,
            "openingDate": ist_day(&r["tenderOpeningDate"])?,
            "managementDecision": text(&r["managementDecision"]),
            "participated": boolean(&r["participated"]),
            "preparedBy": text(&r["tenderPrepareBy"]),
            "status": text(&r["currentStatus"]),
            "reason": text(&r["reason"]),
            "diffFromL1Pct": num(&r["diffPercentFromL1"]),
            "diffFromL2Pct": num(&r["diffPercentFromL2"]),
            "loiPoNoAndDate": text(&r["loiPoNoAndDate"]),
            "emdAmount": num(&r["emdAmountRs"]),
            "emdMode": text(&r["emdPaymentMode"]),
            "bgNoUtrNo": text(&r["bgNoUtrNo"]),
            "reverseAuction": boolean(&r["reverseAuctionApplicable"]),
            "updatedAt": text(&r["updatedAt"]),
        })));
    }
    Ok(out)
}

/// Rows of /api/emd. Contact e-mail, phone and address are not kept.
pub fn parse_emd(rows: &[Value]) -> Result<Vec<Row>> {
    let mut out = Vec::new();
    for r in rows {
        let Some(id) = text(&r["id"]) else { continue };
        out.push(obj(json!({
            "id": id,
            "tenderVrno": tm_no(&or_empty(&r["tmNo"])),
            "tenderNo": text(&r["tenderNo"]),
            "docketNo": text(&r["docketNo"]),
            "customer": text(&r["customerName"]),
            "emdType": text(&r["emdType"]),
            "emdAmount": num(&r["emdAmt"]),
            "bgNo": text(&r["bgNo"]),
            "bgAmount": num(&r["bgAmtLocal"]),
            "bgDate": ist_day(&r["bgDate"])?,
            "expiryDate": ist_day(&r["expiryDate"])?,
            "chequeDdNo": text(&r["chDdNo"]),
            "refundStatus": text(&r["statusRefundedPending"]),
            "tenderStatus": text(&r["statusOfTender"]),
            "accountHolder": text(&r["acHolder"]).or_else(|| text(&r["staffName"])),
        })));
    }
    Ok(out)
}

/// Stage 0 fields from one row of the executive register.
pub fn executive_to_tender_patch(e: &Row) -> Row {
    let status = e["status"].as_str().unwrap_or("").to_uppercase();
    let (d1, d2) = (e["diffFromL1Pct"].as_f64(), e["diffFromL2Pct"].as_f64());
    let from = |d: Option<f64>, rank: &str| d.map(|x| format!("{} % from {rank}", js::to_fixed(x * 100.0, 2)));
    let approvals = if truthy(&e["managementDecision"]) { json!({ "app": null, "aps": null, "apm": e["managementDecision"] }) } else { Value::Null };
    let participation = match &e["participated"] {
        Value::Bool(false) => json!("Not participated"),
        Value::Bool(true) => json!("Post"),
        _ => Value::Null,
    };
    let result = if d1.is_some() || d2.is_some() || status.contains("L1") {
        json!({ "ourRank": status.contains("WE ARE L1").then_some("L1"), "l1": from(d1, "L1"), "l2": from(d2, "L2"), "competitors": null })
    } else {
        Value::Null
    };
    let emd = if !e["emdAmount"].is_null() || truthy(&e["bgNoUtrNo"]) {
        json!({ "emd": e["emdAmount"].as_f64().map(js::num_str), "bg": e["emdMode"], "utr": e["bgNoUtrNo"] })
    } else {
        Value::Null
    };
    let won = if status.contains("AWARDED") || status.contains("WE ARE L1") {
        json!(true)
    } else if ["REJECTED", "CANCELLED", "NOT PARTICIPATED"].iter().any(|w| status.contains(w)) {
        json!(false)
    } else {
        Value::Null
    };
    obj(json!({ "approvals": approvals, "assignedTo": e["preparedBy"], "participation": participation, "participationReason": e["reason"], "result": result, "emd": emd, "won": won }))
}

/// flow-sync.ts READERS.tenderDashboard: the executive register with its EMD record, as tender rows.
pub fn tender_dashboard_rows(exec: &[Row], emd: &[Row]) -> Vec<Row> {
    let mut emd_of: Keyed<&Row> = Keyed::default();
    for m in emd {
        for k in [&m["tenderVrno"], &m["docketNo"]] {
            if let Some(k) = k.as_str().filter(|k| !k.is_empty()) {
                emd_of.set(k.to_string(), m);
            }
        }
    }
    let find = |k: &Value| k.as_str().filter(|k| !k.is_empty()).and_then(|k| emd_of.get(k)).copied();
    exec.iter()
        .map(|e| {
            let m = find(&e["tenderVrno"]).or_else(|| find(&e["docketNo"]));
            let mut row = obj(json!({
                "tenderVrno": e["tenderVrno"].as_str().unwrap_or(""),
                "tenderRefNo": e["refNo"],
                "customer": e["client"],
                "description": e["description"],
                "tenderType": e["typeOfTender"],
                "dueDate": e["lastDate"],
                "bidSubmitted": e["submittedDate"],
                "docketNo": e["docketNo"],
                "loiPoNo": e["loiPoNoAndDate"],
                "diffPct": pct(e["diffFromL1Pct"].as_f64()),
                "deadline": e["lastDate"],
                "extra": {
                    "registerId": e["id"], "status": e["status"], "openingDate": e["openingDate"], "diffFromL2Pct": pct(e["diffFromL2Pct"].as_f64()),
                    "reverseAuction": e["reverseAuction"], "emdRefund": m.map(|m| m["refundStatus"].clone()), "updatedAt": e["updatedAt"],
                },
            }));
            row.extend(executive_to_tender_patch(e));
            if row["emd"].is_null() {
                if let Some(m) = m {
                    row.insert("emd".into(), json!({ "emd": m["emdAmount"].as_f64().map(js::num_str), "bg": m["bgNo"], "utr": m["chequeDdNo"] }));
                }
            }
            row
        })
        .collect()
}

// ---- enquiries.ts ----

/// Every live enquiry with its SmartsheetTender row and item lines. Constant SQL, no input.
pub fn enquiry_sql() -> String {
    let t = |col: &str| format!(r#"nullif(btrim(t."{col}"), '')"#);
    let e = |col: &str| format!("nullif(btrim(e.{col}::text), '')");
    format!(
        r#"
  SELECT btrim(e.docket_no) AS docket, to_char(e.enquiry_date, 'YYYY-MM-DD') AS "enquiryDate", {party} AS party, {utility} AS utility,
         {quotation_no} AS "quotationNo", to_char(e.quotation_date, 'YYYY-MM-DD') AS "quotationDate",
         coalesce({t_contract}, {e_contract}) AS "contractNo", coalesce({t_lost}, {e_lost}) AS "lostStillScope",
         {holder} AS "accountHolder", coalesce({t_alloc}, {e_alloc}) AS "allocatedTo", coalesce({t_status}, {e_status}) AS status,
         coalesce({t_mail}, {e_mail}) AS "emailId", coalesce({t_subject}, {e_subject}) AS "emailSubject",
         coalesce({t_contact}, {e_contact}) AS "contactNo", coalesce({t_ra}, {e_ra}) AS "reverseAuction",
         coalesce({t_cva}, {e_cva}) AS "cvaValue", {category} AS category, coalesce(i.item, {t_item}) AS item,
         coalesce(i.qty, {t_qty}) AS qty, coalesce({t_basis}, {e_basis}) AS "priceBasis",
         coalesce(t."aluminiumPrice"::text, {e_al}) AS "alRate", coalesce(t."copperTapePrice"::text, {e_cu}) AS "cuRate",
         {tender_no} AS "tenderRefNo", {t_attachment} AS attachment,
         t."aluminiumAlloyPrice"::text AS "alAlloyRate", t."extrudedSemiconductivePrice"::text AS "semiconRate", t."htXlpePrice"::text AS "xlpeRate",
         t."pvcTypeSt2Price"::text AS "st2Rate", t."galvanisedSteelFlatStripPrice"::text AS "steelRate", t."fillerPrice"::text AS "fillerRate"
  FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no)
  LEFT JOIN LATERAL (
    SELECT string_agg(coalesce(nullif(btrim(ei.propose_erp_item), ''), nullif(btrim(ei.party_item_name), ''), 'Item ' || ei.id), E'\n' ORDER BY ei.id) AS item,
           CASE WHEN count(DISTINCT coalesce(ei.unit, '')) = 1 THEN sum(ei.qty)::text END AS qty
    FROM enquiry_item ei WHERE ei.docket_no = e.docket_no AND ei.deleted_at IS NULL
  ) i ON true
  WHERE e.deleted_at IS NULL"#,
        party = e("party_name"),
        utility = e("utility"),
        quotation_no = e("quotation_no"),
        t_contract = t("contractNo"),
        e_contract = e("contract_no"),
        t_lost = t("LostStillScope"),
        e_lost = e("lost_still_scope"),
        holder = e("account_holder"),
        t_alloc = t("allocatedTo"),
        e_alloc = e("allocated_to"),
        t_status = t("status"),
        e_status = e("enquiry_status"),
        t_mail = t("emailId"),
        e_mail = e("enquiry_from_email"),
        t_subject = t("emailSubjectLine"),
        e_subject = e("email_subject"),
        t_contact = t("contactNo"),
        e_contact = e("enquiry_contact_no"),
        t_ra = t("reverseAuctionApplicable"),
        e_ra = e("reverse_auction"),
        t_cva = t("cvaValue"),
        e_cva = e("cva_value"),
        category = e("enquiry_category"),
        t_item = t("proposedErpItemName"),
        t_qty = t("proposedQty"),
        t_basis = t("priceBasis"),
        e_basis = e("price_basis"),
        e_al = e("rm_rate_al"),
        e_cu = e("rm_rate_cu"),
        tender_no = e("enquiry_tender_no"),
        t_attachment = t("attachmentUrl"),
    )
}

rx!(YES, r"(?i)^(y|yes|true|1)$");
rx!(NO, r"(?i)^(n|no|false|0)$");
rx!(SPACES, r"\s+");

/// One enquiry joined with its SmartsheetTender row -> the enquiry row the store takes.
pub fn to_enquiry_row(e: &Value) -> Row {
    let kind = |v: Option<String>| match v.map(|x| x.to_lowercase()).as_deref() {
        Some("tender") => json!("Tender"),
        Some("laser tender") => json!("Laser Tender"),
        Some("purchase") => json!("Purchase"),
        Some("bugetary" | "budgetary") => json!("Budgetary"), // laser-tender writes "Bugetary"
        _ => Value::Null,
    };
    let lost_or_scope = |v: Option<String>| {
        v.map(|x| match SPACES.replace_all(&x.to_uppercase(), "_").as_ref() {
            "LOST" => "Lost".to_string(),
            "STILL_SCOPE" => "Still Scope".to_string(),
            _ => x,
        })
    };
    let yes_no = |v: Option<String>| v.and_then(|x| if YES.is_match(&x) { Some(true) } else if NO.is_match(&x) { Some(false) } else { None });
    let contract = text(&e["contractNo"]);
    obj(json!({
        "docketNo": e["docket"],
        "enquiryDate": e["enquiryDate"],
        "party": text(&e["party"]),
        "utility": text(&e["utility"]),
        "quotationNo": text(&e["quotationNo"]),
        "contractNo": contract,
        // a contract makes it "Awarded", whatever was set
        "lostOrScope": if contract.is_some() { Some("Awarded".to_string()) } else { lost_or_scope(text(&e["lostStillScope"])) },
        "quotationDate": e["quotationDate"],
        "accountHolder": text(&e["accountHolder"]),
        "allocatedTo": text(&e["allocatedTo"]),
        "status": text(&e["status"]),
        "emailId": text(&e["emailId"]),
        "emailSubject": text(&e["emailSubject"]),
        "contactNo": text(&e["contactNo"]),
        "reverseAuction": yes_no(text(&e["reverseAuction"])),
        "cvaValue": num(&e["cvaValue"]),
        "cvaText": text(&e["cvaValue"]),
        "type": kind(text(&e["category"])),
        "item": text(&e["item"]),
        "tenderQty": num(&e["qty"]),
        "priceBasis": text(&e["priceBasis"]),
        "alRate": num(&e["alRate"]),
        "cuRate": num(&e["cuRate"]),
        "tenderRefNo": text(&e["tenderRefNo"]),
        "attachment": text(&e["attachment"]),
        "alAlloyRate": num(&e["alAlloyRate"]),
        "semiconRate": num(&e["semiconRate"]),
        "xlpeRate": num(&e["xlpeRate"]),
        "st2Rate": num(&e["st2Rate"]),
        "steelRate": num(&e["steelRate"]),
        "fillerRate": num(&e["fillerRate"]),
        "source": "terminal",
        "needsHuman": false,
        "needsHumanWhy": null,
    }))
}

// ---- mail-trail.ts ----

pub const MAIL_MAPPING_SHEET: &str = "1589ghckqGydZe-yiPstvdaPGWGr-cCu9xIyusa0Y8N8";
pub const MAIL_MAPPING_TAB: &str = "MAPPING";

static PATTERNS: LazyLock<[(&str, Regex); 6]> = LazyLock::new(|| {
    [
        ("contract", re(r"(?i)\b(?:S[1-5]\d{2}Y|RC\d{2}Y)-\d{5}\b")),
        ("quotation", re(r"(?i)\bL[QTGBD]\d{2}[YO]-\d{5}\b")),
        ("mc", re(r"(?i)\bL[1-9]\d{2}Y-\d{5}\b")),
        ("offer", re(r"(?i)\bO[1-9]\d{2}Y-\d{1,5}\b")),
        ("di", re(r"(?i)\bD[1-9]\d{2}Y-\d{1,5}\b")),
        ("productionOrder", re(r"(?i)\bP[1-9]\d{2}Y-\d{5}\b")),
    ]
});
rx!(DOCKET_WRITTEN, r"(?i)\bENQ[\s-]*\d{4,6}(?:-\d{2}-\d{2})?");

/// The first docket written in a text ("ENQ 20418", "ENQ-20799-25-26"), as its key.
pub fn docket_in(text: &str) -> Option<String> {
    DOCKET_WRITTEN.find(text).and_then(|d| docket_key(&json!(d.as_str())))
}

/// Every document number written in a text, with its kind.
pub fn order_keys_in(text: &str) -> Vec<(String, &'static str)> {
    let mut out = Keyed::default();
    for (kind, pattern) in PATTERNS.iter() {
        for m in pattern.find_iter(text) {
            out.set(m.as_str().to_uppercase(), *kind);
        }
    }
    if let Some(d) = docket_in(text) {
        out.set(d, "docket");
    }
    out.items
}

rx!(PLACEHOLDER, r"(?i)^(nill?|na|copies|confirmation|approval|booking)\b");
rx!(PARTY_LABEL, r"\b[A-Z][A-Z0-9&]*-([A-Z]{3}\d{2})\b");

/// The MAPPING tab: one row per mail attachment and order key it names. Laser rows only.
pub fn parse_mail_mapping(values: &[Vec<Value>]) -> Vec<Row> {
    let t = Tab::new(values);
    let mut out = Vec::new();
    for r in t.rows {
        if text(t.get(r, "Company")).as_deref() != Some("Laser") {
            continue;
        }
        let subject = text(t.get(r, "Mail subject"));
        let file_name = text(t.get(r, "File name"));
        let labels = text(t.get(r, "All mail labels")).unwrap_or_default();
        if other_business(&format!("{} {labels}", subject.as_deref().unwrap_or(""))) {
            continue;
        }
        let drive_link = text(t.get(r, "Drive link"));
        let mail_link = text(t.get(r, "Mail link"));
        let po_text = text(t.get(r, "PO / LOA no."));
        let mut keys = Keyed::default();
        for (key, kind) in order_keys_in(&format!("{} {} {}", subject.as_deref().unwrap_or(""), file_name.as_deref().unwrap_or(""), po_text.as_deref().unwrap_or(""))) {
            keys.set(key, kind);
        }
        if let Some(docket) = docket_key(t.get(r, "Docket no. (Sales Enquiry 3)")) {
            keys.set(docket, "docket");
        }
        // a real PO / LOA reference has a digit and is not one of the backend's placeholder words
        if let Some(po) = po_text.filter(|p| p.bytes().any(|c| c.is_ascii_digit()) && !PLACEHOLDER.is_match(p)) {
            if !keys.has(&po.to_uppercase()) {
                keys.set(po, "partyOrder");
            }
        }
        for m in PARTY_LABEL.captures_iter(&labels) {
            keys.set(m[1].to_string(), "party");
        }
        for (order_key, key_type) in keys.items {
            out.push(obj(json!({
                "orderKey": order_key,
                "keyType": key_type,
                "mailDate": iso_day(t.get(r, "Mail date")),
                "subject": subject,
                "from": company_sender(t.get(r, "From")),
                "docType": text(t.get(r, "Document type")),
                "fileName": file_name,
                "status": text(t.get(r, "Status")),
                "link": mail_link.clone().or_else(|| drive_link.clone()),
                "driveLink": drive_link,
                "source": "mail-mapping",
            })));
        }
    }
    out
}

rx!(EXTENSION, r"(?i)\.[a-z0-9]+$");

/// SFG uploaded documents: bal_mc_docs (against a contract line) and sample_docs (against a DI).
pub fn parse_sfg_docs(bal_mc_docs: &[Value], sample_docs: &[Value]) -> Vec<Row> {
    let row = |r: &Value, source: &str, order_key: &str, key_type: &str| {
        let doc_type = text(&r["doc_type"]).or_else(|| text(&r["file_name"]).map(|f| EXTENSION.replace(&f, "").into_owned()));
        obj(json!({
            "orderKey": order_key.to_uppercase(),
            "keyType": key_type,
            "mailDate": iso_day(&r["uploaded_at"]),
            "subject": null,
            "from": null,
            "docType": doc_type,
            "fileName": text(&r["file_name"]),
            "status": null,
            "link": text(&r["web_link"]),
            "driveLink": text(&r["web_link"]),
            "source": source,
        }))
    };
    let mut out = Vec::new();
    for r in bal_mc_docs {
        let contract = text(&r["vrno"]).or_else(|| text(&r["row_key"]).map(|k| k.split('|').next().unwrap_or("").to_string()));
        if let Some(c) = contract.filter(|c| !c.is_empty()) {
            out.push(row(r, "sfg-bal-mc-docs", &c, "contract"));
        }
    }
    for r in sample_docs {
        let di_no = text(&r["di_no"]).unwrap_or_default();
        let parts: Vec<&str> = di_no.split('|').collect();
        if let Some(c) = parts.first().filter(|c| !c.is_empty()) {
            out.push(row(r, "sfg-sample-docs", c, "contract"));
        }
        if let Some(d) = parts.get(2).filter(|d| !d.is_empty()) {
            out.push(row(r, "sfg-sample-docs", d, "di"));
        }
    }
    out
}

/// flow-sync.ts READERS.mailTrail: the adapter's key kinds as the store's, `from` as `sender`.
pub fn mail_trail_rows(found: Vec<Row>) -> Vec<Row> {
    fn kind(k: &str) -> Option<&str> {
        match k {
            "contract" | "quotation" | "mc" | "offer" | "di" | "docket" | "party" => Some(k),
            "productionOrder" => Some("prod_order"),
            "partyOrder" => Some("party_order"),
            _ => None,
        }
    }
    let mut out = Vec::new();
    for mut r in found {
        let Some(key_type) = r.get("keyType").and_then(Value::as_str).and_then(kind).map(str::to_owned) else { continue };
        let mut take = |k: &str| r.remove(k).unwrap_or(Value::Null);
        out.push(obj(json!({
            "orderKey": take("orderKey"), "keyType": key_type, "mailDate": take("mailDate"), "subject": take("subject"), "sender": take("from"), "docType": take("docType"),
            "fileName": take("fileName"), "status": take("status"), "link": take("link"), "driveLink": take("driveLink"), "source": take("source"),
        })));
    }
    out
}

// ---- powerbi.ts, contract-cost.ts ----

pub const POWER_BI_SHEET: &str = "1tvNGq3F4zridjgrZdk3YqIcC9WkBBk9k4MPo59rEql4";
pub const HOME_TAB: &str = "CONT EX 2 - HOME - CONT NO VRDATE";
pub const TVA_TAB: &str = "CONT EX 2 - TVA - ACC_NAME CONT NO";

/// HOME rows (cost + VA) first; TVA adds lines that only have a T VA % and PV rate. VA still a fraction here.
pub fn contract_costs(home: &[Vec<Value>], tva: &[Vec<Value>]) -> Result<Vec<Row>> {
    let nonzero = |v: Option<f64>| v.filter(|f| *f != 0.0);
    let mut out = Keyed::default();
    let h = require_columns(home, HOME_TAB, &["CONT NO", "ITEM_CODE", "MC QTY", "BAL MC", "OFFER", "INSP", "DI QTY", "BILLED"])?;
    for r in h.rows {
        let (Some(contract), Some(item)) = (doc_no(h.get(r, "CONT NO")), text(h.get(r, "ITEM_CODE"))) else { continue };
        let (today, working) = (nonzero(num(h.get(r, "TDR COST"))), nonzero(num(h.get(r, "WR COST"))));
        let row = json!({
            "contractNo": contract, "itemCode": item, "todayRateCost": today, "workingRateCost": working,
            "todayVaPct": today.and(num(h.get(r, "T VA %"))), "workingVaPct": working.and(num(h.get(r, "W VA %"))),
            "saleRateIncPv": num(h.get(r, "SALE RATE INC PV")), "pvRate": num(h.get(r, "Today's PV Rate")), "source": "home",
        });
        out.set(format!("{contract}|{item}"), obj(row));
    }
    let t = require_columns(tva, TVA_TAB, &["CONT NO", "ITEM_CODE", "BAL_BILL_QTY", "T VA %"])?;
    let mut lines = Keyed::default();
    for r in t.rows {
        let (Some(contract), Some(item)) = (doc_no(t.get(r, "CONT NO")), text(t.get(r, "ITEM_CODE"))) else { continue };
        let row = json!({
            "contractNo": contract, "itemCode": item, "todayRateCost": null, "workingRateCost": null, "todayVaPct": num(t.get(r, "T VA %")), "workingVaPct": null,
            "saleRateIncPv": null, "pvRate": num(t.get(r, "Today's PV Rate")), "source": "tva",
        });
        lines.set(format!("{contract}|{item}"), obj(row));
    }
    for (key, row) in lines.items {
        if !out.has(&key) {
            out.set(key, row);
        }
    }
    Ok(out.into_values())
}

/// flow-sync.ts READERS.contractPlans: VA as a percentage.
pub fn contract_plan_rows(costs: Vec<Row>) -> Vec<Row> {
    costs
        .into_iter()
        .map(|mut x| {
            for f in ["todayVaPct", "workingVaPct"] {
                x.insert(f.into(), n(pct(x[f].as_f64())));
            }
            x
        })
        .collect()
}

pub const CLAUDE_COSTINGS_SHEET: &str = "108aUfQhqlXK1c7Lb9Gea7d4UqW2INuACfZv2186Onus";
pub const ITEM_COSTING_TAB: &str = "ITEM COSTING";

/// CLAUDE COSTINGS "ITEM COSTING": the quotation-stage cost per enquiry item, Claude's and Touhid's side.
pub fn parse_quoted_costs(values: &[Vec<Value>]) -> Result<Vec<Row>> {
    let t = require_columns(values, ITEM_COSTING_TAB, &["Item ID", "ENQ Docket", "Quotation No", "ERP code", "RM cost/km (Claude)", "EXW/km (Touhid)"])?;
    let side = |r: &[Value], who: &str| {
        let claude = who == "Claude";
        json!({
            "rmCostPerKm": num(t.get(r, &format!("RM cost/km ({who})"))),
            "rmKgPerKm": num(t.get(r, &format!("RM kg/km total ({who})"))),
            "drumPerKm": num(t.get(r, if claude { "Drum/km (Claude - input)" } else { "Drum/km (Touhid)" })),
            "mfgPct": num(t.get(r, &format!("MFG % ({who})"))),
            "profitPct": num(t.get(r, &format!("PROF % ({who})"))),
            "exWorksPerKm": num(t.get(r, &format!("EXW/km ({who})"))),
            "freightPerKm": num(t.get(r, if claude { "Freight/km (Claude - input)" } else { "Freight/km (Touhid)" })),
            "priceInclGstFreightPerKm": num(t.get(r, &format!("Price incl GST & freight/km ({who})"))),
            "totalValue": num(t.get(r, if claude { "Total value (Claude)" } else { "Total value (Touhid, at enquiry qty)" })),
        })
    };
    let mut out = Vec::new();
    for r in t.rows {
        let Some(item_id) = text(t.get(r, "Item ID")) else { continue };
        out.push(obj(json!({
            "itemId": item_id,
            "docket": text(t.get(r, "ENQ Docket")),
            "party": text(t.get(r, "Party")),
            "utility": text(t.get(r, "Utility")),
            "quotationNo": doc_no(t.get(r, "Quotation No")),
            "itemCode": text(t.get(r, "ERP code")).map(|c| c.to_uppercase()),
            "itemName": text(t.get(r, "ERP item")),
            "qtyKm": num(t.get(r, "Qty (km)")),
            "category": text(t.get(r, "Category")),
            "claude": side(r, "Claude"),
            "touhid": side(r, "Touhid"),
        })));
    }
    Ok(out)
}

/// flow-sync.ts READERS.quotedCosts: the store's fields (the sheet's utility is not kept).
pub fn quoted_cost_rows(costs: Vec<Row>) -> Vec<Row> {
    costs
        .into_iter()
        .map(|mut q| {
            q.remove("utility");
            q
        })
        .collect()
}
