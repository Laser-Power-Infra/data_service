//! lib/tenderexec/smartsheet.ts: one GET of a whole sheet, with the tender desk's own error texts, and the services'
//! shared `getCellValue`.

use std::env;

use anyhow::{anyhow, bail, Result};
use job_base::{js, Value};
use serde::Deserialize;

/// A sheet as the services read it. Ids are JavaScript numbers (f64), so they compare and print as Node's did.
#[derive(Deserialize)]
pub struct Sheet {
    #[serde(default)]
    pub id: Value,
    #[serde(default)]
    pub name: Value,
    // shortcut: a reply with no "columns"/"rows" reads as empty, where Node threw a TypeError in places; Smartsheet always sends both.
    #[serde(default)]
    pub columns: Vec<Column>,
    #[serde(default)]
    pub rows: Vec<Row>,
}

#[derive(Deserialize)]
pub struct Column {
    pub id: f64,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    #[serde(default)]
    pub row_number: Value,
    #[serde(default)]
    pub cells: Vec<Cell>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    #[serde(default)]
    pub column_id: Option<f64>,
    #[serde(default)]
    pub value: Value,
    #[serde(default)]
    pub display_value: Value,
}

/// The services' `getCellValue`: the display value, else the value, as trimmed text; None when blank. A display
/// value that is there but blank gives None, without looking at the value.
pub fn cell_text(cells: &[Cell], column: Option<f64>) -> Option<String> {
    let column = column?;
    let cell = cells.iter().find(|c| c.column_id == Some(column))?;
    let v = [&cell.display_value, &cell.value].into_iter().find(|v| !v.is_null())?;
    Some(js::trim(&js::text(v)).to_string()).filter(|t| !t.is_empty())
}

/// A JavaScript number as JSON.stringify writes it: a whole number without ".0".
pub fn num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 1e18 {
        (x as i64).into()
    } else {
        x.into()
    }
}

/// `fetchSmartsheet()` (sheet None: SMARTSHEET_SHEET_ID) and `fetchSmartsheetById(id)`.
pub async fn fetch(sheet: Option<&str>) -> Result<Sheet> {
    // `??`: a TENDER_EXEC_ token that is set but empty is still the one used, and fails.
    let token = env::var("TENDER_EXEC_SMARTSHEET_API_TOKEN").ok().or_else(|| env::var("SMARTSHEET_API_TOKEN").ok()).unwrap_or_default();
    if js::trim(&token).is_empty() {
        bail!("SMARTSHEET_API_TOKEN is missing or empty in environment variables.");
    }
    let (sheet_id, verify) = match sheet {
        Some(id) => (id.to_string(), "the sheet ID"),
        None => (env::var("SMARTSHEET_SHEET_ID").unwrap_or_default(), "SMARTSHEET_SHEET_ID"),
    };
    if js::trim(&sheet_id).is_empty() {
        bail!(if sheet.is_some() { "Sheet ID is missing or empty." } else { "SMARTSHEET_SHEET_ID is missing or empty in environment variables." });
    }
    let url = format!("https://api.smartsheet.com/2.0/sheets/{}", js::trim(&sheet_id));
    // Node's fetch says only "fetch failed" when the request cannot be made; the cause goes to stderr, outside the report.
    let res = job_base::http().get(&url).bearer_auth(js::trim(&token)).header("Content-Type", "application/json").send().await.map_err(|e| {
        eprintln!("Smartsheet {url}: {e:?}");
        anyhow!("Network error reaching Smartsheet API: fetch failed")
    })?;
    let status = res.status().as_u16();
    if !res.status().is_success() {
        let body = res.text().await.unwrap_or_default();
        bail!(match status {
            401 => format!("Invalid or expired Smartsheet API token (401). Body: {body}"),
            403 => format!("Access forbidden for sheet {sheet_id}. Ensure the token has read access (403). Body: {body}"),
            404 => format!("Sheet {sheet_id} not found. Verify {verify} is correct (404). Body: {body}"),
            429 => "Smartsheet API rate limit exceeded. Please retry shortly (429).".to_string(),
            _ => format!("Unexpected Smartsheet API error ({status}). Body: {body}"),
        });
    }
    Ok(serde_json::from_slice(&res.bytes().await?)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cells(v: Value) -> Vec<Cell> {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn a_cell_reads_as_get_cell_value_did() {
        let c = cells(json!([
            {"columnId": 1, "value": 5.0, "displayValue": " 5 "},
            {"columnId": 2, "value": "x", "displayValue": "  "},
            {"columnId": 3, "value": 12.5},
            {"columnId": 4, "value": true},
            {"columnId": 5},
            {"columnId": 1, "value": "second"}
        ]));
        assert_eq!(cell_text(&c, Some(1.0)).as_deref(), Some("5")); // the first cell of the column
        assert_eq!(cell_text(&c, Some(2.0)), None); // a blank display value does not fall back to the value
        assert_eq!(cell_text(&c, Some(3.0)).as_deref(), Some("12.5"));
        assert_eq!(cell_text(&c, Some(4.0)).as_deref(), Some("true"));
        assert_eq!(cell_text(&c, Some(5.0)), None);
        assert_eq!(cell_text(&c, Some(9.0)), None);
        assert_eq!(cell_text(&c, None), None);
    }

    #[test]
    fn ids_print_as_javascript_numbers() {
        assert_eq!(num(5489561983815556.0).to_string(), "5489561983815556");
        assert_eq!(num(1.5).to_string(), "1.5");
    }
}
