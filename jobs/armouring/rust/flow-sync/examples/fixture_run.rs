//! Test only: runs the whole job against the database in DATABASE_URL with its four outside sources (Google Sheets,
//! the SFG Data API, the tender dashboard, Gmail) served from a JSON file, so it can be compared with the old script
//! with no secrets. The file: { "<sfg table>": [rows], "sheets": { id: { tab: [[cells]] } },
//! "dashboard": { "/api/...": json }, "gmail": { "ids": [..], "messages": { id: message } } }.
//! `fixture_run <file> [source ...]`

use anyhow::{anyhow, Result};
use armouring_flow_sync::feeds::Feeds;
use job_base::Value;

struct Fixtures(Value);

impl Feeds for Fixtures {
    async fn sheet(&self, id: &str, ranges: &[String]) -> Result<Vec<Vec<Vec<Value>>>> {
        let re = regex::Regex::new(r"^'(.*)'!A(\d+):[A-Z]+(\d+)?$").unwrap();
        ranges
            .iter()
            .map(|r| {
                let m = re.captures(r).ok_or_else(|| anyhow!("Unable to parse range: {r}"))?;
                let tab = self.0["sheets"][id][m[1].replace("''", "'")].as_array().ok_or_else(|| anyhow!("Unable to parse range: {r}"))?;
                let from = m[2].parse::<usize>()? - 1;
                let to = m.get(3).map_or(tab.len(), |t| t.as_str().parse().unwrap_or(0)).min(tab.len());
                Ok(tab.get(from..to.max(from)).unwrap_or(&[]).iter().map(|row| row.as_array().cloned().unwrap_or_default()).collect())
            })
            .collect()
    }

    async fn table(&self, name: &str, _cols: &[&str]) -> Result<Vec<Value>> {
        self.0[name].as_array().cloned().ok_or_else(|| anyhow!("{name}: HTTP 404"))
    }

    async fn dashboard(&self, path: &str) -> Result<Value> {
        match self.0["dashboard"].get(path) {
            Some(body) => Ok(body.clone()),
            None => Err(anyhow!("Tender dashboard {path}: HTTP 404")),
        }
    }

    async fn mail_page(&self, _: &str, q: &str, max_results: usize, _: Option<&str>) -> Result<(Vec<String>, Option<String>)> {
        let after = regex::Regex::new(r"\bafter:(\d+)").unwrap().captures(q).and_then(|m| m[1].parse::<f64>().ok());
        let gmail = &self.0["gmail"];
        let ids = gmail["ids"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|id| after.is_none_or(|a| armouring_flow_sync::parse::number(&gmail["messages"][id]["internalDate"]) / 1000.0 > a));
        Ok((ids.take(max_results).map(str::to_owned).collect(), None))
    }

    async fn mail(&self, _: &str, id: &str) -> Result<Value> {
        Ok(self.0["gmail"]["messages"][id].clone())
    }
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let fixtures = Fixtures(serde_json::from_str(&std::fs::read_to_string(args.first().ok_or_else(|| anyhow!("fixture_run <file> [source ...]"))?)?)?);
        let db = armouring_common::db().await?;
        armouring_flow_sync::flow_sync(&db, &fixtures, &args[1..]).await
    })
    .await
}
