//! Three of armouring's tender-desk sync routes, one per step: `armouring-tender-desk <step>`
//!   dockets             POST /api/tender-desk/sync-dockets
//!   quotation           POST /api/tender-desk/sync-quotation (as ofelia calls it: no ?dryRun=1)
//!   costing-smartsheet  POST /api/tender-desk/sync-costing-smartsheet
//! Was `node entries/tender-desk.ts <step>`. Each step runs its service wrapped as its route wraps it (withLog: one
//! activity_logs row after the service, written even when nothing changed), prints what the route answers as JSON and
//! exits 0; when the service fails it prints {"error": message} and exits 1, where the route answered 500.
//!
//! Rewritten from armouring-dashboard at 1bc8bba: app/api/tender-desk/sync-dockets/route.ts,
//! app/api/tender-desk/sync-quotation/route.ts, app/api/tender-desk/sync-costing-smartsheet/route.ts,
//! lib/tenderexec/activity-logger.ts (withLog), lib/tenderexec/smartsheet.ts,
//! lib/tenderexec/services/smartsheetDocketSync.ts, quotationByDocketSyncService.ts and smartsheetCostingSync.ts.
//! Nothing is left out under rule 8: these send no mail, call no AI and publish to no queue. The fourth tender-desk
//! sync, sync-cont-dump, is not here: it reads Google with OAuth user files (credentials.json, token.json).
//!
//! Cannot match (README rule 9):
//! - error texts from Postgres (a failed read, update or insert) and from reading Smartsheet's JSON differ from
//!   Prisma's and V8's; a Smartsheet request that cannot be made reads "fetch failed" as Node's did, the cause goes to stderr;
//! - a Smartsheet reply with no "columns" or "rows" reads as empty, where Node threw a TypeError in places;
//! - stdout shows the "[ActivityLog] Activity created" object as JSON where Node used util.inspect: the report holds
//!   the same values.

mod costing;
mod dockets;
mod quotation;
mod smartsheet;

use anyhow::{bail, Result};
use job_base::{json, say, Db};
use serde::Serialize;
use tokio::sync::OnceCell;

/// The database, connected at its first use as Prisma connects: a step that fails on Smartsheet first says so first.
#[derive(Default)]
pub struct LazyDb(OnceCell<Db>);

impl LazyDb {
    pub async fn get(&self) -> Result<&Db> {
        self.0.get_or_try_init(armouring_common::db).await
    }
}

/// What a route answers: `{ success: true, sheetId?, stats }`.
#[derive(Serialize)]
struct Answer<S> {
    success: bool,
    #[serde(rename = "sheetId", skip_serializing_if = "Option::is_none")]
    sheet_id: Option<String>,
    stats: S,
}

/// withLog's second half: createActivityLogRecord with no session, then its line; a failure there is printed, not thrown.
async fn log_activity(db: &LazyDb, action: &str, table_name: &str, record_id: Option<String>, details: String) {
    let data = json!({
        "userId": null, "userName": "Unknown", "userEmail": "unknown@unknown", "action": action, "tableName": table_name,
        "recordId": record_id, "referenceNo": null, "details": details,
    });
    let created = match db.get().await {
        Ok(db) => db.create("activity_logs", data).await,
        Err(e) => Err(e),
    };
    match created {
        Ok(a) => say!(
            "[ActivityLog] Activity created",
            json!({ "userName": a["userName"], "userEmail": a["userEmail"], "action": a["action"], "tableName": a["tableName"], "recordId": a["recordId"], "referenceNo": a["referenceNo"] })
        ),
        Err(e) => say!("[ActivityLog] Failed to log activity:", format!("{e:#}")),
    }
}

/// One route's body after its job-secret check: the answer as JSON text.
async fn route(step: &str) -> Result<String> {
    let db = LazyDb::default();
    let text = match step {
        "dockets" => {
            let stats = dockets::sync(&db).await?;
            let refs: Vec<&str> = stats.updates.iter().map(|u| u.reference_no.as_str()).collect();
            let details = format!(
                "Synced docketNo from Smartsheet: {} updated ({} not found, {} errors, {} blank total)",
                stats.found_in_email_subject + stats.found_in_enquiry_tender,
                stats.not_found,
                stats.errors,
                stats.total_blank
            );
            log_activity(&db, "UPDATE", "TenderMerged", Some(refs.join(",")).filter(|r| !r.is_empty()), details).await;
            serde_json::to_string(&Answer { success: true, sheet_id: None, stats })?
        }
        "quotation" => {
            let stats = quotation::sync(&db).await?;
            let details = format!(
                "Synced quotationNo from Smartsheet: {} updated ({} not found, {} already set, {} errors, {} scanned)",
                stats.updated, stats.not_found, stats.skipped_existing, stats.errors, stats.total
            );
            log_activity(&db, "UPDATE", "TenderMerged", None, details).await;
            serde_json::to_string(&Answer { success: true, sheet_id: None, stats })?
        }
        "costing-smartsheet" => {
            let sheet_id = costing::sheet_id();
            let stats = costing::sync(&db).await?;
            let details = format!(
                "Costing Smartsheet {sheet_id}: created={} matched={}/{} skippedNoName={} scheduleMissing={} qtyMissing={}",
                stats.created, stats.matched, stats.total_candidates, stats.skipped_no_name, stats.schedule_missing, stats.qty_missing
            );
            log_activity(&db, "CREATE", "CostingSheetDetails", None, details).await;
            serde_json::to_string(&Answer { success: true, sheet_id: Some(sheet_id), stats })?
        }
        _ => unreachable!("main checks the step"),
    };
    Ok(text)
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let step = std::env::args().nth(1).unwrap_or_default();
        if !["dockets", "quotation", "costing-smartsheet"].contains(&step.as_str()) {
            bail!("usage: armouring-tender-desk dockets|quotation|costing-smartsheet");
        }
        Ok(match route(&step).await {
            Ok(answer) => {
                say!(answer);
                true
            }
            Err(e) => {
                say!(serde_json::to_string(&json!({ "error": format!("{e:#}") }))?);
                false
            }
        })
    })
    .await
}
