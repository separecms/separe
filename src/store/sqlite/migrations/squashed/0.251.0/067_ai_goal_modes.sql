-- Autonomous work (TES-773): what a standing goal does after a check that found documents missing it: dry_run (a report
-- only), propose (the agent starts its fixes as proposals) or act (the agent starts its fixes at its own autonomy and
-- trust levels). act_by: the principal key of whoever set propose or act; the fix runs start as them.
-- Twin: src/store/postgres/migrations/067_ai_goal_modes.sql.
ALTER TABLE ai_agent_goals ADD COLUMN mode TEXT NOT NULL DEFAULT 'dry_run';
ALTER TABLE ai_agent_goals ADD COLUMN act_by TEXT;
