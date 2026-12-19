//! data_service: runs the jobs listed in jobs.json one process at a time per job, and records every run in Postgres
//! (SCRIPT_LOG_DB). The runner's own routes (/jobs, /runs, /compare) need the x-api-key header (RUNNER_API_KEY). It also serves the dashboard:
//! the API under /api (session cookie, see auth.rs and api.rs) and the React files from WEB_DIR (default web/dist).
//!
//!   GET  /health                 no key needed
//!   GET  /api/health             liveness for the dashboard's host: status, uptime, time. No session, no database.
//!   GET  /jobs                   every job with its last run
//!   POST /jobs/{name}/run        start a run. ?wait=1 answers when it ends. ?trigger=ofelia labels who asked.
//!                                ?dry=1 is a dry run: the job writes nothing and leaves a report (DRY_RUN, DRY_PLAN).
//!                                Optional JSON body {"args": ["x"]} adds arguments for this run only.
//!   GET  /compare/{name}         the dry-run report of {name} against the one of its rewrite, {name}-rs
//!   GET  /runs?job=&limit=       newest runs first, without logs
//!   GET  /runs/{id}              one run with its log
//!
//! A script that is turned off (scripts.enabled, off until someone turns it on) only does dry runs; a real run is
//! refused with 409. The dashboard switches them, and so do `data_service turn-on <job>...` / `turn-off <job>...`.
//! A script in dry mode (scripts.dry, set on the dashboard) always does a dry run, even on POST /jobs/{name}/run.
//!
//! DASHBOARD_AUTH=off switches the dashboard's sign-in off (everyone is an admin). Unset, or any other value, it is on. While off, only IP addresses, localhost and the names in
//! DASHBOARD_HOSTS (comma separated) may open it, so a web page on another name cannot reach it by DNS rebinding.

use std::{
    collections::{HashMap, HashSet},
    env, fs,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    middleware,
    routing::{get, patch, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, Connection, PgConnection, PgPool, Row};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt},
    process::Command,
    sync::{oneshot, Semaphore},
};
use tower_http::services::{ServeDir, ServeFile};

mod api;
mod auth;
mod compare;

/// The end of a run's output that is kept. A sync prints its counts last, so the tail is the useful part.
const LOG_MAX: usize = 64 * 1024;
/// Times as the API has always given them: UTC, milliseconds, a Z.
const RUN_COLS: &str = "id, job, status, trigger, args, dry, \
    to_char(started_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as started_at, \
    to_char(finished_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as finished_at, \
    duration_ms, exit_code";
/// Held for the runner's whole life, so a second runner on the same database refuses to start: it would mark this
/// one's runs failed at start-up and could start a job this one is running.
const LOCK_KEY: i64 = 0x6461_7461_5f73_7663; // "data_svc"

#[derive(Clone, Deserialize, Serialize)]
struct Job {
    name: String,
    #[serde(default)]
    about: String,
    cwd: String,
    cmd: Vec<String>,
    timeout_secs: u64,
    /// Added to cmd on a dry run, for a script that needs its own flag as well as DRY_RUN=1.
    #[serde(default)]
    dry_args: Vec<String>,
    /// A KEY=VALUE file read at the start of every run and given to the job as its environment (its secrets).
    /// A missing file is not an error: the job then says itself what it lacks.
    #[serde(default)]
    env_file: Option<String>,
}

#[derive(Deserialize)]
struct RunBody {
    #[serde(default)]
    args: Vec<String>,
}

struct App {
    jobs: Vec<Job>,
    db: PgPool,
    /// Jobs with a run going now: a second call for the same job is refused, whoever asks.
    running: Mutex<HashSet<String>>,
    api_key: String,
    /// Where dry-run reports are kept: one file per job, replaced by its next dry run.
    dry_dir: String,
    /// Failed sign-ins per email, for the login limit.
    failures: auth::Failures,
    /// Password hashing runs at most this many at a time.
    hashing: Arc<Semaphore>,
    /// COOKIE_SECURE=true marks the session cookie Secure (only once the dashboard is served over HTTPS).
    cookie_secure: bool,
    /// When the runner started, for /api/health's uptime.
    started: Instant,
    /// False when DASHBOARD_AUTH=off: nobody signs in, everybody is an admin (auth.rs).
    auth_on: bool,
    /// DASHBOARD_HOSTS: host names (lower case, no port) besides IP addresses and localhost that may use the dashboard while sign-in is off.
    allowed_hosts: Vec<String>,
    /// The built React app (WEB_DIR).
    web_dir: String,
}

type Shared = Arc<App>;

impl App {
    fn new(jobs: Vec<Job>, db: PgPool, api_key: String, dry_dir: String, cookie_secure: bool) -> Self {
        App { jobs, db, running: Mutex::new(HashSet::new()), api_key, dry_dir, failures: Default::default(), hashing: Arc::new(Semaphore::new(2)), cookie_secure, started: Instant::now(), auth_on: true, allowed_hosts: vec![], web_dir: "web/dist".into() }
    }
}
type Reply = (StatusCode, Json<Value>);

fn reply(code: StatusCode, body: Value) -> Reply {
    (code, Json(body))
}

fn fail(code: StatusCode, error: impl ToString) -> Reply {
    reply(code, json!({ "error": error.to_string() }))
}

fn db_fail(e: sqlx::Error) -> Reply {
    fail(StatusCode::INTERNAL_SERVER_ERROR, e)
}

impl App {
    /// The key check. Compared without an early exit so timing tells nothing.
    fn authorized(&self, headers: &HeaderMap) -> bool {
        let got = headers.get("x-api-key").map(|v| v.as_bytes()).unwrap_or_default();
        let want = self.api_key.as_bytes();
        got.len() == want.len() && got.iter().zip(want).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
    }
}

/// Connects to the run log: takes the one-runner lock, brings the tables up to date, and closes the runs a previous
/// runner left going. The returned connection holds the lock and must live as long as the runner.
async fn open_db(url: &str) -> Result<(PgPool, PgConnection), String> {
    let mut lock = PgConnection::connect(url).await.map_err(|e| format!("cannot connect to SCRIPT_LOG_DB: {e}"))?;
    let got: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)").bind(LOCK_KEY).fetch_one(&mut lock).await.map_err(|e| e.to_string())?;
    if !got {
        return Err("another data_service is already running on this database (SCRIPT_LOG_DB); refusing to start".into());
    }
    let pool = PgPoolOptions::new().max_connections(8).connect(url).await.map_err(|e| format!("cannot connect to SCRIPT_LOG_DB: {e}"))?;
    sqlx::migrate!("./migrations").run(&pool).await.map_err(|e| format!("cannot update the tables: {e}"))?;
    // A run still marked running at start-up died with the last runner.
    sqlx::query("UPDATE runs SET status = 'failed', finished_at = now(), log = coalesce(log, '') || 'the service restarted while this run was going' WHERE status = 'running'")
        .execute(&pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok((pool, lock))
}

/// What a finished run is called in the runs table: the exit code and the time limit decide, nothing the script printed.
fn classify(exit_code: Option<i32>, timed_out: bool) -> &'static str {
    if timed_out {
        "timeout"
    } else if exit_code == Some(0) {
        "success"
    } else {
        "failed"
    }
}

fn run_json(r: &sqlx::postgres::PgRow, with_log: bool) -> Result<Value, sqlx::Error> {
    let mut v = json!({
        "id": r.try_get::<i64, _>("id")?,
        "job": r.try_get::<String, _>("job")?,
        "status": r.try_get::<String, _>("status")?,
        "trigger": r.try_get::<String, _>("trigger")?,
        "args": r.try_get::<String, _>("args")?,
        "dry": r.try_get::<bool, _>("dry")?,
        "started_at": r.try_get::<String, _>("started_at")?,
        "finished_at": r.try_get::<Option<String>, _>("finished_at")?,
        "duration_ms": r.try_get::<Option<i64>, _>("duration_ms")?,
        "exit_code": r.try_get::<Option<i32>, _>("exit_code")?,
    });
    if with_log {
        v["log"] = json!(r.try_get::<Option<String>, _>("log")?);
    }
    Ok(v)
}

async fn find_run(db: &PgPool, id: i64) -> Result<Option<Value>, sqlx::Error> {
    let row = sqlx::query(&format!("SELECT {RUN_COLS}, log FROM runs WHERE id = $1")).bind(id).fetch_optional(db).await?;
    row.map(|r| run_json(&r, true)).transpose()
}

async fn list_jobs(State(app): State<Shared>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    let rows = match sqlx::query(&format!("SELECT DISTINCT ON (job) {RUN_COLS} FROM runs ORDER BY job, id DESC")).fetch_all(&app.db).await {
        Ok(r) => r,
        Err(e) => return db_fail(e),
    };
    let last = match rows.iter().map(|r| run_json(r, false)).collect::<Result<Vec<Value>, _>>() {
        Ok(l) => l,
        Err(e) => return db_fail(e),
    };
    let on: HashSet<String> = match sqlx::query_scalar("SELECT job FROM scripts WHERE enabled").fetch_all(&app.db).await {
        Ok(j) => j.into_iter().collect(),
        Err(e) => return db_fail(e),
    };
    let running = app.running.lock().unwrap().clone();
    let jobs: Vec<Value> = app
        .jobs
        .iter()
        .map(|j| {
            json!({
                "name": j.name, "about": j.about, "cmd": j.cmd, "dry_args": j.dry_args, "timeout_secs": j.timeout_secs,
                "enabled": on.contains(&j.name),
                "running": running.contains(&j.name),
                "last_run": last.iter().find(|r| r["job"] == j.name.as_str()),
            })
        })
        .collect();
    reply(StatusCode::OK, json!({ "jobs": jobs }))
}

async fn list_runs(State(app): State<Shared>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    let job = q.get("job").cloned();
    let limit = q.get("limit").and_then(|v| v.parse::<i64>().ok()).unwrap_or(50).clamp(1, 500);
    let rows = sqlx::query(&format!("SELECT {RUN_COLS} FROM runs WHERE ($1::text IS NULL OR job = $1) ORDER BY id DESC LIMIT $2"))
        .bind(job)
        .bind(limit)
        .fetch_all(&app.db)
        .await;
    match rows.and_then(|rows| rows.iter().map(|r| run_json(r, false)).collect::<Result<Vec<Value>, _>>()) {
        Ok(r) => reply(StatusCode::OK, json!({ "runs": r })),
        Err(e) => db_fail(e),
    }
}

async fn get_run(State(app): State<Shared>, Path(id): Path<i64>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    match find_run(&app.db, id).await {
        Ok(Some(r)) => reply(StatusCode::OK, r),
        Ok(None) => fail(StatusCode::NOT_FOUND, format!("no run {id}")),
        Err(e) => db_fail(e),
    }
}

async fn run_job(State(app): State<Shared>, Path(name): Path<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap, body: Bytes) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    let Some(job) = app.jobs.iter().find(|j| j.name == name).cloned() else {
        return fail(StatusCode::NOT_FOUND, format!("no job named {name}; GET /jobs lists them"));
    };
    let extra = if body.iter().all(u8::is_ascii_whitespace) {
        Vec::new()
    } else {
        match serde_json::from_slice::<RunBody>(&body) {
            Ok(b) => b.args,
            Err(e) => return fail(StatusCode::BAD_REQUEST, format!("the body must be JSON like {{\"args\": [\"--dry\"]}}: {e}")),
        }
    };
    let trigger = q.get("trigger").cloned().unwrap_or_else(|| "manual".into());
    let dry = q.get("dry").is_some_and(|v| v != "0");
    let (id, dry, task) = match start_run(&app, job, extra, trigger, dry).await {
        Ok(started) => started,
        Err(r) => return r,
    };
    if !q.contains_key("wait") {
        return reply(StatusCode::ACCEPTED, json!({ "run_id": id, "job": name, "status": "running", "dry": dry }));
    }
    let _ = task.await;
    match find_run(&app.db, id).await {
        Ok(Some(r)) => reply(StatusCode::OK, r),
        Ok(None) => fail(StatusCode::INTERNAL_SERVER_ERROR, format!("run {id} was not recorded")),
        Err(e) => db_fail(e),
    }
}

/// Starts a run of `job` and answers with its id, or why it could not start. The row is written and the job run inside
/// one spawned task, so a caller that goes away part-way can never leave the job marked as running.
/// The `bool` it answers with says whether the run is dry: a script in dry mode turns a real-run request into a dry run.
async fn start_run(app: &Shared, job: Job, extra: Vec<String>, trigger: String, dry: bool) -> Result<(i64, bool, tokio::task::JoinHandle<()>), Reply> {
    let mut dry = dry;
    if !dry {
        // A script in dry mode (scripts.dry) only ever does dry runs, whoever starts it. No scripts row counts as off.
        match sqlx::query_as::<_, (bool, bool)>("SELECT enabled, dry FROM scripts WHERE job = $1").bind(&job.name).fetch_optional(&app.db).await {
            Ok(Some((_, true))) => dry = true,
            Ok(Some((true, false))) => {}
            Ok(_) => return Err(fail(StatusCode::CONFLICT, format!("{} is turned off; only dry runs (?dry=1) until it is turned on", job.name))),
            Err(e) => return Err(db_fail(e)),
        }
    }
    if !app.running.lock().unwrap().insert(job.name.clone()) {
        return Err(fail(StatusCode::CONFLICT, format!("{} is already running", job.name)));
    }
    let (tx, rx) = oneshot::channel();
    let app = app.clone();
    let task = tokio::spawn(async move {
        let shown = if dry { format!("[dry run] {}", extra.join(" ")) } else { extra.join(" ") };
        let inserted = sqlx::query_scalar::<_, i64>("INSERT INTO runs (job, status, trigger, args, dry) VALUES ($1, 'running', $2, $3, $4) RETURNING id")
            .bind(&job.name)
            .bind(&trigger)
            .bind(shown.trim())
            .bind(dry)
            .fetch_one(&app.db)
            .await;
        match inserted {
            Ok(id) => {
                let _ = tx.send(Ok(id));
                execute(app, job, id, extra, dry).await;
            }
            Err(e) => {
                app.running.lock().unwrap().remove(&job.name);
                let _ = tx.send(Err(e.to_string()));
            }
        }
    });
    match rx.await {
        Ok(Ok(id)) => Ok((id, dry, task)),
        Ok(Err(e)) => Err(fail(StatusCode::INTERNAL_SERVER_ERROR, format!("the run could not be recorded: {e}"))),
        Err(_) => Err(fail(StatusCode::INTERNAL_SERVER_ERROR, "the run ended before it was recorded")),
    }
}

/// Appends what the process prints to the shared log, keeping only its end.
async fn pump(mut from: impl tokio::io::AsyncRead + Unpin, log: Arc<Mutex<Vec<u8>>>) {
    let mut chunk = [0u8; 8192];
    loop {
        match from.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let mut l = log.lock().unwrap();
                l.extend_from_slice(&chunk[..n]);
                if l.len() > LOG_MAX {
                    let cut = l.len() - LOG_MAX;
                    l.drain(..cut);
                }
            }
        }
    }
}

/// A log as it is stored: without NUL (Postgres text refuses it) and with every secret of the job's env file masked,
/// since every dashboard user can read logs.
/// shortcut: masks exact values only (a secret printed escaped, or cut at the start of the kept tail, shows); mask
/// those forms too if a job is seen printing one.
fn clean_log(text: &str, env: &[(String, String)]) -> String {
    let mut secrets: Vec<&str> = env.iter().map(|(_, v)| v.as_str()).filter(|v| v.len() >= 8).collect();
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len())); // a secret inside a longer one must not unmask part of it
    let mut out = text.replace('\0', "");
    for s in secrets {
        out = out.replace(s, "***");
    }
    out
}

/// Runs `cmd` to its end or the time limit, its output into `log`: (exit code, timed out).
async fn wait_or_kill(mut cmd: Command, timeout_secs: u64, log: Arc<Mutex<Vec<u8>>>) -> std::io::Result<(Option<i32>, bool)> {
    // Its own process group, so the time limit stops whatever it started too (`npx` -> node, a shell -> its commands).
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn()?;
    let pid = child.id();
    let out = tokio::spawn(pump(child.stdout.take().expect("stdout is piped"), log.clone()));
    let err = tokio::spawn(pump(child.stderr.take().expect("stderr is piped"), log.clone()));
    let ended = match tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait()).await {
        Ok(Ok(status)) => (status.code(), false),
        Ok(Err(e)) => {
            log.lock().unwrap().extend_from_slice(format!("\nwaiting for the process failed: {e}\n").as_bytes());
            (None, false)
        }
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = pid {
                // SAFETY: a plain syscall; the group is the one spawned above, which this child leads.
                unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
            }
            let _ = child.kill().await;
            log.lock().unwrap().extend_from_slice(format!("\nstopped: over the {timeout_secs} s time limit\n").as_bytes());
            (None, true)
        }
    };
    // The pipes close when the process ends; the limit is for a grandchild that kept one open (one that left the group).
    let stop = [out.abort_handle(), err.abort_handle()];
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        let _ = out.await;
        let _ = err.await;
    })
    .await;
    stop.iter().for_each(|s| s.abort());
    Ok(ended)
}

/// Runs the job's process to its end or its time limit, then writes the result on the run's row.
async fn execute(app: Shared, job: Job, id: i64, extra: Vec<String>, dry: bool) {
    let began = Instant::now();
    let log = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut cmd = Command::new(&job.cmd[0]);
    cmd.args(&job.cmd[1..]).args(&extra).current_dir(&job.cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    // A job whose env file is missing must not start: it would run without its secrets and fail somewhere inside.
    let (env, env_error) = match job.env_file.as_ref().map(|f| fs::read_to_string(f).map_err(|e| format!("its env file {f} could not be read: {e}"))) {
        Some(Err(e)) => (Vec::new(), Some(e)),
        Some(Ok(text)) => (parse_env(&text), None),
        None => (Vec::new(), None),
    };
    cmd.envs(env.iter().cloned());
    // A job must never inherit a dry run by accident, nor miss one that was asked for; and never sees the runner's own keys.
    cmd.env_remove("DRY_RUN").env_remove("DRY_PLAN").env_remove("SCRIPT_LOG_DB").env_remove("RUNNER_API_KEY");
    if dry {
        let plan = plan_path(&app.dry_dir, &job.name);
        let _ = fs::remove_file(&plan); // a run that dies early must not leave the last run's report standing
        cmd.args(&job.dry_args).env("DRY_RUN", "1").env("DRY_PLAN", plan);
    }
    let ran = match env_error {
        Some(e) => Err(std::io::Error::other(e)),
        None => wait_or_kill(cmd, job.timeout_secs, log.clone()).await,
    };
    let (exit_code, timed_out) = match ran {
        Err(e) => {
            log.lock().unwrap().extend_from_slice(format!("could not start {:?} in {}: {e}\n", job.cmd, job.cwd).as_bytes());
            (None, false)
        }
        Ok(ended) => ended,
    };

    let text = clean_log(&String::from_utf8_lossy(&log.lock().unwrap()), &env);
    let status = classify(exit_code, timed_out);
    let ms = began.elapsed().as_millis() as i64;
    // Retried, so a database blip does not leave the run showing as running; the last try drops the log in case it is
    // what the database refuses.
    for attempt in 1..=4 {
        let saved_log = if attempt < 4 { text.clone() } else { "the log could not be saved".to_string() };
        let saved = sqlx::query("UPDATE runs SET status = $1, finished_at = now(), duration_ms = $2, exit_code = $3, log = $4 WHERE id = $5")
            .bind(status)
            .bind(ms)
            .bind(exit_code)
            .bind(saved_log)
            .bind(id)
            .execute(&app.db)
            .await;
        match saved {
            Ok(_) => break,
            Err(e) => {
                eprintln!("run {id} ({}) ended as {status} but could not be saved (try {attempt} of 4): {e}", job.name);
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    app.running.lock().unwrap().remove(&job.name);
    println!("run {id} {} {status} in {ms} ms", job.name);
}

/// An env file as Node's --env-file reads it: KEY=VALUE lines, # comments, an optional `export`, values in quotes
/// (which may run over several lines; inside double quotes a written \n is a line break).
fn parse_env(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let (line, after) = rest.split_once('\n').unwrap_or((rest, ""));
        rest = after;
        let line = line.trim();
        let Some((key, value)) = line.strip_prefix("export ").unwrap_or(line).split_once('=') else { continue };
        if key.trim().is_empty() || key.trim_start().starts_with('#') {
            continue;
        }
        let value = value.trim_start();
        let parsed = match value.chars().next().filter(|q| matches!(q, '"' | '\'' | '`')) {
            Some(q) => {
                // up to the closing quote, on this line or a later one
                let mut body = value[1..].to_string();
                while !body.contains(q) && !rest.is_empty() {
                    let (next, after) = rest.split_once('\n').unwrap_or((rest, ""));
                    rest = after;
                    body.push('\n');
                    body.push_str(next.trim_end_matches('\r'));
                }
                let body = body.split(q).next().unwrap_or("").to_string();
                if q == '"' { body.replace("\\n", "\n") } else { body }
            }
            None => value.split(" #").next().unwrap_or("").trim().to_string(),
        };
        out.push((key.trim().to_string(), parsed));
    }
    out
}

fn plan_path(dry_dir: &str, job: &str) -> String {
    format!("{dry_dir}/{job}.jsonl")
}

/// The old script's dry-run report against its rewrite's. Both must have been dry-run first.
async fn compare_job(State(app): State<Shared>, Path(name): Path<String>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    let new = format!("{name}-rs");
    if !app.jobs.iter().any(|j| j.name == name) || !app.jobs.iter().any(|j| j.name == new) {
        return fail(StatusCode::NOT_FOUND, format!("compare needs two jobs in jobs.json: {name} and {new}"));
    }
    let (old_path, new_path) = (plan_path(&app.dry_dir, &name), plan_path(&app.dry_dir, &new));
    match tokio::task::spawn_blocking(move || compare::compare(&old_path, &new_path)).await {
        Ok(Ok(v)) => reply(StatusCode::OK, json!({ "job": name, "rewrite": new, "result": v })),
        Ok(Err(e)) => fail(StatusCode::CONFLICT, format!("{e}. Dry-run both jobs first: POST /jobs/{name}/run?dry=1&wait=1 and POST /jobs/{new}/run?dry=1&wait=1")),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn load_jobs(jobs_file: &str) -> Vec<Job> {
    let jobs: Vec<Job> = serde_json::from_str(&fs::read_to_string(jobs_file).unwrap_or_else(|e| panic!("cannot read {jobs_file}: {e}")))
        .unwrap_or_else(|e| panic!("{jobs_file} is not a valid job list: {e}"));
    let mut names = HashSet::new();
    for j in &jobs {
        assert!(!j.cmd.is_empty(), "job {} has an empty cmd", j.name);
        assert!(names.insert(&j.name), "job name {} is used twice", j.name);
    }
    jobs
}

/// Answered without a session or the database, so a probe tells whether the runner is up, not whether anyone is signed in.
async fn health(State(app): State<Shared>) -> impl axum::response::IntoResponse {
    let body = json!({
        "status": "ok",
        "uptime": app.started.elapsed().as_secs_f64(),
        "timestamp": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    ([(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")], Json(body))
}

/// The runner's own routes (x-api-key), the dashboard's under /api (session cookie), and the React app for the rest.
fn router(app: Shared) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/login", post(auth::login))
        .route("/logout", post(auth::logout))
        .route("/me", get(auth::me))
        .route("/projects", get(api::projects).post(api::add_project))
        .route("/projects/{id}", patch(api::rename_project).delete(api::delete_project))
        .route("/runs/{id}", get(api::get_run))
        .route("/jobs", get(api::free_jobs))
        .route("/scripts", post(api::add_script))
        .route("/scripts/{id}", patch(api::change_script))
        .route("/scripts/{id}/run", post(api::run_script))
        .route("/scripts/{id}/runs", axum::routing::delete(api::delete_history))
        .route("/users", get(api::users).post(api::add_user))
        .route("/users/{id}", patch(api::change_user).delete(api::delete_user))
        .fallback(|| async { fail(StatusCode::NOT_FOUND, "no such API route") })
        .method_not_allowed_fallback(|| async { fail(StatusCode::METHOD_NOT_ALLOWED, "this method is not allowed here") })
        .layer(middleware::from_fn(auth::same_origin))
        .layer(middleware::from_fn_with_state(app.clone(), auth::trusted_host));
    Router::new()
        .route("/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/jobs", get(list_jobs))
        .route("/jobs/{name}/run", post(run_job))
        .route("/runs", get(list_runs))
        .route("/runs/{id}", get(get_run))
        .route("/compare/{name}", get(compare_job))
        .nest("/api", api)
        // The page for everything else (there is no client-side router, so index.html is only the front door).
        .fallback_service(ServeDir::new(&app.web_dir).fallback(ServeFile::new(format!("{}/index.html", app.web_dir))))
        .with_state(app)
}

/// `data_service create-user <email> [--admin]`, run where the runner runs (docker exec -it data-service ...). Reads the
/// password from stdin. Does not take the runner's lock, so it works while the runner is up.
async fn create_user_command(args: &[String]) {
    let (Some(email), admin) = (args.first(), args.iter().any(|a| a == "--admin")) else {
        eprintln!("usage: data_service create-user <email> [--admin]   (the password is read from stdin)");
        std::process::exit(2);
    };
    let url = env::var("SCRIPT_LOG_DB").ok().filter(|u| !u.is_empty()).expect("set SCRIPT_LOG_DB");
    eprint!("password for {email}: ");
    // Typed at a terminal: not echoed. Piped in: read as a line.
    let password = if std::io::IsTerminal::is_terminal(&std::io::stdin()) {
        tokio::task::spawn_blocking(rpassword::read_password).await.unwrap().expect("read the password")
    } else {
        let mut line = String::new();
        tokio::io::BufReader::new(tokio::io::stdin()).read_line(&mut line).await.expect("read the password");
        line
    };
    let done = async {
        let db = PgPoolOptions::new().max_connections(1).connect(&url).await.map_err(|e| e.to_string())?;
        sqlx::migrate!("./migrations").run(&db).await.map_err(|e| e.to_string())?;
        auth::create_user(&db, email, admin, password.trim_end_matches(['\r', '\n'])).await
    };
    match done.await {
        Ok(id) => println!("user {id} {email} saved as {}", if admin { "admin" } else { "user" }),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}

/// `data_service turn-on|turn-off <job>...`: switches scripts on or off; with no job, lists them all. Like create-user,
/// it works while the runner is up.
async fn switch_command(on: bool, jobs: &[String]) {
    let url = env::var("SCRIPT_LOG_DB").ok().filter(|u| !u.is_empty()).expect("set SCRIPT_LOG_DB");
    let done = async {
        let db = PgPoolOptions::new().max_connections(1).connect(&url).await.map_err(|e| e.to_string())?;
        sqlx::migrate!("./migrations").run(&db).await.map_err(|e| e.to_string())?;
        if !jobs.is_empty() {
            let changed: Vec<String> = sqlx::query_scalar("UPDATE scripts SET enabled = $1 WHERE job = ANY($2) RETURNING job")
                .bind(on)
                .bind(jobs)
                .fetch_all(&db)
                .await
                .map_err(|e| e.to_string())?;
            let unknown: Vec<&String> = jobs.iter().filter(|j| !changed.contains(j)).collect();
            if !unknown.is_empty() {
                return Err(format!("no script named {unknown:?}; the others were switched. Run with no job to list them"));
            }
        }
        let all: Vec<(String, bool)> = sqlx::query_as("SELECT job, enabled FROM scripts ORDER BY job").fetch_all(&db).await.map_err(|e| e.to_string())?;
        for (job, enabled) in all {
            println!("{}  {job}", if enabled { "on " } else { "off" });
        }
        Ok(())
    };
    if let Err(e) = done.await {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().collect();
    if args.get(1).is_some_and(|a| a == "create-user") {
        return create_user_command(&args[2..]).await;
    }
    if let Some(on) = args.get(1).and_then(|a| match a.as_str() { "turn-on" => Some(true), "turn-off" => Some(false), _ => None }) {
        return switch_command(on, &args[2..]).await;
    }
    // `data_service compare <old.jsonl> <new.jsonl>`: the verdict on two report files, without the server.
    if let [_, word, old, new] = args.as_slice() {
        if word == "compare" {
            match compare::compare(old, new) {
                Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
                Err(e) => eprintln!("{e}"),
            }
            return;
        }
    }
    let jobs_file = env::var("JOBS_FILE").unwrap_or_else(|_| "jobs.json".into());
    let jobs = load_jobs(&jobs_file);
    // Once the port is open to the LAN, a run endpoint without a key lets anyone there start a job.
    let api_key = env::var("RUNNER_API_KEY").ok().filter(|k| !k.is_empty()).expect("set RUNNER_API_KEY: the runner's own routes (/jobs, /runs, /compare) need it");
    let url = env::var("SCRIPT_LOG_DB").ok().filter(|u| !u.is_empty()).expect("set SCRIPT_LOG_DB: the Postgres that keeps the run log");
    // Exits on failure; compose's restart policy tries again. `_lock` holds the one-runner lock until the process ends.
    // shortcut: if the database drops that connection the lock is gone until a restart; re-take it if two runners ever share a database.
    let (db, _lock) = open_db(&url).await.unwrap_or_else(|e| panic!("{e}"));

    let data_dir = env::var("DATA_DIR").unwrap_or_else(|_| "data".into());
    let dry_dir = format!("{data_dir}/dry");
    fs::create_dir_all(&dry_dir).unwrap_or_else(|e| panic!("cannot create {dry_dir}: {e}"));
    let count = jobs.len();
    let cookie_secure = env::var("COOKIE_SECURE").is_ok_and(|v| v == "true");
    // Made now, off the request path, so the first unknown-email sign-in takes as long as any other.
    tokio::task::spawn_blocking(|| std::sync::LazyLock::force(&auth::DUMMY_HASH).len()).await.expect("argon2 hashes");
    let mut app = App::new(jobs, db, api_key, dry_dir, cookie_secure);
    app.auth_on = env::var("DASHBOARD_AUTH").map_or(true, |v| v != "off");
    app.allowed_hosts = env::var("DASHBOARD_HOSTS").unwrap_or_default().split(',').map(|h| h.trim().split(':').next().unwrap_or("").to_lowercase()).filter(|h| !h.is_empty()).collect();
    app.web_dir = env::var("WEB_DIR").unwrap_or_else(|_| "web/dist".into());
    if !app.auth_on {
        eprintln!("WARNING: DASHBOARD_AUTH=off: the dashboard has NO sign-in, so anyone who can reach this port is an admin (edit scripts, run jobs, add users). Set DASHBOARD_AUTH=on (in .env.production under compose) to switch sign-in on. While off, only IP addresses, localhost and the names in DASHBOARD_HOSTS may open it.");
    }
    let router = router(Arc::new(app));

    let port = env::var("PORT").unwrap_or_else(|_| "8080".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await.unwrap_or_else(|e| panic!("cannot listen on {port}: {e}"));
    println!("data_service listening on :{port} with {count} jobs from {jobs_file}");
    axum::serve(listener, router).await.expect("server stopped");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_file_is_read_as_node_reads_it() {
        let got = parse_env("# secrets\nA=1\nexport B = two words # note\nC=\"line1\\nline2\"\nD='x # y'\nE=\"first\nsecond\"\nF=\n\nbroken line\n");
        let want = [("A", "1"), ("B", "two words"), ("C", "line1\nline2"), ("D", "x # y"), ("E", "first\nsecond"), ("F", "")];
        assert_eq!(got, want.map(|(k, v)| (k.to_string(), v.to_string())));
    }

    #[test]
    fn status_follows_exit_code_and_time_limit() {
        assert_eq!(classify(Some(0), false), "success");
        assert_eq!(classify(Some(1), false), "failed");
        assert_eq!(classify(None, false), "failed"); // could not start, or killed by a signal
        assert_eq!(classify(None, true), "timeout");
    }

    #[test]
    fn logs_lose_nul_and_secrets() {
        let env = [("A", "short"), ("TOKEN", "abcdefgh123"), ("URL", "postgres://u:abcdefgh123@h/db")].map(|(k, v)| (k.to_string(), v.to_string()));
        let got = clean_log("a\0b short abcdefgh123 at postgres://u:abcdefgh123@h/db", &env);
        assert_eq!(got, "ab short *** at ***");
    }

    /// The routes that need no database: /api/health, the sign-in check, the JSON 404 and the page behind it all.
    #[tokio::test]
    async fn health_and_the_page_need_no_database() {
        use axum::{body::Body, http::Request};
        use tower::ServiceExt;

        let db = PgPoolOptions::new().connect_lazy("postgres://nobody@127.0.0.1:1/none").unwrap(); // never connected to
        let dir = env::temp_dir().join(format!("ds-web-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("index.html"), "<h1>front door</h1>").unwrap();
        let mut app = App::new(vec![], db, "k".into(), "x".into(), false);
        app.web_dir = dir.to_string_lossy().into_owned();
        let router = router(Arc::new(app));

        let (status, headers, body) = auth::tests::call(&router, "GET", "/api/health", &[], None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "ok");
        assert!(body["uptime"].as_f64().is_some_and(|u| u >= 0.0), "{body}");
        let at = body["timestamp"].as_str().unwrap();
        assert!(at.len() == 24 && at.ends_with('Z') && at.as_bytes()[10] == b'T' && chrono::DateTime::parse_from_rfc3339(at).is_ok(), "{at}");
        assert_eq!(headers.get("access-control-allow-origin").unwrap(), "*");
        // The runner's own /health is as it was.
        assert_eq!(auth::tests::call(&router, "GET", "/health", &[], None).await.2, json!({ "ok": true }));
        // Signed out (the check fails before any query), and an unknown API path is a JSON 404, not the page.
        assert_eq!(auth::tests::call(&router, "GET", "/api/projects", &[], None).await.0, StatusCode::UNAUTHORIZED);
        let (status, _, body) = auth::tests::call(&router, "GET", "/api/nothing", &[], None).await;
        assert_eq!((status, body["error"].is_string()), (StatusCode::NOT_FOUND, true));
        let (status, _, body) = auth::tests::call(&router, "PUT", "/api/projects", &[("host", "server:8080"), ("origin", "http://server:8080")], None).await;
        assert_eq!((status, body["error"].is_string()), (StatusCode::METHOD_NOT_ALLOWED, true));

        for path in ["/", "/index.html", "/some/page"] {
            let res = router.clone().oneshot(Request::builder().uri(path).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(res.status(), StatusCode::OK, "{path}");
            let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
            assert_eq!(&bytes[..], b"<h1>front door</h1>", "{path}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// Against a real Postgres, only when TEST_DATABASE_URL names a throwaway one (never SCRIPT_LOG_DB: this test
    /// takes the runner's lock and writes runs). Without it the test passes at once, as in `docker build`.
    #[tokio::test]
    async fn runs_are_recorded_in_postgres() {
        let Ok(url) = env::var("TEST_DATABASE_URL") else { return };
        let (db, _lock) = open_db(&url).await.expect("first runner starts");
        assert!(open_db(&url).await.unwrap_err().contains("already running"), "a second runner must be refused");

        let dir = env::temp_dir().join(format!("ds-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let env_file = dir.join("t.env");
        fs::write(&env_file, "TOKEN=secret-value-123\nSCRIPT_LOG_DB=should-not-reach-the-job\n").unwrap();
        let job = |name: &str, script: &str, timeout_secs| Job {
            name: name.into(),
            about: String::new(),
            cwd: "/".into(),
            cmd: vec!["sh".into(), "-c".into(), script.into(), name.into()],
            timeout_secs,
            dry_args: vec![],
            env_file: Some(env_file.to_string_lossy().into_owned()),
        };
        let jobs = vec![
            job("t-ok", "printf 'a\\000b %s %s' \"$TOKEN\" \"${SCRIPT_LOG_DB:-none}\"", 5),
            job("t-fail", "echo no; exit 3", 5),
            job("t-slow", "sleep 5", 1),
        ];
        let app = Arc::new(App::new(jobs.clone(), db, "k".into(), dir.to_string_lossy().into_owned(), false));

        // The scripts this test adds below are removed at its start, so a second run on the same database begins clean.
        sqlx::query("DELETE FROM scripts WHERE job LIKE 't-%'").execute(&app.db).await.unwrap();
        // Off by default: every seeded script is off, and a script that is off only does dry runs.
        let on: i64 = sqlx::query_scalar("SELECT count(*) FROM scripts WHERE enabled").fetch_one(&app.db).await.unwrap();
        assert_eq!(on, 0, "no script may start turned on");
        let refused = start_run(&app, jobs[0].clone(), vec![], "test".into(), false).await;
        assert_eq!(refused.err().map(|r| r.0), Some(StatusCode::CONFLICT));
        assert!(app.running.lock().unwrap().is_empty(), "a refused start leaves nothing marked running");
        sqlx::query("INSERT INTO scripts (project_id, job, enabled) SELECT id, j, true FROM projects, unnest($1::text[]) j WHERE name = 'data_service' ON CONFLICT (job) DO UPDATE SET enabled = true")
            .bind(["t-ok", "t-slow"])
            .execute(&app.db)
            .await
            .unwrap();

        let run = |i: usize, dry: bool| {
            let app = app.clone();
            let job = jobs[i].clone();
            async move {
                let (id, _, task) = start_run(&app, job, vec![], "test".into(), dry).await.map_err(|r| r.1 .0.to_string()).unwrap();
                task.await.unwrap();
                find_run(&app.db, id).await.unwrap().unwrap()
            }
        };
        let ok = run(0, false).await;
        assert_eq!((ok["status"].as_str(), ok["exit_code"].as_i64()), (Some("success"), Some(0)));
        assert_eq!(ok["log"], "ab *** none", "NUL dropped, secret masked, SCRIPT_LOG_DB not passed on");
        let at = ok["started_at"].as_str().unwrap();
        assert!(at.len() == 24 && at.ends_with('Z') && at.as_bytes()[10] == b'T', "time as before: {at}");

        let failed = run(1, true).await;
        assert_eq!((failed["status"].as_str(), failed["exit_code"].as_i64(), failed["dry"].as_bool()), (Some("failed"), Some(3), Some(true)));
        assert_eq!(failed["args"], "[dry run]");
        let slow = run(2, false).await;
        assert_eq!(slow["status"], "timeout");

        // A missing env file fails the run before the job starts.
        let mut lost = job("t-ok", "exit 0", 5);
        lost.env_file = Some(dir.join("missing.env").to_string_lossy().into_owned());
        let (id, _, task) = start_run(&app, lost, vec![], "test".into(), false).await.map_err(|_| "start").unwrap();
        task.await.unwrap();
        let r = find_run(&app.db, id).await.unwrap().unwrap();
        assert_eq!(r["status"], "failed");
        let log = r["log"].as_str().unwrap();
        assert!(log.contains("missing.env could not be read"), "{log}");
        assert!(r["exit_code"].is_null(), "the job must not have run");

        // A second start of a job that is running is refused, and the lock is freed when it ends.
        let (_, _, task) = start_run(&app, jobs[2].clone(), vec![], "test".into(), false).await.map_err(|_| "first start").unwrap();
        let again = start_run(&app, jobs[2].clone(), vec![], "test".into(), false).await;
        assert_eq!(again.err().map(|r| r.0), Some(StatusCode::CONFLICT));
        task.await.unwrap();
        assert!(app.running.lock().unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The time limit stops the job's whole process group, so a grandchild holding the output pipe dies too.
    #[cfg(unix)]
    #[tokio::test]
    async fn time_limit_stops_what_the_job_started() {
        let dir = env::temp_dir().join(format!("ds-timeout-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 60 & echo $! > grandchild; sleep 60"]).current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let began = Instant::now();
        let ended = wait_or_kill(cmd, 1, Arc::default()).await.unwrap();
        assert_eq!(ended, (None, true));
        assert!(began.elapsed() < Duration::from_secs(5), "took {:?}", began.elapsed());
        let pid = fs::read_to_string(dir.join("grandchild")).unwrap();
        // gone, or a zombie nobody has reaped yet
        let state = fs::read_to_string(format!("/proc/{}/stat", pid.trim())).unwrap_or_default();
        assert!(state.is_empty() || state.rsplit(") ").next().is_some_and(|r| r.starts_with('Z')), "grandchild still running: {state}");
        let _ = fs::remove_dir_all(&dir);
    }
}
