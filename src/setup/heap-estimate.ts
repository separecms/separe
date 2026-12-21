// TES-570 (0.137): how much V8 heap the in-memory mirror of the datasets needs, against the process's heap limit.
//
// Every dataset a server reads is held in memory as parsed JSON (SqliteContentStore.load, both engines): it is loaded
// on its first read and kept, so a running server ends up holding every dataset that is read. Views and indexes are
// built on top by queries, and the route index (permalinks) holds every URL. This module estimates that heap from what
// the database already knows, without loading a document:
//   - rows per dataset: COUNT(*) over the primary key (an index scan, no document is read);
//   - JSON bytes per dataset: the exact sum for small datasets, else the mean of a few hundred sampled rows (random
//     rowids on SQLite, TABLESAMPLE SYSTEM on Postgres) times the rows. `octet_length` reads the stored length only
//     (on Postgres it does not de-TOAST);
//   - URLs: COUNT(*) of route_paths per dataset (an index scan).
// The server never changes its heap: main.ts logs one warning at start when the estimate is close
// to or over the limit, and the `memory` check of `separe doctor` (src/setup/doctor.ts) reports it with the value of
// NODE_OPTIONS=--max-old-space-size to set. Guide: docs/self-hosting/performance-and-caching.md#heap-size-and-large-datasets.
import { getHeapStatistics } from 'node:v8'
import { totalmem } from 'node:os'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/**
 * The calibration, measured on Node 24 (internal/archive-scale.md, "Heap estimate"): heap = BASE + the query cache
 * budget + rows × PER_ROW + JSON bytes × PER_JSON_BYTE, plus VIEWS of the documents' part for the views and indexes
 * that queries build, plus URLs × PER_URL. Measured against the bench (bench/archive.ts): the documents' part is 3 %
 * under to 26 % over the parsed mirror depending on the shape (small documents carry more objects per byte), and the
 * whole estimate is 16 to 19 % over the heap after reads of 50,000 and 200,000 news articles.
 */
export const HEAP_MODEL = {
  /** An idle server with no dataset loaded (modules, plugins, routes, jobs): 50 MB measured, bytes. */
  base: 64 * 1024 ** 2,
  /** Per stored row (drafts are rows too): the Map entry, the id string, the document object, bytes. */
  perRow: 160,
  /** Per byte of stored JSON once parsed (strings, objects, arrays, numbers). */
  perJsonByte: 1.6,
  /** Views, per-type lists and indexes that queries build over the mirror, as a share of the documents' heap. */
  views: 0.2,
  /** Per URL of the route index (permalinks), bytes. */
  perUrl: 1100,
} as const

/** Ok up to this share of the heap limit; a warning above it; a failure above the limit. */
export const HEAP_WARN_SHARE = 0.75
/** Datasets up to this many rows have their JSON bytes summed exactly; larger ones are sampled. */
export const EXACT_ROWS = 2000
/** Rows sampled per large dataset (about 50 ms on SQLite, a few ms on Postgres). */
export const SAMPLE_ROWS = 400

const MB = 1024 ** 2

export interface DatasetSize {
  id: string
  project: string
  name: string
  /** Stored rows: published documents and drafts. */
  rows: number
  /** Stored JSON bytes of those rows (exact, or sampled mean × rows). */
  jsonBytes: number
  /** Stored URLs (route_paths) of the dataset. */
  urls: number
  /** How jsonBytes was had: summed, or from a sample of this many rows. */
  sampled: number | false
}

export interface HeapEstimate {
  status: 'ok' | 'warn' | 'fail'
  /** The estimated heap of the server with every dataset loaded, MB (rounded up). */
  estimateMb: number
  /** The process's heap limit (v8 heap_size_limit), MB. */
  limitMb: number
  /** The value to set (a multiple of 512 MB that keeps the estimate under HEAP_WARN_SHARE of it), MB. */
  recommendMb: number
  /** Memory of the machine or container, MB (null when unknown). */
  memoryMb: number | null
  rows: number
  jsonMb: number
  urls: number
  parts: { baseMb: number; queryCacheMb: number; documentsMb: number; viewsMb: number; urlsMb: number }
  /** The largest datasets first (at most 10). */
  datasets: (DatasetSize & { heapMb: number })[]
}

/** Something that answers SQL: SQLite's prepare().all, or Postgres's own SQL (PgDatabase.native, $n parameters). */
export interface SizeDb {
  kind: 'sqlite' | 'postgres'
  query(sql: string, params?: unknown[]): Record<string, unknown>[]
}

/** A SizeDb over the admin database of a running server (app.admin.db). */
export function sizeDbOf(db: unknown): SizeDb {
  const d = db as { dialect?: string; native?(sql: string, params?: unknown[]): Record<string, unknown>[]; prepare(sql: string): { all(...a: unknown[]): unknown[] } }
  if (d.dialect === 'postgres' && d.native) return { kind: 'postgres', query: (sql, params = []) => d.native!(sql, params) }
  return { kind: 'sqlite', query: (sql, params = []) => d.prepare(sql).all(...params) as Record<string, unknown>[] }
}

const num = (v: unknown) => Number(v ?? 0) || 0

/**
 * The size of every dataset the database holds, read without loading documents. `random` is injected by tests.
 * Postgres: one TABLESAMPLE over the whole table feeds the sampled means; a large dataset that drew too few rows of it
 * (one small next to much larger ones) is summed exactly up to 50,000 rows, else gets the table's mean.
 */
export function readDatasetSizes(db: SizeDb, opts: { random?: () => number; sample?: number; exactRows?: number } = {}): DatasetSize[] {
  const random = opts.random ?? Math.random
  const sample = opts.sample ?? SAMPLE_ROWS
  const exactRows = opts.exactRows ?? EXACT_ROWS
  /** Fewer sampled rows than this and the dataset is summed exactly instead. */
  const minHits = Math.min(20, Math.ceil(sample / 2))
  const names = new Map<string, { project: string; name: string }>()
  for (const r of db.query(`SELECT id, project_id, name FROM datasets WHERE ${notInTrash()}`)) names.set(String(r.id), { project: String(r.project_id), name: String(r.name) })
  const urls = new Map<string, number>()
  // route_paths.dataset is the dataset's id. Counts every stored row (previous paths too: a covering index scan).
  for (const r of db.query('SELECT dataset, COUNT(*) AS n FROM route_paths GROUP BY project_id, dataset')) urls.set(String(r.dataset), (urls.get(String(r.dataset)) ?? 0) + num(r.n))
  const out: DatasetSize[] = []
  const exact = (id: string) => num(db.query(`SELECT SUM(octet_length(doc)) AS b FROM documents WHERE dataset_id = ${db.kind === 'postgres' ? '$1' : '?'}`, [id])[0]?.b)
  const push = (id: string, rows: number, jsonBytes: number, sampled: number | false) => {
    const n = names.get(id)
    if (!n) return // TES-925: of a project in the trash, never loaded
    out.push({ id, project: n.project, name: n.name, rows, jsonBytes: Math.round(jsonBytes), urls: urls.get(id) ?? 0, sampled })
  }
  if (db.kind === 'sqlite') {
    // One pass over the primary key: rows and the rowid range of each dataset (rowid is in every index entry).
    for (const r of db.query('SELECT dataset_id AS id, COUNT(*) AS n, MIN(rowid) AS lo, MAX(rowid) AS hi FROM documents GROUP BY dataset_id')) {
      const id = String(r.id), rows = num(r.n), lo = num(r.lo), hi = num(r.hi)
      if (rows <= exactRows) { push(id, rows, exact(id), false); continue }
      // Random rowids in the dataset's range (rows of other datasets and deleted rowids in between are skipped).
      const picks = new Set<number>()
      const want = Math.min(sample, rows)
      for (let i = 0; i < want * 4 && picks.size < want; i++) picks.add(lo + Math.floor(random() * (hi - lo + 1)))
      const got = db.query(`SELECT octet_length(doc) AS b FROM documents WHERE dataset_id = ? AND rowid IN (${[...picks].join(',')})`, [id])
      // Too few hits (another dataset's rows fill the range): summed exactly while that stays cheap.
      if (got.length < minHits && (rows <= 50_000 || !got.length)) { push(id, rows, exact(id), false); continue }
      push(id, rows, (got.reduce((s, x) => s + num(x.b), 0) / got.length) * rows, got.length)
    }
    return out
  }
  const counts = db.query('SELECT dataset_id AS id, COUNT(*) AS n FROM documents GROUP BY dataset_id').map((r) => ({ id: String(r.id), rows: num(r.n) }))
  const total = counts.reduce((s, c) => s + c.rows, 0)
  const big = counts.filter((c) => c.rows > exactRows)
  const drawn = new Map<string, { n: number; b: number }>()
  if (big.length) {
    // SYSTEM picks whole pages at random: the percentage that returns about `sample` rows per large dataset, and at
    // least 200 pages (rows written together share a page) when the catalog knows the table's pages.
    const pages = num(db.query("SELECT relpages FROM pg_class WHERE oid = 'documents'::regclass")[0]?.relpages)
    const pct = Math.min(100, Math.max((100 * sample * big.length) / Math.max(1, total), pages > 0 ? (100 * 200) / pages : 0))
    for (const r of db.query(`SELECT dataset_id AS id, COUNT(*) AS n, SUM(octet_length(doc)) AS b FROM documents TABLESAMPLE SYSTEM (${pct.toFixed(6)}) GROUP BY dataset_id`)) drawn.set(String(r.id), { n: num(r.n), b: num(r.b) })
  }
  const all = [...drawn.values()].reduce((s, x) => ({ n: s.n + x.n, b: s.b + x.b }), { n: 0, b: 0 })
  for (const c of counts) {
    const d = drawn.get(c.id)
    if (c.rows <= exactRows) push(c.id, c.rows, exact(c.id), false)
    else if (d && d.n >= minHits) push(c.id, c.rows, (d.b / d.n) * c.rows, d.n)
    else if (c.rows <= 50_000 || !all.n) push(c.id, c.rows, exact(c.id), false)
    else push(c.id, c.rows, (all.b / all.n) * c.rows, all.n)
  }
  return out
}

/** The memory of this machine, or of its container when that is lower (cgroup limit), bytes; null when unknown. */
export function machineMemory(): number | null {
  const total = totalmem()
  const constrained = (process as { constrainedMemory?: () => number }).constrainedMemory?.() ?? 0
  const m = constrained > 0 && constrained < total ? constrained : total
  return m > 0 ? m : null
}

/**
 * The heap the datasets need against `limitBytes` (default: this process's heap limit). `queryCacheMb` is the query
 * cache budget (SEPARE_QUERY_CACHE_MAX_MB, default 64). Pure apart from the defaults.
 */
export function estimateHeap(datasets: DatasetSize[], opts: { limitBytes?: number; memoryBytes?: number | null; queryCacheMb?: number } = {}): HeapEstimate {
  const limit = opts.limitBytes ?? getHeapStatistics().heap_size_limit
  const memory = opts.memoryBytes === undefined ? machineMemory() : opts.memoryBytes
  const queryCache = Math.max(0, opts.queryCacheMb ?? 64) * MB
  const docHeap = (d: DatasetSize) => d.rows * HEAP_MODEL.perRow + d.jsonBytes * HEAP_MODEL.perJsonByte
  const documents = datasets.reduce((s, d) => s + docHeap(d), 0)
  const urls = datasets.reduce((s, d) => s + d.urls, 0)
  const views = documents * HEAP_MODEL.views
  const urlHeap = urls * HEAP_MODEL.perUrl
  const total = HEAP_MODEL.base + queryCache + documents + views + urlHeap
  const estimateMb = Math.ceil(total / MB)
  const limitMb = Math.floor(limit / MB)
  const status = estimateMb > limitMb ? 'fail' : estimateMb > limitMb * HEAP_WARN_SHARE ? 'warn' : 'ok'
  const recommendMb = Math.max(1024, Math.ceil(estimateMb / HEAP_WARN_SHARE / 512) * 512)
  const up = (n: number) => Math.ceil(n / MB)
  return {
    status, estimateMb, limitMb, recommendMb, memoryMb: memory ? Math.floor(memory / MB) : null,
    rows: datasets.reduce((s, d) => s + d.rows, 0), jsonMb: up(datasets.reduce((s, d) => s + d.jsonBytes, 0)), urls,
    parts: { baseMb: up(HEAP_MODEL.base), queryCacheMb: up(queryCache), documentsMb: up(documents), viewsMb: up(views), urlsMb: up(urlHeap) },
    datasets: datasets.map((d) => ({ ...d, heapMb: up(docHeap(d) * (1 + HEAP_MODEL.views) + d.urls * HEAP_MODEL.perUrl) })).sort((a, b) => b.heapMb - a.heapMb).slice(0, 10),
  }
}

/** "1.5 GB" or "800 MB". */
export function formatMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB` : `${mb} MB`
}

export const HEAP_GUIDE = 'https://separe.dev/docs/self-hosting/performance-and-caching#heap-size-and-large-datasets'

/** One sentence on the machine's memory when the recommended heap does not fit in it (heap plus about a third for the rest of the process). */
function memoryNote(e: HeapEstimate): string {
  if (!e.memoryMb || e.recommendMb * 1.35 <= e.memoryMb) return ''
  return ` This machine has ${formatMb(e.memoryMb)} of memory, too little for that heap: add memory, or move datasets to another server`
}

/**
 * The heap limit `--max-old-space-size` in NODE_OPTIONS gives a process, bytes (null when it does not set one). The CLI
 * doctor reads the server's NODE_OPTIONS from the environment and .env (Docker Compose and systemd pass .env to the
 * server), since its own limit is not the server's.
 */
export function heapLimitFromNodeOptions(nodeOptions: string | undefined): number | null {
  const m = /--max[-_]old[-_]space[-_]size(?:=|\s+)(\d+)/.exec(nodeOptions ?? '')
  return m ? Number(m[1]) * MB : null
}

/** Whose limit the estimate was compared with: the running server's, the NODE_OPTIONS the server gets, or this process's. */
export type LimitSource = 'server' | 'node_options' | 'process'

/** The message, the fix and the facts the doctor check and the start log share. */
export function heapAdvice(e: HeapEstimate, source: LimitSource = 'server'): { message: string; hint?: string; setting: string } {
  const what = `${e.rows.toLocaleString('en-US')} stored document${e.rows === 1 ? '' : 's'}, ${formatMb(e.jsonMb)} of JSON${e.urls ? `, ${e.urls.toLocaleString('en-US')} URLs` : ''}`
  const setting = `NODE_OPTIONS=--max-old-space-size=${e.recommendMb}`
  const limit = source === 'server' ? `the server's heap limit of ${formatMb(e.limitMb)}`
    : source === 'node_options' ? `the heap limit of ${formatMb(e.limitMb)} that NODE_OPTIONS sets`
      : `the heap limit of ${formatMb(e.limitMb)} (Node's default on this machine; the server's NODE_OPTIONS can set another)`
  const need = `The datasets need about ${formatMb(e.estimateMb)} of heap with everything loaded (${what})`
  if (e.status === 'ok') return { message: `${need}, within ${limit}`, setting }
  const message = e.status === 'fail'
    ? `${need}, more than ${limit}: the server runs out of memory ("JavaScript heap out of memory") once it has loaded them`
    : `${need}, close to ${limit}: little room is left for queries, imports and growth`
  return { message, hint: `Start the server with ${setting} in its environment (the server never raises its heap itself).${memoryNote(e)} Sizing guide: ${HEAP_GUIDE}`, setting }
}

/** The start log's warning: null when there is room. */
export function heapStartWarning(e: HeapEstimate): string | null {
  if (e.status === 'ok') return null
  const a = heapAdvice(e)
  const head = e.status === 'fail'
    ? `Memory: the datasets need about ${formatMb(e.estimateMb)} of heap, more than this process's limit of ${formatMb(e.limitMb)}.\n     The server stops with "JavaScript heap out of memory" once it has loaded them.`
    : `Memory: the datasets need about ${formatMb(e.estimateMb)} of heap, close to this process's limit of ${formatMb(e.limitMb)}.`
  const mem = memoryNote(e)
  return `\n  ⚠  ${head}\n     Start the server with ${a.setting}${mem ? `.\n    ${mem}` : ''}.\n     Sizing guide: ${HEAP_GUIDE}\n`
}

/** At start, before any dataset is loaded: log the warning when the datasets do not fit; never fails the start. */
export function warnHeapAtStart(db: unknown, opts: { queryCacheMb?: number; limitBytes?: number; log?: { warn(msg: string): void } } = {}): HeapEstimate | null {
  const log = opts.log ?? console
  try {
    const e = estimateHeap(readDatasetSizes(sizeDbOf(db)), { queryCacheMb: opts.queryCacheMb, limitBytes: opts.limitBytes })
    const w = heapStartWarning(e)
    if (w) log.warn(w)
    return e
  } catch (err) {
    log.warn(`  Heap estimate skipped: ${(err as Error).message}`)
    return null
  }
}
