//! Expected values are what the old rules returned (golden/make.mjs runs lib/tender/logistics.ts on the same input).

use super::*;
use crate::golden::{at, field, list, objs, opt_str, str_of, text, value};

fn rows(path: &str) -> Vec<Value> {
    list(path).iter().map(value).collect()
}

fn json_list(rows: Vec<J>) -> String {
    J::Arr(rows).stringify()
}

fn off() -> HashSet<String> {
    holidays(&rows("logistics.holidays"))
}

fn reqs() -> Vec<Requisition> {
    requisitions(&objs(at("logistics.merge")), &objs(at("logistics.reqVsFo")))
}

#[test]
fn a_null_cell_is_passed_over_as_the_old_code_passed_it_over() {
    let got = requisitions(&objs(at("logistics.mergeNull")), &objs(at("logistics.reqVsFoNull")));
    assert_eq!(json_list(got.iter().map(Requisition::to_j).collect()), text("logistics.requisitionsNull"));
    assert!(got[0].party == "Proj8" && got[1].party == "Proj9", "{:?} {:?}", got[0].party, got[1].party);
}

#[test]
fn a_number_in_a_key_field_stays_a_number() {
    let contracts: Vec<Value> = vec![json!({ "VRNO": 77, "SLNO": "1", "ITEM_CODE": "I1", "FREIGHT_BASIS": "FOR" })];
    let mcs: Vec<Value> = vec![json!({ "VRNO": 5, "SLNO": "1", "CONTRACT_VRNO": 77 })];
    let insp: Vec<Value> = vec![json!({ "MC_VRNO": 5, "MC_SLNO": "1", "ITEM_CODE": "I1", "ENTITY_CODE": null, "ITEM_NAME": "x" })];
    assert_eq!(json_list(preplan(&insp, &mcs, &contracts)), text("logistics.preplanNumbers"));
    let dis: Vec<Value> = vec![json!({ "DI_NO": "D1Y-1", "DI_DATE": "2026-12-10", "CONTRACT_NO": 77, "CONTRACT_SLNO": "1", "ITEM_NAME": "x" })];
    assert_eq!(json_list(ready_to_ship(&dis, &contracts, "2026-12-17", &HashSet::new(), None).unwrap()), text("logistics.readyNumbers"));
}

#[test]
fn the_views_are_worked_out_as_the_old_rules_worked_them_out() {
    let today = text("logistics.today");
    let (contracts, dis, insp, mcs, sales) = (rows("logistics.contracts"), rows("logistics.dis"), rows("logistics.insp"), rows("logistics.mcs"), rows("logistics.sales"));
    let off = off();
    let reqs = reqs();
    assert_eq!(json_list(reqs.iter().map(Requisition::to_j).collect()), text("logistics.requisitions"));
    let by_di = requisitions_by_di(&reqs);
    assert_eq!(json_list(ready_to_ship(&dis, &contracts, today, &off, Some(&by_di)).unwrap()), text("logistics.ready"));
    assert_eq!(json_list(ready_to_ship(&dis, &contracts, today, &off, None).unwrap()), text("logistics.readyNoSheet"));
    assert_eq!(json_list(planning(&reqs, today).unwrap()), text("logistics.planning"));
    assert_eq!(json_list(preplan(&insp, &mcs, &contracts)), text("logistics.preplan"));
    assert_eq!(json_list(booking_deadlines(&contracts, today, &off).unwrap()), text("logistics.deadlines"));
    assert_eq!(json_list(schedule_overdue(&contracts, today, &sales, &dis)), text("logistics.overdue"));
}

#[test]
fn holidays_are_the_lp_dates() {
    let mut got: Vec<String> = off().into_iter().collect();
    got.sort();
    let mut want: Vec<String> = J::parse(text("logistics.off")).unwrap().into_arr().iter().map(|j| str_of(j).to_string()).collect();
    want.sort();
    assert_eq!(got, want);
}

#[test]
fn dates_and_schedules_are_read_as_the_old_code_read_them() {
    for c in list("logistics.schedule") {
        let lots = parse_schedule(opt_str(field(c, "s")));
        let got = json_list(lots.into_iter().map(|l| J::Obj(obj! { "date" => l.date, "qty" => l.qty })).collect());
        assert_eq!(got, str_of(field(c, "want")), "{c:?}");
    }
    for c in list("logistics.nextDue") {
        let billed = match field(c, "b") { J::Num(n) => *n, _ => 0.0 };
        let got = J::from(next_due(opt_str(field(c, "s")), billed, opt_str(field(c, "t")))).stringify();
        assert_eq!(got, str_of(field(c, "want")), "{c:?}");
    }
    for c in list("logistics.dmy") {
        assert_eq!(J::from(parse_dmy(opt_str(field(c, "s")))).stringify(), str_of(field(c, "want")), "{c:?}");
    }
    for c in list("logistics.days") {
        let n = match field(c, "n") { J::Num(n) => *n as i64, _ => 0 };
        assert_eq!(add_days(str_of(field(c, "d")), n).unwrap(), str_of(field(c, "want")), "{c:?}");
    }
    assert_eq!(add_days("garbage", 1).unwrap_err().to_string(), "Invalid time value");
    for c in list("logistics.between") {
        assert_eq!(J::Num(days_between(str_of(field(c, "a")), str_of(field(c, "b")))).stringify(), str_of(field(c, "want")), "{c:?}");
    }
    let off = off();
    for c in list("logistics.truck") {
        let d = str_of(field(c, "d"));
        assert_eq!(truck_needed_by(d, &off).unwrap(), str_of(field(c, "truckNeeded")), "{c:?}");
        assert_eq!(book_by(d, &off).unwrap(), str_of(field(c, "bookBy")), "{c:?}");
    }
}

#[test]
fn who_books_the_truck_as_the_old_rules_decided() {
    for c in list("logistics.decision") {
        let contract = match field(c, "c") { J::Null => None, other => Some(value(other)) };
        let d = booking_decision(contract.as_ref(), matches!(field(c, "r"), J::Bool(true)));
        assert_eq!(J::Obj(obj! { "who" => d.who, "source" => d.source, "mismatch" => d.mismatch }).stringify(), str_of(field(c, "want")), "{c:?}");
    }
}

#[test]
fn text_sorts_as_javascripts_locale_compare_sorts_it() {
    let mut words: Vec<&str> = list("collation.words").iter().map(str_of).collect();
    words.sort_by(|a, b| locale_compare(a, b));
    let want: Vec<&str> = list("collation.sorted").iter().map(str_of).collect();
    assert_eq!(words, want);
}
