//! Smartsheet -> "SmartsheetTender", and the four enquiry sheets -> enquiry, enquiry_item, sync_state, sync_log.
//! Rewritten from lib/tender/sync/smartsheet.ts and lib/tender/sql.ts (coerce, loadColumns, inTransaction).

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};

use anyhow::{anyhow, bail, Result};
use job_base::{db::whole_numbers, js, json, say, Db, Value};
use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Map;

const API: &str = "https://api.smartsheet.com/2.0";

static CONFIG: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../common/data/sheets.config.json")).expect("sheets.config.json"));
/// laser-columns.json: for each kind of sheet, its columns and the table column each one fills.
static COLUMNS: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../common/data/laser-columns.json")).expect("laser-columns.json"));

/// One entry of sheets.config.json "smartsheet".
pub struct SheetCfg {
    pub key: String,
    pub kind: String,
    pub sheet_id: String,
    pub name: String,
    pub item_list: Option<String>,
}

/// SMARTSHEETS.
pub fn smartsheets() -> Vec<SheetCfg> {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let list = CONFIG["smartsheet"].as_array().cloned().unwrap_or_default();
    list.iter().map(|s| SheetCfg { key: text(&s["key"]), kind: text(&s["kind"]), sheet_id: text(&s["sheetId"]), name: text(&s["name"]), item_list: s["itemList"].as_str().map(str::to_owned) }).collect()
}

pub struct Col {
    title: String,
    db: String,
    pg: String,
}

/// `loadColumns()[kind].filter((c) => !c.app_only)`: the import never writes a column that exists only in the app.
pub fn columns(kind: &str) -> Vec<Col> {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let all = COLUMNS[kind].as_array().cloned().unwrap_or_default();
    all.iter().filter(|c| c["app_only"] != json!(true)).map(|c| Col { title: text(&c["smartsheet_title"]), db: text(&c["db_column"]), pg: text(&c["pg_type"]) }).collect()
}

/// TENDER_<name> first, then <name>; a blank value counts as not set.
pub fn env(name: &str) -> Option<String> {
    let get = |n: &str| std::env::var(n).ok().map(|v| js::trim(&v).to_string()).filter(|v| !v.is_empty());
    get(&format!("TENDER_{name}")).or_else(|| get(name))
}

pub fn token() -> Result<String> {
    env("SMARTSHEET_API_TOKEN").ok_or_else(|| anyhow!("TENDER_SMARTSHEET_API_TOKEN is not set"))
}

/// One GET on the Smartsheet API. The rate limit (429) and 5xx are tried again, 2 s then twice as long each time; a
/// connection that cannot be made is tried 3 times more (one dropped TLS handshake failed the whole run of 23 Dec 2026).
pub async fn ss_get<T: serde::de::DeserializeOwned>(path: &str, tok: &str) -> Result<T> {
    // Debug builds only (the image is built --release): answers come from a file, so the whole job can be tried with no Smartsheet.
    #[cfg(debug_assertions)]
    if let Ok(file) = std::env::var("SMARTSHEET_FIXTURE") {
        let all: Value = serde_json::from_str(&std::fs::read_to_string(file)?)?;
        return Ok(serde_json::from_value(all.get(path).cloned().ok_or_else(|| anyhow!("Smartsheet 404 on {path}: not in the fixture"))?)?);
    }
    for attempt in 0.. {
        // Node's fetch says only "fetch failed" when the request cannot be made; the cause goes to stderr, outside the report.
        let res = match job_base::http().get(format!("{API}{path}")).bearer_auth(tok).send().await {
            Ok(res) => res,
            Err(e) => {
                eprintln!("Smartsheet {path}: {e:?}");
                if attempt >= 3 || !e.is_connect() {
                    bail!("fetch failed");
                }
                tokio::time::sleep(Duration::from_millis(2000 << attempt)).await;
                continue;
            }
        };
        let status = res.status().as_u16();
        if status == 429 || status >= 500 {
            if attempt >= 6 {
                bail!("Smartsheet {status} on {path} after retries");
            }
            tokio::time::sleep(Duration::from_millis(2000 << attempt)).await;
            continue;
        }
        if !res.status().is_success() {
            bail!("Smartsheet {status} on {path}: {}", res.text().await.unwrap_or_default().chars().take(300).collect::<String>());
        }
        return Ok(res.json().await?);
    }
    unreachable!()
}

/// What a reply held in place of the list of columns, when it held none.
#[derive(Clone, Copy)]
pub enum NoList {
    Undefined,
    Null,
    Other,
}

/// A key that is in the JSON is Some, even when it is null; a key that is not there is None.
fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

fn text_or_none<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Value::deserialize(d).map(|v| v.as_str().map(str::to_owned))
}

/// The three fields of a cell that the job reads; the rest of the cell is dropped as the page is parsed.
#[derive(Deserialize)]
pub struct Cell {
    #[serde(rename = "columnId", default, deserialize_with = "present")]
    pub column_id: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    pub value: Option<Value>,
    #[serde(rename = "displayValue", default, deserialize_with = "present")]
    pub display: Option<Value>,
}

/// A row as the job reads it: its id, its modifiedAt (when a string) and its cells.
#[derive(Deserialize)]
pub struct Row {
    #[serde(default, deserialize_with = "present")]
    pub id: Option<Value>,
    #[serde(rename = "modifiedAt", default, deserialize_with = "text_or_none")]
    pub modified_at: Option<String>,
    #[serde(default)]
    pub cells: Option<Vec<Cell>>,
}

/// One page of GET /sheets/{id}.
#[derive(Deserialize)]
struct Page {
    #[serde(default, deserialize_with = "present")]
    columns: Option<Value>,
    #[serde(default)]
    rows: Option<Vec<Row>>,
}

pub struct Sheet {
    pub columns: Vec<Value>,
    pub no_columns: Option<NoList>,
    pub rows: Vec<Row>,
}

impl Sheet {
    /// `sheet.columns` as the old code used it, before `.map` or `.filter`: a reply with no list of columns is a TypeError there.
    pub fn columns(&self, method: &str) -> Result<&[Value]> {
        match self.no_columns {
            None => Ok(&self.columns),
            Some(NoList::Undefined) => bail!("Cannot read properties of undefined (reading '{method}')"),
            Some(NoList::Null) => bail!("Cannot read properties of null (reading '{method}')"),
            Some(NoList::Other) => bail!("sheet.columns.{method} is not a function"),
        }
    }
}

/// The whole sheet, all pages. GET /sheets/{id} gives no page count: stop on the first short page.
pub async fn fetch_sheet(tok: &str, sheet_id: &str) -> Result<Sheet> {
    const PAGE: usize = 2000;
    let mut sheet: Option<Sheet> = None;
    for page in 1.. {
        // parsed straight into the few fields the job reads: the page is never held as a tree of JSON values
        let Some(j) = ss_get::<Option<Page>>(&format!("/sheets/{sheet_id}?pageSize={PAGE}&page={page}"), tok).await? else {
            bail!("Cannot read properties of null (reading '{}')", if sheet.is_some() { "rows" } else { "id" });
        };
        let rows = j.rows.unwrap_or_default();
        let short = rows.len() < PAGE;
        sheet
            .get_or_insert_with(|| {
                let no_columns = match &j.columns {
                    Some(Value::Array(_)) => None,
                    Some(Value::Null) => Some(NoList::Null),
                    None => Some(NoList::Undefined),
                    Some(_) => Some(NoList::Other),
                };
                Sheet { columns: if let Some(Value::Array(a)) = j.columns { a } else { Vec::new() }, no_columns, rows: Vec::new() }
            })
            .rows
            .extend(rows);
        if short {
            break;
        }
    }
    Ok(sheet.expect("at least one page"))
}

// ---------------------------------------------------------------- JavaScript's spellings

/// `String(v)` of a field that may be missing.
pub fn string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(v) => text(v),
    }
}

/// An error's text as the old code printed it. A database error came from Prisma, which writes it
/// "\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `22P05`. Message: `...`"; job_base's Db keeps the message and the start of the
/// SQL but not the code, so the code is put back for the messages below (read off Prisma's own errors). Any other database
/// error is printed as its message alone.
pub fn error_text(e: &anyhow::Error) -> String {
    let all = e.to_string();
    let Some((message, _sql)) = all.split_once("\n  in: ") else { return all };
    let code = if message.starts_with("relation \"") && message.ends_with("does not exist") {
        "42P01"
    } else if message.starts_with("date/time field value out of range") {
        "22008"
    } else if message == "unsupported Unicode escape sequence" {
        "22P05"
    } else {
        return message.to_string();
    };
    format!("\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `{code}`. Message: `{message}`")
}

/// `String(v)`: a list is its elements joined by commas (a null one is nothing), an object is "[object Object]".
fn text(v: &Value) -> String {
    match v {
        Value::Array(a) => a.iter().map(text).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        v => js::text(v),
    }
}

/// `Number(s)`. job_base reads "0x+1f" as 31 and gives up on a hex, octal or binary number that does not fit an i64.
fn to_number(s: &str) -> f64 {
    let t = js::trim(s);
    let radix = match t.get(..2) {
        Some("0x" | "0X") => 16,
        Some("0b" | "0B") => 2,
        Some("0o" | "0O") => 8,
        _ => return js::to_number(s),
    };
    let digits = &t[2..];
    if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return f64::NAN;
    }
    // exact up to 128 bits, then rounded as it goes
    digits.chars().try_fold(0u128, |n, c| n.checked_mul(radix as u128).map(|n| n + c.to_digit(radix).unwrap() as u128)).map_or_else(|| digits.chars().fold(0.0, |n, c| n * radix as f64 + c.to_digit(radix).unwrap() as f64), |n| n as f64)
}

/// `JSON.stringify(v)` of a value read from JSON: a number is spelled as a JavaScript double (0.0 is 0, 12345.0 is 12345, a
/// big integer is rounded). The keys come out sorted, which Postgres jsonb does anyway.
pub fn js_json(v: &Value) -> String {
    match v {
        Value::Number(n) => js::num_str(n.as_f64().unwrap_or(f64::NAN)),
        Value::Array(a) => format!("[{}]", a.iter().map(js_json).collect::<Vec<_>>().join(",")),
        Value::Object(m) => format!("{{{}}}", m.iter().map(|(k, x)| format!("{}:{}", Value::String(k.clone()), js_json(x))).collect::<Vec<_>>().join(",")),
        v => v.to_string(),
    }
}

/// `a ?? b` of two fields that may be missing or null.
pub fn either<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    a.filter(|v| !v.is_null()).or(b)
}

/// `s.replace(/\s+/g, " ")`.
fn one_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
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

/// A list without repeats, in the order first seen: what a JavaScript Set gives back.
fn add_once(list: &mut Vec<String>, s: &str) {
    if !list.iter().any(|x| x == s) {
        list.push(s.to_string());
    }
}

// ---------------------------------------------------------------- mapping

static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{4}-[0-9]{2}-[0-9]{2})").unwrap());

/// lib/tender/sql.ts coerce: one cell as the Postgres type of its column. A value that does not fit becomes null.
pub fn coerce(value: Option<&Value>, pg: &str) -> Value {
    let blank = || if pg == "boolean" { json!(false) } else { Value::Null };
    let Some(v) = value.filter(|v| !v.is_null()) else { return blank() };
    if v.as_str().is_some_and(|s| js::trim(s).is_empty()) && pg != "text" {
        return blank();
    }
    match pg {
        "date" => v.as_str().and_then(|s| DATE.captures(s)).map_or(Value::Null, |m| json!(m[1])),
        "timestamptz" => crate::jsdate::iso(&string(Some(v))).map_or(Value::Null, Value::String),
        "boolean" => json!(v == &json!(true) || matches!(string(Some(v)).to_lowercase().as_str(), "true" | "yes")),
        "numeric" | "integer" => {
            let n = to_number(&string(Some(v)).replace(|c| c == ',' || c == '%' || js::is_space(c), ""));
            if !n.is_finite() {
                Value::Null
            } else if pg == "integer" {
                json!(js::round(n))
            } else {
                json!(n)
            }
        }
        _ if v.is_object() || v.is_array() => json!(js_json(v)),
        _ => json!(js::text(v)),
    }
}

/// normTitle.
pub fn norm_title(t: &str) -> String {
    js::trim(&one_space(t)).to_lowercase()
}

pub struct Mapped {
    pub record: Map<String, Value>,
    pub legacy: Map<String, Value>,
    pub unmapped: Vec<String>,
    pub row_id: String,
    pub modified_at: Option<String>,
}

/// mapRow for every row of one sheet: the lookups by title and by column id are built once.
pub struct Mapper<'a> {
    cols: &'a [Col],
    by_title: HashMap<String, &'a Col>,
    title_by_id: HashMap<String, &'a str>,
}

impl<'a> Mapper<'a> {
    /// Fails like the first row of the old code would when the sheet has rows but no list of columns.
    pub fn new(cols: &'a [Col], sheet: &'a Sheet) -> Result<Self> {
        let sheet_columns = if sheet.rows.is_empty() { &[][..] } else { sheet.columns("map")? };
        Ok(Mapper {
            cols,
            by_title: cols.iter().map(|c| (norm_title(&c.title), c)).collect(),
            title_by_id: sheet_columns.iter().map(|c| (string(c.get("id")), c["title"].as_str().unwrap_or_default())).collect(),
        })
    }

    pub fn row(&self, row: &Row) -> Mapped {
        let mut record: Map<String, Value> = self.cols.iter().map(|c| (c.db.clone(), coerce(None, &c.pg))).collect();
        let (mut legacy, mut unmapped) = (Map::new(), Vec::new());
        for cell in row.cells.iter().flatten() {
            let Some(title) = self.title_by_id.get(&string(cell.column_id.as_ref())) else { continue };
            let (value, shown) = (cell.value.as_ref(), cell.display.as_ref());
            if value.is_none() && shown.is_none() {
                continue;
            }
            let name = js::trim(title);
            // a key set to undefined is not in the JSON that is stored
            match either(shown, value) {
                Some(v) => legacy.insert(name.to_string(), v.clone()),
                None => legacy.remove(name),
            };
            match self.by_title.get(&norm_title(title)) {
                // CONTACT_LIST: Smartsheet gives the e-mail in `value`, the name in `displayValue`; the e-mail is kept.
                Some(c) => {
                    record.insert(c.db.clone(), coerce(either(value, shown), &c.pg));
                }
                None => add_once(&mut unmapped, name),
            }
        }
        Mapped { record, legacy, unmapped, row_id: string(row.id.as_ref()), modified_at: row.modified_at.clone() }
    }
}

// ---------------------------------------------------------------- upserts

/// Most rows one statement may update for `upsert` to tell them from the rows it inserted: the batch size of every table.
const BATCH: usize = 100;

/// A `... RETURNING (xmax = 0) AS inserted` write: (rows inserted, rows updated). job_base's writes hand back only a
/// count, so the statement runs inside a SELECT whose row count carries both numbers.
pub async fn upsert(db: &Db, sql: &str, params: &[Value]) -> Result<(u64, u64)> {
    let k = BATCH as u64 + 1;
    let line = json!({ "op": "sql", "sql": sql.split_whitespace().collect::<Vec<_>>().join(" "), "params": params.iter().map(whole_numbers).collect::<Vec<_>>() });
    let n = db.exec_as(line, &format!("WITH w AS ({sql}) SELECT FROM w, generate_series(1, CASE WHEN w.inserted THEN {k} ELSE 1 END)"), params).await?;
    Ok((n / k, n % k))
}

/// "($1, $2, ...), (...)": the places of `rows` rows' values, one row after the other.
fn placeholders(names: &[String], rows: usize) -> String {
    let one = |r: usize| names.iter().enumerate().map(|(i, n)| format!("${}{}", r * names.len() + i + 1, if n == "legacy" { "::jsonb" } else { "" })).collect::<Vec<_>>().join(", ");
    (0..rows).map(|r| format!("({})", one(r))).collect::<Vec<_>>().join(", ")
}

/// upsertEnquiry's statement, for `rows` rows. Rows with master='dashboard' are never overwritten; docket_no is never changed.
pub fn enquiry_sql(cols: &[Col], rows: usize) -> String {
    let names: Vec<String> = cols.iter().map(|c| c.db.clone()).chain(["smartsheet_row_id", "source_sheet_id", "legacy"].map(String::from)).collect();
    // A type picked in the app for a docket Smartsheet left blank stays until Smartsheet gives one; then the app's mark on it goes.
    let mut sets: Vec<String> = names.iter().filter(|n| *n != "docket_no").map(|n| if n == "enquiry_category" { format!("{n} = coalesce(nullif(btrim(EXCLUDED.{n}), ''), enquiry.{n})") } else { format!("{n} = EXCLUDED.{n}") }).collect();
    sets.push("field_source = CASE WHEN nullif(btrim(EXCLUDED.enquiry_category), '') IS NOT NULL THEN enquiry.field_source - 'enquiry_category' ELSE enquiry.field_source END".into());
    format!(
        "INSERT INTO enquiry ({}) VALUES {}
     ON CONFLICT (docket_no) DO UPDATE SET {}, updated_at = now(), row_version = enquiry.row_version + 1
       WHERE enquiry.master = 'smartsheet'
     RETURNING (xmax = 0) AS inserted",
        names.join(", "),
        placeholders(&names, rows),
        sets.join(", ")
    )
}

/// upsertItem's statement, for `rows` rows.
pub fn item_sql(cols: &[Col], rows: usize) -> String {
    let names: Vec<String> = cols.iter().map(|c| c.db.clone()).chain(["item_list", "smartsheet_row_id", "source_sheet_id", "legacy"].map(String::from)).collect();
    let sets: Vec<String> = names.iter().filter(|n| *n != "smartsheet_row_id" && *n != "source_sheet_id").map(|n| format!("{n} = EXCLUDED.{n}")).collect();
    format!(
        "INSERT INTO enquiry_item ({}) VALUES {}
     ON CONFLICT (source_sheet_id, smartsheet_row_id) WHERE smartsheet_row_id IS NOT NULL
     DO UPDATE SET {}, updated_at = now(), row_version = enquiry_item.row_version + 1
       WHERE enquiry_item.master = 'smartsheet'
     RETURNING (xmax = 0) AS inserted",
        names.join(", "),
        placeholders(&names, rows),
        sets.join(", ")
    )
}

/// The values of one row for `enquiry_sql` / `item_sql`, in the statement's order.
pub fn row_params(cols: &[Col], cfg: &SheetCfg, m: &Mapped) -> Vec<Value> {
    // a whole number of 9e15 or more is written without a scale, as JavaScript prints it
    let big = |v: &Value| match v.as_f64() {
        Some(f) if f.fract() == 0.0 && f.abs() >= 9.0e15 => json!(js::num_str(f)),
        _ => v.clone(),
    };
    let mut vals: Vec<Value> = cols.iter().map(|c| big(&m.record[&c.db])).collect();
    if cfg.kind != "sales_enquiry" {
        vals.push(json!(cfg.item_list.as_deref().unwrap_or("ERP 11")));
    }
    vals.extend([json!(m.row_id), json!(cfg.sheet_id), json!(js_json(&Value::Object(m.legacy.clone())))]);
    vals
}

/// `!m.record.docket_no` is false: the row names a docket.
fn docket(m: &Mapped) -> Option<&str> {
    m.record["docket_no"].as_str().filter(|d| !d.is_empty())
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SheetResult {
    pub read: usize,
    pub inserted: u64,
    pub updated: u64,
    pub skipped: u64,
    pub unmapped_titles: Vec<String>,
    pub max_modified: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<usize>,
}

/// Writes the rows gathered so far in one statement. A row that does not come back is owned by the dashboard: skipped.
async fn flush(db: &Db, cfg: &SheetCfg, cols: &[Col], batch: &mut Vec<Vec<Value>>, res: &mut SheetResult) -> Result<()> {
    if batch.is_empty() {
        return Ok(());
    }
    let n = batch.len();
    let sql = if cfg.kind == "sales_enquiry" { enquiry_sql(cols, n) } else { item_sql(cols, n) };
    let (inserted, updated) = upsert(db, &sql, &batch.drain(..).flatten().collect::<Vec<_>>()).await?;
    res.inserted += inserted;
    res.updated += updated;
    res.skipped += n as u64 - inserted - updated;
    Ok(())
}

/// syncSheet: one sheet in one transaction, `BATCH` rows a statement (the old code sent one a row: at ~130 ms each the
/// four sheets took over an hour).
async fn sync_sheet(db: &Db, cfg: &SheetCfg, sheet: &Sheet) -> Result<SheetResult> {
    let mut res = SheetResult { read: sheet.rows.len(), ..Default::default() };
    let cols = columns(&cfg.kind);
    let mapper = Mapper::new(&cols, sheet)?;
    let (mut batch, mut keys) = (Vec::with_capacity(BATCH), HashSet::new());
    db.begin().await?;
    let done: Result<()> = async {
        for row in &sheet.rows {
            let m = mapper.row(row);
            m.unmapped.iter().for_each(|t| add_once(&mut res.unmapped_titles, t));
            if m.modified_at.as_deref().is_some_and(|at| !at.is_empty() && res.max_modified.as_deref().is_none_or(|max| at > max)) {
                res.max_modified = m.modified_at.clone();
            }
            let Some(d) = docket(&m) else {
                res.skipped += 1;
                continue;
            };
            let key = if cfg.kind == "sales_enquiry" { d.to_string() } else { m.row_id.clone() };
            // one statement cannot write a row twice: a repeated key starts the next one, so the last still wins
            if batch.len() == BATCH || keys.contains(&key) {
                flush(db, cfg, &cols, &mut batch, &mut res).await?;
                keys.clear();
            }
            keys.insert(key);
            batch.push(row_params(&cols, cfg, &m));
        }
        flush(db, cfg, &cols, &mut batch, &mut res).await
    }
    .await;
    match done {
        Ok(()) => db.commit().await?,
        Err(e) => {
            db.rollback().await.ok();
            return Err(e);
        }
    }
    Ok(res)
}

/// What a dry run needs of our table: each key (a bigint spelled with all its digits, as String(BigInt) does; NULL is
/// "null") and whether its master is 'smartsheet'. Rows are moved out of the database's JSON as they are read.
async fn dry_keys(db: &Db, cfg: &SheetCfg) -> Result<HashMap<Box<str>, bool>> {
    let rows = if cfg.kind == "sales_enquiry" {
        db.rows("SELECT docket_no AS k, master FROM enquiry", &[]).await?
    } else {
        db.rows("SELECT smartsheet_row_id AS k, master FROM enquiry_item WHERE source_sheet_id = $1 AND smartsheet_row_id IS NOT NULL", &[json!(cfg.sheet_id)]).await?
    };
    Ok(rows
        .into_iter()
        .map(|mut r| {
            let ours = js::text(&r["master"]) == "smartsheet";
            let k = match r["k"].take() {
                Value::String(s) => s,
                other => other.to_string(),
            };
            (k.into_boxed_str(), ours)
        })
        .collect())
}

/// drySheet: what syncSheet would do, from our current keys (dashboard-owned and docket-less rows are skipped).
fn dry_sheet(cfg: &SheetCfg, sheet: &Sheet, have: HashMap<Box<str>, bool>) -> Result<SheetResult> {
    let mut res = SheetResult { read: sheet.rows.len(), ..Default::default() };
    let enq = cfg.kind == "sales_enquiry";
    res.current = Some(have.len());
    let cols = columns(&cfg.kind);
    let mapper = Mapper::new(&cols, sheet)?;
    let mut seen: HashSet<Box<str>> = HashSet::new();
    for row in &sheet.rows {
        let m = mapper.row(row);
        m.unmapped.iter().for_each(|t| add_once(&mut res.unmapped_titles, t));
        let Some(d) = docket(&m) else {
            res.skipped += 1;
            continue;
        };
        let k = if enq { d } else { m.row_id.as_str() };
        match have.get(k).copied().or_else(|| seen.contains(k).then_some(true)) {
            None => res.inserted += 1,
            Some(true) => res.updated += 1,
            Some(false) => res.skipped += 1,
        }
        seen.insert(k.into());
    }
    Ok(res)
}

/// runSmartsheetSync(db, "all", { full: true, dryRun }): every row of every enquiry sheet, in the config's order.
async fn run_enquiry_sync(db: &Db, dry: bool) -> Result<Vec<(String, SheetResult)>> {
    let tok = token()?;
    let mut out = Vec::new();
    for c in smartsheets() {
        let started = js::now_iso();
        let state_key = format!("smartsheet:{}", c.key);
        // The keys are read (and made small) before the sheet is fetched, so the two are never held together; the
        // errors still come in the old order: the sheet's first, then the database's.
        let keys = if dry { Some(dry_keys(db, &c).await) } else { None };
        let sheet = fetch_sheet(&tok, &c.sheet_id).await?;
        if let Some(keys) = keys {
            out.push((c.key.clone(), dry_sheet(&c, &sheet, keys?)?));
            continue;
        }
        let r = sync_sheet(db, &c, &sheet).await?;
        let unmapped = if r.unmapped_titles.is_empty() { String::new() } else { format!(" UNMAPPED COLUMNS: {}", r.unmapped_titles.join(" | ")) };
        say!(format!("[{}] read={} inserted={} updated={} skipped={}{unmapped}", c.key, r.read, r.inserted, r.updated, r.skipped));
        db.exec(
            "INSERT INTO sync_state(job,last_success_at,last_modified_cursor,detail) VALUES ($1,now(),$2::timestamptz,$3::jsonb)
       ON CONFLICT (job) DO UPDATE SET last_success_at=now(), last_modified_cursor=coalesce($2::timestamptz, sync_state.last_modified_cursor), detail=$3::jsonb",
            &[json!(state_key), json!(r.max_modified), json!(serde_json::to_string(&r)?)],
        )
        .await?;
        let message = (!r.unmapped_titles.is_empty()).then(|| format!("unmapped: {}", r.unmapped_titles.join(", ")));
        db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written,message) VALUES ($1,$2,now(),true,$3,$4,$5)", &[json!(state_key), json!(started), json!(r.read), json!(r.inserted + r.updated), json!(message)]).await?;
        out.push((c.key, r));
    }
    Ok(out)
}

// ---------------------------------------------------------------- legacy "SmartsheetTender"

/// COLUMN_MAP: the record's field and the title of the column it is read from.
pub const COLUMN_MAP: [(&str, &str); 11] = [
    ("enquiryDate", "Enquiry Date(MM-DD-YY)  (Debosmita Nath)"),
    ("partyName", "Party Name  (Debosmita Nath)"),
    ("docketNumber", "Docket No  (Debosmita Nath)"),
    ("utility", "Utility (Marketing Team)"),
    ("quotationNumber", "Quotation No. (Dipankar)"),
    ("quotationDate", "Quotation DateFORMAT(MM-DD-YY) (Dipankar)"),
    ("accountHolder", "Account Holder"),
    ("tenderPurchase", "Tender/ Purchase/Bugetary/ Laser Tender (Marketing"),
    ("emailId", "Enquiry from Email id  (Debosmita Nath)"),
    ("emailSubjectLine", "Email Subject Line  (Debosmita Nath)"),
    ("contactNo", "Enquiry From Contact No."),
];
const DOCKET: usize = 2;
/// Filled only while ours is empty.
const FILL_EMPTY_ONLY: [&str; 3] = ["emailId", "emailSubjectLine", "contactNo"];

/// A TenderRecord: its fields in COLUMN_MAP's order.
pub type Rec = Vec<Option<String>>;

fn full(v: &Option<String>) -> bool {
    v.as_deref().is_some_and(|s| !s.is_empty())
}

/// tenderRecords: one sheet -> records, by column title (spaces and case ignored), display value first.
pub fn tender_records(sheet: &Sheet) -> Result<Vec<Rec>> {
    let norm = |s: &str| one_space(&js::trim(s).to_lowercase());
    let id_by_title: HashMap<String, String> = sheet.columns("filter")?.iter().filter(|c| c["title"].as_str().is_some_and(|t| !t.is_empty())).map(|c| (norm(c["title"].as_str().unwrap_or_default()), string(c.get("id")))).collect();
    let ids: Vec<&str> = COLUMN_MAP.iter().map(|(_, title)| id_by_title.get(&norm(title)).map_or("", String::as_str)).collect();
    Ok(sheet
        .rows
        .iter()
        .map(|row| {
            let by_id: HashMap<String, &Cell> = row.cells.iter().flatten().map(|c| (string(c.column_id.as_ref()), c)).collect();
            ids.iter()
                .map(|id| {
                    let cell = by_id.get(*id)?;
                    let v = either(cell.display.as_ref(), cell.value.as_ref()).filter(|v| !v.is_null())?;
                    Some(js::trim(&text(v)).to_string()).filter(|s| !s.is_empty())
                })
                .collect()
        })
        .collect())
}

/// mergeByDocket: one record per docket. A repeated docket is applied in sheet order: later non-empty values win,
/// except the fill-empty fields.
pub fn merge_by_docket(records: Vec<Rec>) -> Vec<Rec> {
    let mut out: Vec<Rec> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for mut r in records {
        let Some(docket) = r[DOCKET].as_deref().map(js::trim).filter(|d| !d.is_empty()).map(str::to_owned) else { continue };
        match at.get(&docket) {
            None => {
                at.insert(docket.clone(), out.len());
                r[DOCKET] = Some(docket);
                out.push(r);
            }
            Some(&i) => {
                for (k, (field, _)) in COLUMN_MAP.iter().enumerate() {
                    if full(&r[k]) && (!FILL_EMPTY_ONLY.contains(field) || !full(&out[i][k])) {
                        out[i][k] = r[k].take();
                    }
                }
            }
        }
    }
    out
}

/// UPSERT: insert all; on update keep ours where Smartsheet is empty, and fill the three editable fields only while ours is empty.
pub fn tender_sql() -> String {
    let fields: Vec<&str> = COLUMN_MAP.iter().map(|(k, _)| *k).filter(|k| *k != "docketNumber").collect();
    let each = |f: &dyn Fn(&str) -> String| fields.iter().map(|k| f(k)).collect::<Vec<_>>().join(", ");
    format!(
        "INSERT INTO \"SmartsheetTender\" AS t (id, \"createdAt\", \"updatedAt\", \"lastSyncedAt\", \"docketNumber\", {})
  SELECT gen_random_uuid()::text, now(), now(), now(), x.\"docketNumber\", {}
  FROM jsonb_to_recordset($1::jsonb) AS x(\"docketNumber\" text, {})
  ON CONFLICT (\"docketNumber\") DO UPDATE SET \"lastSyncedAt\" = now(), \"updatedAt\" = now(), {}
  RETURNING (xmax = 0) AS inserted",
        each(&|k| format!("\"{k}\"")),
        each(&|k| format!("x.\"{k}\"")),
        each(&|k| format!("\"{k}\" text")),
        each(&|k| if FILL_EMPTY_ONLY.contains(&k) {
            format!("\"{k}\" = CASE WHEN coalesce(t.\"{k}\", '') = '' AND coalesce(EXCLUDED.\"{k}\", '') <> '' THEN EXCLUDED.\"{k}\" ELSE t.\"{k}\" END")
        } else {
            format!("\"{k}\" = coalesce(nullif(EXCLUDED.\"{k}\", ''), t.\"{k}\")")
        })
    )
}

/// `JSON.stringify(records)`.
pub fn records_json(records: &[Rec]) -> String {
    Value::Array(records.iter().map(|r| Value::Object(COLUMN_MAP.iter().zip(r).map(|((k, _), v)| (k.to_string(), json!(v))).collect())).collect()).to_string()
}

#[derive(Serialize, Default, Clone)]
pub struct TenderUpsert {
    pub inserted: u64,
    pub updated: u64,
    pub skipped: usize,
    pub failed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<usize>,
}

/// upsertSmartsheetTenders: batches of 100; a failing batch falls back to row by row (failed rows counted).
async fn upsert_tenders(db: &Db, records: Vec<Rec>, dry: bool) -> Result<TenderUpsert> {
    let with_docket = records.iter().filter(|r| r[DOCKET].as_deref().is_some_and(|d| !js::trim(d).is_empty())).count();
    let valid = merge_by_docket(records);
    let mut res = TenderUpsert { skipped: with_docket - valid.len(), ..Default::default() };
    if dry {
        let have: HashSet<Option<String>> = db.rows(r#"SELECT "docketNumber" AS d FROM "SmartsheetTender""#, &[]).await?.into_iter().map(|mut r| if let Value::String(s) = r["d"].take() { Some(s) } else { None }).collect();
        res.current = Some(have.len());
        for r in &valid {
            *(if have.contains(&r[DOCKET]) { &mut res.updated } else { &mut res.inserted }) += 1;
        }
        return Ok(res);
    }
    let sql = tender_sql();
    for (i, batch) in valid.chunks(BATCH).enumerate() {
        match upsert(db, &sql, &[json!(records_json(batch))]).await {
            Ok((inserted, updated)) => (res.inserted, res.updated) = (res.inserted + inserted, res.updated + updated),
            Err(e) => {
                say!(format!("[SmartsheetSync] Batch {} FAILED:", i + 1), error_text(&e));
                for r in batch {
                    match upsert(db, &sql, &[json!(records_json(std::slice::from_ref(r)))]).await {
                        Ok((inserted, updated)) => (res.inserted, res.updated) = (res.inserted + inserted, res.updated + updated),
                        Err(row_err) => {
                            res.failed += 1;
                            say!(format!("[SmartsheetSync]   Row FAILED {}:", r[DOCKET].as_deref().unwrap_or("null")), error_text(&row_err));
                        }
                    }
                }
            }
        }
    }
    Ok(res)
}

/// What syncSmartsheet gives back. `tender` is None when the legacy sync could not finish (env missing, Smartsheet
/// down, no docket at all).
#[derive(Default)]
pub struct SmartsheetRun {
    pub tender: Option<TenderUpsert>,
    pub enquiry: Option<Vec<(String, SheetResult)>>,
    pub enquiry_error: Option<String>,
}

/// syncSmartsheet(db, { full: true, dryRun }): "SmartsheetTender" first (its counts decide the daily job), then the
/// enquiry tables and the late pairing of mail enquiries, which never fail the run.
pub async fn sync_smartsheet(db: &Db, dry: bool) -> SmartsheetRun {
    let mut out = SmartsheetRun::default();
    let (Some(_), Some(sheet_id)) = (env("SMARTSHEET_API_TOKEN"), env("SMARTSHEET_SHEET_ID")) else {
        say!("[SmartsheetSync] TENDER_SMARTSHEET_API_TOKEN or TENDER_SMARTSHEET_SHEET_ID not set, skipping sync");
        return out;
    };
    let tender: Result<Option<TenderUpsert>> = async {
        let records = tender_records(&fetch_sheet(&token()?, &sheet_id).await?)?;
        if !records.iter().any(|r| full(&r[DOCKET])) {
            say!("[SmartsheetSync] No records with docket number found, nothing to sync");
            return Ok(None);
        }
        Ok(Some(upsert_tenders(db, records, dry).await?))
    }
    .await;
    match tender {
        Ok(t) => out.tender = t,
        Err(e) => say!("[SmartsheetSync] Sync failed:", error_text(&e)),
    }
    // the sheets stay in the result when only the pairing after them fails, as in the old code
    match run_enquiry_sync(db, dry).await {
        Ok(sheets) => out.enquiry = Some(sheets),
        Err(e) => out.enquiry_error = Some(error_text(&e)),
    }
    if out.enquiry.is_some() && !dry {
        // each party's numbers and emails, for all its enquiries; a failure is printed and leaves the run as it is
        if let Err(e) = armouring_common::party_contacts::refresh(db).await {
            say!("[PartyContacts]", error_text(&e));
        }
        match crate::reconcile::reconcile(db).await {
            Ok(paired) if !paired.is_empty() => say!("[MailIngest] paired with Smartsheet dockets:", json!({ "paired": paired }).to_string()),
            Ok(_) => {}
            Err(e) => out.enquiry_error = Some(error_text(&e)),
        }
    }
    if let Some(e) = &out.enquiry_error {
        say!("[SmartsheetSync] Enquiry sync failed:", e.clone());
    }
    out
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// What the old functions gave in Node for the same inputs: made by golden/make.mjs.
    pub static GOLDEN: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../golden/golden.json")).unwrap());

    pub fn sheet(v: &Value) -> Sheet {
        Sheet { columns: v["columns"].as_array().cloned().unwrap(), no_columns: None, rows: v["rows"].as_array().unwrap().iter().cloned().map(row).collect() }
    }

    pub fn row(v: Value) -> Row {
        serde_json::from_value(v).unwrap()
    }

    fn cfg(kind: &str) -> SheetCfg {
        SheetCfg { key: "k".into(), kind: kind.into(), sheet_id: "777".into(), name: "n".into(), item_list: Some("ERP 10".into()) }
    }

    #[test]
    fn coerce_follows_the_old_one() {
        let cases = GOLDEN["coerce"].as_array().unwrap();
        assert!(cases.len() > 40);
        for c in cases {
            // compared as JavaScript prints them: golden.json holds 9007199254740992 as an integer, coerce gives a double
            let mine = coerce(c.get(0).filter(|_| c[3] != json!("undefined")), c[1].as_str().unwrap());
            assert_eq!(js_json(&mine), js_json(&c[2]), "coerce({}, {})", c[0], c[1]);
        }
    }

    #[test]
    fn json_is_written_as_javascript_writes_it() {
        for c in GOLDEN["jsonNumbers"].as_array().unwrap() {
            assert_eq!(js_json(&serde_json::from_str(c[0].as_str().unwrap()).unwrap()), c[1].as_str().unwrap(), "{}", c[0]);
        }
    }

    #[test]
    fn a_reply_without_columns_fails_as_the_old_code_does() {
        let cases = GOLDEN["typeErrors"].as_array().unwrap();
        assert_eq!(cases.len(), 8);
        for c in cases {
            let no_columns = match c[1].as_str().unwrap() {
                "undefined" => NoList::Undefined,
                "null" => NoList::Null,
                _ => NoList::Other,
            };
            let rows = vec![row(json!({ "id": 1, "cells": [] }))];
            let sheet = Sheet { columns: vec![], no_columns: Some(no_columns), rows };
            let got = match c[0].as_str().unwrap() {
                "filter" => tender_records(&sheet).err(),
                _ => Mapper::new(&columns("sales_enquiry"), &sheet).err(),
            };
            assert_eq!(got.map(|e| e.to_string()).as_deref(), c[2].as_str(), "{c}");
        }
        // a sheet with no rows never reaches the mapping
        assert!(Mapper::new(&columns("sales_enquiry"), &Sheet { columns: vec![], no_columns: Some(NoList::Undefined), rows: vec![] }).is_ok());
    }

    #[test]
    fn database_errors_read_as_prisma_writes_them() {
        // the first is what the old job printed for a NUL character in a tender field, as Prisma gave it
        let nul = anyhow!("unsupported Unicode escape sequence\n  in: WITH w AS (INSERT INTO ...");
        assert_eq!(error_text(&nul), "\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `22P05`. Message: `unsupported Unicode escape sequence`");
        let table = anyhow!("relation \"enquiry_mail\" does not exist\n  in: SELECT 1");
        assert!(error_text(&table).ends_with("Code: `42P01`. Message: `relation \"enquiry_mail\" does not exist`"));
        assert_eq!(error_text(&anyhow!("some other message\n  in: SELECT 1")), "some other message");
        assert_eq!(error_text(&anyhow!("TENDER_SMARTSHEET_API_TOKEN is not set")), "TENDER_SMARTSHEET_API_TOKEN is not set");
    }

    #[test]
    fn a_big_whole_number_is_sent_without_a_scale() {
        let cols = columns("sales_enquiry");
        let numeric = cols.iter().position(|c| c.pg == "numeric").unwrap();
        let mut m = Mapper::new(&cols, &Sheet { columns: vec![], no_columns: None, rows: vec![] }).unwrap().row(&row(json!({ "id": 1, "cells": [] })));
        m.record.insert(cols[numeric].db.clone(), json!(9007199254740992.0));
        assert_eq!(row_params(&cols, &cfg("sales_enquiry"), &m)[numeric], json!("9007199254740992"));
        m.record.insert(cols[numeric].db.clone(), json!(12.5));
        assert_eq!(row_params(&cols, &cfg("sales_enquiry"), &m)[numeric], json!(12.5));
    }

    #[test]
    fn titles_are_normalised_alike() {
        for c in GOLDEN["normTitle"].as_array().unwrap() {
            assert_eq!(norm_title(c[0].as_str().unwrap()), c[1].as_str().unwrap());
        }
    }

    #[test]
    fn rows_are_mapped_and_written_alike() {
        for kind in ["sales_enquiry", "item_list"] {
            let g = &GOLDEN["mapRow"][kind];
            let (cols, s, c) = (columns(kind), sheet(&g["sheet"]), cfg(kind));
            let mapper = Mapper::new(&cols, &s).unwrap();
            assert_eq!(if kind == "sales_enquiry" { enquiry_sql(&cols, 1) } else { item_sql(&cols, 1) }.split_whitespace().collect::<Vec<_>>(), g["sql"].as_str().unwrap().split_whitespace().collect::<Vec<_>>(), "{kind} sql");
            for ((row, raw), want) in s.rows.iter().zip(g["sheet"]["rows"].as_array().unwrap()).zip(g["expected"].as_array().unwrap()) {
                let m = mapper.row(row);
                assert_eq!(whole_numbers(&Value::Object(m.record.clone())), whole_numbers(&want["record"]), "{kind} record of row {}", raw["id"]);
                assert_eq!(Value::Object(m.legacy.clone()), want["legacy"], "{kind} legacy of row {}", raw["id"]);
                assert_eq!(json!(m.unmapped), want["unmappedTitles"]);
                assert_eq!(json!(m.row_id), want["smartsheetRowId"]);
                assert_eq!(json!(m.modified_at), want["modifiedAt"]);
                // the old upsert's parameters; none when it skipped the row for having no docket
                match want.get("params") {
                    None => assert!(docket(&m).is_none(), "{kind} row {} should have no docket", raw["id"]),
                    Some(params) => {
                        assert!(docket(&m).is_some());
                        let mut mine = row_params(&cols, &c, &m);
                        let mut theirs = params.as_array().cloned().unwrap();
                        // the last one is the legacy JSON as text: the same object, whatever the order of its keys
                        let (a, b) = (mine.pop().unwrap(), theirs.pop().unwrap());
                        assert_eq!(serde_json::from_str::<Value>(a.as_str().unwrap()).unwrap(), serde_json::from_str::<Value>(b.as_str().unwrap()).unwrap());
                        assert_eq!(whole_numbers(&json!(mine)), whole_numbers(&json!(theirs)), "{kind} params of row {}", raw["id"]);
                    }
                }
            }
        }
    }

    #[test]
    fn many_rows_are_numbered_one_after_the_other() {
        let names = ["docket_no", "legacy"].map(String::from);
        assert_eq!(placeholders(&names, 2), "($1, $2::jsonb), ($3, $4::jsonb)");
    }

    #[test]
    fn a_page_keeps_missing_apart_from_null() {
        let p: Option<Page> = serde_json::from_str(r#"{"columns":null,"rows":[{"id":5,"modifiedAt":3,"cells":[{"columnId":7,"value":null,"x":{"a":1}},{"columnId":8,"displayValue":"d"}]},{"cells":null}]}"#).unwrap();
        let p = p.unwrap();
        assert_eq!(p.columns, Some(Value::Null));
        let rows = p.rows.unwrap();
        assert_eq!((rows[0].id.clone(), rows[0].modified_at.clone()), (Some(json!(5)), None));
        let cells = rows[0].cells.as_ref().unwrap();
        assert_eq!((cells[0].value.clone(), cells[0].display.clone()), (Some(Value::Null), None));
        assert_eq!((cells[1].value.clone(), cells[1].display.clone(), cells[1].column_id.clone()), (None, Some(json!("d")), Some(json!(8))));
        assert!(rows[1].id.is_none() && rows[1].cells.is_none());
        assert!(serde_json::from_str::<Option<Page>>("null").unwrap().is_none());
    }

    fn recs(v: &Value) -> Vec<Rec> {
        v.as_array().unwrap().iter().map(|r| COLUMN_MAP.iter().map(|(k, _)| r[*k].as_str().map(str::to_owned)).collect()).collect()
    }

    #[test]
    fn tender_records_are_read_and_merged_alike() {
        let g = &GOLDEN["tender"];
        let records = tender_records(&sheet(&g["sheet"])).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&records_json(&records)).unwrap(), g["records"]);
        assert_eq!(serde_json::from_str::<Value>(&records_json(&merge_by_docket(records.clone()))).unwrap(), g["merged"]);
        // records the sheet reader never makes (untrimmed dockets, empty text), as mergeByDocket takes them
        assert_eq!(serde_json::from_str::<Value>(&records_json(&merge_by_docket(recs(&g["loose"])))).unwrap(), g["looseMerged"]);
        assert_eq!(tender_sql().split_whitespace().collect::<Vec<_>>(), g["sql"].as_str().unwrap().split_whitespace().collect::<Vec<_>>());
    }
}
