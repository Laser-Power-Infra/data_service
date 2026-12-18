//! Google Sheets -> sheet_snapshot, then the typed tables and car.
//! Rewritten from lib/tender/sync/gsheets.ts and typed-tables.ts (sheets in sheets.config.json).

use std::{collections::HashMap, sync::Arc, sync::LazyLock};

use anyhow::{anyhow, bail, Result};
use job_base::{google::Google, js, json, say, Db, Value};
use regex::Regex;

use crate::{
    jsv::{array_of, slice16, Keyed, Obj, J},
    obj,
};

const CONFIG: &str = include_str!("../../../lib/tender/sync/sheets.config.json");

/// A row's header -> cell text, keys in the order JavaScript lists them (an `Obj`'s order), but each header text is stored
/// once per tab and shared by all its rows: a 79-column tab otherwise holds 79 key Strings in every row.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cells(Vec<(Arc<str>, J)>);

impl Cells {
    /// `interner`: the header texts seen so far, so equal keys share one allocation.
    pub fn from_obj(o: Obj, interner: &mut HashMap<String, Arc<str>>) -> Cells {
        Cells(
            o.0.into_iter()
                .map(|(k, v)| {
                    let key = match interner.get(&k) {
                        Some(a) => a.clone(),
                        None => {
                            let a: Arc<str> = Arc::from(k.as_str());
                            interner.insert(k, a.clone());
                            a
                        }
                    };
                    (key, v)
                })
                .collect(),
        )
    }

    fn to_obj(&self) -> Obj {
        Obj(self.0.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
    }

    pub fn get(&self, k: &str) -> Option<&J> {
        self.0.iter().find(|(x, _)| &**x == k).map(|(_, v)| v)
    }

    /// As `Obj::text`.
    pub fn text(&self, k: &str) -> Option<String> {
        match self.get(k) {
            None | Some(J::Null) => None,
            Some(v) => Some(v.js_string()),
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &J)> {
        self.0.iter().map(|(k, v)| (&**k, v))
    }

    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(k, _)| &**k)
    }
}

/// One row of a tab as sheet_snapshot holds it: its row number in the sheet and header -> cell text.
#[derive(Clone, Debug, PartialEq)]
pub struct SnapRow {
    pub row_no: i64,
    pub data: Cells,
}

impl SnapRow {
    fn stringify(&self) -> String {
        J::Obj(obj! { "row_no" => self.row_no, "data" => self.data.to_obj() }).stringify()
    }
}

/// The tender Google account (not the app's own): TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY, read only.
/// Signs in at the first read, as the old client did, so a refused sign-in fails each tab and not the whole step.
pub struct Sheets {
    email: String,
    key: String,
    google: Option<Google>,
}

impl Sheets {
    /// gsheets.ts client().
    pub fn from_env() -> Result<Sheets> {
        let (email, key) = (std::env::var("TENDER_GOOGLE_CLIENT_EMAIL").unwrap_or_default(), std::env::var("TENDER_GOOGLE_PRIVATE_KEY").unwrap_or_default());
        if email.is_empty() || key.is_empty() {
            bail!("TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY are not set");
        }
        Ok(Sheets { email, key, google: None })
    }

    /// gsheets.ts fetchTab: what people see (FORMATTED_VALUE); `exact` = numbers as stored, dates still text.
    pub async fn fetch_tab(&mut self, spreadsheet_id: &str, tab: &str, exact: bool) -> Result<Vec<Vec<Value>>> {
        if self.google.is_none() {
            self.google = Some(Google::service_account(&self.email, &self.key, &[job_base::google::SHEETS_READ], None).await?);
        }
        let google = self.google.as_ref().expect("signed in above");
        // the range is one path segment: a tab name may hold a slash, a space or a quote
        let range: String = format!("'{tab}'").bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        let query: &[(&str, &str)] = if exact { &[("valueRenderOption", "UNFORMATTED_VALUE"), ("dateTimeRenderOption", "FORMATTED_STRING")] } else { &[("valueRenderOption", "FORMATTED_VALUE")] };
        let body = google.get(&format!("https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values/{range}"), query).await?;
        // moved out of the response, not cloned: the cells exist once
        let Value::Object(mut body) = body else { return Ok(Vec::new()) };
        Ok(match body.remove("values") {
            Some(Value::Array(rows)) => rows.into_iter().map(|r| if let Value::Array(cells) = r { cells } else { Vec::new() }).collect(),
            _ => Vec::new(),
        })
    }
}

/// rows_from_grid on a copy of the grid (the tests keep theirs).
#[cfg(test)]
pub fn rows_to_snapshot(grid: &[Vec<Value>], header_row: usize, all_columns: bool) -> Vec<SnapRow> {
    rows_from_grid(grid.to_vec(), header_row, all_columns)
}

/// gsheets.ts rowsToSnapshot: 2-D grid -> snapshot rows; `header_row` is 1-based; blank rows skipped; repeated headers get _2, _3.
/// Takes the grid: each row's cell text is moved into its snapshot row and the row freed, so the tab is never held twice.
pub fn rows_from_grid(grid: Vec<Vec<Value>>, header_row: usize, all_columns: bool) -> Vec<SnapRow> {
    let empty = Vec::new();
    let head = grid.get(header_row.wrapping_sub(1)).unwrap_or(&empty);
    let width = if all_columns { grid.iter().skip(header_row).map(Vec::len).max().unwrap_or(0).max(head.len()) } else { head.len() };
    let mut seen: HashMap<String, usize> = HashMap::new();
    let keys: Vec<String> = (0..width)
        .map(|i| {
            let h = head.get(i).map(js::text).unwrap_or_default();
            let h = if js::trim(&h).is_empty() { format!("col_{}", i + 1) } else { js::trim(&h).to_string() };
            let n = seen.entry(h.clone()).or_insert(0);
            *n += 1;
            if *n == 1 {
                h
            } else {
                format!("{h}_{n}")
            }
        })
        .collect();
    let blank = |c: &Value| c.is_null() || c.as_str() == Some("");
    let mut interner: HashMap<String, Arc<str>> = HashMap::new();
    let mut out = Vec::new();
    for (r, row) in grid.into_iter().enumerate().skip(header_row) {
        if row.iter().all(blank) {
            continue;
        }
        let mut data = Obj(Vec::with_capacity(row.iter().zip(&keys).filter(|(v, _)| !blank(v)).count()));
        for (k, v) in keys.iter().zip(row) {
            if !blank(&v) {
                data.set(k.as_str(), if let Value::String(s) = v { s } else { js::text(&v) });
            }
        }
        out.push(SnapRow { row_no: r as i64 + 1, data: Cells::from_obj(data, &mut interner) });
    }
    out.shrink_to_fit();
    out
}

/// Ends a transaction the way Prisma's does: kept when the work went well, undone when it failed.
pub async fn finish<T>(db: &Db, done: Result<T>) -> Result<T> {
    match done {
        Ok(v) => {
            db.commit().await?;
            Ok(v)
        }
        Err(e) => {
            let _ = db.rollback().await;
            Err(e)
        }
    }
}

/// gsheets.ts replaceTab: the whole tab replaced in one transaction, 2000 rows per statement.
async fn replace_tab(db: &Db, sheet_key: &str, tab: &str, rows: &[SnapRow]) -> Result<usize> {
    db.begin().await?;
    let done = async {
        db.exec("DELETE FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2", &[json!(sheet_key), json!(tab)]).await?;
        for chunk in rows.chunks(2000) {
            let text = array_of(&chunk.iter().map(SnapRow::stringify).collect::<Vec<_>>());
            db.exec(
                "INSERT INTO sheet_snapshot(sheet_key,tab_name,row_no,data)
                 SELECT $1, $2, x.row_no, x.data FROM jsonb_to_recordset($3::jsonb) AS x(row_no integer, data jsonb)",
                &[json!(sheet_key), json!(tab), Value::String(text)],
            )
            .await?;
        }
        Ok(rows.len())
    }
    .await;
    finish(db, done).await
}

/// A count read as `(await db.query(...)).rows[0].n`.
pub async fn count(db: &Db, sql: &str, params: &[Value]) -> Result<i64> {
    db.one(sql, params).await?.and_then(|r| r["n"].as_i64()).ok_or_else(|| anyhow!("no count from: {sql}"))
}

/// The tabs a dry run has just read, by (sheet key, tab name).
type Fetched = HashMap<(String, String), Vec<SnapRow>>;

/// The tabs `snap` is asked for: the only ones a dry run keeps after counting them. A tab missing here would be read from
/// our stored copy instead (checked by the test that reads this file).
const NEEDED: [(&str, &str); 8] = [
    ("CIRCULARS", "DAILY RM RATES"),
    ("CIRCULARS", "DAILY MKT CP"),
    ("MASTER_BOM_ACTUAL", "NON CHAIN BOM"),
    ("CLAUDE_COSTINGS", "FREIGHT RATES"),
    ("CLAUDE_COSTINGS", "FREIGHT ABNORMAL"),
    ("CLAUDE_COSTINGS", "DRUM MASTER"),
    ("CLAUDE_COSTINGS", "DRUMS PER TRUCK MASTER"),
    ("CAR_MAINTENANCE", "Full Car List"),
];

/// A tab's rows for the typed tables: our stored copy, or in a dry run the tab just read (a tab not read falls back to the copy).
/// The read tab is moved out, so it is freed once its table is built; each tab is asked for once.
async fn snap(db: &Db, fetched: Option<&mut Fetched>, sheet_key: &str, tab: &str) -> Result<Vec<SnapRow>> {
    if let Some(rows) = fetched.and_then(|f| f.remove(&(sheet_key.to_string(), tab.to_string()))) {
        return Ok(rows);
    }
    // data as text: its keys must keep the order the database lists them in, as the old code saw them
    let rows = db.rows("SELECT row_no, data::text AS data FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2 ORDER BY row_no", &[json!(sheet_key), json!(tab)]).await?;
    let mut interner = HashMap::new();
    rows.iter()
        .map(|r| {
            let data = match J::parse(r["data"].as_str().unwrap_or("{}"))? {
                J::Obj(o) => o,
                _ => Obj::default(),
            };
            Ok(SnapRow { row_no: r["row_no"].as_i64().unwrap_or(0), data: Cells::from_obj(data, &mut interner) })
        })
        .collect()
}

/// gsheets.ts runGsheetsSync(db, "all", dryRun): every configured tab (one-time sheets left out), then the typed tables
/// and car. `dry_run`: reads every tab and returns current vs new row counts per tab and the typed-table counts.
pub async fn run(db: &Db, dry_run: bool) -> Result<Obj> {
    let mut sheets = Sheets::from_env()?;
    let config: Value = serde_json::from_str(CONFIG)?;
    let mut tabs = 0usize;
    let mut failed: Vec<String> = Vec::new();
    let mut fetched = Fetched::new();
    let mut counts = Obj::default();
    for s in config["googleSheets"].as_array().into_iter().flatten().filter(|s| s["oneTime"] != true) {
        let (key, id) = (s["key"].as_str().unwrap_or(""), s["spreadsheetId"].as_str().unwrap_or(""));
        for tab in s["tabs"].as_array().into_iter().flatten() {
            let name = tab["name"].as_str().unwrap_or("");
            let started = js::now_iso();
            let job = format!("gsheets:{key}:{name}");
            let done: Result<()> = async {
                let grid = sheets.fetch_tab(id, name, tab["exactNumbers"] == true).await?;
                let rows = rows_from_grid(grid, tab["headerRow"].as_u64().unwrap_or(1) as usize, tab["allColumns"] == true);
                if dry_run {
                    let next = rows.len();
                    // only the tabs the typed tables read stay; the others were read, parsed and counted and are freed now
                    if NEEDED.contains(&(key, name)) {
                        fetched.insert((key.to_string(), name.to_string()), rows);
                    }
                    let cur = count(db, "SELECT count(*)::int AS n FROM sheet_snapshot WHERE sheet_key=$1 AND tab_name=$2", &[json!(key), json!(name)]).await?;
                    counts.set(format!("{key}/{name}"), obj! { "current" => cur, "next" => next });
                    return Ok(());
                }
                let n = replace_tab(db, key, name, &rows).await?;
                db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", &[json!(job), json!(started), json!(n)]).await?;
                say!(format!("[{key}/{name}] {n} rows"));
                Ok(())
            }
            .await;
            match done {
                Ok(()) => tabs += 1,
                Err(e) => {
                    let msg = crate::jsv::errmsg(&e);
                    failed.push(format!("{key}/{name}"));
                    if !dry_run {
                        db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", &[json!(job), json!(started), json!(slice16(&msg, 500))]).await?;
                    }
                    say!(format!("[{key}/{name}] FAILED: {msg}"));
                }
            }
        }
    }
    let mut fetched = dry_run.then_some(&mut fetched);
    let mut typed = None;
    match load_typed_tables(db, fetched.as_deref_mut(), dry_run).await {
        Ok(t) => {
            say!("[typed tables]", serde_json::from_str::<Value>(&J::Obj(t.clone()).stringify())?);
            typed = Some(t);
        }
        Err(e) => {
            failed.push("typed tables".into());
            say!(format!("[typed tables] FAILED: {}", crate::jsv::errmsg(&e)));
        }
    }
    let mut car = None;
    match load_cars(db, fetched, dry_run).await {
        Ok(n) => {
            say!("[car]", n);
            car = Some(n);
        }
        Err(e) => {
            failed.push("car".into());
            say!(format!("[car] FAILED: {}", crate::jsv::errmsg(&e)));
        }
    }
    let mut out = obj! { "tabs" => tabs, "failed" => failed };
    if dry_run {
        out.set("counts", counts);
    }
    if let Some(t) = typed {
        out.set("typed", t);
    }
    if let Some(n) = car {
        out.set("car", n);
    }
    Ok(out)
}

// ---- typed-tables.ts: sheet_snapshot -> rm_rate, non_chain_bom, freight_rate, drum_master, drums_per_truck, car ----

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// JavaScript's \d knows ASCII digits only: [0-9].
static SHEET_DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{1,2})-([A-Za-z]{3})-([0-9]{4})$").unwrap());
static ISO_DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$").unwrap());
static WOOD_FLANGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*[Xx]").unwrap());

/// "5-Aug-2021" -> "2021-08-05"; anything else -> None.
pub fn sheet_date(s: Option<&str>) -> Option<String> {
    let m = SHEET_DATE.captures(js::trim(s.unwrap_or("")))?;
    let mon = MONTHS.iter().position(|x| *x == m[2].to_lowercase())?;
    Some(format!("{}-{:02}-{:0>2}", &m[3], mon + 1, &m[1]))
}

/// "2,492.00" -> 2492; blank, "#N/A" and text -> None.
pub fn sheet_number(s: Option<&str>) -> Option<f64> {
    let t = s.unwrap_or("").replace(',', "");
    let n = js::to_number(&t);
    (!js::trim(&t).is_empty() && n.is_finite()).then_some(n)
}

/// `String(v ?? '').trim() || null`.
fn txt(v: Option<String>) -> Option<String> {
    v.map(|s| js::trim(&s).to_string()).filter(|s| !s.is_empty())
}

fn iso_date(v: Option<String>) -> Option<String> {
    txt(v).filter(|s| ISO_DATE.is_match(s))
}

/// A header rowsToSnapshot numbered ("<name>_2") when `<name>` is a header too: the same column again.
fn is_repeat(k: &str, headers: &std::collections::HashSet<&str>) -> bool {
    k.rfind('_').is_some_and(|at| k.len() > at + 1 && k[at + 1..].bytes().all(|b| b.is_ascii_digit()) && headers.contains(&k[..at]))
}

/// Wide (dates as rows, RMs as columns) -> long. A row whose date cell is "UOM" gives the unit per RM. Rates <= 0 and
/// non-numbers are skipped. A repeated RM header keeps the first column only; a repeated date keeps the last row.
pub fn rm_rates_from_tab(rows: &[SnapRow], source_tab: &str, date_key: &str) -> Vec<Obj> {
    let headers: std::collections::HashSet<&str> = rows.iter().flat_map(|r| r.data.keys()).collect();
    let units = rows.iter().find(|r| r.data.text(date_key).is_some_and(|d| js::trim(&d).to_uppercase() == "UOM")).map(|r| &r.data);
    let mut out = Keyed::new();
    for r in rows {
        let Some(rate_date) = sheet_date(r.data.text(date_key).as_deref()) else { continue };
        for (k, v) in r.data.iter() {
            if k == date_key || is_repeat(k, &headers) {
                continue;
            }
            let Some(rate) = sheet_number(Some(&v.js_string())).filter(|n| *n > 0.0) else { continue };
            let unit = txt(units.and_then(|u| u.text(k)));
            out.set(format!("{rate_date}|{k}"), obj! { "rate_date" => rate_date.as_str(), "rm_name" => k, "rate" => rate, "rate_unit" => unit, "source_tab" => source_tab });
        }
    }
    out.rows
}

const BOM_META: [&str; 7] = ["FG Item", "ITEM SCHEDULE", "Item Name", "BOM Code", "IS BOM TOTAL", "% DIF FROM IS", "TOTAL"];

/// One row per BOM, one column per RM -> long. bom_id = "BOM Code", erp_code = "FG Item". The sheet states no unit.
pub fn non_chain_bom_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let mut out = Keyed::new();
    for r in rows {
        let Some(bom_id) = txt(r.data.text("BOM Code")) else { continue };
        for (k, v) in r.data.iter() {
            if BOM_META.contains(&k) || k.starts_with("NOT FOUND IN MRP/IS") {
                continue;
            }
            let Some(consumption) = sheet_number(Some(&v.js_string())).filter(|n| *n > 0.0) else { continue };
            out.set(format!("{bom_id}|{k}"), obj! { "bom_id" => bom_id.as_str(), "erp_code" => txt(r.data.text("FG Item")), "rm_name" => k, "consumption" => consumption, "unit" => J::Null });
        }
    }
    out.rows
}

/// FREIGHT RATES -> freight_rate, with the rate BEFORE the sheet's "+5 % when older than 6 months" (costing adds it itself).
pub fn freight_rates_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let mut out = Vec::new();
    for r in rows {
        let d = &r.data;
        let (rate_date, costing) = (iso_date(d.text("LAST_FO_DATE")), sheet_number(d.text("RATE_FOR_COSTING_PER_TRUCK").as_deref()));
        let (last, median) = (sheet_number(d.text("LAST_RATE_PER_TRUCK").as_deref()), sheet_number(d.text("MEDIAN_RATE_PER_TRUCK").as_deref()));
        let (Some(rate_date), Some(costing)) = (rate_date, costing.filter(|c| *c > 0.0)) else { continue };
        let basis = d.text("BASIS").unwrap_or_default();
        let k = if basis.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("older")) { 1.05 } else { 1.0 };
        // the sheet rounds to whole rupees
        let base = [last, median].into_iter().flatten().find(|x| (costing - x * k).abs() <= 1.0).unwrap_or(costing / k);
        let source_ref = format!("FREIGHT RATES {} ({basis})", d.text("LAST_FO").unwrap_or_default());
        out.push(obj! { "from_location" => txt(d.text("FROM")), "to_location" => txt(d.text("TO_LOC")), "to_pin" => txt(d.text("TO_PIN")), "vehicle_type" => txt(d.text("VEHICLE")),
            "rate_per_trip" => base, "rate_date" => rate_date, "abnormal" => false, "source_ref" => js::trim(&source_ref) });
    }
    out
}

/// FREIGHT ABNORMAL -> freight_rate with abnormal = true (kept for listing; costing never uses them).
pub fn freight_abnormal_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let mut out = Vec::new();
    for r in rows {
        let d = &r.data;
        let (Some(rate_date), Some(rate)) = (iso_date(d.text("FO_DATE")), sheet_number(d.text("FREIGHT").as_deref())) else { continue };
        let source_ref = format!("FREIGHT ABNORMAL {} {}: {}", d.text("FO").unwrap_or_default(), d.text("DOC").unwrap_or_default(), d.text("TYPE").unwrap_or_default());
        out.push(obj! { "from_location" => J::Null, "to_location" => txt(d.text("TO_LOC")), "to_pin" => txt(d.text("TO_PIN")), "vehicle_type" => txt(d.text("VEHICLE")),
            "rate_per_trip" => rate, "rate_date" => rate_date, "abnormal" => true, "source_ref" => js::trim(&source_ref) });
    }
    out
}

/// DRUM MASTER -> drum_master. The two cost headers carry a date, so they are matched by their start.
/// Flange diameter = first number of a WOOD size ("36 X 14 X 23 X 2", inches).
pub fn drum_master_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let col = |d: &Cells, prefix: &str| d.iter().find(|(h, _)| h.starts_with(prefix)).and_then(|(_, v)| sheet_number(Some(&v.js_string())));
    let mut out = Keyed::new();
    for r in rows {
        let d = &r.data;
        let Some(drum_code) = txt(d.text("Drum Code")) else { continue };
        let (size, kind) = (txt(d.text("Drum Size (F x b x t x Ft)")), txt(d.text("Drum Type")));
        let flange = if kind.as_deref() == Some("WOOD") { size.as_deref().and_then(|s| WOOD_FLANGE.captures(s)).and_then(|m| sheet_number(Some(&m[1]))) } else { None };
        let description = [kind, size].into_iter().flatten().collect::<Vec<_>>().join(" ");
        out.set(drum_code.clone(), obj! { "drum_code" => drum_code, "description" => Some(description).filter(|s| !s.is_empty()), "flange_dia_inch" => flange, "length_m" => J::Null,
            "cost_col_n" => col(d, "BOM Drum Cost (Rs)"), "cost_col_d" => col(d, "Drum Cost per Drum (Rs)"), "drum_bom_id" => J::Null, "source_ref" => "CLAUDE_COSTINGS / DRUM MASTER" });
    }
    out.rows
}

/// DRUMS PER TRUCK MASTER -> drums_per_truck. The sheet has no drum code: drum_code = "<DRUM_TYPE>|<DRUM_SIZE>".
pub fn drums_per_truck_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let mut out = Keyed::new();
    for r in rows {
        let d = &r.data;
        let (Some(vehicle_type), Some(size), Some(max)) = (txt(d.text("TRUCK_TYPE")), txt(d.text("DRUM_SIZE")), sheet_number(d.text("MAX_DRUMS_PER_TRUCK").as_deref()).filter(|n| *n > 0.0)) else { continue };
        let drum_code = format!("{}|{size}", txt(d.text("DRUM_TYPE")).unwrap_or_default());
        out.set(format!("{drum_code}|{vehicle_type}"), obj! { "drum_code" => drum_code, "vehicle_type" => vehicle_type, "max_drums" => max.floor() });
    }
    out.rows
}

/// Table column <- sheet header (Full Car List, CAR_MAINTENANCE). Kept as text: the date columns mix formats.
const CAR_COLS: [(&str, &str); 19] = [
    ("make_model", "MAKE & MODEL"), ("reg_date", "REG. DATE"), ("mfg_date", "MFG DATE"), ("owner", "OWNER"), ("engine_no", "ENGINE NO"), ("chassis_no", "CHASSIS NO"),
    ("location", "Location"), ("used_by", "USED BY"), ("state_location", "STATE LOCATION"), ("purchase_date", "DATE OF PURCHASE"), ("vendor", "VENDOR"),
    ("insurer", "Policy Vendor/Comapny"), ("policy_no", "POLICY NO"), ("insurance_expiry", "INSURANCE EXPIRY DATE OF OWN DAMAGE"), ("road_tax_upto", "ROAD TAX PAID UPTO"),
    ("puc", "PUC"), ("remarks", "REMARKS"), ("vehicle_status", "VEHICLE STATUS"), ("all_docs_available", "ALL DOCS AVAILABLE"),
];

/// Full Car List -> car, one row per CAR NUMBER (spaces removed). Blank numbers skipped; a repeated number keeps the last row.
pub fn cars_from_tab(rows: &[SnapRow]) -> Vec<Obj> {
    let mut out = Keyed::new();
    for r in rows {
        let car_number: String = r.data.text("CAR NUMBER").unwrap_or_default().chars().filter(|c| !js::is_space(*c)).collect::<String>().to_uppercase();
        if car_number.is_empty() {
            continue;
        }
        let mut row = obj! { "car_number" => car_number.as_str(), "row_no" => r.row_no };
        for (col, header) in CAR_COLS {
            row.set(col, txt(r.data.text(header)));
        }
        out.set(car_number, row);
    }
    out.rows
}

/// typed-tables.ts insertRows: through jsonb, one statement per 5000 rows.
async fn insert_rows(db: &Db, table: &str, rows: &[Obj]) -> Result<()> {
    let cols = rows.first().map(|r| r.keys().collect::<Vec<_>>().join(", ")).unwrap_or_default();
    for chunk in rows.chunks(5000) {
        let text = array_of(&chunk.iter().map(|r| J::Obj(r.clone()).stringify()).collect::<Vec<_>>());
        db.exec(&format!("INSERT INTO {table} ({cols}) SELECT {cols} FROM jsonb_populate_recordset(null::{table}, $1::jsonb)"), &[Value::String(text)]).await?;
    }
    Ok(())
}

/// typed-tables.ts loadCars: car rebuilt from its snapshot, apart from the typed tables so a missing car table cannot undo them.
async fn load_cars(db: &Db, fetched: Option<&mut Fetched>, dry_run: bool) -> Result<usize> {
    let rows = cars_from_tab(&snap(db, fetched, "CAR_MAINTENANCE", "Full Car List").await?);
    if rows.is_empty() || dry_run {
        return Ok(rows.len());
    }
    db.begin().await?;
    let done = async {
        db.exec("DELETE FROM car", &[]).await?;
        insert_rows(db, "car", &rows).await
    }
    .await;
    finish(db, done).await?;
    Ok(rows.len())
}

/// typed-tables.ts loadTypedTables: the typed tables rebuilt in one transaction. A tab with no snapshot rows keeps its
/// old typed rows. `dry_run`: counted only, nothing deleted or inserted.
async fn load_typed_tables(db: &Db, mut fetched: Option<&mut Fetched>, dry_run: bool) -> Result<Obj> {
    if !dry_run {
        db.begin().await?;
    }
    let done = async {
        let mut counts = Obj::default();
        // one table's rows replaced: `clear` is its DELETE, with the parameter it takes
        let replace = |table: &'static str, clear: String, param: Option<&'static str>, rows: Vec<Obj>| async move {
            if !dry_run {
                db.exec(&clear, &param.map(|p| json!(p)).into_iter().collect::<Vec<_>>()).await?;
                insert_rows(db, table, &rows).await?;
            }
            Ok::<usize, anyhow::Error>(rows.len())
        };
        for (tab, date_key) in [("DAILY RM RATES", "DATE"), ("DAILY MKT CP", "RM ITEM NAME")] {
            let rows = rm_rates_from_tab(&snap(db, fetched.as_deref_mut(), "CIRCULARS", tab).await?, tab, date_key);
            if rows.is_empty() {
                continue;
            }
            counts.set(format!("rm_rate:{tab}"), replace("rm_rate", "DELETE FROM rm_rate WHERE source_tab=$1".into(), Some(tab), rows).await?);
        }
        let bom = non_chain_bom_from_tab(&snap(db, fetched.as_deref_mut(), "MASTER_BOM_ACTUAL", "NON CHAIN BOM").await?);
        if !bom.is_empty() {
            counts.set("non_chain_bom", replace("non_chain_bom", "DELETE FROM non_chain_bom".into(), None, bom).await?);
        }
        let mut freight = freight_rates_from_tab(&snap(db, fetched.as_deref_mut(), "CLAUDE_COSTINGS", "FREIGHT RATES").await?);
        if !freight.is_empty() {
            // abnormal rows are replaced together with the normal ones
            freight.extend(freight_abnormal_from_tab(&snap(db, fetched.as_deref_mut(), "CLAUDE_COSTINGS", "FREIGHT ABNORMAL").await?));
            counts.set("freight_rate", replace("freight_rate", "DELETE FROM freight_rate".into(), None, freight).await?);
        }
        // both tabs are read before either table is touched, as the old code did
        let drums = drum_master_from_tab(&snap(db, fetched.as_deref_mut(), "CLAUDE_COSTINGS", "DRUM MASTER").await?);
        let per_truck = drums_per_truck_from_tab(&snap(db, fetched.as_deref_mut(), "CLAUDE_COSTINGS", "DRUMS PER TRUCK MASTER").await?);
        for (table, rows) in [("drum_master", drums), ("drums_per_truck", per_truck)] {
            if rows.is_empty() {
                continue;
            }
            counts.set(table, replace(table, format!("DELETE FROM {table}"), None, rows).await?);
        }
        Ok(counts)
    }
    .await;
    if dry_run {
        done
    } else {
        finish(db, done).await
    }
}

#[cfg(test)]
mod tests;
