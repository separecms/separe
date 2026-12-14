-- Agent work (TES-772). Replay: a run started again from another one (replay_of: the run it replays; origin: JSON, what
-- started it besides a person or a trigger: { kind: "replay", runId, mode, model?, instructions? } or, TES-773,
-- { kind: "goal", goalId, reportId, mode } for the fixes a standing goal started itself). Revert per step: the
-- documents each tool call (step) of a background run wrote, with their state before that step (before: the document
-- as JSON, null when the step created it) and the revision the step left (rev); reverted_at: when a person reverted it.
-- Twin: src/store/postgres/migrations/065_ai_run_replay_steps.sql.
ALTER TABLE ai_runs ADD COLUMN replay_of TEXT;
ALTER TABLE ai_runs ADD COLUMN origin TEXT;
CREATE INDEX ai_runs_replay_of ON ai_runs (replay_of);
CREATE TABLE ai_run_step_writes (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  project_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  document_id TEXT NOT NULL,
  doc_type TEXT,
  before TEXT,
  rev TEXT,
  tx TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reverted_at TEXT,
  PRIMARY KEY (run_id, seq, dataset, document_id)
);
