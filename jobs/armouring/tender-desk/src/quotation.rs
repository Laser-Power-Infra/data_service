//! lib/tenderexec/services/quotationByDocketSyncService.ts `syncQuotationByDocketFromSmartsheet({ dryRun: false })`:
//! a tender_merged row with a docket and no quotation no. gets the quotation no. Smartsheet has for that docket.

use std::collections::HashMap;

use anyhow::Result;
use job_base::{js, json, say, Value};
use serde::Serialize;

use crate::smartsheet::{self, cell_text, Column};

const DOCKET_NO_COLUMN: &str = "Docket No  (Debosmita Nath)";
const QUOTATION_NO_COLUMN: &str = "Quotation No. (Dipankar)";
const NULL_QUOTATION_VALUES: [&str; 6] = ["", "-", "not quoted", "n.a", "na", "null"];

/// QuotationByDocketSyncStats, its keys in their order.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total: u64,
    pub found: u64,
    pub updated: u64,
    pub not_found: u64,
    pub skipped_existing: u64,
    pub skipped_null_quotation_sheet: u64,
    pub skipped_null_docket_db: u64,
    pub skipped_null_docket_sheet: u64,
    pub duplicate_dockets: u64,
    pub errors: u64,
    pub column_check: ColumnCheck,
}

/// The ids are added after the titles, so they come last; an id not found is left out (undefined).
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ColumnCheck {
    docket_column_found: bool,
    quotation_column_found: bool,
    all_column_titles: Vec<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    docket_column_id: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quotation_column_id: Option<Value>,
}

/// `normalizeTitle`: trimmed, lowercased, each run of white space one space.
fn normalize_title(s: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for c in js::trim(s).to_lowercase().chars() {
        if js::is_space(c) {
            if !space {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out
}

/// `resolveColumnId`: the title as it is, then trimmed, then the first column whose normalized title matches.
fn resolve_column_id(index: &HashMap<String, f64>, columns: &[Column], target: &str) -> Option<f64> {
    index.get(target).or_else(|| index.get(js::trim(target))).copied().or_else(|| {
        let want = normalize_title(target);
        columns.iter().find(|c| c.title.as_deref().is_some_and(|t| normalize_title(t) == want)).map(|c| c.id)
    })
}

pub async fn sync(db: &crate::LazyDb) -> Result<Stats> {
    let mut stats = Stats::default();

    let sheet = match smartsheet::fetch(None).await {
        Ok(s) => s,
        Err(e) => {
            say!("[QuotationByDocketSync] Failed to fetch Smartsheet:", e.to_string());
            stats.errors += 1;
            return Ok(stats);
        }
    };

    stats.column_check.all_column_titles = sheet.columns.iter().map(|c| c.title.clone()).collect();

    let mut index = HashMap::new();
    for col in &sheet.columns {
        let Some(title) = col.title.as_deref().filter(|t| !t.is_empty()) else { continue };
        index.insert(js::trim(title).to_string(), col.id);
        if title != js::trim(title) {
            index.insert(title.to_string(), col.id);
        }
    }

    let docket_col = resolve_column_id(&index, &sheet.columns, DOCKET_NO_COLUMN);
    let quotation_col = resolve_column_id(&index, &sheet.columns, QUOTATION_NO_COLUMN);
    let cc = &mut stats.column_check;
    cc.docket_column_found = docket_col.is_some();
    cc.quotation_column_found = quotation_col.is_some();
    cc.docket_column_id = docket_col.map(smartsheet::num);
    cc.quotation_column_id = quotation_col.map(smartsheet::num);

    for (col, title) in [(docket_col, DOCKET_NO_COLUMN), (quotation_col, QUOTATION_NO_COLUMN)] {
        if col.is_none_or(|id| id == 0.0) {
            say!(format!("[QuotationByDocketSync] Column check failed — \"{title}\" NOT FOUND. Aborting."));
            let titles: Vec<String> = stats.column_check.all_column_titles.iter().map(|t| format!("\"{}\"", t.as_deref().unwrap_or("undefined"))).collect();
            say!(format!("[QuotationByDocketSync] Available columns: {}", titles.join(", ")));
            stats.errors += 1;
            return Ok(stats);
        }
    }

    // docket (trimmed, lowercased) -> quotation; the first row of a docket wins
    let mut lookup: HashMap<String, String> = HashMap::new();
    for row in &sheet.rows {
        let docket = match cell_text(&row.cells, docket_col) {
            Some(d) if js::trim(&d) != "-" => d,
            _ => {
                stats.skipped_null_docket_sheet += 1;
                continue;
            }
        };
        let Some(quotation) = cell_text(&row.cells, quotation_col) else {
            stats.skipped_null_quotation_sheet += 1;
            continue;
        };
        let q = js::trim(&quotation);
        if NULL_QUOTATION_VALUES.contains(&q.to_lowercase().as_str()) {
            stats.skipped_null_quotation_sheet += 1;
            continue;
        }
        let key = js::trim(&docket).to_lowercase();
        if lookup.contains_key(&key) {
            stats.duplicate_dockets += 1;
            continue;
        }
        lookup.insert(key, q.to_string());
    }

    let db = db.get().await?;
    let tenders = db.rows(&format!(r#"select "id", "docketNo", "quotationNo" from {}"#, db.t("tender_merged")), &[]).await?;
    stats.total = tenders.len() as u64;

    for tender in &tenders {
        let docket = tender["docketNo"].as_str().map(js::trim).unwrap_or("");
        if docket.is_empty() || docket == "-" {
            stats.skipped_null_docket_db += 1;
            continue;
        }
        if tender["quotationNo"].as_str().is_some_and(|q| !js::trim(q).is_empty()) {
            stats.skipped_existing += 1;
            continue;
        }
        let Some(quotation) = lookup.get(&docket.to_lowercase()) else {
            stats.not_found += 1;
            continue;
        };
        stats.found += 1;
        match db.update("tender_merged", json!({ "id": tender["id"] }), json!({ "quotationNo": quotation })).await {
            Ok(_) => stats.updated += 1,
            Err(e) => {
                say!(format!("[QuotationByDocketSync] Failed to update quotationNo for docket {}:", tender["docketNo"].as_str().unwrap_or_default()), e.to_string());
                stats.errors += 1;
            }
        }
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_are_found_exact_trimmed_or_normalized() {
        assert_eq!(normalize_title("  Docket No \u{a0} (Debosmita\tNath) "), "docket no (debosmita nath)");
        let columns: Vec<Column> = serde_json::from_value(json!([{"id": 1, "title": "Docket No (Debosmita Nath)"}, {"id": 2, "title": " Quotation No. (Dipankar) "}])).unwrap();
        let index: HashMap<String, f64> = [("Docket No (Debosmita Nath)".to_string(), 1.0), ("Quotation No. (Dipankar)".to_string(), 2.0), (" Quotation No. (Dipankar) ".to_string(), 2.0)].into();
        assert_eq!(resolve_column_id(&index, &columns, DOCKET_NO_COLUMN), Some(1.0)); // double space vs single
        assert_eq!(resolve_column_id(&index, &columns, QUOTATION_NO_COLUMN), Some(2.0));
        assert_eq!(resolve_column_id(&index, &columns, "Nope"), None);
    }
}
