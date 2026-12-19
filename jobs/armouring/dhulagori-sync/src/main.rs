//! Pulls ERP and Grid production into the app's database. Kharagpur rows are dropped before they are stored.
//! Rewritten from armouring-dashboard scripts/dhulagori-sync.ts (lib/dhulagori/sync.ts, plant.ts, source.ts).
//! Checked against armouring commit 1bc8bba: none of these files changed since the rewrite.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{anyhow, bail, Result};
use armouring_common::sfg;
use job_base::{js, json, say, Db, Value};
use regex::Regex;
use serde_json::Map;

/// lib/dhulagori/plant.ts KGP_PLANTS.
const KGP_PLANTS: [&str; 2] = ["P0061", "P0049"];
// JavaScript's \b, \d and /i know ASCII only, hence (?-u).
static KGP_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)\bKGP\b|KHARAGPUR").unwrap());
static PLANT_CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)\bP0*(\d+)\b").unwrap());

/// lib/dhulagori/plant.ts classifyGodown(...).kind === "kgp": KGP in the godown name, or its last plant code is Kharagpur's.
fn is_kgp_godown(godown_name: &str) -> bool {
    let g = js::trim(godown_name);
    if KGP_NAME.is_match(g) {
        return true;
    }
    PLANT_CODE.captures_iter(g).last().is_some_and(|p| KGP_PLANTS.contains(&format!("P{:0>4}", &p[1]).as_str()))
}

/// `new Date(`${d.slice(0, 10)}T00:00:00Z`)`.
fn as_date(d: &str) -> Result<Value> {
    js::day_iso(d).map(Value::String).ok_or_else(|| anyhow!("Invalid Date: {d}"))
}

/// A cell that counts as "there" in JavaScript: not null, not "".
fn truthy(row: &Value, col: &str) -> Option<String> {
    sfg::text(row, col).filter(|s| !s.is_empty())
}

/// One source: its run is logged in dhulagori_sync_runs whether it loads or fails.
async fn run(db: &Db, source: &str, load: impl std::future::Future<Output = Result<usize>>) -> Result<Value> {
    let r = db.create("dhulagori_sync_runs", json!({ "source": source })).await?; // before the load: its start time is the row's
    let id = json!({ "id": r["id"] });
    Ok(match load.await {
        Ok(rows) => {
            db.update("dhulagori_sync_runs", id, json!({ "ok": true, "rows": rows, "finished_at": js::now_iso() })).await?;
            json!({ "source": source, "ok": true, "rows": rows })
        }
        Err(e) => {
            let error = e.to_string();
            db.update("dhulagori_sync_runs", id, json!({ "error": error, "finished_at": js::now_iso() })).await?;
            json!({ "source": source, "ok": false, "error": error })
        }
    })
}

/// Replaces the whole table in one transaction, so a failed load leaves the old rows.
async fn replace(db: &Db, table: &str, data: Vec<Value>) -> Result<usize> {
    let n = data.len();
    db.begin().await?;
    let done = async {
        db.delete_many(table, json!({})).await?;
        db.create_many(table, data, false).await
    }
    .await;
    match done {
        Ok(_) => db.commit().await?,
        Err(e) => {
            db.rollback().await?;
            return Err(e);
        }
    }
    Ok(n)
}

/// Columns of STK_MOVEMENT_FY that `load_erp` reads; every other column is skipped while the page is read.
const ERP_COLS: [&str; 9] = ["TXN_DAY", "GODOWN_CODE", "GODOWN_NAME", "TNATURE", "RECD", "TXN_COUNT", "ITEM_CODE", "ITEM_NAME", "ITEM_NATURE"];
const GRID_COLS: [&str; 12] = [
    "id", "date", "production_machine_name", "equipment_name", "plant_code", "plant_name", "production_machine_code", "machine_type", "item_code", "item_name", "um",
    "production_qty_mtr",
];

/// A Dhulagori production receipt: has a day and a godown, TNATURE is PROD, RECD > 0, and the godown is not Kharagpur's.
fn is_erp_kept(r: &Value) -> bool {
    truthy(r, "TXN_DAY").is_some()
        && truthy(r, "GODOWN_CODE").is_some()
        && sfg::text(r, "TNATURE").as_deref() == Some("PROD")
        && sfg::num(r, "RECD") > 0.0
        && !is_kgp_godown(&sfg::text(r, "GODOWN_NAME").unwrap_or_default())
}

async fn load_erp(db: &Db) -> Result<usize> {
    let mut moves = sfg::read_table_cols(sfg::ERP_TABLE, &ERP_COLS).await?;
    moves.retain(is_erp_kept); // the other rows are freed now, before the item master is read
    // only the codes of the kept rows are looked up in the item master
    let wanted: HashSet<String> = moves.iter().map(|r| sfg::text(r, "ITEM_CODE").unwrap_or_default()).collect();
    let items = sfg::read_table_cols(sfg::ITEM_TABLE, &["IC", "UM", "L3"]).await?;
    // item code -> (unit, group); a later row for the same code wins, as in a JavaScript Map
    let item: HashMap<String, (Value, Value)> =
        items.iter().filter_map(|i| Some((sfg::text(i, "IC")?, (i["UM"].clone(), i["L3"].clone())))).filter(|(code, _)| wanted.contains(code)).collect();
    drop((items, wanted));
    let mut data = Vec::with_capacity(moves.len());
    for r in moves {
        let (Some(day), Some(godown)) = (truthy(&r, "TXN_DAY"), truthy(&r, "GODOWN_CODE")) else { continue };
        let godown_name = sfg::text(&r, "GODOWN_NAME").unwrap_or_default();
        let item_code = sfg::text(&r, "ITEM_CODE").unwrap_or_default();
        let (um, group) = item.get(&item_code).cloned().unwrap_or((Value::Null, Value::Null));
        let mut row = Map::new();
        row.insert("day".into(), as_date(&day)?);
        row.insert("godown_code".into(), json!(godown));
        row.insert("godown_name".into(), json!(godown_name));
        row.insert("item_code".into(), json!(item_code));
        row.insert("item_name".into(), json!(sfg::text(&r, "ITEM_NAME").unwrap_or_default()));
        sfg::copy(&mut row, "item_nature", &r, "ITEM_NATURE");
        row.insert("item_group".into(), group);
        row.insert("um".into(), um);
        row.insert("qty".into(), json!(sfg::num(&r, "RECD")));
        row.insert("txn_count".into(), json!(js::round(sfg::num(&r, "TXN_COUNT"))));
        data.push(Value::Object(row));
    }
    drop(item);
    if data.is_empty() {
        bail!("ERP returned no production rows; kept the last load");
    }
    replace(db, "dhulagori_erp_prod", data).await
}

async fn load_grid(db: &Db) -> Result<usize> {
    // Grid is read for Dhulagori only: never for Kharagpur (standing MD rule, lib/plants.ts).
    let rows = sfg::read_table_cols(sfg::GRID_TABLE, &GRID_COLS).await?;
    let mut data = Vec::with_capacity(rows.len());
    for r in rows {
        let r = &r;
        let machine = truthy(r, "production_machine_name").or_else(|| truthy(r, "equipment_name"));
        let (Some(id), Some(date), Some(machine)) = (truthy(r, "id"), truthy(r, "date"), machine) else { continue };
        if KGP_PLANTS.contains(&sfg::text(r, "plant_code").unwrap_or_default().as_str()) || KGP_NAME.is_match(&sfg::text(r, "plant_name").unwrap_or_default()) {
            continue;
        }
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("day".into(), as_date(&date)?);
        row.insert("plant_code".into(), json!(sfg::text(r, "plant_code").unwrap_or_default()));
        sfg::copy(&mut row, "plant_name", r, "plant_name");
        sfg::copy(&mut row, "machine_code", r, "production_machine_code");
        row.insert("machine_name".into(), json!(machine));
        sfg::copy(&mut row, "machine_type", r, "machine_type");
        sfg::copy(&mut row, "item_code", r, "item_code");
        sfg::copy(&mut row, "item_name", r, "item_name");
        sfg::copy(&mut row, "um", r, "um");
        row.insert("qty_m".into(), json!(sfg::num(r, "production_qty_mtr")));
        data.push(Value::Object(row));
    }
    replace(db, "dhulagori_grid_prod", data).await
}

async fn job() -> Result<bool> {
    let db = armouring_common::db().await?;
    let erp = run(&db, "ERP", load_erp(&db)).await?;
    let grid = run(&db, "GRID", load_grid(&db)).await?;
    let ok = erp["ok"] == true && grid["ok"] == true;
    say!(json!([erp, grid]));
    Ok(ok)
}

#[tokio::main]
async fn main() {
    job_base::run(job()).await
}

#[cfg(test)]
mod tests {
    use super::{is_erp_kept, is_kgp_godown};
    use job_base::json;

    #[test]
    fn kharagpur_godowns_are_recognised_by_name_or_plant_code() {
        assert!(is_kgp_godown("ARMOURING NO-2 WIP KGP P0016"));
        assert!(is_kgp_godown("Kharagpur finished goods"));
        assert!(is_kgp_godown("EXTRUDER NO-23 WIP P061")); // P061 is P0061
        assert!(is_kgp_godown("WIP P0016 then P0049")); // the last plant code decides
        assert!(!is_kgp_godown("EXTRUDER NO-53 S4 2FL WIP P0016"));
        assert!(!is_kgp_godown("SKGPX STORE")); // KGP inside a word is not Kharagpur
    }

    #[test]
    fn only_dhulagori_production_receipts_are_kept() {
        let r = json!({"TXN_DAY": "2026-01-02", "GODOWN_CODE": "G1", "GODOWN_NAME": "EXTRUDER P0016", "TNATURE": "PROD", "RECD": "5"});
        assert!(is_erp_kept(&r));
        assert!(!is_erp_kept(&json!({"TXN_DAY": "2026-01-02", "GODOWN_CODE": "G1", "GODOWN_NAME": "X", "TNATURE": "ISSUE", "RECD": 5})));
        assert!(!is_erp_kept(&json!({"TXN_DAY": "2026-01-02", "GODOWN_CODE": "G1", "GODOWN_NAME": "X", "TNATURE": "PROD", "RECD": 0})));
        assert!(!is_erp_kept(&json!({"TXN_DAY": "", "GODOWN_CODE": "G1", "GODOWN_NAME": "X", "TNATURE": "PROD", "RECD": 5})));
        assert!(!is_erp_kept(&json!({"TXN_DAY": "2026-01-02", "GODOWN_CODE": "G1", "GODOWN_NAME": "KGP", "TNATURE": "PROD", "RECD": 5})));
    }
}
