#!/usr/bin/env node
// TES-508: analytics at scale on SQLite or Postgres (TES-995), in process: the rollups the collector writes and the
// reports per period. A temp data directory with `--projects` projects, each with the demo traffic history
// (src/analytics/demo.ts: a website, the Studio, agents, scripts and bots) over `--days` detailed days and
// `--history` older days per hour.
//
//   SEPARE_ANALYTICS_DATABASE_URL=postgres://… for Postgres (a schema of its own, dropped at the end); without it, analytics.db
//   node --disable-warning=ExperimentalWarning bench/analytics.ts [--projects 10] [--days 30] [--history 335] [--requests 20000] [--log-rows 200000] [--rounds 5] [--data <folder>] [--json out.json]
//
// `--data` compares two versions of the code on the same data: the first run fills the folder and stops, a later one
// measures what is there. Copy the folder for each run (a run deletes the old request log rows).
//
// What it measures:
//   fill      the history written into the rollups (how large the database gets, and the time); TES-508: the first run of the
//             retention job, which rolls that history up into the day and month rows
//   rollup    the collector's flush after `--requests` real requests through the in-process app (aggregating them into
//             every rollup and writing one batch), per 1,000 requests; the retention job (compact, with the roll-up of
//             the hours that ended and the rebuild of the day and month at the retention cut) on the full file
//   log       `--log-rows` rows in the request log, half of them older than the retention: the retention job on them, then the
//             size limit at half of what is left, and an erase of the first project (it has half of the log)
//   reports   overview, timeseries (in UTC and in a zone east of UTC), routes, queries and a filtered breakdown (the
//             dimension rollups) per period (1h, 24h, 7d, 30d, 90d, 1y), for one project and for the instance; the
//             median of `--rounds`
// `wait` next to a time is the longest wait of the event loop meanwhile: how long another request would have stood still.
import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const { values } = parseArgs({ options: {
  projects: { type: 'string', default: '10' }, days: { type: 'string', default: '30' }, history: { type: 'string', default: '335' },
  requests: { type: 'string', default: '20000' }, rounds: { type: 'string', default: '5' }, 'log-rows': { type: 'string', default: '200000' }, data: { type: 'string' }, json: { type: 'string' },
} })
const PROJECTS = Number(values.projects), DAYS = Number(values.days), HISTORY = Number(values.history), REQUESTS = Number(values.requests), ROUNDS = Math.max(1, Number(values.rounds))
const LOG_ROWS = Number(values['log-rows'])
if (values.data) mkdirSync(values.data, { recursive: true })
const dir = values.data ?? mkdtempSync(join(tmpdir(), 'separe-bench-analytics-'))
const reused = existsSync(join(dir, 'separe.db'))
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64')
process.env.SEPARE_DATABASE_URL = 'sqlite:' // the admin database is not what this measures
const URL_PG = process.env.SEPARE_ANALYTICS_DATABASE_URL || undefined, SCHEMA = process.env.SEPARE_ANALYTICS_DATABASE_SCHEMA || 'separe_analytics_bench'
import '../test/all-modules.ts'

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const { analytics } = await import('../src/analytics/index.ts')
const { generateDemoHistory } = await import('../src/analytics/demo.ts')
const { newBatch } = await import('../src/analytics/batch.ts')
const { TABLES } = await import('../src/analytics/tables.ts')
const { AnalyticsDb } = await import('../src/analytics/postgres/db.ts')

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test', analyticsDatabaseUrl: URL_PG, analyticsDatabaseSchema: URL_PG ? SCHEMA : undefined }))
const owner = app.localOwner()
const col = analytics(app)
/** The facts of the database that no report has: rows of a table and the size. */
const facts = (() => {
  const file = join(dir, 'analytics.db')
  if (!URL_PG) {
    const open = <T>(f: (db: DatabaseSync) => T): T => { const db = new DatabaseSync(file); try { return f(db) } finally { db.close() } }
    const one = async (sql: string) => open((db) => Number(Object.values(db.prepare(sql).get()!)[0]))
    return { one, bytes: async () => { open((db) => db.exec('PRAGMA wal_checkpoint(TRUNCATE)')); return statSync(file).size }, close: async () => {}, drop: async () => {} }
  }
  const db = new AnalyticsDb({ url: URL_PG, schema: SCHEMA })
  const one = async (sql: string) => Number(Object.values((await db.query(sql)).rows[0])[0])
  return { one, bytes: () => one(`SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${SCHEMA}' AND c.relkind = 'r'`),
    close: () => db.close(), drop: async () => { await db.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`) } }
})()
const rows = (t: string) => facts.one(`SELECT COUNT(*) FROM ${t}`)
console.log(`Analytics on ${URL_PG ? 'Postgres' : 'SQLite'}\n`)
const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmt = (ms: number) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2))
const results: { area: string; name: string; value: number; unit: string; wait?: number }[] = []
const report = (area: string, name: string, value: number, unit = 'ms', wait?: number) => {
  results.push({ area, name, value, unit, ...(wait === undefined ? {} : { wait }) })
  console.log(`${area.padEnd(8)} ${name.padEnd(46)} ${fmt(value).padStart(9)} ${unit}${wait === undefined ? '' : `   wait ${fmt(wait).padStart(7)} ms`}`)
}
/** Run `f` while a timer fires every millisecond: its time, and the longest the timer (and so any request) had to wait. */
const watched = async (f: () => unknown): Promise<{ ms: number; wait: number }> => {
  let last = performance.now(), wait = 0
  const tick = () => { const n = performance.now(); wait = Math.max(wait, n - last); last = n }
  const timer = setInterval(tick, 1)
  await new Promise((r) => setTimeout(r, 5))
  wait = 0; last = performance.now()
  const t = last
  await f()
  const ms = performance.now() - t
  await new Promise((r) => setTimeout(r, 2))
  tick()
  clearInterval(timer)
  return { ms, wait }
}

// ---------------------------------------------------------------- fill
const projects: string[] = []
let synthetic = 0
const t0 = performance.now()
if (reused) for (const p of app.admin.listProjects().filter((x) => x.name.startsWith('Analytics bench ')).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) projects.push(p.id)
else for (let i = 0; i < PROJECTS; i++) {
  const p = app.admin.createProject({ name: `Analytics bench ${i}`, ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] })
  projects.push(p.id)
  synthetic += await generateDemoHistory(col.engine, { projectId: p.id, days: DAYS, historyDays: HISTORY, tokens: {}, users: [{ id: owner.id, email: owner.email }] })
}
const fillMs = performance.now() - t0
/** The request log at a chosen size: rows as the collector stores them (about 1 kB each with the indexes), half of them past the 7 days the log is kept. */
async function fillLog() {
  const now = Date.now(), kept = 7 * 86400_000
  const hex = (n: number, i: number) => ((i * 2654435761) >>> 0).toString(16).padStart(8, '0').repeat(Math.ceil(n / 8)).slice(0, n)
  for (let at = 0; at < LOG_ROWS; at += 5000) {
    const b = newBatch()
    for (let i = at; i < Math.min(LOG_ROWS, at + 5000); i++) {
      // Oldest first, as they arrive; every second row belongs to the first project (a loud one next to quiet ones).
      const ts = Math.round(now - 2 * kept + (i / LOG_ROWS) * 2 * kept)
      const project = i % 2 ? projects[0] : projects[(i / 2) % projects.length]
      b.raw.push({ ts, project, dataset: 'production', method: 'GET', route: '/p/:project/:version/data/query/:dataset', grp: 'query', status: i % 40 ? 200 : 404, ms: 1 + (i % 97) / 3, bytes: 900 + (i % 4000), cache: i % 3 ? 'hit' : 'miss',
        principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: `203.0.${i % 200}.0`, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
        fp: hex(12, i % 300), params: null, error: i % 40 ? null : 'not_found', rid: hex(26, i), path: `/p/${project}/v1/data/query/production`,
        qs: `query=*%5B_type%20%3D%3D%20%22post%22%20%26%26%20slug.current%20%3D%3D%20%24slug%5D%5B0%5D&%24slug=%22a-story-about-${i % 5000}%22`, referer: 'https://www.example.com', reqBytes: null,
        timing: JSON.stringify([{ name: 'auth', start: 0.1, ms: 0.2 }, { name: 'query.parse', start: 0.4, ms: 0.1 }, { name: 'query.evaluate', start: 0.5, ms: 1.2 }]), tag: 'website.page', client: 'next/16', origin: 'https://www.example.com', source: 'website', types: 'post' })
    }
    await col.engine.write(b)
  }
}
if (!reused && LOG_ROWS) {
  const before = await facts.bytes(), t = performance.now()
  await fillLog()
  const ms = performance.now() - t
  report('fill', `request log, ${LOG_ROWS} rows (${Math.round((await facts.bytes() - before) / LOG_ROWS)} bytes each)`, ms / 1000, 's')
}
const list = async (tables: string[]) => (await Promise.all(tables.map(async (t) => `${t} ${await rows(t)}`))).join(', ')
if (!reused) {
  report('fill', `history of ${PROJECTS} projects`, fillMs / 1000, 's')
  // The first run of the retention job on a history without day and month rows. The log keeps everything here.
  const { ms, wait } = await watched(() => col.engine.retain({ now: Date.now(), requestDays: () => 90, minuteDays: col.opts.minuteDays, minuteStatsHours: col.opts.minuteStatsHours, hourDays: col.opts.hourDays, log: { maxBytes: Number.MAX_SAFE_INTEGER, chosen: true } }))
  report('fill', 'first retention job: rolls the history up', ms / 1000, 's', wait)
}
const total = await facts.bytes()
console.log(`\n${PROJECTS} projects, ${DAYS} detailed days and ${HISTORY} older days each: ${(synthetic / 1e6).toFixed(1)} M synthetic requests, ${(total / 1e6).toFixed(0)} MB`)
console.log(`  ${await list(['requests', ...Object.keys(TABLES).filter((t) => /_(minute|hour|day|month)$/.test(t))])}\n`)
if (values.data && !reused) { console.log(`The data is in ${dir}. Run the same command again to measure it.`); await col.close(); process.exit(0) }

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
const counted = () => facts.one('SELECT coalesce(SUM(n), 0) FROM rollup_hour')
const before = await counted()
let flushWait = 0
for (let r = 0; r < ROUNDS + 1; r++) {
  for (let i = 0; i < chunk; i++) await http.request(`http://bench.test${paths(r * chunk + i)}`, { headers: { 'user-agent': i % 3 ? 'Mozilla/5.0 (bench)' : 'separe-js/1.0', origin: i % 4 ? 'http://localhost:3000' : 'https://example.com' } })
  const x = await watched(() => col.flush())
  if (r) { flushes.push((x.ms / chunk) * 1000); flushWait = Math.max(flushWait, x.wait) } // the first round warms the statement caches
}
const recorded = (await counted()) - before
if (recorded < chunk * (ROUNDS + 1)) throw new Error(`the rollups counted ${recorded} of ${chunk * (ROUNDS + 1)} requests: is the analytics module on?`)
report('rollup', `flush, per 1,000 requests (${chunk} per flush)`, median(flushes), 'ms', flushWait)
{
  const before = await rows('requests')
  const { ms, wait } = await watched(() => col.compact())
  report('rollup', `retention job, ${before - await rows('requests')} log rows deleted`, ms, 'ms', wait)
  const again = await watched(() => col.compact())
  report('rollup', 'retention job, nothing to delete', again.ms, 'ms', again.wait)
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
  ['filtered breakdown', '/explore?groupBy=origin&source=website'], ['request log', '/requests?status=404'],
]
for (const range of ['1h', '24h', '7d', '30d', '90d', '1y']) {
  for (const [level, base] of [['project', P], ['instance', I]] as const) {
    for (const [name, path] of views) {
      const url = `${base}${path}${path.includes('?') ? '&' : '?'}range=${range}`
      await get(url, auth)
      const times: number[] = []
      let wait = 0
      for (let i = 0; i < ROUNDS; i++) { const x = await watched(() => get(url, auth)); times.push(x.ms); wait = Math.max(wait, x.wait) }
      report('report', `${range.padEnd(4)} ${level.padEnd(9)} ${name}`, median(times), 'ms', wait)
    }
  }
}

if (LOG_ROWS) {
  // TES-994: the log over its size limit (half of what it takes), then an erase of the project with the largest log.
  const before = await rows('requests'), { bytes } = await col.logReach(null, null)
  const keep = { now: Date.now(), requestDays: () => 7, minuteDays: col.opts.minuteDays, minuteStatsHours: col.opts.minuteStatsHours, hourDays: col.opts.hourDays, log: { maxBytes: bytes / 2, chosen: true } }
  const limit = await watched(() => col.engine.retain(keep))
  report('rollup', `size limit, ${before - await rows('requests')} log rows deleted`, limit.ms, 'ms', limit.wait)
  const erase = await watched(() => col.erase(pid))
  report('rollup', 'erase of one project', erase.ms, 'ms', erase.wait)
}

if (values.json) writeFileSync(values.json, JSON.stringify({ engine: col.engine.name, projects: PROJECTS, logRows: LOG_ROWS, days: DAYS, history: HISTORY, synthetic, bytes: total, results }, null, 1))
await col.close()
if (!values.data) { await facts.drop(); rmSync(dir, { recursive: true, force: true }) }
await facts.close()
process.exit(0)
