-- Approvals without a project (TES-694, 0.122, workstream D, 2026-12-03): an agent call that a policy holds and that acts
-- outside every project (create_project, organization and instance tools) waits at the organization it belongs to, or
-- at the instance, instead of in a project's Tasks. One table for every level: `scope` says where a request waits
-- (project, organization, instance); project requests keep project_id, organization requests have organization_id and
-- no project, instance requests have neither (src/agent/credentials.ts, src/agent/approvals.ts).
-- Twin: src/store/postgres/migrations/035_approvals_outside_projects.sql.
--
-- SQLite cannot drop a NOT NULL constraint: agent_approvals is rebuilt (SQLite's procedure, with foreign keys off while
-- migrations run: src/store/sqlite/db.ts), every row and index kept; every existing row is a project request.
CREATE TABLE agent_approvals_rebuilt (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  credential_kind TEXT NOT NULL CHECK (credential_kind IN ('token','personal')),
  credential_id TEXT NOT NULL,
  credential_label TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','failed','cancelled','expired')),
  result TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('project','organization','instance')),
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT agent_approvals_scope_home CHECK ((scope = 'project' AND project_id IS NOT NULL) OR (scope = 'organization' AND project_id IS NULL AND organization_id IS NOT NULL)
    OR (scope = 'instance' AND project_id IS NULL AND organization_id IS NULL))
);
INSERT INTO agent_approvals_rebuilt (id, project_id, credential_kind, credential_id, credential_label, user_id, tool, args, summary, status, result, decided_by, decided_at, created_at, expires_at)
  SELECT id, project_id, credential_kind, credential_id, credential_label, user_id, tool, args, summary, status, result, decided_by, decided_at, created_at, expires_at FROM agent_approvals;
DROP TABLE agent_approvals;
ALTER TABLE agent_approvals_rebuilt RENAME TO agent_approvals;
CREATE INDEX agent_approvals_project ON agent_approvals(project_id, status, created_at DESC);
-- The queue of one organization or of the instance (Organization settings › Approvals, Server admin › Approvals).
CREATE INDEX agent_approvals_scope ON agent_approvals(scope, organization_id, status, created_at DESC) WHERE project_id IS NULL;
