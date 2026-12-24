-- Single sign-on with OpenID Connect, one connection per organization (src/auth/sso/).
--
-- sso_connections: the provider an organization signs in with.
--   live       JSON { provider, issuer, clientId, clientSecret }: the settings in use (NULL: none yet). The secret is sealed.
--   draft      the same shape: settings that wait for a successful test.
--   settings   JSON { joining, role, projects, emergency }: who joins, and who may still sign in the old way.
--   reach      what a session of the connection opens: its organization only, or the whole server (an instance admin sets it).
--   last_test  JSON: what the last test sign-in answered, and the fingerprint of the settings it used.
CREATE TABLE sso_connections (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  live TEXT,
  draft TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 0,
  required INTEGER NOT NULL DEFAULT 0,
  provider_mfa INTEGER NOT NULL DEFAULT 0,
  reauth_days INTEGER NOT NULL DEFAULT 30,
  reach TEXT NOT NULL DEFAULT 'organization' CHECK (reach IN ('organization','server')),
  last_test TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- The email domains a connection may speak for. A claim that is not verified blocks nobody else's.
CREATE TABLE sso_domains (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  token TEXT NOT NULL,
  verified_at TEXT,
  verified_by TEXT CHECK (verified_by IN ('dns','admin')),
  created_at TEXT NOT NULL,
  UNIQUE (connection_id, domain)
);
CREATE UNIQUE INDEX sso_domains_verified ON sso_domains(domain) WHERE verified_at IS NOT NULL;

-- Whose identity at the provider belongs to which account: by issuer and subject, never by email address.
CREATE TABLE sso_identities (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_sign_in_at TEXT,
  UNIQUE (connection_id, issuer, subject),
  UNIQUE (connection_id, user_id)
);
CREATE INDEX sso_identities_user ON sso_identities(user_id);

-- A sign-in on its way to the provider and back: used once, ten minutes, bound to one browser.
CREATE TABLE sso_sign_ins (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL DEFAULT 'sign_in' CHECK (purpose IN ('sign_in','test')),
  connection_id TEXT NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL UNIQUE,
  browser_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  return_to TEXT,
  remember INTEGER NOT NULL DEFAULT 0,
  -- a test: the person who started it, and their session
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT,
  ip_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX sso_sign_ins_ip ON sso_sign_ins(ip_hash, created_at);
CREATE INDEX sso_sign_ins_created ON sso_sign_ins(created_at);

-- An identity that waits for its person to prove who they are.
--   sign_in  an account that is in use: sign in the old way, then confirm. The browser has the ticket.
--   mail     a new account, or one nobody used yet, whose address the provider does not vouch for: the ticket is only in
--            the mail to that address. user_id is NULL; name and remember are kept for the account and its session.
CREATE TABLE sso_links (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('sign_in','mail')),
  connection_id TEXT NOT NULL REFERENCES sso_connections(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  browser_hash TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  name TEXT,
  remember INTEGER NOT NULL DEFAULT 0,
  return_to TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX sso_links_created ON sso_links(created_at);

-- People who were removed from an organization: hashes of their email address and of their identities, so that a
-- sign-in does not bring them back. An invitation or an administrator who adds them again clears the row.
CREATE TABLE sso_removed (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL,
  removed_at TEXT NOT NULL,
  PRIMARY KEY (organization_id, key_hash)
);

-- How a session was made. sso_connection_id has no foreign key on purpose: a session whose connection is gone ends, it
-- never turns into one without limits. second_factor_at: the person's own second factor was asked for and right.
ALTER TABLE sessions ADD COLUMN sso_connection_id TEXT;
ALTER TABLE sessions ADD COLUMN sso_at TEXT;
ALTER TABLE sessions ADD COLUMN second_factor_at TEXT;
CREATE INDEX sessions_sso ON sessions(sso_connection_id);

-- The change triggers of the cached tables (TRACKED_TABLES and TRACKED_COLUMNS in src/store/read-cache.ts).
DROP TRIGGER separe_changes ON sessions;
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF id_hash, user_id, csrf_token, created_at, ip, user_agent, remember, step_up_until, sso_connection_id, sso_at, second_factor_at OR TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON sso_connections FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON sso_domains FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON sso_identities FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
