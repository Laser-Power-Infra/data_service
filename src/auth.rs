//! Dashboard sign-in: email + password (argon2), a session cookie, and the two roles (docs/dashboard-plan.md).
//!
//!   POST /api/login  {email, password}   sets the cookie; 401 for a wrong email or password, 429 after 5 failures
//!   POST /api/logout                     ends the session
//!   GET  /api/me                         {email, role, auth}
//!
//! DASHBOARD_AUTH=off switches the whole check off (built, not connected yet): every request then counts as a synthetic
//! admin, and /api/me says auth: false so the page never shows the sign-in screen.
//!
//! The role is read from users on every request, never kept in the session, so a demoted admin loses admin rights
//! on their next request.

use std::{
    collections::HashMap,
    sync::LazyLock,
    time::{Duration, Instant},
};

use argon2::{
    password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier},
    Argon2,
};
use axum::{
    extract::{FromRequestParts, Request, State},
    http::{header, request::Parts, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgPool;

use crate::{fail, Reply, Shared};

const COOKIE: &str = "ds_session";
const SESSION_DAYS: i64 = 7;
const MAX_FAILURES: u32 = 5;
const FAILURE_WINDOW: Duration = Duration::from_secs(15 * 60);

/// Sign-in attempts per lower-cased email, in memory: (attempts not yet followed by a success, the latest one).
pub type Failures = std::sync::Mutex<HashMap<String, (u32, Instant)>>;

pub fn hash_password(password: &str) -> Result<String, String> {
    Argon2::default().hash_password(password.as_bytes()).map(|h| h.to_string()).map_err(|e| e.to_string())
}

fn verify_password(hash: &str, password: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
}

/// Checked when the email is unknown, so that answer takes as long as a wrong password and tells nothing.
pub static DUMMY_HASH: LazyLock<String> = LazyLock::new(|| hash_password("no user has this password").expect("argon2 hashes"));

fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

/// The session cookie's value. Two of them means another app on this host planted one (cookies ignore the port, and a
/// longer Path is sent first), so neither is trusted.
fn session_token(headers: &HeaderMap) -> Option<String> {
    let mut found = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|c| c.trim().strip_prefix(COOKIE).and_then(|rest| rest.strip_prefix('=')).map(str::to_string));
    let first = found.next();
    if found.next().is_some() { None } else { first }
}

fn cookie(app: &Shared, value: &str, max_age: i64) -> HeaderValue {
    let secure = if app.cookie_secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{COOKIE}={value}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}{secure}")).expect("cookie is ASCII")
}

/// The signed-in user of a request.
pub struct CurrentUser {
    pub id: i64,
    pub email: String,
    pub role: String,
}

impl FromRequestParts<Shared> for CurrentUser {
    type Rejection = Reply;

    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> Result<Self, Self::Rejection> {
        if !app.auth_on {
            return Ok(CurrentUser { id: 0, email: "auth-off".into(), role: "admin".into() });
        }
        let Some(token) = session_token(&parts.headers) else {
            return Err(fail(StatusCode::UNAUTHORIZED, "sign in first"));
        };
        let row: Option<(i64, String, String)> = sqlx::query_as(
            "SELECT u.id, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()",
        )
        .bind(token_hash(&token))
        .fetch_optional(&app.db)
        .await
        .map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let (id, email, role) = row.ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "your session has ended; sign in again"))?;
        Ok(CurrentUser { id, email, role })
    }
}

/// The signed-in user, who must be an admin.
pub struct Admin(pub CurrentUser);

impl FromRequestParts<Shared> for Admin {
    type Rejection = Reply;

    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> Result<Self, Self::Rejection> {
        let user = CurrentUser::from_request_parts(parts, app).await?;
        if user.role != "admin" {
            return Err(fail(StatusCode::FORBIDDEN, "only an admin can do this"));
        }
        Ok(Admin(user))
    }
}

#[derive(Deserialize)]
pub struct LoginBody {
    email: String,
    password: String,
}

pub async fn login(State(app): State<Shared>, Json(body): Json<LoginBody>) -> Response {
    let email = body.email.trim().to_lowercase();
    if email.len() > 254 {
        return fail(StatusCode::UNAUTHORIZED, "wrong email or password").into_response();
    }
    // The attempt is counted before the password is checked, so guesses sent all at once are limited too. A success
    // clears the count; five attempts without one lock the email for 15 minutes from the latest.
    {
        let mut failures = app.failures.lock().unwrap();
        if !failures.contains_key(&email) {
            failures.retain(|_, (_, last)| last.elapsed() <= FAILURE_WINDOW);
        }
        let entry = failures.entry(email.clone()).or_insert((0, Instant::now()));
        if entry.1.elapsed() > FAILURE_WINDOW {
            entry.0 = 0;
        }
        if entry.0 >= MAX_FAILURES {
            return fail(StatusCode::TOO_MANY_REQUESTS, "too many failed sign-ins for this email; try again in 15 minutes").into_response();
        }
        *entry = (entry.0 + 1, Instant::now());
    }
    let user: Option<(i64, String, String)> = match sqlx::query_as("SELECT id, password_hash, role FROM users WHERE email = $1").bind(&email).fetch_optional(&app.db).await {
        Ok(u) => u,
        Err(e) => return fail(StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    };
    let hash = user.as_ref().map_or_else(|| DUMMY_HASH.clone(), |(_, h, _)| h.clone());
    let password = body.password;
    // argon2 is slow on purpose: off the async threads (they also read job output), two at a time. The blocking task
    // owns the permit, so a client that hangs up cannot free it while the hash still runs.
    let Ok(permit) = app.hashing.clone().acquire_owned().await else { return fail(StatusCode::SERVICE_UNAVAILABLE, "shutting down").into_response() };
    let matches = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        verify_password(&hash, &password)
    })
    .await
    .unwrap_or(false);
    let Some((id, _, role)) = user.filter(|_| matches) else {
        return fail(StatusCode::UNAUTHORIZED, "wrong email or password").into_response();
    };
    app.failures.lock().unwrap().remove(&email);

    let token: String = rand::random::<[u8; 32]>().iter().map(|b| format!("{b:02x}")).collect();
    let saved = async {
        sqlx::query("DELETE FROM sessions WHERE expires_at <= now()").execute(&app.db).await?;
        sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))")
            .bind(token_hash(&token))
            .bind(id)
            .bind(SESSION_DAYS as i32)
            .execute(&app.db)
            .await
    };
    if let Err(e) = saved.await {
        return fail(StatusCode::INTERNAL_SERVER_ERROR, e).into_response();
    }
    let mut res = Json(json!({ "email": email, "role": role })).into_response();
    res.headers_mut().insert(header::SET_COOKIE, cookie(&app, &token, SESSION_DAYS * 24 * 3600));
    res
}

pub async fn logout(State(app): State<Shared>, headers: HeaderMap) -> Response {
    if let Some(token) = session_token(&headers) {
        if let Err(e) = sqlx::query("DELETE FROM sessions WHERE token_hash = $1").bind(token_hash(&token)).execute(&app.db).await {
            return fail(StatusCode::INTERNAL_SERVER_ERROR, e).into_response();
        }
    }
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut().insert(header::SET_COOKIE, cookie(&app, "", 0));
    res
}

pub async fn me(State(app): State<Shared>, user: CurrentUser) -> Json<serde_json::Value> {
    Json(json!({ "email": user.email, "role": user.role, "auth": app.auth_on }))
}

/// Hashes a new password off the async threads, two at a time like sign-in does.
pub async fn hash_limited(app: &Shared, password: String) -> Result<String, Reply> {
    let Ok(permit) = app.hashing.clone().acquire_owned().await else { return Err(fail(StatusCode::SERVICE_UNAVAILABLE, "shutting down")) };
    let hashed = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        hash_password(&password)
    })
    .await;
    hashed.map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))?.map_err(|e| fail(StatusCode::INTERNAL_SERVER_ERROR, e))
}

/// Refuses a request that changes something unless it comes from the dashboard's own page. SameSite alone is not
/// enough: on the LAN every port of the server's address counts as the same site. Over plain HTTP browsers send no
/// Sec-Fetch-Site, so Origin is what counts there; a request with neither is refused (scripts use the x-api-key routes).
pub async fn same_origin(req: Request, next: Next) -> Response {
    if matches!(*req.method(), Method::GET | Method::HEAD) {
        return next.run(req).await;
    }
    let h = req.headers();
    let value = |name: header::HeaderName| h.get(name).and_then(|v| v.to_str().ok());
    let allowed = match (value(header::HeaderName::from_static("sec-fetch-site")), value(header::ORIGIN)) {
        (Some(site), _) => site == "same-origin",
        (None, Some(origin)) => origin.split_once("://").map(|(_, host)| host) == value(header::HOST),
        (None, None) => false,
    };
    if !allowed {
        return fail(StatusCode::FORBIDDEN, "this request must come from the dashboard's own page").into_response();
    }
    next.run(req).await
}

/// While sign-in is off, answers only to a Host that is an IP address, localhost or named in DASHBOARD_HOSTS. A page
/// on another name (DNS rebinding) then gets nothing, though its requests look same-origin. Sign-in on: the cookie
/// belongs to the real host, so no check. /health is open to probes.
pub async fn trusted_host(State(app): State<Shared>, req: Request, next: Next) -> Response {
    if app.auth_on || matches!(req.uri().path(), "/health" | "/api/health") {
        return next.run(req).await;
    }
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
    let name = match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => host.split(':').next().unwrap_or(""),
    };
    if name.is_empty() || !(name == "localhost" || name.parse::<std::net::IpAddr>().is_ok() || app.allowed_hosts.iter().any(|h| h == name)) {
        return fail(StatusCode::FORBIDDEN, "this address is not allowed to use the dashboard (set DASHBOARD_HOSTS)").into_response();
    }
    next.run(req).await
}

/// `data_service create-user <email> [--admin]`: creates the user, or resets their password and role, with the
/// password read from stdin. Ends every session they had.
pub async fn create_user(db: &PgPool, email: &str, admin: bool, password: &str) -> Result<i64, String> {
    let email = email.trim().to_lowercase();
    if !email.contains('@') {
        return Err(format!("{email} is not an email address"));
    }
    if password.chars().count() < 8 {
        return Err("the password must have at least 8 characters".into());
    }
    let password = password.to_string();
    let hash = tokio::task::spawn_blocking(move || hash_password(&password)).await.map_err(|e| e.to_string())??;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) \
         ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role RETURNING id",
    )
    .bind(&email)
    .bind(hash)
    .bind(if admin { "admin" } else { "user" })
    .fetch_one(db)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(db).await.map_err(|e| e.to_string())?;
    Ok(id)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Arc;

    use axum::{body::Body, http::Request, routing::get, Router};
    use serde_json::Value;
    use sqlx::postgres::PgPoolOptions;
    use tower::ServiceExt;

    use super::*;
    use crate::App;

    #[test]
    fn the_session_cookie_is_found_among_others() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, HeaderValue::from_static("a=1; ds_session_old=x; ds_session=abc"));
        assert_eq!(session_token(&h).as_deref(), Some("abc"));
        assert_eq!(session_token(&HeaderMap::new()), None);
    }

    #[test]
    fn a_password_verifies_against_its_own_hash_only() {
        let h = hash_password("correct horse").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password(&h, "correct horse"));
        assert!(!verify_password(&h, "wrong horse"));
        assert!(!verify_password("not a hash", "correct horse"));
    }

    pub(crate) async fn call(router: &Router, method: &str, uri: &str, headers: &[(&str, &str)], body: Option<Value>) -> (StatusCode, HeaderMap, Value) {
        let mut req = Request::builder().method(method).uri(uri);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let req = match body {
            Some(b) => req.header("content-type", "application/json").body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        };
        let res = router.clone().oneshot(req.unwrap()).await.unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Against a real Postgres, only when TEST_DATABASE_URL names a throwaway one.
    #[tokio::test]
    async fn sign_in_sessions_and_roles() {
        let Ok(url) = std::env::var("TEST_DATABASE_URL") else { return };
        let db = PgPoolOptions::new().max_connections(4).connect(&url).await.unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let app = Arc::new(App::new(vec![], db.clone(), "k".into(), std::env::temp_dir().to_string_lossy().into_owned(), false));
        // The real routes, plus one admin-only route to check the Admin extractor.
        let router = crate::router(app.clone()).merge(Router::new().route("/test-admin-only", get(|_: Admin| async { "ok" })).with_state(app.clone()));

        let email = "auth-test@example.com";
        assert!(create_user(&db, email, true, "short").await.unwrap_err().contains("8 characters"));
        create_user(&db, email, true, "a long enough pw").await.unwrap();
        const PAGE: [(&str, &str); 2] = [("host", "server:8080"), ("origin", "http://server:8080")];
        let login = |pw: &'static str, who: &'static str| call(&router, "POST", "/api/login", &PAGE, Some(json!({ "email": who, "password": pw })));

        // Wrong password and unknown email: the same 401.
        let (wrong, _, body) = login("not the pw", email).await;
        let (unknown, _, body2) = login("a long enough pw", "nobody@example.com").await;
        assert_eq!((wrong, unknown), (StatusCode::UNAUTHORIZED, StatusCode::UNAUTHORIZED));
        assert_eq!(body, body2);

        // Signing in, case-insensitive email; the cookie is HttpOnly.
        let (ok, headers, body) = login("a long enough pw", "Auth-Test@Example.com").await;
        assert_eq!(ok, StatusCode::OK);
        assert_eq!(body, json!({ "email": email, "role": "admin" }));
        let set = headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().to_string();
        assert!(set.contains("HttpOnly") && set.contains("SameSite=Lax") && !set.contains("Secure"), "{set}");
        let cookie = set.split(';').next().unwrap().to_string();
        let me = || async { call(&router, "GET", "/api/me", &[("cookie", cookie.as_str())], None).await };
        assert_eq!(me().await.2, json!({ "email": email, "role": "admin", "auth": true }));
        assert_eq!(call(&router, "GET", "/test-admin-only", &[("cookie", cookie.as_str())], None).await.0, StatusCode::OK);

        // Demoted: the next request already sees it.
        sqlx::query("UPDATE users SET role = 'user' WHERE email = $1").bind(email).execute(&db).await.unwrap();
        assert_eq!(me().await.2["role"], "user");
        assert_eq!(call(&router, "GET", "/test-admin-only", &[("cookie", cookie.as_str())], None).await.0, StatusCode::FORBIDDEN);

        // No cookie, and an expired session: 401.
        assert_eq!(call(&router, "GET", "/api/me", &[], None).await.0, StatusCode::UNAUTHORIZED);
        // Two session cookies (one planted by another app on this host): neither counts.
        let two = format!("ds_session=planted; {cookie}");
        assert_eq!(call(&router, "GET", "/api/me", &[("cookie", two.as_str())], None).await.0, StatusCode::UNAUTHORIZED);
        sqlx::query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)").bind(email).execute(&db).await.unwrap();
        assert_eq!(me().await.0, StatusCode::UNAUTHORIZED);

        // From another page: refused before it does anything, whether the browser says so with Sec-Fetch-Site or Origin.
        let (_, h, _) = login("a long enough pw", email).await;
        let cookie = h.get(header::SET_COOKIE).unwrap().to_str().unwrap().split(';').next().unwrap().to_string();
        let logout = |extra: (&'static str, &'static str)| {
            let (router, cookie) = (&router, &cookie);
            async move { call(router, "POST", "/api/logout", &[("cookie", cookie.as_str()), ("host", "server:8080"), extra], None).await }
        };
        assert_eq!(logout(("sec-fetch-site", "same-site")).await.0, StatusCode::FORBIDDEN);
        assert_eq!(logout(("origin", "http://server:3140")).await.0, StatusCode::FORBIDDEN);
        assert_eq!(logout(("x-none", "neither header")).await.0, StatusCode::FORBIDDEN);
        assert_eq!(call(&router, "GET", "/api/me", &[("cookie", cookie.as_str())], None).await.0, StatusCode::OK, "still signed in");
        let (out, h, _) = logout(("origin", "http://server:8080")).await;
        assert_eq!(out, StatusCode::OK);
        assert!(h.get(header::SET_COOKIE).unwrap().to_str().unwrap().contains("Max-Age=0"));
        assert_eq!(call(&router, "GET", "/api/me", &[("cookie", cookie.as_str())], None).await.0, StatusCode::UNAUTHORIZED, "signed out");

        // Guesses sent all at once: only five are checked, the rest get 429, and then even the right password does.
        let guesses = futures_util::future::join_all((0..10).map(|_| login("not the pw", email))).await;
        let codes: Vec<StatusCode> = guesses.into_iter().map(|g| g.0).collect();
        assert_eq!(codes.iter().filter(|c| **c == StatusCode::UNAUTHORIZED).count(), 5, "{codes:?}");
        assert_eq!(codes.iter().filter(|c| **c == StatusCode::TOO_MANY_REQUESTS).count(), 5, "{codes:?}");
        assert_eq!(login("a long enough pw", email).await.0, StatusCode::TOO_MANY_REQUESTS);

        // An unknown API path is a JSON 404, not the page.
        let (missing, _, body) = call(&router, "GET", "/api/nothing", &[], None).await;
        assert_eq!((missing, body["error"].is_string()), (StatusCode::NOT_FOUND, true));
        sqlx::query("DELETE FROM users WHERE email = $1").bind(email).execute(&db).await.unwrap();
    }
}
