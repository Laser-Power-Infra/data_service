//! The "Power BI Master Data" Google Sheet's CONT EX 2 tabs, copied as they are into master_sheet_rows / master_sheet_tabs.
//! Rewritten from armouring-dashboard app/api/jobs/master-sheets/route.ts as entries/master-sheets.ts runs it outside the
//! web app (lib/connectors.ts `switchedOff`, lib/master/sync.ts, tabs.ts, flow/sources/util.ts `isoDay`, sheets/client.ts
//! `batchGet`). tabs.json is lib/master/tabs.ts MASTER_TABS (key, tab, columns) made by running it in Node.
//! Not here: lib/master/contacts.ts, which this entry does not call.
//! Checked against armouring commit 1bc8bba: the route gained the Connectors page's On / Off switch (ported below, with
//! entries/master-sheets.ts); none of the lib files changed since the rewrite.

use anyhow::{anyhow, bail, Result};
use job_base::{js, json, say, Db, Value};
use serde_json::{Map, Number};
use std::{future::Future, time::Duration};

/// The old `$transaction(..., { timeout: 120_000 })`.
const TX_LIMIT: Duration = Duration::from_millis(120_000);

struct Tab {
    key: String,
    tab: String,
    columns: Vec<String>,
}

/// The sheet's id and its tabs, in the order of MASTER_TABS.
fn tabs() -> (String, Vec<Tab>) {
    let v: Value = serde_json::from_str(include_str!("../tabs.json")).expect("tabs.json");
    let text = |x: &Value| x.as_str().expect("tabs.json text").to_string();
    let list = v["tabs"].as_array().expect("tabs.json tabs").iter();
    (text(&v["sheet"]), list.map(|t| Tab { key: text(&t["key"]), tab: text(&t["tab"]), columns: t["columns"].as_array().expect("columns").iter().map(text).collect() }).collect())
}

struct Parsed {
    headers: Vec<String>,
    rows: Vec<(u64, Map<String, Value>)>,
}

/// isoDay for a number: a Sheets serial day as yyyy-mm-dd, None outside 20000..80000.
fn iso_day(v: f64) -> Option<String> {
    (v > 20000.0 && v < 80000.0).then(|| js::sheet_day(v)).flatten()
}

/// A cell number as JavaScript holds it: a double, so 9007199254740993 is 9007199254740992 and 1.0E16 is 10000000000000000.
/// Digits go in as JSON.stringify spells them; beyond 64 bits (about 1.8e19) the double is kept as it is.
fn js_number(n: &Number) -> Value {
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() != 0.0 || f.abs() < 9.0e15 {
        return if n.is_f64() && f == 0.0 { json!(0) } else { Value::Number(n.clone()) };
    }
    let spelled = js::num_str(f);
    let exact = spelled.parse::<i64>().map(Number::from).or_else(|_| spelled.parse::<u64>().map(Number::from));
    Value::Number(exact.ok().or_else(|| Number::from_f64(f)).unwrap_or_else(|| n.clone()))
}

/// One tab's values (header row first) as rows keyed by header. Fails when a needed column is missing.
fn parse_tab(def: &Tab, values: &[Vec<Value>]) -> Result<Parsed> {
    let headers: Vec<String> = values.first().map(|r| r.iter().map(|h| js::trim(&js::text(h)).to_string()).collect()).unwrap_or_default();
    let missing: Vec<&str> = def.columns.iter().filter(|c| !headers.contains(c)).map(String::as_str).collect();
    if !missing.is_empty() {
        bail!("missing column{} {}", if missing.len() > 1 { "s" } else { "" }, missing.join(", "));
    }
    let mut rows = Vec::new();
    for (i, r) in values.iter().skip(1).enumerate() {
        let mut data = Map::new();
        let mut any = false;
        for (c, h) in headers.iter().enumerate() {
            if h.is_empty() {
                continue;
            }
            let mut v = match r.get(c) {
                None => Value::Null,
                Some(Value::String(s)) if s.is_empty() => Value::Null,
                Some(Value::Number(n)) => js_number(n),
                Some(x) => x.clone(),
            };
            any |= !v.is_null();
            if let (Value::Number(n), true) = (&v, h.to_ascii_lowercase().contains("date")) {
                if let Some(day) = n.as_f64().and_then(iso_day) {
                    v = Value::String(day);
                }
            }
            // In JavaScript `data["__proto__"] = cell` never makes a key
            if h != "__proto__" {
                data.insert(h.clone(), if let Value::String(s) = &v { Value::String(js::trim(s).to_string()) } else { v });
            }
        }
        if any {
            rows.push((i as u64 + 2, data));
        }
    }
    Ok(Parsed { headers: headers.into_iter().filter(|h| !h.is_empty()).collect(), rows })
}

/// The first `n` UTF-16 units, as JavaScript's `slice(0, n)` counts.
fn slice_utf16(s: &str, n: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(n).collect::<Vec<_>>())
}

/// `work` or, when it runs past `limit`, an error: a transaction that takes too long fails like Prisma's.
async fn within<T>(limit: Duration, work: impl Future<Output = Result<T>>) -> Result<T> {
    match tokio::time::timeout(limit, work).await {
        Ok(done) => done,
        Err(_) => bail!("Transaction timeout: not finished in {} ms", limit.as_millis()),
    }
}

/// The tab's rows replaced and its state saved, together or not at all.
async fn save(db: &Db, def: &Tab, p: &Parsed) -> Result<()> {
    db.begin().await?;
    match within(TX_LIMIT, write(db, def, p)).await {
        Ok(()) => db.commit().await,
        Err(e) => {
            let _ = db.rollback().await;
            Err(e)
        }
    }
}

async fn write(db: &Db, def: &Tab, p: &Parsed) -> Result<()> {
    db.delete_many("master_sheet_rows", json!({ "key": def.key })).await?;
    for chunk in p.rows.chunks(2000) {
        let rows = chunk.iter().map(|(no, data)| json!({ "key": def.key, "row_no": no, "data": data })).collect();
        db.create_many("master_sheet_rows", rows, false).await?;
    }
    let state = json!({ "tab": def.tab, "headers": p.headers, "rows": p.rows.len(), "synced_at": js::now_iso(), "checked_at": js::now_iso(), "problem": null });
    let mut create = state.clone();
    create["key"] = json!(def.key);
    db.upsert("master_sheet_tabs", json!({ "key": def.key }), create, state).await?;
    Ok(())
}

/// One read of the sheet: every tab's values, in the order of the tab list.
async fn read_sheet() -> Result<Vec<Vec<Vec<Value>>>> {
    let (sheet, defs) = tabs();
    let ranges: Vec<String> = defs.iter().map(|t| format!("'{}'", t.tab.replace('\'', "''"))).collect();
    armouring_common::sheets().await?.batch_get(&sheet, &ranges.iter().map(String::as_str).collect::<Vec<_>>()).await
}

/// Each tab replaced in its own transaction. A tab that fails keeps its last good rows; the problem is saved on
/// master_sheet_tabs.
async fn sync(db: &Db, all: &[Vec<Vec<Value>>]) -> Result<Vec<Value>> {
    let defs = tabs().1;
    let mut out = Vec::new();
    for (i, def) in defs.iter().enumerate() {
        let done = async {
            let parsed = parse_tab(def, all.get(i).map(Vec::as_slice).unwrap_or_default())?;
            save(db, def, &parsed).await?;
            Ok::<_, anyhow::Error>(parsed.rows.len())
        }
        .await;
        match done {
            Ok(rows) => out.push(json!({ "key": def.key, "ok": true, "rows": rows })),
            Err(e) => {
                let problem = slice_utf16(&e.to_string(), 500);
                let create = json!({ "key": def.key, "tab": def.tab, "headers": [], "checked_at": js::now_iso(), "problem": problem });
                let update = json!({ "checked_at": js::now_iso(), "problem": problem });
                db.upsert("master_sheet_tabs", json!({ "key": def.key }), create, update).await.map_err(|e| anyhow!("{e:#}"))?;
                out.push(json!({ "key": def.key, "ok": false, "problem": problem }));
            }
        }
    }
    Ok(out)
}

/// The route's reply when the job is switched off on the Connectors page (lib/connectors.ts `switchedOff`).
const SWITCHED_OFF: &str = "{\n  \"ok\": true,\n  \"success\": true,\n  \"skipped\": \"Master sheets is switched off on the Connectors page\"\n}";

/// `offConnectors().includes(key)`: settings.connectors_off holds the keys switched off.
fn is_off(connectors_off: &Value, key: &str) -> bool {
    // shortcut: string items only (String() of a nested array could also match); setConnector writes strings only.
    connectors_off.as_array().is_some_and(|keys| keys.iter().any(|k| k.as_str() == Some(key)))
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let db = armouring_common::db().await?;
        let off = db.one(&format!("select value from {} where key = $1", db.t("settings")), &[json!("connectors_off")]).await?;
        if is_off(&off.map_or(Value::Null, |r| r["value"].clone()), "master-sheets") {
            say!(SWITCHED_OFF);
            return Ok(true);
        }
        let tabs = sync(&db, &read_sheet().await?).await?;
        let ok = tabs.iter().all(|t| t["ok"] == json!(true));
        say!(serde_json::to_string_pretty(&json!({ "ok": ok, "tabs": tabs }))?);
        Ok(ok)
    })
    .await
}

#[cfg(test)]
mod tests;
