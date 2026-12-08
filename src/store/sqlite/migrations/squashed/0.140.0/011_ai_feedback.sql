-- Feedback on AI answers (TES-551 M5, 2026-11-25): thumbs up or down with an optional note on an assistant answer
-- (target message:<id>) or an agent run (target run:<id>). One row per person (or credential) and target; a new rating
-- replaces the old one. src/ai/evals/feedback.ts; docs/guides/ai-evals.md#feedback.
-- Twin: src/store/postgres/migrations/011_ai_feedback.sql.
CREATE TABLE ai_feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  target TEXT NOT NULL,
  run_id TEXT,
  message_id TEXT,
  thread_id TEXT,
  agent_id TEXT,
  principal TEXT NOT NULL,
  user_id TEXT,
  rating TEXT NOT NULL CHECK (rating IN ('up','down')),
  comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, target, principal)
);
CREATE INDEX ai_feedback_project ON ai_feedback (project_id, created_at);
CREATE INDEX ai_feedback_user ON ai_feedback (user_id);
