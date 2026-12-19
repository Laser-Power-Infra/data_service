//! The Poly Park HT plan: lib/dhulagori/ht-plan.ts (`htInputFromClone`, `storeHtInput`, `planHt`) and the reads of
//! lib/dhulagori/ht-load.ts (`loadHtPlan`) with `ppCounts` / `ppSizes` / `plantToday` of lib/club/load.ts.
//! Left out: the Kharagpur transfer challans (`planHt`'s `transfers`): loadHtPlan never passes them (J4).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use anyhow::Result;
use job_base::{js, json, Db, Value};
use regex::Regex;

use crate::{
    club::{L4_MC, PP_SERIES},
    lots::Meta,
    rules::{self, hold, hold_text, Armour, Hold, Item, Product, Route, Stage, HT_RULES, HT_STAGES},
    rules::Stage::*,
    sfg::{line_key, row_stage, Clone},
    util::{add_days, cmp16, group_by, mn, mx, opt, r3, re, rei, sha256_hex, text, truthy, unique, J},
};

/// Settings key of the HT plan input, stored by the Poly Park sync from a fresh SFG read (A2).
pub const PP_HT_INPUT: &str = "pp_ht_input";
const PP_COUNTS: &str = "pp_strip_wire_counts";
/// A4: under 1 % of a stage left = complete.
const LEFTOVER: f64 = 0.01;
const EPS: f64 = 1e-6;
/// J2: what a stage made may be used by the next stage from the next day.
const WAIT_DAYS: usize = 1;
const ARM_ORDER: [&str; 4] = ["Armouring No-1", "Armouring No-4", "Armouring No-6", "Multistrand 6"];
const EXT36: &str = "Extruder 36";

#[derive(Clone, Debug)]
pub struct HtLine {
    pub stage: Stage,
    pub item: String,
    pub net: f64,
    pub done: f64,
    pub unit: String,
    pub bom: Vec<String>,
    /// The SFG HOD of the line (E2 reads it for conductor and insulation).
    pub hod: Option<String>,
}

#[derive(Clone, Debug)]
pub struct HtOrderIn {
    pub prod_order: String,
    pub mc_no: Option<String>,
    pub party: Option<String>,
    pub party_ref: Option<String>,
    pub cable: Option<String>,
    pub approved: bool,
    pub category: Option<String>,
    pub lines: Vec<HtLine>,
}

#[derive(Clone, Debug)]
pub struct HtInput {
    pub pulled_at: String,
    pub orders: Vec<HtOrderIn>,
}

impl HtInput {
    /// The input as `JSON.stringify` writes it (its key order is hashed for the snapshot).
    pub(crate) fn to_j(&self) -> J {
        let line = |l: &HtLine| J::obj([("stage", l.stage.name().into()), ("item", (&l.item).into()), ("net", l.net.into()), ("done", l.done.into()), ("unit", (&l.unit).into()), ("bom", l.bom.clone().into()), ("hod", l.hod.clone().into())]);
        let order = |o: &HtOrderIn| {
            J::obj([
                ("prodOrder", (&o.prod_order).into()),
                ("mcNo", o.mc_no.clone().into()),
                ("party", o.party.clone().into()),
                ("partyRef", o.party_ref.clone().into()),
                ("cable", o.cable.clone().into()),
                ("approved", o.approved.into()),
                ("category", o.category.clone().into()),
                ("lines", J::Arr(o.lines.iter().map(line).collect())),
            ])
        };
        J::obj([("pulledAt", (&self.pulled_at).into()), ("orders", J::Arr(self.orders.iter().map(order).collect()))])
    }

    /// From the stored setting.
    fn from_value(v: &Value) -> HtInput {
        let s = |x: &Value| x.as_str().map(str::to_owned);
        let orders = v["orders"].as_array().into_iter().flatten().map(|o| HtOrderIn {
            prod_order: js::text(&o["prodOrder"]),
            mc_no: s(&o["mcNo"]),
            party: s(&o["party"]),
            party_ref: s(&o["partyRef"]),
            cable: s(&o["cable"]),
            approved: truthy(&o["approved"]),
            category: s(&o["category"]),
            lines: o["lines"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|l| {
                    Some(HtLine {
                        stage: Stage::from_name(l["stage"].as_str()?)?,
                        item: js::text(&l["item"]),
                        net: js::number(&l["net"]),
                        done: js::number(&l["done"]),
                        unit: js::text(&l["unit"]),
                        bom: l["bom"].as_array().into_iter().flatten().map(js::text).collect(),
                        hod: s(&l["hod"]),
                    })
                })
                .collect(),
        });
        HtInput { pulled_at: js::text(&v["pulledAt"]), orders: orders.collect() }
    }
}

/// The orders of the Poly Park series from a fresh SFG read: stage lines with net, done (A3), HOD and BOM.
pub fn ht_input_from_clone(c: &Clone) -> Result<HtInput> {
    let bom: HashMap<String, Vec<&Value>> = group_by(c.bom.iter(), |b| text(&b["BOM_ID"])).into_iter().collect();
    let rows = c.feed.iter().filter(|r| text(&r["PORD_NO"]).starts_with(PP_SERIES) && rules::product_of(&text(&r["FG_LEVEL_4_NAME"]), &text(&r["FG_ITEM_NAME"])).is_some());
    let mut orders = Vec::new();
    for (prod_order, rs) in group_by(rows, |r| text(&r["PORD_NO"])) {
        if rs.iter().any(|x| L4_MC.is_match(&text(&x["MC_NO"]))) {
            continue; // A1: L4 series MCs are never taken
        }
        // one line per stage, in the order the stages first came, with the SFG codes it has taken
        let mut lines: Vec<(HtLine, HashSet<String>)> = Vec::new();
        // P15 (MD 17-Dec-26): tapes of a CONDUCTING TAPE stage laid on the insulated core go into the taping job's BOM.
        let mut core_tapes: Vec<String> = Vec::new();
        let mats_of = |r: &Value| -> Vec<String> { bom.get(&text(&r["SFG_BOM"])).into_iter().flatten().map(|b| text(&b["RM_NAME"])).filter(|m| !m.is_empty()).collect() };
        for r in &rs {
            let raw = row_stage(r);
            if CONDUCT_TAPE.is_match(&raw) && CORE_WORD.is_match(&text(&r["SFG_NAME"])) {
                core_tapes.extend(mats_of(r));
            }
            let Some(stage) = Stage::of_sfg(&raw) else { continue };
            let net = crate::util::num(&r["SFG_NET_ORD_QTY"]);
            let mut done = c.done_of(r)?;
            if net > 0.0 && net - done < LEFTOVER * net {
                done = net; // A4
            }
            let code = text(&r["SFG_CODE"]);
            let k = line_key(r);
            let hod = match opt(&c.input(&k)["hod"]) {
                Some(h) => Some(h),
                None => c.parts(&k)?.iter().map(|s| text(&s["hod"])).find(|h| !h.is_empty()),
            };
            let mats = mats_of(r);
            match lines.iter_mut().find(|l| l.0.stage == stage) {
                None => lines.push((HtLine { stage, item: text(&r["SFG_NAME"]), net, done, unit: opt(&r["SFG_UM"]).unwrap_or_else(|| "KM".into()), bom: mats, hod }, HashSet::from([code]))),
                Some((l, codes)) => {
                    if codes.insert(code) {
                        l.net += net;
                        l.done += done;
                        l.bom = unique(l.bom.iter().cloned().chain(mats));
                        if l.hod.is_none() {
                            l.hod = hod;
                        }
                    }
                }
            }
        }
        if let Some((tap, _)) = lines.iter_mut().find(|l| l.0.stage == Taping).filter(|_| !core_tapes.is_empty()) {
            tap.bom = unique(tap.bom.iter().cloned().chain(core_tapes));
        }
        let r = rs[0];
        // O4 (MD 16-Dec-26): covered conductor is cured on Boiler 2 between insulation and rewinding. SFG has no curing
        // line, so the curing step is the insulation quantity; what is rewound (finish done) has been cured.
        let finish_done = lines.iter().find(|l| l.0.stage == Finish).map(|l| l.0.done).unwrap_or(0.0);
        if let Some(ins) = lines.iter().find(|l| l.0.stage == Insulation).map(|l| l.0.clone()).filter(|_| rules::product_of(&text(&r["FG_LEVEL_4_NAME"]), &text(&r["FG_ITEM_NAME"])) == Some(Product::Covered)) {
            let line = HtLine { stage: Curing, item: format!("Curing · {}", ins.item), net: ins.net, done: mn(ins.done, finish_done), unit: ins.unit, bom: Vec::new(), hod: ins.hod };
            lines.push((line, HashSet::from(["CURING".to_string()])));
        }
        orders.push(HtOrderIn {
            prod_order,
            mc_no: opt(&r["MC_NO"]),
            party: opt(&r["ACC_NAME"]),
            party_ref: opt(if r["PARTYREFNO"].is_null() { &r["PARTY_REF_NO"] } else { &r["PARTYREFNO"] }),
            cable: opt(&r["FG_ITEM_NAME"]),
            approved: text(&r["APPROVE_STATUS"]) == "APPROVED",
            category: opt(&r["FG_LEVEL_4_NAME"]),
            lines: lines.into_iter().map(|(l, _)| HtLine { net: r3(l.net), done: r3(mn(l.done, l.net)), ..l }).collect(),
        });
    }
    orders.sort_by(|a, b| cmp16(&a.prod_order, &b.prod_order));
    Ok(HtInput { pulled_at: c.pulled_at.clone(), orders })
}

/// Stores the HT input, and keeps every read as a snapshot so a card can be made "as of a date and time": the same data
/// as the newest snapshot only moves its last_seen_at.
pub async fn store_ht_input(db: &Db, input: &HtInput) -> Result<()> {
    let j = input.to_j();
    let (value, hash) = (j.value(), sha256_hex(&j.stringify()));
    let description = "Poly Park HT cable orders from SFG: stage lines, done, HOD and BOM (HT plan input, MD rules 12-Dec-26)";
    db.upsert("settings", json!({ "key": PP_HT_INPUT }), json!({ "key": PP_HT_INPUT, "value": value, "description": description, "updated_by": "sync" }), json!({ "value": value, "updated_by": "sync" })).await?;
    let last = db.one(&format!("select id, fingerprint from {} order by taken_at desc limit 1", db.t("source_snapshots")), &[]).await?;
    match last {
        Some(l) if l["fingerprint"] == hash => {
            db.update("source_snapshots", json!({ "id": l["id"] }), json!({ "last_seen_at": js::now_iso() })).await?;
        }
        _ => {
            db.create("source_snapshots", json!({ "trigger": "sync", "sfg_pulled_at": input.pulled_at, "fingerprint": hash, "data": value })).await?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct PlanLot {
    pub lot_no: String,
    pub run_order: f64,
    pub approved_by_md: bool,
}

#[derive(Clone, Debug)]
pub struct Row {
    pub day: String,
    pub machine: String,
    pub stage: Stage,
    pub prod_order: String,
    pub lot_no: String,
    pub party: String,
    pub cable: String,
    pub qty: f64,
    pub share: f64,
    /// J5: where the job's input comes from.
    pub feed: String,
    pub labels: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Held {
    pub prod_order: String,
    pub lot_no: String,
    pub party: String,
    pub stage: Stage,
    pub code: String,
    pub text: String,
}

/// What the cards read of an order of the plan.
#[derive(Clone, Debug)]
pub struct OrderView {
    pub prod_order: String,
    pub kv: Option<f64>,
    pub sqmm: Option<f64>,
    pub armour: Option<String>,
    /// The order's FINISH route: its first machine and its rule (the cards name a finish line by them).
    pub finish: Option<(Option<String>, String)>,
}

/// An order of a planned lot that is not planned at all.
#[derive(Clone, Debug)]
pub struct NotPlanned {
    pub prod_order: String,
    pub lot_no: Option<String>,
    pub code: String,
}

pub struct HtPlan {
    pub d0: String,
    pub pulled_at: String,
    pub lots: Vec<String>,
    pub rows: Vec<Row>,
    pub held: Vec<Held>,
    pub orders: Vec<OrderView>,
    pub not_planned: Vec<NotPlanned>,
}

struct Made {
    q: f64,
    from: usize,
    machine: String,
    day: String,
}

/// A stage of an order: net and done in the stage's own unit (core km up to taping).
struct St {
    net: f64,
    done: f64,
    planned: f64,
    made: Vec<Made>,
    route: Route,
    prev: Option<Stage>,
    k: f64,
}

struct O {
    prod_order: String,
    lot_no: String,
    party: String,
    cable: String,
    cores: Option<f64>,
    armour: Option<Armour>,
    armour_material: Option<String>,
    arm_key: Option<String>,
    group: Option<String>,
    /// General / IS conductor from the conductor name in SFG (P13 picks the Normal or IS armour size by it).
    grade: Option<&'static str>,
    kgp_core: bool,
    finish: Option<(Option<String>, String)>,
    st: HashMap<Stage, St>,
    chain: Vec<Stage>,
}

fn armour_key(a: Option<&Armour>) -> Option<String> {
    a.and_then(|a| a.size.as_ref().filter(|s| !s.is_empty()).map(|s| format!("{} {} {s}", if a.aluminium { "aluminium" } else { "steel" }, a.kind)))
}

static PROJECT: LazyLock<Regex> = LazyLock::new(|| re(r"\(([^()]+)\)\s*$"));
static LASER: LazyLock<Regex> = LazyLock::new(|| rei("LASER POWER"));
static ALUMIN_ROD: LazyLock<Regex> = LazyLock::new(|| rei("ALUMIN.*ROD"));
static STRIP_WIRE: LazyLock<Regex> = LazyLock::new(|| rei("STRIP|WIRE"));
static ROD: LazyLock<Regex> = LazyLock::new(|| rei("ROD"));
static CONDUCT_TAPE: LazyLock<Regex> = LazyLock::new(|| rei("CONDUCT.*TAPE"));
static CORE_WORD: LazyLock<Regex> = LazyLock::new(|| rei(r"\bCORE\b"));
/// P12 (MD 17-Dec-26): the stage order of HT AB cable, outer sheath before laying (and rewinding).
const AB_HT_ORDER: [Stage; 8] = [Conductor, Insulation, Curing, Taping, Inner, Armouring, Finish, Laying];

/// B8: the project of a Laser Power & Infra row is the text in brackets of its "Party Ref No.".
fn project_of(r: Option<&str>) -> Option<String> {
    PROJECT.captures(r.unwrap_or("")).map(|m| js::trim(&m[1]).to_string())
}

fn party_text(p: Option<&str>, r: Option<&str>) -> String {
    if !LASER.is_match(p.unwrap_or("")) {
        return p.unwrap_or("").to_string();
    }
    format!("{} · project: {}", p.unwrap_or(""), project_of(r).unwrap_or_else(|| "not in the Party Ref No. of the SFG pull".into()))
}

fn hold_key(prod_order: &str, s: Stage) -> String {
    format!("{prod_order}|{}", s.name())
}

fn mst1_first(r: &Route) -> bool {
    r.classes.iter().any(|c| c == "S61" || c == "HT_37_61")
}

struct Planner {
    os: Vec<O>,
    rows: Vec<Row>,
    hold_of: HashMap<String, Hold>,
    used: HashMap<(String, usize), f64>,
    d: usize,
    day: String,
    planned: f64,
}

impl Planner {
    fn cap(&self, m: &str) -> f64 {
        1.0 - self.used.get(&(m.to_string(), self.d)).copied().unwrap_or(0.0)
    }

    fn occupy(&mut self, m: &str, share: f64) {
        *self.used.entry((m.to_string(), self.d)).or_insert(0.0) += share;
    }

    fn held(&self, o: usize, s: Stage) -> bool {
        self.hold_of.contains_key(&hold_key(&self.os[o].prod_order, s))
    }

    fn left(&self, o: usize, s: Stage) -> f64 {
        let x = &self.os[o].st[&s];
        mx(0.0, x.net - x.done - x.planned)
    }

    /// What the stage before finished and may be used today (up to yesterday).
    fn usable(&self, o: usize, s: Stage) -> f64 {
        let x = &self.os[o].st[&s];
        x.done + x.made.iter().fold(0.0, |a, m| a + if m.from <= self.d { m.q } else { 0.0 })
    }

    /// The first stage has no limit (rod, or core from Kharagpur, taken as available: J4).
    fn feed(&self, o: usize, s: Stage) -> f64 {
        let x = &self.os[o].st[&s];
        match x.prev {
            Some(p) => self.usable(o, p) - (x.done + x.planned),
            None => f64::INFINITY,
        }
    }

    fn feed_text(&self, o: usize, s: Stage, q: f64) -> String {
        let (ob, x) = (&self.os[o], &self.os[o].st[&s]);
        let Some(prev) = x.prev else {
            return if s == Stage::Conductor { "Aluminium rod · store" } else if ob.kgp_core { "Core · Kharagpur (E2)" } else { "–" }.to_string();
        };
        let pv = &ob.st[&prev];
        let stock = pv.done - (x.done + x.planned);
        let last = pv.made.iter().rev().find(|m| m.from <= self.d);
        match last {
            // `!(q <= stock + EPS)`: true for NaN too, as in JavaScript
            Some(l) if !matches!(q.partial_cmp(&(stock + EPS)), Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal)) => {
                if stock > EPS {
                    format!("{} · stock + {} · {}", prev.label(), l.machine, l.day)
                } else {
                    format!("{} · {} · {}", prev.label(), l.machine, l.day)
                }
            }
            _ => format!("{} · stock", prev.label()),
        }
    }

    fn put(&mut self, o: usize, s: Stage, machine: &str, rate: f64, qty: f64, labels: Vec<String>) -> f64 {
        let k = self.os[o].st[&s].k;
        let rc = rate / k;
        let q = mn(qty, self.cap(machine) * rc);
        if q <= EPS {
            return 0.0;
        }
        let feed = self.feed_text(o, s, q);
        self.occupy(machine, q / rc);
        let (day, d) = (self.day.clone(), self.d);
        let x = self.os[o].st.get_mut(&s).expect("stage");
        x.planned += q;
        x.made.push(Made { q, from: d + WAIT_DAYS, machine: machine.to_string(), day: day.clone() });
        let ob = &self.os[o];
        self.rows.push(Row { day, machine: machine.to_string(), stage: s, prod_order: ob.prod_order.clone(), lot_no: ob.lot_no.clone(), party: ob.party.clone(), cable: ob.cable.clone(), qty: r3(q * k), share: r3(q / rc), feed, labels });
        self.planned += q;
        q
    }

    fn fixed(&mut self, machine: &str, share: f64, cable: String, label: String, stage: Stage, feed: &str) {
        self.occupy(machine, share);
        self.rows.push(Row { day: self.day.clone(), machine: machine.to_string(), stage, prod_order: "–".into(), lot_no: "–".into(), party: "–".into(), cable, qty: 0.0, share, feed: feed.into(), labels: vec![label] });
    }

    /// I2 "coming": armouring balance whose stages before it are not held.
    fn coming(&self, o: usize) -> bool {
        let ob = &self.os[o];
        let end = ob.chain.iter().position(|s| *s == Stage::Armouring).unwrap_or(ob.chain.len().saturating_sub(1));
        ob.chain[..end].iter().all(|&s| !(self.left(o, s) > EPS && self.held(o, s)))
    }
}

/// `planHt`: the plan. `counts` = the wire / strip count per cable name (B5), `sizes` = the Normal / IS aluminium armour
/// size per cable name (P13), both in the order JavaScript walks them. Orders are taken from the lots ticked
/// "Approved by MD" only (A5).
pub fn plan_ht(input: &HtInput, lots: &[PlanLot], orders: &[Meta], counts: &[(String, Value)], sizes: &[(String, Value)], d0: &str) -> HtPlan {
    let days = 120;
    let lots: HashMap<&str, &PlanLot> = lots.iter().filter(|l| l.approved_by_md).map(|l| (l.lot_no.as_str(), l)).collect();
    let mut by_no: HashMap<String, HtOrderIn> = input.orders.iter().map(|o| (o.prod_order.clone(), o.clone())).collect();
    // B9: an order split over lots on the lot sheet is planned part by part, "P126Y-01037 (part 2)" in its own lot.
    let mut meta_orders: Vec<Meta> = Vec::new();
    for (po, ms) in group_by(orders.iter(), |m| if m.part.is_some() { m.prod_order.clone() } else { format!("{}|single", m.prod_order) }) {
        if ms[0].part.is_none() {
            meta_orders.extend(ms.into_iter().cloned());
            continue;
        }
        let o = by_no.get(&po).cloned();
        let mut parts = ms;
        parts.sort_by(|a, b| a.part.partial_cmp(&b.part).unwrap_or(std::cmp::Ordering::Equal));
        let km = |m: &Meta| mx(0.0, m.part_km.unwrap_or(0.0));
        let total = parts.iter().fold(0.0, |s, m| s + km(m));
        let share = |m: &Meta| if total > 0.0 { km(m) / total } else { 1.0 / parts.len() as f64 };
        for (i, m) in parts.iter().enumerate() {
            let name = format!("{po} (part {})", js::num_str(m.part.unwrap_or(0.0)));
            let (w, before) = (share(m), parts[..i].iter().fold(0.0, |s, x| s + share(x)));
            if let Some(o) = &o {
                let lines = o.lines.iter().map(|l| {
                    let net = l.net * w;
                    HtLine { net: r3(net), done: r3(mn(net, mx(0.0, l.done - l.net * before))), ..l.clone() }
                });
                by_no.insert(name.clone(), HtOrderIn { prod_order: name.clone(), lines: lines.collect(), ..o.clone() });
            }
            meta_orders.push(Meta { prod_order: name, ..(*m).clone() });
        }
    }
    // A5: only the orders of the MD-approved lots.
    let mut metas: Vec<&Meta> = meta_orders.iter().filter(|m| m.lot().is_some_and(|l| lots.contains_key(l))).collect();
    // A4: outer sheath complete (under 1 % left) = the order is complete; no earlier stage is planned for it.
    let finished = |o: &HtOrderIn| o.lines.iter().any(|l| l.stage == Stage::Finish && l.net > 0.0 && l.net - l.done < LEFTOVER * l.net);
    metas.sort_by(|a, b| {
        let (la, lb) = (lots[a.lot().unwrap_or_default()], lots[b.lot().unwrap_or_default()]);
        la.run_order.partial_cmp(&lb.run_order).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.run_order_in_lot.unwrap_or(1e9).partial_cmp(&b.run_order_in_lot.unwrap_or(1e9)).unwrap_or(std::cmp::Ordering::Equal)).then_with(|| cmp16(&a.prod_order, &b.prod_order))
    });
    let not_planned: Vec<NotPlanned> = metas
        .iter()
        .filter_map(|m| match by_no.get(&m.prod_order) {
            None => Some(NotPlanned { prod_order: m.prod_order.clone(), lot_no: m.lot_no.clone(), code: "Q2".into() }),
            Some(o) if !o.approved => Some(NotPlanned { prod_order: m.prod_order.clone(), lot_no: m.lot_no.clone(), code: "A1".into() }),
            Some(_) => None,
        })
        .collect();

    let mut os: Vec<O> = Vec::new();
    for meta in metas.iter().filter(|m| by_no.get(&m.prod_order).is_some_and(|o| o.approved && !finished(o))) {
        let inp = &by_no[&meta.prod_order];
        let lines: HashMap<Stage, &HtLine> = inp.lines.iter().map(|l| (l.stage, l)).collect();
        let arm_bom: &[String] = lines.get(&Stage::Armouring).map(|l| l.bom.as_slice()).unwrap_or(&[]);
        // B7: "Aluminium Wire Rod" = aluminium wire armour (no size); aluminium strip; steel wire / strip with size as written.
        let material = arm_bom.iter().find(|b| STRIP_WIRE.is_match(b) && !ROD.is_match(b)).or_else(|| arm_bom.iter().find(|b| ALUMIN_ROD.is_match(b))).cloned();
        let parsed = match &material {
            Some(m) if ALUMIN_ROD.is_match(m) => Some(Armour { kind: "wire", aluminium: true, size: None }),
            m => rules::parse_armour(m.as_deref()),
        };
        let cable = inp.cable.as_deref();
        // P13 (MD 17-Dec-26): aluminium armour size from the Strip-Wire Count table, Normal or IS size by the conductor in SFG.
        let grade = rules::grade_of(lines.get(&Conductor).map(|l| l.item.as_str()));
        let table_size = parsed.as_ref().filter(|a| a.aluminium && a.size.as_deref().is_none_or(str::is_empty)).and_then(|_| rules::armour_size_of(sizes, cable, grade)).filter(|z| !z.is_empty());
        let armour = match (parsed, table_size) {
            (Some(a), Some(size)) => Some(Armour { size: Some(size), ..a }),
            (a, _) => a,
        };
        let category = inp.category.as_deref().unwrap_or("HT POWER CABLE");
        // Covered conductor is single core; its item name says no "CORE" (MD rules O, 16-Dec-26).
        let cores = rules::cores_of(cable.unwrap_or("")).or_else(|| (rules::product_of(category, cable.unwrap_or("")) == Some(Product::Covered)).then_some(1.0));
        let item = Item {
            cable: inp.cable.clone(),
            kv: rules::kv_of(cable.unwrap_or("")),
            sqmm: rules::sqmm_of(cable.unwrap_or("")),
            cores,
            bom: inp.lines.iter().map(|l| (l.stage, l.bom.clone())).collect(),
            armour: armour.clone(),
            count: rules::count_of(counts, cable),
            party: inp.party.clone(),
            project: project_of(inp.party_ref.as_deref()),
            ins_hod: lines.get(&Insulation).and_then(|l| l.hod.clone()),
        };
        // C7, M, N, O: covered conductor, LT and AB cable have their own routing; HT power cable as before.
        let product = rules::product_of(category, cable.unwrap_or("")).unwrap_or(Product::Ht);
        // E2: a Kharagpur HOD up to core = conductor and insulation are not planned here.
        let hod = if product == Product::Ht { [Stage::Conductor, Stage::Insulation].iter().find_map(|s| lines.get(s).and_then(|l| l.hod.as_deref()).filter(|h| rules::kgp_hod(Some(h)))) } else { None };
        let stages: Vec<Stage> = inp.lines.iter().map(|l| l.stage).filter(|s| !(hod.is_some() && matches!(s, Stage::Conductor | Stage::Insulation))).collect();
        let cond_item = lines.get(&Stage::Conductor).map(|l| l.item.as_str());
        let routes = if product == Product::Ht { rules::ht_routes(&item, &stages) } else { rules::other_routes(product, &item, &stages, cond_item) };
        // P12 (MD 17-Dec-26): HT AB cable: core, taping, outer sheath, then laying and rewinding.
        let order = if product == Product::AbHt { AB_HT_ORDER } else { HT_STAGES };
        let chain: Vec<Stage> = order.into_iter().filter(|s| routes.iter().any(|r| r.stage == *s)).collect();
        let finish = routes.iter().find(|r| r.stage == Finish).map(|r| (r.choices.first().map(|c| c.machine.clone()), r.rule.clone()));
        // J3: core km <-> cable km by the order's own net quantities.
        let cable_net = [Stage::Finish, Stage::Armouring, Stage::Inner, Stage::Laying].iter().map(|s| lines.get(s).map(|l| l.net).unwrap_or(0.0)).find(|n| *n > 0.0).unwrap_or(0.0);
        let mut st = HashMap::new();
        for (i, &s) in chain.iter().enumerate() {
            let l = lines[&s];
            let k = if s.core() { if cable_net > 0.0 && l.net > 0.0 { l.net / cable_net } else { cores.unwrap_or(1.0) } } else { 1.0 };
            st.insert(s, St { net: l.net / k, done: l.done / k, planned: 0.0, made: Vec::new(), route: routes.iter().find(|r| r.stage == s).cloned().expect("route"), prev: if i > 0 { Some(chain[i - 1]) } else { None }, k });
        }
        let group = match (item.kv, lines.get(&Stage::Conductor)) {
            (Some(kv), Some(cond)) => Some(format!("{} kV · {} · {}", js::num_str(kv), cond.item, if rules::conductor_taped(&cond.bom) { "taping over conductor" } else { "no taping" })),
            _ => None,
        };
        os.push(O {
            prod_order: meta.prod_order.clone(),
            lot_no: meta.lot_no.clone().unwrap_or_default(),
            party: party_text(inp.party.as_deref(), inp.party_ref.as_deref()),
            cable: inp.cable.clone().unwrap_or_default(),
            cores,
            armour,
            armour_material: material,
            arm_key: None,
            group,
            grade,
            kgp_core: hod.is_some(),
            finish,
            st,
            chain,
        });
        let o = os.last_mut().expect("order");
        o.arm_key = armour_key(o.armour.as_ref());
    }
    let views: Vec<OrderView> = os
        .iter()
        .map(|o| {
            let inp = &by_no[&o.prod_order];
            let c = inp.cable.as_deref().unwrap_or("");
            OrderView { prod_order: o.prod_order.clone(), kv: rules::kv_of(c), sqmm: rules::sqmm_of(c), armour: o.arm_key.clone().or_else(|| o.armour_material.clone()), finish: o.finish.clone() }
        })
        .collect();

    let mut pl = Planner { os, rows: Vec::new(), hold_of: HashMap::new(), used: HashMap::new(), d: 0, day: String::new(), planned: 0.0 };
    for oi in 0..pl.os.len() {
        let o = &pl.os[oi];
        let mut set: Vec<(String, Hold)> = Vec::new();
        if o.cores.is_none() {
            for &s in &o.chain {
                set.push((hold_key(&o.prod_order, s), hold("Q3", "Cores not in the item name.")));
            }
        }
        for &s in &o.chain {
            let x = &o.st[&s];
            if let Some(h) = &x.route.hold {
                set.push((hold_key(&o.prod_order, s), h.clone()));
            } else if s == Stage::Armouring && o.arm_key.is_none() {
                // B1 / I2: lots and the size campaign go by armour size; aluminium armour size from the Strip-Wire Count table (P13).
                let h = match (o.armour.as_ref().is_some_and(|a| a.aluminium), o.grade) {
                    (false, _) => hold("Q3", "Armour size not in the armouring BOM."),
                    (true, Some(g)) => hold("B6", &format!("Item: {} – {} size needed.", by_no[&o.prod_order].cable.as_deref().unwrap_or("–"), if g == "IS" { "IS" } else { "Normal" })),
                    (true, None) => hold("Q3", "General / IS not in the conductor name, so the Normal or IS armour size cannot be picked (P13)."),
                };
                set.push((hold_key(&o.prod_order, s), h));
            }
        }
        pl.hold_of.extend(set);
    }

    let long_lines: Vec<String> = HT_RULES["insulation"]["longRun"]["lines"].as_array().into_iter().flatten().map(js::text).collect();
    let change_days = js::number(&HT_RULES["insulation"]["longRun"]["changeDays"]);
    // H4: an inner <-> outer sheath change on an extruder (about 6 hours) as a share of the machine day.
    let sheath_change = js::number(&HT_RULES["sheathLimits"]["changeHours"]) / js::number(&HT_RULES["sheathLimits"]["dayHours"]);
    let mut mode: HashMap<String, Stage> = HashMap::new(); // H4: what each extruder is running now
    let mut arm_size: HashMap<&str, String> = HashMap::new(); // I2
    let mut run_group: HashMap<String, String> = HashMap::new(); // E5
    let mut idle = 0;
    let all: Vec<usize> = (0..pl.os.len()).collect();

    for d in 0..days {
        pl.d = d;
        pl.day = add_days(d0, d as i64);
        pl.planned = 0.0;

        // I2: armouring machines keep their armour size while cable of it is ready or coming; else the next lot's size.
        for m in ARM_ORDER {
            let pool: Vec<usize> = all
                .iter()
                .copied()
                .filter(|&o| {
                    let Some(x) = pl.os[o].st.get(&Stage::Armouring) else { return false };
                    if pl.held(o, Stage::Armouring) || pl.left(o, Stage::Armouring) <= EPS || pl.os[o].arm_key.is_none() {
                        return false;
                    }
                    let ch: Vec<&str> = x.route.choices.iter().map(|c| c.machine.as_str()).collect();
                    ch.iter().position(|c| *c == m).is_some_and(|i| ch[..i].iter().all(|e| pl.cap(e) <= EPS)) // J1
                })
                .collect();
            if pool.is_empty() {
                continue;
            }
            let ready = |pl: &Planner, o: usize| mn(pl.left(o, Stage::Armouring), pl.feed(o, Stage::Armouring)) > EPS;
            let mut size = arm_size.get(m).cloned();
            let mut change = false;
            let keep = size.as_ref().is_some_and(|sz| pool.iter().any(|&o| pl.os[o].arm_key.as_ref() == Some(sz) && (ready(&pl, o) || pl.coming(o))));
            if !keep {
                let Some(&first) = pool.iter().find(|&&o| ready(&pl, o)) else { continue };
                change = size.is_some() && pl.os[first].arm_key != size;
                size = pl.os[first].arm_key.clone();
                arm_size.insert(m, size.clone().unwrap_or_default());
            }
            let size = size.unwrap_or_default();
            let mine: Vec<usize> = pool.iter().copied().filter(|&o| pl.os[o].arm_key.as_deref() == Some(size.as_str())).collect();
            for o in mine {
                if pl.cap(m) <= EPS {
                    break;
                }
                let q = mn(pl.left(o, Stage::Armouring), pl.feed(o, Stage::Armouring));
                if q <= EPS {
                    continue;
                }
                let rate = pl.os[o].st[&Stage::Armouring].route.choices.iter().find(|c| c.machine == m).and_then(|c| c.rate).unwrap_or(0.0); // JavaScript: null / k is 0
                let labels = if change { vec![format!("Size change → {size}")] } else { Vec::new() };
                if pl.put(o, Stage::Armouring, m, rate, q, labels) > EPS {
                    change = false;
                }
            }
        }

        // E5: each long-run line keeps its run group while that group has ready core; then the next group with ready core:
        // a ready item similar to the running one (same kV, conductor size and type) first (P2), then the same kV (E5a), then
        // lot order (P2), with a change of half a day (E5e, P1). Never idle waiting (E5g).
        for line in &long_lines {
            let mine: Vec<usize> = all
                .iter()
                .copied()
                .filter(|&o| {
                    let Some(x) = pl.os[o].st.get(&Stage::Insulation) else { return false };
                    pl.os[o].group.is_some() && x.route.choices.first().is_some_and(|c| c.machine == *line) && !pl.held(o, Stage::Insulation) && mn(pl.left(o, Stage::Insulation), pl.feed(o, Stage::Insulation)) > EPS
                })
                .collect();
            let cur = run_group.get(line).cloned();
            if cur.as_ref().is_some_and(|cur| mine.iter().any(|&o| pl.os[o].group.as_ref() == Some(cur))) {
                continue;
            }
            let kv = cur.as_ref().map(|c| c.split(" · ").next().unwrap_or("").to_string()).filter(|k| !k.is_empty());
            let similar = cur.as_ref().map(|c| c.split(" · ").take(2).collect::<Vec<_>>().join(" · ")).filter(|k| !k.is_empty());
            let starts = |o: usize, head: &Option<String>| head.as_ref().is_some_and(|h| pl.os[o].group.as_deref().unwrap_or("").starts_with(&format!("{h} ·")));
            let next = mine.iter().copied().find(|&o| starts(o, &similar)).or_else(|| mine.iter().copied().find(|&o| starts(o, &kv))).or_else(|| mine.first().copied());
            let Some(next) = next else { continue };
            let next_group = pl.os[next].group.clone().unwrap_or_default();
            if let Some(cur) = &cur {
                let share = mn(change_days, pl.cap(line));
                pl.fixed(line, share, format!("{cur} → {next_group}"), "Run change ½ day (E5e)".to_string(), Stage::Insulation, "–");
            }
            run_group.insert(line.clone(), next_group);
        }

        // Every other stage: order by order in lot order, each on its first machine with room (J1).
        let mst1_first_open = all.iter().any(|&o| pl.os[o].st.get(&Stage::Conductor).is_some_and(|x| mst1_first(&x.route)) && pl.left(o, Stage::Conductor) > EPS && !pl.held(o, Stage::Conductor));
        // H5: Extruder 36 takes inner sheath only on a day it has no outer load (outer work for it ready at the start of the day).
        let outer_on36 = all.iter().any(|&o| pl.os[o].st.get(&Stage::Finish).is_some_and(|x| x.route.choices.iter().any(|c| c.machine == EXT36)) && !pl.held(o, Stage::Finish) && mn(pl.left(o, Stage::Finish), pl.feed(o, Stage::Finish)) > EPS);
        // H4: long runs: first every job of the sheath each extruder is running now; a change to the other sheath only in the
        // second pass, when the extruder still has room, at about 6 hours a change.
        for pass in [1, 2] {
            for &o in &all {
                for s in pl.os[o].chain.clone() {
                    if s == Stage::Armouring || pl.held(o, s) {
                        continue;
                    }
                    let mut q = mn(pl.left(o, s), pl.feed(o, s));
                    if q <= EPS {
                        continue;
                    }
                    let (choices, route) = (pl.os[o].st[&s].route.choices.clone(), pl.os[o].st[&s].route.clone());
                    let extruder = matches!(s, Stage::Inner | Stage::Finish);
                    for c in &choices {
                        if q <= EPS {
                            break;
                        }
                        let Some(rate) = c.rate else {
                            // The next choice has no rule rate: what is left today waits (never planned at a guessed rate).
                            let key = format!("{}|later", hold_key(&pl.os[o].prod_order, s));
                            let h = Hold { code: "Q1".into(), text: format!("{} {}: {}.", hold_text("Q1").unwrap_or_default(), c.machine, c.why) };
                            pl.hold_of.insert(key, h);
                            break;
                        };
                        if pl.cap(&c.machine) <= EPS {
                            continue;
                        }
                        if s == Stage::Inner && c.machine == EXT36 && outer_on36 {
                            continue; // H5
                        }
                        if extruder && mode.get(&c.machine).is_some_and(|m| *m != s) {
                            if pass == 1 || pl.cap(&c.machine) <= sheath_change + EPS {
                                continue; // H4: keep the run; change only with room left
                            }
                            let was = mode[&c.machine];
                            pl.fixed(&c.machine, sheath_change, format!("{} → {}", was.label(), s.label()), "Inner ↔ outer sheath change ~6 h (H4)".into(), s, "Sheath change on the extruder");
                            mode.insert(c.machine.clone(), s);
                        }
                        if c.machine == "MST-1" && !mst1_first(&route) && mst1_first_open {
                            continue; // D9: other >= 300 sq mm only when MST-1 is free
                        }
                        if long_lines.contains(&c.machine) && !matches!((run_group.get(&c.machine), &pl.os[o].group), (Some(a), Some(b)) if a == b) {
                            break; // E5d: no run is broken; the job waits
                        }
                        let got = pl.put(o, s, &c.machine, rate, q, Vec::new());
                        if got > EPS {
                            q -= got;
                            if extruder {
                                mode.insert(c.machine.clone(), s);
                            }
                        }
                    }
                }
            }
        }
        idle = if pl.planned > EPS { 0 } else { idle + 1 };
        if idle >= 20 {
            break; // nothing could move for 20 days: the rest waits for a held stage
        }
    }

    // What is left: the stage's own hold, else the hold it waits for, else not finished in the window.
    let mut held = Vec::new();
    for o in 0..pl.os.len() {
        let ob = &pl.os[o];
        for (i, &s) in ob.chain.iter().enumerate() {
            let rest = pl.left(o, s);
            if rest <= 1e-3 {
                continue;
            }
            let key = hold_key(&ob.prod_order, s);
            let own = pl.hold_of.get(&key).or_else(|| pl.hold_of.get(&format!("{key}|later")));
            let up = ob.chain[..i].iter().copied().find(|&u| pl.hold_of.contains_key(&hold_key(&ob.prod_order, u)) && pl.left(o, u) > 1e-3);
            let (code, text) = match (own, up) {
                (Some(h), _) => (h.code.clone(), h.text.clone()),
                (None, Some(u)) => {
                    let h = &pl.hold_of[&hold_key(&ob.prod_order, u)];
                    (h.code.clone(), format!("Waits for {}: {}", u.label(), h.text))
                }
                (None, None) => ("–".to_string(), format!("Not finished within {days} days.")),
            };
            held.push(Held { prod_order: ob.prod_order.clone(), lot_no: ob.lot_no.clone(), party: ob.party.clone(), stage: s, code, text });
        }
    }
    let lots = unique(pl.os.iter().map(|o| o.lot_no.clone()));
    HtPlan { d0: d0.to_string(), pulled_at: input.pulled_at.clone(), lots, rows: pl.rows, held, orders: views, not_planned }
}

/// The Poly Park HT plan as the cards read it (lib/dhulagori/ht-load.ts `loadHtPlan`): the HT input the sync stored, the
/// lots of the Club & Run working sheet (the app's own lots until the sheet has been read), and the MD's counts.
/// None when no HT input was stored yet.
pub async fn load_ht_plan(db: &Db) -> Result<Option<(HtPlan, HtInput)>> {
    let Some(inp) = crate::setting(db, PP_HT_INPUT).await? else { return Ok(None) };
    let app_lots = db.rows(&format!("select lot_no, run_order, approved_by_md from {}", db.t("kgp_lots")), &[]).await?;
    let app_orders = db.rows(&format!("select prod_order, lot_no, run_order_in_lot from {}", db.t("kgp_orders")), &[]).await?;
    let app_counts = crate::setting(db, PP_COUNTS).await?.unwrap_or_default();
    let sheet = crate::setting(db, crate::lots::PP_HT_LOTS).await?.unwrap_or_default();
    // P13: the app's Strip-Wire Count, and over it the lot sheet's Strip-Wire Count table; sizes from that table.
    let counts = rules::spread(rules::jsonb_entries(&app_counts), rules::jsonb_entries(&sheet["stripWire"]["counts"]));
    let sizes = rules::jsonb_entries(&sheet["stripWire"]["sizes"]);
    let from_sheet = truthy(&sheet["readAt"]);
    let (lot_rows, order_rows): (&[Value], &[Value]) = if from_sheet { (sheet["lots"].as_array().map(Vec::as_slice).unwrap_or(&[]), sheet["orders"].as_array().map(Vec::as_slice).unwrap_or(&[])) } else { (&app_lots, &app_orders) };
    let lots: Vec<PlanLot> = lot_rows
        .iter()
        .map(|l| {
            let (no, run, ok) = if from_sheet { (&l["lotNo"], &l["runOrder"], &l["approvedByMd"]) } else { (&l["lot_no"], &l["run_order"], &l["approved_by_md"]) };
            PlanLot { lot_no: js::text(no), run_order: js::number(run), approved_by_md: truthy(ok) }
        })
        .collect();
    let orders: Vec<Meta> = if from_sheet {
        order_rows.iter().map(Meta::from_sheet).collect()
    } else {
        order_rows.iter().map(|o| Meta { prod_order: js::text(&o["prod_order"]), lot_no: o["lot_no"].as_str().map(str::to_owned), run_order_in_lot: o["run_order_in_lot"].as_f64(), part: None, part_km: None }).collect()
    };
    let input = HtInput::from_value(&inp);
    let plan = plan_ht(&input, &lots, &orders, &counts, &sizes, &js::today_ist());
    Ok(Some((plan, input)))
}

