//! Two jobs in one binary, both reading Smartsheet:
//!   (no argument)   the tender daily job's Smartsheet step: the refresh of "SmartsheetTender" and the enquiry tables,
//!                   then the attachments.    Was `node scripts/tender-sync.ts smartsheet [--dry]`
//!   attachments     the attachments alone.   Was `node entries/smartsheet-attachments.ts [--dry]`
//! `--dry` (or DRY_RUN=1) is the old scripts' own dry run: Smartsheet and our tables are read, the counts of what
//! would change are printed, nothing is written.
//!
//! Rewritten from armouring-dashboard (at 1bc8bba) scripts/tender-sync.ts, lib/tender/sync/daily.ts (the "smartsheet"
//! step), lib/tender/sync/smartsheet.ts, lib/tender/sql.ts, lib/tender/smartsheet-attachments.ts,
//! entries/smartsheet-attachments.ts, lib/tender/party-contacts.ts, lib/tables/utility.ts and lib/tables/person-name.ts
//! (the party contacts refresh after a real refresh: armouring_common::party_contacts), and the parts of
//! lib/tender/mail-ingest.ts, mail-match.ts and item-propose.ts that pair mail-made dockets with Smartsheet's after a refresh.
//! syncSmartsheet's `changed` mode (only the rows modified since the last run) is not ported: this job never asks for it.
//!
//! Cannot match (README, rule 9): a database error's wording. Prisma wrapped it in its own text; `error_text` puts that
//! back for the errors seen so far, any other prints the database's message alone ("[SmartsheetSync] ...",
//! "[PartyContacts] ...", "[TenderDaily] Attachments failed: ..."). A fetch that cannot be made says "fetch failed" as Node's did.
//!
//! NOT rewritten (README, rule 8): after a real refresh the old step also drafted the costing of pending dockets
//! (processPending), ran the automatic costing batch (autoCostBatch), compared AI costings with the costing team's
//! (compareCostings) and ran the GTP docket sync (runGtpSync). Those are not data sync and stay a Node job of their
//! own. A real run here says so in its last line; its result has no `pending`, `costingCompare` or `gtp`.

mod attachments;
mod jsdate;
mod reconcile;
mod smartsheet;

use std::time::Instant;

use anyhow::Result;
use job_base::{js, say, Db};
use serde::{Serialize, Serializer};

use attachments::{sync_attachments, AttachResult};
use smartsheet::{sync_smartsheet, SheetResult, TenderUpsert};

/// An object whose keys keep their order, as JavaScript's do: sheets are printed in the config's order.
fn in_order<S: Serializer>(sheets: &Option<Vec<(String, SheetResult)>>, s: S) -> Result<S::Ok, S::Error> {
    s.collect_map(sheets.iter().flatten().map(|(k, v)| (k, v)))
}

#[derive(Serialize)]
struct Refresh {
    status: &'static str,
    #[serde(flatten)]
    tender: Option<TenderUpsert>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "in_order")]
    enquiry: Option<Vec<(String, SheetResult)>>,
    #[serde(rename = "enquiryError", skip_serializing_if = "Option::is_none")]
    enquiry_error: Option<String>,
}

#[derive(Serialize)]
struct Allocate {
    status: &'static str,
    reason: &'static str,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Attachments {
    Done(AttachResult),
    Failed { error: String },
}

/// DailyResult, with its keys in the order the old job set them.
#[derive(Serialize)]
struct Daily {
    success: bool,
    #[serde(rename = "dryRun", skip_serializing_if = "Option::is_none")]
    dry_run: Option<bool>,
    refresh: Refresh,
    allocate: Allocate,
    #[serde(rename = "durationMs")]
    duration_ms: u64,
    attachments: Attachments,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

/// runTenderDaily(db, { only: "smartsheet", dryRun }) and the lines scripts/tender-sync.ts prints after it.
async fn tender_smartsheet(db: &Db, dry: bool) -> Result<bool> {
    let started = Instant::now();
    let s = sync_smartsheet(db, dry).await;
    let mut refresh = Refresh { status: "failed", tender: s.tender.clone(), enquiry: None, enquiry_error: s.enquiry_error };
    let mut refreshed = false;
    match &s.tender {
        Some(t) => {
            let counts = format!("{} inserted, {} updated, {} skipped, {} failed", t.inserted, t.updated, t.skipped, t.failed);
            refresh.enquiry = s.enquiry;
            if t.failed > 0 && t.inserted + t.updated == 0 {
                // every row failed: the table is stale
                say!(format!("[TenderDaily] Refresh saved nothing ({counts})"));
            } else {
                refreshed = true;
                refresh.status = if t.failed > 0 { "partial" } else { "ok" };
                say!(format!("[TenderDaily] Refresh done: {counts}"));
            }
        }
        None => say!("[TenderDaily] Refresh did not complete (see the [SmartsheetSync] lines above)"),
    }

    // after the rows are in, so new rows find their files
    let attachments = match sync_attachments(db, dry).await {
        Ok(a) => {
            say!(format!("[TenderDaily] Attachments: {} listed, {} new, {} refreshed, {} without a docket", a.listed, a.annexed, a.updated, a.no_docket));
            Attachments::Done(a)
        }
        Err(e) => {
            say!("[TenderDaily] Attachments failed:", smartsheet::error_text(&e));
            Attachments::Failed { error: smartsheet::error_text(&e) }
        }
    };

    let mut result = Daily {
        success: refreshed,
        dry_run: dry.then_some(true),
        refresh,
        allocate: Allocate { status: "skipped", reason: if dry { "dry run" } else { "only smartsheet" } },
        duration_ms: 0,
        attachments,
        error: (!refreshed).then_some("refresh did not complete"),
    };
    result.duration_ms = started.elapsed().as_millis() as u64;
    say!(format!("[TenderDaily] Run finished in {}s (success={})", js::to_fixed(result.duration_ms as f64 / 1000.0, 1), result.success));
    say!(serde_json::to_string_pretty(&result)?);
    if !dry {
        say!("[TenderDaily] Not done by this job: pending dockets, automatic costing, costing compare and the GTP docket sync (README, rule 8)");
    }
    Ok(result.success)
}

/// entries/smartsheet-attachments.ts.
async fn attachments_only(db: &Db, dry: bool) -> Result<bool> {
    #[derive(Serialize)]
    struct Printed {
        success: bool,
        #[serde(flatten)]
        result: AttachResult,
    }
    let result = match sync_attachments(db, dry).await {
        Ok(r) => r,
        // the old entry did not catch this: Node put it on stderr, outside the report, and left with 1
        Err(e) => {
            eprintln!("{e:#}");
            return Ok(false);
        }
    };
    let success = result.sheets > 0;
    say!(serde_json::to_string_pretty(&Printed { success, result })?);
    Ok(success)
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let db = armouring_common::db().await?;
        // the old scripts' own --dry and the runner's DRY_RUN=1 are one and the same here
        let dry = job_base::dry();
        if std::env::args().skip(1).any(|a| a == "attachments") {
            attachments_only(&db, dry).await
        } else {
            tender_smartsheet(&db, dry).await
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The result is printed as `JSON.stringify(result, null, 2)` prints it: keys in the order the old job set them.
    #[test]
    fn the_result_is_printed_as_the_old_one() {
        let sheet = |current| SheetResult { read: 3, inserted: 1, updated: 1, skipped: 1, unmapped_titles: vec!["Extra".into()], max_modified: None, current };
        let daily = Daily {
            success: true,
            dry_run: Some(true),
            refresh: Refresh { status: "ok", tender: Some(TenderUpsert { inserted: 2, updated: 1, skipped: 0, failed: 0, current: Some(4) }), enquiry: Some(vec![("sales_enquiry".into(), sheet(Some(5))), ("item_erp11".into(), sheet(Some(0)))]), enquiry_error: None },
            allocate: Allocate { status: "skipped", reason: "dry run" },
            duration_ms: 12,
            attachments: Attachments::Done(AttachResult { sheets: 1, listed: 2, annexed: 1, updated: 0, no_docket: 1, notes: vec!["a note".into()] }),
            error: None,
        };
        assert_eq!(serde_json::to_string_pretty(&daily).unwrap(), smartsheet::tests::GOLDEN["print"]["daily"].as_str().unwrap());
        let failed = Daily {
            success: false,
            dry_run: None,
            refresh: Refresh { status: "failed", tender: None, enquiry: None, enquiry_error: Some("no token".into()) },
            allocate: Allocate { status: "skipped", reason: "only smartsheet" },
            duration_ms: 0,
            attachments: Attachments::Failed { error: "boom".into() },
            error: Some("refresh did not complete"),
        };
        assert_eq!(serde_json::to_string_pretty(&failed).unwrap(), smartsheet::tests::GOLDEN["print"]["failed"].as_str().unwrap());
    }
}
