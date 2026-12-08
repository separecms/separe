#!/usr/bin/env node
// WS-X: count the database statements each kind of request runs, on SQLite or Postgres.
//
//   node --disable-warning=ExperimentalWarning bench/statements.ts --dir .bench/data/sqlite-10000
//   node --disable-warning=ExperimentalWarning bench/statements.ts --dir .bench/data/sqlite-10000 --pg postgres://…/postgres
//   … --verbose    print the statements of every request kind
//   … --json       machine-readable output (test/statements.test.ts style guards use the same numbers)
//   SEPARE_BENCH_DB_LATENCY_MS=2 …   add 2 ms to every Postgres round trip (a managed database; wall ms shows the effect)
//
// Starts the real server in process (src/main.ts) on a copy of the data dir (Postgres: a database copied from the
// dataset's template, see bench/lib/pg.ts), sends each request kind several times, one at a time, and attributes the
// statements that ran between the request's start and its response. On Postgres every statement is a blocking round
// trip of the event loop, so this table is the latency budget of a remote database.
import { parseArgs } from 'node:util'
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync, StatementSync } from 'node:sqlite'

const { values } = parseArgs({ options: {
  dir: { type: 'string' }, root: { type: 'string' }, pg: { type: 'string', default: process.env.SEPARE_BENCH_PG || undefined },
  port: { type: 'string', default: '4471' }, runs: { type: 'string', default: '5' }, verbose: { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
} })
if (!values.dir) { console.error('usage: bench/statements.ts --dir <bench data dir> [--pg postgres://…] [--verbose] [--json]'); process.exit(2) }
const ROOT = resolve(import.meta.dirname, '..')
const src = resolve(values.dir)
const info = JSON.parse(readFileSync(join(src, 'bench.json'), 'utf8'))
const work = resolve(ROOT, '.bench/work', `statements-${process.pid}`)
rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
cpSync(src, work, { recursive: true })

// ---------------------------------------------------------------- statement capture
type Rec = { db: string; sql: string }
let current: Rec[] | null = null
const label = new WeakMap<object, string>()
const dbName = (db: DatabaseSync) => { try { const loc = (db as any).location?.() as string | null; return loc ? loc.replace(/^.*\//, '') : ':memory:' } catch { return '?' } }
const P = DatabaseSync.prototype as any
const prepare = P.prepare
P.prepare = function (sql: string, ...rest: unknown[]) { const s = prepare.call(this, sql, ...rest); label.set(s, dbName(this)); return s }
const exec = P.exec
P.exec = function (sql: string) { current?.push({ db: dbName(this), sql }); return exec.call(this, sql) }
const S = StatementSync.prototype as any
for (const m of ['get', 'all', 'run', 'iterate']) {
  const orig = S[m]
  S[m] = function (...args: unknown[]) { current?.push({ db: label.get(this) ?? '?', sql: this.sourceSQL }); return orig.apply(this, args) }
}

let runDb: string | null = null
if (values.pg) {
  const { pgTemplate, pgRunDb } = await import('./lib/pg.ts')
  const tpl = await pgTemplate(values.pg, info, resolve(values.root ?? ROOT))
  runDb = `separe_bench_statements_${process.pid}`
  process.env.SEPARE_DATABASE_URL = await pgRunDb(values.pg, tpl, runDb)
}
process.env.SEPARE_LOG_LEVEL ??= 'error'
const port = Number(values.port)
const base = `http://127.0.0.1:${port}`
// --root: another checkout's server code (before/after comparisons).
const { start } = await import(pathToFileURL(join(resolve(values.root ?? ROOT), 'src/main.ts')).href)
const log = console.log
console.log = () => {}
const server = await start({ dataDir: work, port, host: '127.0.0.1', publicUrl: base })
console.log = log
if (values.pg) {
  const db = server.app.admin.db as any
  const call = db.worker.call.bind(db.worker)
  db.worker.call = (method: string, args: unknown[] = [], ...rest: unknown[]) => {
    if (method === 'query' || method === 'exec') current?.push({ db: 'postgres', sql: String(args[0]) })
    if (method === 'batch' || method === 'pipeline') current?.push({ db: 'postgres', sql: `${method.toUpperCase()} of ${(args[0] as unknown[][]).length}: ${(args[0] as [string][]).map((x) => x[0].replace(/\s+/g, ' ').slice(0, 40)).join(' | ')}` })
    return call(method, args, ...rest)
  }
  // Write-behind statements (PgDatabase.defer) do not block the request; listed, but not counted as round trips.
  if (db.worker.post) {
    const post = db.worker.post.bind(db.worker)
    db.worker.post = (method: string, args: unknown[] = []) => { current?.push({ db: 'postgres (deferred)', sql: String(args[0]) }); return post(method, args) } // 'defer'
  }
}

// ---------------------------------------------------------------- requests
const pid = info.projectId, ds = info.dataset
const enc = encodeURIComponent
const q = (query: string, params: Record<string, unknown> = {}) => `/p/${pid}/v1/data/query/${ds}?query=${enc(query)}${Object.entries(params).map(([k, v]) => `&${enc('$' + k)}=${enc(JSON.stringify(v))}`).join('')}`
const SIMPLE = '*[_type == "post" && slug.current == $slug][0]{_id, title, slug}'
const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
const login = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(info.user) })
if (!login.ok) throw new Error(`login failed: ${login.status} ${await login.text()}`)
const cookie = login.headers.get('set-cookie')!.split(';')[0]
const { csrfToken } = await login.json() as { csrfToken: string }
const session = { cookie, 'x-csrf-token': csrfToken }
const json = (h: Record<string, string>) => ({ ...h, 'content-type': 'application/json' })
let n = 0
const slug = (i: number) => info.samples.postSlugs[i % info.samples.postSlugs.length]
const postId = (i: number) => info.samples.postIds[i % info.samples.postIds.length]
const mcp = (name: string, args: unknown) => JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } })
const pageQuery = '{"total": count(*[_type == "post"]), "items": *[_type == "post"] | order(_updatedAt desc, _id asc)[0...50]{_id, _type, _updatedAt, "title": title.en}}'

interface Kind { name: string; group: string; req: (i: number) => { path: string; method?: string; headers?: Record<string, string>; body?: string }; warm?: boolean }
const KINDS: Kind[] = [
  { name: 'cached query (anonymous)', group: 'delivery', warm: true, req: () => ({ path: q(SIMPLE, { slug: slug(1) }) }) },
  { name: 'uncached query (anonymous)', group: 'delivery', req: (i) => ({ path: q(SIMPLE, { slug: slug(100 + i) }) }) },
  { name: 'cached query (read token)', group: 'delivery', warm: true, req: () => ({ path: q(SIMPLE, { slug: slug(2) }), headers: bearer(info.tokens.read) }) },
  { name: 'GET /data/doc/:id (anonymous)', group: 'delivery', req: (i) => ({ path: `/p/${pid}/v1/data/doc/${ds}/${postId(i)}` }) },
  { name: 'Studio list page (session, cached)', group: 'studio', warm: true, req: () => ({ path: `/p/${pid}/v1/data/query/${ds}`, method: 'POST', headers: json(session), body: JSON.stringify({ query: pageQuery, perspective: 'drafts' }) }) },
  { name: 'Studio list page (admin token, cached)', group: 'studio', warm: true, req: () => ({ path: `/p/${pid}/v1/data/query/${ds}`, method: 'POST', headers: json(bearer(info.tokens.admin)), body: JSON.stringify({ query: pageQuery, perspective: 'drafts' }) }) },
  { name: 'GET /v1/auth/me (session check)', group: 'auth', req: () => ({ path: '/v1/auth/me', headers: session }) },
  { name: 'GET /v1/projects/:id (session)', group: 'studio', req: () => ({ path: `/v1/projects/${pid}`, headers: session }) },
  { name: 'POST /v1/auth/login', group: 'auth', req: () => ({ path: '/v1/auth/login', method: 'POST', headers: json({}), body: JSON.stringify(info.user) }) },
  { name: 'create draft (mutate, admin token)', group: 'write', req: (i) => ({ path: `/p/${pid}/v1/data/mutate/${ds}`, method: 'POST', headers: json(bearer(info.tokens.admin)), body: JSON.stringify({ mutations: [{ create: { _id: `drafts.stmt-${process.pid}-${i}`, _type: 'post', title: { en: `S ${i}` }, slug: { _type: 'slug', current: `stmt-${process.pid}-${i}` } } }] }) }) },
  { name: 'edit + publish (actions, admin token)', group: 'write', req: (i) => ({ path: `/p/${pid}/v1/data/actions/${ds}`, method: 'POST', headers: json(bearer(info.tokens.admin)), body: JSON.stringify({ actions: [{ actionType: 'sanity.action.document.edit', publishedId: postId(i + 7), patch: { set: { excerpt: `stmt ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: postId(i + 7) }] }) }) },
  { name: 'MCP tools/call query (agent token)', group: 'mcp', warm: true, req: () => ({ path: '/mcp', method: 'POST', headers: json(bearer(info.tokens.agent)), body: mcp('query', { query: SIMPLE, params: { slug: slug(3) }, perspective: 'published' }) }) },
  { name: 'MCP tools/call create_document', group: 'mcp', req: (i) => ({ path: '/mcp', method: 'POST', headers: json(bearer(info.tokens.agent)), body: mcp('create_document', { type: 'post', attributes: { title: { en: `Agent ${i}` }, slug: { _type: 'slug', current: `stmt-agent-${process.pid}-${i}` } }, strict: false }) }) },
  { name: 'query with resultSourceMap (read token)', group: 'studio', warm: true, req: () => ({ path: q(SIMPLE, { slug: slug(4) }) + '&resultSourceMap=true&perspective=drafts', headers: bearer(info.tokens.read) }) },
  { name: 'preview config (session)', group: 'studio', req: () => ({ path: `/p/${pid}/v1/preview/${ds}/config`, headers: session }) },
  { name: 'route resolve (anonymous)', group: 'delivery', warm: true, req: () => ({ path: `/p/${pid}/v1/routes/${ds}/resolve?path=${enc('/post-1')}` }) },
  { name: 'image, transform cache hit', group: 'asset', warm: true, req: () => ({ path: `/images/${pid}/${ds}/${info.samples.images[0]}?w=320&fm=webp` }) },
]

async function send(r: ReturnType<Kind['req']>) {
  const res = await fetch(base + r.path, { method: r.method ?? 'GET', headers: r.headers, body: r.body })
  await res.arrayBuffer()
  return res.status
}

const runs = Number(values.runs)
const out: { name: string; group: string; status: number; statements: number; ms: number; byDb: Record<string, number>; sql: string[] }[] = []
for (const k of KINDS) {
  if (k.warm) await send(k.req(0))
  const counts: { n: number; recs: Rec[]; status: number }[] = []
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    await new Promise((r) => setTimeout(r, 5))
    current = []
    const t0 = performance.now()
    const status = await send(k.req(i))
    times.push(performance.now() - t0)
    counts.push({ n: current.length, recs: current, status })
    current = null
  }
  // TES-285: wall time of the request as the client sees it (median), next to its round trips.
  times.sort((a, b) => a - b)
  const ms = Math.round(times[Math.floor((times.length - 1) / 2)] * 100) / 100
  for (const c of counts) c.n = c.recs.filter((r) => r.sql !== 'PRAGMA data_version').length
  counts.sort((a, b) => a.n - b.n)
  const med = counts[Math.floor((counts.length - 1) / 2)]
  const byDb: Record<string, number> = {}
  for (const r of med.recs) byDb[r.db] = (byDb[r.db] ?? 0) + 1
  // The read cache's own `PRAGMA data_version` (SQLite, about 0.3 µs, no I/O) is not a database round trip.
  const blocking = med.recs.filter((r) => !r.db.includes('deferred') && r.sql !== 'PRAGMA data_version').length
  out.push({ name: k.name, group: k.group, status: med.status, statements: blocking, ms, byDb, sql: med.recs.map((r) => `[${r.db}] ${r.sql.replace(/\s+/g, ' ').slice(0, 160)}`) })
}

server.stop()
if (runDb) { const { dropDb } = await import('./lib/pg.ts'); await dropDb(values.pg!, runDb) }
rmSync(work, { recursive: true, force: true })

if (values.json) console.log(JSON.stringify({ backend: values.pg ? 'postgres' : 'sqlite', size: info.size, kinds: out }, null, 2))
else {
  console.log(`Statements per request (${values.pg ? 'Postgres' : 'SQLite'}, ${info.size} documents, median of ${runs})`)
  console.log('| Request | Status | Blocking statements | Wall ms (median) | By database |\n|---|---:|---:|---:|---|')
  for (const r of out) console.log(`| ${r.name} | ${r.status} | ${r.statements} | ${r.ms} | ${Object.entries(r.byDb).map(([k, v]) => `${k} ${v}`).join(', ')} |`)
  if (values.verbose) for (const r of out) { console.log(`\n## ${r.name}`); for (const s of r.sql) console.log('  ' + s) }
}
process.exit(0)
