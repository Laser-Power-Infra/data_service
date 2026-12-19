//! The order chain: sales tables, item master, spooling lots, bobbin status and log, invoices, MC-stage BOMs, FIFO
//! stage costs and the PV sheet, one after another; a failed step does not stop the ones after it.
//! Rewritten from armouring-dashboard app/api/jobs/order-chain/route.ts as entries/order-chain.ts runs it outside the
//! web app (lib/connectors.ts `switchedOff`, lib/sales/sync.ts, sale-bills.ts, pv-sheet.ts, lib/factory/items.ts,
//! spool-lots.ts, bobbin-status.ts, bobbin-log.ts, entry.ts, mc-bom-sync.ts, bom-check.ts, cost-sync.ts, fifo.ts,
//! lib/dhulagori/source.ts, lib/sheets/client.ts).
//! Not here, as in the old entry: the order-mail relink (lib/mail/sync.ts). It needs the app's AI assistant and stays
//! with the app's own order-mail job.
//! Checked against armouring commit 1bc8bba: the route gained the Connectors page's On / Off switch (ported below, with
//! entries/order-chain.ts); none of the lib files changed since the rewrite.

mod factory;
mod fetch;
mod sales;
mod util;

use std::collections::HashSet;

use anyhow::Result;
use job_base::{google::Google, say, Db, Value};
use fetch::read_table as read;
use util::{v, Out, J};

/// The writes of `work` happen together or not at all.
async fn tx<T>(db: &Db, work: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    db.begin().await?;
    match work.await {
        Ok(done) => {
            db.commit().await?;
            Ok(done)
        }
        Err(e) => {
            db.rollback().await?;
            Err(e)
        }
    }
}

/// The contracts this app holds: the invoice lines and MC BOMs of any other contract are left out.
async fn known_contracts(db: &Db) -> Result<HashSet<String>> {
    let rows = db.rows(&format!("select distinct contract_no from {}", db.t("sales_contract_lines")), &[]).await?;
    Ok(rows.iter().filter_map(|r| r["contract_no"].as_str().map(str::to_owned)).collect())
}

/// Where the sheets come from: Google, signed in at the first read (lib/sheets/client.ts).
enum Sheets {
    Google(tokio::sync::OnceCell<Google>),
    /// For the parity test: range -> its rows.
    #[cfg(test)]
    Fixture(Value),
}

impl Sheets {
    async fn batch_get(&self, spreadsheet_id: &str, ranges: &[&str]) -> Result<Vec<Vec<Vec<Value>>>> {
        match self {
            Sheets::Google(account) => account.get_or_try_init(armouring_common::sheets).await?.batch_get(spreadsheet_id, ranges).await,
            #[cfg(test)]
            Sheets::Fixture(grids) => Ok(ranges.iter().map(|r| serde_json::from_value(grids[*r].clone()).unwrap_or_default()).collect()),
        }
    }
}

/// One step: its counts with ok, or its error.
fn step(done: Result<Out>) -> (bool, J) {
    match done {
        Ok(counts) => (true, J::O([("ok", v(true))].into_iter().chain(counts).collect())),
        Err(e) => (false, J::O(vec![("ok", v(false)), ("error", v(e.to_string()))])),
    }
}

/// The route's reply when the job is switched off on the Connectors page (lib/connectors.ts `switchedOff`).
const SWITCHED_OFF: &str = "{\n  \"ok\": true,\n  \"success\": true,\n  \"skipped\": \"Sales chain is switched off on the Connectors page\"\n}";

/// `offConnectors().includes(key)`: settings.connectors_off holds the keys switched off.
fn is_off(connectors_off: &Value, key: &str) -> bool {
    // shortcut: string items only (String() of a nested array could also match); setConnector writes strings only.
    connectors_off.as_array().is_some_and(|keys| keys.iter().any(|k| k.as_str() == Some(key)))
}

async fn chain(sheets: Sheets) -> Result<bool> {
    let db = armouring_common::db().await?;
    let off = db.one(&format!("select value from {} where key = $1", db.t("settings")), &[Value::from("connectors_off")]).await?;
    if is_off(&off.map_or(Value::Null, |r| r["value"].clone()), "order-chain") {
        say!(SWITCHED_OFF);
        return Ok(true);
    }
    let (sales_ok, sales) = sales::sync_sales(&db).await?;

    let mut items = Vec::new();
    let mut items_ok = true;
    for plant in armouring_common::PLANTS {
        let rest = match factory::sync_items(&db.in_schema(armouring_common::plant_schema(plant))).await {
            Ok(rows) => vec![("ok", v(true)), ("rows", v(rows))],
            Err(e) => {
                items_ok = false;
                vec![("ok", v(false)), ("error", v(e.to_string()))]
            }
        };
        items.push(J::O([("plant", v(plant))].into_iter().chain(rest).collect()));
    }

    let spool_lots = step(async { factory::sync_spool_lots(&db, &sheets.batch_get(factory::SPOOLING_LOG_ID, &[factory::PLANNING_RANGE]).await?.into_iter().next().unwrap_or_default()).await }.await);
    let bobbin_status = step(async { factory::sync_bobbin_status(&db, &sheets.batch_get(factory::SPOOLING_LOG_ID, &factory::STATUS_RANGES).await?).await }.await);
    let bobbin_log = step(
        async {
            let mut out = factory::sync_bobbin_log(&db, &sheets.batch_get(factory::SPOOLING_LOG_ID, &[factory::BOBBIN_LOG_RANGE]).await?.into_iter().next().unwrap_or_default()).await?;
            out.push(("coilBobbinsLinked", v(factory::relink_bobbins(&db).await?)));
            Ok(out)
        }
        .await,
    );
    let sale_bills = step(async { sales::sync_sale_bills(&db, sheets.batch_get(sales::SALE_BILL_ID, &sales::SALE_BILL_RANGES).await?).await }.await);
    let mc_boms = step(factory::sync_mc_boms(&db).await);
    let costs = step(
        async {
            let mut out = factory::sync_rm_ledger(&db).await?;
            out.push(("stages", J::O(factory::sync_stage_costs(&db).await?)));
            Ok(out)
        }
        .await,
    );
    let pv = step(async { sales::sync_pv_sheet(&db, &sheets.batch_get(sales::PV_SHEET_ID, &sales::PV_SHEET_RANGES).await?).await }.await);

    let steps = [("spoolLots", spool_lots), ("bobbinStatus", bobbin_status), ("bobbinLog", bobbin_log), ("saleBills", sale_bills), ("mcBoms", mc_boms), ("costs", costs), ("pv", pv)];
    let ok = sales_ok && items_ok && steps.iter().all(|(_, (ok, _))| *ok);
    let mut result = sales;
    result.push(("mailLinks", v("left out here, see entries/order-chain.ts")));
    result.push(("items", J::A(items)));
    result.extend(steps.into_iter().map(|(name, (_, counts))| (name, counts)));
    say!(J::O(result).pretty(0));
    Ok(ok)
}

#[tokio::main]
async fn main() {
    job_base::run(chain(Sheets::Google(tokio::sync::OnceCell::new()))).await
}

#[cfg(test)]
mod tests;
