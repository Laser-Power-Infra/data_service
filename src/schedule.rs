//! The check for a script's time slot (scripts.schedule), in ofelia's syntax. The slot is display-only for now, but it is
//! meant to be written into ofelia's config later, so only three safe forms pass: 6 cron fields with seconds,
//! `@yearly|@monthly|@weekly|@daily|@midnight|@hourly`, or `@every <Go duration>`. "" means no slot.
//! (Not the `cron` crate: it rejects `@every` and numbers the days of the week differently.)

/// The six cron fields, as (name, lowest, highest). Day of week is 0 (Sunday) to 6.
const FIELDS: [(&str, u32, u32); 6] = [("second", 0, 59), ("minute", 0, 59), ("hour", 0, 23), ("day of month", 1, 31), ("month", 1, 12), ("day of week", 0, 6)];
const NAMED: [&str; 6] = ["@yearly", "@monthly", "@weekly", "@daily", "@midnight", "@hourly"];

pub fn valid(spec: &str) -> Result<(), String> {
    if spec.is_empty() {
        return Ok(());
    }
    if spec.len() > 64 || spec.chars().any(char::is_control) {
        return Err("a time slot has at most 64 characters and no control characters".into());
    }
    if let Some(rest) = spec.strip_prefix('@') {
        return match rest.strip_prefix("every ") {
            Some(d) => duration(d).map_err(|e| format!("{e} in {spec:?}: write @every like 1h, 1h30m or 90s")),
            None if NAMED.contains(&spec) => Ok(()),
            None => Err(format!("{spec:?} is not a time slot: use 6 cron fields, {}, or @every <duration>", NAMED.join(", "))),
        };
    }
    let parts: Vec<&str> = spec.split(' ').collect();
    if parts.len() != 6 {
        return Err("a cron time slot has 6 fields separated by single spaces: second minute hour day-of-month month day-of-week".into());
    }
    for (part, (name, lo, hi)) in parts.iter().zip(FIELDS) {
        field(part, lo, hi).map_err(|e| format!("the {name} field {part:?}: {e}"))?;
    }
    Ok(())
}

/// One cron field: comma-separated items, each `*`, `n`, `a-b`, with an optional `/step`.
fn field(text: &str, lo: u32, hi: u32) -> Result<(), String> {
    if !text.chars().all(|c| c.is_ascii_digit() || "*,/-".contains(c)) {
        return Err("only digits and * , / - are allowed".into());
    }
    for item in text.split(',') {
        let (range, step) = match item.split_once('/') {
            Some((r, s)) => (r, Some(s)),
            None => (item, None),
        };
        if let Some(s) = step {
            if s.parse::<u32>().map_or(true, |n| n == 0) {
                return Err("a step must be a number above 0".into());
            }
        }
        if range == "*" {
            continue;
        }
        let number = |n: &str| match n.parse::<u32>() {
            Ok(v) if (lo..=hi).contains(&v) => Ok(v),
            _ => Err(format!("{n:?} is not a number from {lo} to {hi}")),
        };
        match range.split_once('-') {
            Some((a, b)) => {
                if number(a)? > number(b)? {
                    return Err(format!("the range {range} runs backwards"));
                }
            }
            None => {
                number(range)?;
            }
        }
    }
    Ok(())
}

/// A Go duration such as 1h30m, 90s, 1.5h, 500ms: numbers (maybe with a point) each followed by a unit, above zero.
fn duration(text: &str) -> Result<(), String> {
    let mut rest = text.strip_prefix('+').unwrap_or(text);
    if rest.is_empty() {
        return Err("no duration".into());
    }
    let mut nanos = 0f64;
    while !rest.is_empty() {
        let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(rest.len());
        let (number, after) = rest.split_at(end);
        if !number.chars().any(|c| c.is_ascii_digit()) || number.matches('.').count() > 1 {
            return Err("bad number".into());
        }
        let unit_end = after.find(|c: char| c.is_ascii_digit() || c == '.').unwrap_or(after.len());
        let (unit, next) = after.split_at(unit_end);
        let per = match unit {
            "ns" => 1.0,
            "us" | "µs" | "μs" => 1e3,
            "ms" => 1e6,
            "s" => 1e9,
            "m" => 60e9,
            "h" => 3600e9,
            _ => return Err(format!("unknown unit {unit:?} (use ns, us, ms, s, m or h)")),
        };
        nanos += number.parse::<f64>().map_err(|_| "bad number".to_string())? * per;
        rest = next;
    }
    if nanos <= 0.0 {
        return Err("the duration must be above zero".into());
    }
    if nanos >= i64::MAX as f64 {
        return Err("the duration is too long".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn good_slots_pass() {
        for s in [
            "",
            "0 45 7,11,16 * * *",
            "0 0 0 1 1 0",
            "*/5 */10 0-12/2 1-31 1-12 0-6",
            "59 59 23 31 12 6",
            "@yearly",
            "@monthly",
            "@weekly",
            "@daily",
            "@midnight",
            "@hourly",
            "@every 1h",
            "@every 1h30m",
            "@every 90s",
            "@every 1.5h",
            "@every 500ms",
            "@every 100ns",
            "@every 2µs",
            "@every 1h0m5s",
        ] {
            assert_eq!(valid(s), Ok(()), "{s:?} should pass");
        }
    }

    #[test]
    fn bad_slots_are_refused() {
        let too_long = format!("@every {}h", "1".repeat(60));
        for s in [
            "* * * * *",                // 5 fields: ofelia wants seconds
            "* * * * * * *",            // 7 fields
            "0 0 0 * * 7",              // day of week is 0-6
            "60 0 0 * * *",             // second
            "0 60 0 * * *",             // minute
            "0 0 24 * * *",             // hour
            "0 0 0 0 * *",              // day of month starts at 1
            "0 0 0 32 * *",             // day of month
            "0 0 0 * 0 *",              // month starts at 1
            "0 0 0 * 13 *",             // month
            "0 0 0 * * MON",            // names
            "0 0 0 * * ?",              // ?
            "0 0  0 * * *",             // double space: an empty field
            " 0 0 0 * * *",             // leading space
            "0 0 0 * * *\n@every 1h",   // newline injection
            "0 0 0 * * *\n",            // trailing newline
            "@every 1h\n[job-run \"x\"]",
            "0 0 0 * * *\r",
            "0 0 0 * * *\t",
            "*/0 * * * * *",            // step 0
            "5-1 * * * * *",            // backwards range
            "1- * * * * *",
            "-1 * * * * *",
            ", * * * * *",
            "@reboot",
            "@Daily",
            "@daily ",
            "@every",
            "@every ",
            "@every 0s",
            "@every 0",
            "@every 1",                 // no unit
            "@every h",
            "@every 1d",                // Go has no day unit
            "@every -1h",
            "@every 1h 30m",
            "@every 1..5s",
            "@every .",
            "@every 99999999999999h",   // overflows Go's Duration
            "@every 1h;rm",
            &too_long,
            &"x".repeat(65),
        ] {
            assert!(valid(s).is_err(), "{s:?} should be refused");
        }
    }
}
