-- armouring-dashboard's tender desk (it took over tender-executive-dashboard): three of its Smartsheet syncs, rewritten in
-- Rust on 2026-12-19. They go in the project that holds armouring's other tender jobs (whatever it is called now), and
-- start turned off like every script.
insert into scripts (project_id, job)
select s.project_id, j.job
from scripts s,
     (values ('armouring-ted-sync-dockets'), ('armouring-ted-sync-quotation'), ('armouring-ted-sync-costing-smartsheet')) as j(job)
where s.job = 'armouring-tender-smartsheet'
on conflict (job) do nothing;
