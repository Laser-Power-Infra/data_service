# Run dashboard: build plan

Written 2026-12-18. Revised the same day after a review for coverage, security and facts. Steps 1-7 are built (2026-12-19), with sign-in on (`DASHBOARD_AUTH=off` switches it off).

**Changed 2026-12-19 (user's call):** time slots are gone from the dashboard (`scripts.schedule`, `schedule.rs` and the slot column were removed; ofelia's `config.ini` in the infrastructure repo is the only schedule), scripts cannot be deleted, and a script can be put in **dry mode** (`scripts.dry`). "Ofelia later" below is dropped: the existing ofelia calls the runner with `ofelia/scripts/api/data-service-run.sh <job>`. The rest of this plan is kept as written.

## What it does

- **Projects page.** Every project is a row, drawn as a clickable card.
- **Scripts table.** Clicking a card opens a table of that project's scripts underneath it, with these columns:
  - script name
  - allotted time slot
  - last run, in IST
  - status: a green Pass card or a red Fail card
- **Logs.** Clicking a status card shows that run's log, whether the run passed or failed.
- **Two roles.**
  - **user:** read only.
  - **admin:** everything a user can do, plus:
    - add, edit and delete projects and scripts
    - add, edit and delete users, and set their roles
    - run a script now
    - delete a script's run history
- **Data.** Everything lives in Postgres, in the database `SCRIPT_LOG_DB` points at. On 2026-12-18 that database had no tables, so it starts empty.

**Stack.** The backend is Rust only and the frontend is React. Prisma and NextAuth are dropped, because both need a Node server. Their two jobs move into Rust:

- **Tables:** plain SQL migrations, run with `sqlx`.
- **Sign-in:** email and password, handled in Rust.

## Shape

```
browser (React SPA) ──/api + session cookie──▶ data_service (Rust, axum, :8080) ──sqlx──▶ Postgres SCRIPT_LOG_DB
ofelia / scripts ───x-api-key──▶ /jobs, /runs, /compare ─┤  also serves web/dist           projects, scripts, runs,
                                                          └─starts──▶ job process            users, sessions
```

There is one service in one container. The existing runner grows two additions:

- the dashboard API, under `/api`
- the built React files, served from `/`

No Node runs in production: since 2026-12-18 every job is a Rust binary, and the runtime image is `debian:bookworm-slim`. Node is used only to build `web/` in a Docker build stage.

## Decisions

### Backend

| Topic | Decision |
|---|---|
| Backend | Extend the runner in `src/`. Split it into `main.rs` (start-up and routes), `runs.rs` (start, execute, store), `auth.rs`, `api.rs` and `schedule.rs`. |
| Database access | `sqlx` 0.8 (postgres, tokio, rustls, migrate). It replaces `rusqlite`. Use only the runtime `sqlx::query` and `query_as` functions, not the `query!` macros, so compiling never needs a database. Migrations run with `sqlx::migrate!("./migrations")` at start-up. Rustls 0.23 with ring is the same one `jobs/base` uses, so the two don't conflict. |
| Which database | Only the deployed container connects to `SCRIPT_LOG_DB`. Local development points `SCRIPT_LOG_DB` at a throwaway Postgres instead, and tests use `TEST_DATABASE_URL`. `tests/parity/up.sh` already starts one. Database tests return early when `TEST_DATABASE_URL` is unset, so `cargo test` inside `docker build` still needs no database. |
| One runner per database | At start-up the runner takes `pg_try_advisory_lock` on a connection it keeps for its whole life. If another runner holds the lock, it refuses to start. Only after getting the lock does it mark leftover `running` rows as failed. Without this, a laptop pointed at the database could fail the container's live runs, or start the same job twice. |
| Database unreachable | Start-up fails fast, and compose's `restart: unless-stopped` retries. If the insert for a new run fails, the request gets a 500, so ofelia sees the failure. If the final update of a run fails, it is retried 3 times before being logged. |
| Run history | Moves from `data/runs.db` (SQLite) to Postgres. The old rows were test runs and are not imported. Dry-run reports stay as files in `data/dry/`. |

### Sign-in and security

| Topic | Decision |
|---|---|
| Sign-in | Email and password, hashed with `argon2`. Hashing and checking run in `spawn_blocking` behind a semaphore of 2, so a flood of logins can't stall the threads that read job output. An unknown email is checked against a fixed dummy hash, so both failures take the same time and give the same 401. After 5 failures for one email within 15 minutes, the server answers 429 without hashing. Failures are counted in memory, not in a table. |
| Sessions | A random 32-byte token sits in an `HttpOnly; SameSite=Lax; Path=/` cookie. Only its sha256 is stored, and sessions expire after 7 days. Every request reads the role fresh with `sessions JOIN users`, never from the session. Changing a user's role, resetting their password or deleting them also deletes their sessions. |
| First admin | `data_service create-user <email> --admin` reads the password from stdin, so no password sits in an env file. |
| Cross-site requests | One middleware on `/api` checks every method except GET and HEAD. It passes the request only if `Sec-Fetch-Site` is `same-origin`, or the `Origin` host and port equal the `Host` header. A JSON content type isn't enough on its own: bodiless POSTs and DELETEs would get through, and SameSite treats every port on the LAN host as the same site. No CORS layer is added. |
| Secrets in logs | Today only the runner key can read logs. On the dashboard every user can, and a job may print a secret, for example a connection string inside an error. So before a log is saved, every value of 8 or more characters from the job's `env_file` is replaced with `***`. The env file is already parsed in `execute()`. NUL bytes are also stripped, because Postgres `text` rejects them. |
| Runner env | Compose passes the runner only `SCRIPT_LOG_DB`, `RUNNER_API_KEY`, `DASHBOARD_AUTH` (compose defaults it to `on`; `off` turns sign-in off) and `DASHBOARD_HOSTS` (optional, comma separated), from `.env.production`. It does not use `env_file:`, which would load every variable in that file. `execute()` removes both variables from the job's environment, next to the existing `DRY_*` removals, so no job can see them. |
| Who can reach it | The service is published on the office LAN. `RUNNER_API_KEY` becomes required: the runner won't start without it. |

### Data and display

| Topic | Decision |
|---|---|
| Starting a run | Both `POST /jobs/{name}/run` (after the key check) and the dashboard's run-now (for admins) call one `start_run`. Inside it, the insert (`INSERT … RETURNING id`) and `execute()` run together in one `tokio::spawn`, and the id comes back over a oneshot. A request dropped part-way, for example a closed tab, can then never leave the job locked as "already running". |
| Time slot | Stored in `scripts.schedule` in ofelia's own syntax. It is display-only for now. A short hand-written check (`schedule.rs`, unit-tested) accepts exactly three forms: 6 fields with seconds, each of `[0-9*,/-]` and day of week 0–6; `@yearly`, `@monthly`, `@weekly`, `@daily`, `@midnight` or `@hourly`; or `@every <Go duration>` such as `1h30m`. Nothing else is accepted, including no newlines and nothing over 64 characters, so the value is already safe to write into ofelia's config later. The Rust `cron` crate doesn't fit: it rejects `@every` and numbers days of the week differently. |
| Times | Stored as `timestamptz`. The API returns them as `…Z` strings in the same format as today. The browser shows them with `new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' })`, which gives "18 Dec 2026, 16:45:12". Slots are shown with "IST", because ofelia will run with that timezone. |
| Status card | Based on the latest **finished, real** run: green **Pass** for `success`; red **Fail** for `failed` or `timeout`, with the log saying which. Grey **Never run** if there is none. While the script runs, the card itself is blue **Running** (from the runner's memory, not the run log). A click opens the last finished run, so the log always exists, because a log is written only when the run ends. Dry runs never count. |
| Frontend | Vite + React + TypeScript in `web/`. It uses plain `fetch` and plain CSS, with no UI kit and no router; screens are switched by state. It re-fetches `/api/projects` every 15 s while the tab is visible. `shortcut: polling, not push; switch to SSE if 15 s feels stale.` |

## Database

**`migrations/0001_init.sql`**

```sql
create table projects (
  id         bigserial primary key,
  name       text not null unique,
  created_at timestamptz not null default now()
);

create table scripts (
  id         bigserial primary key,
  project_id bigint not null references projects(id) on delete restrict, -- empty a project before deleting it
  job        text not null unique,      -- its name in jobs.json, shown as the script's name
  schedule   text not null default '',  -- ofelia spec, '' = no slot
  created_at timestamptz not null default now()
);

create table runs (
  id          bigserial primary key,
  job         text not null,            -- not a foreign key: history outlives a deleted script until an admin deletes it
  status      text not null check (status in ('running','success','failed','timeout')),
  trigger     text not null,            -- manual | ofelia | dashboard:<email>
  args        text not null default '',
  dry         boolean not null default false,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms bigint,
  exit_code   int,
  log         text                      -- last 64 KiB of the output, secrets masked
);
create index runs_job on runs (job, id desc);
create index runs_job_done_real on runs (job, id desc) where not dry and status <> 'running';

create table users (
  id            bigserial primary key,
  email         text not null unique,   -- lower-cased
  password_hash text not null,
  role          text not null check (role in ('admin','user')),
  created_at    timestamptz not null default now()
);

create table sessions (
  token_hash bytea primary key,         -- sha256 of the cookie value
  user_id    bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
```

**`migrations/0002_seed.sql`** sets up the starting data:

- Project `armouring-dashboard` gets every `armouring-*` job (16 of them).
- Project `data_service` gets `selfcheck`.
- Two known slots are filled in: `armouring-cards-sync` = `0 45 7,11,16 * * *`, and `armouring-flow-sync` = `@every 1h`.
- Every other slot starts empty, for an admin to fill in.

**What changes in `main.rs`:**

- The `NOW` constant becomes `now()`.
- `last_insert_rowid()` becomes `RETURNING id`.
- `exit_code` is read as `Option<i32>`.
- Times are read with `to_char(... at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, so the existing routes return the same strings as today.
- `App::db` becomes a `PgPool`.
- No std `Mutex` is held across an `.await`.

## API

Every `/api` route needs a session, except `POST /api/login` and `GET /api/health`; with `DASHBOARD_AUTH=off` the session check is skipped and every request counts as a synthetic admin. Unknown `/api/*` paths get a JSON 404, not the SPA page. While sign-in is off, `/api` (except `/api/health`) answers only when the `Host` header is an IP address, `localhost` or a name in `DASHBOARD_HOSTS`, otherwise 403 (a guard against DNS rebinding). The runner's own routes keep `x-api-key` and return the same JSON as today. Those routes are `/health`, `/jobs`, `POST /jobs/{name}/run`, `/runs`, `/runs/{id}` and `/compare/{name}`.

| Route | Who | What it does |
|---|---|---|
| `POST /api/login` `{email, password}` | anyone | Sets the session cookie. Returns 401 for a wrong email or password, and 429 after repeated failures. |
| `POST /api/logout` | user | Deletes the session. |
| `GET /api/health` | anyone | Liveness probe, no session and no database: `{status: "ok", uptime, timestamp}`, with `Access-Control-Allow-Origin: *`. |
| `GET /api/me` | user | Returns `{email, role, auth}`; `auth` is false when `DASHBOARD_AUTH=off`. |
| `GET /api/projects` | user | Every project, with its scripts. For each script it returns `id`, `job`, `schedule`, the latest finished real run (`id`, `status`, `started_at`, `finished_at`, `duration_ms`, `exit_code`) and `running`. It is one query with a `lateral` join, and drives the whole page. |
| `GET /api/runs/{id}` | user | One run, with its log. |
| `GET /api/jobs` | admin | Names in `jobs.json` that no script uses yet. This fills the picker when adding a script. |
| `POST /api/projects` `{name}`, `PATCH /api/projects/{id}`, `DELETE /api/projects/{id}` | admin | Delete is refused (409) while the project still has scripts. |
| `POST /api/scripts` `{project_id, job, schedule}`, `PATCH /api/scripts/{id}`, `DELETE /api/scripts/{id}` | admin | `job` must be in `jobs.json` and `schedule` must pass `schedule.rs`. |
| `POST /api/scripts/{id}/run` | admin | Starts the script through `start_run`, with trigger `dashboard:<email>`. Returns 409 if it is already running. |
| `DELETE /api/scripts/{id}/runs` | admin | Deletes that script's finished runs. A run still going is kept. |
| `GET /api/users`, `POST /api/users` `{email, role, password}`, `PATCH /api/users/{id}` `{role?, password?}`, `DELETE /api/users/{id}` | admin | Demoting or deleting an admin happens in one transaction that locks the admin rows (`select … where role = 'admin' for update`) and refuses if that would leave no admin. Admins can't delete themselves. |

## Screens

1. **Sign in:** email and password.
2. **Projects:** each project is a card showing its name. Clicking it opens or closes its scripts table underneath, and several can be open at once. The table columns are:
   - **Script**
   - **Time slot:** "07:45, 11:45, 16:45 IST" for a daily-times spec, otherwise the spec as written, or "—" if there is none
   - **Last run (IST)**
   - **Status card**, which shows Running while the script runs

   Admins also see "Run now", "Edit" and "Delete" on each script, and "Add script", "Rename" and "Delete" on each project. There is also an "Add project" button.
3. **Log drawer:** opens from a status card. It shows status, exit code, start and end in IST, duration and trigger, then the log in monospace, scrolled to the end. Admins also get "Delete this script's history".
4. **Users** (admins only): a list of email and role, with a role switch, a password reset, delete, and "Add user".

## Build order

Each step ends working, checked and committed. Throughout, `TEST_DATABASE_URL` points at a throwaway Postgres.

1. **Runs in Postgres.**
   - Add `sqlx`, the two migrations, the advisory lock, `start_run`, NUL stripping, secret masking and the retried final update.
   - Make `RUNNER_API_KEY` required, and remove both runner variables from jobs' environment.
   - Change compose in this same step: pass `SCRIPT_LOG_DB: ${SCRIPT_LOG_DB:?}` and `RUNNER_API_KEY: ${RUNNER_API_KEY:?}` and start with `docker compose --env-file .env.production up`.
   - Dockerfile: `COPY migrations`.
   - README: how to run it, and a rule never to use `SCRIPT_LOG_DB` for development.

   *Check:* on the test database, `selfcheck` leaves a `success` row and `selfcheck 1` a `failed` row. A NUL-byte log is saved. A secret value in the output comes back masked. A second runner is refused. The old routes return the same JSON.
2. **Sign-in.** `auth.rs` (hash and verify, sessions, the `CurrentUser` and `Admin` extractors, the cross-site middleware), login, logout and me, and the `create-user` command.
   *Check:* an unknown email and a wrong password both get 401. An expired session gets 401. A demoted admin loses admin rights on their next request. A bodiless POST from another origin gets 403.
3. **Read API.** `GET /api/projects` and `GET /api/runs/{id}`.
   *Check:* the latest run skips dry runs and runs still going, `running` is set while a run is going, and an unknown `/api` path gets a JSON 404.
4. **React app.** Sign-in, projects, the scripts table, the log drawer and polling. Vite's dev server proxies `/api` to `:8080`.
   *Check:* a test asserting the formatter gives "18 Dec 2026, 16:45:12" and the status-to-colour mapping; then click through it in the browser.
5. **Admin, projects and scripts.** Their routes and forms, run-now and history delete.
   *Check:* a `job` not in `jobs.json` is refused; a bad `schedule` is refused, using `schedule.rs` unit tests; run-now on a running job gets 409; history delete keeps a run still going; deleting a project that still has scripts gets 409.
6. **Admin, users.** Their routes and screen.
   *Check:* two admins demoting each other at the same time leaves one admin. Then one table-driven test sends a `user` session to every admin route and expects 403 each time.
7. **Ship.**
   - Dockerfile: a `web` stage builds `web/dist` (`npm ci && npm run build`) and copies it to `/app/web/dist`.
   - axum serves it with `tower-http` `ServeDir` (feature `fs`), falling back to `index.html`, on the outer router only.
   - Publish the port on the LAN, create the first admin, and write a README section.

## Ofelia later (designed for, not built)

The slot is already stored in ofelia's syntax and checked for safety. To let an admin's slot change move the real schedule:

- Use **netresearch/ofelia**. It re-reads `config.ini` when the file changes; mcuadros/ofelia doesn't.
- When a slot is saved, the runner writes `config.ini` to a volume shared with ofelia. Each script with a slot gets one `[job-local "<job>"]` section, with a `schedule` line and this command:

  ```
  wget -q -O- --post-data='' --header "x-api-key: $RUNNER_API_KEY" http://data-service:8080/jobs/<job>/run?trigger=ofelia
  ```

  The ofelia image has `wget` but not `curl`. The key comes from ofelia's own environment, and is never written into the file or shown in a browser.
- Run ofelia with `TZ=Asia/Kolkata`.

## Open questions (defaults used unless you say otherwise)

1. **HTTPS.** Passwords cross the office LAN over plain HTTP. *Default:* HTTP, with the cookie's `Secure` flag off (`COOKIE_SECURE=false`). Put a TLS proxy such as Caddy in front before anyone uses it from off the LAN.
2. **Forgotten passwords.** *Default:* an admin resets them. There is no email flow.

## Not in this plan

- Google sign-in or SSO
- self-service password reset
- an audit log of admin edits
- live push of updates
- a list of a script's past runs
- a dry-run button (dry runs stay on `POST /jobs/{name}/run?dry=1`)
- deleting history by date or across all scripts
- pass and fail counts on project cards
- per-project permissions
- charts
- pushing slots to ofelia (see above)
- the confirmed review fixes in the job code: that is a separate task
