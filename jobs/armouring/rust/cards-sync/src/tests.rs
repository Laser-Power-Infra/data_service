//! Golden tests of the parts that cannot be fed from fixtures. Each golden file in tests/a is what the OLD code
//! returned (tests/golden.mjs prints them from the old image) for the input file beside it.

use chrono::{DateTime, Utc};

use crate::{
    j::J,
    sync::{input_changes, locale_cmp, parse_men, pull_check, snapshot_data},
};

fn list(text: &str) -> Vec<J> {
    match J::parse(text).unwrap() {
        J::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

#[test]
fn men_per_shift_follow_parse_sources() {
    let grid: Vec<Vec<job_base::Value>> = serde_json::from_str(include_str!("../tests/a/s4-more.json")).unwrap();
    assert_eq!(J::Arr(parse_men(&grid)).stringify(), include_str!("../tests/a/men-more.golden.json").trim_end());
}

#[test]
fn pull_check_follows_the_old_code() {
    let golden = list(include_str!("../tests/a/pull.golden.json"));
    assert_eq!(golden.len(), 9);
    for g in &golden {
        let [readme, now, want, _] = g.items() else { panic!() };
        let now: DateTime<Utc> = now.text().parse().unwrap();
        let (pulled_at, problem) = pull_check(&readme.text(), now);
        assert_eq!(pulled_at, want.get("pulledAt").text(), "{}", readme.text());
        assert_eq!(problem, want.get("problem").as_str().map(str::to_string), "{}", readme.text());
    }
}

#[test]
fn order_numbers_sort_as_localecompare_does() {
    let golden = J::parse(include_str!("../tests/a/sort.golden.json")).unwrap();
    let mut ids: Vec<String> = golden.get("ids").items().iter().map(|s| s.text()).collect();
    ids.sort_by(|a, b| locale_cmp(a, b));
    let want: Vec<String> = golden.get("sorted").items().iter().map(|s| s.text()).collect();
    assert_eq!(ids, want);
}

#[test]
fn input_changes_follow_the_old_code() {
    let (before, after) = (list(include_str!("../tests/a/changes-before.json")), list(include_str!("../tests/a/changes-after.json")));
    assert_eq!(J::Arr(input_changes(&before, &after)).stringify(), include_str!("../tests/a/changes.golden.json").trim_end());
}

// What the old snapshotData does with an ED sum or a split list of the wrong shape; the messages are the old code's.
#[test]
fn snapshot_of_answers_of_the_wrong_shape() {
    let tables = crate::sfg::tests::fixture_tables();
    let with = |change: &dyn Fn(&mut crate::sfg::Sfg)| {
        let mut c = crate::sfg::tests::fixture();
        change(&mut c);
        snapshot_data(&tables, &c).map(|d| d.get("splits").stringify()).map_err(|e| e.to_string())
    };
    let text = |s: &str| J::parse(s).unwrap();
    assert_eq!(with(&|c| c.splits = J::Null), Ok("{}".into())); // Object.entries(null ?? {})
    assert_eq!(with(&|c| c.splits = text("[1,2]")), Ok("{}".into()));
    assert_eq!(with(&|c| c.ed_sums.push(J::Null)), Err("Cannot read properties of null (reading 'lk')".into()));
    assert_eq!(with(&|c| c.ed_sums.push(text("{}"))), Err("Cannot read properties of undefined (reading 'split')".into()));
    assert_eq!(with(&|c| c.ed_sums.push(text(r#"{"lk":null}"#))), Err("Cannot read properties of null (reading 'split')".into()));
    assert_eq!(with(&|c| c.ed_sums.push(text(r#"{"lk":5}"#))), Err("lk.split is not a function".into()));
}
