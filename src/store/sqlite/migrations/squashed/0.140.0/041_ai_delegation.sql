-- Multi-agent runs (TES-551 M6, 0.132, workstream E, 2026-12-04): an agent run hands a bounded task to another custom
-- agent with delegate_to_agent (src/ai/runtime/delegate.ts). The child is a run of its own, linked to the run that
-- started it (parent_run_id, in the baseline). root_run_id: the run at the top of the tree (NULL for a run that was not
-- delegated). depth: 0 for a top-level run, 1 for its children, 2 for theirs. delegation_key: the parent's tool call
-- that started the child, unique per parent, so a parent that resumes after a restart finds its child instead of
-- starting a second one. Twin: src/store/postgres/migrations/041_ai_delegation.sql.
ALTER TABLE ai_runs ADD COLUMN root_run_id TEXT;
ALTER TABLE ai_runs ADD COLUMN depth INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN delegation_key TEXT;
CREATE INDEX ai_runs_parent ON ai_runs (parent_run_id);
CREATE INDEX ai_runs_root ON ai_runs (root_run_id);
CREATE UNIQUE INDEX ai_runs_delegation ON ai_runs (parent_run_id, delegation_key);
