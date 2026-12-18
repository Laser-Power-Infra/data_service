//! `new Date(text)` for a piece of text, as Node's V8 reads it: the ISO form first, then the older free forms
//! ("Dec 1, 2026", "12/01/2026", "2026-12-01 10:15:30"). Used for the timestamptz columns (lib/tender/sql.ts coerce).
//! shortcut: a text with no time zone is taken as UTC (the image runs with TZ unset); when the job gets a TZ, local time
//! must be converted here.

#[derive(Clone, Copy, PartialEq)]
enum Kw {
    Month,
    AmPm,
    Zone,
    T,
    Other,
}

#[derive(Clone, Copy)]
enum Tok {
    Num(i64, usize),
    Word(Kw, i64, usize),
    Sym(char),
    Space,
    Unknown,
    End,
}

/// What V8's keyword table knows: the first three letters, and for month names also longer words.
fn keyword(pre: [u32; 3], len: usize) -> (Kw, i64) {
    const TABLE: [(&str, Kw, i64); 25] = [
        ("jan", Kw::Month, 1), ("feb", Kw::Month, 2), ("mar", Kw::Month, 3), ("apr", Kw::Month, 4), ("may", Kw::Month, 5), ("jun", Kw::Month, 6),
        ("jul", Kw::Month, 7), ("aug", Kw::Month, 8), ("sep", Kw::Month, 9), ("oct", Kw::Month, 10), ("nov", Kw::Month, 11), ("dec", Kw::Month, 12),
        ("am", Kw::AmPm, 0), ("pm", Kw::AmPm, 12), ("ut", Kw::Zone, 0), ("utc", Kw::Zone, 0), ("z", Kw::Zone, 0), ("gmt", Kw::Zone, 0),
        ("cdt", Kw::Zone, -5), ("cst", Kw::Zone, -6), ("edt", Kw::Zone, -4), ("est", Kw::Zone, -5), ("mdt", Kw::Zone, -6), ("mst", Kw::Zone, -7), ("pdt", Kw::Zone, -7),
    ];
    const MORE: [(&str, Kw, i64); 2] = [("pst", Kw::Zone, -8), ("t", Kw::T, 0)];
    TABLE.iter().chain(MORE.iter()).find_map(|(w, kw, v)| {
        let mut padded = [0u32; 3];
        w.chars().enumerate().for_each(|(i, c)| padded[i] = c as u32);
        (padded == pre && (len <= 3 || *kw == Kw::Month)).then_some((*kw, *v))
    }).unwrap_or((Kw::Other, 0))
}

use job_base::js::is_space;

fn tokens(s: &str) -> Vec<Tok> {
    let c: Vec<char> = s.chars().collect();
    let (mut i, mut out) = (0, Vec::new());
    while i < c.len() {
        let ch = c[i];
        if ch.is_ascii_digit() {
            let start = i;
            while i < c.len() && c[i] == '0' {
                i += 1;
            }
            let (mut n, mut k) = (0i64, 0);
            while i < c.len() && c[i].is_ascii_digit() {
                if k < 9 {
                    n = n * 10 + c[i] as i64 - '0' as i64;
                }
                k += 1;
                i += 1;
            }
            out.push(Tok::Num(n, i - start));
        } else if matches!(ch, ':' | '-' | '+' | '.' | ')') {
            out.push(Tok::Sym(ch));
            i += 1;
        } else if ch >= 'A' && !is_space(ch) {
            let (mut pre, mut len) = ([0u32; 3], 0);
            while i < c.len() && c[i] >= 'A' && !is_space(c[i]) {
                if len < 3 {
                    pre[len] = c[i] as u32 | 0x20;
                }
                len += 1;
                i += 1;
            }
            let (kw, v) = keyword(pre, len);
            out.push(Tok::Word(kw, v, len));
        } else if is_space(ch) {
            out.push(Tok::Space);
            i += 1;
        } else if ch == '(' {
            let mut balance = 0;
            loop {
                match c[i] {
                    ')' => balance -= 1,
                    '(' => balance += 1,
                    _ => {}
                }
                i += 1;
                if balance <= 0 || i >= c.len() {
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

struct Stream {
    t: Vec<Tok>,
    at: usize,
}

impl Stream {
    fn peek(&self) -> Tok {
        self.t.get(self.at).copied().unwrap_or(Tok::End)
    }
    fn next(&mut self) -> Tok {
        let t = self.peek();
        self.at += 1;
        t
    }
    fn skip(&mut self, c: char) -> bool {
        let hit = matches!(self.peek(), Tok::Sym(x) if x == c);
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
    named: Option<i64>,
    iso: bool,
}

fn is_day(d: i64) -> bool {
    (1..=31).contains(&d)
}
fn is_month(m: i64) -> bool {
    (1..=12).contains(&m)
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
        // day and month default to 1, and so does the year in the slot after them, as V8 fills the slots up
        while self.n < 3 {
            self.comp[self.n] = 1;
            self.n += 1;
        }
        let c = self.comp;
        let (mut year, month, day) = match self.named {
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
        (is_month(month) && is_day(day) && year.abs() <= 1_000_000).then_some((year, month - 1, day))
    }
}

#[derive(Default)]
struct Time {
    comp: [i64; 4],
    n: usize,
    offset: Option<i64>,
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
        let ok = self.add(v);
        while ok && self.n < 4 {
            self.comp[self.n] = 0;
            self.n += 1;
        }
        ok
    }
    fn expecting(&self, v: i64) -> bool {
        (self.n == 1 && (0..=59).contains(&v)) || (self.n == 2 && (0..=59).contains(&v)) || (self.n == 3 && (0..=999).contains(&v))
    }
    fn write(&mut self) -> Option<i64> {
        while self.n < 4 {
            self.comp[self.n] = 0;
            self.n += 1;
        }
        let [mut h, m, s, ms] = self.comp;
        if let Some(off) = self.offset {
            if !(0..=12).contains(&h) {
                return None;
            }
            h = h % 12 + off;
        }
        let fits = (0..=23).contains(&h) && (0..=59).contains(&m) && (0..=59).contains(&s) && (0..=999).contains(&ms);
        // the 24th hour is allowed when nothing follows it
        (fits || (h == 24 && m == 0 && s == 0 && ms == 0)).then_some(((h * 60 + m) * 60 + s) * 1000 + ms)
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
        self.sign = Some(if hours < 0 { -1 } else { 1 });
        self.hour = Some(hours.abs());
        self.minute = Some(0);
    }
    fn utc(&self) -> bool {
        self.hour == Some(0) && self.minute == Some(0)
    }
    fn expecting(&self, v: i64) -> bool {
        self.hour.is_some() && self.minute.is_none() && (0..=59).contains(&v)
    }
    /// Seconds east of UTC; None is the local zone, which is UTC here.
    fn write(&self) -> Option<i64> {
        let Some(sign) = self.sign else { return Some(0) };
        let total = self.hour.unwrap_or(0) * 3600 + self.minute.unwrap_or(0) * 60;
        (total <= i32::MAX as i64).then_some(sign * total)
    }
}

/// The milliseconds of a digit run: its first three digits, as the length says.
fn millis(n: i64, len: usize) -> i64 {
    match len {
        1 => n * 100,
        2 => n * 10,
        3 => n,
        _ => n / 10i64.pow((len.min(9) - 3) as u32),
    }
}

/// ParseES5DateTime: Err when the text cannot be a date; Ok(the token that starts the free-form part).
fn iso_form(s: &mut Stream, day: &mut Day, time: &mut Time, zone: &mut Zone) -> Result<Tok, ()> {
    let sign_of = |t: Tok| match t {
        Tok::Sym('-') => Some(-1),
        Tok::Sym('+') => Some(1),
        _ => None,
    };
    if let Some(sign) = sign_of(s.peek()) {
        let sign_token = s.next();
        let Some(year) = s.fixed(6) else { return Ok(sign_token) };
        s.next();
        if sign < 0 && year == 0 {
            return Ok(sign_token);
        }
        day.add(sign * year);
    } else if let Some(year) = s.fixed(4) {
        s.next();
        day.add(year);
    } else {
        return Ok(s.next());
    }
    if s.skip('-') {
        match s.fixed(2) {
            Some(m) if is_month(m) => {
                s.next();
                day.add(m);
            }
            _ => return Ok(s.next()),
        }
        if s.skip('-') {
            match s.fixed(2) {
                Some(d) if is_day(d) => {
                    s.next();
                    day.add(d);
                }
                _ => return Ok(s.next()),
            }
        }
    }
    if !matches!(s.peek(), Tok::Word(Kw::T, _, _)) {
        if !matches!(s.peek(), Tok::End) {
            return Ok(s.next());
        }
    } else {
        s.next();
        let two = |s: &Stream, max: i64| s.fixed(2).filter(|n| *n <= max).ok_or(());
        let hour = two(s, 24)?;
        s.next();
        let h24 = hour == 24;
        time.add(hour);
        if !s.skip(':') {
            return Err(());
        }
        let minute = two(s, 59)?;
        if h24 && minute > 0 {
            return Err(());
        }
        s.next();
        time.add(minute);
        if s.skip(':') {
            let second = two(s, 59)?;
            if h24 && second > 0 {
                return Err(());
            }
            s.next();
            time.add(second);
            if s.skip('.') {
                let Tok::Num(n, len) = s.peek() else { return Err(()) };
                if h24 && n > 0 {
                    return Err(());
                }
                s.next();
                time.add(millis(n, len));
            }
        }
        match s.peek() {
            Tok::Word(Kw::Zone, _, 1) => {
                s.next();
                zone.set(0);
            }
            t @ (Tok::Sym('+') | Tok::Sym('-')) => {
                s.next();
                zone.sign = sign_of(t);
                if let Some(hm) = s.fixed(4) {
                    s.next();
                    if hm / 100 > 23 || hm % 100 > 59 {
                        return Err(());
                    }
                    (zone.hour, zone.minute) = (Some(hm / 100), Some(hm % 100));
                } else {
                    let h = two(s, 23)?;
                    s.next();
                    zone.hour = Some(h);
                    if !s.skip(':') {
                        return Err(());
                    }
                    let m = two(s, 59)?;
                    s.next();
                    zone.minute = Some(m);
                }
            }
            _ => {}
        }
        if !matches!(s.peek(), Tok::End) {
            return Err(());
        }
    }
    // a date with no time and no zone is UTC; a date-time with none is local time, which is UTC here
    day.iso = true;
    Ok(Tok::End)
}

/// `Date.parse(text)` in milliseconds, None for NaN.
pub fn parse(text: &str) -> Option<i64> {
    let mut s = Stream { t: tokens(text), at: 0 };
    let (mut day, mut time, mut zone) = (Day::default(), Time::default(), Zone::default());
    let mut token = iso_form(&mut s, &mut day, &mut time, &mut zone).ok()?;
    let mut has_number = day.n > 0;
    while !matches!(token, Tok::End) {
        match token {
            Tok::Num(n, _) => {
                has_number = true;
                if s.skip(':') {
                    if s.skip(':') {
                        if time.n > 0 {
                            return None;
                        }
                        time.add(n);
                        time.add(0);
                    } else {
                        if !time.add(n) {
                            return None;
                        }
                        if matches!(s.peek(), Tok::Sym('.')) {
                            s.next();
                        }
                    }
                } else if s.skip('.') && time.expecting(n) {
                    time.add(n);
                    let Tok::Num(ms, len) = s.peek() else { return None };
                    s.next();
                    time.add_final(millis(ms, len));
                } else if zone.expecting(n) {
                    zone.minute = Some(n);
                } else if time.expecting(n) {
                    time.add_final(n);
                    // after the last time field: the end, a space, "Z" or a sign
                    if !matches!(s.peek(), Tok::End | Tok::Space | Tok::Word(Kw::Zone, _, 1) | Tok::Sym('+') | Tok::Sym('-')) {
                        return None;
                    }
                } else {
                    if !day.add(n) {
                        return None;
                    }
                    s.skip('-');
                }
            }
            Tok::Word(Kw::AmPm, v, _) if time.n > 0 => time.offset = Some(v),
            Tok::Word(Kw::Month, v, _) => {
                day.named = Some(v);
                s.skip('-');
            }
            Tok::Word(Kw::Zone, v, _) if has_number => zone.set(v),
            Tok::Word(..) => {
                // a word that means nothing is allowed only before the first number, and not stuck to it
                if has_number || matches!(s.peek(), Tok::Num(..)) {
                    return None;
                }
            }
            Tok::Sym(c @ ('+' | '-')) if zone.utc() || time.n > 0 => {
                zone.sign = Some(if c == '-' { -1 } else { 1 });
                let (mut n, mut len) = (0, 0);
                if let Tok::Num(v, l) = s.peek() {
                    s.next();
                    (n, len) = (v, l);
                }
                has_number = true;
                if matches!(s.peek(), Tok::Sym(':')) {
                    (zone.hour, zone.minute) = (Some(n), None);
                } else if len == 1 || len == 2 {
                    (zone.hour, zone.minute) = (Some(n), Some(0));
                } else if len == 3 || len == 4 {
                    (zone.hour, zone.minute) = (Some(n / 100), Some(n % 100));
                } else {
                    return None;
                }
            }
            Tok::Sym('+' | '-' | ')') if has_number => return None,
            _ => {}
        }
        token = s.next();
    }
    let (year, month, d) = day.write()?;
    let time_ms = time.write()?;
    let offset = zone.write()?;
    let ms = days_from_civil(year, month + 1, 1) * 86_400_000 + (d - 1) * 86_400_000 + time_ms - offset * 1000;
    (ms.abs() <= 8_640_000_000_000_000).then_some(ms)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (month 1..12).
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

/// `new Date(text).toISOString()`, None when the text is not a date.
pub fn iso(text: &str) -> Option<String> {
    let ms = parse(text)?;
    let (y, m, d) = civil_from_days(ms.div_euclid(86_400_000));
    let t = ms.rem_euclid(86_400_000);
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else { format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs()) };
    Some(format!("{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", t / 3_600_000, t / 60_000 % 60, t / 1000 % 60, t % 1000))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What `new Date(text).toISOString()` gave in Node (golden/make.mjs), null where it is an Invalid Date.
    #[test]
    fn dates_are_read_as_node_reads_them() {
        let file = std::env::var("DATES_FILE").unwrap_or_default();
        let all: serde_json::Value = if file.is_empty() { crate::smartsheet::tests::GOLDEN["dates"].clone() } else { serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap() };
        let cases = all.as_array().unwrap();
        assert!(cases.len() > 100);
        let bad: Vec<String> = cases.iter().filter(|c| iso(c[0].as_str().unwrap()).as_deref() != c[1].as_str()).map(|c| format!("{:?}: node {} here {:?}", c[0].as_str().unwrap(), c[1], iso(c[0].as_str().unwrap()))).collect();
        assert!(bad.is_empty(), "{} differ, first ones:\n{}", bad.len(), bad.iter().take(40).cloned().collect::<Vec<_>>().join("\n"));
    }
}
