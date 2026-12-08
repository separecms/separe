#!/usr/bin/env node
// Query plans of the hot requests against a large instance (bench/seed-large.ts), on SQLite or Postgres (TES-507).
//
//   SEPARE_DATA_DIR=.bench/large SEPARE_DATABASE_URL=postgres://… \
//     node --disable-warning=ExperimentalWarning bench/explain.ts [--only activity] [--json before.json] [--compare before.json] [--plans]
//
// Each scenario is a real request against the in-process HTTP app (or a store call), so the statements are exactly
// the ones the product runs, with real parameters. Every statement a scenario sends to the database is recorded and
// then explained: EXPLAIN (ANALYZE, BUFFERS) on Postgres, EXPLAIN QUERY PLAN plus a timed run on SQLite. The report
// lists per scenario the request time, the number of statements (an N+1 shows as a large number) and per statement the
// execution time, the rows and what the plan does; scans of a whole large table are marked with "!".
//   --json <file>      also write the numbers (compare two runs with --compare)
//   --compare <file>   print before → after next to each statement of an earlier --json run
//   --plans            print the full plan of every marked or slow (> 20 ms) statement
import { parseArgs } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'

const { values } = parseArgs({ options: { only: { type: 'string' }, json: { type: 'string' }, compare: { type: 'string' }, plans: { type: 'boolean', default: false } } })
if (!process.env.SEPARE_DATA_DIR) { console.error('Set SEPARE_DATA_DIR (and SEPARE_DATABASE_URL for Postgres) to an instance filled by bench/seed-large.ts'); process.exit(2) }
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 9).toString('base64')
process.env.SEPARE_PUBLIC_URL ??= 'http://bench.test'
import '../test/all-modules.ts' // optional modules are off by default; this file runs with every module on

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { translate } = await import('../src/store/postgres/dialect.ts')
const { DEMO_ADMIN } = await import('../src/cli/seed.ts')

const app = new App(loadConfig())
type Db = DatabaseSync & { dialect?: string; worker?: { call<T>(m: string, a: unknown[]): T }; primaryKey?: (t: string) => string[] | undefined; flush?: () => void }
const db = app.admin.db as Db
const postgres = db.dialect === 'postgres'

// ---------------------------------------------------------------- recording
interface Recorded { sql: string; params: unknown[] }
let recording: Recorded[] | null = null
const realPrepare = db.prepare.bind(db)
db.prepare = ((sql: string) => {
  const st = realPrepare(sql) as unknown as Record<string, (...a: unknown[]) => unknown>
  return new Proxy(st, { get(target, prop) {
    const v = target[prop as string]
    if (typeof v !== 'function') return v
    if (prop !== 'get' && prop !== 'all' && prop !== 'run' && prop !== 'iterate') return v.bind(target)
    return (...params: unknown[]) => { recording?.push({ sql, params }); return v.apply(target, params) }
  } })
}) as never

// ---------------------------------------------------------------- explaining
interface Explained { sql: string; ms: number; rows: number; plan: string; flags: string[]; full: string }
const BIG = 50_000
const sizes = new Map<string, number>()
const sizeOf = (table: string): number => {
  if (!sizes.has(table)) { try { sizes.set(table, Number((realPrepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)) } catch { sizes.set(table, 0) } }
  return sizes.get(table)!
}

function explainPg(r: Recorded): Explained {
  const t = translate(r.sql, (table) => db.primaryKey!(table))
  const p = r.params.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v))
  const out = db.worker!.call<{ rows: { 'QUERY PLAN': unknown }[] }>('query', [`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${t.sql}`, p])
  const raw = out.rows[0]['QUERY PLAN']
  const top = (typeof raw === 'string' ? JSON.parse(raw) : raw)[0] as { Plan: PgNode; 'Execution Time': number }
  const nodes: string[] = [], flags: string[] = []
  const walk = (n: PgNode) => {
    const rel = n['Relation Name']
    const removed = Number(n['Rows Removed by Filter'] ?? 0)
    let label = n['Node Type'] + (n['Index Name'] ? ` ${n['Index Name']}` : rel ? ` ${rel}` : '')
    if (n['Node Type'] === 'Seq Scan' && rel && sizeOf(rel) >= BIG) { label = `!${label}`; flags.push(`seq scan of ${rel} (${sizeOf(rel)} rows)`) }
    else if (removed >= BIG) { label = `!${label}`; flags.push(`${removed} rows read and thrown away at ${n['Index Name'] ?? rel ?? n['Node Type']}`) }
    if (n['Node Type'] === 'Sort' && /external/i.test(String(n['Sort Method'] ?? ''))) { label = `!${label} (on disk)`; flags.push('sort spilled to disk') }
    nodes.push(label)
    for (const c of n.Plans ?? []) walk(c)
  }
  walk(top.Plan)
  return { sql: r.sql, ms: top['Execution Time'], rows: Number(top.Plan['Actual Rows'] ?? 0), plan: nodes.join(' > '), flags, full: JSON.stringify(top.Plan, null, 1) }
}
interface PgNode { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Actual Rows'?: number; 'Rows Removed by Filter'?: number; 'Sort Method'?: string; Plans?: PgNode[] }

function explainSqlite(r: Recorded): Explained {
  const plan = (realPrepare(`EXPLAIN QUERY PLAN ${r.sql}`).all(...(r.params as never[])) as { detail: string }[]).map((x) => x.detail)
  const flags: string[] = []
  for (const d of plan) {
    const m = /^SCAN (\w+)(?! USING)/.exec(d)
    if (m && !/USING (COVERING )?INDEX/.test(d) && sizeOf(m[1]) >= BIG) flags.push(`scan of ${m[1]} (${sizeOf(m[1])} rows)`)
    if (/USE TEMP B-TREE FOR ORDER BY/.test(d)) flags.push('sorts without an index')
  }
  const st = realPrepare(r.sql)
  const times: number[] = []
  let rows = 0
  for (let i = 0; i < 3; i++) { const t0 = performance.now(); rows = (st.all(...(r.params as never[])) as unknown[]).length; times.push(performance.now() - t0) }
  times.sort((a, b) => a - b)
  return { sql: r.sql, ms: times[1], rows, plan: plan.map((d) => (flags.length && /^SCAN|TEMP B-TREE/.test(d) ? `!${d}` : d)).join(' > '), flags, full: plan.join('\n') }
}
const isRead = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql)

// ---------------------------------------------------------------- the instance
const http = createHttpApp(app)
const one = (sql: string, ...p: unknown[]) => realPrepare(sql).get(...(p as never[])) as Record<string, any> | undefined
const login = await http.request('http://bench.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(DEMO_ADMIN) })
if (!login.ok) { console.error(`sign-in as the demo admin failed: ${login.status} ${await login.text()}`); process.exit(1) }
const cookie = login.headers.get('set-cookie')!.split(';')[0]
const csrf = ((await login.json()) as { csrfToken: string }).csrfToken
const get = async (path: string) => {
  const res = await http.request(`http://bench.test${path}`, { headers: { cookie } })
  const body = await res.text()
  if (res.status >= 400) throw new Error(`GET ${path}: ${res.status} ${body.slice(0, 200)}`)
  return body
}
const post = async (path: string, body: unknown) => {
  const res = await http.request(`http://bench.test${path}`, { method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const text = await res.text()
  if (res.status >= 400) throw new Error(`POST ${path}: ${res.status} ${text.slice(0, 200)}`)
  return text
}

const project = one("SELECT p.id, p.organization_id FROM projects p JOIN datasets d ON d.project_id = p.id WHERE d.name = 'production' ORDER BY (SELECT COUNT(*) FROM documents x WHERE x.dataset_id = d.id) DESC LIMIT 1")!
const pid = project.id as string, org = project.organization_id as string
const ds = app.admin.dataset(pid, 'production')!
const docN = Number(one('SELECT COUNT(*) AS n FROM documents WHERE dataset_id = ?', ds.id)!.n)
const doc = one("SELECT id, type FROM documents WHERE dataset_id = ? AND is_draft = 0 AND id LIKE 'bulk-%' ORDER BY id LIMIT 1 OFFSET ?", ds.id, Math.floor(docN / 3))!
const post1 = one("SELECT id, doc FROM documents WHERE dataset_id = ? AND is_draft = 0 AND type = 'post' AND id LIKE 'bulk-%' ORDER BY id LIMIT 1 OFFSET 1000", ds.id) ?? doc
const slug = (() => { try { return JSON.parse(post1.doc).slug?.current as string } catch { return '' } })()
const user = one("SELECT id FROM users WHERE id LIKE 'usr_bulk%' ORDER BY id LIMIT 1 OFFSET 10")!.id as string
const hook = one("SELECT id FROM webhooks WHERE id LIKE 'whk_bulk%' ORDER BY id LIMIT 1")?.id as string | undefined
const release = one("SELECT id FROM releases WHERE id LIKE 'rel_bulk%' ORDER BY id LIMIT 1 OFFSET 5")?.id as string | undefined
const view = one("SELECT id, type FROM saved_views WHERE kind = 'documents' AND dataset_id = ? AND owner IS NULL ORDER BY position LIMIT 1", ds.id)
const tokenHash = one("SELECT token_hash FROM api_tokens WHERE id LIKE 'tok_bulk%' ORDER BY id LIMIT 1 OFFSET 500")?.token_hash as string | undefined
const sessionHash = one('SELECT id_hash FROM sessions ORDER BY id_hash LIMIT 1 OFFSET 20000')?.id_hash as string | undefined
const P = `/p/${pid}/v1`, A = `/v1/projects/${pid}/activity`
const q = encodeURIComponent

// ---------------------------------------------------------------- scenarios
const { ActivityStore } = await import('../src/activity/store.ts')
const activity = new ActivityStore(db)
const scenarios: { area: string; name: string; run: () => unknown }[] = [
  // Content: queries run on the in-memory mirror (no SQL); the SQL is the mirror load, history, validation and the Trash.
  { area: 'content', name: 'mirror load: one page of 2,000 documents', run: () => db.prepare('SELECT id, doc FROM documents WHERE dataset_id = ? AND id > ? ORDER BY id LIMIT 2000').all(ds.id, doc.id) },
  { area: 'content', name: 'GROQ: list by type, sorted, page 3', run: () => get(`${P}/data/query/production?query=${q('*[_type == "post"] | order(_updatedAt desc) [40...60]{_id, title}')}`) },
  { area: 'content', name: 'GROQ: by slug', run: () => get(`${P}/data/query/production?query=${q(`*[_type == "post" && slug.current == "${slug}"][0]{_id, title}`)}`) },
  { area: 'content', name: 'GROQ: references to a document', run: () => get(`${P}/data/query/production?query=${q(`count(*[references("${doc.id}")])`)}`) },
  { area: 'content', name: 'document by id', run: () => get(`${P}/data/doc/production/${doc.id}`) },
  { area: 'content', name: 'document info (history head)', run: () => get(`${P}/data/info/production/${doc.id}`) },
  { area: 'content', name: 'document history', run: () => get(`${P}/data/history/production/documents/${doc.id}`) },
  { area: 'content', name: 'validation issues of the dataset', run: () => get(`${P}/data/issues/production`) },
  { area: 'content', name: 'dataset detail (counts, history size)', run: () => get(`/v1/projects/${pid}/datasets/production`) },
  { area: 'content', name: 'history retention overview', run: () => get(`/v1/projects/${pid}/history/retention`) },
  { area: 'views', name: 'view rows with a filter and a sort', run: () => view && post(`/v1/projects/${pid}/datasets/production/views/${view.id}/rows`, { limit: 50 }) },
  { area: 'views', name: 'views of a type', run: () => get(`/v1/views/documents?scope=project:${pid}&dataset=production&type=post`) },
  { area: 'trash', name: 'Trash: first page', run: () => get(`${P}/trash/production?limit=50`) },
  { area: 'trash', name: 'Trash: one type, by title', run: () => get(`${P}/trash/production?limit=50&type=post&sort=title&order=asc`) },
  { area: 'trash', name: 'Trash: search', run: () => get(`${P}/trash/production?limit=50&q=${q('document 1234')}`) },
  { area: 'activity', name: 'Activity: first page of a project', run: () => get(`${A}?pageSize=50`) },
  { area: 'activity', name: 'Activity: page 200', run: () => get(`${A}?pageSize=50&page=200`) },
  { area: 'activity', name: 'Activity: category = content', run: () => get(`${A}?pageSize=50&category=content`) },
  { area: 'activity', name: 'Activity: via = mcp', run: () => get(`${A}?pageSize=50&via=mcp`) },
  { area: 'activity', name: 'Activity: one actor', run: () => get(`${A}?pageSize=50&actor=${user}`) },
  { area: 'activity', name: 'Activity: action = document.published, last 30 days', run: () => get(`${A}?pageSize=50&action=document.published&from=2026-10-18T00:00:00.000Z`) },
  { area: 'activity', name: 'Activity: failed and denied', run: () => get(`${A}?pageSize=50&outcome=failed,denied`) },
  { area: 'activity', name: 'Activity: text search', run: () => get(`${A}?pageSize=50&q=${q('Document 4711')}`) },
  { area: 'activity', name: 'Activity: sorted by actor', run: () => get(`${A}?pageSize=50&sort=actor&order=asc`) },
  { area: 'activity', name: 'Activity: facets of a project', run: () => get(`${A}/facets`) },
  { area: 'activity', name: 'Activity: of one document', run: () => get(`/v1/projects/${pid}/activity/documents/${doc.id}?dataset=production`) },
  { area: 'activity', name: 'Activity: organization, first page', run: () => get(`/v1/organizations/${org}/activity?pageSize=50`) },
  { area: 'activity', name: 'Activity: instance, first page', run: () => get('/v1/instance/activity?pageSize=50') },
  { area: 'activity', name: 'Activity: instance, seen as another user', run: () => get('/v1/instance/activity?pageSize=50&asUser=any') },
  { area: 'activity', name: 'Activity: coalescing candidate of a save', run: () => activity.latestFor(pid, 'production', doc.id) },
  { area: 'activity', name: 'Activity: sign-ins of a user', run: () => get(`/v1/instance/users/${user}/sign-ins`) },
  { area: 'identity', name: 'session lookup', run: () => sessionHash && db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(sessionHash) },
  { area: 'identity', name: 'API token lookup', run: () => tokenHash && db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').get(tokenHash) },
  { area: 'identity', name: 'users: first page', run: () => get('/v1/instance/users?pageSize=50') },
  { area: 'identity', name: 'users: search', run: () => get(`/v1/instance/users?pageSize=50&q=${q('bulk-41')}`) },
  { area: 'identity', name: 'sessions of a user', run: () => get(`/v1/instance/users/${user}/sessions`) },
  { area: 'identity', name: 'instance sessions', run: () => get('/v1/instance/sessions') },
  { area: 'identity', name: 'project members', run: () => get(`/v1/projects/${pid}/members`) },
  { area: 'identity', name: 'project tokens', run: () => get(`/v1/projects/${pid}/tokens`) },
  { area: 'identity', name: 'profiles of a project', run: () => get(`/v1/projects/${pid}/profiles`) },
  { area: 'webhooks', name: 'webhooks of a project', run: () => get(`/v1/projects/${pid}/hooks`) },
  { area: 'webhooks', name: 'deliveries of a webhook', run: () => hook && get(`/v1/projects/${pid}/hooks/${hook}/deliveries`) },
  { area: 'webhooks', name: 'outbox: due deliveries', run: () => app.admin.dueDeliveries(50) },
  { area: 'releases', name: 'releases of a dataset', run: () => get(`${P}/releases/production`) },
  { area: 'releases', name: 'one release with its documents', run: () => release && get(`${P}/releases/production/${release}`) },
  { area: 'releases', name: 'releases a document is in', run: () => get(`${P}/releases/production/documents/${doc.id}`) },
  { area: 'releases', name: 'schedules of a dataset', run: () => get(`${P}/schedules/production`) },
  { area: 'routes', name: 'resolve a path', run: () => get(`${P}/routes/production/resolve?path=${q('/bulk/post/3')}`) },
  { area: 'routes', name: 'paths of a document', run: () => get(`${P}/routes/production/doc/${post1.id}`) },
  { area: 'routes', name: 'redirects: first page', run: () => get(`/v1/projects/${pid}/redirects/production?limit=50`) },
  { area: 'email', name: 'email log of a project', run: () => get(`/v1/projects/${pid}/email/messages?limit=50`) },
  { area: 'email', name: 'email log: failed', run: () => get(`/v1/projects/${pid}/email/messages?limit=50&status=failed`) },
  { area: 'automations', name: 'runs of a project', run: () => get(`/v1/projects/${pid}/automation-runs?limit=50`) },
  { area: 'automations', name: 'runs: failed', run: () => get(`/v1/projects/${pid}/automation-runs?limit=50&status=failed`) },
  { area: 'ai', name: 'AI usage of the instance', run: () => get('/v1/instance/ai/usage') },
  { area: 'ai', name: 'AI calls: first page', run: () => get('/v1/instance/ai/calls?limit=50') },
  { area: 'admin', name: 'Server admin › Database overview', run: () => get('/v1/instance/database') },
  { area: 'admin', name: 'saved filters', run: () => get(`/v1/views/activity?scope=project:${pid}`) },
]

// ---------------------------------------------------------------- run
interface Result { area: string; name: string; ms: number; statements: number; error?: string; reads: Explained[] }
const results: Result[] = []
const before: Result[] | null = values.compare ? JSON.parse(readFileSync(values.compare, 'utf8')).results : null
const fmt = (ms: number) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2)).padStart(7)
console.log(`${postgres ? 'Postgres' : 'SQLite'}: ${docN} documents in ${pid}/production, ${sizeOf('revisions')} revisions, ${sizeOf('audit_log')} activity events\n`)
for (const s of scenarios) {
  if (values.only && !s.area.includes(values.only) && !s.name.toLowerCase().includes(values.only.toLowerCase())) continue
  const res: Result = { area: s.area, name: s.name, ms: 0, statements: 0, reads: [] }
  // Four times: the first call fills the process caches (the content mirror, the admin read cache), which a running
  // server has; the request time is the median of the other three (one sample is noise on a busy machine).
  const times: number[] = []
  for (let round = 0; round < 4; round++) {
    recording = []
    const t0 = performance.now()
    try { await s.run() } catch (e) { res.error = (e as Error).message }
    if (round) times.push(performance.now() - t0)
    db.flush?.()
    if (res.error) break
  }
  res.ms = times.sort((x, y) => x - y)[Math.floor(times.length / 2)] ?? 0
  const recorded = recording ?? []
  recording = null
  res.statements = recorded.length
  const seen = new Set<string>()
  for (const r of recorded) {
    if (!isRead(r.sql) || seen.has(r.sql)) continue
    seen.add(r.sql)
    try { res.reads.push(postgres ? explainPg(r) : explainSqlite(r)) } catch (e) { res.reads.push({ sql: r.sql, ms: 0, rows: 0, plan: `explain failed: ${(e as Error).message}`, flags: [], full: '' }) }
  }
  results.push(res)
  const was = before?.find((b) => b.name === s.name)
  console.log(`${s.area.padEnd(11)} ${s.name}\n            request ${fmt(res.ms).trim()} ms${was ? ` (before: ${fmt(was.ms).trim()} ms)` : ''}, ${res.statements} statement${res.statements === 1 ? '' : 's'}${res.error ? `  ERROR ${res.error}` : ''}`)
  for (const e of res.reads) {
    const b = was?.reads.find((x) => x.sql === e.sql)
    console.log(`   ${fmt(e.ms)} ms ${b ? `(before ${fmt(b.ms).trim()}) ` : ''}${String(e.rows).padStart(6)} rows  ${e.flags.length ? '! ' : '  '}${e.sql.replace(/\s+/g, ' ').slice(0, 150)}\n              ${e.plan.slice(0, 260)}`)
    if (values.plans && (e.flags.length || e.ms > 20)) console.log(e.full.split('\n').map((l) => `              | ${l}`).join('\n'))
  }
}
const flagged = results.flatMap((r) => r.reads.filter((e) => e.flags.length).map((e) => `${r.name}: ${e.flags.join('; ')}`))
console.log(`\n${flagged.length} statement${flagged.length === 1 ? '' : 's'} marked:`)
for (const f of flagged) console.log(`  ! ${f}`)
if (values.json) writeFileSync(values.json, JSON.stringify({ engine: postgres ? 'postgres' : 'sqlite', documents: docN, results: results.map((r) => ({ ...r, reads: r.reads.map(({ full: _full, ...e }) => e) })) }, null, 1))
db.close()
process.exit(0)
