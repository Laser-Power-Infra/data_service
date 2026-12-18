//! The Capital Goods Vendor Master's tabs -> the rows of schema khg, and their load in one transaction.
//! Rewritten from lib/khg/sync.ts (planLoad, syncCapitalGoods).

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use anyhow::Result;
use job_base::{js, json, Db};
use regex::Regex;

use crate::json::J;
use crate::parse::{self as p, re, starts_ci, text_of};
use crate::{obj, Grid};

type Row = Vec<String>;

/// A tab's rows under its header that hold anything at all.
fn body(g: Option<&Grid>) -> Vec<&Row> {
    g.map(|g| g.rows.iter().skip(1).filter(|r| r.iter().any(|c| !js::trim(c).is_empty())).collect()).unwrap_or_default()
}

/// Where a header stands, whatever its case; None when the tab has no such column.
fn col(g: Option<&Grid>, name: &str) -> Option<usize> {
    g?.rows.first()?.iter().position(|h| js::trim(h).to_lowercase() == name.to_lowercase())
}

/// `r[i]`: None when the row ends before it (or the column is not in the tab).
fn at<'a>(r: &'a Row, i: impl Into<Option<usize>>) -> Option<&'a str> {
    i.into().and_then(|i| r.get(i)).map(String::as_str)
}

/// The cell of the column a tab's header names.
fn cell<'a>(g: Option<&Grid>, r: &'a Row, name: &str) -> Option<&'a str> {
    at(r, col(g, name))
}

pub struct LoadPlan {
    pub categories: Vec<String>,
    pub vendors: Vec<J>,
    pub listings: Vec<J>,
    pub engineers: Vec<J>,
    pub mails: Vec<J>,
    pub rfq_names: Vec<String>,
    pub sites: Vec<J>,
    pub rfq: Vec<J>,
    pub prices: Vec<J>,
    pub quotations: Vec<J>,
    pub signatures: Vec<J>,
    pub pending: Vec<J>,
    pub checklist: Vec<J>,
    pub calls: Vec<J>,
    pub alerts: Vec<J>,
    /// why -> how many rows
    pub skipped: J,
}

static RFQ: LazyLock<Regex> = LazyLock::new(|| re(r"^RFQ{S}*[–-]{S}*"));
static P_NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"^P[0-9]+$"));
static G_R_ID: LazyLock<Regex> = LazyLock::new(|| re(r"^[GR][0-9]+$"));

/// The sheet's tabs -> the rows to load, and what was skipped and why.
pub fn plan_load(grids: &[Grid]) -> LoadPlan {
    // a tab named twice: the last one is read, as with `new Map`
    let by = |tab: &str| grids.iter().rev().find(|g| g.tab == tab);
    let mut skipped = J::Obj(vec![]);

    // Vendors: one row per company over every vendor tab (first non-blank value of each field wins), one listing per tab.
    let mut vendors: Vec<J> = Vec::new();
    let mut vendor_at: HashMap<String, usize> = HashMap::new();
    let (mut listings, mut categories) = (Vec::new(), Vec::new());
    for g in grids.iter().filter(|g| p::is_vendor_tab(&g.tab)) {
        categories.push(g.tab.clone());
        let headers = g.rows.first().cloned().unwrap_or_default();
        let mut seen = HashSet::new();
        for row in body(Some(g)) {
            let Some(v) = p::vendor_row(&headers, row) else {
                skipped.count("vendor row without a company");
                continue;
            };
            if v.phone_refused {
                skipped.count("IndiaMART call-forward phone not stored (kept in the listing's columns)");
            }
            let key = p::company_key(&v.company);
            if !seen.insert(key.clone()) {
                skipped.count("same company twice in one vendor tab");
                continue;
            }
            let full = obj! { "company": v.company, "city": v.city, "state": v.state, "country": v.country, "phone": v.phone, "email": v.email, "website": v.website,
            "contact_person": v.contact_person, "address": v.address, "source_url": v.source_url, "found_via": v.found_via, "added_by": v.added_by };
            match vendor_at.get(&key) {
                None => {
                    vendor_at.insert(key.clone(), vendors.len());
                    vendors.push(full);
                }
                Some(&i) => {
                    let J::Obj(fields) = full else { unreachable!() };
                    for (k, new) in fields {
                        let empty = matches!(vendors[i].get(&k), J::Null) || vendors[i].get(&k).str() == Some("");
                        if empty && new.str().is_some_and(|s| !s.is_empty()) {
                            vendors[i].set(&k, new);
                        }
                    }
                }
            }
            listings.push(obj! { "key": key, "tab": g.tab.clone(), "sno": v.sno, "what_they_make": v.what_they_make, "priority": v.priority, "status": v.status, "remarks": v.remarks, "attrs": v.attrs, "added_by": v.added_by });
        }
    }

    let eng = by("Extruder Service Engineers");
    let engineers = body(eng)
        .into_iter()
        .filter(|r| text_of(cell(eng, r, "Name")).is_some())
        .map(|r| {
            obj! {
                "name": text_of(cell(eng, r, "Name")), "city": text_of(cell(eng, r, "City")), "state": text_of(cell(eng, r, "State")), "last_company": text_of(cell(eng, r, "Current / last company")),
                "skills": text_of(cell(eng, r, "Skills – extruder related (as stated by them)")), "experience": text_of(cell(eng, r, "Experience")), "phone": p::phone_of(cell(eng, r, "Phone")),
                "email": text_of(cell(eng, r, "Email")), "profile_url": text_of(cell(eng, r, "Source / profile link")), "fit": text_of(cell(eng, r, "Fit for our CCV extruder job")),
                "remarks": text_of(cell(eng, r, "Remarks")), "added_by": p::added_by(cell(eng, r, "Added by")),
            }
        })
        .collect();

    // Mail Log (written by n8n only). The Gmail thread id is the key; a repeated thread keeps its first row.
    let ml = by("Mail Log");
    let reply_col = ml.and_then(|g| g.rows.first()).and_then(|h| h.iter().rposition(|h| js::trim(h) == "Date & time"));
    let mut threads: HashSet<String> = HashSet::new();
    let (mut mails, mut rfq_names) = (Vec::new(), Vec::<String>::new());
    for r in body(ml) {
        let (Some(company), Some(sent_to), Some(mail_type)) = (text_of(cell(ml, r, "Company")), text_of(cell(ml, r, "Sent to")), text_of(cell(ml, r, "Mail type"))) else {
            skipped.count("Mail Log row without company, address or mail type");
            continue;
        };
        let tid = text_of(cell(ml, r, "Gmail thread ID"));
        if let Some(t) = &tid {
            if !threads.insert(t.clone()) {
                skipped.count("Mail Log row repeating a thread id (first row kept)");
                continue;
            }
        }
        let (reply_status, replied_at) = p::reply_of(cell(ml, r, "Reply status"));
        if RFQ.is_match(&mail_type) && !rfq_names.contains(&mail_type) {
            rfq_names.push(mail_type.clone());
        }
        mails.push(obj! {
            "sno": mails.len() + 1, "sent_at": p::ist_time(cell(ml, r, "Date & time (IST)")), "key": p::company_key(&company), "company": company, "sent_to": sent_to, "mail_type": mail_type,
            "sent_from": text_of(cell(ml, r, "Sent from")), "status": text_of(cell(ml, r, "Status")).unwrap_or_else(|| "Sent".into()), "gmail_thread_id": tid, "reply_status": reply_status,
            "reply_at": replied_at.or_else(|| reply_col.and_then(|c| p::ist_time(at(r, c)))),
        });
    }

    let sites = body(by("App – Requirement Site"))
        .into_iter()
        .filter(|r| text_of(at(r, 0)).is_some())
        .map(|r| obj! { "name": js::trim(&r[0]), "site": p::plant_site(at(r, 1)), "on": p::ist_date(at(r, 2)), "by": text_of(at(r, 3)) })
        .collect();

    let known = |t: &Option<String>| t.as_ref().is_some_and(|t| threads.contains(t));
    let (mut rfq, mut prices) = (Vec::new(), Vec::new());
    for r in body(by("App – RFQ Vendors")) {
        let t = text_of(at(r, 0));
        if !known(&t) {
            skipped.count("RFQ Vendors row whose thread is not in the Mail Log");
            continue;
        }
        let mut seen_item = HashSet::new();
        for (item, qty, rate) in p::item_prices(at(r, 12)) {
            if !seen_item.insert(item.clone()) {
                skipped.count("item priced twice in one offer (first kept)");
            } else {
                prices.push(obj! { "gmail_thread_id": t.clone(), "item": item, "qty": qty, "rate_each": rate });
            }
        }
        rfq.push(obj! { "gmail_thread_id": t, "our_status": text_of(at(r, 3)), "offer_price": p::number_of(at(r, 4)), "next_action": text_of(at(r, 5)), "remarks": text_of(at(r, 6)), "updated_on": p::ist_time(at(r, 7)), "updated_by": text_of(at(r, 8)), "last_reminder_sent": p::ist_time(at(r, 9)), "delivery_period": text_of(at(r, 10)), "payment_terms": text_of(at(r, 11)), "representative": text_of(at(r, 13)) });
    }
    let mut quotations = Vec::new();
    for r in body(by("App – Quotations")) {
        if !known(&text_of(at(r, 0))) {
            skipped.count("Quotation whose thread is not in the Mail Log");
            continue;
        }
        quotations.push(obj! { "gmail_thread_id": js::trim(&r[0]), "file_name": text_of(at(r, 3)), "file_link": text_of(at(r, 4)), "received_on": p::ist_time(at(r, 5)), "from_addr": text_of(at(r, 6)), "pdf_text_start": text_of(at(r, 7)) });
    }
    let (mut signatures, mut sig_seen) = (Vec::new(), HashSet::new());
    for r in body(by("App – Vendor Contacts")) {
        let t = text_of(at(r, 0));
        if !known(&t) {
            skipped.count("Vendor contact whose thread is not in the Mail Log");
            continue;
        }
        if !sig_seen.insert(t.clone()) {
            skipped.count("Vendor contact repeated for a thread (first kept)");
            continue;
        }
        signatures.push(obj! { "gmail_thread_id": t, "company": text_of(at(r, 1)), "from_addr": text_of(at(r, 2)), "mail_text_end": text_of(at(r, 3)) });
    }

    let mut pending = Vec::new();
    for r in body(by("App – Pending Items")) {
        let id = text_of(at(r, 0)).filter(|id| P_NUMBER.is_match(id));
        let ptype = p::enum_of(&p::PENDING_TYPE, at(r, 8));
        let Some(id) = id else {
            skipped.count("Pending row without a P-number");
            continue;
        };
        let Some(ptype) = ptype else {
            skipped.count("Pending row with a type outside the three types");
            continue;
        };
        let md = text_of(at(r, 12));
        let tid = p::thread_in(at(r, 5));
        let note = Some([text_of(at(r, 5)), md.map(|md| format!("MD decision: {md}"))].into_iter().flatten().collect::<Vec<_>>().join("\n")).filter(|n| !n.is_empty());
        let drafts = format!("{}\n{}", at(r, 9).unwrap_or(""), at(r, 10).unwrap_or(""));
        // JavaScript's /i knows ASCII letters only
        let needs_md_input = note.as_deref().unwrap_or("").to_ascii_lowercase().contains("needs md input") || drafts.to_ascii_uppercase().contains("[MD INPUT");
        pending.push(obj! {
            "pending_id": id.clone(), "title": text_of(at(r, 1)).unwrap_or(id), "vendor": text_of(at(r, 2)), "rfq": text_of(at(r, 3)), "status": p::pending_status(at(r, 4)), "decision_note": note,
            "updated_on": p::ist_time(at(r, 6)), "subject": text_of(at(r, 7)), "ptype": ptype, "mail_draft": text_of(at(r, 9)), "whatsapp_draft": text_of(at(r, 10)),
            "send_choice": p::enum_of(&p::SEND_CHOICE, at(r, 11)), "md_decision": p::md_decision(at(r, 12)), "md_suggestion": text_of(at(r, 13)),
            "gmail_thread_id": tid.clone().filter(|_| known(&tid)), "needs_md_input": needs_md_input,
        });
    }
    let mut checklist = Vec::new();
    for r in body(by("App – MD Checklist")) {
        let id = text_of(at(r, 0)).filter(|id| G_R_ID.is_match(id));
        let part = p::enum_of(&p::CHECKLIST_PART, at(r, 1));
        let (Some(id), Some(part), Some(item)) = (id, part, text_of(at(r, 2))) else {
            skipped.count("MD Checklist row without a G/R id, part or item");
            continue;
        };
        checklist.push(obj! { "item_id": id, "part": part, "item": item, "subject": text_of(at(r, 3)), "item_date": p::ist_date(at(r, 4)), "ticked": starts_ci(at(r, 5).unwrap_or(""), "yes"), "ticked_on": p::ist_time(at(r, 6)), "note": text_of(at(r, 7)) });
    }
    let mut calls = Vec::new();
    for r in body(by("App – Call Log")) {
        let t = text_of(at(r, 1));
        let (true, Some(result), Some(called_by)) = (known(&t), p::enum_of(&p::CALL_RESULT, at(r, 5)), text_of(at(r, 8))) else {
            skipped.count("Call Log row without a known thread, a result or the caller");
            continue;
        };
        calls.push(obj! { "logged_at": p::ist_time(at(r, 0)), "gmail_thread_id": t, "phone_called": text_of(at(r, 4)), "result": result, "promised_date": p::ist_date(at(r, 6)), "vendor_said": text_of(at(r, 7)), "called_by": called_by, "copied_to_master": p::ist_time(at(r, 9)) });
    }
    let alerts = body(by("App – Alerts"))
        .into_iter()
        .filter_map(|r| {
            let message = text_of(at(r, 2))?;
            Some(obj! { "at": p::ist_time(at(r, 0)), "atype": text_of(at(r, 1)).unwrap_or_else(|| "Alert".into()), "message": message, "source": text_of(at(r, 3)).unwrap_or_else(|| "Sheet".into()) })
        })
        .collect();

    LoadPlan { categories, vendors, listings, engineers, mails, rfq_names, sites, rfq, prices, quotations, signatures, pending, checklist, calls, alerts, skipped }
}

/// INSERT ... SELECT FROM jsonb_to_recordset($1): one statement per table, the rows bound as one JSON text.
/// No rows, no statement. Returns the rows written (0 in a dry run, as the old script's dry run gets).
pub async fn load(db: &Db, sql: &str, rows: &[J]) -> Result<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    db.exec(sql, &[json!(J::Arr(rows.to_vec()).stringify())]).await
}

fn texts(list: &[String]) -> Vec<J> {
    list.iter().map(|s| J::from(s.as_str())).collect()
}

/// Replaces the loaded rows of schema khg with the sheet's, in one transaction; triggers that log or add rows are
/// paused. Returns what the old script prints: (counts, skipped).
pub async fn sync_capital_goods(db: &Db, grids: &[Grid]) -> Result<(J, J)> {
    let p = plan_load(grids);
    db.begin().await?;
    let done = write(db, &p).await;
    if done.is_err() {
        let _ = db.rollback().await;
    }
    done?;
    db.commit().await?;
    let counts = obj! { "vendors": p.vendors.len(), "listings": p.listings.len(), "mails": p.mails.len(), "rfq": p.rfq.len(), "pending": p.pending.len(), "checklist": p.checklist.len(), "alerts": p.alerts.len() };
    Ok((counts, p.skipped))
}

async fn write(db: &Db, p: &LoadPlan) -> Result<()> {
    let triggered = ["rfq_vendor", "pending_item", "md_checklist", "requirement"];
    for t in triggered {
        db.exec(&format!("ALTER TABLE khg.{t} DISABLE TRIGGER USER"), &[]).await?;
    }
    for t in ["rfq_item_price", "rfq_vendor", "quotation", "vendor_signature", "call_log", "md_checklist", "pending_item", "mail_log", "vendor_listing", "service_engineer", "vendor", "alert"] {
        db.exec(&format!("DELETE FROM khg.{t}"), &[]).await?;
    }
    load(db, "INSERT INTO khg.vendor_category (tab_name) SELECT t FROM jsonb_array_elements_text($1::jsonb) t ON CONFLICT (tab_name) DO NOTHING", &texts(&p.categories)).await?;
    load(
        db,
        "INSERT INTO khg.vendor (company, city, state, country, phone, email, website, contact_person, address, source_url, found_via, added_by)
         SELECT company, city, state, country, phone, email, website, contact_person, address, source_url, found_via, added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(company text, city text, state text, country text, phone text, email text, website text, contact_person text, address text, source_url text, found_via text, added_by text)",
        &p.vendors,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.vendor_listing (vendor_id, category_id, sno, what_they_make, priority, status, remarks, attrs, added_by)
         SELECT v.vendor_id, c.category_id, x.sno, x.what_they_make, x.priority, x.status, x.remarks, coalesce(x.attrs, '{}'), x.added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(key text, tab text, sno int, what_they_make text, priority text, status text, remarks text, attrs jsonb, added_by text)
         JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = x.key
         JOIN khg.vendor_category c ON c.tab_name = x.tab",
        &p.listings,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.service_engineer (name, city, state, last_company, skills, experience, phone, email, profile_url, fit, remarks, added_by)
         SELECT name, city, state, last_company, skills, experience, phone, email, profile_url, fit, remarks, added_by::khg.added_by_t
         FROM jsonb_to_recordset($1::jsonb) AS x(name text, city text, state text, last_company text, skills text, experience text, phone text, email text, profile_url text, fit text, remarks text, added_by text)",
        &p.engineers,
    )
    .await?;
    // An RFQ mail type the requirement list does not have yet becomes a requirement (name = the text after "RFQ – ").
    load(
        db,
        r"INSERT INTO khg.requirement (name, mail_type) SELECT regexp_replace(t, '^RFQ\s*[–-]\s*', ''), t FROM jsonb_array_elements_text($1::jsonb) t
         WHERE NOT EXISTS (SELECT 1 FROM khg.requirement r WHERE r.mail_type = t) ON CONFLICT DO NOTHING",
        &texts(&p.rfq_names),
    )
    .await?;
    let sites: Vec<J> = p.sites.iter().map(|s| obj! { "name": s.get("name").clone(), "site": s.get("site").clone(), "on_": s.get("on").clone(), "by_": s.get("by").clone() }).collect();
    load(
        db,
        "INSERT INTO khg.requirement (name, plant_site, site_updated_on, site_updated_by)
         SELECT name, site, on_::date, by_ FROM jsonb_to_recordset($1::jsonb) AS x(name text, site text, on_ text, by_ text)
         ON CONFLICT (name) DO UPDATE SET plant_site = EXCLUDED.plant_site, site_updated_on = EXCLUDED.site_updated_on, site_updated_by = EXCLUDED.site_updated_by",
        &sites,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.mail_log (sno, sent_at, vendor_id, company, sent_to, mail_type, requirement_id, sent_from, status, gmail_thread_id, reply_status, reply_at)
         SELECT x.sno, x.sent_at::timestamptz, v.vendor_id, x.company, x.sent_to, x.mail_type, r.requirement_id, coalesce(x.sent_from, 'purchase3@laserpowerinfra.com'), x.status,
                x.gmail_thread_id, x.reply_status::khg.reply_status_t, x.reply_at::timestamptz
         FROM jsonb_to_recordset($1::jsonb) AS x(sno int, sent_at text, key text, company text, sent_to text, mail_type text, sent_from text, status text, gmail_thread_id text, reply_status text, reply_at text)
         LEFT JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = x.key
         LEFT JOIN khg.requirement r ON r.mail_type = x.mail_type",
        &p.mails,
    )
    .await?;
    // A sequence is not rolled back, so a dry run only reports this (the old script's dry-run hook now does the same).
    db.exec("SELECT setval(pg_get_serial_sequence('khg.mail_log','sno'), greatest(1, (SELECT coalesce(max(sno), 1) FROM khg.mail_log)))", &[]).await?;
    load(
        db,
        "INSERT INTO khg.rfq_vendor (gmail_thread_id, our_status, offer_price, next_action, remarks, delivery_period, payment_terms, representative, last_reminder_sent, updated_on, updated_by)
         SELECT gmail_thread_id, our_status, offer_price, next_action, remarks, delivery_period, payment_terms, representative, last_reminder_sent::timestamptz, coalesce(updated_on::timestamptz, now()), updated_by
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, our_status text, offer_price numeric, next_action text, remarks text, delivery_period text, payment_terms text, representative text, last_reminder_sent text, updated_on text, updated_by text)
         ON CONFLICT (gmail_thread_id) DO NOTHING",
        &p.rfq,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.rfq_item_price (gmail_thread_id, item, qty, rate_each) SELECT x.gmail_thread_id, x.item, x.qty, x.rate_each
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, item text, qty numeric, rate_each numeric) JOIN khg.rfq_vendor USING (gmail_thread_id) ON CONFLICT DO NOTHING",
        &p.prices,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.quotation (gmail_thread_id, file_name, file_link, received_on, from_addr, pdf_text_start)
         SELECT gmail_thread_id, file_name, file_link, received_on::timestamptz, from_addr, pdf_text_start
         FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, file_name text, file_link text, received_on text, from_addr text, pdf_text_start text)",
        &p.quotations,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.vendor_signature (gmail_thread_id, company, from_addr, mail_text_end)
         SELECT gmail_thread_id, company, from_addr, mail_text_end FROM jsonb_to_recordset($1::jsonb) AS x(gmail_thread_id text, company text, from_addr text, mail_text_end text)",
        &p.signatures,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.pending_item (pending_id, title, vendor_id, requirement_id, subject_code, ptype, status, gmail_thread_id, needs_md_input, decision_note, mail_draft, whatsapp_draft, send_choice, md_decision, md_suggestion, updated_on)
         SELECT x.pending_id, x.title, v.vendor_id, r.requirement_id, r.subject_code, x.ptype::khg.pending_type_t, x.status::khg.pending_status_t, x.gmail_thread_id, x.needs_md_input,
                x.decision_note, x.mail_draft, x.whatsapp_draft, x.send_choice::khg.send_choice_t, x.md_decision::khg.md_decision_t, x.md_suggestion, coalesce(x.updated_on::timestamptz, now())
         FROM jsonb_to_recordset($1::jsonb) AS x(pending_id text, title text, vendor text, rfq text, status text, decision_note text, updated_on text, subject text, ptype text, mail_draft text,
                whatsapp_draft text, send_choice text, md_decision text, md_suggestion text, gmail_thread_id text, needs_md_input boolean)
         LEFT JOIN khg.vendor v ON lower(regexp_replace(v.company,'[^a-zA-Z0-9]','','g')) = lower(regexp_replace(coalesce(x.vendor,''),'[^a-zA-Z0-9]','','g'))
         LEFT JOIN khg.requirement r ON lower(r.name) = lower(x.rfq)
         ON CONFLICT (pending_id) DO NOTHING",
        &p.pending,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.md_checklist (item_id, part, item, subject, item_date, ticked, ticked_on, note)
         SELECT item_id, part::khg.checklist_part_t, item, subject, coalesce(item_date::date, current_date), ticked, ticked_on::timestamptz, note
         FROM jsonb_to_recordset($1::jsonb) AS x(item_id text, part text, item text, subject text, item_date text, ticked boolean, ticked_on text, note text) ON CONFLICT (item_id) DO NOTHING",
        &p.checklist,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.call_log (logged_at, gmail_thread_id, phone_called, result, promised_date, vendor_said, called_by, copied_to_master)
         SELECT coalesce(logged_at::timestamptz, now()), gmail_thread_id, phone_called, result::khg.call_result_t, promised_date::date, vendor_said, called_by, copied_to_master::timestamptz
         FROM jsonb_to_recordset($1::jsonb) AS x(logged_at text, gmail_thread_id text, phone_called text, result text, promised_date text, vendor_said text, called_by text, copied_to_master text)",
        &p.calls,
    )
    .await?;
    load(
        db,
        "INSERT INTO khg.alert (at, atype, message, source) SELECT coalesce(at::timestamptz, now()), atype, message, source FROM jsonb_to_recordset($1::jsonb) AS x(at text, atype text, message text, source text)",
        &p.alerts,
    )
    .await?;
    for t in triggered {
        db.exec(&format!("ALTER TABLE khg.{t} ENABLE TRIGGER USER"), &[]).await?;
    }
    let counts = obj! {
        "vendors": p.vendors.len(), "listings": p.listings.len(), "engineers": p.engineers.len(), "mails": p.mails.len(), "rfq": p.rfq.len(), "prices": p.prices.len(),
        "quotations": p.quotations.len(), "signatures": p.signatures.len(), "pending": p.pending.len(), "checklist": p.checklist.len(), "calls": p.calls.len(), "alerts": p.alerts.len(),
    };
    db.exec("INSERT INTO khg.sync_log (source, counts, skipped) VALUES ('Capital Goods Vendor Master', $1::jsonb, $2::jsonb)", &[json!(counts.stringify()), json!(p.skipped.stringify())]).await?;
    Ok(())
}
