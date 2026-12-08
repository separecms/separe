// P (TES-013): the Postgres connection, in a worker thread. src/store/postgres/db.ts calls it synchronously
// (src/lib/sync-worker.ts). One connection, so statements and transactions run strictly in order, as on node:sqlite.
//
// WS-Y (0.6 security audit):
//  - Y-03: a connection lost inside a transaction used to be replaced silently, so the rest of the "transaction" ran in
//    autocommit on a new connection and COMMIT only warned: partial writes. The worker now tracks BEGIN … COMMIT and,
//    after a loss, fails every statement with `database_connection_lost` until the caller rolls back.
//  - Y-07: server-side timeouts (statement, lock, idle in transaction), so a stuck statement is cancelled by Postgres
//    before the synchronous bridge gives up, and a fixed search_path (no schema hijacking through "$user").
import { workerData, parentPort } from 'node:worker_threads'
import { env } from '../../config.ts'
import { serveSync } from '../../lib/sync-worker.ts'
import { driverOptions } from './connection.ts'
import { quoteIdent } from '../sql.ts'

const { url, ca, schema, timeouts, changes } = workerData as { url: string; ca?: string; schema?: string; timeouts?: { statementMs: number; lockMs: number; idleInTxMs: number }; changes?: SharedArrayBuffer }
/** WS-X: bumped on every NOTIFY separe_changes for this schema; the main thread's read cache compares it. */
const changed = changes ? new Int32Array(changes) : null
const bump = () => { if (changed) Atomics.add(changed, 0, 1) }
/**
 * 2026-12-02: datasets whose documents another connection changed (NOTIFY separe_documents, 032_mirror_foreign_writes.sql),
 * collected until the main thread asks (documentChanges); `changed[1]` counts them. `docsAll`: every dataset (a
 * (re)connect may have missed notifications, or too many datasets to list).
 */
const DOCS_CHANNEL = 'separe_documents'
const docsDirty = new Set<string>()
let docsAll = false
const docsChanged = (id: string | null) => {
  if (!changed) return
  if (id === null || docsDirty.size >= 10_000) { docsAll = true; docsDirty.clear() }
  else if (!docsAll) docsDirty.add(id)
  Atomics.add(changed, 1, 1)
}
/** A separe_documents payload: `<schema> t <dataset id>` (a content commit) or `<schema> v <dataset id>` (its public content version moved). */
function documentNotice(m: { processId?: number; payload?: string }, schema: string, own: number | undefined) {
  if (own !== undefined && m.processId === own) return // this connection's own writes: the store applied them already
  const p = m.payload ?? ''
  const a = p.lastIndexOf(' '), b = a > 0 ? p.lastIndexOf(' ', a - 1) : -1
  if (b < 0 || p.slice(0, b) !== schema) return
  const kind = p.slice(b + 1, a), id = p.slice(a + 1)
  if (kind === 't') docsChanged(id)
  // The content version is cached by the read cache (contentVersion(), ETags of public reads) and its column sends no
  // separe_changes: another process's move of it drops the read cache here.
  else if (kind === 'v') bump()
}
/**
 * TES-434: channels the main thread listens to (PgDatabase.listen): their notifications go to it as messages, outside
 * the synchronous calls. Names are checked identifiers (CHANNEL); LISTEN is repeated after a reconnect.
 */
const listening = new Set<string>()
const CHANNEL = /^[a-z_][a-z0-9_]{0,62}$/
const forward = (m: { channel: string; payload?: string }) => { if (listening.has(m.channel)) parentPort?.postMessage({ notification: { channel: m.channel, payload: m.payload ?? '' } }) }

// WS-X: SEPARE_BENCH_DB_LATENCY_MS adds that much to every round trip (benchmarks: what a managed database 0.5 to 2 ms
// away costs, measured against a local one). Sub-millisecond precise, unlike tc netem in a container.
const addedLatency = Math.max(0, env.num('SEPARE_BENCH_DB_LATENCY_MS'))
const nap = new Int32Array(new SharedArrayBuffer(4))
const roundTrip = () => {
  if (!addedLatency) return
  const end = performance.now() + addedLatency
  if (addedLatency > 1.5) Atomics.wait(nap, 0, 0, addedLatency - 1.5) // timed waits overshoot; spin the rest
  while (performance.now() < end) { /* spin */ }
}

let client: any = null
const named = new Map<string, string>()
/** Inside BEGIN … COMMIT/ROLLBACK on the current connection. */
let inTx = false
/** The connection was lost inside a transaction: the server rolled it back; refuse statements until ROLLBACK. */
let lostTx = false

const isBegin = (sql: string) => /^\s*(BEGIN|START\s+TRANSACTION)\b/i.test(sql)
const isEnd = (sql: string) => /^\s*(COMMIT|END)\b/i.test(sql) || (/^\s*ROLLBACK\b/i.test(sql) && !/^\s*ROLLBACK\s+(TRANSACTION\s+|WORK\s+)?TO\b/i.test(sql))
const isRollback = (sql: string) => /^\s*ROLLBACK\s*;?\s*$/i.test(sql) || /^\s*ROLLBACK\s+(TRANSACTION|WORK)\s*;?\s*$/i.test(sql)

function lost(c: any) {
  if (client !== c) return
  client = null
  if (inTx) { lostTx = true; inTx = false }
}

async function connect() {
  let pg: any
  const mod = 'pg' // a variable specifier: `pg` is an optional dependency without bundled types
  try { pg = await import(mod) } catch {
    throw Object.assign(new Error('SEPARE_DATABASE_URL points at Postgres, but the "pg" driver is not installed'), {
      code: 'pg_driver_missing', hint: 'Install it next to Separe: npm i pg (the Docker image includes it)',
    })
  }
  const { Client, types } = pg.default ?? pg
  // Match node:sqlite results: integers and numerics as numbers, booleans as 1/0.
  types.setTypeParser(20, (v: string) => Number(v))
  types.setTypeParser(1700, (v: string) => Number(v))
  types.setTypeParser(16, (v: string) => (v === 't' ? 1 : 0))
  const t = timeouts
  // WS-X: TCP keepalive, so a managed database's load balancer or NAT does not silently drop the idle connection.
  // TES-529: with SEPARE_DATABASE_CA, the TLS options come from ./connection.ts (the CA as text, not as a file).
  const c = new Client({ ...driverOptions(url, ca), application_name: 'separe', keepAlive: true,
    ...(t?.statementMs ? { statement_timeout: t.statementMs } : {}), ...(t?.lockMs ? { lock_timeout: t.lockMs } : {}),
    ...(t?.idleInTxMs ? { idle_in_transaction_session_timeout: t.idleInTxMs } : {}) })
  // Connection lost (server restart, failover, network): the next call reconnects, unless a transaction was open.
  c.on('error', () => lost(c))
  c.on('end', () => lost(c))
  await c.connect()
  // Y-07: always pin the search_path, so a schema named like the role ("$user") cannot shadow Separe's tables.
  const q = quoteIdent(schema || 'public')
  // TES-507: only when it is missing. Postgres checks the CREATE privilege on the database before it looks whether the
  // schema exists, so `CREATE SCHEMA IF NOT EXISTS` failed for a least-privilege role that owns its schema but may not
  // create others ("permission denied for database"): the setup the hardening guide describes.
  if (schema && !(await c.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount) {
    // 0.84: processes that start at once on a new schema race here. IF NOT EXISTS does not cover it: the loser fails
    // with unique_violation (23505) or duplicate_schema (42P06) when the other commits first. The schema exists then.
    try { await c.query(`CREATE SCHEMA IF NOT EXISTS ${q}`) } catch (e) {
      if (!['23505', '42P06'].includes((e as { code?: string }).code ?? '') || !(await c.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount) throw e
    }
  }
  await c.query(`SET search_path TO ${q}`)
  named.clear()
  // WS-X: cross-process invalidation of the read cache. 000_baseline.sql notifies on writes to the cached
  // tables with the schema as payload, on the channel separe_changes (037_change_trigger_name.sql). A (re)connect may
  // have missed notifications, so it counts as a change too.
  if (changed) {
    const current = (await c.query('SELECT current_schema() AS s')).rows[0]?.s
    c.on('notification', (m: { channel: string; payload?: string; processId?: number }) => {
      if (m.channel === 'separe_changes' && (!m.payload || m.payload === current)) bump()
      else if (m.channel === DOCS_CHANNEL) documentNotice(m, current, c.processID)
    })
    await c.query('LISTEN separe_changes')
    await c.query(`LISTEN ${DOCS_CHANNEL}`)
    bump()
    docsChanged(null)
  }
  c.on('notification', forward)
  for (const ch of listening) await c.query(`LISTEN "${ch}"`)
  client = c
}

/** pg marks a client whose socket ended or failed. */
const dead = (c: any) => client !== c || c._ended === true || c._queryable === false

// One connect at a time: write-behind calls (SyncWorker.post) can arrive while a reconnect is in progress.
let connecting: Promise<void> | null = null
async function ready() {
  if (!client) { connecting ??= connect().finally(() => { connecting = null }); await connecting }
  return client
}

function connectionLost(): Error {
  return Object.assign(new Error('The database connection was lost during a transaction; Postgres rolled the transaction back'), {
    code: 'database_connection_lost', hint: 'Nothing of the transaction was written; retry the request',
  })
}

/**
 * Run one statement (or script) with the transaction bookkeeping. TES-285: a pipelined script (`marks`) may open the
 * transaction (it starts with the deferred BEGIN) and end it (it ends with COMMIT) in the same round trip.
 */
async function run(sql: string, exec: (c: any) => Promise<unknown>, marks?: { begins: boolean; ends: boolean }) {
  const begins = marks ? marks.begins : isBegin(sql)
  const ends = marks ? marks.ends : isEnd(sql)
  if (lostTx) {
    // The server already rolled back; the caller's ROLLBACK ends the failed transaction.
    if (!marks && isRollback(sql)) { lostTx = false; return { rows: [], rowCount: 0 } }
    throw connectionLost()
  }
  const c = await ready()
  try {
    roundTrip()
    const r = await exec(c)
    if (ends) inTx = false
    else if (begins) inTx = true
    return r
  } catch (e) {
    // A statement that failed because the connection died: the open transaction died with it.
    if (dead(c)) {
      const wasInTx = inTx
      lost(c)
      if (wasInTx && !ends) throw connectionLost()
      if (wasInTx) lostTx = false // COMMIT/ROLLBACK itself failed: the caller's transaction is over either way
      throw pgError(e)
    }
    if (marks) {
      // A statement of a pipelined script failed: Postgres skipped the rest of it (COMMIT included), so a transaction
      // the script opened, or that was open before it, is now aborted and waits for the caller's ROLLBACK.
      if (begins || inTx) inTx = true
    } else if (ends) inTx = false
    throw pgError(e)
  }
}

// WS-X: write-behind statements (PgDatabase.defer) are queued and sent together: one round trip for everything that
// accumulated, so a burst of audit entries cannot fill the connection with one round trip each. Every call that waits
// for an answer sends the queue first, so it runs after them (the order the main thread issued them in).
let deferred: [string, unknown[]][] = []
let flushing: Promise<void> | null = null
async function flushDeferred(): Promise<void> {
  while (flushing) await flushing
  if (!deferred.length) return
  const items = deferred.splice(0, 500)
  flushing = (async () => {
    try {
      if (items.length === 1) await query(items[0][0], items[0][1], true)
      else await run(items[0][0], async (c) => c.query(items.map(([sql, params]) => inline(c, sql, params)).join(';\n')))
    } catch (e) {
      // One failing statement fails the whole multi-statement query (it is one implicit transaction): retry one by one.
      if (items.length > 1) for (const [sql, params] of items) await query(sql, params, true).catch((err) => console.error(`[separe] deferred statement failed: ${(err as Error)?.message ?? err}`))
      else console.error(`[separe] deferred statement failed: ${(e as Error)?.message ?? e}`)
    }
  })()
  try { await flushing } finally { flushing = null }
  if (deferred.length) await flushDeferred()
}

/**
 * TES-507: Postgres text cannot hold the character U+0000, SQLite can. A value with one (a title pasted from a broken
 * source, `%00` in a search or in the path of a refused request) failed the statement with "invalid byte sequence",
 * or the whole write batch with "invalid message format": a document with such a title could not be deleted and a
 * search for it answered 500. So a parameter with the character is changed on the way in, by where it stands:
 *  - a value the statement stores (after VALUES, SET or SELECT) loses the character;
 *  - TES-509: a value it only compares with (after WHERE, ON, HAVING, JOIN or USING) becomes NULL. No stored text
 *    holds the character, so the comparison matches nothing: an id or an email with it never finds the row without
 *    it (stripped, `a\u0000b` matched `ab`). A parameter that stands in both places is stored, so it is stripped.
 */
const NUL = '\u0000'
const hasNul = (v: unknown) => typeof v === 'string' && v.includes(NUL)
/** The placeholders of a statement that stand only where values are compared (by statement text; a few thousand kept). */
const comparedOnly = new Map<string, Set<number>>()
function compared(sql: string): Set<number> {
  let out = comparedOnly.get(sql)
  if (out) return out
  const stored = new Set<number>(), cmp = new Set<number>()
  let storing = false
  for (const m of sql.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\d+)|\b(VALUES|SET|SELECT|WHERE|ON|HAVING|JOIN|USING)\b/gi)) {
    if (m[1]) (storing ? stored : cmp).add(Number(m[1]))
    else if (m[2]) storing = /^(VALUES|SET|SELECT)$/i.test(m[2])
  }
  out = new Set([...cmp].filter((n) => !stored.has(n)))
  if (comparedOnly.size < 5000) comparedOnly.set(sql, out)
  return out
}
/** The parameters as Postgres can take them (see above); the same array when none holds the character. */
function pgValues(sql: string, params: unknown[]): unknown[] {
  if (!params.some(hasNul)) return params
  const cmp = compared(sql)
  return params.map((v, i) => (hasNul(v) ? (cmp.has(i + 1) ? null : (v as string).replaceAll(NUL, '')) : v))
}

/** One statement with parameters. Statements are prepared once per connection (named). */
async function query(sql: string, params: unknown[], fromFlush = false) {
  if (!fromFlush) await flushDeferred()
  return run(sql, async (c) => {
    let name = named.get(sql)
    if (!name && named.size < 2000) named.set(sql, (name = `t${named.size + 1}`))
    const r = await c.query({ name, text: sql, values: pgValues(sql, params) })
    return { rows: r.rows, rowCount: r.rowCount ?? 0 }
  })
}

serveSync({
  async connect() { const c = await ready(); const r = await c.query('SELECT current_schema() AS schema, version() AS version'); return r.rows[0] },
  query: (sql: string, params: unknown[]) => query(sql, params),
  /** WS-X: queue a write-behind statement (sent with the next flush; see flushDeferred). */
  defer(sql: string, params: unknown[]) {
    deferred.push([sql, params])
    // A short delay gathers the write-behind statements of a whole request (audit, activity, content version) into
    // one round trip; a call that waits for an answer sends them earlier.
    if (deferred.length === 1) setTimeout(() => { flushDeferred().catch(() => {}) }, 2)
  },
  /**
   * WS-X: several statements in one round trip. node-postgres sends one query at a time, so N parameterized
   * statements would be N network round trips; one simple-protocol query with several statements is one: parameters
   * become escaped literals. Results: one { rows, rowCount } per statement.
   */
  async batch(items: [string, unknown[]][]) {
    if (items.length === 1) return [await query(items[0][0], items[0][1])]
    await flushDeferred()
    // Batches hold writes only (never BEGIN/COMMIT): the first statement stands for the transaction bookkeeping.
    return run(items[0][0], async (c) => {
      const r = await c.query(items.map(([sql, params]) => inline(c, sql, params)).join(';\n'))
      return (Array.isArray(r) ? r : [r]).map((x: any) => ({ rows: x.rows ?? [], rowCount: x.rowCount ?? 0 }))
    })
  },
  /**
   * TES-285: statements the main thread held back inside a transaction (the BEGIN with its write lock, write batches)
   * sent together with the statement that needs an answer (a read, or COMMIT): one round trip instead of one each.
   * One simple-protocol query, parameters inlined as for `batch`. Returns the results of the last `tail` statements
   * (every item after the first is one statement; the BEGIN item may be two).
   */
  async pipeline(items: [string, unknown[]][], tail = 1) {
    await flushDeferred()
    const begins = items.some(([sql]) => isBegin(sql))
    const ends = isEnd(items[items.length - 1][0])
    return run(items[0][0], async (c) => {
      const r = await c.query(items.map(([sql, params]) => inline(c, sql, params)).join(';\n'))
      return tail ? (Array.isArray(r) ? r : [r]).slice(-tail).map((x: any) => ({ rows: x.rows ?? [], rowCount: x.rowCount ?? 0 })) : [] // TES-570: 0 = the held-back statements alone
    }, { begins, ends })
  },
  /** A script (several statements, no parameters). */
  async exec(sql: string) {
    await flushDeferred()
    await run(sql, (c) => c.query(sql))
  },
  /** 2026-12-02: the datasets other connections changed since the last call (PgDatabase.documentChanges); no round trip. */
  documentChanges() {
    const out = { all: docsAll, datasets: [...docsDirty] }
    docsAll = false
    docsDirty.clear()
    return out
  },
  /** TES-434: forward this channel's notifications to the main thread (PgDatabase.listen). */
  async listen(channel: string) {
    if (!CHANNEL.test(channel)) throw new Error(`Bad channel name ${JSON.stringify(channel).slice(0, 80)}`)
    if (listening.has(channel)) return
    listening.add(channel)
    const sql = `LISTEN "${channel}"`
    await run(sql, (c) => c.query(sql))
  },
  async unlisten(channel: string) {
    if (!listening.delete(channel) || !client) return
    await client.query(`UNLISTEN "${channel}"`).catch(() => {})
  },
  async close() { await flushDeferred().catch(() => {}); if (client) { const c = client; client = null; await c.end().catch(() => {}) } },
})

/** Replace $n placeholders (outside quoted text) with literals: unknown-typed strings that take the column's type. */
function inline(c: any, sql: string, params: unknown[]): string {
  const values = pgValues(sql, params)
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\d+)/g, (m, n: string | undefined) => {
    if (n === undefined) return m
    const v = values[Number(n) - 1]
    if (v === null || v === undefined) return 'NULL'
    // A Buffer arrives as a plain Uint8Array (structured clone through the worker port).
    if (v instanceof Uint8Array) return `'\\x${Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')}'::bytea`
    return c.escapeLiteral(String(v))
  })
}

function pgError(e: any) {
  if (e?.code === 'database_connection_lost') return e
  const err = new Error(e?.message ?? String(e)) as Error & { code?: string; detail?: string }
  err.code = e?.code ? `PG_${e.code}` : undefined
  err.detail = e?.detail
  return err
}
