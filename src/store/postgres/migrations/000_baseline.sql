-- The schema of the admin database on Postgres: the final state of the migrations up to 149, squashed for 0.251.0. Its
-- twin is src/store/sqlite/migrations/000_baseline.sql: the same tables, columns and indexes, in the same order. A
-- database of an earlier release is brought here by the files in squashed/0.251.0/ (src/store/migrations.ts).
--
-- Frozen: never edit this file. A schema change is the next free NNN_<topic>.sql, with the same name in both directories
-- (AGENTS.md hard rule 6, CONTRIBUTING § Database migrations).
--
-- SQLite → Postgres: INTEGER → BIGINT (no 32-bit overflow on millisecond timestamps), COLLATE NOCASE → a unique index
-- on lower() or the collation below, GLOB → a regular expression, tables read in insertion order get a BIGSERIAL
-- rowid. JSON and timestamps (ISO 8601, UTC) are TEXT, as on SQLite: the stores read them as strings. SQL in the
-- stores stays in the SQLite dialect and is translated (src/store/postgres/dialect.ts).

-- --------------------------------------------------------------------------------------------------------------------
-- SQLite semantics the stores rely on
-- --------------------------------------------------------------------------------------------------------------------

-- COLLATE NOCASE where lookups compare case-insensitively (role names): a nondeterministic ICU collation, or a plain
-- deterministic one when the server has no ICU (then lookups are case-sensitive).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_collation WHERE collprovider = 'i') THEN
    CREATE COLLATION tessera_nocase (provider = icu, locale = 'und-u-ks-level2', deterministic = false);
  ELSE
    CREATE COLLATION tessera_nocase FROM "C";
  END IF;
END $$;

-- SUM(a = b): SQLite sums booleans as 0/1 (NULL for no rows).
CREATE FUNCTION tessera_sum_bool(state BIGINT, v BOOLEAN) RETURNS BIGINT LANGUAGE sql IMMUTABLE
  AS $$ SELECT CASE WHEN v IS NULL THEN state ELSE COALESCE(state, 0) + CASE WHEN v THEN 1 ELSE 0 END END $$;

CREATE AGGREGATE sum(BOOLEAN) (SFUNC = tessera_sum_bool, STYPE = BIGINT);

-- Read cache: every statement that changes a cached table sends NOTIFY separe_changes with the schema name, so a
-- Separe process drops its cached projects, tokens, sessions and settings when another process (the CLI, a second
-- server during a deploy) changes them. Statement-level, so a bulk update notifies once. A trigger that names columns
-- skips the ones every request or commit writes (datasets.content_version, instance_tokens.last_used_at). The tables
-- with the trigger are TRACKED_TABLES in src/store/read-cache.ts (test/read-cache.test.ts compares them).
CREATE FUNCTION separe_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_changes', TG_TABLE_SCHEMA);
  RETURN NULL;
END
$$;

-- --------------------------------------------------------------------------------------------------------------------
-- System
-- --------------------------------------------------------------------------------------------------------------------

-- Instance settings and flags, one row per key.
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per background job that must run in a single process when several share the database.
CREATE TABLE scheduler_leases (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);

-- --------------------------------------------------------------------------------------------------------------------
-- Users and sign-in
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  is_instance_admin BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  -- TES-537: when the person last proved they read this address: they used a sign-in link, or confirmed a new address
  email_verified_at TEXT,
  -- Names like WordPress's user edit: an account may store its name in parts. name_parts is JSON
  -- (src/identity/names.ts NameParts): { firstName?, middleName?, lastName?, nickname?, display }, where display is how
  -- the name is shown (firstLast, lastFirst, firstMiddleLast, lastFirstMiddle, first, last, nickname). users.name stays the
  -- display name everything reads; the server derives it from the parts when they are saved. NULL: the account has a
  -- single name only, and nothing is derived or split.
  name_parts TEXT,
  -- Required two-factor authentication (TES-846, src/auth/two-factor-policy.ts): when a person's role at a level last
  -- changed, so that a policy that covers some roles gives someone who takes such a role later the whole grace period
  -- (counted from the change, not from when they joined). NULL: the role has not changed since the row was made (the
  -- grace period counts from created_at). users.admin_since: when the person last became an instance admin.
  admin_since TEXT
);
CREATE UNIQUE INDEX users_email ON users(lower(email));

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  remember INTEGER NOT NULL DEFAULT 1,
  -- A remembered confirmation (TES-693): "Don't ask again for 1 hour" in the step-up dialog ("Confirm it's
  -- you", src/auth/step-up.ts). step_up_until is the end of the window in which this session's sensitive changes need no
  -- new password or code (NULL: none). It belongs to the session row, so it ends with the session (sign-out, expiry,
  -- revocation), and the server clears it on a password change, a two-factor change, "Sign out everywhere", "Ask me
  -- again" and when the instance admin turns the choice off. The column is cached with the session
  -- (src/store/read-cache.ts TRACKED_COLUMNS), so the change trigger of sessions fires on it too (029_session_activity_stamps.sql).
  step_up_until TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE user_tickets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('invite','reset')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT
);

-- TES-537: links sent by email (src/auth/magic-link.ts): sign-in links (kind sign_in) and step-up confirmation links
-- (kind step_up, src/auth/step-up.ts). One row per sign-in request, also for addresses without an account and for
-- requests over the sending cap (user_id and token_hash NULL), so the limits count every request and the answer never
-- says whether an account exists. Only hashes are kept: of the token, of the browser nonce (the cookie that binds the
-- link to the browser that asked), of the mailbox (address_hash, for the limits), of the exact address (email_hash),
-- of the IP or IPv6 /64 (ip_hash) and, for a step-up link, of the session it confirms. Rows older than a day are
-- deleted by the session cleanup job.
CREATE TABLE magic_links (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'sign_in' CHECK (kind IN ('sign_in','step_up')),
  address_hash TEXT NOT NULL,
  email_hash TEXT,
  ip_hash TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT,
  token_hash TEXT UNIQUE,
  nonce_hash TEXT NOT NULL,
  remember INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  -- step_up: when the link confirmed its session (the confirmation lasts five minutes from then)
  confirmed_at TEXT
);
CREATE INDEX magic_links_address ON magic_links(address_hash, created_at);
CREATE INDEX magic_links_ip ON magic_links(ip_hash, created_at);
CREATE INDEX magic_links_user ON magic_links(user_id);
CREATE INDEX magic_links_session ON magic_links(session_hash);
CREATE INDEX magic_links_created ON magic_links(created_at);

-- TOTP (RFC 6238). secret is AES-256-GCM encrypted when SEPARE_SECRET_KEY is set ("enc:v1:…"), else "plain:<base32>".
-- enabled_at NULL = enrolment started but not confirmed. last_step blocks code replay.
CREATE TABLE user_totp (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,
  enabled_at TEXT,
  last_step BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE recovery_codes (
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

-- Email change confirmations (link sent to the new address).
CREATE TABLE email_changes (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}',
  visibility TEXT NOT NULL DEFAULT '{}',
  avatar TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE see_as_sessions (
  id TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL,
  admin_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  scope_id TEXT,
  read_only INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT,
  requests INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX see_as_sessions_active ON see_as_sessions(session_hash) WHERE ended_at IS NULL;

-- --------------------------------------------------------------------------------------------------------------------
-- Organizations
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  quotas TEXT NOT NULL DEFAULT '{}',
  settings TEXT NOT NULL DEFAULT '{}',
  suspended_at TEXT,
  suspended_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- The organization every instance starts with. The server names it after SEPARE_PUBLIC_URL's host on its first start
-- (the flag in meta); a move from SQLite to Postgres treats a database with only these rows as empty, src/store/migrate.ts.
INSERT INTO organizations (id, name, slug, quotas, settings, created_at, updated_at)
  VALUES ('org_default', 'Default', 'default', '{}', '{}', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
INSERT INTO meta (key, value) VALUES ('organizations.default_name', 'pending');

CREATE TABLE organization_members (
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('administrator','developer','member')),
  created_at TEXT NOT NULL,
  role_since TEXT,
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX organization_members_user ON organization_members(user_id);

-- Organization tokens (tsg_…): administrator = admin of every project of the organization and its management;
-- developer = creates projects and has the developer role in every project of the organization.
CREATE TABLE organization_tokens (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('administrator','developer')),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  agent_policy TEXT,
  rate_limit INTEGER
);
CREATE INDEX organization_tokens_org ON organization_tokens(organization_id);

-- API requests per organization and calendar month (UTC, "YYYY-MM"), for the apiRequestsPerMonth quota and usage.
CREATE TABLE organization_usage (
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  month TEXT,
  api_requests BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, month)
);

-- Bytes reserved by uploads in flight (media uploads and form attachments), so parallel uploads cannot pass
-- the organization's storageBytes quota together. A row lives from the quota check until the asset is committed or
-- the upload fails; expires_at lets a crashed process's reservations lapse.
CREATE TABLE organization_storage_reservations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bytes BIGINT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX organization_storage_reservations_org ON organization_storage_reservations(organization_id, expires_at);

CREATE TABLE organization_email (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- JSON: kind, fromName, fromAddress, replyTo and the per-kind fields (no secrets).
  settings TEXT NOT NULL,
  -- JSON { "<kind>.<field>": { value (sealed), hint, updatedAt } }.
  secrets TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- --------------------------------------------------------------------------------------------------------------------
-- Projects, datasets and project access
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  schema_version BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  archived_by TEXT,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  -- The trash of projects (TES-925, src/projects/trash.ts): a deleted project keeps its row and everything under it for a
  -- number of days, and answers like an unknown one until it is restored or deleted for good.
  --   deleted_at        when it went to the trash (NULL: a live project);
  --   deleted_by        the id of the person who deleted it;
  --   purge_started_at  its final deletion began: it cannot be restored any more, and an interrupted deletion goes on.
  deleted_at TEXT,
  deleted_by TEXT,
  purge_started_at TEXT
);
CREATE INDEX projects_organization ON projects(organization_id);
CREATE INDEX projects_deleted ON projects(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE datasets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK ((name ~ '^[a-z0-9]') AND (length(name) <= 64)),
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  content_version BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  -- TES-536: JSON { at, by: { kind, id, label }, reason, note?, operation?: { id, expiresAt } } while the dataset is read-only
  frozen TEXT,
  UNIQUE (project_id, name)
);

-- project_profiles: the project part. `is_public` = the project's website may read the profile (off by default);
-- `slug` is its URL key there, unique per project; `fields` the values of the project's custom profile fields
-- (the schema's object type with profile: true), validated like a document.
CREATE TABLE project_profiles (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  is_public INTEGER NOT NULL DEFAULT 0,
  slug TEXT,
  fields TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (project_id, user_id)
);
CREATE UNIQUE INDEX project_profiles_slug ON project_profiles (project_id, slug) WHERE slug IS NOT NULL;
CREATE INDEX project_profiles_user ON project_profiles (user_id);

-- Custom project roles. Built-in roles (owner/admin/editor/viewer) stay in memberships.role.
-- permissions: JSON Permission[] (never "admin"); datasets: JSON string[] or NULL (= unrestricted).
-- types (here and on api_tokens, personal_tokens, instance_tokens): the C15 type scope, JSON { "read": string[] | null, "write": string[] | null }
-- (src/auth/permissions.ts TypeScope; "*" in read = every other type without its private content).
CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT COLLATE tessera_nocase NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL,
  datasets TEXT,
  types TEXT NOT NULL DEFAULT '{"read":null,"write":null}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX roles_project_name ON roles(project_id, name);

-- Organization roles (feat/org-roles): custom roles an organization defines once for all its projects
-- (src/auth/permissions.ts CustomRole with source "organization"; docs/guides/access-control.md#organization-custom-roles).
--
-- A role has a name, a description, a permission list (never "admin") and a type scope (TypeScope JSON). It has no
-- dataset scope: datasets differ from project to project.
CREATE TABLE organization_roles (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT COLLATE tessera_nocase NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL,
  types TEXT NOT NULL DEFAULT '{"read":null,"write":null}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX organization_roles_name ON organization_roles(organization_id, name);

CREATE TABLE memberships (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','developer','editor','contributor','viewer')),
  created_at TEXT NOT NULL,
  role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
  -- A membership or a project invitation holds at most one custom role: role_id (the project's own) or org_role_id (an
  -- organization role). With either, `role` is the fallback ("viewer"). An organization role applies only while the
  -- project belongs to that organization (the store joins on it), so a transferred project never keeps it.
  org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL,
  role_since TEXT,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);
CREATE INDEX memberships_org_role ON memberships(org_role_id);

-- Invitations. project_id NULL = instance-level invite (creates a user, optionally an instance admin).
-- Only the SHA-256 of the ticket is stored.
CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner','admin','developer','editor','contributor','viewer')),
  role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
  instance_admin BIGINT NOT NULL DEFAULT 0,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_sent_at TEXT,
  send_count BIGINT NOT NULL DEFAULT 0,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  organization_role TEXT,
  org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL,
  -- An organization invitation may also give roles in some of its projects: JSON [{ "projectId", "role", "roleId", "orgRoleId" }].
  project_grants TEXT
);
CREATE INDEX invitations_project ON invitations(project_id, status);
CREATE INDEX invitations_email ON invitations(email, status);
CREATE INDEX invitations_organization ON invitations(organization_id, status);

CREATE TABLE cors_origins (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  allow_credentials BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, origin)
);

-- TES-551 (M1): the agents of a project (src/ai/agents.ts). M1 has the built-in `assistant` (the Studio assistant:
-- its name, switch and persona instructions) and `actions` (the AI actions and saved actions); custom agents come with
-- the agents module (M2). JSON columns: tools { toolsets, allow?, deny? }, scope { datasets?, types? }, models
-- (null = the project's chain), require_approval [group | tool], budget { limitUsd, period } | null, limits.
CREATE TABLE ai_agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('assistant','actions','custom')),
  enabled INTEGER NOT NULL DEFAULT 1,
  identity TEXT NOT NULL DEFAULT 'delegated' CHECK (identity IN ('delegated','own')),
  credential_id TEXT,
  tools TEXT,
  scope TEXT,
  models TEXT,
  autonomy TEXT NOT NULL DEFAULT 'approve' CHECK (autonomy IN ('suggest','approve','auto')),
  require_approval TEXT,
  budget TEXT,
  limits TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- role: the custom agent's role (viewer, contributor or editor; its credential's role). owner_id: the person who last
  -- set the role (the agent never acts beyond what that person may do; a demoted or removed owner pauses it).
  -- paused: JSON { code, message, at } when the server turned the agent off (its owner lost access).
  role TEXT,
  owner_id TEXT,
  paused TEXT,
  template TEXT,
  -- Autonomous work (TES-773): an agent's trust per action (trust: JSON { "<tool or policy group>": "propose" | "notify"
  -- | "silent" }; the fixed floor and the ask-first list still hold) and its quiet hours (quiet_hours: JSON { from, to,
  -- timezone }, the hours in which runs that start without a person wait). NULL: none.
  trust TEXT,
  quiet_hours TEXT,
  UNIQUE (project_id, slug)
);

-- --------------------------------------------------------------------------------------------------------------------
-- Tokens and OAuth
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  permissions TEXT NOT NULL,
  datasets TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  rate_limit BIGINT,
  types TEXT NOT NULL DEFAULT '{"read":["*"],"write":null}',
  agent_policy TEXT,
  origin TEXT,
  role TEXT,
  -- AI agents and background runs (feat/ai-agents, TES-551 M2): custom agents with their own credential,
  -- background runs that resume after a restart, approvals of held tool calls and the writes a run made (for revert).
  -- src/ai/agents.ts, src/ai/runtime/; docs/guides/ai-agents.md.
  
  -- The agent a project token belongs to: a custom agent's own credential (its role, datasets and type scope). Such a
  -- token has no usable secret; it is created, changed and deleted with its agent, never on its own.
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE CASCADE,
  -- An external credential (a project API token, or the token behind a one-project OAuth grant) linked to a custom
  -- agent: it acts as that agent (its writes carry the agent), its access is the token's and the agent's together
  -- (the intersection), the agent's kill switches and tool selection apply. Not the agent's own credential (agent_id).
  -- No foreign key: when the agent is deleted the link stays, and the token fails closed (ai_agent_not_found) instead of
  -- getting its own wider access back.
  acts_as_agent_id TEXT
);
CREATE INDEX api_tokens_project ON api_tokens(project_id);
CREATE INDEX api_tokens_agent ON api_tokens(agent_id);
CREATE INDEX api_tokens_acts_as_agent ON api_tokens(acts_as_agent_id);

-- User-level agent credentials. They act as their user, in the user's projects, intersected with their own scopes.
-- kind 'pat' = personal access token (tsu_ secret, MCP only); kind 'oauth' = backs a multi-project OAuth grant (no usable secret).
CREATE TABLE personal_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'pat' CHECK (kind IN ('pat','oauth')),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  permissions TEXT,
  projects TEXT,
  datasets TEXT,
  types TEXT NOT NULL DEFAULT '{"read":["*"],"write":null}',
  agent_policy TEXT,
  rate_limit BIGINT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  project_datasets TEXT,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  org_scope TEXT NOT NULL DEFAULT 'organizations'
);
CREATE INDEX personal_tokens_user ON personal_tokens(user_id);

CREATE TABLE personal_token_organizations (
  token_id TEXT REFERENCES personal_tokens(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  projects TEXT,
  permissions TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  PRIMARY KEY (token_id, organization_id)
);
CREATE INDEX personal_token_organizations_org ON personal_token_organizations(organization_id);

CREATE TABLE instance_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  organizations TEXT,
  types TEXT NOT NULL DEFAULT '{"read":["*"],"write":null}',
  allowed_ips TEXT,
  rate_limit INTEGER,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  last_used_ip TEXT,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE INDEX instance_tokens_created ON instance_tokens(created_at);

-- OAuth clients: dynamically registered (RFC 7591) or cached client ID metadata documents (client_id is an https URL).
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  secret_hash TEXT,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  grant_types TEXT NOT NULL,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('none','client_secret_basic','client_secret_post')),
  scope TEXT,
  client_uri TEXT,
  logo_uri TEXT,
  software_id TEXT,
  software_version TEXT,
  source TEXT NOT NULL DEFAULT 'dcr' CHECK (source IN ('dcr','metadata')),
  registered_ip TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

-- Pending authorization requests, waiting for the consent screen (10 minutes).
CREATE TABLE oauth_requests (
  id_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Authorization codes: single use, 60 seconds. grant_id is set on exchange so a replayed code revokes its grant.
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  projects TEXT,
  permissions TEXT NOT NULL,
  datasets TEXT,
  policy TEXT,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  grant_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  organization_id TEXT,
  org_scope TEXT,
  organizations TEXT
);

-- A grant is one consent: client + user + project, backed by a scoped API token (deleting the token revokes the grant).
CREATE TABLE oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  api_token_id TEXT UNIQUE REFERENCES api_tokens(id) ON DELETE CASCADE,
  personal_token_id TEXT UNIQUE REFERENCES personal_tokens(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  CHECK ((api_token_id IS NULL) <> (personal_token_id IS NULL))
);
CREATE INDEX oauth_grants_project ON oauth_grants(project_id);
CREATE INDEX oauth_grants_user ON oauth_grants(user_id);

-- Access (1 h) and refresh (30 days, rotated on use) tokens; only SHA-256 hashes are stored.
CREATE TABLE oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access','refresh')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX oauth_tokens_grant ON oauth_tokens(grant_id);

-- --------------------------------------------------------------------------------------------------------------------
-- Content
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE schema_versions (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  version BIGINT,
  definition TEXT NOT NULL,
  changes TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, version)
);

CREATE TABLE structure_versions (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  version BIGINT,
  structure TEXT, -- JSON tree; NULL = reset to the generated default
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  via TEXT,
  PRIMARY KEY (project_id, version)
);

CREATE TABLE documents (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  id TEXT,
  base_id TEXT NOT NULL,
  is_draft BIGINT NOT NULL,
  type TEXT NOT NULL,
  rev TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  doc TEXT NOT NULL,
  schema_version BIGINT NOT NULL DEFAULT 0,
  error_count BIGINT NOT NULL DEFAULT 0,
  warning_count BIGINT NOT NULL DEFAULT 0,
  issues TEXT,
  PRIMARY KEY (dataset_id, id)
) WITH (fillfactor = 90);
CREATE INDEX documents_base ON documents(dataset_id, base_id, is_draft);
CREATE INDEX documents_invalid ON documents(dataset_id, type) WHERE error_count > 0;
-- The issues report (TES-739): GET /data/issues lists the documents with errors and those whose only problems are
-- warnings about stray data (ContentStore.issues). The errors come from documents_invalid; this index serves the
-- warnings, so the report reads only the documents that have issues instead of every row of the dataset.
CREATE INDEX documents_warned ON documents(dataset_id, type) WHERE warning_count > 0;

CREATE TABLE asset_uploads (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  asset_id TEXT,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, asset_id)
);
CREATE INDEX asset_uploads_author ON asset_uploads(dataset_id, author);

-- TES-548: perceptual hashes of library images (src/media/similar.ts), per project and content hash: derived from the
-- stored file, so uploads, dataset copies and imports share one row. phash is 32 hex digits (a 128-bit double dHash),
-- or '' when the image has no usable hash (a flat colour, an unreadable file), so the background job does not retry it.
CREATE TABLE asset_phashes (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  sha1 TEXT,
  phash TEXT NOT NULL,
  PRIMARY KEY (project_id, sha1)
);

-- TES-546: folders of the media library. Virtual (files never move in storage) and nested (parent_id, at most 8
-- levels, checked by src/media/folders.ts), per dataset. An asset document names its folder in `folder` (a folder id);
-- an asset without one, or with the id of a folder that is gone, is at the top level. Names are unique among siblings
-- (case-insensitive, checked in code because parent_id is NULL at the top level).
CREATE TABLE asset_folders (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  id TEXT,
  parent_id TEXT,
  name TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- TES-982: a media library folder can be private: every file in it and in the folders below it is private too
  -- (src/media/visibility.ts). A file's own state is in its document (`_visibility`). Existing folders and files stay public.
  private BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (dataset_id, id)
);
CREATE INDEX asset_folders_parent ON asset_folders(dataset_id, parent_id);

-- TES-432: the search index (src/search/). A row per document version and language: the weighted tsvector built with
-- the language's text search configuration plus a `simple` vector of the folded words, the folded text for pg_trgm
-- (`grams`). `pub` and `gone`, search_terms and search_state as in the SQLite baseline. The trigram indexes
-- (search_docs_grams, search_terms_trgm) are created when the server starts and has pg_trgm (src/search/postgres.ts);
-- without it search works with less typo tolerance. Never copied between engines.
CREATE TABLE search_docs (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  id TEXT,
  lang TEXT,
  base_id TEXT NOT NULL,
  is_draft BIGINT NOT NULL,
  type TEXT NOT NULL,
  private BIGINT NOT NULL,
  pub BIGINT NOT NULL,
  gone BIGINT NOT NULL DEFAULT 0,
  sites TEXT,
  terms TEXT,
  title TEXT NOT NULL,
  rev TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  config TEXT NOT NULL,
  grams TEXT NOT NULL,
  tsv TSVECTOR NOT NULL,
  PRIMARY KEY (dataset_id, id, lang)
);
CREATE INDEX search_docs_tsv ON search_docs USING gin (tsv);

CREATE TABLE search_text (
  dataset_id TEXT,
  id TEXT,
  lang TEXT,
  fields TEXT NOT NULL,
  -- The row's distinct vocabulary words (a JSON array): a write takes them out of search_terms without reading them first.
  words TEXT NOT NULL,
  PRIMARY KEY (dataset_id, id, lang),
  FOREIGN KEY (dataset_id, id, lang) REFERENCES search_docs(dataset_id, id, lang) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE search_terms (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  term TEXT COLLATE "C",
  total BIGINT NOT NULL,
  public BIGINT NOT NULL,
  PRIMARY KEY (dataset_id, term)
);

CREATE TABLE search_state (
  dataset_id TEXT PRIMARY KEY REFERENCES datasets(id) ON DELETE CASCADE,
  signature TEXT,
  documents BIGINT,
  built_at TEXT,
  generation BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE trash (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT,
  type TEXT NOT NULL,
  title TEXT,
  published TEXT,
  draft TEXT,
  transaction_id TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  agent TEXT,
  deleted_at TEXT NOT NULL,
  children TEXT,
  release_versions TEXT,
  PRIMARY KEY (dataset_id, document_id)
);
CREATE INDEX trash_deleted ON trash (dataset_id, deleted_at);
CREATE INDEX trash_type ON trash (dataset_id, type, deleted_at);

CREATE TABLE saved_views (
  kind TEXT,
  scope TEXT,
  id TEXT,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  owner TEXT,
  type TEXT,
  layout TEXT,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, scope, id)
);
CREATE INDEX saved_views_owner ON saved_views (kind, scope, owner);
CREATE INDEX saved_views_dataset ON saved_views (dataset_id);
-- A saved filter is found by its name: one name per owner and log.
CREATE UNIQUE INDEX saved_views_filter_name ON saved_views (owner, kind, scope, name) WHERE kind IN ('activity', 'analytics');
-- Pins of the calm Studio (TES-779): a person's pinned documents, views, Structure places and tools, kind `pin` of
-- saved_views (src/views/pins.ts). One row per person, project and target: `name` holds the target key
-- (doc:<type>/<id>, view:<type>/<view id>, place:<structure path> or tool:<tool id>), so pinning it again finds the row.
CREATE UNIQUE INDEX saved_views_pin ON saved_views (owner, scope, name) WHERE kind = 'pin';

-- calendar_feeds: private iCal feeds, one row per feed of a person in a project. The secret in the feed URL is stored
-- as a SHA-256 hash (`token_hash`); `token_prefix` is its first characters, for the list in Account. `filter` is the
-- JSON calendar filter the feed applies. Reading the feed runs with the access the person has at that moment, so a
-- removed member's or a disabled account's feed is empty at once; revoking deletes the row.
CREATE TABLE calendar_feeds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  filter TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX calendar_feeds_user ON calendar_feeds (user_id);
CREATE INDEX calendar_feeds_project ON calendar_feeds (project_id);

-- comments (TES-521, the `comments` module): threads on a document, optionally anchored to a field, a Portable Text
-- block and a quoted text. Private: never in content, GROQ, history, exports or the delivery API. `document_id` is the
-- base id (no `drafts.`), with the document's type and `_createdAt` (`document_created_at`): a later document with
-- the same id is another document and never sees them. `thread_id` is the id of the thread's first comment (its own id there), which holds the
-- anchor (JSON) and the resolved state. `body` is plain text with mentions as <@user id>; `mentions` the JSON list of
-- the mentioned user ids. `author_id` is the person (also when an agent acts for them; `agent` then holds the JSON tag)
-- or, for a project token without a person, the token id (`author_kind` token). The Trash is `deleted_at`: trashed
-- comments are kept as long as the Trash (settings.history.days), then the retention job deletes them, and comments of
-- a document deleted for good go with it. `purged_at`: an admin deleted a trashed first comment for good while its
-- thread has replies; its text is gone and the row stays as the thread's placeholder.
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  document_type TEXT NOT NULL,
  document_created_at TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  anchor TEXT,
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  agent TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  resolved_at TEXT,
  resolved_by TEXT,
  deleted_at TEXT,
  deleted_by TEXT,
  purged_at TEXT
);
CREATE INDEX comments_document ON comments (dataset_id, document_id, created_at);
CREATE INDEX comments_project ON comments (project_id, author_id, created_at);
CREATE INDEX comments_thread ON comments (thread_id, created_at);
CREATE INDEX comments_deleted ON comments (dataset_id, deleted_at);
-- The posts of a discussion, in order.
CREATE INDEX comments_discussion ON comments (project_id, document_id, created_at);

-- comment_notifications: a person's in-app notifications of comments (a mention, or a reply in a thread they took part
-- in), one per person and comment. They go with the comment, hide while it is in the Trash, and are listed only while
-- the person may still read the document. `emailed_at`: when an email went out for it (one per person and thread in
-- 15 minutes).
CREATE TABLE comment_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  emailed_at TEXT
);
CREATE UNIQUE INDEX comment_notifications_one ON comment_notifications (user_id, comment_id);
CREATE INDEX comment_notifications_user ON comment_notifications (user_id, project_id, created_at);
CREATE INDEX comment_notifications_comment ON comment_notifications (comment_id);

-- TES-530: notifications held for a person's daily digest (Account › Notifications). One row per event and person
-- (dedupe_key); a digest claims the rows due before its time (batch, claimed_at) and marks them sent. Sent rows are
-- deleted after 7 days (src/email/digest.ts).
CREATE TABLE notification_digest (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  -- JSON: { line, safeLine, url, dataset, documentId } (src/email/digest.ts)
  item TEXT NOT NULL,
  created_at TEXT NOT NULL,
  batch TEXT,
  claimed_at TEXT,
  sent_at TEXT
);
CREATE UNIQUE INDEX notification_digest_one ON notification_digest (user_id, dedupe_key);
CREATE INDEX notification_digest_pending ON notification_digest (user_id, created_at) WHERE batch IS NULL;
CREATE INDEX notification_digest_batch ON notification_digest (batch) WHERE batch IS NOT NULL;
CREATE INDEX notification_digest_sent ON notification_digest (sent_at) WHERE sent_at IS NOT NULL;

-- comment_purges (TES-538): the comments an admin deleted for good ("Delete forever", purge_comment), per project. A
-- restore of an older snapshot, or a copy from another server, never brings their text back (purges remove personal
-- data). Only the ids and when; the rows go with the project.
CREATE TABLE comment_purges (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL,
  purged_at TEXT NOT NULL,
  PRIMARY KEY (project_id, comment_id)
);

CREATE TABLE visibility_file_jobs (
  id TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  author TEXT NOT NULL,
  changes TEXT NOT NULL,
  copied TEXT,
  moved TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  failed_at TEXT,
  lease_until BIGINT -- C16: epoch ms until which a worker holds the job (src/lib/queue.ts)
);
CREATE INDEX visibility_file_jobs_dataset ON visibility_file_jobs (dataset_id, created_at);

-- Idempotency-Key → submission id, so a retried form POST returns the original result instead of a duplicate.
CREATE TABLE form_idempotency (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  key_hash TEXT,
  document_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, key_hash)
);
CREATE INDEX form_idempotency_created ON form_idempotency(created_at);

-- --------------------------------------------------------------------------------------------------------------------
-- History
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE transactions (
  id TEXT,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  mutations TEXT NOT NULL,
  document_ids TEXT NOT NULL,
  created_at TEXT NOT NULL,
  agent TEXT,
  PRIMARY KEY (dataset_id, id)
);
CREATE INDEX transactions_dataset ON transactions(dataset_id, created_at);

CREATE TABLE revisions (
  dataset_id TEXT,
  document_id TEXT,
  rev TEXT,
  transaction_id TEXT NOT NULL,
  author TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'edit',
  snapshot TEXT,
  created_at TEXT NOT NULL,
  agent TEXT,
  rowid BIGSERIAL, -- insertion order (SQLite's rowid)
  PRIMARY KEY (dataset_id, document_id, rev)
);
CREATE INDEX revisions_doc_time ON revisions(dataset_id, document_id, created_at DESC);
CREATE INDEX revisions_dataset_time ON revisions(dataset_id, created_at);
-- Deletion revisions are the rows without a snapshot; this partial index finds them without reading the snapshots
-- of every revision.
CREATE INDEX revisions_deleted ON revisions (dataset_id, created_at) WHERE snapshot IS NULL;

CREATE TABLE revision_retention_runs (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  ran_at TEXT NOT NULL,
  trigger TEXT NOT NULL,
  deleted BIGINT NOT NULL,
  report TEXT NOT NULL
);

-- --------------------------------------------------------------------------------------------------------------------
-- Releases and scheduled publishing
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE releases (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  id TEXT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  release_type TEXT NOT NULL CHECK (release_type IN ('asap','scheduled','undecided')),
  state TEXT NOT NULL CHECK (state IN ('active','scheduled','published','archived')),
  -- The intended publish time (ISO, UTC). Required for release_type 'scheduled'; state 'scheduled' publishes at it.
  publish_at TEXT,
  -- IANA time zone the schedule was picked in (display only; publish_at is absolute).
  timezone TEXT,
  -- Set when this release reverts a published release.
  reverts TEXT,
  published_at TEXT,
  published_by TEXT,
  transaction_id TEXT,
  archived_at TEXT,
  -- Last failed publish attempt (scheduler or manual): { code, message, at }.
  error TEXT,
  created_by TEXT NOT NULL,
  -- TES-530: who scheduled it (a failed scheduled publish is mailed to them); NULL until scheduled.
  scheduled_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- A release's summary (TES-770): what the release adds, changes and removes, in words people read before it publishes.
  -- Drafted by the AI from the release's versions ("Write summary") or written by hand, then edited and stored here
  -- (JSON: { text, unreadable, draftedAt, draftedBy, model, updatedAt, updatedBy }). NULL: no summary.
  summary TEXT,
  PRIMARY KEY (dataset_id, id)
);
CREATE INDEX releases_due ON releases(publish_at) WHERE state = 'scheduled';
CREATE INDEX releases_project ON releases(project_id, state);

CREATE TABLE release_documents (
  dataset_id TEXT,
  release_id TEXT,
  document_id TEXT,
  -- upsert: publish `doc`; unpublish: take the published document offline when the release publishes.
  action TEXT NOT NULL CHECK (action IN ('upsert','unpublish')),
  doc_type TEXT NOT NULL,
  doc TEXT,
  rev TEXT NOT NULL,
  -- The published revision the version was based on (null: not published when it was added).
  base_rev TEXT,
  -- Set when the release publishes: the published revision before it (null: did not exist) and the one it wrote.
  previous_rev TEXT,
  published_rev TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  editors TEXT,
  FOREIGN KEY (dataset_id, release_id) REFERENCES releases(dataset_id, id) ON DELETE CASCADE,
  PRIMARY KEY (dataset_id, release_id, document_id)
);
CREATE INDEX release_documents_doc ON release_documents(dataset_id, document_id);

CREATE TABLE document_schedules (
  id TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('publish','unpublish')),
  run_at TEXT NOT NULL,
  timezone TEXT,
  state TEXT NOT NULL CHECK (state IN ('scheduled','done','failed','cancelled')),
  error TEXT,
  transaction_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX document_schedules_due ON document_schedules(run_at) WHERE state = 'scheduled';
CREATE INDEX document_schedules_doc ON document_schedules(dataset_id, document_id);

-- --------------------------------------------------------------------------------------------------------------------
-- Routing, redirects and translation
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE route_paths (
  project_id TEXT,
  dataset TEXT,
  site_id TEXT DEFAULT '',
  origin TEXT DEFAULT '', -- language domain origin, '' = the site's primary origin
  path TEXT, -- full canonical path incl. language prefix: '/sk/clanky/ahoj'
  lang TEXT NOT NULL,
  doc_id TEXT NOT NULL, -- published document id (the translation doc for document-level types)
  group_id TEXT NOT NULL, -- _translationOf or doc_id; groups alternates
  type TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'current', -- 'current' | 'fallback' | 'previous'
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, dataset, site_id, origin, path)
);
CREATE INDEX route_paths_doc ON route_paths(project_id, dataset, doc_id);

CREATE TABLE redirects (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  site_id TEXT NOT NULL DEFAULT '', -- '' = every site
  lang TEXT NOT NULL DEFAULT '', -- '' = every language
  source TEXT NOT NULL, -- exact path ('/old') or a regex ('^/blog/(\d+)$')
  destination TEXT NOT NULL, -- path or absolute URL; regex targets may use $1 / $<name>
  status BIGINT NOT NULL DEFAULT 308, -- 301 | 302 | 307 | 308
  match TEXT NOT NULL DEFAULT 'exact', -- 'exact' | 'regex'
  enabled BIGINT NOT NULL DEFAULT 1,
  auto BIGINT NOT NULL DEFAULT 0,
  doc_id TEXT, -- auto redirects: the document that moved
  note TEXT NOT NULL DEFAULT '',
  position BIGINT NOT NULL DEFAULT 0, -- regex rules are tried in this order
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX redirects_dataset ON redirects(project_id, dataset, match, position);
CREATE UNIQUE INDEX redirects_source ON redirects(project_id, dataset, site_id, lang, match, source);

-- Dictionary of site UI strings. One row per key; `messages` is JSON { "<locale>": string |
-- { one, few, other, … } }. Served by GET /p/:pid/:ver/i18n/dictionary.
CREATE TABLE i18n_dictionary (
  project_id TEXT,
  key TEXT,
  description TEXT NOT NULL DEFAULT '',
  messages TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  status TEXT NOT NULL DEFAULT 'reviewed',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT,
  PRIMARY KEY (project_id, key)
);

-- Glossary: a term in the source locale, its translation per locale (JSON), or "do not translate".
CREATE TABLE translation_glossary (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_locale TEXT NOT NULL,
  term TEXT NOT NULL,
  translations TEXT NOT NULL DEFAULT '{}',
  do_not_translate BIGINT NOT NULL DEFAULT 0,
  case_sensitive BIGINT NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, source_locale, term)
);

-- The default translation provider per project (llm or agent; NULL = chosen automatically).
CREATE TABLE translation_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  default_provider TEXT,
  updated_at TEXT NOT NULL
);

-- Bulk jobs: "translate everything" (type, locales, documents). Items carry the per-document state.
CREATE TABLE translation_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  dataset TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','waiting','review','done','cancelled','failed')),
  provider TEXT NOT NULL,
  source_locale TEXT NOT NULL,
  target_locales TEXT NOT NULL,
  selection TEXT NOT NULL DEFAULT '{}',
  options TEXT NOT NULL DEFAULT '{}',
  total BIGINT NOT NULL DEFAULT 0,
  error TEXT,
  created_by TEXT NOT NULL,
  created_by_label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX translation_jobs_project ON translation_jobs(project_id, created_at DESC);

CREATE TABLE translation_job_items (
  job_id TEXT REFERENCES translation_jobs(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL,
  dataset_id TEXT NOT NULL,
  document_id TEXT,
  doc_type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  target_locale TEXT,
  target_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','waiting','translated','accepted','rejected','skipped','failed','cancelled')),
  segments BIGINT NOT NULL DEFAULT 0,
  characters BIGINT NOT NULL DEFAULT 0,
  work TEXT,
  issues TEXT,
  error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, document_id, target_locale)
);
CREATE INDEX translation_job_items_target ON translation_job_items(dataset_id, target_id, status);
CREATE INDEX translation_job_items_status ON translation_job_items(job_id, status, seq);

-- --------------------------------------------------------------------------------------------------------------------
-- Activity
-- --------------------------------------------------------------------------------------------------------------------

-- Audit log. No foreign keys: entries outlive deleted projects, users and tokens. details never holds secrets.
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  project_id TEXT,
  dataset TEXT,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user','token','agent','system','anonymous')),
  actor_id TEXT,
  actor_label TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  ip TEXT,
  user_agent TEXT,
  details TEXT,
  organization_id TEXT,
  category TEXT NOT NULL DEFAULT 'system',
  via TEXT NOT NULL DEFAULT 'system',
  client TEXT,
  request_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'success',
  target_label TEXT,
  doc_type TEXT,
  revision TEXT,
  summary TEXT,
  changes TEXT,
  count BIGINT NOT NULL DEFAULT 1,
  first_ts TEXT,
  as_user_id TEXT,
  -- The person an agent acted for: an event made through a personal agent credential
  -- (a personal access token or an OAuth connection, ids pat_…) or a one-project OAuth grant names the person whose
  -- connection it is (behalf_user_id; src/activity/log.ts actorOf). The actor filter matches it too, so "everything done
  -- for this person" is one filter (src/activity/filters.ts). Events of personal credentials recorded before this step
  -- get the credential's person while the credential exists. request_id is indexed for the grouping of the events of one
  -- request (GET …/activity?group=request).
  behalf_user_id TEXT
);
CREATE INDEX audit_project_ts ON audit_log(project_id, ts DESC, id DESC);
CREATE INDEX audit_ts ON audit_log(ts DESC, id DESC);
CREATE INDEX audit_actor ON audit_log(actor_id, ts DESC);
CREATE INDEX audit_organization_ts ON audit_log(organization_id, ts DESC, id DESC);
CREATE INDEX audit_target ON audit_log(project_id, target_id, ts DESC);
CREATE INDEX audit_bulk_documents ON audit_log (project_id, ts DESC, id DESC) WHERE target_type = 'documents';
-- TES-508: the project's counts by the filters of few values (category, outcome, via, actor kind) read only this index.
-- B-tree deduplication keeps it small (7 MB at 1,000,000 events); at that size a filtered count takes 5 to 20 ms
-- instead of 50 ms, the plain count 18 ms instead of 41, and writing an event costs the same (46 µs, write-behind).
-- Postgres only: SQLite has no deduplication, and the same index made each event 20 % to 30 % slower to write there.
CREATE INDEX audit_project_dims ON audit_log(project_id, category, outcome, via, actor_kind);
CREATE INDEX audit_behalf ON audit_log(behalf_user_id, ts DESC) WHERE behalf_user_id IS NOT NULL;
CREATE INDEX audit_request ON audit_log(request_id) WHERE request_id IS NOT NULL;

-- Monthly archive files of events past the retention period (<data>/archive/activity/activity-<scope>-<YYYY-MM>.ndjson.gz).
-- scope: a project id, an organization id (organization events) or "instance". targets: JSON [{ id, name, ok, error? }].
CREATE TABLE activity_archives (
  scope TEXT,
  month TEXT,
  project_id TEXT,
  organization_id TEXT,
  file TEXT NOT NULL,
  events BIGINT NOT NULL DEFAULT 0,
  bytes BIGINT NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  targets TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, month)
);
CREATE INDEX activity_archives_org ON activity_archives(organization_id, month);

-- --------------------------------------------------------------------------------------------------------------------
-- Webhooks
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  events TEXT NOT NULL,
  filter TEXT,
  projection TEXT,
  headers TEXT NOT NULL DEFAULT '{}',
  secret TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  consecutive_failures BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  include_private BIGINT NOT NULL DEFAULT 0,
  secret_hint TEXT,
  debounce_seconds BIGINT NOT NULL DEFAULT 0, -- C4: changes within this many seconds go out as one delivery
  -- TES-530: the current failing streak (null while deliveries work): when it began, a day after that, the last failed
  -- attempt, and the streak the admins were emailed about (src/email/notices.ts webhookNotices).
  failing_since TEXT,
  failing_span_at TEXT,
  last_failed_at TEXT,
  failing_notified TEXT
);
CREATE INDEX webhooks_dataset ON webhooks(dataset_id) WHERE enabled = 1;
CREATE INDEX webhooks_failing ON webhooks(failing_span_at) WHERE failing_span_at IS NOT NULL; -- TES-530: the hourly check

CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  attempts BIGINT NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_status BIGINT,
  last_error TEXT,
  last_response TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  lease_until BIGINT, -- C16: epoch ms until which a worker holds the delivery (src/lib/queue.ts)
  rowid BIGSERIAL -- insertion order (SQLite's rowid)
);
CREATE INDEX deliveries_due ON webhook_deliveries(next_attempt_at) WHERE status = 'pending';
CREATE INDEX deliveries_hook ON webhook_deliveries(webhook_id, created_at DESC);

-- --------------------------------------------------------------------------------------------------------------------
-- Automations
-- --------------------------------------------------------------------------------------------------------------------

-- One row per automation. The definition lives in automation_versions: draft_version is the latest saved one,
-- active_version the one that runs while enabled.
CREATE TABLE automations (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT,
  title TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  draft_version INTEGER NOT NULL,
  active_version INTEGER,
  -- Trigger type of the active version (event matching reads it without parsing definitions).
  trigger_type TEXT,
  -- The agent credential (api_tokens.id) runs use: definition.runAs, or the one created on first enable.
  run_as TEXT,
  -- True when run_as was created by the engine (it is deleted with the automation).
  run_as_owned INTEGER NOT NULL DEFAULT 0,
  -- incoming trigger: SHA-256 of the hook key (the key itself is shown once).
  hook_key_hash TEXT,
  -- Enabling that needs a human: { state, requestedBy, at, approvalId, version }.
  approval TEXT,
  -- schedule trigger: the next fire time (ISO, UTC).
  next_fire_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_fire_at TEXT,
  enabled_by TEXT,
  paused TEXT,
  -- Incoming hook signatures (TES-589): the shared secret an incoming webhook trigger verifies its sender's
  -- HMAC-SHA256 signature with (src/automations/signature.ts; docs/self-hosting/automations.md#signed-incoming-hooks).
  --
  -- The value is encrypted with SEPARE_SECRET_KEY (src/lib/secrets.ts encryptSecret), set or generated by
  -- POST /v1/projects/:pid/automations/:id/hook-secret and shown once; no API reads it back. NULL: the automation has no
  -- signing secret, and a trigger that asks for a signature refuses every request until one is set.
  hook_signing_secret TEXT,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX automations_enabled ON automations(project_id, enabled);
CREATE INDEX automations_due ON automations(next_fire_at) WHERE enabled = 1;

CREATE TABLE automation_versions (
  project_id TEXT,
  automation_id TEXT,
  version INTEGER,
  definition TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  -- Automations, versions (TES-774): a short note on a saved version that says where it came from, for the version
  -- list: "Restored from version 3" (a rollback saves the old definition as a new version) or the template it was
  -- created from. NULL: an ordinary save.
  note TEXT,
  PRIMARY KEY (project_id, automation_id, version),
  FOREIGN KEY (project_id, automation_id) REFERENCES automations(project_id, id) ON DELETE CASCADE
);

-- A run: one execution. `state` holds the interpreter (frames, step outputs, variables) so a restart resumes it.
-- Workers claim a run with lease_holder/lease_until; only the holder executes it.
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  dataset TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','waiting','succeeded','failed','cancelled','timed_out')),
  dry_run INTEGER NOT NULL DEFAULT 0,
  trigger_type TEXT NOT NULL,
  trigger_summary TEXT NOT NULL,
  document_id TEXT,
  -- The $trigger scope (secrets never appear in it).
  scope TEXT,
  state TEXT,
  error TEXT,
  waiting TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  -- Steps whose side effects really run in a dry run (JSON list).
  perform TEXT,
  -- When a worker should look at it next (queued: now; waiting: the end of a delay or a retry backoff).
  due_at TEXT,
  lease_holder TEXT,
  lease_until BIGINT,
  -- Deduplicates trigger events (schedule fire time, date.relative timer, approval of a retried event…).
  dedupe_key TEXT,
  -- Who started it (manual, MCP and incoming runs; null for content and time triggers).
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX automation_runs_due ON automation_runs(due_at) WHERE status IN ('queued','running','waiting');
CREATE INDEX automation_runs_automation ON automation_runs(project_id, automation_id, started_at);
CREATE INDEX automation_runs_project ON automation_runs(project_id, started_at);
CREATE INDEX automation_runs_document ON automation_runs(project_id, document_id);
CREATE UNIQUE INDEX automation_runs_dedupe ON automation_runs(project_id, automation_id, dedupe_key);

-- One row per executed step (and forEach iteration). input/output are stored redacted ([secret:NAME]).
CREATE TABLE automation_steps (
  run_id TEXT REFERENCES automation_runs(id) ON DELETE CASCADE,
  step_id TEXT,
  -- forEach iteration path ("" outside loops, "3" in the 4th item, "3.0" when nested).
  iteration TEXT DEFAULT '',
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  input TEXT,
  output TEXT,
  error TEXT,
  dry_run TEXT,
  started_at TEXT,
  finished_at TEXT,
  duration_ms BIGINT,
  -- Automations, failure visibility (TES-774): what a run's step shows besides its status, as JSON in
  -- automation_steps.detail: the earlier attempts of a retried step (each with its error and timing), the retry that is
  -- scheduled (when, and of how many attempts), and the fallback that handled a failure (onError continue or goto).
  -- NULL: a step without these (most steps).
  -- automation_waits.misses: why a waitFor step is still waiting: how many events of its type arrived whose filter was
  -- false, and the last one with the filter's checks ({ count, last: { at, summary, explain } }). NULL: none yet.
  detail TEXT,
  PRIMARY KEY (run_id, step_id, iteration)
);

-- Project secrets for automation steps ({ "secret": "NAME" }). Values are encrypted (SEPARE_SECRET_KEY) and never returned.
CREATE TABLE automation_secrets (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT,
  value TEXT NOT NULL,
  hint TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  hosts TEXT,
  PRIMARY KEY (project_id, name)
);

-- Per-document trigger state: whether a document matched a content.matches condition (edges), and the timer of a
-- date.relative trigger (fire_at; fired_at is set when the run for that time was enqueued).
CREATE TABLE automation_match_state (
  project_id TEXT,
  automation_id TEXT,
  dataset_id TEXT,
  document_id TEXT,
  matched INTEGER NOT NULL DEFAULT 0,
  fire_at TEXT,
  fired_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, automation_id, dataset_id, document_id),
  FOREIGN KEY (project_id, automation_id) REFERENCES automations(project_id, id) ON DELETE CASCADE
);
CREATE INDEX automation_match_due ON automation_match_state(fire_at) WHERE fire_at IS NOT NULL AND fired_at IS NULL;

-- Inbox tasks of `approval` steps. The run waits (status waiting) until the task is decided, expires (due_at) or is
-- cancelled with the run. One task per step attempt: the id is derived from the run, step and iteration, so a resumed
-- attempt finds its task again instead of creating a second one.
CREATE TABLE automation_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  -- forEach iteration path of the step ("" outside loops).
  iteration TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT,
  -- { roles?: string[], users?: string[] } (owners and admins may always decide).
  assignees TEXT NOT NULL,
  -- 1 when an agent credential with automations:run may decide (with.allowAgents).
  allow_agents INTEGER NOT NULL DEFAULT 0,
  -- JSON Schema of the input asked when deciding.
  form TEXT,
  document_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('open','approved','rejected','expired','cancelled')),
  due_at TEXT,
  decided_by TEXT,
  decided_at TEXT,
  comment TEXT,
  input TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- TES-530: when the approvers were reminded a day before due_at (claimed by one server process).
  reminded_at TEXT
);
CREATE INDEX automation_tasks_project ON automation_tasks(project_id, status, created_at);
CREATE INDEX automation_tasks_run ON automation_tasks(run_id);
-- TES-530: open approvals with a deadline that were not reminded yet (the hourly reminder check).
CREATE INDEX automation_tasks_remind ON automation_tasks(due_at) WHERE status = 'open' AND reminded_at IS NULL AND due_at IS NOT NULL;

-- `waitFor` steps waiting for an event. The commit hook (and the release and incoming-hook paths) match new events
-- against these rows; the first match is stored in `event` and wakes the run. The row goes when the step resumes.
CREATE TABLE automation_waits (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  -- The trigger type of with.event (content.changed, content.matches, form.submitted, inbox.status, incoming, release.published).
  event_type TEXT NOT NULL,
  -- { event, filter }: the trigger-shaped event and the GROQ filter.
  spec TEXT NOT NULL,
  -- The run scope the filter sees ($trigger, $steps, $vars, $item, $index) when the wait started.
  scope TEXT,
  until TEXT NOT NULL,
  event TEXT,
  matched_at TEXT,
  created_at TEXT NOT NULL,
  misses TEXT
);
CREATE INDEX automation_waits_project ON automation_waits(project_id);
CREATE INDEX automation_waits_run ON automation_waits(run_id);

CREATE TABLE automation_alerts (
  project_id TEXT,
  automation_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('ok','open','acknowledged','resolved')),
  streak INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  opened_at TEXT,
  last_run_id TEXT,
  last_error TEXT,
  last_failure_at TEXT,
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  resolved_at TEXT,
  resolved_run_id TEXT,
  notified TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, automation_id),
  FOREIGN KEY (project_id, automation_id) REFERENCES automations(project_id, id) ON DELETE CASCADE
);
CREATE INDEX automation_alerts_state ON automation_alerts(project_id, state);

-- --------------------------------------------------------------------------------------------------------------------
-- Email
-- --------------------------------------------------------------------------------------------------------------------

-- One row per project that changed its email settings (no row = inherit the instance transport).
CREATE TABLE email_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  -- JSON: provider, from, replyTo, provider options, sandbox, debug, log, rateLimitPerHour, branding (no secrets).
  settings TEXT NOT NULL,
  -- JSON: { "<provider>.<field>": "enc:v1:…" } (SEPARE_SECRET_KEY); never returned by the API.
  secrets TEXT,
  -- SHA-256 of the events token (provider webhooks without signatures authenticate with it; shown once).
  events_token_hash TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- One row per message: the log, and the outbox while status = 'queued'. project_id NULL = instance (account) mail.
CREATE TABLE email_messages (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued','sent','captured','failed','suppressed','delivered','bounced','complained')),
  -- automation | form | alert | analytics | invite | account | test | plugin | resend
  source TEXT NOT NULL,
  -- JSON link back to the origin: { automationId, runId, stepId } | { dataset, type, documentId } | { messageId } …
  ref TEXT,
  tag TEXT,
  idempotency_key TEXT,
  sender TEXT NOT NULL,
  reply_to TEXT,
  -- JSON array of the addresses the message went to (sandbox: the sandbox addresses).
  recipients TEXT NOT NULL,
  -- JSON array of the intended addresses when the sandbox redirected the message.
  original_recipients TEXT,
  subject TEXT NOT NULL,
  -- JSON { text, html }: kept while queued, then per the project's log settings (always in the dev inbox).
  body TEXT,
  provider TEXT NOT NULL,
  provider_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  -- Worker lease (ms since epoch): only the holder sends the row.
  lease_until BIGINT,
  -- JSON { code, message, hint, permanent }.
  error TEXT,
  -- JSON array of redacted transcript lines (debug mode and test sends).
  transcript TEXT,
  -- 1 = account mail with bearer links (never suppressed; body never kept outside the dev inbox).
  sensitive INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  transport_level TEXT,
  organization_id TEXT
);
CREATE UNIQUE INDEX email_messages_idempotency ON email_messages ((COALESCE(project_id, '')), idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX email_messages_project ON email_messages (project_id, created_at);
CREATE INDEX email_messages_due ON email_messages (next_attempt_at) WHERE status = 'queued';
CREATE INDEX email_messages_provider_id ON email_messages (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX email_messages_organization ON email_messages (organization_id, created_at) WHERE organization_id IS NOT NULL;
-- TES-941: the message log of the whole server (src/email/message-log.ts) reads emails and channel messages by time across
-- all projects, and looks up whether an email channel's delivery has an email (the delivery id is a part of the email's
-- idempotency key: notification:<delivery id>:<address>).
CREATE INDEX email_messages_created ON email_messages (created_at);
CREATE INDEX email_messages_delivery ON email_messages (substr(idempotency_key, 14, 24)) WHERE source = 'channel';

-- Delivery events reported by providers (webhooks). dedupe_key makes replays harmless.
CREATE TABLE email_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  message_id TEXT,
  provider TEXT NOT NULL,
  -- delivered | bounced | complained | delayed | failed | opened | clicked | suppressed | other
  type TEXT NOT NULL,
  recipient TEXT,
  detail TEXT,
  dedupe_key TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE UNIQUE INDEX email_events_dedupe ON email_events (project_id, dedupe_key);
CREATE INDEX email_events_message ON email_events (message_id);

-- Addresses a project never sends to (hard bounces, complaints, manual entries).
CREATE TABLE email_suppressions (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  address TEXT,
  -- bounce | complaint | manual
  reason TEXT NOT NULL,
  detail TEXT,
  message_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, address)
);

-- --------------------------------------------------------------------------------------------------------------------
-- AI and agents
-- --------------------------------------------------------------------------------------------------------------------

-- Review queue: drafts proposed by an agent, until a human publishes (approve) or discards (reject) them.
CREATE TABLE agent_proposals (
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  agent TEXT NOT NULL,
  actor TEXT NOT NULL,
  actor_label TEXT NOT NULL DEFAULT '',
  first_transaction TEXT NOT NULL,
  last_transaction TEXT NOT NULL,
  edits BIGINT NOT NULL DEFAULT 1,
  human_edited BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- TES-931: what the agent changed in a draft that waits for review, so Approve and Reject act on that change alone
  -- (src/agent/draft-change.ts). JSON: { created, fields: { <path>: { before, after: [hashes] } } }. NULL: the draft was
  -- proposed before this column existed; its review says that the change is not recorded and Reject refuses to guess.
  change TEXT,
  PRIMARY KEY (dataset_id, document_id)
);
CREATE INDEX agent_proposals_project ON agent_proposals(project_id, updated_at DESC);

-- Tool calls held for a human decision ("require approval" in an agent policy).
CREATE TABLE agent_approvals (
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
CREATE INDEX agent_approvals_project ON agent_approvals(project_id, status, created_at DESC);
-- The queue of one organization or of the instance (Organization settings › Approvals, Server admin › Approvals).
CREATE INDEX agent_approvals_scope ON agent_approvals(scope, organization_id, status, created_at DESC) WHERE project_id IS NULL;

CREATE TABLE ai_calls (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT,
  dataset TEXT,
  principal_kind TEXT NOT NULL,
  principal_id TEXT,
  principal_label TEXT,
  user_id TEXT,
  feature TEXT NOT NULL,
  plugin TEXT,
  conversation_id TEXT,
  message_id TEXT,
  automation_run_id TEXT,
  provider TEXT,
  connection_id TEXT,
  model_requested TEXT,
  model_answered TEXT,
  fallback INTEGER NOT NULL DEFAULT 0,
  tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  tokens_cached BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION,
  latency_ms BIGINT,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  request_id TEXT,
  details TEXT,
  -- TES-551: the agent, run and step that made the call (null outside agent runs).
  agent_id TEXT,
  run_id TEXT,
  step_seq INTEGER,
  -- TES-864: who paid for an AI call: 'organization' when the organization's AI connection answered (src/ai/connection.ts),
  -- NULL for the server's. A project's budget counts the server's calls only.
  -- The connections themselves are rows of `meta` (organization.llm:<organization id>), shaped like the server's.
  paid_by TEXT
);
CREATE INDEX ai_calls_project_ts ON ai_calls(project_id, ts DESC);
CREATE INDEX ai_calls_ts ON ai_calls(ts);
CREATE INDEX ai_calls_conversation ON ai_calls(conversation_id);
CREATE INDEX ai_calls_run ON ai_calls(run_id);
-- TES-864: what an organization's own AI connection spent in a period (src/ai/log.ts), summed before every call on it
-- when the organization set a spending cap. The cap itself is part of the connection's row (organization.llm:<id>).
CREATE INDEX ai_calls_organization_paid ON ai_calls(organization_id, ts) WHERE paid_by = 'organization';

-- The request and the response of a call (system prompt, messages, tool definitions, the output, tool calls, stop
-- reason, raw usage), JSON capped at 256 KB with a truncation marker. Secrets never: images are logged as their type
-- and size, keys and auth headers are never part of a request body. Readable by project and instance admins only.
CREATE TABLE ai_call_bodies (
  call_id TEXT PRIMARY KEY REFERENCES ai_calls(id) ON DELETE CASCADE,
  project_id TEXT,
  ts TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ai_call_bodies_ts ON ai_call_bodies(ts);

-- Every save of an agent (data = the agent as JSON), like automation_versions.
CREATE TABLE ai_agent_versions (
  agent_id TEXT NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  saved_by TEXT,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, version)
);

-- TES-551 (M1): Instructions, the layered guidance every AI surface compiles into its prompt (src/ai/instructions/).
-- level + scope_id: instance ("instance"), organization (its id), project (its id), dataset ("<project>/<dataset>"),
-- agent (the agent id); user (M4). activation: always (in the prompt of every matching surface), auto (when applies_to
-- matches the task's document type, field or locale), on_request (a catalog entry; the body is read with
-- read_instruction, an Agent Skill). applies_to: JSON { surfaces?, types?, fields?, locales? }. locked: instance and
-- organization only (lower levels cannot replace or switch it off). replaces: the slug of an inherited instruction it
-- replaces (with enabled 0: switches that one off for this scope). origin code: declared in settings as code (read-only).
CREATE TABLE ai_instructions (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('instance','organization','project','dataset','agent','user')),
  scope_id TEXT NOT NULL,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE CASCADE,
  user_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  activation TEXT NOT NULL CHECK (activation IN ('always','auto','on_request')),
  applies_to TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  replaces TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending')),
  origin TEXT NOT NULL DEFAULT 'person' CHECK (origin IN ('person','agent','code','platform')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- AI memory and user preferences (TES-551 M4): instructions a person accepted are the only memory
  --. src/ai/memory.ts; docs/guides/ai-instructions.md#proposed-instructions and
  -- docs/guides/ai-assistant.md#your-preferences.
  --
  -- User-level rows (level user) hold a person's own preferences: scope_id and user_id are the person's id, project_id
  -- is null (they apply in every project the person works in). They go with the person (src/ai/memory.ts on account
  -- deletion). Pending rows (status pending) are proposals an agent or the assistant made: never in a prompt until a
  -- person with the right to edit that level accepts them.
  --
  -- last_used_at: when the instruction was last part of a compiled prompt or read with read_instruction (written at
  -- most every ten minutes per instruction and process). expires_at: after it the instruction is in no prompt; a pending
  -- proposal nobody decided is deleted at that time (30 days after it was proposed). proposal: JSON of the proposal
  -- { by, byLabel, via, agent?, runId?, threadId?, projectId?, reason?, at, warnings? } (kept after the accept, for the
  -- history of where the instruction came from).
  last_used_at TEXT,
  expires_at TEXT,
  proposal TEXT,
  UNIQUE (level, scope_id, slug)
);
CREATE INDEX ai_instructions_project ON ai_instructions (project_id);
CREATE INDEX ai_instructions_organization ON ai_instructions (organization_id);
CREATE INDEX ai_instructions_user ON ai_instructions (user_id);
CREATE INDEX ai_instructions_status ON ai_instructions (status, expires_at);

-- Every save of an instruction (append-only; restore writes a new version from an old one; at most 100 are kept).
CREATE TABLE ai_instruction_versions (
  instruction_id TEXT NOT NULL REFERENCES ai_instructions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  activation TEXT NOT NULL,
  applies_to TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  replaces TEXT,
  saved_by TEXT,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (instruction_id, version)
);

-- TES-517 (C5), TES-551: saved AI actions, per project and
-- dataset. `owner` is the principal key of the author (`user:<id>`, `token:<id>`); `visibility` is private (the author
-- only) or shared. `target` is field (path = the field written), document (fields = JSON list of top-level fields,
-- null = all writable) or arrayItem (path = an array of objects; one item is added).
CREATE TABLE ai_actions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT NOT NULL,
  owner TEXT NOT NULL,
  owner_label TEXT,
  visibility TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL,
  fields TEXT,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  icon TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ai_actions_project ON ai_actions (project_id, dataset, type);

-- TES-551: assistant threads (one per person, project and dataset). agent_id: the agent
-- that answers (the built-in assistant in M1). They go with their person.
CREATE TABLE ai_threads (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_id TEXT,
  dataset TEXT NOT NULL,
  title TEXT NOT NULL,
  document_id TEXT,
  message_count BIGINT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cached_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  model TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  summary TEXT,
  summary_seq BIGINT,
  summary_at TEXT,
  -- Compaction of an assistant thread: tool results of the turns through message cleared_seq are replayed as a short
  -- placeholder ("call the tool again if needed"), so the history stays the same between compactions (prompt cache).
  cleared_seq INTEGER,
  -- The thread read untrusted input in some turn: its later turns start tainted (kept when old runs are pruned).
  tainted INTEGER NOT NULL DEFAULT 0,
  -- The assistant's personas (TES-777): the persona of a conversation (how the assistant answers; the person's choice,
  -- and their last choice is their default) and the persona each message of the person was sent with, so the
  -- transcript marks a switch. NULL on rows from before personas and on answers.
  persona TEXT,
  -- The assistant's conversation titles (TES-815): where the title came from. NULL: the person's first message (the
  -- title until the third turn); 'auto': the model wrote a better one after the third turn; 'kept': that attempt failed
  -- and the first title stays; 'person': the person renamed it, and it is never replaced. One attempt per conversation.
  title_source TEXT,
  -- TES-945: how the assistant acts in a conversation (src/ai/assistant/mode.ts): 'do' lets it make safe changes without
  -- a click, chosen by the person in the Studio; NULL: it asks before every change.
  mode TEXT
);
CREATE INDEX ai_threads_user ON ai_threads (project_id, user_id, updated_at);
CREATE INDEX ai_threads_updated ON ai_threads (updated_at);
-- The instance conversations of one person (the panel's list outside projects).
CREATE INDEX ai_threads_instance ON ai_threads (user_id, updated_at) WHERE project_id IS NULL;

CREATE TABLE ai_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  -- JSON: [{ id, tool, args, status, summary }], [{ id, documentId, type, created, changes, status }], [{ id, dataset, type, title, path }]
  steps TEXT,
  proposals TEXT,
  citations TEXT,
  -- JSON: the provider-neutral transcript of the turn (assistant tool calls and tool results), replayed to the model.
  transcript TEXT,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cached_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  call_ids TEXT,
  model TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  context TEXT,
  -- TES-551: the run that answered (ai_runs; assistant answers only).
  run_id TEXT,
  -- The assistant knows where the person is (TES-776): each message of the person stores the Studio location it was sent
  -- from (JSON: { path, screen: { id, label }, params?, selection?: { ids, count }, documentId? }), so the transcript and
  -- Server admin › AI › Activity show where each question was asked. NULL for answers and for clients that send none.
  location TEXT,
  persona TEXT
);
CREATE INDEX ai_messages_conversation ON ai_messages (conversation_id, seq);

-- TES-551 (M1): one row per agent run (src/ai/runtime/). M1 writes interactive assistant turns (trigger studio,
-- thread_id = the thread); background runs, MCP-started runs and the ai.agent automation step come in M2. starter is
-- the principal key of who started it. waiting: JSON { kind: approval | proposal | child_run, id }. A run whose lease
-- ran out while running (a crashed process) is marked failed (interrupted).
CREATE TABLE ai_runs (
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
  tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  tokens_cached BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  budget_usd DOUBLE PRECISION,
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
  -- Background runs. state: JSON of the loop (the transcript after the task, the tool calls not answered yet, counts),
  -- saved after every step, so another process resumes the run where it stopped. starter_as: JSON of who started it
  -- ({ kind: user | token | personal, id }), checked again before every step. reserved_usd: the budget the run holds
  -- against its agent's period budget while it is not finished. writes: content writes so far. active_ms: working time
  -- (waits for a person do not count).
  state TEXT,
  starter_as TEXT,
  reserved_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  -- Multi-agent runs (TES-551 M6): an agent run hands a bounded task to another custom
  -- agent with delegate_to_agent (src/ai/runtime/delegate.ts). The child is a run of its own, linked to the run that
  -- started it (parent_run_id, in the baseline). root_run_id: the run at the top of the tree (NULL for a run that was not
  -- delegated). depth: 0 for a top-level run, 1 for its children, 2 for theirs. delegation_key: the parent's tool call
  -- that started the child, unique per parent, so a parent that resumes after a restart finds its child instead of
  -- starting a second one.
  root_run_id TEXT,
  depth BIGINT NOT NULL DEFAULT 0,
  delegation_key TEXT,
  -- The documents a background AI run was handed (TES-772, "Delegate to an agent…"): a JSON list of base document ids
  -- of its dataset, named in the run's task as its context. The editor shows a run chip while a run on the open document
  -- is active. NULL: a run started without documents.
  documents TEXT,
  -- Agent work (TES-772). Replay: a run started again from another one (replay_of: the run it replays; origin: JSON, what
  -- started it besides a person or a trigger: { kind: "replay", runId, mode, model?, instructions? } or, TES-773,
  -- { kind: "goal", goalId, reportId, mode } for the fixes a standing goal started itself). Revert per step: the
  -- documents each tool call (step) of a background run wrote, with their state before that step (before: the document
  -- as JSON, null when the step created it) and the revision the step left (rev); reverted_at: when a person reverted it.
  replay_of TEXT,
  origin TEXT
);
CREATE INDEX ai_runs_project ON ai_runs (project_id, created_at DESC);
CREATE INDEX ai_runs_thread ON ai_runs (thread_id);
CREATE INDEX ai_runs_status ON ai_runs (status, lease_until);
CREATE INDEX ai_runs_agent ON ai_runs (agent_id, created_at);
CREATE INDEX ai_runs_parent ON ai_runs (parent_run_id);
CREATE INDEX ai_runs_root ON ai_runs (root_run_id);
CREATE UNIQUE INDEX ai_runs_delegation ON ai_runs (parent_run_id, delegation_key);
CREATE INDEX ai_runs_replay_of ON ai_runs (replay_of);

-- The step log of a run: every model call and tool call is saved before the next starts. idempotency_key is
-- "<run>:<seq>": a resumed step finds its row (and a write its proposal) instead of repeating it.
CREATE TABLE ai_run_steps (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('model','tool','approval','proposal','compaction','note')),
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('running','ok','error','skipped','held')),
  idempotency_key TEXT NOT NULL,
  call_id TEXT,
  args_summary TEXT,
  result_ref TEXT,
  result_chars INTEGER,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  -- The run timeline (TES-772): what a step of an AI run shows besides its name and status, as JSON: the one-line result
  -- summary ("3 rows", "Edit post (2 fields)"), its target (the document it read, the words it searched), whether it only
  -- read, and the run a delegation started. NULL: a step without these (model calls).
  -- An index on the proposals of a run, for the run's report (what waits for review).
  detail TEXT,
  PRIMARY KEY (run_id, seq),
  UNIQUE (idempotency_key)
);

-- TES-551 (M1): the one store of AI proposals (src/ai/proposals.ts): from an assistant thread (source conversation),
-- a run (run) or an AI action dry run (action: the AI actions, saved actions, ctx.llm.action). Applied once by their
-- owner (the principal key that proposed: `user:<id>`, `token:<id>`) before expires_at. result: JSON (an action's
-- preview, returned again on apply). idempotency_key: "<run>:<seq>" of the step that proposed it.
CREATE TABLE ai_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('conversation','run','action')),
  conversation_id TEXT,
  message_id TEXT,
  run_id TEXT,
  owner TEXT NOT NULL,
  user_id TEXT,
  document_id TEXT NOT NULL,
  actions TEXT NOT NULL,
  tag TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  result TEXT,
  idempotency_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','discarded','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  -- The review inbox (TES-771): how a person decided an AI proposal, as JSON. NULL: undecided, or decided before 054.
  -- { reason?: text the agent reads (a rejection's reason), appliedPaths?: the fields kept when only some were applied,
  --   skippedPaths?, editedPaths?: fields the person changed before approving (written as the person, not as the AI),
  --   instructionId?: the proposed instruction a rejection's reason became }.
  decision TEXT
);
CREATE INDEX ai_proposals_conversation ON ai_proposals (conversation_id);
CREATE INDEX ai_proposals_owner ON ai_proposals (project_id, owner, status);
CREATE INDEX ai_proposals_expires ON ai_proposals (expires_at);
CREATE UNIQUE INDEX ai_proposals_idempotency ON ai_proposals (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX ai_proposals_run ON ai_proposals (run_id);

-- --------------------------------------------------------------------------------------------------------------------
-- Backups
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE backup_targets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  encrypt BIGINT NOT NULL DEFAULT 0,
  last_test TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, name)
);

CREATE TABLE backup_schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_id TEXT NOT NULL,
  cron TEXT NOT NULL,
  datasets TEXT,
  retention TEXT NOT NULL DEFAULT '{}',
  enabled BIGINT NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_snapshot_id TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX backup_schedules_due ON backup_schedules(next_run_at) WHERE enabled = 1;

CREATE TABLE backup_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  project_id TEXT,
  target_id TEXT,
  snapshot_id TEXT,
  source TEXT NOT NULL,
  actor TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms BIGINT,
  bytes BIGINT,
  original_bytes BIGINT,
  media INTEGER,
  error TEXT,
  hint TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  verified_at TEXT,
  verify_status TEXT,
  verify_error TEXT,
  deleted_at TEXT
);
CREATE INDEX backup_runs_time ON backup_runs (started_at);
CREATE INDEX backup_runs_project ON backup_runs (project_id, started_at);
CREATE INDEX backup_runs_kind ON backup_runs (kind, status, started_at);

CREATE TABLE snapshots (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  target_id TEXT,
  id TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  schedule_id TEXT,
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL,
  rowid BIGSERIAL, -- insertion order (SQLite's rowid)
  PRIMARY KEY (project_id, target_id, id)
);
CREATE INDEX snapshots_time ON snapshots(project_id, created_at DESC);

-- --------------------------------------------------------------------------------------------------------------------
-- Firewall
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE firewall_settings (
  scope TEXT PRIMARY KEY, -- '*' for the instance, otherwise a project id
  settings TEXT NOT NULL, -- JSON (src/firewall/settings.ts)
  updated_at TEXT NOT NULL
);

CREATE TABLE firewall_bans (
  scope TEXT, -- '*' for the instance, otherwise a project id
  ip TEXT, -- an IPv4 address or an IPv6 /64 ("2001:db8:1:2::/64")
  reason TEXT NOT NULL,
  auto BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (scope, ip)
);
CREATE INDEX firewall_bans_expiry ON firewall_bans(expires_at);

CREATE TABLE firewall_lists (
  id BIGINT PRIMARY KEY CHECK (id = 1),
  version TEXT NOT NULL,
  source TEXT NOT NULL, -- file | url | api
  url TEXT, -- the HTTPS URL it came from (source url)
  document TEXT NOT NULL, -- JSON (src/firewall/lists.ts ListsDocument)
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE firewall_list_sources (
  id BIGINT PRIMARY KEY CHECK (id = 1),
  sources TEXT NOT NULL DEFAULT '[]', -- JSON array of source ids (ai-robots-txt, crawler-user-agents)
  applied TEXT, -- JSON: { appliedAt, appliedBy, checkId, selected, versions, entries: { list: [{ pattern, source, category, name? }] } }
  last_check TEXT, -- JSON: summary of the last check (sources, versions, counts, errors)
  pending TEXT, -- JSON: the last check's additions, applied by POST /v1/firewall/lists/apply { checkId }
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- --------------------------------------------------------------------------------------------------------------------
-- Plugins
-- --------------------------------------------------------------------------------------------------------------------
CREATE TABLE plugin_kv (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  plugin TEXT,
  key TEXT,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, plugin, key)
);

CREATE TABLE plugin_secrets (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  plugin TEXT,
  name TEXT,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, plugin, name)
);

-- TES-534: ctx.jobs, durable background jobs of plugins (src/plugins/jobs.ts; scheduling: src/lib/queue.ts). One row per
-- job of a plugin in a project: one-off (delay, retries with backoff) or recurring (interval_ms). run_as names the
-- principal whose access the job runs with, resolved again on every run (JSON { kind: user|token|system, id }).
CREATE TABLE plugin_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  plugin TEXT NOT NULL,
  name TEXT NOT NULL,
  job_key TEXT,
  dataset TEXT,
  payload TEXT NOT NULL,
  run_as TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','done','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  backoff_ms TEXT NOT NULL,
  interval_ms BIGINT,
  runs INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until BIGINT,
  last_run_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE UNIQUE INDEX plugin_jobs_key ON plugin_jobs (project_id, plugin, job_key) WHERE job_key IS NOT NULL;
CREATE INDEX plugin_jobs_due ON plugin_jobs (status, next_attempt_at);
CREATE INDEX plugin_jobs_plugin ON plugin_jobs (project_id, plugin, created_at);

-- Mentions of people in page text (feat/person-mentions, TES-482 N3): a person's in-app notifications of a
-- mention { _type: "mention", user } that a saved document added (src/comments/mentions.ts; docs/guides/notion-style-pages.md#mentions-of-people).
--
-- One row per person, document and mention (`mention_key`, the mention's _key): a retried or racing save never
-- notifies twice. No text is stored: the excerpt is read from the document when the notifications are listed, and only
-- while the person may still read it. `document_created_at` tells this document from an earlier one with the same id.
-- `block`: the _key of the block the mention is in (the Studio opens the page there). `emailed_at`: when an email went
-- out for it (at most one per person and document in 15 minutes).
CREATE TABLE mention_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  document_type TEXT NOT NULL,
  document_created_at TEXT NOT NULL,
  mention_key TEXT NOT NULL,
  field TEXT NOT NULL,
  block TEXT,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  agent TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT,
  emailed_at TEXT,
  -- The text of a page mention at the time of the mention (TES-482): the block a mention of a person is in, as the
  -- save that notified wrote it (src/comments/mentions.ts).
  --
  -- `excerpt` is a JSON list of the block's parts: text, and person mentions as { "user": "<id>" } (never a name or an
  -- email: names are read by the profile rules when the notifications are listed). At most a few hundred characters.
  -- The notification shows it only while the person may still read the page, and the row goes with the document when it
  -- is deleted for good. Rows from before have none and show the block's current text, as before.
  excerpt TEXT
);
CREATE UNIQUE INDEX mention_notifications_one ON mention_notifications (user_id, dataset_id, document_id, mention_key);
CREATE INDEX mention_notifications_user ON mention_notifications (user_id, project_id, created_at);
CREATE INDEX mention_notifications_document ON mention_notifications (dataset_id, document_id);

-- A tool call of a background run that waits for a person (the fixed floor or the agent's requireApproval), shown in
-- Tasks as kind ai_call. Bound to the exact call: args_hash is the SHA-256 of the canonical arguments and call_key the
-- call's place in the run; an approval is used once (status used) by the run itself when it resumes.
CREATE TABLE ai_run_approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  agent_id TEXT,
  dataset TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  call_key TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','used','expired','cancelled')),
  comment TEXT,
  decided_by TEXT,
  decided_at TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (run_id, call_key)
);
CREATE INDEX ai_run_approvals_project ON ai_run_approvals (project_id, status, created_at);

-- The documents a run wrote, each with its state before the run's first write to it (before: the document as JSON,
-- null when it did not exist) and the revision of the run's last write. Revert restores `before` when the document is
-- still at last_rev (else a person changed it since, and it is a conflict).
CREATE TABLE ai_run_writes (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  document_id TEXT NOT NULL,
  doc_type TEXT,
  before TEXT,
  last_rev TEXT,
  first_tx TEXT NOT NULL,
  last_tx TEXT NOT NULL,
  writes INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, dataset, document_id)
);

-- Comment attachments and reactions (feat/comment-attachments, TES-521): files attached to a comment and
-- emoji reactions on it (src/comments/attachments.ts, src/comments/reactions.ts; docs/guides/comments.md#attachments).
--
-- comment_attachments: one row per file of a comment, in order (`position`). The bytes are a private blob
-- (private/<project>/comments/<file>, content-addressed: `file` is <sha1>[-<w>x<h>].<ext>), never a media library asset:
-- no dataset document, GROQ, export, sitemap or public URL ever sees them. `comment_id` is null while the file is
-- uploaded and not yet sent with a comment (a pending upload, kept a day); the row goes with its comment.
-- `uploaded_by`: the person, or the project token without a person. `mime` comes from the bytes, never the name.
CREATE TABLE comment_attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT REFERENCES datasets(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  file TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  pages INTEGER,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comment_attachments_comment ON comment_attachments (comment_id, position);
CREATE INDEX comment_attachments_pending ON comment_attachments (project_id, uploaded_by, created_at);
CREATE INDEX comment_attachments_file ON comment_attachments (project_id, file);

-- comment_uploads: one row per upload, for the upload rate limit (src/comments/attachments.ts ATTACHMENT_LIMITS.perWindow).
-- Kept apart from comment_attachments, so removing an upload does not give its place back. Rows older than the window
-- are pruned on the next upload.
CREATE TABLE comment_uploads (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comment_uploads_who ON comment_uploads (project_id, uploaded_by, created_at);

-- comment_reactions: one row per comment, person and emoji (a person reacts with each emoji once). Reactions belong
-- to people (deleting the account deletes them) and go with their comment.
CREATE TABLE comment_reactions (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id, emoji)
);
CREATE INDEX comment_reactions_user ON comment_reactions (user_id, project_id, created_at);

-- Other files (TES-587): the orphans report of each project (src/files/orphans.ts;
-- docs/guides/images-and-media.md#orphaned-files).
--
-- An orphan is a private blob of the project (private/<project>/…) that no file source references any more: no comment
-- attachment, no private asset document (live or in the Trash), no plugin source. The scan runs as a background job
-- (app.jobs `file-orphans`, daily, and on request) and stores its last result here: `status` is running, done or
-- failed; `report` is the JSON list of orphans found (key, size, modified time) with the totals. A cleanup re-checks
-- every file before it deletes it, so a stale report never removes a file that is used again. The row goes with its
-- project.
CREATE TABLE file_orphan_reports (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  requested_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  report TEXT
);

-- discussion_categories: optional, per project, managed by project admins. `color`: a name from the Studio's palette.
CREATE TABLE discussion_categories (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'gray',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX discussion_categories_project ON discussion_categories (project_id, position);

-- discussions: one row per thread. `thread_id`: its first post (comments.id, the post that holds the opening text).
-- `last_activity_at`: the newest live post. Pinned and locked by project admins; `answer_id`: the reply marked as the
-- answer (the author or an admin). The Trash is `deleted_at` (the posts stay as they are; the retention job deletes the
-- discussion with its posts after the Trash days). `author_id`: the person, or the project token without a person.
CREATE TABLE discussions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category_id TEXT REFERENCES discussion_categories(id) ON DELETE SET NULL,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  agent TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  last_activity_at TEXT NOT NULL,
  pinned_at TEXT,
  pinned_by TEXT,
  locked_at TEXT,
  locked_by TEXT,
  answer_id TEXT,
  answered_at TEXT,
  answered_by TEXT,
  deleted_at TEXT,
  deleted_by TEXT
);
CREATE INDEX discussions_project ON discussions (project_id, last_activity_at);

-- discussion_people: a person and a discussion. `following` 1: they get a notification (and an email, by their
-- switches) for every new reply; the author and everyone who replies follow on their own, unless they unfollowed
-- (`following` 0 is kept, so a later reply does not follow them again). `read_at`: when they last read it (unread:
-- a live post by someone else after it). `posted_at`: when they last wrote in it (the "Mine" filter, and "Waiting for
-- me": a mention or, in a discussion they started, a reply after it).
CREATE TABLE discussion_people (
  discussion_id TEXT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  following INTEGER NOT NULL DEFAULT 0,
  followed_at TEXT,
  read_at TEXT,
  posted_at TEXT,
  PRIMARY KEY (discussion_id, user_id)
);
CREATE INDEX discussion_people_user ON discussion_people (user_id, project_id);

-- Project notes (TES-586): who follows a note, its reminders and the notifications of the notes module
-- (src/notes/service.ts; docs/guides/notes.md). The notes and notebooks themselves are documents of the built-in
-- private types separe.note and separe.notebook (src/notes/model.ts); these tables hold the per-person state around them.
--
-- note_subscribers: one row per note and person who hears about its changes, comments and reminders (the author from
-- the start). Kept while the note is in the Trash; removed with the note when it is deleted for good.
CREATE TABLE note_subscribers (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, note_id, user_id)
);
CREATE INDEX note_subscribers_user ON note_subscribers (user_id, project_id);

-- note_reminders: a date and time at which a note notifies its subscribers once (`sent_at`). The reminder job reads
-- the due rows (src/notes/reminders.ts), so a reminder survives a restart. Deleting the note cancels its reminders.
CREATE TABLE note_reminders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX note_reminders_due ON note_reminders (sent_at, at);
CREATE INDEX note_reminders_note ON note_reminders (dataset_id, note_id);

-- note_notifications: a person's notices about notes they follow, in the Studio's bell: `reason` updated (rapid edits
-- coalesce into one unread row: `count`), comment (`comment_id`) or reminder (`reminder_id`). No text is stored; the
-- excerpt is read from the note when the notices are listed, and only while the person may still read it.
-- `note_created_at` tells this note from an earlier one with the same id. `emailed_at`: when an email went out for it.
CREATE TABLE note_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  note_created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  comment_id TEXT,
  reminder_id TEXT,
  actor_kind TEXT,
  actor_id TEXT,
  agent TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  read_at TEXT,
  emailed_at TEXT
);
CREATE INDEX note_notifications_user ON note_notifications (user_id, project_id, created_at);
CREATE INDEX note_notifications_note ON note_notifications (dataset_id, note_id);

-- AI safety and context (TES-551 M3): result artifacts, cleared tool results of long conversations and
-- external credentials linked to a custom agent. src/ai/runtime/, src/ai/assistant/, src/ai/agent-link.ts;
-- docs/guides/ai-agents.md.

-- A tool result longer than its tool's limit, stored whole for the run that made it (the model got its head and reads
-- the rest with read_result { ref, offset }). Deleted with its run (retention, GDPR erasure).
CREATE TABLE ai_run_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  tool TEXT NOT NULL,
  content TEXT NOT NULL,
  chars INTEGER NOT NULL,
  -- What made the result untrusted (a private type, an untrusted tool), or null: read_result taints its reader too.
  taint TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_run_artifacts_run ON ai_run_artifacts (run_id);

-- Feedback on AI answers (TES-551 M5): thumbs up or down with an optional note on an assistant answer
-- (target message:<id>) or an agent run (target run:<id>). One row per person (or credential) and target; a new rating
-- replaces the old one. src/ai/evals/feedback.ts; docs/guides/ai-evals.md#feedback.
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

-- AI evals (TES-551 M5): small test cases of a custom agent that run as dry runs on the real model, with
-- deterministic checks first and an opt-in LLM judge. src/ai/evals/; docs/guides/ai-evals.md.
--
-- ai_eval_cases: input JSON { task, input?, dataset? }; checks JSON [{ kind, … }] (src/ai/evals/model.ts).
-- source_run_id: the run it was made from ("Turn into an eval case").
CREATE TABLE ai_eval_cases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  input TEXT NOT NULL,
  checks TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  source_run_id TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ai_eval_cases_project ON ai_eval_cases (project_id, agent_id);

-- ai_eval_runs: one run of a set of cases. variants JSON ["current"] or ["current", "draft"] (the instruction editor
-- compares the saved instruction with an edited draft; draft JSON { instructionId, level, slug, chars, hash }, never
-- the text). results JSON [{ caseId, variant, runId, status, pass, checks: [{ kind, pass, detail }], costUsd }].
-- status: running (a process works on it; lease_until), succeeded, failed, cancelled. A run whose lease ran out while
-- running (a crashed process) is marked failed.
CREATE TABLE ai_eval_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled')),
  variants TEXT NOT NULL,
  draft TEXT,
  judge INTEGER NOT NULL DEFAULT 0,
  case_ids TEXT NOT NULL,
  results TEXT,
  summary TEXT,
  prefix_version TEXT,
  model TEXT,
  estimate_usd DOUBLE PRECISION,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  started_by TEXT NOT NULL,
  lease_until TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX ai_eval_runs_project ON ai_eval_runs (project_id, created_at);

-- The signed requests an incoming hook has accepted, by the digest the server computed (hashed), so a captured request
-- never counts twice: also after its run is pruned, and also when the trigger filter refused it (it may still have
-- woken waiting runs). Rows are kept 90 days and go when the signing secret changes (old signatures stop matching then)
-- or with the automation; `run_id` is the run the request started, if any.
CREATE TABLE automation_hook_seen (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  run_id TEXT,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (project_id, automation_id, digest)
);
CREATE INDEX automation_hook_seen_age ON automation_hook_seen (project_id, automation_id, seen_at);

-- Real-time collaboration (TES-434): who has a document open, and in which field (src/live/presence.ts;
-- docs/guides/collaboration.md).
--
-- One row per document and session: a Studio tab (its random session id) of a principal (`user:<id>`, `token:<id>`, …;
-- the session is scoped to it, so a guessed session id never touches someone else's row), or an agent that just wrote
-- (`kind` agent, a short expiry). `author` is the user or token id the name is read from when the list is shown;
-- `label` the agent's name. Rows past `expires_at` are ignored and swept; a closed live stream removes its session's
-- rows. Presence is ephemeral: nothing here is history, and the rows go with their project and dataset.
CREATE TABLE presence (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  session TEXT NOT NULL,
  document_type TEXT NOT NULL,
  path TEXT,
  state TEXT NOT NULL,
  kind TEXT NOT NULL,
  author TEXT NOT NULL,
  label TEXT,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  -- Remote carets and selections (TES-434 leftovers): where a person's caret or selection is inside a
  -- Portable Text field, so the others see it in their editor (src/live/presence.ts; docs/guides/collaboration.md).
  --
  -- JSON text { "anchor": { "block", "child"?, "offset" }, "focus": { … } }: block and span keys and an offset, so it
  -- survives edits elsewhere in the text. Set only with a path (the Portable Text field); NULL otherwise. Validated and
  -- capped by the heartbeat; never history, gone with the row.
  selection TEXT,
  PRIMARY KEY (project_id, dataset_id, document_id, principal, session)
);
CREATE INDEX presence_dataset ON presence (dataset_id, expires_at);
CREATE INDEX presence_principal ON presence (principal, session);

-- New sign-in notices: the devices and networks each account has signed in from, so a sign-in from a new
-- one sends the person a security notice (src/auth/new-sign-in.ts; docs/reference/emails.md § New sign-in).
--
-- One row per account and device (browser family and operating system) or network (an IPv4 /24, an IPv6 /48). The
-- key is an HMAC of that value with a key of this server, never the address itself. notified_at (device rows): the
-- last notice for that device, so one device mails at most once a day. Rows not seen for 400 days are deleted by the
-- session cleanup job; the rows go with their account.
CREATE TABLE sign_in_devices (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('device','network')),
  key_hash TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  notified_at TEXT,
  PRIMARY KEY (user_id, kind, key_hash)
);
CREATE INDEX sign_in_devices_seen ON sign_in_devices(last_seen_at);

-- Client details (TES-700): what the optional client_details module records about the client of a form
-- submission, an activity entry made in a request, a session or the last use of a token (src/client-details/).
--
-- One row per record: kind submission (ref "<dataset id>:<document id>"), activity (ref the event id), session (ref
-- the session's public id) or token (ref "api:<token id>" or "personal:<credential id>"). ip is never the full
-- address: a keyed hash or the address without its last IPv4 octet or last 80 IPv6 bits, as the settings say.
-- browser, os and device come from the user agent, country from a trusted proxy's geo header or SEPARE_GEOIP_DB,
-- screen ("<width>x<height>") from the website. expires_at: the retention job deletes the row after it; rows go with
-- their project, organization or account.
CREATE TABLE client_details (
  kind TEXT NOT NULL CHECK (kind IN ('submission','activity','session','token')),
  ref TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT,
  browser TEXT,
  os TEXT,
  device TEXT,
  country TEXT,
  screen TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
);
CREATE INDEX client_details_expires ON client_details(expires_at);
CREATE INDEX client_details_project ON client_details(project_id);
CREATE INDEX client_details_user ON client_details(user_id);

-- Organization agent templates (TES-551 M6). An
-- organization's administrators define custom agents its projects can copy (src/ai/agent-templates.ts). data: the agent
-- fields a copy takes (JSON: icon, role, tools, autonomy, requireApproval, budget, limits, instructions).
-- instructions_locked: the copies' instructions are binding (the M1 lock rule): a project cannot change, replace or
-- delete them while the template exists and stays locked; it takes the template's newer text with "update from
-- template". ai_agents.template: where a copy came from (JSON: templateId, organizationId, slug, version), NULL for an
-- agent made in the project.
CREATE TABLE ai_agent_templates (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  instructions_locked BIGINT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 1,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, slug)
);

-- Preview links (TES-561): a document's draft or a content release, shared with someone who has no account. The link
-- opens a read-only page on this server (GET /preview/<token>); the optional preview_links module (src/preview-links/).
--
-- One row per link. target_kind is "document" (target_id: the base document id, target_type: its type) or "release"
-- (target_id: the release id); target_title is the title when the link was made, for lists. destination is where the
-- link opens: "cms" (this server's page), the only value now. Both are checked in code, not by a CHECK, so a new value
-- needs no table rebuild.
-- The secret of the URL is stored as a SHA-256 hash (token_hash, the lookup key). token_sealed is the same secret
-- encrypted with the server's key (src/lib/secrets.ts), so a member who may share can copy the link again; NULL on a
-- server without SEPARE_SECRET_KEY, where the link is shown once.
-- read_scope is the JSON type scope of the creator when the link was made (null: every type): the link never shows a
-- referenced document outside it. created_by is the author id (a user or a token), created_by_user the person behind
-- it (no foreign key: a link whose person is gone must stop working, not lose its), created_by_name the name
-- shown in lists. expires_at is mandatory. revoked_reason is "revoked" (a member) or "target_deleted". Opens are
-- counted on the row (last_opened_at, open_count). Rows go with their project; the maintenance job deletes expired and
-- revoked rows after the project's retention.
CREATE TABLE preview_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_type TEXT,
  target_title TEXT NOT NULL DEFAULT '',
  destination TEXT NOT NULL DEFAULT 'cms',
  token_hash TEXT NOT NULL UNIQUE,
  token_sealed TEXT,
  label TEXT NOT NULL DEFAULT '',
  read_scope TEXT NOT NULL DEFAULT 'null',
  created_by TEXT NOT NULL,
  created_by_user TEXT,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  revoked_reason TEXT,
  last_opened_at TEXT,
  open_count BIGINT NOT NULL DEFAULT 0
);
-- The links of one document or release, and (by its prefix) of one project. A project holds at most a few thousand
-- rows (PREVIEW_LINK_LIMITS.perProject), so the project list and the maintenance job need no index of their own.
CREATE INDEX preview_links_target ON preview_links (project_id, dataset, target_kind, target_id);

-- The security log (TES-767, src/security/): every sign-in attempt and its outcome, attempts for addresses without an
-- account (the activity log is keyed to a user and cannot hold them), and, while the firewall module is on, the
-- security-related traffic (firewall decisions, probes of secret paths, refused requests, bans). It keeps the full
-- client address, because blocking needs it, for a short retention (Server admin › Sign-ins › Settings, default 7
-- days), deleted every hour. Bursts of the same anonymous event from one client fold into one row (`count`, `last_ts`).
-- `ip_hex` is the address as 32 hex digits (IPv4 as IPv4-mapped IPv6), so a CIDR range is one index range.
CREATE TABLE security_events (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  last_ts TEXT NOT NULL,
  count BIGINT NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,
  action TEXT NOT NULL,
  hit TEXT NOT NULL,
  result TEXT,
  method TEXT,
  factor TEXT,
  user_id TEXT,
  identifier TEXT,
  ip TEXT,
  ip_hex TEXT,
  country TEXT,
  user_agent TEXT,
  ua_class TEXT,
  http_method TEXT,
  path TEXT,
  status BIGINT,
  rule TEXT,
  scope TEXT,
  request_id TEXT,
  session_id TEXT,
  audit_id TEXT,
  details TEXT
);
CREATE INDEX security_events_ts ON security_events(ts DESC, id DESC);
CREATE INDEX security_events_kind_ts ON security_events(kind, ts DESC);
CREATE INDEX security_events_ip ON security_events(ip_hex, ts);
CREATE INDEX security_events_identifier ON security_events(identifier, ts) WHERE identifier IS NOT NULL;
CREATE INDEX security_events_user ON security_events(user_id, ts) WHERE user_id IS NOT NULL;

-- Attachments of the Studio assistant (TES-770): an image, a PDF or a text file a person attaches to their message.
-- The bytes are a private blob (private/<project>/assistant/<id>.<ext>, private/_instance/assistant/… outside
-- projects; no public route resolves them); this row says whose it is and where it belongs. Only its owner reads it,
-- and it goes with its conversation (deleted, or removed by the AI retention). conversation_id and message_id are NULL
-- while it waits to be sent (such rows are deleted after a day).
CREATE TABLE ai_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT,
  message_id TEXT,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  est_tokens INTEGER NOT NULL DEFAULT 0,
  blob_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_attachments_conversation ON ai_attachments (conversation_id);
CREATE INDEX ai_attachments_owner ON ai_attachments (user_id, created_at);

-- Standing goals of custom AI agents (TES-773, src/ai/goals/): a goal is a plain statement ("every product has a
-- description") with a deterministic check (`spec`: a GROQ-lite filter, the validation, broken references or
-- translations) that finds the documents missing it. A goal is checked on its schedule (`schedule`, the shape of an
-- automation's schedule trigger) and after matching events (`events`; `pending_since` marks one that came), at most
-- once per quarter of an hour, and only while it is on (`enabled`, off by default). This cut is dry run only: a check
-- writes a report (ai_agent_goal_reports) and never content; a person starts the fixes as a run whose changes are
-- proposals. `data` of a report: the documents (capped), the plan, the cost estimate and an error.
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
  updated_at TEXT NOT NULL,
  -- Autonomous work (TES-773): what a standing goal does after a check that found documents missing it: dry_run (a report
  -- only), propose (the agent starts its fixes as proposals) or act (the agent starts its fixes at its own autonomy and
  -- trust levels). act_by: the principal key of whoever set propose or act; the fix runs start as them.
  mode TEXT NOT NULL DEFAULT 'dry_run',
  act_by TEXT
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

-- Passages and file text (TES-763, src/knowledge/passages.ts, src/knowledge/file-text.ts): a derived index, never a
-- second source of truth. A document version (or an uploaded file's text) is split into passages at headings and
-- paragraphs, each with where it comes from: the stored id (`drafts.<id>` for a draft, the asset id for a file), the
-- revision it was cut from, the field path, the heading trail, the page of a file and the character offsets in the
-- field's plain text. `passage_key` is stable while the text it starts with stays (a block's _key, a page and its
-- number): citations point at it. `folded` is the text folded for keyword matching (accents and case).
-- search_files records each file asset's extraction: ok, empty (no text), unsupported, too_large or failed.
-- Both tables are derived (src/store/derived-tables.ts: never copied between engines or kept in backups) and are
-- rebuilt from the documents and files: a passage whose revision is not its document's is cut again when read.
CREATE TABLE search_passages (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  rev TEXT NOT NULL,
  passage_key TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  page BIGINT,
  char_start BIGINT NOT NULL,
  char_end BIGINT NOT NULL,
  text TEXT NOT NULL,
  folded TEXT NOT NULL,
  PRIMARY KEY (dataset_id, source_id, seq)
);

CREATE TABLE search_files (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  sha1 TEXT NOT NULL,
  status TEXT NOT NULL,
  pages BIGINT,
  chars BIGINT NOT NULL DEFAULT 0,
  truncated BIGINT NOT NULL DEFAULT 0,
  error TEXT,
  extracted_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, asset_id)
);

-- Required two-factor authentication (TES-835, src/auth/two-factor-policy.ts): what Separe keeps per person while a
-- policy (instance, organization or project) asks them to set it up. `snoozed_until`: "Remind me tomorrow" in the
-- Studio's prompt (never past the person's deadline); `reminded_at` / `reminded_by`: the last reminder email an
-- administrator sent (Send a reminder), shown in the compliance view and used to send at most one a day.
-- The policies themselves are settings (instance.twoFactor, organization and project settings.twoFactor).
CREATE TABLE two_factor_prompts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  snoozed_until TEXT,
  reminded_at TEXT,
  reminded_by TEXT,
  updated_at TEXT NOT NULL
);

-- The one Inbox (TES-771, src/inbox/): a person's notifications that are not comments, page mentions or notes, and the
-- person's own state of every Inbox item.
--
-- inbox_notifications: one row per person and event (dedupe_key: a retried event or a second reminder never notifies
-- twice). `kind` is a notification kind of src/email/notifications.ts (agents.escalated, automations.failed,
-- review.requested, review.waiting, review.reminder, views.matched, ...). `subject` (JSON): what the row shows and
-- where it leads: { title, text?, path, documentId?, type?, taskId?, runId?, agentId?, automationId?, viewId? }; it is
-- checked again against the person's access when the Inbox lists it. `actor`: who caused it, as "<kind>:<id>".
CREATE TABLE inbox_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  actor TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE UNIQUE INDEX inbox_notifications_one ON inbox_notifications (user_id, project_id, dedupe_key);
CREATE INDEX inbox_notifications_user ON inbox_notifications (user_id, project_id, created_at);

-- inbox_state: a person's snooze and done of any Inbox item, keyed by the item's id (a task id such as aiprop:..., or a
-- notification id of any source: cnt_..., mnt_..., inb_..., a note notice). A snoozed item comes back at
-- `snoozed_until`; a done update leaves the Inbox (it stays in the source's own list). Rows of decided tasks and
-- deleted notifications are removed by the Inbox job after 30 days.
CREATE TABLE inbox_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  snoozed_until TEXT,
  done_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, item_id)
);

-- Approval rules (TES-771, src/inbox/rules.ts): the approvals a task has collected while a rule asks for more than one
-- person. One row per task and person; the task is decided when the last approval the rule asks for comes in, and the
-- rows go when the task is decided or rejected. `task_id` is the Tasks id (aiprop:..., review:<dataset>:<id>, ...).
CREATE TABLE task_approvals (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id, user_id)
);

-- Subscriptions to a saved view (TES-771, src/inbox/subscriptions.ts): "Notify me" on a list view (saved_views, kind
-- view) tells the person in the Inbox when a document enters it. `seen` (JSON): the ids that matched at the last check,
-- so only new matches notify.
CREATE TABLE view_subscriptions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  view_id TEXT NOT NULL,
  type TEXT NOT NULL,
  dataset TEXT NOT NULL,
  seen TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, view_id)
);
CREATE INDEX view_subscriptions_project ON view_subscriptions (project_id);

CREATE TABLE ai_run_step_writes (
  run_id TEXT NOT NULL REFERENCES ai_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  project_id TEXT NOT NULL,
  dataset TEXT NOT NULL,
  document_id TEXT NOT NULL,
  doc_type TEXT,
  before TEXT,
  rev TEXT,
  tx TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reverted_at TEXT,
  PRIMARY KEY (run_id, seq, dataset, document_id)
);

-- The notifications module (src/notifications/): admin-defined rules that send chosen activity of the instance, an
-- organization or a project to channels outside Separe. A channel is a destination: a webhook (Google Chat, Slack,
-- Microsoft Teams, Discord or signed JSON), email addresses (through the email pipeline) or SMS numbers (Twilio,
-- Vonage or a generic HTTP gateway). Its credentials and the webhook URL live sealed in `secrets` (src/lib/secrets.ts);
-- `config` has the rest. A rule (`filters`: the activity filter grammar, src/activity/match.ts) names its channels,
-- a message template, a burst window, a per-hour limit and quiet hours. Deliveries are a durable queue
-- (src/lib/queue.ts): one row per message to one channel, `events` the activity ids it carries; rows of one burst
-- share `batch_key` while they wait. A level's rows have organization_id or project_id set (both null: the instance).
CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('slack','teams','discord','google_chat','webhook','email','sms')),
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  enabled BIGINT NOT NULL DEFAULT 1,
  paused_at TEXT,
  paused_reason TEXT,
  consecutive_failures BIGINT NOT NULL DEFAULT 0,
  last_sent_at TEXT,
  last_failed_at TEXT,
  last_error TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX notification_channels_project ON notification_channels (project_id);
CREATE INDEX notification_channels_organization ON notification_channels (organization_id);

CREATE TABLE notification_rules (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enabled BIGINT NOT NULL DEFAULT 1,
  filters TEXT NOT NULL DEFAULT '{}',
  channels TEXT NOT NULL DEFAULT '[]',
  template TEXT,
  batch_seconds BIGINT NOT NULL DEFAULT 0,
  max_per_hour BIGINT,
  quiet_hours TEXT,
  include_private BIGINT NOT NULL DEFAULT 0,
  last_matched_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX notification_rules_project ON notification_rules (project_id);
CREATE INDEX notification_rules_organization ON notification_rules (organization_id);

CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  rule_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','sent','failed','skipped')),
  batch_key TEXT,
  events TEXT NOT NULL DEFAULT '[]',
  event_count BIGINT NOT NULL DEFAULT 1,
  message TEXT NOT NULL,
  test BIGINT NOT NULL DEFAULT 0,
  units BIGINT NOT NULL DEFAULT 0,
  progress TEXT,
  attempts BIGINT NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until BIGINT,
  last_status BIGINT,
  last_error TEXT,
  last_response TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX notification_deliveries_due ON notification_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX notification_deliveries_channel ON notification_deliveries (channel_id, created_at);
CREATE INDEX notification_deliveries_rule ON notification_deliveries (rule_id, created_at);
CREATE INDEX notification_deliveries_batch ON notification_deliveries (batch_key) WHERE status = 'pending';
CREATE INDEX notification_deliveries_created ON notification_deliveries (created_at);

-- Restricted documents (TES-556, src/sharing/): a document shared with chosen people only. A row in
-- restricted_documents restricts the document (by base id, every version, its history and the Trash; pages below it
-- inherit the restriction); document_access lists the people who may open it and their level. Project admins always
-- read restricted documents. The restriction outlives its people: removing the last person keeps the document
-- restricted (to admins). Both tables are in the read cache (src/store/read-cache.ts TRACKED_TABLES).
CREATE TABLE restricted_documents (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  restricted_by TEXT,
  created_at TEXT NOT NULL,
  -- Locked documents (TES-852, src/sharing/): the general access of a document with a list, for everyone in the project
  -- who is not on it. 'none': restricted, only its people and project admins read it (the behaviour of 080). 'view' or
  -- 'comment': everyone reads it by their role (and comments with 'comment'), but only its people with edit or full, and
  -- project admins, change it: the document is locked. Rows of 080 keep 'none'. The table is in the read cache
  -- (src/store/read-cache.ts TRACKED_TABLES).
  general_access TEXT NOT NULL DEFAULT 'none' CHECK (general_access IN ('none','view','comment')),
  PRIMARY KEY (dataset_id, doc_id)
);
CREATE INDEX restricted_documents_project ON restricted_documents (project_id);

CREATE TABLE document_access (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('view','comment','edit','full')),
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, doc_id, user_id)
);
CREATE INDEX document_access_project ON document_access (project_id);
CREATE INDEX document_access_user ON document_access (user_id);

-- Chat channels (TES-833, the `chat` module, src/chat/): people talk to Separe from a team chat (Google Chat first).
--
-- chat_connections: a chat app connected to a project (owner columns as notification_channels: a project's rows have
-- project_id; organization-level apps come later). platform names the adapter (google_chat; slack and teams later, so
-- no CHECK: the code checks it). config holds what is not secret (the Cloud project number, the service account's
-- email); secrets the sealed key (src/lib/secrets.ts). dataset: where the assistant works. shared_spaces: answer in
-- spaces with more people (off: direct messages only). The rest is the connection's state for the Studio.
-- chat_links: a person's verified chat account, per platform workspace (instance-wide: one link serves every project the
-- person may access). platform_user_id is the platform's stable id (Google Chat users/…), never a name or an email.
-- chat_link_codes: one-time codes a person sends to the app ("link <code>"), stored as their SHA-256.
-- chat_threads: one assistant conversation per connection, chat thread and person; the newest direct-message thread
-- of a person is where approvals and notices go.
-- chat_events: the durable inbound queue (src/lib/queue.ts): one row per platform message, unique per connection, so a
-- retried delivery is answered once and an answer survives a restart after the webhook returned. payload is cleared
-- when the row is finished.
CREATE TABLE chat_connections (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  dataset TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  enabled BIGINT NOT NULL DEFAULT 1,
  shared_spaces BIGINT NOT NULL DEFAULT 0,
  last_event_at TEXT,
  last_sent_at TEXT,
  last_failed_at TEXT,
  last_error TEXT,
  consecutive_failures BIGINT NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX chat_connections_project ON chat_connections (project_id);

CREATE TABLE chat_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workspace TEXT NOT NULL DEFAULT '',
  platform_user_id TEXT NOT NULL,
  display_name TEXT,
  connection_id TEXT,
  linked_at TEXT NOT NULL,
  last_used_at TEXT,
  UNIQUE (platform, workspace, platform_user_id)
);
CREATE INDEX chat_links_user ON chat_links (user_id);

CREATE TABLE chat_link_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX chat_link_codes_user ON chat_link_codes (user_id);

CREATE TABLE chat_threads (
  connection_id TEXT NOT NULL REFERENCES chat_connections(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direct BIGINT NOT NULL DEFAULT 0,
  conversation_id TEXT,
  last_bot_message TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, thread_id, user_id)
);
CREATE INDEX chat_threads_user ON chat_threads (user_id, connection_id, direct);

CREATE TABLE chat_events (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES chat_connections(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','done','failed','skipped')),
  attempts BIGINT NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until BIGINT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (connection_id, message_id)
);
CREATE INDEX chat_events_due ON chat_events (next_attempt_at) WHERE status = 'pending';

-- TES-819: the digests module (src/digest/): digests an administrator defines for a project or an organization.
-- A digest's `definition` (JSON: sections, recipients, schedule, skipWhenEmpty; src/digest/definition.ts) is rendered
-- for each recipient with their own access at every run. `next_run_at` is the next due time (null while disabled);
-- `lease_until` (epoch ms) holds a run while one process renders it. A run is one row per digest and cut-off: the
-- unique key makes exactly one process send it. A delivery is one row per run and recipient (sent, or skipped and
-- why); a person's last sent delivery of a digest starts their next period. A subscription is a person's own choice:
-- `subscribed` to a digest people opt in to, or `unsubscribed` from any digest (an administrator cannot undo it).
-- The personal daily digest keeps notification_digest (src/digest/personal.ts) and needs none of these.
CREATE TABLE digests (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  definition TEXT NOT NULL DEFAULT '{}',
  enabled BIGINT NOT NULL DEFAULT 1,
  revision BIGINT NOT NULL DEFAULT 1,
  next_run_at TEXT,
  lease_until BIGINT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX digests_project ON digests (project_id);
CREATE INDEX digests_organization ON digests (organization_id);
CREATE INDEX digests_due ON digests (next_run_at) WHERE enabled = 1;

CREATE TABLE digest_runs (
  id TEXT PRIMARY KEY,
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  cutoff TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('scheduled','manual')),
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  recipients BIGINT NOT NULL DEFAULT 0,
  sent BIGINT NOT NULL DEFAULT 0,
  skipped BIGINT NOT NULL DEFAULT 0,
  failed BIGINT NOT NULL DEFAULT 0,
  ai_calls BIGINT NOT NULL DEFAULT 0,
  ai_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  UNIQUE (digest_id, cutoff)
);
CREATE INDEX digest_runs_started ON digest_runs (digest_id, started_at);

CREATE TABLE digest_deliveries (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES digest_runs(id) ON DELETE CASCADE,
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  period_from TEXT,
  period_to TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent','skipped_empty','opted_out','unreachable','failed')),
  email_message_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  -- TES-819: a digest's channel targets and its AI summary in the history (src/digest/).
  -- A delivery row is a person's copy (target NULL) or a target's (target = its key, `channel:<id>` or
  -- `chat:<connection>:<space>`, also stored in user_id so the target's period starts at its last sent copy). `summary`
  -- is what became of the copy's AI summary: NULL (none asked), `written`, or the plain line the copy carried instead.
  -- A run counts its AI calls and their cost (one call per distinct copy).
  target TEXT,
  summary TEXT
);
CREATE INDEX digest_deliveries_last ON digest_deliveries (digest_id, user_id, period_to);
CREATE INDEX digest_deliveries_run ON digest_deliveries (run_id);
CREATE INDEX digest_deliveries_created ON digest_deliveries (created_at);

CREATE TABLE digest_subscriptions (
  digest_id TEXT NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('subscribed','unsubscribed')),
  at TEXT NOT NULL,
  PRIMARY KEY (digest_id, user_id)
);
CREATE INDEX digest_subscriptions_user ON digest_subscriptions (user_id);

-- TES-925: the organization backup policy (src/backups/organization.ts). An organization administrator sets the backups of
-- all the organization's projects once. An organization without a row, or with enabled = 0, backs up nothing itself.
--   organization_backup_policies  the schedule (cron, UTC), the targets ("local" or ids of organization_backup_targets),
--                                 the retention, the projects left out ([{ projectId, reason }]) and the last alert sent.
--   organization_backup_targets   where the projects write, each under projects/<project id>/. `secrets` are sealed with
--                                 SEPARE_SECRET_KEY, as in backup_targets.
--   organization_backup_state     per project: its next slot, the last run and the last success. A row belongs to the
--                                 organization the project was in when it was made; the scheduler replaces it after a move.
CREATE TABLE organization_backup_policies (
  organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled BIGINT NOT NULL DEFAULT 0,
  cron TEXT NOT NULL,
  targets TEXT NOT NULL DEFAULT '[]',
  retention TEXT NOT NULL DEFAULT '{}',
  left_out TEXT NOT NULL DEFAULT '[]',
  last_alert_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE organization_backup_targets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL,
  secrets TEXT NOT NULL DEFAULT '{}',
  encrypt BIGINT NOT NULL DEFAULT 0,
  last_test TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, name)
);

CREATE TABLE organization_backup_state (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  since TEXT NOT NULL,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  last_snapshot_id TEXT,
  last_success_at TEXT,
  alerted_at TEXT
);
CREATE INDEX idx_organization_backup_state_due ON organization_backup_state(next_run_at);
CREATE INDEX idx_organization_backup_state_org ON organization_backup_state(organization_id);

-- TES-890: the approvals a held agent call outside projects has collected while a rule of the organization or the server
-- asks for more than one person (src/inbox/rules.ts). A project's tasks keep theirs in task_approvals. One row per
-- request and person; the rows go with the request.
CREATE TABLE agent_call_approvals (
  approval_id TEXT NOT NULL REFERENCES agent_approvals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_id TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (approval_id, user_id)
);

-- TES-892: the plugin `ai-assets` keeps image generation; alt text, tags and focal points are the core's.
--   - asset_ai_tags: images waiting for AI tags after an upload, and the tags suggested for an editor (src/media/ai-tags.ts).
--   - the plugin's project options uploadTags, maxTags and maxAutoTagsPerDay become settings.media.aiTags (onUpload, max,
--     perDay). Tagging on upload stays on only where it ran: the plugin is on for the project at every level, and it is
--     installed in Server admin or tagged an upload in the last 14 days (a plugin of the config file leaves no other trace).
--   - tags that wait for an editor move; the plugin's waiting tag jobs become waiting images; perLocaleAltText goes.
--   - the plugin's three tools for this are gone: out of the policies of tokens and OAuth codes, AI agents and templates.
CREATE TABLE asset_ai_tags (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'done')),
  tags TEXT NOT NULL, -- JSON array: what an editor has not added or dismissed yet
  model TEXT,
  run_as TEXT, -- JSON: the uploader, while the image waits (src/plugins/jobs.ts RunAs)
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until BIGINT, -- epoch ms (src/lib/queue.ts)
  tagged_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (dataset_id, asset_id)
);
CREATE INDEX asset_ai_tags_due ON asset_ai_tags (status, next_attempt_at);
CREATE INDEX asset_ai_tags_day ON asset_ai_tags (project_id, tagged_at);

-- TES-584: reviews of documents before they go live (src/inbox/document-reviews.ts). A row is one request (or one
-- recorded approval or exception) for exactly one content of a document: content_key is the hash of the draft, or of the
-- version in a release (release_id), and published_key the hash of what went live from it. Any later change of the draft
-- closes the row (state changed) and asks again. authors: the people who changed that content (they do not approve it);
-- approved_by: [{ id, at, comment }]; exception_by and exception_reason: an administrator published without the approval.
-- release_documents.editors: the people who changed a release version, as JSON (NULL: only created_by is known).
CREATE TABLE document_reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  release_id TEXT,
  doc_type TEXT NOT NULL,
  title TEXT,
  content_key TEXT NOT NULL,
  published_key TEXT,
  rev TEXT,
  state TEXT NOT NULL CHECK (state IN ('open','approved','rejected','changed','published','cancelled')),
  requested_by TEXT NOT NULL,
  requested_kind TEXT NOT NULL,
  requested_label TEXT NOT NULL,
  note TEXT,
  authors TEXT NOT NULL,
  approved_by TEXT,
  exception_by TEXT,
  exception_reason TEXT,
  decided_by TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  -- TES-973: what a document review lets happen: 'publish' (the draft goes live), 'unpublish' or 'delete' (the published
  -- version is taken down; content_key is then the hash of the published version, src/inbox/document-reviews.ts).
  action TEXT NOT NULL DEFAULT 'publish'
);
CREATE INDEX document_reviews_document ON document_reviews (dataset_id, document_id, created_at);
CREATE INDEX document_reviews_state ON document_reviews (project_id, state, created_at);
CREATE INDEX document_reviews_live ON document_reviews (dataset_id, state);

-- TES-935: what a person's review of an agent's draft settled (src/ai/content-reviews.ts): one row per write whose text
-- a signed-in person approved at exactly the revision they saw. The origin judge (src/ai/content-origin.ts) counts such
-- a write as the members' own. Written by the draft review only, never by an import, a copy or a request's content.
CREATE TABLE content_reviews (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  rev TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, document_id, transaction_id)
);
CREATE INDEX content_reviews_user ON content_reviews(user_id);

-- TES-925: the snapshots of projects that were deleted for good and whose files are still stored (src/backups/kept.ts).
-- One row per snapshot and target. The rows are written in the step that begins the final deletion, so they do not
-- depend on the activity log, and nothing references another table: a row outlives its project, its target and its
-- organization, and goes only when the files are gone or a person takes it off the list.
--   organization_id     who sees it and may delete it: the project's organization, or the owner of the target when the
--                       project had moved away from it (moved = 1). NULL: no record says it (instance admins only).
--   own_target          the project's own target as it was stored (its secrets sealed), only while a person's delete of
--                       these files waits to be done: the target's row went with the project.
--   summary             as snapshots.summary.
--   expires_at          when its retention ends. NULL: no retention applies to it, a person deletes it.
--   requested_at        a person asked for its delete; the hourly job goes on until it is done.
--   removed_at          all its files were deleted, and the clean-up of the files several snapshots share is left. Without
--                       it, finding no files is an error (an unmounted disk, another bucket) and the row stays.
--   checked_at, error   when the server last looked or tried, and what was wrong then.
CREATE TABLE kept_snapshots (
  project_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  id TEXT NOT NULL,
  organization_id TEXT,
  moved BIGINT NOT NULL DEFAULT 0,
  project_name TEXT NOT NULL,
  project_deleted_at TEXT,
  target_name TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  own_target TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT,
  requested_at TEXT,
  removed_at TEXT,
  checked_at TEXT,
  error TEXT,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (project_id, target_id, id)
);
CREATE INDEX idx_kept_snapshots_org ON kept_snapshots(organization_id);
CREATE INDEX idx_kept_snapshots_expires ON kept_snapshots(expires_at);

-- The search index part of a content commit (src/search/postgres.ts replace): sent with the commit's own statements,
-- so a commit waits for no round trip of its own. The stored rows' words leave search_terms (a word at 0 is removed),
-- the rows are replaced and the new rows' words counted. A failure must not fail the content write: the block rolls
-- back to its start, the documents' rows are marked stale and the index generation moves on, so the next search
-- compares the index with the documents and repairs it. The INSERT INTO search_docs is INSERT_DOCS of postgres.ts.
CREATE FUNCTION separe_search_replace(p_dataset TEXT, p_ids JSONB, p_docs JSONB, p_text JSONB, p_terms JSONB) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    INSERT INTO search_terms (dataset_id, term, total, public)
      SELECT p_dataset, j.value, -COUNT(*), -SUM(d.pub) FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang
        CROSS JOIN LATERAL jsonb_array_elements_text(t.words::jsonb) AS j(value)
        WHERE d.dataset_id = p_dataset AND d.id IN (SELECT jsonb_array_elements_text(p_ids)) GROUP BY j.value
      ON CONFLICT (dataset_id, term) DO UPDATE SET total = search_terms.total + excluded.total, public = search_terms.public + excluded.public;
    DELETE FROM search_terms WHERE dataset_id = p_dataset AND total <= 0 AND term IN (
      SELECT j.value FROM search_docs d JOIN search_text t ON t.dataset_id = d.dataset_id AND t.id = d.id AND t.lang = d.lang
        CROSS JOIN LATERAL jsonb_array_elements_text(t.words::jsonb) AS j(value)
        WHERE d.dataset_id = p_dataset AND d.id IN (SELECT jsonb_array_elements_text(p_ids)));
    DELETE FROM search_docs WHERE dataset_id = p_dataset AND id IN (SELECT jsonb_array_elements_text(p_ids));
    INSERT INTO search_docs (dataset_id, id, lang, base_id, is_draft, type, private, pub, sites, terms, title, rev, updated_at, config, grams, tsv)
      SELECT p_dataset, r.id, r.lang, r.base, r.draft, r.type, r.private, r.pub, r.sites, r.terms, r.title, r.rev, r.updated, r.config,
        concat_ws(chr(10), NULLIF(COALESCE(r.fa, r.a), ''), NULLIF(COALESCE(r.fb, r.b), ''), NULLIF(COALESCE(r.fc, r.c), '')),
        setweight(to_tsvector(r.config::regconfig, COALESCE(r.va, r.a, '')), 'A') || setweight(to_tsvector('simple', COALESCE(r.fa, r.va, r.a, '')), 'A') ||
        setweight(to_tsvector(r.config::regconfig, COALESCE(r.vb, r.b, '')), 'B') || setweight(to_tsvector('simple', COALESCE(r.fb, r.vb, r.b, '')), 'B') ||
        setweight(to_tsvector(r.config::regconfig, COALESCE(r.vc, r.c, '')), 'C') || setweight(to_tsvector('simple', COALESCE(r.fc, r.vc, r.c, '')), 'C') ||
        setweight(to_tsvector(r.config::regconfig, COALESCE(r.vd, r.d, '')), 'D') || setweight(to_tsvector('simple', COALESCE(r.fd, r.vd, r.d, '')), 'D')
      FROM jsonb_to_recordset(p_docs) AS r(id text, lang text, base text, draft bigint, type text, private bigint, pub bigint, sites text, terms text, title text, rev text, updated text,
        config text, a text, b text, c text, d text, fa text, fb text, fc text, fd text, va text, vb text, vc text, vd text);
    INSERT INTO search_text (dataset_id, id, lang, fields, words)
      SELECT p_dataset, r.id, r.lang, r.fields, r.words FROM jsonb_to_recordset(p_text) AS r(id text, lang text, fields text, words text);
    INSERT INTO search_terms (dataset_id, term, total, public)
      SELECT p_dataset, j.term, j.total, j.public FROM jsonb_to_recordset(p_terms) AS j(term text, total bigint, public bigint)
      ON CONFLICT (dataset_id, term) DO UPDATE SET total = search_terms.total + excluded.total, public = search_terms.public + excluded.public;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'separe: the search index write of dataset % failed (%): the next search repairs it', p_dataset, SQLERRM;
    UPDATE search_docs SET rev = '~stale' WHERE dataset_id = p_dataset AND id IN (SELECT jsonb_array_elements_text(p_ids));
    INSERT INTO search_state (dataset_id, generation) VALUES (p_dataset, 1) ON CONFLICT (dataset_id) DO UPDATE SET generation = search_state.generation + 1;
  END;
END
$$;

-- Document mirrors follow other processes' writes. A server answers content reads from an in-memory mirror
-- of each dataset; a commit by another process (the server CLI in local mode, a second server during a deploy) went
-- unseen, and an edit then built a draft from the stale copy. Every content commit inserts one row into transactions,
-- so a row there is the signal: NOTIFY separe_documents with "<schema> t <dataset id>". Each server's connection
-- LISTENs, ignores its own connection's notifications (by backend pid) and drops the mirrors of the datasets named
-- (src/store/document-changes.ts). A move of a dataset's public content version (the ETag of public reads, cached by
-- the read cache, whose trigger skips that column) sends "<schema> v <dataset id>". pg_notify folds equal payloads of
-- one transaction into one notification.
--
-- separe_assert_revisions: a commit checks, inside its transaction and under the write lock, that the documents it
-- writes still have the revisions its mirror held ({"id": "rev" or null for absent}); the first that differs raises
-- SQLSTATE SP409 and nothing is written (src/store/sqlite/content-store.ts answers 409 revision_mismatch).
CREATE FUNCTION separe_notify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' t ' || NEW.dataset_id);
  RETURN NULL;
END $$;

CREATE FUNCTION separe_notify_content_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' v ' || NEW.id);
  RETURN NULL;
END $$;

CREATE FUNCTION separe_assert_revisions(ds TEXT, expected TEXT) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE stale TEXT;
BEGIN
  SELECT e.key INTO stale FROM json_each_text(expected::json) AS e
    LEFT JOIN documents AS d ON d.dataset_id = ds AND d.id = e.key
    WHERE d.rev IS DISTINCT FROM e.value LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'separe_stale_document %', stale USING ERRCODE = 'SP409';
  END IF;
  RETURN 0;
END $$;

CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON meta FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON users FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organizations FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organization_members FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON projects FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, name, visibility, frozen OR TRUNCATE ON datasets FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON roles FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON memberships FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON cors_origins FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, label, description, scope, token_hash, organizations, types, allowed_ips, rate_limit, expires_at, revoked_at OR TRUNCATE ON instance_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON schema_versions FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON translation_settings FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON webhooks FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF enabled, active_version, trigger_type OR TRUNCATE ON automations FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR TRUNCATE ON automation_waits FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON firewall_settings FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organization_roles FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, label, token_hash, token_prefix, permissions, datasets, created_by, created_at, expires_at, rate_limit, types, agent_policy, origin, role, agent_id, acts_as_agent_id OR TRUNCATE ON api_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, user_id, kind, label, token_hash, token_prefix, permissions, projects, datasets, types, agent_policy, rate_limit, created_at, expires_at, project_datasets, organization_id, org_scope OR TRUNCATE ON personal_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, organization_id, label, role, token_hash, token_prefix, created_by, created_at, expires_at, agent_policy, rate_limit OR TRUNCATE ON organization_tokens FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, client_id, user_id, project_id, api_token_id, personal_token_id, resource, created_at OR TRUNCATE ON oauth_grants FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id, secret_hash, name, redirect_uris, grant_types, auth_method, scope, client_uri, logo_uri, software_id, software_version, source, registered_ip, created_at, updated_at OR TRUNCATE ON oauth_clients FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id_hash, user_id, csrf_token, created_at, ip, user_agent, remember, step_up_until OR TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_documents AFTER INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION separe_notify_transaction();
CREATE TRIGGER separe_content_version AFTER UPDATE OF content_version ON datasets FOR EACH ROW EXECUTE FUNCTION separe_notify_content_version();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON restricted_documents FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON document_access FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
-- Whether a dataset has a live review is cached (src/store/read-cache.ts): a change of it reaches every process.
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF dataset_id, state OR TRUNCATE ON document_reviews FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
