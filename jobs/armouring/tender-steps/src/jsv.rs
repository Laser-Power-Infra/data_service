//! A JSON value as JavaScript holds it. The old steps send whole tables as `JSON.stringify(rows)` in one SQL
//! parameter, and that text is compared in the dry-run report, so the keys must come out in JavaScript's order
//! (whole-number keys first, then the others as first written) and numbers in JavaScript's spelling.
//! serde_json's own Value sorts its keys, which loses that order.

use std::fmt::Write;

use job_base::js;
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};

#[derive(Clone, Debug, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Obj),
}

/// An object's keys and values, in the order JavaScript lists them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Obj(pub Vec<(String, J)>);

/// A key JavaScript treats as an array index ("0", "17"): those come first, by number.
fn index_key(k: &str) -> Option<u32> {
    let n: u32 = k.parse().ok()?;
    (n != u32::MAX && n.to_string() == k).then_some(n)
}

impl Obj {
    /// `o[k] = v`: a key already there keeps its place.
    pub fn set(&mut self, k: impl Into<String>, v: impl Into<J>) {
        let (k, v) = (k.into(), v.into());
        if let Some(slot) = self.0.iter_mut().find(|(x, _)| *x == k) {
            slot.1 = v;
            return;
        }
        match index_key(&k) {
            Some(n) => {
                let at = self.0.iter().position(|(x, _)| index_key(x).is_none_or(|m| m > n)).unwrap_or(self.0.len());
                self.0.insert(at, (k, v));
            }
            None => self.0.push((k, v)),
        }
    }

    pub fn get(&self, k: &str) -> Option<&J> {
        self.0.iter().find(|(x, _)| x == k).map(|(_, v)| v)
    }

    /// `${o[k]}` in a template string: "undefined" when absent, "null" when null.
    pub fn tpl(&self, k: &str) -> String {
        self.get(k).map(J::js_string).unwrap_or_else(|| "undefined".into())
    }

    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(k, _)| k.as_str())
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
impl From<bool> for J {
    fn from(b: bool) -> J {
        J::Bool(b)
    }
}
impl From<f64> for J {
    fn from(n: f64) -> J {
        J::Num(n)
    }
}
impl From<i64> for J {
    fn from(n: i64) -> J {
        J::Num(n as f64)
    }
}
impl From<usize> for J {
    fn from(n: usize) -> J {
        J::Num(n as f64)
    }
}
impl From<Obj> for J {
    fn from(o: Obj) -> J {
        J::Obj(o)
    }
}
impl<T: Into<J>> From<Option<T>> for J {
    fn from(v: Option<T>) -> J {
        v.map(Into::into).unwrap_or(J::Null)
    }
}
impl<T: Into<J>> From<Vec<T>> for J {
    fn from(v: Vec<T>) -> J {
        J::Arr(v.into_iter().map(Into::into).collect())
    }
}

/// `obj! { "a" => 1.0, "b" => "x" }`: an object with its keys in this order.
#[macro_export]
macro_rules! obj {
    ($($k:expr => $v:expr),* $(,)?) => {{
        #[allow(unused_mut)]
        // exact room for the pairs: Vec growth would leave up to twice that allocated in every row
        let mut o = $crate::jsv::Obj(::std::vec::Vec::with_capacity(<[&str]>::len(&[$(stringify!($k)),*])));
        $(o.set($k, $v);)*
        o
    }};
}

impl J {
    /// `JSON.parse(text)`.
    pub fn parse(text: &str) -> anyhow::Result<J> {
        Ok(serde_json::from_str(text)?)
    }

    pub fn as_obj(&self) -> Option<&Obj> {
        match self {
            J::Obj(o) => Some(o),
            _ => None,
        }
    }

    #[cfg(test)]
    pub fn into_arr(self) -> Vec<J> {
        match self {
            J::Arr(a) => a,
            _ => Vec::new(),
        }
    }

    /// `String(v)`.
    pub fn js_string(&self) -> String {
        match self {
            J::Null => "null".into(),
            J::Bool(b) => b.to_string(),
            J::Num(n) => js::num_str(*n),
            J::Str(s) => s.clone(),
            J::Arr(a) => a.iter().map(|x| if matches!(x, J::Null) { String::new() } else { x.js_string() }).collect::<Vec<_>>().join(","),
            J::Obj(_) => "[object Object]".into(),
        }
    }

    /// `JSON.stringify(v)`.
    pub fn stringify(&self) -> String {
        let mut out = String::new();
        self.write(&mut out, None, 0);
        out
    }

    /// `JSON.stringify(v, (k, x) => (k === "rows" ? undefined : x), 2)`: how scripts/tender-sync.ts prints its result.
    pub fn pretty_without_rows(&self) -> String {
        let mut out = String::new();
        self.write(&mut out, Some(2), 0);
        out
    }

    fn write(&self, out: &mut String, indent: Option<usize>, depth: usize) {
        let pretty = indent.is_some();
        let line = |out: &mut String, depth: usize| {
            if let Some(n) = indent {
                out.push('\n');
                out.push_str(&" ".repeat(n * depth));
            }
        };
        match self {
            J::Null => out.push_str("null"),
            J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            J::Num(n) if n.is_finite() => out.push_str(&js::num_str(*n)),
            J::Num(_) => out.push_str("null"), // NaN and Infinity have no JSON spelling
            J::Str(s) => write_str(out, s),
            J::Arr(a) if a.is_empty() => out.push_str("[]"),
            J::Arr(a) => {
                out.push('[');
                for (i, x) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    line(out, depth + 1);
                    x.write(out, indent, depth + 1);
                }
                line(out, depth);
                out.push(']');
            }
            J::Obj(o) => {
                let kept: Vec<&(String, J)> = o.0.iter().filter(|(k, _)| !(pretty && k == "rows")).collect();
                if kept.is_empty() {
                    return out.push_str("{}");
                }
                out.push('{');
                for (i, (k, x)) in kept.into_iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    line(out, depth + 1);
                    write_str(out, k);
                    out.push_str(if pretty { ": " } else { ":" });
                    x.write(out, indent, depth + 1);
                }
                line(out, depth);
                out.push('}');
            }
        }
    }
}

/// A string as JSON.stringify writes it: only the quote, the backslash and control characters are escaped.
fn write_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// `JSON.stringify(rows)` for rows already written one by one.
pub fn array_of(rows: &[String]) -> String {
    format!("[{}]", rows.join(","))
}

impl<'de> Deserialize<'de> for J {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<J, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = J;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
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
            fn visit_string<E>(self, s: String) -> Result<J, E> {
                Ok(J::Str(s))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<J, A::Error> {
                let mut out = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(4096));
                while let Some(x) = seq.next_element()? {
                    out.push(x);
                }
                Ok(J::Arr(out))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<J, A::Error> {
                let mut o = Obj::default();
                while let Some((k, v)) = map.next_entry::<String, J>()? {
                    o.set(k, v);
                }
                Ok(J::Obj(o))
            }
        }
        d.deserialize_any(V)
    }
}

/// A `Map` as the old code uses one to drop repeats: a key set again takes the new value and keeps its place.
pub struct Keyed<T> {
    pub rows: Vec<T>,
    at: std::collections::HashMap<String, usize>,
}

impl<T> Keyed<T> {
    pub fn new() -> Self {
        Keyed { rows: Vec::new(), at: std::collections::HashMap::new() }
    }

    pub fn set(&mut self, key: String, v: T) {
        match self.at.get(&key) {
            Some(&i) => self.rows[i] = v,
            None => {
                self.at.insert(key, self.rows.len());
                self.rows.push(v);
            }
        }
    }
}

/// `s.slice(0, n)`: JavaScript counts UTF-16 units, so a character outside the basic plane counts as two.
pub fn slice16(s: &str, n: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in s.chars() {
        units += c.len_utf16();
        if units > n {
            break;
        }
        out.push(c);
    }
    out
}

/// `Db` ends every error with the SQL it ran; no client of the old code did.
const SQL_NOTE: &str = "\n  in: ";

/// A failed call on a database the old code reached with postgres.js or psql: the server's message and nothing more.
pub fn plain(e: anyhow::Error) -> anyhow::Error {
    match e.to_string().split_once(SQL_NOTE) {
        Some((message, _)) => anyhow::anyhow!("{message}"),
        None => e,
    }
}

/// The SQLSTATE Prisma reports with a server message. shortcut: `Db` keeps the message only, so the code is read back from the
/// message's wording (the usual data faults); any other message is printed without Prisma's wrapper. Upgrade by keeping the code in `Db`.
fn sqlstate(message: &str) -> Option<&'static str> {
    const BY_WORDS: [(&str, &str); 22] = [
        ("date/time field value out of range", "22008"),
        ("date out of range", "22008"),
        ("timestamp out of range", "22008"),
        ("invalid input syntax for type", "22P02"),
        ("invalid input value for enum", "22P02"),
        ("malformed array literal", "22P02"),
        ("out of range for type", "22003"),
        ("integer out of range", "22003"),
        ("bigint out of range", "22003"),
        ("smallint out of range", "22003"),
        ("numeric field overflow", "22003"),
        ("value too long for type", "22001"),
        ("division by zero", "22012"),
        ("null value in column", "23502"),
        ("duplicate key value violates unique constraint", "23505"),
        ("violates foreign key constraint", "23503"),
        ("violates check constraint", "23514"),
        ("cannot affect row a second time", "21000"),
        ("current transaction is aborted", "25P02"),
        ("canceling statement due to", "57014"),
        ("syntax error at or near", "42601"),
        ("permission denied for", "42501"),
    ];
    if let Some((_, code)) = BY_WORDS.iter().find(|(words, _)| message.contains(words)) {
        return Some(code);
    }
    let missing = message.ends_with(" does not exist");
    if missing && message.starts_with("relation \"") {
        return Some("42P01");
    }
    (missing && message.starts_with("column \"")).then_some("42703")
}

/// An error as the old code printed or stored it. Our own database was reached through Prisma's `$queryRawUnsafe`, which words a failed
/// query in its own way; `Db`'s errors (they carry the SQL) get that wording. Errors from anything else are as they are.
pub fn errmsg(e: &anyhow::Error) -> String {
    let text = format!("{e:#}");
    let Some((message, _)) = text.split_once(SQL_NOTE) else { return text };
    match sqlstate(message) {
        Some(code) => format!("\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `{code}`. Message: `{message}`"),
        None => message.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_and_numbers_come_out_as_javascript_writes_them() {
        // node: JSON.stringify(JSON.parse(text))
        let text = r#"{"b":1,"10":2,"2":3,"a":1.50,"01":4,"-1":5,"4294967295":6,"4294967294":7,"1.5":8,"b":9, "n": 1e21, "s": "q\"\\\n\u0001é😀", "x": [null, true, {}], "big": 123456789012345678901}"#;
        let want = r#"{"2":3,"10":2,"4294967294":7,"b":9,"a":1.5,"01":4,"-1":5,"4294967295":6,"1.5":8,"n":1e+21,"s":"q\"\\\n\u0001é😀","x":[null,true,{}],"big":123456789012345680000}"#;
        assert_eq!(J::parse(text).unwrap().stringify(), want);
    }

    #[test]
    fn the_result_is_printed_as_the_old_script_printed_it() {
        // node: JSON.stringify(v, (k, x) => (k === "rows" ? undefined : x), 2)
        let v = J::Obj(obj! { "success" => true, "rows" => 5i64, "a" => obj! {}, "b" => Vec::<J>::new(), "c" => obj! { "rows" => 1i64 }, "d" => vec![J::Num(1.0), J::Num(f64::NAN)], "e" => obj! { "x" => "y" } });
        let want = "{\n  \"success\": true,\n  \"a\": {},\n  \"b\": [],\n  \"c\": {},\n  \"d\": [\n    1,\n    null\n  ],\n  \"e\": {\n    \"x\": \"y\"\n  }\n}";
        assert_eq!(v.pretty_without_rows(), want);
    }

    #[test]
    fn a_failed_query_is_worded_as_the_old_client_worded_it() {
        let ours = |m: &str| anyhow::anyhow!("{m}\n  in: INSERT INTO rm_rate (rate_date) SELECT rate_date FROM jsonb_populate_recordset(null::rm_rate, $1::jsonb)");
        // old script on Postgres: the text sync_log and the printed line held
        assert_eq!(
            errmsg(&ours("date/time field value out of range: \"2021-02-31\"")),
            "\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `22008`. Message: `date/time field value out of range: \"2021-02-31\"`"
        );
        assert_eq!(
            errmsg(&ours("value \"1000000000000000000000\" is out of range for type integer")),
            "\nInvalid `prisma.$queryRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `22003`. Message: `value \"1000000000000000000000\" is out of range for type integer`"
        );
        assert!(errmsg(&ours("relation \"x\" does not exist")).ends_with("Code: `42P01`. Message: `relation \"x\" does not exist`"));
        // a message with no known code, and an error that is not the database's, lose or keep nothing
        assert_eq!(errmsg(&ours("something new")), "something new");
        assert_eq!(errmsg(&anyhow::anyhow!("fake: tab unavailable")), "fake: tab unavailable");
        // postgres.js and psql showed the server's text alone
        assert_eq!(plain(ours("invalid input syntax for type bigint: \"null\"")).to_string(), "invalid input syntax for type bigint: \"null\"");
        assert_eq!(plain(anyhow::anyhow!("HTTP 500")).to_string(), "HTTP 500");
    }

    #[test]
    fn text_is_cut_by_utf16_units() {
        assert_eq!(slice16("ab😀cd", 3), "ab");
        assert_eq!(slice16("ab😀cd", 4), "ab😀");
        assert_eq!(slice16("abc", 500), "abc");
    }
}
