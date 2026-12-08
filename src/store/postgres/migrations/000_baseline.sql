-- The schema of the admin database on Postgres: the migrations up to 0.140.0, squashed on 2026-12-08
-- by scripts/squash-migrations.mjs. The files it folds in, with the schema checksum after each, are in
-- squashed/0.140.0/. Frozen once released: never edit this file. A schema change is the next free NNN_<topic>.sql
-- with the same name in both directories (AGENTS.md hard rule 6, CONTRIBUTING § Database migrations).

-- ====================================================================================================================
-- 000_baseline.sql
-- ====================================================================================================================

-- The schema of the admin database on Postgres, in one file (TES-517 C9). Its twin is
-- src/store/sqlite/migrations/000_baseline.sql: the same tables, columns and indexes, in the same order.
--
-- Frozen at 0.84.0: never edit this file. A schema change is a new file 001_<topic>.sql, 002_<topic>.sql, … with the
-- same name in both directories (AGENTS.md hard rule 6, CONTRIBUTING § Database migrations).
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

-- Read cache: every statement that changes a cached table sends NOTIFY tessera_changes with the schema name, so a
-- Separe process drops its cached projects, tokens, sessions and settings when another process (the CLI, a second
-- server during a deploy) changes them. Statement-level, so a bulk update notifies once. A trigger that names columns
-- skips the ones every request or commit writes (datasets.content_version, instance_tokens.last_used_at). The tables
-- with the trigger are TRACKED_TABLES in src/store/read-cache.ts (test/read-cache.test.ts compares them).
CREATE FUNCTION tessera_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tessera_changes', TG_TABLE_SCHEMA);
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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON meta FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  email_verified_at TEXT
);
CREATE UNIQUE INDEX users_email ON users(lower(email));
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON users FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  remember INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organizations FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();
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
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX organization_members_user ON organization_members(user_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organization_members FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organization_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  organization_id TEXT NOT NULL REFERENCES organizations(id)
);
CREATE INDEX projects_organization ON projects(organization_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON projects FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, name, visibility, frozen OR TRUNCATE ON datasets FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON roles FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

CREATE TABLE memberships (
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','developer','editor','contributor','viewer')),
  created_at TEXT NOT NULL,
  role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON memberships FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  organization_role TEXT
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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON cors_origins FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  role TEXT
);
CREATE INDEX api_tokens_project ON api_tokens(project_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON api_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON personal_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, label, description, scope, token_hash, organizations, types, allowed_ips, rate_limit, expires_at, revoked_at OR TRUNCATE ON instance_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON oauth_clients FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON oauth_grants FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON schema_versions FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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

-- dashboard_layouts (TES-518): the widgets of a dashboard, per person (user_id) and the dashboard's default (user_id
-- NULL, set by an admin of its scope). `dashboard` is instance, organization:<id> or project:<id>; organization_id and
-- project_id tie a row to what it belongs to, so deleting the organization, the project or the person deletes it.
-- `widgets` is the JSON list [{ "id", "size", "settings" }] in order; ids the server does not know are kept.
CREATE TABLE dashboard_layouts (
  dashboard TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  widgets TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX dashboard_layouts_key ON dashboard_layouts (dashboard, (COALESCE(user_id, '')));
CREATE INDEX dashboard_layouts_user ON dashboard_layouts (user_id);
CREATE INDEX dashboard_layouts_organization ON dashboard_layouts (organization_id);
CREATE INDEX dashboard_layouts_project ON dashboard_layouts (project_id);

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
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON translation_settings FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  as_user_id TEXT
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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON webhooks FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  PRIMARY KEY (project_id, id)
);
CREATE INDEX automations_enabled ON automations(project_id, enabled);
CREATE INDEX automations_due ON automations(next_fire_at) WHERE enabled = 1;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF enabled, active_version, trigger_type OR TRUNCATE ON automations FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

CREATE TABLE automation_versions (
  project_id TEXT,
  automation_id TEXT,
  version INTEGER,
  definition TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL,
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
  created_at TEXT NOT NULL
);
CREATE INDEX automation_waits_project ON automation_waits(project_id);
CREATE INDEX automation_waits_run ON automation_waits(run_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR TRUNCATE ON automation_waits FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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
  PRIMARY KEY (dataset_id, document_id)
);
CREATE INDEX agent_proposals_project ON agent_proposals(project_id, updated_at DESC);

-- Tool calls held for a human decision ("require approval" in an agent policy).
CREATE TABLE agent_approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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
  expires_at TEXT NOT NULL
);
CREATE INDEX agent_approvals_project ON agent_approvals(project_id, status, created_at DESC);

CREATE TABLE ai_calls (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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
  step_seq INTEGER
);
CREATE INDEX ai_calls_project_ts ON ai_calls(project_id, ts DESC);
CREATE INDEX ai_calls_ts ON ai_calls(ts);
CREATE INDEX ai_calls_conversation ON ai_calls(conversation_id);
CREATE INDEX ai_calls_run ON ai_calls(run_id);

-- The request and the response of a call (system prompt, messages, tool definitions, the output, tool calls, stop
-- reason, raw usage), JSON capped at 256 KB with a truncation marker. Secrets never: images are logged as their type
-- and size, keys and auth headers are never part of a request body. Readable by project and instance admins only.
CREATE TABLE ai_call_bodies (
  call_id TEXT PRIMARY KEY REFERENCES ai_calls(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ai_call_bodies_ts ON ai_call_bodies(ts);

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
  UNIQUE (project_id, slug)
);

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
  UNIQUE (level, scope_id, slug)
);
CREATE INDEX ai_instructions_project ON ai_instructions (project_id);
CREATE INDEX ai_instructions_organization ON ai_instructions (organization_id);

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

-- TES-517 (C5), TES-551: saved AI actions (formerly "saved instructions", the AI Assist plugin), per project and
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

-- TES-551: assistant threads (one per person, project and dataset; formerly ai_conversations). agent_id: the agent
-- that answers (the built-in assistant in M1). They go with their person.
CREATE TABLE ai_threads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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
  summary_at TEXT
);
CREATE INDEX ai_threads_user ON ai_threads (project_id, user_id, updated_at);
CREATE INDEX ai_threads_updated ON ai_threads (updated_at);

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
  run_id TEXT
);
CREATE INDEX ai_messages_conversation ON ai_messages (conversation_id, seq);

-- TES-551 (M1): one row per agent run (src/ai/runtime/). M1 writes interactive assistant turns (trigger studio,
-- thread_id = the thread); background runs, MCP-started runs and the ai.agent automation step come in M2. starter is
-- the principal key of who started it. waiting: JSON { kind: approval | proposal | child_run, id }. A run whose lease
-- ran out while running (a crashed process) is marked failed (interrupted).
CREATE TABLE ai_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset TEXT,
  agent_id TEXT,
  agent_version INTEGER,
  thread_id TEXT,
  parent_run_id TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('studio','mcp','api','automation','schedule')),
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
  updated_at TEXT NOT NULL
);
CREATE INDEX ai_runs_project ON ai_runs (project_id, created_at DESC);
CREATE INDEX ai_runs_thread ON ai_runs (thread_id);
CREATE INDEX ai_runs_status ON ai_runs (status, lease_until);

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
  decided_by TEXT
);
CREATE INDEX ai_proposals_conversation ON ai_proposals (conversation_id);
CREATE INDEX ai_proposals_owner ON ai_proposals (project_id, owner, status);
CREATE INDEX ai_proposals_expires ON ai_proposals (expires_at);
CREATE UNIQUE INDEX ai_proposals_idempotency ON ai_proposals (idempotency_key) WHERE idempotency_key IS NOT NULL;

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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON firewall_settings FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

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

-- ====================================================================================================================
-- 001_org_roles.sql
-- ====================================================================================================================

-- Organization roles (feat/org-roles, 2026-11-22): custom roles an organization defines once for all its projects
-- (src/auth/permissions.ts CustomRole with source "organization"; docs/guides/access-control.md#organization-custom-roles).
-- Twin: src/store/sqlite/migrations/001_org_roles.sql.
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
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON organization_roles FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

-- A membership or a project invitation holds at most one custom role: role_id (the project's own) or org_role_id (an
-- organization role). With either, `role` is the fallback ("viewer"). An organization role applies only while the
-- project belongs to that organization (the store joins on it), so a transferred project never keeps it.
ALTER TABLE memberships ADD COLUMN org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL;
CREATE INDEX memberships_org_role ON memberships(org_role_id);
ALTER TABLE invitations ADD COLUMN org_role_id TEXT REFERENCES organization_roles(id) ON DELETE SET NULL;
-- An organization invitation may also give roles in some of its projects: JSON [{ "projectId", "role", "roleId", "orgRoleId" }].
ALTER TABLE invitations ADD COLUMN project_grants TEXT;

-- ====================================================================================================================
-- 002_mention_notifications.sql
-- ====================================================================================================================

-- Mentions of people in page text (feat/person-mentions, TES-482 N3, 2026-11-23): a person's in-app notifications of a
-- mention { _type: "mention", user } that a saved document added (src/comments/mentions.ts; docs/guides/notion-style-pages.md#mentions-of-people).
-- Twin: src/store/sqlite/migrations/002_mention_notifications.sql.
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
  emailed_at TEXT
);
CREATE UNIQUE INDEX mention_notifications_one ON mention_notifications (user_id, dataset_id, document_id, mention_key);
CREATE INDEX mention_notifications_user ON mention_notifications (user_id, project_id, created_at);
CREATE INDEX mention_notifications_document ON mention_notifications (dataset_id, document_id);

-- ====================================================================================================================
-- 003_ai_agents.sql
-- ====================================================================================================================

-- AI agents and background runs (feat/ai-agents, TES-551 M2, 2026-11-23): custom agents with their own credential,
-- background runs that resume after a restart, approvals of held tool calls and the writes a run made (for revert).
-- src/ai/agents.ts, src/ai/runtime/; docs/guides/ai-agents.md. Twin: src/store/sqlite/migrations/003_ai_agents.sql.

-- The agent a project token belongs to: a custom agent's own credential (its role, datasets and type scope). Such a
-- token has no usable secret; it is created, changed and deleted with its agent, never on its own.
ALTER TABLE api_tokens ADD COLUMN agent_id TEXT REFERENCES ai_agents(id) ON DELETE CASCADE;
CREATE INDEX api_tokens_agent ON api_tokens(agent_id);

-- role: the custom agent's role (viewer, contributor or editor; its credential's role). owner_id: the person who last
-- set the role (the agent never acts beyond what that person may do; a demoted or removed owner pauses it).
-- paused: JSON { code, message, at } when the server turned the agent off (its owner lost access).
ALTER TABLE ai_agents ADD COLUMN role TEXT;
ALTER TABLE ai_agents ADD COLUMN owner_id TEXT;
ALTER TABLE ai_agents ADD COLUMN paused TEXT;

-- Background runs. state: JSON of the loop (the transcript after the task, the tool calls not answered yet, counts),
-- saved after every step, so another process resumes the run where it stopped. starter_as: JSON of who started it
-- ({ kind: user | token | personal, id }), checked again before every step. reserved_usd: the budget the run holds
-- against its agent's period budget while it is not finished. writes: content writes so far. active_ms: working time
-- (waits for a person do not count).
ALTER TABLE ai_runs ADD COLUMN state TEXT;
ALTER TABLE ai_runs ADD COLUMN starter_as TEXT;
ALTER TABLE ai_runs ADD COLUMN reserved_usd DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN writes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0;
CREATE INDEX ai_runs_agent ON ai_runs (agent_id, created_at);

-- A tool call of a background run that waits for a person (the fixed floor or the agent's requireApproval), shown in
-- Tasks as kind ai_call. Bound to the exact call: args_hash is the SHA-256 of the canonical arguments and call_key the
-- call's place in the run; an approval is used once (status used) by the run itself when it resumes.
CREATE TABLE ai_run_approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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

-- ====================================================================================================================
-- 004_comment_attachments.sql
-- ====================================================================================================================

-- Comment attachments and reactions (feat/comment-attachments, TES-521, 2026-11-23): files attached to a comment and
-- emoji reactions on it (src/comments/attachments.ts, src/comments/reactions.ts; docs/guides/comments.md#attachments).
-- Twin: src/store/sqlite/migrations/004_comment_attachments.sql.
--
-- comment_attachments: one row per file of a comment, in order (`position`). The bytes are a private blob
-- (private/<project>/comments/<file>, content-addressed: `file` is <sha1>[-<w>x<h>].<ext>), never a media library asset:
-- no dataset document, GROQ, export, sitemap or public URL ever sees them. `comment_id` is null while the file is
-- uploaded and not yet sent with a comment (a pending upload, kept a day); the row goes with its comment.
-- `uploaded_by`: the person, or the project token without a person. `mime` comes from the bytes, never the name.
CREATE TABLE comment_attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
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

-- ====================================================================================================================
-- 005_file_orphans.sql
-- ====================================================================================================================

-- Other files (TES-587, 2026-11-23): the orphans report of each project (src/files/orphans.ts;
-- docs/guides/images-and-media.md#orphaned-files). Twin: src/store/sqlite/migrations/005_file_orphans.sql.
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

-- ====================================================================================================================
-- 006_discussions.sql
-- ====================================================================================================================

-- Project discussions (feat/discussions, TES-585, 2026-11-23): a forum per project, the `discussions` module
-- (src/discussions/service.ts; docs/guides/discussions.md). Twin: src/store/sqlite/migrations/006_discussions.sql.
--
-- A discussion is a thread of the comments engine anchored to the project instead of a document: its posts are rows of
-- `comments` (and their files, reactions and notifications the rows of comment_attachments, comment_reactions and
-- comment_notifications), with dataset_id NULL, document_type '~discussion' (never a type name) and document_id the
-- discussion's id. `discussions` holds what a thread on a document does not have: the title, the category, pinned,
-- locked and the answer. No second message or attachment store.
--
-- The posts and files of a discussion have no dataset.
ALTER TABLE comments ALTER COLUMN dataset_id DROP NOT NULL;
ALTER TABLE comment_attachments ALTER COLUMN dataset_id DROP NOT NULL;

-- The posts of a discussion, in order.
CREATE INDEX comments_discussion ON comments (project_id, document_id, created_at);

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

-- ====================================================================================================================
-- 007_notes.sql
-- ====================================================================================================================

-- Project notes (TES-586, 2026-11-23): who follows a note, its reminders and the notifications of the notes module
-- (src/notes/service.ts; docs/guides/notes.md). The notes and notebooks themselves are documents of the built-in
-- private types separe.note and separe.notebook (src/notes/model.ts); these tables hold the per-person state around them.
-- Twin: src/store/sqlite/migrations/007_notes.sql.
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

-- ====================================================================================================================
-- 008_ai_safety_context.sql
-- ====================================================================================================================

-- AI safety and context (TES-551 M3, 2026-11-25): result artifacts, cleared tool results of long conversations and
-- external credentials linked to a custom agent. src/ai/runtime/, src/ai/assistant/, src/ai/agent-link.ts;
-- docs/guides/ai-agents.md. Twin: src/store/sqlite/migrations/008_ai_safety_context.sql.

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

-- Compaction of an assistant thread: tool results of the turns through message cleared_seq are replayed as a short
-- placeholder ("call the tool again if needed"), so the history stays the same between compactions (prompt cache).
ALTER TABLE ai_threads ADD COLUMN cleared_seq INTEGER;
-- The thread read untrusted input in some turn: its later turns start tainted (kept when old runs are pruned).
ALTER TABLE ai_threads ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;

-- An external credential (a project API token, or the token behind a one-project OAuth grant) linked to a custom
-- agent: it acts as that agent (its writes carry the agent), its access is the token's and the agent's together
-- (the intersection), the agent's kill switches and tool selection apply. Not the agent's own credential (agent_id).
-- No foreign key: when the agent is deleted the link stays, and the token fails closed (ai_agent_not_found) instead of
-- getting its own wider access back.
ALTER TABLE api_tokens ADD COLUMN acts_as_agent_id TEXT;
CREATE INDEX api_tokens_acts_as_agent ON api_tokens(acts_as_agent_id);

-- ====================================================================================================================
-- 010_ai_memory.sql
-- ====================================================================================================================

-- AI memory and user preferences (TES-551 M4, 2026-11-25): instructions a person accepted are the only memory
-- (internal/ai-foundation-design.md §7). src/ai/memory.ts; docs/guides/ai-instructions.md#proposed-instructions and
-- docs/guides/ai-assistant.md#your-preferences. Twin: src/store/sqlite/migrations/010_ai_memory.sql.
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
ALTER TABLE ai_instructions ADD COLUMN last_used_at TEXT;
ALTER TABLE ai_instructions ADD COLUMN expires_at TEXT;
ALTER TABLE ai_instructions ADD COLUMN proposal TEXT;
CREATE INDEX ai_instructions_user ON ai_instructions (user_id);
CREATE INDEX ai_instructions_status ON ai_instructions (status, expires_at);

-- ====================================================================================================================
-- 011_ai_feedback.sql
-- ====================================================================================================================

-- Feedback on AI answers (TES-551 M5, 2026-11-25): thumbs up or down with an optional note on an assistant answer
-- (target message:<id>) or an agent run (target run:<id>). One row per person (or credential) and target; a new rating
-- replaces the old one. src/ai/evals/feedback.ts; docs/guides/ai-evals.md#feedback.
-- Twin: src/store/sqlite/migrations/011_ai_feedback.sql.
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

-- ====================================================================================================================
-- 012_ai_evals.sql
-- ====================================================================================================================

-- AI evals (TES-551 M5, 2026-11-25): small test cases of a custom agent that run as dry runs on the real model, with
-- deterministic checks first and an opt-in LLM judge. src/ai/evals/; docs/guides/ai-evals.md.
-- Twin: src/store/sqlite/migrations/012_ai_evals.sql.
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

-- ====================================================================================================================
-- 013_mention_excerpts.sql
-- ====================================================================================================================

-- The text of a page mention at the time of the mention (TES-482, 0.93): the block a mention of a person is in, as the
-- save that notified wrote it (src/comments/mentions.ts). Twin: src/store/sqlite/migrations/013_mention_excerpts.sql.
--
-- `excerpt` is a JSON list of the block's parts: text, and person mentions as { "user": "<id>" } (never a name or an
-- email: names are read by the profile rules when the notifications are listed). At most a few hundred characters.
-- The notification shows it only while the person may still read the page, and the row goes with the document when it
-- is deleted for good. Rows from before have none and show the block's current text, as before.
ALTER TABLE mention_notifications ADD COLUMN excerpt TEXT;

-- ====================================================================================================================
-- 015_hook_signatures.sql
-- ====================================================================================================================

-- Incoming hook signatures (TES-589, 2026-11-25): the shared secret an incoming webhook trigger verifies its sender's
-- HMAC-SHA256 signature with (src/automations/signature.ts; docs/self-hosting/automations.md#signed-incoming-hooks).
-- Twin: src/store/sqlite/migrations/015_hook_signatures.sql.
--
-- The value is encrypted with SEPARE_SECRET_KEY (src/lib/secrets.ts encryptSecret), set or generated by
-- POST /v1/projects/:pid/automations/:id/hook-secret and shown once; no API reads it back. NULL: the automation has no
-- signing secret, and a trigger that asks for a signature refuses every request until one is set.
ALTER TABLE automations ADD COLUMN hook_signing_secret TEXT;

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

-- ====================================================================================================================
-- 016_presence.sql
-- ====================================================================================================================

-- Real-time collaboration (TES-434, 2026-11-25): who has a document open, and in which field (src/live/presence.ts;
-- docs/guides/collaboration.md; internal/realtime-design.md#presence). Twin: src/store/sqlite/migrations/016_presence.sql.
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
  PRIMARY KEY (project_id, dataset_id, document_id, principal, session)
);
CREATE INDEX presence_dataset ON presence (dataset_id, expires_at);
CREATE INDEX presence_principal ON presence (principal, session);

-- ====================================================================================================================
-- 017_presence_selection.sql
-- ====================================================================================================================

-- Remote carets and selections (TES-434 leftovers, 2026-11-25): where a person's caret or selection is inside a
-- Portable Text field, so the others see it in their editor (src/live/presence.ts; docs/guides/collaboration.md).
-- Twin: src/store/sqlite/migrations/017_presence_selection.sql.
--
-- JSON text { "anchor": { "block", "child"?, "offset" }, "focus": { … } }: block and span keys and an offset, so it
-- survives edits elsewhere in the text. Set only with a path (the Portable Text field); NULL otherwise. Validated and
-- capped by the heartbeat; never history, gone with the row.
ALTER TABLE presence ADD COLUMN selection TEXT;

-- ====================================================================================================================
-- 018_collaboration_settings.sql
-- ====================================================================================================================

-- TES-633 (0.101): the collaboration settings are fixed defaults now (src/comments/attachments.ts ATTACHMENT_LIMITS:
-- 25 MB and 10 files of the safe kinds; reactions always on; email delivery is each person's choice in Account ›
-- Notifications; anyone with discussions:write starts discussions; a new note is personal; a reminder for a day alone is
-- at 09:00). Server admin › Collaboration and Settings › Collaboration are gone, and so are their stored values.
-- Twin: src/store/sqlite/migrations/018_collaboration_settings.sql.
DELETE FROM meta WHERE key = 'instance.collaboration';
UPDATE projects SET settings = (settings::jsonb - 'collaboration')::text WHERE settings::jsonb -> 'collaboration' IS NOT NULL;

-- ====================================================================================================================
-- 019_comments_option.sql
-- ====================================================================================================================

-- TES-623 (0.101): the editor's side panel is the only place of comments. `options.comments` of a document type is true
-- or false now: the Discussion tab and the Comments section below the content are gone, and with them the object form
-- { discussion?, tab? } (src/schema/dates.ts). Every object form meant "comments on", so it becomes true. Schemas are
-- stored as compact JSON (JSON.stringify), every version of them, so the text replacement finds each written form.
-- Twin: src/store/sqlite/migrations/019_comments_option.sql.
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{}', '"comments":true') WHERE definition LIKE '%"comments":{}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true,"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true,"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true,"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true,"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true,"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true,"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false,"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false,"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false,"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false,"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true,"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true,"discussion":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false,"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false,"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false,"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false,"discussion":false}%';

-- ====================================================================================================================
-- 020_fixed_dashboards.sql
-- ====================================================================================================================

-- Fixed dashboards (TES-640, 2026-11-27): dashboards are fixed, role-aware sets of widgets, so the layouts people
-- arranged and the defaults admins set are gone with their table. The project's Quick links are project settings
-- (settings.dashboard.quickLinks, src/dashboards/settings.ts).
-- Twin: src/store/sqlite/migrations/020_fixed_dashboards.sql.
DROP TABLE dashboard_layouts;

-- ====================================================================================================================
-- 021_record_layout.sql
-- ====================================================================================================================

-- The record layout (TES-636, 2026-11-27): the view layout that is a form creating one document is called "record",
-- so it does not read like the website forms of the forms module. Saved database views keep their layout under the
-- new key.
-- Twin: src/store/sqlite/migrations/021_record_layout.sql.
UPDATE saved_views SET layout = 'record' WHERE kind = 'documents' AND layout = 'form';

-- ====================================================================================================================
-- 022_submissions_names.sql
-- ====================================================================================================================

-- Submissions (TES-659, 2026-11-28): the forms screen is Submissions, so its identifiers say so. The automation triggers
-- inbox.status and inbox.assigned are submission.status and submission.assigned, the step inbox.update is
-- submission.update, the notification kind and email tag inbox.assigned is submissions.assigned, and an erasure from
-- the Submissions routes is recorded with the reason "api". Saved automations (every version, their trigger type),
-- runs, steps, durable waits, people's notification switches, held digest items and the email log move to the new
-- names. Dashboards keep no stored widget ids (020) and no webhook event names the forms.
-- Twin: src/store/sqlite/migrations/022_submissions_names.sql.
UPDATE automation_versions SET definition = replace(replace(replace(definition, 'inbox.status', 'submission.status'), 'inbox.assigned', 'submission.assigned'), 'inbox.update', 'submission.update')
  WHERE definition LIKE '%inbox.%';
UPDATE automations SET trigger_type = 'submission.status' WHERE trigger_type = 'inbox.status';
UPDATE automations SET trigger_type = 'submission.assigned' WHERE trigger_type = 'inbox.assigned';
UPDATE automation_runs SET trigger_type = 'submission.status' WHERE trigger_type = 'inbox.status';
UPDATE automation_runs SET trigger_type = 'submission.assigned' WHERE trigger_type = 'inbox.assigned';
UPDATE automation_runs SET scope = replace(replace(scope, '"inbox.status"', '"submission.status"'), '"inbox.assigned"', '"submission.assigned"')
  WHERE scope LIKE '%"inbox.%';
UPDATE automation_steps SET type = 'submission.update' WHERE type = 'inbox.update';
UPDATE automation_waits SET event_type = 'submission.status' WHERE event_type = 'inbox.status';
UPDATE automation_waits SET spec = replace(spec, 'inbox.status', 'submission.status') WHERE spec LIKE '%inbox.status%';
UPDATE meta SET value = replace(value, '"inbox.assigned"', '"submissions.assigned"') WHERE key LIKE 'notify:%' AND value LIKE '%"inbox.assigned"%';
UPDATE notification_digest SET kind = 'submissions.assigned' WHERE kind = 'inbox.assigned';
UPDATE email_messages SET tag = 'submissions.assigned' WHERE tag = 'inbox.assigned';
UPDATE audit_log SET details = replace(details, '"reason":"inbox"', '"reason":"api"') WHERE action = 'submissions.erased' AND details LIKE '%"reason":"inbox"%';

-- ====================================================================================================================
-- 025_backup_schedule_macros.sql
-- ====================================================================================================================

-- One cron parser (TES-678, 2026-11-30): @daily, @weekly and @monthly mean standard cron everywhere (00:00 UTC), where
-- project backup schedules read them as 03:00 UTC. Stored schedules that use them are written out as the 03:00
-- expressions they meant, so they keep their time. @hourly and @every mean what they did. Server backups store a
-- frequency and a time (the instance setting 'instance.backups'), never a macro; automations keep the standard meaning.
-- Twin: src/store/sqlite/migrations/025_backup_schedule_macros.sql.
UPDATE backup_schedules SET cron = '0 3 * * *' WHERE lower(trim(cron)) = '@daily';
UPDATE backup_schedules SET cron = '0 3 * * 0' WHERE lower(trim(cron)) = '@weekly';
UPDATE backup_schedules SET cron = '0 3 1 * *' WHERE lower(trim(cron)) = '@monthly';

-- ====================================================================================================================
-- 028_token_usage_stamps.sql
-- ====================================================================================================================

-- Token usage stamps do not drop the read cache (TES-680, 2026-11-30): a token's last_used_at changes once a minute per
-- token in use, and the change trigger of its table (000_baseline.sql) sent NOTIFY for it, which emptied the whole admin
-- read cache of every server process (src/store/read-cache.ts). The triggers of the token tables now fire on the cached
-- columns only: every column but last_used_at, the same lists as TRACKED_COLUMNS in src/store/read-cache.ts
-- (test/read-cache.test.ts checks both). The process that stamps a token drops that token's own cache entries.
-- Twin: src/store/sqlite/migrations/028_token_usage_stamps.sql.
DROP TRIGGER tessera_changes ON api_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, project_id, label, token_hash, token_prefix, permissions, datasets, created_by, created_at, expires_at, rate_limit, types, agent_policy, origin, role, agent_id, acts_as_agent_id OR TRUNCATE ON api_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON personal_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, user_id, kind, label, token_hash, token_prefix, permissions, projects, datasets, types, agent_policy, rate_limit, created_at, expires_at, project_datasets, organization_id, org_scope OR TRUNCATE ON personal_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON organization_tokens;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, organization_id, label, role, token_hash, token_prefix, created_by, created_at, expires_at, agent_policy, rate_limit OR TRUNCATE ON organization_tokens FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON oauth_grants;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, client_id, user_id, project_id, api_token_id, personal_token_id, resource, created_at OR TRUNCATE ON oauth_grants FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

DROP TRIGGER tessera_changes ON oauth_clients;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id, secret_hash, name, redirect_uris, grant_types, auth_method, scope, client_uri, logo_uri, software_id, software_version, source, registered_ip, created_at, updated_at OR TRUNCATE ON oauth_clients FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

-- ====================================================================================================================
-- 029_session_activity_stamps.sql
-- ====================================================================================================================

-- Session activity stamps do not drop the read cache (TES-687, 2026-11-30): activity moves a session's last_seen_at and
-- expires_at once per touch interval (src/auth/sessions.ts), and the change trigger of sessions (000_baseline.sql) sent
-- NOTIFY for it, which emptied the whole admin read cache of every server process (src/store/read-cache.ts). The trigger
-- now fires on the cached columns only: every column but last_seen_at and expires_at, the list of TRACKED_COLUMNS in
-- src/store/read-cache.ts (test/read-cache.test.ts checks both). A new session, a sign-out or a revocation (INSERT,
-- DELETE) still notifies. The process that touches a session drops that session's own cache entry, and a process that
-- finds a cached session past its deadline reads the row again before refusing it.
-- Twin: src/store/sqlite/migrations/029_session_activity_stamps.sql.
DROP TRIGGER tessera_changes ON sessions;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id_hash, user_id, csrf_token, created_at, ip, user_agent, remember OR TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

-- ====================================================================================================================
-- 030_sign_in_devices.sql
-- ====================================================================================================================

-- New sign-in notices (2026-12-01): the devices and networks each account has signed in from, so a sign-in from a new
-- one sends the person a security notice (src/auth/new-sign-in.ts; docs/reference/emails.md § New sign-in).
-- Twin: src/store/sqlite/migrations/030_sign_in_devices.sql.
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

-- ====================================================================================================================
-- 031_step_up_remember.sql
-- ====================================================================================================================

-- A remembered confirmation (TES-693, 2026-12-01): "Don't ask again for 1 hour" in the step-up dialog ("Confirm it's
-- you", src/auth/step-up.ts). step_up_until is the end of the window in which this session's sensitive changes need no
-- new password or code (NULL: none). It belongs to the session row, so it ends with the session (sign-out, expiry,
-- revocation), and the server clears it on a password change, a two-factor change, "Sign out everywhere", "Ask me
-- again" and when the instance admin turns the choice off. The column is cached with the session
-- (src/store/read-cache.ts TRACKED_COLUMNS), so the change trigger of sessions fires on it too (029_session_activity_stamps.sql).
-- Twin: src/store/sqlite/migrations/031_step_up_remember.sql.
ALTER TABLE sessions ADD COLUMN step_up_until TEXT;
DROP TRIGGER tessera_changes ON sessions;
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OF id_hash, user_id, csrf_token, created_at, ip, user_agent, remember, step_up_until OR TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();

-- ====================================================================================================================
-- 032_mirror_foreign_writes.sql
-- ====================================================================================================================

-- Document mirrors follow other processes' writes (2026-12-02). A server answers content reads from an in-memory mirror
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
-- Twin: src/store/sqlite/migrations/032_mirror_foreign_writes.sql.
CREATE FUNCTION separe_notify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' t ' || NEW.dataset_id);
  RETURN NULL;
END $$;
CREATE TRIGGER separe_documents AFTER INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION separe_notify_transaction();

CREATE FUNCTION separe_notify_content_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_documents', TG_TABLE_SCHEMA || ' v ' || NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER separe_content_version AFTER UPDATE OF content_version ON datasets FOR EACH ROW EXECUTE FUNCTION separe_notify_content_version();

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

-- ====================================================================================================================
-- 033_client_details.sql
-- ====================================================================================================================

-- Client details (TES-700, 2026-12-02): what the optional client_details module records about the client of a form
-- submission, an activity entry made in a request, a session or the last use of a token (src/client-details/).
-- Twin: src/store/sqlite/migrations/033_client_details.sql.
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

-- ====================================================================================================================
-- 034_activity_on_behalf.sql
-- ====================================================================================================================

-- The person an agent acted for (0.121, workstream H, 2026-12-02): an event made through a personal agent credential
-- (a personal access token or an OAuth connection, ids pat_…) or a one-project OAuth grant names the person whose
-- connection it is (behalf_user_id; src/activity/log.ts actorOf). The actor filter matches it too, so "everything done
-- for this person" is one filter (src/activity/filters.ts). Events of personal credentials recorded before this step
-- get the credential's person while the credential exists. request_id is indexed for the grouping of the events of one
-- request (GET …/activity?group=request).
-- Twin: src/store/sqlite/migrations/034_activity_on_behalf.sql.
ALTER TABLE audit_log ADD COLUMN behalf_user_id TEXT;
UPDATE audit_log SET behalf_user_id = (SELECT p.user_id FROM personal_tokens p WHERE p.id = audit_log.actor_id)
  WHERE actor_id LIKE 'pat\_%' ESCAPE '\' AND actor_kind IN ('agent', 'token');
CREATE INDEX audit_behalf ON audit_log(behalf_user_id, ts DESC) WHERE behalf_user_id IS NOT NULL;
CREATE INDEX audit_request ON audit_log(request_id) WHERE request_id IS NOT NULL;

-- ====================================================================================================================
-- 035_approvals_outside_projects.sql
-- ====================================================================================================================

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

-- ====================================================================================================================
-- 036_toolset_names.sql
-- ====================================================================================================================

-- One axis of toolsets (TES-713, 0.123, 2026-12-03): a toolset name selects the tools of that toolset only (content,
-- pages, data, releases, media, schema, i18n, collaboration, forms, automations, email, analytics, ai, admin,
-- instance, organizations, a plugin's name, core, all; src/mcp/toolsets.ts TOOLSETS). Policy groups and module names
-- are not toolset names. The custom agents' stored `tools.toolsets` (ai_agents.tools, JSON) are rewritten to the
-- toolsets that hold their tools: each policy group, parent group or module name becomes the toolsets of its tools
-- (the content groups and "content" become content, pages and data), in the order the agent listed them, without
-- duplicates. "plugins" and "plugins.tools" (every plugin's tools) are dropped: name each plugin instead. Every other
-- name (core, all, the toolsets, plugin names, the built-in assistant's "assistant") is kept as it is; an unknown one
-- is reported by the Studio and refused on the next save (422 unknown_toolset). Only agents that hold an old name
-- change. Saved versions (ai_agent_versions) are the history and stay as they were saved.
-- Twin: src/store/sqlite/migrations/036_toolset_names.sql.
WITH names(old, new, rank) AS (VALUES
  ('content', 'content', 0), ('content', 'pages', 1), ('content', 'data', 2),
  ('content.read', 'content', 0), ('content.read', 'pages', 1), ('content.read', 'data', 2),
  ('content.write', 'content', 0), ('content.write', 'pages', 1), ('content.write', 'data', 2),
  ('content.publish', 'content', 0), ('content.publish', 'pages', 1), ('content.publish', 'data', 2),
  ('context', 'content', 0), ('api', 'content', 0), ('profiles', 'content', 0), ('calendar', 'content', 0),
  ('knowledge', 'pages', 0), ('views', 'pages', 0),
  ('media.files', 'media', 0),
  ('structure', 'schema', 0), ('admin.schema', 'schema', 0), ('type_locks', 'schema', 0),
  ('translation', 'i18n', 0),
  ('comments', 'collaboration', 0), ('discussions', 'collaboration', 0), ('notes', 'collaboration', 0), ('reviews', 'collaboration', 0),
  ('admin.discussions', 'collaboration', 0),
  ('automations.read', 'automations', 0), ('automations.write', 'automations', 0), ('automations.manage', 'automations', 0),
  ('automations.run', 'automations', 0),
  ('email.read', 'email', 0), ('email.manage', 'email', 0),
  ('dashboards', 'analytics', 0),
  ('ai.runs', 'ai', 0), ('evals', 'ai', 0), ('admin.agents', 'ai', 0), ('agents', 'ai', 0),
  ('admin.members', 'admin', 0), ('admin.tokens', 'admin', 0), ('admin.datasets', 'admin', 0), ('admin.audit', 'admin', 0),
  ('admin.firewall', 'admin', 0), ('admin.integrations', 'admin', 0), ('firewall', 'admin', 0), ('settings', 'admin', 0),
  ('ops', 'admin', 0), ('ops.backups', 'admin', 0), ('ops.copy', 'admin', 0), ('plugins.config', 'admin', 0),
  ('instance.firewall', 'instance', 0),
  ('plugins', NULL, 0), ('plugins.tools', NULL, 0)
)
UPDATE ai_agents AS a SET tools = jsonb_set(a.tools::jsonb, '{toolsets}', COALESCE((
  SELECT jsonb_agg(s.name ORDER BY s.pos) FROM (
    SELECT CASE WHEN n.old IS NULL THEN e.value ELSE n.new END AS name, MIN(e.pos * 10 + COALESCE(n.rank, 0)) AS pos
    FROM jsonb_array_elements_text(a.tools::jsonb -> 'toolsets') WITH ORDINALITY AS e(value, pos) LEFT JOIN names AS n ON n.old = e.value
    GROUP BY 1
  ) AS s WHERE s.name IS NOT NULL
), '[]'::jsonb))::text
-- CASE keeps the cast away from text that is not a JSON object (the app always writes one). jsonb rewrites the text
-- (key order, spaces), so only agents that hold an old name are touched.
WHERE CASE WHEN a.tools LIKE '{%' THEN jsonb_typeof(a.tools::jsonb -> 'toolsets') = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.tools::jsonb -> 'toolsets') AS o(value) JOIN names AS n ON n.old = o.value)
  ELSE false END;

-- ====================================================================================================================
-- 037_change_trigger_name.sql
-- ====================================================================================================================

-- The read cache's change trigger carries the product's name (TES-720, 0.128, 2026-12-04): the trigger tessera_changes
-- becomes separe_changes, its function tessera_notify_change() becomes separe_notify_change(), and the NOTIFY channel
-- becomes separe_changes (src/store/postgres/worker.ts LISTENs on it). The function is renamed in place, so every
-- trigger keeps pointing at it, and then replaced with the new channel; each trigger is renamed in place, so its events
-- (the UPDATE OF column lists of 028, 029 and 031) stay as they are. Only this schema's triggers change.
-- Twin: src/store/sqlite/migrations/037_change_trigger_name.sql.
ALTER FUNCTION tessera_notify_change() RENAME TO separe_notify_change;
CREATE OR REPLACE FUNCTION separe_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('separe_changes', TG_TABLE_SCHEMA);
  RETURN NULL;
END
$$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE t.tgname = 'tessera_changes' AND c.relnamespace = current_schema()::regnamespace
  LOOP
    EXECUTE format('ALTER TRIGGER tessera_changes ON %I RENAME TO separe_changes', r.relname);
  END LOOP;
END
$$;

-- ====================================================================================================================
-- 038_user_name_parts.sql
-- ====================================================================================================================

-- Names like WordPress's user edit (owner, 2026-12-04): an account may store its name in parts. name_parts is JSON
-- (src/identity/names.ts NameParts): { firstName?, middleName?, lastName?, nickname?, display }, where display is how
-- the name is shown (firstLast, lastFirst, firstMiddleLast, lastFirstMiddle, first, last, nickname). users.name stays the
-- display name everything reads; the server derives it from the parts when they are saved. NULL: the account has a
-- single name only (every account before this migration), and nothing is derived or split.
-- Twin: src/store/sqlite/migrations/038_user_name_parts.sql.
ALTER TABLE users ADD COLUMN name_parts TEXT;

-- ====================================================================================================================
-- 041_ai_delegation.sql
-- ====================================================================================================================

-- Multi-agent runs (TES-551 M6, 0.132, workstream E, 2026-12-04): an agent run hands a bounded task to another custom
-- agent with delegate_to_agent (src/ai/runtime/delegate.ts). The child is a run of its own, linked to the run that
-- started it (parent_run_id, in the baseline). root_run_id: the run at the top of the tree (NULL for a run that was not
-- delegated). depth: 0 for a top-level run, 1 for its children, 2 for theirs. delegation_key: the parent's tool call
-- that started the child, unique per parent, so a parent that resumes after a restart finds its child instead of
-- starting a second one. Twin: src/store/sqlite/migrations/041_ai_delegation.sql.
ALTER TABLE ai_runs ADD COLUMN root_run_id TEXT;
ALTER TABLE ai_runs ADD COLUMN depth BIGINT NOT NULL DEFAULT 0;
ALTER TABLE ai_runs ADD COLUMN delegation_key TEXT;
CREATE INDEX ai_runs_parent ON ai_runs (parent_run_id);
CREATE INDEX ai_runs_root ON ai_runs (root_run_id);
CREATE UNIQUE INDEX ai_runs_delegation ON ai_runs (parent_run_id, delegation_key);

-- ====================================================================================================================
-- 042_ai_agent_templates.sql
-- ====================================================================================================================

-- Organization agent templates (TES-551 M6, 0.132, workstream E, 2026-12-04; design §5.3: "as copies, not links"). An
-- organization's administrators define custom agents its projects can copy (src/ai/agent-templates.ts). data: the agent
-- fields a copy takes (JSON: icon, role, tools, autonomy, requireApproval, budget, limits, instructions).
-- instructions_locked: the copies' instructions are binding (the M1 lock rule): a project cannot change, replace or
-- delete them while the template exists and stays locked; it takes the template's newer text with "update from
-- template". ai_agents.template: where a copy came from (JSON: templateId, organizationId, slug, version), NULL for an
-- agent made in the project. Twin: src/store/sqlite/migrations/042_ai_agent_templates.sql.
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
ALTER TABLE ai_agents ADD COLUMN template TEXT;
