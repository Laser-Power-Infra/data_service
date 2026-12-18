//! JSON as JavaScript holds it: an object keeps its keys in the order they were written, and prints as
//! JSON.stringify prints. The source snapshot's fingerprint is a hash of that text, so the order and the spelling of
//! every number must be JavaScript's. (serde_json's own Value sorts its keys.)

use std::{borrow::Cow, collections::HashMap};

use job_base::{js, Value};
use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};

#[derive(Clone, Debug, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

static NULL: J = J::Null;

/// A key JavaScript treats as an array index ("0", "17"): such keys come first in an object, in number order.
fn index_key(k: &str) -> Option<u32> {
    let canonical = !k.is_empty() && k.len() <= 10 && k.bytes().all(|b| b.is_ascii_digit()) && (k == "0" || !k.starts_with('0'));
    k.parse::<u32>().ok().filter(|n| canonical && *n < u32::MAX)
}

/// The keys as a JavaScript object would hold them: a key written twice keeps its first place and its last value.
fn js_order(pairs: Vec<(String, J)>) -> Vec<(String, J)> {
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut out: Vec<(String, J)> = Vec::with_capacity(pairs.len());
    for (k, v) in pairs {
        match at.get(&k) {
            Some(&i) => out[i].1 = v,
            None => {
                at.insert(k.clone(), out.len());
                out.push((k, v));
            }
        }
    }
    if out.iter().any(|(k, _)| index_key(k).is_some()) {
        out.sort_by_key(|(k, _)| index_key(k).map_or((1, 0), |n| (0, n))); // stable: the other keys keep their order
    }
    out
}

impl J {
    /// JSON.parse.
    pub fn parse(text: &str) -> serde_json::Result<J> {
        serde_json::from_str(text)
    }

    pub fn str(s: &str) -> J {
        J::Str(s.to_string())
    }

    /// `s || null`: text, or null when there is none or it is empty.
    pub fn opt(s: &Option<String>) -> J {
        s.as_ref().filter(|s| !s.is_empty()).map_or(J::Null, |s| J::Str(s.clone()))
    }

    /// An object literal: `J::obj(vec![("a", J::Num(1.0))])`.
    pub fn obj(pairs: Vec<(&str, J)>) -> J {
        J::Obj(js_order(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
    }

    /// `o[key]`; null when there is no such key (undefined and null are read the same way everywhere here).
    pub fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(m) => m.iter().find(|(k, _)| k == key).map_or(&NULL, |(_, v)| v),
            _ => &NULL,
        }
    }

    /// `o[key]` where it matters whether the key is there (undefined) or holds null.
    pub fn field(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(m) => m.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            J::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            J::Num(n) => Some(*n),
            _ => None,
        }
    }

    pub fn items(&self) -> &[J] {
        match self {
            J::Arr(a) => a,
            _ => &[],
        }
    }

    /// `!!v`.
    pub fn truthy(&self) -> bool {
        match self {
            J::Null => false,
            J::Bool(b) => *b,
            J::Num(n) => *n != 0.0 && !n.is_nan(),
            J::Str(s) => !s.is_empty(),
            _ => true,
        }
    }

    /// `String(v)`, with null as "".
    pub fn string(&self) -> String {
        match self {
            J::Null => String::new(),
            J::Bool(b) => b.to_string(),
            J::Num(n) => js::num_str(*n),
            J::Str(s) => s.clone(),
            J::Arr(a) => a.iter().map(J::string).collect::<Vec<_>>().join(","),
            J::Obj(_) => "[object Object]".into(),
        }
    }

    /// The old code's `text(v)`: `String(v ?? "").trim()`.
    pub fn text(&self) -> String {
        js::trim(&self.string()).to_string()
    }

    /// lib/cards/clone.ts `num(v)`: `Number(v)` when it is a number and the cell is not blank, else 0.
    pub fn num(&self) -> f64 {
        let n = match self {
            J::Null => return 0.0,
            J::Bool(b) => *b as u8 as f64,
            J::Num(n) => *n,
            J::Str(s) => js::to_number(s),
            J::Arr(_) => js::to_number(&self.string()),
            J::Obj(_) => f64::NAN,
        };
        if n.is_finite() && !self.text().is_empty() {
            n
        } else {
            0.0
        }
    }

    /// JSON.stringify.
    pub fn stringify(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut String) {
        match self {
            J::Null => out.push_str("null"),
            J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            J::Num(n) if n.is_finite() => out.push_str(&js::num_str(*n)),
            J::Num(_) => out.push_str("null"),
            // serde_json escapes text exactly as JSON.stringify: \" \\ \b \f \n \r \t and \u00xx below a space
            J::Str(s) => out.push_str(&Value::String(s.clone()).to_string()),
            J::Arr(a) => {
                out.push('[');
                for (i, v) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    v.write(out);
                }
                out.push(']');
            }
            J::Obj(m) => {
                out.push('{');
                for (i, (k, v)) in m.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&Value::String(k.clone()).to_string());
                    out.push(':');
                    v.write(out);
                }
                out.push('}');
            }
        }
    }

    /// The same value for a database write or a report line (key order is not kept there, and does not count).
    pub fn to_value(&self) -> Value {
        match self {
            J::Null => Value::Null,
            J::Bool(b) => Value::Bool(*b),
            J::Num(n) => serde_json::Number::from_f64(*n).map_or(Value::Null, Value::Number),
            J::Str(s) => Value::String(s.clone()),
            J::Arr(a) => Value::Array(a.iter().map(J::to_value).collect()),
            J::Obj(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), v.to_value())).collect()),
        }
    }
}

impl<'de> Deserialize<'de> for J {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<J, D::Error> {
        struct Reader;
        impl<'de> Visitor<'de> for Reader {
            type Value = J;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON")
            }
            fn visit_bool<E>(self, b: bool) -> Result<J, E> {
                Ok(J::Bool(b))
            }
            // JavaScript has one number type: every number is a double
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
            fn visit_unit<E>(self) -> Result<J, E> {
                Ok(J::Null)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut items = Vec::new();
                while let Some(x) = a.next_element()? {
                    items.push(x);
                }
                Ok(J::Arr(items))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<J, A::Error> {
                let mut pairs = Vec::new();
                while let Some(pair) = a.next_entry::<String, J>()? {
                    pairs.push(pair);
                }
                Ok(J::Obj(js_order(pairs)))
            }
        }
        d.deserialize_any(Reader)
    }
}

/// What JavaScript's `\s` matches, as a regex class (Rust's `\s` differs on U+0085 and U+FEFF).
pub const JS_S: &str = r"[\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

/// `s.slice(0, n)`: JavaScript counts UTF-16 units, so a character outside the basic plane counts as two. A cut through
/// the middle of one leaves JavaScript a lone surrogate; what reaches the database or the console from it is U+FFFD.
pub fn slice16(s: &str, n: usize) -> Cow<'_, str> {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return if units == n + 1 && c.len_utf16() == 2 { Cow::Owned(format!("{}\u{FFFD}", &s[..at])) } else { Cow::Borrowed(&s[..at]) };
        }
    }
    Cow::Borrowed(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values are what Node printed for the same input (the old image, node 24).
    #[test]
    fn json_text_is_javascripts() {
        let text = r#"{"b":1,"2":1,"a":1,"1":2,"01":3,"-1":4,"4294967294":5,"4294967295":6,"1.5":7,"a":9}"#;
        assert_eq!(J::parse(text).unwrap().stringify(), r#"{"1":2,"2":1,"4294967294":5,"b":1,"a":9,"01":3,"-1":4,"4294967295":6,"1.5":7}"#);
        let numbers = "[1e21,1e-7,123456789012345680000,0.30000000000000004,-0,1.0,5e-324,1.7976931348623157e308,100,1e20,123456.789e3,0.000001,1.5e-6,123456789012345678901234567890]";
        assert_eq!(
            J::parse(numbers).unwrap().stringify(),
            "[1e+21,1e-7,123456789012345680000,0.30000000000000004,0,1,5e-324,1.7976931348623157e+308,100,100000000000000000000,123456789,0.000001,0.0000015,1.2345678901234568e+29]"
        );
        let text = r#"["a\"b\\c\n\u0001\u007f é \u2028 \ud83d\ude00/"]"#;
        assert_eq!(J::parse(text).unwrap().stringify(), "[\"a\\\"b\\\\c\\n\\u0001\u{7f} é \u{2028} 😀/\"]");
    }

    #[test]
    fn text_and_numbers_are_javascripts() {
        let v = J::parse(r#"[1,[2,3],null,"x"]"#).unwrap();
        assert_eq!(v.text(), "1,2,3,,x");
        assert_eq!(J::parse("{}").unwrap().text(), "[object Object]");
        let num = |t: &str| J::parse(t).unwrap().num();
        assert_eq!([num(r#"" 12 ""#), num(r#""1e3""#), num(r#""1,2""#), num("true"), num("null"), num(r#""""#), num("[5]"), num("{}"), num("-3")], [12.0, 1000.0, 0.0, 1.0, 0.0, 0.0, 5.0, 0.0, -3.0]);
        assert_eq!(slice16("ab😀cd", 3), "ab�"); // JavaScript keeps half of the pair, which Postgres and a terminal get as U+FFFD
        assert_eq!(slice16("ab😀cd", 2), "ab");
        assert_eq!(slice16("ab😀cd", 4), "ab😀");
        assert_eq!(slice16("abé", 5), "abé");
    }
}
