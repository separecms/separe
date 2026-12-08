-- The read cache's change trigger carries the product's name (TES-720, 0.128, 2026-12-04): on Postgres the trigger,
-- its function and the NOTIFY channel tessera_changes become separe_changes. SQLite has no such trigger in the schema
-- (the server creates temporary triggers on every start, src/store/read-cache.ts): nothing in this database changes.
-- Twin: src/store/postgres/migrations/037_change_trigger_name.sql.
SELECT 1;
