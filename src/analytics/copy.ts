// TES-995: the counters and statistics from one analytics database to another, in either direction. The target's are
// replaced in one transaction: it has all of them afterwards, or what it had. The requests themselves (the request log) stay
// where they are; the day and month rows are made again from the hours.
import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { ERASE, addRows, columnar } from './postgres/writer.ts'
import { LOCKS, lockKey, type AnalyticsDb } from './postgres/db.ts'
import { histText } from './postgres/query.ts'
import { Upkeep } from './postgres/upkeep.ts'
import { AnalyticsStore } from './sqlite/store.ts'
import { RowSet, TABLES, columnsOf, type Row } from './tables.ts'

/** The day and month rows follow from the hours. */
const COPIED = Object.keys(TABLES).filter((t) => !/_(day|month)$/.test(t) || t.startsWith('file_'))
const DERIVED = Object.keys(TABLES).filter((t) => !COPIED.includes(t))
const EVENT = ['ts', 'project', 'rule', 'label', 'metric', 'kind', 'value', 'threshold', '"window"', 'notified']
const EVENT_TYPES = ['bigint[]', 'text[]', 'text[]', 'text[]', 'text[]', 'text[]', 'double precision[]', 'double precision[]', 'bigint[]', 'text[]']
/** The notes that go with the numbers: the key of the address hashes (one visitor stays one), the demo's marks. */
const noted = (k: string) => k === 'secret' || k === 'media_trimmed' || k.startsWith('demo:')
const PAGE = 5000

/** An analytics database outside of a running server. */
export type Side = { engine: 'sqlite'; file: string } | { engine: 'postgres'; db: AnalyticsDb }
/** What one state of a database holds. */
interface Source {
  notes(): Promise<{ k: string; v: string }[]>
  /** The rows of a table in pages, each in the order of `columns`. */
  pages(table: string, columns: string[]): AsyncIterable<Row[]>
}
interface Target {
  clear(notes: { k: string; v: string }[]): Promise<void>
  add(rows: RowSet): Promise<void>
  addEvents(rows: Row[]): Promise<void>
}

const tablesOf = (db: DatabaseSync) => new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((x) => x.name))
/** How many rows a copy would take (`rows`), and how many requests are in the log (`requests`). Changes nothing; null: there is no database. */
export async function countRows(side: Side): Promise<{ rows: number; requests: number } | null> {
  const names = [...COPIED, 'alert_events']
  const sql = (have: (t: string) => boolean) => `SELECT ${[...names, 'requests'].map((t) => (have(t) ? `(SELECT count(*) FROM ${t})` : '0')).map((x, i) => `${x} AS t${i}`).join(', ')}`
  const read = (r: Record<string, unknown>) => ({ rows: names.reduce((n, _, i) => n + Number(r[`t${i}`]), 0), requests: Number(r[`t${names.length}`]) })
  if (side.engine === 'postgres') {
    return side.db.tx(async (c) => {
      const have = new Set((await c.query('SELECT tablename AS t FROM pg_tables WHERE schemaname = current_schema()')).rows.map((r) => r.t as string))
      return have.has('flushes') ? read((await c.query(sql((t) => have.has(t)))).rows[0]) : null
    }, { mode: 'read', statementMs: 10 * 60_000 })
  }
  if (!existsSync(side.file)) return null
  const { DatabaseSync: Db } = await import('node:sqlite')
  const db = new Db(side.file, { readOnly: true })
  db.exec('PRAGMA busy_timeout = 2000') // a server that stops right now holds the file for a moment
  try { const have = tablesOf(db); return have.size ? read(db.prepare(sql((t) => have.has(t))).get() as Record<string, unknown>) : null } finally { db.close() }
}

async function withSource<T>(side: Side, fn: (s: Source) => Promise<T>): Promise<T> {
  if (side.engine === 'postgres') {
    return side.db.tx((c) => fn({
      notes: async () => (await c.query('SELECT k, v FROM meta')).rows as { k: string; v: string }[],
      async *pages(table, columns) {
        const hist = columns.indexOf('hist')
        await c.query(`DECLARE copied NO SCROLL CURSOR FOR SELECT ${columns.map((x) => (x === 'hist' ? 'hist::text' : x)).join(', ')} FROM ${table}`)
        for (;;) {
          const rows = (await c.query(`FETCH ${PAGE} FROM copied`)).rows.map((r) => Object.values(r) as Row)
          if (hist >= 0) for (const r of rows) r[hist] = histText(r[hist] as string)
          if (rows.length) yield rows
          if (rows.length < PAGE) break
        }
        await c.query('CLOSE copied')
      },
    }), { mode: 'read', statementMs: 10 * 60_000 })
  }
  const store = new AnalyticsStore(side.file) // brings the file of an older release up to date
  try {
    store.db.exec('BEGIN')
    return await fn({
      notes: async () => store.db.prepare('SELECT k, v FROM meta').all() as { k: string; v: string }[],
      async *pages(table, columns) {
        let page: Row[] = []
        for (const r of store.db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).iterate()) { page.push(Object.values(r) as Row); if (page.length === PAGE) { yield page; page = [] } }
        if (page.length) yield page
      },
    })
  } finally { store.close() }
}

/** Run `fn` in one transaction of the target. */
async function withTarget(side: Side, fn: (t: Target) => Promise<void>): Promise<void> {
  const cleared = [...COPIED, ...DERIVED, 'alert_events']
  const derived = `k LIKE 'tiers_%' OR k = 'swept'`
  if (side.engine === 'postgres') {
    return side.db.tx(async (c) => {
      // No flush and no upkeep of a server that uses the schema already runs in between.
      await c.query(`SELECT pg_advisory_xact_lock(${lockKey(LOCKS.upkeep)}), pg_advisory_xact_lock(${lockKey(LOCKS.tiers)})`)
      await fn({
        clear: async (notes) => {
          await c.query(`TRUNCATE ${cleared.join(', ')}; DELETE FROM meta WHERE ${derived} OR k LIKE 'demo:%'`)
          for (const x of notes) await c.query('INSERT INTO meta (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [x.k, x.v])
        },
        add: (rows) => addRows(c, rows),
        addEvents: async (rows) => { await c.query(`INSERT INTO alert_events (${EVENT.join(', ')}) SELECT * FROM unnest(${EVENT_TYPES.map((t, i) => `$${i + 1}::${t}`).join(', ')})`, columnar(rows, EVENT.map(() => (v) => v))) },
      })
    }, { statementMs: 10 * 60_000, lockMs: 60_000 })
  }
  const store = new AnalyticsStore(side.file)
  try {
    store.db.exec('BEGIN IMMEDIATE')
    try {
      await fn({
        clear: async (notes) => { for (const t of cleared) store.db.exec(`DELETE FROM ${t}`); store.db.exec(`DELETE FROM meta WHERE ${derived} OR k LIKE 'demo:%'`); for (const x of notes) store.setMark(x.k, x.v) },
        add: async (rows) => store.addRows(rows),
        addEvents: async (rows) => { const ins = store.db.prepare(`INSERT INTO alert_events (${EVENT.join(', ')}) VALUES (${EVENT.map(() => '?').join(', ')})`); for (const r of rows) ins.run(...r) },
      })
      store.db.exec('COMMIT')
    } catch (e) { store.db.exec('ROLLBACK'); throw e }
  } finally { store.close() }
}

/** Replace the counters and statistics of `to` by those of `from`. Resolves with the number of rows. */
export async function copyRows(from: Side, to: Side, progress: (rows: number) => void = () => {}): Promise<number> {
  let n = 0
  await withSource(from, (source) => withTarget(to, async (target) => {
    const notes = await source.notes()
    // A project that is being erased stays behind.
    const gone = new Set(notes.filter((x) => x.k.startsWith(ERASE)).map((x) => x.k.slice(ERASE.length)))
    await target.clear(notes.filter((x) => noted(x.k)))
    for (const table of COPIED) {
      for await (const page of source.pages(table, columnsOf(table))) {
        const set = new RowSet()
        for (const r of page) if (!gone.has(r[0] as string)) { set.add(table, r); n++ }
        await target.add(set)
        progress(n)
      }
    }
    for await (const page of source.pages('alert_events', EVENT)) { const rows = page.filter((r) => !gone.has(r[1] as string)); await target.addEvents(rows); n += rows.length }
  }))
  return n
}

/** Make the day and month rows after a copy, so the first long report does not have to add up the hours. */
export async function prepareReports(side: Side, now = Date.now()): Promise<void> {
  if (side.engine === 'postgres') return new Upkeep(side.db, () => false).rollUp(now)
  const store = new AnalyticsStore(side.file)
  try { while (!store.rollUp(now, 31 * 24)) { /* the next month */ } } finally { store.close() }
}
