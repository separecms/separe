-- Token usage stamps do not drop the read cache (TES-680, 2026-11-30): a token's last_used_at changes once a minute per
-- token in use, and emptied the whole admin read cache (src/store/read-cache.ts). On SQLite the change triggers are
-- temporary triggers the server creates on every start from TRACKED_COLUMNS in src/store/read-cache.ts, which now lists
-- every column of the token tables but last_used_at: nothing in this database changes.
-- Twin: src/store/postgres/migrations/028_token_usage_stamps.sql (the triggers there are part of the schema).
SELECT 1;
