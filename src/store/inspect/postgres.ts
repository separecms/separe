// Server admin › Database & storage (2026-11-16): read-only inspection of the Postgres schema Separe uses, through the connection the
// server already has (src/store/postgres/db.ts; native SQL through its worker, no dialect translation). Only the
// current schema is listed. Sizes are Postgres' own: pg_table_size (heap, TOAST, free space and visibility maps) and
// pg_indexes_size. Row counts are exact (COUNT(*)) for tables the statistics put under EXACT_ROWS_LIMIT rows, else
// the planner's estimate (reltuples, or n_live_tup before the first ANALYZE), marked rowsExact: false.
// The SQL is exported for test/database-inspect.test.ts.
import { quoteIdent } from '../sql.ts'
import { iso, num } from './shared.ts'
import { then, type Awaitable } from '../../analytics/engine.ts'

/** Run native Postgres SQL ($1 placeholders) and return the rows. */
export type PgQuery = (sql: string, params?: unknown[]) => Record<string, unknown>[]
/** The same on a connection nobody waits for (the analytics database). */
export type PgQueryAsync = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

export const EXACT_ROWS_LIMIT = 100_000
/** The server's Postgres worker returns booleans as 1/0 (like node:sqlite); other clients as true/'t'. */
const bool = (v: unknown) => v === true || v === 1 || v === 't' || v === '1'
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v))

export const PG_SQL = {
  basics: `SELECT version() AS version, current_setting('server_version') AS server_version, current_setting('server_version_num')::int AS version_num,
    current_database() AS database, current_user AS "user", current_schema() AS schema, pg_database_size(current_database()) AS database_bytes,
    extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime_seconds, pg_postmaster_start_time() AS started_at,
    current_setting('max_connections')::int AS max_connections, current_setting('shared_buffers') AS shared_buffers,
    current_setting('data_checksums') AS data_checksums, current_setting('autovacuum') AS autovacuum, current_setting('server_encoding') AS encoding,
    current_setting('statement_timeout') AS statement_timeout`,
  activity: `SELECT COUNT(*) AS connections, COUNT(*) FILTER (WHERE state = 'active') AS active, COUNT(*) FILTER (WHERE state = 'idle in transaction') AS idle_in_transaction
    FROM pg_stat_activity WHERE datname = current_database()`,
  cache: `SELECT blks_hit, blks_read, xact_commit, xact_rollback, deadlocks, temp_bytes, stats_reset FROM pg_stat_database WHERE datname = current_database()`,
  // TES-460: a table (or one of its indexes) with an ACCESS EXCLUSIVE lock, held or waited for (VACUUM FULL, a plain
  // REINDEX, ALTER TABLE): pg_table_size() would queue behind it and stall the server's connection. Such a table is
  // sized from the catalog's page counts (pg_class.relpages, as of its last VACUUM or ANALYZE), which take no lock,
  // and its rows are not counted (`locked`). CASE does not evaluate the branch it does not take.
  tables: `WITH bs AS (SELECT current_setting('block_size')::bigint AS b),
      locked AS (SELECT DISTINCT l.relation FROM pg_locks l WHERE l.locktype = 'relation' AND l.mode = 'AccessExclusiveLock'
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())),
      t AS (SELECT c.*, (c.oid IN (SELECT relation FROM locked) OR EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indexrelid IN (SELECT relation FROM locked))) AS is_locked
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p'))
    SELECT t.relname AS name, t.reltuples::bigint AS reltuples, s.n_live_tup, s.n_dead_tup, t.is_locked AS locked,
      CASE WHEN t.is_locked THEN (t.relpages + COALESCE((SELECT x.relpages FROM pg_class x WHERE x.oid = t.reltoastrelid), 0))::bigint * (SELECT b FROM bs) ELSE pg_table_size(t.oid) END AS data_bytes,
      CASE WHEN t.is_locked THEN COALESCE((SELECT SUM(ic.relpages) FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid WHERE i.indrelid = t.oid), 0)::bigint * (SELECT b FROM bs) ELSE pg_indexes_size(t.oid) END AS index_bytes,
      (SELECT COUNT(*) FROM pg_index i WHERE i.indrelid = t.oid) AS index_count,
      s.last_analyze, s.last_autoanalyze, s.last_vacuum, s.last_autovacuum, s.seq_scan, s.idx_scan
    FROM t LEFT JOIN pg_stat_user_tables s ON s.relid = t.oid ORDER BY t.relname`,
} as const

/** One round trip that counts the rows of several tables exactly. */
export const exactCountsSql = (tables: string[]) => tables.map((t, i) => `SELECT ${i} AS i, COUNT(*) AS n FROM ${quoteIdent(t)}`).join(' UNION ALL ')

export interface PgOverview {
  version: string
  versionNum: number
  database: string
  user: string
  schema: string
  databaseBytes: number
  uptimeSeconds: number
  startedAt: string | null
  connections: { total: number; active: number; idleInTransaction: number; max: number }
  cacheHitRatio: number | null
  transactions: { commits: number; rollbacks: number; deadlocks: number; tempBytes: number; statsSince: string | null }
  settings: { sharedBuffers: string; dataChecksums: string; autovacuum: string; encoding: string; statementTimeout: string }
}

export function pgOverview(q: PgQuery): PgOverview {
  const b = q(PG_SQL.basics)[0] ?? {}
  const a = q(PG_SQL.activity)[0] ?? {}
  const c = q(PG_SQL.cache)[0] ?? {}
  const hit = num(c.blks_hit), read = num(c.blks_read)
  return {
    version: String(b.server_version ?? ''), versionNum: num(b.version_num),
    database: String(b.database ?? ''), user: String(b.user ?? ''), schema: String(b.schema ?? ''),
    databaseBytes: num(b.database_bytes), uptimeSeconds: num(b.uptime_seconds), startedAt: iso(b.started_at),
    connections: { total: num(a.connections), active: num(a.active), idleInTransaction: num(a.idle_in_transaction), max: num(b.max_connections) },
    cacheHitRatio: hit + read > 0 ? Math.round((hit / (hit + read)) * 10_000) / 10_000 : null,
    transactions: { commits: num(c.xact_commit), rollbacks: num(c.xact_rollback), deadlocks: num(c.deadlocks), tempBytes: num(c.temp_bytes), statsSince: iso(c.stats_reset) },
    settings: { sharedBuffers: String(b.shared_buffers ?? ''), dataChecksums: String(b.data_checksums ?? ''), autovacuum: String(b.autovacuum ?? ''), encoding: String(b.encoding ?? ''), statementTimeout: String(b.statement_timeout ?? '') },
  }
}

// ------------------------------------------------------------------------------------------------ tables

export interface PgTable {
  name: string; rows: number; rowsExact: boolean; dataBytes: number; indexBytes: number; indexCount: number; deadRows: number
  lastAnalyze: string | null; lastVacuum: string | null; seqScans: number | null; indexScans: number | null
  /** TES-460: held or awaited exclusively (VACUUM FULL): sizes from the catalog's page counts, rows not counted. */
  locked?: boolean
  /** The request log of the analytics: one table per day, shown as one. */
  partitions?: number
}

const later = (a: unknown, b: unknown) => { const x = iso(a), y = iso(b); return !x ? y : !y ? x : x > y ? x : y }

export function pgTables(q: PgQuery): PgTable[]
export function pgTables(q: PgQueryAsync): Promise<PgTable[]>
export function pgTables(q: PgQuery | PgQueryAsync): Awaitable<PgTable[]> {
  return then(q(PG_SQL.tables), (rows) => {
    const { tables, small } = readTables(rows)
    if (!small.length) return tables
    return then(q(exactCountsSql(small.map((t) => t.name))), (counts) => {
      for (const r of counts) { const t = small[num(r.i)]; t.rows = num(r.n); t.rowsExact = true }
      return tables
    })
  })
}
function readTables(rows: Record<string, unknown>[]): { tables: PgTable[]; small: PgTable[] } {
  const tables = rows.map((r) => {
    const est = num(r.reltuples) >= 0 ? num(r.reltuples) : num(r.n_live_tup)
    return {
      name: String(r.name), rows: Math.max(0, Math.round(est)), rowsExact: false, dataBytes: num(r.data_bytes), indexBytes: num(r.index_bytes), indexCount: num(r.index_count),
      deadRows: num(r.n_dead_tup), lastAnalyze: later(r.last_analyze, r.last_autoanalyze), lastVacuum: later(r.last_vacuum, r.last_autovacuum),
      seqScans: numOrNull(r.seq_scan), indexScans: numOrNull(r.idx_scan), ...(bool(r.locked) ? { locked: true } : {}),
    }
  })
  // Exact counts for every table the statistics call small (and those never analyzed, reltuples = -1), in one round trip.
  // Never for a locked table: COUNT(*) would wait for its lock.
  return { tables, small: tables.filter((t, i) => !t.locked && num(rows[i].reltuples) < EXACT_ROWS_LIMIT && num(rows[i].n_live_tup) < EXACT_ROWS_LIMIT) }
}
