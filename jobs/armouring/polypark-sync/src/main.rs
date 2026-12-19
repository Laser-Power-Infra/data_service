//! The Poly Park (Dhulagori) sync: Club & Run orders, conductor jobs, the HT plan input and a new card version, from the
//! SFG Data API into the plant's own tables. Rewritten from armouring-dashboard scripts/polypark-club-sync.ts with
//! lib/cards/clone.ts (the SFG read), lib/dhulagori/polypark-sync.ts, club-sync.ts, conductor-rules.ts, ht-plan.ts,
//! ht-load.ts, ht-rules.ts, other-routes.ts, lot-sheet.ts, kgp-transfers.ts, order-parts.ts, make-cards.ts, cards.ts and
//! the parts of lib/club/club.ts, lib/club/load.ts (`ppCounts`, `ppSizes`), lib/club/polypark.ts (`countOf`,
//! `armourSizeOf`, `gradeOf`, `parseArmour`) and lib/cards/v5/rules.ts they call, at armouring commit 1bc8bba: Poly Park
//! HT rules v13 (data/polypark_ht_rules.json: curing, E6 insulation HOD lines, P7-P15) and the cards rules of 18-Dec-26
//! (data/polypark_cards_v5_rules.json); the lot sheet's Strip-Wire Count tab is read with the lots (P13).
//! Cannot match (rule 9): the wording of a Google or database error, stored as `lastError` of pp_ht_lots /
//! pp_kgp_transfers when a sheet read fails, or printed to stderr; the exit code matches.
//!
//! `--dry` prints what the SFG read holds and writes nothing. Without it the whole sync runs, `cards: true` included:
//! that is a new card version as ROWS in card_issues / card_plan / card5_* (no PDF is made).
//! Left out: Kharagpur transfer challans in the plan (`loadHtPlan` never passes them) and the sync's `cards: false`
//! branch, which this script never takes.

mod cards;
mod club;
mod conductor;
mod lots;
mod plan;
mod rules;
mod sfg;
mod util;

#[cfg(test)]
mod tests;

use std::future::Future;

use anyhow::{bail, Result};
use job_base::{json, say, Db, Value};

/// `db.$transaction(async (tx) => ...)`: the writes of `work` happen together or not at all.
pub async fn tx<T>(db: &Db, work: impl Future<Output = Result<T>>) -> Result<T> {
    db.begin().await?;
    match work.await {
        Ok(v) => {
            db.commit().await?;
            Ok(v)
        }
        Err(e) => {
            db.rollback().await?;
            Err(e)
        }
    }
}

/// `(await db.setting.findUnique({ where: { key } }))?.value`: None when there is no such setting.
pub async fn setting(db: &Db, key: &str) -> Result<Option<Value>> {
    Ok(db.one(&format!("select value from {} where key = $1", db.t("settings")), &[json!(key)]).await?.map(|r| r["value"].clone()))
}

/// syncPolyPark(db, c, { cards: true }).
async fn sync_poly_park(db: &Db, c: &sfg::Clone) -> Result<Value> {
    let club = club::sync_poly_park_club(db, c).await?;
    // Open conductor jobs for the conductor machine rules (MD 09-Dec-26); machines are worked out when shown.
    let jobs = conductor::poly_park_conductor_jobs(c)?;
    conductor::store_conductor_jobs(db, &jobs, &c.pulled_at).await?;
    let routed = conductor::route_jobs(&jobs, &conductor::latest_conductor_rules(db).await?);
    // HT cable plan input (MD rules 12-Dec-26, A2): the stage balances, HODs and BOMs of this fresh SFG read.
    let ht = plan::ht_input_from_clone(c)?;
    plan::store_ht_input(db, &ht).await?;
    // A5: the lots of the Club & Run working sheet (read only), then Kharagpur HT core sent by transfer challan.
    let lot_sheet = lots::sync_lot_sheet(db, club::PP_SERIES).await?;
    let kgp_transfers = lots::sync_kgp_transfers(db).await?;
    let made = cards::make_pp_cards(db, "sync:polypark").await?;
    Ok(json!({
        "club": club, "htOrders": ht.orders.len(), "lotSheet": lot_sheet, "kgpTransfers": kgp_transfers,
        "cards": made.unwrap_or_else(|| json!("plan unchanged")),
        "conductorJobs": jobs.len(), "byCode": conductor::by_code(routed),
    }))
}

#[tokio::main]
async fn main() {
    job_base::run(async {
        let Some(c) = sfg::read_sfg().await? else { bail!("Set SFG_DATA_API_URL in .env") };
        if std::env::args().any(|a| a == "--dry") {
            let t = club::poly_park_tables(&c)?;
            say!(json!({ "pulledAt": c.pulled_at, "orders": t.orders.len(), "approved": t.orders.iter().filter(|o| o.approved).count(), "lines": t.lines.len(), "bomLines": t.bom.len(), "leftOut": t.left.json() }));
        } else {
            let db = armouring_common::db().await?.in_schema(armouring_common::plant_schema("dhulagori"));
            say!(sync_poly_park(&db, &c).await?);
        }
        Ok(true)
    })
    .await
}
