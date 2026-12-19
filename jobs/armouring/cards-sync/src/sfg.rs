//! lib/cards/clone.ts: the SFG Data API read (readSfg, readSfgApi, apiTable) and Card 1's tables made from it
//! (withClone, doneOf, stageOf), with sizeText of lib/cards/build-drums.ts.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};

use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration as Span, NaiveDate, Utc};
use job_base::{dry, js, say};
use regex::Regex;
use url::Url;

use crate::{
    j::{slice16, J, JS_S},
    v8json,
};

/// What one read of the API gave (clone.ts `Clone`).
pub struct Sfg {
    /// The feed's load time as "yyyy-mm-dd hh:mm IST".
    pub pulled_at: String,
    pub feed: Vec<J>,
    pub inputs: Vec<J>,
    /// None = the answer has no `cfg` (undefined), which is not the same as null once something reads it.
    pub ed_cfg: Option<J>,
    pub ed_sums: Vec<J>,
    pub splits: J,
    pub bom: Vec<J>,
    pub bom_data: Vec<J>,
    pub rm_stock: Vec<J>,
}

/// One SFG line of an order (sources.ts `Tables["lines"]`).
pub struct Line {
    pub prod_order: String,
    pub fg_type: Option<String>,
    pub stage: String,
    pub sfg_code: String,
    pub sfg_item: String,
    pub net_qty: f64,
    pub done_qty: f64,
    pub balance: f64,
    pub scope: Option<&'static str>,
    pub sfg_bom: Option<String>,
    pub fg_item_code: Option<String>,
    pub contract_no: Option<String>,
    pub sfg_level4: Option<String>,
}

/// An order's date as JavaScript holds it: none, a day ("2026-11-05T00:00:00.000Z"), or a Date that is no date.
#[derive(Debug, PartialEq)]
pub enum Day {
    None,
    Invalid,
    On(String),
}

/// One order of the SFG pull (club.ts `SfgOrder`).
pub struct SfgOrder {
    pub prod_order: String,
    pub mc_no: Option<String>,
    pub order_date: Day,
    pub party: Option<String>,
    pub fg_item: Option<String>,
    pub approved: &'static str,
    pub fg_net: f64,
    pub fg_done: f64,
    /// An SFG line of the order has HOD Mukesh / Kamlesh (Kharagpur), CR-B-04.
    pub kgp_hod: bool,
}

/// sources.ts `Tables`. Rows that are only stored are kept as objects with the old code's field names, in its order.
pub struct Tables {
    pub drums: Vec<J>,
    pub lots: Vec<J>,
    pub orders: Vec<J>,
    pub lines: Vec<Line>,
    pub sfg_orders: Vec<SfgOrder>,
    pub bom: Vec<J>,
    pub rm: Vec<J>,
    pub men: Vec<J>,
}

const VIA: &str = "SFG clone";

impl Line {
    pub fn j(&self) -> J {
        let opt = |s: &Option<String>| J::opt(s);
        J::obj(vec![
            ("prodOrder", J::str(&self.prod_order)),
            ("fgType", opt(&self.fg_type)),
            ("stage", J::str(&self.stage)),
            ("sfgCode", J::str(&self.sfg_code)),
            ("sfgItem", J::str(&self.sfg_item)),
            ("netQty", J::Num(self.net_qty)),
            ("doneQty", J::Num(self.done_qty)),
            ("balance", J::Num(self.balance)),
            ("scope", self.scope.map_or(J::Null, J::str)),
            ("sfgBom", opt(&self.sfg_bom)),
            ("fgItemCode", opt(&self.fg_item_code)),
            ("contractNo", opt(&self.contract_no)),
            ("sfgLevel4", opt(&self.sfg_level4)),
        ])
    }
}

impl SfgOrder {
    pub fn j(&self) -> J {
        // JSON.stringify writes a Date that is no date as null
        let date = match &self.order_date {
            Day::On(d) => J::str(d),
            _ => J::Null,
        };
        J::obj(vec![
            ("prodOrder", J::str(&self.prod_order)),
            ("mcNo", J::opt(&self.mc_no)),
            ("orderDate", date),
            ("party", J::opt(&self.party)),
            ("fgItem", J::opt(&self.fg_item)),
            ("approved", J::str(self.approved)),
            ("fgNet", J::Num(self.fg_net)),
            ("fgDone", J::Num(self.fg_done)),
            ("kgpHod", J::Bool(self.kgp_hod)),
        ])
    }
}

impl Tables {
    /// The object the old code holds, key for key: `{ ...sheet, lines, sfgOrders, bom, drums, rm, via, lots, orders }`.
    pub fn j(&self) -> J {
        J::obj(vec![
            ("drums", J::Arr(self.drums.clone())),
            ("lots", J::Arr(self.lots.clone())),
            ("orders", J::Arr(self.orders.clone())),
            ("lines", J::Arr(self.lines.iter().map(Line::j).collect())),
            ("sfgOrders", J::Arr(self.sfg_orders.iter().map(SfgOrder::j).collect())),
            ("bom", J::Arr(self.bom.clone())),
            ("rm", J::Arr(self.rm.clone())),
            ("men", J::Arr(self.men.clone())),
            ("via", J::str(VIA)),
        ])
    }
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// What `fetch` says when a request does not get an answer.
fn failed(timeout: bool) -> anyhow::Error {
    anyhow!(if timeout { "The operation was aborted due to timeout" } else { "fetch failed" })
}

async fn get(url: Url, what: &str, secs: u64) -> Result<J> {
    let res = job_base::http().get(url).timeout(Duration::from_secs(secs)).send().await.map_err(|e| failed(e.is_timeout()))?;
    if !res.status().is_success() {
        bail!("SFG API {what}: HTTP {}", res.status().as_u16());
    }
    let body = res.bytes().await.map_err(|e| failed(e.is_timeout()))?;
    // Response.json() reads UTF-8 and drops a byte order mark
    v8json::parse(&String::from_utf8_lossy(body.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&body)))
}

const PAGE: usize = 100_000; // the API's largest page

/// clone.ts apiTable: every row of one table, page by page.
async fn api_table(base: &Url, table: &str) -> Result<Vec<J>> {
    let mut rows = Vec::new();
    for offset in (0..).step_by(PAGE) {
        let url = base.join(&format!("{table}?limit={PAGE}&offset={offset}")).map_err(|_| anyhow!("Invalid URL"))?;
        // `rows.push(...page)`: a text is spread into one row per character, anything else that is no list fails
        let (items, len) = match get(url, table, 120).await? {
            J::Arr(page) => (page.clone(), page.len()),
            J::Str(s) => (s.chars().map(|c| J::Str(c.to_string())).collect(), s.encode_utf16().count()),
            J::Null => bail!("page is not iterable (cannot read property null)"),
            _ => bail!("Spread syntax requires ...iterable[Symbol.iterator] to be a function"),
        };
        rows.extend(items);
        if len < PAGE {
            break;
        }
    }
    Ok(rows)
}

/// `new Date(text)` for the spellings a load time comes in; None is JavaScript's Invalid Date. Only the ISO and Postgres
/// spellings are read: V8's older parser also takes texts like "Dec 17 2026 10:52", "12/17/2026" and RFC 2822 dates, and
/// extended years ("+020000-01-01T00:00:00Z"); those come out as invalid here.
fn js_date(s: &str) -> Option<DateTime<Utc>> {
    static ISO: LazyLock<Regex> = LazyLock::new(|| {
        let d = r"(?-u:\d)";
        // year [-month [-day [Z | (T | spaces) hh:mm [:ss [.fraction]] [space] [zone]]]]
        Regex::new(&format!(r"^({d}{{4}})(?:-({d}{{2}})(?:-({d}{{2}})(?:([Zz])|([Tt]| +)({d}{{2}}):({d}{{2}})(?::({d}{{2}})(?:\.({d}+))?)?( ?)(Z|z|[+-]{d}{{1,2}}(?::?{d}{{2}})?)?)?)?)?$")).unwrap()
    });
    let m = ISO.captures(s)?;
    let n = |i: usize| m.get(i).map_or(0, |x| x.as_str().parse::<i64>().unwrap_or(0));
    let spaced = m.get(5).is_some_and(|x| x.as_str().starts_with(' '));
    // V8 takes any day up to 31 and lets a short month run over (30 Feb is 2 Mar); month 0 or 13, day 0 or 32 are no date
    let (month, day) = (if m.get(2).is_some() { n(2) } else { 1 }, if m.get(3).is_some() { n(3) } else { 1 });
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let date = NaiveDate::from_ymd_opt(n(1) as i32, month as u32, 1)? + Span::days(day - 1);
    if m.get(5).is_none() {
        return Some(date.and_hms_opt(0, 0, 0)?.and_utc());
    }
    let (hour, minute, second) = (n(6), n(7), n(8));
    let fraction = m.get(9).map_or("", |x| x.as_str());
    let ms: i64 = format!("{fraction:0<3}")[..3].parse().ok()?;
    // 24:00:00 is the end of the day, and nothing past it
    let end_of_day = hour == 24 && minute == 0 && second == 0 && ms == 0 && fraction.bytes().all(|b| b == b'0');
    if !(hour <= 23 || end_of_day) || minute > 59 || second > 59 {
        return None;
    }
    let (gap, zone) = (m.get(10).map_or("", |x| x.as_str()), m.get(11).map_or("", |x| x.as_str()));
    // with a T the zone is Z, +hh:mm or +hhmm, with no space before it; after a space V8's older parser also takes +hh and +h
    if !gap.is_empty() && (zone.is_empty() || !spaced) {
        return None;
    }
    let offset = match zone {
        "" | "Z" | "z" => 0,
        z => {
            if !spaced && !((z.len() == 5 && !z.contains(':')) || (z.len() == 6 && z.as_bytes()[3] == b':')) {
                return None;
            }
            let digits = z[1..].replace(':', "");
            let (h, mi) = if digits.len() <= 2 { (digits.as_str(), "0") } else { digits.split_at(digits.len() - 2) };
            let (h, mi) = (h.parse::<i64>().ok()?, mi.parse::<i64>().ok()?);
            if h > 23 || mi > 59 {
                return None;
            }
            (if z.starts_with('-') { -1 } else { 1 }) * (h * 60 + mi)
        }
    };
    let local = date.and_hms_milli_opt(0, 0, 0, 0)?.and_utc() + Span::milliseconds(((hour * 60 + minute) * 60 + second) * 1000 + ms);
    Some(local - Span::minutes(offset))
}

/// clone.ts istText: "2026-11-30T10:52:41.89+00:00" -> "2026-11-30 16:22 IST".
fn ist_text(loaded: &J) -> Result<String> {
    let at = match loaded {
        J::Num(ms) => DateTime::from_timestamp_millis(*ms as i64),
        J::Bool(b) => DateTime::from_timestamp_millis(i64::from(*b)),
        other => js_date(&other.string()),
    };
    let t = at.ok_or_else(|| anyhow!("Invalid time value"))? + Span::minutes(330);
    Ok(format!("{} IST", t.format("%Y-%m-%d %H:%M")))
}

/// clone.ts readSfg + readSfgApi. None when SFG_DATA_API_URL is not set.
pub async fn read() -> Result<Option<Sfg>> {
    let Some(url) = env("SFG_DATA_API_URL") else { return Ok(None) };
    let base = Url::parse(&if url.ends_with('/') { url } else { format!("{url}/") }).map_err(|_| anyhow!("Invalid URL"))?;
    // `new URL(path, base)` fails before any request when the base cannot take a path
    let join = |path: &str| base.join(path).map_err(|_| anyhow!("Invalid URL"));
    let (sync_url, ed_url, splits_url) = (join("api/scheduler/sfg-sync")?, join("ed-prod/sums")?, join("load-splits")?);
    if let Some(key) = env("SFG_DATA_API_KEY") {
        // The old code first asks the API to pull from SFG again. That changes another service, so a dry run leaves
        // it out. (The old script cannot: its dry run still sends this request.)
        if !dry() {
            let sent = job_base::http().post(sync_url).header("x-api-key", key).body("").timeout(Duration::from_secs(180)).send().await;
            match sent {
                Ok(r) if r.status().is_success() => {}
                Ok(r) => {
                    let status = r.status().as_u16();
                    match r.text().await {
                        Ok(body) => say!(format!("SFG API sync: HTTP {status} {}", slice16(&body, 200))),
                        Err(e) => say!("SFG API sync:", failed(e.is_timeout()).to_string()),
                    }
                }
                Err(e) => say!("SFG API sync:", failed(e.is_timeout()).to_string()),
            }
        }
    }
    // The old code sends these at once; here one after another, in its order.
    let index = get(base.clone(), "index", 30).await?;
    let ed = get(ed_url, "/ed-prod/sums", 120).await?;
    let splits = get(splits_url, "/load-splits", 120).await?;
    let (feed, inputs) = (api_table(&base, "feed").await?, api_table(&base, "input_api").await?);
    let (bom, bom_data, rm_stock) = (api_table(&base, "oracle_bom_rm_master").await?, api_table(&base, "load_bom_data").await?, api_table(&base, "oracle_rm_stock").await?);

    if ed == J::Null {
        bail!("Cannot read properties of null (reading 'sums')");
    }
    let J::Arr(ed_sums) = ed.get("sums") else { bail!("SFG ED sums or split lines came in an unknown shape: expected {{ cfg, sums }} and {{ splits }}") };
    if splits == J::Null {
        bail!("Cannot read properties of null (reading 'splits')");
    }
    // `typeof x !== "object"`: an object, a list or null passes; a missing key does not
    if !matches!(splits.field("splits"), Some(J::Obj(_) | J::Arr(_) | J::Null)) {
        bail!("SFG ED sums or split lines came in an unknown shape: expected {{ cfg, sums }} and {{ splits }}");
    }
    let tables = match &index {
        J::Null => bail!("Cannot read properties of null (reading 'tables')"),
        i => match i.field("tables") {
            Some(J::Arr(t)) => t,
            Some(J::Null) => bail!("Cannot read properties of null (reading 'find')"),
            None => bail!("Cannot read properties of undefined (reading 'find')"),
            Some(_) => bail!("index.tables.find is not a function"),
        },
    };
    let mut loaded = &J::Null;
    for x in tables {
        if *x == J::Null {
            bail!("Cannot read properties of null (reading 'table_name')");
        }
        if x.get("table_name").as_str() == Some("feed") {
            loaded = x.get("loaded_at");
            break;
        }
    }
    if !loaded.truthy() {
        bail!("SFG API lists no load time for feed");
    }
    Ok(Some(Sfg { pulled_at: ist_text(loaded)?, feed, inputs, ed_cfg: ed.field("cfg").cloned(), ed_sums: ed_sums.clone(), splits: splits.get("splits").clone(), bom, bom_data, rm_stock }))
}

fn ticked(v: &J) -> bool {
    ["1", "true"].contains(&v.text().to_lowercase().as_str())
}

/// clone.ts lineKey.
fn line_key(r: &J) -> String {
    format!("{}||{}||{}||{}", r.get("PORD_NO").text(), r.get("MC_NO").text(), r.get("SFG_BOM").text(), r.get("SFG_CODE").text())
}

/// clone.ts stageOf: SFG level 3, except finished cables and the semi-finished groups.
fn stage_of(l3: &str, l4: &str) -> String {
    match (l3, l4) {
        ("CABLES", _) => "FINISH",
        ("SEMI FINISHED", "CORE INSULATED HT") => "INSULATION",
        ("SEMI FINISHED", "CORE TAPPED") => "TAPING",
        ("SEMI FINISHED", l4) if l4.starts_with("LAYING") => "LAYING",
        ("SEMI FINISHED", l4) => l4,
        (l3, _) => l3,
    }
    .to_string()
}

/// clone.ts plantOf: Kamalesh / Mukesh = Kharagpur, anyone else or nobody = Poly Park.
fn plant_of(hod: &J) -> &'static str {
    static KGP_HOD: LazyLock<Regex> = LazyLock::new(|| Regex::new("KAM+A?LESH|MUKESH").unwrap());
    if KGP_HOD.is_match(&hod.text().to_uppercase()) {
        "KHARAGPUR"
    } else {
        "POLY PARK"
    }
}

/// withClone's `kgpHod` (CR-B-04): a line of the order has a Kharagpur HOD in its PD/Done record or in one of its split
/// parts. Read as `rows.some(...)` reads: line by line, the record before the splits, and the first hit stops it. The
/// errors are the ones JavaScript throws on splits of the wrong shape.
fn kgp_hod(rows: &[&J], c: &Sfg, inputs: &HashMap<String, &J>) -> Result<bool> {
    for r in rows {
        let k = line_key(r);
        if plant_of(inputs.get(&k).map_or(&J::Null, |x| x.get("hod"))) == "KHARAGPUR" {
            return Ok(true);
        }
        if c.splits == J::Null {
            bail!("Cannot read properties of null (reading '{k}')");
        }
        let parts = match c.splits.get(&k) {
            J::Null => &[][..],
            J::Arr(a) => a.as_slice(),
            _ => bail!("(c.splits[k] ?? []).some is not a function"),
        };
        for s in parts {
            if *s == J::Null {
                bail!("Cannot read properties of null (reading 'hod')");
            }
            if plant_of(s.get("hod")) == "KHARAGPUR" {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// clone.ts doneOf: manual done (split parts, the HOD's pending = 0, the Done tick, or the entered qty) plus the
/// Entry Dashboard qty when the line's HOD is at a plant where that is switched on. Sums run in the old code's order.
/// The errors are the ones JavaScript throws on an API answer of the wrong shape (no `cfg`, `splits` null, a split
/// entry that is no list or holds null).
fn done_of(r: &J, c: &Sfg, inputs: &HashMap<String, &J>, sums: &HashMap<&str, Vec<&J>>) -> Result<f64> {
    let k = line_key(r);
    let on = |hod: &J| -> Result<bool> {
        if hod.text().is_empty() {
            return Ok(false);
        }
        let plant = plant_of(hod);
        match &c.ed_cfg {
            None => bail!("Cannot read properties of undefined (reading '{plant}')"),
            Some(J::Null) => bail!("Cannot read properties of null (reading '{plant}')"),
            Some(cfg) => Ok(cfg.get(plant).truthy()),
        }
    };
    let ed: &[&J] = sums.get(k.as_str()).map_or(&[], Vec::as_slice);
    let ed_part = |p: f64| ed.iter().filter(|s| s.get("part").as_f64() == Some(p)).fold(0.0, |a, s| a + s.get("qty").num());
    if c.splits == J::Null {
        bail!("Cannot read properties of null (reading '{k}')");
    }
    // `parts.length` decides: a list with entries, a text, or an object with a `length` that is not 0 reach `reduce`
    let parts = match c.splits.get(&k) {
        J::Arr(a) => a.as_slice(),
        J::Str(s) if !s.is_empty() => bail!("parts.reduce is not a function"),
        o @ J::Obj(_) if o.get("length").truthy() => bail!("parts.reduce is not a function"),
        _ => &[],
    };
    if !parts.is_empty() {
        let mut total = 0.0;
        for (i, s) in parts.iter().enumerate() {
            if *s == J::Null {
                bail!("Cannot read properties of null (reading 'done')");
            }
            let manual = if ticked(s.get("done")) { s.get("qty").num() } else { s.get("pd").num() };
            let entry = if on(s.get("hod"))? { ed_part(i as f64 + 1.0) + if i == 0 { ed_part(0.0) } else { 0.0 } } else { 0.0 };
            total = total + manual + entry;
        }
        return Ok(total);
    }
    let rec = inputs.get(&k).copied().unwrap_or(&J::Null);
    let pend = r.get("SFG_REQUIRED_AG_BAL TO PRD FG");
    let net = r.get("SFG_NET_ORD_QTY").num();
    let base = if (!pend.text().is_empty() && pend.num() == 0.0) || ticked(rec.get("done")) { net } else { rec.get("prod_done").num() };
    Ok(base + if on(rec.get("hod"))? { ed.iter().fold(0.0, |a, s| a + s.get("qty").num()) } else { 0.0 })
}

/// build-drums.ts sizeText: "DRUM - 84 X 35 X 38 X 3 + EXTRA SEGMENT - RDSO" -> "84×35×38×3 + extra segment RDSO".
fn size_text(s: &str) -> String {
    static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("{JS_S}+")).unwrap());
    static DRUM: LazyLock<Regex> = LazyLock::new(|| Regex::new("^(?i-u:DRUM) -? ?").unwrap());
    static BY: LazyLock<Regex> = LazyLock::new(|| Regex::new(" (?i-u:X) ").unwrap());
    static EXTRA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\+ (?i-u:EXTRA SEGMENT)").unwrap());
    static RDSO: LazyLock<Regex> = LazyLock::new(|| Regex::new(" - (?i-u:RDSO)").unwrap());
    let s = SPACES.replace_all(s, " ");
    let s = DRUM.replace(js::trim(&s), "");
    let s = BY.replace_all(&s, "×");
    let s = EXTRA.replace(&s, "+ extra segment");
    RDSO.replace(&s, " RDSO").into_owned()
}

/// The date at the start of PORD_DATE, as `new Date(`${yyyy-mm-dd}T00:00:00Z`)` reads it.
fn order_day(s: &str) -> Day {
    static DAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^((?-u:\d){4})-((?-u:\d){2})-((?-u:\d){2})").unwrap());
    let Some(m) = DAY.captures(s) else { return Day::None };
    let (y, mo, d): (i32, u32, i64) = (m[1].parse().unwrap_or(0), m[2].parse().unwrap_or(0), m[3].parse().unwrap_or(0));
    // V8 takes any day up to 31 and lets a short month run over (30 Feb is 2 Mar); month 13 or day 32 is no date
    match NaiveDate::from_ymd_opt(y, mo, 1) {
        Some(first) if (1..=31).contains(&d) => Day::On(format!("{}T00:00:00.000Z", first + chrono::Duration::days(d - 1))),
        _ => Day::Invalid,
    }
}

fn some(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

/// clone.ts withClone, for the one case this job has: the sheets give men per shift (S4) and nothing else, so every
/// order line, BOM line, drum and RM stock row is the API's. Orders kept: every P7 order, every order with HOD Mukesh /
/// Kamlesh on a line (CR-B-04) and every order Club & Run lists (`club_orders`), while a line of it is still open (> 0.05).
pub fn with_clone(men: Vec<J>, c: &Sfg, club_orders: &HashSet<String>) -> Result<Tables> {
    let inputs: HashMap<String, &J> = c.inputs.iter().map(|x| (x.get("line_id").text(), x)).collect();
    // a null among the sums fails the first line that reads them (`s.lk`)
    let null_sum = c.ed_sums.contains(&J::Null);
    let mut sums: HashMap<&str, Vec<&J>> = HashMap::new();
    for s in &c.ed_sums {
        if let Some(lk) = s.get("lk").as_str() {
            sums.entry(lk).or_default().push(s);
        }
    }
    // Map.groupBy: orders in the order the feed first names them
    let mut by_order: Vec<(String, Vec<&J>)> = Vec::new();
    let mut order_at: HashMap<String, usize> = HashMap::new();
    for r in &c.feed {
        let o = r.get("PORD_NO").text();
        if o.is_empty() {
            continue;
        }
        let at = *order_at.entry(o.clone()).or_insert_with(|| {
            by_order.push((o, Vec::new()));
            by_order.len() - 1
        });
        by_order[at].1.push(r);
    }

    let (mut lines, mut sfg_orders) = (Vec::new(), Vec::new());
    for (o, rows) in &by_order {
        let kgp_hod = kgp_hod(rows, c, &inputs)?;
        if !o.starts_with("P7") && !kgp_hod && !club_orders.contains(o) {
            continue;
        }
        // the feed repeats a few lines: one per stage and item, the last one read, in the first one's place
        let mut ls: Vec<Line> = Vec::new();
        let mut line_at: HashMap<String, usize> = HashMap::new();
        for r in rows {
            let t = |col: &str| r.get(col).text();
            if null_sum {
                bail!("Cannot read properties of null (reading 'lk')");
            }
            let (net_qty, done_qty) = (r.get("SFG_NET_ORD_QTY").num(), done_of(r, c, &inputs, &sums)?);
            let l = Line {
                prod_order: o.clone(),
                fg_type: some(t("FG_LEVEL_4_NAME")),
                stage: stage_of(&t("SFG_LEVEL_3_NAME"), &t("SFG_LEVEL_4_NAME")),
                sfg_code: t("SFG_CODE"),
                sfg_item: t("SFG_NAME"),
                net_qty,
                done_qty,
                balance: net_qty - done_qty,
                scope: if o.starts_with("P7") { Some("Kharagpur") } else if o.starts_with("P1") { Some("Core for Poly Park (P1)") } else { None },
                sfg_bom: some(t("SFG_BOM")),
                fg_item_code: some(t("FGITEMCODE")).or_else(|| some(t("FG_ITEM_CODE"))),
                contract_no: some(t("CONTRACT_VRNO")).or_else(|| some(t("CONT_VRNO"))),
                sfg_level4: some(t("SFG_LEVEL_4_NAME")),
            };
            match line_at.get(&format!("{}|{}", l.stage, l.sfg_code)) {
                Some(&at) => ls[at] = l,
                None => {
                    line_at.insert(format!("{}|{}", l.stage, l.sfg_code), ls.len());
                    ls.push(l);
                }
            }
        }
        if !ls.iter().any(|l| l.balance > 0.05) {
            continue;
        }
        lines.extend(ls);
        let t = |col: &str| rows[0].get(col).text();
        sfg_orders.push(SfgOrder {
            prod_order: o.clone(),
            mc_no: some(t("MC_NO")),
            order_date: order_day(&t("PORD_DATE")),
            party: some(slice16(&t("ACC_NAME"), 28).into_owned()),
            fg_item: some(t("FG_ITEM_NAME")),
            approved: if t("APPROVE_STATUS") == "APPROVED" { "Yes" } else { "No" },
            fg_net: rows[0].get("FG_NET_ORDERQTY").num(),
            fg_done: rows[0].get("FG_PRODUCTION_QTY").num(),
            kgp_hod,
        });
    }

    let boms: HashSet<&str> = lines.iter().filter_map(|l| l.sfg_bom.as_deref()).collect();
    let bom = c
        .bom
        .iter()
        .filter(|r| boms.contains(r.get("BOM_ID").text().as_str()))
        .map(|r| J::obj(vec![("sfgBom", J::Str(r.get("BOM_ID").text())), ("lineNo", J::Num(r.get("SLNO").num())), ("materialCode", J::Str(r.get("BOM_ITEM_CODE").text())), ("material", J::Str(r.get("RM_NAME").text())), ("kgPerKm", J::Num(r.get("QTYUNIT").num()))]))
        .collect();

    // Drum: contract + FG item in BOM Data; the last row for a pair is the one used.
    let drum_of: HashMap<String, &J> = c.bom_data.iter().filter(|r| !r.get("drum_code").text().is_empty() && r.get("packing_leanth").num() > 0.0).map(|r| (format!("{}|{}", r.get("contract_no").text(), r.get("item_code").text()), r)).collect();
    // one line per order: the last that has both a contract and an FG item, in the place of the order's first
    let mut with_drum: Vec<&Line> = Vec::new();
    let mut drum_at: HashMap<&str, usize> = HashMap::new();
    for l in lines.iter().filter(|l| l.contract_no.is_some() && l.fg_item_code.is_some()) {
        match drum_at.get(l.prod_order.as_str()) {
            Some(&at) => with_drum[at] = l,
            None => {
                drum_at.insert(&l.prod_order, with_drum.len());
                with_drum.push(l);
            }
        }
    }
    let drums = with_drum
        .iter()
        .filter_map(|l| {
            let (contract, item) = (l.contract_no.as_deref()?, l.fg_item_code.as_deref()?);
            let r = drum_of.get(&format!("{contract}|{item}"))?;
            Some(J::obj(vec![("prodOrder", J::str(&l.prod_order)), ("contractNo", J::str(contract)), ("drumCode", J::Str(r.get("drum_code").text())), ("drumSize", J::Str(size_text(&r.get("drum_name").text()))), ("drumKm", J::Num(r.get("packing_leanth").num() / 1000.0))]))
        })
        .collect();

    // RM stock: the ERP balance alone.
    let rm = c.rm_stock.iter().map(|r| J::obj(vec![("itemCode", J::Str(r.get("ITEM_CODE").text())), ("item", J::Str(r.get("ITEM_NAME").text())), ("qtyForPlanning", J::Num(r.get("BALANCE_STOCK").num()))])).collect();

    Ok(Tables { drums, lots: Vec::new(), orders: Vec::new(), lines, sfg_orders, bom, rm, men })
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// The API answers of tests/a, as `read` would hold them.
    pub fn fixture() -> Sfg {
        let rows = |text: &str| match J::parse(text).unwrap() {
            J::Arr(a) => a,
            _ => panic!("not a list"),
        };
        let ed = J::parse(include_str!("../tests/a/ed-prod_sums.json")).unwrap();
        Sfg {
            pulled_at: "2026-12-17 14:27 IST".into(),
            feed: rows(include_str!("../tests/a/feed.json")),
            inputs: rows(include_str!("../tests/a/input_api.json")),
            ed_cfg: ed.field("cfg").cloned(),
            ed_sums: ed.get("sums").items().to_vec(),
            splits: J::parse(include_str!("../tests/a/load-splits.json")).unwrap().get("splits").clone(),
            bom: rows(include_str!("../tests/a/oracle_bom_rm_master.json")),
            bom_data: rows(include_str!("../tests/a/load_bom_data.json")),
            rm_stock: rows(include_str!("../tests/a/oracle_rm_stock.json")),
        }
    }

    pub fn fixture_tables() -> Tables {
        let grid: Vec<Vec<job_base::Value>> = serde_json::from_str(include_str!("../tests/a/s4.json")).unwrap();
        with_clone(crate::sync::parse_men(&grid), &fixture(), &HashSet::from(["P126Y-0006".to_string(), "P726Y-0010".to_string()])).unwrap()
    }

    // tests/a/with-clone.golden.json is JSON.stringify of the old withClone(parseSources(grids), clone, clubOrders)
    // on the same files (tests/golden.mjs makes it from the old image).
    #[test]
    fn tables_are_the_old_codes_to_the_byte() {
        assert_eq!(fixture_tables().j().stringify(), include_str!("../tests/a/with-clone.golden.json").trim_end());
    }

    // tests/dates.golden.json: [text, what `new Date(text).toISOString()` gave in the old image's node, or null]
    #[test]
    fn load_times_read_as_javascript_reads_them() {
        // V8's older parser takes these too (extended years, month names, slashes, one-digit parts, tabs, a leap-style +24
        // zone); no feed writes a load time like that and js_date does not read them
        let not_read = [
            "2026-12-", "+002026-12-17T10:52:41Z", "-000001-01-01T00:00:00Z", "+020000-01-01T00:00:00Z", "Dec 17 2026 10:52", "12/17/2026", "2026-12-17 10:52:41 GMT", "Thu, 17 Dec 2026 10:52:41 GMT",
            "2026/11/30", "2026-1-5", "2026-11-3", "0", "2026-11-30 10:52:41 ", "2026-11-30 10:52:41+24", "2026-11-30 10:52:41+2400", "2026-11-30\t10:52", "2026-11-30 10:52:41  +0530",
            "2026-11-30 1:52", "2026-11-30 10:5", "2026-11-30 10:52:4", "2026-1", "2026-1-", "2026-12-1",
        ];
        let golden: Vec<(String, Option<String>)> = serde_json::from_str(include_str!("../tests/dates.golden.json")).unwrap();
        assert!(golden.len() > 100);
        for (text, want) in golden.into_iter().filter(|(t, _)| !not_read.contains(&t.as_str())) {
            let got = js_date(&text).map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string());
            assert_eq!(got, want, "{text:?}");
        }
        assert_eq!(ist_text(&J::Bool(true)).unwrap(), "1970-01-01 05:30 IST");
        assert!(ist_text(&J::str("+020000-01-01T00:00:00Z")).is_err());
    }

    /// A server on a free port that answers each path with the text given for it (200), and 404 for any other.
    fn serve(routes: Vec<(&'static str, String)>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                let path = head.split(' ').nth(1).unwrap_or("/").split('?').next().unwrap_or("/").trim_start_matches('/').to_string();
                let (status, body) = routes.iter().find(|r| r.0 == path).map_or(("404 Not Found", String::new()), |r| ("200 OK", r.1.clone()));
                let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        url
    }

    // The words of each failure are what the old code stored in sync_runs.tab for the same answer (checked against it
    // with a fake API: the SFG clone rows of the Connectors page).
    #[tokio::test]
    async fn api_answers_of_the_wrong_kind_fail_with_javascripts_words() {
        let good = |name: &str| -> String {
            match name {
                "" => r#"{"tables":[{"table_name":"feed","loaded_at":"2026-12-17T12:50:00.1+00:00"}]}"#.into(),
                "ed-prod/sums" => include_str!("../tests/a/ed-prod_sums.json").into(),
                "load-splits" => include_str!("../tests/a/load-splits.json").into(),
                "feed" => include_str!("../tests/a/feed.json").into(),
                "input_api" => include_str!("../tests/a/input_api.json").into(),
                "oracle_bom_rm_master" => include_str!("../tests/a/oracle_bom_rm_master.json").into(),
                "load_bom_data" => include_str!("../tests/a/load_bom_data.json").into(),
                _ => include_str!("../tests/a/oracle_rm_stock.json").into(),
            }
        };
        let names = ["", "ed-prod/sums", "load-splits", "feed", "input_api", "oracle_bom_rm_master", "load_bom_data", "oracle_rm_stock"];
        let run = |change: Option<(&'static str, &str)>| {
            let routes = names.iter().map(|n| (*n, change.filter(|c| c.0 == *n).map_or_else(|| good(n), |c| c.1.to_string()))).collect();
            let url = serve(routes);
            async move {
                std::env::set_var("SFG_DATA_API_URL", &url);
                read().await.map(|c| c.unwrap()).map_err(|e| e.to_string())
            }
        };
        assert!(run(None).await.is_ok());
        let fails = |change: (&'static str, &str)| run(Some(change));
        assert_eq!(fails(("ed-prod/sums", "not json")).await.err().unwrap(), "Unexpected token 'o', \"not json\" is not valid JSON");
        assert_eq!(fails(("load-splits", "<html><body>Bad gateway</body></html>")).await.err().unwrap(), "Unexpected token '<', \"<html><bod\"... is not valid JSON");
        assert_eq!(fails(("feed", "")).await.err().unwrap(), "Unexpected end of JSON input");
        assert_eq!(fails(("input_api", "[{\"a\":1},")).await.err().unwrap(), "Unexpected end of JSON input");
        assert_eq!(fails(("oracle_rm_stock", "{\"a\":1}")).await.err().unwrap(), "Spread syntax requires ...iterable[Symbol.iterator] to be a function");
        assert_eq!(fails(("load_bom_data", "true")).await.err().unwrap(), "Spread syntax requires ...iterable[Symbol.iterator] to be a function");
        assert_eq!(fails(("oracle_rm_stock", "null")).await.err().unwrap(), "page is not iterable (cannot read property null)");
        assert_eq!(fails(("oracle_rm_stock", "\"abc\"")).await.unwrap().rm_stock, vec![J::str("a"), J::str("b"), J::str("c")]);
        assert_eq!(fails(("", "null")).await.err().unwrap(), "Cannot read properties of null (reading 'tables')");
        assert_eq!(fails(("", "5")).await.err().unwrap(), "Cannot read properties of undefined (reading 'find')");
        assert_eq!(fails(("", "{\"tables\":null}")).await.err().unwrap(), "Cannot read properties of null (reading 'find')");
        assert_eq!(fails(("", "{\"tables\":{}}")).await.err().unwrap(), "index.tables.find is not a function");
        assert_eq!(fails(("", "{\"tables\":[null]}")).await.err().unwrap(), "Cannot read properties of null (reading 'table_name')");
        assert_eq!(fails(("", "{\"tables\":[]}")).await.err().unwrap(), "SFG API lists no load time for feed");
        assert_eq!(fails(("", "{\"tables\":[{\"table_name\":\"feed\",\"loaded_at\":true}]}")).await.unwrap().pulled_at, "1970-01-01 05:30 IST");
        assert_eq!(fails(("load-splits", "{\"splits\":null}")).await.unwrap().splits, J::Null);
        assert_eq!(fails(("load-splits", "{}")).await.err().unwrap(), "SFG ED sums or split lines came in an unknown shape: expected { cfg, sums } and { splits }");
        assert!(fails(("ed-prod/sums", "{\"sums\":[]}")).await.unwrap().ed_cfg.is_none());
        assert_eq!(fails(("ed-prod/sums", "null")).await.err().unwrap(), "Cannot read properties of null (reading 'sums')");
        std::env::set_var("SFG_DATA_API_URL", "not a url");
        assert_eq!(read().await.err().unwrap().to_string(), "Invalid URL");
        std::env::set_var("SFG_DATA_API_URL", "localhost:8094");
        assert_eq!(read().await.err().unwrap().to_string(), "Invalid URL");
    }

    // tests/a/with-clone-errors.golden.json: [case, what the old withClone threw for it, or null] (tests/golden.mjs).
    #[test]
    fn answers_of_the_wrong_shape_fail_with_javascripts_words() {
        let run = |change: &dyn Fn(&mut Sfg)| {
            let mut c = fixture();
            change(&mut c);
            with_clone(Vec::new(), &c, &HashSet::new()).map(|_| ()).map_err(|e| e.to_string())
        };
        let text = |s: &str| J::parse(s).unwrap();
        let golden: Vec<(String, Option<String>)> = serde_json::from_str(include_str!("../tests/a/with-clone-errors.golden.json")).unwrap();
        assert!(golden.len() > 30);
        for (case, want) in golden {
            let got = match case.as_str() {
                "as is" => run(&|_| {}),
                "cfg undefined" => run(&|c| c.ed_cfg = None),
                "cfg null" => run(&|c| c.ed_cfg = Some(J::Null)),
                "cfg 5" => run(&|c| c.ed_cfg = Some(J::Num(5.0))),
                "null sum" => run(&|c| c.ed_sums.push(J::Null)),
                "splits null" => run(&|c| c.splits = J::Null),
                "splits list" => run(&|c| c.splits = text("[1,2]")),
                split => {
                    let (key, part) = split.strip_prefix("split ").unwrap().split_once(' ').unwrap();
                    run(&|c| c.splits = J::Obj(vec![(key.to_string(), text(part))]))
                }
            };
            assert_eq!(got.err(), want, "{case}");
        }
    }

    #[test]
    fn small_parts_follow_the_old_code() {
        assert_eq!(size_text("DRUM - 84 X 35 X 38 X 3 + EXTRA SEGMENT - RDSO"), "84×35×38×3 + extra segment RDSO");
        assert_eq!(size_text("drum 96  x 40 X  45 x 4 (500 m)"), "96×40×45×4 (500 m)");
        assert_eq!(size_text(" DRUM -72 X 30 x x 5 "), "72×30×x 5");
        assert_eq!([stage_of("CABLES", "x"), stage_of("SEMI FINISHED", "LAYING UP"), stage_of("SEMI FINISHED", "FILLER"), stage_of("INNER", "LAYING")], ["FINISH", "LAYING", "FILLER", "INNER"]);
        assert_eq!(order_day("2026-02-30 10:00"), Day::On("2026-03-02T00:00:00.000Z".into()));
        assert_eq!(order_day("2026-13-01"), Day::Invalid);
        assert_eq!(order_day("2026-12-32"), Day::Invalid);
        assert_eq!(order_day("5-Nov-26"), Day::None);
        let ist = |s: &str| ist_text(&J::str(s)).ok();
        assert_eq!(ist("2026-11-30T10:52:41.89+00:00").as_deref(), Some("2026-11-30 16:22 IST"));
        assert_eq!(ist("2026-11-30 10:52:41.89+00").as_deref(), Some("2026-11-30 16:22 IST"));
        assert_eq!(ist("2026-11-30T10:52:41+0530").as_deref(), Some("2026-11-30 10:52 IST"));
        assert_eq!(ist("2026-11-30T20:52:41").as_deref(), Some("2026-12-01 02:22 IST"));
        assert_eq!(ist("2026-11-30").as_deref(), Some("2026-11-30 05:30 IST"));
        assert_eq!(ist("2026-11-30T10:52Z").as_deref(), Some("2026-11-30 16:22 IST"));
        assert_eq!(ist("yesterday"), None);
        assert_eq!(ist("2026-11-30T10:52:41.89+00"), None);
    }
}
