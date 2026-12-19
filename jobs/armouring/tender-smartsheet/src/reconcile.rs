//! After every real Smartsheet refresh: a docket the app made from a mail is paired with the Smartsheet docket of the
//! same enquiry, and the lines of paired dockets get a note where the two propose different ERP items.
//! Rewritten from lib/tender/mail-ingest.ts (reconcileMailEnquiries, loadKnown, rowToThread), lib/tender/mail-match.ts
//! (buildIndex, partyOf and the "linked" rule of matchThread: the pairing uses no other) and lib/tender/item-propose.ts
//! (compareWithSmartsheet, explainDifference, attrs).

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use anyhow::Result;
use job_base::{js, json, say, Db, Value};
use regex::Regex;
use serde_json::Map;

/// JavaScript's \s.
const SPACE: &str = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

/// A regex written as the old code has it: JavaScript's \s is wider than Rust's, its \d and \b know ASCII only.
fn js_re(pattern: &str) -> Regex {
    Regex::new(&pattern.replace(r"\s", SPACE).replace(r"\d", "[0-9]").replace(r"\b", r"(?-u:\b)")).expect("regex")
}

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| js_re($pattern));
    };
}

// ---------------------------------------------------------------- mail-match.ts

/// Mail providers anyone can use: a shared domain says nothing about the party.
const PUBLIC_DOMAINS: [&str; 10] = ["gmail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "hotmail.com", "outlook.com", "rediffmail.com", "live.com", "icloud.com", "ymail.com"];

re!(REPLY_PREFIX, r"^(?:\s*(?:re|fw|fwd)\s*:\s*)+");
re!(NOT_WORD, r"[^a-z0-9]+");
re!(EMAIL, r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}");

/// normSubject: without reply/forward prefixes, punctuation and case: "RE: Fwd: RFQ - Cables!" -> "rfq cables".
pub fn norm_subject(s: &str) -> String {
    let lower = s.to_lowercase();
    js::trim(&NOT_WORD.replace_all(&REPLY_PREFIX.replace(&lower, ""), " ")).to_string()
}

/// emailsIn.
pub fn emails_in(s: &str) -> Vec<String> {
    EMAIL.find_iter(&s.to_lowercase()).map(|m| m.as_str().to_string()).collect()
}

/// ownDomain: the address's domain when it is a company's own, else "".
fn own_domain(email: &str) -> &str {
    let d = email.split('@').nth(1).unwrap_or("");
    if PUBLIC_DOMAINS.contains(&d) {
        ""
    } else {
        d
    }
}

/// `row.col ?? ''` as text.
fn text(row: &Value, col: &str) -> String {
    js::text(&row[col])
}

/// party -> how many enquiries, in the order first seen (a tie keeps that order, as JavaScript's sort does).
type Parties = Vec<(String, u32)>;

/// buildIndex, less the lookups only the "review" rules read.
pub struct Index<'a> {
    by_subject: HashMap<String, Vec<&'a Value>>,
    by_email: HashMap<String, Parties>,
    by_domain: HashMap<String, Parties>,
}

impl<'a> Index<'a> {
    /// `enquiries`: docket_no, email_subject, enquiry_from_email, party_name, enquiry_date of each known enquiry.
    pub fn new(enquiries: &'a [Value]) -> Self {
        let mut ix = Index { by_subject: HashMap::new(), by_email: HashMap::new(), by_domain: HashMap::new() };
        let count = |m: &mut HashMap<String, Parties>, k: &str, party: &str| {
            let list = m.entry(k.to_string()).or_default();
            match list.iter_mut().find(|(p, _)| p == party) {
                Some((_, n)) => *n += 1,
                None => list.push((party.to_string(), 1)),
            }
        };
        for e in enquiries {
            let subject = norm_subject(&text(e, "email_subject"));
            if subject.len() > 12 {
                ix.by_subject.entry(subject).or_default().push(e); // a very short subject ("rfq", "quotation") identifies nothing
            }
            let party = text(e, "party_name");
            let party = js::trim(&party);
            for em in emails_in(&text(e, "enquiry_from_email")) {
                if !party.is_empty() {
                    count(&mut ix.by_email, &em, party);
                }
                let d = own_domain(&em);
                if !d.is_empty() && !party.is_empty() {
                    count(&mut ix.by_domain, d, party);
                }
            }
        }
        ix
    }

    /// partyOf(email).party: the party of a sender from past enquiries, the address first, then the company domain;
    /// one party, or one party behind at least 80% of this sender's enquiries.
    fn party_of(&self, email: &str) -> Option<&str> {
        let list = self.by_email.get(email).or_else(|| self.by_domain.get(own_domain(email)))?;
        let mut ranked: Vec<&(String, u32)> = list.iter().collect();
        ranked.sort_by_key(|a| std::cmp::Reverse(a.1));
        let total: u32 = ranked.iter().map(|r| r.1).sum();
        (ranked.len() == 1 || ranked[0].1 as f64 / total as f64 >= 0.8).then_some(ranked[0].0.as_str())
    }

    /// matchThread(rowToThread(mail)) when it says "linked": the docket whose subject is the same and whose sender
    /// (address, company domain or party) is the same; the newest when several are.
    pub fn linked(&self, mail: &Value) -> Option<&'a str> {
        let (first_from_email, first_from) = (text(mail, "first_from_email"), text(mail, "first_from"));
        let mut senders: Vec<String> = Vec::new();
        for s in std::iter::once(first_from_email.clone()).chain(emails_in(&first_from)) {
            if !s.is_empty() && !senders.contains(&s) {
                senders.push(s);
            }
        }
        let domains: HashSet<&str> = senders.iter().map(|s| own_domain(s)).filter(|d| !d.is_empty()).collect();
        let party = self.party_of(&first_from_email);
        let same_sender = |e: &Value| emails_in(&text(e, "enquiry_from_email")).iter().any(|x| senders.contains(x) || domains.contains(own_domain(x))) || party.is_some_and(|p| e["party_name"].as_str().map(js::trim) == Some(p));
        let date = |e: &Value| text(e, "enquiry_date");
        let exact = self.by_subject.get(&norm_subject(&text(mail, "subject")))?.iter().copied().filter(|e| same_sender(e));
        exact.reduce(|a, b| if date(b) > date(a) { b } else { a })?["docket_no"].as_str()
    }
}

// ---------------------------------------------------------------- item-propose.ts

const CODE_NAMES: [&str; 29] = [
    "PANTHER", "RABBIT", "DOG", "ZEBRA", "MOOSE", "RACCOON", "RACOON", "COYOTE", "WEASEL", "SQUIRREL", "TARANTULA", "TARANTULLA", "WOLF", "LYNX", "GOAT", "DEER", "KUNDAH", "BERSIMIS", "ANT", "GNAT", "FLY", "WASP", "MINK", "FERRET", "GOPHER", "OTTER", "CAT",
    "HARE", "BEAR",
];
static CODE_NAME: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| CODE_NAMES.iter().map(|n| (*n, js_re(&format!(r"\b{n}\b")))).collect());

re!(CORES_SIZE, r"(\d+(?:\.5)?)\s*(?:C|CORE|CR)\b\s*(?:X|\*)?\s*(\d+(?:\.\d+)?)");
re!(CORES_X_SIZE, r"(\d+(?:\.5)?)\s*X\s*(\d+(?:\.\d+)?)\s*(?:SQ|MM|SQMM)");
re!(SIZE, r"(\d+(?:\.\d+)?)\s*(?:SQ\.?\s*MM|SQMM|MM2|SQR\s*MM|SQ\.? ?MM\.?)");
re!(KV, r"(\d+(?:\.\d+)?)\s*(?:/\s*\d+(?:\.\d+)?\s*)?K\.?V");
re!(KV_SECOND, r"/\s*(\d+(?:\.\d+)?)");
re!(COPPER, r"\bCU\b|COPPER|\bCU/");
re!(UNARMOURED, r"UN-?ARM|UNARD|UN ARM|UNARMOURED|UNARMORED");
re!(ARMOURED, r"\bARM|ARMOU?RED|\bARD\b|A2XWY|A2XFY");
re!(STRIP, r"STRIP|A2XFY");
re!(WIRE, r"WIRE|A2XWY");
re!(XLPE, r"XLPE|A2X|\b2X");
re!(PVC, r"PVC|\bAYY|\bYY\b");
re!(COVERED, r"COVER(ED)?\s*CONDUCTOR|\bCC\b|INSULATED CONDUCTOR");
re!(AAAC, r"AAAC|AAA\b|ALL ALUMINIUM ALLOY");
re!(AAC, r"\bAAC\b");
re!(AL59, r"AL-?59");
re!(AUTO, r"^auto:\s*");

/// attrs: what the description says, in the terms the ERP item names use. A thing it does not say has no key.
pub fn attrs(text: &str) -> Map<String, Value> {
    let t = format!(" {} ", text.to_uppercase().replace('×', "X"));
    let mut a = Map::new();
    let mut set = |k: &str, v: Value| a.insert(k.to_string(), v);
    let number = |s: &str| json!(js::num_str(js::to_number(s)));
    if let Some(m) = CORES_SIZE.captures(&t).or_else(|| CORES_X_SIZE.captures(&t)) {
        set("cores", number(&m[1]));
        set("size", number(&m[2]));
    } else if let Some(s) = SIZE.captures(&t) {
        set("size", number(&s[1]));
    }
    if let Some(kv) = KV.captures(&t) {
        set("kv", number(KV_SECOND.captures(&kv[0]).as_ref().map_or(&kv[1], |v| v.get(1).unwrap().as_str())));
    }
    if COPPER.is_match(&t) {
        set("cu", json!(true));
    }
    if UNARMOURED.is_match(&t) {
        set("arm", json!("unarm"));
    } else if ARMOURED.is_match(&t) {
        set("arm", json!("arm"));
    }
    if STRIP.is_match(&t) {
        set("armType", json!("strip"));
    } else if WIRE.is_match(&t) {
        set("armType", json!("wire"));
    }
    if XLPE.is_match(&t) {
        set("ins", json!("XLPE"));
    } else if PVC.is_match(&t) {
        set("ins", json!("PVC"));
    }
    if COVERED.is_match(&t) {
        set("family", json!("CC"));
    } else if t.contains("ACSR") {
        set("family", json!("ACSR"));
    } else if AAAC.is_match(&t) {
        set("family", json!("AAAC"));
    } else if AAC.is_match(&t) {
        set("family", json!("AAC"));
    }
    if AL59.is_match(&t) {
        set("al59", json!(true));
    }
    if let Some((name, _)) = CODE_NAME.iter().find(|(_, r)| r.is_match(&t)) {
        set("code", json!(name.replace("RACOON", "RACCOON").replace("TARANTULLA", "TARANTULA")));
    }
    a
}

/// `key`: upper case, letters and digits only.
fn key(s: &str) -> String {
    s.to_uppercase().chars().filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit()).collect()
}

const FIELDS: [(&str, &str); 10] =
    [("family", "conductor type"), ("code", "conductor code name"), ("al59", "AL-59"), ("cores", "cores"), ("size", "size"), ("kv", "voltage"), ("cu", "conductor metal"), ("arm", "armour"), ("armType", "armour type"), ("ins", "insulation")];

/// How FIELDS words one value. A key that is there is never false: `attrs` leaves out what the text does not say.
fn worded(k: &str, v: &Value) -> String {
    let s = js::text(v);
    match k {
        "al59" => "AL-59".into(),
        "cores" => format!("{s} core"),
        "size" => format!("{s} sq mm"),
        "kv" => format!("{s} kV"),
        "cu" => "copper".into(),
        "arm" => if s == "arm" { "armoured" } else { "unarmoured" }.into(),
        _ => s,
    }
}

/// explainDifference, given how often each item was used before for this text (`used_app`, `used_ss`): what the app
/// based its item on, where Smartsheet's item differs and which one the party's text supports.
pub fn explain(party_text: &str, app_item: &str, ss_item: &str, how_app: Option<&str>, utility: Option<&str>, used_app: u64, used_ss: u64) -> String {
    let first = |item: &str| attrs(item.split('@').next().unwrap_or(""));
    let (want, a, s) = (attrs(party_text), first(app_item), first(ss_item));
    let how = AUTO.replace(how_app.unwrap_or(""), "");
    let mut parts = vec![format!("App: {}.", if how.is_empty() { "proposed by a person" } else { &how })];
    let mut diffs = Vec::new();
    for (k, label) in FIELDS {
        let (av, sv) = (a.get(k), s.get(k));
        if av == sv {
            continue;
        }
        let show = |v: Option<&Value>| v.map_or("not stated".to_string(), |v| worded(k, v));
        let verdict = match want.get(k) {
            None => "the party's text does not say – Smartsheet may have followed the utility's usual practice or the spec".to_string(),
            Some(said) if Some(said) == av => format!("the party's text says {}, as the app", worded(k, said)),
            Some(said) if Some(said) == sv => format!("the party's text says {}, as Smartsheet – the app should be corrected", worded(k, said)),
            Some(said) => format!("the party's text says {}, neither matches", worded(k, said)),
        };
        diffs.push(format!("{label}: app {}, Smartsheet {} – {verdict}", show(av), show(sv)));
    }
    parts.push(if diffs.is_empty() { "Same construction in the names; the two are different ERP codes for it (check which code is current).".to_string() } else { format!("Differs on {}.", diffs.join("; ")) });
    if used_app > 0 || used_ss > 0 {
        let of = utility.filter(|u| !u.is_empty()).map(|u| format!(" ({u})")).unwrap_or_default();
        parts.push(format!("History for this item text{of}: app's item used {used_app} time(s), Smartsheet's {used_ss} time(s)."));
    }
    parts.join(" ")
}

/// `x.split('@').pop().trim().toUpperCase()`: the ERP code of "NAME @ CODE".
fn code(item: &str) -> String {
    js::trim(item.rsplit('@').next().unwrap_or("")).to_uppercase()
}

/// compareWithSmartsheet: the reason on every app line whose item differs from Smartsheet's for the same line of the
/// paired docket; the note is cleared where they agree.
async fn compare_with_smartsheet(db: &Db, app_docket: &Value) -> Result<()> {
    let rows = db
        .rows(
            "SELECT i.id::text AS id, i.party_item_name, i.propose_erp_item AS app, i.remarks_of_proposer AS how, s.propose_erp_item AS ss,
        coalesce(nullif(btrim(i.utility), ''), e.utility) AS utility
      FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no
      JOIN LATERAL (SELECT x.propose_erp_item FROM enquiry_item x WHERE x.docket_no = e.smartsheet_docket_no AND x.deleted_at IS NULL
                     AND upper(regexp_replace(coalesce(x.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g'))
                     ORDER BY x.id LIMIT 1) s ON true
     WHERE i.docket_no = $1 AND i.deleted_at IS NULL AND e.master = 'dashboard'",
            std::slice::from_ref(app_docket),
        )
        .await?;
    for r in rows {
        let (party_text, app, ss) = (text(&r, "party_item_name"), text(&r, "app"), text(&r, "ss"));
        let (app, ss) = (js::trim(&app), js::trim(&ss));
        let mut note = Value::Null;
        if !app.is_empty() && !ss.is_empty() && code(app) != code(ss) {
            let mut used = [0, 0];
            for (n, item) in used.iter_mut().zip([app, ss]) {
                let count = db
                    .rows(
                        "SELECT count(*) AS n FROM enquiry_item i JOIN enquiry x ON x.docket_no = i.docket_no AND x.deleted_at IS NULL
      WHERE i.deleted_at IS NULL AND upper(btrim(i.propose_erp_item)) = upper(btrim($1))
        AND upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = $2
        AND ($3::text IS NULL OR upper(btrim(coalesce(i.utility, x.utility, ''))) = upper(btrim($3)))",
                        &[json!(item), json!(key(&party_text)), r["utility"].clone()],
                    )
                    .await?;
                *n = count[0]["n"].as_u64().unwrap_or(0);
            }
            note = json!(explain(&party_text, app, ss, r["how"].as_str(), r["utility"].as_str(), used[0], used[1]));
        }
        db.exec("UPDATE enquiry_item SET proposal_compare_note = $2 WHERE id::text = $1", &[r["id"].clone(), note]).await?;
    }
    Ok(())
}

// ---------------------------------------------------------------- mail-ingest.ts

/// reconcileMailEnquiries: the app dockets it paired. Nothing is retired: both rows stay, to study the gaps.
pub async fn reconcile(db: &Db) -> Result<Vec<Value>> {
    let mails = db
        .rows(
            "SELECT m.thread_id, m.kind, m.matched_on, to_char(m.mail_date, 'YYYY-MM-DD HH24:MI:SS') AS mail_date, to_char(m.feed_updated, 'YYYY-MM-DD HH24:MI:SS') AS feed_updated,
  m.first_from, m.first_from_email, m.latest_from, m.to_details, m.cc_details, m.subject, m.company, m.msg_count, m.attach_names, m.attach_links, m.body, m.ocr_text, m.docket_no
      FROM enquiry_mail m JOIN enquiry e ON e.docket_no = m.docket_no AND e.deleted_at IS NULL AND e.master = 'dashboard'
      WHERE m.status = 'created' AND e.smartsheet_docket_no IS NULL",
            &[],
        )
        .await?;
    // a Smartsheet docket already paired with another app docket is not offered again
    let known = db
        .rows(
            "SELECT docket_no, email_subject, enquiry_from_email, party_name, enquiry_date::text AS enquiry_date FROM enquiry WHERE deleted_at IS NULL AND master = 'smartsheet' AND NOT EXISTS (SELECT 1 FROM enquiry a WHERE a.smartsheet_docket_no = enquiry.docket_no AND a.deleted_at IS NULL)",
            &[],
        )
        .await?;
    let ix = Index::new(&known);
    let (mut taken, mut paired) = (HashSet::new(), Vec::new());
    for m in &mails {
        let Some(docket) = ix.linked(m).filter(|d| taken.insert(d.to_string())) else { continue };
        db.begin().await?;
        let done: Result<u64> = async {
            db.exec("UPDATE enquiry SET smartsheet_docket_no = $2 WHERE docket_no = $1", &[m["docket_no"].clone(), json!(docket)]).await?;
            let changes = json!({ "smartsheet_docket_no": { "old": null, "new": docket } }).to_string();
            db.exec("INSERT INTO audit_log (actor, action, table_name, pk, changes) VALUES ($1, $2, $3, $4, $5::jsonb)", &[json!("mail-ingest"), json!("UPDATE"), json!("enquiry"), m["docket_no"].clone(), json!(changes)]).await
        }
        .await;
        if let Err(e) = done {
            db.rollback().await.ok();
            return Err(e);
        }
        db.commit().await?;
        paired.push(m["docket_no"].clone());
    }
    // the item check: refresh the reasons on paired app dockets of the last 45 days (Smartsheet lines keep changing during the run)
    let check: Result<()> = async {
        let recent = db
            .rows(
                "SELECT docket_no FROM enquiry WHERE master = 'dashboard' AND deleted_at IS NULL AND smartsheet_docket_no IS NOT NULL
        AND created_at > now() - interval '45 days'",
                &[],
            )
            .await?;
        for r in &recent {
            compare_with_smartsheet(db, &r["docket_no"]).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = check {
        say!("[MailIngest] item check:", crate::smartsheet::error_text(&e));
    }
    Ok(paired)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::smartsheet::tests::GOLDEN;

    #[test]
    fn mails_are_linked_alike() {
        let g = &GOLDEN["mailMatch"];
        for c in g["normSubject"].as_array().unwrap() {
            assert_eq!(norm_subject(c[0].as_str().unwrap()), c[1].as_str().unwrap());
        }
        for c in g["emailsIn"].as_array().unwrap() {
            assert_eq!(json!(emails_in(c[0].as_str().unwrap())), c[1]);
        }
        let known = g["known"].as_array().unwrap();
        let ix = Index::new(known);
        let cases = g["mails"].as_array().unwrap();
        assert!(cases.iter().filter(|c| !c[1].is_null()).count() >= 4);
        for c in cases {
            assert_eq!(json!(ix.linked(&c[0])), c[1], "mail {}", c[0]["thread_id"]);
        }
    }

    #[test]
    fn item_texts_are_read_and_explained_alike() {
        let cases = GOLDEN["attrs"].as_array().unwrap();
        assert!(cases.len() > 30);
        for c in cases {
            assert_eq!(Value::Object(attrs(c[0].as_str().unwrap())), c[1], "attrs({})", c[0]);
        }
        for c in GOLDEN["explain"].as_array().unwrap() {
            let a = &c[0];
            assert_eq!(explain(a[0].as_str().unwrap(), a[1].as_str().unwrap(), a[2].as_str().unwrap(), a[3].as_str(), a[4].as_str(), a[5].as_u64().unwrap(), a[6].as_u64().unwrap()), c[1].as_str().unwrap());
        }
    }
}
