# data_service

One place that runs the data sync jobs of our apps and keeps a record of every run.
The jobs move here from the apps, first as they are (Node), then rewritten in Rust.

- **Runner** (`src/`): a small Rust server. It starts a job, enforces its time limit, refuses a second run of the same
  job, and records each run (status, exit code, duration, the end of its output).
- **Jobs** (`jobs/<app>/`): the app's own scripts, copied unchanged, and beside them their Rust rewrites.
- **Job list** (`jobs.json`): one entry per job: its name, command and time limit.

```
ofelia / a person ──HTTP──▶ runner (Rust, :8080) ──starts──▶ job process (Node script or Rust binary)
                                │                                   │
                                ▼                                   ▼
                        runs.db (every run)                 sources ──▶ the app's database
```

## Using it

```
docker compose up -d --build
```

| Call | What it does |
|---|---|
| `GET /jobs` | every job, with its last run |
| `POST /jobs/{name}/run?wait=1` | runs the job and answers when it ends (without `wait`, answers at once with a run id) |
| `POST /jobs/{name}/run?dry=1&wait=1` | **dry run**: the job reads everything, writes nothing, and leaves a report |
| `GET /runs?job=&limit=` | past runs, newest first |
| `GET /runs/{id}` | one run with its output |
| `GET /compare/{name}` | compares the dry-run report of `{name}` with the one of its rewrite `{name}-rs` |

Secrets are read from `secrets/<app>/<app>.env` at the start of each run (copy the `<app>.env.example` beside it).
Set `RUNNER_API_KEY` to require an `x-api-key` header.

## Migrating a script

**Every script that moves into this service goes through these steps, in this order. No exceptions.**

```
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 1. COPY      the old script comes in unchanged            jobs/<app>/scripts/x.ts      │
  │              and is registered in jobs.json               job "<app>-x"                │
  └───────────────────────────────────────┬───────────────────────────────────────────────┘
                                          ▼
  ┌───────────────────────────────────────────────────────────────────────────────────────┐
  │ 2. REWRITE   the same logic in Rust, beside the old one   jobs/<app>/rust/x/           │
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

### The dry run (every job must have it)

A job is not accepted here without a dry run. On `?dry=1` the runner starts the job with `DRY_RUN=1` and
`DRY_PLAN=<report file>`. The job must then:

1. read its sources and the database as usual,
2. **write nothing**: not to the database, not to a sheet, no mail, and no call that makes another service do
   something (a POST that asks it to sync, for example: `jobs/node-dry/dry.mjs` answers the known one itself and a Rust
   job skips it),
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
- **Node + Prisma scripts** get it without being touched: `node --import /app/jobs/node-dry/register.mjs script.ts`
  catches every Prisma write and every console line. A script whose own `--dry` flag guards something else
  (a mail, a paid API call) also lists that flag under `dry_args` in jobs.json.
- **A script in another language** needs the same report written by hand before it can be migrated.

### What "validated" means

`GET /compare/{name}` says `"validated": true` only when both runs reached their end with the same exit code and their
reports hold the same lines. Order does not count. Two things are ignored because they differ by themselves: times that
fall inside the run, and the placeholder ids (`dry-1`) a dry run gives rows it did not insert
(`volatile()` in `src/compare.rs`). Everything else must be equal: a difference is a bug in the rewrite until shown otherwise.

### Rules for a rewrite

1. **Same behaviour, nothing more.** Port what the old script does on the path this job runs: same reads, same
   filters, same order of writes, same printed lines, same error texts, same exit code. No clean-ups, no new options.
2. **One crate per script**, at `jobs/<app>/rust/<script>/`, named `<app>-<script>`. Say at the top which files it
   was rewritten from. Do not edit the copied old code (`lib/`, `scripts/`): the next copy overwrites it.
3. **All database access through `job_base::Db`** (`jobs/base/src/db.rs`): `rows` to read; `create`, `create_many`,
   `update`, `update_many`, `upsert`, `delete_many`, `exec` to write. That is what makes the dry run and the report
   right by construction. A Prisma write in a shape these do not have goes through `exec_as`, with the report line the
   old script produces. `schema-map.json` (made by `vendor.sh`) holds the database's table and column names.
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
`tests/parity/fixtures.json`. Run the old script and the rewrite against it in dry mode and compare the two reports
with `data_service compare old.jsonl new.jsonl`. This is how `dhulagori-sync` was first validated.

## Layout

```
src/main.rs, src/compare.rs     the runner, and the report comparison
jobs.json                       the job list
jobs/base/                      shared by every Rust job: Db, the report, JavaScript-compatible helpers, Google sign-in
jobs/node-dry/                  the dry run for Node + Prisma scripts
jobs/armouring/                 armouring-dashboard's jobs
  scripts/, lib/, prisma/         its code, copied by vendor.sh (never edited here)
  entries/                        thin Node entry files for jobs that were only web routes
  rust/common/                    shared by armouring's Rust jobs: its database, the SFG Data API, its Google account
  rust/<script>/                  one Rust rewrite per script
  schema-map.json                 table and column names, from prisma/schema.prisma
tests/parity/                   the no-secrets test bed
secrets/<app>/                  env files, one folder per app (only the .env.example is in git)
```
