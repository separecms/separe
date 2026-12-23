-- TES-890: the approvals a held agent call outside projects has collected while a rule of the organization or the server
-- asks for more than one person (src/inbox/rules.ts). A project's tasks keep theirs in task_approvals. One row per
-- request and person; the rows go with the request.
-- Twin: src/store/postgres/migrations/110_agent_call_approvals.sql.
CREATE TABLE agent_call_approvals (
  approval_id TEXT NOT NULL REFERENCES agent_approvals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (approval_id, user_id)
);

-- An approval of a proposed instruction is for the text its giver saw. The server clears it when the text changes; the
-- ones given before an edit that was made earlier go here, so the proposal asks for them again.
DELETE FROM task_approvals WHERE EXISTS (
  SELECT 1 FROM ai_instructions i WHERE task_approvals.task_id = 'aiinstr:' || i.id AND i.updated_at > task_approvals.created_at
);
