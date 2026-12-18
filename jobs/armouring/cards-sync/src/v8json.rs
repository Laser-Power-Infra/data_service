//! The words V8 uses when `JSON.parse` (and so `response.json()`) rejects a text. The old job stores that message in
//! `sync_runs.tab`, where the Connectors page shows it, so it has to be the same. serde_json is still the parser that
//! builds the value; this runs only on a text serde_json refused, to find what V8 would have said.
//! Positions count UTF-16 units, as JavaScript does.

use crate::j::J;

#[derive(Clone, Copy, PartialEq)]
enum Tok {
    Str,
    Num,
    LBrace,
    RBrace,
    LBrack,
    RBrack,
    Colon,
    Comma,
    True,
    False,
    Null,
    Ws,
    Illegal,
    Eos,
}

const PROP_OR_RBRACE: &str = "Expected property name or '}'";
const COMMA_OR_RBRACK: &str = "Expected ',' or ']' after array element";
const COMMA_OR_RBRACE: &str = "Expected ',' or '}' after property value";
const COLON: &str = "Expected ':' after property name";
const DOUBLE_QUOTED: &str = "Expected double-quoted property name";
const AFTER_JSON: &str = "Unexpected non-whitespace character after JSON";

struct P<'a> {
    s: &'a [u16],
    at: usize,
}

fn tok(c: Option<u16>) -> Tok {
    match c {
        None => Tok::Eos,
        Some(c) => match u8::try_from(c) {
            Ok(b'"') => Tok::Str,
            Ok(b'0'..=b'9' | b'-') => Tok::Num,
            Ok(b'{') => Tok::LBrace,
            Ok(b'}') => Tok::RBrace,
            Ok(b'[') => Tok::LBrack,
            Ok(b']') => Tok::RBrack,
            Ok(b':') => Tok::Colon,
            Ok(b',') => Tok::Comma,
            Ok(b't') => Tok::True,
            Ok(b'f') => Tok::False,
            Ok(b'n') => Tok::Null,
            Ok(b' ' | b'\t' | b'\n' | b'\r') => Tok::Ws,
            _ => Tok::Illegal,
        },
    }
}

fn digit(c: Option<u16>) -> bool {
    matches!(c, Some(0x30..=0x39))
}

impl P<'_> {
    fn cur(&self) -> Option<u16> {
        self.s.get(self.at).copied()
    }

    fn next(&mut self) -> Option<u16> {
        self.at += 1;
        self.cur()
    }

    /// The token under the cursor, after white space.
    fn peek(&mut self) -> Tok {
        while tok(self.cur()) == Tok::Ws {
            self.at += 1;
        }
        tok(self.cur())
    }

    fn check(&mut self, t: Tok) -> bool {
        let found = self.peek() == t;
        if found {
            self.at += 1;
        }
        found
    }

    fn expect(&mut self, t: Tok, message: &str) -> Result<(), String> {
        if self.peek() == t {
            self.at += 1;
            Ok(())
        } else {
            Err(self.fail(message))
        }
    }

    /// A message that names the place: "... in JSON at position 5 (line 1 column 6)" (one message leaves out "in JSON").
    fn fail(&self, message: &str) -> String {
        // JSON has two line ends, \r and \n; \r\n is one
        let (mut line, mut from, mut i) = (1, 0, 0);
        while i < self.at {
            if self.s[i] == 0x0d && i + 1 < self.at && self.s[i + 1] == 0x0a {
                i += 1;
            }
            if self.s[i] == 0x0d || self.s[i] == 0x0a {
                line += 1;
                from = i + 1;
            }
            i += 1;
        }
        let in_json = if message == AFTER_JSON { "" } else { " in JSON" };
        format!("{message}{in_json} at position {} (line {line} column {})", self.at, 1 + i - from)
    }

    /// The message for an unexpected token that has no message of its own.
    fn unexpected(&self, t: Tok) -> String {
        match t {
            Tok::Eos => "Unexpected end of JSON input".into(),
            Tok::Num => self.fail("Unexpected number"),
            Tok::Str => self.fail("Unexpected string"),
            _ => {
                let whole = String::from_utf16_lossy(self.s);
                if ["[object Object]", "NaN", "Infinity", "undefined"].contains(&whole.as_str()) {
                    return format!("\"{whole}\" is not valid JSON");
                }
                let text = |from: usize, to: usize| String::from_utf16_lossy(&self.s[from..to]);
                let (c, len, pos) = (text(self.at, self.at + 1), self.s.len(), self.at);
                const CONTEXT: usize = 10;
                if len < 2 * CONTEXT + 1 {
                    format!("Unexpected token '{c}', \"{whole}\" is not valid JSON")
                } else if pos < CONTEXT {
                    format!("Unexpected token '{c}', \"{}\"... is not valid JSON", text(0, pos + CONTEXT))
                } else if pos < len - CONTEXT {
                    format!("Unexpected token '{c}', ...\"{}\"... is not valid JSON", text(pos - CONTEXT, pos + CONTEXT))
                } else {
                    format!("Unexpected token '{c}', ...\"{}\" is not valid JSON", text(pos - CONTEXT, len))
                }
            }
        }
    }

    /// The cursor is just after the opening quote.
    fn string(&mut self) -> Result<(), String> {
        loop {
            while matches!(self.cur(), Some(c) if c >= 0x20 && c != 0x22 && c != 0x5c) {
                self.at += 1;
            }
            match self.cur() {
                None => return Err(self.fail("Unterminated string")),
                Some(0x22) => {
                    self.at += 1;
                    return Ok(());
                }
                Some(0x5c) => match self.next() {
                    Some(b) if b <= 0xff && b"\"\\/bfnrt".contains(&(b as u8)) => self.at += 1,
                    Some(0x75) => {
                        for _ in 0..4 {
                            match self.next() {
                                Some(0x30..=0x39 | 0x41..=0x46 | 0x61..=0x66) => {}
                                _ => return Err(self.fail("Bad Unicode escape")),
                            }
                        }
                        self.at += 1;
                    }
                    // past Latin-1 (or the end) V8 has no word for it but the plain unexpected token
                    c if c.map_or(true, |c| c > 0xff) => return Err(self.unexpected(tok(c))),
                    _ => return Err(self.fail("Bad escaped character")),
                },
                Some(_) => return Err(self.fail("Bad control character in string literal")),
            }
        }
    }

    fn number(&mut self) -> Result<(), String> {
        let mut c = self.cur();
        let negative = c == Some(0x2d);
        if negative {
            c = self.next();
        }
        if c == Some(0x30) {
            c = self.next();
            if digit(c) {
                return Err(self.unexpected(Tok::Num));
            }
            if !negative && !matches!(c, Some(0x2e | 0x45 | 0x65 | 0x2b | 0x2d)) {
                return Ok(());
            }
        } else {
            if !digit(c) {
                return Err(self.fail("No number after minus sign"));
            }
            while digit(c) {
                c = self.next();
            }
            if !matches!(c, Some(0x2e | 0x45 | 0x65 | 0x2b | 0x2d)) {
                return Ok(());
            }
        }
        if c == Some(0x2e) {
            c = self.next();
            if !digit(c) {
                return Err(self.fail("Unterminated fractional number"));
            }
            while digit(c) {
                c = self.next();
            }
        }
        if matches!(c, Some(0x45 | 0x65)) {
            c = self.next();
            if matches!(c, Some(0x2b | 0x2d)) {
                c = self.next();
            }
            if !digit(c) {
                return Err(self.fail("Exponent part is missing a number"));
            }
        }
        while digit(self.cur()) {
            self.at += 1;
        }
        Ok(())
    }

    fn literal(&mut self, word: &str) -> Result<(), String> {
        for (i, b) in word.bytes().enumerate() {
            if i > 0 && self.cur() != Some(b as u16) {
                return Err(self.unexpected(tok(self.cur())));
            }
            self.at += 1;
        }
        Ok(())
    }

    fn value_text(&mut self) -> Result<(), String> {
        enum In {
            Object,
            Array,
        }
        let mut open = Vec::new();
        loop {
            // a value
            match self.peek() {
                Tok::Str => {
                    self.at += 1;
                    self.string()?;
                }
                Tok::Num => self.number()?,
                Tok::LBrace => {
                    self.at += 1;
                    if !self.check(Tok::RBrace) {
                        open.push(In::Object);
                        self.expect(Tok::Str, PROP_OR_RBRACE)?;
                        self.string()?;
                        self.expect(Tok::Colon, COLON)?;
                        continue;
                    }
                }
                Tok::LBrack => {
                    self.at += 1;
                    if !self.check(Tok::RBrack) {
                        open.push(In::Array);
                        continue;
                    }
                }
                Tok::True => self.literal("true")?,
                Tok::False => self.literal("false")?,
                Tok::Null => self.literal("null")?,
                t => return Err(self.unexpected(t)),
            }
            // what follows it
            loop {
                match open.last() {
                    None => return Ok(()),
                    Some(In::Object) => {
                        if self.check(Tok::Comma) {
                            self.expect(Tok::Str, DOUBLE_QUOTED)?;
                            self.string()?;
                            self.expect(Tok::Colon, COLON)?;
                            break;
                        }
                        self.expect(Tok::RBrace, COMMA_OR_RBRACE)?;
                    }
                    Some(In::Array) => {
                        if self.check(Tok::Comma) {
                            break;
                        }
                        self.expect(Tok::RBrack, COMMA_OR_RBRACK)?;
                    }
                }
                open.pop();
            }
        }
    }
}

/// What `JSON.parse(text)` throws, or None when it takes the text.
pub fn error(text: &str) -> Option<String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut p = P { s: &units, at: 0 };
    p.value_text().and_then(|()| if p.check(Tok::Eos) { Ok(()) } else { Err(p.fail(AFTER_JSON)) }).err()
}

/// `JSON.parse(text)`: the value, or the error V8 would give.
pub fn parse(text: &str) -> anyhow::Result<J> {
    J::parse(text).map_err(|e| anyhow::anyhow!(error(text).unwrap_or_else(|| e.to_string())))
}

#[cfg(test)]
mod tests {
    use super::*;

    // tests/v8json.golden.json: [text, message or null] pairs made by running JSON.parse in the old image's node.
    #[test]
    fn messages_are_v8s() {
        let golden: Vec<(String, Option<String>)> = serde_json::from_str(include_str!("../tests/v8json.golden.json")).unwrap();
        assert!(golden.len() > 500);
        for (text, want) in golden {
            assert_eq!(error(&text), want, "{text:?}");
        }
    }
}
