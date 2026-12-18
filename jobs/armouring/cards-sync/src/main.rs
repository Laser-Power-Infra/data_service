//! Rewritten from jobs/armouring/scripts/sync-sources.ts (`node scripts/sync-sources.ts --db=app|test`), which calls
//! syncSources of lib/cards/load.ts. What that call runs, and so what is ported here:
//!   load.ts     syncSources, timed, sync (the `trigger = "sync"`, not-clubOnly path)         -> sync.rs
//!   sources.ts  readSources (the S4 sheet), parseSources (men per shift only: every other table is
//!               built from the SFG API), pullCheck, istTime, storeSources                    -> sync.rs
//!   clone.ts    readSfg, readSfgApi, apiTable, withClone, doneOf, stageOf; build-drums.ts sizeText -> sfg.rs
//!   club.ts     refreshClub, sfgBalances, refreshOrders, parseFgItem, newOrders, lotTotals    -> club.rs
//!   snapshot.ts snapshotData, inputChanges, storeSnapshot                                     -> sync.rs
//!   plan.ts     ppcOrders                                                                     -> sync.rs
//!   (V8's JSON.parse error texts, which the old code stores as the reason an API read failed)       -> v8json.rs
//! Not ported because the path never reaches it: buildCards and everything the card planner, labour, drums, PDF,
//! embossing and rules code does; the Card plan tabs; clubOnly / sfgAt; fromSnapshot.
//!
//! The old readSfgApi first sends `POST <api>/api/scheduler/sfg-sync` (a call that makes ANOTHER service pull from SFG)
//! when SFG_DATA_API_KEY is set. The old script does that in its dry run too (the Prisma hook cannot stop a fetch).
//! This job leaves the request out in a dry run and sends it in a real run, as the old one does.
//! The cargo feature `parity` (off in the shipped build) reads the S4 grid from the file CARDS_SYNC_S4_FIXTURE, for a test bed with no Google.

mod club;
mod j;
mod sfg;
mod sync;
mod v8json;
#[cfg(test)]
mod tests;

/// A Prisma field name as the database's column: `conductorBalCoreKm` -> `conductor_bal_core_km`.
pub fn snake(field: &str) -> String {
    field.chars().fold(String::new(), |mut s, c| {
        if c.is_ascii_uppercase() {
            s.push('_');
        }
        s.push(c.to_ascii_lowercase());
        s
    })
}

#[tokio::main]
async fn main() {
    job_base::run(sync::main()).await
}
