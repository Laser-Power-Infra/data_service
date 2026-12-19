//! Google APIs with a service account, read only: the token, and the Sheets and Drive calls the jobs use.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};

pub const SHEETS_READ: &str = "https://www.googleapis.com/auth/spreadsheets.readonly";
pub const DRIVE_META_READ: &str = "https://www.googleapis.com/auth/drive.metadata.readonly";

pub struct Google {
    token: String,
    http: reqwest::Client,
}

impl Google {
    /// Signs in as the service account. `key` is its private key as the env file holds it (a literal \n for each line
    /// break is fine). `subject` is the person it acts for, when the job uses domain-wide delegation.
    pub async fn service_account(email: &str, key: &str, scopes: &[&str], subject: Option<&str>) -> Result<Google> {
        let now = chrono::Utc::now().timestamp();
        let mut claims = json!({ "iss": email, "scope": scopes.join(" "), "aud": "https://oauth2.googleapis.com/token", "iat": now, "exp": now + 3600 });
        if let Some(s) = subject {
            claims["sub"] = json!(s);
        }
        let pem = key.replace("\\n", "\n");
        let signing = jsonwebtoken::EncodingKey::from_rsa_pem(pem.as_bytes()).context("the Google service account key is not a PEM private key")?;
        let jwt = jsonwebtoken::encode(&jsonwebtoken::Header::new(jsonwebtoken::Algorithm::RS256), &claims, &signing)?;
        let http = crate::http();
        let res = http.post("https://oauth2.googleapis.com/token").form(&[("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"), ("assertion", jwt.as_str())]).send().await?;
        let status = res.status();
        let body: Value = res.json().await?;
        let token = body["access_token"].as_str().ok_or_else(|| anyhow!("Google sign-in failed (HTTP {status}): {}", body["error_description"].as_str().unwrap_or("no reason given")))?;
        Ok(Google { token: token.to_string(), http })
    }

    /// A GET on any Google API URL, as JSON.
    pub async fn get(&self, url: &str, query: &[(&str, &str)]) -> Result<Value> {
        let res = self.http.get(url).bearer_auth(&self.token).query(query).send().await?;
        let status = res.status();
        if !status.is_success() {
            let body: Value = res.json().await.unwrap_or(Value::Null);
            bail!("{}", body["error"]["message"].as_str().map(str::to_owned).unwrap_or_else(|| format!("Google: HTTP {status}")));
        }
        // a body cut off or not JSON is a failed call, never an empty sheet
        res.json().await.with_context(|| format!("Google: reading the answer from {url}"))
    }

    /// Several ranges of one spreadsheet in one request: per range, its rows of cells. Values are unformatted and
    /// dates are Sheets serial numbers, exactly as the Node jobs ask for them.
    pub async fn batch_get(&self, spreadsheet_id: &str, ranges: &[&str]) -> Result<Vec<Vec<Vec<Value>>>> {
        let mut query = vec![("valueRenderOption", "UNFORMATTED_VALUE"), ("dateTimeRenderOption", "SERIAL_NUMBER")];
        query.extend(ranges.iter().map(|r| ("ranges", *r)));
        let mut body = self.get(&format!("https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values:batchGet"), &query).await?;
        // The cells are moved out of the parsed body, never cloned: a big tab would otherwise be held twice.
        let grid = |mut v: Value| -> Vec<Vec<Value>> {
            match v["values"].take() {
                Value::Array(rows) => rows.into_iter().map(|r| if let Value::Array(cells) = r { cells } else { Vec::new() }).collect(),
                _ => Vec::new(),
            }
        };
        Ok(match body["valueRanges"].take() {
            Value::Array(ranges) => ranges.into_iter().map(grid).collect(),
            _ => Vec::new(),
        })
    }

    /// The newest Google Sheet shared with the account whose title contains `part`: (id, name).
    pub async fn newest_sheet_titled(&self, part: &str) -> Result<Option<(String, String)>> {
        let escaped = part.replace('\\', "\\\\").replace('\'', "\\'");
        let q = format!("name contains '{escaped}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
        let body = self
            .get("https://www.googleapis.com/drive/v3/files", &[("q", q.as_str()), ("orderBy", "createdTime desc"), ("pageSize", "1"), ("fields", "files(id,name)"), ("supportsAllDrives", "true"), ("includeItemsFromAllDrives", "true")])
            .await?;
        let f = &body["files"][0];
        Ok(f["id"].as_str().map(|id| (id.to_string(), f["name"].as_str().unwrap_or(part).to_string())))
    }
}
