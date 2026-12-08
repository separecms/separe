-- Organization roles (feat/org-roles, 2026-11-22): custom roles an organization defines once for all its projects
-- (src/auth/permissions.ts CustomRole with source "organization"; docs/guides/access-control.md#organization-custom-roles).
-- Twin: src/store/postgres/migrations/001_org_roles.sql.
--
-- A role has a name, a description, a permission list (never "admin") and a type scope (TypeScope JSON). It has no
-- dataset scope: datasets differ from project to project.
CREATE TABLE organization_roles (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL,
  types TEXT NOT NULL DEFAULT '{"read":null,"write":null}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, name)
);

-- A membership or a project invitation holds at most one custom role: role_id (the project's own) or org_role_id (an
-- organization role). With either, `role` is the fallback ("viewer"). An organization role applies only while the
-- project belongs to that organization (the store joins on it), so a transferred project never keeps it.
ALTER TABLE memberships ADD COLUMN org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL;
CREATE INDEX memberships_org_role ON memberships(org_role_id);
ALTER TABLE invitations ADD COLUMN org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL;
-- An organization invitation may also give roles in some of its projects: JSON [{ "projectId", "role", "roleId", "orgRoleId" }].
ALTER TABLE invitations ADD COLUMN project_grants TEXT;
