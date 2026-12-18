//! Unit tests of the pure parts. The expected values are in golden.json: what the OLD functions returned (made by
//! running them in the old image over the same inputs; the sheets and tables are tests/fixtures.json).

use std::sync::LazyLock;

use job_base::{json, Value};

use crate::{
    mail::{self, Known},
    parse::{self, Row},
    store,
};

static GOLDEN: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../golden.json")).expect("golden.json"));
static FIXTURES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../tests/fixtures.json")).expect("tests/fixtures.json"));

/// The same JSON whatever its number spelling (2.0 and 2), as the report comparison reads it.
fn norm(v: &Value) -> Value {
    match v {
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            Some(f) => json!(f),
            _ => v.clone(),
        },
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), norm(x))).collect()),
        _ => v.clone(),
    }
}

fn same(got: Value, want: &Value, what: &str) {
    assert_eq!(norm(&got), norm(want), "{what}");
}

/// What a function the old code ran returned: `{ ok }` or `{ err }`.
fn ok<'a>(r: &'a Value, what: &str) -> &'a Value {
    assert!(r.get("err").is_none(), "{what}: the old code threw {}", r["err"]);
    &r["ok"]
}

fn rows(v: Vec<Row>) -> Value {
    Value::Array(v.into_iter().map(Value::Object).collect())
}

fn grid(sheet: &str, tab: &str) -> Vec<Vec<Value>> {
    let id = FIXTURES["sheets"].as_object().unwrap().keys().find(|k| k.starts_with(sheet)).unwrap();
    FIXTURES["sheets"][id][tab].as_array().unwrap().iter().map(|r| r.as_array().unwrap().clone()).collect()
}

fn list(name: &str) -> Vec<Value> {
    FIXTURES[name].as_array().unwrap().clone()
}

/// Runs `f` on every probe the old function was run on and checks the answer; a probe the old code threw on is skipped.
fn probes(name: &str, f: impl Fn(&Value) -> Value) {
    let cases = GOLDEN["scalars"][name].as_array().unwrap_or_else(|| panic!("no golden for {name}"));
    assert!(cases.len() > 10);
    for c in cases {
        if c[1].get("ok").is_some() {
            same(f(&c[0]), &c[1]["ok"], &format!("{name}({})", c[0]));
        }
    }
}

#[test]
fn small_cell_readers_follow_javascript() {
    probes("text", |v| parse::s(parse::text(v)));
    probes("num", |v| parse::n(parse::num(v)));
    probes("int", |v| parse::n(parse::int(v)));
    probes("docNo", |v| parse::s(parse::doc_no(v)));
    probes("isoDay", |v| parse::s(parse::iso_day(v)));
    probes("companySender", |v| parse::s(parse::company_sender(v)));
    probes("docketKey", |v| parse::s(parse::docket_key(v)));
    for c in GOLDEN["scalars"]["colLetter"].as_array().unwrap() {
        assert_eq!(parse::col_letter(c[0].as_u64().unwrap() as usize), c[1].as_str().unwrap());
    }
}

/// Every text the old istDay was run on, including the ones it threw on ("Invalid time value").
#[test]
fn indian_calendar_day_of_a_timestamp() {
    let cases = GOLDEN["scalars"]["istDay"].as_array().unwrap();
    assert!(cases.len() > 150);
    let mut threw = 0;
    for c in cases {
        match (&c[1]["ok"], parse::ist_day(&c[0])) {
            (want, Ok(got)) if c[1].get("ok").is_some() => same(parse::s(got), want, &format!("istDay({})", c[0])),
            (_, Err(e)) if c[1].get("err").is_some() => {
                threw += 1;
                assert_eq!(e.to_string(), c[1]["err"].as_str().unwrap(), "istDay({})", c[0]);
            }
            (_, got) => panic!("istDay({}): the old code gave {}, this gave {got:?}", c[0], c[1]),
        }
    }
    assert!(threw > 0, "the probes must include a time the old code threw on");
}

#[test]
fn a_list_is_a_number_as_javascript_reads_it() {
    for (v, want) in [(json!([]), 0.0), (json!([7]), 7.0), (json!(["8"]), 8.0), (json!([null]), 0.0), (json!(null), 0.0)] {
        assert_eq!(parse::number(&v), want, "{v}");
    }
    for v in [json!([1, 2]), json!({}), json!({ "a": 1 }), json!("x")] {
        assert!(parse::number(&v).is_nan(), "{v}");
    }
}

#[test]
fn a_gmail_date_may_be_text_or_a_number() {
    let msg = |d: Value| mail::mail_from_message(&json!({ "id": "g1", "internalDate": d, "payload": { "headers": [] } })).received_at;
    assert_eq!(msg(json!("1797500000000")), 1797500000000);
    assert_eq!(msg(json!(1797500000000i64)), 1797500000000);
}

#[test]
fn bodies_that_are_not_json_read_like_node_says() {
    use crate::feeds::json_body;
    let err = |b: &str| json_body(b).unwrap_err().to_string();
    assert_eq!(err("<html>hi</html>"), "Unexpected token '<', \"<html>hi</html>\" is not valid JSON");
    assert_eq!(err("<!DOCTYPE html><html><head></head></html>"), "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON");
    assert_eq!(err(""), "Unexpected end of JSON input");
    assert_eq!(json_body("\u{feff}[1]").unwrap(), json!([1]));
}

#[test]
fn unknown_source_names_are_reported_as_the_old_script_prints_them() {
    let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(crate::unknown_sources(&args(&["bogus", "staff"])).unwrap(), format!("Unknown source(s): bogus. Known: {}", store::SOURCES.iter().map(|s| s.0).collect::<Vec<_>>().join(", ")));
    assert!(crate::unknown_sources(&args(&["staff", "rmRates"])).is_none());
    assert!(crate::unknown_sources(&[]).is_none());
}

#[test]
fn change_log_text_of_a_value() {
    probes("canon", |v| store::canon(Some(v)).map(Value::String).unwrap_or(Value::Null));
    probes("senderOf", |v| match v {
        Value::Null => store::sender_of(None),
        Value::String(s) => store::sender_of(Some(s)),
        _ => Value::Null, // the old code throws on a number: never given one
    });
}

#[test]
fn differences_and_keys() {
    let want = GOLDEN["P"]["diffRow"].as_array().unwrap();
    for (i, case) in GOLDEN["P"]["diffRowIn"].as_array().unwrap().iter().enumerate() {
        let (old, new) = (case[0].as_object().unwrap().clone(), case[1].as_object().unwrap().clone());
        let fields: Vec<String> = case[2].as_array().unwrap().iter().map(|f| f.as_str().unwrap().to_string()).collect();
        let got: Vec<Value> = store::diff_row(&old, &new, &fields).into_iter().map(|d| json!({ "field": d.field, "old": d.old, "new": d.new })).collect();
        same(Value::Array(got), &want[i], &format!("diff case {i}"));
    }
    for (i, m) in GOLDEN["P"]["mailKeyIn"].as_array().unwrap().iter().enumerate() {
        assert_eq!(store::mail_key_of(m.as_object().unwrap()), GOLDEN["P"]["mailKeyOf"][i].as_str().unwrap());
    }
}

#[test]
fn order_numbers_in_a_text() {
    for c in GOLDEN["scalars"]["orderKeysIn"].as_array().unwrap() {
        let got: Vec<Value> = parse::order_keys_in(c[0].as_str().unwrap()).into_iter().map(|(key, kind)| json!({ "key": key, "type": kind })).collect();
        same(Value::Array(got), ok(&c[1], "orderKeysIn"), &format!("orderKeysIn({})", c[0]));
    }
}

#[test]
fn subjects_html_and_other_business() {
    for c in GOLDEN["scalars"]["subjectKey"].as_array().unwrap() {
        same(json!(mail::subject_key(c[0].as_str().unwrap())), ok(&c[1], "subjectKey"), "subjectKey");
    }
    for c in GOLDEN["scalars"]["otherBusiness"].as_array().unwrap() {
        assert_eq!(parse::other_business(c[0].as_str().unwrap()), c[1].as_bool().unwrap(), "otherBusiness({})", c[0]);
    }
    for c in GOLDEN["scalars"]["strip"].as_array().unwrap() {
        same(json!(mail::strip(c[0].as_str().unwrap())), ok(&c[1], "strip"), &format!("strip({})", c[0]));
    }
}

#[test]
fn erp_dumps() {
    let p = &GOLDEN["P"];
    same(rows(parse::parse_tender_dump(&grid("1N0JX5", "TENDER DUMP")).unwrap()), ok(&p["tenderDump"], "tenderDump"), "tender dump");
    same(rows(parse::parse_quotation_dump(&grid("1N0JX5", "QTN DUMP")).unwrap()), ok(&p["quotationDump"], "quotationDump"), "quotation dump");
    same(rows(parse::parse_contract_dump(&grid("1N0JX5", "CONT DUMP")).unwrap()), ok(&p["contractDump"], "contractDump"), "contract dump");
}

#[test]
fn a_tab_without_a_needed_column_is_a_loud_failure() {
    let e = &GOLDEN["P"]["errors"];
    let err = |r: anyhow::Result<Vec<Row>>| r.unwrap_err().to_string();
    assert_eq!(err(parse::parse_tender_dump(&[vec![json!("X")]])), e["tenderNoHead"]["err"].as_str().unwrap());
    assert_eq!(err(parse::parse_tender_dump(&[])), e["tenderEmpty"]["err"].as_str().unwrap());
    assert_eq!(err(parse::parse_quotation_dump(&[vec![json!("QUOTATION_NO")]])), e["quotationNoHead"]["err"].as_str().unwrap());
    assert_eq!(err(parse::parse_contract_dump(&[vec![json!("contract_no"), json!("slno")]])), e["contractNoHead"]["err"].as_str().unwrap());
    assert_eq!(err(parse::parse_quoted_costs(&[vec![json!("Item ID")]])), e["costsNoHead"]["err"].as_str().unwrap());
    assert_eq!(err(parse::contract_costs(&[vec![json!("CONT NO")]], &[])), e["homeNoHead"]["err"].as_str().unwrap());
    let home = ["CONT NO", "ITEM_CODE", "MC QTY", "BAL MC", "OFFER", "INSP", "DI QTY", "BILLED"].map(|h| json!(h)).to_vec();
    assert_eq!(err(parse::contract_costs(&[home], &[vec![json!("CONT NO")]])), e["tvaNoHead"]["err"].as_str().unwrap());
}

#[test]
fn mail_mapping_and_sfg_documents() {
    let p = &GOLDEN["P"];
    same(rows(parse::parse_mail_mapping(&grid("1589gh", "MAPPING"))), ok(&p["mailMapping"], "mailMapping"), "mail mapping");
    same(rows(parse::parse_sfg_docs(&list("bal_mc_docs"), &list("sample_docs"))), ok(&p["sfgDocs"], "sfgDocs"), "sfg docs");
}

#[test]
fn staff_and_costs() {
    let p = &GOLDEN["P"];
    same(rows(parse::parse_employees(&list("oracle_f0e2d745"))), ok(&p["employees"], "employees"), "employees");
    let costs = parse::contract_costs(&grid("1tvNGq", "CONT EX 2 - HOME - CONT NO VRDATE"), &grid("1tvNGq", "CONT EX 2 - TVA - ACC_NAME CONT NO")).unwrap();
    same(rows(costs), ok(&p["contractCosts"], "contractCosts"), "contract costs");
    // the sheet's utility is kept by the old parser and dropped by flow-sync.ts: compare what the parser gave
    same(rows(parse::parse_quoted_costs(&grid("108aUf", "ITEM COSTING")).unwrap()), ok(&p["quotedCosts"], "quotedCosts"), "quoted costs");
}

#[test]
fn tender_dashboard_rows() {
    let p = &GOLDEN["P"];
    let exec = parse::parse_executive_tenders(FIXTURES["dashboard"]["/api/executive-tenders"].as_array().unwrap()).unwrap();
    same(rows(exec.clone()), ok(&p["executive"], "executive"), "executive tenders");
    same(rows(parse::parse_emd(FIXTURES["dashboard"]["/api/emd"]["data"].as_array().unwrap()).unwrap()), ok(&p["emd"], "emd"), "emd register");
    let patches: Vec<Row> = exec.iter().map(parse::executive_to_tender_patch).collect();
    same(rows(patches), ok(&p["executivePatch"], "executivePatch"), "executive patch");
}

#[test]
fn enquiry_rows_from_the_database() {
    let p = &GOLDEN["P"];
    let got: Vec<Row> = p["enquiryIn"].as_array().unwrap().iter().map(parse::to_enquiry_row).collect();
    same(rows(got), ok(&p["enquiryRows"], "enquiryRows"), "enquiry rows");
}

#[test]
fn gmail_messages_and_the_enquiry_mail_rule() {
    let p = &GOLDEN["P"];
    let mut all = Vec::new();
    for (msg, want) in p["messages"].as_array().unwrap().iter().zip(p["mails"].as_array().unwrap()) {
        let m = mail::mail_from_message(msg);
        same(json!({ "gmailId": m.gmail_id, "receivedAt": m.received_at, "sender": m.sender, "subject": m.subject, "text": m.text, "files": m.files }), want, "mail");
        all.push(m);
    }
    for want in p["extraMails"].as_array().unwrap() {
        all.push(mail::Mail {
            gmail_id: want["gmailId"].as_str().unwrap().into(),
            received_at: want["receivedAt"].as_i64().unwrap(),
            sender: want["sender"].as_str().unwrap().into(),
            subject: want["subject"].as_str().unwrap().into(),
            text: want["text"].as_str().unwrap().into(),
            files: want["files"].as_array().unwrap().iter().map(|f| f.as_str().unwrap().into()).collect(),
        });
    }
    let set = |k: &str| p["known"][k].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let known = Known { dockets: set("dockets"), subjects: set("subjects"), tender_refs: set("tenderRefs") };
    let want = ok(&p["verdicts"], "verdicts").as_array().unwrap();
    assert_eq!(all.len(), want.len());
    let mut kinds = std::collections::BTreeSet::new();
    for (m, w) in all.iter().zip(want) {
        let (kind, row) = mail::classify(m, &known);
        kinds.insert(kind);
        same(json!({ "kind": kind, "row": row }), w, &format!("verdict of {}", m.gmail_id));
    }
    assert_eq!(kinds.len(), 3, "the cases must reach enquiry, needs-human and skip");
}

#[test]
fn prepare_moves_rows_and_keeps_keys_last_wins_and_skips() {
    let row = |v: Value| v.as_object().unwrap().clone();
    // staff: a repeated key keeps its first place and the last values; a row with no key is skipped; extra fields are dropped
    let staff = vec![
        row(json!({ "staffCode": "A1", "name": "old", "junk": 1 })),
        row(json!({ "staffCode": "B2", "name": "b" })),
        row(json!({ "staffCode": null, "name": "nokey" })),
        row(json!({ "staffCode": "A1", "name": "new", "department": "D" })),
    ];
    let (out, skipped) = store::prepare("staff", &store::spec("staff"), staff, &[]);
    assert_eq!(skipped, 1);
    assert_eq!(out.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["A1", "B2"]);
    assert_eq!(Value::Object(out[0].1.clone()), json!({ "staffCode": "A1", "name": "new", "department": "D" }));
    // mail trail: order key and sender normalised, mail key made from the raw row
    let mail = vec![
        row(json!({ "orderKey": " ab 1", "keyType": "contract", "subject": "S", "link": "L", "sender": "x@y.com" })),
        row(json!({ "orderKey": "", "keyType": "contract" })),
        row(json!({ "orderKey": "Z", "keyType": "nope" })),
    ];
    let (out, skipped) = store::prepare("mailTrail", &store::spec("mailTrail"), mail, &[]);
    assert_eq!(skipped, 2);
    assert_eq!(out[0].0, "contract|AB1|L");
    assert_eq!(out[0].1["orderKey"], json!("AB1"));
    assert_eq!(out[0].1["sender"], json!("external"));
    // tender dashboard: matched to an existing ERP tender by ref no.; one the ERP lacks is kept under REF:
    let existing = vec![row(json!({ "tenderVrno": "V1", "tenderRefNo": "R-1", "inErp": true }))];
    let dash = vec![row(json!({ "tenderRefNo": "r-1", "won": true, "customer": "c" })), row(json!({ "tenderRefNo": "r-2", "customer": "c2" }))];
    let (out, skipped) = store::prepare("tenderDashboard", &store::spec("tenderDashboard"), dash, &existing);
    assert_eq!(skipped, 0);
    assert_eq!(out[0].0, "V1");
    assert_eq!(Value::Object(out[0].1.clone()), json!({ "tenderVrno": "V1", "won": true }));
    assert_eq!(out[1].0, "REF:r-2");
    assert_eq!(Value::Object(out[1].1.clone()), json!({ "tenderVrno": "REF:r-2", "customer": "c2", "tenderRefNo": "r-2" }));
}
