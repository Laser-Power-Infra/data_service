//! lib/tenderexec/services/smartsheetDocketSync.ts `syncDocketFromSmartsheet()`: a tender_merged row with no docket
//! gets the docket of the first Smartsheet row whose email subject (else enquiry / tender no.) holds its reference no.

use std::collections::HashMap;

use anyhow::Result;
use indexmap::IndexMap;
use job_base::{js, json, say};
use serde::Serialize;

use crate::smartsheet::{self, cell_text};

const EMAIL_SUBJECT_COLUMN: &str = "Email Subject Line  (Debosmita Nath)";
const ENQUIRY_TENDER_NO_COLUMN: &str = "Enquiry / Tender No. (Marketing Team)";
const DOCKET_NO_COLUMN: &str = "Docket No  (Debosmita Nath)";
const PARTY_NAME_COLUMN: &str = "Party Name (Debosmita Nath)";

/// DocketSyncStats, its keys in their order.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_blank: u64,
    pub found_in_email_subject: u64,
    pub found_in_enquiry_tender: u64,
    pub not_found: u64,
    pub errors: u64,
    pub updates: Vec<Update>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub reference_no: String,
    pub docket_no: String,
    pub erp_party_name: Option<String>,
    pub source: &'static str,
}

/// Lowercased cell text -> (docket, party), in the sheet's order; a text seen again keeps its place and takes the later row's.
type Lookup = IndexMap<String, (String, Option<String>)>;

/// The first entry, in the map's order, whose key holds `needle`.
fn first_holding<'a>(map: &'a Lookup, needle: &str) -> Option<&'a (String, Option<String>)> {
    map.iter().find(|(k, _)| k.contains(needle)).map(|(_, v)| v)
}

pub async fn sync(db: &crate::LazyDb) -> Result<Stats> {
    let mut stats = Stats::default();

    let sheet = match smartsheet::fetch(None).await {
        Ok(s) => s,
        Err(e) => {
            say!("[SmartsheetDocketSync] Failed to fetch Smartsheet data:", e.to_string());
            stats.errors += 1;
            return Ok(stats);
        }
    };

    let index: HashMap<&str, f64> = sheet.columns.iter().filter_map(|c| c.title.as_deref().filter(|t| !t.is_empty()).map(|t| (t, c.id))).collect();
    let email_col = index.get(EMAIL_SUBJECT_COLUMN).copied();
    let enquiry_col = index.get(ENQUIRY_TENDER_NO_COLUMN).copied();
    let docket_col = index.get(DOCKET_NO_COLUMN).copied();
    let party_col = index.get(PARTY_NAME_COLUMN).or_else(|| index.get("Party Name  (Debosmita Nath)")).copied();

    if docket_col.is_none_or(|id| id == 0.0) {
        say!("[SmartsheetDocketSync] Docket No column not found in Smartsheet. Aborting.");
        stats.errors += 1;
        return Ok(stats);
    }

    let db = db.get().await?;
    let blank = db.rows(&format!(r#"select "id", "referenceNo", "erpPartyName" from {} where ("docketNo" is null or "docketNo" = $1)"#, db.t("tender_merged")), &[json!("")]).await?;
    stats.total_blank = blank.len() as u64;
    if blank.is_empty() {
        return Ok(stats);
    }

    let (mut by_email, mut by_enquiry) = (Lookup::new(), Lookup::new());
    for row in &sheet.rows {
        let Some(docket) = cell_text(&row.cells, docket_col) else { continue };
        let party = cell_text(&row.cells, party_col);
        if let Some(v) = cell_text(&row.cells, email_col) {
            by_email.insert(v.to_lowercase(), (docket.clone(), party.clone()));
        }
        if let Some(v) = cell_text(&row.cells, enquiry_col) {
            by_enquiry.insert(v.to_lowercase(), (docket.clone(), party.clone()));
        }
    }

    for record in &blank {
        let reference = record["referenceNo"].as_str().unwrap_or_default();
        let lower = reference.to_lowercase();
        let needle = js::trim(&lower);
        if needle.is_empty() {
            stats.not_found += 1;
            continue;
        }
        let found = first_holding(&by_email, needle).map(|v| (v, "emailSubject")).or_else(|| first_holding(&by_enquiry, needle).map(|v| (v, "enquiryTender")));
        let Some(((docket, party), source)) = found else {
            stats.not_found += 1;
            continue;
        };

        // the party comes along from the same row, but never over one already there
        let mut data = json!({ "docketNo": docket });
        let party = party.as_deref().map(js::trim).unwrap_or("");
        let existing = record["erpPartyName"].as_str();
        if !party.is_empty() && existing.is_none_or(|e| js::trim(e).is_empty()) {
            data["erpPartyName"] = json!(party);
        }
        match db.update("tender_merged", json!({ "id": record["id"] }), data.clone()).await {
            Ok(_) => {
                stats.updates.push(Update { reference_no: reference.to_string(), docket_no: docket.clone(), erp_party_name: data["erpPartyName"].as_str().map(str::to_owned), source });
                if source == "emailSubject" {
                    stats.found_in_email_subject += 1;
                } else {
                    stats.found_in_enquiry_tender += 1;
                }
            }
            Err(e) => {
                say!(format!("[SmartsheetDocketSync] Failed to update docketNo for {reference}:"), e.to_string());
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
    fn the_first_key_holding_the_reference_wins_and_a_repeated_key_keeps_its_place() {
        let mut m = Lookup::new();
        m.insert("re: tender abc/1 and more".into(), ("D1".into(), None));
        m.insert("abc/1".into(), ("D2".into(), None));
        m.insert("re: tender abc/1 and more".into(), ("D3".into(), Some("P".into())));
        assert_eq!(m.len(), 2);
        assert_eq!(first_holding(&m, "abc/1").unwrap().0, "D3");
        assert!(first_holding(&m, "xyz").is_none());
    }
}
