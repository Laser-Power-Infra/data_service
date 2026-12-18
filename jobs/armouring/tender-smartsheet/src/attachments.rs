//! Every attachment already in Smartsheet, annexed to its docket in the app: one row per attachment in `attachment`
//! (source 'smartsheet'), matched by the row's Smartsheet id. Files stay in Smartsheet. Safe to repeat.
//! Rewritten from lib/tender/smartsheet-attachments.ts (syncSmartsheetAttachments, listSheet).

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use job_base::{js, json, Db, Value};
use serde::Serialize;
use serde_json::Map;

use crate::smartsheet::{either, smartsheets, ss_get, string, token, upsert};

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AttachResult {
    pub sheets: u64,
    pub listed: usize,
    pub annexed: u64,
    pub updated: u64,
    pub no_docket: u64,
    pub notes: Vec<String>,
}

/// An attachment cut down to the fields `row_id` and `insert_params` read, so a sheet's whole list is not held as full objects.
fn slim(mut a: Value) -> Value {
    let mut out = Map::new();
    for k in ["id", "name", "url", "sizeInKb", "attachmentType", "parentType", "parentId", "createdAt"] {
        if let Some(v) = a.get_mut(k) {
            out.insert(k.into(), v.take());
        }
    }
    let by: Map<String, Value> = ["email", "name"].into_iter().filter_map(|k| Some((k.to_string(), a.get_mut("createdBy")?.get_mut(k)?.take()))).collect();
    if !by.is_empty() {
        out.insert("createdBy".into(), Value::Object(by));
    }
    Value::Object(out)
}

/// listSheet: one sheet's attachments (all pages) and the row of each comment (comment attachments are listed under
/// the comment).
async fn list_sheet(tok: &str, sheet_id: &str) -> Result<(Vec<Value>, HashMap<String, Value>)> {
    let mut all = Vec::new();
    for page in 1.. {
        let mut j: Value = ss_get(&format!("/sheets/{sheet_id}/attachments?pageSize=1000&page={page}"), tok).await?;
        if let Some(Value::Array(a)) = j.get_mut("data").map(Value::take) {
            all.extend(a.into_iter().map(slim));
        }
        if page >= j["totalPages"].as_u64().unwrap_or(1) {
            break;
        }
    }
    let mut comment_row = HashMap::new();
    if all.iter().any(|a| a["parentType"] == "COMMENT") {
        for page in 1.. {
            let j: Value = ss_get(&format!("/sheets/{sheet_id}/discussions?include=comments&pageSize=1000&page={page}"), tok).await?;
            comment_rows(&j, &mut comment_row);
            if page >= j["totalPages"].as_u64().unwrap_or(1) {
                break;
            }
        }
    }
    Ok((all, comment_row))
}

/// One page of discussions: comment id -> the row its discussion is on.
fn comment_rows(page: &Value, into: &mut HashMap<String, Value>) {
    for d in page["data"].as_array().into_iter().flatten().filter(|d| d["parentType"] == "ROW") {
        for c in d["comments"].as_array().into_iter().flatten() {
            into.insert(js::text(&c["id"]), d["parentId"].clone());
        }
    }
}

/// The sheet row an attachment belongs to: its own row, or the row of the comment it is in. None for the sheet's own.
fn row_id(a: &Value, comment_row: &HashMap<String, Value>) -> Option<String> {
    let id = match a["parentType"].as_str() {
        Some("ROW") => a.get("parentId"),
        Some("COMMENT") => comment_row.get(&js::text(&a["parentId"])),
        _ => None,
    };
    id.filter(|v| !v.is_null()).map(js::text)
}

/// A list of texts as Postgres reads an array: `= ANY($2)`.
fn pg_array(items: &[String]) -> String {
    format!("{{{}}}", items.iter().map(|s| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))).collect::<Vec<_>>().join(","))
}

/// The values stored for one attachment, in the INSERT's order.
fn insert_params(docket_no: &Value, item_id: &Value, a: &Value, sheet_id: &str) -> Vec<Value> {
    let in_smartsheet = format!("smartsheet:{sheet_id}:{}", string(a.get("id")));
    // a file is asked from Smartsheet at each click (its links expire); a link (Drive, web) is kept as it is
    let path = if a["attachmentType"] == "FILE" { in_smartsheet } else { a.get("url").filter(|u| !u.is_null()).map_or(in_smartsheet, js::text) };
    let kind = format!("{}{}", string(a.get("attachmentType")), if a["parentType"] == "COMMENT" { " (comment)" } else { "" });
    let bytes = a.get("sizeInKb").filter(|v| !v.is_null()).map_or(Value::Null, |kb| json!(js::round(js::number(kb) * 1024.0)));
    let by = either(either(a["createdBy"].get("email"), a["createdBy"].get("name")), Some(&Value::Null)).cloned();
    vec![docket_no.clone(), item_id.clone(), json!(kind), a["name"].clone(), json!(path), bytes, json!(string(a.get("id"))), json!(by), a["createdAt"].clone()]
}

/// syncSmartsheetAttachments. A sheet that cannot be listed is noted and left out; a dry run counts what it would annex.
pub async fn sync_attachments(db: &Db, dry: bool) -> Result<AttachResult> {
    let tok = token()?;
    let mut res = AttachResult::default();
    for cfg in smartsheets().iter().filter(|s| s.kind == "sales_enquiry" || s.kind == "item_list") {
        let (all, comment_row) = match list_sheet(&tok, &cfg.sheet_id).await {
            Ok(sheet) => sheet,
            Err(e) => {
                res.notes.push(format!("{}: {e}", cfg.name));
                continue;
            }
        };
        res.sheets += 1;
        res.listed += all.len();
        let rows: Vec<(&Value, Option<String>)> = all.iter().map(|a| (a, row_id(a, &comment_row))).collect();
        let (mut row_ids, mut seen): (Vec<String>, HashSet<&String>) = (Vec::new(), HashSet::new());
        for id in rows.iter().filter_map(|(_, id)| id.as_ref()) {
            if seen.insert(id) {
                row_ids.push(id.clone());
            }
        }
        let found = if row_ids.is_empty() {
            Vec::new()
        } else if cfg.kind == "sales_enquiry" {
            db.rows("SELECT smartsheet_row_id::text AS row_id, docket_no, NULL::bigint AS item_id FROM enquiry WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)", &[json!(cfg.sheet_id), json!(pg_array(&row_ids))]).await?
        } else {
            db.rows("SELECT smartsheet_row_id::text AS row_id, docket_no, id AS item_id FROM enquiry_item WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)", &[json!(cfg.sheet_id), json!(pg_array(&row_ids))]).await?
        };
        let by_row: HashMap<String, &Value> = found.iter().map(|r| (js::text(&r["row_id"]), r)).collect();
        for (a, id) in rows {
            let Some(hit) = id.and_then(|id| by_row.get(&id)).filter(|h| h["docket_no"].as_str().is_some_and(|d| !d.is_empty())) else {
                res.no_docket += 1;
                continue;
            };
            if dry {
                res.annexed += 1;
                continue;
            }
            let (inserted, _) = upsert(
                db,
                "INSERT INTO attachment (id, docket_no, item_id, kind, filename, storage_path, bytes, source, smartsheet_attachment_id, uploaded_by, uploaded_at)
         VALUES (nextval('attachment_id_seq'), $1, $2::bigint, $3, $4, $5, $6, 'smartsheet', $7::bigint, $8, coalesce($9::timestamptz, now()))
         ON CONFLICT (smartsheet_attachment_id) WHERE smartsheet_attachment_id IS NOT NULL
         DO UPDATE SET docket_no = EXCLUDED.docket_no, item_id = EXCLUDED.item_id, kind = EXCLUDED.kind, filename = EXCLUDED.filename, storage_path = EXCLUDED.storage_path, bytes = EXCLUDED.bytes
         RETURNING (xmax = 0) AS inserted",
                &insert_params(&hit["docket_no"], &hit["item_id"], a, &cfg.sheet_id),
            )
            .await?;
            *(if inserted > 0 { &mut res.annexed } else { &mut res.updated }) += 1;
        }
    }
    if res.no_docket > 0 {
        res.notes.push(format!("{} attachments are on rows not yet in the app (the next Smartsheet import brings those rows)", res.no_docket));
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::smartsheet::tests::GOLDEN;
    use job_base::db::whole_numbers;

    /// The old function was run in Node with a made-up Smartsheet and database; the same answers are replayed here.
    #[test]
    fn attachments_are_matched_and_stored_alike() {
        let g = &GOLDEN["attachments"];
        let mut comment_row = HashMap::new();
        comment_rows(&g["discussions"], &mut comment_row);
        let all: Vec<Value> = g["list"].as_array().unwrap().iter().cloned().map(slim).collect();
        let ids: Vec<Option<String>> = all.iter().map(|a| row_id(a, &comment_row)).collect();
        let mut unique: Vec<String> = Vec::new();
        ids.iter().flatten().for_each(|id| if !unique.contains(id) { unique.push(id.clone()) });
        // what the old code asked the database for
        assert_eq!(json!(unique), g["rowIds"]);
        assert_eq!(pg_array(&["12".into(), "a\"b".into()]), r#"{"12","a\"b"}"#);
        // and what it stored for each attachment whose row has a docket, in the list's order
        let by_row: HashMap<String, &Value> = g["dbRows"].as_array().unwrap().iter().map(|r| (js::text(&r["row_id"]), r)).collect();
        let stored: Vec<Value> = all.iter().zip(&ids).filter_map(|(a, id)| by_row.get(id.as_ref()?).filter(|h| !h["docket_no"].as_str().unwrap_or("").is_empty()).map(|hit| json!(insert_params(&hit["docket_no"], &hit["item_id"], a, g["sheetId"].as_str().unwrap())))).collect();
        assert_eq!(stored.len(), 4);
        assert_eq!(whole_numbers(&json!(stored)), whole_numbers(&g["inserts"]));
        assert_eq!(json!(all.len() - stored.len()), g["result"]["noDocket"]);
    }
}
