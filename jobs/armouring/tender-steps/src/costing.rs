//! The costing sheet refresh: each docket's costing attachment link, read from two Google Sheets, into
//! "SmartsheetTender"."attachmentUrl". Rows are only updated. Rewritten from lib/tender/sync/costing.ts.
//! (lib/tender/costing/team-sheet.ts, the xlsx reader, is not on this path: nothing here opens a file or calls an AI.)

use std::{collections::HashMap, sync::LazyLock};

use anyhow::{bail, Result};
use job_base::{js, json, say, Db, Value};
use regex::Regex;

use crate::{
    gsheets::Sheets,
    jsv::{array_of, slice16, Obj, J},
    obj,
};

const COSTING_SHEET: (&str, &str) = ("1m1ECaxiGYmQrvSPYOBov5YYFq8G-mVNMdPWvGcSfoHs", "TENDER COSTING ATTACHMENT");
const UPLOAD_SHEET: (&str, &str) = ("1FK1t7FeAjQ3v4saIxJUS-5KbE6YlQv-8WFQCBRuaxDQ", "Cost");
const COSTING_JOB: &str = "costing:attachments";

// JavaScript's \d and /i know ASCII only: [0-9] and (?i-u).
static PREFIXED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u:ENQ|ENG|ENC|FNO)[-_]([0-9]+)").unwrap());
static DIGIT_RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([0-9]{4,6})").unwrap());

/// "ENQ-12345" -> "12345"; digits alone as they are; else the first 4-6 digit run.
pub fn extract_numeric_docket(docket: Option<&str>) -> Option<String> {
    let s = docket?;
    let t = js::trim(s);
    if t.is_empty() || t == "-" {
        return None;
    }
    if let Some(m) = PREFIXED.captures(s) {
        return Some(m[1].to_string());
    }
    if t.bytes().all(|b| b.is_ascii_digit()) {
        return Some(t.to_string());
    }
    DIGIT_RUN.captures(s).map(|m| m[1].to_string())
}

/// `row && i < row.length ? String(row[i] ?? "") : ""`.
fn cell(row: &[Value], i: usize) -> String {
    row.get(i).map(js::text).unwrap_or_default()
}

/// Numeric docket -> link. Main tab: columns found by header ("docketno", "attachmenturl", spaces and case ignored),
/// a repeated docket keeps its last row. Upload tab ("Cost"): docket in column C, link in column D, used only for a
/// docket the main tab does not have, its first row kept.
pub fn costing_links(main: &[Vec<Value>], upload: &[Vec<Value>]) -> Result<HashMap<String, String>> {
    let mut links = HashMap::new();
    if main.len() < 2 {
        return Ok(links); // nothing is matched without the main tab, the upload tab included
    }
    // `String(h)`: an empty header cell the API sends as null reads "null"
    let headers: Vec<String> = main[0].iter().map(|h| if h.is_null() { "null".to_string() } else { js::trim(&js::text(h)).to_lowercase().chars().filter(|c| !js::is_space(*c)).collect() }).collect();
    let (Some(docket_idx), Some(url_idx)) = (headers.iter().position(|h| h == "docketno"), headers.iter().position(|h| h == "attachmenturl")) else {
        bail!("\"{}\" has no \"docketno\" / \"attachmenturl\" column", COSTING_SHEET.1);
    };
    for row in &main[1..] {
        let url = js::trim(&cell(row, url_idx)).to_string();
        if cell(row, docket_idx).is_empty() || url.is_empty() || url == "-" {
            continue;
        }
        if let Some(docket) = extract_numeric_docket(Some(&cell(row, docket_idx))) {
            links.insert(docket, url);
        }
    }
    for row in upload.iter().skip(1) {
        if row.len() < 4 {
            continue;
        }
        let (docket_cell, url) = (js::trim(&cell(row, 2)).to_string(), js::trim(&cell(row, 3)).to_string());
        if docket_cell.is_empty() || url.is_empty() || url == "-" {
            continue;
        }
        if let Some(docket) = extract_numeric_docket(Some(&docket_cell)) {
            links.entry(docket).or_insert(url);
        }
    }
    Ok(links)
}

/// One stored tender row against the links: (it has an attachment afterwards, the link to write if it changes).
pub fn decide(links: &HashMap<String, String>, docket_number: Option<&str>, attachment_url: Option<&str>) -> (bool, Option<String>) {
    let url = extract_numeric_docket(docket_number).and_then(|d| links.get(&d));
    let has = url.is_some() || attachment_url.is_some_and(|a| !a.is_empty());
    (has, url.filter(|u| Some(u.as_str()) != attachment_url).cloned())
}

/// costing.ts runCostingRefresh. A docket found in the sheets gets its link, replacing what was there; a docket not
/// found keeps what it has. `matched` = dockets with an attachment afterwards. The main tab not read = failed, nothing
/// written; the upload tab not read = the main tab alone.
pub async fn run(db: &Db, dry_run: bool) -> Result<Obj> {
    let started = js::now_iso();
    let (mut total, mut matched, mut written, mut upload_sheet) = (0usize, 0usize, 0usize, "ok");
    let done: Result<()> = async {
        let mut sheets = Sheets::from_env()?;
        let main = sheets.fetch_tab(COSTING_SHEET.0, COSTING_SHEET.1, false).await?;
        let upload = match sheets.fetch_tab(UPLOAD_SHEET.0, UPLOAD_SHEET.1, false).await {
            Ok(grid) => grid,
            Err(e) => {
                upload_sheet = "failed";
                say!(format!("[CostingRefresh] \"{}\" not read: {e:#}", UPLOAD_SHEET.1));
                Vec::new()
            }
        };
        let links = costing_links(&main, &upload)?;
        let rows = db.rows(r#"SELECT id, "docketNumber", "attachmentUrl" FROM "SmartsheetTender" WHERE "docketNumber" IS NOT NULL"#, &[]).await?;
        let mut changes: Vec<String> = Vec::new();
        for r in &rows {
            let (has, url) = decide(&links, r["docketNumber"].as_str(), r["attachmentUrl"].as_str());
            if has {
                matched += 1;
            }
            if let Some(url) = url {
                changes.push(J::Obj(obj! { "id" => js::text(&r["id"]), "url" => url }).stringify());
            }
        }
        total = rows.len();
        written = changes.len();
        if !dry_run {
            for chunk in changes.chunks(2000) {
                db.exec(
                    r#"UPDATE "SmartsheetTender" t SET "attachmentUrl" = x.url, "lastSyncedAt" = now(), "updatedAt" = now()
                         FROM jsonb_to_recordset($1::jsonb) AS x(id text, url text) WHERE t.id = x.id"#,
                    &[json!(array_of(chunk))],
                )
                .await?;
            }
            let note = (upload_sheet == "failed").then(|| format!("\"{}\" not read; main tab only", UPLOAD_SHEET.1));
            db.exec(
                "INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written,message) VALUES ($1,$2,now(),true,$3,$4,$5)",
                &[json!(COSTING_JOB), json!(started), json!(links.len()), json!(changes.len()), json!(note)],
            )
            .await?;
        }
        say!(format!("[CostingRefresh] {} links read, {matched}/{total} dockets with an attachment, {} {}", links.len(), changes.len(), if dry_run { "would change" } else { "changed" }));
        Ok(())
    }
    .await;
    let mut result = obj! { "success" => done.is_ok() };
    if dry_run {
        result.set("dryRun", true);
    }
    result.set("total", total);
    result.set("matched", matched);
    result.set("written", written);
    result.set("uploadSheet", upload_sheet);
    if let Err(e) = done {
        let error = crate::jsv::errmsg(&e);
        say!(format!("[CostingRefresh] FAILED: {error}"));
        if !dry_run {
            // the failure is logged when it can be; the old code swallowed a failure of this insert too
            let _ = db.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", &[json!(COSTING_JOB), json!(started), json!(slice16(&error, 500))]).await;
        }
        result.set("error", error);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::golden::{at, field, list, opt_str, text, value};

    // Expected values are the old functions' own (lib/tender/sync/costing.ts, run in Node by golden/make.mjs).
    #[test]
    fn dockets_are_read_as_the_old_code_read_them() {
        for c in list("docket") {
            assert_eq!(extract_numeric_docket(opt_str(field(c, "s"))).as_deref(), opt_str(field(c, "want")), "{c:?}");
        }
    }

    fn grid(path: &str) -> Vec<Vec<Value>> {
        serde_json::from_value(value(at(path))).unwrap()
    }

    fn sorted(links: HashMap<String, String>) -> String {
        let mut pairs: Vec<(String, String)> = links.into_iter().collect();
        pairs.sort();
        json!(pairs).to_string()
    }

    #[test]
    fn links_come_from_the_main_tab_first() {
        let (main, upload) = (grid("costingLinks.main"), grid("costingLinks.upload"));
        assert_eq!(sorted(costing_links(&main, &upload).unwrap()), text("costingLinks.want"));
        assert_eq!(sorted(costing_links(&main, &[]).unwrap()), text("costingLinks.wantMainOnly"));
        assert_eq!(sorted(costing_links(&main[..1], &upload).unwrap()), text("costingLinks.wantNoRows"));
        let no_header: Vec<Vec<Value>> = serde_json::from_str(r#"[["a","b"],["1","2"]]"#).unwrap();
        assert_eq!(costing_links(&no_header, &[]).unwrap_err().to_string(), text("costingLinks.noHeaderError"));
        let null_header: Vec<Vec<Value>> = serde_json::from_str(r#"[[null,"docketno"],["1","2"]]"#).unwrap();
        assert_eq!(costing_links(&null_header, &[]).unwrap_err().to_string(), text("costingLinks.nullHeaderError"));
    }

    #[test]
    fn a_row_changes_only_when_its_link_differs() {
        let links: HashMap<String, String> = [("100".to_string(), "http://b".to_string())].into();
        assert_eq!(decide(&links, Some("ENQ-100"), None), (true, Some("http://b".into())));
        assert_eq!(decide(&links, Some("ENQ-100"), Some("http://b")), (true, None));
        assert_eq!(decide(&links, Some("ENQ-100"), Some("Z:\\old.xlsx")), (true, Some("http://b".into())));
        assert_eq!(decide(&links, Some("ENQ-999"), Some("kept")), (true, None));
        assert_eq!(decide(&links, Some("ENQ-999"), Some("")), (false, None));
        assert_eq!(decide(&links, Some("ENQ-999"), None), (false, None));
    }
}
