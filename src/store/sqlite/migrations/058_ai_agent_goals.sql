-- Standing goals of custom AI agents (TES-773, src/ai/goals/): a goal is a plain statement ("every product has a
-- description") with a deterministic check (`spec`: a GROQ-lite filter, the validation, broken references or
-- translations) that finds the documents missing it. A goal is checked on its schedule (`schedule`, the shape of an
-- automation's schedule trigger) and after matching events (`events`; `pending_since` marks one that came), at most
-- once per quarter of an hour, and only while it is on (`enabled`, off by default). This cut is dry run only: a check
-- writes a report (ai_agent_goal_reports) and never content; a person starts the fixes as a run whose changes are
-- proposals. `data` of a report: the documents (capped), the plan, the cost estimate and an error.
-- Twin: src/store/postgres/migrations/058_ai_agent_goals.sql.
CREATE TABLE ai_agent_goals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  fix TEXT NOT NULL DEFAULT '',
  dataset TEXT,
  schedule TEXT,
  events TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 0,
  next_check_at TEXT,
  last_checked_at TEXT,
  pending_since TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ai_agent_goals_agent ON ai_agent_goals (agent_id, created_at);
CREATE INDEX ai_agent_goals_project ON ai_agent_goals (project_id, enabled);
CREATE TABLE ai_agent_goal_reports (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES ai_agent_goals(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  examined INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  fix_run_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_agent_goal_reports_goal ON ai_agent_goal_reports (goal_id, created_at);
