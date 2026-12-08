-- AI agents and background runs (feat/ai-agents, TES-551 M2, 2026-11-23): custom agents with their own credential,
-- background runs that resume after a restart, approvals of held tool calls and the writes a run made (for revert).
-- src/ai/agents.ts, src/ai/runtime/; docs/guides/ai-agents.md. Twin: src/store/sqlite/migrations/003_ai_agents.sql.

-- The agent a project token belongs to: a custom agent's own credential (its role, datasets and type scope). Such a
-- token has no usable secret; it is created, changed and deleted with its agent, never on its own.
ALTER TABLE api_tokens ADD COLUMN agent_id TEXT REFERENCES ai_agents(id) ON DELETE CASCADE;
CREATE INDEX api_tokens_agent ON api_tokens(agent_id);

-- role: the custom agent's role (viewer, contributor or editor; its credential's role). owner_id: the person who last
-- set the role (the agent never acts beyond what that person may do; a demoted or removed owner pauses it).
-- paused: JSON { code, message, at } when the server turned the agent off (its owner lost access).
ALTER TABLE ai_agents ADD COLUMN role TEXT;
ALTER TABLE ai_agents ADD COLUMN owner_id TEXT;
ALTER TABLE ai_agents ADD COLUMN paused TEXT;

-- Background runs. state: JSON of the loop (the transcript after the task, the tool calls not answered yet, counts),
-- saved after every step, so another process resumes the run where it stopped. starter_as: JSON of who started it
-- ({ kind: user | token | personal, id }), checked again before every step. reserved_usd: the budget the run holds
-- against its agent's period budget while it is not finished. writes: content writes so far. active_ms: working time
-- (waits for a person do not count).
ALTER TABLE ai_runs ADD COLUMN state TEXT;
ALTER TABLE ai_runs ADD COLUMN starter_as TEXT;
ALTER TABLE ai_runs ADD COLUMN reserved_usd DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN writes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0;
CREATE INDEX ai_runs_agent ON ai_runs (agent_id, created_at);

-- A tool call of a background run that waits for a person (the fixed floor or the agent's requireApproval), shown in
-- Tasks as kind ai_call. Bound to the exact call: args_hash is the SHA-256 of the canonical arguments and call_key the
-- call's place in the run; an approval is used once (status used) by the run itself when it resumes.
CREATE TABLE ai_run_approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  agent_id TEXT,
  dataset TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  call_key TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','used','expired','cancelled')),
  comment TEXT,
  decided_by TEXT,
  decided_at TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (run_id, call_key)
);
CREATE INDEX ai_run_approvals_project ON ai_run_approvals (project_id, status, created_at);

-- The documents a run wrote, each with its state before the run's first write to it (before: the document as JSON,
-- null when it did not exist) and the revision of the run's last write. Revert restores `before` when the document is
-- still at last_rev (else a person changed it since, and it is a conflict).
CREATE TABLE ai_run_writes (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  document_id TEXT NOT NULL,
  doc_type TEXT,
  before TEXT,
  last_rev TEXT,
  first_tx TEXT NOT NULL,
  last_tx TEXT NOT NULL,
  writes INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, dataset, document_id)
);
