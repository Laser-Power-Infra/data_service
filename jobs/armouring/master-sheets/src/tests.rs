//! Golden cases: golden.json holds inputs and what the old parseTab (lib/master/sync.ts) returned or threw for them in Node.

use super::*;

#[test]
fn parse_tab_matches_the_old_function() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../golden.json")).unwrap();
    assert!(cases.len() >= 20);
    check(cases);
}

/// golden_js_numbers.json keeps its numbers as the digits the sheet sends (serde would spell them differently if re-written).
#[test]
fn big_numbers_and_proto_header_match_the_old_function() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../golden_js_numbers.json")).unwrap();
    assert_eq!(cases.len(), 3);
    check(cases);
}

fn check(cases: Vec<Value>) {
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let columns = case["columns"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect();
        let values: Vec<Vec<Value>> = case["values"].as_array().unwrap().iter().map(|r| r.as_array().unwrap().clone()).collect();
        let got = parse_tab(&Tab { key: "k".into(), tab: "t".into(), columns }, &values);
        match (&case["expect"]["ok"], &case["expect"]["err"]) {
            (Value::Null, err) => assert_eq!(got.err().map(|e| e.to_string()).as_deref(), err.as_str(), "{name}"),
            (ok, _) => {
                let p = got.unwrap_or_else(|e| panic!("{name}: {e}"));
                let rows: Vec<Value> = p.rows.iter().map(|(no, data)| json!({ "rowNo": no, "data": data })).collect();
                assert_eq!(json!({ "headers": p.headers, "rows": rows }), *ok, "{name}");
            }
        }
    }
}

#[tokio::test]
async fn a_transaction_over_its_limit_fails() {
    let slow = within(Duration::from_millis(20), async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        Ok(())
    });
    assert_eq!(slow.await.unwrap_err().to_string(), "Transaction timeout: not finished in 20 ms");
    assert_eq!(within(TX_LIMIT, async { Ok(5) }).await.unwrap(), 5);
}

#[test]
fn the_tab_list_is_the_old_one() {
    let (sheet, defs) = tabs();
    assert_eq!(sheet, "1tvNGq3F4zridjgrZdk3YqIcC9WkBBk9k4MPo59rEql4");
    assert_eq!(defs.len(), 27);
    assert_eq!(defs[0].key, "home-year-month");
    assert_eq!(defs[0].tab, "CONT EX 2 - HOME - Year Month");
    assert_eq!(defs[0].columns, ["Year", "Month", "BAL_MC_VAL"]);
    assert_eq!(defs[26].key, "rm-req-ag-bal-mc-contract-lot-reviewed");
    assert_eq!(defs[26].columns.len(), 20);
    assert_eq!(defs[2].columns.len(), 26);
    assert!(defs.iter().all(|t| t.tab.starts_with("CONT EX 2 - ") && !t.tab.contains('\'')));
}

#[test]
fn error_text_is_cut_like_javascript_slice() {
    assert_eq!(slice_utf16(&"ab".repeat(400), 500).len(), 500);
    assert_eq!(slice_utf16("short", 500), "short");
    // an emoji is two UTF-16 units: cutting inside it leaves half of it, which text cannot hold
    assert_eq!(slice_utf16("a😀", 2), "a\u{fffd}");
}

/// By hand against a test database, with the sheet's answer in a file: the same writes as the old sync, for the dry-run compare.
/// It runs the job (and exits) as main does: DATABASE_URL=.. [DRY_RUN=1 DRY_PLAN=out.jsonl] MASTER_FIXTURE=fixture.json <test binary> --ignored
#[tokio::test]
#[ignore]
async fn sync_a_fixture_into_a_database() {
    job_base::run(async {
        let all: Vec<Vec<Vec<Value>>> = serde_json::from_str(&std::fs::read_to_string(std::env::var("MASTER_FIXTURE")?)?)?;
        let tabs = sync(&armouring_common::db().await?, &all).await?;
        let ok = tabs.iter().all(|t| t["ok"] == json!(true));
        say!(serde_json::to_string_pretty(&json!({ "ok": ok, "tabs": tabs }))?);
        Ok(ok)
    })
    .await
}

#[test]
fn switched_off_as_the_connectors_page_keeps_it() {
    assert!(is_off(&json!(["cards", "master-sheets"]), "master-sheets"));
    assert!(!is_off(&json!(["master-sheets-x", "order-chain"]), "master-sheets"));
    assert!(!is_off(&json!("master-sheets"), "master-sheets") && !is_off(&Value::Null, "master-sheets"));
    let reply: Value = serde_json::from_str(SWITCHED_OFF).unwrap();
    assert_eq!(reply, json!({ "ok": true, "success": true, "skipped": "Master sheets is switched off on the Connectors page" }));
}
