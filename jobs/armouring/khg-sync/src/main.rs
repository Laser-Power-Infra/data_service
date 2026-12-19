//! The Capital Goods Vendor Master and the KHG subject trackers (Google Sheets, read only) -> schema khg, the MD's KHG
//! website database. Nothing is written to a sheet and nothing is sent.
//! Rewritten from armouring-dashboard scripts/khg-sync.ts (lib/khg/parse.ts, lib/khg/sync.ts, lib/khg/trackers.ts),
//! at armouring commit 1bc8bba: the sheets read are the website's copies (CG sheet and trackers, new ids). Every tab
//! of the CG sheet that is not "App – …" nor in NON_VENDOR_TABS is a vendor category, the copies' "Dashboard – …"
//! tabs (Change Log, Journal) included, as the old code does.
//! Cannot match (rule 9): the wording of a Google or database error, which goes to stderr; the exit code matches.
//!
//! Arguments, as the old script: `--trackers-only` skips the vendor master; `--from <dir>` loads a tracker the service
//! account cannot read from <dir>/<sheetId>.json ([{tab, rows}], a read of the sheet made by a person who can open it).
//! Not ported: the old script's reading of .env.local / .env in its folder (the runner gives the job its secrets).

mod capital;
mod json;
mod parse;
mod trackers;

use std::path::Path;

use anyhow::{anyhow, Context, Result};
use job_base::{google::Google, js, say, Value};

use trackers::{TrackerPlan, TRACKER};

/// One tab of a sheet as shown: its name and its rows of cells, header first.
pub struct Grid {
    pub tab: String,
    pub rows: Vec<Vec<String>>,
    /// Per row, where its first cell is not text (a null, a number...): the old code calls trim() on cells and stops there.
    pub odd: Vec<Option<usize>>,
    /// A saved read gave this tab no "rows": the old code skips the tab.
    pub rowless: bool,
}

impl Grid {
    /// A tab whose cells are all text, as a read of the sheet gives them.
    pub fn text(tab: impl Into<String>, rows: Vec<Vec<String>>) -> Grid {
        Grid { tab: tab.into(), odd: vec![None; rows.len()], rows, rowless: false }
    }
}

/// `[{tab, rows}]` as JSON -> grids. A cell that is not text is read as JavaScript's String() would show it. None is a
/// saved read that JavaScript counts as nothing (`if (grids)`: null, false, 0, ""): the tracker is then not planned.
fn grids(v: &Value) -> Result<Option<Vec<Grid>>> {
    let grid = |g: &Value| -> Option<Grid> {
        let tab = g["tab"].as_str()?.to_string();
        if g["rows"].is_null() {
            return Some(Grid { tab, rows: vec![], odd: vec![], rowless: true });
        }
        let rows = g["rows"].as_array()?.iter().map(|r| r.as_array()).collect::<Option<Vec<_>>>()?;
        let odd = rows.iter().map(|r| r.iter().position(|c| !c.is_string())).collect();
        Some(Grid { tab, odd, rows: rows.iter().map(|r| r.iter().map(js::text).collect()).collect(), rowless: false })
    };
    if v.is_null() || v.as_bool() == Some(false) || v.as_f64() == Some(0.0) || v.as_str() == Some("") {
        return Ok(None);
    }
    v.as_array().and_then(|a| a.iter().map(grid).collect()).map(Some).ok_or_else(|| anyhow!("not a list of {{tab, rows}}"))
}

/// The signed-in Google account, or why signing in failed: then every read fails, as each of the old script's did.
type Account = Result<Google, String>;

/// lib/khg/sync.ts readSheet: every tab of the sheet, as shown (FORMATTED_VALUE: dates as "20-Oct-2026 15:51").
async fn read_sheet(account: &Account, id: &str) -> Result<Vec<Grid>> {
    let google = account.as_ref().map_err(|e| anyhow!("{e}"))?;
    let base = format!("https://sheets.googleapis.com/v4/spreadsheets/{id}");
    let meta = google.get(&base, &[("fields", "sheets.properties.title")]).await?;
    let tabs: Vec<String> = meta["sheets"].as_array().map(|a| a.iter().map(|x| js::text(&x["properties"]["title"])).collect()).unwrap_or_default();
    let ranges: Vec<String> = tabs.iter().map(|t| format!("'{}'", t.replace('\'', "''"))).collect();
    let mut query = vec![("valueRenderOption", "FORMATTED_VALUE")];
    query.extend(ranges.iter().map(|r| ("ranges", r.as_str())));
    let body = google.get(&format!("{base}/values:batchGet"), &query).await?;
    let rows = |v: &Value| v["values"].as_array().map(|rows| rows.iter().map(|r| r.as_array().map(|c| c.iter().map(js::text).collect()).unwrap_or_default()).collect()).unwrap_or_default();
    Ok(body["valueRanges"].as_array().map(|a| a.iter().zip(&tabs).map(|(v, tab)| Grid::text(tab.clone(), rows(v))).collect()).unwrap_or_default())
}

/// The old script from its first line to its last. `args` are the command line's, without the program.
async fn sync(args: &[String], account: &Account) -> Result<()> {
    let from = args.iter().position(|a| a == "--from").and_then(|i| args.get(i + 1)).filter(|d| !d.is_empty());
    // Prisma connects at the first query: a run that writes nothing (no tracker readable) never needs the database.
    let db = tokio::sync::OnceCell::new();

    if !args.iter().any(|a| a == "--trackers-only") {
        let read = read_sheet(account, parse::CG_SHEET_ID).await?;
        let (counts, skipped) = capital::sync_capital_goods(db.get_or_try_init(armouring_common::db).await?, &read).await?;
        say!("Capital Goods Vendor Master: loaded", counts.value(), "skipped", skipped.value());
    }

    let mut plan: Option<TrackerPlan> = None;
    let (mut live, mut snap, mut none) = (Vec::new(), Vec::new(), Vec::new());
    for (name, id) in TRACKER {
        let read = match read_sheet(account, id).await {
            Ok(read) => {
                live.push(name);
                Some(read)
            }
            Err(_) => match from.map(|dir| Path::new(dir).join(format!("{id}.json"))).filter(|f| f.exists()) {
                Some(f) => {
                    snap.push(name);
                    let text = std::fs::read_to_string(&f).with_context(|| f.display().to_string())?;
                    grids(&serde_json::from_str(&text).with_context(|| f.display().to_string())?)?
                }
                None => {
                    none.push(name);
                    None
                }
            },
        };
        if let Some(read) = read {
            trackers::plan_tracker(id, &read, plan.get_or_insert_with(TrackerPlan::default))?;
        }
    }
    let Some(plan) = plan else {
        say!("Trackers: none readable", none);
        return Ok(());
    };
    let part = |label: &str, names: &[&str]| (!names.is_empty()).then(|| format!("{label}: {}", names.join(", ")));
    let source_text = [
        Some("Trackers".to_string()),
        part("read by the service account", &live),
        part("from a read by Puja's Google account (service account not shared yet)", &snap),
        part("not loaded (no access)", &none),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" · ");
    let (counts, skipped) = trackers::sync_trackers(db.get_or_try_init(armouring_common::db).await?, &plan, &source_text).await?;
    say!(source_text);
    say!("loaded", counts.value(), "skipped", skipped.value());
    Ok(())
}

/// The old script catches nothing: on a failure Node prints the error on stderr (it is not a line of the dry-run
/// report) and exits 1. So the error is printed the same way here, and not through `say!`.
async fn job(args: Vec<String>, account: Account) -> Result<bool> {
    Ok(sync(&args, &account).await.map_err(|e| eprintln!("{e:#}")).is_ok())
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let account = armouring_common::sheets().await.map_err(|e| format!("{e:#}"));
        job(std::env::args().skip(1).collect(), account).await
    })
    .await
}

#[cfg(test)]
mod tests;
