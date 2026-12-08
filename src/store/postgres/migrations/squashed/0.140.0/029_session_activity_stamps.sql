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
