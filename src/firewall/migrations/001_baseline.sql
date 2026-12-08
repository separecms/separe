-- TES-555: the firewall's shared state (rate-limit buckets, bans and settings changes that processes exchange) at
-- 0.102.0, idempotent so files made before the version runner reach version 1 unchanged. Released files are
-- append-only: a change is the next NNN_<topic>.sql in this folder (src/store/side-migrations.ts).
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
INSERT OR IGNORE INTO meta (k, v) VALUES ('seq', 0);
CREATE TABLE IF NOT EXISTS buckets (key TEXT PRIMARY KEY, tokens REAL NOT NULL, at INTEGER NOT NULL, cap REAL NOT NULL, rate REAL NOT NULL,
  seq INTEGER NOT NULL, origin TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS buckets_seq ON buckets(seq);
CREATE TABLE IF NOT EXISTS bans (scope TEXT NOT NULL, ip TEXT NOT NULL, reason TEXT NOT NULL, auto INTEGER NOT NULL, created_at INTEGER NOT NULL,
  until INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, origin TEXT NOT NULL, PRIMARY KEY (scope, ip));
CREATE INDEX IF NOT EXISTS bans_seq ON bans(seq);
CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, origin TEXT NOT NULL, at INTEGER NOT NULL);
