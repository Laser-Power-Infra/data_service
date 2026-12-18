//! Compares two dry-run reports: the old script's and its Rust rewrite's (README, "Migrating a script").
//!
//! A report is a file of JSON lines, written by a job when DRY_RUN=1:
//!   {"op":"start","at":"2026-12-17T10:00:00.000Z"}
//!   {"op":"create","table":"dg_erp_prod","data":{...}}      one line per row a real run would write
//!   {"op":"update"|"delete"|"upsert"|"sql", ...}
//!   {"op":"log","args":[...]}                                what the script printed
//!   {"op":"end","at":"...","exit":0}                         proves the script reached its end, with its exit code
//! Order does not count: the two sides are compared as bags of lines.

use std::{
    collections::{BTreeMap, HashMap},
    fs::File,
    io::{BufRead, BufReader},
};

use serde_json::{json, Value};

/// How many differing lines of each side are shown.
const SHOWN: usize = 20;

/// The seconds a run covered, as the first 19 characters of its start and end ("2026-12-17T10:00:00").
#[derive(Default)]
struct Window {
    from: String,
    to: String,
}

impl Window {
    /// A UTC time of day inside the run, like "2026-12-17T10:00:03.120Z": the script's own "now".
    fn holds(&self, s: &str) -> bool {
        let b = s.as_bytes();
        let shaped = b.len() >= 20 && b.len() <= 30 && b[4] == b'-' && b[7] == b'-' && b[10] == b'T' && b[13] == b':' && b[16] == b':' && b.ends_with(b"Z");
        shaped && !self.from.is_empty() && &s[..19] >= self.from.as_str() && &s[..19] <= self.to.as_str()
    }
}

/// True when a value differs from run to run by itself, so it must not count as a difference.
/// `key` is the field the value sits in ("" inside a list).
fn volatile(_key: &str, v: &Value, w: &Window) -> bool {
    // TODO(human): decide what else is ignored when two reports are compared.
    // Today: ids made up for the dry run ("dry-3") and times that fall inside the run itself.
    // Seen in the rewrites, never equal between two runs: elapsed time inside printed text ("Run finished in 4.2s",
    // "(12.3s)", "durationMs": 812), a time followed by text ("2026-12-17T10:00:00Z synced, ..."), and `last_sync_ms`.
    // `v` is one JSON value, so text like these is a String that merely CONTAINS the number: decide how much of a
    // line to blank, because the more you ignore, the less a "validated" proves.
    match v {
        Value::String(s) => s.starts_with("dry-") || w.holds(s),
        _ => false,
    }
}

/// One spelling for every value: keys sorted, 2.0 written as 2, volatile values blanked.
fn canon(key: &str, v: &Value, w: &Window) -> Value {
    if volatile(key, v, w) {
        return json!("<ignored>");
    }
    match v {
        // sorted here, whatever order serde_json was built to keep
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), canon(k, x, w))).collect::<BTreeMap<_, _>>().into_iter().collect()),
        Value::Array(a) => Value::Array(a.iter().map(|x| canon("", x, w)).collect()),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            _ => v.clone(),
        },
        _ => v.clone(),
    }
}

struct Report {
    /// canonical line -> how many times
    lines: HashMap<String, i64>,
    /// "table op" -> rows
    counts: BTreeMap<String, i64>,
    ended: bool,
    exit: Value,
}

fn read(path: &str) -> Result<Report, String> {
    let rows: Vec<Value> = BufReader::new(File::open(path).map_err(|e| format!("{path}: {e}"))?)
        .lines()
        .map_while(Result::ok)
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(&l).map_err(|e| format!("{path}: a line is not JSON: {e}")))
        .collect::<Result<_, _>>()?;
    let at = |op: &str| rows.iter().find(|r| r["op"] == op).and_then(|r| r["at"].as_str()).map(|s| s.chars().take(19).collect::<String>());
    let w = Window { from: at("start").unwrap_or_default(), to: at("end").unwrap_or_else(|| "9999".into()) };
    let exit = rows.iter().find(|r| r["op"] == "end").map(|r| r["exit"].clone()).unwrap_or(Value::Null);
    let mut rep = Report { lines: HashMap::new(), counts: BTreeMap::new(), ended: at("end").is_some(), exit };
    for r in &rows {
        let op = r["op"].as_str().unwrap_or("?");
        if op == "start" || op == "end" {
            continue;
        }
        *rep.counts.entry(format!("{} {op}", r["table"].as_str().unwrap_or("-"))).or_default() += 1;
        *rep.lines.entry(canon("", r, &w).to_string()).or_default() += 1;
    }
    Ok(rep)
}

/// Lines `a` has more of than `b`, split into writes and printed lines.
fn extra(a: &Report, b: &Report) -> (Vec<Value>, i64, Vec<Value>, i64) {
    let (mut writes, mut logs, mut nw, mut nl) = (Vec::new(), Vec::new(), 0, 0);
    let mut keys: Vec<&String> = a.lines.keys().collect();
    keys.sort();
    for k in keys {
        let more = a.lines[k] - b.lines.get(k).copied().unwrap_or(0);
        if more <= 0 {
            continue;
        }
        let line: Value = serde_json::from_str(k).unwrap_or(Value::Null);
        let (list, n) = if line["op"] == "log" { (&mut logs, &mut nl) } else { (&mut writes, &mut nw) };
        *n += more;
        if list.len() < SHOWN {
            list.push(json!({ "times": more, "line": line }));
        }
    }
    (writes, nw, logs, nl)
}

/// The verdict on one job: `old_path` is the report of the script being retired, `new_path` of its rewrite.
pub fn compare(old_path: &str, new_path: &str) -> Result<Value, String> {
    let (old, new) = (read(old_path)?, read(new_path)?);
    let (ow, own, ol, oln) = extra(&old, &new);
    let (nw, nwn, nl, nln) = extra(&new, &old);
    let finished = old.ended && new.ended;
    Ok(json!({
        "validated": finished && old.exit == new.exit && own + nwn + oln + nln == 0,
        "both_finished": finished,
        "same_exit_code": old.exit == new.exit,
        "writes_match": own + nwn == 0,
        "logs_match": oln + nln == 0,
        "old": { "finished": old.ended, "exit": old.exit, "rows": old.counts, "writes_only_here": own, "logs_only_here": oln, "examples": { "writes": ow, "logs": ol } },
        "new": { "finished": new.ended, "exit": new.exit, "rows": new.counts, "writes_only_here": nwn, "logs_only_here": nln, "examples": { "writes": nw, "logs": nl } },
    }))
}

#[cfg(test)]
mod tests {
    use super::compare;
    use std::fs;

    fn report(name: &str, lines: &[&str]) -> String {
        let p = std::env::temp_dir().join(format!("ds-compare-{name}-{}.jsonl", std::process::id()));
        fs::write(&p, lines.join("\n")).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn same_rows_in_another_order_with_their_own_clock_are_validated() {
        let old = report("a", &[
            r#"{"op":"start","at":"2026-12-17T10:00:00.000Z"}"#,
            r#"{"op":"create","table":"t","data":{"a":1,"b":2.0,"at":"2026-12-17T10:00:01.500Z","id":"dry-1"}}"#,
            r#"{"op":"delete","table":"t","where":{}}"#,
            r#"{"op":"end","at":"2026-12-17T10:00:02.000Z"}"#,
        ]);
        let new = report("b", &[
            r#"{"op":"start","at":"2026-12-17T11:00:00.000Z"}"#,
            r#"{"op":"delete","table":"t","where":{}}"#,
            r#"{"op":"create","table":"t","data":{"id":"dry-7","b":2,"a":1,"at":"2026-12-17T11:00:00.900Z"}}"#,
            r#"{"op":"end","at":"2026-12-17T11:00:02.000Z"}"#,
        ]);
        let v = compare(&old, &new).unwrap();
        assert_eq!(v["validated"], true, "{v}");
    }

    #[test]
    fn a_changed_value_a_missing_end_and_a_log_line_are_each_reported() {
        let old = report("c", &[
            r#"{"op":"start","at":"2026-12-17T10:00:00.000Z"}"#,
            r#"{"op":"create","table":"t","data":{"a":1,"day":"2026-12-01T00:00:00.000Z"}}"#,
            r#"{"op":"log","args":["rows",5]}"#,
            r#"{"op":"end","at":"2026-12-17T10:00:02.000Z"}"#,
        ]);
        let new = report("d", &[r#"{"op":"start","at":"2026-12-17T10:00:00.000Z"}"#, r#"{"op":"create","table":"t","data":{"a":1,"day":"2026-12-02T00:00:00.000Z"}}"#]);
        let v = compare(&old, &new).unwrap();
        assert_eq!(v["validated"], false);
        assert_eq!(v["both_finished"], false);
        assert_eq!(v["old"]["writes_only_here"], 1);
        assert_eq!(v["new"]["writes_only_here"], 1);
        assert_eq!(v["old"]["logs_only_here"], 1);
    }
}
