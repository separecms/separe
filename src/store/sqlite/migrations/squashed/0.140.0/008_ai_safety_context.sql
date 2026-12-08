-- AI safety and context (TES-551 M3, 2026-11-25): result artifacts, cleared tool results of long conversations and
-- external credentials linked to a custom agent. src/ai/runtime/, src/ai/assistant/, src/ai/agent-link.ts;
-- docs/guides/ai-agents.md. Twin: src/store/postgres/migrations/008_ai_safety_context.sql.

-- A tool result longer than its tool's limit, stored whole for the run that made it (the model got its head and reads
-- the rest with read_result { ref, offset }). Deleted with its run (retention, GDPR erasure).
CREATE TABLE ai_run_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  tool TEXT NOT NULL,
  content TEXT NOT NULL,
  chars INTEGER NOT NULL,
  -- What made the result untrusted (a private type, an untrusted tool), or null: read_result taints its reader too.
  taint TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_run_artifacts_run ON ai_run_artifacts (run_id);

-- Compaction of an assistant thread: tool results of the turns through message cleared_seq are replayed as a short
-- placeholder ("call the tool again if needed"), so the history stays the same between compactions (prompt cache).
ALTER TABLE ai_threads ADD COLUMN cleared_seq INTEGER;
-- The thread read untrusted input in some turn: its later turns start tainted (kept when old runs are pruned).
ALTER TABLE ai_threads ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;

-- An external credential (a project API token, or the token behind a one-project OAuth grant) linked to a custom
-- agent: it acts as that agent (its writes carry the agent), its access is the token's and the agent's together
-- (the intersection), the agent's kill switches and tool selection apply. Not the agent's own credential (agent_id).
-- No foreign key: when the agent is deleted the link stays, and the token fails closed (ai_agent_not_found) instead of
-- getting its own wider access back.
ALTER TABLE api_tokens ADD COLUMN acts_as_agent_id TEXT;
CREATE INDEX api_tokens_acts_as_agent ON api_tokens(acts_as_agent_id);
