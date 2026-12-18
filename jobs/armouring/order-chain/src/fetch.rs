//! The SFG Data API reader of lib/dhulagori/source.ts `readTable`, with the error texts Node gives. They end up in the
//! report and in sales_sync_runs.error, so the shared reader's own (Rust's) wording would be a difference.
//! Where the page is not JSON, the text is what V8's JSON.parse says (json-parser.cc).

use std::borrow::Cow;

use anyhow::{anyhow, bail, Result};
use armouring_common::sfg;
use job_base::Value;
use serde::de::{DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};

const PAGE: usize = 50_000;

/// Every row of one table, page by page, each row cut down to the columns in `cols` (the rest is skipped while the page is
/// read and never allocated). A failure to fetch reads as in Node: "fetch failed" when the connection or a
/// redirect fails, "Failed to parse URL from ..." for a URL that is not one, the JSON.parse text for a bad body, and
/// "<table>: HTTP <n>" when the API says no.
pub async fn read_table(table: &str, cols: &[&str]) -> Result<Vec<Value>> {
    let (http, base, key) = (job_base::http(), sfg::base()?, std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty()));
    let mut out = Vec::new();
    for offset in (0..).step_by(PAGE) {
        let url = format!("{base}{table}?limit={PAGE}&offset={offset}");
        let mut req = http.get(&url);
        if let Some(k) = &key {
            req = req.header("x-api-key", k);
        }
        let res = req.send().await.map_err(|e| anyhow!(net_error(&e, &url)))?;
        if !res.status().is_success() {
            bail!("{table}: HTTP {}", res.status().as_u16());
        }
        let body = res.bytes().await.map_err(|e| anyhow!(net_error(&e, &url)))?;
        let page = page_of(table, &String::from_utf8_lossy(&body), cols)?;
        drop(body);
        let last = page.len() < PAGE;
        out.extend(page);
        if last {
            break;
        }
    }
    Ok(out)
}

/// The rows of one page body. A body serde does not take as a list of rows is parsed the old way, so that its error text
/// (or "not a list of rows") is the one Node gives.
fn page_of(table: &str, text: &str, cols: &[&str]) -> Result<Vec<Value>> {
    let text = text.trim_start_matches('\u{feff}');
    let mut de = serde_json::Deserializer::from_str(text);
    if let Ok(page) = Page(cols).deserialize(&mut de).and_then(|page| de.end().map(|()| page)) {
        return Ok(page);
    }
    let Value::Array(page) = parse(text).map_err(|m| anyhow!(m))? else { bail!("{table}: not a list of rows") };
    Ok(page)
}

/// A page: a JSON array of rows.
struct Page<'a>(&'a [&'a str]);

impl<'de> DeserializeSeed<'de> for Page<'_> {
    type Value = Vec<Value>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Vec<Value>, D::Error> {
        struct V<'a>(&'a [&'a str]);
        impl<'de> Visitor<'de> for V<'_> {
            type Value = Vec<Value>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a list of rows")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<Value>, A::Error> {
                let mut rows = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(100_000));
                while let Some(row) = seq.next_element_seed(Row(self.0))? {
                    rows.push(row);
                }
                Ok(rows)
            }
        }
        d.deserialize_seq(V(self.0))
    }
}

/// One row: an object keeps only the wanted columns (a null one stays null, an absent one stays absent); any other value is
/// kept whole, because the job's own checks tell a null row from a row without the column.
struct Row<'a>(&'a [&'a str]);

impl<'de> DeserializeSeed<'de> for Row<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        struct V<'a>(&'a [&'a str]);
        impl<'de> Visitor<'de> for V<'_> {
            type Value = Value;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a row")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Value, A::Error> {
                let mut row = serde_json::Map::new();
                while let Some(k) = m.next_key::<Cow<str>>()? {
                    if self.0.contains(&k.as_ref()) {
                        row.insert(k.into_owned(), m.next_value::<Value>()?);
                    } else {
                        m.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(Value::Object(row))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
                let mut items = Vec::new();
                while let Some(x) = seq.next_element::<Value>()? {
                    items.push(x);
                }
                Ok(Value::Array(items))
            }
            fn visit_unit<E>(self) -> Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_bool<E>(self, b: bool) -> Result<Value, E> {
                Ok(Value::Bool(b))
            }
            fn visit_i64<E>(self, n: i64) -> Result<Value, E> {
                Ok(n.into())
            }
            fn visit_u64<E>(self, n: u64) -> Result<Value, E> {
                Ok(n.into())
            }
            fn visit_f64<E>(self, n: f64) -> Result<Value, E> {
                Ok(serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number))
            }
            fn visit_str<E>(self, s: &str) -> Result<Value, E> {
                Ok(Value::String(s.to_owned()))
            }
        }
        d.deserialize_any(V(self.0))
    }
}

fn net_error(e: &reqwest::Error, url: &str) -> String {
    if e.is_builder() {
        format!("Failed to parse URL from {url}")
    } else if e.is_timeout() {
        "The operation was aborted due to timeout".into()
    } else {
        "fetch failed".into()
    }
}

/// `JSON.parse(text)`: the value, or the message of the SyntaxError.
pub fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|e| {
        // shortcut: a lone surrogate escape is fine to JavaScript and refused by serde, so no message exists for it; upgrade if it ever shows
        v8_message(text).unwrap_or_else(|| format!("Unexpected token in JSON ({e})"))
    })
}

/// What V8 says is wrong with `text`, or None when it finds nothing wrong.
fn v8_message(text: &str) -> Option<String> {
    let src: Vec<u16> = text.encode_utf16().collect();
    let mut p = Parser { src: &src, at: 0 };
    p.value().and_then(|()| {
        p.skip_space();
        if p.at < src.len() {
            Err(p.located("Unexpected non-whitespace character after JSON"))
        } else {
            Ok(())
        }
    })
    .err()
}

struct Parser<'a> {
    src: &'a [u16],
    at: usize,
}

type Step = Result<(), String>;

/// The kinds of token V8 tells apart when it meets one it did not expect.
enum Token {
    End,
    Number,
    Str,
    Other,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.src.get(self.at).and_then(|c| u8::try_from(*c).ok())
    }

    fn skip_space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    /// "<what> in JSON at position N (line L column C)".
    fn located(&self, what: &str) -> String {
        let (mut line, mut start, mut i) = (1, 0, 0);
        while i < self.at.min(self.src.len()) {
            if self.src[i] == 13 && self.src.get(i + 1) == Some(&10) && i + 1 < self.src.len() {
                i += 1;
            }
            if self.src[i] == 13 || self.src[i] == 10 {
                line += 1;
                start = i + 1;
            }
            i += 1;
        }
        let what = if what.ends_with("after JSON") { what.to_string() } else { format!("{what} in JSON") };
        format!("{what} at position {} (line {line} column {})", self.at, self.at + 1 - start)
    }

    fn token(&self) -> Token {
        match self.peek() {
            None if self.at >= self.src.len() => Token::End,
            Some(b'"') => Token::Str,
            Some(b'-' | b'0'..=b'9') => Token::Number,
            _ => Token::Other,
        }
    }

    /// The message for a token that cannot be here (V8's LookUpErrorMessageForJsonToken).
    fn unexpected(&self) -> String {
        match self.token() {
            Token::End => "Unexpected end of JSON input".into(),
            Token::Number => self.located("Unexpected number"),
            Token::Str => self.located("Unexpected string"),
            Token::Other => {
                let whole = String::from_utf16_lossy(self.src);
                if ["NaN", "Infinity", "undefined", "[object Object]"].contains(&whole.as_str()) {
                    return format!("\"{whole}\" is not valid JSON");
                }
                let (len, pos) = (self.src.len(), self.at);
                let part = |from: usize, to: usize| String::from_utf16_lossy(&self.src[from..to]);
                let c = part(pos, pos + 1);
                // 10 characters of context each side, once the text is longer than 20
                if len < 21 {
                    format!("Unexpected token '{c}', \"{whole}\" is not valid JSON")
                } else if pos < 10 {
                    format!("Unexpected token '{c}', \"{}\"... is not valid JSON", part(0, pos + 10))
                } else if pos < len - 10 {
                    format!("Unexpected token '{c}', ...\"{}\"... is not valid JSON", part(pos - 10, pos + 10))
                } else {
                    format!("Unexpected token '{c}', ...\"{}\" is not valid JSON", part(pos - 10, len))
                }
            }
        }
    }

    fn value(&mut self) -> Step {
        self.skip_space();
        match self.peek() {
            Some(b'"') => self.string(),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(b'[') => self.array(),
            Some(b'{') => self.object(),
            Some(b't') => self.literal("true"),
            Some(b'f') => self.literal("false"),
            Some(b'n') => self.literal("null"),
            _ => Err(self.unexpected()),
        }
    }

    fn literal(&mut self, word: &str) -> Step {
        for b in word.bytes() {
            if self.peek() != Some(b) {
                return Err(self.unexpected());
            }
            self.at += 1;
        }
        Ok(())
    }

    fn digits(&mut self) -> usize {
        let from = self.at;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        self.at - from
    }

    fn number(&mut self) -> Step {
        if self.peek() == Some(b'-') {
            self.at += 1;
            if !self.peek().is_some_and(|c| c.is_ascii_digit()) {
                return Err(self.located("No number after minus sign"));
            }
        }
        if self.peek() == Some(b'0') {
            self.at += 1;
            if self.peek().is_some_and(|c| c.is_ascii_digit()) {
                return Err(self.located("Unexpected number"));
            }
        } else {
            self.digits();
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            if self.digits() == 0 {
                return Err(self.located("Unterminated fractional number"));
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.at += 1;
            }
            if self.digits() == 0 {
                return Err(self.located("Exponent part is missing a number"));
            }
        }
        Ok(())
    }

    fn string(&mut self) -> Step {
        self.at += 1;
        loop {
            let Some(&c) = self.src.get(self.at) else { return Err(self.located("Unterminated string")) };
            match c {
                0x22 => {
                    self.at += 1;
                    return Ok(());
                }
                0..=0x1f => return Err(self.located("Bad control character in string literal")),
                0x5c => {
                    self.at += 1;
                    match self.peek() {
                        None if self.at >= self.src.len() => return Err("Unexpected end of JSON input".into()),
                        Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => {}
                        Some(b'u') => {
                            for _ in 0..4 {
                                self.at += 1;
                                if !self.peek().is_some_and(|h| h.is_ascii_hexdigit()) {
                                    return Err(self.located("Bad Unicode escape"));
                                }
                            }
                        }
                        _ => return Err(self.located("Bad escaped character")),
                    }
                    self.at += 1;
                }
                _ => self.at += 1,
            }
        }
    }

    fn array(&mut self) -> Step {
        self.at += 1;
        self.skip_space();
        if self.peek() == Some(b']') {
            self.at += 1;
            return Ok(());
        }
        loop {
            self.value()?;
            self.skip_space();
            match self.peek() {
                Some(b',') => self.at += 1,
                Some(b']') => {
                    self.at += 1;
                    return Ok(());
                }
                _ => return Err(self.located("Expected ',' or ']' after array element")),
            }
        }
    }

    fn name(&mut self, what: &str) -> Step {
        self.skip_space();
        if self.peek() != Some(b'"') {
            return Err(self.located(what));
        }
        self.string()?;
        self.skip_space();
        if self.peek() != Some(b':') {
            return Err(self.located("Expected ':' after property name"));
        }
        self.at += 1;
        self.value()
    }

    fn object(&mut self) -> Step {
        self.at += 1;
        self.skip_space();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Ok(());
        }
        self.name("Expected property name or '}'")?;
        loop {
            self.skip_space();
            match self.peek() {
                Some(b',') => {
                    self.at += 1;
                    self.name("Expected double-quoted property name")?;
                }
                Some(b'}') => {
                    self.at += 1;
                    return Ok(());
                }
                _ => return Err(self.located("Expected ',' or '}' after property value")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // fixtures/json-errors.json: the message of JSON.parse in node 24 (V8 13) for each text (made by json-errors.mjs)
    #[test]
    fn a_bad_page_reads_as_json_parse_says() {
        let golden: Vec<(String, String)> = serde_json::from_str(include_str!("../fixtures/json-errors.json")).unwrap();
        assert!(golden.len() > 70);
        for (text, want) in golden {
            assert_eq!(parse(&text).unwrap_err(), want, "{text:?}");
        }
        assert_eq!(parse("[{\"a\":1}]").unwrap(), job_base::json!([{ "a": 1 }]));
    }

    #[test]
    fn a_page_keeps_the_named_columns_and_every_other_row_whole() {
        let cols = ["A", "C", "N"];
        let page = |text: &str| page_of("t", text, &cols).map_err(|e| e.to_string());
        // a null cell stays null, an absent column stays absent, null and non-object rows are kept as they are
        assert_eq!(page("\u{feff}[{\"A\":\"1\",\"B\":{\"x\":[1]},\"C\":2.5,\"N\":null},null,7,\"s\",[1],{\"A\":\"x\"}]").unwrap(), job_base::json!([{ "A": "1", "C": 2.5, "N": null }, null, 7, "s", [1], { "A": "x" }]).as_array().unwrap().clone());
        // a column given twice: the last wins, as in a full parse
        assert_eq!(page("[{\"A\":1,\"A\":2}]").unwrap(), vec![job_base::json!({ "A": 2 })]);
        // not a list, or not JSON: what the full read said before
        assert_eq!(page("{\"error\":\"no\"}").unwrap_err(), "t: not a list of rows");
        assert_eq!(page("7").unwrap_err(), "t: not a list of rows");
        assert_eq!(page("[{\"A\":1},]").unwrap_err(), parse("[{\"A\":1},]").unwrap_err());
        assert_eq!(page("[] x").unwrap_err(), parse("[] x").unwrap_err());
        assert_eq!(page("").unwrap_err(), "Unexpected end of JSON input");
    }
}
