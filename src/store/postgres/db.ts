// P (TES-013): a Postgres database with the synchronous node:sqlite surface the stores use (prepare → get / all /
// run, exec, isTransaction, close). Every store of src/store/sqlite and the modules that keep their tables in the admin
// database run on it unchanged: statements are translated once (./dialect.ts) and executed in a worker thread that owns
// the connection (./worker.ts, src/lib/sync-worker.ts). Schema: ./migrations/000_baseline.sql and the
// numbered files after it (../migrations.ts).
import { randomBytes } from 'node:crypto'
import { SyncWorker, workerUrl } from '../../lib/sync-worker.ts'
import { SepareError } from '../../lib/errors.ts'
import { translate, schemaLock, type Translated } from './dialect.ts'
import { isTrackedTable, TRACKED_COLUMNS } from '../read-cache.ts'
import { migrationsDir, runMigrations, type MigrationTarget } from '../migrations.ts'
import { schemaChecksum, schemaDump } from '../schema-dump.ts'
import { databaseCa } from './connection.ts'
import { quoteIdent } from '../sql.ts'

type Row = Record<string, unknown>
export interface RunResult { changes: number; lastInsertRowid: number }

/** Advisory lock class that serializes migrations when several processes start at once (per schema since TES-282). */
const MIGRATION_LOCK = 7_413_001

/** Redact the password of a connection URL for logs and error messages (also `password` / `sslpassword` / `sslkey` parameters, WS-Y). */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url)
    if (u.password) u.password = '***'
    for (const k of [...u.searchParams.keys()]) if (/pass|secret|sslkey|token/i.test(k)) u.searchParams.set(k, '***')
    return u.toString()
  } catch { return 'postgres://…' }
}

function param(v: unknown): unknown {
  if (v === undefined) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'bigint') return v.toString()
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength)
  return v
}

/**
 * WS-X: the table a write statement changes, when it is one the read cache tracks (src/store/read-cache.ts).
 * `UPDATE datasets SET content_version …` runs on every commit and changes no cached column, so it does not count.
 */
export function trackedWrite(sql: string): boolean {
  const m = sql.match(/^\s*(?:WITH\b[\s\S]*?\)\s*)?(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i)
  if (!m || !isTrackedTable(m[1].toLowerCase())) return false
  const table = m[1].toLowerCase()
  const cols = TRACKED_COLUMNS[table]
  if (cols && /^\s*UPDATE\b/i.test(sql)) {
    // TES-292: an UPDATE counts only when it sets a cached column (the SET list ends at WHERE).
    const set = /\bSET\b([\s\S]*?)(?:\bWHERE\b|$)/i.exec(sql)?.[1] ?? ''
    const assigned = [...set.matchAll(/"?([A-Za-z_][A-Za-z0-9_]*)"?\s*=/g)].map((x) => x[1].toLowerCase())
    return assigned.some((c) => cols.includes(c))
  }
  return true
}

/** WS-Y (Y-03): a transaction lost with its connection is a retryable 503 for clients, not an opaque 500. */
function asSepare<T>(fn: () => T): T {
  try { return fn() } catch (e) {
    const err = e as Error & { code?: string; hint?: string }
    if (err.code === 'database_connection_lost') throw new SepareError(503, 'database_connection_lost', err.message, { hint: err.hint, headers: { 'Retry-After': '1' } })
    throw e
  }
}

class PgStatement {
  #db: PgDatabase
  #t: Translated & { tracked?: boolean }
  readonly sourceSQL: string
  constructor(db: PgDatabase, sql: string, t: Translated & { tracked?: boolean }) { this.#db = db; this.#t = t; this.sourceSQL = sql }
  #exec(params: unknown[]) {
    if (this.#t.sql === null) return { rows: [] as Row[], rowCount: 0 }
    return this.#db.query(this.#t.sql, params.map(param), !!this.#t.tracked)
  }
  get(...params: unknown[]): Row | undefined { return this.#exec(params).rows[0] }
  all(...params: unknown[]): Row[] { return this.#exec(params).rows }
  run(...params: unknown[]): RunResult { return { changes: this.#exec(params).rowCount, lastInsertRowid: 0 } }
  *iterate(...params: unknown[]): IterableIterator<Row> { yield* this.all(...params) }
}

interface PgOptions {
  /** Postgres schema (search_path). A `*` is replaced by a random suffix (test isolation). Default: public (pinned since 0.8, Y-07; the role's search_path and URL options are ignored). */
  schema?: string
  /** Statement timeout of the synchronous bridge in ms. */
  timeoutMs?: number
  /** WS-Y (Y-07): server-side timeouts in ms (0 = off). Default from the URL parameters, see databaseTimeouts(). */
  timeouts?: { statementMs: number; lockMs: number; idleInTxMs: number }
  /** TES-285: hold BEGIN and queued write batches back until the next statement that needs an answer. Default: on unless the URL has `pipeline=0`. */
  pipeline?: boolean
}

const msParam = (v: string | null, d: number) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : d }
/** Separe's own SEPARE_DATABASE_URL query parameters (removed before the URL reaches the driver). */
const OWN_PARAMS = ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout', 'pipeline']
/**
 * WS-Y (Y-07): Postgres cancels a statement after 30 s, a lock wait after 15 s, and ends a session idle inside a
 * transaction after 60 s, so a stuck query never holds the (blocking) bridge until its own 60 s timeout.
 * 0.17: set them as URL parameters (ms, 0 = off): `?statement_timeout=30000&lock_timeout=15000&idle_in_transaction_session_timeout=60000`.
 */
function databaseTimeouts(url?: string) {
  let q = new URLSearchParams()
  try { if (url) q = new URL(url).searchParams } catch { /* not a URL: defaults */ }
  return {
    statementMs: msParam(q.get('statement_timeout'), 30_000),
    lockMs: msParam(q.get('lock_timeout'), 15_000),
    idleInTxMs: msParam(q.get('idle_in_transaction_session_timeout'), 60_000),
  }
}
/** TES-285: `?pipeline=0` turns pipelining off. */
function databasePipeline(url?: string): boolean {
  try { return url ? new URL(url).searchParams.get('pipeline') !== '0' : true } catch { return true }
}
/** The URL for the driver, without Separe's own parameters. */
export function driverUrl(url: string): string {
  try {
    const u = new URL(url)
    if (!OWN_PARAMS.some((k) => u.searchParams.has(k))) return url
    for (const k of OWN_PARAMS) u.searchParams.delete(k)
    return u.toString()
  } catch { return url }
}

/**
 * TES-570: about this many bytes of held-back statements are sent at once, inside the open transaction, without waiting
 * for the statement that needs an answer (tests lower it). A restore of 200,000 articles queued 2.3 GB, copied it to
 * the worker and joined it into one query text, past V8's longest string. Ordinary commits stay far below it: one round trip.
 */
export const PG_LIMITS = { pendingBytes: 8 << 20 }

/** About the bytes a held-back statement sends (its text and parameters). */
function itemBytes([sql, params]: [string, unknown[]]): number {
  let n = sql.length
  for (const v of params) n += typeof v === 'string' ? v.length : v instanceof Uint8Array ? v.byteLength : 8
  return n
}

/** Open databases, flushed when the process exits (write-behind statements). */
const OPEN = new Set<PgDatabase>()
let exitHooked = false
/** TES-434: a NOTIFY channel name (an identifier; LISTEN quotes it). */
const CHANNEL = /^[a-z_][a-z0-9_]{0,62}$/

export class PgDatabase {
  readonly dialect = 'postgres' as const
  worker: SyncWorker
  readonly url: string
  readonly schema: string | undefined
  #tx = 0
  #open = true
  #pk = new Map<string, string[]>()
  #translated = new Map<string, Translated & { tracked?: boolean }>()
  /** WS-X: writes to read-cache tables by this connection, and NOTIFYs from any connection (bumped by the worker). */
  #local = 0
  /**
   * Bumped by the worker: [0] NOTIFYs of read-cache tables (any connection), [1] 2026-12-02: content commits of other
   * connections (../document-changes.ts).
   */
  #notified = new Int32Array(new SharedArrayBuffer(8))
  #documentsSeen = 0
  /**
   * WS-X: for /v1/instance/metrics and tests. roundTrips: calls the event loop waited for (a batch is one); statements: SQL
   * statements sent (batched and deferred ones included); deferred: write-behind statements; ms: time spent waiting.
   */
  stats = { roundTrips: 0, statements: 0, batches: 0, deferred: 0, ms: 0, pipelined: 0 }
  /**
   * TES-285: statements held back inside the open transaction (the BEGIN with its write lock, queued write batches),
   * sent in front of the next statement that needs an answer, or with COMMIT. A ROLLBACK before anything was sent
   * costs no round trip at all.
   */
  readonly pipelining: boolean
  #pending: [string, unknown[]][] = []
  /** TES-570: about the bytes of #pending (PG_LIMITS.pendingBytes). */
  #pendingBytes = 0
  /** Something of the open transaction has reached the server (a ROLLBACK must be sent). */
  #sent = false
  /** TES-434: NOTIFY channels this connection listens to, with their callbacks. */
  #listeners = new Map<string, Set<(payload: string) => void>>()
  #offMessage: (() => void) | null = null

  constructor(url: string, opts: PgOptions = {}) {
    this.url = url
    this.schema = opts.schema?.includes('*') ? opts.schema.replace('*', randomBytes(6).toString('hex')) : opts.schema
    this.pipelining = opts.pipeline ?? databasePipeline(url)
    const ca = databaseCa() // TES-529: SEPARE_DATABASE_CA; a value without a certificate fails here, before connecting
    this.worker = new SyncWorker(workerUrl('./worker.ts', import.meta.url), { url: driverUrl(url), ca, schema: this.schema, timeouts: opts.timeouts ?? databaseTimeouts(url), changes: this.#notified.buffer }, { timeoutMs: opts.timeoutMs ?? 60_000, name: 'separe-postgres' })
    // WS-X: a process that exits right after a write-behind statement (CLI commands) must not lose it.
    OPEN.add(this)
    if (OPEN.size === 1 && !exitHooked) { exitHooked = true; process.once('exit', () => { for (const d of OPEN) d.flush() }) }
    try { this.worker.call('connect') } catch (e) {
      const err = e as Error & { code?: string; hint?: string }
      this.worker.close()
      if (err.code === 'pg_driver_missing') throw new SepareError(500, 'pg_driver_missing', err.message, { hint: err.hint })
      throw new SepareError(500, 'database_unavailable', `Cannot connect to Postgres at ${redactUrl(url)}: ${err.message}`, { hint: 'Check SEPARE_DATABASE_URL and that the server accepts connections' })
    }
  }

  get isOpen() { return this.#open }
  /** WS-X: changes whenever a table of the read cache may have changed (src/store/read-cache.ts). */
  changeVersion(): number { return this.#local + Atomics.load(this.#notified, 0) }
  /** WS-X: this connection wrote to a tracked table. */
  changed() { this.#local++ }
  /**
   * 2026-12-02: the datasets whose documents other connections changed since the last call (`all`: after a reconnect,
   * when notifications may have been missed); null when nothing. A shared-memory read on the normal path; the worker is
   * asked (no database round trip) only when its counter moved.
   */
  documentChanges(): { all: boolean; datasets: string[] } | null {
    const n = Atomics.load(this.#notified, 1)
    if (n === this.#documentsSeen || !this.#open) return null
    this.#documentsSeen = n
    return this.worker.call<{ all: boolean; datasets: string[] }>('documentChanges')
  }
  /** True inside BEGIN … COMMIT/ROLLBACK (savepoints nest inside it), like DatabaseSync.isTransaction. */
  get isTransaction() { return this.#tx > 0 }

  #translate(sql: string): Translated & { tracked?: boolean } {
    let t = this.#translated.get(sql)
    if (!t) {
      t = { ...translate(sql, (table) => this.primaryKey(table)), tracked: trackedWrite(sql) }
      if (this.#translated.size > 5000) this.#translated.clear()
      this.#translated.set(sql, t)
    }
    return t
  }

  prepare(sql: string): PgStatement { return new PgStatement(this, sql, this.#translate(sql)) }

  /** One translated statement that needs its answer; the held-back statements of the transaction go in front of it. */
  query(sql: string, params: unknown[], tracked = false): { rows: Row[]; rowCount: number } {
    const t0 = performance.now()
    try {
      if (this.#pending.length) return this.#pipeline([[sql, params]])[0]
      return asSepare(() => this.worker.call<{ rows: Row[]; rowCount: number }>('query', [sql, params]))
    } finally {
      this.stats.roundTrips++; this.stats.statements++; this.stats.ms += performance.now() - t0
      if (this.#tx) this.#sent = true
      if (tracked) this.changed()
    }
  }

  /** A statement in Postgres's own SQL (no translation from the SQLite dialect); its rows. */
  native(sql: string, params: unknown[] = []): Row[] { return this.query(sql, params).rows }

  /** TES-285: send the held-back statements followed by `items` in one round trip; the results of `items`. */
  #pipeline(items: [string, unknown[]][]): { rows: Row[]; rowCount: number }[] {
    const sent = [...this.#pending, ...items]
    this.stats.pipelined += this.#pending.length
    this.#pending = []
    this.#pendingBytes = 0
    this.#sent = true
    return asSepare(() => this.worker.call<{ rows: Row[]; rowCount: number }[]>('pipeline', [sent, items.length]))
  }

  /**
   * TES-570: send the held-back statements now, inside the open transaction, and wait for them (no results). A failure
   * aborts the transaction, as it would have at COMMIT; nothing of it is visible to other connections before COMMIT.
   */
  #sendPending() {
    const t0 = performance.now()
    try { this.#pipeline([]) } finally {
      this.stats.roundTrips++; this.stats.ms += performance.now() - t0
    }
  }

  /** Run a script without parameters. Transaction control statements update isTransaction. */
  exec(sql: string): void {
    const t = this.#translate(sql)
    if (t.sql === null) return
    const s = sql.trim().toUpperCase()
    const begin = /^(BEGIN|START TRANSACTION)\b/.test(s)
    const end = /^(COMMIT|END)\b/.test(s) || (/^ROLLBACK\b/.test(s) && !/^ROLLBACK\s+(TRANSACTION\s+|WORK\s+)?TO\b/.test(s))
    // WS-X: scripts other than transaction control may change anything the read cache holds.
    if (!/^(BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/.test(s)) this.changed()
    // TES-285: BEGIN (and its write lock) waits for the transaction's first statement that needs an answer.
    if (begin && this.pipelining && !this.#tx) { this.#pending = [[t.sql, []]]; this.#pendingBytes = 0; this.#sent = false; this.#tx = 1; this.stats.statements++; return }
    if (/^ROLLBACK\b/.test(s) && end) {
      const unsent = !this.#sent
      this.#pending = [] // never reached the server: nothing to undo there
      this.#pendingBytes = 0
      if (unsent && this.#tx) { this.#tx = 0; return }
    }
    const t0 = performance.now()
    try {
      if (this.#pending.length) this.#pipeline([[t.sql, []]])
      else asSepare(() => this.worker.call('exec', [t.sql]))
    } catch (e) {
      // A BEGIN IMMEDIATE whose write lock failed must not leave the connection inside an aborted transaction.
      if (begin) { try { this.worker.call('exec', ['ROLLBACK']) } catch { /* connection lost */ } }
      throw e
    } finally {
      this.stats.roundTrips++; this.stats.statements++; this.stats.ms += performance.now() - t0
      if (this.#tx) this.#sent = true
    }
    if (begin) { this.#tx = 1; this.#sent = true }
    else if (end) { this.#tx = 0; this.#sent = false }
  }

  /**
   * WS-X: several write statements in one round trip (src/store/sqlite/db.ts runBatch). Results are the row counts.
   * Inside a transaction a failure aborts it, as a failing single statement would.
   */
  batch(items: [string, unknown[]][]): RunResult[] {
    const { sent, tracked } = this.#prepareBatch(items)
    if (!sent.length) return []
    const t0 = performance.now()
    try {
      const rows = this.#pending.length ? this.#pipeline(sent) : asSepare(() => this.worker.call<{ rowCount: number }[]>('batch', [sent]))
      return rows.map((r) => ({ changes: r.rowCount, lastInsertRowid: 0 }))
    } finally {
      this.stats.roundTrips++; this.stats.statements += sent.length; this.stats.batches++; this.stats.ms += performance.now() - t0
      if (this.#tx) this.#sent = true
      if (tracked) this.changed()
    }
  }

  #prepareBatch(items: [string, unknown[]][]): { sent: [string, unknown[]][]; tracked: boolean } {
    const sent: [string, unknown[]][] = []
    let tracked = false
    for (const [sql, params] of items) {
      const t = this.#translate(sql)
      if (t.sql === null) continue
      if (t.tracked) tracked = true
      sent.push([t.sql, params.map(param)])
    }
    return { sent, tracked }
  }

  /**
   * TES-285: write statements whose row counts nobody needs, inside a transaction: held back and sent with the next
   * statement that needs an answer (usually COMMIT), so BEGIN, the writes and COMMIT take one round trip. A failure
   * surfaces there and aborts the transaction, as it would have here. Outside a transaction (or with pipelining off)
   * this is `batch`.
   */
  queue(items: [string, unknown[]][]): void {
    if (!this.#tx || !this.pipelining) { this.batch(items); return }
    const { sent, tracked } = this.#prepareBatch(items)
    for (const item of sent) { this.#pending.push(item); this.#pendingBytes += itemBytes(item) } // not push(...sent): a large commit (an import) overflows the stack as arguments
    this.stats.statements += sent.length
    if (tracked) this.changed()
    // TES-570: a large commit (a restore of a whole dataset) goes in parts, inside the same transaction.
    if (this.#pendingBytes >= PG_LIMITS.pendingBytes) this.#sendPending()
  }

  /**
   * WS-X: a write nobody waits for (audit log, activity, last-used stamps): sent to the connection's worker without
   * blocking the event loop. Later statements on this connection run after it. Inside a transaction it runs at once
   * (it must commit or roll back with the transaction). A failure is logged, not thrown.
   */
  defer(sql: string, params: unknown[]): void {
    if (this.isTransaction) { this.queue([[sql, params]]); return } // TES-285: rides with the transaction's next round trip
    const t = this.#translate(sql)
    if (t.sql === null) return
    if (t.tracked) this.changed()
    this.stats.statements++; this.stats.deferred++
    this.worker.post('defer', [t.sql, params.map(param)])
  }

  /** Primary-key columns of a table in the current schema (cached). */
  primaryKey(table: string): string[] | undefined {
    if (this.#pk.has(table)) return this.#pk.get(table)
    const rows = this.worker.call<{ rows: { column_name: string }[] }>('query', [`SELECT a.attname AS column_name FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = to_regclass($1) AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`, [table]]).rows
    const keys = rows.map((r) => r.column_name)
    this.#pk.set(table, keys)
    return keys.length ? keys : undefined
  }

  /**
   * TES-434: listen to a NOTIFY channel (a fixed identifier, never user input). `fn` gets each notification's payload on
   * the event loop; notifications sent by any connection to this database arrive, this one's own included. Returns the
   * unsubscribe. The worker repeats LISTEN after a reconnect (notifications sent while it was away are lost).
   */
  listen(channel: string, fn: (payload: string) => void): () => void {
    if (!CHANNEL.test(channel)) throw new Error(`Bad channel name ${JSON.stringify(channel).slice(0, 80)}`)
    let set = this.#listeners.get(channel)
    if (!set) {
      this.#listeners.set(channel, (set = new Set()))
      this.#offMessage ??= this.worker.onMessage((m) => {
        const n = (m as { notification?: { channel?: unknown; payload?: unknown } } | null)?.notification
        if (!n || typeof n.channel !== 'string' || typeof n.payload !== 'string') return
        for (const f of this.#listeners.get(n.channel) ?? []) { try { f(n.payload) } catch (e) { console.error(`[separe] ${n.channel} listener failed`, e) } }
      })
      asSepare(() => this.worker.call('listen', [channel]))
    }
    set.add(fn)
    return () => {
      const cur = this.#listeners.get(channel)
      if (!cur?.delete(fn) || cur.size) return
      this.#listeners.delete(channel)
      if (!this.#listeners.size) { this.#offMessage?.(); this.#offMessage = null }
      if (this.#open) { try { this.worker.post('unlisten', [channel]) } catch { /* closed */ } }
    }
  }

  /** TES-434: NOTIFY a channel (write-behind: nobody waits; inside a transaction it is sent when the transaction commits). */
  notify(channel: string, payload: string): void {
    if (!CHANNEL.test(channel)) throw new Error(`Bad channel name ${JSON.stringify(channel).slice(0, 80)}`)
    this.defer('SELECT pg_notify(?, ?)', [channel, payload])
  }

  /** WS-X: wait until every write-behind statement has run (a round trip queued behind them). */
  flush() { if (this.#open && this.stats.deferred) { try { this.worker.call('query', ['SELECT 1', []]) } catch { /* connection lost */ } } }

  close() { if (this.#open) { this.flush(); OPEN.delete(this); this.#open = false; this.#offMessage?.(); this.#listeners.clear(); this.worker.close() } }
}

/** Open a Postgres database and apply pending migrations. `migrationsDir` is for tests (a sample migration on top of the baseline). */
export function openPostgres(url: string, opts: PgOptions & { migrationsDir?: string } = {}): PgDatabase {
  const { migrationsDir: dir, ...pgOptions } = opts
  const db = new PgDatabase(url, pgOptions)
  try { migrate(db, dir) } catch (e) { db.close(); throw e } // do not leave the worker thread (and its connection) behind
  return db
}

/** Apply the migration files of `dir` (default: ./migrations) that are not recorded in _migrations_applied, in order. */
export function migrate(db: PgDatabase, dir = migrationsDir('postgres')) {
  const applied = runMigrations(postgresTarget(db), dir).length
  // WS-X: fresh planner statistics for the tables of this schema after a schema change (new indexes have none until
  // autovacuum gets to them). Only this schema's tables: a bare ANALYZE would visit every schema of the database.
  if (applied) {
    const tables = (db.prepare(`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`).all() as { name: string }[]).map((r) => quoteIdent(r.name))
    // Best effort: statistics are an optimization, a failure (e.g. statement_timeout on a huge table) must not stop the start.
    if (tables.length) { try { db.exec(`ANALYZE ${tables.join(', ')}`) } catch (e) { console.warn(`[separe] ANALYZE after migrations failed: ${(e as Error).message}`) } }
  }
}

/**
 * The migration runner's view of a Postgres schema (../migrations.ts). DDL is transactional on Postgres, so each
 * migration (and a squash stamp) is one transaction, under an advisory lock per schema.
 */
export function postgresTarget(db: PgDatabase): MigrationTarget {
  const target: MigrationTarget = {
    engine: 'postgres', label: `The Postgres schema ${db.schema ?? 'public'}`,
    // Under the migration lock: processes that start at once on a new schema would race on CREATE TABLE IF NOT EXISTS
    // (unique_violation on the table's type). The lock is not needed once the table exists, so look first.
    ensureTable: () => {
      if (db.prepare("SELECT 1 AS one FROM pg_class WHERE relname = '_migrations_applied' AND relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())").get()) return
      target.transaction(() => db.exec('CREATE TABLE IF NOT EXISTS _migrations_applied (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'))
    },
    applied: () => (db.prepare('SELECT name FROM _migrations_applied').all() as { name: string }[]).map((r) => r.name),
    transaction: (fn) => {
      db.exec('BEGIN')
      try {
        db.exec('SET LOCAL statement_timeout = 0; SET LOCAL lock_timeout = 0') // WS-Y: a migration may legitimately run longer than a request statement
        db.prepare(`SELECT pg_advisory_xact_lock(${schemaLock(MIGRATION_LOCK)})`).get()
        fn()
        db.exec('COMMIT')
      } catch (e) {
        try { db.exec('ROLLBACK') } catch { /* connection lost */ }
        throw e
      }
    },
    exec: (sql) => { db.worker.call('exec', [sql]) },
    record: (names) => { const at = new Date().toISOString(); for (const n of names) db.prepare('INSERT INTO _migrations_applied (name, applied_at) VALUES (?, ?)').run(n, at) },
    forget: (names) => { for (const n of names) db.prepare('DELETE FROM _migrations_applied WHERE name = ?').run(n) },
    checksum: () => schemaChecksum(schemaDump(db)),
  }
  return target
}
