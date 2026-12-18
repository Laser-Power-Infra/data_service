-- The run log and the dashboard's tables (docs/dashboard-plan.md, "Database").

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
  status      text not null check (status in ('running', 'success', 'failed', 'timeout')),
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
  role          text not null check (role in ('admin', 'user')),
  created_at    timestamptz not null default now()
);

create table sessions (
  token_hash bytea primary key,         -- sha256 of the cookie value
  user_id    bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
