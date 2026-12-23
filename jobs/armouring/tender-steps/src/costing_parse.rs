//! The costing sheets to the parsing queue, once the `costing` step has refreshed their links. armouring's own route does
//! it (app/api/jobs/costing-parse/route.ts, armouring c540fa9): each docket with a web link and no parsed costing yet goes
//! to the RabbitMQ queue `automation-v2:parsing`, and the worker answers armouring's /api/costing/parsed. Only the call is
//! made here, so the message keeps one author. The route only counts, and sends nothing, in a dry run and until
//! COSTING_PARSE_SEND=1 is set.

use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use job_base::{json, say, Value};

fn setting(name: &str) -> Result<String> {
    std::env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).ok_or_else(|| anyhow!("{name} is not set"))
}

/// All went well: a 2xx answer that says ok, counted the dockets (a redirect can turn the POST into the route's GET, which says
/// ok and does nothing) and lists none the queue refused (the route answers 200 when only some failed).
fn went_well(success: bool, answer: &str) -> bool {
    let Ok(body) = serde_json::from_str::<Value>(answer) else { return false };
    success && body["ok"] == true && body["due"].is_number() && body["failed"].as_array().is_none_or(|f| f.is_empty())
}

pub async fn run() -> Result<bool> {
    let send = !job_base::dry() && std::env::var("COSTING_PARSE_SEND").is_ok_and(|v| v.trim() == "1");
    let url = format!("{}/api/jobs/costing-parse", setting("ARMOURING_APP_SERVER")?.trim_end_matches('/'));
    let secret = setting("ARMOURING_JOB_SECRET")?;
    // The route may work for 300 s, longer than http() waits. No retry: it would queue the same dockets again.
    let res = job_base::http().post(&url).bearer_auth(secret).json(&json!({ "dryRun": !send })).timeout(Duration::from_secs(320)).send().await.context("armouring costing-parse")?;
    let status = res.status();
    let answer = res.text().await.context("armouring costing-parse")?;
    say!(format!("[CostingParse] {}: HTTP {}", if send { "send" } else { "count only" }, status.as_u16()), answer.clone());
    Ok(went_well(status.is_success(), &answer))
}

#[cfg(test)]
mod tests {
    use super::went_well;

    #[test]
    fn only_a_full_success_passes() {
        assert!(went_well(true, r#"{"ok":true,"dryRun":true,"withLink":4177,"due":241,"wouldSend":241}"#));
        assert!(went_well(true, r#"{"ok":true,"withLink":4177,"due":2,"published":2,"failed":[]}"#));
        assert!(!went_well(true, r#"{"ok":true,"withLink":4177,"due":2,"published":1,"failed":["ENQ-1"]}"#));
        assert!(!went_well(false, r#"{"ok":false,"error":"AUTOMATION_V2_CLIENT_ID is not set"}"#));
        assert!(!went_well(true, r#"{"ok":true,"auth":"ok"}"#));
        assert!(!went_well(true, "<html>sign in</html>"));
    }
}
