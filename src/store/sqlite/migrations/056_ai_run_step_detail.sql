-- The run timeline (TES-772): what a step of an AI run shows besides its name and status, as JSON: the one-line result
-- summary ("3 rows", "Edit post (2 fields)"), its target (the document it read, the words it searched), whether it only
-- read, and the run a delegation started. NULL: a step without these (model calls, steps saved before this column).
-- An index on the proposals of a run, for the run's report (what waits for review).
-- Twin: src/store/postgres/migrations/056_ai_run_step_detail.sql.
ALTER TABLE ai_run_steps ADD COLUMN detail TEXT;
CREATE INDEX ai_proposals_run ON ai_proposals (run_id);
