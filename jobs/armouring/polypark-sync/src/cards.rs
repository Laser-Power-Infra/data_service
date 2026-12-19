//! The Poly Park card issue made from the HT plan: lib/dhulagori/cards.ts (`cardRows`, `notPlannedRows`, `toConfirmRows`,
//! `storePpCardIssue`) and lib/dhulagori/make-cards.ts (`makePpCards`). The issue is rows in card_issues, card_plan,
//! card5_not_planned and card5_to_confirm: data, no PDF. `cards: true` of the old script means exactly this.

use std::{collections::HashMap, sync::LazyLock};

use anyhow::{bail, Result};
use job_base::{js, json, Db, Value};
use regex::Regex;
use serde_json::Map;

use crate::{
    club::PP_SERIES,
    lots::{self, PP_HT_LOTS},
    plan::{self, HtInput, HtPlan},
    rules::{hold_text, Stage, HT_RULES},
    util::{group_by, keyed, rei, sha256_hex, truthy, unique, J},
};

const PP_RULES: &str = include_str!("../data/polypark_cards_v5_rules.json");

static CORE: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*CORE"));
static SQ: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*SQ"));
static KV: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*KV"));
static STRIP: LazyLock<Regex> = LazyLock::new(|| rei("STRIP"));
static WIRE_ARM: LazyLock<Regex> = LazyLock::new(|| rei("WIRE|ARM|ARD"));
static AL: LazyLock<Regex> = LazyLock::new(|| rei("AL"));
static XLPE: LazyLock<Regex> = LazyLock::new(|| rei("XLPE"));
static CHANGE: LazyLock<Regex> = LazyLock::new(|| rei("change"));
static PART_SUFFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u) \(part \d+\)$").expect("regex"));
static RULE_Q_B6: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(Q|B6)").expect("regex"));

/// "3 CORE X 300 SQ. MM. AL/ARM - STRIP (XLPE) - 11 KV" -> "3C×300 Al strip XLPE 11 kV", as the Kharagpur cards print a cable.
fn short_cable(cable: &str) -> String {
    let first = |re: &Regex| re.captures(cable).map(|m| m[1].to_string());
    let (c, s, kv) = (first(&CORE), first(&SQ), first(&KV));
    let arm = if STRIP.is_match(cable) { "strip" } else if WIRE_ARM.is_match(cable) { "wire" } else { "" };
    let size = match (c, s) {
        (Some(c), Some(s)) => format!("{c}C×{s}"),
        _ => cable.to_string(),
    };
    let al = if AL.is_match(cable) { if arm.is_empty() { "Al".to_string() } else { format!("Al {arm}") } } else { arm.to_string() };
    let xlpe = if XLPE.is_match(cable) { "XLPE".to_string() } else { String::new() };
    let kv = kv.map(|kv| format!("{kv} kV")).unwrap_or_default();
    [size, al, xlpe, kv].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ")
}

fn job_name(s: Stage) -> &'static str {
    ["HT conductor", "HT insulation", "Curing", "Taping", "Laying", "Inner sheath", "Armouring", "Outer sheath"][s as usize]
}

/// The finish line of covered conductor and AB cable is rewinding or laying, not an outer sheath (rules O5, N3).
fn finish_job(machine: &str) -> Option<&'static str> {
    if machine.starts_with("Rewinding") {
        Some("Rewinding")
    } else if machine.starts_with("Skip 1600") || machine.starts_with("DT-") {
        Some("Laying")
    } else {
        None
    }
}

static LAID_BY: LazyLock<Regex> = LazyLock::new(|| Regex::new("^(N3|P11|O5)").expect("regex"));

/// A stage's name on the card for one order: the finish of covered conductor and AB cable is rewinding or laying (O5, N3).
fn stage_name(plan: &HtPlan, prod_order: &str, s: Stage) -> String {
    if s != Stage::Finish {
        return s.label().to_string();
    }
    let r = plan.orders.iter().find(|o| o.prod_order == prod_order).and_then(|o| o.finish.as_ref());
    match r.and_then(|r| r.0.as_deref()).filter(|m| !m.is_empty()).and_then(finish_job) {
        Some(j) => j.to_string(),
        None if r.is_some_and(|r| LAID_BY.is_match(&r.1)) => "Laying".to_string(),
        None => s.label().to_string(),
    }
}

/// The feed of a row as the card's structured feed list.
fn feeds_of(feed: &str) -> Value {
    let mut parts = feed.split(" · ");
    let item = parts.next().unwrap_or("");
    let machine = parts.next();
    if feed == "Aluminium rod · store" {
        return json!([{ "item": "Aluminium Wire Rod", "source": "RM_STORE" }]);
    }
    if feed.ends_with("· stock") || feed.contains("challan") {
        return json!([{ "item": item, "source": "STOCK" }]);
    }
    match machine.filter(|m| !m.is_empty()) {
        Some(m) => json!([{ "item": item, "source": if feed.contains("stock +") { "STOCK_MACHINE" } else { "MACHINE" }, "fromMachine": m.strip_prefix("stock + ").unwrap_or(m) }]),
        None => json!([{ "item": item, "source": "STOCK" }]),
    }
}

/// What the cards read of the rules file: machine -> group, and the rules as the card version freezes them.
struct Rules {
    group: HashMap<String, String>,
    frozen_r2: Value,
    machines: Vec<String>,
}

/// r2FromFile + r2ToJson of lib/cards/v5/rules.ts on prisma/data/polypark_cards_v5_rules.json.
fn rules_file(f: &J) -> Rules {
    let mut labels: Vec<(String, String)> = vec![("version".into(), f.get("version").to_text())];
    labels.extend(f.get("feedSources").items().iter().map(|x| (format!("feed:{}", x.get("code").to_text()), x.get("label").to_text())));
    labels.extend(f.get("loadStatus").items().iter().map(|x| (format!("load:{}", x.get("code").to_text()), x.get("label").to_text())));
    for (prefix, key) in [("action", "actionLabels"), ("by", "actionBy"), ("page", "pageLabels"), ("for", "partFor"), ("format", "cardFormat"), ("colour", "colours")] {
        labels.extend(f.get(key).entries().iter().map(|(k, v)| (format!("{prefix}:{k}"), v.to_text())));
    }
    // a Map: a key written twice keeps its first place and its last value
    let pairs = |list: Vec<(String, Value)>| Value::Array(keyed(list.into_iter().map(|(k, v)| (k.clone(), json!([k, v])))));
    let label = pairs(labels.into_iter().map(|(k, v)| (k, json!(v))).collect());
    let owners = pairs(f.get("actionOwners").entries().iter().map(|(k, v)| (k.clone(), v.value())).collect());
    let reasons = pairs(f.get("reasonCodes").items().iter().map(|r| (r.get("code").to_text(), r.get("label").value())).collect());
    let order_reasons = pairs(
        f.get("orderDecisionReasonCodes").items().iter().map(|o| (o.get("prodOrder").to_text(), json!({ "reasonCode": o.get("reasonCode").value(), "stagesText": if o.get("stagesText") == &J::Null { Value::Null } else { o.get("stagesText").value() } }))).collect(),
    );
    let machines: Vec<Value> = f
        .get("machines")
        .items()
        .iter()
        .map(|m| {
            let mut o = m.value().as_object().cloned().unwrap_or_default();
            if let Some(g) = o.remove("group") {
                o.insert("grp".into(), g);
            }
            Value::Object(o)
        })
        .collect();
    let group = f.get("machines").items().iter().map(|m| (m.get("machine").to_text(), m.get("group").to_text())).collect();
    let names = f.get("machines").items().iter().map(|m| m.get("machine").to_text()).collect();
    let frozen_r2 = json!({
        "version": f.get("version").value(), "sections": f.get("sections").value(), "machines": machines, "rates": f.get("machineRates").value(),
        "label": label, "toConfirm": f.get("toConfirm").value(), "owners": owners, "reasons": reasons, "orderReasons": order_reasons,
    });
    Rules { group, frozen_r2, machines: names }
}

/// A plan row as a card row: the database row, and what the fingerprint and the bottleneck read of it.
struct CardRow {
    data: Map<String, Value>,
    day: String,
    machine: String,
    prod_order: String,
    qty: f64,
    labels: Vec<String>,
    time_used: f64,
}

struct Halt {
    machine: String,
    day: String,
    note: &'static str,
    detail: String,
}

fn truthy_num(n: Option<f64>) -> Option<f64> {
    n.filter(|n| *n != 0.0 && !n.is_nan())
}

/// Poly Park plan rows -> card rows (job lines). Halt / run-change rows go to the issue's halts instead.
fn card_rows(plan: &HtPlan, input: &HtInput, rules: &Rules) -> (Vec<CardRow>, Vec<Halt>) {
    let mc: HashMap<&str, &str> = input.orders.iter().map(|o| (o.prod_order.as_str(), o.mc_no.as_deref().unwrap_or("–"))).collect();
    let view: HashMap<&str, &plan::OrderView> = plan.orders.iter().map(|o| (o.prod_order.as_str(), o)).collect();
    let halts = plan
        .rows
        .iter()
        .filter(|r| r.prod_order == "–")
        .map(|r| Halt {
            machine: r.machine.clone(),
            day: r.day.clone(),
            note: if r.labels.first().is_some_and(|l| l.starts_with("Halt")) { "Changeover halt" } else { "Run change" },
            detail: format!("{} – {}", r.cable, r.labels.join(" · ")),
        })
        .collect();
    let mut rows = Vec::new();
    for r in plan.rows.iter().filter(|r| r.prod_order != "–") {
        let o = view.get(r.prod_order.as_str());
        let customer = first_part(&r.party).to_string();
        let cable = short_cable(&r.cable);
        let kv = truthy_num(o.and_then(|o| o.kv));
        let armour = o.and_then(|o| o.armour.as_deref()).filter(|a| !a.is_empty());
        let finish = if r.stage == Stage::Finish { finish_job(&r.machine) } else { None };
        let mut job = finish.unwrap_or(job_name(r.stage)).to_string();
        if r.stage == Stage::Insulation {
            if let Some(kv) = kv {
                job += &format!(" {} kV", js::num_str(kv));
            }
        }
        if r.stage == Stage::Armouring {
            if let Some(a) = armour {
                job += &format!(" · {a}");
            }
        }
        let core = r.stage.core();
        let size_core = match r.stage {
            Stage::Inner => "INNER sheath".to_string(),
            Stage::Finish => finish.map(str::to_uppercase).unwrap_or_else(|| "OUTER sheath".to_string()),
            _ => match (core, truthy_num(o.and_then(|o| o.sqmm))) {
                (true, Some(q)) => format!("{} sq mm – {} kV core", js::num_str(q), o.and_then(|o| o.kv).map(js::num_str).unwrap_or_else(|| "?".into())),
                _ => "–".to_string(),
            },
        };
        let process = match r.stage {
            Stage::Armouring => "Armouring".to_string(),
            Stage::Laying => "Laying".to_string(),
            s => rules.group.get(&r.machine).cloned().unwrap_or_else(|| s.label().to_string()),
        };
        let base = PART_SUFFIX.replace(&r.prod_order, "");
        let mut d = Map::new();
        for (k, v) in [
            ("row_no", json!(rows.len() + 1)),
            ("day", json!(r.day)),
            ("process", json!(process)),
            ("machine", json!(r.machine)),
            ("prod_order", json!(r.prod_order)),
            ("mc", json!(mc.get(base.as_ref()).copied().unwrap_or("–"))),
            ("party_cable", json!(format!("{customer} · {cable}"))),
            ("lot", json!(r.lot_no)),
            ("qty", json!(r.qty)),
            ("unit", json!(if core { "core km" } else { "km" })),
            ("size_core", json!(size_core)),
            ("material", json!(if r.stage == Stage::Armouring { armour.unwrap_or("–") } else { "–" })),
            ("feed", json!(r.feed)),
            ("feed_status", json!("ok")),
            ("job", json!(job)),
            ("materials", json!([])),
            ("time_used", json!(r.share)),
            ("customer", json!(customer)),
            ("cable", json!(cable)),
            ("job_spec", json!(job)),
            ("change", json!(r.labels.iter().any(|l| CHANGE.is_match(l)))),
            ("feeds", feeds_of(&r.feed)),
            ("labels", json!(r.labels)),
        ] {
            d.insert(k.to_string(), v);
        }
        rows.push(CardRow { data: d, day: r.day.clone(), machine: r.machine.clone(), prod_order: r.prod_order.clone(), qty: r.qty, labels: r.labels.clone(), time_used: r.share });
    }
    (rows, halts)
}

fn first_part(s: &str) -> &str {
    s.split(" · ").next().filter(|c| !c.is_empty()).unwrap_or("–")
}

/// Not-planned rows of card 1 (card5_not_planned): per order, the stages left and the code why.
fn not_planned_rows(plan: &HtPlan) -> Vec<Value> {
    let mut out: Vec<Value> = group_by(plan.held.iter(), |h| h.prod_order.clone())
        .into_iter()
        .map(|(po, hs)| {
            let own = hs.iter().find(|h| h.code != "–").unwrap_or(&hs[0]);
            let stages = hs.iter().map(|h| stage_name(plan, &po, h.stage).to_lowercase()).collect::<Vec<_>>().join(", ");
            json!({ "customer": first_part(&hs[0].party), "orders": format!("{po} {stages}"), "lot": hs[0].lot_no, "reason_code": if own.code == "–" { Value::Null } else { json!(own.code) }, "cr_qty": null, "sfg_qty": null })
        })
        .collect();
    out.extend(plan.not_planned.iter().map(|n| json!({ "customer": "–", "orders": n.prod_order, "lot": n.lot_no.as_deref().unwrap_or("–"), "reason_code": n.code, "cr_qty": null, "sfg_qty": null })));
    out
}

/// To-confirm rows of the cards (card5_to_confirm): the MD's K points, the plan's own holds.
fn to_confirm_rows(plan: &HtPlan) -> Vec<[String; 5]> {
    let mut out: Vec<[String; 5]> = HT_RULES["toConfirm"].as_array().into_iter().flatten().map(|p| ["–".to_string(), js::text(&p[0]), js::text(&p[1]), "to confirm".to_string(), "MD".to_string()]).collect();
    for (code, hs) in group_by(plan.held.iter().filter(|h| RULE_Q_B6.is_match(&h.code) && !h.text.starts_with("Waits for")), |h| h.code.clone()) {
        let machine = unique(hs.iter().map(|h| stage_name(plan, &h.prod_order, h.stage))).join(" · ");
        let orders = unique(hs.iter().map(|h| h.prod_order.clone())).join(", ");
        let field = hold_text(&code).map(|t| t.split(':').next().unwrap_or("").to_string()).unwrap_or(code);
        out.push([machine, orders, field, "not planned".to_string(), "MD".to_string()]);
    }
    out
}

/// The machine with the most planned machine-days: the card's slowest step.
fn bottleneck(rows: &[CardRow]) -> Option<String> {
    let mut best: Option<(String, f64)> = None;
    for (m, rs) in group_by(rows.iter(), |r| r.machine.clone()) {
        let t = rs.iter().fold(0.0, |s, r| s + r.time_used);
        if best.as_ref().is_none_or(|b| t > b.1) {
            best = Some((m, t));
        }
    }
    best.map(|b| b.0)
}

/// "2026-12-12" -> "12-Dec-26".
fn dd_mon_yy(day: &str) -> String {
    const MON: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let m: usize = day.get(5..7).and_then(|m| m.parse().ok()).unwrap_or(1);
    format!("{}-{}-{}", day.get(8..10).unwrap_or(""), MON[m.clamp(1, 12) - 1], day.get(2..4).unwrap_or(""))
}

fn midnight(day: &str) -> Value {
    json!(js::day_iso(day).unwrap_or_default())
}

/// Everything of a card issue that the plan decides (the database adds only the Rev, the card number and the ids).
pub struct Parts {
    pub fingerprint: String,
    pub period_end: String,
    pub bottleneck: Option<String>,
    pub issue_note: String,
    pub halts: Vec<Value>,
    pub frozen: Value,
    /// card_plan rows, day included, without issue_id
    pub plan_rows: Vec<Value>,
    pub not_planned: Vec<Value>,
    /// card5_to_confirm rows with their seq, without issue_id
    pub to_confirm: Vec<Value>,
}

pub fn parts(plan: &HtPlan, input: &HtInput, club: Option<String>) -> Result<Parts> {
    let f = J::parse(PP_RULES);
    let rules = rules_file(&f);
    let (rows, halts) = card_rows(plan, input, &rules);
    if rows.is_empty() {
        bail!("The Poly Park plan has no job lines: no cards made");
    }
    let confirm = to_confirm_rows(plan);
    let confirm_j = J::Arr(confirm.iter().enumerate().map(|(i, t)| J::obj([("seq", ((i + 1) as f64).into()), ("machine", (&t[0]).into()), ("orderRef", (&t[1]).into()), ("field", (&t[2]).into()), ("valueUsed", (&t[3]).into()), ("who", (&t[4]).into())])).collect());
    let rows_j = J::Arr(rows.iter().map(|r| J::Arr(vec![(&r.day).into(), (&r.machine).into(), (&r.prod_order).into(), r.qty.into(), r.labels.clone().into()])).collect());
    let halts_j = J::Arr(halts.iter().map(|h| J::obj([("machine", (&h.machine).into()), ("day", (&h.day).into()), ("note", h.note.into()), ("detail", (&h.detail).into())])).collect());
    let print = J::Arr(vec![f.clone(), confirm_j, (&plan.d0).into(), rows_j, halts_j]).stringify();
    let lots: Vec<&str> = plan.lots.iter().map(String::as_str).filter(|l| l.starts_with("PL")).collect();
    Ok(Parts {
        fingerprint: sha256_hex(&print).chars().take(32).collect(),
        period_end: rows.iter().fold(rows[0].day.clone(), |m, r| if r.day > m { r.day.clone() } else { m }),
        bottleneck: bottleneck(&rows),
        issue_note: format!("Poly Park HT plan ({} v{}, {}): the MD-approved lots only, {}.", js::text(&HT_RULES["ruleset"]), js::text(&HT_RULES["version"]), js::text(&HT_RULES["date"]), if lots.is_empty() { "–".to_string() } else { lots.join(", ") }),
        halts: halts.iter().map(|h| json!({ "machine": h.machine, "day": h.day, "note": h.note, "detail": h.detail })).collect(),
        frozen: json!({
            "r2": rules.frozen_r2,
            "men": rules.machines.iter().map(|m| json!([m, null])).collect::<Vec<_>>(),
            "readAt": { "sfg": plan.pulled_at, "club": club, "men": null, "bom": plan.pulled_at },
        }),
        plan_rows: rows
            .iter()
            .map(|r| {
                let mut d = r.data.clone();
                d.insert("day".into(), midnight(&r.day));
                Value::Object(d)
            })
            .collect(),
        not_planned: not_planned_rows(plan),
        to_confirm: confirm.iter().enumerate().map(|(i, t)| json!({ "seq": i + 1, "machine": t[0], "order_ref": t[1], "field": t[2], "value_used": t[3], "who": t[4] })).collect(),
    })
}

/// Writes the Poly Park plan as a new card issue (next Rev of the day). None when the plan is the same as the newest
/// issue's (fingerprint), so repeated runs make no new versions.
async fn store_pp_card_issue(db: &Db, plan: &HtPlan, input: &HtInput, by: &str, club: Option<String>) -> Result<Option<Value>> {
    let p = parts(plan, input, club)?;
    let last = db.one(&format!("select id, fingerprint from {} order by id desc limit 1", db.t("card_issues")), &[]).await?;
    if last.as_ref().is_some_and(|l| l["fingerprint"] == json!(p.fingerprint)) {
        return Ok(None); // the scheduled sync makes no copy of an unchanged plan
    }
    crate::tx(db, async {
        let rev = db.one(&format!("select max(rev) as m from {} where issue_date = $1", db.t("card_issues")), &[midnight(&plan.d0)]).await?.and_then(|r| r["m"].as_i64()).unwrap_or(0) + 1;
        let card_no = db.one(&format!("select max(card_no) as m from {}", db.t("card_issues")), &[]).await?.and_then(|r| r["m"].as_i64()).unwrap_or(0) + 1;
        let issue = db
            .create(
                "card_issues",
                json!({
                    "version": format!("{} / Rev {rev}", dd_mon_yy(&plan.d0)), "issue_date": midnight(&plan.d0), "rev": rev, "d0": midnight(&plan.d0), "period_end": midnight(&p.period_end), "card_no": card_no,
                    "card_name": "Poly Park HT", "s8_pulled_at": plan.pulled_at, "prev_issue_id": last.as_ref().map(|l| l["id"].clone()).unwrap_or(Value::Null), "fingerprint": p.fingerprint,
                    "review": true, "issued_by": by, "bottleneck": p.bottleneck, "halts": p.halts, "issue_note": p.issue_note,
                    "labour_problem": "Poly Park labour roster is not in the app yet – men per machine to confirm.",
                    "drum_problem": "Poly Park drum requirement is not built yet – it comes with the drum indent work (ERP stock of both locations).",
                    "frozen": p.frozen,
                }),
            )
            .await?;
        let with_issue = |mut r: Value| {
            r["issue_id"] = issue["id"].clone();
            r
        };
        let n = p.plan_rows.len();
        db.create_many("card_plan", p.plan_rows.into_iter().map(with_issue).collect(), false).await?;
        if !p.not_planned.is_empty() {
            let data = p.not_planned.into_iter().enumerate().map(|(seq, mut r)| {
                r["seq"] = json!(seq);
                with_issue(r)
            });
            db.create_many("card5_not_planned", data.collect(), false).await?;
        }
        db.create_many("card5_to_confirm", p.to_confirm.into_iter().map(with_issue).collect(), false).await?;
        Ok(json!({ "id": issue["id"], "version": issue["version"], "rows": n }))
    })
    .await
    .map(Some)
}

/// `1-Dec-26 18:50` style read time of the lot sheet, in IST: istText of lib/dhulagori/make-cards.ts.
fn ist_text(iso: &str) -> String {
    const MON: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let Some(t) = crate::util::parse_time(iso) else { return String::new() };
    let t = t + chrono::Duration::minutes(330);
    use chrono::{Datelike, Timelike};
    format!("{:02}-{}-{:02} {:02}:{:02}", t.day(), MON[t.month0() as usize], t.year() % 100, t.hour(), t.minute())
}

/// makePpCards: the lots are read fresh from the sheet, put into Club & Run, and a card issue is made from the plan as
/// the database holds it now. Returns the issue, or None when the plan is unchanged.
pub async fn make_pp_cards(db: &Db, by: &str) -> Result<Option<Value>> {
    lots::sync_lot_sheet(db, PP_SERIES).await?;
    let sheet = crate::setting(db, PP_HT_LOTS).await?.unwrap_or_default();
    if truthy(&sheet["readAt"]) {
        lots::mirror_sheet_lots(db, &sheet).await?;
    }
    let Some((plan, input)) = plan::load_ht_plan(db).await? else { bail!("No Poly Park HT input yet: run npm run sync:polypark on the LAN first") };
    let club = truthy(&sheet["readAt"]).then(|| ist_text(&js::text(&sheet["readAt"])));
    store_pp_card_issue(db, &plan, &input, by, club).await
}
