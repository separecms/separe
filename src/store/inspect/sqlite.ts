// Server admin › Database & storage (2026-11-16): read-only inspection of an SQLite file (separe.db, analytics.db,
// firewall-shared.db). Every function takes a connection opened with { readOnly: true }: nothing here can write.
//
// Sizes come from the dbstat virtual table (Node's SQLite has it): one pass over every page gives each table's and
// index's bytes, and the cells of the leaf pages give exact row counts (WITHOUT ROWID tables count interior cells too).
// Without dbstat, rows are counted with COUNT(*) and sizes are estimated from a sample of rows, scaled to the pages in
// use (sizeSource "estimate"; docs/self-hosting/database.md#how-sizes-are-measured).
import type { DatabaseSync } from 'node:sqlite'
import { quoteIdent } from '../sql.ts'
import { num } from './shared.ts'

export interface SqliteFacts {
  version: string
  pageSize: number
  pageCount: number
  freelistCount: number
  journalMode: string
  autoVacuum: 'none' | 'full' | 'incremental'
  encoding: string
  /** sqlite_stat1 has rows: ANALYZE (or PRAGMA optimize) ran at least once. SQLite does not record when. */
  analyzed: boolean
  dbstat: boolean
}

export interface BtreeSize { name: string; bytes: number; pages: number }
export interface MeasuredTable {
  name: string
  rows: number
  rowsExact: boolean
  dataBytes: number
  indexBytes: number
  indexes: BtreeSize[]
  withoutRowid: boolean
  internal: boolean
}
export interface SqliteMeasure { facts: SqliteFacts; tables: MeasuredTable[]; sizeSource: 'dbstat' | 'estimate'; ms: number }

const one = (db: DatabaseSync, sql: string) => db.prepare(sql).get() as Record<string, unknown> | undefined

export function hasDbstat(db: DatabaseSync): boolean {
  try { db.prepare('SELECT 1 FROM dbstat LIMIT 1').all(); return true } catch { return false }
}

export function sqliteFacts(db: DatabaseSync, opts: { dbstat?: boolean } = {}): SqliteFacts {
  const av = num(one(db, 'PRAGMA auto_vacuum')?.auto_vacuum)
  let analyzed = false
  try { analyzed = num(one(db, 'SELECT COUNT(*) AS n FROM sqlite_stat1')?.n) > 0 } catch { /* no sqlite_stat1: never analyzed */ }
  return {
    version: String(one(db, 'SELECT sqlite_version() AS v')?.v ?? ''),
    pageSize: num(one(db, 'PRAGMA page_size')?.page_size),
    pageCount: num(one(db, 'PRAGMA page_count')?.page_count),
    freelistCount: num(one(db, 'PRAGMA freelist_count')?.freelist_count),
    journalMode: String(one(db, 'PRAGMA journal_mode')?.journal_mode ?? ''),
    autoVacuum: av === 1 ? 'full' : av === 2 ? 'incremental' : 'none',
    encoding: String(one(db, 'PRAGMA encoding')?.encoding ?? ''),
    analyzed,
    dbstat: opts.dbstat ?? hasDbstat(db),
  }
}

interface TableListRow { name: string; type: string; wr: number; schema: string }

/** Tables of the main schema (not views, virtual tables or sqlite_schema itself). */
export function sqliteTableList(db: DatabaseSync): { name: string; withoutRowid: boolean }[] {
  return (db.prepare('PRAGMA table_list').all() as unknown as TableListRow[])
    .filter((t) => t.schema === 'main' && t.type === 'table' && t.name !== 'sqlite_schema' && t.name !== 'sqlite_master')
    .map((t) => ({ name: t.name, withoutRowid: !!t.wr }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Every table with rows and sizes. `dbstat: false` forces the estimate (tests). */
export function measureSqlite(db: DatabaseSync, opts: { dbstat?: boolean } = {}): SqliteMeasure {
  const t0 = performance.now()
  const useDbstat = opts.dbstat ?? hasDbstat(db)
  const facts = sqliteFacts(db, { dbstat: useDbstat })
  const list = sqliteTableList(db)
  const indexOf = new Map<string, string[]>()
  for (const r of db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index'").all() as { name: string; tbl_name: string }[]) {
    indexOf.set(r.tbl_name, [...(indexOf.get(r.tbl_name) ?? []), r.name])
  }
  let tables: MeasuredTable[]
  if (useDbstat) {
    const stat = new Map<string, { bytes: number; pages: number; leafCells: number; innerCells: number }>()
    for (const r of db.prepare('SELECT name, pagetype, COUNT(*) AS pages, SUM(pgsize) AS bytes, SUM(ncell) AS cells FROM dbstat GROUP BY name, pagetype').all() as { name: string; pagetype: string | null; pages: number; bytes: number; cells: number }[]) {
      const s = stat.get(r.name) ?? { bytes: 0, pages: 0, leafCells: 0, innerCells: 0 }
      s.bytes += num(r.bytes); s.pages += num(r.pages)
      if (r.pagetype === 'leaf') s.leafCells += num(r.cells)
      else if (r.pagetype === 'internal') s.innerCells += num(r.cells)
      stat.set(r.name, s)
    }
    tables = list.map((t) => {
      const s = stat.get(t.name)
      const indexes = (indexOf.get(t.name) ?? []).map((n) => ({ name: n, bytes: stat.get(n)?.bytes ?? 0, pages: stat.get(n)?.pages ?? 0 })).sort((a, b) => b.bytes - a.bytes)
      return {
        name: t.name, withoutRowid: t.withoutRowid, internal: t.name.startsWith('sqlite_'),
        // Leaf cells of a rowid table are its rows; a WITHOUT ROWID table keeps rows in interior pages too.
        rows: s ? (t.withoutRowid ? s.leafCells + s.innerCells : s.leafCells) : 0, rowsExact: true,
        dataBytes: s?.bytes ?? 0, indexBytes: indexes.reduce((n, i) => n + i.bytes, 0), indexes,
      }
    })
  } else tables = estimateSizes(db, facts, list, indexOf)
  return { facts, tables, sizeSource: useDbstat ? 'dbstat' : 'estimate', ms: Math.round(performance.now() - t0) }
}

/** Without dbstat: exact row counts, sizes from the average length of up to 200 sampled rows, scaled to the used pages. */
function estimateSizes(db: DatabaseSync, facts: SqliteFacts, list: { name: string; withoutRowid: boolean }[], indexOf: Map<string, string[]>): MeasuredTable[] {
  const raw = list.map((t) => {
    const rows = num(one(db, `SELECT COUNT(*) AS n FROM ${quoteIdent(t.name)}`)?.n)
    const cols = (db.prepare(`PRAGMA table_info(${quoteIdent(t.name)})`).all() as { name: string }[]).map((c) => c.name)
    const avg = new Map<string, number>()
    if (rows && cols.length) {
      const r = one(db, `SELECT ${cols.map((c, i) => `AVG(IFNULL(LENGTH(${quoteIdent(c)}), 0)) AS c${i}`).join(', ')} FROM (SELECT * FROM ${quoteIdent(t.name)} LIMIT 200)`) ?? {}
      cols.forEach((c, i) => avg.set(c, num(r[`c${i}`])))
    }
    const rowBytes = [...avg.values()].reduce((n, x) => n + x + 1, 0) + 8
    const indexes = (indexOf.get(t.name) ?? []).map((n) => {
      const icols = (db.prepare(`PRAGMA index_info(${quoteIdent(n)})`).all() as { name: string | null }[]).map((c) => c.name)
      return { name: n, bytes: rows * (icols.reduce((s, c) => s + (c ? avg.get(c) ?? 8 : 8) + 1, 0) + 10), pages: 0 }
    })
    return { t, rows, data: rows * rowBytes, indexes }
  })
  const used = Math.max(0, facts.pageCount - facts.freelistCount) * facts.pageSize
  const sum = raw.reduce((n, r) => n + r.data + r.indexes.reduce((s, i) => s + i.bytes, 0), 0)
  const scale = sum > 0 ? used / sum : 0
  return raw.map(({ t, rows, data, indexes }) => {
    const idx = indexes.map((i) => ({ ...i, bytes: Math.round(i.bytes * scale), pages: facts.pageSize ? Math.round((i.bytes * scale) / facts.pageSize) : 0 })).sort((a, b) => b.bytes - a.bytes)
    return { name: t.name, withoutRowid: t.withoutRowid, internal: t.name.startsWith('sqlite_'), rows, rowsExact: true, dataBytes: Math.round(data * scale), indexBytes: idx.reduce((n, i) => n + i.bytes, 0), indexes: idx }
  })
}
