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
