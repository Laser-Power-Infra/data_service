//! The job itself: argument handling of scripts/sync-sources.ts, `syncSources` / `timed` / `sync` of lib/cards/load.ts,
//! `readSources` / `parseSources` (men) / `pullCheck` / `istTime` / `storeSources` of lib/cards/sources.ts,
//! `snapshotData` / `inputChanges` / `storeSnapshot` of lib/cards/snapshot.ts and `ppcOrders` of lib/cards/plan.ts.

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Instant,
};

use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, NaiveDate, Utc};
use job_base::{js, json, say, Db, Value};
use regex::Regex;
use serde_json::Map;
use sha2::{Digest, Sha256};

use crate::{
    club,
    j::{slice16, J},
    sfg::{self, Sfg, Tables},
    snake,
};

/// Settings key: how long the last full sync took, in ms.
const LAST_SYNC_MS: &str = "last_sync_ms";
/// Settings key: orders over 99% done but still open in SFG, kept out of the plan.
const PPC_ORDERS: &str = "ppc_orders";

/// lib/cards/sources.ts SHEETS.S4.
const S4_ID: &str = "1EiRA3GUfM0aI7Mp1IpPDqnK41L3PBWN-nvje7AK3dWg";
const S4_NAME: &str = "KHG Machines to Run Daily";
const S4_RANGE: &str = "Machines!A7:N";

/// scripts/sync-sources.ts. Ok(false) is the exit code 1 of the old script.
pub async fn main() -> Result<bool> {
    let target = std::env::args().skip(1).find(|a| a.starts_with("--db=")).map(|a| a[5..].to_string());
    let var = match target.as_deref() {
        Some("test") => "TEST_DATABASE_URL",
        Some("app") => "DATABASE_URL",
        _ => "",
    };
    if std::env::var(var).map_or(true, |u| u.is_empty()) {
        say!("Usage: node scripts/sync-sources.ts --db=test|app");
        return Ok(false);
    }
    let done = async {
        let db = Db::from_env(var, armouring_common::SCHEMA_MAP).await?;
        sync_sources(&db).await
    };
    match done.await {
        Ok((pulled_at, problem)) => {
            say!(format!("{} synced, SFG load {pulled_at}{}", js::now_iso(), problem.map_or(String::new(), |p| format!(" – {p}"))));
            Ok(true)
        }
        Err(e) => {
            say!(format!("{} {e:#}", js::now_iso()));
            Ok(false)
        }
    }
}

/// load.ts `syncSources` inside `timed`: the sync, then how long it took in the settings.
async fn sync_sources(db: &Db) -> Result<(String, Option<String>)> {
    let start = Instant::now();
    let r = sync(db, Utc::now()).await?;
    let ms = start.elapsed().as_millis() as u64;
    let create = json!({ "key": LAST_SYNC_MS, "value": ms, "description": "Duration of the last full sync, ms", "updated_by": "sync" });
    db.upsert("settings", json!({ "key": LAST_SYNC_MS }), create, json!({ "value": ms, "updated_by": "sync" })).await?;
    Ok(r)
}

/// load.ts `sync(db, now, readSources, "sync")` for a full (not Club & Run only) sync. Returns what syncSources returns:
/// the pull time and the problem that would stop a card.
async fn sync(db: &Db, now: DateTime<Utc>) -> Result<(String, Option<String>)> {
    let grid = match read_men().await {
        Ok(g) => g,
        Err(e) => {
            db.create("sync_runs", json!({ "source": "S1 S3 S4 S8 RM", "tab": "*", "rows": 0, "ok": false })).await?;
            return Err(e);
        }
    };
    let clone = match sfg::read().await {
        Ok(c) => c,
        Err(e) => {
            db.create("sync_runs", json!({ "source": "SFG clone", "tab": slice16(&e.to_string(), 200), "rows": 0, "ok": false })).await?;
            None
        }
    };
    // The sheets no longer give order lines: without the API there is nothing to plan from.
    let Some(clone) = clone else { bail!("Cards not built: SFG could not be read (SFG_DATA_API_URL). See SFG on the Connectors page.") };
    let (pulled_at, problem) = pull_check(&clone.pulled_at, now);
    let men = parse_men(&grid.ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'filter')"))?);
    let tables = sfg::with_clone(men, &clone, &club::club_orders(db).await?)?;
    let tables = store_sources(db, tables, &pulled_at).await?;
    store_snapshot(db, &snapshot_data(&tables, &clone)?, &pulled_at).await?;
    let value = json!({ "at": pulled_at, "rows": ppc_rows(&tables) });
    let create = json!({ "key": PPC_ORDERS, "value": value, "description": "Orders over 99% FG produced, kept out of the plan", "updated_by": "sync" });
    db.upsert("settings", json!({ "key": PPC_ORDERS }), create, json!({ "value": value, "updated_by": "sync" })).await?;
    Ok((pulled_at, problem))
}

/// sources.ts `readSources`: the S4 sheet. Its error names the sheet and the account that must share it.
async fn read_men() -> Result<Option<Vec<Vec<Value>>>> {
    // Only for the parity test bed, where Google cannot be reached: the S4 grid from a file. Not in the job that ships.
    #[cfg(feature = "parity")]
    if let Ok(file) = std::env::var("CARDS_SYNC_S4_FIXTURE") {
        return Ok(Some(serde_json::from_str(&std::fs::read_to_string(file)?)?));
    }
    let got = async { armouring_common::sheets().await?.batch_get(S4_ID, &[S4_RANGE]).await }.await;
    match got {
        Ok(grids) => Ok(grids.into_iter().next()),
        Err(e) => {
            let email = std::env::var("GOOGLE_SERVICE_ACCOUNT_EMAIL").unwrap_or_else(|_| "undefined".into());
            bail!("Cannot read 1 sheet(s) – share them with {email} as Viewer:\n  S4 \"{S4_NAME}\" ({S4_ID}): {e}")
        }
    }
}

fn cell(row: &[Value], i: usize) -> &Value {
    row.get(i).unwrap_or(&Value::Null)
}

/// sources.ts `text`: `String(v ?? "").trim()`.
fn text(v: &Value) -> String {
    js::trim(&js::text(v)).to_string()
}

/// sources.ts `num`: a number as it is; text without commas as a number; "-", blank or not a number is null.
fn sheet_num(v: &Value) -> Option<f64> {
    if let Value::Number(n) = v {
        return n.as_f64();
    }
    let s = text(v).replace(',', "");
    let n = js::to_number(&s);
    (!s.is_empty() && s != "-" && n.is_finite()).then_some(n)
}

/// sources.ts `parseSources`, its `men` part: every S4 row by its name in column A (a name read twice keeps its first
/// place and its last values). Men per shift = F; if blank, the number after "Day: mostly" in G; else not known.
pub fn parse_men(grid: &[Vec<Value>]) -> Vec<J> {
    static MOSTLY: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"(?i-u:Day):{0}*(?i-u:mostly){0}*((?-u:\d)+)", crate::j::JS_S)).unwrap());
    let mut men: Vec<J> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for r in grid.iter().filter(|r| !text(cell(r, 0)).is_empty()) {
        let machine = text(cell(r, 0));
        let mostly = MOSTLY.captures(&text(cell(r, 6))).map(|m| m[1].parse::<f64>().unwrap_or(f64::NAN));
        let per_shift = sheet_num(cell(r, 5)).or(mostly).map_or(J::Null, J::Num);
        let must_run = matches!(cell(r, 3), Value::Bool(true)) || text(cell(r, 3)).eq_ignore_ascii_case("TRUE");
        let row = J::obj(vec![("machine", J::Str(machine.clone())), ("menPerShift", per_shift), ("mustRunDaily", J::Bool(must_run))]);
        match at.get(&machine) {
            Some(&i) => men[i] = row,
            None => {
                at.insert(machine, men.len());
                men.push(row);
            }
        }
    }
    men
}

/// "2026-11-26 14:37 IST" as a time in ms; None when the text carries none.
fn ist_time(s: &str) -> Option<i64> {
    static IST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"((?-u:\d){4})-((?-u:\d){2})-((?-u:\d){2}) ((?-u:\d){2}):((?-u:\d){2}) IST").unwrap());
    let m = IST.captures(s)?;
    let n = |i: usize| m[i].parse::<u32>().unwrap_or(0);
    let day = NaiveDate::from_ymd_opt(n(1) as i32, n(2), n(3))?.and_hms_opt(n(4), n(5), 0)?;
    Some(day.and_utc().timestamp_millis() - 330 * 60_000)
}

/// sources.ts `pullCheck`: the pull time, and why the cards must not be built from it, if so.
pub(crate) fn pull_check(readme: &str, now: DateTime<Utc>) -> (String, Option<String>) {
    static IST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u:\d){4}-(?-u:\d){2}-(?-u:\d){2} (?-u:\d){2}:(?-u:\d){2} IST").unwrap());
    static BAD: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i-u)skipped|failed").unwrap());
    let found = IST.find(readme);
    let pulled_at = found.map_or_else(|| slice16(readme, 60).to_string(), |m| m.as_str().to_string());
    if BAD.is_match(readme) {
        return (pulled_at, Some(format!("the SFG pull says \"{readme}\"")));
    }
    if found.is_none() {
        return (pulled_at, Some(format!("README!B2 carries no pull time: \"{readme}\"")));
    }
    let hours = (now.timestamp_millis() - ist_time(&pulled_at).unwrap_or(0)) as f64 / 3_600_000.0;
    let problem = (hours > 18.0).then(|| format!("Balances are older than 18 hours – card not made (SFG pull of {pulled_at}, {} h old)", js::to_fixed(hours, 1)));
    (pulled_at, problem)
}

/// Rows to store: the old code's field names become the database's columns.
fn rows(items: &[J]) -> Vec<Value> {
    items
        .iter()
        .map(|o| match o {
            J::Obj(m) => Value::Object(m.iter().map(|(k, v)| (snake(k), v.to_value())).collect::<Map<_, _>>()),
            other => other.to_value(),
        })
        .collect()
}

/// sources.ts `storeSources`: every SFG table replaced whole, Club & Run refreshed, the sync logged; all in one
/// transaction. Returns the tables to plan from, with the dashboard's own lots and orders.
async fn store_sources(db: &Db, mut t: Tables, s8_pulled_at: &str) -> Result<Tables> {
    db.begin().await?;
    let done = store_in_transaction(db, &t, s8_pulled_at).await;
    match done {
        Ok((lots, orders)) => {
            db.commit().await?;
            t.lots = lots;
            t.orders = orders;
            Ok(t)
        }
        Err(e) => {
            let _ = db.rollback().await;
            Err(e)
        }
    }
}

async fn store_in_transaction(db: &Db, t: &Tables, s8_pulled_at: &str) -> Result<(Vec<J>, Vec<J>)> {
    for table in ["kgp_order_lines", "bom_lines", "rm_stock", "machine_men", "raccoon_drums"] {
        db.delete_many(table, json!({})).await?;
    }
    club::refresh_club(db, &t.lines, &t.sfg_orders).await?;
    let pulled_at = ist_time(s8_pulled_at).and_then(DateTime::from_timestamp_millis).map_or(Value::Null, |d| json!(js::iso(d)));
    let lines: Vec<Value> = t
        .lines
        .iter()
        .map(|l| {
            let mut row = rows(&[l.j()]).remove(0);
            row["pulled_at"] = pulled_at.clone();
            row
        })
        .collect();
    db.create_many("kgp_order_lines", lines, false).await?;
    db.create_many("bom_lines", rows(&t.bom), false).await?;
    db.create_many("rm_stock", rows(&t.rm), false).await?;
    db.create_many("machine_men", rows(&t.men), false).await?;
    db.create_many("raccoon_drums", rows(&t.drums), false).await?;
    let log = |source: &str, tab: &str, rows: usize| json!({ "source": source, "tab": tab, "rows": rows, "ok": true, "s8_pulled_at": s8_pulled_at });
    let runs = vec![
        log("SFG clone", "feed + input_api + ed-prod", t.lines.len()),
        log("SFG clone", "BOM_RM_MASTER", t.bom.len()),
        log("SFG clone", "RM_STOCK", t.rm.len()),
        log("S4", "Machines", t.men.len()),
        log("SFG clone", "BOM Data", t.drums.len()),
    ];
    db.create_many("sync_runs", runs, false).await?;
    let mut lots = club::find_many(db, "kgp_lots", &club::LOT_FIELDS).await?;
    for l in &mut lots {
        if let J::Obj(m) = l {
            for (k, v) in m.iter_mut() {
                if k == "sentToPlant" && *v == J::Null {
                    *v = J::Bool(false);
                }
            }
        }
    }
    Ok((lots, club::find_many(db, "kgp_orders", &club::ORDER_FIELDS).await?))
}

/// snapshot.ts `snapshotData`: the planner's tables plus SFG's raw PD/Done records, ED running totals and split lines
/// of the planned orders only.
pub(crate) fn snapshot_data(tables: &Tables, c: &Sfg) -> Result<J> {
    let orders: HashSet<&str> = tables.lines.iter().map(|l| l.prod_order.as_str()).collect();
    let mine = |lk: &str| orders.contains(lk.split("||").next().unwrap_or(""));
    let inputs = c.inputs.iter().filter(|r| mine(&r.get("line_id").text())).cloned().collect();
    let mut ed = Vec::new();
    for s in &c.ed_sums {
        if *s == J::Null {
            bail!("Cannot read properties of null (reading 'lk')");
        }
        match s.field("lk") {
            Some(J::Str(lk)) if mine(lk) => ed.push(s.clone()),
            Some(J::Str(_)) => {}
            Some(J::Null) => bail!("Cannot read properties of null (reading 'split')"),
            None => bail!("Cannot read properties of undefined (reading 'split')"),
            Some(_) => bail!("lk.split is not a function"),
        }
    }
    // Object.entries(clone.splits ?? {}): null gives no entries, a list its indexes
    let splits = match &c.splits {
        J::Obj(m) => J::Obj(m.iter().filter(|(lk, _)| mine(lk)).cloned().collect()),
        J::Arr(a) => J::Obj(a.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).filter(|(lk, _)| mine(lk)).collect()),
        _ => J::Obj(Vec::new()),
    };
    Ok(J::obj(vec![("tables", tables.j()), ("inputs", J::Arr(inputs)), ("ed", J::Arr(ed)), ("splits", splits)]))
}

/// snapshot.ts `inputChanges`: PD/Done records whose done tick or PD changed between two snapshots.
pub(crate) fn input_changes(before: &[J], after: &[J]) -> Vec<J> {
    let was: HashMap<String, &J> = before.iter().map(|r| (r.get("line_id").text(), r)).collect();
    after
        .iter()
        .filter_map(|r| {
            let b = was.get(&r.get("line_id").text())?;
            if b.get("done").text() == r.get("done").text() && b.get("prod_done").text() == r.get("prod_done").text() {
                return None;
            }
            let or_null = |v: &J| J::opt(&Some(v.text()));
            Some(J::obj(vec![
                ("lineId", J::Str(r.get("line_id").text())),
                ("updatedAt", or_null(r.get("updated_at"))),
                ("updatedBy", or_null(r.get("updated_by"))),
                ("oldDone", J::Str(b.get("done").text())),
                ("newDone", J::Str(r.get("done").text())),
                ("oldPd", J::Str(b.get("prod_done").text())),
                ("newPd", J::Str(r.get("prod_done").text())),
            ]))
        })
        .collect()
}

/// snapshot.ts `storeSnapshot`: the same data as the newest snapshot only moves its last_seen_at; new data is a new
/// snapshot, and logs the PD/Done edits made since the one before it.
async fn store_snapshot(db: &Db, data: &J, sfg_pulled_at: &str) -> Result<()> {
    let json_text = data.stringify();
    let fingerprint: String = Sha256::digest(json_text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    let last = db.one("select id, fingerprint, (data -> 'inputs')::text as inputs from source_snapshots order by taken_at desc limit 1", &[]).await?;
    if let Some(l) = &last {
        if l["fingerprint"].as_str() == Some(fingerprint.as_str()) {
            db.update("source_snapshots", json!({ "id": l["id"] }), json!({ "last_seen_at": js::now_iso() })).await?;
            return Ok(());
        }
    }
    let snap = db.create("source_snapshots", json!({ "trigger": "sync", "sfg_pulled_at": sfg_pulled_at, "fingerprint": fingerprint, "data": data.to_value() })).await?;
    let Some(l) = last else { return Ok(()) };
    let before = J::parse(l["inputs"].as_str().unwrap_or("null"))?;
    let changes = input_changes(before.items(), data.get("inputs").items());
    if !changes.is_empty() {
        let mut out = rows(&changes);
        out.iter_mut().for_each(|r| r["snapshot_id"] = snap["id"].clone());
        db.create_many("sfg_input_changes", out, false).await?;
    }
    Ok(())
}

/// What `a.localeCompare(b)` gives for order numbers in ICU's default order: spaces and punctuation, then digits, then
/// letters without regard to case; only when all of that is equal does a lower-case letter come before its capital.
pub(crate) fn locale_cmp(a: &str, b: &str) -> Ordering {
    const PUNCTUATION: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let primary = |c: char| match c {
        '0'..='9' => (1, c as u32),
        c if c.is_alphabetic() => (2, c.to_lowercase().next().map_or(c as u32, |l| l as u32)),
        c => (0, PUNCTUATION.find(c).map_or(1000 + c as u32, |i| i as u32)),
    };
    a.chars().map(primary).cmp(b.chars().map(primary)).then_with(|| {
        let first = a.chars().zip(b.chars()).find(|(x, y)| x != y);
        match first {
            Some((x, y)) if x.is_lowercase() && y.is_uppercase() => Ordering::Less,
            Some((x, y)) if x.is_uppercase() && y.is_lowercase() => Ordering::Greater,
            _ => Ordering::Equal,
        }
    })
}

/// plan.ts `ppcOrders`: an order with something still open goes to the PPC page, not the plan, when every SFG stage is
/// over 99% done or ERP shows FG produced over 99% of FG ordered.
fn ppc_orders(t: &Tables) -> HashSet<&str> {
    let erp_done: HashSet<&str> = t.sfg_orders.iter().filter(|o| o.fg_net != 0.0 && o.fg_done / o.fg_net > 0.99).map(|o| o.prod_order.as_str()).collect();
    let mut groups: Vec<(&str, Vec<&sfg::Line>)> = Vec::new();
    for l in t.lines.iter().filter(|l| l.net_qty > 0.0) {
        match groups.iter_mut().find(|g| g.0 == l.prod_order) {
            Some(g) => g.1.push(l),
            None => groups.push((&l.prod_order, vec![l])),
        }
    }
    groups.into_iter().filter(|(po, ls)| ls.iter().any(|l| l.balance > 0.05) && (erp_done.contains(po) || ls.iter().all(|l| l.done_qty / l.net_qty > 0.99))).map(|g| g.0).collect()
}

/// load.ts: the rows of the `ppc_orders` setting.
pub(crate) fn ppc_rows(t: &Tables) -> Vec<Value> {
    let ppc = ppc_orders(t);
    let club_by: HashMap<String, &J> = t.orders.iter().map(|o| (o.get("prodOrder").text(), o)).collect();
    let mut out: Vec<(&str, Value)> = t
        .sfg_orders
        .iter()
        .filter(|o| ppc.contains(o.prod_order.as_str()))
        .map(|o| {
            let ls: Vec<&sfg::Line> = t.lines.iter().filter(|l| l.prod_order == o.prod_order && l.net_qty > 0.0).collect();
            let lowest = ls.iter().map(|l| l.done_qty / l.net_qty * 100.0).fold(f64::INFINITY, f64::min);
            let left: Vec<String> = ls.iter().filter(|l| l.balance > 0.05).map(|l| format!("{} {}/{} ({} left)", l.stage, js::num_str(l.done_qty), js::num_str(l.net_qty), js::to_fixed(l.balance, 2))).collect();
            let club = club_by.get(&o.prod_order);
            let field = |f: &str| club.map_or(Value::Null, |c| c.get(f).to_value());
            let erp_pct = if o.fg_net != 0.0 { json!(o.fg_done / o.fg_net * 100.0) } else { Value::Null };
            let row = json!({ "prodOrder": o.prod_order, "party": o.party, "fgItem": o.fg_item, "lowestPct": lowest, "erpPct": erp_pct, "lot": field("lotNo"), "clubStatus": field("pendingFrom"), "left": left });
            (o.prod_order.as_str(), row)
        })
        .collect();
    out.sort_by(|a, b| locale_cmp(a.0, b.0));
    out.into_iter().map(|r| r.1).collect()
}

