-- The security log (TES-767, src/security/): every sign-in attempt and its outcome, attempts for addresses without an
-- account (the activity log is keyed to a user and cannot hold them), and, while the firewall module is on, the
-- security-related traffic (firewall decisions, probes of secret paths, refused requests, bans). It keeps the full
-- client address, because blocking needs it, for a short retention (Server admin › Sign-ins › Settings, default 7
-- days), deleted every hour. Bursts of the same anonymous event from one client fold into one row (`count`, `last_ts`).
-- `ip_hex` is the address as 32 hex digits (IPv4 as IPv4-mapped IPv6), so a CIDR range is one index range.
-- Twin: src/store/postgres/migrations/045_security_events.sql.
CREATE TABLE security_events (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  last_ts TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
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
  status INTEGER,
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
