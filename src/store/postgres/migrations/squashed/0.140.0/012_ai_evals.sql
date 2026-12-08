-- AI evals (TES-551 M5, 2026-11-25): small test cases of a custom agent that run as dry runs on the real model, with
-- deterministic checks first and an opt-in LLM judge. src/ai/evals/; docs/guides/ai-evals.md.
-- Twin: src/store/sqlite/migrations/012_ai_evals.sql.
--
-- ai_eval_cases: input JSON { task, input?, dataset? }; checks JSON [{ kind, … }] (src/ai/evals/model.ts).
-- source_run_id: the run it was made from ("Turn into an eval case").
CREATE TABLE ai_eval_cases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  input TEXT NOT NULL,
  checks TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  source_run_id TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ai_eval_cases_project ON ai_eval_cases (project_id, agent_id);

-- ai_eval_runs: one run of a set of cases. variants JSON ["current"] or ["current", "draft"] (the instruction editor
-- compares the saved instruction with an edited draft; draft JSON { instructionId, level, slug, chars, hash }, never
-- the text). results JSON [{ caseId, variant, runId, status, pass, checks: [{ kind, pass, detail }], costUsd }].
-- status: running (a process works on it; lease_until), succeeded, failed, cancelled. A run whose lease ran out while
-- running (a crashed process) is marked failed.
CREATE TABLE ai_eval_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled')),
  variants TEXT NOT NULL,
  draft TEXT,
  judge INTEGER NOT NULL DEFAULT 0,
  case_ids TEXT NOT NULL,
  results TEXT,
  summary TEXT,
  prefix_version TEXT,
  model TEXT,
  estimate_usd DOUBLE PRECISION,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  started_by TEXT NOT NULL,
  lease_until TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX ai_eval_runs_project ON ai_eval_runs (project_id, created_at);
