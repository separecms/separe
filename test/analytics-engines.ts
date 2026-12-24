// Databases of the analytics for tests: SQLite in a folder of its own, Postgres in a schema of its own on the scratch
// database (test/engines.ts).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import type { EngineOptions, RetentionPolicy } from '../src/analytics/engine.ts'
import { SEP, addTo, emptyRollup, newBatch, type Batch, type RawRow } from '../src/analytics/batch.ts'
import { SqliteEngine } from '../src/analytics/sqlite/engine.ts'
import { PostgresEngine } from '../src/analytics/postgres/engine.ts'
import { AnalyticsDb, type PgTarget } from '../src/analytics/postgres/db.ts'
import { PG_URL } from './engines.ts'

const opened: (() => unknown)[] = []
const schemas: string[] = []
export const options = (o: Partial<EngineOptions> = {}): EngineOptions => ({ dataDir: '', minuteDays: 30, minuteStatsHours: 48, paused: () => false, instance: () => 'test', ...o })
export const policy = (o: Partial<RetentionPolicy> = {}): RetentionPolicy => ({ now: Date.now(), requestDays: () => 7, minuteDays: 30, minuteStatsHours: 48, hourDays: 400, log: { maxBytes: 5e9, chosen: false }, ...o })

export function analyticsFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-'))
  opened.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
export function sqliteEngine(o: Partial<EngineOptions> = {}): SqliteEngine {
  const e = new SqliteEngine(options({ dataDir: analyticsFolder(), ...o }))
  opened.push(() => e.close())
  return e
}
export function pgTarget(schema = `ana_${process.pid}_${randomBytes(4).toString('hex')}`): PgTarget {
  schemas.push(schema)
  return { url: PG_URL!, schema }
}
export function pgEngine(target = pgTarget(), o: Partial<EngineOptions> = {}, limits?: ConstructorParameters<typeof PostgresEngine>[2]): PostgresEngine {
  const e = new PostgresEngine(options(o), target, limits)
  opened.push(() => e.close())
  return e
}
/** Close what the tests opened and drop its schemas. */
export async function closeAnalytics(): Promise<void> {
  for (const f of opened.splice(0).reverse()) await f()
  if (!schemas.length) return
  const db = new AnalyticsDb({ url: PG_URL!, schema: 'public' })
  for (const s of new Set(schemas.splice(0))) await db.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`)
  await db.close()
}

/** Postgres behind a wire that can be cut. */
export async function wire() {
  const to = new URL(PG_URL!), open = new Set<Socket>()
  let up = true, loseCommit = 0
  const server = createServer((c) => {
    if (!up) return void c.destroy()
    const s = connect(Number(to.port || 5432), to.hostname)
    open.add(c); open.add(s)
    let committing = false
    c.on('data', (d) => { if (loseCommit && d.includes('COMMIT')) { committing = true; loseCommit-- } s.write(d) })
    // The commit is done when Postgres answers; the answer is lost.
    s.on('data', (d) => { if (committing) { c.destroy(); s.destroy() } else c.write(d) })
    for (const [a, b] of [[c, s], [s, c]] as const) { a.on('error', () => b.destroy()); a.on('close', () => { b.destroy(); open.delete(a) }) }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = new URL(to); url.hostname = '127.0.0.1'; url.port = String((server.address() as AddressInfo).port)
  opened.push(() => { server.close(); for (const s of open) s.destroy() })
  return { url: url.href, cut: () => { up = false; for (const s of open) s.destroy() }, mend: () => { up = true }, loseCommit: () => { loseCommit = 1 } }
}
export const until = async (f: () => unknown, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return; await sleep(20) } assert.fail('it did not happen in time') }

export const rawRow = (project: string, ts: number, o: Partial<RawRow> = {}): RawRow => ({ ts, project, dataset: 'production', method: 'GET', route: '/x', grp: 'query', status: 200, ms: 3, bytes: 10, cache: null, principal: 'anonymous',
  actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: '192.0.2.0', ua: 'ua', fp: null, params: null, error: null, rid: 'r', ...o })
/** `n` requests of a project at a time, with their counters. */
export function requestBatch(project: string, n: number, ts = Date.now(), o: Partial<RawRow> = {}): Batch {
  const b = newBatch()
  for (let i = 0; i < n; i++) b.raw.push(rawRow(project, ts - i, o))
  const x = emptyRollup()
  addTo(x, 200, 3, 10, null, null, n)
  b.minute.set([project, Math.floor(ts / 60_000) * 60, 'production', 'query', 'anonymous'].join(SEP), x)
  b.hour.set([project, Math.floor(ts / 3600_000) * 3600, 'production', 'query', 'anonymous'].join(SEP), x)
  return b
}
