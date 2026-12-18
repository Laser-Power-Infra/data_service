//! The Rust must give what the OLD code gave, to the letter. The expected values in golden/ are made by running the old
//! functions (lib/khg/parse.ts, sync.ts, trackers.ts) in Node: see golden/make.mjs.

use serde_json::{json, Value};

use crate::capital::{plan_load, LoadPlan};
use crate::json::J;
use crate::parse as p;
use crate::trackers::{self as t, TrackerPlan, TRACKER};
use crate::{grids, obj, Grid};

const PURE: &str = include_str!("../golden/pure.json");
const PLAN_LOAD: &str = include_str!("../golden/plan_load.json");
const PLAN_TRACKER: &str = include_str!("../golden/plan_tracker.json");
const PLAN_TRACKER_EDGE: &str = include_str!("../golden/plan_tracker_edge.json");

fn sheet(id: &str) -> Vec<Grid> {
    let text = std::fs::read_to_string(format!("{}/golden/sheets/{id}.json", env!("CARGO_MANIFEST_DIR"))).unwrap();
    grids(&serde_json::from_str(&text).unwrap()).unwrap().unwrap()
}

fn edge(id: &str) -> Vec<Grid> {
    let text = std::fs::read_to_string(format!("{}/golden/edge/{id}.json", env!("CARGO_MANIFEST_DIR"))).unwrap();
    grids(&serde_json::from_str(&text).unwrap()).unwrap().unwrap()
}

fn text(v: &Value) -> Option<&str> {
    v.as_str()
}

/// Equal texts, or the place where they part (the plans are long).
fn same(got: &str, want: &str) {
    let at = got.bytes().zip(want.bytes()).position(|(a, b)| a != b).unwrap_or(got.len().min(want.len()));
    let around = |s: &str| s.get(at.saturating_sub(150)..(at + 150).min(s.len())).unwrap_or("").to_string();
    assert!(got == want, "differ at byte {at}\n  got:  {}\n  want: {}", around(got), around(want));
}

/// A number as the golden file holds it (JSON has no 2.0).
fn num(x: f64) -> Value {
    serde_json::from_str(&job_base::js::num_str(x)).unwrap()
}

fn many<T: Into<J>>(v: Vec<T>) -> J {
    J::from(v)
}

/// JSON.stringify(planLoad(...)): the keys in the order the old code made them.
fn load_json(l: &LoadPlan) -> String {
    obj! {
        "categories": many(l.categories.clone()), "vendors": J::Arr(l.vendors.clone()), "listings": J::Arr(l.listings.clone()), "engineers": J::Arr(l.engineers.clone()),
        "mails": J::Arr(l.mails.clone()), "rfqNames": many(l.rfq_names.clone()), "sites": J::Arr(l.sites.clone()), "rfq": J::Arr(l.rfq.clone()), "prices": J::Arr(l.prices.clone()),
        "quotations": J::Arr(l.quotations.clone()), "signatures": J::Arr(l.signatures.clone()), "pending": J::Arr(l.pending.clone()), "checklist": J::Arr(l.checklist.clone()),
        "calls": J::Arr(l.calls.clone()), "alerts": J::Arr(l.alerts.clone()), "skipped": l.skipped.clone(),
    }
    .stringify()
}

/// JSON.stringify of the old TrackerPlan.
fn tracker_json(p: &TrackerPlan) -> String {
    obj! {
        "subjects": many(p.subjects.clone()), "gates": J::Arr(p.gates.clone()), "activities": J::Arr(p.activities.clone()), "items": J::Arr(p.items.clone()), "updates": J::Arr(p.updates.clone()),
        "questions": J::Arr(p.questions.clone()), "notes": J::Arr(p.notes.clone()), "lfEntries": J::Arr(p.lf_entries.clone()), "wallSegments": J::Arr(p.wall_segments.clone()),
        "wallQuotes": J::Arr(p.wall_quotes.clone()), "cageWork": J::Arr(p.cage_work.clone()), "persons": many(p.persons.clone()), "wall": p.wall, "skipped": p.skipped.clone(),
    }
    .stringify()
}

fn plan_of(sets: Vec<(&str, Vec<Grid>)>) -> TrackerPlan {
    let mut plan = TrackerPlan::default();
    for (id, g) in sets {
        t::plan_tracker(id, &g, &mut plan).unwrap();
    }
    plan
}

/// The old function's answer as JSON, for the one named, given its input.
fn rust_answer(name: &str, input: &Value) -> Value {
    let s = text(input);
    let opt = |o: Option<String>| json!(o);
    let list = |n: &str| -> Vec<&'static str> {
        match n {
            "REPLY_STATUS" => p::REPLY_STATUS.to_vec(),
            "PENDING_TYPE" => p::PENDING_TYPE.to_vec(),
            "PENDING_STATUS" => p::PENDING_STATUS.to_vec(),
            "SEND_CHOICE" => p::SEND_CHOICE.to_vec(),
            "CHECKLIST_PART" => p::CHECKLIST_PART.to_vec(),
            "CALL_RESULT" => p::CALL_RESULT.to_vec(),
            other => panic!("no list {other}"),
        }
    };
    match name {
        "istTime" => opt(p::ist_time(s)),
        "istDate" => opt(p::ist_date(s)),
        "companyKey" => json!(p::company_key(s.unwrap())),
        "addedBy" => json!(p::added_by(s)),
        "isIndiamartVirtual" => json!(p::is_indiamart_virtual(s.unwrap())),
        "phoneOf" => opt(p::phone_of(s)),
        "textOf" => opt(p::text_of(s)),
        "isVendorTab" => json!(p::is_vendor_tab(s.unwrap())),
        "itemPrices" => json!(p::item_prices(s).into_iter().map(|(item, qty, rate)| json!({ "item": item, "qty": num(qty), "rate": num(rate) })).collect::<Vec<_>>()),
        "numberOf" => p::number_of(s).map(num).unwrap_or(Value::Null),
        "plantSite" => json!(p::plant_site(s)),
        "threadIn" => opt(p::thread_in(s)),
        "pendingStatus" => json!(p::pending_status(s)),
        "mdDecision" => json!(p::md_decision(s)),
        "replyOf" => {
            let (status, at) = p::reply_of(s);
            json!({ "status": status, "at": at })
        }
        "dayOf" => opt(t::day_of(s)),
        "timeIn" => opt(t::time_in(s)),
        "actStatus" => {
            let (status, note) = t::act_status(s);
            json!({ "status": status, "note": note })
        }
        "countryOf" => {
            let a = input.as_array().unwrap();
            json!(p::country_of(text(&a[0]), text(&a[1]), text(&a[2])))
        }
        "enumOf" => {
            let a = input.as_array().unwrap();
            json!(p::enum_of(&list(a[0].as_str().unwrap()), text(&a[1])))
        }
        other => panic!("golden file has a function this test does not know: {other}"),
    }
}

#[test]
fn small_functions_answer_as_the_old_ones() {
    let cases: Vec<Value> = serde_json::from_str(PURE).unwrap();
    assert!(cases.len() > 200);
    for case in cases {
        let (name, input) = (case["fn"].as_str().unwrap(), &case["in"]);
        assert_eq!(rust_answer(name, input), case["out"], "{name}({input})");
    }
}

#[test]
fn capital_goods_plan_is_the_old_plan() {
    let plan = plan_load(&sheet(p::CG_SHEET_ID));
    same(&load_json(&plan), PLAN_LOAD.trim_end());
}

#[test]
fn tracker_plan_is_the_old_plan() {
    let sets = TRACKER.iter().map(|(_, id)| (*id, sheet(id))).collect();
    same(&tracker_json(&plan_of(sets)), PLAN_TRACKER.trim_end());
}

#[test]
fn tracker_plan_of_odd_rows_is_the_old_plan() {
    let sets = vec![(TRACKER[3].1, edge(TRACKER[3].1)), (TRACKER[4].1, edge(TRACKER[4].1))];
    same(&tracker_json(&plan_of(sets)), PLAN_TRACKER_EDGE.trim_end());
}

#[test]
fn a_sheet_that_is_no_tracker_adds_nothing() {
    let plan = plan_of(vec![("not-a-tracker-sheet", edge("not-a-tracker-sheet"))]);
    assert_eq!(tracker_json(&plan), tracker_json(&TrackerPlan::default()));
}

#[test]
fn a_tab_without_any_row_stops_the_job_as_it_stops_the_old_one() {
    for tab in ["Tracker", "Cage Work", "Questions & Answers"] {
        let mut plan = TrackerPlan::default();
        let err = t::plan_tracker(TRACKER[1].1, &[Grid::text(tab, vec![])], &mut plan).unwrap_err();
        assert!(err.to_string().contains("TypeError"), "{tab}: {err}");
    }
}

#[test]
fn a_saved_read_is_text_whatever_its_cells_are() {
    let g = grids(&json!([{ "tab": "T", "rows": [["a", 5, null, 1.5, true]] }])).unwrap().unwrap();
    assert_eq!(g[0].rows[0], ["a", "5", "", "1.5", "true"]);
    assert_eq!(g[0].odd, [Some(1)]);
    assert!(grids(&json!({ "tab": "T" })).is_err());
    assert!(grids(&json!([{ "tab": "T", "rows": "x" }])).is_err());
}

/// What the old planTracker made of the same input (run in Node): (subjects, activities, skipped), or the error.
fn extruder(grids_json: Value) -> Result<(Vec<String>, usize, String), String> {
    let mut plan = TrackerPlan::default();
    let g = grids(&grids_json).unwrap().unwrap();
    t::plan_tracker(TRACKER[2].1, &g, &mut plan).map_err(|e| e.to_string())?;
    Ok((plan.subjects.clone(), plan.activities.len(), plan.skipped.stringify()))
}

#[test]
fn a_tab_with_no_rows_is_skipped_as_the_old_code_skips_it() {
    let hdr = json!(["Activity ID", "Activity / Milestone"]);
    let none = (vec!["EXTRUDER".to_string()], 0, "{}".to_string());
    assert_eq!(extruder(json!([{ "tab": "Tracker" }])), Ok(none.clone()));
    assert_eq!(extruder(json!([{ "tab": "Tracker", "rows": null }])), Ok(none.clone()));
    // the first tab of the name is the one looked at, rows or not
    assert_eq!(extruder(json!([{ "tab": "Tracker" }, { "tab": "Tracker", "rows": [hdr, ["E1", "x"]] }])), Ok(none));
}

#[test]
fn a_cell_that_is_not_text_stops_a_trim_as_it_stops_the_old_one() {
    let hdr = json!(["Activity ID", "Activity / Milestone"]);
    let tracker = |rows: Value| extruder(json!([{ "tab": "Tracker", "rows": rows }]));
    let stops = |r: Result<_, String>| r.unwrap_err().contains("trim");
    assert!(stops(tracker(json!([hdr, [null, null, null]]))));
    assert!(stops(tracker(json!([hdr, [7, "", ""]]))));
    assert!(stops(tracker(json!([hdr, ["", null]]))));
    assert!(stops(tracker(json!([hdr, [null, "a"]]))));
    assert!(stops(tracker(json!([[null, "Activity ID"], ["E1", "x"]]))));
    // some() has its answer at the first cell with text: the null behind it is never trimmed
    assert_eq!(tracker(json!([hdr, ["a", null]])).unwrap().2, r#"{"tracker row without activity id or title":1}"#);
    // a row that is kept reads its cells as String(v ?? "")
    assert_eq!(tracker(json!([hdr, ["E1", "x", null, 5]])).unwrap().1, 1);
    let mut plan = TrackerPlan::default();
    let wall = grids(&json!([{ "tab": "Segment Survey", "rows": [["Segment No.", "Length (m)"], [null]] }])).unwrap().unwrap();
    assert!(t::plan_tracker(TRACKER[4].1, &wall, &mut plan).unwrap_err().to_string().contains("trim"));
    let daily = grids(&json!([{ "tab": "Daily Entries", "rows": [["Date"], [null]] }])).unwrap().unwrap();
    assert!(t::plan_tracker(TRACKER[3].1, &daily, &mut plan).unwrap_err().to_string().contains("trim"));
}

#[test]
fn a_saved_read_that_javascript_counts_as_nothing_plans_no_tracker() {
    for v in [json!(null), json!(false), json!(0), json!("")] {
        assert!(grids(&v).unwrap().is_none(), "{v}");
    }
    assert_eq!(grids(&json!([])).unwrap().map(|g| g.len()), Some(0));
    assert!(grids(&json!({})).is_err());
    assert!(grids(&json!("x")).is_err());
}

#[test]
fn a_header_named_proto_makes_no_attrs_key() {
    let headers: Vec<String> = ["Company", "__proto__", "__PROTO__", "constructor", "Colour"].map(String::from).to_vec();
    let row: Vec<String> = ["Acme", "k", "k2", "k3", "red"].map(String::from).to_vec();
    let v = p::vendor_row(&headers, &row).unwrap();
    // old vendorRow in Node: {"__PROTO__":"k2","constructor":"k3","Colour":"red"}
    assert_eq!(v.attrs.stringify(), r#"{"__PROTO__":"k2","constructor":"k3","Colour":"red"}"#);
}

/// Not run by `cargo test`: loads the golden Capital Goods sheet into the database DATABASE_URL names, as the first half
/// of the job does, and prints what the job prints. With DRY_RUN=1 DRY_PLAN=<file> it writes the dry-run report, to be
/// compared with the old script's (the job itself cannot be pointed at a saved read of this sheet, nor can the old one).
/// It ends the process, as a job does, so it must be the only test run:
/// `cargo test -p armouring-khg-sync capital_goods_into_the_database -- --ignored --nocapture`
#[test]
#[ignore]
fn capital_goods_into_the_database() {
    let job = async {
        let db = armouring_common::db().await?;
        let (counts, skipped) = crate::capital::sync_capital_goods(&db, &sheet(p::CG_SHEET_ID)).await?;
        job_base::say!("Capital Goods Vendor Master: loaded", counts.value(), "skipped", skipped.value());
        Ok(true)
    };
    tokio::runtime::Runtime::new().unwrap().block_on(job_base::run(job));
}
