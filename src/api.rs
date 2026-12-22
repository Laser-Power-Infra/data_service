//! The dashboard's data routes under /api (docs/dashboard-plan.md, "API"). Reading needs a signed-in user, changing
//! needs an admin: the CurrentUser and Admin arguments do that check before anything else runs. Every error is
//! {"error": "<plain sentence>"}.

use axum::{
    extract::{rejection::PathRejection, FromRequest, FromRequestParts, Path, Request, State},
    http::{request::Parts, StatusCode},
    Json,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sqlx::Row;

use crate::{
    auth::{self, Admin, CurrentUser},
    db_fail, fail, find_run, reply, start_run, Reply, Shared,
};

type Res = Result<Reply, Reply>;

/// A JSON body whose refusal is our JSON error too, not axum's plain text.
pub struct Body<T>(pub T);

impl<T: DeserializeOwned> FromRequest<Shared> for Body<T> {
    type Rejection = Reply;

    async fn from_request(req: Request, state: &Shared) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(v)) => Ok(Body(v)),
            Err(e) => Err(fail(StatusCode::BAD_REQUEST, format!("the body must be JSON with the right fields: {e}"))),
        }
    }
}

/// The {id} in the path, whose refusal is our JSON error too.
pub struct Id(pub i64);

impl FromRequestParts<Shared> for Id {
    type Rejection = Reply;

    async fn from_request_parts(parts: &mut Parts, state: &Shared) -> Result<Self, Self::Rejection> {
        match Path::<i64>::from_request_parts(parts, state).await {
            Ok(Path(id)) => Ok(Id(id)),
            Err(e @ PathRejection::FailedToDeserializePathParams(_)) => Err(fail(StatusCode::BAD_REQUEST, format!("the id in the path must be a whole number: {e}"))),
            Err(e) => Err(fail(StatusCode::BAD_REQUEST, e.to_string())),
        }
    }
}

/// A time column as the API gives times: UTC, milliseconds, a Z (the same as RUN_COLS).
fn ts(col: &str) -> String {
    format!("to_char({col} at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
}

/// Whether the database refused with this SQLSTATE: 23505 is a duplicate, 23503 a missing or still-used row.
fn refused(e: &sqlx::Error, code: &str) -> bool {
    e.as_database_error().and_then(|d| d.code()).is_some_and(|c| c == code)
}

// ---- reading

/// Every project with its scripts and each one's latest finished run in the script's mode (a dry script shows its latest
/// dry run, any other its latest real run, so a dry check never hides a real run): the whole page in one query. A script
/// with none in its mode yet (Dry run just ticked or unticked) shows its latest run of the other mode instead, so the
/// toggle never empties the card; the run's own `dry` tells the page which it is.
pub async fn projects(State(app): State<Shared>, _: CurrentUser) -> Res {
    let sql = format!(
        "SELECT p.id AS project_id, p.name, s.id AS script_id, s.job, s.enabled, s.dry, \
                r.id AS run_id, r.status, r.dry AS run_dry, {} AS started_at, {} AS finished_at, r.duration_ms, r.exit_code \
         FROM projects p \
         LEFT JOIN scripts s ON s.project_id = p.id \
         LEFT JOIN runs r ON r.id = COALESCE( \
             (SELECT runs.id FROM runs WHERE runs.job = s.job AND runs.dry = s.dry AND runs.status <> 'running' ORDER BY runs.id DESC LIMIT 1), \
             (SELECT runs.id FROM runs WHERE runs.job = s.job AND runs.status <> 'running' ORDER BY runs.id DESC LIMIT 1)) \
         ORDER BY p.name, s.job",
        ts("r.started_at"),
        ts("r.finished_at")
    );
    let rows = sqlx::query(&sql).fetch_all(&app.db).await.map_err(db_fail)?;
    let running = app.running.lock().unwrap().clone();
    let build = || -> Result<Vec<Value>, sqlx::Error> {
        let mut out: Vec<Value> = Vec::new();
        for r in &rows {
            let project_id: i64 = r.try_get("project_id")?;
            if out.last().is_none_or(|p| p["id"] != project_id) {
                out.push(json!({ "id": project_id, "name": r.try_get::<String, _>("name")?, "scripts": [] }));
            }
            let Some(script_id) = r.try_get::<Option<i64>, _>("script_id")? else { continue };
            let job: String = r.try_get("job")?;
            let last_run = match r.try_get::<Option<i64>, _>("run_id")? {
                Some(id) => json!({
                    "id": id,
                    "status": r.try_get::<String, _>("status")?,
                    "dry": r.try_get::<bool, _>("run_dry")?,
                    "started_at": r.try_get::<Option<String>, _>("started_at")?,
                    "finished_at": r.try_get::<Option<String>, _>("finished_at")?,
                    "duration_ms": r.try_get::<Option<i64>, _>("duration_ms")?,
                    "exit_code": r.try_get::<Option<i32>, _>("exit_code")?,
                }),
                None => Value::Null,
            };
            let script = json!({
                "id": script_id,
                "about": app.jobs.iter().find(|j| j.name == job).map_or("", |j| j.about.as_str()),
                "running": running.contains(&job),
                "job": job,
                "enabled": r.try_get::<bool, _>("enabled")?,
                "dry": r.try_get::<bool, _>("dry")?,
                "last_run": last_run,
            });
            if let Some(scripts) = out.last_mut().and_then(|p| p["scripts"].as_array_mut()) {
                scripts.push(script);
            }
        }
        Ok(out)
    };
    Ok(reply(StatusCode::OK, json!({ "projects": build().map_err(db_fail)? })))
}

pub async fn get_run(State(app): State<Shared>, _: CurrentUser, Id(id): Id) -> Res {
    match find_run(&app.db, id).await.map_err(db_fail)? {
        Some(r) => Ok(reply(StatusCode::OK, r)),
        None => Err(fail(StatusCode::NOT_FOUND, format!("no run {id}"))),
    }
}

/// The jobs in jobs.json that no script uses yet: what "add script" offers.
pub async fn free_jobs(State(app): State<Shared>, _: Admin) -> Res {
    let used: Vec<String> = sqlx::query_scalar("SELECT job FROM scripts").fetch_all(&app.db).await.map_err(db_fail)?;
    let jobs: Vec<Value> = app.jobs.iter().filter(|j| !used.contains(&j.name)).map(|j| json!({ "name": j.name, "about": j.about })).collect();
    Ok(reply(StatusCode::OK, json!({ "jobs": jobs })))
}

// ---- projects

#[derive(Deserialize)]
pub struct NameBody {
    name: String,
}

fn project_name(raw: &str) -> Result<String, Reply> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(fail(StatusCode::BAD_REQUEST, "a project name has 1 to 100 characters"));
    }
    Ok(name.to_string())
}

fn taken(name: &str) -> Reply {
    fail(StatusCode::CONFLICT, format!("a project named {name} already exists"))
}

pub async fn add_project(State(app): State<Shared>, _: Admin, Body(b): Body<NameBody>) -> Res {
    let name = project_name(&b.name)?;
    match sqlx::query_as::<_, (i64, String)>("INSERT INTO projects (name) VALUES ($1) RETURNING id, name").bind(&name).fetch_one(&app.db).await {
        Ok((id, name)) => Ok(reply(StatusCode::CREATED, json!({ "id": id, "name": name }))),
        Err(e) if refused(&e, "23505") => Err(taken(&name)),
        Err(e) => Err(db_fail(e)),
    }
}

pub async fn rename_project(State(app): State<Shared>, _: Admin, Id(id): Id, Body(b): Body<NameBody>) -> Res {
    let name = project_name(&b.name)?;
    match sqlx::query_as::<_, (i64, String)>("UPDATE projects SET name = $1 WHERE id = $2 RETURNING id, name").bind(&name).bind(id).fetch_optional(&app.db).await {
        Ok(Some((id, name))) => Ok(reply(StatusCode::OK, json!({ "id": id, "name": name }))),
        Ok(None) => Err(fail(StatusCode::NOT_FOUND, format!("no project {id}"))),
        Err(e) if refused(&e, "23505") => Err(taken(&name)),
        Err(e) => Err(db_fail(e)),
    }
}

pub async fn delete_project(State(app): State<Shared>, _: Admin, Id(id): Id) -> Res {
    match sqlx::query("DELETE FROM projects WHERE id = $1").bind(id).execute(&app.db).await {
        Ok(done) if done.rows_affected() == 0 => Err(fail(StatusCode::NOT_FOUND, format!("no project {id}"))),
        Ok(_) => Ok(reply(StatusCode::OK, json!({ "ok": true }))),
        Err(e) if refused(&e, "23503") => Err(fail(StatusCode::CONFLICT, "this project still has scripts; move them first")),
        Err(e) => Err(db_fail(e)),
    }
}

// ---- scripts

const SCRIPT_COLS: &str = "id, project_id, job, enabled, dry";
type ScriptRow = (i64, i64, String, bool, bool);

fn script_json((id, project_id, job, enabled, dry): ScriptRow) -> Value {
    json!({ "id": id, "project_id": project_id, "job": job, "enabled": enabled, "dry": dry })
}

fn bad_project() -> Reply {
    fail(StatusCode::BAD_REQUEST, "there is no such project")
}

#[derive(Deserialize)]
pub struct NewScript {
    project_id: i64,
    job: String,
    enabled: Option<bool>,
    dry: Option<bool>,
}

pub async fn add_script(State(app): State<Shared>, _: Admin, Body(b): Body<NewScript>) -> Res {
    if !app.jobs.iter().any(|j| j.name == b.job) {
        return Err(fail(StatusCode::BAD_REQUEST, format!("{} is not in jobs.json", b.job)));
    }
    let sql = format!("INSERT INTO scripts (project_id, job, enabled, dry) VALUES ($1, $2, $3, $4) RETURNING {SCRIPT_COLS}");
    match sqlx::query_as::<_, ScriptRow>(&sql).bind(b.project_id).bind(&b.job).bind(b.enabled.unwrap_or(false)).bind(b.dry.unwrap_or(false)).fetch_one(&app.db).await {
        Ok(row) => Ok(reply(StatusCode::CREATED, script_json(row))),
        Err(e) if refused(&e, "23505") => Err(fail(StatusCode::CONFLICT, format!("{} is already a script", b.job))),
        Err(e) if refused(&e, "23503") => Err(bad_project()),
        Err(e) => Err(db_fail(e)),
    }
}

/// What may change on a script: not its job, and it is never deleted. `enabled` is the on/off toggle; `dry` makes every
/// run of it a dry run. When it runs is ofelia's business (its config.ini), not the dashboard's.
#[derive(Deserialize)]
pub struct ScriptChange {
    project_id: Option<i64>,
    enabled: Option<bool>,
    dry: Option<bool>,
}

pub async fn change_script(State(app): State<Shared>, _: Admin, Id(id): Id, Body(b): Body<ScriptChange>) -> Res {
    let sql = format!(
        "UPDATE scripts SET project_id = coalesce($1, project_id), enabled = coalesce($2, enabled), dry = coalesce($3, dry) WHERE id = $4 RETURNING {SCRIPT_COLS}"
    );
    match sqlx::query_as::<_, ScriptRow>(&sql).bind(b.project_id).bind(b.enabled).bind(b.dry).bind(id).fetch_optional(&app.db).await {
        Ok(Some(row)) => Ok(reply(StatusCode::OK, script_json(row))),
        Ok(None) => Err(fail(StatusCode::NOT_FOUND, format!("no script {id}"))),
        Err(e) if refused(&e, "23503") => Err(bad_project()),
        Err(e) => Err(db_fail(e)),
    }
}

async fn script_job(app: &Shared, id: i64) -> Result<String, Reply> {
    let job: Option<String> = sqlx::query_scalar("SELECT job FROM scripts WHERE id = $1").bind(id).fetch_optional(&app.db).await.map_err(db_fail)?;
    job.ok_or_else(|| fail(StatusCode::NOT_FOUND, format!("no script {id}")))
}

/// "Run now": the same start as the runner's own POST /jobs/{name}/run, so a turned-off or running job is a 409, and a
/// script in dry mode does a dry run.
pub async fn run_script(State(app): State<Shared>, Admin(user): Admin, Id(id): Id) -> Res {
    let name = script_job(&app, id).await?;
    let Some(job) = app.jobs.iter().find(|j| j.name == name).cloned() else {
        return Err(fail(StatusCode::NOT_FOUND, format!("{name} is not in jobs.json")));
    };
    let (run_id, dry, _) = start_run(&app, job, Vec::new(), format!("dashboard:{}", user.email), false).await?;
    Ok(reply(StatusCode::ACCEPTED, json!({ "run_id": run_id, "job": name, "status": "running", "dry": dry })))
}

/// Deletes the script's finished runs, dry ones too. A run still going is kept, its row is about to be written.
pub async fn delete_history(State(app): State<Shared>, _: Admin, Id(id): Id) -> Res {
    let job = script_job(&app, id).await?;
    let done = sqlx::query("DELETE FROM runs WHERE job = $1 AND status <> 'running'").bind(&job).execute(&app.db).await.map_err(db_fail)?;
    Ok(reply(StatusCode::OK, json!({ "deleted": done.rows_affected() })))
}

// ---- users

pub async fn users(State(app): State<Shared>, _: Admin) -> Res {
    let sql = format!("SELECT id, email, role, {} FROM users ORDER BY email", ts("created_at"));
    let rows: Vec<(i64, String, String, String)> = sqlx::query_as(&sql).fetch_all(&app.db).await.map_err(db_fail)?;
    let users: Vec<Value> = rows.into_iter().map(|(id, email, role, created_at)| json!({ "id": id, "email": email, "role": role, "created_at": created_at })).collect();
    Ok(reply(StatusCode::OK, json!({ "users": users })))
}

fn check_role(role: &str) -> Result<(), Reply> {
    if role == "admin" || role == "user" {
        Ok(())
    } else {
        Err(fail(StatusCode::BAD_REQUEST, "the role is admin or user"))
    }
}

fn check_password(password: &str) -> Result<(), Reply> {
    if password.chars().count() < 8 {
        Err(fail(StatusCode::BAD_REQUEST, "the password must have at least 8 characters"))
    } else {
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct NewUser {
    email: String,
    role: String,
    password: String,
}

pub async fn add_user(State(app): State<Shared>, _: Admin, Body(b): Body<NewUser>) -> Res {
    let email = b.email.trim().to_lowercase();
    if !email.contains('@') || email.len() > 254 {
        return Err(fail(StatusCode::BAD_REQUEST, format!("{email} is not an email address")));
    }
    check_role(&b.role)?;
    check_password(&b.password)?;
    let hash = auth::hash_limited(&app, b.password).await?;
    match sqlx::query_as::<_, (i64, String, String)>("INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role")
        .bind(&email)
        .bind(hash)
        .bind(&b.role)
        .fetch_one(&app.db)
        .await
    {
        Ok((id, email, role)) => Ok(reply(StatusCode::CREATED, json!({ "id": id, "email": email, "role": role }))),
        Err(e) if refused(&e, "23505") => Err(fail(StatusCode::CONFLICT, format!("{email} already has an account"))),
        Err(e) => Err(db_fail(e)),
    }
}

/// Locks every admin row until the transaction ends, so two requests that each remove an admin take turns and the
/// second sees what the first did. Returns the admins' ids.
async fn lock_admins(tx: &mut sqlx::PgConnection) -> Result<Vec<i64>, Reply> {
    sqlx::query_scalar("SELECT id FROM users WHERE role = 'admin' ORDER BY id FOR UPDATE").fetch_all(tx).await.map_err(db_fail)
}

fn last_admin() -> Reply {
    fail(StatusCode::CONFLICT, "this is the only admin; make another admin first")
}

#[derive(Deserialize)]
pub struct UserChange {
    role: Option<String>,
    password: Option<String>,
}

/// Changes a role or resets a password. Either way the user's sessions end, so the change counts at once.
pub async fn change_user(State(app): State<Shared>, _: Admin, Id(id): Id, Body(b): Body<UserChange>) -> Res {
    if let Some(role) = &b.role {
        check_role(role)?;
    }
    let hash = match b.password {
        Some(p) => {
            check_password(&p)?;
            Some(auth::hash_limited(&app, p).await?)
        }
        None => None,
    };
    let mut tx = app.db.begin().await.map_err(db_fail)?;
    let admins = lock_admins(&mut tx).await?;
    if b.role.as_deref() == Some("user") && admins == [id] {
        return Err(last_admin());
    }
    let row: Option<(i64, String, String)> =
        sqlx::query_as("UPDATE users SET role = coalesce($1, role), password_hash = coalesce($2, password_hash) WHERE id = $3 RETURNING id, email, role")
            .bind(&b.role)
            .bind(&hash)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_fail)?;
    let Some((id, email, role)) = row else { return Err(fail(StatusCode::NOT_FOUND, format!("no user {id}"))) };
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await.map_err(db_fail)?;
    tx.commit().await.map_err(db_fail)?;
    Ok(reply(StatusCode::OK, json!({ "id": id, "email": email, "role": role })))
}

pub async fn delete_user(State(app): State<Shared>, Admin(me): Admin, Id(id): Id) -> Res {
    if id == me.id {
        return Err(fail(StatusCode::CONFLICT, "you cannot delete your own account"));
    }
    let mut tx = app.db.begin().await.map_err(db_fail)?;
    if lock_admins(&mut tx).await? == [id] {
        return Err(last_admin());
    }
    let done = sqlx::query("DELETE FROM users WHERE id = $1").bind(id).execute(&mut *tx).await.map_err(db_fail)?; // its sessions go with it
    if done.rows_affected() == 0 {
        return Err(fail(StatusCode::NOT_FOUND, format!("no user {id}")));
    }
    tx.commit().await.map_err(db_fail)?;
    Ok(reply(StatusCode::OK, json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use std::{env, sync::Arc, time::Duration};

    use axum::http::{header, HeaderMap};
    use serde_json::{json, Value};
    use sqlx::{postgres::PgPoolOptions, Connection, PgConnection, PgPool};

    use super::*;
    use crate::{auth::tests::call, App, Job};

    const PAGE: [(&str, &str); 2] = [("host", "server:8080"), ("origin", "http://server:8080")];

    /// A job that sleeps, for a run that is still going while the test looks at it.
    fn sh(name: &str, script: &str) -> Job {
        Job { name: name.into(), about: format!("about {name}"), cwd: "/".into(), cmd: vec!["sh".into(), "-c".into(), script.into()], timeout_secs: 20, dry_args: vec![], env_file: None }
    }

    /// Sends a request as `who` (a session cookie) from the dashboard's own page.
    async fn send(router: &axum::Router, who: &str, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut headers = PAGE.to_vec();
        if !who.is_empty() {
            headers.push(("cookie", who));
        }
        let (status, _, body) = call(router, method, uri, &headers, body).await;
        (status, body)
    }

    async fn sign_in(router: &axum::Router, email: &str, password: &str) -> String {
        let (status, headers, _): (_, HeaderMap, _) = call(router, "POST", "/api/login", &PAGE, Some(json!({ "email": email, "password": password }))).await;
        assert_eq!(status, StatusCode::OK, "sign in {email}");
        headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string()
    }

    /// The dashboard's routes against a database of their own: the other DB tests run at the same time on
    /// TEST_DATABASE_URL and look at its tables, so this one must not touch them.
    #[tokio::test]
    async fn dashboard_routes_in_postgres() {
        let Ok(url) = env::var("TEST_DATABASE_URL") else { return };
        let name = format!("ds_dash_{}_{}", std::process::id(), rand::random::<u32>());
        let (head, query) = url.split_once('?').map_or((url.as_str(), String::new()), |(h, q)| (h, format!("?{q}")));
        let base = head.rsplit_once('/').unwrap().0;
        let mut admin_conn = PgConnection::connect(&url).await.unwrap();
        sqlx::query(&format!("CREATE DATABASE \"{name}\"")).execute(&mut admin_conn).await.unwrap();
        let db = PgPoolOptions::new().max_connections(8).connect(&format!("{base}/{name}{query}")).await.unwrap();

        let outcome = tokio::spawn(scenario(db.clone())).await;
        db.close().await;
        sqlx::query(&format!("DROP DATABASE \"{name}\" WITH (FORCE)")).execute(&mut admin_conn).await.unwrap();
        if let Err(e) = outcome {
            std::panic::resume_unwind(e.into_panic());
        }
    }

    async fn scenario(db: PgPool) {
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let jobs = vec![sh("t-sleep", "sleep 3"), sh("t-quick", "exit 0")];
        let app = Arc::new(App::new(jobs.clone(), db.clone(), "k".into(), env::temp_dir().to_string_lossy().into_owned(), false));
        let app_off = {
            let mut a = App::new(jobs, db.clone(), "k".into(), env::temp_dir().to_string_lossy().into_owned(), false);
            a.auth_on = false;
            a.allowed_hosts = vec!["server".into()];
            Arc::new(a)
        };
        let router = crate::router(app.clone());

        let pw = "a long enough pw";
        for (email, admin) in [("a@example.com", true), ("b@example.com", true), ("u@example.com", false)] {
            auth::create_user(&db, email, admin, pw).await.unwrap();
        }
        let (a, b, u) = (sign_in(&router, "a@example.com", pw).await, sign_in(&router, "b@example.com", pw).await, sign_in(&router, "u@example.com", pw).await);

        // Signed out: 401 on the readers. A plain user reads fine.
        assert_eq!(send(&router, "", "GET", "/api/projects", None).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(send(&router, "", "GET", "/api/runs/1", None).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(send(&router, &u, "GET", "/api/projects", None).await.0, StatusCode::OK);

        // A role-user session gets 403 on every admin route.
        let admin_routes: [(&str, &str, Option<Value>); 12] = [
            ("GET", "/api/jobs", None),
            ("POST", "/api/projects", Some(json!({ "name": "x" }))),
            ("PATCH", "/api/projects/1", Some(json!({ "name": "x" }))),
            ("DELETE", "/api/projects/1", None),
            ("POST", "/api/scripts", Some(json!({ "project_id": 1, "job": "t-quick" }))),
            ("PATCH", "/api/scripts/1", Some(json!({ "enabled": true }))),
            ("POST", "/api/scripts/1/run", None),
            ("DELETE", "/api/scripts/1/runs", None),
            ("GET", "/api/users", None),
            ("POST", "/api/users", Some(json!({ "email": "x@example.com", "role": "user", "password": "12345678" }))),
            ("PATCH", "/api/users/1", Some(json!({ "role": "admin" }))),
            ("DELETE", "/api/users/1", None),
        ];
        for (method, uri, body) in admin_routes {
            let (status, reply) = send(&router, &u, method, uri, body).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}: {reply}");
            assert!(reply["error"].is_string());
        }
        let users_before: i64 = sqlx::query_scalar("SELECT count(*) FROM users").fetch_one(&db).await.unwrap();
        assert_eq!(users_before, 3, "the refused calls changed nothing");

        // An unknown API path is a JSON 404 even with the page served behind it.
        let (status, body) = send(&router, &a, "GET", "/api/nothing", None).await;
        assert_eq!((status, body["error"].is_string()), (StatusCode::NOT_FOUND, true));
        // A body that is not what the route wants is our JSON 400.
        let (status, body) = send(&router, &a, "POST", "/api/projects", Some(json!({ "nme": 1 }))).await;
        assert_eq!((status, body["error"].is_string()), (StatusCode::BAD_REQUEST, true));

        // Projects.
        let (status, p1) = send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "  Plant  " }))).await;
        assert_eq!((status, p1["name"].as_str()), (StatusCode::CREATED, Some("Plant")));
        let p1 = p1["id"].as_i64().unwrap();
        assert_eq!(send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "Plant" }))).await.0, StatusCode::CONFLICT);
        assert_eq!(send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "   " }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "x".repeat(101) }))).await.0, StatusCode::BAD_REQUEST);
        let (_, p2) = send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "Empty" }))).await;
        let p2 = p2["id"].as_i64().unwrap();
        assert_eq!(send(&router, &a, "PATCH", &format!("/api/projects/{p2}"), Some(json!({ "name": "Plant" }))).await.0, StatusCode::CONFLICT);
        let (status, body) = send(&router, &a, "PATCH", &format!("/api/projects/{p2}"), Some(json!({ "name": "Spare" }))).await;
        assert_eq!((status, body["name"].as_str()), (StatusCode::OK, Some("Spare")));
        assert_eq!(send(&router, &a, "PATCH", "/api/projects/999999", Some(json!({ "name": "Z" }))).await.0, StatusCode::NOT_FOUND);

        // Scripts: jobs not yet used, then the refusals.
        let (_, jobs) = send(&router, &a, "GET", "/api/jobs", None).await;
        let names: Vec<&str> = jobs["jobs"].as_array().unwrap().iter().map(|j| j["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["t-sleep", "t-quick"]);
        let add = |body: Value| send(&router, &a, "POST", "/api/scripts", Some(body));
        assert_eq!(add(json!({ "project_id": p1, "job": "not-in-jobs-json" })).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(add(json!({ "project_id": 999999, "job": "t-sleep" })).await.0, StatusCode::BAD_REQUEST);
        let (status, s1) = add(json!({ "project_id": p1, "job": "t-sleep" })).await;
        assert_eq!((status, s1["enabled"].as_bool(), s1["dry"].as_bool()), (StatusCode::CREATED, Some(false), Some(false)));
        assert!(s1.get("schedule").is_none(), "time slots are ofelia's, not the dashboard's");
        let s1 = s1["id"].as_i64().unwrap();
        assert_eq!(add(json!({ "project_id": p1, "job": "t-sleep" })).await.0, StatusCode::CONFLICT);
        let (_, jobs) = send(&router, &a, "GET", "/api/jobs", None).await;
        assert_eq!(jobs["jobs"].as_array().unwrap().len(), 1);
        let (status, s2) = add(json!({ "project_id": p1, "job": "t-quick", "enabled": true })).await;
        assert_eq!((status, s2["enabled"].as_bool()), (StatusCode::CREATED, Some(true)));
        let s2 = s2["id"].as_i64().unwrap();

        // The latest run skips dry runs and runs that are still going.
        sqlx::query(
            "INSERT INTO runs (job, status, trigger, dry, finished_at, duration_ms, exit_code, log) VALUES \
             ('t-sleep', 'success', 'test', false, now() - interval '3 minutes', 10, 0, 'first'), \
             ('t-sleep', 'failed',  'test', false, now() - interval '2 minutes', 20, 1, 'second'), \
             ('t-sleep', 'success', 'test', true,  now() - interval '1 minute',  30, 0, 'dry')",
        )
        .execute(&db)
        .await
        .unwrap();
        let failed_id: i64 = sqlx::query_scalar("SELECT id FROM runs WHERE log = 'second'").fetch_one(&db).await.unwrap();
        let find = |projects: &Value, script: i64| -> Value {
            projects["projects"].as_array().unwrap().iter().flat_map(|p| p["scripts"].as_array().unwrap().clone()).find(|s| s["id"] == script).unwrap()
        };
        let (_, listed) = send(&router, &u, "GET", "/api/projects", None).await;
        let names: Vec<&str> = listed["projects"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
        // The database's own order: it depends on the collation, so Rust's sort would not do.
        let sorted: Vec<String> = sqlx::query_scalar("SELECT name FROM projects ORDER BY name").fetch_all(&db).await.unwrap();
        assert_eq!(names, sorted, "projects ordered by name");
        let (status, body) = send(&router, &u, "GET", "/api/runs/abc", None).await;
        assert_eq!((status, body["error"].is_string()), (StatusCode::BAD_REQUEST, true));
        let empty = listed["projects"].as_array().unwrap().iter().find(|p| p["name"] == "Spare").unwrap();
        assert_eq!(empty["scripts"], json!([]));
        let sleeper = find(&listed, s1);
        assert_eq!((sleeper["last_run"]["id"].as_i64(), sleeper["last_run"]["status"].as_str(), sleeper["running"].as_bool()), (Some(failed_id), Some("failed"), Some(false)));
        assert_eq!(sleeper["about"], "about t-sleep");
        let at = sleeper["last_run"]["started_at"].as_str().unwrap();
        assert!(at.len() == 24 && at.ends_with('Z'), "{at}");
        assert!(find(&listed, s2)["last_run"].is_null(), "never run");
        // The scripts the migration seeded are there too, with no run, and their jobs are not in jobs.json here.
        let (_, seeded) = send(&router, &u, "GET", "/api/projects", None).await;
        assert!(seeded["projects"].as_array().unwrap().len() >= 3);

        // Run-now: a script that is off is refused; the toggle turns it on; a second run is refused while one goes.
        let (rt, ac) = (&router, &a);
        let run = |id: i64| async move { send(rt, ac, "POST", &format!("/api/scripts/{id}/run"), None).await };
        assert_eq!(run(s1).await.0, StatusCode::CONFLICT, "turned off");
        let (status, body) = send(&router, &a, "PATCH", &format!("/api/scripts/{s1}"), Some(json!({ "enabled": true }))).await;
        assert_eq!((status, body["enabled"].as_bool(), body["project_id"].as_i64()), (StatusCode::OK, Some(true), Some(p1)), "the other fields stay");
        let (status, started) = run(s1).await;
        assert_eq!((status, started["status"].as_str()), (StatusCode::ACCEPTED, Some("running")));
        let run_id = started["run_id"].as_i64().unwrap();
        assert_eq!(run(s1).await.0, StatusCode::CONFLICT, "already running");
        let trigger: String = sqlx::query_scalar("SELECT trigger FROM runs WHERE id = $1").bind(run_id).fetch_one(&db).await.unwrap();
        assert_eq!(trigger, "dashboard:a@example.com");
        let (_, going) = send(&router, &u, "GET", "/api/projects", None).await;
        let sleeper = find(&going, s1);
        assert_eq!(sleeper["running"], true);
        assert_eq!(sleeper["last_run"]["id"].as_i64(), Some(failed_id), "a run still going is not the latest");
        // History delete while it goes: the three finished runs go, the running one stays.
        let (status, body) = send(&router, &a, "DELETE", &format!("/api/scripts/{s1}/runs"), None).await;
        assert_eq!((status, body["deleted"].as_i64()), (StatusCode::OK, Some(3)));
        let left: Vec<(i64, String)> = sqlx::query_as("SELECT id, status FROM runs WHERE job = 't-sleep'").fetch_all(&db).await.unwrap();
        assert_eq!(left, [(run_id, "running".to_string())]);
        // Unknown script, or a script whose job is not in jobs.json (a seeded one).
        assert_eq!(run(999999).await.0, StatusCode::NOT_FOUND);
        let seeded: i64 = sqlx::query_scalar("SELECT id FROM scripts WHERE job = 'selfcheck'").fetch_one(&db).await.unwrap();
        assert_eq!(run(seeded).await.0, StatusCode::NOT_FOUND);
        assert_eq!(send(&router, &a, "DELETE", "/api/scripts/999999/runs", None).await.0, StatusCode::NOT_FOUND);
        // A project with scripts cannot be deleted.
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/projects/{p1}"), None).await.0, StatusCode::CONFLICT);

        // Wait for the run to end, then its log is readable by a plain user.
        for _ in 0..100 {
            if app.running.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(app.running.lock().unwrap().is_empty(), "run {run_id} still going after 10 s");
        let mut last = send(&router, &u, "GET", &format!("/api/runs/{run_id}"), None).await;
        for _ in 0..100 {
            if last.1["status"] != "running" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            last = send(&router, &u, "GET", &format!("/api/runs/{run_id}"), None).await;
        }
        assert_ne!(last.1["status"], "running", "run {run_id} never finished");
        let (status, finished) = last;
        assert_eq!((status, finished["status"].as_str(), finished["exit_code"].as_i64()), (StatusCode::OK, Some("success"), Some(0)));
        assert!(finished["log"].is_string() && finished["finished_at"].is_string());
        assert_eq!(send(&router, &u, "GET", "/api/runs/999999", None).await.0, StatusCode::NOT_FOUND);
        let (_, after) = send(&router, &u, "GET", "/api/projects", None).await;
        let sleeper = find(&after, s1);
        assert_eq!((sleeper["last_run"]["id"].as_i64(), sleeper["running"].as_bool()), (Some(run_id), Some(false)));

        // Editing a script: move it to another project.
        let patch = |id: i64, body: Value| async move { send(rt, ac, "PATCH", &format!("/api/scripts/{id}"), Some(body)).await };
        assert_eq!(patch(s1, json!({ "project_id": 999999 })).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(patch(999999, json!({ "enabled": true })).await.0, StatusCode::NOT_FOUND);
        let (status, body) = patch(s1, json!({ "project_id": p2 })).await;
        assert_eq!((status, body["project_id"].as_i64(), body["job"].as_str()), (StatusCode::OK, Some(p2), Some("t-sleep")));

        // Dry mode: every run of the script is a dry run, run-now and the runner's own route alike, and the card shows it.
        let (status, body) = patch(s2, json!({ "dry": true })).await;
        assert_eq!((status, body["dry"].as_bool(), body["enabled"].as_bool()), (StatusCode::OK, Some(true), Some(true)));
        let (status, started) = run(s2).await;
        assert_eq!((status, started["dry"].as_bool()), (StatusCode::ACCEPTED, Some(true)), "the answer says it is dry");
        let dry_id = started["run_id"].as_i64().unwrap();
        let dry: bool = sqlx::query_scalar("SELECT dry FROM runs WHERE id = $1").bind(dry_id).fetch_one(&db).await.unwrap();
        assert!(dry, "a script in dry mode runs dry");
        for _ in 0..100 {
            if app.running.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let (_, listed) = send(&router, &u, "GET", "/api/projects", None).await;
        assert_eq!((find(&listed, s2)["dry"].as_bool(), find(&listed, s2)["last_run"]["id"].as_i64()), (Some(true), Some(dry_id)), "a dry script shows its dry run");
        // Unticking Dry run must not empty the card: with no real run yet it shows the latest dry run, flagged as one.
        assert_eq!(patch(s2, json!({ "dry": false })).await.0, StatusCode::OK);
        let (_, listed) = send(&router, &u, "GET", "/api/projects", None).await;
        let card = find(&listed, s2);
        assert_eq!((card["dry"].as_bool(), card["last_run"]["id"].as_i64(), card["last_run"]["dry"].as_bool()), (Some(false), Some(dry_id), Some(true)), "history survives the toggle");
        assert_eq!(patch(s2, json!({ "dry": true })).await.0, StatusCode::OK);

        // Scripts are never deleted: there is no such route, so a project with scripts stays. An empty one can go.
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/scripts/{s1}"), None).await.0, StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/projects/{p1}"), None).await.0, StatusCode::CONFLICT);
        let (_, gone) = send(&router, &a, "POST", "/api/projects", Some(json!({ "name": "Gone" }))).await;
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/projects/{}", gone["id"]), None).await.0, StatusCode::OK);
        assert_eq!(send(&router, &a, "DELETE", "/api/projects/999999", None).await.0, StatusCode::NOT_FOUND);

        // Users: add, refusals, list, password reset ends sessions.
        let new_user = |body: Value| send(&router, &a, "POST", "/api/users", Some(body));
        assert_eq!(new_user(json!({ "email": "nobody", "role": "user", "password": pw })).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(new_user(json!({ "email": "c@example.com", "role": "boss", "password": pw })).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(new_user(json!({ "email": "c@example.com", "role": "user", "password": "short" })).await.0, StatusCode::BAD_REQUEST);
        let (status, c) = new_user(json!({ "email": "  C@Example.com ", "role": "user", "password": pw })).await;
        assert_eq!((status, c["email"].as_str(), c["role"].as_str()), (StatusCode::CREATED, Some("c@example.com"), Some("user")));
        let c_id = c["id"].as_i64().unwrap();
        assert_eq!(new_user(json!({ "email": "c@EXAMPLE.com", "role": "user", "password": pw })).await.0, StatusCode::CONFLICT);
        let (_, listed) = send(&router, &a, "GET", "/api/users", None).await;
        let emails: Vec<&str> = listed["users"].as_array().unwrap().iter().map(|x| x["email"].as_str().unwrap()).collect();
        assert_eq!(emails, ["a@example.com", "b@example.com", "c@example.com", "u@example.com"]);
        assert!(listed["users"][0]["created_at"].is_string() && listed["users"][0].get("password_hash").is_none());
        let c_cookie = sign_in(&router, "c@example.com", pw).await;
        assert_eq!(send(&router, &c_cookie, "GET", "/api/me", None).await.0, StatusCode::OK);
        let (status, _) = send(&router, &a, "PATCH", &format!("/api/users/{c_id}"), Some(json!({ "password": "new password 1" }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(send(&router, &c_cookie, "GET", "/api/me", None).await.0, StatusCode::UNAUTHORIZED, "the reset ended the session");
        sign_in(&router, "c@example.com", "new password 1").await;
        assert_eq!(send(&router, &a, "PATCH", &format!("/api/users/{c_id}"), Some(json!({ "password": "short" }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(send(&router, &a, "PATCH", &format!("/api/users/{c_id}"), Some(json!({ "role": "boss" }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(send(&router, &a, "PATCH", "/api/users/999999", Some(json!({ "role": "user" }))).await.0, StatusCode::NOT_FOUND);
        // A role change counts on the user's next request.
        let (status, body) = send(&router, &a, "PATCH", &format!("/api/users/{c_id}"), Some(json!({ "role": "admin" }))).await;
        assert_eq!((status, body["role"].as_str()), (StatusCode::OK, Some("admin")));
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/users/{c_id}"), None).await.0, StatusCode::OK);
        assert_eq!(send(&router, &a, "DELETE", &format!("/api/users/{c_id}"), None).await.0, StatusCode::NOT_FOUND);

        // Two admins demoting each other at the same time leave one admin.
        let (id_a, id_b): (i64, i64) = (
            sqlx::query_scalar("SELECT id FROM users WHERE email = 'a@example.com'").fetch_one(&db).await.unwrap(),
            sqlx::query_scalar("SELECT id FROM users WHERE email = 'b@example.com'").fetch_one(&db).await.unwrap(),
        );
        let (uri_a, uri_b) = (format!("/api/users/{id_a}"), format!("/api/users/{id_b}"));
        let demote = Some(json!({ "role": "user" }));
        let (ra, rb) = tokio::join!(send(&router, &a, "PATCH", &uri_b, demote.clone()), send(&router, &b, "PATCH", &uri_a, demote));
        let admins: Vec<String> = sqlx::query_scalar("SELECT email FROM users WHERE role = 'admin'").fetch_all(&db).await.unwrap();
        assert_eq!(admins.len(), 1, "{ra:?} {rb:?}");
        let mut codes = [ra.0, rb.0];
        codes.sort();
        assert_eq!(codes[0], StatusCode::OK, "{ra:?} {rb:?}");
        // The loser was refused inside (409), or came after the winner ended its session (401).
        assert!(codes[1] == StatusCode::CONFLICT || codes[1] == StatusCode::UNAUTHORIZED, "{ra:?} {rb:?}");
        // The one left cannot demote or delete themselves, and nobody can delete the last admin.
        let (last, last_id, last_cookie) = if admins[0] == "a@example.com" { ("a", id_a, &a) } else { ("b", id_b, &b) };
        let (status, _) = send(&router, last_cookie, "PATCH", &format!("/api/users/{last_id}"), Some(json!({ "role": "user" }))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{last} is the only admin");
        let (status, body) = send(&router, last_cookie, "DELETE", &format!("/api/users/{last_id}"), None).await;
        assert_eq!(status, StatusCode::CONFLICT, "an admin cannot delete themselves: {body}");
        assert!(body["error"].as_str().unwrap().contains("your own"));
        let (_, still) = send(&router, last_cookie, "GET", "/api/users", None).await;
        assert_eq!(still["users"].as_array().unwrap().len(), 3);
        // Delete another admin is fine while one other remains: promote u, then delete it as the other admin.
        let u_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE email = 'u@example.com'").fetch_one(&db).await.unwrap();
        assert_eq!(send(&router, last_cookie, "PATCH", &format!("/api/users/{u_id}"), Some(json!({ "role": "admin" }))).await.0, StatusCode::OK);
        let u2 = sign_in(&router, "u@example.com", pw).await;
        assert_eq!(send(&router, &u2, "DELETE", &format!("/api/users/{last_id}"), None).await.0, StatusCode::OK);
        assert_eq!(send(&router, &u2, "DELETE", &format!("/api/users/{u_id}"), None).await.0, StatusCode::CONFLICT);

        // Sign-in off: /api/me answers for a synthetic admin with no cookie, and the admin routes open.
        let off = crate::router(app_off);
        let (status, _, body) = call(&off, "GET", "/api/me", &PAGE, None).await;
        assert_eq!((status, body), (StatusCode::OK, json!({ "email": "auth-off", "role": "admin", "auth": false })));
        // DNS rebinding: a name that is not an IP, localhost or in DASHBOARD_HOSTS is refused, reads and writes, but /api/health is open.
        for host in ["evil.example:8080", "other", ""] {
            let evil = [("host", host), ("origin", "http://evil.example:8080")];
            assert_eq!(call(&off, "GET", "/api/users", &evil, None).await.0, StatusCode::FORBIDDEN, "{host}");
            assert_eq!(call(&off, "GET", "/api/projects", &evil[..1], None).await.0, StatusCode::FORBIDDEN, "{host}");
        }
        assert_eq!(call(&off, "GET", "/api/projects", &[], None).await.0, StatusCode::FORBIDDEN, "no Host");
        assert_eq!(call(&off, "GET", "/api/health", &[("host", "evil.example")], None).await.0, StatusCode::OK);
        for host in ["192.168.1.10:8080", "[::1]:8080", "localhost:8080", "SERVER:8080"] {
            assert_eq!(call(&off, "GET", "/api/projects", &[("host", host)], None).await.0, StatusCode::OK, "{host}");
        }
        assert_eq!(send(&off, "", "GET", "/api/users", None).await.0, StatusCode::OK);
        assert_eq!(send(&off, "", "GET", "/api/projects", None).await.0, StatusCode::OK);
        // Its synthetic admin has no row to delete, and the last real admin is still protected.
        let last_left: i64 = sqlx::query_scalar("SELECT id FROM users WHERE role = 'admin'").fetch_one(&db).await.unwrap();
        assert_eq!(send(&off, "", "DELETE", &format!("/api/users/{last_left}"), None).await.0, StatusCode::CONFLICT);
        // The same-origin check stands with sign-in off: no Origin, no change.
        assert_eq!(call(&off, "POST", "/api/projects", &[("host", "server:8080")], Some(json!({ "name": "X" }))).await.0, StatusCode::FORBIDDEN);
    }
}
