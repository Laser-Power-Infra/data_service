//! Stores one source's read into the app's flow_* tables: rows upserted by key, every changed field logged, rows the
//! source stops giving kept with gone_at. Rewritten from armouring-dashboard lib/flow/store.ts (`storeSource`).
//! Rows keep the old code's camelCase field names until they are written; `snake` turns them into column names.

use std::collections::{HashMap, HashSet};

use anyhow::{bail, Result};
use job_base::{js, json, Db, Value};

use crate::parse::{js_string, rx, truthy, Keyed, Row};

/// The sources, in the order the script runs them, with the labels of STORE_SOURCES.
pub const SOURCES: [(&str, &str); 10] = [
    ("erpTenders", "ERP tenders (TENDER DUMP)"),
    ("erpQuotations", "ERP quotation lines (QTN DUMP)"),
    ("erpContracts", "ERP contract lines (CONT DUMP + OPEN_CONTRACT)"),
    ("tenderDashboard", "Tender Executive Dashboard"),
    ("enquiries", "Enquiries (terminal / enquiry mails)"),
    ("mailTrail", "Mail trail per order (Mail Documents mapping)"),
    ("contractPlans", "Planned RM cost per contract item (Power BI CONT EX 2)"),
    ("staff", "ERP staff master (EMP_MASTER)"),
    ("rmRates", "RM rates by date (SFG date_wise_rm_rate)"),
    ("quotedCosts", "Quotation costing (CLAUDE COSTINGS, ITEM COSTING)"),
];

const MAIL_KEY_TYPES: [&str; 10] = ["contract", "mc", "prod_order", "quotation", "docket", "tender", "offer", "di", "party_order", "party"];

const TENDER_ERP: [&str; 10] = ["tenderRefNo", "vrDate", "utility", "customer", "description", "tenderType", "dueDate", "bidSubmitted", "minQtnLakh", "maxQtnLakh"];
const TENDER_DASH: [&str; 18] = [
    "aiRelevance", "approvals", "assignedTo", "participation", "participationReason", "result", "emd", "won", "docketNo", "contractNo", "loiPoNo", "ourValue", "diffPct", "location", "value", "deadline", "nextAction", "extra",
];
const TENDER_JSON: [&str; 4] = ["approvals", "result", "emd", "extra"];
const BOOK: [&str; 4] = ["firstSeenAt", "syncedAt", "changedAt", "goneAt"];
const ENQUIRY_FIELDS: [&str; 33] = [
    "enquiryDate", "party", "utility", "quotationNo", "contractNo", "lostOrScope", "quotationDate", "accountHolder", "allocatedTo", "status", "emailId", "emailSubject", "contactNo", "reverseAuction", "cvaValue", "type", "item", "tenderQty",
    "priceBasis", "alRate", "cuRate", "tenderRefNo", "cvaText", "attachment", "alAlloyRate", "semiconRate", "xlpeRate", "st2Rate", "steelRate", "fillerRate", "source", "needsHuman", "needsHumanWhy",
];

/// Which rows of the table a source may mark gone (none: it never does).
#[derive(Clone, Copy, PartialEq)]
enum Owns {
    Never,
    All,
    InErp,
    NotMail,
}

pub struct Spec {
    pub table: &'static str,
    keys: Vec<&'static str>,
    /// fields this source owns: compared and written
    fields: Vec<&'static str>,
    json: Vec<&'static str>,
    /// flags set on every row this source writes
    marks: Row,
    owns: Owns,
    /// every column of the table (COLUMNS in the old store)
    columns: Vec<&'static str>,
}

impl Spec {
    fn has_owns(&self) -> bool {
        self.owns != Owns::Never
    }

    fn owns(&self, r: &Row) -> bool {
        match self.owns {
            Owns::Never => false,
            Owns::All => true,
            Owns::InErp => r.get("inErp") == Some(&Value::Bool(true)),
            Owns::NotMail => r.get("source") != Some(&json!("mail")),
        }
    }
}

fn cat(parts: &[&[&'static str]]) -> Vec<&'static str> {
    parts.iter().flat_map(|p| p.iter().copied()).collect()
}

/// lib/flow/store.ts SPECS[source].
pub fn spec(source: &str) -> Spec {
    let table = |t: &'static str, keys: &[&'static str], fields: &[&'static str], owns: Owns| Spec {
        table: t,
        keys: keys.to_vec(),
        fields: fields.to_vec(),
        json: vec![],
        marks: Row::new(),
        owns,
        columns: cat(&[keys, fields, &BOOK]),
    };
    let tender_columns = cat(&[&["tenderVrno"], &TENDER_ERP, &TENDER_DASH, &["inErp", "inDashboard"], &BOOK]);
    match source {
        "erpTenders" => Spec { json: TENDER_JSON.to_vec(), marks: obj(json!({ "inErp": true })), columns: tender_columns, ..table("flow_tenders", &["tenderVrno"], &TENDER_ERP, Owns::InErp) },
        "tenderDashboard" => Spec { json: TENDER_JSON.to_vec(), marks: obj(json!({ "inDashboard": true })), columns: tender_columns, ..table("flow_tenders", &["tenderVrno"], &TENDER_DASH, Owns::Never) },
        // Rows made from enquiry mails come in a few at a time: only the full enquiry list marks its own rows gone.
        "enquiries" => table("flow_enquiries", &["docketNo"], &ENQUIRY_FIELDS, Owns::NotMail),
        "erpQuotations" => table(
            "flow_quotation_lines",
            &["quotationNo", "slno"],
            &["quotationDate", "tenderVrno", "enquiryNo", "enquirySlno", "accCode", "client", "projectName", "itemCode", "itemName", "um", "qty", "value", "rate", "staffCode", "closed", "contractNo", "contractQty"],
            Owns::All,
        ),
        "erpContracts" => table(
            "flow_contract_lines",
            &["contractNo", "slno"],
            &[
                "contractDate", "customerCode", "itemCode", "itemName", "partyOrderNo", "partyOrderDate", "quotationNo", "quotationSlno", "tenderVrno", "um", "rate", "contractQty", "cancelledQty", "invoiceQty", "mfgClearanceQty", "balance", "value",
            ],
            Owns::All,
        ),
        "mailTrail" => {
            let fields = ["orderKey", "keyType", "mailDate", "subject", "sender", "docType", "fileName", "status", "link", "driveLink", "source"];
            Spec { columns: cat(&[&["mailKey"], &fields, &["pulledAt"], &BOOK]), ..table("flow_mail_trail", &["mailKey"], &fields, Owns::All) }
        }
        "contractPlans" => table("flow_contract_plans", &["contractNo", "itemCode"], &["slno", "todayRateCost", "workingRateCost", "todayVaPct", "workingVaPct", "saleRateIncPv", "pvRate", "source"], Owns::All),
        "staff" => table("flow_staff", &["staffCode"], &["name", "department", "designation"], Owns::All),
        "rmRates" => table("flow_rm_rates", &["itemCode", "fromDate"], &["toDate", "rate", "itemName"], Owns::All),
        "quotedCosts" => Spec {
            json: vec!["claude", "touhid"],
            ..table("flow_quoted_costs", &["itemId"], &["docket", "party", "quotationNo", "itemCode", "itemName", "qtyKm", "category", "claude", "touhid"], Owns::All)
        },
        other => panic!("no store spec for {other}"),
    }
}

fn obj(v: Value) -> Row {
    match v {
        Value::Object(m) => m,
        _ => Row::new(),
    }
}

/// `tenderRefNo` -> `tender_ref_no`: every Prisma field of the flow tables maps this way.
pub fn snake(field: &str) -> String {
    field.chars().fold(String::new(), |mut s, c| {
        if c.is_ascii_uppercase() {
            s.push('_');
        }
        s.push(c.to_ascii_lowercase());
        s
    })
}

/// `tender_ref_no` -> `tenderRefNo`.
pub fn camel(column: &str) -> String {
    let mut up = false;
    column.chars().fold(String::new(), |mut s, c| {
        match (c, up) {
            ('_', _) => up = true,
            (c, true) => {
                s.push(c.to_ascii_uppercase());
                up = false;
            }
            (c, false) => s.push(c),
        }
        s
    })
}

rx!(LPI, r"(?i)@laserpowerinfra\.com\s*>?\s*$");

/// Upper-case, no spaces: how document numbers are matched (lib/flow/store.ts docNo).
pub fn doc_no(s: &str) -> String {
    s.chars().filter(|c| !js::is_space(*c)).collect::<String>().to_uppercase()
}

/// Only our own senders are kept; any other address is stored as "external".
pub fn sender_of(s: Option<&str>) -> Value {
    match s.map(js::trim) {
        None | Some("") => Value::Null,
        Some(t) if LPI.is_match(t) => json!(t),
        Some(_) => json!("external"),
    }
}

fn text_of<'a>(r: &'a Row, k: &str) -> Option<&'a str> {
    r.get(k).and_then(Value::as_str)
}

pub fn mail_key_of(m: &Row) -> String {
    let link = text_of(m, "link").map(js::trim).filter(|l| !l.is_empty());
    let tail = match link {
        Some(l) => l.to_string(),
        None => format!("{}|{}", text_of(m, "mailDate").unwrap_or(""), text_of(m, "subject").unwrap_or("")),
    };
    format!("{}|{}|{tail}", text_of(m, "keyType").unwrap_or(""), doc_no(text_of(m, "orderKey").unwrap_or("")))
}

/// JSON.stringify with the keys of every object sorted, and numbers as JavaScript spells them.
fn stringify(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map(js::num_str).unwrap_or_default(),
        Value::String(_) => v.to_string(),
        Value::Array(a) => format!("[{}]", a.iter().map(stringify).collect::<Vec<_>>().join(",")),
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let items: Vec<String> = keys.iter().map(|k| format!("{}:{}", Value::String((*k).clone()), stringify(&m[*k]))).collect();
            format!("{{{}}}", items.join(","))
        }
    }
}

/// Canonical text of a value, for comparing and for the change log.
pub fn canon(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => n.as_f64().map(js::num_str),
        Some(Value::Bool(b)) => Some(b.to_string()),
        Some(other) => Some(stringify(other)),
    }
}

#[derive(Debug, PartialEq)]
pub struct Diff {
    pub field: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

/// Fields of `next` that differ from `old` (owned fields only); a field `next` does not give is left as it is.
pub fn diff_row(old: &Row, next: &Row, fields: &[String]) -> Vec<Diff> {
    fields
        .iter()
        .filter(|f| next.contains_key(f.as_str()))
        .filter_map(|f| {
            let (a, b) = (canon(old.get(f.as_str())), canon(next.get(f.as_str())));
            (a != b).then(|| Diff { field: f.clone(), old: a, new: b })
        })
        .collect()
}

fn key_of(spec: &Spec, r: &Row) -> String {
    spec.keys.iter().map(|k| r.get(*k).map(js_string).unwrap_or_else(|| "undefined".into())).collect::<Vec<_>>().join("/")
}

/// Rows as the table takes them, each with its key: keys checked, mail rows normalised; rows without a key are skipped.
/// The read rows are consumed: their values are moved, not cloned, and each raw row is dropped as soon as it is used.
pub fn prepare(source: &str, spec: &Spec, rows: Vec<Row>, existing: &[Row]) -> (Vec<(String, Row)>, usize) {
    let mut out: Keyed<Row> = Keyed::default();
    let mut skipped = 0;
    let dashboard = source == "tenderDashboard";
    let mut by_ref: HashMap<String, &Row> = HashMap::new();
    let mut vrnos: HashSet<String> = HashSet::new();
    if dashboard {
        for r in existing {
            if r.get("tenderRefNo").is_some_and(truthy) && r.get("inErp").is_some_and(truthy) {
                by_ref.insert(doc_no(text_of(r, "tenderRefNo").unwrap_or("")), r);
            }
        }
        vrnos = existing.iter().map(|r| r.get("tenderVrno").map(js_string).unwrap_or_default()).collect();
    }
    let take: Vec<&str> = spec.keys.iter().chain(&spec.fields).chain(if dashboard { TENDER_ERP.iter() } else { [].iter() }).copied().collect();
    for mut raw in rows {
        if source == "mailTrail" {
            let key_type = text_of(&raw, "keyType").unwrap_or("");
            if text_of(&raw, "orderKey").map(js::trim).unwrap_or("").is_empty() || !MAIL_KEY_TYPES.contains(&key_type) {
                skipped += 1;
                continue;
            }
            let (order_key, sender, mail_key) = (doc_no(text_of(&raw, "orderKey").unwrap_or("")), sender_of(text_of(&raw, "sender")), mail_key_of(&raw));
            raw.insert("orderKey".into(), json!(order_key));
            raw.insert("sender".into(), sender);
            raw.insert("mailKey".into(), json!(mail_key));
        }
        if dashboard {
            // Matched to the ERP tender by VRNO, else by tender ref. no.; a tender not in the ERP yet is kept under REF:<ref no.>.
            let vrno = text_of(&raw, "tenderVrno").map(js::trim).unwrap_or("");
            let ref_no = text_of(&raw, "tenderRefNo").unwrap_or("");
            let reference = doc_no(ref_no);
            let key = if !vrno.is_empty() && vrnos.contains(vrno) {
                Some(vrno.to_string())
            } else if let Some(e) = Some(&reference).filter(|x| !x.is_empty()).and_then(|x| by_ref.get(x)) {
                Some(e.get("tenderVrno").map(js_string).unwrap_or_default())
            } else if !vrno.is_empty() {
                Some(vrno.to_string())
            } else if !reference.is_empty() {
                Some(format!("REF:{}", js::trim(ref_no)))
            } else {
                None
            };
            let Some(key) = key else {
                skipped += 1;
                continue;
            };
            let mut r: Row = TENDER_DASH.iter().filter_map(|f| raw.remove(*f).map(|v| (f.to_string(), v))).collect();
            r.insert("tenderVrno".into(), json!(key));
            // A tender only the dashboard knows also takes the dashboard's ERP-like fields.
            if !vrnos.contains(&key) {
                for f in TENDER_ERP {
                    if let Some(v) = raw.remove(f) {
                        r.insert(f.to_string(), v);
                    }
                }
            }
            raw = r;
        }
        // Only the key and the fields this source owns are written (an ERP tender row never blanks the dashboard's fields).
        let r: Row = take.iter().filter_map(|f| raw.remove(*f).map(|v| (f.to_string(), v))).collect();
        drop(raw);
        if spec.keys.iter().any(|k| matches!(r.get(*k), None | Some(Value::Null)) || r.get(*k) == Some(&json!(""))) {
            skipped += 1;
            continue;
        }
        out.set(key_of(spec, &r), r); // a key given twice: the last row wins
    }
    (out.items, skipped)
}

const CHUNK: usize = 500;

/// Row data for createMany: only columns of the table. A JSON null is Prisma.DbNull: the report shows it as {}, the
/// database gets NULL.
fn to_data(spec: &Spec, mut r: Row) -> Value {
    let dry = job_base::dry();
    let mut out = Row::new();
    for c in &spec.columns {
        if let Some(v) = r.remove(*c) {
            let v = if spec.json.contains(c) && v.is_null() && dry { json!({}) } else { v };
            out.insert(snake(c), v);
        }
    }
    Value::Object(out)
}

/// The `where` the old store gave deleteMany / updateMany (in Prisma's words, as the report shows it), with the same
/// condition as SQL. Parameters are numbered from `first`.
fn where_keys(spec: &Spec, rows: &[&Row], first: usize) -> (Value, String, Vec<Value>) {
    let (mut params, mut n) = (Vec::new(), first);
    let mut mark = |v: &Value| {
        params.push(v.clone());
        n += 1;
        format!("${}", n - 1)
    };
    let q = |c: &str| format!("\"{}\"", snake(c));
    if spec.keys.len() == 1 {
        let k = spec.keys[0];
        let values: Vec<Value> = rows.iter().map(|r| r.get(k).cloned().unwrap_or(Value::Null)).collect();
        let marks: Vec<String> = values.iter().map(&mut mark).collect();
        (json!({ snake(k): { "in": values } }), format!("{} in ({})", q(k), marks.join(", ")), params)
    } else {
        let alts: Vec<Value> = rows.iter().map(|r| Value::Object(spec.keys.iter().map(|k| (k.to_string(), r.get(*k).cloned().unwrap_or(Value::Null))).collect())).collect();
        let sql: Vec<String> = rows.iter().map(|r| format!("({})", spec.keys.iter().map(|k| format!("{} = {}", q(k), mark(r.get(*k).unwrap_or(&Value::Null)))).collect::<Vec<_>>().join(" and "))).collect();
        (json!({ "OR": alts }), sql.join(" or "), params)
    }
}

/// `findMany()`: every row of the table, keyed by field name; times as JavaScript prints them. Only the columns the
/// store knows are kept (nothing else is ever compared or written), and each raw row is dropped once converted.
async fn read_existing(db: &Db, spec: &Spec) -> Result<Vec<Row>> {
    let rows = db.rows(&format!("select * from {}", db.t(spec.table)), &[]).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            obj(r)
                .into_iter()
                .filter_map(|(c, v)| {
                    let f = camel(&c);
                    if !spec.columns.contains(&f.as_str()) {
                        return None;
                    }
                    let v = match &v {
                        Value::String(s) if BOOK.contains(&f.as_str()) || f == "pulledAt" => js::iso_from_db(s).map(Value::String).unwrap_or(v),
                        _ => v,
                    };
                    Some((f, v))
                })
                .collect()
        })
        .collect())
}

pub enum Read {
    Rows(Vec<Row>),
    Problem(String),
}

pub struct StoreResult {
    pub ok: bool,
    pub rows: usize,
    pub added: usize,
    pub changed: usize,
    pub gone: usize,
    pub skipped: usize,
    pub problem: Option<String>,
}

struct Counts {
    rows: usize,
    added: usize,
    changed: usize,
    gone: usize,
    skipped: usize,
}

async fn fail(db: &Db, run_id: &Value, problem: String, rows: usize) -> Result<StoreResult> {
    db.update("flow_sync_runs", json!({ "id": run_id }), json!({ "finished_at": js::now_iso(), "rows": rows, "problem": problem })).await?;
    Ok(StoreResult { ok: false, rows, added: 0, changed: 0, gone: 0, skipped: 0, problem: Some(problem) })
}

/// Store one source's read. `Read::Problem` when the read failed: then only a run row with the problem is written and
/// the last good rows stay. An empty read counts as a problem too, unless `partial`: the read holds only some rows
/// (new enquiry mails since the last run), rows it does not give are not marked gone and an empty read is a quiet run.
pub async fn store_source(db: &Db, source: &str, read: Read, partial: bool) -> Result<StoreResult> {
    let spec = spec(source);
    let run = db.create("flow_sync_runs", json!({ "source": source })).await?;
    let run_id = run["id"].clone();
    let rows = match read {
        Read::Problem(p) => return fail(db, &run_id, if p.is_empty() { "Read failed".into() } else { p }, 0).await,
        Read::Rows(rows) => rows,
    };
    let n_read = rows.len();
    if rows.is_empty() {
        if !partial {
            return fail(db, &run_id, "The source returned no rows; kept the last copy".into(), 0).await;
        }
        db.update("flow_sync_runs", json!({ "id": run_id }), json!({ "finished_at": js::now_iso(), "rows": 0, "added": 0, "changed": 0, "gone": 0 })).await?;
        return Ok(StoreResult { ok: true, rows: 0, added: 0, changed: 0, gone: 0, skipped: 0, problem: None });
    }
    let tried: Result<Counts> = async {
        let why = format!("{source} sync, run #{}", js_string(&run_id));
        db.begin().await?;
        let counts = match apply(db, source, &spec, rows, partial, &why).await {
            Ok(c) => c,
            Err(e) => {
                let _ = db.rollback().await;
                return Err(e);
            }
        };
        db.commit().await?;
        let data = json!({ "finished_at": js::now_iso(), "rows": counts.rows, "added": counts.added, "changed": counts.changed, "gone": counts.gone });
        db.update("flow_sync_runs", json!({ "id": run_id }), data).await?;
        Ok(counts)
    }
    .await;
    match tried {
        Ok(c) => Ok(StoreResult { ok: true, rows: c.rows, added: c.added, changed: c.changed, gone: c.gone, skipped: c.skipped, problem: None }),
        Err(e) => fail(db, &run_id, e.to_string(), n_read).await,
    }
}

/// What the old store did inside its one transaction. `read` is consumed: it is dead once prepared.
async fn apply(db: &Db, source: &str, spec: &Spec, read: Vec<Row>, partial: bool, why: &str) -> Result<Counts> {
    let now = js::now_iso();
    let existing = read_existing(db, spec).await?;
    let n_read = read.len();
    let (rows, skipped) = prepare(source, spec, read, &existing);
    if rows.is_empty() {
        bail!("None of the {n_read} rows had a usable key; kept the last copy");
    }
    let n_rows = rows.len();
    // the flag is set when the read gave that key
    let mut by_key: HashMap<String, (&Row, bool)> = existing.iter().map(|r| (key_of(spec, r), (r, false))).collect();
    let had_rows = existing.iter().any(|r| if spec.has_owns() { spec.owns(r) } else { true });
    let mut logs: Vec<Value> = Vec::new();
    let mut log = |key: &str, field: &str, old: Option<String>, new: Option<String>| {
        logs.push(json!({ "who": "sync", "changed_at": now, "table_name": spec.table, "row_key": key, "field": field, "old_value": old, "new_value": new, "why": why }));
    };
    let compared: Vec<String> = spec.fields.iter().map(|f| f.to_string()).chain(spec.marks.keys().cloned()).collect();
    let (mut added, mut changed): (Vec<Row>, Vec<Row>) = (Vec::new(), Vec::new());
    for (k, mut next) in rows {
        next.extend(spec.marks.clone());
        let Some(entry) = by_key.get_mut(&k) else {
            next.insert("firstSeenAt".into(), json!(now));
            next.insert("syncedAt".into(), json!(now));
            if source == "mailTrail" {
                next.insert("pulledAt".into(), json!(now));
            }
            added.push(next);
            if had_rows {
                log(&k, "_row", None, Some("added".into()));
            }
            continue;
        };
        entry.1 = true;
        let old = entry.0;
        let mut diffs = diff_row(old, &next, &compared);
        let old_owned = spec.owns(old);
        if old.get("goneAt").is_some_and(truthy) && old_owned {
            diffs.push(Diff { field: "_row".into(), old: Some("gone".into()), new: Some("present".into()) });
        }
        if diffs.is_empty() {
            continue;
        }
        for d in &diffs {
            log(&k, &d.field, d.old.clone(), d.new.clone());
        }
        let mut row = old.clone();
        row.extend(next);
        row.insert("syncedAt".into(), json!(now));
        row.insert("changedAt".into(), json!(now));
        if old_owned {
            row.insert("goneAt".into(), Value::Null);
        }
        changed.push(row);
    }
    let gone: Vec<&Row> = if spec.has_owns() && !partial { existing.iter().filter(|r| spec.owns(r) && !r.get("goneAt").is_some_and(truthy) && !by_key.get(&key_of(spec, r)).is_some_and(|e| e.1)).collect() } else { vec![] };
    for r in &gone {
        log(&key_of(spec, r), "_row", Some("present".into()), Some("gone".into()));
    }
    drop(by_key);

    let (n_added, n_changed, n_gone) = (added.len(), changed.len(), gone.len());
    let t = db.t(spec.table);
    // A changed row is rewritten whole (its first-seen time kept); its old values are in the change log.
    // Each chunk is moved out of its list, so what is written is freed as it goes.
    let mut it = changed.into_iter();
    loop {
        let c: Vec<Row> = it.by_ref().take(CHUNK).collect();
        if c.is_empty() {
            break;
        }
        let (w, cond, params) = where_keys(spec, &c.iter().collect::<Vec<_>>(), 1);
        db.exec_as(json!({ "op": "delete", "table": spec.table, "where": w }), &format!("delete from {t} where {cond}"), &params).await?;
        db.create_many(spec.table, c.into_iter().map(|r| to_data(spec, r)).collect(), false).await?;
    }
    let mut it = added.into_iter();
    loop {
        let c: Vec<Row> = it.by_ref().take(CHUNK).collect();
        if c.is_empty() {
            break;
        }
        db.create_many(spec.table, c.into_iter().map(|r| to_data(spec, r)).collect(), false).await?;
    }
    for c in gone.chunks(CHUNK) {
        let (w, cond, mut params) = where_keys(spec, c, 2);
        params.insert(0, json!(now));
        let line = json!({ "op": "update", "table": spec.table, "where": w, "data": { "gone_at": now } });
        db.exec_as(line, &format!("update {t} set \"gone_at\" = $1 where {cond}"), &params).await?;
    }
    let mut it = logs.into_iter();
    loop {
        let c: Vec<Value> = it.by_ref().take(CHUNK).collect();
        if c.is_empty() {
            break;
        }
        db.create_many("flow_change_log", c, false).await?;
    }
    Ok(Counts { rows: n_rows, added: n_added, changed: n_changed, gone: n_gone, skipped })
}
