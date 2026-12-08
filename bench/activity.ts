#!/usr/bin/env node
// TES-508: the activity log at about 1,000,000 events (an instance filled by bench/seed-large.ts), on SQLite or Postgres.
//
//   SEPARE_DATA_DIR=.bench/large SEPARE_DATABASE_URL=postgres://… \
//     node --disable-warning=ExperimentalWarning bench/activity.ts [--only facets|count|list|group|write] [--writes 2000] [--rounds 5] [--json out.json] [--compare before.json]
//
// What it measures, as real requests against the in-process HTTP app (signed in as the demo admin):
//   facets   the filter bar's counts: every dimension in one request (what an agent asks for), one dimension with 50
//            values (what the Studio asks for when a filter opens), with and without a filter, per project, organization
//            and instance
//   count    the filtered total every list page shows (category, via, outcome, actor kind)
//   list     the first page and page 200
//   group    TES-716: one row per request (?group=request): the first page, page 200, a filter, one person
//   write    the cost of recording one event (the store's INSERT, then the deferred queue flushed), per event; the
//            events written are deleted afterwards, so a run leaves the instance as it found it
// Each request runs `rounds` times after one warm-up; the median is reported.
import { parseArgs } from 'node:util'
import { readFileSync, writeFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'

const { values } = parseArgs({ options: { writes: { type: 'string', default: '2000' }, rounds: { type: 'string', default: '5' }, json: { type: 'string' }, compare: { type: 'string' }, only: { type: 'string' } } })
if (!process.env.SEPARE_DATA_DIR) { console.error('Set SEPARE_DATA_DIR (and SEPARE_DATABASE_URL for Postgres) to an instance filled by bench/seed-large.ts'); process.exit(2) }
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 9).toString('base64')
process.env.SEPARE_PUBLIC_URL ??= 'http://bench.test'
import '../test/all-modules.ts'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { DEMO_ADMIN } = await import('../src/cli/seed.ts')

const app = new App(loadConfig())
const db = app.admin.db as DatabaseSync & { dialect?: string; flush?: () => void }
const postgres = db.dialect === 'postgres'
const http = createHttpApp(app)
const one = (sql: string, ...p: unknown[]) => db.prepare(sql).get(...(p as never[])) as Record<string, any> | undefined
const login = await http.request('http://bench.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(DEMO_ADMIN) })
if (!login.ok) { console.error(`sign-in as the demo admin failed: ${login.status} ${await login.text()}`); process.exit(1) }
const cookie = login.headers.get('set-cookie')!.split(';')[0]
const get = async (path: string) => {
  const res = await http.request(`http://bench.test${path}`, { headers: { cookie } })
  const body = await res.text()
  if (res.status >= 400) throw new Error(`GET ${path}: ${res.status} ${body.slice(0, 200)}`)
  return body
}

const project = one("SELECT project_id AS id, organization_id AS org, COUNT(*) AS n FROM audit_log WHERE project_id IS NOT NULL GROUP BY project_id, organization_id ORDER BY n DESC LIMIT 1")!
const pid = project.id as string, org = project.org as string
const events = Number(one('SELECT COUNT(*) AS n FROM audit_log')!.n)
const person = (one('SELECT behalf_user_id AS id FROM audit_log WHERE behalf_user_id IS NOT NULL AND project_id = ? LIMIT 1', pid)?.id ?? one('SELECT actor_id AS id FROM audit_log WHERE actor_kind = ? AND project_id = ? LIMIT 1', 'user', pid)?.id) as string
const A = `/v1/projects/${pid}/activity`, O = `/v1/organizations/${org}/activity`, I = '/v1/instance/activity'

const scenarios: { area: string; name: string; path: string }[] = [
  { area: 'facets', name: 'project, every dimension', path: `${A}/facets` },
  { area: 'facets', name: 'project, every dimension, category = content', path: `${A}/facets?category=content` },
  { area: 'facets', name: 'project, every dimension, last 30 days', path: `${A}/facets?range=30d` },
  { area: 'facets', name: 'project, one dimension (actor, 50 values)', path: `${A}/facets?dim=actor&limit=50` },
  { area: 'facets', name: 'project, one dimension (action), via = mcp', path: `${A}/facets?dim=action&limit=50&via=mcp` },
  { area: 'facets', name: 'organization, every dimension', path: `${O}/facets` },
  { area: 'facets', name: 'instance, every dimension', path: `${I}/facets` },
  { area: 'count', name: 'category = content', path: `${A}?pageSize=50&category=content` },
  { area: 'count', name: 'via = mcp', path: `${A}?pageSize=50&via=mcp` },
  { area: 'count', name: 'outcome = failed, denied', path: `${A}?pageSize=50&outcome=failed,denied` },
  { area: 'count', name: 'actorKind = agent', path: `${A}?pageSize=50&actorKind=agent` },
  { area: 'count', name: 'not.category = content', path: `${A}?pageSize=50&not.category=content` },
  { area: 'list', name: 'first page', path: `${A}?pageSize=50` },
  { area: 'list', name: 'page 200', path: `${A}?pageSize=50&page=200` },
  { area: 'list', name: 'one person (actor = a person)', path: `${A}?pageSize=50&actor=${person}` },
  { area: 'group', name: 'first page', path: `${A}?pageSize=50&group=request` },
  { area: 'group', name: 'page 200', path: `${A}?pageSize=50&page=200&group=request` },
  { area: 'group', name: 'via = mcp', path: `${A}?pageSize=50&group=request&via=mcp` },
  { area: 'group', name: 'one person (actor = a person)', path: `${A}?pageSize=50&group=request&actor=${person}` },
  { area: 'group', name: 'last 30 days', path: `${A}?pageSize=50&group=request&range=30d` },
]

interface Result { area: string; name: string; value: number; unit: string }
const rounds = Math.max(1, Number(values.rounds))
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const results: Result[] = []
const before: Result[] | null = values.compare ? JSON.parse(readFileSync(values.compare, 'utf8')).results : null
const fmt = (ms: number) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2))
const report = (r: Result) => {
  results.push(r)
  const was = before?.find((b) => b.area === r.area && b.name === r.name)
  console.log(`${r.area.padEnd(7)} ${r.name.padEnd(52)} ${fmt(r.value).padStart(8)} ${r.unit}${was ? `   (before ${fmt(was.value)} ${was.unit})` : ''}`)
}

console.log(`${postgres ? 'Postgres' : 'SQLite'}: ${events} activity events, project ${pid}\n`)
for (const s of scenarios.filter((x) => !values.only || x.area === values.only)) {
  await get(s.path) // warm-up: the process caches a running server has
  const times: number[] = []
  for (let i = 0; i < rounds; i++) { const t0 = performance.now(); await get(s.path); times.push(performance.now() - t0) }
  report({ area: s.area, name: s.name, value: median(times), unit: 'ms' })
}

// ---------------------------------------------------------------- write cost
const WRITES = Math.max(1, Number(values.writes))
const store = app.activity.store
const ACTIONS: [string, string, string][] = [['document.edited', 'content', 'document'], ['document.published', 'content', 'document'], ['asset.uploaded', 'media', 'asset'], ['mcp.tool', 'agents', 'tool'], ['auth.login', 'security', 'user']]
const VIAS = ['studio', 'api', 'mcp', 'system']
const runId = `aud_bench_${process.pid}_`
const write = (n: number, offset: number) => {
  const t0 = performance.now()
  for (let i = 0; i < n; i++) {
    const k = offset + i, [action, category, targetType] = ACTIONS[k % ACTIONS.length], via = VIAS[k % VIAS.length], doc = targetType === 'document'
    store.insert({ id: `${runId}${k}`, ts: new Date().toISOString(), firstTs: null, count: 1, projectId: pid, organizationId: org, dataset: doc ? 'production' : null, category: category as never, action, outcome: 'success',
      via: via as never, client: via === 'mcp' ? 'claude-code/2.1' : null, requestId: `req-bench-${k}`, actor: { kind: via === 'mcp' ? 'agent' : 'user', id: `usr_bench${k % 50}`, label: `bench-${k % 50}@example.com` },
      target: { type: targetType, id: doc ? `bulk-${k % 5000}` : `${targetType}_${k % 100}`, label: doc ? `Document ${k}` : null }, docType: doc ? 'post' : null, revision: doc ? `rbench${k}` : null,
      summary: `${action} bench ${k}`, changes: action === 'document.edited' ? ['title'] : null, ip: `10.1.${k % 250}.${k % 199}`, userAgent: 'Mozilla/5.0 (bench)', details: null })
  }
  db.flush?.()
  return performance.now() - t0
}
if (!values.only || values.only === 'write') {
  write(200, 0) // warm-up: statement caches, the first pages of each index
  const per: number[] = []
  const chunk = Math.max(1, Math.floor(WRITES / rounds))
  for (let r = 0; r < rounds; r++) per.push((write(chunk, 200 + r * chunk) / chunk) * 1000)
  db.prepare(`DELETE FROM audit_log WHERE id LIKE '${runId}%'`).run()
  db.flush?.()
  report({ area: 'write', name: 'one event (batches in a row, median)', value: median(per), unit: 'µs' })
}

if (values.json) writeFileSync(values.json, JSON.stringify({ engine: postgres ? 'postgres' : 'sqlite', events, results }, null, 1))
db.close()
process.exit(0)
