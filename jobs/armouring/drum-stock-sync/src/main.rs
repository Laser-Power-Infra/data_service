//! ERP stock of drum material at both plants (STOCK_REPORT), the drum production receipts and flange issues
//! (STK_MOVEMENT_FY), and then the system's drum indents: rows in dp_requisitions and dp_changes, nothing else
//! (no mail, no sheet, no other service).
//! Rewritten from armouring-dashboard scripts/drum-stock-sync.ts: lib/drum-purchase/erp-stock.ts, production.ts
//! (drumMovements, syncDrumProduction), auto.ts, data.ts (dpSettings, cardNeed, loadBoard), netting.ts (netFlanges),
//! settings.ts, flange.ts; apiTable of lib/cards/clone.ts, addDays of lib/cards/calendar.ts, plantToday of lib/club/load.ts.
//! Left out, because nothing this job writes or prints comes from it: the board's sheet stock, missing drums,
//! plan-backed marks and stock time (data.ts), and the production check (production.ts).
//! Checked against armouring commit 1bc8bba: none of the functions above changed. clone.ts, club/* and dhulagori/*
//! did change, but only in code this job does not call.

use std::{collections::HashMap, future::Future, sync::LazyLock, time::Duration};

use anyhow::{anyhow, bail, Result};
use armouring_common::{plant_schema, sfg, PLANTS};
use job_base::{db::whole_numbers, js, json, say, Db, Value};
use regex::Regex;

const STOCK_REPORT: &str = "oracle_894e5742";
const STK_MOVEMENT: &str = "oracle_817039f9";
const AUTO_BY: &str = "System (drum plan)";

// JavaScript's \d, \b and /i know ASCII only: [0-9] and (?-u). Its \s is S below.
macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new(&$pattern.replace("S*", r"[\s\x{FEFF}--\x{85}]*")).unwrap());
    };
}
re!(DRUM_ITEM, r"(?i-u)WOODEN FLANGE|LEGG?ING|BATTEN|LAGING|GUTKA|GUTKHA|^TS \(|TIE ROD|BUSH PLATE|^PLATE \(");
re!(STEEL_DRUM, r"(?i-u)STEEL DRUM");
re!(KGP, r"(?i-u)\bKGP\b|KHARAGPUR");
re!(NOT_WOODEN, r"STEEL|MOTOR|VALVE|MS |MILD|GEAR|HEATER|ALUMIN|STRAINER|NRV|SHAFT|MOUNTED");
re!(SEG, r"\(?S*([0-9]+)?S*SEG(?:MENT)?S*\)?");
re!(GRADE, r"G[0-9]+");
re!(C_BEFORE, r"CS*([0-9]+(?:\.[0-9]+)?)");
re!(C_AFTER, r"([0-9]+(?:\.[0-9]+)?)S*C(?-u:\b)");
re!(NUM, r"[0-9]+(?:\.[0-9]+)?");
re!(OUTER_BATTEN, r"OUTERS*(LEGG?ING|LAGING|BATTEN)");
re!(BATTEN, r"LEGG?ING|BATTEN|LAGING");
re!(GUTKA, r"GUTKA|GUTKHA");
re!(TIE_ROD, r"TIE ROD|^TS \(");
re!(BUSH_PLATE, r"BUSH PLATE|^PLATE \(");

// ---- lib/drum-purchase/flange.ts

#[derive(Debug, Clone, PartialEq)]
struct Flange {
    dia: f64,
    thick: f64,
    c: Option<f64>,
    seg: f64,
}

fn numbers(s: &str) -> Vec<f64> {
    NUM.find_iter(s).map(|m| m.as_str().parse().unwrap_or(f64::NAN)).collect()
}

/// parseFlange: a wooden flange's name -> diameter, thickness, C and segments; None when it is not one.
fn parse_flange(name: &str) -> Option<Flange> {
    let up = name.to_uppercase();
    let at = up.find("FLANGE")?;
    if NOT_WOODEN.is_match(&up) {
        return None;
    }
    let mut s = up[at + 6..].to_string();
    let mut seg = 0.0;
    // `s.replace(text, " ")` in the old code takes out the first place that text stands, which need not be the match
    if let Some((whole, n)) = SEG.captures(&s).map(|m| (m[0].to_string(), m.get(1).map_or(1.0, |d| d.as_str().parse().unwrap_or(f64::NAN)))) {
        seg = n;
        s = s.replacen(&whole, " ", 1);
    }
    s = GRADE.replace_all(&s, " ").into_owned(); // grade "G4"
    let mut c = None;
    let found = C_BEFORE.captures(&s).or_else(|| C_AFTER.captures(&s).filter(|_| NUM.find_iter(&s).count() >= 3)).map(|m| (m[0].to_string(), m[1].parse().unwrap_or(f64::NAN)));
    if let Some((whole, n)) = found {
        c = Some(n);
        s = s.replacen(&whole, " ", 1);
    }
    let n = numbers(&s);
    if n.len() < 2 {
        return None;
    }
    // C written without its letter: the thickness is the small one (up to 4 in)
    if c.is_none() && n.len() >= 3 {
        let pair = [n[1], n[2]];
        if let (Some(&thick), Some(&cc)) = (pair.iter().find(|x| **x <= 4.0), pair.iter().find(|x| **x > 4.0)) {
            return Some(Flange { dia: n[0], thick, c: Some(cc), seg });
        }
    }
    Some(Flange { dia: n[0], thick: n[1], c, seg })
}

/// `x.toFixed(2)` for a size (never below zero). Rust's {:.2} rounds the true value as JavaScript does, but sends a
/// tie to the even digit; a tie is an odd number of eighths (2.125), and JavaScript sends it up.
fn to_fixed2(x: f64) -> String {
    let eighths = x * 8.0;
    if eighths.fract() == 0.0 && eighths % 2.0 != 0.0 {
        return format!("{:.2}", (x * 100.0).ceil() / 100.0);
    }
    format!("{x:.2}")
}

/// flangeKey: "84×3+1seg C32", "43×2.25 C13", "42×2".
fn flange_key(f: &Flange) -> String {
    let fmt = |n: f64| js::num_str(js::to_number(&to_fixed2(n)));
    let seg = if f.seg != 0.0 && !f.seg.is_nan() { format!("+{}seg", js::num_str(f.seg)) } else { String::new() };
    format!("{}×{}{seg}{}", fmt(f.dia), fmt(f.thick), f.c.map(|c| format!(" C{}", fmt(c))).unwrap_or_default())
}

/// drumFlange: a drum's size -> the flange it needs, C unknown.
fn drum_flange(drum: &str) -> Option<Flange> {
    let s = drum.to_uppercase();
    let n = numbers(&s.replace("RDSO", ""));
    (n.len() >= 4).then(|| Flange { dia: n[0], thick: n[3], c: None, seg: if s.contains("SEG") { 1.0 } else { 0.0 } })
}

/// kindOf: what kind of drum material an item name is.
fn kind_of(name: &str) -> &'static str {
    let s = name.to_uppercase();
    if parse_flange(&s).is_some() {
        "flange"
    } else if OUTER_BATTEN.is_match(&s) {
        "outer_batten"
    } else if BATTEN.is_match(&s) {
        "inner_batten"
    } else if GUTKA.is_match(&s) {
        "gutka"
    } else if TIE_ROD.is_match(&s) {
        "tie_rod"
    } else if BUSH_PLATE.is_match(&s) {
        "bush_plate"
    } else {
        "other"
    }
}

/// A row of dp_items, as far as this job reads it.
struct Item {
    code: String,
    name: String,
    kind: String,
    dia: Option<f64>,
    thick: Option<f64>,
    c: Option<f64>,
    seg: f64,
}

/// matchFlange: the one item with the same diameter, thickness and segments (and C when given); None unless exactly one.
fn match_flange<'a>(f: &Flange, items: impl Iterator<Item = &'a Item>) -> Option<String> {
    let hit: Vec<&Item> = items.filter(|i| i.dia == Some(f.dia) && i.thick == Some(f.thick) && i.seg == f.seg && (f.c.is_none() || i.c == f.c)).collect();
    (hit.len() == 1).then(|| hit[0].code.clone())
}

// ---- lib/drum-purchase/erp-stock.ts and production.ts

/// `String(r.COL ?? "").trim()`.
fn cell(r: &Value, col: &str) -> String {
    js::trim(&js::text(&r[col])).to_string()
}

/// `Number(r.COL ?? 0) || 0`.
fn qty_of(r: &Value, col: &str) -> f64 {
    let n = js::number(&r[col]);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

/// plantOfGodown: Kharagpur by name, every other godown is Poly Park.
fn plant_of_godown(plant_name: &str, godown: &str) -> &'static str {
    if KGP.is_match(&format!("{plant_name} {godown}")) {
        "kgp"
    } else {
        "dhulagori"
    }
}

struct StockLine {
    code: String,
    name: String,
    unit: String,
    plant: &'static str,
    qty: f64,
}

/// Adds up rows that share a key, in the order the keys first came (a JavaScript Map).
fn add_up<T>(out: &mut Vec<T>, at: &mut HashMap<String, usize>, key: String, add: impl FnOnce(&mut T), new: impl FnOnce() -> T) {
    match at.get(&key) {
        Some(&i) => add(&mut out[i]),
        None => {
            at.insert(key, out.len());
            out.push(new());
        }
    }
}

/// drumStock: STOCK_REPORT rows -> drum material stock per item and plant. Rows are pushed one at a time, so the table is never held.
#[derive(Default)]
struct Stock {
    out: Vec<StockLine>,
    at: HashMap<String, usize>,
}

impl Stock {
    fn push(&mut self, r: &Value) {
        let (name, code) = (cell(r, "ITEM_NAME"), cell(r, "ITEM_CODE"));
        if code.is_empty() || !DRUM_ITEM.is_match(&name) || STEEL_DRUM.is_match(&name) {
            return;
        }
        let plant = plant_of_godown(&js::text(&r["PLANT_NAME"]), &js::text(&r["GODOWN_NAME"]));
        let qty = qty_of(r, "YRCLQTY_ENGINE");
        add_up(&mut self.out, &mut self.at, format!("{plant}|{code}"), |was: &mut StockLine| was.qty += qty, || {
            let unit = if r["UM"].is_null() { "NO".to_string() } else { cell(r, "UM") };
            StockLine { code: code.clone(), name: name.clone(), unit: if unit.is_empty() { "NO".into() } else { unit }, plant, qty }
        });
    }
}

#[cfg(test)]
fn drum_stock(rows: &[Value]) -> Vec<StockLine> {
    let mut s = Stock::default();
    rows.iter().for_each(|r| s.push(r));
    s.out
}

/// itemFields, with the name and unit: what dp_items holds of a stock line besides its code.
fn item_data(l: &StockLine) -> Value {
    let f = parse_flange(&l.name);
    json!({
        "name": l.name, "unit": l.unit, "kind": kind_of(&l.name),
        "dia": f.as_ref().map(|f| f.dia), "thick": f.as_ref().map(|f| f.thick), "c": f.as_ref().and_then(|f| f.c),
        "seg": f.as_ref().map_or(0.0, |f| f.seg), "flange_key": f.as_ref().map(flange_key),
    })
}

struct Movement {
    plant: &'static str,
    day: String,
    code: String,
    name: String,
    kind: &'static str,
    made: f64,
    issued: f64,
}

/// drumMovements: STK_MOVEMENT_FY rows -> drum receipts and flange issues in production, per plant, day and item.
/// Rows are pushed one at a time, so the table is never held.
#[derive(Default)]
struct Movements {
    out: Vec<Movement>,
    at: HashMap<String, usize>,
}

impl Movements {
    fn push(&mut self, r: &Value) {
        if cell(r, "TNATURE") != "PROD" {
            return;
        }
        let (code, name) = (cell(r, "ITEM_CODE"), cell(r, "ITEM_NAME"));
        // wooden drums are MD01...
        let kind = if code.starts_with("MD01") {
            "drum"
        } else if parse_flange(&name).is_some() {
            "flange"
        } else {
            return;
        };
        let made = if kind == "drum" { qty_of(r, "RECD") } else { 0.0 };
        let issued = if kind == "flange" { qty_of(r, "ISSUED") } else { 0.0 };
        if made == 0.0 && issued == 0.0 {
            return;
        }
        let plant = plant_of_godown("", &js::text(&r["GODOWN_NAME"]));
        let day: String = js::text(&r["TXN_DAY"]).chars().take(10).collect();
        add_up(
            &mut self.out,
            &mut self.at,
            format!("{plant}|{day}|{code}"),
            |was: &mut Movement| {
                was.made += made;
                was.issued += issued;
            },
            || Movement { plant, day: day.clone(), code: code.clone(), name: name.clone(), kind, made, issued },
        );
    }
}

#[cfg(test)]
fn drum_movements(rows: &[Value]) -> Vec<Movement> {
    let mut m = Movements::default();
    rows.iter().for_each(|r| m.push(r));
    m.out
}

/// `new Date(`${day}T00:00:00Z`)` as the report and the database get it. JavaScript lets the day run past the month's
/// end ("2026-02-30" is 2 March); anything else that is not a day is "Invalid Date", which no real run can store.
fn js_day(day: &str) -> String {
    let b = day.as_bytes();
    let shaped = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    let date = shaped.then(|| (day[..4].parse().ok(), day[5..7].parse().ok(), day[8..].parse::<u64>().ok())).and_then(|p| match p {
        (Some(y), Some(m), Some(d)) if (1..=31).contains(&d) => chrono::NaiveDate::from_ymd_opt(y, m, 1)?.checked_add_days(chrono::Days::new(d - 1)),
        _ => None,
    });
    date.map_or("Invalid Date".into(), |d| format!("{d}T00:00:00.000Z"))
}

/// The elements of a JSON array, taken out of the body as its chunks arrive: a page is never held whole, only the
/// chunk in hand and the element being read.
struct Rows<'a> {
    table: &'a str,
    buf: Vec<u8>,
    started: bool,
    ended: bool,
}

impl Rows<'_> {
    /// Adds `chunk` and hands every element now complete to `each`; `end` is true once no more bytes come.
    fn feed(&mut self, chunk: &[u8], end: bool, mut each: impl FnMut(Value)) -> Result<()> {
        if self.ended {
            return Ok(());
        }
        self.buf.extend_from_slice(chunk);
        let (table, mut pos) = (self.table, 0);
        while let Some(&b) = self.buf.get(pos) {
            if b.is_ascii_whitespace() || (b == b',' && self.started) {
                pos += 1;
            } else if !self.started {
                if b != b'[' {
                    bail!("SFG API {table}: not a list of rows");
                }
                (self.started, pos) = (true, pos + 1);
            } else if b == b']' {
                (self.ended, pos) = (true, pos + 1);
                break;
            } else {
                let mut one = serde_json::Deserializer::from_slice(&self.buf[pos..]).into_iter::<Value>();
                match one.next() {
                    // a number cut at the end of the chunk may go on in the next one
                    Some(Ok(v)) if end || pos + one.byte_offset() < self.buf.len() => {
                        pos += one.byte_offset();
                        each(v);
                    }
                    Some(Ok(_)) => break,
                    Some(Err(e)) if e.is_eof() && !end => break,
                    Some(Err(e)) => bail!("SFG API {table}: {e}"),
                    None => break,
                }
            }
        }
        self.buf.drain(..pos);
        match (end, self.ended, self.started) {
            (true, false, false) => bail!("SFG API {table}: not a list of rows"),
            (true, false, true) => bail!("SFG API {table}: the list of rows ends too soon"),
            _ => Ok(()),
        }
    }
}

/// apiTable (lib/cards/clone.ts): every row of one SFG Data API table, 100 000 a page, no key sent. Each row is handed to
/// `each` as it is read and then dropped, in the table's order.
async fn api_table_each(base: &str, table: &str, mut each: impl FnMut(&Value)) -> Result<()> {
    const PAGE: usize = 100_000;
    let http = job_base::http();
    for offset in (0..).step_by(PAGE) {
        let mut res = http.get(format!("{base}{table}?limit={PAGE}&offset={offset}")).timeout(Duration::from_secs(120)).send().await?;
        if !res.status().is_success() {
            bail!("SFG API {table}: HTTP {}", res.status().as_u16());
        }
        let (mut rows, mut n) = (Rows { table, buf: Vec::new(), started: false, ended: false }, 0);
        while let Some(chunk) = res.chunk().await? {
            rows.feed(&chunk, false, |v| {
                n += 1;
                each(&v)
            })?;
        }
        rows.feed(&[], true, |v| {
            n += 1;
            each(&v)
        })?;
        if n < PAGE {
            break;
        }
    }
    Ok(())
}

/// `db.$transaction`: the writes of `work` happen together or not at all.
async fn transaction<T>(db: &Db, work: impl Future<Output = Result<T>>) -> Result<T> {
    db.begin().await?;
    match work.await {
        Ok(v) => {
            db.commit().await?;
            Ok(v)
        }
        Err(e) => {
            db.rollback().await?;
            Err(e)
        }
    }
}

/// syncDrumStock: reads STOCK_REPORT and replaces the ERP stock snapshot; items are added to the item master.
async fn sync_drum_stock(db: &Db, base: &str) -> Result<Value> {
    let now = js::now_iso();
    let mut stock = Stock::default();
    api_table_each(base, STOCK_REPORT, |r| stock.push(r)).await?;
    let lines = stock.out;
    // one item per code: the last line of a code gives its name and unit
    let (mut items, mut at): (Vec<&StockLine>, HashMap<&str, usize>) = (Vec::new(), HashMap::new());
    for l in &lines {
        match at.get(l.code.as_str()) {
            Some(&i) => items[i] = l,
            None => {
                at.insert(&l.code, items.len());
                items.push(l);
            }
        }
    }
    transaction(db, async {
        for l in &items {
            let data = item_data(l);
            let mut create = data.clone();
            create["code"] = json!(l.code);
            db.upsert("dp_items", json!({ "code": l.code }), create, data).await?;
        }
        db.delete_many("dp_stock", json!({ "source": "erp" })).await?;
        let rows = lines.iter().map(|l| json!({ "plant": l.plant, "item_code": l.code, "qty": l.qty, "source": "erp", "as_of": now })).collect();
        db.create_many("dp_stock", rows, false).await
    })
    .await?;
    Ok(json!({ "items": items.len(), "lines": lines.len(), "flanges": items.iter().filter(|l| kind_of(&l.name) == "flange").count() }))
}

/// syncDrumProduction: reads STK_MOVEMENT_FY and replaces the drum production movements.
async fn sync_drum_production(db: &Db, base: &str) -> Result<Value> {
    let now = js::now_iso();
    let mut moves = Movements::default();
    api_table_each(base, STK_MOVEMENT, |r| moves.push(r)).await?;
    let moves = moves.out;
    transaction(db, async {
        db.delete_many("dp_production", json!({})).await?;
        // 2000 rows at a time (job_base's own chunk): the same report lines and SQL, without every row built at once
        for part in moves.chunks(2000) {
            let rows = part.iter().map(|m| json!({ "plant": m.plant, "day": js_day(&m.day), "item_code": m.code, "item_name": m.name, "kind": m.kind, "made": m.made, "issued": m.issued, "as_of": now })).collect();
            db.create_many("dp_production", rows, false).await?;
        }
        Ok(())
    })
    .await?;
    let total = |of: fn(&Movement) -> f64| js::round(moves.iter().fold(0.0, |a, m| a + of(m)));
    Ok(whole_numbers(&json!({ "movements": moves.len(), "drumsMade": total(|m| m.made), "flangesIssued": total(|m| m.issued) })))
}

// ---- lib/drum-purchase/settings.ts, netting.ts, data.ts: the requirement board, as far as the indents need it

/// Math.max and Math.min: not a number when either side is not.
fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}
fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// A setting in arithmetic: a key that is not there is `undefined`, so not a number.
fn jnum(v: Option<&Value>) -> f64 {
    v.map_or(f64::NAN, js::number)
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// addDays (lib/cards/calendar.ts); a day or count that is no date fails as JavaScript's toISOString does.
fn add_days(day: &str, n: f64) -> Result<String> {
    let invalid = || anyhow!("Invalid time value");
    let start = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|_| invalid())?.and_time(chrono::NaiveTime::MIN).and_utc().timestamp_millis();
    let ms = start as f64 + n * 86_400_000.0;
    if !ms.is_finite() {
        return Err(invalid());
    }
    chrono::DateTime::from_timestamp_millis(ms.trunc() as i64).map(|t| t.format("%Y-%m-%d").to_string()).ok_or_else(invalid)
}

/// The drum purchase settings the board uses, over DEFAULT_SETTINGS (withDefaults).
struct Settings {
    assembly_days: f64,
    receive_days: f64,
    grace_days: f64,
    /// defaultLead.flange: { days, perQty }
    flange_lead: Value,
}

fn settings_of(stored: &Value, plant: &str) -> Settings {
    let or = |key: &str, default: f64| stored.get(key).map_or(default, js::number);
    Settings {
        assembly_days: stored.get("assemblyDays").and_then(|a| a.get(plant)).map_or(1.0, js::number),
        receive_days: or("receiveDays", 1.0),
        grace_days: or("graceDays", 2.0),
        flange_lead: stored.get("defaultLead").and_then(|d| d.get("flange")).cloned().unwrap_or_else(|| json!({ "days": 5, "perQty": 100 })),
    }
}

/// leadDays for a flange: the vendor rule (lead days, per quantity), else the default; plus the grace days.
fn lead_days(qty: f64, rule: Option<(f64, Option<f64>)>, s: &Settings) -> Option<f64> {
    let (days, per) = match rule {
        Some((days, per)) => (days, per.unwrap_or(0.0)),
        None if !truthy(&s.flange_lead) => return None,
        None => (jnum(s.flange_lead.get("days")), s.flange_lead.get("perQty").filter(|p| truthy(p)).map_or(0.0, js::number)),
    };
    let base = if per != 0.0 && !per.is_nan() { days * jmax(1.0, (qty / per).ceil()) } else { days };
    Some(base + s.grace_days)
}

/// Drums still to make that need a flange (cardNeed's lines).
struct NeedLine {
    plant: &'static str,
    flange: String,
    flanges: f64, // drums × flanges per drum
    ready_by: String,
}

/// An open requisition that counts as supply.
struct OpenReq {
    plant: String,
    flange: String,
    balance: f64,
}

/// A row of the requirement board, as far as the indents read it.
#[derive(Debug)]
struct BoardRow {
    code: String,
    name: String,
    purchase: f64,
    ready_by: Option<String>,
    need_by: Option<String>,
    order_by: Option<String>,
    /// place of its status in the board's order: Short – late, Short – order today, Short, Stock unknown, Above plan, Covered
    rank: u8,
}

/// netFlanges: per flange of one plant, the need against stock here, free stock at the other plant and open requisitions.
/// `stock` is None when there is no ERP stock snapshot at all.
#[allow(clippy::too_many_arguments)]
fn net_flanges(plant: &str, items: &[Item], stock: Option<&HashMap<String, f64>>, lines: &[NeedLine], open: &[OpenReq], today: &str, s: &Settings, rule: impl Fn(&str) -> Option<(f64, Option<f64>)>) -> Result<Vec<BoardRow>> {
    let other = if plant == "kgp" { "dhulagori" } else { "kgp" };
    let mut rows = Vec::new();
    for f in items.iter().filter(|i| i.kind == "flange") {
        let need_at = |p: &str| lines.iter().filter(|n| n.flange == f.code && n.plant == p).fold(0.0, |a, n| a + n.flanges);
        let need = need_at(plant) + 0.0;
        let open_qty = open.iter().filter(|r| r.flange == f.code && r.plant == plant).fold(0.0, |a, r| a + jmax(0.0, r.balance));
        let none = |x: f64| x == 0.0 || x.is_nan();
        if none(need) && none(open_qty) {
            continue;
        }
        let stock_at = |p: &str| stock.map(|q| q.get(&format!("{p}|{}", f.code)).copied().unwrap_or(0.0));
        let here = stock_at(plant).unwrap_or(0.0);
        // free stock at the other plant, above its own need, moves before anything is bought; whole flanges move
        let surplus = jmax(0.0, stock_at(other).unwrap_or(0.0) - need_at(other)).floor();
        let transfer_in = jmin(jmax(0.0, need - here), surplus);
        let to_buy = jmax(0.0, need - here - transfer_in);
        let purchase = jmax(0.0, to_buy - open_qty);
        let ready_by = lines.iter().filter(|n| n.flange == f.code && n.plant == plant && !n.ready_by.is_empty()).map(|n| n.ready_by.clone()).min();
        let need_by = ready_by.as_ref().map(|d| add_days(d, -(s.assembly_days + s.receive_days))).transpose()?;
        let lead = if purchase > 0.0 { lead_days(purchase, rule(&f.code), s) } else { None };
        let order_by = match (&need_by, lead) {
            (Some(d), Some(lead)) if !d.is_empty() => Some(add_days(d, -lead)?),
            _ => None,
        };
        let rank = if none(need) {
            if none(open_qty) { 5 } else { 4 }
        } else if stock.is_none() {
            3
        } else if purchase > 0.0 {
            match order_by.as_deref() {
                Some(d) if d < today => 0,
                Some(d) if d == today => 1,
                _ => 2,
            }
        } else if open_qty > to_buy {
            4
        } else {
            5
        };
        rows.push(BoardRow { code: f.code.clone(), name: f.name.clone(), purchase, ready_by, need_by, order_by, rank });
    }
    rows.sort_by(|a, b| {
        let day = |r: &BoardRow| r.need_by.clone().unwrap_or_else(|| "9".into());
        a.rank.cmp(&b.rank).then_with(|| day(a).cmp(&day(b))).then_with(|| b.purchase.partial_cmp(&a.purchase).unwrap_or(std::cmp::Ordering::Equal))
    });
    Ok(rows)
}

/// A float column read as text (`col::text` in the SQL): the database's own digits, and JSON has no NaN or Infinity.
fn float(r: &Value, col: &str) -> Option<f64> {
    r[col].as_str().map(js::to_number)
}

fn text(r: &Value, col: &str) -> String {
    r[col].as_str().unwrap_or_default().to_string()
}

/// cardNeed: drums still to make on each plant's latest card with drum needs, as flange need.
async fn card_need(db: &Db, items: &[Item], bom: &[Value]) -> Result<Vec<NeedLine>> {
    let is_flange = |code: &str| items.iter().any(|i| i.code == code && i.kind == "flange");
    // drum code -> (flange, flanges per drum); a later BOM line of the drum wins
    let flange_of: HashMap<String, (String, f64)> = bom.iter().filter(|b| is_flange(&text(b, "item_code"))).map(|b| (text(b, "drum_code"), (text(b, "item_code"), float(b, "qty_per_drum").unwrap_or(f64::NAN)))).collect();
    let mut lines = Vec::new();
    for plant in PLANTS {
        let p = db.in_schema(plant_schema(plant));
        let latest = format!("select i.id from {} i where exists (select 1 from {} n where n.issue_id = i.id) order by i.id desc limit 1", p.t("card_issues"), p.t("card_drum_need"));
        // the old code takes a failed read here as "no card"
        let Some(issue) = p.one(&latest, &[]).await.ok().flatten() else { continue };
        let need = p.rows(&format!("select drum_code, drum_size, to_assemble, ready_by, prod_order from {} where issue_id = $1 and to_assemble > 0", p.t("card_drum_need")), &[issue["id"].clone()]).await?;
        // read as the old code reads it; its figures only feed the board's sheet stock column
        p.rows(&format!("select drum_code from {} where issue_id = $1", p.t("card_drum_stock")), &[issue["id"].clone()]).await?;
        for n in &need {
            let by_bom = n["drum_code"].as_str().filter(|c| !c.is_empty()).and_then(|c| flange_of.get(c)).cloned();
            let by_size = || drum_flange(&text(n, "drum_size")).and_then(|df| match_flange(&df, items.iter().filter(|i| i.kind == "flange"))).map(|code| (code, 2.0));
            // a drum with no flange known is a "missing" line of the web board: not an indent
            let Some((flange, per)) = by_bom.or_else(by_size) else { continue };
            lines.push(NeedLine { plant, flange, flanges: js::number(&n["to_assemble"]) * per, ready_by: text(n, "ready_by") });
        }
    }
    Ok(lines)
}

/// loadBoard: the requirement board of one plant (its rows only).
async fn load_board(db: &Db, plant: &str, today: &str) -> Result<Vec<BoardRow>> {
    let t = |table: &str| db.t(table);
    let stored = db.one(&format!("select value from {} where key = $1", t("settings")), &[json!("dp_settings")]).await?.map_or(Value::Null, |r| r["value"].clone());
    let items: Vec<Item> = db
        .rows(&format!("select code, name, kind, dia::text, thick::text, c::text, seg from {}", t("dp_items")), &[])
        .await?
        .iter()
        .map(|r| Item { code: text(r, "code"), name: text(r, "name"), kind: text(r, "kind"), dia: float(r, "dia"), thick: float(r, "thick"), c: float(r, "c"), seg: js::number(&r["seg"]) })
        .collect();
    let bom = db.rows(&format!("select drum_code, item_code, qty_per_drum::text from {}", t("dp_drum_bom")), &[]).await?;
    let stock = db.rows(&format!("select plant, item_code, qty::text from {} where source = 'erp'", t("dp_stock")), &[]).await?;
    // Prisma's NOT { approval: "CANCELLED" } is `approval <> 'CANCELLED'`: a requisition with no approval yet is not read
    let reqs = db.rows(&format!("select plant, item_code, qty::text, delivered::text, source, approval from {} where (status is null or status = 'PENDING') and approval <> 'CANCELLED' and item_code is not null", t("dp_requisitions")), &[]).await?;
    let rules = db.rows(&format!("select plant, item_group, lead_days::text, per_qty::text from {} where active = true and lead_days is not null order by priority asc", t("dp_vendor_rules")), &[]).await?;
    let lines = card_need(db, &items, &bom).await?;
    let qty: HashMap<String, f64> = stock.iter().map(|s| (format!("{}|{}", text(s, "plant"), text(s, "item_code")), float(s, "qty").unwrap_or(f64::NAN))).collect();
    // system indents awaiting approval are proposals, not supply
    let open: Vec<OpenReq> = reqs
        .iter()
        .filter(|r| !(r["source"] == "auto" && r["approval"].is_null()))
        .map(|r| OpenReq { plant: text(r, "plant"), flange: text(r, "item_code"), balance: float(r, "qty").unwrap_or(f64::NAN) - float(r, "delivered").unwrap_or(f64::NAN) })
        .collect();
    net_flanges(plant, &items, (!stock.is_empty()).then_some(&qty), &lines, &open, today, &settings_of(&stored, plant), |code| vendor_rule(&rules, plant, code))
}

/// The plant's first delivery-time rule for the item or for flanges: (lead days, per quantity).
fn vendor_rule(rules: &[Value], plant: &str, code: &str) -> Option<(f64, Option<f64>)> {
    rules.iter().find(|x| x["plant"] == plant && (x["item_group"] == code || x["item_group"] == "flange")).map(|x| (float(x, "lead_days").unwrap_or(f64::NAN), float(x, "per_qty")))
}

// ---- lib/drum-purchase/auto.ts

#[derive(Debug, PartialEq)]
struct Pending {
    req_no: i64,
    item_code: Option<String>,
    qty: f64,
}

#[derive(Debug, Default, PartialEq)]
struct AutoPlan {
    /// (item code, name, qty, remarks)
    create: Vec<(String, String, f64, Option<String>)>,
    /// (req no, qty, was, remarks)
    update: Vec<(i64, f64, f64, Option<String>)>,
    /// (req no, qty)
    withdraw: Vec<(i64, f64)>,
}

/// autoPlan: what to do with the indents awaiting approval, given the board.
fn auto_plan(rows: &[BoardRow], pending: Vec<Pending>) -> AutoPlan {
    let mut plan = AutoPlan::default();
    // item code -> its pending indents, in the order the codes first came
    let mut left: Vec<(String, Vec<Pending>)> = Vec::new();
    for p in pending {
        let code = p.item_code.clone().unwrap_or_default();
        match left.iter_mut().find(|(c, _)| *c == code) {
            Some((_, ps)) => ps.push(p),
            None => left.push((code, vec![p])),
        }
    }
    for r in rows {
        let qty = (r.purchase - 1e-9).ceil();
        let mut mine = left.iter().position(|(c, _)| *c == r.code).map(|i| left.remove(i).1).unwrap_or_default();
        mine.sort_by_key(|p| p.req_no);
        let mut mine = mine.into_iter();
        let keep = mine.next();
        plan.withdraw.extend(mine.map(|e| (e.req_no, e.qty)));
        let remarks = || r.need_by.as_ref().filter(|d| !d.is_empty()).map(|need_by| format!("Needed by {need_by}; order by {} (first drum ready by {})", r.order_by.as_deref().unwrap_or("–"), r.ready_by.as_deref().unwrap_or("–")));
        match keep {
            Some(keep) if qty <= 0.0 => plan.withdraw.push((keep.req_no, keep.qty)),
            _ if qty <= 0.0 => {}
            None => plan.create.push((r.code.clone(), r.name.clone(), qty, remarks())),
            Some(keep) if keep.qty != qty => plan.update.push((keep.req_no, qty, keep.qty, remarks())),
            Some(_) => {}
        }
    }
    // flanges no longer on the board at all
    plan.withdraw.extend(left.into_iter().flat_map(|(_, ps)| ps).map(|p| (p.req_no, p.qty)));
    plan
}

/// raiseAutoIndents: raises, updates and withdraws the system indents of one plant; (raised, updated, withdrawn).
async fn raise_auto_indents(db: &Db, plant: &str) -> Result<(usize, usize, usize)> {
    let now = js::now_iso();
    let reqs = db.t("dp_requisitions");
    let board = load_board(db, plant, &js::today_ist()).await?;
    let pending = db
        .rows(&format!("select req_no, item_code, qty::text from {reqs} where plant = $1 and source = 'auto' and approval is null"), &[json!(plant)])
        .await?
        .iter()
        .map(|r| Pending { req_no: r["req_no"].as_i64().unwrap_or(0), item_code: r["item_code"].as_str().map(str::to_owned), qty: float(r, "qty").unwrap_or(f64::NAN) })
        .collect();
    let plan = auto_plan(&board, pending);
    let log = |key: i64, field: &'static str, old: Option<String>, new: Option<String>| db.create("dp_changes", json!({ "by": AUTO_BY, "tbl": "requisition", "key": key.to_string(), "field": field, "old_value": old, "new_value": new }));
    let mut next = db.one(&format!("select max(req_no) as m from {reqs}"), &[]).await?.and_then(|r| r["m"].as_i64()).unwrap_or(0) + 1;
    for (item_code, name, qty, remarks) in &plan.create {
        let req_no = next;
        next += 1;
        db.create("dp_requisitions", json!({ "req_no": req_no, "date": now, "requester": AUTO_BY, "plant": plant, "item_text": name, "item_code": item_code, "qty": qty, "plan_backed": true, "remarks": remarks, "source": "auto", "created_by": AUTO_BY })).await?;
        log(req_no, "raised for approval", None, Some(format!("{} × {name}", js::num_str(*qty)))).await?;
    }
    for (req_no, qty, was, remarks) in &plan.update {
        db.update("dp_requisitions", json!({ "req_no": req_no }), json!({ "qty": qty, "remarks": remarks })).await?;
        log(*req_no, "qty (plan changed)", Some(js::num_str(*was)), Some(js::num_str(*qty))).await?;
    }
    for (req_no, qty) in &plan.withdraw {
        db.update("dp_requisitions", json!({ "req_no": req_no }), json!({ "approval": "CANCELLED", "approved_by": AUTO_BY, "approved_at": now, "reason": "Withdrawn: no longer needed by the plan" })).await?;
        log(*req_no, "withdrawn (plan changed)", Some(js::num_str(*qty)), None).await?;
    }
    Ok((plan.create.len(), plan.update.len(), plan.withdraw.len()))
}

/// raiseAllAutoIndents: both plants; a failure is told in the text, it does not stop the job.
async fn raise_all_auto_indents(db: &Db) -> String {
    let mut out = Vec::new();
    for p in PLANTS {
        out.push(match raise_auto_indents(db, p).await {
            Ok((raised, updated, withdrawn)) => format!("{p}: {raised} raised, {updated} updated, {withdrawn} withdrawn"),
            Err(e) => format!("{p}: drum indents not raised – {e}"),
        });
    }
    out.join("; ")
}

async fn job() -> Result<bool> {
    let base = sfg::base().map_err(|_| anyhow!("Set SFG_DATA_API_URL in .env (LAN only)"))?;
    let db = armouring_common::db().await?;
    say!("stock", sync_drum_stock(&db, &base).await?);
    say!("production", sync_drum_production(&db, &base).await?);
    say!("system indents", raise_all_auto_indents(&db).await);
    Ok(true)
}

#[tokio::main]
async fn main() {
    // The old script does not catch a failure: Node prints it on stderr and exits 1, and it is not a printed line.
    job_base::run(async {
        job().await.or_else(|e| {
            eprintln!("{e:#}");
            Ok(false)
        })
    })
    .await
}

#[cfg(test)]
mod tests;
