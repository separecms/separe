-- One assistant everywhere (TES-781): a conversation of the Studio assistant has a scope, a project (as before) or the
-- instance (outside every project: the project list, organization screens, Account, Server admin). An instance
-- conversation, its runs, the calls it holds for the person's click and its model calls in the AI log have no project:
-- project_id is NULL in ai_threads, ai_runs, ai_run_approvals, ai_calls and ai_call_bodies. Every existing row keeps
-- its project. The instance conversations use the instance's AI settings (Server admin › AI).
-- Twin: src/store/postgres/migrations/047_assistant_instance_scope.sql.
--
-- SQLite cannot drop a NOT NULL constraint: the five tables are rebuilt (SQLite's procedure, with foreign keys off while
-- migrations run: src/store/sqlite/db.ts), every row, column and index kept.

CREATE TABLE ai_threads_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT,
  dataset TEXT NOT NULL,
  title TEXT NOT NULL,
  document_id TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  model TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  summary TEXT,
  summary_seq INTEGER,
  summary_at TEXT,
  cleared_seq INTEGER,
  tainted INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_threads_rebuilt (id, project_id, user_id, agent_id, dataset, title, document_id, message_count, input_tokens, output_tokens, cached_tokens, cost_usd, model,
  created_at, updated_at, summary, summary_seq, summary_at, cleared_seq, tainted)
  SELECT id, project_id, user_id, agent_id, dataset, title, document_id, message_count, input_tokens, output_tokens, cached_tokens, cost_usd, model,
  created_at, updated_at, summary, summary_seq, summary_at, cleared_seq, tainted FROM ai_threads;
DROP TABLE ai_threads;
ALTER TABLE ai_threads_rebuilt RENAME TO ai_threads;
CREATE INDEX ai_threads_user ON ai_threads (project_id, user_id, updated_at);
CREATE INDEX ai_threads_updated ON ai_threads (updated_at);
-- The instance conversations of one person (the panel's list outside projects).
CREATE INDEX ai_threads_instance ON ai_threads (user_id, updated_at) WHERE project_id IS NULL;

CREATE TABLE ai_runs_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  agent_id TEXT,
  agent_version INTEGER,
  thread_id TEXT,
  parent_run_id TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('studio','mcp','api','automation','schedule')),
  automation_run_id TEXT,
  starter TEXT NOT NULL,
  user_id TEXT,
  identity TEXT NOT NULL DEFAULT 'delegated',
  task TEXT NOT NULL DEFAULT '',
  input TEXT,
  autonomy TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('queued','running','waiting','succeeded','failed','cancelled','timed_out')),
  waiting TEXT,
  tainted INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  budget_usd REAL,
  prefix_version TEXT,
  lease_holder TEXT,
  lease_until TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at TEXT,
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  state TEXT,
  starter_as TEXT,
  reserved_usd REAL NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  root_run_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  delegation_key TEXT
);
INSERT INTO ai_runs_rebuilt (id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
  autonomy, dry_run, status, waiting, tainted, steps, tool_calls, tokens_in, tokens_out, tokens_cached, cost_usd, budget_usd, prefix_version, lease_holder, lease_until,
  attempts, due_at, result, error, created_at, started_at, finished_at, updated_at, state, starter_as, reserved_usd, writes, active_ms, root_run_id, depth, delegation_key)
  SELECT id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
  autonomy, dry_run, status, waiting, tainted, steps, tool_calls, tokens_in, tokens_out, tokens_cached, cost_usd, budget_usd, prefix_version, lease_holder, lease_until,
  attempts, due_at, result, error, created_at, started_at, finished_at, updated_at, state, starter_as, reserved_usd, writes, active_ms, root_run_id, depth, delegation_key FROM ai_runs;
DROP TABLE ai_runs;
ALTER TABLE ai_runs_rebuilt RENAME TO ai_runs;
CREATE INDEX ai_runs_project ON ai_runs (project_id, created_at DESC);
CREATE INDEX ai_runs_thread ON ai_runs (thread_id);
CREATE INDEX ai_runs_status ON ai_runs (status, lease_until);
CREATE INDEX ai_runs_agent ON ai_runs (agent_id, created_at);
CREATE INDEX ai_runs_parent ON ai_runs (parent_run_id);
CREATE INDEX ai_runs_root ON ai_runs (root_run_id);
CREATE UNIQUE INDEX ai_runs_delegation ON ai_runs (parent_run_id, delegation_key);

CREATE TABLE ai_run_approvals_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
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
INSERT INTO ai_run_approvals_rebuilt (id, project_id, run_id, agent_id, dataset, tool, args, args_hash, call_key, summary, reason, status, comment, decided_by, decided_at,
  used_at, created_at, expires_at)
  SELECT id, project_id, run_id, agent_id, dataset, tool, args, args_hash, call_key, summary, reason, status, comment, decided_by, decided_at,
  used_at, created_at, expires_at FROM ai_run_approvals;
DROP TABLE ai_run_approvals;
ALTER TABLE ai_run_approvals_rebuilt RENAME TO ai_run_approvals;
CREATE INDEX ai_run_approvals_project ON ai_run_approvals (project_id, status, created_at);

CREATE TABLE ai_calls_rebuilt (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT,
  dataset TEXT,
  principal_kind TEXT NOT NULL,
  principal_id TEXT,
  principal_label TEXT,
  user_id TEXT,
  feature TEXT NOT NULL,
  plugin TEXT,
  conversation_id TEXT,
  message_id TEXT,
  automation_run_id TEXT,
  provider TEXT,
  connection_id TEXT,
  model_requested TEXT,
  model_answered TEXT,
  fallback INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  latency_ms INTEGER,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  request_id TEXT,
  details TEXT,
  agent_id TEXT,
  run_id TEXT,
  step_seq INTEGER
);
INSERT INTO ai_calls_rebuilt (id, ts, project_id, organization_id, dataset, principal_kind, principal_id, principal_label, user_id, feature, plugin, conversation_id,
  message_id, automation_run_id, provider, connection_id, model_requested, model_answered, fallback, tokens_in, tokens_out, tokens_cached, cost_usd, latency_ms, status,
  error_code, error_message, request_id, details, agent_id, run_id, step_seq)
  SELECT id, ts, project_id, organization_id, dataset, principal_kind, principal_id, principal_label, user_id, feature, plugin, conversation_id,
  message_id, automation_run_id, provider, connection_id, model_requested, model_answered, fallback, tokens_in, tokens_out, tokens_cached, cost_usd, latency_ms, status,
  error_code, error_message, request_id, details, agent_id, run_id, step_seq FROM ai_calls;
DROP TABLE ai_calls;
ALTER TABLE ai_calls_rebuilt RENAME TO ai_calls;
CREATE INDEX ai_calls_project_ts ON ai_calls(project_id, ts DESC);
CREATE INDEX ai_calls_ts ON ai_calls(ts);
CREATE INDEX ai_calls_conversation ON ai_calls(conversation_id);
CREATE INDEX ai_calls_run ON ai_calls(run_id);

CREATE TABLE ai_call_bodies_rebuilt (
  call_id TEXT PRIMARY KEY REFERENCES ai_calls(id) ON DELETE CASCADE,
  project_id TEXT,
  ts TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_call_bodies_rebuilt (call_id, project_id, ts, body, bytes, truncated) SELECT call_id, project_id, ts, body, bytes, truncated FROM ai_call_bodies;
DROP TABLE ai_call_bodies;
ALTER TABLE ai_call_bodies_rebuilt RENAME TO ai_call_bodies;
CREATE INDEX ai_call_bodies_ts ON ai_call_bodies(ts);
