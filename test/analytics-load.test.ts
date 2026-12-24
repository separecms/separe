// TES-994: analytics under load. Reports run in a worker thread and give what the same read gives in process; retention,
// the size limit and erases run in short steps with a turn of the event loop in between; and the collector works the same
// on an engine that answers later (src/analytics/engine.ts is the contract a second database implements).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANALYTICS_TUNING } from '../src/analytics/settings.ts'
ANALYTICS_TUNING.alertMs = 3_600_000 // alerts are evaluated by the tests
import './all-modules.ts'
import { securityHarness, type Res } from './security-helpers.ts'
import { analytics } from '../src/analytics/index.ts'
import { Collector } from '../src/analytics/collector.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { Approx, parseDims, parseRange, type Dims } from '../src/analytics/filters.ts'
import { SqliteEngine } from '../src/analytics/sqlite/engine.ts'
import { Reader } from '../src/analytics/sqlite/reader.ts'
import { runRead } from '../src/analytics/run-read.ts'
import { SEP, addTo, emptyRollup, newBatch, type RawRow } from '../src/analytics/batch.ts'
import type { AnalyticsEngine, EngineOptions, RetentionPolicy } from '../src/analytics/engine.ts'
import type { ReadInput, ReadName } from '../src/analytics/reads.ts'

const h = await securityHarness()
const c = analytics(h.app)
after(async () => { await c.close(); h.cleanup() })
const DAY = 86400_000
const ok = (r: Res) => { assert.ok(r.status < 300, r.text); return r.json }
const folder = () => { const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-load-')); after(() => rmSync(dir, { recursive: true, force: true })); return dir }
const options = (dataDir: string, o: Partial<EngineOptions> = {}): EngineOptions => ({ dataDir, minuteDays: 30, minuteStatsHours: 48, paused: () => false, ...o })
const policy = (o: Partial<RetentionPolicy> = {}): RetentionPolicy => ({ now: Date.now(), requestDays: () => 7, minuteDays: 30, minuteStatsHours: 48, hourDays: 400, log: { maxBytes: 5e9, chosen: false }, ...o })
const raw = (project: string, ts: number, o: Partial<RawRow> = {}): RawRow => ({ ts, project, dataset: 'production', method: 'GET', route: '/x', grp: 'query', status: 200, ms: 3, bytes: 10, cache: null, principal: 'anonymous',
  actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: '192.0.2.0', ua: 'ua', fp: null, params: null, error: null, rid: 'r', ...o })
/** Requests and their counters of a project, `days` old. */
function record(e: SqliteEngine, project: string, n: number, days = 0) {
  const b = newBatch(), ts = Date.now() - days * DAY
  for (let i = 0; i < n; i++) b.raw.push(raw(project, ts - i))
  const x = emptyRollup()
  addTo(x, 200, 3, 10, null, null, n)
  b.minute.set([project, Math.floor(ts / 60_000) * 60, 'production', 'query', 'anonymous'].join(SEP), x)
  b.hour.set([project, Math.floor(ts / 3600_000) * 3600, 'production', 'query', 'anonymous'].join(SEP), x)
  e.write(b)
}
const requests = (e: SqliteEngine, project: string) => (e.store().db.prepare('SELECT count(*) n FROM requests WHERE project = ?').get(project) as { n: number }).n
const filter = (project: string | null, dims?: Dims, scope: string[] | null = null) => ({ project, scope, dims })

// ------------------------------------------------------------------------------------------------ the same answers
test('every read: the worker gives what the same read gives in process, with the same notes', async () => {
  const other = h.app.admin.createProject({ name: 'Other', ownerId: h.app.admin.listUsers()[0].id, datasets: [{ name: 'production', visibility: 'public' }] }).id
  const now = Date.now(), files = [0, 1, 2].map((i) => ({ assetId: String(i).repeat(40), dataset: 'production', name: `f${i}.jpg`, image: true, size: 90_000 }))
  for (const p of [h.pid, other]) generateDemoHistory(c.store(), { projectId: p, now, days: 3, historyDays: 40, tokens: { read: { id: 'tok_r', label: 'Website' } }, content: [{ dataset: 'production', documents: 9, assets: 2, assetBytes: 100 }], files: files as never })
  await c.compact()
  const store = c.store(), engine = c.engine as SqliteEngine
  store.addAlertEvent({ ts: now, project: h.pid, rule: 'r', label: 'R', metric: 'p95', kind: 'fired', value: 1, threshold: 1, window: 5, notified: null })
  store.setAlertState({ project: h.pid, rule: 'r', state: 'firing', since: now, value: 1, checked: now, notified: null })
  const dims = (q: Record<string, string>) => parseDims(q, { instance: false, scope: null })
  const ranges = ['1h', '24h', '7d', '30d'].map((range) => parseRange({ range, compare: 'previous', tz: range === '7d' ? 'Europe/Bratislava' : 'UTC' }, now))
  const filters = [filter(h.pid), filter(null), filter(h.pid, dims({ source: 'website' })), filter(h.pid, dims({ ip: '192.0.2.0/24', status: '4xx' }), ['production'])]
  const s = { enabled: true, slowQueryMs: 200 }
  const q = { since: now - DAY, until: now }, page = { offset: 0, pageSize: 20, sort: 'time', order: 'desc' as const }
  const r = { from: now - 20 * DAY, to: now }
  const some = await store.requests(filter(h.pid), { limit: 50 })
  const fp = some.find((x) => x.fingerprint)!.fingerprint!
  const all = <T,>(f: (f: (typeof filters)[number], r: (typeof ranges)[number]) => T) => filters.flatMap((x) => ranges.map((y) => f(x, y)))
  const paging = { page: 1, pageSize: 10, offset: 0, sort: 'requests', order: 'desc' as const }
  const inputs: { [K in ReadName]: ReadInput<K>[] } = {
    overview: all((f, r) => ({ f, r, s })), series: all((f, r) => ({ f, r })), totals: all((f, r) => ({ f, r })), routes: all((f, r) => ({ f, r })), agents: all((f, r) => ({ f, r })),
    queries: all((f, r) => ({ f, r, searchIn: 'text', failing: false, sort: 'count', order: 'desc', page: { offset: 0, pageSize: 5 } })),
    query: ranges.slice(1).map((r) => ({ f: filter(h.pid), r, fingerprint: fp, s })),
    facets: all((f, r) => ({ f, r, dim: 'route', limit: 10 })),
    explore: all((f, r) => ({ f, r, metrics: ['requests', 'p95', 'errorRate'], groupBy: ['origin', 'source'], paging, seriesLimit: 5 })),
    usage: [{ f: filter(h.pid), months: 3, tz: 'UTC', now }, { f: filter(null), months: 2, tz: 'Europe/Bratislava', now }],
    requests: filters.map((f) => ({ f, q, page })), requestRows: filters.map((f) => ({ f, q, before: some[10].id, limit: 30 })), request: [{ f: filter(h.pid), q, id: some[5].id }, { f: filter(other), q, id: some[5].id }],
    media: [{ f: filter(h.pid), r, before: { from: r.from - 20 * DAY, to: r.from } }], mediaFiles: [{ project: h.pid, dataset: 'production', r }], mediaFile: [{ project: h.pid, dataset: 'production', hashes: [files[0].assetId], r }],
    storage: [{ project: h.pid }], log: [{ project: h.pid }, { project: null }], hasContentDay: [{ project: h.pid, day: '2000-01-01' }],
    alertStates: [{ project: h.pid }], alertEvents: [{ project: null }], alertWindow: [{ f: filter(h.pid), r: { from: now - 300_000, to: now } }],
  }
  let compared = 0, notes = 0
  for (const name of Object.keys(inputs) as ReadName[]) for (const input of inputs[name] as ReadInput<typeof name>[]) {
    const here = new Approx(), there = new Approx()
    const expected = await runRead({ store, opts: options(''), log: store.retention.log }, here, name, input)
    const got = await engine.reader.read(name, input, there) // also the small ones, which the server reads itself
    // A row of SQLite has no prototype; a copy between threads is a plain object. As JSON they are the same.
    assert.deepEqual(got, structuredClone(expected), `${name} ${JSON.stringify(input)}`)
    assert.deepEqual(there.list, here.list, `${name}: the notes`)
    compared++; notes += here.list.length
  }
  assert.ok(compared > 120 && notes > 0, `${compared} reads, ${notes} notes`)
  const missing = await engine.read('query', { f: filter(h.pid), r: ranges[1], fingerprint: '0'.repeat(16), s }).catch((e) => e)
  assert.deepEqual([missing.status, typeof missing.code, typeof missing.hint], [404, 'string', 'string'], 'an error of a read is the same error')
})

test('a report has what was counted before it, and an erase is seen by the next one', async () => {
  const p = `/v1/projects/${h.pid}/analytics`
  const n = async () => ok(await h.call('GET', `${p}/overview?range=1h&studio=show`)).totals.requests as number
  const before = await n()
  for (let i = 0; i < 5; i++) await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=*`)
  assert.equal(await n(), before + 5)
  assert.equal(ok(await h.call('DELETE', `${p}?confirm=${h.pid}`)).erased, true)
  assert.equal(await n(), 0)
})

// ------------------------------------------------------------------------------------------------ the event loop
test('the server answers while a report runs and while the retention removes a large log', async () => {
  const e = new SqliteEngine(options(folder()))
  for (let i = 0; i < 20; i++) record(e, `p${i % 4}`, 2000, 30)
  record(e, 'p0', 100)
  const watch = async (f: () => Promise<unknown>) => {
    let last = performance.now(), wait = 0
    const t = last, timer = setInterval(() => { const n = performance.now(); wait = Math.max(wait, n - last); last = n }, 1)
    await f()
    clearInterval(timer)
    return { ms: performance.now() - t, wait }
  }
  const retention = await watch(() => Promise.all([e.retain(policy()), e.read('overview', { f: filter(null), r: parseRange({ range: '30d' }), s: { enabled: true, slowQueryMs: 200 } })]))
  assert.equal(requests(e, 'p0'), 100)
  assert.equal(requests(e, 'p1'), 0)
  // 40,000 rows take a second or so. A busy machine makes a step longer, never as long as the work.
  assert.ok(retention.wait < Math.max(150, retention.ms / 4), `waited ${retention.wait.toFixed(0)} ms of ${retention.ms.toFixed(0)}`)
  e.close()
})

// ------------------------------------------------------------------------------------------------ retention and erases
test('one retention run at a time; a flush between its steps; the next start goes on where a stop ended it', async () => {
  const dir = folder()
  let e = new SqliteEngine(options(dir))
  await e.retain(policy())
  for (const p of ['a', 'b']) { record(e, p, 3000, 30); record(e, p, 10) }
  e.store().retention.steps.ms = 0 // the smallest steps, a pause after each
  const first = e.retain(policy())
  assert.equal(e.retain(policy()), first, 'a second call gets the same run')
  while (requests(e, 'a') === 3010) await sleep(1)
  record(e, 'a', 5)
  const left = requests(e, 'a')
  assert.ok(left > 15 && left < 3015, `in the middle: ${left}`)
  e.close()
  await first // resolves; nobody waits for a server that stopped
  e = new SqliteEngine(options(dir))
  assert.equal(requests(e, 'a') <= left, true)
  await e.retain(policy())
  assert.deepEqual([requests(e, 'a'), requests(e, 'b')], [15, 10])
  assert.equal((e.store().db.prepare('SELECT sum(rows) n FROM request_log').get() as { n: number }).n, 25, 'the size is right after a stop in the middle')
  // Rows that arrive faster than one step are removed in the same run.
  record(e, 'c', 3000, 30)
  const run = e.retain(policy())
  record(e, 'c', 3000, 30)
  await run
  assert.equal(requests(e, 'c'), 0)
  e.close()
})

test('an erase goes before the retention, survives a restart, and is complete when it answers', async () => {
  const dir = folder()
  let e = new SqliteEngine(options(dir))
  record(e, 'gone', 4000); record(e, 'old', 4000, 30); record(e, 'stays', 20)
  e.store().retention.steps.ms = 0
  const retention = e.retain(policy())
  const erase = e.erase('gone')
  assert.equal(e.erase('gone'), erase)
  assert.equal(e.erasing('gone'), true)
  await sleep(20)
  e.close()
  assert.equal(await erase, false, 'not finished: the server stopped')
  await retention
  e = new SqliteEngine(options(dir))
  assert.ok(requests(e, 'gone') > 0)
  assert.equal(e.erasing('gone'), true, 'the start goes on with it')
  assert.equal(await e.erase('gone'), true)
  assert.deepEqual([requests(e, 'gone'), e.erasing('gone'), requests(e, 'stays')], [0, false, 20])
  assert.equal(e.mark('erase:gone'), null)
  e.close()
})

test('the erase of a person: what is counted already goes, nothing is recorded meanwhile, and a long one says that it goes on', async () => {
  const p = `/v1/projects/${h.pid}/analytics`, store = c.store()
  const rows = async () => Object.values((await store.sizes(h.pid)).rows).reduce((a, b) => a + b, 0)
  record(c.engine as SqliteEngine, h.pid, 4000)
  await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=*`) // in the buffer
  const wait = c.opts.eraseWaitMs
  store.retention.steps.ms = 0; c.opts.eraseWaitMs = 5
  try {
    const r = await h.call('DELETE', `${p}?confirm=${h.pid}`)
    assert.equal(r.status, 202)
    assert.deepEqual([r.json.erased, r.json.erasing], [false, true])
    assert.match(r.json.hint, /storage\.erasing/)
    assert.equal(ok(await h.call('GET', `${p}/settings`)).storage.erasing, true)
    await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=*`)
    await c.flush()
  } finally { store.retention.steps.ms = 8; c.opts.eraseWaitMs = wait }
  assert.equal(await c.erase(h.pid), true)
  assert.equal(await rows(), 0)
  assert.equal(ok(await h.call('GET', `${p}/settings`)).storage.erasing, false)
  await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=*`)
  await c.flush()
  assert.ok(await rows() > 0, 'recorded again')
  const member = await h.member('viewer@sec.test', 'viewer')
  assert.equal((await h.call('DELETE', `${p}?confirm=${h.pid}`, { cookie: member.cookie, csrf: member.csrf })).status, 403)
})

// ------------------------------------------------------------------------------------------------ the worker
/** A reader with a stand-in worker: `sleep` blocks the thread for a time, `crash` ends it, everything else echoes. */
const stand = `import { parentPort } from 'node:worker_threads'
let n = 0
parentPort.on('message', ({ id, input }) => {
  if (input.crash) process.exit(3)
  if (input.sleep) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, input.sleep)
  parentPort.postMessage({ id, value: { n: ++n, input }, approximate: [{ filter: 'ip', reason: 'x' }] })
})`
const reader = (o: ConstructorParameters<typeof Reader>[2] = {}) => {
  const r = new Reader('unused', { minuteDays: 1, minuteStatsHours: 1 }, { worker: new URL(`data:text/javascript,${encodeURIComponent(stand)}`), ...o })
  after(() => r.close())
  return { r, ask: (input: Record<string, unknown>, approx?: Approx) => r.read('totals', input as never, approx) as unknown as Promise<{ n: number; input: unknown }> }
}
const failure = (p: Promise<unknown>) => p.then(() => assert.fail('it answered'), (e: { status: number; code: string; hint?: string; headers?: Record<string, string> }) => e)

test('the same report asked twice at once is read once; after a write it is read again', async () => {
  const { r, ask } = reader()
  const notes = [new Approx(), new Approx()]
  const [a, b] = await Promise.all([ask({ sleep: 30 }, notes[0]), ask({ sleep: 30 }, notes[1])])
  assert.deepEqual([a.n, b.n], [1, 1])
  assert.notEqual(a, b, 'each gets an object of its own: the caller adds names to it')
  assert.deepEqual(notes.map((x) => x.list.length), [1, 1])
  const running = ask({ sleep: 100 })
  await sleep(30)
  r.changed()
  assert.deepEqual([(await running).n, (await ask({ sleep: 100 })).n], [2, 3])
  const late = [ask({ sleep: 100, x: 1 })]
  await sleep(30)
  r.changed()
  late.push(ask({ sleep: 100, x: 1 }))
  assert.deepEqual((await Promise.all(late)).map((x) => x.n), [4, 5], 'a report that runs already does not know the write')
})

test('a crash, a report that takes too long and a full line answer with an error, and the next report works', async () => {
  const { r, ask } = reader({ runMs: 300, queue: 1 })
  const error = console.error, lines: string[] = []
  console.error = (m: string) => { lines.push(m) }
  try {
    const waiting = [failure(ask({ crash: true })), ask({ after: 'crash' })]
    const crash = await waiting[0] as Awaited<ReturnType<typeof failure>>
    assert.deepEqual([crash.status, crash.code], [503, 'analytics_read_failed'])
    assert.ok(crash.hint)
    assert.deepEqual((await waiting[1] as { input: unknown }).input, { after: 'crash' }, 'the one in line goes to a new worker')
    assert.equal(lines.length, 1)
  } finally { console.error = error }

  const slow = failure(ask({ sleep: 1200 }))
  const next = ask({ after: 'slow' })
  const full = await failure(ask({ one: 'too many' }))
  assert.deepEqual([full.status, full.code], [503, 'analytics_busy'])
  const late = await slow
  assert.deepEqual([late.status, late.code], [504, 'analytics_timeout'])
  assert.deepEqual((await next).input, { after: 'slow' })
  assert.equal(r.state().line, 0)
})

test('the worker starts with the first report, stops when nobody asks, and closes with the server', async () => {
  const dir = folder()
  const e = new SqliteEngine(options(dir), { idleMs: 50 })
  assert.equal(e.exists(), false)
  assert.equal(existsSync(join(dir, 'analytics.db')), false, 'no file before the first use')
  record(e, 'p', 3)
  await e.read('alertWindow', { f: filter('p'), r: { from: 0, to: Date.now() } })
  assert.equal(e.reader.state().worker, false, 'alerts need no worker')
  const totals = { f: filter('p'), r: parseRange({ range: '1h' }) }
  assert.equal((await e.read('totals', totals)).requests, 3)
  assert.equal(e.reader.state().worker, true)
  await sleep(120)
  assert.equal(e.reader.state().worker, false)
  assert.equal((await e.read('totals', totals)).requests, 3)
  const open = failure(e.read('totals', { ...totals, f: filter(null) }))
  e.close()
  assert.equal((await open).code, 'analytics_unavailable')
  assert.equal((await failure(e.reader.read('totals', totals))).code, 'analytics_unavailable')
})

test('many servers in one process each read their own file', async () => {
  const all = await Promise.all([1, 2, 3, 4, 5, 6].map(async (n) => {
    const e = new SqliteEngine(options(folder()))
    record(e, 'p', n)
    const t = await e.read('totals', { f: filter('p'), r: parseRange({ range: '1h' }) })
    e.close()
    return t.requests
  }))
  assert.deepEqual(all, [1, 2, 3, 4, 5, 6])
})

// ------------------------------------------------------------------------------------------------ another engine
/** The contract with every answer late, as an engine behind a connection gives it. */
function late(o: EngineOptions, calls: string[]): AnalyticsEngine {
  const e = new SqliteEngine(o)
  const wait = <A extends unknown[], T>(name: string, f: (...a: A) => T | Promise<T>) => async (...a: A): Promise<T> => { calls.push(name); await sleep(5); const v = await f(...a); calls.push(`/${name}`); return v }
  return {
    name: 'late', active: () => e.active(), erasing: (p) => e.erasing(p), exists: wait('exists', () => e.exists()), known: wait('known', (n) => e.known(n)), write: wait('write', (b) => e.write(b)),
    setAlertState: wait('setAlertState', (r) => e.setAlertState(r)), keepAlertStates: wait('keepAlertStates', (p, k) => e.keepAlertStates(p, k)), addAlertEvent: wait('addAlertEvent', (x) => e.addAlertEvent(x)),
    setAlertNotified: wait('setAlertNotified', (i, n) => e.setAlertNotified(i, n)), setContentDay: wait('setContentDay', (p, d, r, n) => e.setContentDay(p, d, r, n)), mark: wait('mark', (k) => e.mark(k)), setMark: wait('setMark', (k, v) => e.setMark(k, v)),
    read: (name, input, approx) => e.read(name, input, approx), retain: wait('retain', (p) => e.retain(p)), erase: wait('erase', (p) => e.erase(p)), close: wait('close', () => e.close()),
  }
}

test('the collector on an engine that answers later: flushes in order, nothing lost, alerts, retention, erase, close', async () => {
  const calls: string[] = []
  const col = new Collector(h.app, undefined, (o) => late({ ...o, dataDir: folder() }, calls))
  assert.throws(() => col.store(), /not in a SQLite file/)
  const { Hono } = await import('hono')
  const app = new Hono()
  app.use('*', col.middleware() as never)
  app.get('*', async (x) => { await sleep(3); return x.json({}) })
  const get = () => app.request(`http://cms.test/p/${h.pid}/v1/data/query/production?query=*`)
  const total = async () => (await col.read('totals', { f: filter(h.pid), r: parseRange({ range: '1h' }) })).requests
  for (let i = 0; i < 3; i++) await get()
  const first = col.flush()
  assert.ok(first instanceof Promise)
  for (let i = 0; i < 4; i++) await get()
  assert.equal(await total(), 7, 'a read waits for the flush that runs and for the one after it')
  await first
  const open: string[] = []
  for (const x of calls) { if (x.startsWith('/')) open.pop(); else { assert.equal(open.join(), '', `${x} while another call runs`); open.push(x) } }
  h.app.admin.updateProject(h.pid, { settings: { ...h.app.project(h.pid).settings, analytics: { alerts: { rules: [{ id: 'busy', metric: 'p95', threshold: 0, minRequests: 1, windowMinutes: 5 }], email: [], webhooks: [] } } } })
  assert.deepEqual((await col.alerts.evaluate()).map((e) => [e.rule, e.kind]), [['busy', 'fired']])
  assert.equal((await col.alerts.status(h.app.project(h.pid)))[0].state, 'firing')
  await col.compact()
  assert.equal(await total(), 7)
  await get()
  assert.equal(await col.erase(h.pid), true)
  assert.equal(await total(), 0)
  await get()
  await col.close()
  assert.equal(calls.at(-1), '/close')
  assert.equal(calls.lastIndexOf('/write') < calls.lastIndexOf('close'), true, 'what was counted is written before the database closes')
  assert.equal((await failure(col.read('totals', { f: filter(h.pid), r: parseRange({ range: '1h' }) }))).code, 'analytics_unavailable')
})
