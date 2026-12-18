//! The sales side of the chain: the ERP's sales tables, the invoice sheet and the PV sheet.
//! Rewritten from lib/sales/sync.ts, lib/sales/sale-bills.ts and lib/sales/pv-sheet.ts.

use std::{collections::HashSet, sync::LazyLock};

use anyhow::{bail, Result};
use armouring_common::sfg;
use job_base::{js, json, Db, Value};
use regex::Regex;
use serde_json::Map;

use crate::util::{cell, date_utc, day_ms, int, iso, iso_text, num, opt, re, row_has, serial_day, txt, v, Ms, Ordered, Out, J};

static DAY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4}-\d{2}-\d{2})", false));
static STAMP: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})", false));

/// `(v ?? "").trim() || null`. A cell that is not text fails there, as does a null row.
fn text(r: &Value, col: &str) -> Result<Option<String>> {
    row_has(r, col)?;
    match &r[col] {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(js::trim(s).to_string()).filter(|s| !s.is_empty())),
        _ => bail!("(v ?? \"\").trim is not a function"),
    }
}

/// `Number(v)` when it is a whole number, else null. A null cell is 0 and a missing column is null, as in JavaScript.
fn whole(r: &Value, col: &str) -> Option<f64> {
    let n = js::number(r.get(col)?);
    (n.is_finite() && n.fract() == 0.0).then_some(n)
}

/// "2026-09-24 00:00:00" or "2026-09-24" -> that day; anything else -> null.
fn day(r: &Value, col: &str) -> Value {
    let s = sfg::text(r, col).unwrap_or_default();
    DAY.captures(&s).map(|m| iso(day_ms(&m[1]))).unwrap_or(Value::Null)
}

/// "2026-09-24 10:30:00" -> that time, read as UTC; anything else -> null.
fn stamp(r: &Value, col: &str) -> Value {
    let s = sfg::text(r, col).unwrap_or_default();
    let Some(m) = STAMP.captures(&s) else { return Value::Null };
    let (h, mi, sec) = (int(&m[2]), int(&m[3]), int(&m[4]));
    // 24:00:00 is the next midnight to V8; nothing else above 23:59:59 is a time
    let timed = (h < 24 && mi < 60 && sec < 60) || (h == 24 && mi == 0 && sec == 0);
    iso(if timed { day_ms(&m[1]) + ((h * 3600 + mi * 60 + sec) * 1000) as f64 } else { f64::NAN })
}

/// The object the old code builds for one line, already under the database's column names.
fn row(fields: Vec<(&str, Value)>, pulled_at: &str) -> Value {
    let mut m: Map<String, Value> = fields.into_iter().map(|(k, x)| (k.to_string(), x)).collect();
    m.insert("pulled_at".into(), json!(pulled_at));
    Value::Object(m)
}

type Line = Result<Option<(String, Value)>>;

fn contract_line(r: &Value, pulled_at: &str) -> Line {
    let (contract_no, slno, item_code) = (text(r, "VRNO")?, whole(r, "SLNO"), text(r, "ITEM_CODE")?);
    let (Some(contract_no), Some(slno), Some(item_code)) = (contract_no, slno, item_code) else { return Ok(None) };
    let enquiry = text(r, "ENQUIRY_VRNO")?.filter(|e| e != "0"); // "0" is the ERP's blank
    let rate = if r["RATE"].is_null() { Value::Null } else { json!(sfg::num(r, "RATE")) };
    let t = |col: &str| -> Result<Value> { Ok(json!(text(r, col)?)) };
    let line = vec![
        ("contract_no", json!(contract_no)),
        ("slno", json!(slno)),
        ("contract_date", day(r, "VRDATE")),
        ("acc_code", t("ACC_CODE")?),
        ("party", t("ACC_NAME")?),
        ("po_no", t("PARTYREFNO")?),
        ("po_date", day(r, "PARTYREFDATE")),
        ("enquiry_no", json!(enquiry)),
        ("enquiry_date", day(r, "ENQUIRY_VRDATE")),
        ("quotation_no", t("QUOTATION_VRNO")?),
        ("quotation_date", day(r, "QUOTATION_VRDATE")),
        ("tender_no", t("TENDER_VRNO")?),
        ("owner", t("EMP_NAME")?),
        ("item_code", json!(item_code)),
        ("item_name", t("ITEM_NAME")?),
        ("um", t("UM")?),
        ("qty_ordered", json!(sfg::num(r, "NET_QTYORDER"))),
        ("qty_offered", json!(sfg::num(r, "INSPO_QTY"))),
        ("qty_inspected", json!(sfg::num(r, "INSPE_QTY"))),
        ("qty_di", json!(sfg::num(r, "DIDM_QTY"))),
        ("qty_billed", json!(sfg::num(r, "BILLED"))),
        ("rate", rate),
        ("rate_type", t("RATE_TYPE")?),
        ("pv_type", t("PV_CAL_TYPE")?),
        ("pv_days", json!(whole(r, "PV_CAL_DAYS"))),
        ("pv_base_date", t("BASE_DATE")?),
        ("pv_circular", t("CIRCULAR")?),
        ("pv_rate_basis", t("RATE_BASIS_PV")?),
        ("delivery_terms", t("DELIVERY_TERMS")?),
        ("plan_schedule", t("ORDER_PLAN_SCH")?),
        ("valid_upto", day(r, "VALIDUPTO_DATE")),
        ("ld", t("LD")?),
    ];
    Ok(Some((format!("{contract_no}|{}", js::num_str(slno)), row(line, pulled_at))))
}

/// Contract lines from both ERP views; a line in both keeps the open-contract row. Lines without a number are dropped.
fn contract_lines(open: &[Value], balance: &[Value], pulled_at: &str) -> Result<Vec<Value>> {
    let mut out = Ordered::new();
    for r in open.iter().chain(balance) {
        if let Some((key, line)) = contract_line(r, pulled_at)? {
            if !out.has(&key) {
                out.set(key, line);
            }
        }
    }
    Ok(out.values())
}

/// The other five tables: one line per key, the last row of a key wins.
fn keyed(rows: &[Value], one: impl Fn(&Value) -> Line) -> Result<Vec<Value>> {
    let mut out = Ordered::new();
    for r in rows {
        if let Some((key, line)) = one(r)? {
            out.set(key, line);
        }
    }
    Ok(out.values())
}

fn mc_line(r: &Value, pulled_at: &str) -> Line {
    let (mc_no, slno, item_code) = (text(r, "VRNO")?, whole(r, "SLNO"), text(r, "ITEM_CODE")?);
    let (Some(mc_no), Some(slno), Some(item_code)) = (mc_no, slno, item_code) else { return Ok(None) };
    let line = vec![
        ("mc_no", json!(mc_no)),
        ("slno", json!(slno)),
        ("contract_no", json!(text(r, "CONTRACT_VRNO")?)),
        ("item_code", json!(item_code)),
        ("item_name", json!(text(r, "ITEM_NAME")?)),
        ("qty", json!(sfg::num(r, "NET_MC"))),
        ("qty_offered", json!(sfg::num(r, "INSPO_SO_QTY"))),
        ("qty_inspected", json!(sfg::num(r, "INSPE_SO_QTY"))),
        ("qty_di", json!(sfg::num(r, "DIDM_SO_QTY"))),
        ("qty_billed", json!(sfg::num(r, "BILLED"))),
        ("stock", json!(sfg::num(r, "MC_STOCK"))),
    ];
    Ok(Some((format!("{mc_no}|{}", js::num_str(slno)), row(line, pulled_at))))
}

/// One row per distinct production order -> MC -> contract -> FG item link (the ERP view has one row per SFG line).
fn prod_order(r: &Value, pulled_at: &str) -> Line {
    let (prod_order, mc_no, fg) = (text(r, "PORD_NO")?, text(r, "MC_NO")?, text(r, "FGITEMCODE")?);
    let (Some(prod_order), Some(mc_no), Some(fg)) = (prod_order, mc_no, fg) else { return Ok(None) };
    let contract_no = text(r, "CONTRACT_VRNO")?.unwrap_or_default();
    let line = vec![("prod_order", json!(prod_order)), ("mc_no", json!(mc_no)), ("contract_no", json!(contract_no)), ("fg_item_code", json!(fg))];
    Ok(Some((format!("{prod_order}|{mc_no}|{contract_no}|{fg}"), row(line, pulled_at))))
}

fn offer(r: &Value, pulled_at: &str) -> Line {
    let (offer_no, slno, item_code) = (text(r, "OFFER_VRNO")?, whole(r, "SLNO"), text(r, "ITEM_CODE")?);
    let (Some(offer_no), Some(slno), Some(item_code)) = (offer_no, slno, item_code) else { return Ok(None) };
    let line = vec![
        ("offer_no", json!(offer_no)),
        ("slno", json!(slno)),
        ("offer_date", day(r, "OFFER_DATE")),
        ("propose_date", day(r, "INSP_PROPOSE_DATE")),
        ("mc_no", json!(text(r, "MC_VRNO")?)),
        ("contract_no", json!(text(r, "CONTRACT_VRNO")?)),
        ("contract_slno", json!(whole(r, "CONTRACT_SLNO"))),
        ("item_code", json!(item_code)),
        ("qty_offered", json!(sfg::num(r, "NET_OFFER_QTY"))),
        ("qty_inspected", json!(sfg::num(r, "NET_INSP_ENTRY"))),
        ("qty_balance", json!(sfg::num(r, "BAL_INSP_QTY"))),
    ];
    Ok(Some((format!("{offer_no}|{}", js::num_str(slno)), row(line, pulled_at))))
}

fn request(r: &Value, pulled_at: &str) -> Line {
    let (req_id, mc_no, mc_slno, item_code) = (text(r, "req_id")?, text(r, "vrno")?, whole(r, "slno"), text(r, "item_code")?);
    let (Some(req_id), Some(mc_no), Some(mc_slno), Some(item_code)) = (req_id, mc_no, mc_slno, item_code) else { return Ok(None) };
    let line = vec![
        ("req_id", json!(req_id)),
        ("mc_no", json!(mc_no)),
        ("mc_slno", json!(mc_slno)),
        ("item_code", json!(item_code)),
        ("qty", json!(sfg::num(r, "request_qty"))),
        ("propose_date", day(r, "insp_propose_date")),
        ("requested_by", json!(text(r, "requested_by")?)),
        ("requested_at", stamp(r, "requested_at")),
    ];
    Ok(Some((req_id, row(line, pulled_at))))
}

fn inspection(r: &Value, pulled_at: &str) -> Line {
    let (inspection_no, slno, item_code) = (text(r, "INSPECTION_VRNO")?, whole(r, "INSPECTION_SLNO"), text(r, "ITEM_CODE")?);
    let (Some(inspection_no), Some(slno), Some(item_code)) = (inspection_no, slno, item_code) else { return Ok(None) };
    let line = vec![
        ("inspection_no", json!(inspection_no)),
        ("slno", json!(slno)),
        ("inspection_date", day(r, "INSPECTION_DATE")),
        ("offer_no", json!(text(r, "ORDER_VRNO")?)),
        ("mc_no", json!(text(r, "MC_VRNO")?)),
        ("item_code", json!(item_code)),
        ("qty", json!(sfg::num(r, "INSPECTION_QTY"))),
        ("qty_di_pending", json!(sfg::num(r, "BAL_DI_QTY"))),
    ];
    Ok(Some((format!("{inspection_no}|{}", js::num_str(slno)), row(line, pulled_at))))
}

/// The columns each parser reads of its source rows; the reader keeps no others.
const CONTRACT_COLS: [&str; 32] = [
    "VRNO", "SLNO", "ITEM_CODE", "ENQUIRY_VRNO", "RATE", "VRDATE", "ACC_CODE", "ACC_NAME", "PARTYREFNO", "PARTYREFDATE", "ENQUIRY_VRDATE", "QUOTATION_VRNO", "QUOTATION_VRDATE", "TENDER_VRNO", "EMP_NAME", "ITEM_NAME", "UM",
    "NET_QTYORDER", "INSPO_QTY", "INSPE_QTY", "DIDM_QTY", "BILLED", "RATE_TYPE", "PV_CAL_TYPE", "PV_CAL_DAYS", "BASE_DATE", "CIRCULAR", "RATE_BASIS_PV", "DELIVERY_TERMS", "ORDER_PLAN_SCH", "VALIDUPTO_DATE", "LD",
];
const MC_COLS: [&str; 11] = ["VRNO", "SLNO", "ITEM_CODE", "CONTRACT_VRNO", "ITEM_NAME", "NET_MC", "INSPO_SO_QTY", "INSPE_SO_QTY", "DIDM_SO_QTY", "BILLED", "MC_STOCK"];
const PROD_ORDER_COLS: [&str; 4] = ["PORD_NO", "MC_NO", "FGITEMCODE", "CONTRACT_VRNO"];
const OFFER_COLS: [&str; 11] = ["OFFER_VRNO", "SLNO", "ITEM_CODE", "OFFER_DATE", "INSP_PROPOSE_DATE", "MC_VRNO", "CONTRACT_VRNO", "CONTRACT_SLNO", "NET_OFFER_QTY", "NET_INSP_ENTRY", "BAL_INSP_QTY"];
const REQUEST_COLS: [&str; 8] = ["req_id", "vrno", "slno", "item_code", "request_qty", "insp_propose_date", "requested_by", "requested_at"];
const INSPECTION_COLS: [&str; 8] = ["INSPECTION_VRNO", "INSPECTION_SLNO", "ITEM_CODE", "INSPECTION_DATE", "ORDER_VRNO", "MC_VRNO", "INSPECTION_QTY", "BAL_DI_QTY"];

/// The six tables with their rows, in the old code's order (which is also the order its counts are printed in).
/// Each table is parsed as soon as it is read and its raw rows dropped. A parse error is kept until every table has been
/// read, and the first of them is raised then, so the error that wins is the one the old code (read all, then parse) gave.
async fn load_sales() -> Result<[(&'static str, &'static str, Vec<Value>); 6]> {
    let at = js::now_iso(); // shortcut: taken before the reads, not after, so one stamp serves every table as it is parsed
    let contracts = {
        let (open, balance) = (crate::read("oracle_open_contract", &CONTRACT_COLS).await?, crate::read("oracle_bal_mc_ag_contract", &CONTRACT_COLS).await?);
        contract_lines(&open, &balance, &at)
    };
    let mcs = keyed(&crate::read("oracle_open_mc", &MC_COLS).await?, |r| mc_line(r, &at));
    let prod_orders = keyed(&crate::read("oracle_prod_ord_ag_open_mc", &PROD_ORDER_COLS).await?, |r| prod_order(r, &at));
    let offers = keyed(&crate::read("oracle_balance_insp_ag_offer", &OFFER_COLS).await?, |r| offer(r, &at));
    let requests = keyed(&crate::read("request_for_offer", &REQUEST_COLS).await?, |r| request(r, &at));
    let inspections = keyed(&crate::read("oracle_balance_di_ag_ic", &INSPECTION_COLS).await?, |r| inspection(r, &at));
    let (contracts, mcs, prod_orders, offers, requests, inspections) = (contracts?, mcs?, prod_orders?, offers?, requests?, inspections?);
    if contracts.is_empty() {
        bail!("The ERP returned no open contract lines; kept the last copy");
    }
    Ok([
        ("contracts", "sales_contract_lines", contracts),
        ("mcs", "sales_mc_lines", mcs),
        ("prodOrders", "sales_prod_orders", prod_orders),
        ("offers", "sales_offers", offers),
        ("requests", "sales_offer_requests", requests),
        ("inspections", "sales_inspections", inspections),
    ])
}

/// Reads every table first; writes only if all were read and the contract list is not empty. Its run is logged in
/// sales_sync_runs either way. Returns whether it went well, and what to print.
pub async fn sync_sales(db: &Db) -> Result<(bool, Out)> {
    let run = db.create("sales_sync_runs", json!({})).await?;
    let id = json!({ "id": run["id"] });
    let done = async {
        let data = load_sales().await?;
        let counts: Vec<(&'static str, usize)> = data.iter().map(|(name, _, rows)| (*name, rows.len())).collect();
        crate::tx(db, async {
            for (_, table, rows) in data {
                db.delete_many(table, json!({})).await?;
                db.create_many(table, rows, false).await?;
            }
            Ok(())
        })
        .await?;
        Ok::<_, anyhow::Error>(counts)
    }
    .await;
    Ok(match done {
        Ok(counts) => {
            let rows: Map<String, Value> = counts.iter().map(|(k, n)| (k.to_string(), json!(n))).collect();
            db.update("sales_sync_runs", id, json!({ "ok": true, "rows": rows, "finished_at": js::now_iso() })).await?;
            (true, vec![("ok", v(true)), ("rows", J::O(counts.into_iter().map(|(k, n)| (k, v(n))).collect()))])
        }
        Err(e) => {
            let error = e.to_string();
            db.update("sales_sync_runs", id, json!({ "error": error, "finished_at": js::now_iso() })).await?;
            (false, vec![("ok", v(false)), ("error", v(error))])
        }
    })
}

// ---- lib/sales/sale-bills.ts: the "LASER MFG SALE BILL" sheet, one row per invoice line ----

pub const SALE_BILL_ID: &str = "1tXiJC9AZNiAAoL8mM_KxKuzrFqzuk-n3n16abJbaam0";
pub const SALE_BILL_RANGES: [&str; 2] = ["'TILL 30-JUN-26'!A1:AB", "'ONWARDS'!A1:AB"];
const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
static NAMED_DAY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})-([a-z]{3})-(\d{2,4})$", false));
static YMD_START: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4})-(\d{1,2})-(\d{1,2})", false));

/// "06-dec-2026", "06-DEC-26", a Sheets serial day, or 2026-12-06.
pub fn bill_day(v: &Value) -> Option<Ms> {
    if let Some(ms) = serial_day(v) {
        return Some(ms);
    }
    let s = txt(v).to_lowercase();
    if let Some(m) = NAMED_DAY.captures(&s) {
        if let Some(month) = MON.iter().position(|x| *x == &m[2]) {
            return Some(date_utc(if m[3].len() == 2 { 2000 + int(&m[3]) } else { int(&m[3]) }, month as i64, int(&m[1])));
        }
    }
    let m = YMD_START.captures(&s)?;
    Some(date_utc(int(&m[1]), int(&m[2]) - 1, int(&m[3])))
}

/// A header row as name -> position, by `name_of`; a repeated name keeps its last position.
fn header(head: &[Value], name_of: impl Fn(&Value) -> String) -> std::collections::HashMap<String, usize> {
    head.iter().enumerate().map(|(i, h)| (name_of(h), i)).collect()
}

/// Rows of one tab, by its header names (columns may move between tabs). Lines without a bill, contract or item are left out.
/// Only the lines of contracts for which `known` says so are built; `read` counts every line that has all three.
pub fn parse_sale_bills<'a>(values: &'a [Vec<Value>], known: impl Fn(&str) -> bool, read: &mut usize) -> Vec<Value> {
    let Some((head, rows)) = values.split_first() else { return vec![] };
    let at = header(head, |h| txt(h).to_uppercase());
    let col = |r: &'a [Value], name: &str| -> &'a Value { at.get(name).map_or_else(|| cell(&[], 0), |i| cell(r, *i)) };
    let day = |x: &Value| bill_day(x).map(iso).unwrap_or(Value::Null);
    let mut out = Vec::new();
    for r in rows {
        let (bill_no, contract_no, item_code) = (txt(col(r, "SALE_BILL_NUMBER")), txt(col(r, "CONTRACT_VRNO")).to_uppercase(), txt(col(r, "ITEM_CODE")).to_uppercase());
        if bill_no.is_empty() || contract_no.is_empty() || item_code.is_empty() {
            continue;
        }
        *read += 1;
        if !known(&contract_no) {
            continue;
        }
        out.push(json!({
            "bill_no": bill_no, "contract_no": contract_no, "item_code": item_code,
            "bill_date": day(col(r, "SALE_BILL_DATE")),
            "item_name": opt(col(r, "ITEM_NAME")),
            "um": opt(col(r, "UM")),
            "qty": num(col(r, "INVOICE_QTY")),
            "amount": num(col(r, "INVOICE_AMT")),
            "po_no": opt(col(r, "PARTYREFNO")),
            "fo_no": opt(col(r, "FREIGHT_ORDER_VRNO")).map(|s| s.to_uppercase()),
            "transporter": opt(col(r, "TRANSPORTER")),
            "lr_no": opt(col(r, "LRNO")),
            "lr_date": day(col(r, "LRDATE")),
            "truck_no": opt(col(r, "TRUCKNO")),
            "to_place": opt(col(r, "TO_PLACE_NAME")).or_else(|| opt(col(r, "TO_PLACE"))),
            "freight_rate": num(col(r, "UNIT_FREIGHT_RATE")),
            "freight_basis": opt(col(r, "FREIGHT_BASIS")),
        }));
    }
    out
}

/// Copies the invoice lines of the contracts this app holds. A read with no rows at all keeps the old copy.
/// The sheet is parsed once, straight into the lines to keep, and dropped before anything is written.
pub async fn sync_sale_bills(db: &Db, tabs: Vec<Vec<Vec<Value>>>) -> Result<Out> {
    // read only now so that its error comes after the "no invoice lines" one, as it did when it was read after the parse
    let known = crate::known_contracts(db).await;
    let (mut read, mut rows) = (0, Vec::new());
    for t in &tabs {
        rows.extend(parse_sale_bills(t, |c| known.as_ref().is_ok_and(|k| k.contains(c)), &mut read));
    }
    drop(tabs);
    if read == 0 {
        bail!("LASER MFG SALE BILL: no invoice lines read; the old copy is kept");
    }
    known?;
    let pulled_at = js::now_iso();
    for r in &mut rows {
        r["pulled_at"] = json!(pulled_at);
    }
    let fos = rows.iter().filter_map(|r| r["fo_no"].as_str()).collect::<HashSet<_>>().len();
    let kept = rows.len();
    crate::tx(db, async {
        db.delete_many("sale_bill_lines", json!({})).await?;
        db.create_many("sale_bill_lines", rows, false).await
    })
    .await?;
    Ok(vec![("read", v(read)), ("kept", v(kept)), ("fos", v(fos))])
}

// ---- lib/sales/pv-sheet.ts: the Circulars sheet, kept as one setting ----

pub const PV_SHEET_ID: &str = "1qATwj8rCRpyzpto_-ErKEbjKrEVEfAp0DLGJE7K47Go";
pub const PV_SHEET_RANGES: [&str; 3] = ["'PV INDEX MONTHLY'!A1:AZ", "'PV PROV open contracts'!A1:BZ", "'PV DATE RULE MAP'!A1:F30"];
const PV_DATA_KEY: &str = "pv_sheet_data";
/// PV factor families of the contract sheet, in its column order ("AL FACTOR", "AL FACTOR- PRICE ON BASE DATE").
const PV_FAMILIES: [&str; 8] = ["AL", "COPPER", "STEEL", "POLYMER", "PVC", "XLPE", "ZINC", "LABOUR"];
static US_DAY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", false));
static TYPE_HEAD: LazyLock<Regex> = LazyLock::new(|| re("^TYPE", true));
static PROVISIONAL: LazyLock<Regex> = LazyLock::new(|| re("PROVISIONAL", true));
static NOT_OFFERED: LazyLock<Regex> = LazyLock::new(|| re("NOT OFFERED", true));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+", false));
static PV_CODE: LazyLock<Regex> = LazyLock::new(|| re("^PV[0-9A-Z]$", false));

/// A Sheets serial day (46357), "1-Nov-2026", "01-Dec-24" or "12/1/2026" (m/d/yyyy) -> yyyy-mm-dd.
pub fn pv_day(v: &Value) -> Option<String> {
    let ms = if v.is_number() {
        bill_day(v)?
    } else {
        let s = txt(v);
        match US_DAY.captures(&s) {
            Some(m) => date_utc(int(&m[3]), int(&m[1]) - 1, int(&m[2])),
            None => bill_day(&json!(s))?,
        }
    };
    (!ms.is_nan()).then(|| iso_text(ms)[..10].to_string())
}

pub fn parse_index(values: &[Vec<Value>]) -> Vec<Value> {
    let Some((head, rows)) = values.split_first() else { return vec![] };
    let names: Vec<String> = head.iter().map(txt).collect();
    let type_at = names.iter().position(|n| TYPE_HEAD.is_match(n));
    let mut out = Vec::new();
    for r in rows {
        let Some(day) = pv_day(cell(r, 0)) else { continue };
        let mut vals = Map::new();
        for (i, n) in names.iter().enumerate() {
            if let Some(x) = num(cell(r, i)).filter(|_| i > 0 && Some(i) != type_at && !n.is_empty()) {
                vals.insert(n.clone(), json!(x));
            }
        }
        let kind = type_at.map(|i| txt(cell(r, i))).unwrap_or_default();
        out.push(json!({ "month": format!("{}-01", &day[..7]), "provisional": PROVISIONAL.is_match(&kind), "values": vals }));
    }
    out
}

pub fn parse_pv_lines(values: &[Vec<Value>]) -> Vec<Value> {
    let Some((head, rows)) = values.split_first() else { return vec![] };
    let at = header(head, |h| SPACES.replace_all(&txt(h).to_uppercase(), " ").into_owned());
    let col = |r: &'_ [Value], name: &str| at.get(name).map(|i| cell(r, *i).clone()).unwrap_or(Value::Null);
    let mut out = Vec::new();
    for r in rows {
        let (contract_no, item_code) = (txt(&col(r, "CONTRACT NUMBER")).to_uppercase(), txt(&col(r, "ITEM CODE")).to_uppercase());
        if contract_no.is_empty() || item_code.is_empty() {
            continue;
        }
        let (mut factors, mut base_prices) = (Map::new(), Map::new());
        for f in PV_FAMILIES {
            if let Some(k) = num(&col(r, &format!("{f} FACTOR"))).filter(|k| *k != 0.0) {
                factors.insert(f.to_string(), json!(k));
            }
            if let Some(b) = num(&col(r, &format!("{f} FACTOR- PRICE ON BASE DATE"))) {
                base_prices.insert(f.to_string(), json!(b));
            }
        }
        let offer = col(r, "PV OFFER DATE");
        out.push(json!({
            "contractNo": contract_no, "itemCode": item_code,
            "lot": opt(&col(r, "LOT REVIEWED")).unwrap_or_else(|| "1st lot".into()),
            "offered": !NOT_OFFERED.is_match(&txt(&offer)) && pv_day(&offer).is_some(),
            "baseDate": pv_day(&col(r, "PV BASE DATE")),
            "basePrice": num(&col(r, "BASE PRICE/ PO PRICE WITHOUT FREIGHT/ GST")),
            "source": opt(&col(r, "IEEMA/ CACMAI")),
            "factors": factors, "basePrices": base_prices,
        }));
    }
    out
}

/// Section A of the rule map: ERP code, event and signed days (index date = event date + days).
pub fn parse_date_rules(values: &[Vec<Value>]) -> Vec<Value> {
    let rule = |r: &Vec<Value>| {
        let (code, days, event) = (txt(cell(r, 0)).to_uppercase(), num(cell(r, 5))?, txt(cell(r, 3)).to_lowercase());
        (PV_CODE.is_match(&code) && !event.is_empty()).then(|| json!({ "code": code, "event": event, "days": days }))
    };
    values.iter().filter_map(rule).collect()
}

pub async fn sync_pv_sheet(db: &Db, grids: &[Vec<Vec<Value>>]) -> Result<Out> {
    let grid = |i: usize| grids.get(i).map(Vec::as_slice).unwrap_or(&[]);
    let (index, lines, rules) = (parse_index(grid(0)), parse_pv_lines(grid(1)), parse_date_rules(grid(2)));
    if index.is_empty() || lines.is_empty() {
        bail!("Circulars: no PV index or contract rows read; the old copy is kept");
    }
    let provisional: Vec<J> = index.iter().filter(|m| m["provisional"] == true).map(|m| v(m["month"].clone())).collect();
    let out = vec![("months", v(index.len())), ("provisional", J::A(provisional)), ("lines", v(lines.len())), ("rules", v(rules.len()))];
    let value = json!({ "index": index, "lines": lines, "rules": rules });
    db.upsert(
        "settings",
        json!({ "key": PV_DATA_KEY }),
        json!({ "key": PV_DATA_KEY, "value": value, "description": "PV index, contract factors and date rules from the Circulars sheet", "updated_by": "sync" }),
        json!({ "value": value, "updated_by": "sync" }),
    )
    .await?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sale_bills_are_counted_all_and_built_only_for_known_contracts() {
        let tab = vec![
            vec![json!("sale_bill_number"), json!("contract_vrno"), json!("item_code"), json!("invoice_qty")],
            vec![json!("B1"), json!("c1"), json!("i"), json!("2")],
            vec![json!("B2"), json!("c2"), json!("i"), json!("3")],
            vec![json!("B3"), json!(""), json!("i"), json!("4")],
        ];
        let (mut read, mut all_read) = (0, 0);
        let kept = parse_sale_bills(&tab, |c| c == "C1", &mut read);
        let all = parse_sale_bills(&tab, |_| true, &mut all_read);
        assert_eq!((read, all_read, kept.len(), all.len()), (2, 2, 1, 2));
        assert_eq!(kept[0], all[0]);
        assert_eq!(kept[0]["contract_no"], "C1");
    }

    // expected texts: lib/sales/sync.ts run by node on the same rows
    #[test]
    fn bad_source_rows_fail_as_the_old_code_fails() {
        let at = "2026-12-17T00:00:00.000Z";
        let fails = |rows: Value| contract_lines(rows.as_array().unwrap(), &[], at).unwrap_err().to_string();
        assert_eq!(fails(json!([null])), "Cannot read properties of null (reading 'VRNO')");
        for bad in [json!(5), json!(true), json!(["a"])] {
            assert_eq!(fails(json!([{ "VRNO": bad }])), "(v ?? \"\").trim is not a function");
        }
        assert_eq!(fails(json!([{ "VRNO": "C1", "SLNO": "1", "ITEM_CODE": "I", "ACC_NAME": 7 }])), "(v ?? \"\").trim is not a function");
        // a row that is not an object, or is left out before its bad cell is read, does not fail
        assert!(contract_lines(json!(["abc", 5, [], { "VRNO": "C1", "ACC_NAME": 7 }]).as_array().unwrap(), &[], at).unwrap().is_empty());
        let one = |f: fn(&Value, &str) -> Line| f(&json!(null), at).unwrap_err().to_string();
        assert_eq!(one(mc_line), "Cannot read properties of null (reading 'VRNO')");
        assert_eq!(one(prod_order), "Cannot read properties of null (reading 'PORD_NO')");
        assert_eq!(one(offer), "Cannot read properties of null (reading 'OFFER_VRNO')");
        assert_eq!(one(request), "Cannot read properties of null (reading 'req_id')");
        assert_eq!(one(inspection), "Cannot read properties of null (reading 'INSPECTION_VRNO')");
    }

    // expected: Date.UTC(...) and billDay / sheetDay / parseIndex of lib/sales run by node
    #[test]
    fn days_out_of_the_four_digit_years_are_written_as_javascript_writes_them() {
        let utc = |y, m, d| iso(date_utc(y, m, d));
        let expect = [
            (utc(-1, 3, 1), "-000001-04-01T00:00:00.000Z"),
            (utc(100, 3, 1), "0100-04-01T00:00:00.000Z"),
            (utc(9999, 11, 31), "9999-12-31T00:00:00.000Z"),
            (utc(9999, 11, 32), "+010000-01-01T00:00:00.000Z"),
            (utc(10007, 5, 7), "+010007-06-07T00:00:00.000Z"),
            (utc(275760, 8, 13), "+275760-09-13T00:00:00.000Z"),
            (utc(275760, 8, 14), "Invalid Date"),
            (utc(-271821, 3, 20), "-271821-04-20T00:00:00.000Z"),
            (utc(-271821, 3, 19), "Invalid Date"),
            (utc(262144, 0, 1), "+262144-01-01T00:00:00.000Z"),
            (utc(-1000, 0, 1), "-001000-01-01T00:00:00.000Z"),
            (utc(1_000_000_000, 0, 1), "Invalid Date"),
        ];
        for (got, want) in expect {
            assert_eq!(got, json!(want));
        }
        let days = ["9999-99-99", "9999-12-99", "9999-12-32", "0000-01-01", "12-dec-9999", "40-dec-9999", "99/99/9999", "12/31/9999"];
        let bill: Vec<Value> = days.iter().map(|d| bill_day(&json!(d)).map(iso).unwrap_or(Value::Null)).collect();
        let day = |ms: &str| Some(json!(ms));
        let want: [Option<Value>; 8] = [day("+010007-06-07T00:00:00.000Z"), day("+010000-03-08T00:00:00.000Z"), day("+010000-01-01T00:00:00.000Z"), day("1900-01-01T00:00:00.000Z"), day("9999-12-12T00:00:00.000Z"), day("+010000-01-09T00:00:00.000Z"), None, None];
        assert_eq!(bill, want.map(|w| w.unwrap_or(Value::Null)));
        let pv: Vec<Option<String>> = days.iter().map(|d| pv_day(&json!(d))).collect();
        let pv: Vec<_> = pv.iter().map(|d| d.as_deref()).collect();
        assert_eq!(pv, [Some("+010007-06"), Some("+010000-03"), Some("+010000-01"), Some("1900-01-01"), Some("9999-12-12"), Some("+010000-01"), Some("+010007-06"), Some("9999-12-31")]);
        let index = parse_index(&[vec![json!("d"), json!("x")], vec![json!("9999-99-99"), json!(1)], vec![json!("31-dec-9999"), json!(2)], vec![json!("0000-01-01"), json!(3)]]);
        assert_eq!(index.iter().map(|m| m["month"].clone()).collect::<Vec<_>>(), [json!("+010007-01"), json!("9999-12-01"), json!("1900-01-01")]);
    }
}
