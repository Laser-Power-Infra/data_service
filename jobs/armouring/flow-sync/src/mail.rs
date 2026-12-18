//! Enquiry mails as enquiry rows: keyword rules, no AI call. Reading is read only (gmail.readonly).
//! Rewritten from armouring-dashboard lib/flow/sources/enquiry-mail.ts and lib/mail/gmail.ts (readMail without files).

use std::collections::HashSet;

use job_base::{js, json, Value};
use regex::Regex;

use crate::parse::{company_sender, docket_in, other_business, rx, slice16, Row};

pub struct Mail {
    pub gmail_id: String,
    /// milliseconds since 1970
    pub received_at: i64,
    pub sender: String,
    pub subject: String,
    pub text: String,
    /// attachment file names
    pub files: Vec<String>,
}

/// Node's Buffer.from(text, "base64"): either alphabet, no padding needed, stops at "=".
fn b64(text: &str) -> Vec<u8> {
    let (mut out, mut acc, mut bits) = (Vec::with_capacity(text.len() * 3 / 4), 0u32, 0);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

rx!(TAG_OPEN, r"(?i)<(style|script)");
rx!(LINE_TAGS, r"(?i)<br\s*/?>|</p>|</div>|</tr>");
rx!(ANY_TAG, r"<[^>]+>");
rx!(BLANKS, r"[ \t]+");

/// HTML as plain text: style and script blocks dropped, line tags as line breaks, other tags as spaces.
pub fn strip(html: &str) -> String {
    // /<(style|script)[\s\S]*?<\/\1>/gi: Rust's regex has no back reference, so the closing tag is looked for by hand
    let (mut out, mut at) = (String::new(), 0);
    while let Some(m) = TAG_OPEN.captures_at(html, at) {
        let (open, name) = (m.get(0).unwrap(), m[1].to_ascii_lowercase());
        let close = format!("</{name}>");
        let rest = &html[open.end()..];
        match rest.to_ascii_lowercase().find(&close) {
            Some(i) => {
                out.push_str(&html[at..open.start()]);
                out.push(' ');
                at = open.end() + i + close.len();
            }
            None => {
                out.push_str(&html[at..open.start() + 1]);
                at = open.start() + 1;
            }
        }
    }
    out.push_str(&html[at..]);
    let t = LINE_TAGS.replace_all(&out, "\n");
    let t = ANY_TAG.replace_all(&t, " ");
    let t = t.replace("&nbsp;", " ").replace("&amp;", "&");
    BLANKS.replace_all(&t, " ").into_owned()
}

/// One Gmail message (format=full) as the mail the rule reads: headers, its text, its attachments' names.
pub fn mail_from_message(m: &Value) -> Mail {
    fn walk<'a>(p: &'a Value, parts: &mut Vec<&'a Value>) {
        if !p.is_object() {
            return;
        }
        parts.push(p);
        for c in p["parts"].as_array().into_iter().flatten() {
            walk(c, parts);
        }
    }
    let mut parts = Vec::new();
    walk(&m["payload"], &mut parts);
    let header = |name: &str| {
        let found = m["payload"]["headers"].as_array().into_iter().flatten().find(|h| h["name"].as_str().is_some_and(|n| n.to_lowercase() == name.to_lowercase()));
        found.and_then(|h| h["value"].as_str()).unwrap_or("").to_string()
    };
    let body = |mime: &str| -> Vec<String> {
        let wanted = |p: &&&Value| p["mimeType"] == mime && p["filename"].as_str().unwrap_or("").is_empty() && !p["body"]["data"].as_str().unwrap_or("").is_empty();
        parts.iter().filter(wanted).map(|p| String::from_utf8_lossy(&b64(p["body"]["data"].as_str().unwrap_or(""))).into_owned()).collect()
    };
    let plain = body("text/plain");
    let texts = if plain.is_empty() { body("text/html").iter().map(|h| strip(h)).collect() } else { plain };
    let subject = header("Subject");
    let received_at = match &m["internalDate"] {
        Value::Null => chrono::Utc::now().timestamp_millis(),
        v => crate::parse::number(v) as i64,
    };
    Mail {
        gmail_id: m["id"].as_str().unwrap_or("").to_string(),
        received_at,
        sender: header("From"),
        subject: if subject.is_empty() { "(no subject)".into() } else { subject },
        text: slice16(&texts.join("\n"), 20_000).to_string(),
        files: parts.iter().filter_map(|p| p["filename"].as_str().filter(|f| !f.is_empty()).map(str::to_owned)).collect(),
    }
}

rx!(ENQUIRY, r"(?i)\b(enquiry|enquiries|inquiry|rfq|request for (?:quotation|quote|offer|price)|quotation request|price (?:offer|bid|request)|techno[- ]commercial offer|offer (?:request|required)|tender|nit|bid no|e-?tender|gem/\d{4}|budgetary|requirement of|requirement for)\b");
rx!(PRODUCT, r"(?i)\b(cables?|conductors?|acsr|aaac|aac|htls|ab ?cables?|aerial bunched|xlpe|pvc (?:insulated|cable)|armou?red|un-?armou?red|covered conductor|service cable|control cable|signalling cable|power cable|lt cable|ht cable|\d+(?:\.\d+)?\s*(?:c|core)\s*x\s*\d+|\d+\s*sq\.?\s*mm|sqmm)\b");
rx!(OTHER_PRODUCT, r"(?i)\b(valve|actuator|transformer|switchgear|fencing|structure|pipe|civil work|epc|substation construction|meter|battery|dg set|lighting)\b");
rx!(QUOTE_NO, r"(?i)\bL[QTGBD]\d{2}[YO]-\d{5}\b");
rx!(GEM_REF, r"(?i)GEM/\d{4}/[A-Z]/\d+");
rx!(REPLY_PREFIX, r"(?i)^(\s*(re|fw|fwd|aw)\s*:\s*)+");
rx!(SPACES, r"\s+");
rx!(BUDGETARY, r"(?i)budgetary");
rx!(TENDER, r"(?i)\b(tender|nit|e-?tender|gem/\d{4}|bid no)\b");
rx!(PURCHASE, r"(?i)\b(purchase|requirement|rfq|request for (?:quotation|quote))\b");
rx!(DOMAIN, r"(?i)@([A-Za-z0-9.-]+\.[a-z]{2,})");
rx!(FREE_MAIL, r"^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|rediffmail|icloud|aol|proton(mail)?)\.");
rx!(REVERSE_AUCTION, r"(?i)reverse auction|\bra\b");
rx!(FIRM, r"(?i)\bfirm\b");
rx!(VARIABLE, r"(?i)\b(variable|pv|price variation)\b");

/// Subject without Re:/Fwd: prefixes and extra spaces, lower case: two mails of one thread compare equal.
pub fn subject_key(subject: &str) -> String {
    let t = REPLY_PREFIX.replace(subject, "");
    js::trim(&SPACES.replace_all(&t, " ")).to_lowercase()
}

/// What the store already holds, so a mail about an existing enquiry is held for a person.
#[derive(Default)]
pub struct Known {
    pub dockets: HashSet<String>,
    pub subjects: HashSet<String>,
    pub tender_refs: HashSet<String>,
}

/// The rule itself: ("enquiry" | "needs-human" | "skip", the enquiry row unless skipped).
pub fn classify(mail: &Mail, known: &Known) -> (&'static str, Option<Row>) {
    let sender = match company_sender(&json!(mail.sender)) {
        Some(s) if s != "external" => s,
        _ => return ("skip", None),
    };
    let files = mail.files.join(" ");
    let all = format!("{}\n{}\n{files}", mail.subject, slice16(&mail.text, 8000));
    if other_business(&format!("{} {files}", mail.subject)) || other_business(slice16(&mail.text, 2000)) || !ENQUIRY.is_match(&all) {
        return ("skip", None);
    }
    let upper = |r: &Regex| r.find(&all).map(|m| m.as_str().to_uppercase());
    let (tender_ref, quotation) = (upper(&GEM_REF), upper(&QUOTE_NO));
    let mut reasons = Vec::new();
    if let Some(d) = docket_in(&all) {
        reasons.push(format!("mentions docket {d}{}", if known.dockets.contains(&d) { " (already in the terminal)" } else { "" }));
    }
    if let Some(q) = &quotation {
        reasons.push(format!("mentions quotation {q}"));
    }
    if known.subjects.contains(&subject_key(&mail.subject)) {
        reasons.push("same subject as an existing enquiry".into());
    }
    if let Some(t) = tender_ref.as_ref().filter(|t| known.tender_refs.contains(*t)) {
        reasons.push(format!("tender {t} is already an enquiry"));
    }
    if !PRODUCT.is_match(&all) {
        reasons.push(if OTHER_PRODUCT.is_match(&all) { "names products that are not cables / conductors" } else { "no cable / conductor named" }.into());
    } else if OTHER_PRODUCT.is_match(&mail.subject) {
        reasons.push("subject also names non-cable products".into());
    }
    let kind = if BUDGETARY.is_match(&all) {
        Some("Budgetary")
    } else if TENDER.is_match(&all) {
        Some("Tender")
    } else if PURCHASE.is_match(&all) {
        Some("Purchase")
    } else {
        None
    };
    // the sender's domain when it is a business domain (never a free-mail address)
    let party = DOMAIN.captures(&mail.sender).map(|m| m[1].to_lowercase()).filter(|d| !FREE_MAIL.is_match(d));
    let received = chrono::DateTime::from_timestamp_millis(mail.received_at).map(js::iso).unwrap_or_default();
    let doubtful = !reasons.is_empty();
    let row = json!({
        "docketNo": format!("MAIL-{}", mail.gmail_id), // placeholder until the terminal gives the ENQ docket
        "enquiryDate": slice16(&received, 10),
        "party": party,
        "utility": null,
        "quotationNo": quotation,
        "contractNo": null,
        "lostOrScope": null,
        "quotationDate": null,
        "accountHolder": null,
        "allocatedTo": null,
        "status": if doubtful { "Waiting for a person" } else { "New (from mail)" },
        "emailId": sender,
        "emailSubject": mail.subject,
        "contactNo": null,
        "reverseAuction": REVERSE_AUCTION.is_match(&all).then_some(true),
        "cvaValue": null,
        "type": kind,
        "item": null,
        "tenderQty": null,
        "priceBasis": if FIRM.is_match(&all) { Some("FIRM") } else if VARIABLE.is_match(&all) { Some("VARIABLE") } else { None },
        "alRate": null,
        "cuRate": null,
        "tenderRefNo": tender_ref,
        "source": "mail",
        "needsHuman": doubtful,
        "needsHumanWhy": doubtful.then(|| reasons.join("; ")),
    });
    (if doubtful { "needs-human" } else { "enquiry" }, row.as_object().cloned())
}

rx!(LASER_MAILBOX, r"(?i)@laserpowerinfra\.com$");

/// The mailbox the job may read is an @laserpowerinfra.com one, never a personal one.
pub fn is_laser_mailbox(mailbox: &str) -> bool {
    LASER_MAILBOX.is_match(mailbox)
}

/// Gmail search words: mails from the company domain that look like enquiries. Narrow with FLOW_ENQUIRY_MAIL_QUERY.
pub const ENQUIRY_MAIL_QUERY: &str = "from:laserpowerinfra.com {enquiry inquiry RFQ tender quotation bid} -category:promotions";
