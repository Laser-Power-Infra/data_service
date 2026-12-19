//! The sheet parsers against what the old ones give. fixtures/golden.json is the old parsers' own output for
//! fixtures/sheets.json (made by fixtures/golden.mjs), so a difference here is a difference from the old code.

use job_base::{db::whole_numbers, json, Value};

use crate::{factory, sales, util::iso, Sheets};

const SHEETS: &str = include_str!("../fixtures/sheets.json");

fn grid(range: &str) -> Vec<Vec<Value>> {
    let all: Value = serde_json::from_str(SHEETS).unwrap();
    serde_json::from_value(all[range].clone()).unwrap()
}

#[test]
fn the_sheet_parsers_give_what_the_old_ones_gave() {
    let golden: Value = serde_json::from_str(include_str!("../fixtures/golden.json")).unwrap();
    let (checks, owned) = factory::parse_owned(&grid("'Bobbin Status'!G2:L20"));
    let day = |ms: Option<f64>| ms.map(iso).unwrap_or(Value::Null);
    let days: Vec<Value> = [json!("46357"), json!(46357), json!(30000), json!(80000), json!("7-12-26"), json!("07.12.2026"), json!("2026-12-07"), json!("2026-12-07 "), json!("32/13/2026"), json!("1-1-1"), json!(true), json!(null)]
        .iter()
        .map(|x| json!([day(factory::sheet_day(x)), day(sales::bill_day(x)), sales::pv_day(x)]))
        .collect();
    let cells = [json!("P726Y-00300, p726y  00301"), json!("P726Y–00305"), json!("XP726Y-00306 P726Y-003070 P726Y_00308"), json!(null), json!(7), json!("\u{212A} P726Y\u{a0}-\u{a0}00309 P726Y-00300")];
    let ours = [
        ("spoolLots", json!(factory::parse_spool_lots(&grid("'Production Planning'!A1:X300")))),
        ("bobbinStatus", json!(factory::parse_bobbin_status(&grid("'Bobbin Status'!A2:E1000")))),
        ("checks", json!(checks)),
        ("owned", json!(owned)),
        ("bobbinLog", json!(factory::parse_bobbin_log(&grid("'Bobbin Log'!A2:N")).into_iter().map(|(_, row)| row).collect::<Vec<_>>())),
        ("saleBills", json!([sales::parse_sale_bills(&grid("'TILL 30-JUN-26'!A1:AB"), |_| true, &mut 0), sales::parse_sale_bills(&grid("'ONWARDS'!A1:AB"), |_| true, &mut 0), sales::parse_sale_bills(&[], |_| true, &mut 0)])),
        ("pvIndex", json!(sales::parse_index(&grid("'PV INDEX MONTHLY'!A1:AZ")))),
        ("pvLines", json!(sales::parse_pv_lines(&grid("'PV PROV open contracts'!A1:BZ")))),
        ("pvRules", json!(sales::parse_date_rules(&grid("'PV DATE RULE MAP'!A1:F30")))),
        ("prodOrders", json!(factory::prod_orders_in(&cells))),
        ("days", json!(days)),
    ];
    for (name, value) in ours {
        assert_eq!(whole_numbers(&value), whole_numbers(&golden[name]), "{name}");
    }
}

#[test]
fn bom_changes_are_found_as_the_old_code_finds_them() {
    // expected: bomChanges() of lib/factory/bom-check.ts on the same rows
    let before = json!([
        { "contract_no": "C1", "item_code": "FG1", "bom_id": "NB0", "drum_code": "D0", "packing_m": 1000 },
        { "contract_no": "C1", "item_code": "FG2", "bom_id": "NB2", "drum_code": null, "packing_m": null },
        { "contract_no": "C2", "item_code": "FG3", "bom_id": "NB3", "drum_code": "D3", "packing_m": 12.5 },
    ]);
    let after = json!([
        { "contract_no": "C1", "item_code": "FG1", "bom_id": "NB1", "drum_code": "D1", "packing_m": 1000.0 },
        { "contract_no": "C1", "item_code": "FG2", "bom_id": "NB2", "drum_code": null, "packing_m": 500.5 },
        { "contract_no": "C2", "item_code": "FG3", "bom_id": "NB3", "drum_code": null, "packing_m": null },
        { "contract_no": "C9", "item_code": "NEW", "bom_id": "NB9", "drum_code": "D", "packing_m": 1 },
    ]);
    let change = |c: &str, i: &str, field: &str, was: Value, now: Value| json!({ "contract_no": c, "item_code": i, "field": field, "old_value": was, "new_value": now });
    assert_eq!(
        factory::bom_changes(before.as_array().unwrap(), after.as_array().unwrap()),
        vec![
            change("C1", "FG1", "bom", json!("NB0"), json!("NB1")),
            change("C1", "FG1", "drum", json!("D0"), json!("D1")),
            change("C1", "FG2", "packing", json!(null), json!("500.5")),
            change("C2", "FG3", "drum", json!("D3"), json!(null)),
            change("C2", "FG3", "packing", json!("12.5"), json!(null)),
        ]
    );
}

#[test]
fn fifo_prices_as_the_old_code_does() {
    use factory::{fifo_rate, Layer, Outflow};
    let day = crate::util::day_ms;
    let layers = [Layer { day: day("2026-04-01"), qty: 100.0, value: 1000.0 }, Layer { day: day("2026-11-05"), qty: 50.0, value: 600.0 }, Layer { day: day("2026-12-01"), qty: 10.0, value: 999.0 }];
    let outs = [Outflow { day: day("2026-10-01"), qty: 90.0 }, Outflow { day: day("2026-11-10"), qty: 500.0 }];
    // 90 used up: 10 left at 10 a unit, then 15 at 12 (the out on the day itself does not count yet)
    assert_eq!(fifo_rate(&layers, &outs, day("2026-11-10"), 25.0), Some(11.2));
    // everything used up: the last layer's rate stands
    assert_eq!(fifo_rate(&layers, &outs, day("2026-11-11"), 3.0), Some(12.0));
    assert_eq!(fifo_rate(&layers, &outs, day("2026-03-31"), 3.0), None);
    assert_eq!(fifo_rate(&[], &outs, day("2026-11-11"), 3.0), None);
}

/// The whole job with the sheets of fixtures/sheets.json in Google's place, to compare its dry-run report with the old
/// code's (the header of fixtures/old-chain.ts). Ends the process as the job does.
#[tokio::test]
#[ignore = "needs the test database and the fake SFG Data API"]
async fn parity_run_with_fixture_sheets() {
    job_base::run(crate::chain(Sheets::Fixture(serde_json::from_str(SHEETS).unwrap()))).await
}

#[test]
fn switched_off_as_the_connectors_page_keeps_it() {
    use crate::{is_off, SWITCHED_OFF};
    assert!(is_off(&json!(["cards", "order-chain"]), "order-chain"));
    assert!(!is_off(&json!(["order-chain-x", "master-sheets"]), "order-chain"));
    assert!(!is_off(&json!("order-chain"), "order-chain") && !is_off(&Value::Null, "order-chain"));
    let reply: Value = serde_json::from_str(SWITCHED_OFF).unwrap();
    assert_eq!(reply, json!({ "ok": true, "success": true, "skipped": "Sales chain is switched off on the Connectors page" }));
}
