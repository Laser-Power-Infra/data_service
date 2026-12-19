//! The factory side of the chain: the item master, the Spooling Production Log sheet, the MC-stage BOMs and the
//! FIFO stage costs. Rewritten from lib/factory/items.ts, spool-lots.ts, bobbin-status.ts, bobbin-log.ts, entry.ts
//! (relinkBobbins, bobbinLots), mc-bom-sync.ts, bom-check.ts (bomChanges), cost-sync.ts and fifo.ts.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{bail, Result};
use armouring_common::sfg;
use job_base::{js, json, Db, Value};
use regex::Regex;

use crate::util::{cell, date_utc, day_ms, int, iso, iso_text, num, opt, re, row_has, serial_day, txt, v, Ms, Ordered, Out, JS_SPACE};

// ---- lib/factory/items.ts ----

/// Capital goods, services and scrap are never received as material.
const SKIP_GROUPS: [&str; 3] = ["CAPITALS", "SERVICES", "SCRAP & WASTAGE"];

/// `r.COL?.trim() || null`: a cell that is not text fails there, as does a null row.
fn trimmed(r: &Value, col: &str) -> Result<Option<String>> {
    row_has(r, col)?;
    match &r[col] {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(js::trim(s).to_string()).filter(|s| !s.is_empty())),
        _ => bail!("r.{col}?.trim is not a function"),
    }
}

/// The ERP item master (PPT_ITEM_MAST) into one plant's factory_items, replaced whole.
pub async fn sync_items(db: &Db) -> Result<usize> {
    let items = {
        let rows = crate::read(sfg::ITEM_TABLE, &["IC", "NAME", "L2", "UM", "L3"]).await?;
        let mut items = Ordered::new();
        for r in &rows {
            let Some(code) = trimmed(r, "IC")? else { continue };
            let Some(name) = trimmed(r, "NAME")? else { continue };
            if SKIP_GROUPS.contains(&sfg::text(r, "L2").unwrap_or_default().as_str()) {
                continue;
            }
            items.set(code.clone(), json!({ "code": code, "name": name, "unit": trimmed(r, "UM")?, "grp": trimmed(r, "L3")? }));
        }
        items.values()
    }; // the raw rows are dropped here, before the writes
    if items.is_empty() {
        bail!("The item master came back empty; kept the last copy");
    }
    let n = items.len();
    crate::tx(db, async {
        db.delete_many("factory_items", json!({})).await?;
        db.create_many("factory_items", items, false).await
    })
    .await?;
    Ok(n)
}

// ---- the "Spooling Production Log" sheet: lib/factory/spool-lots.ts, bobbin-status.ts, bobbin-log.ts ----

pub const SPOOLING_LOG_ID: &str = "1Kog4-rI6ACEiLiw9lzMOhVfg5s1SGmUz516LjYLSkp0";
const SPOOLING_LOG_NAME: &str = "Spooling Production Log";
pub const PLANNING_RANGE: &str = "'Production Planning'!A1:X300";
pub const STATUS_RANGES: [&str; 2] = ["'Bobbin Status'!A2:E1000", "'Bobbin Status'!G2:L20"];
pub const BOBBIN_LOG_RANGE: &str = "'Bobbin Log'!A2:N";
/// This sheet plans Armouring 5's bobbins.
const MACHINE: &str = "ARM5";

static PROD_ORDER: LazyLock<Regex> = LazyLock::new(|| re(r"\bP(\d{3})Y\s*(?u:[-–])?\s*(\d{5})\b", true));
static TICKED: LazyLock<Regex> = LazyLock::new(|| re("^(true|yes|y|done|complete(d)?)$", true));
static STRIP: LazyLock<Regex> = LazyLock::new(|| re("strip", true));
static WIRE: LazyLock<Regex> = LazyLock::new(|| re("wire", true));
static LOT_SPLIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("[,;/{JS_SPACE}]+")).expect("regex"));
static LOT_NO_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"lot\s*no", true));
static COMPLETE: LazyLock<Regex> = LazyLock::new(|| re("^complete", true));
static YMD: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{4})-(\d{1,2})-(\d{1,2})$", false));
static DMY: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$", false));
static STATUS_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"bobbin\s*status", true));
static CLOCK: LazyLock<Regex> = LazyLock::new(|| re(r"^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(AM|PM)?$", true));
static NO_LOT: LazyLock<Regex> = LazyLock::new(|| re(r"^(free\s*lot|not\s*applicable|n/?a|-)$", true));

/// Production order nos written in cells, as the ERP writes them (P726Y-00300); "p726y 00300" is read the same.
pub fn prod_orders_in(cells: &[Value]) -> BTreeSet<String> {
    cells.iter().flat_map(|c| PROD_ORDER.captures_iter(&js::text(c)).map(|m| format!("P{}Y-{}", &m[1], &m[2])).collect::<Vec<_>>()).collect()
}

fn ticked(x: &Value) -> bool {
    *x == Value::Bool(true) || TICKED.is_match(&txt(x))
}

/// `r.slice(from, to)`.
fn slice(r: &[Value], from: usize, to: usize) -> &[Value] {
    &r[from.min(r.len())..to.min(r.len())]
}

/// A Sheets serial day, or a typed 07-12-2026 / 07/12/2026 / 2026-12-07.
pub fn sheet_day(x: &Value) -> Option<Ms> {
    if let Some(ms) = serial_day(x) {
        return Some(ms);
    }
    let s = txt(x);
    if let Some(m) = YMD.captures(&s) {
        return Some(date_utc(int(&m[1]), int(&m[2]) - 1, int(&m[3])));
    }
    let m = DMY.captures(&s)?;
    Some(date_utc(if m[3].len() == 2 { 2000 + int(&m[3]) } else { int(&m[3]) }, int(&m[2]) - 1, int(&m[1])))
}

/// Columns: plan rows A plan date … H lot nos, K mark complete; lot block M lot no, N plan date, O location, P cable
/// item, Q size, R spool length, S spools required, T spools produced, U balance, V status, W manual complete,
/// X priority. Header rows and rows whose M is not a lot no. are skipped. A repeated lot no keeps its last row.
pub fn parse_spool_lots(rows: &[Vec<Value>]) -> Vec<Value> {
    let mut closed_by_plan = HashSet::new();
    let mut plan_orders: HashMap<String, Vec<String>> = HashMap::new(); // lot no -> production orders on the plan rows that list it
    for r in rows {
        let orders = prod_orders_in(slice(r, 0, 11));
        for l in LOT_SPLIT.split(&txt(cell(r, 7))).filter(|l| !l.is_empty()).map(str::to_uppercase) {
            if ticked(cell(r, 10)) {
                closed_by_plan.insert(l.clone());
            }
            plan_orders.entry(l).or_default().extend(orders.iter().cloned());
        }
    }
    let mut out = Ordered::new();
    for r in rows {
        let lot_no = txt(cell(r, 12)).to_uppercase();
        let Some(needed) = num(cell(r, 18)) else { continue };
        if lot_no.is_empty() || LOT_NO_HEAD.is_match(&lot_no) {
            continue;
        }
        let (size, cable) = (opt(cell(r, 16)), opt(cell(r, 15)));
        let both = format!("{} {}", size.as_deref().unwrap_or(""), cable.as_deref().unwrap_or(""));
        let armour_type = if STRIP.is_match(&both) { Some("Strip") } else { WIRE.is_match(&both).then_some("Wire") };
        let mut orders = prod_orders_in(slice(r, 12, 24));
        orders.extend(plan_orders.get(&lot_no).cloned().unwrap_or_default());
        let lot = json!({
            "lot_no": lot_no, "machine_code": MACHINE, "cable_item": cable, "armour_type": armour_type, "armour_size": size,
            "bobbins_needed": js::round(needed),
            "bobbins_wound": js::round(num(cell(r, 19)).unwrap_or(0.0)),
            "approved": true, // a lot in the sheet's lot block was raised by the planner
            "completed": COMPLETE.is_match(&txt(cell(r, 21))) || ticked(cell(r, 22)) || closed_by_plan.contains(&lot_no),
            "priority": num(cell(r, 23)).map(js::round),
            "prod_orders": orders,
        });
        out.set(lot_no, lot);
    }
    out.values()
}

/// Replaces the lots table with the sheet's lot block.
pub async fn sync_spool_lots(db: &Db, rows: &[Vec<Value>]) -> Result<Out> {
    let lots = parse_spool_lots(rows);
    if lots.is_empty() {
        bail!("\"{SPOOLING_LOG_NAME}\" › Production Planning has no lots; kept the last copy");
    }
    let (n, open) = (lots.len(), lots.iter().filter(|l| l["completed"] == false).count());
    crate::tx(db, async {
        db.delete_many("lots", json!({})).await?;
        db.create_many("lots", lots, false).await
    })
    .await?;
    Ok(vec![("lots", v(n)), ("open", v(open))])
}

fn rounded(x: &Value) -> Option<f64> {
    num(x).map(js::round)
}

/// A Sl, B bobbin status, C item, D no. of bobbins, E date. Rows without a date (not yet dated by n8n) or a count are
/// skipped; repeats add up.
pub fn parse_bobbin_status(rows: &[Vec<Value>]) -> Vec<Value> {
    let mut out: Ordered<(Ms, String, String, f64)> = Ordered::new();
    for r in rows {
        let (Some(date), state, Some(count)) = (sheet_day(cell(r, 4)), txt(cell(r, 1)), rounded(cell(r, 3))) else { continue };
        if state.is_empty() || STATUS_HEAD.is_match(&state) {
            continue;
        }
        let item = txt(cell(r, 2));
        out.slot(&format!("{}|{}|{item}", iso_text(date), state.to_lowercase()), || (date, state, item, 0.0)).3 += count;
    }
    out.values().into_iter().map(|(date, state, item, count)| json!({ "date": iso(date), "state": state, "item": item, "count": count })).collect()
}

/// G date, H total counted, I owned, J difference; K owned-from date, L bobbins owned. Returns (checks, owned).
pub fn parse_owned(rows: &[Vec<Value>]) -> (Vec<Value>, Vec<Value>) {
    let (mut checks, mut owned) = (Ordered::new(), Ordered::new());
    for r in rows {
        if let Some(d) = sheet_day(cell(r, 0)) {
            checks.set(iso_text(d), json!({ "date": iso(d), "total_counted": rounded(cell(r, 1)), "owned": rounded(cell(r, 2)), "difference": rounded(cell(r, 3)) }));
        }
        if let (Some(from), Some(n)) = (sheet_day(cell(r, 4)), rounded(cell(r, 5))) {
            owned.set(iso_text(from), json!({ "from_date": iso(from), "owned": n }));
        }
    }
    (checks.values(), owned.values())
}

/// Counts: the dates read are replaced, older dates kept. Owned and the count check: replaced as a whole.
pub async fn sync_bobbin_status(db: &Db, grids: &[Vec<Vec<Value>>]) -> Result<Out> {
    let grid = |i: usize| grids.get(i).map(Vec::as_slice).unwrap_or(&[]);
    let status = parse_bobbin_status(grid(0));
    let (checks, owned) = parse_owned(grid(1));
    if status.is_empty() && owned.is_empty() {
        bail!("\"{SPOOLING_LOG_NAME}\" › Bobbin Status came back empty; kept the last copy");
    }
    let mut dates: Vec<Value> = Vec::new();
    for s in &status {
        if !dates.contains(&s["date"]) {
            dates.push(s["date"].clone());
        }
    }
    let out = vec![("statusRows", v(status.len())), ("days", v(dates.len())), ("owned", v(owned.len())), ("checks", v(checks.len()))];
    crate::tx(db, async {
        if !status.is_empty() {
            db.delete_many("bobbin_status", json!({ "date": { "in": dates } })).await?;
            db.create_many("bobbin_status", status, false).await?;
        }
        if !owned.is_empty() {
            db.delete_many("bobbins_owned", json!({})).await?;
            db.create_many("bobbins_owned", owned, false).await?;
        }
        if !checks.is_empty() {
            db.delete_many("bobbin_count_check", json!({})).await?;
            db.create_many("bobbin_count_check", checks, false).await?;
        }
        Ok(())
    })
    .await?;
    Ok(out)
}

/// Off time as HH:MM: a Sheets time fraction (or date-time serial), or typed "14:05" / "2:05 PM".
pub fn clock(x: &Value) -> String {
    if let Some(n) = x.as_f64().filter(|_| x.is_number()) {
        let mins = js::round((n - n.floor()) * 24.0 * 60.0) % (24.0 * 60.0);
        return format!("{:02}:{:02}", (mins / 60.0).floor() as i64, (mins % 60.0) as i64);
    }
    let s = txt(x);
    let Some(m) = CLOCK.captures(&s) else { return s };
    let (mut h, half) = (int(&m[1]), m.get(3).map(|a| a.as_str().to_uppercase()));
    if half.as_deref() == Some("PM") && h < 12 {
        h += 12;
    }
    if half.as_deref() == Some("AM") && h == 12 {
        h = 0;
    }
    format!("{h:02}:{}", &m[2])
}

/// Columns: A date, B shift, C spooling machine, D operator, E off time, F bobbin no., G lot no., H item, I rotations,
/// J length m, K remarks, L item if no lot, M weight kg, N shift code. Rows without a date or bobbin no. are skipped;
/// a repeated (date, shift, bobbin, off time) keeps its last row. Returns each row with its date.
pub fn parse_bobbin_log(rows: &[Vec<Value>]) -> Vec<(Ms, Value)> {
    let or = |a: String, b: &dyn Fn() -> String| if a.is_empty() { b() } else { a };
    let mut out = Ordered::new();
    for r in rows {
        let (Some(date), bobbin_no) = (sheet_day(cell(r, 0)), txt(cell(r, 5)).to_uppercase()) else { continue };
        if bobbin_no.is_empty() {
            continue;
        }
        let shift = or(or(txt(cell(r, 1)), &|| txt(cell(r, 13))), &|| "-".into());
        let off_time = or(clock(cell(r, 4)), &|| "-".into());
        // "FREE LOT", "Not applicable" and blanks are no lot
        let lot_no = opt(cell(r, 6)).filter(|s| !NO_LOT.is_match(s));
        let row = json!({
            "date": iso(date), "shift": shift, "bobbin_no": bobbin_no, "off_time": off_time,
            "spooling_machine": opt(cell(r, 2)), "operator": opt(cell(r, 3)), "lot_no": lot_no,
            "item": opt(cell(r, 7)).or_else(|| opt(cell(r, 11))),
            "turns": rounded(cell(r, 8)), "length_m": num(cell(r, 9)), "weight_kg": num(cell(r, 12)),
        });
        out.set(format!("{}|{shift}|{bobbin_no}|{off_time}", iso_text(date)), (date, row));
    }
    out.values()
}

/// Copies the sheet into bobbin_log: rows from the earliest date read onwards are replaced; older rows are kept.
pub async fn sync_bobbin_log(db: &Db, grid: &[Vec<Value>]) -> Result<Out> {
    let rows = parse_bobbin_log(grid);
    if rows.is_empty() {
        bail!("\"{SPOOLING_LOG_NAME}\" › Bobbin Log came back empty; kept the last copy");
    }
    let from = rows.iter().map(|(d, _)| *d).fold(f64::INFINITY, f64::min);
    let (n, with_lot) = (rows.len(), rows.iter().filter(|(_, r)| !r["lot_no"].is_null()).count());
    let data: Vec<Value> = rows.into_iter().map(|(_, r)| r).collect();
    crate::tx(db, async {
        db.delete_many("bobbin_log", json!({ "date": { "gte": iso(from) } })).await?;
        db.create_many("bobbin_log", data, true).await
    })
    .await?;
    Ok(vec![("rows", v(n)), ("withLot", v(with_lot)), ("from", v(&iso_text(from)[..10]))])
}

// ---- lib/factory/entry.ts ----

/// Looks up the lot of every coil bobbin that has none yet: its latest Bobbin Log row (latest day, then off time)
/// that names a lot. Returns how many were linked.
pub async fn relink_bobbins(db: &Db) -> Result<usize> {
    let open = db.rows(&format!("select id, bobbin_no from {} where lot_no is null", db.t("coil_bobbins")), &[]).await?;
    if open.is_empty() {
        return Ok(0);
    }
    let nos: Vec<Value> = open.iter().map(|b| b["bobbin_no"].clone()).collect();
    // Prisma's `in` with mode "insensitive" compares lower(column) with the lowered values.
    let sql = format!("select bobbin_no, lot_no from {} where lower(bobbin_no) in (select lower(x) from jsonb_array_elements_text($1::jsonb) x) and lot_no is not null order by date desc, off_time desc", db.t("bobbin_log"));
    let mut lots: HashMap<String, Value> = HashMap::new();
    for r in db.rows(&sql, &[Value::Array(nos)]).await? {
        lots.entry(r["bobbin_no"].as_str().unwrap_or("").to_uppercase()).or_insert(r["lot_no"].clone());
    }
    let mut found = 0;
    for b in &open {
        if let Some(lot) = lots.get(&b["bobbin_no"].as_str().unwrap_or("").to_uppercase()) {
            db.update("coil_bobbins", json!({ "id": b["id"] }), json!({ "lot_no": lot })).await?;
            found += 1;
        }
    }
    Ok(found)
}

// ---- lib/factory/mc-bom-sync.ts and bom-check.ts ----

/// `String(v ?? "").trim()` of a source cell.
fn t(r: &Value, col: &str) -> Result<String> {
    row_has(r, col)?;
    Ok(txt(&r[col]))
}

/// What changed in the MC-stage BOM between two syncs: the BOM itself, the drum, or the packing length.
pub fn bom_changes(before: &[Value], after: &[Value]) -> Vec<Value> {
    let key = |b: &Value| format!("{}|{}", b["contract_no"].as_str().unwrap_or(""), b["item_code"].as_str().unwrap_or(""));
    let old: HashMap<String, &Value> = before.iter().map(|b| (key(b), b)).collect();
    let mut out = Vec::new();
    for n in after {
        let Some(o) = old.get(&key(n)) else { continue };
        let mut change = |field: &str, was: Value, now: Value| out.push(json!({ "contract_no": n["contract_no"], "item_code": n["item_code"], "field": field, "old_value": was, "new_value": now }));
        if o["bom_id"] != n["bom_id"] {
            change("bom", o["bom_id"].clone(), n["bom_id"].clone());
        }
        if o["drum_code"].as_str().unwrap_or("") != n["drum_code"].as_str().unwrap_or("") {
            change("drum", o["drum_code"].clone(), n["drum_code"].clone());
        }
        // as numbers: the database gives 100 where the sheet's text gives 100.0
        let (was, now) = (o["packing_m"].as_f64(), n["packing_m"].as_f64());
        if was != now {
            change("packing", json!(was.map(js::num_str)), json!(now.map(js::num_str)));
        }
    }
    out
}

/// Copies the BOM fixed at MC stage (load_bom_data), the non-chain -> chain BOM map (load_mrp_prod_bom) and the
/// non-chain BOMs' raw materials (oracle_bom_rm_master). Logs every change of BOM, drum or packing length.
pub async fn sync_mc_boms(db: &Db) -> Result<Out> {
    // Each table is parsed as soon as it is read and dropped. The old code read the three, checked them for empty, asked the
    // database for the known contracts and then parsed data, map and rm: so the known contracts are asked for first but their
    // error, like every parse error, is held back until the point where the old code would have raised it.
    let known = crate::known_contracts(db).await;
    let data = crate::read("load_bom_data", &["contract_no", "item_code", "bom_id", "drum_code", "drum_name", "packing_leanth"]).await?;
    let n_data = data.len();
    let after = (|| {
        let none = HashSet::new();
        let known = known.as_ref().unwrap_or(&none); // if it failed, its error is raised before this result is looked at
        let mut rows = Ordered::new();
        for r in &data {
            let (contract_no, item_code, bom_id) = (t(r, "contract_no")?.to_uppercase(), t(r, "item_code")?.to_uppercase(), t(r, "bom_id")?);
            if !known.contains(&contract_no) || item_code.is_empty() || bom_id.is_empty() {
                continue;
            }
            let row = json!({ "contract_no": contract_no, "item_code": item_code, "bom_id": bom_id, "drum_code": opt(&r["drum_code"]), "drum_name": opt(&r["drum_name"]), "packing_m": num(&r["packing_leanth"]) });
            rows.set(format!("{contract_no}|{item_code}"), row);
        }
        Ok::<_, anyhow::Error>(rows.values())
    })();
    drop(data);
    let map = crate::read("load_mrp_prod_bom", &["fg_mrp_bom_id", "fg_prod_bom_id"]).await?;
    let n_map = map.len();
    let chain = (|| {
        let mut chain = Ordered::new();
        for r in &map {
            let (mrp, prod) = (t(r, "fg_mrp_bom_id")?, t(r, "fg_prod_bom_id")?);
            if !mrp.is_empty() && !prod.is_empty() {
                chain.set(format!("{mrp}|{prod}"), json!({ "mrp_bom": mrp, "prod_bom": prod }));
            }
        }
        Ok::<_, anyhow::Error>(chain.values())
    })();
    drop(map);
    let rm = crate::read("oracle_bom_rm_master", &["BOM_ID", "QTYUNIT", "SLNO", "BOM_ITEM_CODE", "RM_NAME", "UM"]).await?;
    if n_data == 0 || n_map == 0 || rm.is_empty() {
        bail!("BOM tables came back empty; the old copy is kept");
    }
    known?;
    let (after, chain) = (after?, chain?);
    let lines = {
        let ids: HashSet<&str> = after.iter().filter_map(|r| r["bom_id"].as_str()).collect();
        let mut lines = Ordered::new();
        for r in &rm {
            let (bom_id, Some(qty)) = (t(r, "BOM_ID")?, num(&r["QTYUNIT"])) else { continue };
            if !ids.contains(bom_id.as_str()) {
                continue;
            }
            let line = json!({ "bom_id": bom_id, "line_no": num(&r["SLNO"]).unwrap_or(0.0), "material_code": t(r, "BOM_ITEM_CODE")?, "material": t(r, "RM_NAME")?, "qty": qty, "um": opt(&r["UM"]) });
            lines.set(format!("{bom_id}|{}", t(r, "SLNO")?), line);
        }
        lines.values()
    };
    drop(rm);
    let pulled_at = js::now_iso();
    let (n_after, n_chain, n_lines) = (after.len(), chain.len(), lines.len());
    let changes = crate::tx(db, async {
        let before = db.rows(&format!("select * from {}", db.t("mc_boms")), &[]).await?;
        let found = bom_changes(&before, &after);
        let n = found.len();
        if n > 0 {
            db.create_many("mc_bom_changes", found, false).await?;
        }
        db.delete_many("mc_boms", json!({})).await?;
        let stamped = after.into_iter().map(|mut r| {
            r["pulled_at"] = json!(pulled_at);
            r
        });
        db.create_many("mc_boms", stamped.collect(), false).await?;
        db.delete_many("bom_chain_map", json!({})).await?;
        db.create_many("bom_chain_map", chain, false).await?;
        db.delete_many("non_chain_bom_lines", json!({})).await?;
        db.create_many("non_chain_bom_lines", lines, false).await?;
        Ok(n)
    })
    .await?;
    Ok(vec![("mcBoms", v(n_after)), ("chainMaps", v(n_chain)), ("nonChainLines", v(n_lines)), ("changes", v(changes))])
}

// ---- lib/factory/fifo.ts ----

pub struct Layer {
    pub day: Ms,
    pub qty: f64,
    pub value: f64,
}
pub struct Outflow {
    pub day: Ms,
    pub qty: f64,
}

/// Rate per unit of `qty` units consumed on `day` (outs before that day used up first). None with no layer at all.
pub fn fifo_rate(layers: &[Layer], outs: &[Outflow], day: Ms, qty: f64) -> Option<f64> {
    let ls: Vec<&Layer> = layers.iter().filter(|l| l.qty > 0.0 && l.day <= day).collect();
    let last = ls.last()?;
    let mut used: f64 = outs.iter().filter(|o| o.day < day).fold(0.0, |a, o| a + o.qty);
    let (mut need, mut value, mut took) = (qty.max(1e-9), 0.0, 0.0);
    for l in &ls {
        let left = l.qty - used.min(l.qty);
        used = (used - l.qty).max(0.0);
        if left <= 0.0 {
            continue;
        }
        let take = left.min(need);
        value += (take * l.value) / l.qty;
        took += take;
        need -= take;
        if need <= 1e-9 {
            break;
        }
    }
    if need > 1e-9 {
        // past the last layer its rate stands (stock booked before its receipt)
        value += (need * last.value) / last.qty;
        took += need;
    }
    (took > 0.0).then(|| value / took)
}

/// Receipts that bring stock in from outside the item's own flow; outflows that take it out. Godown and machine moves
/// (ISTI, M2M) are neither.
const IN: [&str; 6] = ["GRNI", "PROD", "ILTR", "RETI", "SRET", "ADJI"];
const OUT: [&str; 5] = ["PROD", "ILTI", "SALE", "ISSI", "PRET"];

/// fifo.ts `n`: `Number(String(v ?? "").replace(/,/g, ""))` when finite, else 0.
fn qty_of(x: &Value) -> f64 {
    let n = js::to_number(&js::text(x).replace(',', ""));
    if n.is_finite() {
        n
    } else {
        0.0
    }
}

/// Layers and outs of the given items from the year's opening stock and stock movements, per item code.
pub fn ledger(items: &HashSet<String>, opening: &[Value], movements: &[Value], fy_start: Ms) -> (Ordered<Vec<Layer>>, Ordered<Vec<Outflow>>) {
    let mut layers: Ordered<Vec<Layer>> = Ordered::new();
    let mut outs: Ordered<Ordered<(Ms, f64)>> = Ordered::new();
    let mut open: Ordered<(f64, f64)> = Ordered::new();
    for o in opening {
        let c = txt(&o["ITEM_CODE"]); // null rows were refused before
        let (q, val) = (qty_of(&o["OPEN_QTY"]), qty_of(&o["OPEN_VAL"]));
        if !items.contains(&c) || q <= 0.0 {
            continue; // a godown below zero adds nothing to the stock left to price
        }
        let was = open.slot(&c, || (0.0, 0.0));
        *was = (was.0 + q, was.1 + val.max(0.0));
    }
    for (c, (qty, value)) in &open.items {
        if *qty > 0.0 && *value > 0.0 {
            layers.set(c.clone(), vec![Layer { day: fy_start, qty: *qty, value: *value }]);
        }
    }
    let mut daily: Ordered<(f64, f64)> = Ordered::new();
    for m in movements {
        let (c, nature, day) = (txt(&m["ITEM_CODE"]), txt(&m["TNATURE"]), js::text(&m["TXN_DAY"]).chars().take(10).collect::<String>());
        if !items.contains(&c) || day.is_empty() {
            continue;
        }
        let (recd, iss, val) = (qty_of(&m["RECD"]), qty_of(&m["ISSUED"]), qty_of(&m["RECD_VAL"]));
        if IN.contains(&nature.as_str()) && recd > 0.0 && val > 0.0 {
            let was = daily.slot(&format!("{c}|{day}"), || (0.0, 0.0));
            *was = (was.0 + recd, was.1 + val);
        }
        if OUT.contains(&nature.as_str()) && iss > 0.0 {
            let d = day_ms(&day);
            outs.slot(&c, Ordered::new).slot(&d.to_string(), || (d, 0.0)).1 += iss;
        }
    }
    // shortcut: sorted by code units, where the old code sorts with localeCompare; the same for yyyy-mm-dd days of one
    // item, which is all that the layers' order depends on. Upgrade if TXN_DAY ever comes in another shape.
    daily.items.sort_by(|a, b| a.0.cmp(&b.0));
    for (k, (qty, value)) in daily.items {
        let mut parts = k.split('|');
        let (c, day) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        layers.slot(c, Vec::new).push(Layer { day: day_ms(day), qty, value });
    }
    let mut sorted = Ordered::new();
    for (c, per) in outs.items {
        let mut days = per.values();
        days.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        sorted.set(c, days.into_iter().map(|(day, qty)| Outflow { day, qty }).collect());
    }
    (layers, sorted)
}

/// `Math.round(x * 100) / 100`.
fn r2(x: f64) -> f64 {
    js::round(x * 100.0) / 100.0
}

/// RM cost per unit of one stage's SFG: its chain BOM's materials at the FIFO rate as on `day` (quantity = BOM x stage
/// qty). `bom` is (material code, material, qty). Returns the cost and the materials as stage_costs stores them.
pub fn stage_per_unit(bom: &[(String, String, f64)], stage_qty: f64, day: Ms, layers: &HashMap<String, Vec<Layer>>, outs: &HashMap<String, Vec<Outflow>>) -> (f64, Vec<Value>) {
    let mut total = 0.0;
    let mut materials = Vec::new();
    for (code, material, qty) in bom {
        let rate = fifo_rate(layers.get(code).map(Vec::as_slice).unwrap_or(&[]), outs.get(code).map(Vec::as_slice).unwrap_or(&[]), day, qty * stage_qty.max(1.0));
        let amount = rate.map(|r| r2(qty * r)).unwrap_or(0.0);
        total += amount;
        materials.push(json!({ "code": code, "name": js::trim(material), "qtyPerUnit": qty, "rate": rate.map(r2), "amount": amount, "priced": rate.is_some() }));
    }
    (r2(total), materials)
}

// ---- lib/factory/cost-sync.ts ----

const OPENING_TABLE: &str = "oracle_b7535c84"; // Oracle: STK_OPENING_FY
static STARTS_WITH_DAY: LazyLock<Regex> = LazyLock::new(|| re(r"^\d{4}-\d{2}-\d{2}", false));

/// cost-sync.ts `day`: the day of the first ten characters.
fn day_of(s: &str) -> Ms {
    day_ms(&s.chars().take(10).collect::<String>())
}

/// `Number(String(v ?? "").replace(/,/g, "")) > 0`.
fn positive(x: &Value) -> bool {
    js::to_number(&js::text(x).replace(',', "")) > 0.0
}

/// The FIFO ledger of every RM / consumable used in this plant's BOMs, from the ERP's opening stock and stock movements.
pub async fn sync_rm_ledger(db: &Db) -> Result<Out> {
    let mut items = HashSet::new();
    for table in ["bom_lines", "non_chain_bom_lines"] {
        for r in db.rows(&format!("select distinct material_code from {}", db.t(table)), &[]).await? {
            items.insert(r["material_code"].as_str().unwrap_or("").to_string());
        }
    }
    let opening = crate::read(OPENING_TABLE, &["ITEM_CODE", "OPEN_QTY", "OPEN_VAL"]).await?;
    let movements = crate::read(sfg::ERP_TABLE, &["ITEM_CODE", "TNATURE", "TXN_DAY", "RECD", "ISSUED", "RECD_VAL"]).await?;
    if opening.is_empty() || movements.is_empty() {
        bail!("Stock tables came back empty; the old FIFO ledger is kept");
    }
    // The old code reads `.slice` of the earliest TXN_DAY; with no day at all that is JavaScript's own error.
    let mut first: Option<String> = None;
    for m in &movements {
        let d = t(m, "TXN_DAY")?;
        if !d.is_empty() && first.as_ref().is_none_or(|f| d < *f) {
            first = Some(d);
        }
    }
    if let Some(r) = opening.iter().find(|r| r.is_null()) {
        row_has(r, "ITEM_CODE")?; // fifo.ts ledger reads the opening rows first
    }
    let Some(first) = first else { bail!("Cannot read properties of undefined (reading 'slice')") };
    let part = |from: usize, to: usize| js::to_number(&first.chars().skip(from).take(to - from).collect::<String>());
    let y = part(0, 4) - if part(5, 7) < 4.0 { 1.0 } else { 0.0 };
    let fy_start = if y.is_finite() { date_utc(y.trunc() as i64, 3, 1) } else { f64::NAN };
    let (layers, outs) = ledger(&items, &opening, &movements, fy_start);
    drop((opening, movements));
    let (mut layer_rows, mut out_rows) = (Vec::new(), Vec::new());
    for (item_code, ls) in &layers.items {
        for (seq, l) in ls.iter().enumerate() {
            layer_rows.push(json!({ "item_code": item_code, "seq": seq, "day": iso(l.day), "qty": l.qty, "value": l.value }));
        }
    }
    for (item_code, os) in &outs.items {
        for o in os {
            out_rows.push(json!({ "item_code": item_code, "day": iso(o.day), "qty": o.qty }));
        }
    }
    let out = vec![("items", v(items.len())), ("priced", v(layers.items.len())), ("layers", v(layer_rows.len())), ("outDays", v(out_rows.len()))];
    crate::tx(db, async {
        db.delete_many("rm_layers", json!({})).await?;
        db.delete_many("rm_out", json!({})).await?;
        db.create_many("rm_layers", layer_rows, false).await?;
        db.create_many("rm_out", out_rows, false).await
    })
    .await?;
    Ok(out)
}

/// The stored ledger, per item: layers in their order, outs by day.
async fn load_ledger(db: &Db) -> Result<(HashMap<String, Vec<Layer>>, HashMap<String, Vec<Outflow>>)> {
    let (mut layers, mut outs): (HashMap<String, Vec<Layer>>, HashMap<String, Vec<Outflow>>) = (HashMap::new(), HashMap::new());
    let code = |r: &Value| r["item_code"].as_str().unwrap_or("").to_string();
    let n = |x: &Value| x.as_f64().unwrap_or(f64::NAN);
    for l in db.rows(&format!("select item_code, day, qty, value from {} order by item_code asc, seq asc", db.t("rm_layers")), &[]).await? {
        layers.entry(code(&l)).or_default().push(Layer { day: day_ms(l["day"].as_str().unwrap_or("")), qty: n(&l["qty"]), value: n(&l["value"]) });
    }
    for o in db.rows(&format!("select item_code, day, qty from {} order by item_code asc, day asc", db.t("rm_out")), &[]).await? {
        outs.entry(code(&o)).or_default().push(Outflow { day: day_ms(o["day"].as_str().unwrap_or("")), qty: n(&o["qty"]) });
    }
    Ok((layers, outs))
}

/// The RM cost of every stage that has started and is not fixed yet, at the FIFO price as on its start day.
/// Line commitments (input_api): line id = order || MC || BOM || SFG item.
pub async fn sync_stage_costs(db: &Db) -> Result<Out> {
    let s = |x: &Value| x.as_str().unwrap_or("").to_string();
    let lines = db.find("kgp_order_lines", &json!({ "done_qty": { "gt": 0 } })).await?;
    let fixed = db.rows(&format!("select prod_order, sfg_code from {}", db.t("stage_costs")), &[]).await?;
    let inputs = crate::read("input_api", &["line_id", "commit_start"]).await?;
    let stage_key = |l: &Value| format!("{}|{}", s(&l["prod_order"]), s(&l["sfg_code"]));
    let have: HashSet<String> = fixed.iter().map(stage_key).collect();
    let todo: Vec<&Value> = lines.iter().filter(|l| !have.contains(&stage_key(l))).collect();
    if todo.is_empty() {
        return Ok(vec![("fixed", v(0)), ("open", v(0))]);
    }
    let key_of = |line_id: &str| {
        let p: Vec<&str> = line_id.split("||").collect();
        (p.len(), format!("{}|{}", p[0], p.get(3).copied().unwrap_or("undefined")))
    };
    let earliest = |map: &mut HashMap<String, Ms>, k: String, at: Ms| {
        if map.get(&k).is_none_or(|was| at < *was) {
            map.insert(k, at);
        }
    };
    // Only `commit` is needed of the commitments: it is built now and `inputs` dropped, but a bad row's error is raised where
    // the old code reached it, after the change log has been read.
    let commit = (|| {
        let mut commit: HashMap<String, Ms> = HashMap::new();
        for r in &inputs {
            let ((parts, k), start) = (key_of(&t(r, "line_id")?), t(r, "commit_start")?);
            if parts == 4 && STARTS_WITH_DAY.is_match(&start) {
                earliest(&mut commit, k, day_of(&start));
            }
        }
        Ok::<_, anyhow::Error>(commit)
    })();
    drop(inputs);
    let unique = |col: &str| {
        let mut seen: Vec<Value> = Vec::new();
        for l in &todo {
            if !seen.contains(&l[col]) {
                seen.push(l[col].clone());
            }
        }
        seen
    };
    let orders = unique("prod_order");
    let sfg_boms: Vec<Value> = unique("sfg_bom").into_iter().filter(|b| !b.as_str().unwrap_or("").is_empty()).collect();
    // Prisma: OR of lineId startsWith `${order}||`, ordered by seenAt
    let sql = format!("select c.line_id, c.updated_at, c.old_pd, c.new_pd, c.seen_at from {} c where exists (select 1 from jsonb_array_elements_text($1::jsonb) o where starts_with(c.line_id, o || '||')) order by c.seen_at asc", db.t("sfg_input_changes"));
    let mut first_done: HashMap<String, Ms> = HashMap::new();
    for c in db.rows(&sql, &[Value::Array(orders)]).await? {
        if !positive(&c["new_pd"]) || positive(&c["old_pd"]) {
            continue;
        }
        let updated = c["updated_at"].as_str().filter(|u| STARTS_WITH_DAY.is_match(u));
        let at = updated.map(day_of).unwrap_or_else(|| day_of(&js::iso_from_db(c["seen_at"].as_str().unwrap_or("")).unwrap_or_default()));
        earliest(&mut first_done, key_of(c["line_id"].as_str().unwrap_or("")).1, at);
    }
    let commit = commit?;
    let today = day_ms(&js::today_ist()); // plant day
    let boms = db.find("bom_lines", &json!({ "sfg_bom": { "in": sfg_boms } })).await?;
    let (layers, outs) = load_ledger(db).await?;
    // Fixed only with a real start day: the first time its done quantity went above zero, else its commitment start.
    // A stage with neither stays provisional (priced as on today) rather than be fixed at a wrong day's price.
    let mut rows = Vec::new();
    for l in &todo {
        let k = stage_key(l);
        let (started_on, started_from) = match (first_done.get(&k), commit.get(&k)) {
            (Some(at), _) => (*at, "done_change"),
            (None, Some(at)) if *at <= today => (*at, "commitment"),
            _ => continue,
        };
        let bom: Vec<(String, String, f64)> = boms.iter().filter(|b| !l["sfg_bom"].is_null() && b["sfg_bom"] == l["sfg_bom"]).map(|b| (s(&b["material_code"]), s(&b["material"]), b["kg_per_km"].as_f64().unwrap_or(f64::NAN))).collect();
        let (per_unit, materials) = stage_per_unit(&bom, l["net_qty"].as_f64().unwrap_or(f64::NAN), started_on, &layers, &outs);
        rows.push(json!({
            "prod_order": l["prod_order"], "sfg_code": l["sfg_code"], "stage": l["stage"], "sfg_bom": l["sfg_bom"],
            "started_on": iso(started_on), "started_from": started_from, "per_unit": per_unit, "materials": materials,
        }));
    }
    let out = vec![("fixed", v(rows.len())), ("open", v(todo.len() - rows.len()))];
    db.create_many("stage_costs", rows, true).await?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // expected texts: what lib/factory/items.ts and mc-bom-sync.ts throw for the same cells, run by node
    #[test]
    fn bad_source_rows_fail_as_the_old_code_fails() {
        let err = |x: Result<Option<String>>| x.unwrap_err().to_string();
        assert_eq!(err(trimmed(&json!(null), "IC")), "Cannot read properties of null (reading 'IC')");
        assert_eq!(err(trimmed(&json!({ "IC": 5 }), "IC")), "r.IC?.trim is not a function");
        assert_eq!(err(trimmed(&json!({ "L3": {} }), "L3")), "r.L3?.trim is not a function");
        assert_eq!(trimmed(&json!({ "IC": " a " }), "IC").unwrap(), Some("a".into()));
        assert_eq!(trimmed(&json!("abc"), "IC").unwrap(), None); // a row that is not an object has no columns
        assert_eq!(t(&json!(null), "BOM_ID").unwrap_err().to_string(), "Cannot read properties of null (reading 'BOM_ID')");
        assert_eq!(t(&json!({ "BOM_ID": 7 }), "BOM_ID").unwrap(), "7"); // String(v) takes any cell
    }
}
