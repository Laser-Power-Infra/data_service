//! data_service: runs the jobs listed in jobs.json one process at a time per job, and records every run.
//!
//!   GET  /health                 no key needed
//!   GET  /jobs                   every job with its last run
//!   POST /jobs/{name}/run        start a run. ?wait=1 answers when it ends. ?trigger=ofelia labels who asked.
//!                                ?dry=1 is a dry run: the job writes nothing and leaves a report (DRY_RUN, DRY_PLAN).
//!                                Optional JSON body {"args": ["x"]} adds arguments for this run only.
//!   GET  /compare/{name}         the dry-run report of {name} against the one of its rewrite, {name}-rs
//!   GET  /runs?job=&limit=       newest runs first, without logs
//!   GET  /runs/{id}              one run with its log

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
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{io::AsyncReadExt, process::Command};

mod compare;

/// The end of a run's output that is kept. A sync prints its counts last, so the tail is the useful part.
const LOG_MAX: usize = 64 * 1024;
const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const RUN_COLS: &str = "id, job, status, trigger, args, started_at, finished_at, duration_ms, exit_code";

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
    db: Mutex<Connection>,
    /// Jobs with a run going now: a second call for the same job is refused, whoever asks.
    running: Mutex<HashSet<String>>,
    api_key: Option<String>,
    /// Where dry-run reports are kept: one file per job, replaced by its next dry run.
    dry_dir: String,
}

type Shared = Arc<App>;
type Reply = (StatusCode, Json<Value>);

fn reply(code: StatusCode, body: Value) -> Reply {
    (code, Json(body))
}

fn fail(code: StatusCode, error: impl ToString) -> Reply {
    reply(code, json!({ "error": error.to_string() }))
}

impl App {
    fn db<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, String> {
        f(&self.db.lock().unwrap()).map_err(|e| e.to_string())
    }

    /// The key check, when RUNNER_API_KEY is set. Compared without an early exit so timing tells nothing.
    fn authorized(&self, headers: &HeaderMap) -> bool {
        let Some(want) = &self.api_key else { return true };
        let got = headers.get("x-api-key").map(|v| v.as_bytes()).unwrap_or_default();
        got.len() == want.len() && got.iter().zip(want.as_bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
    }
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

fn run_json(r: &Row, with_log: bool) -> rusqlite::Result<Value> {
    let mut v = json!({
        "id": r.get::<_, i64>("id")?,
        "job": r.get::<_, String>("job")?,
        "status": r.get::<_, String>("status")?,
        "trigger": r.get::<_, String>("trigger")?,
        "args": r.get::<_, String>("args")?,
        "started_at": r.get::<_, String>("started_at")?,
        "finished_at": r.get::<_, Option<String>>("finished_at")?,
        "duration_ms": r.get::<_, Option<i64>>("duration_ms")?,
        "exit_code": r.get::<_, Option<i64>>("exit_code")?,
    });
    if with_log {
        v["log"] = json!(r.get::<_, Option<String>>("log")?);
    }
    Ok(v)
}

fn find_run(c: &Connection, id: i64) -> rusqlite::Result<Option<Value>> {
    let mut st = c.prepare(&format!("SELECT {RUN_COLS}, log FROM runs WHERE id = ?1"))?;
    let mut rows = st.query_map(params![id], |r| run_json(r, true))?;
    rows.next().transpose()
}

async fn list_jobs(State(app): State<Shared>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    let running = app.running.lock().unwrap().clone();
    let last = app.db(|c| {
        let mut st = c.prepare(&format!("SELECT {RUN_COLS} FROM runs WHERE id IN (SELECT max(id) FROM runs GROUP BY job)"))?;
        let rows = st.query_map([], |r| run_json(r, false))?.collect::<rusqlite::Result<Vec<Value>>>();
        rows
    });
    let last = match last {
        Ok(l) => l,
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let jobs: Vec<Value> = app
        .jobs
        .iter()
        .map(|j| {
            json!({
                "name": j.name, "about": j.about, "cmd": j.cmd, "dry_args": j.dry_args, "timeout_secs": j.timeout_secs,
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
    let runs = app.db(|c| {
        let mut st = c.prepare(&format!("SELECT {RUN_COLS} FROM runs WHERE (?1 IS NULL OR job = ?1) ORDER BY id DESC LIMIT ?2"))?;
        let rows = st.query_map(params![job, limit], |r| run_json(r, false))?.collect::<rusqlite::Result<Vec<Value>>>();
        rows
    });
    match runs {
        Ok(r) => reply(StatusCode::OK, json!({ "runs": r })),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn get_run(State(app): State<Shared>, Path(id): Path<i64>, headers: HeaderMap) -> Reply {
    if !app.authorized(&headers) {
        return fail(StatusCode::UNAUTHORIZED, "bad or missing x-api-key");
    }
    match app.db(|c| find_run(c, id)) {
        Ok(Some(r)) => reply(StatusCode::OK, r),
        Ok(None) => fail(StatusCode::NOT_FOUND, format!("no run {id}")),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e),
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
    if !app.running.lock().unwrap().insert(name.clone()) {
        return fail(StatusCode::CONFLICT, format!("{name} is already running"));
    }
    let trigger = q.get("trigger").cloned().unwrap_or_else(|| "manual".into());
    let dry = q.get("dry").is_some_and(|v| v != "0");
    let shown = if dry { format!("[dry run] {}", extra.join(" ")) } else { extra.join(" ") };
    let started = app.db(|c| {
        c.execute(&format!("INSERT INTO runs (job, status, trigger, args, started_at) VALUES (?1, 'running', ?2, ?3, {NOW})"), params![name, trigger, shown.trim()])?;
        Ok(c.last_insert_rowid())
    });
    let id = match started {
        Ok(id) => id,
        Err(e) => {
            app.running.lock().unwrap().remove(&name);
            return fail(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    };
    let task = tokio::spawn(execute(app.clone(), job, id, extra, dry));
    if !q.contains_key("wait") {
        return reply(StatusCode::ACCEPTED, json!({ "run_id": id, "job": name, "status": "running" }));
    }
    let _ = task.await;
    match app.db(|c| find_run(c, id)) {
        Ok(Some(r)) => reply(StatusCode::OK, r),
        Ok(None) => fail(StatusCode::INTERNAL_SERVER_ERROR, format!("run {id} was not recorded")),
        Err(e) => fail(StatusCode::INTERNAL_SERVER_ERROR, e),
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

/// Runs the job's process to its end or its time limit, then writes the result on the run's row.
async fn execute(app: Shared, job: Job, id: i64, extra: Vec<String>, dry: bool) {
    let began = Instant::now();
    let log = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut cmd = Command::new(&job.cmd[0]);
    cmd.args(&job.cmd[1..]).args(&extra).current_dir(&job.cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Some(text) = job.env_file.as_ref().and_then(|f| fs::read_to_string(f).ok()) {
        cmd.envs(parse_env(&text));
    }
    // A job must never inherit a dry run by accident, nor miss one that was asked for.
    cmd.env_remove("DRY_RUN").env_remove("DRY_PLAN");
    if dry {
        let plan = plan_path(&app.dry_dir, &job.name);
        let _ = fs::remove_file(&plan); // a run that dies early must not leave the last run's report standing
        cmd.args(&job.dry_args).env("DRY_RUN", "1").env("DRY_PLAN", plan);
    }

    let (exit_code, timed_out) = match cmd.spawn() {
        Err(e) => {
            log.lock().unwrap().extend_from_slice(format!("could not start {:?} in {}: {e}\n", job.cmd, job.cwd).as_bytes());
            (None, false)
        }
        Ok(mut child) => {
            let out = tokio::spawn(pump(child.stdout.take().expect("stdout is piped"), log.clone()));
            let err = tokio::spawn(pump(child.stderr.take().expect("stderr is piped"), log.clone()));
            let ended = match tokio::time::timeout(Duration::from_secs(job.timeout_secs), child.wait()).await {
                Ok(Ok(status)) => (status.code(), false),
                Ok(Err(e)) => {
                    log.lock().unwrap().extend_from_slice(format!("\nwaiting for the process failed: {e}\n").as_bytes());
                    (None, false)
                }
                Err(_) => {
                    let _ = child.kill().await;
                    log.lock().unwrap().extend_from_slice(format!("\nstopped: over the {} s time limit\n", job.timeout_secs).as_bytes());
                    (None, true)
                }
            };
            // The pipes close when the process ends; the limit is for a grandchild that kept one open.
            let _ = tokio::time::timeout(Duration::from_secs(5), async {
                let _ = out.await;
                let _ = err.await;
            })
            .await;
            ended
        }
    };

    let text = String::from_utf8_lossy(&log.lock().unwrap()).into_owned();
    let status = classify(exit_code, timed_out);
    let saved = app.db(|c| {
        c.execute(
            &format!("UPDATE runs SET status = ?1, finished_at = {NOW}, duration_ms = ?2, exit_code = ?3, log = ?4 WHERE id = ?5"),
            params![status, began.elapsed().as_millis() as i64, exit_code, text, id],
        )
    });
    if let Err(e) = saved {
        eprintln!("run {id} ({}) ended as {status} but could not be saved: {e}", job.name);
    }
    app.running.lock().unwrap().remove(&job.name);
    println!("run {id} {} {status} in {} ms", job.name, began.elapsed().as_millis());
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

#[tokio::main]
async fn main() {
    // `data_service compare <old.jsonl> <new.jsonl>`: the verdict on two report files, without the server.
    if let [_, word, old, new] = env::args().collect::<Vec<_>>().as_slice() {
        if word == "compare" {
            match compare::compare(old, new) {
                Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
                Err(e) => eprintln!("{e}"),
            }
            return;
        }
    }
    let jobs_file = env::var("JOBS_FILE").unwrap_or_else(|_| "jobs.json".into());
    let jobs: Vec<Job> = serde_json::from_str(&fs::read_to_string(&jobs_file).unwrap_or_else(|e| panic!("cannot read {jobs_file}: {e}")))
        .unwrap_or_else(|e| panic!("{jobs_file} is not a valid job list: {e}"));
    let mut names = HashSet::new();
    for j in &jobs {
        assert!(!j.cmd.is_empty(), "job {} has an empty cmd", j.name);
        assert!(names.insert(&j.name), "job name {} is used twice", j.name);
    }

    let data_dir = env::var("DATA_DIR").unwrap_or_else(|_| "data".into());
    fs::create_dir_all(&data_dir).unwrap_or_else(|e| panic!("cannot create {data_dir}: {e}"));
    let conn = Connection::open(format!("{data_dir}/runs.db")).expect("cannot open runs.db");
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS runs (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           job TEXT NOT NULL,
           status TEXT NOT NULL,
           trigger TEXT NOT NULL,
           args TEXT NOT NULL DEFAULT '',
           started_at TEXT NOT NULL,
           finished_at TEXT,
           duration_ms INTEGER,
           exit_code INTEGER,
           log TEXT
         );
         CREATE INDEX IF NOT EXISTS runs_job ON runs (job, id);
         -- A run still marked running at start-up died with the last container.
         UPDATE runs SET status = 'failed', finished_at = {NOW}, log = coalesce(log, '') || 'the service restarted while this run was going'
         WHERE status = 'running';"
    ))
    .expect("cannot prepare the runs table");

    let api_key = env::var("RUNNER_API_KEY").ok().filter(|k| !k.is_empty());
    if api_key.is_none() {
        eprintln!("warning: RUNNER_API_KEY is not set, so anyone who can reach this port can start a job");
    }
    let count = jobs.len();
    let dry_dir = format!("{data_dir}/dry");
    fs::create_dir_all(&dry_dir).unwrap_or_else(|e| panic!("cannot create {dry_dir}: {e}"));
    let app = Arc::new(App { jobs, db: Mutex::new(conn), running: Mutex::new(HashSet::new()), api_key, dry_dir });
    let router = Router::new()
        .route("/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/jobs", get(list_jobs))
        .route("/jobs/{name}/run", post(run_job))
        .route("/runs", get(list_runs))
        .route("/runs/{id}", get(get_run))
        .route("/compare/{name}", get(compare_job))
        .with_state(app);

    let port = env::var("PORT").unwrap_or_else(|_| "8080".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await.unwrap_or_else(|e| panic!("cannot listen on {port}: {e}"));
    println!("data_service listening on :{port} with {count} jobs from {jobs_file}");
    axum::serve(listener, router).await.expect("server stopped");
}

#[cfg(test)]
mod tests {
    use super::{classify, parse_env};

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
}
