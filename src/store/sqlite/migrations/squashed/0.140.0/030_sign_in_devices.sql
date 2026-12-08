-- New sign-in notices (2026-12-01): the devices and networks each account has signed in from, so a sign-in from a new
-- one sends the person a security notice (src/auth/new-sign-in.ts; docs/reference/emails.md § New sign-in).
-- Twin: src/store/postgres/migrations/030_sign_in_devices.sql.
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
