//! Every attachment already in Smartsheet, annexed to its docket in the app: one row per attachment in `attachment`
//! (source 'smartsheet'), matched by the row's Smartsheet id. Files stay in Smartsheet. Safe to repeat.
//! Rewritten from lib/tender/smartsheet-attachments.ts (syncSmartsheetAttachments, listSheet), at 1bc8bba.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use job_base::{db::whole_numbers, js, json, Db, Value};
use serde::Serialize;
use serde_json::Map;

use crate::smartsheet::{either, smartsheets, ss_get, string, token};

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

/// A list as Postgres reads an array (`= ANY($2)`, `unnest($1::text[])`): null is NULL, anything else its text, quoted.
fn pg_array(items: &[Value]) -> String {
    let quote = |s: String| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
    format!("{{{}}}", items.iter().map(|v| match whole_numbers(v) { Value::Null => "NULL".into(), Value::String(s) => quote(s), o => quote(o.to_string()) }).collect::<Vec<_>>().join(","))
}

/// The upsert of a sheet's attachments, 1000 rows a statement, each parameter one column of them (lib/tender/smartsheet-attachments.ts).
const UPSERT: &str = "INSERT INTO attachment (id, docket_no, item_id, kind, filename, storage_path, bytes, source, smartsheet_attachment_id, uploaded_by, uploaded_at)
         SELECT nextval('attachment_id_seq'), t.docket_no, t.item_id, t.kind, t.filename, t.path, t.bytes, 'smartsheet', t.ss_id, t.by, coalesce(t.at, now())
         FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::bigint[], $7::bigint[], $8::text[], $9::timestamptz[])
           AS t(docket_no, item_id, kind, filename, path, bytes, ss_id, by, at)
         ON CONFLICT (smartsheet_attachment_id) WHERE smartsheet_attachment_id IS NOT NULL
         DO UPDATE SET docket_no = EXCLUDED.docket_no, item_id = EXCLUDED.item_id, kind = EXCLUDED.kind, filename = EXCLUDED.filename, storage_path = EXCLUDED.storage_path, bytes = EXCLUDED.bytes
         RETURNING (xmax = 0) AS inserted";

/// The parameters of each statement: one row per attachment id, where the id first stood, with its last values (a
/// JavaScript Map: a list page can repeat an id, and one upsert may touch a row once), then 1000 rows a statement,
/// turned into columns.
fn statements(rows: Vec<(String, Vec<Value>)>) -> Vec<Vec<Value>> {
    let (mut put, mut at): (Vec<Vec<Value>>, HashMap<String, usize>) = (Vec::new(), HashMap::new());
    for (id, row) in rows {
        match at.get(&id) {
            Some(&i) => put[i] = row,
            None => {
                at.insert(id, put.len());
                put.push(row);
            }
        }
    }
    put.chunks(1000).map(|part| (0..9).map(|c| Value::Array(part.iter().map(|r| r[c].clone()).collect())).collect()).collect()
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
            db.rows("SELECT smartsheet_row_id::text AS row_id, docket_no, NULL::bigint AS item_id FROM enquiry WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)", &[json!(cfg.sheet_id), json!(pg_array(&row_ids.iter().map(|s| json!(s)).collect::<Vec<_>>()))]).await?
        } else {
            db.rows("SELECT smartsheet_row_id::text AS row_id, docket_no, id AS item_id FROM enquiry_item WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)", &[json!(cfg.sheet_id), json!(pg_array(&row_ids.iter().map(|s| json!(s)).collect::<Vec<_>>()))]).await?
        };
        let by_row: HashMap<String, &Value> = found.iter().map(|r| (js::text(&r["row_id"]), r)).collect();
        let mut put = Vec::new();
        for (a, id) in rows {
            let Some(hit) = id.and_then(|id| by_row.get(&id)).filter(|h| h["docket_no"].as_str().is_some_and(|d| !d.is_empty())) else {
                res.no_docket += 1;
                continue;
            };
            if dry {
                res.annexed += 1;
                continue;
            }
            put.push((string(a.get("id")), insert_params(&hit["docket_no"], &hit["item_id"], a, &cfg.sheet_id)));
        }
        for params in statements(put) {
            let len = params[0].as_array().map_or(0, Vec::len) as u64;
            let line = json!({ "op": "sql", "sql": UPSERT.split_whitespace().collect::<Vec<_>>().join(" "), "params": params.iter().map(whole_numbers).collect::<Vec<_>>() });
            // the count of the rows it inserted; every other row it touched was updated
            let inserted = db.exec_as(line, &format!("WITH w AS ({UPSERT}) SELECT FROM w WHERE w.inserted"), &params.iter().map(|c| json!(pg_array(c.as_array().unwrap()))).collect::<Vec<_>>()).await?;
            res.annexed += inserted;
            res.updated += len - inserted;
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
        assert_eq!(pg_array(&[json!("12"), json!("a\"b")]), r#"{"12","a\"b"}"#);
        // and what it stored for each attachment whose row has a docket, in the list's order
        let by_row: HashMap<String, &Value> = g["dbRows"].as_array().unwrap().iter().map(|r| (js::text(&r["row_id"]), r)).collect();
        let stored: Vec<Value> = all.iter().zip(&ids).filter_map(|(a, id)| by_row.get(id.as_ref()?).filter(|h| !h["docket_no"].as_str().unwrap_or("").is_empty()).map(|hit| json!(insert_params(&hit["docket_no"], &hit["item_id"], a, g["sheetId"].as_str().unwrap())))).collect();
        assert_eq!(stored.len(), 4);
        assert_eq!(whole_numbers(&json!(stored)), whole_numbers(&g["inserts"]));
        assert_eq!(json!(all.len() - stored.len()), g["result"]["noDocket"]);
    }

    /// A real run: the old code (1bc8bba) upserts a sheet's attachments 1000 rows a statement, one row per attachment id.
    #[test]
    fn a_real_run_upserts_1000_rows_a_statement_one_per_id() {
        let g = &GOLDEN["attachments"];
        let b = &g["batch"];
        assert_eq!(UPSERT, b["statements"][0]["sql"].as_str().unwrap());
        // the fixture with its first attachment listed again later: one row for it, where it first stood, with the later values
        let mut comment_row = HashMap::new();
        comment_rows(&g["discussions"], &mut comment_row);
        let by_row: HashMap<String, &Value> = g["dbRows"].as_array().unwrap().iter().map(|r| (js::text(&r["row_id"]), r)).collect();
        let sheet = g["sheetId"].as_str().unwrap();
        let put = |list: Vec<Value>, by_row: &HashMap<String, &Value>, sheet: &str| -> Vec<(String, Vec<Value>)> {
            list.into_iter()
                .map(slim)
                .filter_map(|a| {
                    let hit = by_row.get(&row_id(&a, &comment_row)?).filter(|h| h["docket_no"].as_str().is_some_and(|d| !d.is_empty()))?;
                    Some((string(a.get("id")), insert_params(&hit["docket_no"], &hit["item_id"], &a, sheet)))
                })
                .collect()
        };
        let mut list = g["list"].as_array().unwrap().clone();
        list.push(b["extra"].clone());
        let got = statements(put(list, &by_row, sheet));
        assert_eq!(got.len(), 1);
        assert_eq!(whole_numbers(&json!(got[0])), whole_numbers(&b["statements"][0]["params"]));

        // 1, 1000 and 1001 different ids, each sheet with its first id listed again at the end: 1, 1000, then 1000 + 1 rows
        let hit = json!({ "row_id": "1001", "docket_no": "ENQ-1", "item_id": 7 });
        let by_row: HashMap<String, &Value> = HashMap::from([("1001".to_string(), &hit)]);
        let make = |n: u64| (0..n).map(|i| json!({ "id": 20000 + i, "name": format!("n{i}"), "attachmentType": "FILE", "parentType": "ROW", "parentId": 1001 })).chain([json!({ "id": 20000, "name": "again", "attachmentType": "FILE", "parentType": "ROW", "parentId": 1001 })]).collect::<Vec<_>>();
        let got: Vec<Value> = [(1, "5621905471000452"), (1000, "5887687107235716"), (1001, "7785205806092164")]
            .into_iter()
            .flat_map(|(n, sheet)| statements(put(make(n), &by_row, sheet)))
            .map(|cols| {
                let n = cols[0].as_array().unwrap().len();
                let row = |i: usize| cols.iter().map(|c| c[i].clone()).collect::<Vec<_>>();
                json!({ "len": n, "first": row(0), "last": row(n - 1), "sameSql": true })
            })
            .collect();
        assert_eq!(whole_numbers(&json!(got)), whole_numbers(&g["sizes"]["statements"]));

        // what Postgres is sent for each column
        assert_eq!(pg_array(&[json!("a\"b"), Value::Null, json!(1536.0), json!("x\\y"), json!(7)]), r#"{"a\"b",NULL,"1536","x\\y","7"}"#);
    }
}
