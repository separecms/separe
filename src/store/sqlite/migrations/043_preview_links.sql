-- Preview links (TES-561): a document's draft or a content release, shared with someone who has no account. The link
-- opens a read-only page on this server (GET /preview/<token>); the optional preview_links module (src/preview-links/).
-- Twin: src/store/postgres/migrations/043_preview_links.sql.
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
-- it (no foreign key: a link whose person is gone must stop working, not lose its owner), created_by_name the name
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
  open_count INTEGER NOT NULL DEFAULT 0
);
-- The links of one document or release, and (by its prefix) of one project. A project holds at most a few thousand
-- rows (PREVIEW_LINK_LIMITS.perProject), so the project list and the maintenance job need no index of their own.
CREATE INDEX preview_links_target ON preview_links (project_id, dataset, target_kind, target_id);
