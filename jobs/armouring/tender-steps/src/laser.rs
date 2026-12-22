//! laser-tender's own database -> ours: what it holds and no source sheet does (the fields people edit on a tender row, the
//! assignees' phone numbers, the costing results, its copy of the ERP tables). A merge, never a replace, except erp_snapshot.
//! Rewritten from lib/tender/sync/laser-db.ts; the second database (TENDER_DATABASE_URL) is only ever read.
//!
//! In a dry run (DRY_RUN=1 or --dry) every write is only reported, so each count below is 0 (the Node dry-run hook answers
//! the count wrapper with `n: 0`, see `counted`); a real run counts what it wrote.

use std::collections::{HashMap, HashSet};

use anyhow::{bail, Result};
use job_base::{js, json, Db, Value};

use crate::{
    jsv::{errmsg, plain, slice16, Obj, J},
    obj,
};

const LASER_DB_JOB: &str = "laser-db:merge";
/// Tender-row fields people edit in laser-tender's list: its value wins, an emptied field too.
const EDITED: [&str; 6] = ["status", "LostStillScope", "contactNo", "emailId", "emailSubjectLine", "reverseAuctionApplicable"];
/// Allocated here (lib/tender/allocation.ts): laser-tender's name only fills an empty one.
const OURS: [&str; 1] = ["allocatedTo"];
/// Tender-row fields its costing jobs fill and nothing here does: its value when it has one; never emptied.
const FILLED: [&str; 14] = [
    "attachmentUrl", "costingScanAttemptedAt", "cvaValue", "proposedErpItemName", "proposedQty", "priceBasis", "aluminiumPrice", "aluminiumAlloyPrice", "copperTapePrice",
    "extrudedSemiconductivePrice", "htXlpePrice", "pvcTypeSt2Price", "galvanisedSteelFlatStripPrice", "fillerPrice",
];
/// Tables whose missing rows are added by primary key, parents first.
const ADD: [(&str, &str); 6] = [("app_setting", "key"), ("CostingScanRun", "id"), ("costing_run", "id"), ("item_costing", "id"), ("rm_detail", "id"), ("logistics_history", "snapshot_date, view, row_no")];
const REPLACED: &str = "erp_snapshot";
/// laser-tender's ERP read is logged under its own jobs, so the logistics pages show its time.
const ERP_JOBS: &str = "(job LIKE 'sfg:%' OR job LIKE 'tender-executive:%')";

fn q(name: &str) -> String {
    format!("\"{name}\"")
}

async fn columns(db: &Db, table: &str) -> Result<Vec<String>> {
    let sql = "SELECT column_name::text AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position";
    Ok(db.rows(sql, &[json!(table)]).await?.iter().map(|r| js::text(&r["c"])).collect())
}

/// Rows of a query that selects `row_to_json(x)`, each as the old code held it after the driver parsed it: keys in column order.
async fn json_rows(db: &Db, inner: &str) -> Result<Vec<J>> {
    db.rows(&format!("SELECT row_to_json(x)::text AS j FROM {inner}"), &[])
        .await?
        .iter()
        .map(|r| J::parse(r["j"].as_str().unwrap_or("null")))
        .collect()
}

async fn rows_of(src: &Db, table: &str) -> Result<Vec<J>> {
    json_rows(src, &format!("{} x WHERE true", q(table))).await
}

fn array_text(rows: &[J]) -> String {
    J::Arr(rows.to_vec()).stringify()
}

/// The old code's counting write: `WITH ins AS (INSERT ... RETURNING 1) SELECT count(*)::int AS n FROM ins`. A dry run reports
/// it and runs nothing, and the Node hook answers `n: 0`; a real run answers with the number of rows the statement wrote
/// (`run_sql` is the plain form of `sql`, without its WITH ... RETURNING 1 wrapper).
async fn counted(db: &Db, sql: &str, run_sql: &str, params: &[Value]) -> Result<u64> {
    let line = json!({ "op": "sql", "sql": sql.split_whitespace().collect::<Vec<_>>().join(" "), "params": params });
    db.exec_as(line, run_sql, params).await
}

/// Source rows into our table on the columns both sides have; returns how many were added.
async fn add(db: &Db, table: &str, cols: &[String], rows: &[J], conflict: &str) -> Result<u64> {
    let list = cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
    let from = format!("{list} FROM json_populate_recordset(null::{}, $1::text::json) {conflict}", q(table));
    let mut n = 0;
    for chunk in rows.chunks(500) {
        let params = [json!(array_text(chunk))];
        n += counted(db, &format!("WITH ins AS (INSERT INTO {} ({list}) SELECT {from} RETURNING 1) SELECT count(*)::int AS n FROM ins", q(table)), &format!("INSERT INTO {} ({list}) SELECT {from}", q(table)), &params).await?;
    }
    Ok(n)
}

/// `String(r[field])` of a source row.
fn field(r: &J, name: &str) -> String {
    r.as_obj().map(|o| o.tpl(name)).unwrap_or_else(|| "undefined".into())
}

/// costing_run is also unique on (docket_no, revision), and both databases make runs of their own. A source run whose docket
/// and revision are here under another id, or whose id is here for another run, would break that key (23505) or hang its
/// costings on the wrong run: its id comes back, so it stays out with its costings, and ours wins.
/// Differs from lib/tender/sync/laser-db.ts, which adds it and fails the whole merge. `ours`: (id, "docket|revision").
fn clashing_runs(ours: &[(String, String)], source: &[J]) -> HashSet<String> {
    let by_id: HashMap<&str, &str> = ours.iter().map(|(i, k)| (i.as_str(), k.as_str())).collect();
    let by_key: HashMap<&str, &str> = ours.iter().map(|(i, k)| (k.as_str(), i.as_str())).collect();
    source
        .iter()
        .map(|r| (field(r, "id"), format!("{}|{}", field(r, "docket_no"), field(r, "revision"))))
        .filter(|(id, key)| by_key.get(key.as_str()).is_some_and(|o| *o != id.as_str()) || by_id.get(id.as_str()).is_some_and(|o| *o != key.as_str()))
        .map(|(id, _)| id)
        .collect()
}

/// The old function's own steps, in its order. `src_url`: laser-tender's database (read only), connected only after the
/// tender_copy_disabled check, as postgres.js did on its first query. `db`: ours. `dry_run`: everything is done and counted,
/// then rolled back.
async fn merge(src_url: &str, db: &Db, dry_run: bool, started: &str, counts: &mut Obj) -> Result<()> {
    let off = db.rows("SELECT value::text AS v FROM settings WHERE key = 'tender_copy_disabled'", &[]).await?.first().and_then(|r| r["v"].as_str().map(str::to_owned));
    if let Some(off) = off.filter(|o| !o.is_empty() && o != "false" && o != "null") {
        bail!("settings tender_copy_disabled = {off}: people edit here now, nothing is brought from laser-tender");
    }
    let src = &Db::connect(src_url, "{}").await?;
    // the old connection reads times as UTC, so the text of a time carries +00
    src.rows("select set_config('TimeZone', 'UTC', false) AS tz", &[]).await.map_err(plain)?;
    // Read before the transaction: what both sides have, and the source rows.
    let mut common: HashMap<&str, Vec<String>> = HashMap::new();
    for t in ADD.iter().map(|a| a.0).chain([REPLACED]) {
        let ours = columns(db, t).await?;
        common.insert(t, columns(src, t).await.map_err(plain)?.into_iter().filter(|c| ours.contains(c)).collect());
    }
    let edited_filled = EDITED.iter().chain(OURS.iter()).chain(FILLED.iter()).map(|c| q(c)).collect::<Vec<_>>().join(", ");
    let tenders = json_rows(src, &format!("(SELECT \"docketNumber\", {edited_filled} FROM \"SmartsheetTender\" WHERE \"docketNumber\" IS NOT NULL) x")).await.map_err(plain)?;
    let assignees = rows_of(src, "tender_assignee").await.map_err(plain)?;
    let mut source: HashMap<&str, Vec<J>> = HashMap::new();
    for (table, _) in ADD {
        source.insert(table, rows_of(src, table).await.map_err(plain)?);
    }
    let erp = rows_of(src, REPLACED).await.map_err(plain)?;
    let erp_log = json_rows(src, &format!("(SELECT job, started_at::text AS s, finished_at::text AS f, ok, rows_read, rows_written, message FROM sync_log WHERE {ERP_JOBS} AND finished_at > now() - interval '7 days') x")).await.map_err(plain)?;
    // item_costing points at enquiry_item by id: a costing is only brought when that id is the same item on both sides.
    let item_key = "SELECT id::text AS id, md5(btrim(docket_no) || chr(31) || btrim(coalesce(primary_column, ''))) AS h FROM enquiry_item WHERE id = ANY($1::bigint[])";
    let mut item_ids: Vec<String> = Vec::new();
    for r in &source["item_costing"] {
        let id = field(r, "item_id");
        if !item_ids.contains(&id) {
            item_ids.push(id);
        }
    }
    let id_list = json!(format!("{{{}}}", item_ids.iter().map(|i| format!("\"{}\"", i.replace('\\', "\\\\").replace('"', "\\\""))).collect::<Vec<_>>().join(",")));
    let hashes = |rows: Vec<Value>| -> HashMap<String, String> { rows.iter().map(|r| (js::text(&r["id"]), js::text(&r["h"]))).collect() };
    let theirs = hashes(src.rows(item_key, std::slice::from_ref(&id_list)).await.map_err(plain)?);

    db.begin().await?;
    let done: Result<()> = async {
        // By docket: a row's id differs between the two databases.
        let next = |c: &str| {
            if EDITED.contains(&c) {
                format!("r.{}", q(c))
            } else if OURS.contains(&c) {
                format!("coalesce(nullif(btrim(t.{0}), ''), r.{0})", q(c))
            } else {
                format!("coalesce(r.{0}, t.{0})", q(c))
            }
        };
        let all: Vec<&str> = EDITED.iter().chain(OURS.iter()).chain(FILLED.iter()).copied().collect();
        let sets = all.iter().map(|c| format!("{} = {}", q(c), next(c))).collect::<Vec<_>>().join(", ");
        let was = all.iter().map(|c| format!("t.{}", q(c))).collect::<Vec<_>>().join(", ");
        let will = all.iter().map(|c| next(c)).collect::<Vec<_>>().join(", ");
        let tender_params = [json!(array_text(&tenders))];
        let from = format!("json_populate_recordset(null::\"SmartsheetTender\", $1::text::json) AS r WHERE t.\"docketNumber\" = r.\"docketNumber\" AND ({was}) IS DISTINCT FROM ({will})");
        counts.set(
            "tenderRows",
            counted(
                db,
                &format!("WITH up AS (UPDATE \"SmartsheetTender\" t SET {sets} FROM {from} RETURNING 1) SELECT count(*)::int AS n FROM up"),
                &format!("UPDATE \"SmartsheetTender\" t SET {sets} FROM {from}"),
                &tender_params,
            )
            .await? as i64,
        );
        let assignee_params = [json!(array_text(&assignees))];
        counts.set(
            "assignees",
            counted(
                db,
                "WITH up AS (INSERT INTO tender_assignee (name, phone) SELECT name, phone FROM json_to_recordset($1::text::json) AS r(name text, phone text)
           ON CONFLICT (name) DO UPDATE SET phone = excluded.phone WHERE tender_assignee.phone IS DISTINCT FROM excluded.phone RETURNING 1) SELECT count(*)::int AS n FROM up",
                "INSERT INTO tender_assignee (name, phone) SELECT name, phone FROM json_to_recordset($1::text::json) AS r(name text, phone text)
           ON CONFLICT (name) DO UPDATE SET phone = excluded.phone WHERE tender_assignee.phone IS DISTINCT FROM excluded.phone",
                &assignee_params,
            )
            .await? as i64,
        );
        let ours = hashes(db.rows(item_key, std::slice::from_ref(&id_list)).await?);
        let same_item = |r: &&J| {
            let id = field(r, "item_id");
            theirs.get(&id) == ours.get(&id)
        };
        let our_runs: Vec<(String, String)> = db.rows("SELECT id::text AS id, docket_no || '|' || revision AS k FROM costing_run", &[]).await?.iter().map(|r| (js::text(&r["id"]), js::text(&r["k"]))).collect();
        let clash = clashing_runs(&our_runs, &source["costing_run"]);
        if !clash.is_empty() {
            counts.set("costingRunClashes", clash.len());
        }
        let costings: Vec<J> = source["item_costing"].iter().filter(same_item).filter(|r| !clash.contains(&field(r, "run_id"))).cloned().collect();
        counts.set("itemCostingSkipped", source["item_costing"].len() - costings.len());
        // a raw-material line comes only with its costing: the one brought now, or one already here
        let mut parents: HashSet<String> = costings.iter().map(|r| field(r, "id")).collect();
        parents.extend(db.rows("SELECT id::text AS id FROM item_costing", &[]).await?.iter().map(|r| js::text(&r["id"])));
        for (table, key) in ADD {
            let rows: Vec<J> = match table {
                "costing_run" => source[table].iter().filter(|r| !clash.contains(&field(r, "id"))).cloned().collect(),
                "item_costing" => costings.clone(),
                "rm_detail" => source["rm_detail"].iter().filter(|r| parents.contains(&field(r, "item_costing_id"))).cloned().collect(),
                _ => source[table].clone(),
            };
            counts.set(table, add(db, table, &common[table], &rows, &format!("ON CONFLICT ({key}) DO NOTHING")).await? as i64);
        }
        // ids came with the rows: the next one made here must be above them
        for t in ["costing_run", "item_costing", "rm_detail"] {
            // a sequence is not rolled back, so a dry run only reports this
            db.exec(&format!("SELECT setval(pg_get_serial_sequence('{t}', 'id'), greatest((SELECT max(id) FROM {t}), 1))"), &[]).await?;
        }
        if !erp.is_empty() {
            db.exec(&format!("DELETE FROM {REPLACED}"), &[]).await?;
            counts.set(REPLACED, add(db, REPLACED, &common[REPLACED], &erp, "").await? as i64);
            let log_params = [json!(array_text(&erp_log))];
            counts.set(
                "erpLog",
                counted(
                    db,
                    "WITH ins AS (INSERT INTO sync_log (job, started_at, finished_at, ok, rows_read, rows_written, message)
             SELECT job, s::timestamptz, f::timestamptz, ok, rows_read, rows_written, message FROM json_to_recordset($1::text::json) AS r(job text, s text, f text, ok boolean, rows_read int, rows_written int, message text)
             WHERE NOT EXISTS (SELECT 1 FROM sync_log l WHERE l.job = r.job AND l.finished_at = r.f::timestamptz) RETURNING 1) SELECT count(*)::int AS n FROM ins",
                    "INSERT INTO sync_log (job, started_at, finished_at, ok, rows_read, rows_written, message)
             SELECT job, s::timestamptz, f::timestamptz, ok, rows_read, rows_written, message FROM json_to_recordset($1::text::json) AS r(job text, s text, f text, ok boolean, rows_read int, rows_written int, message text)
             WHERE NOT EXISTS (SELECT 1 FROM sync_log l WHERE l.job = r.job AND l.finished_at = r.f::timestamptz)",
                    &log_params,
                )
                .await? as i64,
            );
        }
        Ok(())
    }
    .await;
    match done {
        Ok(()) if dry_run => db.rollback().await?,
        Ok(()) => db.commit().await?,
        Err(e) => {
            let _ = db.rollback().await;
            return Err(e);
        }
    }
    let written: f64 = counts.0.iter().filter(|(k, _)| k != "itemCostingSkipped").map(|(_, v)| if let J::Num(n) = v { *n } else { 0.0 }).sum();
    if !dry_run {
        db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$4)", &[json!(LASER_DB_JOB), json!(started), json!(tenders.len()), json!(written)]).await?;
    }
    Ok(())
}

/// syncLaserDb(src, db, { dryRun }); a failed connection to `src_url` is a failed run, logged like any other.
pub async fn sync_laser_db(src_url: &str, db: &Db, dry_run: bool) -> Obj {
    let mut counts = Obj::default();
    let started = js::now_iso();
    match merge(src_url, db, dry_run, &started, &mut counts).await {
        Ok(()) => {
            let mut result = obj! { "success" => true };
            if dry_run {
                result.set("dryRun", true);
            }
            result.set("counts", counts);
            result
        }
        Err(e) => {
            let error = errmsg(&e);
            if !dry_run {
                let _ = db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", &[json!(LASER_DB_JOB), json!(started), json!(slice16(&error, 500))]).await;
            }
            obj! { "success" => false, "error" => error, "counts" => counts }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_clashing_with_ours_stays_out() {
        let ours = [("40".to_string(), "D1|1".to_string()), ("5".to_string(), "D2|1".to_string())];
        let run = |id: u32, docket: &str, revision: u32| J::parse(&format!(r#"{{"id":{id},"docket_no":"{docket}","revision":{revision}}}"#)).unwrap();
        // the same run on both sides, the same docket and revision under another id, another run under the same id, a new run
        let source = [run(40, "D1", 1), run(12, "D1", 1), run(5, "D3", 1), run(6, "D2", 2)];
        assert_eq!(clashing_runs(&ours, &source), HashSet::from(["12".to_string(), "5".to_string()]));
    }
}
