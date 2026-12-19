-- Time slots live in ofelia's config.ini only; the dashboard shows when a script last ran.
alter table scripts drop column schedule;
-- dry: a script in dry mode always does a dry run (reads everything, writes nothing), whoever starts it.
alter table scripts add column dry boolean not null default false;
