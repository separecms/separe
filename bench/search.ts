#!/usr/bin/env node
// TES-432: the search engine at scale, in process (no HTTP): the index build, the write overhead per document and the
// query latency. On SQLite in a temp data directory, or on Postgres with SEPARE_DATABASE_URL (a scratch database:
// it creates a schema of its own and drops it afterwards).
//
//   node --disable-warning=ExperimentalWarning bench/search.ts [--docs 50000] [--queries 400] [--json]
//   SEPARE_DATABASE_URL=postgres://… node --disable-warning=ExperimentalWarning bench/search.ts --docs 50000
//
// What it measures:
//   import       50,000 posts in one quiet dataset import, then the index's catch-up in the background (a large write):
//                its time, its longest chunk and the longest the event loop waited meanwhile
//   reindex      a rebuild of the dataset's index from its documents, in place (separe-server search reindex): the same
//   writes       single-document edits through the write pipeline, with the search listener and without it
//   queries      a mix of common words, rare words, two and three words, prefixes, typos and words inside words,
//                with facets on a quarter of them: p50, p95 and p99
import { parseArgs } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const { values } = parseArgs({ options: { docs: { type: 'string', default: '50000' }, queries: { type: 'string', default: '400' }, json: { type: 'boolean' }, writes: { type: 'string', default: '200' } } })
const DOCS = Number(values.docs), QUERIES = Number(values.queries), WRITES = Number(values.writes)
const dir = mkdtempSync(join(tmpdir(), 'separe-bench-search-'))
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64')
// The engine's latency, not the query cache's: it keeps what a search found until the dataset changes (TES-738).
process.env.SEPARE_QUERY_CACHE_MAX_MB ??= '0'
const pgUrl = /^postgres/.test(process.env.SEPARE_DATABASE_URL ?? '') ? process.env.SEPARE_DATABASE_URL : undefined
const schemaName = pgUrl ? `bench_search_${randomBytes(4).toString('hex')}` : undefined
if (schemaName) process.env.SEPARE_DATABASE_SCHEMA = schemaName

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { search } = await import('../src/search/service.ts')
const { replaceDataset } = await import('../src/dataops/core.ts')
const { expand, UNRESTRICTED } = await import('../src/auth/permissions.ts')

// ---------------------------------------------------------------- deterministic text
let seed = 20261121
const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const SYL = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'to', 'vi', 'ze', 'por', 'tan', 'gel', 'mar', 'dis', 'qua', 'bre', 'chi', 'fol', 'nor', 'pel', 'ster', 'ing', 'tion', 'ment']
const VOCAB = Array.from({ length: 20_000 }, (_, i) => { let w = ''; let n = 2 + (i % 3); let x = i * 7919 + 13; while (n--) { w += SYL[x % SYL.length]; x = Math.floor(x / SYL.length) + 31 } return w })
// Zipf-like: a few words are everywhere, most are rare.
const word = () => VOCAB[Math.floor(VOCAB.length * Math.pow(rnd(), 3))]
const sentence = (n: number) => Array.from({ length: n }, word).join(' ')
const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
const t0 = performance.now()
const owner = app.localOwner()
const project = app.admin.createProject({ name: 'Search bench', ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] })
app.schemas.save(project.id, { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'category', type: 'string', options: { list: ['a', 'b', 'c'] } }] },
] } as never, { via: 'code', author: owner.id, force: true })
const ds = app.dataset(app.project(project.id), 'production')
// A signed-in reader of everything (anonymous callers count totals only up to 1000, which would flatter the numbers).
const ctx = () => ({ project: app.project(project.id), ds, access: { principal: { kind: 'user', user: owner }, projectId: project.id, perms: expand(['admin']), datasets: null, types: UNRESTRICTED, author: 'bench' } as never })
const svc = search(app)
svc.start() // as the server does at start (Postgres: pg_trgm and its indexes)

/** The longest wait of the event loop while `work` runs (background work must leave room for requests). */
async function stalls<T>(work: () => Promise<T>): Promise<{ value: T; ms: number; longestStallMs: number }> {
  let longest = 0, last = performance.now(), stop = false
  const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (!stop) setImmediate(tick) }
  setImmediate(tick)
  const s0 = performance.now()
  const value = await work()
  stop = true
  return { value, ms: performance.now() - s0, longestStallMs: Math.round(longest) }
}

const docs = Array.from({ length: DOCS }, (_, i) => ({
  _id: `post-${i}`, _type: 'post', title: sentence(6), excerpt: sentence(25), category: 'a',
  body: [block('a', sentence(60)), block('b', sentence(60)), block('c', sentence(60))],
}))

// Time spent in the search listener (the index part of every commit).
const listener = app.content.listeners.find((l) => l.name === 'search')!
const run = listener.run.bind(listener)
let inListener = 0
listener.run = (c, w, e) => { const s = performance.now(); try { run(c, w, e) } finally { inListener += performance.now() - s } }

// ---------------------------------------------------------------- import (a large write: indexed right after its commit)
let s = performance.now()
replaceDataset(app, app.project(project.id), ds, docs as never, { author: 'bench', kind: 'import' })
const importMs = performance.now() - s
// The database finishes the import's own writes first (a moment on Postgres); the catch-up runs after them.
const caught = await stalls(() => svc.idle(ds))
const importIndexMs = caught.ms
const catchUpRun = svc.runs.get(ds.id)

// ---------------------------------------------------------------- reindex
const rebuild = await stalls(() => svc.reindex(app.project(project.id), ds))
const rebuilt = rebuild.value
const reindexMs = rebuild.ms
const reindexRun = svc.runs.get(ds.id)

// ---------------------------------------------------------------- writes with and without the index
const edit = (i: number) => app.content.mutate(ctx(), [{ patch: { id: `post-${i % DOCS}`, set: { excerpt: sentence(25) } } }] as never)
for (let i = 0; i < 20; i++) edit(i) // warm up
inListener = 0
s = performance.now()
for (let i = 0; i < WRITES; i++) edit(1000 + i)
const withIndex = (performance.now() - s) / WRITES
const listenerPerWrite = inListener / WRITES
listener.run = () => {}
s = performance.now()
for (let i = 0; i < WRITES; i++) edit(5000 + i)
const withoutIndex = (performance.now() - s) / WRITES
listener.run = run
svc.sync(app.project(project.id), ds) // the edits made without the listener
// A server merges its text index between requests; this loop never yielded, so it does that now.
await svc.idle()

// ---------------------------------------------------------------- queries
const common = VOCAB.slice(0, 30), rare = VOCAB.slice(5000, 20_000)
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
const typo = (w: string) => { const i = 1 + Math.floor(rnd() * (w.length - 2)); return w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2) }
const kinds: [string, () => string][] = [
  ['common word', () => pick(common)], ['rare word', () => pick(rare)], ['two words', () => `${pick(common)} ${pick(VOCAB.slice(0, 2000))}`],
  ['three words', () => `${pick(common)} ${pick(common)} ${pick(VOCAB.slice(0, 500))}`], ['prefix', () => pick(VOCAB.slice(0, 3000)).slice(0, 4)],
  ['typo', () => typo(pick(VOCAB.slice(0, 3000)))], ['inside a word', () => pick(VOCAB.slice(0, 3000)).slice(2, 7)],
]
const times: Record<string, number[]> = {}
const matched: Record<string, Record<string, number>> = {}
for (let i = 0; i < 30; i++) svc.search(ctx(), { q: pick(common) }) // warm up
for (let i = 0; i < QUERIES; i++) {
  const [kind, make] = kinds[i % kinds.length]
  const q = make()
  const facets = i % 4 === 0
  s = performance.now()
  const r = svc.search(ctx(), { q, ...(facets ? { facets: ['type', 'language'] } : {}) })
  const ms = performance.now() - s
  ;(times[kind] ??= []).push(ms)
  ;(times.all ??= []).push(ms)
  const m = (matched[kind] ??= {}); m[r.matched] = (m[r.matched] ?? 0) + 1
}
const pct = (xs: number[], p: number) => { const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 100) / 100 }
const round = (n: number) => Math.round(n * 100) / 100
const result = {
  engine: svc.engine.kind, features: svc.engine.features(), documents: DOCS, rows: rebuilt.rows, totalMs: Math.round(performance.now() - t0),
  import: { ms: Math.round(importMs), catchUpMs: Math.round(importIndexMs), catchUpPerDocMs: round(importIndexMs / DOCS), longestChunkMs: catchUpRun?.longestChunkMs ?? null, longestStallMs: caught.longestStallMs },
  reindex: { ms: Math.round(reindexMs), perDocMs: round(reindexMs / DOCS), longestChunkMs: reindexRun?.longestChunkMs ?? null, longestStallMs: rebuild.longestStallMs },
  writes: { withIndexMs: round(withIndex), withoutIndexMs: round(withoutIndex), listenerMs: round(listenerPerWrite) },
  queries: Object.fromEntries(Object.entries(times).map(([k, xs]) => [k, { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), ...(matched[k] ? { matched: matched[k] } : {}) }])),
}
if (values.json) console.log(JSON.stringify(result, null, 2))
else {
  console.log(`Search bench: ${DOCS} documents on ${result.engine} (${result.features.fuzzy} typos, substring ${result.features.substring ? 'on' : 'off'})`)
  console.log(`  import:  ${result.import.ms} ms (one commit), then the index catches up in ${result.import.catchUpMs} ms (${result.import.catchUpPerDocMs} ms per document; longest chunk ${result.import.longestChunkMs} ms, longest event-loop stall ${result.import.longestStallMs} ms)`)
  console.log(`  reindex: ${result.reindex.ms} ms (${result.reindex.perDocMs} ms per document, ${result.rows} rows; longest chunk ${result.reindex.longestChunkMs} ms, longest stall ${result.reindex.longestStallMs} ms)`)
  console.log(`  writes:  ${result.writes.withIndexMs} ms per single-document edit with the index, ${result.writes.withoutIndexMs} ms without (the listener: ${result.writes.listenerMs} ms)`)
  console.log('  queries (ms):        p50     p95     p99')
  for (const [k, v] of Object.entries(result.queries)) console.log(`    ${k.padEnd(16)} ${String(v.p50).padStart(7)} ${String(v.p95).padStart(7)} ${String(v.p99).padStart(7)}   ${v.matched ? JSON.stringify(v.matched) : ''}`)
}
if (schemaName) { try { (app.admin.db as unknown as { exec(s: string): void }).exec(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`) } catch { /* best effort */ } }
;(app.admin.db as unknown as { close(): void }).close()
rmSync(dir, { recursive: true, force: true })
process.exit(0)
