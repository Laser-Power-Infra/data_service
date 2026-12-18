//! Reads each source and turns it into rows: the `READERS` of scripts/flow-sync.ts and the `read*` functions of
//! lib/flow/sources/*.ts. A read that fails is an `Err`: the caller stores it as that source's problem.

use anyhow::{anyhow, bail, Result};
use job_base::{js, Db, Value};

use crate::{
    feeds::Feeds,
    mail::{self, Known},
    parse::{self, col_letter, Row},
};

/// What one source's read gives: its rows, whether they are only some of the source's rows, and a note for the summary line.
pub struct Got {
    pub rows: Vec<Row>,
    pub partial: bool,
    pub note: Option<String>,
}

fn full(rows: Vec<Row>) -> Got {
    Got { rows, partial: false, note: None }
}

/// lib/flow/sources/util.ts readSheetTab: a whole tab, header first, in chunks of 25 000 rows.
async fn sheet_tab<F: Feeds>(feeds: &F, id: &str, tab: &str, columns: usize) -> Result<Vec<Vec<Value>>> {
    const CHUNK: usize = 25_000;
    let (last, q) = (col_letter(columns), format!("'{}'", tab.replace('\'', "''")));
    let mut out = Vec::new();
    for start in (1..).step_by(CHUNK) {
        let range = format!("{q}!A{start}:{last}{}", start + CHUNK - 1);
        let rows = feeds.sheet(id, &[range]).await?.into_iter().next().unwrap_or_default();
        let n = rows.len();
        out.extend(rows);
        if n < CHUNK {
            return Ok(out);
        }
    }
    unreachable!()
}

/// The ranges of two tabs of one sheet in one request.
async fn two_tabs<F: Feeds>(feeds: &F, id: &str, ranges: [String; 2]) -> Result<(Vec<Vec<Value>>, Vec<Vec<Value>>)> {
    let mut got = feeds.sheet(id, &ranges).await?.into_iter();
    Ok((got.next().unwrap_or_default(), got.next().unwrap_or_default()))
}

/// lib/flow/sources/enquiries.ts readEnquiries: every live enquiry of the app's own database.
async fn read_enquiries(db: &Db) -> Result<Vec<Row>> {
    let rows = db.rows(&parse::enquiry_sql(), &[]).await?;
    if rows.is_empty() {
        bail!("the enquiry table is empty: run npm run tender:copy first");
    }
    Ok(rows.into_iter().map(|v| parse::to_enquiry_row(&v)).collect())
}

/// lib/flow/sources/enquiry-mail.ts readEnquiryMails + lib/mail/gmail.ts listMailIds: the mails since `after`, classified.
async fn read_enquiry_mails<F: Feeds>(feeds: &F, known: &Known, after: Option<i64>, limit: usize) -> Result<Vec<(&'static str, Option<Row>)>> {
    let mailbox = std::env::var("FLOW_ENQUIRY_MAILBOX").map(|m| js::trim(&m).to_string()).unwrap_or_default();
    if mailbox.is_empty() {
        bail!("FLOW_ENQUIRY_MAILBOX is not set");
    }
    if !mail::is_laser_mailbox(&mailbox) {
        bail!("FLOW_ENQUIRY_MAILBOX must be an @laserpowerinfra.com mailbox");
    }
    let query = std::env::var("FLOW_ENQUIRY_MAIL_QUERY").map(|q| js::trim(&q).to_string()).ok().filter(|q| !q.is_empty()).unwrap_or_else(|| mail::ENQUIRY_MAIL_QUERY.to_string());
    let q = match after {
        Some(ms) => format!("{query} after:{}", ms.div_euclid(1000) - 86_400),
        None => query,
    };
    let (mut ids, mut page): (Vec<String>, Option<String>) = (Vec::new(), None);
    loop {
        let (got, next) = feeds.mail_page(&mailbox, &q, 100.min(limit.saturating_sub(ids.len())), page.as_deref()).await?;
        ids.extend(got);
        page = next;
        if page.is_none() || ids.len() >= limit {
            break;
        }
    }
    let mut out = Vec::new();
    for id in ids {
        out.push(mail::classify(&mail::mail_from_message(&feeds.mail(&mailbox, &id).await?), known));
    }
    Ok(out)
}

/// The Stage 1 read of scripts/flow-sync.ts: the enquiry list, plus new enquiry mails when a mailbox is configured.
async fn enquiries<F: Feeds>(db: &Db, feeds: &F) -> Result<Got> {
    let (list, list_problem) = match read_enquiries(db).await {
        Ok(rows) => (Some(rows), None),
        Err(e) => (None, Some(e.to_string())),
    };
    let mailbox_set = std::env::var("FLOW_ENQUIRY_MAILBOX").is_ok_and(|m| !js::trim(&m).is_empty());
    let mut mails: Vec<Row> = Vec::new();
    let mut mail_note = "enquiry mailbox not configured (FLOW_ENQUIRY_MAILBOX)".to_string();
    if mailbox_set {
        let known_rows = db.rows("select docket_no, email_subject, tender_ref_no from flow_enquiries", &[]).await?;
        let known = Known {
            dockets: known_rows.iter().filter_map(|k| k["docket_no"].as_str().map(str::to_owned)).collect(),
            subjects: known_rows.iter().map(|k| mail::subject_key(k["email_subject"].as_str().unwrap_or(""))).filter(|s| !s.is_empty()).collect(),
            tender_refs: known_rows.iter().filter_map(|k| k["tender_ref_no"].as_str().filter(|r| !r.is_empty()).map(str::to_owned)).collect(),
        };
        drop(known_rows); // not needed through the mail loop
        let last = db.one("select started_at from flow_sync_runs where source = 'enquiries' and problem is null and finished_at is not null order by id desc limit 1", &[]).await?;
        let after = last.and_then(|l| l["started_at"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())).map(|t| t.timestamp_millis() - 86_400_000);
        let verdicts = read_enquiry_mails(feeds, &known, after, 200).await?;
        mail_note = format!("{} mails read, {} skipped", verdicts.len(), verdicts.iter().filter(|v| v.0 == "skip").count());
        mails = verdicts.into_iter().filter_map(|v| v.1).collect();
    }
    if list.is_none() && !mailbox_set {
        bail!("No enquiry source: {}; {mail_note}", list_problem.unwrap_or_default());
    }
    let note = match &list {
        Some(_) => mail_note,
        None => format!("enquiry list not read ({}); {mail_note}", list_problem.unwrap_or_default()),
    };
    let partial = list.is_none();
    Ok(Got { rows: list.into_iter().flatten().chain(mails).collect(), partial, note: Some(note) })
}

/// scripts/flow-sync.ts READERS[source].
pub async fn read<F: Feeds>(db: &Db, feeds: &F, source: &str) -> Result<Got> {
    use parse::*;
    Ok(match source {
        "erpTenders" => full(parse_tender_dump(&sheet_tab(feeds, ERP_DUMP_SHEET, TENDER_TAB, 20).await?)?),
        "erpQuotations" => full(parse_quotation_dump(&sheet_tab(feeds, ERP_DUMP_SHEET, QUOTATION_TAB, 26).await?)?),
        "erpContracts" => full(parse_contract_dump(&sheet_tab(feeds, ERP_DUMP_SHEET, CONTRACT_TAB, 36).await?)?),
        "tenderDashboard" => {
            let list = feeds.dashboard("/api/executive-tenders").await?;
            let Value::Array(list) = list else { bail!("Tender dashboard /api/executive-tenders: not a list") };
            // the EMD register is optional: a failed read of it is an empty one
            let emd = match feeds.dashboard("/api/emd").await {
                Ok(j) if truthy(&j["success"]) => j["data"].as_array().and_then(|d| parse_emd(d).ok()).unwrap_or_default(),
                _ => Vec::new(),
            };
            full(tender_dashboard_rows(&parse_executive_tenders(&list)?, &emd))
        }
        "enquiries" => enquiries(db, feeds).await?,
        "mailTrail" => {
            let mapping = feeds.sheet(MAIL_MAPPING_SHEET, &[format!("'{MAIL_MAPPING_TAB}'!A1:Z")]).await?.into_iter().next().unwrap_or_default();
            let docs = feeds.table("bal_mc_docs", &["vrno", "row_key", "doc_type", "file_name", "uploaded_at", "web_link"]).await?;
            let samples = feeds.table("sample_docs", &["di_no", "doc_type", "file_name", "uploaded_at", "web_link"]).await?;
            let mut found = parse_mail_mapping(&mapping);
            found.extend(parse_sfg_docs(&docs, &samples));
            full(mail_trail_rows(found))
        }
        "contractPlans" => {
            let (home, tva) = two_tabs(feeds, POWER_BI_SHEET, [format!("'{HOME_TAB}'!A1:AD"), format!("'{TVA_TAB}'!A1:P")]).await?;
            full(contract_plan_rows(contract_costs(&home, &tva)?))
        }
        "staff" => full(staff_rows(&parse_employees(&feeds.table(EMPLOYEE_TABLE, &["EMP_CODE", "EMP_NAME", "ENTITY_CODE", "DEPT_NAME", "DESIG_NAME", "COST_NAME", "CATEGORY"]).await?))),
        "rmRates" => full(rm_rate_rows(&feeds.table("date_wise_rm_rate", &["item_code", "from_date", "to_date", "rate", "item_name"]).await?)?),
        "quotedCosts" => {
            let values = feeds.sheet(CLAUDE_COSTINGS_SHEET, &[format!("'{ITEM_COSTING_TAB}'!A1:AV")]).await?.into_iter().next().unwrap_or_default();
            full(quoted_cost_rows(parse_quoted_costs(&values)?))
        }
        other => return Err(anyhow!("no reader for {other}")),
    })
}
