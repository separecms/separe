-- Approvals without a project (TES-694, 0.122, workstream D, 2026-12-03): an agent call that a policy holds and that acts
-- outside every project (create_project, organization and instance tools) waits at the organization it belongs to, or
-- at the instance, instead of in a project's Tasks. One table for every level: `scope` says where a request waits
-- (project, organization, instance); project requests keep project_id, organization requests have organization_id and
-- no project, instance requests have neither (src/agent/credentials.ts, src/agent/approvals.ts).
-- Twin: src/store/sqlite/migrations/035_approvals_outside_projects.sql.
ALTER TABLE agent_approvals ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE agent_approvals ADD COLUMN scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('project','organization','instance'));
ALTER TABLE agent_approvals ADD COLUMN organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE agent_approvals ADD CONSTRAINT agent_approvals_scope_home CHECK ((scope = 'project' AND project_id IS NOT NULL) OR (scope = 'organization' AND project_id IS NULL AND organization_id IS NOT NULL)
    OR (scope = 'instance' AND project_id IS NULL AND organization_id IS NULL));
-- The queue of one organization or of the instance (Organization settings › Approvals, Server admin › Approvals).
CREATE INDEX agent_approvals_scope ON agent_approvals(scope, organization_id, status, created_at DESC) WHERE project_id IS NULL;
