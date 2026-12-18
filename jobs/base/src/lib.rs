//! What every Rust job shares: the dry-run report, the database, HTTP, Google, and helpers that behave like the
//! JavaScript the jobs were rewritten from. README, "Migrating a script" says how a job uses this.

pub mod db;
pub mod google;
pub mod js;
pub mod plan;

pub use db::Db;
pub use plan::{dry, say_args};
pub use serde_json::{json, Value};

/// Prints like console.log and, in a dry run, puts the same values in the report.
/// `say!("rows", 5, json!({"ok": true}))`
#[macro_export]
macro_rules! say {
    ($($x:expr),* $(,)?) => { $crate::say_args(vec![$($crate::json!($x)),*]) };
}

/// One HTTP client for a job: 3 minutes a request, as the Node jobs allow.
pub fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(std::time::Duration::from_secs(180)).build().expect("http client")
}

/// Runs a job to its end and exits: 0 when it says all went well, 1 when it says not or fails.
/// The report's last line is written here, so a job cannot forget it.
pub async fn run<F>(job: F) -> !
where
    F: std::future::Future<Output = anyhow::Result<bool>>,
{
    #[allow(deprecated)] // ring builds with a C compiler alone; the newer default needs more in the image
    let _ = rustls::crypto::ring::default_provider().install_default();
    plan::start();
    let code = match job.await {
        Ok(true) => 0,
        Ok(false) => 1,
        // An error the old script did not catch goes to stderr only, and Node exits 1: so no report line here.
        // A job whose old script catches the error and prints it says so itself with say!.
        Err(e) => {
            eprintln!("{e:#}");
            1
        }
    };
    plan::end(code);
    std::process::exit(code)
}
