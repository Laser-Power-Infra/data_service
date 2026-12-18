//! The SFG read of lib/cards/clone.ts: `readSfg` / `readSfgApi` / `apiTable`, and `lineKey`, `stageOf`, `doneOf`.
//! (armouring_common::sfg is not used: this read sends no key on its GETs, asks for 100 000 rows a page and has its
//! own error texts.)

use std::{collections::HashMap, sync::LazyLock, time::Duration};

use anyhow::{anyhow, bail, Result};
use job_base::{dry, say, Value};
use regex::Regex;

use crate::util::{num, parse_time, re, text, truthy};

const PAGE: usize = 100_000; // the API's largest page
/// API_TABLES, in its order: feed, inputs, bom, bomData, rmStock.
const TABLES: [&str; 5] = ["feed", "input_api", "oracle_bom_rm_master", "load_bom_data", "oracle_rm_stock"];

pub struct Clone {
    /// feed's load time as "yyyy-mm-dd hh:mm IST".
    pub pulled_at: String,
    pub feed: Vec<Value>,
    pub inputs: Vec<Value>,
    pub bom: Vec<Value>,
    /// ed.cfg: plant -> Entry Dashboard production switched on.
    cfg: Value,
    /// ed.sums by line key, in their order: (part, num(qty)).
    sums: HashMap<String, Vec<(Option<f64>, f64)>>,
    pub splits: Value,
    /// `new Map(c.inputs.map((x) => [text(x.line_id), x]))`: line id -> place in `inputs`.
    by_line: HashMap<String, usize>,
}

impl Clone {
    pub fn new(pulled_at: String, feed: Vec<Value>, inputs: Vec<Value>, bom: Vec<Value>, ed: &Value, splits: Value) -> Clone {
        let mut sums: HashMap<String, Vec<(Option<f64>, f64)>> = HashMap::new();
        for s in ed["sums"].as_array().into_iter().flatten() {
            if let Some(lk) = s["lk"].as_str() {
                sums.entry(lk.to_string()).or_default().push((s["part"].as_f64(), num(&s["qty"])));
            }
        }
        let by_line = inputs.iter().enumerate().map(|(i, x)| (text(&x["line_id"]), i)).collect();
        Clone { pulled_at, feed, inputs, bom, cfg: ed["cfg"].clone(), sums, splits, by_line }
    }

    /// `inputs.get(lineKey)`; Null when there is none.
    pub fn input(&self, key: &str) -> &Value {
        self.by_line.get(key).map(|&i| &self.inputs[i]).unwrap_or(&Value::Null)
    }

    /// `c.splits[key] ?? []`. A `{ "splits": null }` answer passes the read's shape check and fails here, on first use.
    pub fn parts(&self, key: &str) -> Result<&[Value]> {
        if self.splits.is_null() {
            bail!("Cannot read properties of null (reading '{key}')");
        }
        Ok(self.splits.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]))
    }

    /// doneOf: manual done (split parts, the HOD's pending = 0, the Done tick, or the entered qty) plus the Entry
    /// Dashboard qty when the line's HOD is at a plant where that is switched on.
    pub fn done_of(&self, r: &Value) -> Result<f64> {
        let k = line_key(r);
        let on = |hod: &Value| !text(hod).is_empty() && truthy(&self.cfg[plant_of(hod)]);
        let none = Vec::new();
        let ed = self.sums.get(&k).unwrap_or(&none);
        let ed_part = |p: f64| ed.iter().filter(|s| s.0 == Some(p)).fold(0.0, |a, s| a + s.1);
        let parts = self.parts(&k)?;
        if !parts.is_empty() {
            return Ok(parts.iter().enumerate().fold(0.0, |a, (i, s)| {
                let own = if ticked(&s["done"]) { num(&s["qty"]) } else { num(&s["pd"]) };
                let entered = if on(&s["hod"]) { ed_part(i as f64 + 1.0) + if i == 0 { ed_part(0.0) } else { 0.0 } } else { 0.0 };
                a + own + entered
            }));
        }
        let rec = self.input(&k);
        let pend = &r["SFG_REQUIRED_AG_BAL TO PRD FG"];
        let net = num(&r["SFG_NET_ORD_QTY"]);
        let base = if (!text(pend).is_empty() && num(pend) == 0.0) || ticked(&rec["done"]) { net } else { num(&rec["prod_done"]) };
        Ok(base + if on(&rec["hod"]) { ed.iter().fold(0.0, |a, s| a + s.1) } else { 0.0 })
    }
}

fn ticked(v: &Value) -> bool {
    ["1", "true"].contains(&text(v).to_lowercase().as_str())
}

pub fn line_key(r: &Value) -> String {
    format!("{}||{}||{}||{}", text(&r["PORD_NO"]), text(&r["MC_NO"]), text(&r["SFG_BOM"]), text(&r["SFG_CODE"]))
}

/// Stage of a feed row: SFG level 3, except finished cables and the semi-finished groups.
pub fn stage_of(l3: &str, l4: &str) -> String {
    match (l3, l4) {
        ("CABLES", _) => "FINISH",
        (l3, _) if l3 != "SEMI FINISHED" => l3,
        (_, "CORE INSULATED HT") => "INSULATION",
        (_, "CORE TAPPED") => "TAPING",
        (_, l4) if l4.starts_with("LAYING") => "LAYING",
        (_, l4) => l4,
    }
    .to_string()
}

/// The stage of a feed row as it is.
pub fn row_stage(r: &Value) -> String {
    stage_of(&text(&r["SFG_LEVEL_3_NAME"]), &text(&r["SFG_LEVEL_4_NAME"]))
}

static KGP_HOD: LazyLock<Regex> = LazyLock::new(|| re("KAM+A?LESH|MUKESH"));

/// Plant of an HOD: Kamalesh / Mukesh = Kharagpur, anyone else or nobody = Poly Park.
fn plant_of(hod: &Value) -> &'static str {
    if KGP_HOD.is_match(&text(hod).to_uppercase()) {
        "KHARAGPUR"
    } else {
        "POLY PARK"
    }
}

/// "2026-11-30T10:52:41.89+00:00" -> "2026-11-30 16:22 IST". `new Date(loaded_at)`: a number is epoch milliseconds, true is 1.
fn ist_text(loaded: &Value) -> Result<String> {
    let at = match loaded {
        Value::Number(n) => n.as_f64().filter(|f| f.abs() <= 8.64e15).and_then(|f| chrono::DateTime::from_timestamp_millis(f.trunc() as i64)),
        Value::Bool(_) => chrono::DateTime::from_timestamp_millis(1),
        other => parse_time(&job_base::js::text(other)),
    };
    let t = at.ok_or_else(|| anyhow!("Invalid time value"))? + chrono::Duration::minutes(330);
    Ok(t.format("%Y-%m-%d %H:%M IST").to_string())
}

/// One GET as the old code makes it: no key, its own time limit, `SFG API <what>: HTTP <status>` when refused.
async fn get(url: String, secs: u64, what: &str) -> Result<Value> {
    let r = job_base::http().get(url).timeout(Duration::from_secs(secs)).send().await.map_err(|e| anyhow!("SFG API {what}: {e}"))?;
    if !r.status().is_success() {
        bail!("SFG API {what}: HTTP {}", r.status().as_u16());
    }
    r.json().await.map_err(|e| anyhow!("SFG API {what}: {e}"))
}

async fn api_table(base: &str, table: &str) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    for offset in (0..).step_by(PAGE) {
        let Value::Array(page) = get(format!("{base}{table}?limit={PAGE}&offset={offset}"), 120, table).await? else { bail!("SFG API {table}: not a list of rows") };
        let last = page.len() < PAGE;
        rows.extend(page);
        if last {
            break;
        }
    }
    Ok(rows)
}

/// readSfg: the SFG Data API at SFG_DATA_API_URL; None when that is not set.
///
/// With SFG_DATA_API_KEY set the old code first asks the API to sync from SFG (POST api/scheduler/sfg-sync): a call
/// that changes another service, so a dry run leaves it out. A failed refresh is only printed.
pub async fn read_sfg() -> Result<Option<Clone>> {
    let Some(url) = std::env::var("SFG_DATA_API_URL").ok().filter(|u| !u.is_empty()) else { return Ok(None) };
    let base = if url.ends_with('/') { url } else { format!("{url}/") };
    if let Some(key) = std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty()) {
        if !dry() {
            match job_base::http().post(format!("{base}api/scheduler/sfg-sync")).header("x-api-key", key).timeout(Duration::from_secs(180)).send().await {
                Ok(r) if r.status().is_success() => {}
                Ok(r) => {
                    let status = r.status().as_u16();
                    let body: String = r.text().await.unwrap_or_default().chars().take(200).collect();
                    say!(format!("SFG API sync: HTTP {status} {body}"));
                }
                Err(e) => say!("SFG API sync:", e.to_string()),
            }
        }
    }
    let index = get(base.clone(), 30, "index").await?;
    let ed = get(format!("{base}ed-prod/sums"), 120, "/ed-prod/sums").await?;
    let splits = get(format!("{base}load-splits"), 120, "/load-splits").await?;
    let mut tables = Vec::new();
    for t in TABLES {
        tables.push(api_table(&base, t).await?);
    }
    let splits = splits.get("splits").cloned();
    if !ed["sums"].is_array() || !matches!(splits, Some(Value::Object(_) | Value::Array(_) | Value::Null)) {
        bail!("SFG ED sums or split lines came in an unknown shape: expected {{ cfg, sums }} and {{ splits }}");
    }
    let loaded = index["tables"].as_array().into_iter().flatten().find(|x| x["table_name"] == "feed").map(|x| &x["loaded_at"]).filter(|l| truthy(l));
    let Some(loaded) = loaded else { bail!("SFG API lists no load time for feed") };
    let mut t = tables.into_iter();
    let (feed, inputs, bom) = (t.next().unwrap_or_default(), t.next().unwrap_or_default(), t.next().unwrap_or_default());
    // bomData and rmStock are read as the old code reads them (a failed read fails the job) and not used by this job.
    Ok(Some(Clone::new(ist_text(loaded)?, feed, inputs, bom, &ed, splits.unwrap_or_default())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use job_base::json;

    #[test]
    fn stages_and_load_time() {
        assert_eq!(stage_of("CABLES", "X"), "FINISH");
        assert_eq!(stage_of("ARMOURING", "X"), "ARMOURING");
        assert_eq!(stage_of("SEMI FINISHED", "CORE INSULATED HT"), "INSULATION");
        assert_eq!(stage_of("SEMI FINISHED", "CORE TAPPED"), "TAPING");
        assert_eq!(stage_of("SEMI FINISHED", "LAYING 3C"), "LAYING");
        assert_eq!(stage_of("SEMI FINISHED", "INNER"), "INNER");
        assert_eq!(ist_text(&json!("2026-11-30T10:52:41.89+00:00")).unwrap(), "2026-11-30 16:22 IST");
        // new Date(1700000000000), new Date(true) and an Invalid Date, as Node gives them
        assert_eq!(ist_text(&json!(1700000000000_i64)).unwrap(), "2023-11-15 03:43 IST");
        assert_eq!(ist_text(&json!(true)).unwrap(), "1970-01-01 05:30 IST");
        assert_eq!(ist_text(&json!("2026-11-30 10:52:41+05")).unwrap(), "2026-11-30 11:22 IST");
        assert_eq!(ist_text(&json!("2026-11-30T25:00:00Z")).unwrap_err().to_string(), "Invalid time value");
    }

    // Old doneOf with { "splits": null } (typeof null === "object" passes the shape check): a TypeError on first use.
    #[test]
    fn null_splits_pass_the_read_and_fail_on_first_use() {
        let c = Clone::new(String::new(), vec![], vec![], vec![], &json!({ "cfg": {}, "sums": [] }), Value::Null);
        let row = json!({ "PORD_NO": "P1", "MC_NO": "M", "SFG_BOM": "B", "SFG_CODE": "C" });
        assert_eq!(c.done_of(&row).unwrap_err().to_string(), "Cannot read properties of null (reading 'P1||M||B||C')");
        assert_eq!(Clone::new(String::new(), vec![], vec![], vec![], &json!({ "cfg": {}, "sums": [] }), json!([])).done_of(&row).unwrap(), 0.0);
    }

    // Expected values from the old doneOf (lib/cards/clone.ts) run in Node on the same rows.
    #[test]
    fn done_of_follows_the_old_code() {
        let ed = json!({ "cfg": { "POLY PARK": true, "KHARAGPUR": false }, "sums": [
            { "lk": "P1||M||B||C1", "part": 0, "qty": "1.5" }, { "lk": "P1||M||B||C1", "part": 1, "qty": 2 }, { "lk": "P1||M||B||C1", "part": 2, "qty": "x" },
            { "lk": "P1||M||B||C2", "part": 2, "qty": 4 }, { "lk": "P1||M||B||C2", "part": 1, "qty": "0.25" }, { "lk": "P1||M||B||C3", "part": 0, "qty": 7 } ] });
        let splits = json!({ "P1||M||B||C2": [{ "qty": "10", "pd": "3", "done": "TRUE", "hod": "Ravi" }, { "qty": 5, "pd": "1.25", "done": "0", "hod": "KAMALESH S" }, { "qty": 5, "pd": 2, "done": 0, "hod": " x " }] });
        let inputs = vec![json!({ "line_id": "P1||M||B||C1", "done": "0", "prod_done": "2.25", "hod": "Someone" }), json!({ "line_id": " P1||M||B||C3 ", "done": "1", "prod_done": "2", "hod": "mukesh" })];
        let c = Clone::new(String::new(), vec![], inputs, vec![], &ed, splits);
        let row = |code: &str, net: &str, pend: Value| json!({ "PORD_NO": "P1", "MC_NO": " M", "SFG_BOM": "B", "SFG_CODE": code, "SFG_NET_ORD_QTY": net, "SFG_REQUIRED_AG_BAL TO PRD FG": pend });
        assert_eq!(c.done_of(&row("C1", "20", json!("4"))).unwrap(), 5.75);
        assert_eq!(c.done_of(&row("C1", "20", json!("0"))).unwrap(), 23.5);
        assert_eq!(c.done_of(&row("C2", "20", json!("0"))).unwrap(), 13.5);
        assert_eq!(c.done_of(&row("C3", "20", json!(null))).unwrap(), 20.0);
        assert_eq!(c.done_of(&row("C4", "20", json!(""))).unwrap(), 0.0);
    }
}
