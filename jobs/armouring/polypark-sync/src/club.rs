//! Poly Park Club & Run orders from the SFG read: lib/dhulagori/club-sync.ts (`polyParkTables`, `syncPolyParkClub`)
//! with `parseFgItem` and `pendingFrom` of lib/club/club.ts.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{anyhow, Result};
use job_base::{dry, js, json, Db, Value};
use regex::Regex;
use serde_json::Map;

use crate::{
    lots, rules,
    sfg::{row_stage, Clone},
    util::{day_iso, group_by, keyed, num, opt, r3, re, rei, text},
};

/// Poly Park production orders: the series alone decides the plant.
pub const PP_SERIES: &str = "P126Y";
/// Settings key: orders in SFG not yet approved in ERP (lib/club/club.ts CLUB_UNAPPROVED).
const CLUB_UNAPPROVED: &str = "club_unapproved";
/// Less than this share of a line left, with the rest made, is leftover and not balance production (PCR-J-02).
const LEFTOVER: f64 = 0.01;

/// lib/club/club.ts STAGE_FIELD, as the stage, its balance column in kgp_orders and its "pending from" name.
const STAGES: [(&str, &str, &str); 6] = [
    ("CONDUCTOR", "conductor_bal_core_km", "Conductor"),
    ("INSULATION", "insulation_bal_core_km", "Insulation"),
    ("LAYING", "laying_bal_km", "Laying"),
    ("INNER", "inner_bal_km", "Inner"),
    ("ARMOURING", "armouring_bal_km", "Armouring"),
    ("FINISH", "finish_bal_km", "Outer"),
];

/// L4 series MC numbers are never considered in planning (PCR-D-08).
pub static L4_MC: LazyLock<Regex> = LazyLock::new(|| rei("^L426Y"));
/// Railway signalling and quad cable are deferred (PCR-G-04).
static DEFERRED: LazyLock<Regex> = LazyLock::new(|| rei("RAILWAY|QUAD"));
static DAY: LazyLock<Regex> = LazyLock::new(|| re(r"^\d{4}-\d{2}-\d{2}"));
static INSULATION: LazyLock<Regex> = LazyLock::new(|| rei("XLPE|PVC"));
static STRIP_WIRE: LazyLock<Regex> = LazyLock::new(|| rei("STRIP|WIRE"));
static ROD: LazyLock<Regex> = LazyLock::new(|| rei("ROD"));
static ALUMIN: LazyLock<Regex> = LazyLock::new(|| rei("ALUMIN"));

pub struct Line {
    pub prod_order: String,
    fg_type: Option<String>,
    pub stage: String,
    sfg_code: String,
    sfg_item: String,
    net_qty: f64,
    done_qty: f64,
    balance: f64,
    sfg_bom: Option<String>,
    fg_item_code: Option<String>,
    contract_no: Option<String>,
    sfg_level4: Option<String>,
}

pub struct Order {
    pub prod_order: String,
    mc_no: Option<String>,
    party: Option<String>,
    cable: Option<String>,
    /// The first ten characters of PORD_DATE when they are yyyy-mm-dd.
    order_day: Option<String>,
    pub approved: bool,
    armour_bom: Option<String>,
    cores: Option<f64>,
    size_sqmm: Option<f64>,
    insulation: Option<String>,
    /// Balance per stage, in the order of STAGES.
    bal: [f64; 6],
}

pub struct Bom {
    sfg_bom: String,
    line_no: f64,
    material_code: String,
    material: String,
    kg_per_km: f64,
}

/// How many orders each rule left out.
#[derive(Default)]
pub struct Left {
    l4: u32,
    deferred: u32,
    unarmoured: u32,
    done: u32,
}

impl Left {
    pub fn json(&self) -> Value {
        json!({ "l4": self.l4, "deferred": self.deferred, "unarmoured": self.unarmoured, "done": self.done })
    }
}

pub struct Tables {
    pub orders: Vec<Order>,
    pub lines: Vec<Line>,
    pub bom: Vec<Bom>,
    pub left: Left,
}

/// Orders, lines and armouring BOMs of the Poly Park cable still to make, and how many orders each rule left out.
pub fn poly_park_tables(c: &Clone) -> Result<Tables> {
    let by_order = group_by(c.feed.iter().filter(|r| text(&r["PORD_NO"]).starts_with(PP_SERIES)), |r| text(&r["PORD_NO"]));
    let mut t = Tables { orders: Vec::new(), lines: Vec::new(), bom: Vec::new(), left: Left::default() };
    for (prod_order, rows) in by_order {
        let r = rows[0];
        if rows.iter().any(|x| L4_MC.is_match(&text(&x["MC_NO"]))) {
            t.left.l4 += 1;
            continue;
        }
        if DEFERRED.is_match(&text(&r["FG_LEVEL_4_NAME"])) {
            t.left.deferred += 1;
            continue;
        }
        // the feed repeats a few lines: one per stage and SFG code
        let ls = keyed(rows.iter().map(|x| -> Result<(String, Line)> {
            let net_qty = num(&x["SFG_NET_ORD_QTY"]);
            let done_qty = c.done_of(x)?;
            let bal = net_qty - done_qty;
            let l = Line {
                prod_order: prod_order.clone(),
                fg_type: opt(&x["FG_LEVEL_4_NAME"]),
                stage: row_stage(x),
                sfg_code: text(&x["SFG_CODE"]),
                sfg_item: text(&x["SFG_NAME"]),
                net_qty,
                done_qty,
                balance: if done_qty > 0.0 && bal < LEFTOVER * net_qty { 0.0 } else { bal },
                sfg_bom: opt(&x["SFG_BOM"]),
                fg_item_code: opt(&x["FGITEMCODE"]),
                contract_no: opt(&x["CONTRACT_VRNO"]),
                sfg_level4: opt(&x["SFG_LEVEL_4_NAME"]),
            };
            Ok((format!("{}|{}", l.stage, l.sfg_code), l))
        }).collect::<Result<Vec<_>>>()?);
        // Unarmoured items are counted, not left out (PCR-G-02 replaced, MD 16-Dec-26).
        if !ls.iter().any(|l| l.stage == "ARMOURING") {
            t.left.unarmoured += 1;
        }
        if !ls.iter().any(|l| l.balance > 0.05) {
            t.left.done += 1;
            continue;
        }
        let mut bal = [0.0; 6];
        for l in &ls {
            if let Some(f) = STAGES.iter().position(|s| s.0 == l.stage) {
                if l.balance > 0.0 {
                    bal[f] = r3(bal[f] + l.balance);
                }
            }
        }
        let cable = opt(&r["FG_ITEM_NAME"]);
        let s = cable.as_deref().unwrap_or("");
        t.orders.push(Order {
            prod_order,
            mc_no: opt(&r["MC_NO"]),
            party: opt(&r["ACC_NAME"]),
            order_day: DAY.find(&text(&r["PORD_DATE"])).map(|m| m.as_str().to_string()),
            approved: text(&r["APPROVE_STATUS"]) == "APPROVED",
            armour_bom: ls.iter().find(|l| l.stage == "ARMOURING" && l.sfg_bom.is_some()).and_then(|l| l.sfg_bom.clone()),
            cores: rules::cores_of(s),
            size_sqmm: rules::sqmm_of(s),
            insulation: INSULATION.find(s).map(|m| m.as_str().to_uppercase()),
            cable,
            bal,
        });
        t.lines.extend(ls);
    }
    let boms: HashSet<&str> = t.lines.iter().filter(|l| l.stage == "ARMOURING").filter_map(|l| l.sfg_bom.as_deref()).collect();
    t.bom = keyed(c.bom.iter().filter(|b| boms.contains(text(&b["BOM_ID"]).as_str())).map(|b| {
        let l = Bom { sfg_bom: text(&b["BOM_ID"]), line_no: num(&b["SLNO"]), material_code: text(&b["BOM_ITEM_CODE"]), material: text(&b["RM_NAME"]), kg_per_km: num(&b["QTYUNIT"]) };
        (format!("{}|{}", l.sfg_bom, js::num_str(l.line_no)), l)
    }));
    Ok(t)
}

/// The armour material of a BOM: a strip or armour-wire line, never a wire rod; "Aluminium Wire Rod" is aluminium
/// wire armour, taken when the BOM names no other strip or wire (B7).
fn armour_of(bom: &[Bom]) -> HashMap<&str, &str> {
    let arm: Vec<&Bom> = bom.iter().filter(|b| STRIP_WIRE.is_match(&b.material)).collect();
    let rods = arm.iter().filter(|b| ROD.is_match(&b.material) && ALUMIN.is_match(&b.material));
    rods.chain(arm.iter().filter(|b| !ROD.is_match(&b.material))).map(|b| (b.sfg_bom.as_str(), b.material.as_str())).collect()
}

/// lib/club/club.ts pendingFrom: the first stage with something left.
fn pending_from(bal: &[f64; 6]) -> &'static str {
    bal.iter().position(|&b| b > 0.0).map(|i| STAGES[i].2).unwrap_or("Done")
}

/// `new Date(`${day}T00:00:00Z`)` as a write of the old code carries it. An impossible month or day is an Invalid Date:
/// the dry run's hook writes it as "Invalid Date" and goes on, a real Prisma write refuses it.
fn date(day: &Option<String>) -> Result<Value> {
    date_in(day, dry())
}

fn date_in(day: &Option<String>, dry: bool) -> Result<Value> {
    match day.as_deref().map(day_iso) {
        None => Ok(Value::Null),
        Some(Some(d)) => Ok(Value::String(d)),
        Some(None) if dry => Ok(json!("Invalid Date")),
        Some(None) => Err(anyhow!("Invalid time value")),
    }
}

/// What a sync refreshes on an order.
fn row(o: &Order, armour: &HashMap<&str, &str>) -> Result<Map<String, Value>> {
    let mut m = Map::new();
    m.insert("mc_no".into(), json!(o.mc_no));
    m.insert("party".into(), json!(o.party));
    m.insert("cable".into(), json!(o.cable));
    m.insert("order_date".into(), date(&o.order_day)?);
    m.insert("approved".into(), json!(if o.approved { "Yes" } else { "No" }));
    m.insert("armour".into(), json!(o.armour_bom.as_deref().and_then(|b| armour.get(b)).filter(|a| !a.is_empty())));
    for (i, s) in STAGES.iter().enumerate() {
        m.insert(s.1.into(), json!(o.bal[i]));
    }
    m.insert("pending_from".into(), json!(pending_from(&o.bal)));
    Ok(m)
}

/// Stores the pull in the plant's own tables. Lots, run order, approval and Supply from are the MD's: never touched.
pub async fn sync_poly_park_club(db: &Db, c: &Clone) -> Result<Value> {
    let now = js::now_iso();
    let t = poly_park_tables(c)?;
    let armour = armour_of(&t.bom);
    crate::tx(db, async {
        // Orders the MD removed are not brought back.
        let removed: HashSet<String> = db.rows(&format!("select key from {} where tbl = $1 and field = $2", db.t("club_changes")), &[json!("order"), json!("removed")]).await?.iter().map(|x| js::text(&x["key"])).collect();
        let have = db.rows(&format!("select prod_order, pending_from from {}", db.t("kgp_orders")), &[]).await?;
        let known: HashSet<String> = have.iter().map(|o| js::text(&o["prod_order"])).collect();
        // An order goes into a lot only after ERP approval (PCR-D-07): until then it is listed apart, not added.
        let added: Vec<&Order> = t.orders.iter().filter(|o| o.approved && !known.contains(&o.prod_order) && !removed.contains(&o.prod_order)).collect();
        let mut unapproved = Vec::new();
        for o in t.orders.iter().filter(|o| !o.approved && !known.contains(&o.prod_order)) {
            // `orderDate?.toISOString()` throws on an Invalid Date, dry run or not
            let day = o.order_day.as_deref().map(|d| day_iso(d).map(|s| s[..10].to_string()).ok_or_else(|| anyhow!("Invalid time value"))).transpose()?;
            unapproved.push(json!({ "prodOrder": o.prod_order, "party": o.party, "cable": o.cable, "orderDate": day }));
        }
        let n_unapproved = unapproved.len();
        let unapproved = Value::Array(unapproved);
        db.upsert("settings", json!({ "key": CLUB_UNAPPROVED }), json!({ "key": CLUB_UNAPPROVED, "value": unapproved, "updated_by": "sync" }), json!({ "value": unapproved, "updated_by": "sync" })).await?;
        if !added.is_empty() {
            let mut rows = Vec::new();
            for o in &added {
                let mut m = row(o, &armour)?;
                m.insert("prod_order".into(), json!(o.prod_order));
                m.insert("size_sqmm".into(), json!(o.size_sqmm));
                m.insert("cores".into(), json!(o.cores));
                m.insert("insulation".into(), json!(o.insulation));
                m.insert("added_at".into(), json!(now));
                rows.push(Value::Object(m));
            }
            db.create_many("kgp_orders", rows, false).await?;
            let log = added.iter().map(|o| json!({ "by": "sync", "tbl": "order", "key": o.prod_order, "field": "added", "new_value": format!("{} · {}", o.party.as_deref().unwrap_or(""), o.cable.as_deref().unwrap_or("")) })).collect();
            db.create_many("club_changes", log, false).await?;
        }
        let fresh: HashMap<&str, &Order> = t.orders.iter().map(|o| (o.prod_order.as_str(), o)).collect();
        for o in &have {
            let prod_order = js::text(&o["prod_order"]);
            // An order SFG no longer lists as open has nothing left.
            let data = match fresh.get(prod_order.as_str()) {
                Some(f) => row(f, &armour)?,
                None => STAGES.iter().map(|s| (s.1.to_string(), json!(0))).chain([("pending_from".to_string(), json!("Done"))]).collect(),
            };
            let finished = data["pending_from"] == "Done" && o["pending_from"] != "Done";
            db.update("kgp_orders", json!({ "prod_order": prod_order }), Value::Object(data)).await?;
            if finished {
                db.create("club_changes", json!({ "by": "sync", "tbl": "order", "key": prod_order, "field": "finished", "old_value": o["pending_from"], "new_value": "Done" })).await?;
            }
        }
        let mine: HashSet<&str> = known.iter().map(String::as_str).chain(added.iter().map(|o| o.prod_order.as_str())).collect();
        db.delete_many("kgp_order_lines", json!({})).await?;
        let lines = t.lines.iter().filter(|l| mine.contains(l.prod_order.as_str())).map(|l| {
            json!({
                "prod_order": l.prod_order, "fg_type": l.fg_type, "stage": l.stage, "sfg_code": l.sfg_code, "sfg_item": l.sfg_item, "net_qty": l.net_qty, "done_qty": l.done_qty,
                "balance": l.balance, "scope": "Poly Park", "sfg_bom": l.sfg_bom, "fg_item_code": l.fg_item_code, "contract_no": l.contract_no, "sfg_level4": l.sfg_level4, "pulled_at": now,
            })
        });
        db.create_many("kgp_order_lines", lines.collect(), false).await?;
        db.delete_many("bom_lines", json!({})).await?;
        let bom = t.bom.iter().map(|b| json!({ "sfg_bom": b.sfg_bom, "line_no": b.line_no, "material_code": b.material_code, "material": b.material, "kg_per_km": b.kg_per_km }));
        db.create_many("bom_lines", bom.collect(), false).await?;
        // B9: an order split over lots on the lot sheet is counted part by part in its lots.
        let sheet = crate::setting(db, lots::PP_HT_LOTS).await?.unwrap_or_default();
        lots::store_pp_lot_totals(db, sheet["orders"].as_array().map(Vec::as_slice).unwrap_or(&[])).await?;
        Ok(json!({ "pulledAt": c.pulled_at, "orders": mine.len(), "added": added.len(), "unapproved": n_unapproved, "leftOut": t.left.json() }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    // Old code (club-sync.ts, new Date(`${d}T00:00:00Z`) through the dry-run hook, which writes an Invalid Date as "Invalid Date").
    #[test]
    fn an_impossible_order_date_is_invalid_date_in_a_dry_run_and_an_error_otherwise() {
        let day = |s: &str| Some(s.to_string());
        for bad in ["2026-13-45", "2026-00-10", "2026-12-00", "2026-12-32"] {
            assert_eq!(date_in(&day(bad), true).unwrap(), json!("Invalid Date"), "{bad}");
            assert_eq!(date_in(&day(bad), false).unwrap_err().to_string(), "Invalid time value", "{bad}");
        }
        assert_eq!(date_in(&day("2026-02-30"), false).unwrap(), json!("2026-03-02T00:00:00.000Z"));
        assert_eq!(date_in(&None, true).unwrap(), Value::Null);
    }
}
