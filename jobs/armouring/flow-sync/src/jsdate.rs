//! `Date.parse` as V8 reads text, and the day `toISOString().slice(0, 10)` gives. V8 reads an ISO date-time strictly
//! and anything it cannot read that way with an older, looser reader ("31 Mar 2026", "12/31/2026 11:59 PM",
//! "Tue, 31 Mar 2026 10:00:00 GMT", a lone "5"). This follows V8's own date parser step by step, because the loose
//! reader's habits (a lone number is a year or a month, two-digit years, words ignored before the first number)
//! are the behaviour. The job's clock is UTC, as in its container, so a time with no zone is UTC.

use anyhow::{bail, Result};
use job_base::js;

#[derive(Clone, Copy, PartialEq)]
enum Kw {
    Month(i64),
    AmPm(i64),
    Zone(i64),
    TimeSep,
    Other,
}

#[derive(Clone, Copy, PartialEq)]
enum Tok {
    Num(i64, usize),
    Sym(char),
    Word(Kw, usize),
    Space,
    Unknown,
    End,
    Invalid,
}

const KEYWORDS: [(&str, Kw); 27] = [
    ("jan", Kw::Month(1)),
    ("feb", Kw::Month(2)),
    ("mar", Kw::Month(3)),
    ("apr", Kw::Month(4)),
    ("may", Kw::Month(5)),
    ("jun", Kw::Month(6)),
    ("jul", Kw::Month(7)),
    ("aug", Kw::Month(8)),
    ("sep", Kw::Month(9)),
    ("oct", Kw::Month(10)),
    ("nov", Kw::Month(11)),
    ("dec", Kw::Month(12)),
    ("am", Kw::AmPm(0)),
    ("pm", Kw::AmPm(12)),
    ("ut", Kw::Zone(0)),
    ("utc", Kw::Zone(0)),
    ("z", Kw::Zone(0)),
    ("gmt", Kw::Zone(0)),
    ("cdt", Kw::Zone(-5)),
    ("cst", Kw::Zone(-6)),
    ("edt", Kw::Zone(-4)),
    ("est", Kw::Zone(-5)),
    ("mdt", Kw::Zone(-6)),
    ("mst", Kw::Zone(-7)),
    ("pdt", Kw::Zone(-7)),
    ("pst", Kw::Zone(-8)),
    ("t", Kw::TimeSep),
];

/// A word is a keyword by its first three letters; only a month name may be longer than three letters.
fn keyword(first3: [u16; 3], len: usize) -> Kw {
    for (name, kind) in &KEYWORDS {
        let mut key = [0u16; 3];
        name.encode_utf16().enumerate().for_each(|(i, c)| key[i] = c);
        if key == first3 && (len <= 3 || matches!(kind, Kw::Month(_))) {
            return *kind;
        }
    }
    Kw::Other
}

fn is_space(c: u16) -> bool {
    char::from_u32(c as u32).is_some_and(js::is_space)
}

fn scan(s: &[u16]) -> Vec<Tok> {
    let digit = |c: u16| (b'0' as u16..=b'9' as u16).contains(&c);
    let word = |c: u16| c >= b'A' as u16 && !is_space(c);
    let (mut out, mut i) = (Vec::new(), 0);
    while i < s.len() {
        let c = s[i];
        if digit(c) {
            let start = i;
            while i < s.len() && s[i] == b'0' as u16 {
                i += 1;
            }
            let (mut n, mut significant) = (0i64, 0);
            while i < s.len() && digit(s[i]) {
                if significant < 9 {
                    n = n * 10 + (s[i] - b'0' as u16) as i64;
                }
                significant += 1;
                i += 1;
            }
            out.push(Tok::Num(n, i - start));
        } else if matches!(c as u8 as char, ':' | '-' | '+' | '.' | ')') && c < 128 {
            out.push(Tok::Sym(c as u8 as char));
            i += 1;
        } else if word(c) {
            let (start, mut first3) = (i, [0u16; 3]);
            while i < s.len() && word(s[i]) {
                if i - start < 3 {
                    first3[i - start] = s[i] | 0x20;
                }
                i += 1;
            }
            out.push(Tok::Word(keyword(first3, i - start), i - start));
        } else if is_space(c) {
            out.push(Tok::Space);
            i += 1;
        } else if c == b'(' as u16 {
            let mut balance = 0;
            loop {
                match s[i] {
                    41 => balance -= 1,
                    40 => balance += 1,
                    _ => {}
                }
                i += 1;
                if balance <= 0 || i >= s.len() {
                    break;
                }
            }
            out.push(Tok::Unknown);
        } else {
            out.push(Tok::Unknown);
            i += 1;
        }
    }
    out
}

struct Tokens {
    toks: Vec<Tok>,
    at: usize,
}

impl Tokens {
    fn peek(&self) -> Tok {
        self.toks.get(self.at).copied().unwrap_or(Tok::End)
    }
    fn next(&mut self) -> Tok {
        let t = self.peek();
        self.at += 1;
        t
    }
    fn skip(&mut self, sym: char) -> bool {
        let hit = self.peek() == Tok::Sym(sym);
        if hit {
            self.at += 1;
        }
        hit
    }
    fn fixed(&self, len: usize) -> Option<i64> {
        match self.peek() {
            Tok::Num(n, l) if l == len => Some(n),
            _ => None,
        }
    }
}

#[derive(Default)]
struct Day {
    comp: [i64; 3],
    n: usize,
    month: Option<i64>,
    iso: bool,
}

impl Day {
    fn add(&mut self, v: i64) -> bool {
        let room = self.n < 3;
        if room {
            self.comp[self.n] = v;
            self.n += 1;
        }
        room
    }
    fn write(&mut self) -> Option<(i64, i64, i64)> {
        if self.n < 1 {
            return None;
        }
        // day and month default to 1
        while self.n < 3 {
            self.comp[self.n] = 1;
            self.n += 1;
        }
        let is_day = |x: i64| (1..=31).contains(&x);
        let c = self.comp;
        let (mut year, month, day) = match self.month {
            None if self.iso || !is_day(c[0]) => (c[0], c[1], c[2]),
            None => (c[2], c[0], c[1]),
            Some(m) if !is_day(c[0]) => (c[0], m, c[1]),
            Some(m) => (c[1], m, c[0]),
        };
        if !self.iso {
            if (0..=49).contains(&year) {
                year += 2000;
            } else if (50..=99).contains(&year) {
                year += 1900;
            }
        }
        ((1..=12).contains(&month) && is_day(day)).then_some((year, month, day))
    }
}

#[derive(Default)]
struct Time {
    comp: [i64; 4],
    n: usize,
    hour_offset: Option<i64>,
}

impl Time {
    fn add(&mut self, v: i64) -> bool {
        let room = self.n < 4;
        if room {
            self.comp[self.n] = v;
            self.n += 1;
        }
        room
    }
    fn add_final(&mut self, v: i64) -> bool {
        if !self.add(v) {
            return false;
        }
        while self.n < 4 {
            self.comp[self.n] = 0;
            self.n += 1;
        }
        true
    }
    fn expecting(&self, v: i64) -> bool {
        (self.n == 1 && (0..=59).contains(&v)) || (self.n == 2 && (0..=59).contains(&v)) || (self.n == 3 && (0..=999).contains(&v))
    }
    fn write(&mut self) -> Option<[i64; 4]> {
        while self.n < 4 {
            self.comp[self.n] = 0;
            self.n += 1;
        }
        let [mut hour, minute, second, ms] = self.comp;
        if let Some(offset) = self.hour_offset {
            if !(0..=12).contains(&hour) {
                return None;
            }
            hour = hour % 12 + offset;
        }
        let fits = (0..=23).contains(&hour) && (0..=59).contains(&minute) && (0..=59).contains(&second) && (0..=999).contains(&ms);
        // the 24th hour is allowed when nothing follows it
        (fits || (hour == 24 && minute == 0 && second == 0 && ms == 0)).then_some([hour, minute, second, ms])
    }
}

#[derive(Default)]
struct Zone {
    sign: Option<i64>,
    hour: Option<i64>,
    minute: Option<i64>,
}

impl Zone {
    fn set(&mut self, hours: i64) {
        *self = Zone { sign: Some(if hours < 0 { -1 } else { 1 }), hour: Some(hours.abs()), minute: Some(0) };
    }
    fn expecting(&self, v: i64) -> bool {
        self.hour.is_some() && self.minute.is_none() && (0..=59).contains(&v)
    }
    fn is_utc(&self) -> bool {
        self.hour == Some(0) && self.minute == Some(0)
    }
    /// Some(Some(seconds)) for a zone, Some(None) for local time, None for a zone V8 refuses.
    fn write(&self) -> Option<Option<i64>> {
        let Some(sign) = self.sign else { return Some(None) };
        let seconds = self.hour.unwrap_or(0) * 3600 + self.minute.unwrap_or(0) * 60;
        (seconds <= i32::MAX as i64).then_some(Some(sign * seconds))
    }
}

/// The ISO 8601 shapes first; returns the token the loose reader must go on with (End when all was read).
fn iso(p: &mut Tokens, day: &mut Day, time: &mut Time, tz: &mut Zone) -> Tok {
    let is_sign = |t: Tok| matches!(t, Tok::Sym('+' | '-'));
    if is_sign(p.peek()) {
        let sign_token = p.next();
        let Some(year) = p.fixed(6) else { return sign_token };
        p.next();
        if sign_token == Tok::Sym('-') && year == 0 {
            return sign_token;
        }
        day.add(if sign_token == Tok::Sym('-') { -year } else { year });
    } else if let Some(year) = p.fixed(4) {
        p.next();
        day.add(year);
    } else {
        return p.next();
    }
    if p.skip('-') {
        match p.fixed(2) {
            Some(m) if (1..=12).contains(&m) => {
                p.next();
                day.add(m);
            }
            _ => return p.next(),
        }
        if p.skip('-') {
            match p.fixed(2) {
                Some(d) if (1..=31).contains(&d) => {
                    p.next();
                    day.add(d);
                }
                _ => return p.next(),
            }
        }
    }
    if p.peek() != Tok::Word(Kw::TimeSep, 1) {
        if p.peek() != Tok::End {
            return p.next();
        }
    } else {
        p.next();
        let Some(hour) = p.fixed(2).filter(|h| (0..=24).contains(h)) else { return Tok::Invalid };
        p.next();
        time.add(hour);
        if !p.skip(':') {
            return Tok::Invalid;
        }
        let Some(minute) = p.fixed(2).filter(|m| (0..=59).contains(m) && (hour < 24 || *m == 0)) else { return Tok::Invalid };
        p.next();
        time.add(minute);
        if p.skip(':') {
            let Some(second) = p.fixed(2).filter(|s| (0..=59).contains(s) && (hour < 24 || *s == 0)) else { return Tok::Invalid };
            p.next();
            time.add(second);
            if p.skip('.') {
                let Tok::Num(n, len) = p.peek() else { return Tok::Invalid };
                if hour == 24 && n > 0 {
                    return Tok::Invalid;
                }
                p.next();
                time.add(milliseconds(n, len));
            }
        }
        if p.peek() == Tok::Word(Kw::Zone(0), 1) {
            p.next();
            tz.set(0);
        } else if is_sign(p.peek()) {
            tz.sign = Some(if p.next() == Tok::Sym('+') { 1 } else { -1 });
            if let Some(hhmm) = p.fixed(4) {
                p.next();
                let (h, m) = (hhmm / 100, hhmm % 100);
                if !(0..=23).contains(&h) || !(0..=59).contains(&m) {
                    return Tok::Invalid;
                }
                (tz.hour, tz.minute) = (Some(h), Some(m));
            } else {
                let Some(h) = p.fixed(2).filter(|h| (0..=23).contains(h)) else { return Tok::Invalid };
                p.next();
                tz.hour = Some(h);
                if !p.skip(':') {
                    return Tok::Invalid;
                }
                let Some(m) = p.fixed(2).filter(|m| (0..=59).contains(m)) else { return Tok::Invalid };
                p.next();
                tz.minute = Some(m);
            }
        }
        if p.peek() != Tok::End {
            return Tok::Invalid;
        }
    }
    // a date alone is UTC, a date-time without a zone is local time (UTC here too)
    if tz.hour.is_none() && time.n == 0 {
        tz.set(0);
    }
    day.iso = true;
    Tok::End
}

/// The first three significant digits of a numeral of `len` digits, as milliseconds.
fn milliseconds(n: i64, len: usize) -> i64 {
    match len {
        1 => n * 100,
        2 => n * 10,
        3 => n,
        _ => n / 10i64.pow(len.min(9) as u32 - 3),
    }
}

/// `Date.parse(text)` in milliseconds, None for NaN.
pub fn parse(text: &str) -> Option<i64> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut p = Tokens { toks: scan(&units), at: 0 };
    let (mut day, mut time, mut tz) = (Day::default(), Time::default(), Zone::default());
    let mut tok = iso(&mut p, &mut day, &mut time, &mut tz);
    if tok == Tok::Invalid {
        return None;
    }
    let mut has_number = day.n > 0;
    while tok != Tok::End {
        match tok {
            Tok::Num(n, _) => {
                has_number = true;
                if p.skip(':') {
                    if p.skip(':') {
                        if time.n > 0 {
                            return None;
                        }
                        time.add(n);
                        time.add(0);
                    } else {
                        if !time.add(n) {
                            return None;
                        }
                        p.skip('.');
                    }
                } else if p.skip('.') && time.expecting(n) {
                    time.add(n);
                    let Tok::Num(frac, len) = p.peek() else { return None };
                    p.next();
                    time.add_final(milliseconds(frac, len));
                } else if tz.expecting(n) {
                    tz.minute = Some(n);
                } else if time.expecting(n) {
                    time.add_final(n);
                    // white space, a zone or the end must follow the last time number
                    if !matches!(p.peek(), Tok::End | Tok::Space | Tok::Sym('+' | '-') | Tok::Word(Kw::Zone(0), 1)) {
                        return None;
                    }
                } else {
                    if !day.add(n) {
                        return None;
                    }
                    p.skip('-');
                }
            }
            Tok::Word(kind, _) => match kind {
                Kw::AmPm(v) if time.n > 0 => time.hour_offset = Some(v),
                Kw::Month(m) => {
                    day.month = Some(m);
                    p.skip('-');
                }
                Kw::Zone(h) if has_number => tz.set(h),
                // an unknown word is ignored before the first number and refused after it
                _ => {
                    if has_number || matches!(p.peek(), Tok::Num(..)) {
                        return None;
                    }
                }
            },
            Tok::Sym(sign @ ('+' | '-')) if tz.is_utc() || time.n > 0 => {
                tz.sign = Some(if sign == '-' { -1 } else { 1 });
                let (mut n, mut len) = (0, 0);
                if let Tok::Num(v, l) = p.peek() {
                    p.next();
                    (n, len) = (v, l);
                }
                has_number = true;
                if p.peek() == Tok::Sym(':') {
                    tz.hour = Some(n);
                    tz.minute = None;
                } else if len == 1 || len == 2 {
                    (tz.hour, tz.minute) = (Some(n), Some(0));
                } else if len == 3 || len == 4 {
                    (tz.hour, tz.minute) = (Some(n / 100), Some(n % 100));
                } else {
                    return None;
                }
            }
            Tok::Sym('+' | '-' | ')') if has_number => return None,
            _ => {}
        }
        tok = p.next();
    }
    let (year, month, d) = day.write()?;
    let [h, mi, s, ms] = time.write()?;
    let offset = tz.write()?;
    if year.abs() > 1_000_000 {
        return None;
    }
    let t = (days_from_civil(year, month, 1) + d - 1) * 86_400_000 + h * 3_600_000 + mi * 60_000 + s * 1000 + ms;
    let t = match offset {
        Some(seconds) => t - seconds * 1000,
        None if t.abs() <= 8_640_000_000_000_000 + 86_400_000 => t,
        None => return None,
    };
    (t.abs() <= 8_640_000_000_000_000).then_some(t)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m, d)
}

/// `new Date(ms + 330 minutes).toISOString().slice(0, 10)`: the Indian calendar day. A year outside 0..9999 is written
/// with a sign and six digits, so the ten characters are then not a whole date ("+046000-01"), as in JavaScript.
/// Fails as JavaScript does for a time beyond the Date range.
pub fn ist_day_of(ms: i64) -> Result<String> {
    let t = ms + 330 * 60_000;
    if t.abs() > 8_640_000_000_000_000 {
        bail!("Invalid time value");
    }
    let (y, m, d) = civil_from_days(t.div_euclid(86_400_000));
    let full = if (0..=9999).contains(&y) { format!("{y:04}-{m:02}-{d:02}") } else { format!("{}{:06}-{m:02}-{d:02}", if y < 0 { '-' } else { '+' }, y.abs()) };
    Ok(full[..10].to_string())
}
