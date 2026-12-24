// 0.55 review: the analytics store's retention (compact) and the request log search.
//  - compact() runs every ten minutes on the server's thread. It deletes by index or primary-key ranges only (per
//    project where the key starts with the project), so a run with nothing to delete does not read the hourly tables.
//  - the search of the request log escapes LIKE wildcards instead of removing them (tool names and paths have "_").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { newBatch, SEP, type Batch, type RawRow } from '../src/analytics/batch.ts'

const HOUR = 3600
const hist = new Map([[10, 3], [50, 1]])
const raw = (o: Partial<RawRow>): RawRow => ({ ts: Date.now(), project: 'p1', dataset: 'production', method: 'GET', route: '/v1/x', grp: 'api', status: 200, ms: 3, bytes: 10, cache: null, principal: 'token',
  actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: null, ua: null, fp: null, params: null, error: null, ...o })

/** One row in every hourly table and the cubes for `project` at `bucket` (epoch seconds). */
function hourly(b: Batch, project: string, bucket: number) {
  b.hour.set([project, bucket, 'production', 'api', 'token'].join(SEP), { n: 1, s2: 1, s3: 0, s4: 0, s5: 0, msSum: 1, msMax: 1, bytes: 1, hit: 0, miss: 0, nm: 0, fwBlock: 0, fwLimit: 0, fwLog: 0, hist })
  b.route.set([project, bucket, 'production', 'GET', '/v1/x', 'api'].join(SEP), { n: 1, s4: 0, s5: 0, msSum: 1, msMax: 1, bytes: 1, hit: 0, miss: 0, hist })
  b.query.set([project, bucket, 'production', 'fp1'].join(SEP), { n: 1, msSum: 1, msMax: 1, bytes: 1, hit: 0, miss: 0, bypass: 0, errors: 0, hist })
  b.mcp.set([project, bucket, 'get_document', 'cred', 'ok'].join(SEP), { credKind: 'token', label: null, n: 1, msSum: 1 })
  b.firewall.set([project, bucket, 'cms', 'block', 'rule'].join(SEP), 1)
  b.callerHour!.set([project, bucket, 'production', 'fp1', 'token:t'].join(SEP), { kind: 'token', label: null, n: 1, msSum: 1, errors: 0 })
  b.queryErrors!.set([project, bucket, 'production', 'fp1', 'bad_request'].join(SEP), { status: 400, message: 'm', hint: null, n: 1, last: bucket * 1000 })
  const cube = [project, bucket, 'production', 'api', 'token', 'cms', '', '', '', 'GET', '/v1/x', 200, '', '', '', '', ''].join(SEP)
  b.dimHour!.set(cube, { n: 1, msSum: 1, msMax: 1, bytes: 1, hist })
  b.dimMinute!.set(cube, { n: 1, msSum: 1, msMax: 1, bytes: 1, hist })
}

const HOURLY = ['rollup_hour', 'route_hour', 'query_hour', 'mcp_hour', 'firewall_hour', 'query_caller_hour', 'query_error_hour', 'dim_hour']

test('compact deletes rows past their retention in every table, per project, and keeps the rest', () => {
  const store = new AnalyticsStore(':memory:')
  const now = Date.now()
  const hourNow = Math.floor(now / 1000 / HOUR) * HOUR
  const b = newBatch()
  for (const project of ['', 'p1', 'p2', 'gone']) {
    hourly(b, project, hourNow)                      // current
    hourly(b, project, hourNow - 399 * 24 * HOUR)    // inside 400 days
    hourly(b, project, hourNow - 401 * 24 * HOUR)    // past 400 days
    b.raw.push(raw({ project, ts: now }), raw({ project, ts: now - 8 * 86400_000 }))
  }
  store.write(b)
  const count = (t: string, where = '1 = 1') => Number((store.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${where}`).get() as { n: number }).n)
  for (const t of HOURLY) assert.equal(count(t), 12, t)
  assert.equal(count('dim_minute'), 12)

  // p1 keeps raw rows 30 days, p2 and the instance ('') 7 days; "gone" is a deleted project.
  store.compact({ now, rawDays: (p) => (p === 'gone' ? null : p === 'p1' ? 30 : 7), minuteDays: 30, hourDays: 400, minuteStatsHours: 48 })
  for (const t of HOURLY) {
    assert.equal(count(t), 6, `${t}: two of three hours of three projects stay`)
    assert.equal(count(t, `bucket < ${hourNow - 400 * 24 * HOUR}`), 0, `${t}: nothing past 400 days`)
    assert.equal(count(t, "project = 'gone'"), 0, `${t}: the deleted project is gone`)
  }
  assert.equal(count('dim_minute'), 3, 'minute cubes keep 48 hours')
  assert.deepEqual((store.db.prepare('SELECT project, COUNT(*) AS n FROM requests GROUP BY project ORDER BY project').all() as { project: string; n: number }[]).map((r) => [r.project, Number(r.n)]), [['', 1], ['p1', 2], ['p2', 1]])
  store.close()
})

test('compact reads no big table: every statement is an index or key range', () => {
  const store = new AnalyticsStore(':memory:')
  const seen: string[] = []
  const prepare = store.db.prepare.bind(store.db)
  store.db.prepare = ((sql: string) => { seen.push(sql); return prepare(sql) }) as typeof store.db.prepare
  const b = newBatch()
  hourly(b, 'p1', Math.floor(Date.now() / 1000 / HOUR) * HOUR)
  hourly(b, 'p1', Math.floor(Date.now() / 1000 / HOUR) * HOUR - 401 * 24 * HOUR) // something to delete: the deletes themselves are checked too
  b.raw.push(raw({}), raw({ ts: Date.now() - 8 * 86400_000 }))
  store.write(b)
  seen.length = 0
  store.compact({ now: Date.now(), rawDays: () => 7, minuteDays: 30, hourDays: 400 })
  const big = ['requests', 'rollup_minute', 'rollup_hour', 'route_hour', 'route_minute', 'query_hour', 'query_minute', 'mcp_hour', 'firewall_hour', 'query_caller_hour', 'query_error_hour', 'dim_hour', 'dim_minute']
  const scans: string[] = []
  for (const sql of seen) {
    if (!/^\s*(DELETE|WITH|SELECT)/i.test(sql)) continue
    const args = (sql.match(/\?/g) ?? []).map(() => 0)
    for (const step of prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]) {
      const m = /^SCAN (\w+)(.*)$/.exec(step.detail)
      if (m && big.includes(m[1])) scans.push(`${step.detail} <- ${sql.replace(/\s+/g, ' ').slice(0, 80)}`)
    }
  }
  assert.ok(seen.some((s) => /DELETE FROM dim_hour/.test(s)) && seen.some((s) => /DELETE FROM route_hour/.test(s)), 'the statements were seen')
  assert.ok(seen.some((s) => /DELETE FROM requests/.test(s)))
  assert.deepEqual(scans, [])
  store.close()
})

test('the request log text filter (q) escapes LIKE wildcards: "_" and "%" match themselves', async () => {
  const store = new AnalyticsStore(':memory:')
  const b = newBatch()
  b.raw.push(raw({ tool: 'get_document', path: '/mcp', rid: 'r1' }), raw({ tool: 'getXdocument', path: '/mcp', rid: 'r2' }), raw({ route: '/v1/100%/x', rid: 'r3' }), raw({ route: '/v1/1000/x', rid: 'r4' }))
  store.write(b)
  const f = { project: 'p1', scope: null }
  const rids = async (q: string) => (await store.requests({ ...f, dims: { q: { in: [q], not: [] } } }, { limit: 10 })).map((r) => r.requestId).sort()
  assert.deepEqual(await rids('get_document'), ['r1'], '"_" is not removed (it matched nothing) and is not a wildcard')
  assert.deepEqual(await rids('100%'), ['r3'])
  assert.deepEqual(await rids('document'), ['r1', 'r2'])
  store.close()
})

test('sizes() counts every row purge() erases, in every table with project rows (the erase dry run and its audit entry)', async () => {
  const store = new AnalyticsStore(':memory:')
  const hourNow = Math.floor(Date.now() / 1000 / HOUR) * HOUR
  const b = newBatch()
  for (const project of ['p1', 'p2']) {
    hourly(b, project, hourNow)
    hourly(b, project, hourNow - 40 * 24 * HOUR)
    b.raw.push(raw({ project }))
    b.minute.set([project, hourNow, 'production', 'api', 'token'].join(SEP), { ...b.hour.get([project, hourNow, 'production', 'api', 'token'].join(SEP))!, hist: new Map(hist) })
    b.routeMinute.set([project, hourNow, 'production', 'GET', '/v1/x', 'api'].join(SEP), { n: 1, s4: 0, s5: 0, msSum: 1, msMax: 1, bytes: 1, hit: 0, miss: 0, hist })
    b.queryMinute.set([project, hourNow, 'production', 'fp1'].join(SEP), { n: 1, msSum: 1, msMax: 1, bytes: 1, hit: 0, miss: 0, bypass: 0, errors: 0, hist })
    b.queryMeta.set([project, 'fp1'].join(SEP), { text: '*', sample: '*', params: null, first: Date.now(), last: Date.now() })
    b.callers.set([project, 'fp1', 'token:t'].join(SEP), { kind: 'token', label: null, n: 1, msSum: 1, last: Date.now() })
    b.labels!.set([project, 'token:t'].join(SEP), { kind: 'token', label: 'T', last: Date.now() })
  }
  store.write(b)
  store.rollUp(Date.now() + 2 * HOUR * 1000, 24 * 60) // the day and month rows too
  for (const project of ['p1', 'p2']) {
    store.setAlertState({ project, rule: 'r1', state: 'ok', since: 1, value: null, checked: 1, notified: null })
    store.addAlertEvent({ ts: Date.now(), project, rule: 'r1', label: null, metric: 'errorRate', kind: 'fired', value: 1, threshold: 0.5, window: 300, notified: null })
    store.setContentDay(project, '2026-11-22', [{ dataset: 'production', documents: 1, assets: 0, assetBytes: 0 }])
  }
  // Every table with a project column, read from the file itself (not from the store's own list).
  const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((x) => x.name)
    .filter((t) => t !== 'request_log') // the size of the log, not data of the project
    .filter((t) => (store.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((c) => c.name === 'project'))
  const count = (t: string, p: string) => Number((store.db.prepare(`SELECT count(*) n FROM ${t} WHERE project = ?`).get(p) as { n: number }).n)
  const before = Object.fromEntries(tables.map((t) => [t, count(t, 'p1')]))
  for (const t of ['dim_hour', 'dim_minute', 'rollup_day', 'rollup_month', 'dim_day', 'dim_month', 'route_day', 'route_month', 'query_day', 'query_month']) assert.ok(before[t] > 0, `${t} has rows to erase`)
  const sizes = await store.sizes('p1')
  store.purge('p1')
  const erased = Object.fromEntries(tables.map((t) => [t, before[t] - count(t, 'p1')]))
  assert.deepEqual(Object.fromEntries(Object.entries(sizes.rows).sort()), Object.fromEntries(Object.entries(erased).sort()))
  assert.equal(count('request_log', 'p1'), 0, 'forgotten with the log')
  assert.ok(tables.every((t) => count(t, 'p1') === 0) && count('dim_hour', 'p2') > 0, 'p1 is gone, p2 stays')
  store.close()
})
