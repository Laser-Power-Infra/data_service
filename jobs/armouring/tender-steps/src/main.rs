//! Five of the tender daily job's steps in one binary, the step as the first argument:
//!   gsheets     Google Sheet tabs into sheet_snapshot and the typed tables
//!   supply      supply history from the tender executive database
//!   logistics   the ERP tables from the SFG Data API, then the day's logistics views
//!   laser       what laser-tender's own database holds and we lack
//!   costing     the costing sheet links, then the sheets not parsed yet to armouring's parsing queue (costing_parse.rs: new
//!               here, not in the old script, so /compare shows its line as a difference)
//! Was `node scripts/tender-sync.ts <step> [--dry]`. The `smartsheet` step (and the whole daily job) is armouring-tender-smartsheet's.
//!
//! `--dry` is the old scripts' own flag: the step reads and counts and writes nothing. DRY_RUN=1 alone is the runner's dry
//! run: the step takes its normal path and every write goes to the report instead of the database (what the Prisma hook did
//! for the old script). Give `--dry` to the rewrite when the old script is run with it, and not when it is not.
//!
//! Rewritten from armouring-dashboard at commit 1bc8bba: scripts/tender-sync.ts, lib/tender/sync/daily.ts (runTenderDaily,
//! as one step runs it), gsheets.ts, typed-tables.ts, supply-history.ts, logistics.ts, laser-db.ts, costing.ts,
//! lib/tender/logistics.ts, logistics-data.ts, sql.ts, lib/dhulagori/source.ts (readTable) and sheets.config.json. costing.ts reads two Google Sheets and
//! updates one column: nothing here opens an xlsx file (lib/tender/costing/team-sheet.ts is not on its path) or calls
//! an AI. After a single step the old daily job runs no allocation, no recost, no GTP sync and none of the pending-docket
//! work: those belong to the smartsheet step.
//! Cannot match (rule 9): the wording of a Google or database error, and the elapsed time ("Run finished in Xs" and the
//! printed durationMs); stored data, the other lines and the exit code match.

mod costing;
mod costing_parse;
#[cfg(test)]
mod golden;
mod gsheets;
mod jsv;
mod laser;
mod logistics;
mod supply;
mod v8date;

use std::time::Instant;

use anyhow::{bail, Result};
use job_base::{js, say, Db};

use jsv::{Obj, J};

/// runTenderDaily(db, { only: step, dryRun }) for a step that is not smartsheet, and the lines scripts/tender-sync.ts prints after it.
async fn daily(db: &Db, step: &str, dry: bool) -> Result<bool> {
    let started = Instant::now();
    let mut result = obj! { "success" => false };
    if dry {
        result.set("dryRun", true);
    }
    result.set("refresh", obj! { "status" => "failed" });
    result.set("allocate", obj! { "status" => "skipped", "reason" => if dry { "dry run".to_string() } else { format!("only {step}") } });
    result.set("durationMs", 0i64);

    let (key, label, done) = match step {
        "gsheets" => ("sheets", "Google Sheets sync", gsheets::run(db, dry).await.map(|s| (if matches!(s.get("failed"), Some(J::Arr(f)) if !f.is_empty()) { "partial" } else { "ok" }, s))),
        "supply" => ("supply", "Supply history sync", supply::run(db, dry).await.map(|s| ("ok", s))),
        _ => (
            "logistics",
            "Logistics sync",
            logistics::run(db, dry).await.map(|l| {
                let failed = matches!(l.get("failed"), Some(J::Arr(f)) if !f.is_empty());
                let tables = matches!(l.get("tables"), Some(J::Num(n)) if *n != 0.0);
                (if !failed { "ok" } else if tables { "partial" } else { "failed" }, l)
            }),
        ),
    };
    let (status, body) = match done {
        Ok((status, s)) => {
            let mut body = obj! { "status" => status };
            for (k, v) in s.0 {
                body.set(k, v);
            }
            (status.to_string(), body)
        }
        Err(e) => {
            let reason = jsv::errmsg(&e);
            say!(format!("[TenderDaily] {label} failed:"), reason.clone());
            ("failed".to_string(), obj! { "status" => "failed", "reason" => reason })
        }
    };
    result.set(key, body);
    let success = status == "ok";
    result.set("success", success);
    if !success {
        result.set("error", format!("{step} {status}"));
    }
    let ms = started.elapsed().as_millis() as i64;
    result.set("durationMs", ms);
    say!(format!("[TenderDaily] Run finished in {}s (success={success})", js::to_fixed(ms as f64 / 1000.0, 1)));
    say!(J::Obj(result).pretty_without_rows());
    Ok(success)
}

/// The prints and exit code of scripts/tender-sync.ts for the two steps that skip the daily job.
fn print_result(result: Obj) -> bool {
    let success = matches!(result.get("success"), Some(J::Bool(true)));
    say!(J::Obj(result).pretty_without_rows());
    success
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let step = std::env::args().skip(1).find(|a| !a.starts_with("--"));
        let dry = std::env::args().any(|a| a == "--dry");
        match step.as_deref() {
            Some("gsheets" | "supply" | "logistics") => daily(&armouring_common::db().await?, step.as_deref().unwrap_or_default(), dry).await,
            Some("costing") => Ok(print_result(costing::run(&armouring_common::db().await?, dry).await?) && costing_parse::run().await?),
            Some("laser") => {
                let src = std::env::var("TENDER_DATABASE_URL").ok().filter(|u| !u.is_empty()).ok_or_else(|| anyhow::anyhow!("TENDER_DATABASE_URL is not set"))?;
                Ok(print_result(laser::sync_laser_db(&src, &armouring_common::db().await?, dry).await))
            }
            Some("smartsheet") | None => bail!("this binary runs gsheets, supply, logistics, laser or costing; the smartsheet step and the whole daily job are armouring-tender-smartsheet's"),
            Some(other) => bail!("Unknown step \"{other}\": one of smartsheet, gsheets, supply, logistics, costing, laser"),
        }
    })
    .await
}
