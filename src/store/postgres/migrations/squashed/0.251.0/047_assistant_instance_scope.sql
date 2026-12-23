-- One assistant everywhere (TES-781): a conversation of the Studio assistant has a scope, a project (as before) or the
-- instance (outside every project: the project list, organization screens, Account, Server admin). An instance
-- conversation, its runs, the calls it holds for the person's click and its model calls in the AI log have no project:
-- project_id is NULL in ai_threads, ai_runs, ai_run_approvals, ai_calls and ai_call_bodies. Every existing row keeps
-- its project. The instance conversations use the instance's AI settings (Server admin › AI).
-- Twin: src/store/sqlite/migrations/047_assistant_instance_scope.sql (SQLite rebuilds the tables).
ALTER TABLE ai_threads ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE ai_runs ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE ai_run_approvals ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE ai_calls ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE ai_call_bodies ALTER COLUMN project_id DROP NOT NULL;
-- The instance conversations of one person (the panel's list outside projects).
CREATE INDEX ai_threads_instance ON ai_threads (user_id, updated_at) WHERE project_id IS NULL;
