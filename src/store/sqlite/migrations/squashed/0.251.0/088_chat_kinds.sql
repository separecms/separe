-- Chat channels (TES-833): two allowed values. ai_runs.trigger gets 'chat' (an assistant turn asked from a team chat,
-- so the runs list filters by it), and notification_channels.kind gets 'chat' (the notifications module posts through a
-- chat connection's app, config { connectionId, space }).
-- Twin: src/store/postgres/migrations/088_chat_kinds.sql (Postgres replaces the two CHECK constraints).
--
-- SQLite cannot change a CHECK constraint: both tables are rebuilt (SQLite's procedure, with foreign keys off while
-- migrations run: src/store/sqlite/db.ts), every row, column and index kept.

CREATE TABLE ai_runs_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  agent_id TEXT,
  agent_version INTEGER,
  thread_id TEXT,
  parent_run_id TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('studio','mcp','api','automation','schedule','chat')),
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
  delegation_key TEXT,
  documents TEXT,
  replay_of TEXT,
  origin TEXT
);
INSERT INTO ai_runs_rebuilt (id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
  autonomy, dry_run, status, waiting, tainted, steps, tool_calls, tokens_in, tokens_out, tokens_cached, cost_usd, budget_usd, prefix_version, lease_holder, lease_until,
  attempts, due_at, result, error, created_at, started_at, finished_at, updated_at, state, starter_as, reserved_usd, writes, active_ms, root_run_id, depth, delegation_key,
  documents, replay_of, origin)
  SELECT id, project_id, dataset, agent_id, agent_version, thread_id, parent_run_id, trigger, automation_run_id, starter, user_id, identity, task, input,
  autonomy, dry_run, status, waiting, tainted, steps, tool_calls, tokens_in, tokens_out, tokens_cached, cost_usd, budget_usd, prefix_version, lease_holder, lease_until,
  attempts, due_at, result, error, created_at, started_at, finished_at, updated_at, state, starter_as, reserved_usd, writes, active_ms, root_run_id, depth, delegation_key,
  documents, replay_of, origin FROM ai_runs;
DROP TABLE ai_runs;
ALTER TABLE ai_runs_rebuilt RENAME TO ai_runs;
CREATE INDEX ai_runs_project ON ai_runs (project_id, created_at DESC);
CREATE INDEX ai_runs_thread ON ai_runs (thread_id);
CREATE INDEX ai_runs_status ON ai_runs (status, lease_until);
CREATE INDEX ai_runs_agent ON ai_runs (agent_id, created_at);
CREATE INDEX ai_runs_parent ON ai_runs (parent_run_id);
CREATE INDEX ai_runs_root ON ai_runs (root_run_id);
CREATE UNIQUE INDEX ai_runs_delegation ON ai_runs (parent_run_id, delegation_key);
CREATE INDEX ai_runs_replay_of ON ai_runs (replay_of);

CREATE TABLE notification_channels_rebuilt (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('webhook','email','sms','chat')),
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  paused_at TEXT,
  paused_reason TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_sent_at TEXT,
  last_failed_at TEXT,
  last_error TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO notification_channels_rebuilt (id, organization_id, project_id, name, kind, config, secrets, enabled, paused_at, paused_reason, consecutive_failures, last_sent_at,
  last_failed_at, last_error, created_by, created_at, updated_at)
  SELECT id, organization_id, project_id, name, kind, config, secrets, enabled, paused_at, paused_reason, consecutive_failures, last_sent_at,
  last_failed_at, last_error, created_by, created_at, updated_at FROM notification_channels;
DROP TABLE notification_channels;
ALTER TABLE notification_channels_rebuilt RENAME TO notification_channels;
CREATE INDEX notification_channels_project ON notification_channels (project_id);
CREATE INDEX notification_channels_organization ON notification_channels (organization_id);
