//! The Club & Run working sheet's lots and its Strip-Wire Count tab, and Kharagpur's core transfers, all read from
//! Google Sheets (read only): lib/dhulagori/lot-sheet.ts, order-parts.ts (`orderParts`, `splitOrders` for lot totals), kgp-transfers.ts, and
//! `lotTotals` of lib/club/club.ts.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{anyhow, bail, Result};
use job_base::{js, json, Db, Value};
use regex::Regex;

use crate::{
    rules::HT_RULES,
    util::{cmp16, group_by, mx, r3, re, rei, truthy},
};

/// Settings key of the lots last read from the A5 sheet.
pub const PP_HT_LOTS: &str = "pp_ht_lots";
pub const PP_KGP_TRANSFERS: &str = "pp_kgp_transfers";
/// The ERP dump sheet (TENDER_DUMP) and its tab.
const ERP_DUMP_SHEET: &str = "1N0JX5fOqta71lKGA99iOz9OZ66MtQOn7dlGxhqtzR4w";
const STOCK_TRANSFER_TAB: &str = "STOCK TRANSFER";

static LOT: LazyLock<Regex> = LazyLock::new(|| rei(r"^PL-?\s*(\d+)$"));
/// "P126Y-01037 (part 2)": a part of an order split over lots (B9).
static PART: LazyLock<Regex> = LazyLock::new(|| rei(r"\s*\(part\s*(\d+)\)\s*$"));
/// The km column of the "Lot Orders" tab: a part's share of the order (B9).
static KM_HEAD: LazyLock<Regex> = LazyLock::new(|| rei("armouring balance"));
static APP_LOT: LazyLock<Regex> = LazyLock::new(|| re(r"^PL-\d+$"));
static CORE_INSULATED: LazyLock<Regex> = LazyLock::new(|| rei("CORE INSULATED"));
static ITEM_HEAD: LazyLock<Regex> = LazyLock::new(|| rei("^item$"));
static COUNT_HEAD: LazyLock<Regex> = LazyLock::new(|| rei(r"no\.?\s*of\s*(strips|wires)|count"));
static SIZE_HEAD: LazyLock<Regex> = LazyLock::new(|| rei("size"));
static NORMAL_HEAD: LazyLock<Regex> = LazyLock::new(|| rei("normal|general"));
static IS_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"\bIS\b"));
static SIZE_TEXT: LazyLock<Regex> = LazyLock::new(|| re(r"(\d+(?:\.\d+)?)(?:\s*(?:[*xX]|×)\s*(\d+(?:\.\d+)?))?"));

fn sheet() -> &'static Value {
    &HT_RULES["lotSheet"]
}

fn cell(v: &Value) -> String {
    crate::util::text(v)
}

/// A sheet cell that may not be there: `String(row[i] ?? "").trim()`.
fn at(row: &[Value], i: usize) -> String {
    row.get(i).map(cell).unwrap_or_default()
}

fn ticked(v: Option<&Value>) -> bool {
    let Some(v) = v else { return false };
    let c = cell(v);
    v == &Value::Bool(true) || ["TRUE", "YES", "Y", "APPROVED"].iter().any(|w| c.eq_ignore_ascii_case(w)) || ["✓", "✔", "☑"].contains(&c.as_str())
}

/// The first PL-nn cell of a row: ("PL-07", 7).
fn lot_of(row: &[Value]) -> Option<(String, f64)> {
    row.iter().find_map(|v| LOT.captures(&cell(v)).map(|m| (format!("PL-{:0>2}", &m[1]), js::to_number(&m[1]))))
}

/// A sheet order or lot order: lib/dhulagori/ht-plan.ts PlanMeta.
#[derive(Clone, Debug)]
pub struct Meta {
    pub prod_order: String,
    pub lot_no: Option<String>,
    pub run_order_in_lot: Option<f64>,
    /// Only when the order is split over lots (B9); a part numbered 0 counts as none, as in the old code's tests.
    pub part: Option<f64>,
    pub part_km: Option<f64>,
}

impl Meta {
    /// From the stored sheet ({ prodOrder, lotNo, runOrderInLot, part?, partKm? }).
    pub fn from_sheet(v: &Value) -> Meta {
        Meta { prod_order: js::text(&v["prodOrder"]), lot_no: v["lotNo"].as_str().map(str::to_owned), run_order_in_lot: v["runOrderInLot"].as_f64(), part: v["part"].as_f64().filter(|p| *p != 0.0 && !p.is_nan()), part_km: v["partKm"].as_f64() }
    }

    /// `m.lotNo` when it is there and not "".
    pub fn lot(&self) -> Option<&str> {
        self.lot_no.as_deref().filter(|l| !l.is_empty())
    }
}

/// sizeText: "2.50 mm" -> "2.5"; "4 x 0.80" -> "4×0.8"; blank or no figure -> None.
pub fn size_text(v: Option<&Value>) -> Option<String> {
    let c = v.map(cell).unwrap_or_default();
    let m = SIZE_TEXT.captures(&c)?;
    Some([m.get(1), m.get(2)].into_iter().flatten().map(|g| js::num_str(js::to_number(g.as_str()))).collect::<Vec<_>>().join("×"))
}

/// parseStripWire (P13, MD 17-Dec-26): the Strip-Wire Count tab, columns found by their header: the item ("Item"), the
/// count ("No. of strips / wires ..."), the Normal size and the IS size. Returns the stored { counts, sizes }.
pub fn parse_strip_wire(rows: &[Vec<Value>]) -> Value {
    let (mut counts, mut sizes) = (serde_json::Map::new(), serde_json::Map::new());
    if let Some(hi) = rows.iter().position(|r| r.iter().any(|v| ITEM_HEAD.is_match(&cell(v)))) {
        let head: Vec<String> = rows[hi].iter().map(cell).collect();
        let col = |f: &dyn Fn(&str) -> bool| head.iter().position(|h| f(h));
        let item = col(&|h| ITEM_HEAD.is_match(h)).unwrap_or(0);
        let count = col(&|h| COUNT_HEAD.is_match(h) && !SIZE_HEAD.is_match(h));
        let normal = col(&|h| SIZE_HEAD.is_match(h) && NORMAL_HEAD.is_match(h));
        let is = col(&|h| SIZE_HEAD.is_match(h) && IS_HEAD.is_match(h));
        for r in &rows[hi + 1..] {
            let name = at(r, item);
            if name.is_empty() {
                continue;
            }
            let n = count.map(|c| js::to_number(&at(r, c))).unwrap_or(f64::NAN);
            if n.is_finite() && n.trunc() == n && n > 0.0 && !counts.contains_key(&name) {
                counts.insert(name.clone(), json!(n));
            }
            let (normal, is) = (normal.and_then(|c| size_text(r.get(c))), is.and_then(|c| size_text(r.get(c))));
            if (normal.is_some() || is.is_some()) && !sizes.contains_key(&name) {
                sizes.insert(name, json!({ "normal": normal, "is": is }));
            }
        }
    }
    json!({ "counts": counts, "sizes": sizes })
}

/// parseLotSheet: the lots and their orders from the two tabs, by cell value, not by header. Returns the stored
/// shape: (lots, orders, skipped).
pub fn parse_lot_sheet(lot_rows: &[Vec<Value>], order_rows: &[Vec<Value>], series: &str) -> (Vec<Value>, Vec<Value>, Vec<Value>) {
    // Column K, counted from A.
    let approved_col = sheet()["approvedColumn"].as_str().and_then(|c| c.to_uppercase().encode_utf16().next()).map(|c| c as i64 - 65).unwrap_or(-1);
    let mut lots: Vec<(String, f64, bool)> = Vec::new();
    for r in lot_rows {
        if let Some((lot_no, n)) = lot_of(r) {
            if !lots.iter().any(|l| l.0 == lot_no) {
                lots.push((lot_no, n, ticked(usize::try_from(approved_col).ok().and_then(|i| r.get(i)))));
            }
        }
    }
    let order = rei(&format!(r"^{series}-\d+$"));
    let (mut orders, mut skipped, mut seen, mut in_lot) = (Vec::new(), Vec::new(), HashSet::new(), HashMap::<String, f64>::new());
    let km_col = order_rows.iter().find_map(|r| r.iter().position(|v| KM_HEAD.is_match(&cell(v))));
    for (i, r) in order_rows.iter().enumerate() {
        let Some((lot_no, _)) = lot_of(r) else { continue };
        let Some(raw) = r.iter().map(cell).find(|v| order.is_match(&PART.replace(v, ""))) else {
            skipped.push(json!(format!("Row {}: {lot_no} without a {series} production order", i + 1)));
            continue;
        };
        let po = PART.replace(&raw, "").to_uppercase();
        let part = PART.captures(&raw).map(|m| m[1].to_string());
        let key = part.as_ref().map(|p| format!("{po}|{p}")).unwrap_or_else(|| po.clone());
        if seen.contains(&key) || (part.is_none() && seen.contains(&format!("{po}|*"))) {
            skipped.push(json!(format!("Row {}: {po} is in a lot already", i + 1)));
            continue;
        }
        seen.insert(key);
        seen.insert(format!("{po}|*"));
        let n = in_lot.entry(lot_no.clone()).or_insert(0.0);
        *n += 1.0;
        let mut o = json!({ "prodOrder": po, "lotNo": lot_no, "runOrderInLot": *n });
        if let Some(p) = part {
            let km = km_col.map(|c| js::to_number(&at(r, c))).filter(|km| km.is_finite());
            o["part"] = json!(js::to_number(&p));
            o["partKm"] = json!(km);
        }
        orders.push(o);
        if !lots.iter().any(|l| l.0 == lot_no) {
            skipped.push(json!(format!("Row {}: {lot_no} is not on the \"{}\" tab", i + 1, js::text(&sheet()["lotsTab"]))));
        }
    }
    lots.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    (lots.into_iter().map(|(lot_no, n, approved)| json!({ "lotNo": lot_no, "runOrder": n, "approvedByMd": approved })).collect(), orders, skipped)
}

/// Several ranges of one sheet, as lib/sheets/client.ts batchGet.
async fn batch_get(id: &str, ranges: &[&str]) -> Result<Vec<Vec<Vec<Value>>>> {
    armouring_common::sheets().await?.batch_get(id, ranges).await
}

/// `(e as Error).message.slice(0, 300)`.
fn message(e: &anyhow::Error) -> String {
    e.to_string().chars().take(300).collect()
}

fn list(v: &Value) -> Value {
    if v.is_null() {
        json!([])
    } else {
        v.clone()
    }
}

fn count(v: &Value) -> usize {
    v.as_array().map(Vec::len).unwrap_or(0)
}

/// syncLotSheet: reads the sheet and stores it; on a failed read the lots read last stay, with the error.
pub async fn sync_lot_sheet(db: &Db, series: &str) -> Result<Value> {
    let now = js::now_iso();
    let prev = crate::setting(db, PP_HT_LOTS).await?.unwrap_or_default();
    let (lots_tab, orders_tab, sw_tab, id) = (js::text(&sheet()["lotsTab"]), js::text(&sheet()["ordersTab"]), js::text(&sheet()["stripWireTab"]), js::text(&sheet()["id"]));
    // A missing Strip-Wire Count tab fails the whole read, as in the old code: the lots read last stay.
    let value = match batch_get(&id, &[&format!("'{lots_tab}'!A1:Z500"), &format!("'{orders_tab}'!A1:Z3000"), &format!("'{sw_tab}'!A1:Z500")]).await {
        Ok(tabs) => {
            let none = Vec::new();
            let (lots, orders, skipped) = parse_lot_sheet(tabs.first().unwrap_or(&none), tabs.get(1).unwrap_or(&none), series);
            json!({ "readAt": now, "lots": lots, "orders": orders, "skipped": skipped, "lastError": null, "lastTry": now, "stripWire": parse_strip_wire(tabs.get(2).unwrap_or(&none)) })
        }
        Err(e) => {
            let mut v = json!({ "readAt": prev["readAt"], "lots": list(&prev["lots"]), "orders": list(&prev["orders"]), "skipped": list(&prev["skipped"]), "lastError": message(&e), "lastTry": now });
            // `stripWire: prev?.stripWire`: left out when the last read had none
            if let Some(sw) = prev.get("stripWire") {
                v["stripWire"] = sw.clone();
            }
            v
        }
    };
    let description = format!("Poly Park lots read from the Club & Run working sheet (A5, read only): {}", js::text(&sheet()["title"]));
    db.upsert("settings", json!({ "key": PP_HT_LOTS }), json!({ "key": PP_HT_LOTS, "value": value, "description": description, "updated_by": "sync" }), json!({ "value": value, "updated_by": "sync" })).await?;
    let approved = value["lots"].as_array().map(|l| l.iter().filter(|l| truthy(&l["approvedByMd"])).count()).unwrap_or(0);
    Ok(json!({ "lots": count(&value["lots"]), "approved": approved, "orders": count(&value["orders"]), "skipped": count(&value["skipped"]), "error": value["lastError"] }))
}

/// One part of an order the sheet splits over lots, with its share (0-1) of the order.
struct OrderPart {
    lot_no: String,
    share: f64,
}

/// orderParts: the parts of every order the sheet splits over lots.
fn order_parts(sheet_orders: &[Meta]) -> HashMap<String, Vec<OrderPart>> {
    let mut out = HashMap::new();
    for (po, ms) in group_by(sheet_orders.iter().filter(|m| m.part.is_some() && m.lot().is_some()), |m| m.prod_order.clone()) {
        let mut parts = ms;
        parts.sort_by(|a, b| a.part.partial_cmp(&b.part).unwrap_or(std::cmp::Ordering::Equal));
        let km = |m: &Meta| mx(0.0, m.part_km.unwrap_or(0.0));
        let total = parts.iter().fold(0.0, |s, m| s + km(m));
        let n = parts.len() as f64;
        out.insert(po, parts.iter().map(|m| OrderPart { lot_no: m.lot().unwrap_or_default().to_string(), share: if total > 0.0 { km(m) / total } else { 1.0 / n } }).collect());
    }
    out
}

/// storePpLotTotals (B9): the calculated lot columns (orders, balance to finish, conductor and insulation pending) with
/// every order the sheet splits over lots counted part by part, each part in its own lot with its share.
pub async fn store_pp_lot_totals(db: &Db, sheet_orders: &[Value]) -> Result<()> {
    const BAL: [&str; 3] = ["finish_bal_km", "conductor_bal_core_km", "insulation_bal_core_km"];
    let orders = db.rows(&format!("select prod_order, lot_no, pending_from, {} from {}", BAL.join(", "), db.t("kgp_orders")), &[]).await?;
    let lots = db.rows(&format!("select lot_no, approved_by_md, sent_to_plant, status from {}", db.t("kgp_lots")), &[]).await?;
    let parts = order_parts(&sheet_orders.iter().map(Meta::from_sheet).collect::<Vec<_>>());
    // splitOrders: (lot, pending from, the three balances) of every order, a split order once per part
    let mut rows: Vec<(Value, &Value, [Option<f64>; 3])> = Vec::new();
    for o in &orders {
        let bal = BAL.map(|f| o[f].as_f64());
        match parts.get(&js::text(&o["prod_order"])).filter(|ps| !ps.is_empty()) {
            None => rows.push((o["lot_no"].clone(), &o["pending_from"], bal)),
            Some(ps) => rows.extend(ps.iter().map(|p| (json!(p.lot_no), &o["pending_from"], bal.map(|v| v.map(|v| r3(v * p.share)))))),
        }
    }
    // lotTotals, and Closed once an approved lot sent to the plant has nothing left
    for l in &lots {
        let mine: Vec<_> = rows.iter().filter(|o| o.0 == l["lot_no"]).collect();
        let sum = |f: usize| r3(mine.iter().fold(0.0, |a, o| a + o.2[f].unwrap_or(0.0)));
        let mut data = json!({ "orders": mine.len(), "balance_km": sum(0), "conductor_pending_core_km": sum(1), "insulation_pending_core_km": sum(2) });
        let done = !mine.is_empty() && mine.iter().all(|o| *o.1 == "Done");
        if done && truthy(&l["approved_by_md"]) && truthy(&l["sent_to_plant"]) && l["status"] == "Approved" {
            data["status"] = json!("Closed");
        }
        db.update("kgp_lots", json!({ "lot_no": l["lot_no"] }), data).await?;
    }
    Ok(())
}

/// mirrorSheetLots: the sheet's lots into the plant's Club & Run tables (kgp_lots, kgp_orders.lot_no). Approval is the
/// MD's tick, copied as is. Only orders already in the app are placed; every change is logged in club_changes.
pub async fn mirror_sheet_lots(db: &Db, sheet_value: &Value) -> Result<()> {
    let by = "sheet import";
    let all_orders: &[Value] = sheet_value["orders"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let sheet_lots: &[Value] = sheet_value["lots"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let lots = db.rows(&format!("select * from {}", db.t("kgp_lots")), &[]).await?;
    let orders = db.rows(&format!("select prod_order, lot_no, run_order_in_lot from {}", db.t("kgp_orders")), &[]).await?;
    // The app's tables hold one lot per order: a split order (B9) is placed with its first part there.
    let mut first = HashSet::new();
    let sheet_orders: Vec<Meta> = all_orders.iter().map(Meta::from_sheet).filter(|o| first.insert(o.prod_order.clone())).collect();
    let lot_now: HashMap<String, &Value> = lots.iter().map(|l| (js::text(&l["lot_no"]), l)).collect();
    let order_now: HashMap<String, &Value> = orders.iter().map(|o| (js::text(&o["prod_order"]), o)).collect();
    let mut placed: HashMap<&str, i64> = HashMap::new();
    for o in sheet_orders.iter().filter(|o| order_now.contains_key(&o.prod_order)) {
        *placed.entry(o.lot_no.as_deref().unwrap_or("")).or_default() += 1;
    }
    let mut log: Vec<Value> = Vec::new();
    let change = |tbl: &str, key: &str, field: &str, old: Value, new: Value| json!({ "by": by, "tbl": tbl, "key": key, "field": field, "old_value": old, "new_value": new });
    crate::tx(db, async {
        for l in sheet_lots {
            let lot_no = js::text(&l["lotNo"]);
            let approved = truthy(&l["approvedByMd"]);
            let status = if approved { "Approved" } else { "Proposed" };
            let n = placed.get(lot_no.as_str()).copied().unwrap_or(0);
            let data = json!({ "run_order": l["runOrder"], "approved_by_md": l["approvedByMd"], "status": status, "orders": n });
            match lot_now.get(&lot_no) {
                None => {
                    let mut row = data;
                    row["lot_no"] = json!(lot_no);
                    row["remarks"] = json!(format!("From the Club & Run working sheet ({})", js::text(&sheet()["title"])));
                    db.create("kgp_lots", row).await?;
                    log.push(change("lot", &lot_no, "created", Value::Null, json!(status)));
                }
                Some(was) => {
                    let approval_changed = was["approved_by_md"] != l["approvedByMd"];
                    if was["run_order"].as_f64() != l["runOrder"].as_f64() || approval_changed || was["orders"].as_f64() != Some(n as f64) {
                        db.update("kgp_lots", json!({ "lot_no": lot_no }), data).await?;
                        if approval_changed {
                            log.push(change("lot", &lot_no, "approvedByMd", json!(js::text(&was["approved_by_md"])), json!(js::text(&l["approvedByMd"]))));
                        }
                    }
                }
            }
        }
        for o in &sheet_orders {
            let Some(was) = order_now.get(&o.prod_order) else { continue };
            let was_lot = was["lot_no"].as_str();
            if was_lot == o.lot_no.as_deref() && was["run_order_in_lot"].as_f64() == o.run_order_in_lot {
                continue;
            }
            db.update("kgp_orders", json!({ "prod_order": o.prod_order }), json!({ "lot_no": o.lot_no, "run_order_in_lot": o.run_order_in_lot })).await?;
            if was_lot != o.lot_no.as_deref() {
                log.push(change("order", &o.prod_order, "lotNo", json!(was_lot), json!(o.lot_no)));
            }
        }
        // Rule 8 (MD 15-Dec-26): an app lot no longer on the sheet and holding no order is removed (logged).
        let on_sheet: HashSet<String> = sheet_lots.iter().map(|l| js::text(&l["lotNo"])).collect();
        let held: HashSet<String> = db.rows(&format!("select lot_no from {} where lot_no is not null", db.t("kgp_orders")), &[]).await?.iter().map(|o| js::text(&o["lot_no"])).collect();
        let gone: Vec<String> = lots.iter().map(|l| js::text(&l["lot_no"])).filter(|l| APP_LOT.is_match(l) && !on_sheet.contains(l) && !held.contains(l)).collect();
        if !gone.is_empty() {
            db.delete_many("kgp_lots", json!({ "lot_no": { "in": gone } })).await?;
            log.extend(gone.iter().map(|key| change("lot", key, "removed", json!("lot"), json!("not on the lot sheet any more (merged or renumbered)"))));
        }
        if !log.is_empty() {
            db.create_many("club_changes", log, false).await?;
        }
        store_pp_lot_totals(db, all_orders).await
    })
    .await
}

/// Sheets gives a date as a serial number, or text such as "11-dec-2026".
fn iso_date(v: Option<&Value>) -> Result<String> {
    let v = v.unwrap_or(&Value::Null);
    if let Some(serial) = v.as_f64() {
        // new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10)
        let ms = -2_209_161_600_000.0 + serial * 864e5;
        return chrono::DateTime::from_timestamp_millis(ms.trunc() as i64).filter(|_| ms.abs() <= 8.64e15).map(|t| t.format("%Y-%m-%d").to_string()).ok_or_else(|| anyhow!("Invalid time value"));
    }
    let c = cell(v);
    Ok(text_date(&c).unwrap_or(c))
}

static NAMED: LazyLock<Regex> = LazyLock::new(|| rei(r"^(\d{1,2})[- ]([a-z]{3,9})[- ,]+(\d{2}|\d{4})$"));
static NAME_FIRST: LazyLock<Regex> = LazyLock::new(|| rei(r"^([a-z]{3,9})[- ]+(\d{1,2})[- ,]+(\d{4})$"));
static ISO: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$"));
static MONTH_FIRST: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$"));

/// Day text as `new Date(text + " UTC")` reads it, for the day texts a sheet holds.
// shortcut: V8's free-form date reader is not rebuilt; read are "11-dec-2026", "11 Dec 2026", "Dec 11, 2026", "11-dec-26",
// "2026-12-11", "2026/12/11" and month-first "12/11/2026" (checked against Node 22). Any other text (a time after the
// day, a year below 100 in four digits) is kept as it is, where V8 might still have read a date.
fn text_date(s: &str) -> Option<String> {
    const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let month = |name: &str| MON.iter().position(|m| name.to_lowercase().starts_with(m)).map(|i| i as u32 + 1); // V8 reads a month by its first three letters
    let year = |y: &str| y.parse::<i32>().ok().map(|n| if y.len() == 2 { n + if n < 50 { 2000 } else { 1900 } } else { n });
    let (y, m, d): (i32, u32, u32) = if let Some(c) = NAMED.captures(s) {
        (year(&c[3])?, month(&c[2])?, c[1].parse().ok()?)
    } else if let Some(c) = NAME_FIRST.captures(s) {
        (c[3].parse().ok()?, month(&c[1])?, c[2].parse().ok()?)
    } else if let Some(c) = ISO.captures(s) {
        (c[1].parse().ok()?, c[2].parse().ok()?, c[3].parse().ok()?)
    } else {
        let c = MONTH_FIRST.captures(s)?;
        (c[3].parse().ok()?, c[1].parse().ok()?, c[2].parse().ok()?)
    };
    // a day past the month's end runs into the next month, as in V8
    crate::util::day_iso(&format!("{y:04}-{m:02}-{d:02}")).map(|t| t[..10].to_string())
}

/// parseTransfers: per HT core item, core km sent from Kharagpur to Poly Park, and the latest challan. In the order
/// the items first came.
pub fn parse_transfers(rows: &[Vec<Value>]) -> Result<Vec<(String, Value)>> {
    // Columns of the tab as checked on 12-Dec-26 (header row 1).
    const COL: [&str; 6] = ["Voucher No.", "Voucher Date", "Item Name", "From Place", "To Place", "Qty Issued"];
    let head: Vec<String> = rows.first().map(|r| r.iter().map(cell).collect()).unwrap_or_default();
    let found: Vec<Option<usize>> = COL.iter().map(|h| head.iter().position(|c| c == h)).collect();
    let missing: Vec<&str> = COL.iter().zip(&found).filter(|(_, i)| i.is_none()).map(|(h, _)| *h).collect();
    if !missing.is_empty() {
        bail!("{STOCK_TRANSFER_TAB}: column not found: {}", missing.join(", "));
    }
    let [voucher, date, item, from, to, qty] = [0, 1, 2, 3, 4, 5].map(|i| found[i].unwrap_or(0));
    let mut out: Vec<(String, f64, f64, String, String)> = Vec::new(); // item, km, rows, last voucher, last date
    for r in rows.iter().skip(1) {
        if at(r, from).to_uppercase() != "KHA" || at(r, to).to_uppercase() != "DHU" {
            continue;
        }
        let name = at(r, item);
        if !CORE_INSULATED.is_match(&name) {
            continue;
        }
        let km = r.get(qty).map(js::number).unwrap_or(f64::NAN);
        if !km.is_finite() || km <= 0.0 {
            continue;
        }
        let day = iso_date(r.get(date))?;
        let i = out.iter().position(|e| e.0 == name).unwrap_or_else(|| {
            out.push((name.clone(), 0.0, 0.0, at(r, voucher), day.clone()));
            out.len() - 1
        });
        let e = &mut out[i];
        e.1 = r3(e.1 + km);
        e.2 += 1.0;
        if cmp16(&day, &e.4).is_ge() {
            (e.3, e.4) = (at(r, voucher), day);
        }
    }
    Ok(out.into_iter().map(|(item, km, rows, voucher, date)| (item, json!({ "km": km, "rows": rows, "last": { "voucher": voucher, "date": date } }))).collect())
}

/// syncKgpTransfers: reads the tab and stores it; on a failed read the transfers read last stay, with the error.
pub async fn sync_kgp_transfers(db: &Db) -> Result<Value> {
    let now = js::now_iso();
    let prev = crate::setting(db, PP_KGP_TRANSFERS).await?.unwrap_or_default();
    let read = match batch_get(ERP_DUMP_SHEET, &[&format!("'{STOCK_TRANSFER_TAB}'!A1:P")]).await {
        Ok(tabs) => parse_transfers(tabs.first().map(Vec::as_slice).unwrap_or(&[])),
        Err(e) => Err(e),
    };
    // (item, km) in the order JavaScript walks the stored object, for the sum below
    let (value, kms): (Value, Vec<f64>) = match read {
        Ok(items) => {
            let kms = items.iter().map(|(_, e)| e["km"].as_f64().unwrap_or(f64::NAN)).collect();
            (json!({ "readAt": now, "items": items.into_iter().collect::<serde_json::Map<_, _>>(), "lastError": null, "lastTry": now }), kms)
        }
        Err(e) => {
            let items = if prev["items"].is_null() { json!({}) } else { prev["items"].clone() };
            let mut keys: Vec<(&String, &Value)> = items.as_object().map(|m| m.iter().collect()).unwrap_or_default();
            keys.sort_by(|a, b| a.0.len().cmp(&b.0.len()).then(a.0.cmp(b.0))); // the order jsonb keeps keys in
            let kms = keys.iter().map(|(_, e)| e["km"].as_f64().unwrap_or(f64::NAN)).collect();
            (json!({ "readAt": prev["readAt"], "items": items, "lastError": message(&e), "lastTry": now }), kms)
        }
    };
    db.upsert(
        "settings",
        json!({ "key": PP_KGP_TRANSFERS }),
        json!({ "key": PP_KGP_TRANSFERS, "value": value, "description": "Kharagpur HT core sent to Poly Park (ERP STOCK TRANSFER, KHA → DHU, per core item)", "updated_by": "sync" }),
        json!({ "value": value, "updated_by": "sync" }),
    )
    .await?;
    Ok(json!({ "items": kms.len(), "km": crate::util::jn(js::round(kms.iter().fold(0.0, |s, km| s + km))), "error": value["lastError"] }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(v: Value) -> Vec<Vec<Value>> {
        serde_json::from_value(v).unwrap()
    }

    // Expected values: the old parseLotSheet (lib/dhulagori/lot-sheet.ts) run in Node on the same two tabs.
    #[test]
    fn lot_sheet_is_read_as_the_old_code_reads_it() {
        let lot_rows = grid(json!([
            ["Lot", "x"], ["PL-2", "a", "", "", "", "", "", "", "", "", true], [" pl 03 ", "", "", "", "", "", "", "", "", "", "yes"], ["PL-01", "", "", "", "", "", "", "", "", "", "No"],
            ["PL-2", "dup", "", "", "", "", "", "", "", "", false], ["PL-10"], [12, "PL-7", "", "", "", "", "", "", "", "", "✔"], ["PL-x"]
        ]));
        let order_rows = grid(json!([
            ["Lot", "Order", "Cable", "Armouring balance (km)"], ["PL-01", "P126Y-00001", "c", 5], ["PL-01", "p126y-00002 (part 1)", "c", "12.5"], ["PL-2", "P126Y-00002 (Part 2)", "c", ""],
            ["PL-2", "P126Y-00002 (part 2)", "c", 3], ["PL-03", "nothing here"], ["PL-9", "P126Y-00003", "c", "x"], ["PL-01", "P126Y-00001"], ["PL-10", "P126Y-00004 (part 3)", "c", "abc"],
            ["no lot", "P126Y-00005"], ["PL-10", "P126Y-00004", "c", 1], ["PL-7", "P126Y-00006 (part 0)", "c", 2], ["PL-7", "P726Y-00006"]
        ]));
        let (lots, orders, skipped) = parse_lot_sheet(&lot_rows, &order_rows, "P126Y");
        let old = json!({"lots":[{"lotNo":"PL-01","runOrder":1,"approvedByMd":false},{"lotNo":"PL-02","runOrder":2,"approvedByMd":true},{"lotNo":"PL-03","runOrder":3,"approvedByMd":true},{"lotNo":"PL-07","runOrder":7,"approvedByMd":true},{"lotNo":"PL-10","runOrder":10,"approvedByMd":false}],"orders":[{"prodOrder":"P126Y-00001","lotNo":"PL-01","runOrderInLot":1},{"prodOrder":"P126Y-00002","lotNo":"PL-01","runOrderInLot":2,"part":1,"partKm":12.5},{"prodOrder":"P126Y-00002","lotNo":"PL-02","runOrderInLot":1,"part":2,"partKm":0},{"prodOrder":"P126Y-00003","lotNo":"PL-09","runOrderInLot":1},{"prodOrder":"P126Y-00004","lotNo":"PL-10","runOrderInLot":1,"part":3,"partKm":null},{"prodOrder":"P126Y-00006","lotNo":"PL-07","runOrderInLot":1,"part":0,"partKm":2}],"skipped":["Row 5: P126Y-00002 is in a lot already","Row 6: PL-03 without a P126Y production order","Row 7: PL-09 is not on the \"Lots (Armour-wise)\" tab","Row 8: P126Y-00001 is in a lot already","Row 11: P126Y-00004 is in a lot already","Row 13: PL-07 without a P126Y production order"]});
        assert_eq!(job_base::db::whole_numbers(&json!({ "lots": lots, "orders": orders, "skipped": skipped })), old);
    }

    // Expected values: the old parseTransfers (lib/dhulagori/kgp-transfers.ts) run in Node on the same rows.
    #[test]
    fn transfers_are_read_as_the_old_code_reads_it() {
        let rows = grid(json!([
            [" Voucher No. ", "Voucher Date", "Item Name", "From Place", "To Place", "Qty Issued", "x"],
            ["V1", 46366, "300 SQ MM CORE INSULATED HT 11KV", "kha", "DHU ", 1.2345],
            ["V2", "11-dec-2026", "300 SQ MM CORE INSULATED HT 11KV", "KHA", "DHU", "2.5"],
            ["V3", 46360.75, "300 SQ MM CORE INSULATED HT 11KV", "KHA", "DHU", 1],
            ["V4", 46366, "ARMOURED CABLE", "KHA", "DHU", 9],
            ["V5", 46366, "400 core insulated", "DHU", "KHA", 9],
            ["V6", "sometime", "400 core insulated", "KHA", "DHU", "0.0004"],
            ["V7", 46366, "400 core insulated", "KHA", "DHU", "-1"],
            ["V8", 46366, "400 core insulated", "KHA", "DHU", "abc"],
            ["V9", 46366, "400 core insulated", "KHA", "DHU"],
            ["V10", "2026-12-01", "400 core insulated", "KHA", "DHU", 3]
        ]));
        let got: serde_json::Map<String, Value> = parse_transfers(&rows).unwrap().into_iter().collect();
        let old = json!({"300 SQ MM CORE INSULATED HT 11KV":{"km":4.735,"rows":3,"last":{"voucher":"V2","date":"2026-12-11"}},"400 core insulated":{"km":3,"rows":2,"last":{"voucher":"V6","date":"sometime"}}});
        assert_eq!(job_base::db::whole_numbers(&Value::Object(got)), old);
        assert_eq!(parse_transfers(&grid(json!([["Voucher No.", "Item Name", "From Place"]]))).unwrap_err().to_string(), "STOCK TRANSFER: column not found: Voucher Date, To Place, Qty Issued");
        assert_eq!(parse_transfers(&[]).unwrap_err().to_string(), "STOCK TRANSFER: column not found: Voucher No., Voucher Date, Item Name, From Place, To Place, Qty Issued");
    }

    // Expected values: new Date(`${text} UTC`) in Node 22, as lib/dhulagori/kgp-transfers.ts isoDate reads a day (text kept when Invalid Date).
    #[test]
    fn day_texts_are_read_as_v8_reads_them() {
        for (text, want) in [
            ("11-dec-2026", "2026-12-11"),
            ("11 Dec 2026", "2026-12-11"),
            ("2026-12-11", "2026-12-11"),
            ("12/11/2026", "2026-12-11"),
            ("December 11, 2026", "2026-12-11"),
            ("11-December-2026", "2026-12-11"),
            ("Dec 11 2026", "2026-12-11"),
            ("2026/12/11", "2026-12-11"),
            ("11.12.2026", "2026-11-12"),
            ("11-12-2026", "2026-11-12"),
            ("31-feb-2026", "2026-03-03"),
            ("2026-02-30", "2026-03-02"),
            ("2026-02-32", "2026-02-32"),
            ("2026-13-01", "2026-13-01"),
            ("13/11/2026", "13/11/2026"),
            ("2/30/2026", "2026-03-02"),
            ("x", "x"),
            ("11-dec-26", "2026-12-11"),
            ("1-Sept-2026", "2026-09-01"),
            ("11 dec, 2026", "2026-12-11"),
            ("0-dec-2026", "0-dec-2026"),
            ("32-dec-2026", "32-dec-2026"),
            ("11-decx-2026", "2026-12-11"),
            ("11-foo-2026", "11-foo-2026"),
            ("2026-12-1", "2026-12-01"),
            ("00/01/2026", "00/01/2026"),
            ("12/31/2026", "2026-12-31"),
            ("11-DEC-2026", "2026-12-11"),
            ("11-dec,2026", "2026-12-11"),
        ] {
            assert_eq!(iso_date(Some(&json!(text))).unwrap(), want, "{text}");
        }
        assert_eq!(iso_date(Some(&json!(46366))).unwrap(), "2026-12-10");
    }
}
