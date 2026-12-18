//! The MD's Poly Park routing rules as pure functions: for one order and one stage, the machines in order of choice
//! and the rule rate on each. lib/dhulagori/ht-rules.ts (HT power cable) and other-routes.ts (covered conductor, LT,
//! AB cable), with `countOf` and `parseArmour` of lib/club/polypark.ts. The rules are data: prisma/data/polypark_ht_rules.json.

use std::sync::LazyLock;

use job_base::{js, Value};
use regex::Regex;

use crate::util::{re, rei};

pub static HT_RULES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../../../prisma/data/polypark_ht_rules.json")).expect("polypark_ht_rules.json"));

/// The HT stages the plan runs (A6), in process order.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Stage {
    Conductor,
    Insulation,
    Taping,
    Laying,
    Inner,
    Armouring,
    Finish,
}
use Stage::*;

pub const HT_STAGES: [Stage; 7] = [Conductor, Insulation, Taping, Laying, Inner, Armouring, Finish];

impl Stage {
    pub fn name(self) -> &'static str {
        ["CONDUCTOR", "INSULATION", "TAPING", "LAYING", "INNER", "ARMOURING", "FINISH"][self as usize]
    }
    pub fn from_name(s: &str) -> Option<Stage> {
        HT_STAGES.into_iter().find(|x| x.name() == s)
    }
    /// STAGE_LABEL.
    pub fn label(self) -> &'static str {
        ["Conductor", "Insulation", "Taping", "Laying", "Inner sheath", "Armouring", "Outer sheath"][self as usize]
    }
    /// J3: core km up to taping; cable km from laying.
    pub fn core(self) -> bool {
        matches!(self, Conductor | Insulation | Taping)
    }
}

/// HOLD_TEXT: the MD's to-confirm points (K...), then the texts of what the rules or SFG do not give.
pub fn hold_text(code: &str) -> Option<String> {
    let own = match code {
        "E2" => "Core of this item is made only on Sioplas 4 (KGP): it comes into the Poly Park plan only through the HOD rule (E2), and the SFG HOD of this order is not Kharagpur.",
        "B6" => "Aluminium armour size and count come from the IS (B6): the diameter under armour (B6b) and the armour for it (B6c) need the IS construction tables, not loaded in the app yet.",
        "Q1" => "Rate to confirm: the rules give no rate, or two different rates, for this item on this machine.",
        "Q2" => "Machine to confirm: no machine rule covers this item.",
        "Q3" => "Not in SFG: the item name or BOM does not give what the rule needs.",
        "Q5" => "Wire / strip count to confirm: none filled on the Strip-Wire Count tab (B5).",
        _ => return HT_RULES["toConfirm"].as_array().into_iter().flatten().filter(|p| p[0] == code).last().map(|p| js::text(&p[1])),
    };
    Some(own.to_string())
}

#[derive(Clone, Debug, PartialEq)]
pub struct Hold {
    pub code: String,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct Choice {
    pub machine: String,
    pub rate: Option<f64>,
    pub why: String,
}

#[derive(Clone, Debug)]
pub struct Route {
    pub stage: Stage,
    pub classes: Vec<String>,
    pub choices: Vec<Choice>,
    pub hold: Option<Hold>,
}

pub fn hold(code: &str, extra: &str) -> Hold {
    let text = hold_text(code).unwrap_or_else(|| code.to_string());
    Hold { code: code.to_string(), text: if extra.is_empty() { text } else { format!("{text} {extra}") } }
}

fn held(stage: Stage, code: &str, extra: &str) -> Route {
    Route { stage, classes: Vec::new(), choices: Vec::new(), hold: Some(hold(code, extra)) }
}

fn strs(v: &Value) -> Vec<&str> {
    v.as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

fn class_label(t: &Value, c: &str) -> String {
    t["classes"][c].as_str().unwrap_or(c).to_string()
}

/// The machines of a set of classes: every choice row whose classes match, less the rows another matching row
/// replaces ("over"); a machine must be in every row left. None = no row.
fn machines_of(t: &Value, classes: &[String]) -> Option<Vec<String>> {
    let hit: Vec<&Value> = t["choice"].as_array().into_iter().flatten().filter(|r| strs(&r["classes"]).iter().any(|c| classes.iter().any(|x| x == c))).collect();
    let left: Vec<&Value> = hit.iter().filter(|r| !hit.iter().any(|o| strs(&o["over"]).contains(&r["code"].as_str().unwrap_or("")))).copied().collect();
    let first = left.first()?;
    Some(strs(&first["machines"]).into_iter().filter(|m| left.iter().all(|r| strs(&r["machines"]).contains(m))).map(str::to_owned).collect())
}

/// The rule rate of a machine for a set of classes: one value, or None when none or two different ones apply.
fn rate_of(t: &Value, machine: &str, classes: &[String]) -> (Option<f64>, String) {
    let hit: Vec<&Value> = t["rates"].as_array().into_iter().flatten().filter(|r| r[0] == machine && classes.contains(&js::text(&r[1]))).collect();
    let replaced: Vec<&str> = hit.iter().flat_map(|r| strs(&t["rateOver"][js::text(&r[1])])).collect();
    let rows: Vec<&Value> = hit.iter().filter(|r| !replaced.contains(&js::text(&r[1]).as_str())).copied().collect();
    let mut values: Vec<f64> = Vec::new();
    for r in &rows {
        let v = js::number(&r[2]);
        if !values.iter().any(|x| *x == v || (x.is_nan() && v.is_nan())) {
            values.push(v);
        }
    }
    match values.len() {
        1 => (Some(values[0]), rows.iter().map(|r| class_label(t, &js::text(&r[1]))).collect::<Vec<_>>().join(" · ")),
        0 => (None, "no rate given".into()),
        _ => (None, format!("rates differ: {}", rows.iter().map(|r| format!("{} ({})", js::text(&r[2]), class_label(t, &js::text(&r[1])))).collect::<Vec<_>>().join(" or "))),
    }
}

fn choice(t: &Value, machine: &str, classes: &[String]) -> Choice {
    let (rate, why) = rate_of(t, machine, classes);
    Choice { machine: machine.to_string(), rate, why }
}

fn route(stage: Stage, t: &Value, classes: Vec<String>, drop: &[&str]) -> Route {
    let machines: Vec<String> = machines_of(t, &classes).unwrap_or_default().into_iter().filter(|m| !drop.contains(&m.as_str())).collect();
    if machines.is_empty() {
        let labels = classes.iter().map(|c| class_label(t, c)).collect::<Vec<_>>().join(" · ");
        return Route { stage, classes, choices: Vec::new(), hold: Some(hold("Q2", &labels)) };
    }
    let choices: Vec<Choice> = machines.iter().map(|m| choice(t, m, &classes)).collect();
    let first = &choices[0];
    let hold = first.rate.is_none().then(|| hold("Q1", &format!("{}: {}.", first.machine, first.why)));
    Route { stage, classes, choices, hold }
}

// What the SFG names and BOMs say (read, never worked out from anything else).

static KV: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*KV\b"));
static SQMM: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*SQ\.?\s*MM"));
static CORES: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*CORE"));

fn first_number(re: &Regex, s: &str) -> Option<f64> {
    re.captures(s).map(|m| js::to_number(&m[1]))
}

/// "3 CORE X 400 SQ. MM. AL/ARM - STRIP (XLPE) - 33 KV" -> 33.
pub fn kv_of(cable: &str) -> Option<f64> {
    first_number(&KV, cable)
}
pub fn sqmm_of(text: &str) -> Option<f64> {
    first_number(&SQMM, text)
}
pub fn cores_of(cable: &str) -> Option<f64> {
    first_number(&CORES, cable)
}

static COPPER_TAPE: LazyLock<Regex> = LazyLock::new(|| rei(r"COPPER\s*TAPE"));
static WATER_SWELL: LazyLock<Regex> = LazyLock::new(|| rei(r"WATER\s*SWELL"));
static SEMI_CONDUCT: LazyLock<Regex> = LazyLock::new(|| rei(r"SEMI\s*CONDUCT"));
static POLYESTER: LazyLock<Regex> = LazyLock::new(|| rei("POLYE?STER"));
static XLPE: LazyLock<Regex> = LazyLock::new(|| rei("XLPE"));
static TAPE: LazyLock<Regex> = LazyLock::new(|| rei("TAPE"));
static KGP_HOD: LazyLock<Regex> = LazyLock::new(|| rei("MUKESH|KAM+A?LESH"));
static RC_TAPE: LazyLock<Regex> = LazyLock::new(|| rei(r"\bR\.?\s?C\.?\s*TAPE|RUBBERI[SZ]ED\s+COTTON"));
static TATA_POWER: LazyLock<Regex> = LazyLock::new(|| rei(r"TATA\s*POWER"));
static LASER_POWER: LazyLock<Regex> = LazyLock::new(|| rei("LASER POWER"));
static LASER_PROJECT: LazyLock<Regex> = LazyLock::new(|| rei("UHBVN|HARYANA|NTPC"));

/// F1: the taping variety from the taping-stage BOM. None = a mix the rules do not name.
fn taping_of(bom: &[String]) -> Option<&'static str> {
    let has = |re: &Regex| bom.iter().any(|b| re.is_match(b));
    let (copper, ws, poly) = (has(&COPPER_TAPE), has(&WATER_SWELL), has(&POLYESTER));
    let sc = bom.iter().any(|b| SEMI_CONDUCT.is_match(b) && !WATER_SWELL.is_match(b));
    match (copper, ws, sc, poly) {
        (true, true, false, true) => Some("THREE"),
        (_, _, _, true) => None,
        (true, true, false, _) => Some("COPPER_WS"),
        (true, false, true, _) => Some("COPPER_SC"),
        (true, false, false, _) => Some("COPPER"),
        (false, false, true, _) => Some("SC_ONLY"),
        _ => None,
    }
}

/// B6a: the IS and Part of an item, from the FG item name (XLPE ... 33 KV -> IS 7098 Part 2). None = not mapped.
pub fn is_of_item(cable: &str) -> Option<&'static str> {
    (XLPE.is_match(cable) && kv_of(cable).is_some_and(|kv| (3.3..=33.0).contains(&kv))).then_some("IS 7098 Part 2")
}

/// C6 "taping over the conductor (from BOM)": a tape line in the conductor-stage BOM.
pub fn conductor_taped(bom: &[String]) -> bool {
    bom.iter().any(|b| TAPE.is_match(b))
}

/// E2: a Kharagpur HOD (Mukesh Sharma, Kamalesh Sharma) up to core.
pub fn kgp_hod(hod: Option<&str>) -> bool {
    KGP_HOD.is_match(hod.unwrap_or(""))
}

/// lib/club/polypark.ts Armour: `size` is "4×0.6" or "1.6"; None = the BOM names no size.
#[derive(Clone, Debug, PartialEq)]
pub struct Armour {
    pub kind: &'static str,
    pub aluminium: bool,
    pub size: Option<String>,
}

static ARMOUR_SIZE: LazyLock<Regex> = LazyLock::new(|| re(r"(\d+(?:\.\d+)?)(?:\s*[*X]\s*(\d+(?:\.\d+)?))?\s*MM"));

/// "STEEL STRIP 4*0.60 MM (N)" -> steel strip 4×0.6. The grade in brackets is not part of the size.
pub fn parse_armour(material: Option<&str>) -> Option<Armour> {
    let s = material.unwrap_or("").to_uppercase();
    let kind = ["strip", "wire", "tape"].into_iter().find(|k| s.contains(&k.to_uppercase()))?;
    let size = ARMOUR_SIZE.captures(&s).map(|m| [m.get(1), m.get(2)].into_iter().flatten().map(|g| js::num_str(js::to_number(g.as_str()))).collect::<Vec<_>>().join("×"));
    Some(Armour { kind, aluminium: s.contains("ALUMIN"), size })
}

/// Item names are matched without regard to spacing or case.
fn count_key(cable: &str) -> String {
    static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));
    js::trim(&SPACES.replace_all(cable, " ")).to_uppercase()
}

/// The wire / strip count of a cable item (B5), from the counts the MD filled; None when there is none.
pub fn count_of(counts: &Value, cable: Option<&str>) -> Option<f64> {
    let cable = cable.filter(|c| !c.is_empty())?;
    let number = |v: &Value| (!v.is_null()).then(|| js::number(v));
    let map = counts.as_object()?;
    if let Some(v) = map.get(cable) {
        return number(v);
    }
    let k = count_key(cable);
    // in the order JavaScript walks the stored object: jsonb keeps shorter keys first
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort_by(|a, b| a.len().cmp(&b.len()).then(a.cmp(b)));
    keys.into_iter().find(|c| count_key(c) == k).and_then(|c| number(&map[c]))
}

/// What a route needs to know about an order.
#[derive(Default)]
pub struct Item {
    pub cable: Option<String>,
    pub kv: Option<f64>,
    pub sqmm: Option<f64>,
    pub cores: Option<f64>,
    /// Materials of each stage's BOM.
    pub bom: std::collections::HashMap<Stage, Vec<String>>,
    pub armour: Option<Armour>,
    /// Wire / strip count from the Strip-Wire Count tab (B5).
    pub count: Option<f64>,
    pub party: Option<String>,
    /// Project of a Laser Power & Infra order, from its Party Ref No. (B8).
    pub project: Option<String>,
}

impl Item {
    fn bom_of(&self, s: Stage) -> &[String] {
        self.bom.get(&s).map(Vec::as_slice).unwrap_or(&[])
    }
}

fn rules(table: &str) -> &'static Value {
    &HT_RULES[table]
}

fn s(x: &str) -> String {
    x.to_string()
}

/// C + D: the classes of an HT cable conductor (A7: up to 150 sq mm 19 wires, 185 to 300 37, 400 and above 61).
fn conductor_classes(sqmm: f64, taped: bool) -> Vec<String> {
    let w = if sqmm <= 150.0 { 19 } else if sqmm <= 300.0 { 37 } else { 61 };
    let mut c = Vec::new();
    match w {
        61 => c.push(s("S61")),
        37 => c.push(s("S37")),
        _ => c.push(s(if taped { "S19_TAPED" } else { "S19_CABLE" })),
    }
    if sqmm == 300.0 {
        c.push(s("SQ300"));
    }
    if sqmm <= 300.0 {
        c.push(s("HT_LE300"));
    }
    if w >= 37 {
        c.push(s("HT_37_61"));
    }
    c
}

fn conductor_route(it: &Item) -> Route {
    match it.sqmm {
        None => held(Conductor, "Q3", "Size not in the item name."),
        Some(sqmm) => route(Conductor, rules("conductor"), conductor_classes(sqmm, conductor_taped(it.bom_of(Conductor))), &[]),
    }
}

/// E3 + E4.
fn insulation_classes(kv: f64, sqmm: f64) -> Vec<String> {
    if kv == 33.0 {
        return vec![s("KV33"), s(if sqmm < 240.0 { "KV33_LT240" } else if sqmm <= 400.0 { "KV33_240_400" } else { "KV33_GT400" })];
    }
    if kv == 11.0 {
        return vec![s("KV11"), s(if sqmm > 400.0 { "KV11_GT400" } else if sqmm == 400.0 { "KV11_400" } else { "KV11_LT400" }), s(if sqmm > 185.0 { "KV11_GT185" } else { "KV11_LE185" })];
    }
    Vec::new()
}

/// E3 (MD 14-Dec-26): Sioplas 3 / 4 (KGP) are no choice in the Poly Park plan; an item made only on Sioplas 4 comes in through E2.
fn insulation_route(it: &Item) -> Route {
    let (Some(kv), Some(sqmm)) = (it.kv, it.sqmm) else { return held(Insulation, "Q3", "kV or size not in the item name.") };
    let classes = insulation_classes(kv, sqmm);
    let kgp_only = rules("insulation")["choice"].as_array().into_iter().flatten().any(|c| crate::util::truthy(&c["kgpOnly"]) && strs(&c["classes"]).iter().any(|x| classes.iter().any(|c| c == x)));
    let mut r = route(Insulation, rules("insulation"), classes, &[]);
    if r.choices.is_empty() && kgp_only {
        r.hold = Some(hold("E2", ""));
    }
    r
}

/// F3 + F4: one pass on one machine; Taping No-3 takes 33 kV only up to 185 sq mm.
fn taping_route(it: &Item) -> Route {
    let bom = it.bom_of(Taping);
    let Some(v) = taping_of(bom) else {
        let list = bom.join(" · ");
        return held(Taping, "Q3", &format!("Taping BOM: {}.", if list.is_empty() { "none" } else { &list }));
    };
    if it.kv != Some(11.0) && it.kv != Some(33.0) {
        return held(Taping, "Q3", "kV not in the item name.");
    }
    let cls = if v == "COPPER" { if it.kv == Some(11.0) { "COPPER_11" } else { "COPPER_33" } } else { v };
    let no3 = it.kv == Some(33.0) && it.sqmm.is_none_or(|q| q > js::number(&rules("taping")["no3Max33kvSqmm"]));
    let drop: &[&str] = if no3 { &["Taping No-3"] } else { &[] };
    route(Taping, rules("taping"), vec![s(cls)], drop)
}

/// G2 + G4; PP filler items follow the same rule on DT-3 and DT-4 (G3).
fn laying_route(it: &Item) -> Route {
    let (Some(kv), Some(sqmm)) = (it.kv, it.sqmm) else { return held(Laying, "Q3", "kV or size not in the item name.") };
    let size = if kv == 11.0 { Some(if sqmm <= 300.0 { "KV11_LE300" } else { "KV11_GT300" }) } else if kv == 33.0 { Some(if sqmm <= 185.0 { "KV33_LE185" } else { "KV33_GT185" }) } else { None };
    route(Laying, rules("laying"), size.into_iter().map(s).collect(), &[])
}

/// H6: RC tape on the outer sheath, from the outer-sheath (or inner-sheath) BOM.
fn rc_tape_of(it: &Item) -> bool {
    it.bom_of(Finish).iter().chain(it.bom_of(Inner)).any(|b| RC_TAPE.is_match(b))
}
/// H3 / H6: a TATA Power single core cable.
fn tata_single_core(it: &Item) -> bool {
    it.cores == Some(1.0) && TATA_POWER.is_match(it.party.as_deref().unwrap_or(""))
}
/// H8 (MD 15-Dec-26): Laser Power & Infra orders of the UHBVN RDSS Haryana and NTPC projects: outer sheath always on Extruder 36.
fn laser_ext36(it: &Item) -> bool {
    LASER_POWER.is_match(it.party.as_deref().unwrap_or("")) && LASER_PROJECT.is_match(it.project.as_deref().unwrap_or(""))
}
/// H3 (MD 14-Dec-26): Extruder 60 runs inner and outer only up to 300 sq mm 11 kV, or 33 kV single core up to 400 sq mm.
fn ext60_size(it: &Item) -> bool {
    it.sqmm.is_some_and(|q| (it.kv == Some(11.0) && q <= 300.0) || (it.kv == Some(33.0) && it.cores == Some(1.0) && q <= 400.0))
}
/// H3: Extruder 59 outer only up to 300 sq mm 11 kV.
fn ext59_outer(it: &Item) -> bool {
    it.sqmm.is_some_and(|q| it.kv == Some(11.0) && q <= 300.0)
}

fn size_class(sqmm: f64) -> String {
    s(if sqmm <= 185.0 { "LE185" } else { "GT185" })
}

/// H3 + H5. Extruder 36 is the last choice and takes inner only on a day it has no outer load (the planner checks).
fn inner_route(it: &Item) -> Route {
    let Some(sqmm) = it.sqmm else { return held(Inner, "Q3", "Size not in the item name.") };
    let drop: &[&str] = if ext60_size(it) { &[] } else { &["Extruder 60"] };
    route(Inner, rules("inner"), vec![size_class(sqmm)], drop)
}

/// H3 + H6 + H7: STEEL WIRE armour in the BOM is GI wire armour. A job never goes on an extruder that cannot run it;
/// up to 185 sq mm that neither Ext 60 nor Ext 59 can run moves to Ext 36.
fn outer_route(it: &Item) -> Route {
    let Some(sqmm) = it.sqmm else { return held(Finish, "Q3", "Size not in the item name.") };
    let (a, rc, tata) = (it.armour.as_ref(), rc_tape_of(it), tata_single_core(it));
    let mut classes = vec![size_class(sqmm)];
    if a.is_some_and(|a| a.kind == "strip") && sqmm > 185.0 {
        classes.push(s("GT185_STRIP"));
    }
    if let Some(a) = a.filter(|a| a.kind == "wire") {
        classes.push(s(if a.aluminium { "AL_WIRE" } else { "GI_WIRE" }));
    }
    if rc {
        classes.push(s("RC_TAPE"));
    }
    if it.kv == Some(33.0) && it.cores == Some(3.0) {
        classes.push(s("KV33_3C"));
    }
    if tata {
        classes.push(s("TATA_1C"));
    }
    if laser_ext36(it) {
        classes.push(s("LASER_36"));
    }
    let mut drop = Vec::new();
    if !(ext60_size(it) && !rc && !tata) {
        drop.push("Extruder 60");
    }
    if !(ext59_outer(it) && !rc) {
        drop.push("Extruder 59");
    }
    if sqmm <= 185.0 && drop.len() == 2 {
        if it.kv.is_none() {
            return Route { stage: Finish, classes, choices: Vec::new(), hold: Some(hold("Q3", "kV not in the item name.")) };
        }
        classes.push(s("TO36"));
    }
    route(Finish, rules("outer"), classes, &drop)
}

/// B3, B4, I1: armouring machines in order of choice for an armour and its wire / strip count.
fn armouring_route(a: Option<&Armour>, count: Option<f64>) -> Route {
    let r = rules("armouring");
    let lim = |k: &str| js::number(&r[k]);
    let classes: Vec<String> = a.iter().map(|a| s(a.kind)).collect();
    let no = |code: &str, extra: &str| Route { stage: Armouring, classes: classes.clone(), choices: Vec::new(), hold: Some(hold(code, extra)) };
    let Some(a) = a.filter(|a| a.kind != "tape") else { return no("Q3", "Armour (wire / strip) not in the armouring BOM.") };
    let Some(count) = count else { return no("Q5", "") };
    // I1: No-1 / No-4 wire 5, strip 7; Armouring No-6 and Multistrand 6 15 for wire and strip (MD 14-Dec-26).
    let kind = if a.kind == "wire" { "wire" } else { "strip" };
    let rate_on = |m: &str| {
        let own = &r["machineRates"][m];
        let v = &(if own.is_null() { &r["rates"] } else { own })[kind];
        (!v.is_null()).then(|| js::number(v))
    };
    let ch = |ms: &[&str]| Route { stage: Armouring, classes: classes.clone(), choices: ms.iter().map(|m| Choice { machine: s(m), rate: rate_on(*m), why: format!("{} armouring (I1)", a.kind) }).collect(), hold: None };
    if count > lim("no4MaxCount") {
        return no("Q2", &format!("{} wires / strips: above {}.", js::num_str(count), js::text(&r["no4MaxCount"])));
    }
    if a.aluminium {
        return if count <= lim("aluminiumSmallMax") { ch(&["Armouring No-6", "Multistrand 6"]) } else if count <= lim("no1MaxCount") { ch(&["Armouring No-1"]) } else { ch(&["Armouring No-4"]) };
    }
    if a.kind == "strip" {
        return if count <= lim("no1MaxCount") { ch(&["Armouring No-1"]) } else { ch(&["Armouring No-4"]) };
    }
    let mm = a.size.as_deref().filter(|z| !z.is_empty()).map(js::to_number).filter(|mm| mm.is_finite());
    let Some(mm) = mm else { return no("Q3", "Wire size not in the armouring BOM.") };
    if mm > lim("no4MaxWireMm") {
        return no("Q2", &format!("{} mm wire: above {} mm.", js::num_str(mm), js::text(&r["no4MaxWireMm"])));
    }
    // What No-1 can run is not put on No-4.
    if mm <= lim("no1MaxWireMm") && count <= lim("no1MaxCount") {
        ch(&["Armouring No-1"])
    } else {
        ch(&["Armouring No-4"])
    }
}

/// Every stage's route for an HT order, for the stages it has (laying 3 core only).
pub fn ht_routes(it: &Item, stages: &[Stage]) -> Vec<Route> {
    let mut out = Vec::new();
    for st in HT_STAGES.into_iter().filter(|x| stages.contains(x)) {
        match st {
            Conductor => out.push(conductor_route(it)),
            Insulation => out.push(insulation_route(it)),
            Taping => out.push(taping_route(it)),
            Laying if it.cores == Some(3.0) => out.push(laying_route(it)),
            Laying => {}
            Inner => out.push(inner_route(it)),
            Armouring => out.push(armouring_route(it.armour.as_ref(), it.count)),
            Finish => out.push(outer_route(it)),
        }
    }
    out
}

// Covered conductor, LT power cable and AB cable: the MD's rules of 16-Dec-26 (C7, M, N, O).

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Product {
    Ht,
    Lt,
    AbSmall,
    AbHt,
    Covered,
}

static HT_CATEGORY: LazyLock<Regex> = LazyLock::new(|| re("^HT POWER CABLE"));
static ABC: LazyLock<Regex> = LazyLock::new(|| re(r"\bABC\b|AERIAL BUNCH"));

/// The product of a Poly Park order, from the SFG FG category (FG_LEVEL_4_NAME) and, for AB cable, the kV.
/// None = a category no rule covers yet (railway, control, bare conductor ...): not taken into the plan.
pub fn product_of(category: &str, cable: &str) -> Option<Product> {
    let c = category.to_uppercase();
    if HT_CATEGORY.is_match(&c) {
        Some(Product::Ht)
    } else if c.contains("COVERED CONDUCTOR") {
        Some(Product::Covered)
    } else if ABC.is_match(&c) {
        Some(if kv_of(cable).is_some_and(|kv| kv >= 6.0) { Product::AbHt } else { Product::AbSmall })
    } else if c.contains("POWER CABLE") {
        Some(Product::Lt)
    } else {
        None
    }
}

/// A route with machines in order of choice; each machine's rate from the rule tables when given for these classes.
fn pick(stage: Stage, machines: &[&str], table: Option<&Value>, classes: &[&str], no_rate: &str) -> Route {
    let classes: Vec<String> = classes.iter().map(|c| s(c)).collect();
    let choices: Vec<Choice> = machines.iter().map(|m| table.map(|t| choice(t, m, &classes)).unwrap_or_else(|| Choice { machine: s(m), rate: None, why: s("no rate given") })).collect();
    let hold = match choices.first() {
        None => Some(hold("Q2", "")),
        Some(first) if first.rate.is_none() => Some(hold(no_rate, &format!("{}: no rate given yet.", first.machine))),
        _ => None,
    };
    Route { stage, classes, choices, hold }
}

static STRAND: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+)\s*STRAND"));
static THREE: LazyLock<Regex> = LazyLock::new(|| re(r"\b(\d+)\s*/\s*(\d+)\s*/\s*\d+(?:\.\d+)?"));
static TWO: LazyLock<Regex> = LazyLock::new(|| re(r"\b(\d+)\s*/\s*\d+\.\d+"));
static ACS: LazyLock<Regex> = LazyLock::new(|| rei(r"\bACS\b|ACSR|STEEL"));
static ALLOY: LazyLock<Regex> = LazyLock::new(|| rei(r"AAAC|AL-?\s?59|ALLOY"));
static PLAIN: LazyLock<Regex> = LazyLock::new(|| rei(r"\bCG\b|\bEC\b|\bAAC\b|PLAIN ALUMIN"));

/// Strands of a conductor written in its name: "(6/1/4.72)" = 7, "19/3.15" = 19, "61 STRAND" = 61; else None.
pub(crate) fn strands_in_name(name: Option<&str>) -> Option<f64> {
    let name = name.unwrap_or("");
    if let Some(m) = STRAND.captures(name) {
        return Some(js::to_number(&m[1]));
    }
    if let Some(m) = THREE.captures(name) {
        return Some(js::to_number(&m[1]) + js::to_number(&m[2])); // "6/1/4.72": 6 aluminium + 1 steel
    }
    TWO.captures(name).map(|m| js::to_number(&m[1])) // "7/3.15": 7 wires of 3.15 mm
}

/// C7: covered conductor: 7-strand plain aluminium only or alloy only -> Skip 6; ACS / mixed or above 7 strands -> MST-7.
fn covered_conductor(it: &Item, cond_item: Option<&str>) -> Route {
    let name = format!("{} {} {}", cond_item.unwrap_or(""), it.bom_of(Conductor).join(" "), it.cable.as_deref().unwrap_or(""));
    let mst7 = || pick(Conductor, &["MST-7"], Some(rules("conductor")), &["COVERED"], "K6");
    if ACS.is_match(&name) {
        return mst7();
    }
    let Some(n) = strands_in_name(cond_item).or_else(|| strands_in_name(it.cable.as_deref())) else {
        return held(Conductor, "Q3", "Strands of the covered conductor are not in the SFG name (7 strands → Skip 6, more → MST-7).");
    };
    match (n > 7.0, PLAIN.is_match(&name), ALLOY.is_match(&name)) {
        (true, _, _) | (_, true, true) => mst7(),
        (_, false, false) => held(Conductor, "Q3", "Material (plain aluminium / alloy / ACS) not in the SFG name."),
        _ => pick(Conductor, &["Skip 6"], None, &["COVERED_S7_PLAIN"], "K6"),
    }
}

/// M1-M3 (LT) and N1 (AB): conductor by strands.
fn cable_conductor(it: &Item, cond_item: Option<&str>, ab: bool) -> Route {
    // A7 (MD 11-Dec-26): wires of a stranded cable conductor from IS 8130.
    let cable_wires = |sqmm: f64| if sqmm <= 50.0 { 7.0 } else if sqmm <= 150.0 { 19.0 } else if sqmm <= 300.0 { 37.0 } else { 61.0 };
    let Some(n) = strands_in_name(cond_item).or_else(|| it.sqmm.filter(|_| !ab).map(cable_wires)) else { return held(Conductor, "Q3", "Strands not in the SFG conductor name.") };
    let table = Some(rules("conductor"));
    if n == 7.0 {
        return pick(Conductor, &["Skip 6", "Skip 7"], table, &[if it.sqmm.is_some_and(|q| q > 50.0) { "S7_CABLE_GT50" } else { "S7_CABLE_LE50" }], "K6");
    }
    if (12.0..=19.0).contains(&n) {
        return held(Conductor, "K8", if ab { "Skip 3, then Skip 4, then Skip 12 (N1)." } else { "Skip 3, then Skip 4 (M2)." });
    }
    if !ab && n == 37.0 {
        return pick(Conductor, &["MST-2", "MST-7", "MST-1", "MST-6"], table, &["S37"], "K6");
    }
    if !ab && n == 61.0 {
        return pick(Conductor, &["MST-1"], table, &["S61"], "K6");
    }
    held(Conductor, if ab { "Q2" } else { "K10" }, &format!("{} strands: no rule given.", js::num_str(n)))
}

/// M6: LT outer sheath: RC tape -> Extruder 36 only; no RC tape up to 185 as HT (Ext 60, 59), 186-300 Ext 60 only,
/// above 300 Ext 36; H8.
fn lt_outer(it: &Item) -> Route {
    let Some(sqmm) = it.sqmm else { return held(Finish, "Q3", "Size not in the item name.") };
    let mut classes = vec![if sqmm <= 185.0 { "LE185" } else { "GT185" }];
    if it.armour.as_ref().is_some_and(|a| a.kind == "strip") && sqmm > 185.0 {
        classes.push("GT185_STRIP");
    }
    if it.armour.as_ref().is_some_and(|a| a.kind == "wire" && !a.aluminium) {
        classes.push("GI_WIRE");
    }
    let rc = rc_tape_of(it);
    if rc {
        classes.push("RC_TAPE");
    }
    let machines: &[&str] = if rc || laser_ext36(it) || sqmm > 300.0 { &["Extruder 36"] } else if sqmm <= 185.0 { &["Extruder 60", "Extruder 59"] } else { &["Extruder 60"] };
    pick(Finish, machines, Some(rules("outer")), &classes, "Q1")
}

/// The routes of a covered conductor, LT or AB order for the stages it has in SFG. `cond_item` = the SFG name of the
/// conductor stage. Stages the rules do not give a machine for are held with their code.
pub fn other_routes(product: Product, it: &Item, stages: &[Stage], cond_item: Option<&str>) -> Vec<Route> {
    let has = |x: Stage| stages.contains(&x);
    let mut out = Vec::new();
    match product {
        Product::Covered => {
            if has(Conductor) {
                out.push(covered_conductor(it, cond_item));
            }
            if has(Insulation) {
                out.push(pick(Insulation, &["Sioplass Line 2"], Some(rules("insulation")), &["COVERED"], "K6"));
            }
            // O4 curing on Boiler 2, then O5 rewinding (finish) on Rewinding 24.
            if has(Finish) {
                out.push(pick(Finish, &["Rewinding 24"], None, &[], "K6"));
            }
        }
        Product::Lt => {
            if has(Conductor) {
                out.push(cable_conductor(it, cond_item, false));
            }
            if has(Insulation) {
                out.push(pick(Insulation, if it.sqmm.is_some_and(|q| q > 150.0) { &["Extruder 60"] } else { &["Extruder 24"] }, None, &[], "K6"));
            }
            if has(Laying) {
                out.push(held(Laying, "K9", ""));
            }
            if has(Inner) {
                out.push(held(Inner, "K9", ""));
            }
            if has(Armouring) {
                out.push(armouring_route(it.armour.as_ref(), it.count));
            }
            if has(Finish) {
                out.push(lt_outer(it));
            }
        }
        // AB cable (N1-N4); HT power cable is not routed here
        _ => {
            if has(Conductor) {
                out.push(cable_conductor(it, cond_item, true));
            }
            if has(Insulation) {
                out.push(if product == Product::AbHt { pick(Insulation, &["Sioplass Line 2"], None, &[], "K6") } else { pick(Insulation, &["Extruder 24", "Extruder 40", "Extruder 23", "Extruder 41"], None, &[], "K6") });
            }
            if has(Finish) {
                out.push(held(Finish, "Q3", "AB laying / rewinding (Skip 1600, DT-7, DT-3, Rewinding 15 / 17 / 2 / 20): which SFG stage is which is to confirm."));
            }
        }
    }
    out
}
