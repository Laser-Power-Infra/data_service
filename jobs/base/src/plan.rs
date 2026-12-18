//! The dry-run report: one JSON line per write the job would do and per line it prints (src/compare.rs reads it).

use std::{
    env,
    fs::File,
    io::{BufWriter, Write},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
};

use serde_json::{json, Value};

static OUT: OnceLock<Mutex<Option<BufWriter<File>>>> = OnceLock::new();
static IDS: AtomicU64 = AtomicU64::new(0);

/// A dry run: asked for by the runner (DRY_RUN=1) or by hand (--dry). Nothing may be written anywhere.
pub fn dry() -> bool {
    env::var("DRY_RUN").is_ok_and(|v| v == "1") || env::args().any(|a| a == "--dry")
}

fn out() -> &'static Mutex<Option<BufWriter<File>>> {
    OUT.get_or_init(|| {
        let file = dry().then(|| env::var("DRY_PLAN").ok()).flatten().map(|p| BufWriter::new(File::create(&p).unwrap_or_else(|e| panic!("cannot write the dry-run report {p}: {e}"))));
        Mutex::new(file)
    })
}

/// Adds a line to the report. Does nothing outside a dry run.
pub fn record(line: Value) {
    if let Some(f) = out().lock().unwrap().as_mut() {
        let _ = writeln!(f, "{line}");
    }
}

/// As `record`, for a line that borrows its parts: nothing is copied to make it. Fields of a serialised struct must be
/// declared in alphabetical order, which is how `json!` would have sorted the keys.
pub fn record_ser(line: &impl serde::Serialize) {
    if let Some(f) = out().lock().unwrap().as_mut() {
        let _ = serde_json::to_writer(&mut *f, line);
        let _ = f.write_all(b"\n");
    }
}

/// The id a dry run gives a row it did not insert: "dry-1", "dry-2", ...
pub fn dry_id() -> Value {
    json!(format!("dry-{}", IDS.fetch_add(1, Ordering::Relaxed) + 1))
}

pub(crate) fn start() {
    record(json!({ "op": "start", "at": crate::js::now_iso() }));
}

pub(crate) fn end(exit: i32) {
    record(json!({ "op": "end", "at": crate::js::now_iso(), "exit": exit }));
    if let Some(f) = out().lock().unwrap().as_mut() {
        let _ = f.flush();
    }
}

/// What `say!` calls: prints the values on one line and records them.
pub fn say_args(args: Vec<Value>) {
    let text: Vec<String> = args.iter().map(|a| a.as_str().map(str::to_owned).unwrap_or_else(|| a.to_string())).collect();
    println!("{}", text.join(" "));
    record(json!({ "op": "log", "args": args }));
}
