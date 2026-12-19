//! lib/tenderexec/services/smartsheetCostingSync.ts `syncCostingFromSmartsheet()`: a tender_merged row with a docket
//! and no costing rows gets the items the sales enquiry item list has for its docket, as CostingSheetDetails rows.

use std::{collections::HashMap, sync::LazyLock};

use anyhow::Result;
use indexmap::{IndexMap, IndexSet};
use job_base::{db::where_sql, js, json, say, Value};
use regex::Regex;
use serde::Serialize;

use crate::smartsheet::{self, cell_text};

const DOCKET_COL: &str = "DOCKET NO.";
const ITEM_COL: &str = "PROPOSE ERP ITEM NAME @ CODE";
const QTY_COL: &str = "QTY";

/// `COSTING_SHEET_ID`, also what the route answers as `sheetId`.
pub fn sheet_id() -> String {
    std::env::var("SALES_ENQUIRY_ITEM_LIST_ERP_ID").ok().map(|v| js::trim(&v).to_string()).filter(|v| !v.is_empty()).unwrap_or_else(|| "2033506099089284".into())
}

/// CostingSyncStats, its keys in their order.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_candidates: u64,
    pub total_sheet_rows: u64,
    pub matched: u64,
    pub not_found: u64,
    pub parsed_items: u64,
    pub skipped_empty: u64,
    pub skipped_no_name: u64,
    pub created: u64,
    pub schedule_found: u64,
    pub schedule_missing: u64,
    pub qty_present: u64,
    pub qty_missing: u64,
    pub errors: u64,
}

static QTY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"-?[0-9]+(?:\.[0-9]+)?").expect("qty pattern"));

/// `parseQtyNumeric`: the first number once commas are gone, as text.
fn parse_qty(v: Option<&str>) -> Option<String> {
    let v = v.filter(|v| !v.is_empty())?;
    QTY.find(&v.replace(',', "")).map(|m| m.as_str().to_string())
}

/// The item cell "NAME @ CODE" as the row loop reads it: (name, code), the code being the name when there is none.
fn name_and_code(raw: &str) -> (String, String) {
    let parts: Vec<&str> = raw.split('@').collect();
    let name = js::trim(parts[0]).to_string();
    let code = if parts.len() > 1 { js::trim(parts[1]) } else { "" };
    let code = if code.is_empty() { name.clone() } else { code.to_string() };
    (name, code)
}

/// The code the Items lookup is asked for: `(parts[1]?.trim() || parts[0]?.trim() || "").trim()`.
fn lookup_code(raw: &str) -> String {
    let mut parts = raw.split('@');
    let first = js::trim(parts.next().unwrap_or(""));
    let second = parts.next().map(js::trim).unwrap_or("");
    (if second.is_empty() { first } else { second }).to_string()
}

struct Item {
    raw: String,
    qty_raw: Option<String>,
    row_number: Value,
}

pub async fn sync(db: &crate::LazyDb) -> Result<Stats> {
    let mut stats = Stats::default();
    let db = db.get().await?;

    // Prisma's `CostingSheetDetails: { none: {} }` is a NOT IN on the relation's key: the same statement keeps the same row order.
    let candidates = db
        .rows(
            &format!(
                r#"select "id", "docketNo" from {} where ("docketNo" is not null and (not "docketNo" = $1) and "id" not in (select "tenderMergedId" from {} where "tenderMergedId" is not null))"#,
                db.t("tender_merged"),
                db.t("CostingSheetDetails")
            ),
            &[json!("")],
        )
        .await?;
    stats.total_candidates = candidates.len() as u64;
    let total = candidates.len();
    if total == 0 {
        say!("[CostingSync] No candidates found — all tenders either have no docketNo or already have CostingSheetDetails.");
        return Ok(stats);
    }
    say!(format!("[CostingSync] {total} candidates (docketNo present, 0 costing rows)."));

    let sheet = match smartsheet::fetch(Some(&sheet_id())).await {
        Ok(s) => s,
        Err(e) => {
            say!("[CostingSync] Failed to fetch Smartsheet:", e.to_string());
            stats.errors += 1;
            return Ok(stats);
        }
    };
    say!(format!("[CostingSync] Sheet \"{}\" (id={}) — {} columns, {} rows.", js::text(&sheet.name), js::text(&sheet.id), sheet.columns.len(), sheet.rows.len()));
    stats.total_sheet_rows = sheet.rows.len() as u64;

    let index: HashMap<&str, f64> = sheet.columns.iter().filter_map(|c| c.title.as_deref().filter(|t| !t.is_empty()).map(|t| (t, c.id))).collect();
    say!("[CostingSync] All columns:");
    for col in &sheet.columns {
        say!(format!("  [{}] \"{}\"", js::num_str(col.id), col.title.as_deref().unwrap_or("undefined")));
    }
    let present = |c: Option<&f64>| c.copied().filter(|id| *id != 0.0);
    let Some(docket_col) = present(index.get(DOCKET_COL)) else {
        say!(format!("[CostingSync] Column \"{DOCKET_COL}\" not found. Aborting."));
        stats.errors += 1;
        return Ok(stats);
    };
    let Some(item_col) = present(index.get(ITEM_COL)) else {
        say!(format!("[CostingSync] Column \"{ITEM_COL}\" not found. Aborting."));
        stats.errors += 1;
        return Ok(stats);
    };
    let qty_col = present(index.get(QTY_COL));
    if qty_col.is_none() {
        say!(format!("[CostingSync] Column \"{QTY_COL}\" not found — qty will be null for all rows."));
    }
    // `qtyColId ?? "N/A"`: an id of 0 would still print
    let qty_shown = index.get(QTY_COL).map(|id| js::num_str(*id)).unwrap_or_else(|| "N/A".into());
    say!(format!("[CostingSync] Using columns: docketColId={} itemColId={} qtyColId={qty_shown}", js::num_str(docket_col), js::num_str(item_col)));

    // sheet rows by docket (lowercased, trimmed), in the sheet's order
    let mut sheet_map: IndexMap<String, Vec<Item>> = IndexMap::new();
    for row in &sheet.rows {
        let Some(docket) = cell_text(&row.cells, Some(docket_col)) else { continue };
        let Some(raw) = cell_text(&row.cells, Some(item_col)) else { continue };
        let qty_raw = qty_col.and_then(|c| cell_text(&row.cells, Some(c)));
        sheet_map.entry(js::trim(&docket.to_lowercase()).to_string()).or_default().push(Item { raw, qty_raw, row_number: row.row_number.clone() });
    }
    say!(format!("[CostingSync] Sheet has {} unique docket entries with items.", sheet_map.len()));

    let codes: IndexSet<String> = sheet_map.values().flatten().map(|i| lookup_code(&i.raw)).filter(|c| !c.is_empty()).collect();
    let mut schedules: HashMap<String, Value> = HashMap::new();
    if !codes.is_empty() {
        let mut params = Vec::new();
        let cond = where_sql(&json!({ "itemcode": { "in": codes.iter().collect::<Vec<_>>() } }), &mut params)?;
        let items = db.rows(&format!(r#"select t."itemcode", t."itemSchedule" from {} t where {cond}"#, db.t("Items")), &params).await?;
        for row in &items {
            schedules.insert(js::trim(&row["itemcode"].as_str().unwrap_or_default().to_lowercase()).to_string(), row["itemSchedule"].clone());
        }
        say!(format!("[CostingSync] Items lookup: {} of {} codes matched.", items.len(), codes.len()));
    }

    let mut to_create = Vec::new();
    for (i, candidate) in candidates.iter().enumerate() {
        let idx = i + 1;
        let docket = candidate["docketNo"].as_str().unwrap_or_default();
        let id = &candidate["id"];
        let items = sheet_map.get(js::trim(&docket.to_lowercase())).filter(|v| !v.is_empty());
        let Some(items) = items else {
            stats.not_found += 1;
            say!(format!("[{idx}/{total}] MISS   docket=\"{docket}\" tenderId={} → no sheet rows", js::text(id)));
            continue;
        };
        stats.matched += 1;
        say!(format!("\n[{idx}/{total}] HIT    docket=\"{docket}\" tenderId={} → {} sheet row(s)", js::text(id), items.len()));

        for item in items {
            let (name, code) = name_and_code(&item.raw);
            let row_number = js::text(&item.row_number);
            if code.is_empty() && name.is_empty() {
                stats.skipped_empty += 1;
                say!(format!("  row {row_number}: raw=\"{}\" → SKIP (empty after parse)", item.raw));
                continue;
            }
            if name.is_empty() {
                stats.skipped_no_name += 1;
                say!(format!("  row {row_number}: raw=\"{}\" → SKIP (name missing, code=\"{code}\")", item.raw));
                continue;
            }
            let qty = parse_qty(item.qty_raw.as_deref());
            let schedule = schedules.get(js::trim(&code.to_lowercase())).cloned().unwrap_or(Value::Null);
            if schedule.as_str().is_some_and(|s| !s.is_empty()) {
                stats.schedule_found += 1;
            } else {
                stats.schedule_missing += 1;
            }
            if qty.is_some() {
                stats.qty_present += 1;
            } else {
                stats.qty_missing += 1;
            }
            stats.parsed_items += 1;
            let schedule_shown = schedule.as_str().unwrap_or("NOT FOUND").to_string();
            to_create.push(json!({ "tenderMergedId": id, "itemCode": code, "itemSchedule": schedule, "proposedErpItemName": name, "proposedErpQuantity": qty }));
            say!(format!("  row {row_number}: raw=\"{}\" qtyRaw=\"{}\"", item.raw, item.qty_raw.as_deref().unwrap_or("—")));
            say!(format!("    → name=\"{name}\" code=\"{code}\" schedule=\"{schedule_shown}\" qty=\"{}\"", qty.as_deref().unwrap_or("null")));
        }
    }

    if to_create.is_empty() {
        say!("\n[CostingSync] Nothing to insert.");
    } else {
        stats.created = db.create_many("CostingSheetDetails", to_create, false).await?;
        say!(format!("\n[CostingSync] DB createMany: {} rows inserted.", stats.created));
    }

    let s = &stats;
    say!(format!(
        "\n[CostingSync] Summary: matched={} notFound={} created={} skippedNoName={} skippedEmpty={} scheduleFound={} scheduleMissing={} qtyPresent={} qtyMissing={}",
        s.matched, s.not_found, s.created, s.skipped_no_name, s.skipped_empty, s.schedule_found, s.schedule_missing, s.qty_present, s.qty_missing
    ));
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    // expected values: the old expressions run in Node 24 (arm-old:1bc8bba)
    fn item_cells_split_as_the_old_code_did() {
        assert_eq!(name_and_code(" CABLE 4C @ ABC123 "), ("CABLE 4C".into(), "ABC123".into()));
        assert_eq!(name_and_code("CABLE 4C"), ("CABLE 4C".into(), "CABLE 4C".into()));
        assert_eq!(name_and_code("CABLE @ "), ("CABLE".into(), "CABLE".into()));
        assert_eq!(name_and_code(" @ X1"), ("".into(), "X1".into()));
        assert_eq!(name_and_code("A @ B @ C"), ("A".into(), "B".into()));
        assert_eq!(lookup_code(" @ X1"), "X1");
        assert_eq!(lookup_code("CABLE @ "), "CABLE");
        assert_eq!(lookup_code("CABLE"), "CABLE");
    }

    #[test]
    fn qty_is_the_first_number_without_commas() {
        assert_eq!(parse_qty(Some("1,250.5 MTR")).as_deref(), Some("1250.5"));
        assert_eq!(parse_qty(Some("approx -3 km")).as_deref(), Some("-3"));
        assert_eq!(parse_qty(Some("5.")).as_deref(), Some("5"));
        assert_eq!(parse_qty(Some("NA")), None);
        assert_eq!(parse_qty(None), None);
    }
}
