//! lib/club/club.ts, the part a sync runs: refreshClub with sfgBalances, refreshOrders, newOrders, parseFgItem and
//! lotTotals. Club & Run rows are read as the old code reads them (its field names), so the logic reads the same.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::{bail, Result};
use job_base::{db::whole_numbers, js, json, Db, Value};
use regex::Regex;
use serde_json::Map;

use crate::{
    j::{J, JS_S},
    sfg::{Day, Line, SfgOrder},
    snake,
};

/// Kharagpur orders: the P726Y series, or (CR-B-04) any order with HOD Mukesh / Kamlesh on an SFG line (`kgp_hod`).
const KGP_SERIES: &str = "P726Y";
/// lib/club/polypark.ts PP_RULESET: a settings row only a Poly Park dashboard has.
const PP_RULESET: &str = "ruleset:Poly Park Club & Run";

/// SFG stage -> the balance field it fills -> its name in "pending from". In process order.
const BAL_FIELDS: [(&str, &str, &str); 6] = [
    ("CONDUCTOR", "conductorBalCoreKm", "Conductor"),
    ("INSULATION", "insulationBalCoreKm", "Insulation"),
    ("LAYING", "layingBalKm", "Laying"),
    ("INNER", "innerBalKm", "Inner"),
    ("ARMOURING", "armouringBalKm", "Armouring"),
    ("FINISH", "finishBalKm", "Outer"),
];
type Bal = [f64; 6];

/// The fields of a kgp_lots and a kgp_orders row in the order prisma/schema.prisma gives them: that is the order
/// Prisma hands a row over in, and so the order the snapshot's text has them in.
pub const LOT_FIELDS: [&str; 12] = ["lotNo", "runOrder", "approvedByMd", "whatClubbed", "created", "orders", "balanceKm", "conductorPendingCoreKm", "insulationPendingCoreKm", "sentToPlant", "status", "remarks"];
pub const ORDER_FIELDS: [&str; 29] = [
    "prodOrder", "mcNo", "party", "cable", "sizeSqmm", "cores", "insulation", "lotNo", "runOrderInLot", "supplyFrom", "armour", "orderDate", "approved", "conductorBalCoreKm", "insulationBalCoreKm",
    "layingBalKm", "innerBalKm", "armouringBalKm", "finishBalKm", "pendingFrom", "remarks", "suggestedLot", "toConfirm", "onHold", "urgent", "customerDate", "promisedOn", "addedAt", "mdComplete",
];
const DATE_FIELDS: [&str; 5] = ["created", "orderDate", "customerDate", "promisedOn", "addedAt"];

/// `findMany()` on a table: every row as Prisma gives it. Read as text so a JSON column keeps the key order Postgres
/// stores it in, which is the order JSON.stringify then writes.
pub async fn find_many(db: &Db, table: &str, fields: &[&str]) -> Result<Vec<J>> {
    let rows = db.rows(&format!("select to_jsonb(t)::text as j from {} t", db.t(table)), &[]).await?;
    rows.iter()
        .map(|r| {
            let raw = J::parse(r["j"].as_str().unwrap_or("null"))?;
            let value = |f: &str| match raw.get(&snake(f)) {
                J::Str(s) if DATE_FIELDS.contains(&f) => js::iso_from_db(s).map_or(J::Str(s.clone()), J::Str), // a Date, as JSON.stringify writes it
                v => v.clone(),
            };
            Ok(J::Obj(fields.iter().map(|f| (f.to_string(), value(f))).collect()))
        })
        .collect()
}

const R3: fn(f64) -> f64 = |n| js::round(n * 1000.0) / 1000.0;
static SQMM: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"((?-u:\d)+(?:\.(?-u:\d)+)?){JS_S}*(?i-u:SQ)\.?{JS_S}*(?i-u:MM)")).unwrap());

/// Open balance per order per stage, from SFG: per stage, the largest line balance of each size, summed across sizes.
fn sfg_balances(lines: &[Line]) -> HashMap<&str, Bal> {
    // key -> (line, field, balance), in the order the keys first came
    let mut most: Vec<(&Line, usize, f64)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (i, l) in lines.iter().enumerate() {
        let Some(f) = BAL_FIELDS.iter().position(|b| b.0 == l.stage) else { continue };
        let fg = l.fg_type.as_deref().unwrap_or("");
        // HT orders: only conductor and insulation are made at Kharagpur; the rest is Poly Park's.
        if l.balance.is_nan() || l.balance <= 0.0 || (fg.get(..2).is_some_and(|p| p.eq_ignore_ascii_case("HT")) && f > 1) {
            continue;
        }
        let size = SQMM.captures(&l.sfg_item).map_or_else(|| format!("#{i}"), |m| m[1].to_string());
        match at.get(&format!("{}|{}|{size}", l.prod_order, BAL_FIELDS[f].1)) {
            Some(&k) if l.balance > most[k].2 => most[k] = (l, f, l.balance),
            Some(_) => {}
            None => {
                at.insert(format!("{}|{}|{size}", l.prod_order, BAL_FIELDS[f].1), most.len());
                most.push((l, f, l.balance));
            }
        }
    }
    let mut out: HashMap<&str, Bal> = HashMap::new();
    for (l, f, bal) in most {
        let b = out.entry(&l.prod_order).or_insert([0.0; 6]);
        b[f] = R3(b[f] + bal);
        // ACSR / AAAC: the stranded conductor is the finished product, so what is left to finish is the conductor.
        if f == 0 && l.fg_type.as_deref().unwrap_or("").to_ascii_uppercase().contains("STRAND") {
            b[5] = b[0];
        }
    }
    out
}

/// "big difference" = more than 2 km and more than 20 % of our figure.
fn big_jump(ours: f64, sfg: f64) -> bool {
    (sfg - ours).abs() > f64::max(2.0, 0.2 * ours)
}

/// What a sync writes on one order.
#[derive(Debug, PartialEq)]
struct OrderUpdate {
    prod_order: String,
    /// field -> the SFG balance taken
    data: Vec<(&'static str, f64)>,
    pending_from: &'static str,
    /// field -> an SFG balance far from ours, parked for the MD
    to_confirm: Vec<(&'static str, f64)>,
}

/// New balances for each order. A big jump from a figure we had keeps ours and parks the SFG one in toConfirm for the
/// MD; a field with no figure yet (null, a new order) takes SFG's.
fn refresh_orders(orders: &[J], lines: &[Line]) -> Vec<OrderUpdate> {
    let sfg = sfg_balances(lines);
    orders
        .iter()
        .map(|o| {
            let prod_order = o.get("prodOrder").text();
            let s = sfg.get(prod_order.as_str()).copied().unwrap_or([0.0; 6]);
            let (mut data, mut to_confirm, mut pending_from) = (Vec::new(), Vec::new(), "Done");
            for (i, (_, f, name)) in BAL_FIELDS.iter().enumerate().rev() {
                let ours = o.get(f).as_f64();
                let jump = ours.is_some_and(|x| big_jump(x, s[i]));
                if (if jump { ours.unwrap_or(0.0) } else { s[i] }) > 0.0 {
                    pending_from = name; // the first stage with something left: the loop runs from the last stage back
                }
                if jump { &mut to_confirm } else { &mut data }.insert(0, (*f, s[i]));
            }
            OrderUpdate { prod_order, data, pending_from, to_confirm }
        })
        .collect()
}

/// "3.5 CORE X 300 SQ. MM. AL/ARD - WIRE (XLPE)" -> 3.5 cores, 300 sq mm, XLPE.
fn parse_fg_item(item: &str) -> (Option<f64>, Option<f64>, Option<String>) {
    static CORES: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"((?-u:\d)+(?:\.(?-u:\d)+)?){JS_S}*(?i-u:CORE)")).unwrap());
    static INSULATION: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i-u)XLPE|PVC").unwrap());
    let number = |re: &Regex| re.captures(item).and_then(|m| m[1].parse::<f64>().ok());
    (number(&CORES), number(&SQMM), INSULATION.find(item).map(|m| m.as_str().to_uppercase()))
}

fn is_yes(approved: &str) -> bool {
    approved.eq_ignore_ascii_case("yes")
}

/// refreshClub's new orders: (newOrders, the unapproved ones). Kharagpur's = the P726Y series, or with `by_hod` (no Poly
/// Park ruleset row) also an order with a Kharagpur HOD (isKgpOrder, CR-B-04). Never ABJ Syndicates (CR-B-07).
fn new_orders<'a>(sfg: &'a [SfgOrder], known: &HashSet<String>, by_hod: bool) -> (Vec<&'a SfgOrder>, Vec<&'a SfgOrder>) {
    let fresh = sfg.iter().filter(|o| (o.prod_order.starts_with(KGP_SERIES) || (by_hod && o.kgp_hod)) && !known.contains(&o.prod_order));
    let added = fresh.clone().filter(|o| is_yes(o.approved) && !o.party.as_deref().unwrap_or("").to_ascii_uppercase().contains("ABJ")).collect();
    (added, fresh.filter(|o| !is_yes(o.approved)).collect())
}

/// Calculated lot columns, and Closed once an approved lot sent to the plant has nothing left: (lot no, data).
fn lot_totals(lots: &[J], orders: &[J]) -> Vec<(String, Value)> {
    lots.iter()
        .map(|l| {
            let lot_no = l.get("lotNo");
            let mine: Vec<&J> = orders.iter().filter(|o| o.get("lotNo") == lot_no).collect();
            let sum = |f: &str| R3(mine.iter().fold(0.0, |a, o| a + o.get(f).as_f64().unwrap_or(0.0)));
            let done = !mine.is_empty() && mine.iter().all(|o| o.get("pendingFrom").as_str() == Some("Done"));
            let mut data = json!({ "orders": mine.len(), "balance_km": sum("finishBalKm"), "conductor_pending_core_km": sum("conductorBalCoreKm"), "insulation_pending_core_km": sum("insulationBalCoreKm") });
            if done && l.get("approvedByMd").truthy() && l.get("sentToPlant").truthy() && l.get("status").as_str() == Some("Approved") {
                data["status"] = json!("Closed");
            }
            (lot_no.text(), data)
        })
        .collect()
}

async fn prod_orders(db: &Db) -> Result<Vec<String>> {
    Ok(db.rows(&format!("select prod_order from {}", db.t("kgp_orders")), &[]).await?.iter().filter_map(|r| r["prod_order"].as_str().map(str::to_owned)).collect())
}

/// Every order Club & Run lists.
pub async fn club_orders(db: &Db) -> Result<HashSet<String>> {
    Ok(prod_orders(db).await?.into_iter().collect())
}

fn change(tbl: &str, key: &str, field: &str, old_value: Value, new_value: &str) -> Value {
    json!({ "by": "sync", "tbl": tbl, "key": key, "field": field, "old_value": old_value, "new_value": new_value })
}

/// club.ts refreshClub: SFG balances onto the dashboard's orders, new Kharagpur orders, lot totals. Runs inside the
/// sync's transaction. Lot no, Run order, Approved by MD and Supply from are never touched.
pub async fn refresh_club(db: &Db, lines: &[Line], sfg: &[SfgOrder]) -> Result<()> {
    // Orders the MD removed are not brought back.
    let removed = db.rows(&format!("select key from {} where tbl = 'order' and field = 'removed'", db.t("club_changes")), &[]).await?;
    let mut known: HashSet<String> = prod_orders(db).await?.into_iter().collect();
    known.extend(removed.iter().filter_map(|c| c["key"].as_str().map(str::to_owned)));
    // The HOD rule is Kharagpur's (CR-B-04); a Poly Park dashboard keeps the series alone.
    let kgp = db.one(&format!("select key from {} where key = $1", db.t("settings")), &[json!(PP_RULESET)]).await?.is_none();
    let (added, fresh_unapproved) = new_orders(sfg, &known, kgp);
    let date = |o: &SfgOrder| match &o.order_date {
        Day::None => Value::Null,
        Day::On(d) => json!(d),
        Day::Invalid => json!("Invalid Date"), // what the old script's report shows; the write itself fails in both
    };

    let mut unapproved = Vec::new();
    for o in fresh_unapproved {
        let day = match &o.order_date {
            Day::None => Value::Null,
            Day::On(d) => json!(d[..10]),
            Day::Invalid => bail!("Invalid time value"), // toISOString of a Date that is no date
        };
        unapproved.push(json!({ "prodOrder": o.prod_order, "party": o.party, "cable": o.fg_item, "orderDate": day }));
    }
    db.upsert("settings", json!({ "key": "club_unapproved" }), json!({ "key": "club_unapproved", "value": unapproved, "updated_by": "sync" }), json!({ "value": unapproved, "updated_by": "sync" })).await?;

    if !added.is_empty() {
        let new_order = |o: &&SfgOrder| {
            let (cores, size_sqmm, insulation) = parse_fg_item(o.fg_item.as_deref().unwrap_or(""));
            json!({ "prod_order": o.prod_order, "mc_no": o.mc_no, "party": o.party, "cable": o.fg_item, "order_date": date(o), "approved": o.approved, "cores": cores, "size_sqmm": size_sqmm, "insulation": insulation, "added_at": js::now_iso() })
        };
        db.create_many("kgp_orders", added.iter().map(new_order).collect(), false).await?;
        let note = |o: &&SfgOrder| change("order", &o.prod_order, "added", Value::Null, &format!("{} · {}", o.party.as_deref().unwrap_or(""), o.fg_item.as_deref().unwrap_or("")));
        // "added" rows carry no old value at all, where "finished" rows carry one that may be null
        let without_old = |mut c: Value| {
            c.as_object_mut().map(|m| m.remove("old_value"));
            c
        };
        db.create_many("club_changes", added.iter().map(note).map(without_old).collect(), false).await?;
    }

    let orders = find_many(db, "kgp_orders", &ORDER_FIELDS).await?;
    for (u, was) in refresh_orders(&orders, lines).iter().zip(&orders) {
        let key = json!({ "prod_order": u.prod_order });
        let mut data: Map<String, Value> = u.data.iter().map(|(f, v)| (snake(f), json!(v))).collect();
        data.insert("pending_from".into(), json!(u.pending_from));
        if u.to_confirm.is_empty() {
            // Prisma.DbNull: the column is set to NULL, and the old script's report shows it as {}
            let set = data.keys().map(|c| format!("\"{c}\" = r.\"{c}\"")).collect::<Vec<_>>().join(", ");
            let t = db.t("kgp_orders");
            let sql = format!("update {t} as t set {set}, \"to_confirm\" = null from jsonb_populate_record(null::{t}, $1::jsonb) r where t.\"prod_order\" = $2");
            let stored = Value::Object(data.clone());
            data.insert("to_confirm".into(), json!({}));
            db.exec_as(json!({ "op": "update", "table": "kgp_orders", "where": key, "data": whole_numbers(&Value::Object(data)) }), &sql, &[stored, json!(u.prod_order)]).await?;
        } else {
            data.insert("to_confirm".into(), Value::Object(u.to_confirm.iter().map(|(f, v)| (f.to_string(), json!(v))).collect()));
            db.update("kgp_orders", key, Value::Object(data)).await?;
        }
        // The day an order is finished is its actual FG ready date.
        let before = was.get("pendingFrom");
        if u.pending_from == "Done" && before.as_str() != Some("Done") {
            db.create("club_changes", change("order", &u.prod_order, "finished", before.to_value(), "Done")).await?;
        }
    }

    let fresh = find_many(db, "kgp_orders", &ORDER_FIELDS).await?;
    let lots = find_many(db, "kgp_lots", &LOT_FIELDS).await?;
    for ((lot_no, data), was) in lot_totals(&lots, &fresh).into_iter().zip(&lots) {
        let closed = data.get("status").is_some() && was.get("status").as_str() != Some("Closed");
        db.update("kgp_lots", json!({ "lot_no": lot_no }), data).await?;
        if closed {
            db.create("club_changes", change("lot", &lot_no, "status", was.get("status").to_value(), "Closed")).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values are what the old functions of lib/club/club.ts returned in Node for the same input
    // (tests/golden.mjs prints them from the old image).
    #[test]
    fn fg_items_are_read_as_the_old_code_reads_them() {
        assert_eq!(parse_fg_item("3.5 CORE X 300 SQ. MM. AL/ARD - WIRE (XLPE)"), (Some(3.5), Some(300.0), Some("XLPE".into())));
        assert_eq!(parse_fg_item("4 core x 95 sq mm pvc"), (Some(4.0), Some(95.0), Some("PVC".into())));
        assert_eq!(parse_fg_item("1.5 CORE X 2.5 SQMM xlpe"), (Some(1.5), Some(2.5), Some("XLPE".into())));
        assert_eq!(parse_fg_item("ACSR RACCOON"), (None, None, None));
        assert_eq!(parse_fg_item("12CORE 1.SQ.MM"), (Some(12.0), None, None));
    }

    #[test]
    fn balances_jumps_and_lot_totals_follow_the_old_code() {
        let t = crate::sfg::tests::fixture_tables();
        let golden = J::parse(include_str!("../tests/a/club.golden.json")).unwrap();

        let mut got: Vec<(String, Bal)> = sfg_balances(&t.lines).into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        got.sort_by(|a, b| a.0.cmp(&b.0));
        let want: Vec<(String, Bal)> = golden.get("balances").items().iter().map(|r| (r.items()[0].text(), std::array::from_fn(|i| r.items()[1].get(BAL_FIELDS[i].1).num()))).collect();
        assert_eq!(got, want);

        let J::Arr(orders) = J::parse(include_str!("../tests/a/orders.json")).unwrap() else { panic!() };
        let pairs = |j: &J| -> Vec<(String, f64)> {
            match j {
                J::Obj(m) => m.iter().filter(|(k, _)| k.ends_with("Km")).map(|(k, v)| (k.clone(), v.num())).collect(),
                _ => Vec::new(),
            }
        };
        let owned = |v: &[(&str, f64)]| -> Vec<(String, f64)> { v.iter().map(|(k, x)| (k.to_string(), *x)).collect() };
        for (u, want) in refresh_orders(&orders, &t.lines).iter().zip(golden.get("orders").items()) {
            assert_eq!(u.prod_order, want.get("prodOrder").text());
            assert_eq!(owned(&u.data), pairs(want.get("data")), "{}", u.prod_order);
            assert_eq!(u.pending_from, want.get("data").get("pendingFrom").text(), "{}", u.prod_order);
            assert_eq!(owned(&u.to_confirm), pairs(want.get("data").get("toConfirm")), "{}", u.prod_order);
        }
        assert_eq!(orders.len(), golden.get("orders").items().len());

        let J::Arr(lots) = J::parse(include_str!("../tests/a/lots.json")).unwrap() else { panic!() };
        let got: Vec<Value> = lot_totals(&lots, &orders).into_iter().map(|(lot, data)| whole_numbers(&json!([lot, data]))).collect();
        let want: Vec<Value> = golden.get("lots").items().iter().map(|l| whole_numbers(&l.to_value())).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn new_orders_follow_the_old_code() {
        let t = crate::sfg::tests::fixture_tables();
        let golden = J::parse(include_str!("../tests/a/club.golden.json")).unwrap();
        let J::Arr(orders) = J::parse(include_str!("../tests/a/orders.json")).unwrap() else { panic!() };
        // as before the sync added P126Y-0020, as tests/golden.mjs has it
        let known: HashSet<String> = orders.iter().map(|o| o.get("prodOrder").text()).filter(|o| o != "P126Y-0020").collect();
        for (kind, by_hod) in [("kgp", true), ("pp", false)] {
            let (added, unapproved) = new_orders(&t.sfg_orders, &known, by_hod);
            let ids = |v: Vec<&SfgOrder>| v.iter().map(|o| o.prod_order.clone()).collect::<Vec<_>>();
            let want = |k: &str| golden.get("newOrders").get(kind).get(k).items().iter().map(J::text).collect::<Vec<_>>();
            assert_eq!(ids(added), want("added"), "{kind}");
            assert_eq!(ids(unapproved), want("unapproved"), "{kind}");
        }
    }

    /// A column added to kgp_lots or kgp_orders changes what the old code stores in a snapshot: this crate must follow.
    #[test]
    fn field_lists_are_the_schemas() {
        let schema = include_str!("../../common/schema.prisma");
        let fields = |model: &str| -> Vec<&str> {
            let body = schema.split(&format!("model {model} {{")).nth(1).unwrap().split("\n}").next().unwrap();
            body.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("//") && !l.starts_with("@@")).filter_map(|l| l.split_whitespace().next()).collect()
        };
        assert_eq!(fields("KgpLot"), LOT_FIELDS);
        assert_eq!(fields("KgpOrder"), ORDER_FIELDS);
    }
}
