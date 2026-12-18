//! Expected values are what the old functions returned (golden/make.mjs runs lib/tender/sync/gsheets.ts and typed-tables.ts).

use job_base::Value;

use super::*;
use crate::golden::{at, field, list, objs, opt_str, str_of, text, value};

fn snap_rows(path: &str) -> Vec<SnapRow> {
    objs(at(path)).into_iter().map(|o| SnapRow { row_no: match o.get("row_no") { Some(J::Num(n)) => *n as i64, _ => 0 }, data: Cells::from_obj(match o.get("data") { Some(J::Obj(d)) => d.clone(), _ => Obj::default() }, &mut HashMap::new()) }).collect()
}

fn objects(rows: Vec<Obj>) -> String {
    array_of(&rows.into_iter().map(|r| J::Obj(r).stringify()).collect::<Vec<_>>())
}

#[test]
fn a_grid_becomes_snapshot_rows_as_the_old_code_made_them() {
    for case in list("rowsToSnapshot") {
        let grid: Vec<Vec<Value>> = serde_json::from_value(value(field(case, "grid"))).unwrap();
        let header = match field(case, "header") { J::Num(n) => *n as usize, _ => 1 };
        let all = matches!(field(case, "all"), J::Bool(true));
        let got = array_of(&rows_to_snapshot(&grid, header, all).iter().map(SnapRow::stringify).collect::<Vec<_>>());
        assert_eq!(got, str_of(field(case, "want")), "{grid:?} header {header} all {all}");
    }
}

#[test]
fn sheet_dates_and_numbers_are_read_as_the_old_code_read_them() {
    for c in list("sheetDate") {
        assert_eq!(sheet_date(opt_str(field(c, "s"))).as_deref(), opt_str(field(c, "want")), "{c:?}");
    }
    for c in list("sheetNumber") {
        let want = match field(c, "want") { J::Num(n) => Some(*n), _ => None };
        assert_eq!(sheet_number(opt_str(field(c, "s"))), want, "{c:?}");
    }
}

#[test]
fn the_typed_tables_get_the_rows_the_old_code_gave_them() {
    assert_eq!(objects(rm_rates_from_tab(&snap_rows("typedInput.rm"), "DAILY RM RATES", "DATE")), text("typed.rmDate"));
    let market: Vec<SnapRow> = snap_rows("typedInput.rm")
        .into_iter()
        .map(|r| SnapRow { row_no: r.row_no, data: Cells::from_obj(Obj(r.data.iter().map(|(k, v)| (if k == "DATE" { "RM ITEM NAME".to_string() } else { k.to_string() }, v.clone())).collect()), &mut HashMap::new()) })
        .collect();
    assert_eq!(objects(rm_rates_from_tab(&market, "DAILY MKT CP", "RM ITEM NAME")), text("typed.rmMkt"));
    assert_eq!(objects(non_chain_bom_from_tab(&snap_rows("typedInput.bom"))), text("typed.bom"));
    assert_eq!(objects(freight_rates_from_tab(&snap_rows("typedInput.freight"))), text("typed.freight"));
    assert_eq!(objects(freight_abnormal_from_tab(&snap_rows("typedInput.abnormal"))), text("typed.abnormal"));
    assert_eq!(objects(drum_master_from_tab(&snap_rows("typedInput.drums"))), text("typed.drums"));
    assert_eq!(objects(drums_per_truck_from_tab(&snap_rows("typedInput.perTruck"))), text("typed.perTruck"));
    assert_eq!(objects(cars_from_tab(&snap_rows("typedInput.cars"))), text("typed.cars"));
}

#[test]
fn the_tender_account_is_read_from_its_own_variables() {
    let (email, key) = (std::env::var("TENDER_GOOGLE_CLIENT_EMAIL"), std::env::var("TENDER_GOOGLE_PRIVATE_KEY"));
    if email.is_err() && key.is_err() {
        assert_eq!(Sheets::from_env().err().map(|e| e.to_string()).as_deref(), Some("TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY are not set"));
    }
}

#[test]
fn rows_share_their_header_texts_and_a_dry_run_keeps_only_the_tabs_it_reads_back() {
    let grid: Vec<Vec<Value>> = serde_json::from_str(r#"[["A","B","10"],["x",1.5,""],["y","","z"]]"#).unwrap();
    let rows = rows_from_grid(grid, 1, false);
    assert_eq!(rows.iter().map(SnapRow::stringify).collect::<Vec<_>>(), [r#"{"row_no":2,"data":{"A":"x","B":"1.5"}}"#, r#"{"row_no":3,"data":{"10":"z","A":"y"}}"#]);
    assert!(Arc::ptr_eq(&rows[0].data.0[0].0, &rows[1].data.0[1].0));
    // every tab typed-table code asks `snap` for is one the dry run keeps
    let source = include_str!("../gsheets.rs");
    for (sheet, tab) in NEEDED {
        assert!(source.contains(&format!("\"{sheet}\"")) && source.contains(&format!("\"{tab}\"")), "{sheet}/{tab}");
    }
    // the 7 literal calls (the two CIRCULARS tabs share one, in a loop)
    assert_eq!(source.matches("snap(db, fetched").count(), NEEDED.len() - 1);
}
