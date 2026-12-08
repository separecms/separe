// SQL text helpers shared by the stores, the migration and backup copies and the database workers. No imports: the
// worker threads (src/store/postgres/worker.ts, src/store/maintenance/sqlite-worker.ts) load it too.

/** A table, column or schema name as a quoted SQL identifier (SQLite and Postgres): `a"b` → `"a""b"`. */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`
