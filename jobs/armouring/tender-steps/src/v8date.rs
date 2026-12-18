//! `Date.parse(text)` of Node (V8's dateparser.cc) for text that is a date and nothing else, as whole days since 1970.
//! Written from V8's rules: an ISO form is tried first, and whatever it cannot read goes to the older, looser reader, which takes
//! numbers in any order, month names, and "-", "/", "." or blanks between them ("2026-12-1", " 2026-12-04", "4-Dec-26", "12/4/2026").
//! The process time zone is taken as UTC, as in the container: a date with no zone is local time in JavaScript.
//! shortcut: text with a time (":"), a time zone other than UT/UTC/GMT/Z, or a "T" is not read (None, where JavaScript may give a
//! time of day); the callers pass the first 10 characters of a date column, which hold no time. Upgrade if the ERP sends one.

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    /// value (of the first 9 significant digits) and the number of digits written
    Num(i64, usize),
    Word(String),
    Sym(char),
    Other,
    End,
}

fn blank(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn tokens(s: &str) -> Vec<Tok> {
    let c: Vec<char> = s.chars().collect();
    let (mut i, mut out) = (0, Vec::new());
    while i < c.len() {
        let ch = c[i];
        if ch.is_ascii_digit() {
            let start = i;
            let (mut n, mut sig) = (0i64, 0);
            while i < c.len() && c[i].is_ascii_digit() {
                if n != 0 || c[i] != '0' {
                    if sig < 9 {
                        n = n * 10 + c[i] as i64 - '0' as i64;
                    }
                    sig += 1;
                }
                i += 1;
            }
            out.push(Tok::Num(n, i - start));
        } else if matches!(ch, ':' | '-' | '+' | '.' | ')') {
            out.push(Tok::Sym(ch));
            i += 1;
        } else if ch >= 'A' && !blank(ch) {
            let start = i;
            while i < c.len() && c[i] >= 'A' && !blank(c[i]) {
                i += 1;
            }
            out.push(Tok::Word(c[start..i].iter().map(|x| x.to_ascii_lowercase()).collect()));
        } else if blank(ch) {
            while i < c.len() && blank(c[i]) {
                i += 1;
            }
            out.push(Tok::Other);
        } else if ch == '(' {
            let mut depth = 0;
            while i < c.len() {
                depth += match c[i] { '(' => 1, ')' => -1, _ => 0 };
                i += 1;
                if depth == 0 {
                    break;
                }
            }
            out.push(Tok::Other);
        } else {
            out.push(Tok::Other);
            i += 1;
        }
    }
    out
}

enum Word {
    Month(i64),
    /// a time zone name: true when it is UT, UTC, GMT or Z
    Zone(bool),
    /// anything else, am, pm and t included: a word that means nothing without a time
    Garbage,
}

fn keyword(w: &str) -> Word {
    const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let head: String = w.chars().take(3).collect();
    if let Some(m) = MONTHS.iter().position(|m| *m == head) {
        return Word::Month(m as i64 + 1);
    }
    match w {
        "ut" | "utc" | "z" | "gmt" => Word::Zone(true),
        "cdt" | "cst" | "edt" | "est" | "mdt" | "mst" | "pdt" | "pst" => Word::Zone(false),
        _ => Word::Garbage,
    }
}

#[derive(Default)]
struct Day {
    comp: Vec<i64>,
    month: Option<i64>,
    iso: bool,
}

impl Day {
    fn add(&mut self, n: i64) -> bool {
        self.comp.push(n);
        self.comp.len() <= 3
    }

    /// DayComposer::Write: (year, month, day), the month 1 to 12 and the day 1 to 31 whatever the month.
    fn write(mut self) -> Option<(i64, i64, i64)> {
        if self.comp.is_empty() {
            return None;
        }
        self.comp.resize(3, 1);
        let is_day = |x: i64| (1..=31).contains(&x);
        let c = &self.comp;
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

/// Days from 1970-01-01 to the first of the month (proleptic Gregorian).
fn days_to_month(year: i64, month: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

enum Es5 {
    Whole,
    /// the legacy reader goes on from this token, then the tokens after position `rest`
    Legacy(Tok, usize),
    Unread,
}

/// ParseES5DateTime, without the time part: "YYYY", "YYYY-MM", "YYYY-MM-DD" (also "+YYYYYY"), nothing after.
fn es5(t: &[Tok], day: &mut Day) -> Es5 {
    let at = |i: usize| t.get(i).cloned().unwrap_or(Tok::End);
    let mut i = match at(0) {
        Tok::Sym(s @ ('+' | '-')) => match at(1) {
            Tok::Num(year, 6) if !(s == '-' && year == 0) => {
                day.add(if s == '-' { -year } else { year });
                2
            }
            Tok::Num(_, 6) => return Es5::Legacy(at(0), 2),
            _ => return Es5::Legacy(at(0), 1),
        },
        Tok::Num(year, 4) => {
            day.add(year);
            1
        }
        other => return Es5::Legacy(other, 1),
    };
    if at(i) == Tok::Sym('-') {
        i += 1;
        match at(i) {
            Tok::Num(m, 2) if (1..=12).contains(&m) => day.add(m),
            other => return Es5::Legacy(other, i + 1),
        };
        i += 1;
        if at(i) == Tok::Sym('-') {
            i += 1;
            match at(i) {
                Tok::Num(d, 2) if (1..=31).contains(&d) => day.add(d),
                other => return Es5::Legacy(other, i + 1),
            };
            i += 1;
        }
    }
    match at(i) {
        Tok::End => Es5::Whole,
        Tok::Word(w) if w == "t" => Es5::Unread,
        other => Es5::Legacy(other, i + 1),
    }
}

/// `Date.parse(s) / 864e5` for a date-only text; None where JavaScript gives NaN (or a time of day, see the top).
pub fn date_days(s: &str) -> Option<i64> {
    let t = tokens(s);
    let mut day = Day::default();
    let (mut tok, mut next) = match es5(&t, &mut day) {
        Es5::Whole => {
            day.iso = true;
            (Tok::End, 0)
        }
        Es5::Legacy(tok, next) => (tok, next),
        Es5::Unread => return None,
    };
    let mut seen_number = !day.comp.is_empty();
    let at = |i: usize| t.get(i).cloned().unwrap_or(Tok::End);
    while tok != Tok::End {
        match &tok {
            Tok::Num(n, _) => {
                seen_number = true;
                if at(next) == Tok::Sym(':') {
                    return None;
                }
                if at(next) == Tok::Sym('.') {
                    next += 1;
                }
                if !day.add(*n) {
                    return None;
                }
                if at(next) == Tok::Sym('-') {
                    next += 1;
                }
            }
            Tok::Word(w) => match keyword(w) {
                Word::Month(m) => {
                    day.month = Some(m);
                    if at(next) == Tok::Sym('-') {
                        next += 1;
                    }
                }
                Word::Zone(utc) if seen_number => {
                    if !utc {
                        return None;
                    }
                }
                _ => {
                    if seen_number || matches!(at(next), Tok::Num(..)) {
                        return None;
                    }
                }
            },
            Tok::Sym('+' | '-') if seen_number => return None,
            Tok::Sym(')') if seen_number => return None,
            _ => {}
        }
        tok = at(next);
        next += 1;
    }
    let (year, month, d) = day.write()?;
    let days = days_to_month(year, month) + d - 1;
    (days.abs() <= 100_000_000).then_some(days)
}

#[cfg(test)]
mod tests {
    use super::date_days;
    use crate::{golden::{field, list, opt_str, str_of}, jsv::J};

    #[test]
    fn a_date_is_read_as_node_reads_it() {
        // golden: Date.parse(s) / 864e5 in UTC, for the shapes the ERP and its sheets might send
        for c in list("dateDays") {
            let s = str_of(field(c, "s"));
            match field(c, "days") {
                J::Num(n) => assert_eq!(date_days(s), Some(*n as i64), "{s:?}"),
                J::Null => assert_eq!(date_days(s), None, "{s:?}"),
                other => assert_eq!(opt_str(other), Some("fraction"), "{s:?}"),
            }
        }
    }
}
