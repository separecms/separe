#!/usr/bin/env node
// WS-B (TES-012, TES-290): memory and query latency of the in-memory mirror at a given dataset size, on SQLite or
// Postgres. One fresh process per measurement (peak RSS is a process lifetime number):
//
//   node --expose-gc --disable-warning=ExperimentalWarning bench/memory.ts --dir .bench/data/sqlite-50000
//   … --pg postgres://…/postgres              the same data in Postgres (a database copied from the template, bench/lib/pg.ts)
//   … --pg … --load single                   the pre-0.11 Postgres mirror load (one result for the whole dataset) for comparison
//   … --runs 7 --json
//
// Reports: RSS and V8 heap before the mirror load, after it (after a GC), after the queries (views and indexes built),
// the process's peak RSS, the mirror load time, and the median latency of every query of bench/lib/queries.ts plus
// the Studio's list and search queries, in process with the query cache off (the evaluator's cost, not HTTP).
import { parseArgs } from 'node:util'
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { groqQueries, type GroqCase } from './lib/queries.ts'

const { values } = parseArgs({ options: {
  dir: { type: 'string' }, pg: { type: 'string', default: process.env.SEPARE_BENCH_PG || undefined }, runs: { type: 'string', default: '7' },
  load: { type: 'string', default: 'store' }, json: { type: 'boolean', default: false },
} })
if (!values.dir) { console.error('usage: bench/memory.ts --dir <bench data dir> [--pg postgres://…] [--load store|single] [--runs 7] [--json]'); process.exit(2) }
const gc = (globalThis as { gc?: () => void }).gc ?? (() => {})
const ROOT = resolve(import.meta.dirname, '..')
const src = resolve(values.dir)
const info = JSON.parse(readFileSync(join(src, 'bench.json'), 'utf8'))
process.env.SEPARE_QUERY_CACHE_MAX_MB = '0' // the query cache off
process.env.SEPARE_LOG_LEVEL ??= 'error'

let work: string | null = null
let runDb: string | null = null
if (values.pg) {
  const { pgTemplate, pgRunDb } = await import('./lib/pg.ts')
  const tpl = await pgTemplate(values.pg, info, ROOT)
  runDb = `separe_bench_memory_${process.pid}`
  process.env.SEPARE_DATABASE_URL = await pgRunDb(values.pg, tpl, runDb)
  work = resolve(ROOT, '.bench/work', `memory-${process.pid}`) // blobs and caches only; the documents are in Postgres
  mkdirSync(work, { recursive: true })
} else {
  // Opening the app applies pending migrations: work on a copy.
  work = resolve(ROOT, '.bench/work', `memory-${process.pid}`)
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
  cpSync(src, work, { recursive: true })
}

const mb = (n: number) => Math.round(n / 1024 / 1024)
const snap = () => { gc(); gc(); const m = process.memoryUsage(); return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed), externalMb: mb(m.external + m.arrayBuffers) } }

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { resolveAccess } = await import('../src/auth/permissions.ts')
const app = new App(loadConfig({ dataDir: work, publicUrl: 'http://bench.test' }))
const project = app.project(info.projectId)
const ds = app.dataset(project, info.dataset)
const ctx = { project, ds, access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) }
// The Studio queries run as an instance admin (drafts perspective).
const studio = { project, ds, access: resolveAccess({ kind: 'user', user: { id: 'usr_bench', isInstanceAdmin: true } } as never, project.id, () => undefined) }
const backend = app.database
const start = snap()

const t0 = performance.now()
let docs = 0
if (values.load === 'single') {
  // The pre-0.11 load: every row in one result (on Postgres one structured clone through the worker bridge).
  const rows = (app.admin.db as any).prepare('SELECT id, doc FROM documents WHERE dataset_id = ?').all(ds.id) as { id: string; doc: string }[]
  const m = new Map<string, unknown>()
  for (const r of rows) m.set(r.id, JSON.parse(r.doc))
  docs = m.size
  ;(globalThis as { keep?: unknown }).keep = m
} else docs = app.store.load(ds).size
const loadMs = Math.round(performance.now() - t0)
const peakAfterLoadMb = Math.round(process.resourceUsage().maxRSS / 1024)
const loaded = snap()

const queries: GroqCase[] = [
  ...groqQueries(info),
  { name: 'studio list page (drafts)', query: '{"total": count(*[_type == "post"]), "items": *[_type == "post"] | order(_updatedAt desc, _id asc)[0...50]{_id, _type, _updatedAt, "title": title.en}}' },
  { name: 'studio search (300 recent)', query: '*[_type in $types]{_id, _type, _updatedAt, "title": coalesce(separe::locale(title, $lang), separe::locale(name, $lang), _id)} | order(_updatedAt desc)[0...300]', params: { types: ['post', 'page', 'author', 'category', 'product'], lang: 'en' } },
]
const runs = Number(values.runs)
const rows: { name: string; first: number; ms: number; rows: number }[] = []
let firstQueryMs = 0
if (values.load !== 'single') {
  for (const q of queries) {
    const perspective = q.name.startsWith('studio') ? 'drafts' : 'published'
    const c = q.name.startsWith('studio') ? studio : ctx
    const f = performance.now()
    app.content.query(c, q.query, q.params ?? {}, perspective)
    const first = Math.round((performance.now() - f) * 100) / 100
    if (!rows.length) firstQueryMs = first
    const ms: number[] = []
    let n = 0
    for (let i = 0; i < runs; i++) {
      const r = app.content.query(c, q.query, q.params ?? {}, perspective)
      ms.push(r.ms)
      n = Array.isArray(r.result) ? r.result.length : r.result == null ? 0 : 1
    }
    ms.sort((a, b) => a - b)
    rows.push({ name: q.name, first, ms: ms[Math.floor(ms.length / 2)], rows: n })
  }
}
const queried = snap()
const peakMb = Math.round(process.resourceUsage().maxRSS / 1024)

if (runDb) { (app.admin.db as any).close?.(); const { dropDb } = await import('./lib/pg.ts'); await dropDb(values.pg!, runDb) }
if (work) rmSync(work, { recursive: true, force: true })

const result = { backend, size: info.size, docs, load: values.load, loadMs, firstQueryMs, memory: { start, loaded, queried, peakAfterLoadMb, peakMb }, queries: rows }
if (values.json) console.log(JSON.stringify(result, null, 2))
else {
  console.log(`Mirror memory and query latency: ${backend}, ${info.size} documents (${docs} rows), load ${values.load}`)
  console.log(`| Moment | RSS MB | Heap MB | External MB |\n|---|---:|---:|---:|`)
  for (const [k, v] of Object.entries({ 'after start': start, 'after mirror load': loaded, 'after queries': queried })) console.log(`| ${k} | ${v.rssMb} | ${v.heapMb} | ${v.externalMb} |`)
  console.log(`\nMirror load ${loadMs} ms; peak RSS ${peakAfterLoadMb} MB after the load, ${peakMb} MB at the end.`)
  if (rows.length) {
    console.log(`\n| Query | Rows | First ms | Median ms |\n|---|---:|---:|---:|`)
    for (const r of rows) console.log(`| ${r.name} | ${r.rows} | ${r.first} | ${r.ms} |`)
  }
}
process.exit(0)
