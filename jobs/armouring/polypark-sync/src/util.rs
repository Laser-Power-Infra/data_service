//! Small JavaScript-shaped helpers every part of this job uses, and JSON that keeps its key order.

use std::{cmp::Ordering, sync::LazyLock};

use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};

use job_base::{js, json, Value};
use regex::Regex;
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use sha2::{Digest, Sha256};

/// `String(v ?? "").trim()`.
pub fn text(v: &Value) -> String {
    js::trim(&to_string(v)).to_string()
}

/// `String(v ?? "")`, also for a cell holding an array ("a,b": its items joined by commas, null as nothing) or an object.
fn to_string(v: &Value) -> String {
    match v {
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { to_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        _ => js::text(v),
    }
}

/// The old code's `num`: `Number(v)` when it is a finite number, else 0.
pub fn num(v: &Value) -> f64 {
    let n = js::number(v);
    if n.is_finite() {
        n
    } else {
        0.0
    }
}

/// `text(v) || null`.
pub fn opt(v: &Value) -> Option<String> {
    Some(text(v)).filter(|s| !s.is_empty())
}

/// What `if (v)` sees.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `Math.round(n * 1000) / 1000`.
pub fn r3(n: f64) -> f64 {
    js::round(n * 1000.0) / 1000.0
}

/// `Math.min`: NaN when either is NaN (Rust's `min` would drop the NaN).
pub fn mn(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.max`, as `mn`.
pub fn mx(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// `a < b` on strings as JavaScript orders them: by UTF-16 unit.
pub fn cmp16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// A number as JSON.stringify writes it into a stored value: whole numbers without ".0", NaN and Infinity as null.
pub fn jn(f: f64) -> Value {
    if !f.is_finite() {
        Value::Null
    } else if f.fract() == 0.0 && f.abs() < 9.0e15 {
        json!(f as i64)
    } else {
        json!(f)
    }
}

/// `new Map(pairs).values()`: one item per key, at the place the key first came, holding the value that came last.
pub fn keyed<T>(pairs: impl IntoIterator<Item = (String, T)>) -> Vec<T> {
    let mut at = std::collections::HashMap::new();
    let mut out: Vec<T> = Vec::new();
    for (k, v) in pairs {
        match at.get(&k) {
            Some(&i) => out[i] = v,
            None => {
                at.insert(k, out.len());
                out.push(v);
            }
        }
    }
    out
}

/// `Map.groupBy`: groups in the order their key first came.
pub fn group_by<T, I: IntoIterator<Item = T>>(items: I, key: impl Fn(&T) -> String) -> Vec<(String, Vec<T>)> {
    let mut at: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out: Vec<(String, Vec<T>)> = Vec::new();
    for x in items {
        let k = key(&x);
        match at.get(&k) {
            Some(&i) => out[i].1.push(x),
            None => {
                at.insert(k.clone(), out.len());
                out.push((k, vec![x]));
            }
        }
    }
    out
}

/// `[...new Set(list)]`.
pub fn unique(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in list {
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// JavaScript's `\s`: Unicode white space, with the byte-order mark and without U+0085.
const SPACE: &str = r"(?u:[[\s--\x{85}]\x{feff}])";

/// JavaScript's `.` takes any character but a line end; a bare dot in a byte regex would also take half a character.
const DOT: &str = r"(?u:[^\n\r\x{2028}\x{2029}])";

/// The pattern in Rust's words: `\s`, `.` and a negated class as JavaScript means them (any character, not any byte).
fn translate(js: &str) -> String {
    let (mut out, mut chars) = (String::new(), js.chars());
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('s') => out.push_str(SPACE),
                Some(n) => {
                    out.push('\\');
                    out.push(n);
                }
                None => out.push('\\'),
            },
            '[' => {
                let mut class = String::from('[');
                while let Some(k) = chars.next() {
                    class.push(k);
                    match k {
                        '\\' => class.extend(chars.next()),
                        ']' if class.len() > 1 => break,
                        _ => {}
                    }
                }
                if class.starts_with("[^") {
                    out.push_str(&format!("(?u:{class})"));
                } else {
                    out.push_str(&class);
                }
            }
            '.' => out.push_str(DOT),
            _ => out.push(c),
        }
    }
    out
}

/// A JavaScript regex without flags: its `\d`, `\w` and `\b` know ASCII only, its `\s` is Unicode.
pub fn re(js: &str) -> Regex {
    Regex::new(&format!("(?-u){}", translate(js))).unwrap_or_else(|e| panic!("regex {js}: {e}"))
}

/// A JavaScript regex with the `i` flag (ASCII letters only fold, as there).
pub fn rei(js: &str) -> Regex {
    Regex::new(&format!("(?i-u){}", translate(js))).unwrap_or_else(|e| panic!("regex {js}: {e}"))
}

/// `new Date(`${day}T00:00:00Z`).toISOString()` as V8 reads it: month 1-12, day 1-31, and a day past the month's end
/// runs into the next month. None = Invalid Date.
pub fn day_iso(day: &str) -> Option<String> {
    let b = day.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d): (i32, u32, i64) = (day[..4].parse().ok()?, day[5..7].parse().ok()?, day[8..].parse().ok()?);
    if !(1..=31).contains(&d) {
        return None;
    }
    let date = chrono::NaiveDate::from_ymd_opt(y, m, 1)?.checked_add_signed(chrono::Duration::days(d - 1))?;
    Some(format!("{date}T00:00:00.000Z"))
}

/// lib/cards/calendar.ts addDays.
pub fn add_days(day: &str, n: i64) -> String {
    day_iso(day).and_then(|iso| chrono::NaiveDate::parse_from_str(&iso[..10], "%Y-%m-%d").ok()).and_then(|d| d.checked_add_signed(chrono::Duration::days(n))).map(|d| d.to_string()).unwrap_or_default()
}

/// `new Date(text)` for the spellings a load time may come in (ISO with or without a zone, a space for the T, a short
/// zone, 24:00, RFC 2822, "Nov 30, 2026 10:52", "11/30/2026 10:52"; a text without a zone is UTC, the container's zone).
/// None is JavaScript's Invalid Date. // shortcut: V8's other legacy spellings are not read, add them if a feed uses one.
pub fn parse_time(s: &str) -> Option<DateTime<Utc>> {
    static SHORT_ZONE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"([+-](?-u:\d){2}):?((?-u:\d){2})?$").unwrap());
    static MIDNIGHT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d{4}-\d{2}-\d{2})[T ]24:00(?::00(?:\.0+)?)?(.*)$").unwrap());
    let mut t = s.trim().to_string();
    if let Ok(d) = DateTime::parse_from_rfc2822(&t) {
        return Some(d.with_timezone(&Utc));
    }
    if let Some(m) = MIDNIGHT.captures(&t) {
        // 24:00 is the next day's midnight; the day itself must be a real one
        let next = NaiveDate::parse_from_str(&m[1], "%Y-%m-%d").ok()?.checked_add_signed(chrono::Duration::days(1))?;
        return parse_time(&format!("{next}T00:00:00{}", &m[2]));
    }
    for zone in [" UTC", " GMT", " UT"] {
        if let Some(rest) = t.strip_suffix(zone) {
            t = format!("{rest}Z");
        }
    }
    // V8 reads "2026-11-30 10:52:41.89+00" (a space) with its older parser, which takes a short zone (+00); with a T
    // only +hh:mm and +hhmm pass. A zone set apart by a space ("... +05:30") is read as well.
    let spaced = t.as_bytes().get(4) == Some(&b'-') && t.as_bytes().get(10) == Some(&b' ');
    if spaced {
        t.replace_range(10..11, "T");
        if let Some(i) = t.rfind(" +").or_else(|| t.rfind(" -")) {
            t.remove(i);
        }
    }
    if t.len() > 10 && !t.ends_with(['Z', 'z']) {
        if let Some(m) = SHORT_ZONE.captures(&t) {
            if !spaced && m.get(2).is_none() {
                return None;
            }
            t = format!("{}{}:{}", &t[..m.get(0)?.start()], &m[1], m.get(2).map_or("00", |x| x.as_str()));
        }
    }
    if let Ok(d) = DateTime::parse_from_rfc3339(&t).or_else(|_| DateTime::parse_from_str(&t, "%Y-%m-%dT%H:%M%:z")) {
        return Some(d.with_timezone(&Utc));
    }
    // no zone: JavaScript reads it in the machine's zone, which is UTC where the jobs run; a Z without seconds is UTC too
    let bare = t.strip_suffix(['Z', 'z']).unwrap_or(&t);
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M", "%b %d, %Y %H:%M:%S", "%b %d, %Y %H:%M"] {
        if let Ok(d) = NaiveDateTime::parse_from_str(bare, format) {
            return Some(d.and_utc());
        }
    }
    let day = match t.len() {
        10 => t.clone(),
        7 => format!("{t}-01"),
        4 => format!("{t}-01-01"),
        _ => return None,
    };
    DateTime::parse_from_rfc3339(&day_iso(&day)?).ok().map(|d| d.with_timezone(&Utc))
}

pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// JSON with its keys in the order they were written, as a JavaScript object keeps them: for the fingerprints, which
/// hash `JSON.stringify(...)`, and for lists made with `Object.entries`. (serde_json's own Value sorts its keys.)
// shortcut: keys that are whole numbers are not moved to the front as JavaScript does; none of this job's data has any.
#[derive(Clone, Debug, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    pub fn parse(text: &str) -> J {
        serde_json::from_str(text).expect("a JSON rule file")
    }

    pub fn obj<const N: usize>(pairs: [(&str, J); N]) -> J {
        J::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    /// `o[key]`; Null when there is none.
    pub fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(m) => m.iter().find(|(k, _)| k == key).map(|(_, v)| v).unwrap_or(&J::Null),
            _ => &J::Null,
        }
    }

    /// `Object.entries(o)`.
    pub fn entries(&self) -> &[(String, J)] {
        match self {
            J::Obj(m) => m,
            _ => &[],
        }
    }

    pub fn items(&self) -> &[J] {
        match self {
            J::Arr(a) => a,
            _ => &[],
        }
    }

    /// `String(v)` of a rule file's plain value.
    pub fn to_text(&self) -> String {
        js::text(&self.value())
    }

    /// `JSON.stringify(v)`.
    pub fn stringify(&self) -> String {
        match self {
            J::Null => "null".into(),
            J::Bool(b) => b.to_string(),
            J::Num(f) if f.is_finite() => js::num_str(*f),
            J::Num(_) => "null".into(),
            J::Str(s) => serde_json::to_string(s).unwrap_or_default(),
            J::Arr(a) => format!("[{}]", a.iter().map(J::stringify).collect::<Vec<_>>().join(",")),
            J::Obj(m) => format!("{{{}}}", m.iter().map(|(k, v)| format!("{}:{}", serde_json::to_string(k).unwrap_or_default(), v.stringify())).collect::<Vec<_>>().join(",")),
        }
    }

    /// The same value for the database and the report (`JSON.parse(JSON.stringify(v))`).
    pub fn value(&self) -> Value {
        match self {
            J::Null => Value::Null,
            J::Bool(b) => json!(b),
            J::Num(f) => jn(*f),
            J::Str(s) => json!(s),
            J::Arr(a) => Value::Array(a.iter().map(J::value).collect()),
            J::Obj(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), v.value())).collect()),
        }
    }
}

impl From<&str> for J {
    fn from(s: &str) -> J {
        J::Str(s.to_string())
    }
}
impl From<String> for J {
    fn from(s: String) -> J {
        J::Str(s)
    }
}
impl From<&String> for J {
    fn from(s: &String) -> J {
        J::Str(s.clone())
    }
}
impl From<f64> for J {
    fn from(f: f64) -> J {
        J::Num(f)
    }
}
impl From<bool> for J {
    fn from(b: bool) -> J {
        J::Bool(b)
    }
}
impl<T: Into<J>> From<Option<T>> for J {
    fn from(o: Option<T>) -> J {
        o.map(Into::into).unwrap_or(J::Null)
    }
}
impl<T: Into<J>> From<Vec<T>> for J {
    fn from(v: Vec<T>) -> J {
        J::Arr(v.into_iter().map(Into::into).collect())
    }
}

impl<'de> Deserialize<'de> for J {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<J, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = J;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<J, E> {
                Ok(J::Null)
            }
            fn visit_bool<E>(self, b: bool) -> Result<J, E> {
                Ok(J::Bool(b))
            }
            fn visit_i64<E>(self, n: i64) -> Result<J, E> {
                Ok(J::Num(n as f64))
            }
            fn visit_u64<E>(self, n: u64) -> Result<J, E> {
                Ok(J::Num(n as f64))
            }
            fn visit_f64<E>(self, n: f64) -> Result<J, E> {
                Ok(J::Num(n))
            }
            fn visit_str<E>(self, s: &str) -> Result<J, E> {
                Ok(J::Str(s.to_string()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out = Vec::new();
                while let Some(x) = a.next_element()? {
                    out.push(x);
                }
                Ok(J::Arr(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut out: Vec<(String, J)> = Vec::new();
                while let Some((k, v)) = a.next_entry::<String, J>()? {
                    // a key written twice keeps its first place and its last value, as JSON.parse does
                    match out.iter_mut().find(|(have, _)| *have == k) {
                        Some(slot) => slot.1 = v,
                        None => out.push((k, v)),
                    }
                }
                Ok(J::Obj(out))
            }
        }
        d.deserialize_any(V)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_keeps_its_order_and_is_written_as_javascript_writes_it() {
        let j = J::parse(r#"{ "b": [1, 2.50, -0.0, 1e21], "a": { "z": "x\"y\n·", "y": null, "k": true } }"#);
        assert_eq!(j.stringify(), r#"{"b":[1,2.5,0,1e+21],"a":{"z":"x\"y\n·","y":null,"k":true}}"#);
        assert_eq!(j.get("a").entries()[0].0, "z");
        assert_eq!(J::Num(f64::NAN).stringify(), "null");
        assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    // Expected values are what Node's new Date(text).toISOString() gave (Node 24, container zone UTC); None = Invalid Date.
    #[test]
    fn load_times_are_read_as_v8_reads_them() {
        let t = |s: &str| parse_time(s).map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string());
        let ok = [
            ("2026-11-30T10:52:41.89+00:00", "2026-11-30T10:52:41.890Z"),
            ("2026-11-30 10:52:41.89+00", "2026-11-30T10:52:41.890Z"),
            ("2026-11-30", "2026-11-30T00:00:00.000Z"),
            ("2026-11-31", "2026-12-01T00:00:00.000Z"),
            ("2026-11", "2026-11-01T00:00:00.000Z"),
            ("2026", "2026-01-01T00:00:00.000Z"),
            ("2026-11-30T10:52:41+0530", "2026-11-30T05:22:41.000Z"),
            ("2026-11-30 10:52:41+0530", "2026-11-30T05:22:41.000Z"),
            ("2026-11-30 10:52:41 +05:30", "2026-11-30T05:22:41.000Z"),
            ("Mon, 30 Nov 2026 10:52:41 GMT", "2026-11-30T10:52:41.000Z"),
            ("11/30/2026 10:52", "2026-11-30T10:52:00.000Z"),
            ("Nov 30, 2026 10:52:41", "2026-11-30T10:52:41.000Z"),
            ("2026-11-30T24:00:00Z", "2026-12-01T00:00:00.000Z"),
            ("2026-11-30 24:00:00", "2026-12-01T00:00:00.000Z"),
            ("2026-11-30T10:52", "2026-11-30T10:52:00.000Z"),
            ("2026-11-30T10:52Z", "2026-11-30T10:52:00.000Z"),
            ("2026-11-30 10:52", "2026-11-30T10:52:00.000Z"),
            ("2026-11-30T10:52:41", "2026-11-30T10:52:41.000Z"),
            ("2026-11-30 10:52:41 UTC", "2026-11-30T10:52:41.000Z"),
            ("2026-11-30T10:52:41.89-04:00", "2026-11-30T14:52:41.890Z"),
            ("2026-11-30T10:52:41.123456789Z", "2026-11-30T10:52:41.123Z"),
        ];
        for (text, want) in ok {
            assert_eq!(t(text).as_deref(), Some(want), "{text}");
        }
        for bad in ["1700000000000", "2026-11-30T10:52:41+05", "2026-11-30T25:00:00Z", "", "not a date"] {
            assert_eq!(t(bad), None, "{bad}");
        }
    }

    // Node: String(["a","b"]), String([1,[2,null],3]), String({}), String([]).
    #[test]
    fn array_and_object_cells_are_text_as_javascript_makes_it() {
        assert_eq!(text(&json!(["a", "b"])), "a,b");
        assert_eq!(text(&json!([1, [2, null], 3.5])), "1,2,,3.5");
        assert_eq!(text(&json!({ "x": 1 })), "[object Object]");
        assert_eq!(text(&json!([])), "");
        assert_eq!(text(&json!(["  a ", " "])), "a ,");
    }

    #[test]
    fn days_and_spaces_follow_v8() {
        assert_eq!(day_iso("2026-02-30").unwrap(), "2026-03-02T00:00:00.000Z"); // V8 runs past the month's end
        assert_eq!(day_iso("2026-13-01"), None);
        assert_eq!(day_iso("2026-12-00"), None);
        assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
        assert!(rei(r"(\d+)\s*CORE").is_match("3\u{a0}core"));
        assert!(!rei(r"(\d+)\s*CORE").is_match("3\u{85}core"));
        assert!(!rei(r"k").is_match("\u{212a}")); // the Kelvin sign is no k without the u flag
        assert_eq!(keyed([("a".to_string(), 1), ("b".to_string(), 2), ("a".to_string(), 3)]), vec![3, 2]);
        assert!(mn(1.0, f64::NAN).is_nan());
    }
}
