//! Business Flow sync: reads the office's ERP dumps, enquiry list and mails, RM rates and costing
//! sheets, and stores each in the app's flow_* tables (upsert by key, every change logged, vanished rows kept with gone_at).
//! Rewritten from armouring-dashboard scripts/flow-sync.ts with lib/flow/store.ts, lib/flow/types.ts and
//! lib/flow/sources/* (the files lib/plants.ts and lib/access/usage.ts it imports are not on this job's path).
//! Left out: the tenderDashboard source. The Tender Executive Dashboard was retired in Dec 2026 (armouring's Tender desk
//! replaces it); the rows it gave stay in flow_tenders. No Smartsheet, mail sending or AI call runs in the old script.
//! Checked against armouring commit 1bc8bba: only lib/mail/gmail.ts changed (To, Cc and an `every` option on readMail),
//! none of which this job reads or uses.
//! Cannot match (rule 9): the seconds each source took, in its OK line; the rest of that line matches.

use std::time::Instant;

use anyhow::Result;
use job_base::{js, say, Db};

pub mod feeds;
pub mod mail;
pub mod parse;
pub mod sources;
pub mod store;
#[cfg(test)]
mod tests;

use feeds::Feeds;
use store::{Read, SOURCES};

/// The text the old script prints for source names it does not know, None when all are known.
pub fn unknown_sources(args: &[String]) -> Option<String> {
    let unknown: Vec<&str> = args.iter().map(String::as_str).filter(|w| !SOURCES.iter().any(|s| s.0 == *w)).collect();
    let known: Vec<&str> = SOURCES.iter().map(|s| s.0).collect();
    (!unknown.is_empty()).then(|| format!("Unknown source(s): {}. Known: {}", unknown.join(", "), known.join(", ")))
}

/// Runs the sources named in `args` (all of them when none) one after another; false when any had a problem.
pub async fn flow_sync<F: Feeds>(db: &Db, feeds: &F, args: &[String]) -> Result<bool> {
    if let Some(message) = unknown_sources(args) {
        say!(message);
        return Ok(false);
    }
    let wanted: Vec<&str> = if args.is_empty() { SOURCES.iter().map(|s| s.0).collect() } else { args.iter().map(String::as_str).collect() };
    let mut all_ok = true;
    for source in wanted {
        let t0 = Instant::now();
        let mut note = None;
        let stored = async {
            let got = sources::read(db, feeds, source).await?;
            note = got.note;
            store::store_source(db, source, Read::Rows(got.rows), got.partial).await
        }
        .await;
        let res = match stored {
            Ok(r) => r,
            Err(e) => store::store_source(db, source, Read::Problem(e.to_string()), false).await?,
        };
        let secs = js::to_fixed(t0.elapsed().as_millis() as f64 / 1000.0, 1);
        let label = SOURCES.iter().find(|s| s.0 == source).map_or(source, |s| s.1);
        all_ok &= res.ok;
        let line = match &res.problem {
            None => {
                let skipped = if res.skipped > 0 { format!("  {} skipped (no key)", res.skipped) } else { String::new() };
                let note = note.filter(|n| !n.is_empty()).map(|n| format!(" \u{2013} {n}")).unwrap_or_default();
                format!("OK   {source:<16} {:>6} rows  +{} added  ~{} changed  -{} gone{skipped}  {secs}s  {label}{note}", res.rows, res.added, res.changed, res.gone)
            }
            Some(p) => format!("FAIL {source:<16} kept last copy: {p}  ({label})"),
        };
        say!(line);
    }
    Ok(all_ok)
}
