// TES-995: the connection to the Postgres database of the analytics: a small pool of its own on the server's thread, always
// asynchronous. The content's connection (../../store/postgres/db.ts) blocks the thread that asks; nothing here ever does,
// so a slow or lost analytics database costs the content nothing.
//
// Everything runs in transactions that set what they need themselves (SET LOCAL: the schema, timeouts), and locks end with
// the transaction. Nothing is kept on a connection, so a pooler in transaction mode (PgBouncer) works.
import { SepareError } from '../../lib/errors.ts'
import { quoteIdent } from '../../store/sql.ts'
import { databaseCa, driverOptions, loadDriver } from '../../store/postgres/connection.ts'
import { driverUrl, redactUrl } from '../../store/postgres/db.ts'

export interface PgTarget {
  url: string
  /** The schema of the analytics tables; nothing else is in it. */
  schema: string
}
export type Row = Record<string, any>
/** A connection inside a transaction. */
export interface Tx { query(sql: string, args?: unknown[]): Promise<{ rows: Row[]; rowCount: number }> }
export interface TxOptions {
  /** `read`: one consistent state, nothing may be written. `flush`: the commit does not wait for the disk (as analytics.db). */
  mode?: 'read' | 'write' | 'flush'
  /** How long one statement, and one wait for a lock, may take (ms). */
  statementMs?: number; lockMs?: number
  /** End the connection when the transaction is not done after this time (ms). */
  deadlineMs?: number
}

const POOL = {
  /** One for the flush, one for the upkeep, three for reads (./reader.ts). */
  max: 5,
  connectMs: 5000, idleMs: 30_000,
  /** A statement without an answer after its server-side timeout and this: the connection is dead. */
  graceMs: 5000,
}
/** Classes of advisory locks, with the schema as the second key (the content uses 7413001 to 7413003). */
export const LOCKS = { migrate: 7_413_011, tiers: 7_413_012, upkeep: 7_413_013, partitions: 7_413_014 } as const
/** SQL: the key pair of a lock of this schema. */
export const lockKey = (cls: number): string => `${cls}, hashtext(current_schema())`

/** The SQLSTATE of an error, or null: the connection failed, not a statement. */
export const sqlState = (e: unknown): string | null => { const c = (e as { code?: unknown })?.code; return typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c) && !/^E[A-Z]{4}$/.test(c) ? c : null }
/** Another transaction was in the way: the same work succeeds when it is done again. */
export const isContention = (e: unknown): boolean => ['40001', '40P01', '55P03'].includes(sqlState(e) ?? '')
/** The rows themselves cannot be stored, however often they are sent (a value out of range, an index entry too long). */
export const isBadData = (e: unknown): boolean => /^(22|23|54)/.test(sqlState(e) ?? '')

export class AnalyticsDb {
  readonly target: PgTarget
  /** Where it is, without the password. */
  readonly label: string
  #pool: any = null
  #opening: Promise<any> | null = null
  #closed = false

  constructor(target: PgTarget) { this.target = target; this.label = `${redactUrl(target.url)} (schema ${target.schema})` }

  async #connect(): Promise<any> {
    const { Pool, types } = await loadDriver('SEPARE_ANALYTICS_DATABASE_URL')
    // The numbers as node:sqlite gives them: int8 and numeric as numbers.
    const parsers: Record<number, (v: string) => unknown> = { 20: Number, 1700: Number }
    const pool = new Pool({
      ...driverOptions(driverUrl(this.target.url), databaseCa()), application_name: 'separe-analytics', keepAlive: true,
      max: POOL.max, connectionTimeoutMillis: POOL.connectMs, idleTimeoutMillis: POOL.idleMs, allowExitOnIdle: true,
      types: { getTypeParser: (oid: number, format: string) => parsers[oid] ?? types.getTypeParser(oid, format) },
    })
    pool.on('error', () => { /* an idle connection ended (a restart of Postgres): the next use opens a new one */ })
    return pool
  }
  async #ready(): Promise<any> {
    if (this.#closed) throw new Error('The connection to the analytics database is closed')
    return (this.#pool ??= await (this.#opening ??= this.#connect().finally(() => { this.#opening = null })))
  }

  /** Run `fn` in one transaction: committed when it resolves, rolled back when it throws. */
  async tx<T>(fn: (c: Tx) => Promise<T>, o: TxOptions = {}): Promise<T> {
    const pool = await this.#ready()
    const client = await pool.connect()
    const statementMs = o.statementMs ?? 30_000, lockMs = o.lockMs ?? 10_000
    let dead: Error | null = null
    // The driver has no timeout of its own that also ends the connection: a server that vanished never answers.
    let alarm: ((e: Error) => void) | null = null
    const lost = (e: Error) => { dead ??= e; alarm?.(e) }
    client.on('error', lost)
    const timed = async <R>(p: Promise<R>, ms: number): Promise<R> => {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<never>((_, reject) => { alarm = reject; timer = setTimeout(() => lost(new Error(`The analytics database did not answer in ${Math.round(ms / 1000)} seconds`)), ms) })
      p.catch(() => { /* answered after the alarm */ })
      try { return await Promise.race([p, late]) } finally { clearTimeout(timer); alarm = null }
    }
    const end = o.deadlineMs === undefined ? Infinity : Date.now() + o.deadlineMs
    const run = async (sql: string, args?: unknown[]) => {
      if (dead) throw dead
      const r = await timed(args ? client.query(sql, args) : client.query(sql), Math.min(end - Date.now(), statementMs + POOL.graceMs)) as { rows?: Row[]; rowCount?: number }
      return { rows: r.rows ?? [], rowCount: r.rowCount ?? 0 }
    }
    try {
      const set = [`search_path TO ${quoteIdent(this.target.schema)}`, `statement_timeout = ${Math.round(statementMs)}`, `lock_timeout = ${Math.round(lockMs)}`, 'idle_in_transaction_session_timeout = 60000',
        ...(o.mode === 'read' ? ['jit = off'] : []), ...(o.mode === 'flush' ? ['synchronous_commit = off'] : [])]
      await run(`BEGIN${o.mode === 'read' ? ' ISOLATION LEVEL REPEATABLE READ READ ONLY' : ''}; ${set.map((x) => `SET LOCAL ${x}`).join('; ')}`)
      const out = await fn({ query: run })
      await run('COMMIT')
      return out
    } catch (e) {
      if (!dead) try { await run('ROLLBACK') } catch (x) { dead ??= x as Error }
      throw e
    } finally {
      client.removeListener('error', lost)
      client.release(dead ?? undefined)
    }
  }

  /** One statement in a transaction of its own. */
  query(sql: string, args: unknown[] = [], o: TxOptions = {}): Promise<{ rows: Row[]; rowCount: number }> { return this.tx((c) => c.query(sql, args), o) }

  async close(): Promise<void> {
    this.#closed = true
    try { await this.#opening } catch { /* it never opened */ }
    const pool = this.#pool
    this.#pool = null
    if (pool) await Promise.race([pool.end(), new Promise((r) => setTimeout(r, 1000).unref())])
  }
}

/** Why the database cannot be used, in one line without credentials, and what to do. */
export function describeFailure(e: unknown, target: PgTarget): { code: string; message: string; hint: string } {
  if (e instanceof SepareError) return { code: e.code, message: e.message, hint: e.hint ?? '' }
  const state = sqlState(e), code = state ?? (e as { code?: string }).code ?? 'connection_failed'
  let message = (e as Error)?.message || String(e)
  // An error of the driver can carry the connection string or the password.
  try { const u = new URL(target.url); for (const secret of [target.url, u.password, decodeURIComponent(u.password)]) if (secret) message = message.replaceAll(secret, '***') } catch { /* not a URL */ }
  const hint = state?.startsWith('28') ? 'Check the user and the password in SEPARE_ANALYTICS_DATABASE_URL'
    : state === '3D000' ? 'Create the database, or correct its name in SEPARE_ANALYTICS_DATABASE_URL'
      : state === '42501' ? `The user needs the CREATE privilege on the database, or a schema "${target.schema}" that it owns`
        : state?.startsWith('53') ? 'The Postgres server has no free connection, memory or disk space'
          : state && !/^(08|57)/.test(state) ? 'The log of the Postgres server has the details'
            : 'Check that the Postgres server runs and that this server reaches its address and port'
  return { code, message, hint }
}
