-- Document mirrors follow other processes' writes (2026-12-02). On SQLite nothing in this database changes: the server
-- reads `PRAGMA data_version` once per event-loop turn (it moves only when another connection commits) and then the
-- rows of `transactions` after the last one it saw, which name the datasets to reload (src/store/document-changes.ts).
-- A commit compares the revisions it expects with the stored rows inside its own transaction, in process
-- (src/store/sqlite/content-store.ts). The Postgres twin adds the NOTIFY triggers and the revision check function.
-- Twin: src/store/postgres/migrations/032_mirror_foreign_writes.sql.
SELECT 1;
