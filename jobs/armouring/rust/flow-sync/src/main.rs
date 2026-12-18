//! Business Flow sync (see lib.rs). Run with no arguments for every source, or name the sources to run.

use armouring_flow_sync::feeds::Live;

#[tokio::main]
async fn main() {
    job_base::run(async {
        // --dry belongs to the job runner (job_base::dry), not to the list of sources
        let args: Vec<String> = std::env::args().skip(1).filter(|a| a != "--dry").collect();
        if let Some(message) = armouring_flow_sync::unknown_sources(&args) {
            job_base::say!(message);
            // the old script exits 2 here; job_base::run can only say 1, so a real run leaves by itself
            if !job_base::dry() {
                std::process::exit(2);
            }
            return Ok(false);
        }
        let db = armouring_common::db().await?;
        armouring_flow_sync::flow_sync(&db, &Live::default(), &args).await
    })
    .await
}
