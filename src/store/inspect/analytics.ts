// TES-995: the Postgres database of the analytics for Server admin › Database & storage and its maintenance. It answers on
// the connections of the analytics (src/analytics/postgres/db.ts), never on the one the server's thread waits for.
import type { App } from '../../server/context.ts'
import { analytics } from '../../analytics/index.ts'
import type { AnalyticsDb } from '../../analytics/postgres/db.ts'
import { PostgresEngine } from '../../analytics/postgres/engine.ts'
import { pgTables, type PgQueryAsync, type PgTable } from './postgres.ts'

/** The analytics database when it is Postgres. */
export function analyticsPg(app: App): AnalyticsDb | null {
  const { engine } = analytics(app)
  return engine instanceof PostgresEngine ? engine.db : null
}
/** Run `fn` with the catalog queries of the analytics schema. */
export const withAnalyticsPg = <T>(db: AnalyticsDb, fn: (q: PgQueryAsync) => Promise<T>): Promise<T> =>
  db.tx((c) => fn(async (sql, params = []) => (await c.query(sql, params)).rows), { mode: 'read', statementMs: 15_000, lockMs: 1000 })

/** The partitions of the request log as one table. */
export function foldPartitions(tables: PgTable[]): PgTable[] {
  const parts = tables.filter((t) => /^requests_\d{8}$/.test(t.name))
  const sum = (f: (t: PgTable) => number) => parts.reduce((n, t) => n + f(t), 0)
  const newest = (f: (t: PgTable) => string | null) => parts.map(f).filter((x) => x !== null).sort().at(-1) ?? null
  return tables.filter((t) => !parts.includes(t)).map((t) => (t.name !== 'requests' ? t : {
    ...t, rows: sum((x) => x.rows), rowsExact: parts.every((x) => x.rowsExact), dataBytes: sum((x) => x.dataBytes), indexBytes: sum((x) => x.indexBytes), deadRows: sum((x) => x.deadRows),
    lastAnalyze: newest((x) => x.lastAnalyze), lastVacuum: newest((x) => x.lastVacuum), partitions: parts.length,
  }))
}
/** The bytes of the analytics schema on the disk. */
export const bytesOf = async (db: AnalyticsDb): Promise<number> => (await withAnalyticsPg(db, (q) => pgTables(q))).reduce((n, t) => n + t.dataBytes + t.indexBytes, 0)
