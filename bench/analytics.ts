#!/usr/bin/env node
// TES-508: analytics (analytics.db, always SQLite) at scale, in process: the rollups the collector writes and the
// reports per period. A temp data directory with `--projects` projects, each with the demo traffic history
// (src/analytics/demo.ts: a website, the Studio, agents, scripts and bots) over `--days` detailed days and
// `--history` older days per hour.
//
//   node --disable-warning=ExperimentalWarning bench/analytics.ts [--projects 10] [--days 30] [--history 335] [--requests 20000] [--rounds 5] [--json out.json]
//
// What it measures:
//   fill      the history written into the rollups (how large analytics.db gets, and the time); TES-508: rolling that
//             history up into the day and month rows, as an older file is on its first start (steps of two days)
//   rollup    the collector's flush after `--requests` real requests through the in-process app (aggregating them into
//             every rollup and writing one batch), per 1,000 requests; the retention job (compact, with the roll-up of
//             the hours that ended and the rebuild of the day and month at the retention cut) on the full file; the
//             roll-up of one hour
//   reports   overview, timeseries (in UTC and in a zone east of UTC), routes, queries and a filtered breakdown (the
//             dimension rollups) per period (1h, 24h, 7d, 30d, 90d, 1y), for one project and for the instance; the
//             median of `--rounds`
import { parseArgs } from 'node:util'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { values } = parseArgs({ options: {
  projects: { type: 'string', default: '10' }, days: { type: 'string', default: '30' }, history: { type: 'string', default: '335' },
  requests: { type: 'string', default: '20000' }, rounds: { type: 'string', default: '5' }, json: { type: 'string' },
} })
const PROJECTS = Number(values.projects), DAYS = Number(values.days), HISTORY = Number(values.history), REQUESTS = Number(values.requests), ROUNDS = Math.max(1, Number(values.rounds))
const dir = mkdtempSync(join(tmpdir(), 'separe-bench-analytics-'))
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64')
process.env.SEPARE_DATABASE_URL = 'sqlite:' // the admin database is not what this measures
import '../test/all-modules.ts'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { analytics } = await import('../src/analytics/index.ts')
const { generateDemoHistory } = await import('../src/analytics/demo.ts')

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
const owner = app.localOwner()
const col = analytics(app)
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmt = (ms: number) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2))
const results: { area: string; name: string; value: number; unit: string }[] = []
const report = (area: string, name: string, value: number, unit = 'ms') => { results.push({ area, name, value, unit }); console.log(`${area.padEnd(8)} ${name.padEnd(46)} ${fmt(value).padStart(9)} ${unit}`) }

// ---------------------------------------------------------------- fill
const projects: string[] = []
let synthetic = 0
const t0 = performance.now()
for (let i = 0; i < PROJECTS; i++) {
  const p = app.admin.createProject({ name: `Analytics bench ${i}`, ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] })
  projects.push(p.id)
  synthetic += generateDemoHistory(col.store(), { projectId: p.id, days: DAYS, historyDays: HISTORY, tokens: {}, users: [{ id: owner.id, email: owner.email }] })
}
const fillMs = performance.now() - t0
const file = join(dir, 'analytics.db')
col.store().db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
const rows = (t: string) => Number((col.store().db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n)
console.log(`${PROJECTS} projects, ${DAYS} detailed days and ${HISTORY} older days each: ${(synthetic / 1e6).toFixed(1)} M synthetic requests, analytics.db ${(statSync(file).size / 1e6).toFixed(0)} MB`)
console.log(`  rollup_minute ${rows('rollup_minute')}, rollup_hour ${rows('rollup_hour')}, dim_minute ${rows('dim_minute')}, dim_hour ${rows('dim_hour')}, query_hour ${rows('query_hour')}, requests ${rows('requests')}\n`)
report('fill', `history of ${PROJECTS} projects`, fillMs / 1000, 's')
{
  // TES-508: the history into the day and month rows, step by step as the collector does it after its first compaction.
  let steps = 0, longest = 0
  const t = performance.now()
  for (let done = false; !done; steps++) { const s = performance.now(); done = col.store().rollUp(Date.now()); longest = Math.max(longest, performance.now() - s) }
  report('fill', `roll-up of the history (${steps} steps)`, (performance.now() - t) / 1000, 's')
  report('fill', 'roll-up: the longest step', longest)
  console.log(`  rollup_day ${rows('rollup_day')}, rollup_month ${rows('rollup_month')}, dim_day ${rows('dim_day')}, dim_month ${rows('dim_month')}, route_day ${rows('route_day')}, query_day ${rows('query_day')}, mcp_day ${rows('mcp_day')}, firewall_day ${rows('firewall_day')}\n`)
}

// ---------------------------------------------------------------- rollup: real requests, then the collector's flush
const http = createHttpApp(app)
const pid = projects[0]
const queries = ['*[_type == "post"][0...10]{_id, title}', 'count(*[_type == "page"])', '*[_id == $id][0]', '*[_type == "post" && slug.current == $slug][0]{title}']
const paths = (i: number) => {
  const p = projects[i % projects.length], k = i % 10
  if (k < 6) return `/p/${p}/v1/data/query/production?query=${encodeURIComponent(queries[i % queries.length])}&%24id=%22doc-${i % 300}%22&%24slug=%22s-${i % 50}%22`
  if (k < 8) return `/p/${p}/v1/data/doc/production/doc-${i % 500}`
  if (k < 9) return `/p/${p}/v1/routes/production/resolve?path=%2Fblog%2F${i % 200}`
  return `/p/${p}/v1/nothing/${i}`
}
const flushes: number[] = []
const chunk = Math.max(1, Math.floor(REQUESTS / ROUNDS))
const counted = () => Number((col.store().db.prepare('SELECT coalesce(SUM(n), 0) AS n FROM rollup_hour').get() as { n: number }).n)
const before = counted()
for (let r = 0; r < ROUNDS + 1; r++) {
  for (let i = 0; i < chunk; i++) await http.request(`http://bench.test${paths(r * chunk + i)}`, { headers: { 'user-agent': i % 3 ? 'Mozilla/5.0 (bench)' : 'separe-js/1.0', origin: i % 4 ? 'http://localhost:3000' : 'https://example.com' } })
  const t = performance.now()
  col.flush()
  if (r) flushes.push(((performance.now() - t) / chunk) * 1000) // the first round warms the statement caches
}
const recorded = counted() - before
if (recorded < chunk * (ROUNDS + 1)) throw new Error(`the rollups counted ${recorded} of ${chunk * (ROUNDS + 1)} requests: is the analytics module on?`)
report('rollup', `flush, per 1,000 requests (${chunk} per flush)`, median(flushes))
{
  const t = performance.now()
  col.compact()
  report('rollup', 'retention job (compact) on the full file', performance.now() - t)
}

// ---------------------------------------------------------------- reports per period
// Signed in as the local owner (an instance admin), with a Studio session.
const auth = { cookie: `separe_session=${app.admin.createSession(owner.id).cookie}` }
const get = async (path: string, headers: Record<string, string>) => {
  const res = await http.request(`http://bench.test${path}`, { headers })
  const body = await res.text()
  if (res.status >= 400) throw new Error(`GET ${path}: ${res.status} ${body.slice(0, 200)}`)
  return body
}
const P = `/v1/projects/${pid}/analytics`, I = '/v1/instance/analytics'
const views: [string, string][] = [
  ['overview', '/overview'], ['timeseries', '/timeseries'], ['timeseries in a zone', '/timeseries?tz=Europe/Bratislava'], ['routes', '/routes'], ['queries', '/queries'],
  ['filtered breakdown', '/explore?groupBy=origin&source=website'],
]
for (const range of ['1h', '24h', '7d', '30d', '90d', '1y']) {
  for (const [level, base] of [['project', P], ['instance', I]] as const) {
    for (const [name, path] of views) {
      const url = `${base}${path}${path.includes('?') ? '&' : '?'}range=${range}`
      await get(url, auth)
      const times: number[] = []
      for (let i = 0; i < ROUNDS; i++) { const t = performance.now(); await get(url, auth); times.push(performance.now() - t) }
      report('report', `${range.padEnd(4)} ${level.padEnd(9)} ${name}`, median(times))
    }
  }
}

{
  // TES-508: the roll-up of one hour (the current one, written by the flushes above), as the retention job runs it once an hour.
  const t = performance.now()
  col.store().rollUp(Date.now() + 3600_000)
  report('rollup', 'roll-up of one hour (retention job)', performance.now() - t)
}

if (values.json) writeFileSync(values.json, JSON.stringify({ projects: PROJECTS, days: DAYS, history: HISTORY, synthetic, bytes: statSync(file).size, results }, null, 1))
col.close()
rmSync(dir, { recursive: true, force: true })
process.exit(0)
