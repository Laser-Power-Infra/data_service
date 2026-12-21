# data_service

One place that runs the data sync jobs of our apps and keeps a record of every run.
The jobs move here from the apps rewritten in Rust. armouring-dashboard's are all here; its old Node scripts were
removed on 2026-12-18 (they remain in commit `4ced5b3` and in armouring-dashboard itself). On 2026-12-19 the jobs
caught up with armouring commit `1bc8bba`, and its tender desk's three Smartsheet syncs came in as
`armouring-ted-sync-dockets`, `-quotation` and `-costing-smartsheet` (one binary, `armouring-tender-desk <step>`).

- **Runner** (`src/`): a small Rust server. It starts a job, enforces its time limit, refuses a second run of the same
  job, and records each run (status, exit code, duration, the end of its output).
- **Dashboard** (`web/`): a React page the runner serves itself: projects, their scripts, the last run of each (IST,
  pass or fail) and its log. Admins can also edit projects, scripts and users from it.
- **Jobs** (`jobs/<app>/<job>/`): one Rust crate per job, grouped by app.
- **Job list** (`jobs.json`): one entry per job: its name, command and time limit.

```
ofelia / a person ──HTTP──▶ runner (Rust, :8080) ──starts──▶ job process (a Rust binary)
browser ──▶ dashboard (/) ─────▶│                                   │
                                ▼                                   ▼
                  Postgres SCRIPT_LOG_DB (every run)        sources ──▶ the app's database
```

## Using it

```
docker compose --env-file .env.production up -d --build
```

`.env.production` (not in git; see `.env.example`) holds the two settings the runner needs, and two optional ones:

- `SCRIPT_LOG_DB`: the Postgres that keeps every run (and, later, the dashboard's users and projects). Its tables are
  created and updated by `migrations/*.sql` when the runner starts. Only one runner may use a database at a time: a
  second one refuses to start. **Never point a local or test runner at it**; use a throwaway Postgres.
- `RUNNER_API_KEY`: required. The runner's own routes (`/jobs`, `/runs`, `/compare`) need it in an `x-api-key` header; `/health`, `/` and `/api/*` do not.
- `DASHBOARD_AUTH`: optional; sign-in is on unless this is `off`, which switches the dashboard's sign-in off.
  See [Dashboard](#dashboard).
- `DASHBOARD_HOSTS`: optional, comma separated. While sign-in is off the dashboard answers only at an IP address,
  `localhost` or a name listed here (against DNS rebinding): list the server's name if people open it by name.

| Call | What it does |
|---|---|
| `GET /jobs` | every job, with its last run |
| `POST /jobs/{name}/run?wait=1` | runs the job and answers when it ends (without `wait`, answers at once with a run id) |
| `POST /jobs/{name}/run?dry=1&wait=1` | **dry run**: the job reads everything, writes nothing, and leaves a report |
| `GET /runs?job=&limit=` | past runs, newest first |
| `GET /runs/{id}` | one run with its output |
| `GET /compare/{name}` | compares the dry-run report of `{name}` with the one of its rewrite `{name}-rs` |
| `GET /` and `/api/...` | the dashboard and the API behind it (no `x-api-key`; see [Dashboard](#dashboard)) |
| `GET /api/health` | liveness: `{"status":"ok","uptime":...,"timestamp":...}`, no key, no session |

Secrets are read from `secrets/<app>/<app>.env` at the start of each run (copy the `<app>.env.example` beside it).
A run's stored log has every value of 8 or more characters from that file replaced by `***`.

The runner's tests that need Postgres run only when `TEST_DATABASE_URL` names a throwaway one (so `docker build` needs
no database):

```
docker run -d --name ds-test-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=t postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:55432/t cargo test -p data_service
```

## Dashboard

Open `http://<server>:8080/` from any machine on the office network. It shows:

- every **project** as a card; click one to see its **scripts**: name, when it last ran (**IST**), and a green **Pass**
  or red **Fail** card;
- click a Pass or Fail card to read that run's **log**.

Admins can also rename projects, run a script now, delete a script's run history, turn a script on or off, and add
users, change roles and reset passwords. The **on/off toggle** replaces `turn-on` / `turn-off` (the commands stay).

A script's **Edit** form has:

- **Dry run**: every run of the script, from the dashboard, the API or ofelia, is then a dry run that writes nothing;
  its status card shows the latest dry run.
- **Project**: moves the script.

When a script runs is set in ofelia's `config.ini` (infrastructure repo) only; the dashboard does not show or change it.
Scripts are never deleted from the dashboard. Adding projects and scripts is hidden for now (the code is kept,
commented out).

`GET /api/health` answers `{"status":"ok","uptime":<seconds>,"timestamp":"..."}` with no key and no sign-in. (`/health`
stays as it was: the deploy waits on it.)

**Sign-in is on** (email and password; users are read-only, admins change things). Nobody can sign in until the first
admin exists; create it on the server once (it asks for the password; run it again to reset a password or role):

```
docker exec -it data-service data_service create-user you@company.com --admin
```

`DASHBOARD_AUTH=off` in `D:/data_service/.env.production` switches sign-in off: **everyone who can open the page is then
an admin**. After changing it, in D:/data_service (pull first: without APP_VERSION compose runs :latest, not the tag the
deploy pulled):

```
docker compose --env-file .env.production pull data-service
docker compose --env-file .env.production up -d data-service
```

For other machines to reach port 8080, Windows Firewall on the server must allow it (run once, as administrator):

```
New-NetFirewallRule -DisplayName "data_service dashboard" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Private,Domain
```

Local development: start the runner on `:8080` (it needs `SCRIPT_LOG_DB` pointing at a throwaway Postgres and `RUNNER_API_KEY`; set `DASHBOARD_AUTH=off`, or create a user with `data_service create-user`), then in
`web/` run `npm install` and `npm run dev`; the dev server proxies `/api` to the runner. `npm test` runs the frontend
tests and `npm run build` writes `web/dist`, which the runner serves (`WEB_DIR`, default `web/dist`).

## Deploying

Like the other apps: a push to `main` runs `.github/workflows/deploy.yml`. GitHub builds the image (which runs every
test) and pushes it to `ghcr.io/laser-power-infra/data_service`, tagged `latest` and with the short commit. The
self-hosted runner on the office server then copies `docker-compose.yml` to `D:/data_service`, pulls the image,
restarts the container, and waits for `/health` to answer.

The image also builds the dashboard (`web/`) and runs its tests. One-time setup on the server, before the first deploy:

```
D:/data_service/.env.production                    SCRIPT_LOG_DB and RUNNER_API_KEY
D:/data_service/secrets/armouring/armouring.env    the armouring jobs' secrets
```

Every script starts **turned off**: a real run of a script that is off is refused (409), and only dry runs
(`?dry=1`, which write nothing) work. Turn scripts on in batches as each is tested, on the server:

```
docker exec data-service data_service turn-on armouring-cards-sync armouring-flow-sync
docker exec data-service data_service turn-off armouring-flow-sync
docker exec data-service data_service turn-on          # no job: lists every script, on or off
```

The dashboard's on/off toggle does the same.

The first dashboard admin: `docker exec -it data-service data_service create-user you@company.com --admin` (asks for
the password; run it again to reset a password or role).

The container joins the `infra` network (made by the infrastructure repo), where ofelia can reach it as
`http://data-service:8080`. A deploy restarts the container, so a run going at that moment is recorded as failed.

## Migrating a script

**Every script that moves into this service goes through these steps, in this order. No exceptions.**

```
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 1. COPY      the old script comes in unchanged            jobs/<app>/scripts/x.ts      │
  │              and is registered in jobs.json               job "<app>-x"                │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          ▼
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 2. REWRITE   the same logic in Rust, beside the old one   jobs/<app>/x/                │
  │              registered under the same name + "-rs"       job "<app>-x-rs"             │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          ▼
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 3. DRY RUN BOTH   same sources, same database, nothing written                         │
  │                                                                                       │
  │      POST /jobs/<app>-x/run?dry=1          POST /jobs/<app>-x-rs/run?dry=1             │
  │               │                                      │                                │
  │               ▼                                      ▼                                │
  │      data/dry/<app>-x.jsonl                 data/dry/<app>-x-rs.jsonl                  │
  │      (what the old one would write          (what the new one would write              │
  │       and what it printed)                   and what it printed)                      │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          ▼
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 4. COMPARE   GET /compare/<app>-x                                                      │
  │                                                                                       │
  │      "validated": true  ───────────────▶ go to step 5                                  │
  │      "validated": false ──▶ read the differences it lists, fix the REWRITE,            │
  │                             and go back to step 3. The old script is the truth.        │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          ▼
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 5. RETIRE    point the schedule (ofelia) at "<app>-x-rs",                              │
  │              then delete the old script's entry from jobs.json.                        │
  │              From here only the Rust job runs.                                         │
  └───────────────────────────────────────────────────────────────────────────────────────┘
```

Validate on more than one day's data before step 5: a dry run only proves the cases that day's data held.

Armouring, since 2026-12-21: every armouring job has its own `ds-armouring-*` slot in ofelia's `config.ini` and runs
there in dry mode (migration `0006` turned them all on with Dry run ticked), beside its old trigger, which keeps doing
the real work. Its step 5 is: untick Dry run on the dashboard and switch off the old trigger the same day.

### The dry run (every job must have it)

A job is not accepted here without a dry run. On `?dry=1` the runner starts the job with `DRY_RUN=1` and
`DRY_PLAN=<report file>`. The job must then:

1. read its sources and the database as usual,
2. **write nothing**: not to the database, not to a sheet, no mail, and no call that makes another service do
   something (a POST that asks it to sync, for example: a Rust job skips it),
3. write the report: one JSON line for each write it would have done and each line it printed.

```
{"op":"start","at":"2026-12-17T10:00:00.000Z"}
{"op":"create","table":"dhulagori_erp_prod","data":{"day":"2026-12-01T00:00:00.000Z","qty":1200.5}}
{"op":"update","table":"deliveries","where":{"id":41},"data":{"status":"pending"}}
{"op":"delete","table":"dhulagori_erp_prod","where":{}}
{"op":"upsert","table":"...","where":{...},"create":{...},"update":{...}}
{"op":"sql","sql":"update ... set x = $1","params":[5]}
{"op":"log","args":["rows",4]}
{"op":"end","at":"2026-12-17T10:00:02.000Z","exit":0}
```

Tables and columns are named as the database names them. Who writes the report:

- **Rust jobs** get it from `jobs/base`: every write goes through `Db`, which records it and skips it in a dry run;
  `say!` prints and records.
- **Node + Prisma scripts** (the old side, while an app is being migrated) got it from the hook `jobs/node-dry/`,
  removed with armouring's scripts: bring it back from commit `4ced5b3` for the next app (for armouring,
  `sh jobs/armouring/parity/up.sh` does, see below). Note its known gap first:
  a write passed as `$executeRaw(Prisma.sql…)` is not caught.
- A job whose own `--dry` flag guards something else (a mail, a paid API call) lists that flag under `dry_args` in
  jobs.json.
- **A script in another language** needs the same report written by hand before it can be migrated.

### What "validated" means

`GET /compare/{name}` says `"validated": true` only when both runs reached their end with the same exit code and their
reports hold the same lines. Order does not count. Two things are ignored because they differ by themselves: times that
fall inside the run, and the placeholder ids (`dry-1`) a dry run gives rows it did not insert
(`volatile()` in `src/compare.rs`). Everything else must be equal: a difference is a bug in the rewrite until shown otherwise.

### Rules for a rewrite

1. **Same behaviour, nothing more.** Port what the old script does on the path this job runs: same reads, same
   filters, same order of writes, same printed lines, same error texts, same exit code. No clean-ups, no new options.
2. **One crate per script**, at `jobs/<app>/<script>/`, named `<app>-<script>`. Say at the top which files it
   was rewritten from. Do not edit the copied old code: the next copy overwrites it.
3. **All database access through `job_base::Db`** (`jobs/base/src/db.rs`): `rows` to read; `create`, `create_many`,
   `update`, `update_many`, `upsert`, `delete_many`, `exec` to write. That is what makes the dry run and the report
   right by construction. A Prisma write in a shape these do not have goes through `exec_as`, with the report line the
   old script produces. `jobs/armouring/common/schema-map.json` holds armouring's table and column names, made from
   `common/schema.prisma` (a copy of armouring-dashboard's schema; refresh both by hand when its tables change).
4. **Print with `say!`**, one call per `console.log` of the old script, with the same values in the same order.
5. **JavaScript's rules, not Rust's**, wherever they differ (`jobs/base/src/js.rs`): `Number()`, `parseFloat`,
   `Math.round` (a half goes up, also below zero), `String(number)`, `toFixed`, `trim`, dates as `toISOString` prints
   them. In regexes JavaScript's `\d`, `\w`, `\b` and `/i` know ASCII only: write `(?-u)` in Rust's.
6. **A value the old code leaves `undefined` is left out; `null` is written as null.** They are not the same in a report.
7. **Unit-test the pure parts** (parsers, key builders, classifiers) with cases taken from the old code's comments
   or from running the old function in Node.
8. **Where the old script does more than sync** (sends mail, calls an AI, costs a docket), that part is not
   rewritten with it: it stays a Node job of its own until someone decides its fate, and the rewrite says so at its top.

9. **Say what the rewrite cannot match.** Error wording from Google, Prisma or the database differs from Node's and
   cannot be copied exactly; stored data and exit codes must still match. List such cases at the top of the crate.

### Testing a rewrite with no secrets

`sh tests/parity/up.sh` starts a throwaway Postgres with the app's tables and a fake SFG Data API serving
`tests/parity/fixtures.json`. Run a job against it in dry mode; to compare two reports, use
`data_service compare old.jsonl new.jsonl`. This is how `dhulagori-sync` was first validated.

### Dry-running armouring's Node code beside the Rust jobs

`sh jobs/armouring/parity/up.sh [armouring commit]` builds this checkout's image and a runner on `127.0.0.1:18090` where
job `X` is armouring-dashboard's Node code at that commit (default `1bc8bba`, the one the Rust jobs follow; from a clone
beside this repo) and
`X-rs` the Rust job, with the real secrets. Every script is off in its own run log, so it does dry runs only:
`POST /jobs/X/run?dry=1&wait=1`, the same for `X-rs`, then `GET /compare/X` (header `x-api-key: parity-key`). The
routes armouring runs inside Next.js have an entry each in `jobs/armouring/parity/entries/`. Run each pair back to
back, and leave about two minutes between the Google-heavy ones (its per-minute quota).

## Layout

```
src/main.rs, src/compare.rs     the runner, and the report comparison
src/api.rs, src/auth.rs         the dashboard's API, and sign-in (sessions, roles, DASHBOARD_AUTH)
web/                            the dashboard (React), built into web/dist and served by the runner
migrations/                     the run log's tables (Postgres, SCRIPT_LOG_DB), applied at start-up
jobs.json                       the job list
jobs/base/                      shared by every Rust job: Db, the report, JavaScript-compatible helpers, Google sign-in
jobs/armouring/                 armouring-dashboard's jobs, one crate per job (cards-sync/, flow-sync/, ...)
  common/                         shared by them: its database, the SFG Data API, its Google account,
                                  schema.prisma + schema-map.json (its tables), data/ (tender sheet configs)
  parity/                         the Node side of its dry-run comparisons (not shipped)
tests/parity/                   the no-secrets test bed
secrets/<app>/                  env files, one folder per app (only the .env.example is in git)
```
