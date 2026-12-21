-- 2026-12-21: ofelia gets a slot for every armouring job while the old triggers (Windows tasks, TED, app routes) keep
-- doing the real work. Every armouring script is turned on in dry mode, so each slot does a dry run (reads everything,
-- writes nothing). A job goes live when its dry runs look right: untick Dry run and switch off its old trigger together.
update scripts set enabled = true, dry = true where job like 'armouring-%';
