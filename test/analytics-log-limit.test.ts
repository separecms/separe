// TES-994: the size limit of the request log. Its size is known without reading the log, the oldest requests of the
// largest projects go first, an upgraded server waits a day before a default removes anything, and people and agents see
// how far back the log reaches and why.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import './all-modules.ts'
import { securityHarness, type Res } from './security-helpers.ts'
import { analytics } from '../src/analytics/index.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { SEP, emptyRollup, newBatch, type RawRow } from '../src/analytics/batch.ts'
import { levelFor } from '../src/analytics/log-limit.ts'
import { LIMIT_GRACE_MS, logBytes, logSizes } from '../src/analytics/sqlite/request-log.ts'
import { drain } from '../src/analytics/sqlite/steps.ts'

const DAY = 86400_000
const raw = (o: Partial<RawRow>): RawRow => ({ ts: Date.now(), project: 'p1', dataset: 'production', method: 'GET', route: '/p/:pid/:ver/data/query/:dataset', grp: 'query', status: 200, ms: 3, bytes: 10, cache: 'hit', principal: 'anonymous',
  actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: '192.0.2.0', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36', fp: null, params: null, error: null, ...o })
/** `n` requests of a project, a minute apart, the last one now. */
function fill(s: AnalyticsStore, project: string, n: number, now: number, o: (i: number) => Partial<RawRow> = () => ({})) {
  const b = newBatch()
  for (let i = 0; i < n; i++) b.raw.push(raw({ project, ts: now - (n - 1 - i) * 60_000, rid: `${project}-${i}`, ...o(i) }))
  s.write(b)
}
const keep = (now: number, logBytes: number, logLimitSet = true) => ({ now, minuteDays: 30, hourDays: 400, rawDays: () => 7, logBytes, logLimitSet })
const count = (s: AnalyticsStore, project: string) => (s.db.prepare('SELECT count(*) n FROM requests WHERE project = ?').get(project) as { n: number }).n
/** The file as an older version left it: a log, and nothing that knows its size. */
const older = (s: AnalyticsStore) => s.db.exec("DELETE FROM request_log; DELETE FROM meta WHERE k LIKE 'request_log%'")

test('the size is an estimate close to what SQLite uses, for short and long rows, and follows writes and deletes', () => {
  const s = new AnalyticsStore(':memory:')
  const now = Date.now()
  drain(s.retention.compact(keep(now, Infinity)))
  fill(s, 'p1', 4000, now)
  fill(s, 'p2', 4000, now, (i) => ({ fp: (i % 300).toString(16).padStart(16, '0'), path: `/p/p2/v1/data/query/production`, qs: `query=${'x'.repeat(100 + (i % 7) * 60)}`, referer: 'https://www.example.com', timing: '[{"name":"auth","start":0.1,"ms":0.2}]', tag: 'website.page', client: 'next/16', origin: 'https://www.example.com', source: 'website', types: 'post,author' }))
  const real = (s.db.prepare("SELECT sum(pgsize) b FROM dbstat WHERE name = 'requests' OR name IN (SELECT name FROM sqlite_master WHERE tbl_name = 'requests' AND type = 'index')").get() as { b: number }).b
  const ratio = logBytes(s.db) / real
  assert.ok(ratio > 0.8 && ratio < 1.25, `estimate / dbstat = ${ratio.toFixed(2)}`)
  assert.deepEqual(logSizes(s.db).map((x) => [x.project, x.rows]), [['p1', 4000], ['p2', 4000]])
  drain(s.retention.compact(keep(now + 7 * DAY - 1000 * 60_000, Infinity))) // the last 1,000 minutes are within the 7 days
  for (const x of logSizes(s.db)) assert.equal(x.rows, count(s, x.project))
  drain(s.retention.compact(keep(now + 30 * DAY, Infinity)))
  assert.equal(logBytes(s.db), 0, 'an empty log takes nothing')
  assert.ok(logSizes(s.db).every((x) => x.cut === null), 'the retention is not the size limit')
  s.close()
})

test('the oldest requests of the largest project go; quiet projects keep theirs, and no counter changes', () => {
  assert.equal(levelFor([10, 100, 1000], 300), 190)
  assert.equal(levelFor([10, 20], 100), Infinity)
  assert.equal(levelFor([50, 50, 50], 90), 30)
  const s = new AnalyticsStore(':memory:')
  const now = Date.now()
  drain(s.retention.compact(keep(now, Infinity)))
  for (const [p, n] of [['quiet', 50], ['small', 200], ['loud', 5000]] as const) fill(s, p, n, now)
  const b = newBatch()
  b.minute.set(['loud', Math.floor(now / 60_000) * 60, 'production', 'query', 'anonymous'].join(SEP), { ...emptyRollup(), n: 5000 })
  s.write(b)
  const limit = Math.round(logBytes(s.db) / 4)
  drain(s.retention.compact(keep(now, limit)))
  assert.deepEqual([count(s, 'quiet'), count(s, 'small')], [50, 200], 'a loud project does not push out a quiet one')
  assert.ok(logBytes(s.db) <= limit && logBytes(s.db) > limit * 0.9, `${logBytes(s.db)} of ${limit}`)
  const loud = s.db.prepare("SELECT min(ts) t, count(*) n FROM requests WHERE project = 'loud'").get() as { t: number; n: number }
  assert.equal(loud.t, now - (loud.n - 1) * 60_000, 'the newest are kept')
  assert.deepEqual(logSizes(s.db).map((x) => [x.project, x.cut]), [['loud', loud.t - 60_000], ['quiet', null], ['small', null]])
  assert.equal((s.db.prepare('SELECT sum(n) n FROM rollup_minute').get() as { n: number }).n, 5000)
  s.close()
})

test('an older file is counted once; above the default limit it waits a day, a limit somebody chose applies at once', () => {
  const now = Date.now()
  for (const chosen of [false, true]) {
    const s = new AnalyticsStore(':memory:')
    fill(s, 'p1', 3000, now)
    const size = logBytes(s.db)
    older(s)
    drain(s.retention.compact(keep(now, size / 2, chosen)))
    if (chosen) { assert.ok(count(s, 'p1') < 1600); assert.equal(s.retention.log.limitFrom(), null); s.close(); continue }
    assert.equal(count(s, 'p1'), 3000)
    assert.ok(Math.abs(logBytes(s.db) / size - 1) < 0.05, 'counted from a sample')
    assert.equal(s.retention.log.limitFrom(), now + LIMIT_GRACE_MS)
    drain(s.retention.compact(keep(now + LIMIT_GRACE_MS - 1000, size / 2, false)))
    assert.equal(count(s, 'p1'), 3000)
    drain(s.retention.compact(keep(now + LIMIT_GRACE_MS, size / 2, false)))
    assert.ok(count(s, 'p1') < 1600)
    s.close()
  }
})

test('a count of an older file starts again after a restart, and sees what is written and deleted meanwhile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-log-limit-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'analytics.db'), now = Date.now()
  let s = new AnalyticsStore(file)
  for (const p of ['a', 'b', 'c']) fill(s, p, 500, now)
  older(s)
  s.retention.steps.ms = 0
  const first = s.retention.compact(keep(now, Infinity))
  for (let i = 0; i < 20; i++) first.next()
  s.close()
  s = new AnalyticsStore(file)
  s.retention.steps.ms = 0
  const work = s.retention.compact(keep(now, Infinity))
  for (let i = 0; i < 20; i++) work.next()
  fill(s, 'b', 100, now)
  s.retention.steps.tx(() => s.retention.log.delete('a', 50))
  drain(work)
  assert.deepEqual(logSizes(s.db).map((x) => [x.project, x.rows]), [['a', 450], ['b', 600], ['c', 500]])
  s.close()
})

test('people and agents see the limit: the server settings, the project settings, the request log, MCP', async () => {
  const h = await securityHarness()
  const ok = (r: Res) => { assert.ok(r.status < 300, r.text); return r.json }
  const token = await h.token(['admin'])
  const c = analytics(h.app)
  try {
    const now = Date.now(), pid = h.pid
    fill(c.store(), pid, 3000, now)
    await c.compact()
    const logging = async () => ok(await h.call('GET', '/v1/instance/logging'))
    const before = await logging()
    assert.equal(before.limits.analytics.maxLogGb, 5)
    assert.equal(before.requestLog.limitBytes, 5 * 1024 ** 3)
    assert.ok(before.requestLog.bytes > 1_000_000)
    assert.equal(before.requestLog.completeSince, undefined)
    const settings = `/v1/projects/${pid}/analytics/settings`, log = `/v1/projects/${pid}/analytics/requests?range=7d`
    assert.equal(ok(await h.call('GET', settings)).storage.log.limitedBy, 'retention')
    assert.deepEqual(ok(await h.call('GET', log)).approximate.filter((a: { filter: string }) => a.filter === 'range'), [])
    // A log that answers slowly: the retention ends a little later than the asked range starts, which is no gap.
    const reach = c.logReach.bind(c)
    c.logReach = async (...a) => { const r = await reach(...a); return { ...r, since: r.since! + 2_000 } }
    assert.deepEqual(ok(await h.call('GET', log)).approximate.filter((a: { filter: string }) => a.filter === 'range'), [], 'a slow answer is no gap')
    c.logReach = async (...a) => { const r = await reach(...a); return { ...r, since: r.since! + 3_600_000 } }
    assert.equal(ok(await h.call('GET', log)).approximate.filter((a: { filter: string }) => a.filter === 'range').length, 1, 'an hour that is gone is one')
    c.logReach = reach

    // The limit cannot be set this low through the API; the engine takes any.
    await c.engine.retain({ now, requestDays: () => 7, minuteDays: 30, minuteStatsHours: 48, hourDays: 400, log: { maxBytes: before.requestLog.bytes / 2, chosen: true } })
    const oldest = (await c.store().oldestRequest(pid))!
    const st = ok(await h.call('GET', settings))
    assert.equal(st.storage.log.limitedBy, 'size')
    assert.equal(Date.parse(st.storage.log.completeSince), oldest - 60_000 + 1, 'since the request after the last deleted one')
    assert.equal(st.limits.maxLogGb, 5)
    const page = ok(await h.call('GET', log))
    assert.match(page.approximate.find((a: { filter: string }) => a.filter === 'range').reason, /complete since .* size limit \(now 5 GB/)
    assert.deepEqual(ok(await h.call('GET', `/v1/projects/${pid}/analytics/requests?range=1h`)).approximate.filter((a: { filter: string }) => a.filter === 'range'), [], 'a range the log covers has no note')
    const after = await logging()
    assert.equal(after.requestLog.limitedBy, 'size')
    assert.equal(after.requestLog.completeSince, st.storage.log.completeSince)

    // Values: whole gigabytes, 1 to 1000. Only an admin of the server reads or changes them.
    for (const maxLogGb of [0, 1001, 1.5, '5']) assert.equal((await h.call('PUT', '/v1/instance/logging', { body: { analytics: { maxLogGb } } })).json.error.code, 'invalid_logging_limits')
    assert.equal(ok(await h.call('PUT', '/v1/instance/logging', { body: { analytics: { maxLogGb: 20 } } })).limits.analytics.maxLogGb, 20)
    assert.deepEqual(c.logLimit(), { maxBytes: 20 * 1024 ** 3, chosen: true })
    // The Studio saves every field: another limit saved next to the default size is no choice of the size.
    ok(await h.call('PUT', '/v1/instance/logging', { body: { analytics: { maxRetentionDays: 60, maxLogGb: 5 } } }))
    assert.deepEqual(c.logLimit(), { maxBytes: 5 * 1024 ** 3, chosen: false })
    assert.equal((await h.call('GET', '/v1/instance/logging', { token })).status, 403)
    assert.equal((await h.call('PUT', '/v1/instance/logging', { token, body: { analytics: { maxLogGb: 1 } } })).status, 403)
    assert.equal((await h.call('GET', '/v1/instance/logging', { anonymous: true })).status, 401)
  } finally { c.close(); h.cleanup() }
})
