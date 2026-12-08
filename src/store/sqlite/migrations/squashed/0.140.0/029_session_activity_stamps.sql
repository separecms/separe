-- Session activity stamps do not drop the read cache (TES-687, 2026-11-30): activity moves a session's last_seen_at and
-- expires_at once per touch interval, and emptied the whole admin read cache (src/store/read-cache.ts). On SQLite the
-- change triggers are temporary triggers the server creates on every start from TRACKED_COLUMNS in
-- src/store/read-cache.ts, which now lists every column of sessions but last_seen_at and expires_at: nothing in this
-- database changes.
-- Twin: src/store/postgres/migrations/029_session_activity_stamps.sql (the trigger there is part of the schema).
SELECT 1;
