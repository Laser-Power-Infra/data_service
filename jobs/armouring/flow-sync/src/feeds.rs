//! Where the job's data comes from: Google Sheets, the SFG Data API, the Tender Executive Dashboard and Gmail.
//! `Live` reads the real ones; the example `fixture_run` serves the same calls from a file, so the job's own code can be
//! run with no secrets. Rewritten from lib/sheets/client.ts (batchGet), lib/dhulagori/source.ts (readTable),
//! lib/flow/sources/tender-dashboard.ts (getJson) and lib/mail/gmail.ts (listMailIds, readMail).

use anyhow::{anyhow, bail, Result};
use armouring_common::sfg;
use job_base::{google::Google, Value};
use std::time::Duration;
use tokio::sync::OnceCell;

/// The Tender Executive Dashboard on the office LAN (read only, plain GETs).
pub const TENDER_DASHBOARD: &str = "http://192.168.1.190:3126";
const GMAIL_READ: &str = "https://www.googleapis.com/auth/gmail.readonly";

// Only this crate's two feeds implement it, so a caller outside cannot depend on the futures being Send.
#[allow(async_fn_in_trait)]
pub trait Feeds {
    /// Several ranges of one spreadsheet: per range, its rows of cells (unformatted values, dates as serial numbers).
    async fn sheet(&self, id: &str, ranges: &[String]) -> Result<Vec<Vec<Vec<Value>>>>;
    /// Every row of one SFG Data API table, with only the columns named in `cols` (the others are never kept).
    async fn table(&self, name: &str, cols: &[&str]) -> Result<Vec<Value>>;
    /// A GET on the dashboard, as JSON.
    async fn dashboard(&self, path: &str) -> Result<Value>;
    /// One page of Gmail's message list: the ids and the next page's token.
    async fn mail_page(&self, mailbox: &str, q: &str, max_results: usize, page: Option<&str>) -> Result<(Vec<String>, Option<String>)>;
    /// One message, format=full.
    async fn mail(&self, mailbox: &str, id: &str) -> Result<Value>;
}

/// What Node's fetch says when a request fails: "fetch failed" for a host that cannot be reached, the abort text on the
/// time limit, "terminated" when the body breaks off.
fn fetch_error(timeout: bool, broken_body: bool) -> anyhow::Error {
    anyhow!(if timeout {
        "The operation was aborted due to timeout"
    } else if broken_body {
        "terminated"
    } else {
        "fetch failed"
    })
}

/// `res.json()`: the text as JSON. A body that is not JSON at all (an HTML error page) gets V8's own words; a body
/// that is JSON broken further in keeps the parser's words, which differ from V8's.
/// shortcut: V8's message for a break inside the text is not copied; do it when such a body is seen.
pub fn json_body(body: &str) -> Result<Value> {
    let body = body.strip_prefix('\u{feff}').unwrap_or(body);
    match serde_json::from_str(body) {
        Ok(v) => Ok(v),
        Err(e) => {
            let units: Vec<u16> = body.encode_utf16().collect();
            let Some(at) = units.iter().position(|&c| !char::from_u32(c as u32).is_some_and(job_base::js::is_space)) else { bail!("Unexpected end of JSON input") };
            if "{[\"-0123456789tfn".contains(char::from_u32(units[at] as u32).unwrap_or('\0')) {
                bail!("{e}");
            }
            let token = String::from_utf16_lossy(&units[at..at + 1]);
            let (from, to) = (at.saturating_sub(10), (at + 10).min(units.len()));
            let text = String::from_utf16_lossy(&units[from..to]);
            let context = if units.len() < 21 { format!("\"{}\"", String::from_utf16_lossy(&units)) } else { format!("{}\"{text}\"{}", if from > 0 { "..." } else { "" }, if to < units.len() { "..." } else { "" }) };
            bail!("Unexpected token '{token}', {context} is not valid JSON")
        }
    }
}

/// The body of a response as JSON, read from the bytes (no second copy as text). A body that does not parse as it is,
/// or that is not UTF-8, goes through `json_body` as text, so the words of every failure stay Node's.
/// A macro, not a function: this crate does not depend on reqwest, so it cannot name the response type.
macro_rules! read_json {
    ($res:expr) => {{
        let res = $res;
        let odd_charset = res.headers().get("content-type").and_then(|v| v.to_str().ok()).map(str::to_ascii_lowercase).is_some_and(|t| t.contains("charset=") && !t.contains("utf-8"));
        if odd_charset {
            json_body(&res.text().await.map_err(|e| fetch_error(e.is_timeout(), e.is_body() || e.is_decode()))?)
        } else {
            let bytes = res.bytes().await.map_err(|e| fetch_error(e.is_timeout(), e.is_body() || e.is_decode()))?;
            let body = bytes.strip_prefix("\u{feff}".as_bytes()).unwrap_or(&bytes);
            match serde_json::from_slice::<Value>(body) {
                Ok(v) => Ok(v),
                Err(_) => json_body(&String::from_utf8_lossy(&bytes)),
            }
        }
    }};
}

#[derive(Default)]
pub struct Live {
    sheets: OnceCell<Google>,
    gmail: OnceCell<Google>,
}

impl Feeds for Live {
    async fn sheet(&self, id: &str, ranges: &[String]) -> Result<Vec<Vec<Vec<Value>>>> {
        let g = self.sheets.get_or_try_init(armouring_common::sheets).await?;
        let ranges: Vec<&str> = ranges.iter().map(String::as_str).collect();
        g.batch_get(id, &ranges).await
    }

    // lib/dhulagori/source.ts readTable, with Node's error texts (armouring_common's reader words them its own way)
    async fn table(&self, name: &str, cols: &[&str]) -> Result<Vec<Value>> {
        const PAGE: usize = 50_000;
        let (http, base, key) = (job_base::http(), sfg::base()?, std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty()));
        let mut out = Vec::new();
        for offset in (0..).step_by(PAGE) {
            let mut req = http.get(format!("{base}{name}?limit={PAGE}&offset={offset}"));
            if let Some(k) = &key {
                req = req.header("x-api-key", k);
            }
            let res = req.send().await.map_err(|e| fetch_error(e.is_timeout(), e.is_body() || e.is_decode()))?;
            if !res.status().is_success() {
                bail!("{name}: HTTP {}", res.status().as_u16());
            }
            let Value::Array(mut page) = read_json!(res)? else { bail!("{name}: not a list of rows") };
            let last = page.len() < PAGE;
            // keep only the columns the parser reads; the map is rebuilt so the dropped cells' memory is really freed
            for r in &mut page {
                if let Value::Object(m) = r {
                    *m = std::mem::take(m).into_iter().filter(|(k, _)| cols.contains(&k.as_str())).collect();
                }
            }
            out.extend(page);
            if last {
                break;
            }
        }
        Ok(out)
    }

    async fn dashboard(&self, path: &str) -> Result<Value> {
        let res = job_base::http().get(format!("{TENDER_DASHBOARD}{path}")).timeout(Duration::from_secs(120)).send().await.map_err(|e| fetch_error(e.is_timeout(), e.is_body() || e.is_decode()))?;
        if !res.status().is_success() {
            bail!("Tender dashboard {path}: HTTP {}", res.status().as_u16());
        }
        read_json!(res)
    }

    async fn mail_page(&self, mailbox: &str, q: &str, max_results: usize, page: Option<&str>) -> Result<(Vec<String>, Option<String>)> {
        let g = self.mail_account(mailbox).await?;
        let max = max_results.to_string();
        let mut query = vec![("q", q), ("maxResults", max.as_str())];
        if let Some(p) = page {
            query.push(("pageToken", p));
        }
        let body = g.get("https://gmail.googleapis.com/gmail/v1/users/me/messages", &query).await?;
        let ids = body["messages"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().filter(|i| !i.is_empty()).map(str::to_owned)).collect();
        Ok((ids, body["nextPageToken"].as_str().filter(|t| !t.is_empty()).map(str::to_owned)))
    }

    async fn mail(&self, mailbox: &str, id: &str) -> Result<Value> {
        self.mail_account(mailbox).await?.get(&format!("https://gmail.googleapis.com/gmail/v1/users/me/messages/{id}"), &[("format", "full")]).await
    }
}

impl Live {
    /// The service account acting for the one mailbox (domain-wide delegation), read only.
    async fn mail_account(&self, mailbox: &str) -> Result<&Google> {
        self.gmail
            .get_or_try_init(|| async {
                let (email, key) = (std::env::var("GOOGLE_SERVICE_ACCOUNT_EMAIL").unwrap_or_default(), std::env::var("GOOGLE_SERVICE_ACCOUNT_KEY").unwrap_or_default());
                if email.is_empty() || key.is_empty() {
                    bail!("GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_KEY not set");
                }
                Google::service_account(&email, &key, &[GMAIL_READ], Some(mailbox)).await
            })
            .await
    }
}
