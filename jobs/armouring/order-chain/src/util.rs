//! What the old code got from JavaScript and Rust does differently: regexes, dates, a Map that remembers its order,
//! the cells of a sheet, and JSON printed with its keys in the order they were written.

use std::collections::HashMap;

use anyhow::{bail, Result};
use job_base::{js, json, Value};
use regex::Regex;

/// The characters JavaScript's `\s` matches, for use inside a class.
pub const JS_SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// A JavaScript regex (no `u` flag) as a Rust one: `\d`, `\b`, classes and `/i` know ASCII only; `\s` is JavaScript's
/// own list. `\s` must stand outside a class here; a class that needs it is written with JS_SPACE.
pub fn re(js: &str, ignore_case: bool) -> Regex {
    let p = js.replace(r"\s", &format!("(?u:[{JS_SPACE}])")).replace(r"\d", "[0-9]");
    Regex::new(&format!("(?{}-u){p}", if ignore_case { "i" } else { "" })).expect("regex")
}

/// `+m[i]` for a group of digits.
pub fn int(digits: &str) -> i64 {
    digits.parse().unwrap_or(0)
}

/// A JavaScript Date as its milliseconds; NaN is an Invalid Date.
pub type Ms = f64;

const DAY_MS: i64 = 86_400_000;
/// Latest time a JavaScript Date holds (year 275760); a Date beyond it is Invalid.
const TIME_CLIP: f64 = 8.64e15;

/// Days since 1970-01-01 of a day in the proleptic Gregorian calendar (month 1-12). Done by hand because chrono stops
/// at year 262143 and a Date reaches year 275760.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let (era, doe) = ((z + 719_468).div_euclid(146_097), (z + 719_468).rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m, doy - (153 * mp + 2) / 5 + 1)
}

fn ymd_ms(y: i64, m0: i64, d: i64) -> Ms {
    if y.abs() > 1_000_000 {
        return f64::NAN; // V8's MakeDay gives up beyond this
    }
    let (y, m) = (y + m0.div_euclid(12), m0.rem_euclid(12));
    let ms = ((days_from_civil(y, m + 1, 1) + d - 1) * DAY_MS) as f64;
    if ms.abs() > TIME_CLIP {
        f64::NAN
    } else {
        ms
    }
}

/// `Date.UTC(year, month, day)`: a month or day out of range rolls over, and years 0-99 are 1900-1999.
pub fn date_utc(y: i64, m0: i64, d: i64) -> Ms {
    ymd_ms(if (0..=99).contains(&y) { 1900 + y } else { y }, m0, d)
}

/// `new Date(`${day}T00:00:00Z`)`: only yyyy-mm-dd with month 01-12 and day 01-31 is a date; 30 Feb is 2 March, as in V8.
pub fn day_ms(day: &str) -> Ms {
    let b = day.as_bytes();
    let shaped = b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    if !shaped {
        return f64::NAN;
    }
    let (y, m, d) = (int(&day[..4]), int(&day[5..7]), int(&day[8..]));
    if (1..=12).contains(&m) && (1..=31).contains(&d) {
        ymd_ms(y, m - 1, d)
    } else {
        f64::NAN
    }
}

/// `date.toISOString()` as text. Only for a date that is known to be valid.
/// A year outside 0-9999 has a sign and six digits, as in JavaScript.
pub fn iso_text(ms: Ms) -> String {
    let t = ms as i64;
    let (y, m, d) = civil_from_days(t.div_euclid(DAY_MS));
    let in_day = t.rem_euclid(DAY_MS);
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else { format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs()) };
    format!("{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", in_day / 3_600_000, in_day / 60_000 % 60, in_day / 1000 % 60, in_day % 1000)
}

/// A Date as the dry-run report shows it: its ISO text, or "Invalid Date" (which the database refuses, as Prisma does).
pub fn iso(ms: Ms) -> Value {
    if ms.is_nan() {
        json!("Invalid Date")
    } else {
        json!(iso_text(ms))
    }
}

/// A Sheets serial day as the jobs read it: a number between 30000 and 80000.
pub fn serial_day(v: &Value) -> Option<Ms> {
    let n = v.as_f64().filter(|n| v.is_number() && *n > 30000.0 && *n < 80000.0)?;
    Some(date_utc(1899, 11, 30 + n.floor() as i64))
}

static NO_CELL: Value = Value::Null;

/// `r[i]`: null when the row is shorter.
pub fn cell(r: &[Value], i: usize) -> &Value {
    r.get(i).unwrap_or(&NO_CELL)
}

/// The first read of `r.COL` of a source row: a null row is JavaScript's TypeError, where any other row just has no such
/// column.
pub fn row_has(r: &Value, col: &str) -> Result<()> {
    if r.is_null() {
        bail!("Cannot read properties of null (reading '{col}')");
    }
    Ok(())
}

/// The jobs' `text`: `String(v ?? "").trim()`.
pub fn txt(v: &Value) -> String {
    js::trim(&js::text(v)).to_string()
}

/// `text(v) || null`.
pub fn opt(v: &Value) -> Option<String> {
    Some(txt(v)).filter(|s| !s.is_empty())
}

/// The jobs' `num` for a typed cell: commas dropped; None when empty or not a number.
pub fn num(v: &Value) -> Option<f64> {
    let s = txt(v).replace(',', "");
    let n = js::to_number(&s);
    (!s.is_empty() && n.is_finite()).then_some(n)
}

/// A JavaScript Map with text keys: a key set again keeps its first place.
pub struct Ordered<V> {
    at: HashMap<String, usize>,
    pub items: Vec<(String, V)>,
}

impl<V> Ordered<V> {
    pub fn new() -> Self {
        Ordered { at: HashMap::new(), items: Vec::new() }
    }
    pub fn has(&self, key: &str) -> bool {
        self.at.contains_key(key)
    }
    pub fn set(&mut self, key: String, v: V) {
        match self.at.get(&key) {
            Some(i) => self.items[*i].1 = v,
            None => {
                self.at.insert(key.clone(), self.items.len());
                self.items.push((key, v));
            }
        }
    }
    /// The value of `key`, put there by `make` when it is new.
    pub fn slot(&mut self, key: &str, make: impl FnOnce() -> V) -> &mut V {
        let i = match self.at.get(key) {
            Some(i) => *i,
            None => {
                self.at.insert(key.to_string(), self.items.len());
                self.items.push((key.to_string(), make()));
                self.items.len() - 1
            }
        };
        &mut self.items[i].1
    }
    pub fn values(self) -> Vec<V> {
        self.items.into_iter().map(|(_, v)| v).collect()
    }
}

/// A result to print: JSON whose keys keep the order the old script wrote them in (serde_json sorts them).
pub enum J {
    V(Value),
    O(Vec<(&'static str, J)>),
    A(Vec<J>),
}

/// The counts of one step, in the old code's key order.
pub type Out = Vec<(&'static str, J)>;

pub fn v(x: impl Into<Value>) -> J {
    J::V(x.into())
}

impl J {
    /// `JSON.stringify(x, null, 2)`.
    pub fn pretty(&self, depth: usize) -> String {
        let (pad, end) = ("  ".repeat(depth + 1), "  ".repeat(depth));
        match self {
            J::V(Value::Number(n)) => js::num_str(n.as_f64().unwrap_or(f64::NAN)),
            J::V(x) => x.to_string(),
            J::O(m) if m.is_empty() => "{}".into(),
            J::A(a) if a.is_empty() => "[]".into(),
            J::O(m) => format!("{{\n{}\n{end}}}", m.iter().map(|(k, x)| format!("{pad}{}: {}", json!(k), x.pretty(depth + 1))).collect::<Vec<_>>().join(",\n")),
            J::A(a) => format!("[\n{}\n{end}]", a.iter().map(|x| format!("{pad}{}", x.pretty(depth + 1))).collect::<Vec<_>>().join(",\n")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_follow_v8() {
        assert_eq!(iso(day_ms("2026-02-30")), json!("2026-03-02T00:00:00.000Z"));
        assert_eq!(iso(day_ms("0000-01-01")), json!("0000-01-01T00:00:00.000Z"));
        for bad in ["2026-13-01", "2026-00-10", "2026-01-00", "2026-01-32", "2026-1-5", "12/01/2026", "2026-12-1 "] {
            assert_eq!(iso(day_ms(bad)), json!("Invalid Date"), "{bad}");
        }
        assert_eq!(iso(date_utc(26, 0, 1)), json!("1926-01-01T00:00:00.000Z"));
        assert_eq!(iso(date_utc(2026, 14, 0)), json!("2027-02-28T00:00:00.000Z"));
        assert_eq!(iso(date_utc(123, 0, 1)), json!("0123-01-01T00:00:00.000Z"));
        assert_eq!(iso(serial_day(&json!(46373.9)).unwrap()), json!("2026-12-17T00:00:00.000Z"));
        assert!(serial_day(&json!(12)).is_none() && serial_day(&json!("46373")).is_none());
    }

    #[test]
    fn regexes_follow_javascript() {
        assert!(re(r"lot\s*no", true).is_match("LOT\u{a0}No"));
        assert!(!re("strip", true).is_match("\u{17f}trip")); // long s is not s to JavaScript's /i
        assert!(!re(r"^\d$", false).is_match("\u{663}")); // an Arabic digit is not \d
    }

    #[test]
    fn a_result_prints_as_json_stringify_does() {
        let j = J::O(vec![("ok", v(true)), ("rows", J::O(vec![("b", v(2.0)), ("a", v(0.1 + 0.2))])), ("none", J::A(vec![])), ("list", J::A(vec![v("x\n\"y\""), v(Value::Null)]))]);
        assert_eq!(j.pretty(0), "{\n  \"ok\": true,\n  \"rows\": {\n    \"b\": 2,\n    \"a\": 0.30000000000000004\n  },\n  \"none\": [],\n  \"list\": [\n    \"x\\n\\\"y\\\"\",\n    null\n  ]\n}");
    }

    #[test]
    fn a_map_keeps_the_first_place_of_a_key() {
        let mut m = Ordered::new();
        m.set("b".into(), 1);
        m.set("a".into(), 2);
        m.set("b".into(), 3);
        *m.slot("c", || 0) += 5;
        assert_eq!(m.items, vec![("b".to_string(), 3), ("a".to_string(), 2), ("c".to_string(), 5)]);
    }
}
