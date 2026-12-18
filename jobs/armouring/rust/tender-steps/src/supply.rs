//! Tender executive dashboard database -> "SupplyHistory", performance_certificates, "_CertSupplyHistory".
//! Theirs is the master; ours is a copy replaced whole in one transaction. Rewritten from
//! lib/tender/sync/supply-history.ts, which read the source with the `psql` program; here it is a second connection.

use anyhow::{anyhow, bail, Result};
use job_base::{js, json, Db, Value};

use crate::{
    gsheets::{count, finish},
    jsv::{array_of, errmsg, plain, slice16, Obj, J},
    obj,
};

const SUPPLY_JOB: &str = "tender-executive:SUPPLY_HISTORY:SupplyHistory";
/// In the order they are filled: the link table points at the other two.
const TABLES: [&str; 3] = ["\"SupplyHistory\"", "performance_certificates", "\"_CertSupplyHistory\""];

/// What the URL parser (WHATWG) writes for a character of the login: the characters of its userinfo set are escaped.
fn escape(text: &str, set: &str) -> String {
    text.bytes().map(|b| if b <= 0x20 || b >= 0x7f || set.as_bytes().contains(&b) { format!("%{b:02X}") } else { (b as char).to_string() }).collect()
}

/// `url.pathname = "/tender-executive-dashboard-production"` on a database URL: the same server and login, that database.
/// shortcut: only the spelling of the login, the query and the fragment is normalised as new URL() does it; a port written
/// with leading zeros or an unusual host is left as given. Upgrade if such a URL turns up.
pub fn with_database(url: &str, database: &str) -> Result<String> {
    let after_scheme = url.find("://").filter(|i| *i > 0).map(|i| i + 3).ok_or_else(|| anyhow!("Invalid URL"))?;
    let rest = &url[after_scheme..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let (login, host) = match authority.rfind('@') {
        Some(at) => {
            let (user, password) = authority[..at].split_once(':').map_or((&authority[..at], ""), |(u, p)| (u, p));
            let set = "\"#<>?`{}/:;=@[\\]^|";
            let colon = if password.is_empty() { String::new() } else { format!(":{}", escape(password, set)) };
            (format!("{}{colon}@", escape(user, set)), &authority[at + 1..])
        }
        None => (String::new(), authority),
    };
    let tail = &rest[rest.find(['?', '#']).unwrap_or(rest.len())..];
    let (query, fragment) = match tail.find('#') {
        Some(h) => (&tail[..h], &tail[h..]),
        None => (tail, ""),
    };
    Ok(format!("{}{login}{host}/{database}{}{}", &url[..after_scheme], escape(query, "\"<>"), escape(fragment, "\"<>`")))
}

/// supply-history.ts supplySourceUrl: TENDER_EXECUTIVE_DATABASE_URL, else laser's default: the database
/// "tender-executive-dashboard-production" on laser-tender's own server with its login (TENDER_DATABASE_URL).
fn source_url() -> Result<String> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    if let Some(url) = var("TENDER_EXECUTIVE_DATABASE_URL") {
        return Ok(url);
    }
    let Some(theirs) = var("TENDER_DATABASE_URL") else { bail!("TENDER_EXECUTIVE_DATABASE_URL is not set (nor TENDER_DATABASE_URL to derive it from)") };
    with_database(&theirs, "tender-executive-dashboard-production")
}

/// Every row of one source table as Postgres's own JSON, each row written as JSON.stringify would write it.
async fn read_source(src: &Db, table: &str) -> Result<Vec<String>> {
    // one row of text per table row (not one json_agg of the table): each is parsed and written out on its own, and freed.
    // As text: the old code parsed psql's output, so keys come in the order Postgres lists them.
    let rows = src.rows(&format!("SELECT to_jsonb(s)::text AS j FROM {table} s"), &[]).await.map_err(|e| anyhow!("psql: ERROR:  {}", plain(e)))?;
    rows.into_iter().map(|r| Ok(J::parse(r["j"].as_str().ok_or_else(|| anyhow!("{table}: nothing read"))?)?.stringify())).collect()
}

/// supply-history.ts copySupplyHistory: replace our copies; an empty supply history changes nothing (more likely a fault).
async fn copy(dst: &Db, dry_run: bool) -> Result<Obj> {
    let src = Db::connect(&source_url()?, "{}").await?;
    let (supply, certificates, links) = (read_source(&src, TABLES[0]).await?, read_source(&src, TABLES[1]).await?, read_source(&src, TABLES[2]).await?);
    if supply.is_empty() {
        bail!("the tender executive database has no supply history rows: our copy is kept");
    }
    let mut n = obj! { "supply" => supply.len(), "certificates" => certificates.len(), "links" => links.len() };
    if dry_run {
        let mut current = Obj::default();
        for (name, table) in ["supply", "certificates", "links"].into_iter().zip(TABLES) {
            current.set(name, count(dst, &format!("SELECT count(*)::int AS n FROM {table}"), &[]).await?);
        }
        n.set("current", current);
        return Ok(n);
    }
    let insert = |table: &'static str, rows: &[String]| {
        let text = array_of(rows);
        async move { dst.exec(&format!("INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(null::{table}, $1::jsonb)"), &[Value::String(text)]).await }
    };
    dst.begin().await?;
    let done = async {
        for t in TABLES.iter().rev() {
            dst.exec(&format!("DELETE FROM {t}"), &[]).await?;
        }
        for chunk in supply.chunks(2000) {
            insert(TABLES[0], chunk).await?;
        }
        // one statement each: a duplicate certificate may point at an original later in the list
        if !certificates.is_empty() {
            insert(TABLES[1], &certificates).await?;
        }
        if !links.is_empty() {
            insert(TABLES[2], &links).await?;
        }
        Ok(())
    }
    .await;
    finish(dst, done).await?;
    Ok(n)
}

/// supply-history.ts runSupplyHistorySync: copy and record the run in sync_log (a dry run records nothing).
pub async fn run(dst: &Db, dry_run: bool) -> Result<Obj> {
    let started = js::now_iso();
    let done = async {
        let n = copy(dst, dry_run).await?;
        let total: f64 = ["supply", "certificates", "links"].iter().map(|k| if let Some(J::Num(x)) = n.get(k) { *x } else { 0.0 }).sum();
        if !dry_run {
            dst.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)", &[json!(SUPPLY_JOB), json!(started), json!(total)]).await?;
        }
        Ok(n)
    }
    .await;
    if let Err(e) = &done {
        if !dry_run {
            let _ = dst.exec("INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)", &[json!(SUPPLY_JOB), json!(started), json!(slice16(&errmsg(&e), 500))]).await;
        }
    }
    done
}

#[cfg(test)]
mod tests {
    use super::with_database;
    use crate::golden::{field, list, opt_str, str_of};

    #[test]
    fn the_source_database_is_swapped_in_the_url_as_node_does_it() {
        // golden: const x = new URL(u); x.pathname = "/tender-executive-dashboard-production"; x.href
        for c in list("supplyUrl") {
            let u = str_of(field(c, "u"));
            match c.as_obj().and_then(|o| o.get("want")).and_then(opt_str) {
                Some(want) => assert_eq!(with_database(u, "tender-executive-dashboard-production").unwrap(), want, "{u}"),
                None => assert_eq!(with_database(u, "tender-executive-dashboard-production").unwrap_err().to_string(), str_of(field(c, "error")), "{u}"),
            }
        }
    }
}
