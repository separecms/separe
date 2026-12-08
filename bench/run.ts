#!/usr/bin/env node
// Separe load tests. Generates (or reuses) datasets, starts a server per size as a child process, runs the
// scenarios in bench/scenarios.ts and prints a Markdown table; raw results go to .bench/results/*.json.
//
//   npm run bench                                   # 1k / 10k / 50k, every scenario, 5 s each
//   npm run bench -- --sizes 10000 --only q.,doc.   # name prefixes
//   npm run bench -- --repeat 3                     # medians of 3 runs per scenario
//   npm run bench -- --env SEPARE_QUERY_CACHE_MAX_MB=0   # extra server env (e.g. the query cache off)
//   npm run bench -- --firewall '{"mode":"enforce","rules":[…]}'   # instance firewall settings applied after start
//   npm run bench -- --server-root ../other-checkout --label baseline
//   npm run bench:smoke                             # CI: 300 docs, smoke scenarios, 1 s each; fails on errors
//   npm run bench -- --pg postgres://u:p@127.0.0.1:5471/postgres   # WS-X: hosted runs on Postgres (or SEPARE_BENCH_PG)
//
// Ports 4430-4439 by default (--port). Never point it at a server you care about: write scenarios change data
// (on a copy of the generated dir).
import { parseArgs } from 'node:util'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, totalmem, platform, release } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { ensureGenerated, generate, type BenchInfo } from './generate.ts'
import { SCENARIOS, type Scenario } from './scenarios.ts'
import { runLoad, send } from './lib/load.ts'
import { startServer, sample, type ServerHandle } from './lib/server.ts'
import http from 'node:http'
import { pgTemplate, pgRunDb, dropDb } from './lib/pg.ts'

const { values } = parseArgs({
  options: {
    sizes: { type: 'string', default: '1000,10000,50000' },
    only: { type: 'string' },
    skip: { type: 'string' },
    duration: { type: 'string', default: '5' },
    warmup: { type: 'string', default: '1' },
    concurrency: { type: 'string' },
    repeat: { type: 'string', default: '1' },
    port: { type: 'string', default: '4430' },
    'server-root': { type: 'string' },
    env: { type: 'string', multiple: true, default: [] },
    firewall: { type: 'string' },
    label: { type: 'string', default: 'current' },
    smoke: { type: 'boolean', default: false },
    'data-root': { type: 'string', default: '.bench/data' },
    out: { type: 'string', default: '.bench/results' },
    pg: { type: 'string', default: process.env.SEPARE_BENCH_PG || undefined },
  },
})

const ROOT = resolve(import.meta.dirname, '..')
const smoke = values.smoke
const sizes = smoke ? [300] : values.sizes!.split(',').filter(Boolean).map(Number)
const durationMs = (smoke ? 1 : Number(values.duration)) * 1000
const warmupMs = (smoke ? 0.3 : Number(values.warmup)) * 1000
const repeat = smoke ? 1 : Math.max(1, Number(values.repeat))
const serverRoot = resolve(values['server-root'] ?? ROOT)
const env = Object.fromEntries(values.env!.map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)] }))
const prefixes = (s?: string) => (s ? s.split(',').filter(Boolean) : null)
const only = prefixes(values.only), skip = prefixes(values.skip)
const selected = (s: Scenario) => (smoke ? !!s.smoke : true) && (!only || only.some((p) => s.name.startsWith(p))) && !(skip && skip.some((p) => s.name.startsWith(p)))
const workDir = resolve(ROOT, '.bench/work')
let port = Number(values.port)

/** The first port from `start` that is free on 127.0.0.1. */
async function freePort(start: number): Promise<number> {
  for (let p = start; p < start + 200; p++) {
    const free = await new Promise<boolean>((done) => { const s = createServer().once('error', () => done(false)).listen(p, '127.0.0.1', () => s.close(() => done(true))) })
    if (free) return p
  }
  throw new Error(`no free port in ${start}..${start + 199}`)
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0 }

interface Row { size: number; mode: string; scenario: string; title: string; concurrency: number; rps: number; p50: number; p95: number; p99: number; errors: number; requests: number; cpuPct: number; rssMb: number; heapMb?: number; cacheHitPct?: number; statuses: Record<string, number>; errorSamples: string[] }
interface ServerRow { size: number; mode: string; startupMs: number; firstQueryMs: number; rssIdleMb: number; rssWarmMb: number; rssEndMb: number; heapEndMb?: number; searchBuildMs?: number }

async function metrics(url: string): Promise<any | null> {
  try { const r = await fetch(`${url}/v1/instance/metrics`, { headers: { authorization: 'Bearer bench-metrics' } }); return r.ok ? await r.json() : null } catch { return null }
}

type Mode = 'sqlite' | 'postgres'
async function runSize(info: BenchInfo, mode: Mode): Promise<{ rows: Row[]; server: ServerRow }> {
  port = await freePort(port) // another checkout's server may hold the default port; never measure someone else's
  // WS-X: Postgres runs get a fresh database copied from the dataset's template database.
  let runDb: string | null = null
  const runEnv = { ...env }
  if (mode === 'postgres') {
    const tpl = await pgTemplate(values.pg!, info, serverRoot)
    runDb = `separe_bench_run_${port}`
    runEnv.SEPARE_DATABASE_URL = await pgRunDb(values.pg!, tpl, runDb)
  }
  let srv: ServerHandle
  try { srv = await startServer({ root: serverRoot, dataDir: info.dir, port: port++, env: runEnv, workDir }) } catch (e) {
    if (runDb) await dropDb(values.pg!, runDb)
    throw e
  }
  const rows: Row[] = []
  try {
    if (values.firewall) await applyFirewall(srv.url, info, JSON.parse(values.firewall))
    info.session = await signIn(srv.url, info) // WS-X: studio.page uses a session cookie, as the Studio does
    const rssIdle = sample(srv.pid).rssMb
    // First query builds the in-memory mirror of the dataset (cold start cost).
    const agent = new http.Agent({ keepAlive: false })
    const t0 = performance.now()
    const first = await send(agent, new URL(srv.url), { path: `/p/${info.projectId}/v1/data/query/${info.dataset}?query=${encodeURIComponent('count(*)')}` })
    const firstQueryMs = Math.round(performance.now() - t0)
    if (first.status !== 200) throw new Error(`first query failed: ${first.status} ${first.body}`)
    const rssWarm = sample(srv.pid).rssMb
    // The search index of a fresh dataset is built by the first search, in the background, and takes most of the event
    // loop while it runs: build it before measuring, or `search` and the scenarios after it measure the build.
    let searchBuildMs: number | undefined
    if (SCENARIOS.filter(selected).some((sc) => sc.name === 'search')) {
      const auth = { authorization: `Bearer ${info.tokens.admin}` }
      const b0 = performance.now()
      await send(agent, new URL(srv.url), { path: `/p/${info.projectId}/v1/search/${info.dataset}?q=a&pageSize=1`, headers: auth })
      for (;;) {
        const st = await send(agent, new URL(srv.url), { path: `/v1/projects/${info.projectId}/search/status`, headers: auth })
        const states = st.status === 200 ? (JSON.parse(st.body).datasets as { dataset: string; state: string }[]).filter((d) => d.dataset === info.dataset).map((d) => d.state) : ['failed']
        if (states.every((x) => x === 'ready')) break
        if (states.includes('failed') || performance.now() - b0 > 30 * 60_000) throw new Error(`the search index was not built: ${st.status} ${st.body.slice(0, 300)}`)
        await new Promise((r) => setTimeout(r, 250))
      }
      searchBuildMs = Math.round(performance.now() - b0)
    }
    for (const sc of SCENARIOS.filter(selected)) {
      const conc = sc.concurrency ?? (values.concurrency ? Number(values.concurrency) : 16)
      const runs: Row[] = []
      for (let k = 0; k < repeat; k++) {
        const m0 = await metrics(srv.url)
        const s0 = sample(srv.pid)
        const w0 = performance.now()
        const r = await runLoad({ url: srv.url, concurrency: conc, durationMs, warmupMs, next: (i, w) => sc.next(info, i + k * 1_000_003, w) })
        const wall = (performance.now() - w0) / 1000
        const s1 = sample(srv.pid)
        const m1 = await metrics(srv.url)
        const q0 = m0?.queryCache, q1 = m1?.queryCache
        const lookups = q1 && q0 ? (q1.hits - q0.hits) + (q1.misses - q0.misses) : 0
        runs.push({
          size: info.size, mode, scenario: sc.name, title: sc.title, concurrency: conc, rps: r.rps, p50: r.p50, p95: r.p95, p99: r.p99, errors: r.errors, requests: r.requests,
          cpuPct: Math.round(((s1.cpuSec - s0.cpuSec) / wall) * 100), rssMb: s1.rssMb, heapMb: m1 ? Math.round(m1.process.heapUsed / 1048576) : undefined,
          cacheHitPct: lookups ? Math.round(((q1.hits - q0.hits) / lookups) * 100) : undefined, statuses: r.statuses, errorSamples: r.errorSamples,
        })
      }
      // Median by throughput; latencies from the same run keep the row self-consistent.
      const med = [...runs].sort((a, b) => a.rps - b.rps)[Math.floor((runs.length - 1) / 2)]
      const row = { ...med, errors: runs.reduce((a, r) => a + r.errors, 0) }
      rows.push(row)
      const hit = row.cacheHitPct !== undefined ? ` hit ${row.cacheHitPct}%` : ''
      console.log(`  ${mode}-${info.size} ${sc.name.padEnd(17)} c=${String(conc).padEnd(3)} ${String(row.rps).padStart(9)} rps  p50 ${row.p50} ms  p95 ${row.p95} ms  p99 ${row.p99} ms  err ${row.errors}  cpu ${row.cpuPct}%  rss ${row.rssMb} MB${hit}${row.errors ? `\n      ${row.errorSamples.join('\n      ')}` : ''}`)
    }
    const end = sample(srv.pid)
    const m = await metrics(srv.url)
    return { rows, server: { size: info.size, mode, startupMs: srv.startupMs, firstQueryMs, searchBuildMs, rssIdleMb: rssIdle, rssWarmMb: rssWarm, rssEndMb: end.rssMb, heapEndMb: m ? Math.round(m.process.heapUsed / 1048576) : undefined } }
  } finally {
    await srv.stop()
    if (runDb) await dropDb(values.pg!, runDb)
  }
}

/** WS-X: a Studio session (cookie + CSRF token) for the session-authenticated scenarios. */
async function signIn(url: string, info: BenchInfo) {
  const login = await fetch(`${url}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(info.user) })
  if (!login.ok) throw new Error(`sign-in failed ${login.status} ${await login.text()}`)
  const { csrfToken } = await login.json() as { csrfToken: string }
  return { cookie: login.headers.get('set-cookie')!.split(';')[0], csrf: csrfToken }
}

/** WS-F: instance firewall settings for the run (signs in as the bench instance admin, PATCH /v1/instance/firewall). */
async function applyFirewall(url: string, info: BenchInfo, settings: unknown) {
  const login = await fetch(`${url}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(info.user) })
  if (!login.ok) throw new Error(`firewall: sign-in failed ${login.status} ${await login.text()}`)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const { csrfToken } = await login.json() as { csrfToken: string }
  const r = await fetch(`${url}/v1/instance/firewall`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrfToken }, body: JSON.stringify(settings) })
  if (!r.ok) throw new Error(`firewall: ${r.status} ${await r.text()}`)
}

function machine() {
  let cpu = cpus()[0]?.model ?? 'unknown'
  try { if (platform() === 'darwin') cpu = execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim() } catch { /* keep */ }
  let load = ''
  try { load = execFileSync('uptime', { encoding: 'utf8' }).trim().replace(/^.*load averages?:\s*/, '') } catch { /* optional */ }
  return { cpu, cores: cpus().length, memGb: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version, loadAvg: load }
}

function table(rows: Row[], servers: ServerRow[]): string {
  const out: string[] = []
  out.push('| Size | Scenario | c | RPS | p50 ms | p95 ms | p99 ms | Errors | CPU % | RSS MB | Cache hit |', '|---|---|---|---|---|---|---|---|---|---|---|')
  const pre = (mode: string) => (mode === 'postgres' ? 'pg ' : '')
  for (const r of rows) out.push(`| ${pre(r.mode)}${r.size} | ${r.scenario} | ${r.concurrency} | ${r.rps} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.errors} | ${r.cpuPct} | ${r.rssMb} | ${r.cacheHitPct ?? '–'} |`)
  out.push('', '| Size | Startup ms | First query ms (mirror build) | RSS idle MB | RSS after first query MB | RSS end MB |', '|---|---|---|---|---|---|')
  for (const s of servers) out.push(`| ${pre(s.mode)}${s.size} | ${s.startupMs} | ${s.firstQueryMs} | ${s.rssIdleMb} | ${s.rssWarmMb} | ${s.rssEndMb} |`)
  return out.join('\n')
}

const m = machine()
console.log(`Separe bench (${values.label}) · ${m.cpu}, ${m.cores} cores, ${m.memGb} GB · ${m.node} · load ${m.loadAvg}`)
console.log(`  server ${serverRoot}${values.pg ? ' · postgres' : ''} · sizes ${sizes.join(', ')} · ${durationMs / 1000}s × ${repeat}${Object.keys(env).length ? ` · env ${JSON.stringify(env)}` : ''}${values.firewall ? ` · firewall ${values.firewall}` : ''}`)
const rows: Row[] = []
const servers: ServerRow[] = []
const dataRoot = resolve(ROOT, values['data-root']!)
mkdirSync(resolve(ROOT, values.out!), { recursive: true })
const file = resolve(ROOT, values.out!, `${values.label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
// Results are written after every size, so a failure later keeps what was measured.
const save = () => writeFileSync(file, JSON.stringify({ label: values.label, machine: m, serverRoot, env, durationMs, repeat, rows, servers, markdown: table(rows, servers) }, null, 2))
const hosted: Mode = values.pg ? 'postgres' : 'sqlite'
const runs: [number, Mode][] = sizes.map((s) => [s, hosted])
for (const [size, mode] of runs) {
  const info = smoke ? await generate({ size, out: join(workDir, 'smoke-data'), quiet: true }) : await ensureGenerated(size, dataRoot)
  try {
    const r = await runSize(info, mode)
    rows.push(...r.rows); servers.push(r.server)
  } catch (e) {
    console.error(`  ${mode}-${size} failed: ${(e as Error).message}`)
    if (smoke) process.exit(1)
  }
  save()
}
const md = table(rows, servers)
console.log('\n' + md)
console.log(`\nresults: ${file}`)
const errors = rows.reduce((a, r) => a + r.errors, 0)
if (smoke && errors) { console.error(`bench:smoke: ${errors} failed requests`); process.exit(1) }
process.exit(0)
