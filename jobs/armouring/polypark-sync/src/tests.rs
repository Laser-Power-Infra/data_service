//! Golden tests: the expected values were made by running the old TypeScript (lib/dhulagori, lib/club, lib/cards) in
//! Node on the same inputs (`golden.json`: route rules; `golden_plan.json`: one whole Poly Park read, plan and card issue).

use std::collections::HashMap;

use job_base::{db::whole_numbers, js, json, Value};

use crate::{
    cards, club,
    conductor::{poly_park_conductor_jobs, read_rule_set, route_jobs},
    plan::{ht_input_from_clone, plan_ht, PlanLot},
    rules::{self, Armour, Item, Product, Stage},
    sfg::Clone as Sfg,
};

fn golden(text: &str) -> Value {
    serde_json::from_str(text).expect("golden file")
}

fn opt_str(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

fn item_of(v: &Value) -> Item {
    let bom: HashMap<Stage, Vec<String>> = v["bom"].as_object().unwrap().iter().map(|(k, m)| (Stage::from_name(k).unwrap(), m.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect())).collect();
    let armour = v["armour"].as_object().map(|a| Armour {
        kind: ["strip", "wire", "tape"].into_iter().find(|k| *k == a["kind"].as_str().unwrap()).unwrap(),
        aluminium: a["aluminium"].as_bool().unwrap(),
        size: opt_str(&a["size"]),
    });
    Item { cable: opt_str(&v["cable"]), kv: v["kv"].as_f64(), sqmm: v["sqmm"].as_f64(), cores: v["cores"].as_f64(), bom, armour, count: v["count"].as_f64(), party: opt_str(&v["party"]), project: opt_str(&v["project"]), ins_hod: opt_str(&v["insHod"]) }
}

fn routes_json(routes: &[rules::Route]) -> Value {
    Value::Array(
        routes
            .iter()
            .map(|r| {
                json!({
                    "stage": r.stage.name(),
                    "classes": r.classes,
                    "rule": r.rule,
                    "choices": r.choices.iter().map(|c| json!({ "machine": c.machine, "rate": c.rate, "why": c.why })).collect::<Vec<_>>(),
                    "hold": r.hold.as_ref().map(|h| json!({ "code": h.code, "text": h.text })),
                })
            })
            .collect(),
    )
}

#[test]
fn routes_are_the_old_routes() {
    let g = golden(include_str!("../golden.json"));
    for (i, case) in g["cases"].as_array().unwrap().iter().enumerate() {
        let it = item_of(&case["item"]);
        let stages: Vec<Stage> = case["stages"].as_array().unwrap().iter().map(|s| Stage::from_name(s.as_str().unwrap()).unwrap()).collect();
        let got = match case["product"].as_str().unwrap() {
            "HT" => rules::ht_routes(&it, &stages),
            p => {
                let product = match p {
                    "LT" => Product::Lt,
                    "AB_SMALL" => Product::AbSmall,
                    "AB_HT" => Product::AbHt,
                    _ => Product::Covered,
                };
                rules::other_routes(product, &it, &stages, case["condItem"].as_str())
            }
        };
        assert_eq!(whole_numbers(&routes_json(&got)), case["routes"], "case {i}: {}", case["item"]);
    }
}

#[test]
fn products_and_strands_are_read_as_the_old_code_reads_them() {
    let g = golden(include_str!("../golden.json"));
    for p in g["prods"].as_array().unwrap() {
        let got = rules::product_of(p[0].as_str().unwrap_or(""), p[1].as_str().unwrap_or("")).map(|x| match x {
            Product::Ht => "HT",
            Product::Lt => "LT",
            Product::AbSmall => "AB_SMALL",
            Product::AbHt => "AB_HT",
            Product::Covered => "COVERED",
        });
        assert_eq!(got, p[2].as_str(), "{p}");
    }
    for s in g["strands"].as_array().unwrap() {
        assert_eq!(rules::strands_in_name(s[0].as_str()), s[1].as_f64(), "{s}");
    }
}

/// `Object.entries` of a JavaScript object, as the generator wrote them (serde_json sorts an object's keys).
fn entries(v: &Value) -> Vec<(String, Value)> {
    v.as_array().unwrap().iter().map(|e| (e[0].as_str().unwrap().to_owned(), e[1].clone())).collect()
}

#[test]
fn ab_cores_grades_sizes_and_the_strip_wire_tab_are_read_as_the_old_code_reads_them() {
    let g = golden(include_str!("../golden.json"));
    for c in g["abCores"].as_array().unwrap() {
        assert_eq!(rules::ab_cores_of(c[0].as_str()), (c[1].as_f64(), c[2].as_f64()), "{c}");
    }
    for c in g["grades"].as_array().unwrap() {
        assert_eq!(rules::grade_of(c[0].as_str()), c[1].as_str(), "{c}");
    }
    let sizes = entries(&g["armourSizes"]["entries"]);
    for c in g["armourSizes"]["cases"].as_array().unwrap() {
        assert_eq!(rules::armour_size_of(&sizes, c[0].as_str(), c[1].as_str()).as_deref(), c[2].as_str(), "{c}");
    }
    let counts = entries(&g["counts"]["entries"]);
    for c in g["counts"]["cases"].as_array().unwrap() {
        // a count stored as text ("12") is the number wherever the old code uses it
        assert_eq!(rules::count_of(&counts, c[0].as_str()), (!c[1].is_null()).then(|| js::number(&c[1])), "{c}");
    }
    for c in g["sizeTexts"].as_array().unwrap() {
        assert_eq!(crate::lots::size_text(Some(&c[0])).as_deref(), c[1].as_str(), "{c}");
    }
    for c in g["stripWire"].as_array().unwrap() {
        let rows: Vec<Vec<Value>> = c["rows"].as_array().unwrap().iter().map(|r| r.as_array().unwrap().clone()).collect();
        assert_eq!(whole_numbers(&crate::lots::parse_strip_wire(&rows)), c["out"], "{}", c["rows"]);
    }
}

fn snake_to_camel(v: &Value) -> Value {
    let Value::Object(o) = v else { return v.clone() };
    Value::Object(
        o.iter()
            .map(|(k, x)| {
                let mut out = String::new();
                let mut up = false;
                for c in k.chars() {
                    if c == '_' {
                        up = true;
                    } else if up {
                        out.extend(c.to_uppercase());
                        up = false;
                    } else {
                        out.push(c);
                    }
                }
                (out, x.clone())
            })
            .collect(),
    )
}

fn without(v: &Value, keys: &[&str]) -> Value {
    let mut v = v.clone();
    for k in keys {
        v.as_object_mut().unwrap().remove(*k);
    }
    v
}

#[test]
fn a_whole_poly_park_read_gives_the_old_tables_plan_and_card_issue() {
    let g = golden(include_str!("../golden_plan.json"));
    let list = |v: &Value| v.as_array().unwrap().clone();
    let fx = &g["fx"];
    let c = Sfg::new("2026-12-17 14:00 IST".into(), list(&fx["feed"]), list(&fx["inputs"]), list(&fx["bom"]), &fx["ed"], fx["splits"].clone());

    let t = club::poly_park_tables(&c).unwrap();
    assert_eq!((t.orders.len(), t.lines.len(), t.bom.len()), (g["tables"]["orders"].as_array().unwrap().len(), g["tables"]["lines"].as_array().unwrap().len(), g["tables"]["bom"].as_array().unwrap().len()));
    assert_eq!(t.left.json(), g["tables"]["left"]);

    let input = ht_input_from_clone(&c).unwrap();
    assert_eq!(whole_numbers(&input.to_j().value()), g["input"]);

    let jobs = poly_park_conductor_jobs(&c).unwrap();
    assert_eq!(whole_numbers(&Value::Array(jobs.iter().map(|j| j.json()).collect())), g["jobs"]);
    let rs: Value = golden(include_str!("../data/polypark_conductor_rules_v1.json"));
    let set = read_rule_set(&rs["rules"], &rs["tieBreaks"]).unwrap();
    let routed = route_jobs(&jobs, &set);
    let want: Vec<String> = g["routed"].as_array().unwrap().iter().map(|r| r["machine"].as_str().or(r["code"].as_str()).unwrap_or("?").to_owned()).collect();
    assert_eq!(routed, want);

    let lots: Vec<PlanLot> = g["sheet"]["lots"].as_array().unwrap().iter().map(|l| PlanLot { lot_no: l["lotNo"].as_str().unwrap().into(), run_order: l["runOrder"].as_f64().unwrap(), approved_by_md: l["approvedByMd"].as_bool().unwrap() }).collect();
    let metas: Vec<_> = g["sheet"]["orders"].as_array().unwrap().iter().map(crate::lots::Meta::from_sheet).collect();
    let plan = plan_ht(&input, &lots, &metas, &entries(&g["countEntries"]), &entries(&g["sizeEntries"]), "2026-12-17");
    let rows: Vec<Value> = plan.rows.iter().map(|r| json!({ "day": r.day, "machine": r.machine, "stage": r.stage.name(), "prodOrder": r.prod_order, "lotNo": r.lot_no, "party": r.party, "cable": r.cable, "qty": r.qty, "share": r.share, "feed": r.feed, "labels": r.labels })).collect();
    let old_rows: Vec<Value> = g["plan"]["rows"].as_array().unwrap().iter().map(|r| json!({ "day": r["day"], "machine": r["machine"], "stage": r["stage"], "prodOrder": r["prodOrder"], "lotNo": r["lotNo"], "party": r["party"], "cable": r["cable"], "qty": r["qty"], "share": r["share"], "feed": r["feed"], "labels": r["labels"] })).collect();
    assert_eq!(whole_numbers(&Value::Array(rows)), Value::Array(old_rows));
    assert_eq!(plan.held.len(), g["plan"]["held"].as_array().unwrap().len());
    assert_eq!(plan.not_planned.len(), g["plan"]["notPlanned"].as_array().unwrap().len());

    let p = cards::parts(&plan, &input, Some("16-Dec-26 10:30".into())).unwrap();
    let old = &g["issue"];
    assert_eq!(p.fingerprint, old["issue"]["fingerprint"]);
    assert_eq!(p.issue_note, old["issue"]["issueNote"]);
    assert_eq!(json!(p.bottleneck), old["issue"]["bottleneck"]);
    assert_eq!(json!(p.halts), old["issue"]["halts"]);
    assert_eq!(whole_numbers(&p.frozen), old["issue"]["frozen"]);
    let camel = |rows: &[Value], drop: &[&str]| Value::Array(rows.iter().map(|r| without(&snake_to_camel(r), drop)).collect());
    let old_list = |k: &str, drop: &[&str]| Value::Array(old[k].as_array().unwrap().iter().map(|r| without(r, drop)).collect());
    assert_eq!(whole_numbers(&camel(&p.plan_rows, &[])), old_list("plan", &["issueId"]));
    assert_eq!(whole_numbers(&camel(&p.not_planned, &[])), old_list("notPlanned", &["issueId", "seq"]));
    assert_eq!(whole_numbers(&camel(&p.to_confirm, &[])), old_list("toConfirm", &["issueId"]));
}
