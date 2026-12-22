//! The transporter delivery Google Sheet -> deliveries: every one of its 39 columns, by position.
//! Updates the delivery each sheet row already has (matched on invoice, LR, item, drums, date): never inserts.
//! Rewritten from armouring-dashboard scripts/sync-delivery-sheet.ts (lib/logistics/delivery-sheet.ts, delivery-import.ts).
//! Checked against armouring commit 1bc8bba: none of these files changed since the rewrite.

use std::{collections::HashMap, sync::LazyLock};

use anyhow::{anyhow, bail, Result};
use job_base::{dry, js, json, say, Value};
use regex::Regex;
use serde_json::Map;

const SHEET_URL: &str = "https://docs.google.com/spreadsheets/d/19oxRDn6uiERIB97Jjz75aR2cEjzdWCFMWsnQJpDX2qg/export?format=csv&gid=0";

/// Header (white space collapsed, upper case) of each position -> the field it fills.
const COLUMNS: [(&str, &str); 39] = [
    ("EXTRA CHARGES", "extraCharges"), ("DI NO", "diNo"), ("INVOICE NO", "invoiceNo"), ("DATE", "date"), ("BUYER NAME", "buyerName"),
    ("TRANSPORTER NAME", "transporterName"), ("TRUCK NUMBER", "truckNumber"), ("DRIVER CONTACT NO", "driverContactNo"), ("LR. NO", "lrNo"),
    ("FREIGHT ORDER", "freightOrder"), ("TO PLACE NAME", "toPlaceName"), ("ADDRESS", "address"), ("ITEM NAME", "itemName"), ("DRUM QTY", "drumQty"),
    ("DELIVERY STATUS", "statusText"), ("REMARKS", "remarks"), ("DELIVERY REMARKS", "deliveryRemarks"), ("VEHICLE REACHED DATE", "vehicleReachedDate"),
    ("DELIVERY DATE", "deliveryDate"), ("NO. OF DAYS DETAIN", "detainDays"), ("APPROVED BY", "approvedBy"), ("RATE PER DAY/ PER DRUM/PER VEHICLE", "rate"),
    ("TOTAL AMOUNT", "totalAmount"), ("REMARKS", "rateRemarks"), ("REMARK 2", "remark2"), ("BILL NO", "billNo"), ("BILL DTD", "billDate"),
    ("AMOUNT", "billAmount"), ("PAID", "paid"), ("", "paidNote"), ("TRANSPORTER BILL NUMBER", "transporterBillNo"), ("DATE OF SUBMIT", "submittedOn"),
    ("HANDOVER TO", "handoverTo"), ("REMARKS", "handoverRemarks"), ("HANDOVER FOR BILL BOOKING", "handoverForBooking"), ("RECEIVED REMARKS", "receivedRemarks"),
    ("A/C VOUCHER NO", "voucherNo"), ("A/C VRDATE", "voucherDate"), ("FILE NO", "fileNo"),
];

/// The sheet columns stored as written, with the database column each fills.
const EXTRA: [(&str, &str); 22] = [
    ("extraCharges", "extra_charges"), ("statusText", "status_text"), ("detainDays", "detain_days"), ("approvedBy", "approved_by"), ("rate", "rate"),
    ("totalAmount", "total_amount"), ("rateRemarks", "rate_remarks"), ("remark2", "remark2"), ("billNo", "bill_no"), ("billDate", "bill_date"),
    ("billAmount", "bill_amount"), ("paid", "paid"), ("paidNote", "paid_note"), ("transporterBillNo", "transporter_bill_no"), ("submittedOn", "submitted_on"),
    ("handoverTo", "handover_to"), ("handoverRemarks", "handover_remarks"), ("handoverForBooking", "handover_for_booking"), ("receivedRemarks", "received_remarks"),
    ("voucherNo", "voucher_no"), ("voucherDate", "voucher_date"), ("fileNo", "file_no"),
];

const MONTHS: [&str; 12] = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// JavaScript's \d and /i are ASCII only: (?-u). Its \s is Unicode, as Rust's default.
static ISO_DAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?-u:\d){4}-(?-u:\d){2}-(?-u:\d){2}$").unwrap());
static NAMED_DAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^((?-u:\d){1,2})[-/ ]([A-Za-z]{3})[-/ ]((?-u:\d){2}|(?-u:\d){4})$").unwrap());
static NUMBER_DAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^((?-u:\d){1,2})[-/.]((?-u:\d){1,2})[-/.]((?-u:\d){4})$").unwrap());
static NOS_SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\s,/@]+").unwrap());
static DRUMS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*((?-u:\d)+)\s*(DRUMS?(?-u:\b).*)?$").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());

/// RFC 4180: quoted cells may hold commas, quotes ("") and line breaks.
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let c: Vec<char> = text.chars().collect();
    let (mut rows, mut row, mut cell, mut q) = (Vec::new(), Vec::new(), String::new(), false);
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if q {
            if ch == '"' && c.get(i + 1) == Some(&'"') {
                cell.push('"');
                i += 1;
            } else if ch == '"' {
                q = false;
            } else {
                cell.push(ch);
            }
        } else if ch == '"' {
            q = true;
        } else if ch == ',' {
            row.push(std::mem::take(&mut cell));
        } else if ch == '\n' || ch == '\r' {
            if ch == '\r' && c.get(i + 1) == Some(&'\n') {
                i += 1;
            }
            row.push(std::mem::take(&mut cell));
            rows.push(std::mem::take(&mut row));
        } else {
            cell.push(ch);
        }
        i += 1;
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

fn norm(h: &str) -> String {
    js::trim(&SPACES.replace_all(h, " ")).to_uppercase()
}

/// The data rows as field -> text, or why the sheet's layout is not the one expected.
fn sheet_rows(rows: &[Vec<String>]) -> Result<Vec<HashMap<&'static str, String>>, String> {
    let at = rows.iter().position(|r| r.iter().any(|c| norm(c) == "INVOICE NO")).ok_or("No header row with INVOICE NO.")?;
    let head: Vec<String> = rows[at].iter().map(|c| norm(c)).collect();
    let expected = &COLUMNS;
    if let Some(moved) = expected.iter().enumerate().position(|(i, (h, _))| head.get(i).map(String::as_str) != Some(*h)) {
        return Err(format!("Column {} is \"{}\", expected \"{}\".", moved + 1, head.get(moved).map(String::as_str).unwrap_or("undefined"), expected[moved].0));
    }
    let cell = |r: &Vec<String>, i: usize| js::trim(r.get(i).map(String::as_str).unwrap_or("")).to_string();
    Ok(rows[at + 1..].iter().filter(|r| !cell(r, 2).is_empty()).map(|r| expected.iter().enumerate().map(|(i, (_, f))| (*f, cell(r, i))).collect()).collect())
}

/// "11-Jan-22", "18-05-2026", "18/05/2026", "2026-05-18" -> "2026-05-18"; anything else -> None.
/// A day past the month's end rolls over as V8's `new Date("2026-04-31T00:00:00Z")` did when the old script stored it
/// ("31/04/2026" -> "2026-05-01"); a day or month V8 rejects is None.
fn day(v: Option<&str>) -> Option<String> {
    let s = sheet_day(v)?;
    let (y, m, d): (i32, u32, u64) = (s[..4].parse().ok()?, s[5..7].parse().ok()?, s[8..].parse().ok()?);
    let first = chrono::NaiveDate::from_ymd_opt(y, m, 1).filter(|_| (1..=31).contains(&d))?;
    Some(first.checked_add_days(chrono::Days::new(d - 1))?.to_string())
}

fn sheet_day(v: Option<&str>) -> Option<String> {
    let s = js::trim(v.unwrap_or(""));
    if ISO_DAY.is_match(s) {
        return Some(s.to_string());
    }
    if let Some(m) = NAMED_DAY.captures(s) {
        if let Some(month) = MONTHS.iter().position(|x| *x == m[2].to_uppercase()) {
            let year = if m[3].len() == 2 { format!("20{}", &m[3]) } else { m[3].to_string() };
            return Some(format!("{year}-{:02}-{:02}", month + 1, m[1].parse::<u32>().ok()?));
        }
    }
    let m = NUMBER_DAY.captures(s)?;
    let (d, mo): (u32, u32) = (m[1].parse().ok()?, m[2].parse().ok()?);
    ((1..=12).contains(&mo) && (1..=31).contains(&d)).then(|| format!("{}-{mo:02}-{d:02}", &m[3]))
}

/// Document nos in one cell ("LP22Y-00082 LP22Y-00084"), upper case; "0" and "-" are none.
fn nos(v: Option<&str>) -> Vec<String> {
    let upper = v.unwrap_or("").to_uppercase();
    NOS_SPLIT.split(&upper).filter(|x| !x.is_empty() && *x != "0" && *x != "-").map(str::to_owned).collect()
}

/// "20 DRUMS", "08 DRUM", "4" -> the count; a date-looking or empty cell -> None.
fn drums(v: Option<&str>) -> Option<f64> {
    DRUMS.captures(v.unwrap_or("")).map(|m| js::to_number(&m[1]))
}

fn text(v: Option<&str>) -> Option<String> {
    let s = js::trim(v.unwrap_or(""));
    (!s.is_empty() && s != "-").then(|| s.to_string())
}

/// One sheet row as our fields: the document nos it names, its transporter, the base columns and the extra ones.
struct SheetRow {
    invoice_nos: Vec<String>,
    di_nos: Vec<String>,
    fo_nos: Vec<String>,
    transporter: Option<String>,
    /// database column -> value, as the old `row` minus store remarks / store other (not in the sheet: kept as entered)
    base: Map<String, Value>,
    extra: Map<String, Value>,
    match_key: String,
}

fn from_sheet(r: &HashMap<&'static str, String>) -> SheetRow {
    let get = |f: &str| r.get(f).map(String::as_str);
    let (inv, di, fo) = (nos(get("invoiceNo")), nos(get("diNo")), nos(get("freightOrder")));
    let odd = |raw: Option<&str>, label: &str| text(raw).filter(|_| day(raw).is_none()).map(|t| format!("{label}: {t}"));
    // The sheet has no deliveryStatus column (its status column is stored as statusText), so status is always "pending", as in the old script.
    let notes: Vec<String> = [
        (inv.len() > 1).then(|| format!("Invoices: {}", inv.join(" "))),
        (fo.len() > 1).then(|| format!("FOs: {}", fo.join(" "))),
        text(get("drumQty")).filter(|_| drums(get("drumQty")).is_none()).map(|t| format!("Qty: {t}")),
        odd(get("deliveryDate"), "Delivery date"),
        odd(get("vehicleReachedDate"), "Vehicle reached"),
    ]
    .into_iter()
    .flatten()
    .collect();
    let remarks: Vec<String> = [text(get("remarks")), Some(notes.join("; ")).filter(|s| !s.is_empty())].into_iter().flatten().collect();
    let invoice_date = day(get("date"));
    let date = |d: Option<String>| d.map(|d| json!(format!("{d}T00:00:00.000Z"))).unwrap_or(Value::Null);

    let (invoice_no, lr_no, item_name, drum_count) = (inv.first().cloned(), text(get("lrNo")), text(get("itemName")), drums(get("drumQty")));
    // lib/logistics/delivery-sheet.ts matchKey: invoice, LR, item, drums and date, upper case
    let match_key = [invoice_no.clone(), lr_no.clone(), item_name.clone(), drum_count.map(js::num_str), invoice_date.clone()].map(|v| v.unwrap_or_default().to_uppercase()).join("|");

    let mut base = Map::new();
    base.insert("invoice_no".into(), json!(invoice_no));
    base.insert("di_no".into(), json!(di.first()));
    base.insert("fo_no".into(), json!(fo.first()));
    base.insert("invoice_date".into(), date(invoice_date));
    base.insert("buyer_name".into(), json!(text(get("buyerName"))));
    base.insert("item_name".into(), json!(item_name));
    base.insert("drums".into(), json!(drum_count));
    base.insert("truck_no".into(), json!(text(get("truckNumber"))));
    base.insert("driver_phone".into(), json!(text(get("driverContactNo"))));
    base.insert("lr_no".into(), json!(lr_no));
    base.insert("to_place".into(), json!(text(get("toPlaceName"))));
    base.insert("address".into(), json!(text(get("address"))));
    base.insert("status".into(), json!("pending"));
    base.insert("vehicle_reached_on".into(), date(day(get("vehicleReachedDate"))));
    base.insert("delivered_on".into(), date(day(get("deliveryDate"))));
    base.insert("remarks".into(), json!(Some(remarks.join(" | ")).filter(|s| !s.is_empty())));
    base.insert("delivery_remarks".into(), json!(text(get("deliveryRemarks"))));
    let extra = EXTRA.iter().map(|(f, col)| (col.to_string(), json!(get(f).filter(|v| !v.is_empty() && *v != "-")))).collect();
    let transporter = text(get("transporterName")).map(|t| SPACES.replace_all(&t, " ").to_uppercase());
    SheetRow { invoice_nos: inv, di_nos: di, fo_nos: fo, transporter, base, extra, match_key }
}

/// Each value once, in first-seen order: `[...new Set(xs.filter(Boolean))]`.
fn uniq<'a>(xs: impl Iterator<Item = &'a String>) -> Vec<&'a String> {
    let mut seen = std::collections::HashSet::new();
    xs.filter(|x| !x.is_empty() && seen.insert(*x)).collect()
}

async fn job() -> Result<bool> {
    let db = armouring_common::db().await?;
    let res = job_base::http().get(SHEET_URL).send().await?;
    if !res.status().is_success() {
        bail!("Sheet: HTTP {}", res.status().as_u16());
    }
    let rows = sheet_rows(&parse_csv(&res.text().await?)).map_err(|e| anyhow!("Sheet layout: {e}"))?;
    let sheet: Vec<SheetRow> = rows.iter().map(from_sheet).collect();

    let have = db.rows(&format!("select id, invoice_no, lr_no, item_name, drums, invoice_date from {}", db.t("deliveries")), &[]).await?;
    // match key -> the ids of the deliveries that have it, lowest first; each sheet row takes the next one
    let mut queue: HashMap<String, std::collections::VecDeque<i64>> = HashMap::new();
    for d in &have {
        let key = ["invoice_no", "lr_no", "item_name", "drums", "invoice_date"].map(|c| js::text(&d[c]).to_uppercase()).join("|");
        queue.entry(key).or_default().push_back(d["id"].as_i64().ok_or_else(|| anyhow!("a delivery has no id"))?);
    }
    for q in queue.values_mut() {
        q.make_contiguous().sort();
    }
    let matched: Vec<(&SheetRow, Option<i64>)> = sheet.iter().map(|s| (s, queue.get_mut(&s.match_key).and_then(|q| q.pop_front()))).collect();
    let unmatched: Vec<&SheetRow> = matched.iter().filter(|(_, id)| id.is_none()).map(|(s, _)| *s).collect();
    say!(json!({ "sheetRows": sheet.len(), "deliveries": have.len(), "matched": matched.len() - unmatched.len(), "unmatched": unmatched.len(),
        "deliveriesNotInSheet": queue.values().map(|q| q.len()).sum::<usize>() }));
    for u in unmatched.iter().take(20) {
        say!("  not matched:", u.match_key);
    }

    // A new DI / invoice / FO no gets its row first, so the delivery's link to it holds.
    let seen = |nos: Vec<&String>, col: &str| nos.into_iter().map(|n| json!({ col: n })).collect::<Vec<_>>();
    db.create_many("dispatch_instructions", seen(uniq(sheet.iter().flat_map(|s| &s.di_nos)), "di_no"), true).await?;
    db.create_many("invoices", seen(uniq(sheet.iter().flat_map(|s| &s.invoice_nos)), "invoice_no"), true).await?;
    db.create_many("freight_orders", seen(uniq(sheet.iter().flat_map(|s| &s.fo_nos)), "fo_no"), true).await?;
    db.create_many("transporters", seen(uniq(sheet.iter().filter_map(|s| s.transporter.as_ref())), "name"), true).await?;
    let tid: HashMap<String, Value> = db.rows(&format!("select id, name from {}", db.t("transporters")), &[]).await?.into_iter().map(|t| (js::text(&t["name"]), t["id"].clone())).collect();

    let now = js::now_iso();
    let updates: Vec<(i64, &SheetRow)> = matched.iter().filter_map(|(s, id)| Some(((*id)?, *s))).collect();
    // 500 rows a statement: one round trip per row took over 20 minutes to the remote database, and the connection died first.
    for (n, chunk) in updates.chunks(500).enumerate() {
        if n % 4 == 0 {
            say!(format!("  updated {} / {}", n * 500, updates.len()));
        }
        let rows = chunk
            .iter()
            .map(|(id, s)| {
                let mut data = s.base.clone();
                data.extend(s.extra.clone());
                data.insert("transporter_id".into(), s.transporter.as_ref().and_then(|t| tid.get(t)).cloned().unwrap_or(Value::Null));
                data.insert("synced_at".into(), json!(now));
                (json!(id), Value::Object(data))
            })
            .collect();
        db.update_batch("deliveries", "id", rows).await?;
    }

    // Transporters no delivery points to any more are removed.
    let orphans = format!("from {} t where not exists (select 1 from {} d where d.transporter_id = t.id)", db.t("transporters"), db.t("deliveries"));
    let line = json!({ "op": "delete", "table": "transporters", "where": { "deliveries": { "none": {} } } });
    let mut gone = db.exec_as(line, &format!("delete {orphans}"), &[]).await?;
    if dry() {
        gone = db.one(&format!("select count(*) as n {orphans}"), &[]).await?.and_then(|r| r["n"].as_u64()).unwrap_or(0);
    }
    let transporters = db.count("transporters", &json!({})).await?;
    say!(format!("\n{{\"updated\":{},\"transportersRemoved\":{gone},\"transporters\":{transporters}}}", updates.len()));
    Ok(true)
}

#[tokio::main]
async fn main() {
    job_base::run(job()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_are_read_as_the_old_script_read_them() {
        assert_eq!(day(Some("11-Jan-22")).as_deref(), Some("2022-01-11"));
        assert_eq!(day(Some("18/05/2026")).as_deref(), Some("2026-05-18"));
        assert_eq!(day(Some(" 2026-05-18 ")).as_deref(), Some("2026-05-18"));
        assert_eq!(day(Some("40/13/2026")), None);
        assert_eq!(day(Some("31/04/2026")).as_deref(), Some("2026-05-01"));
        assert_eq!(day(Some("30-Feb-26")).as_deref(), Some("2026-03-02"));
        assert_eq!(day(Some("2024-02-30")).as_deref(), Some("2024-03-01"));
        assert_eq!(day(Some("2026-13-01")), None);
        assert_eq!(day(Some("99-Jan-22")), None);
        assert_eq!(nos(Some("lp22y-00082 LP22Y-00084/0,-")), ["LP22Y-00082", "LP22Y-00084"]);
        assert_eq!(drums(Some("08 DRUM")), Some(8.0));
        assert_eq!(drums(Some("20 drums approx")), Some(20.0));
        assert_eq!(drums(Some("18-05-2026")), None);
        assert_eq!(text(Some(" - ")), None);
    }

    #[test]
    fn csv_and_layout() {
        let rows = parse_csv("a,\"b,\"\"c\"\"\nd\",e\r\nf");
        assert_eq!(rows, vec![vec!["a".to_string(), "b,\"c\"\nd".into(), "e".into()], vec!["f".to_string()]]);
        assert_eq!(sheet_rows(&rows).unwrap_err(), "No header row with INVOICE NO.");
    }
}
