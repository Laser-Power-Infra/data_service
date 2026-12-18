//! Every expected value in golden.json was made by the old functions themselves, run in Node on the inputs that sit
//! beside them (lib/drum-purchase flange.ts, erp-stock.ts, production.ts, netting.ts, auto.ts, settings.ts and
//! lib/cards/calendar.ts). Numbers a sum can make long are kept as JavaScript prints them, and compared as text.

use super::*;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

fn list<'a>(v: &'a Value, key: &str) -> &'a Vec<Value> {
    v[key].as_array().unwrap()
}

fn flange_json(f: Option<Flange>) -> Value {
    f.map_or(Value::Null, |f| whole_numbers(&json!({ "dia": f.dia, "thick": f.thick, "c": f.c, "seg": f.seg })))
}

fn plant_of(v: &Value) -> &'static str {
    if v == "kgp" {
        "kgp"
    } else {
        "dhulagori"
    }
}

fn opt(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

#[test]
fn flange_names_are_read_as_the_old_code_reads_them() {
    let g = golden();
    assert!(list(&g, "flange").len() > 60);
    for c in list(&g, "flange") {
        let name = c["name"].as_str().unwrap();
        let f = parse_flange(name);
        assert_eq!(f.as_ref().map(flange_key).map_or(Value::Null, Value::String), c["key"], "key of {name}");
        assert_eq!(flange_json(f), c["parse"], "parseFlange {name}");
        assert_eq!(kind_of(name), c["kind"], "kindOf {name}");
        assert_eq!(flange_json(drum_flange(name)), c["drum"], "drumFlange {name}");
    }
}

#[test]
fn a_flange_matches_one_item_or_none() {
    let g = golden();
    let num = |v: &Value| v.as_f64();
    let items: Vec<Item> = list(&g, "items").iter().map(|i| Item { code: text(i, "code"), name: String::new(), kind: "flange".into(), dia: num(&i["dia"]), thick: num(&i["thick"]), c: num(&i["c"]), seg: num(&i["seg"]).unwrap() }).collect();
    for m in list(&g, "matches") {
        let f = Flange { dia: num(&m[0]["dia"]).unwrap(), thick: num(&m[0]["thick"]).unwrap(), c: num(&m[0]["c"]), seg: num(&m[0]["seg"]).unwrap() };
        assert_eq!(match_flange(&f, items.iter()).map_or(Value::Null, Value::String), m[1], "{f:?}");
    }
}

#[test]
fn stock_rows_become_lines_per_item_and_plant() {
    let g = golden();
    let lines = drum_stock(list(&g["fx"], "oracle_894e5742"));
    assert_eq!(lines.len(), list(&g, "stock").len());
    for (l, want) in lines.iter().zip(list(&g, "stock")) {
        let fields = item_data(l);
        let got = json!({
            "code": l.code, "name": l.name, "unit": l.unit, "plant": l.plant, "qty": js::num_str(l.qty),
            "fields": { "kind": fields["kind"], "dia": fields["dia"], "thick": fields["thick"], "c": fields["c"], "seg": fields["seg"], "flangeKey": fields["flange_key"] },
        });
        assert_eq!(whole_numbers(&got), whole_numbers(want));
    }
}

#[test]
fn movement_rows_become_drum_receipts_and_flange_issues() {
    let g = golden();
    let moves = drum_movements(list(&g["fx"], "oracle_817039f9"));
    assert_eq!(moves.len(), list(&g, "moves").len());
    for (m, want) in moves.iter().zip(list(&g, "moves")) {
        let got = json!({ "plant": m.plant, "day": m.day, "code": m.code, "name": m.name, "kind": m.kind, "made": js::num_str(m.made), "issued": js::num_str(m.issued), "date": js_day(&m.day) });
        assert_eq!(&got, want);
    }
    assert_eq!(js_day("2026-02-30"), "2026-03-02T00:00:00.000Z"); // JavaScript lets the day run on
    for bad in ["", "2026-1-5", "2026-13-01", "2026-12-32", "2026-12-00", "03-12-2026", "2026/12/01"] {
        assert_eq!(js_day(bad), "Invalid Date", "{bad}");
    }
}

#[test]
fn godowns_and_days() {
    let g = golden();
    for c in list(&g, "godowns") {
        assert_eq!(plant_of_godown(c[0].as_str().unwrap(), c[1].as_str().unwrap()), c[2], "{c}");
    }
    for c in list(&g, "days") {
        assert_eq!(add_days(c[0].as_str().unwrap(), c[1].as_f64().unwrap()).unwrap(), c[2], "{c}");
    }
    assert_eq!(add_days("2026-12-25", f64::NAN).unwrap_err().to_string(), "Invalid time value");
}

/// 200 made-up boards: the rows netFlanges gives, in its order, and what autoPlan does with the pending indents.
#[test]
fn the_board_and_the_indents_follow_the_old_code() {
    const STATUS: [&str; 6] = ["Short – late", "Short – order today", "Short", "Stock unknown", "Above plan", "Covered"];
    let g = golden();
    let as_text = |v: &Value| v.as_f64().map(|n| n.to_string());
    for (i, c) in list(&g, "cases").iter().enumerate() {
        let plant = plant_of(&c["plant"]);
        let flanges = list(c, "flanges");
        let items: Vec<Item> = flanges.iter().map(|f| Item { code: text(f, "code"), name: text(f, "name"), kind: "flange".into(), dia: None, thick: None, c: None, seg: 0.0 }).collect();
        let stock: HashMap<String, f64> = flanges.iter().flat_map(|f| PLANTS.map(|p| (format!("{p}|{}", text(f, "code")), f["stock"][p].as_f64().unwrap_or(0.0)))).collect();
        let have_stock = !flanges[0]["stock"]["kgp"].is_null();
        let lines: Vec<NeedLine> = list(c, "lines").iter().map(|n| NeedLine { plant: plant_of(&n["plant"]), flange: text(n, "flange"), flanges: n["drums"].as_f64().unwrap() * n["perDrum"].as_f64().unwrap(), ready_by: text(n, "readyBy") }).collect();
        let open: Vec<OpenReq> = list(c, "open").iter().map(|r| OpenReq { plant: text(r, "plant"), flange: text(r, "flange"), balance: r["balance"].as_f64().unwrap() }).collect();
        // as load_board reads them: floats as text
        let rules: Vec<Value> = list(c, "rules").iter().map(|r| json!({ "plant": r["plant"], "item_group": r["itemGroup"], "lead_days": as_text(&r["leadDays"]), "per_qty": as_text(&r["perQty"]) })).collect();
        let pending = list(c, "pending").iter().map(|p| Pending { req_no: p["reqNo"].as_i64().unwrap(), item_code: opt(&p["itemCode"]), qty: p["qty"].as_f64().unwrap() }).collect();

        let rows = net_flanges(plant, &items, have_stock.then_some(&stock), &lines, &open, c["today"].as_str().unwrap(), &settings_of(&c["stored"], plant), |code| vendor_rule(&rules, plant, code));
        let rows = match rows {
            Ok(rows) => rows,
            Err(e) => {
                assert_eq!(e.to_string(), c["error"], "case {i}");
                continue;
            }
        };
        let got: Vec<Value> = rows.iter().map(|r| json!({ "code": r.code, "purchase": js::num_str(r.purchase), "readyBy": r.ready_by, "needBy": r.need_by, "orderBy": r.order_by, "status": STATUS[r.rank as usize] })).collect();
        assert_eq!(json!(got), c["rows"], "rows of case {i}");

        let plan = auto_plan(&rows, pending);
        let n = js::num_str;
        let got = json!({
            "create": plan.create.iter().map(|(code, name, qty, remarks)| json!([code, name, n(*qty), remarks])).collect::<Vec<_>>(),
            "update": plan.update.iter().map(|(req_no, qty, was, remarks)| json!([req_no, n(*qty), n(*was), remarks])).collect::<Vec<_>>(),
            "withdraw": plan.withdraw.iter().map(|(req_no, qty)| json!([req_no, n(*qty)])).collect::<Vec<_>>(),
        });
        assert_eq!(got, c["plan"], "plan of case {i}");
    }
}

/// A page cut anywhere (inside a string, an escape, a number, between rows) gives the same rows as parsing it whole.
#[test]
fn a_page_read_in_pieces_gives_the_rows_it_holds() {
    let body = r#" [ {"A":"x,]\"y\\","B":null,"C":"é"} , 12345, "s" ,[1,2],{"D":{"E":[]}} ] "#.as_bytes();
    let want: Vec<Value> = serde_json::from_slice(body).unwrap();
    for cut in 0..=body.len() {
        let (mut got, mut rows) = (Vec::new(), Rows { table: "t", buf: Vec::new(), started: false, ended: false });
        rows.feed(&body[..cut], false, |v| got.push(v)).unwrap();
        rows.feed(&body[cut..], false, |v| got.push(v)).unwrap();
        rows.feed(&[], true, |v| got.push(v)).unwrap();
        assert_eq!(got, want, "cut at {cut}");
    }
    let end = |body: &[u8]| Rows { table: "t", buf: Vec::new(), started: false, ended: false }.feed(body, true, |_| ()).unwrap_err().to_string();
    assert_eq!(end(br#"{"error":"x"}"#), "SFG API t: not a list of rows");
    assert_eq!(end(b""), "SFG API t: not a list of rows");
    assert!(end(br#"[{"a":1},{"a""#).starts_with("SFG API t: EOF"));
    assert_eq!(end(br#"[{"a":1}"#), "SFG API t: the list of rows ends too soon");
}
