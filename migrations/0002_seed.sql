-- The projects and scripts on 2026-12-18. Slots are ofelia specs, in IST; '' = not known yet, for an admin to fill in.

insert into projects (name) values ('armouring-dashboard'), ('data_service');

insert into scripts (project_id, job, schedule)
select p.id, s.job, s.schedule
from (values
  ('armouring-dashboard', 'armouring-cards-sync',             '0 45 7,11,16 * * *'),
  ('armouring-dashboard', 'armouring-tender-smartsheet',      ''),
  ('armouring-dashboard', 'armouring-tender-gsheets',         ''),
  ('armouring-dashboard', 'armouring-tender-supply',          ''),
  ('armouring-dashboard', 'armouring-tender-laser',           ''),
  ('armouring-dashboard', 'armouring-tender-logistics',       ''),
  ('armouring-dashboard', 'armouring-tender-costing',         ''),
  ('armouring-dashboard', 'armouring-smartsheet-attachments', ''),
  ('armouring-dashboard', 'armouring-flow-sync',              '@every 1h'),
  ('armouring-dashboard', 'armouring-order-chain',            ''),
  ('armouring-dashboard', 'armouring-master-sheets',          ''),
  ('armouring-dashboard', 'armouring-dhulagori-sync',         ''),
  ('armouring-dashboard', 'armouring-polypark-sync',          ''),
  ('armouring-dashboard', 'armouring-drum-stock-sync',        ''),
  ('armouring-dashboard', 'armouring-khg-sync',               ''),
  ('armouring-dashboard', 'armouring-delivery-sheet-sync',    ''),
  ('data_service',        'selfcheck',                        '')
) as s(project, job, schedule)
join projects p on p.name = s.project;
