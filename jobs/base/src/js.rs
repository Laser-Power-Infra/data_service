//! JavaScript's own rules for numbers, text and dates, where Rust's differ. A rewrite must give the same values as
//! the script it replaces, so use these wherever the old code used Number(), Math.round, String(n), toISOString...

use chrono::{DateTime, NaiveDate, SecondsFormat, Utc};
use serde_json::Value;

/// `Number(s)`: surrounding spaces ignored, "" is 0, anything not wholly a number is NaN.
pub fn to_number(s: &str) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let hex = |p: &str, radix| t.strip_prefix(p).or_else(|| t.strip_prefix(&p.to_uppercase())).map(|d| i64::from_str_radix(d, radix).map(|n| n as f64).unwrap_or(f64::NAN));
    if let Some(n) = hex("0x", 16).or_else(|| hex("0b", 2)).or_else(|| hex("0o", 8)) {
        return n;
    }
    match t {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        // Rust also accepts "inf", "nan" and "infinity", which JavaScript does not.
        _ if t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) => t.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// `Number(v)` for a JSON value: null is 0, true is 1, text as `to_number`, a list or object is NaN.
pub fn number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => *b as u8 as f64,
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => to_number(s),
        _ => f64::NAN,
    }
}

/// The jobs' usual `num`: `Number(v)` when finite, else 0 (null and undefined are 0 too).
pub fn num(v: Option<&str>) -> f64 {
    let n = v.map(to_number).unwrap_or(f64::NAN);
    if n.is_finite() {
        n
    } else {
        0.0
    }
}

/// What JavaScript's trim, \s and Number() call white space: Unicode spaces, line ends and the byte-order mark.
pub fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `s.trim()`.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// `parseFloat(s)`: the longest number at the start, NaN when there is none.
pub fn parse_float(s: &str) -> f64 {
    let t = s.trim_start();
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    if t[i..].starts_with("Infinity") {
        return if b[0] == b'-' { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    let digits = |mut j: usize| {
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        j
    };
    let int_end = digits(i);
    let mut end = int_end;
    if end < b.len() && b[end] == b'.' {
        let frac_end = digits(end + 1);
        if frac_end > end + 1 || int_end > i {
            end = frac_end;
        }
    }
    if end == i || (end == i + 1 && b[i] == b'.') {
        return f64::NAN;
    }
    if end < b.len() && (b[end] == b'e' || b[end] == b'E') {
        let mut j = end + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let exp_end = digits(j);
        if exp_end > j {
            end = exp_end;
        }
    }
    t[..end].parse().unwrap_or(f64::NAN)
}

/// `parseInt(s, 10)`: the leading whole number, NaN when there is none.
pub fn parse_int(s: &str) -> f64 {
    let t = s.trim_start();
    let neg = t.starts_with('-');
    let d = t.strip_prefix(['+', '-']).unwrap_or(t);
    let n = d.bytes().take_while(u8::is_ascii_digit).count();
    if n == 0 {
        return f64::NAN;
    }
    let v: f64 = d[..n].parse().unwrap_or(f64::NAN);
    if neg {
        -v
    } else {
        v
    }
}

/// `Math.round(x)`: a half goes up, also below zero (-2.5 is -2). Rust's `round` sends it away from zero.
/// Taken from the floor, as V8 does: `x + 0.5` would itself round (0.49999999999999994 -> 1, odd numbers above 2^52 -> +1).
/// A zero comes back as +0, which is all JSON and String() show of it.
pub fn round(x: f64) -> f64 {
    let r = x.floor();
    if x - r >= 0.5 {
        r + 1.0
    } else {
        r + 0.0
    }
}

/// `String(n)` and template text: 2 not 2.0, 1e21 and 1e-7 in JavaScript's spelling.
pub fn num_str(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    let a = x.abs();
    if (1e-6..1e21).contains(&a) {
        return if x.fract() == 0.0 && a < 1e15 { format!("{}", x as i64) } else { format!("{x}") };
    }
    // Rust writes 1e21 as "1e21" and 1.5e-7 as "1.5e-7" with {:e}; JavaScript adds a plus sign to a positive exponent.
    let s = format!("{x:e}");
    match s.split_once('e') {
        Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
        _ => s,
    }
}

/// `x.toFixed(digits)`: the exact value of the double decides, and only an exact tie goes away from zero
/// (Rust's `{:.N}` sends an exact tie to the even digit; multiplying by 10^N first would invent ties, as 2.675 * 100 does).
pub fn to_fixed(x: f64, digits: usize) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.abs() >= 1e21 || x.is_infinite() {
        return num_str(x);
    }
    let a = x.abs();
    // The double's exact decimal expansion, 25 digits past the ones asked for: a tie reads 5 and then only zeros.
    let long = format!("{a:.*}", digits + 25);
    let tail = &long[long.len() - 25..];
    let tie = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    let body = format!("{:.*}", digits, if tie { a.next_up() } else { a });
    if x < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

/// `new Date().toISOString()`.
pub fn now_iso() -> String {
    iso(Utc::now())
}

/// `date.toISOString()`: always UTC, always three decimals, "Z" at the end.
pub fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A date or time as Postgres gives it in JSON ("2026-12-17", "2026-12-17T10:00:00.5+00:00") as JavaScript prints it.
/// None when the text is neither.
pub fn iso_from_db(s: &str) -> Option<String> {
    if let Ok(t) = DateTime::parse_from_rfc3339(s) {
        return Some(iso(t.with_timezone(&Utc)));
    }
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(format!("{d}T00:00:00.000Z"));
    }
    // timestamp without time zone: Prisma reads it as UTC
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f").ok().map(|n| iso(n.and_utc()))
}

/// `new Date(`${day}T00:00:00Z`)` as it is stored: "2026-12-17" -> "2026-12-17T00:00:00.000Z". None when not a real day.
pub fn day_iso(day: &str) -> Option<String> {
    NaiveDate::parse_from_str(day.get(..10)?, "%Y-%m-%d").ok().map(|d| format!("{d}T00:00:00.000Z"))
}

/// Today in India ("2026-12-17"): `new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })`.
pub fn today_ist() -> String {
    (Utc::now() + chrono::Duration::minutes(330)).format("%Y-%m-%d").to_string()
}

/// A Google Sheets serial number (days since 30-Dec-1899) as a day, "2026-12-17". None when out of range.
pub fn sheet_day(serial: f64) -> Option<String> {
    let d = NaiveDate::from_ymd_opt(1899, 12, 30)?.checked_add_signed(chrono::Duration::days(serial.floor() as i64))?;
    Some(d.to_string())
}

/// `String(v ?? "")` for a JSON value: text as it is, a number as JavaScript prints it, null as "".
pub fn text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map(num_str).unwrap_or_default(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_follow_javascript() {
        assert_eq!(to_number(" 12.50 "), 12.5);
        assert_eq!(to_number(""), 0.0);
        assert!(to_number("12 kg").is_nan());
        assert!(to_number("nan").is_nan() && to_number("inf").is_nan());
        assert_eq!(to_number("0x1f"), 31.0);
        assert_eq!(num(None), 0.0);
        assert_eq!(num(Some("abc")), 0.0);
        assert_eq!(parse_float("12.5 kg"), 12.5);
        assert_eq!(parse_float(".5"), 0.5);
        assert!(parse_float("kg").is_nan());
        assert_eq!(parse_int("08 DRUM"), 8.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(round(4503599627370497.0), 4503599627370497.0); // 2^52 + 1
        assert_eq!(round(-0.3).to_bits(), 0f64.to_bits());
        assert!(round(f64::NAN).is_nan());
        assert_eq!(round(f64::NEG_INFINITY), f64::NEG_INFINITY);
        assert_eq!(num_str(2.0), "2");
        assert_eq!(num_str(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(num_str(1e21), "1e+21");
        assert_eq!(num_str(1.5e-7), "1.5e-7");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(1.005, 2), "1.00"); // 1.005 is really 1.00499..., in JavaScript too
        assert_eq!(to_fixed(2.675, 2), "2.67"); // 2.675 is really 2.67499999999999982...
        assert_eq!(to_fixed(0.125, 2), "0.13"); // an exact tie goes up, not to the even digit
        assert_eq!(to_fixed(-2.5, 0), "-3");
        assert_eq!(to_fixed(-0.0001, 2), "-0.00");
        assert_eq!(to_fixed(-0.0, 2), "0.00");
        assert_eq!(to_fixed(1234.5678, 1), "1234.6");
        assert_eq!(to_fixed(1e21, 2), "1e+21");
    }

    #[test]
    fn dates_follow_javascript() {
        assert_eq!(iso_from_db("2026-12-17").unwrap(), "2026-12-17T00:00:00.000Z");
        assert_eq!(iso_from_db("2026-12-17T10:00:00.5+05:30").unwrap(), "2026-12-17T04:30:00.500Z");
        assert_eq!(day_iso("2026-12-17 10:00").unwrap(), "2026-12-17T00:00:00.000Z");
        assert_eq!(day_iso("2026-13-40"), None);
        assert_eq!(sheet_day(25569.0).unwrap(), "1970-01-01");
        assert_eq!(sheet_day(46373.9).unwrap(), "2026-12-17");
    }
}
