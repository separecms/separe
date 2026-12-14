-- Approval rules (TES-771, src/inbox/rules.ts): the approvals a task has collected while a rule asks for more than one
-- person. One row per task and person; the task is decided when the last approval the rule asks for comes in, and the
-- rows go when the task is decided or rejected. `task_id` is the Tasks id (aiprop:..., review:<dataset>:<id>, ...).
-- Twin: src/store/postgres/migrations/063_task_approvals.sql.
CREATE TABLE task_approvals (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id, user_id)
);
