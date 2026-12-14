-- Automations, failure visibility (TES-774): what a run's step shows besides its status, as JSON in
-- automation_steps.detail: the earlier attempts of a retried step (each with its error and timing), the retry that is
-- scheduled (when, and of how many attempts), and the fallback that handled a failure (onError continue or goto).
-- NULL: a step without these (most steps, and steps saved before this column).
-- automation_waits.misses: why a waitFor step is still waiting: how many events of its type arrived whose filter was
-- false, and the last one with the filter's checks ({ count, last: { at, summary, explain } }). NULL: none yet.
-- Twin: src/store/postgres/migrations/068_automation_step_detail.sql.
ALTER TABLE automation_steps ADD COLUMN detail TEXT;
ALTER TABLE automation_waits ADD COLUMN misses TEXT;
