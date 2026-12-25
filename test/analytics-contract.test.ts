// TES-995: one contract, two databases. The same data goes into SQLite and Postgres, and every read gives the same answer.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { GROUP_DIMS, METRICS } from '../src/analytics/explore.ts'
import { Approx, parseDims, parseRange } from '../src/analytics/filters.ts'
import type { AnalyticsEngine } from '../src/analytics/engine.ts'
import { REQUEST_SORTS, type ReadInput, type ReadName } from '../src/analytics/reads.ts'
import { QUERY_SORTS } from '../src/analytics/report.ts'
import { closeAnalytics, pgEngine, policy, rawRow, requestBatch, sqliteEngine } from './analytics-engines.ts'
import { readFilter, readInputs } from './analytics-reads.ts'
import { POSTGRES_ONLY } from './engines.ts'

const skip = POSTGRES_ONLY
const now = Date.now(), DAY = 86400_000
const files = [0, 1, 2].map((i) => String(i).repeat(40))
let lite: AnalyticsEngine, pg: AnalyticsEngine
const both = async (f: (e: AnalyticsEngine) => unknown) => { for (const e of [lite, pg]) await f(e) }
after(closeAnalytics)

/** The same numbers: a sum of fractions depends on its order in the last digit, and answers are rounded to two decimals. */
function same(a: unknown, b: unknown, at: string): void {
  if (typeof a === 'number' && typeof b === 'number') { if (Math.abs(a - b) > (Number.isInteger(a) && Number.isInteger(b) ? 0 : 0.0100001) + 1e-9 * Math.abs(a)) assert.equal(a, b, at); return }
  if (a instanceof Map && b instanceof Map) return same([...a].sort(), [...b].sort(), at)
  if (Array.isArray(a) && Array.isArray(b)) { assert.equal(b.length, a.length, `${at}: length`); a.forEach((x, i) => same(x, b[i], `${at}[${i}]`)); return }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), at)
    for (const k of Object.keys(a)) same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`)
    return
  }
  assert.deepEqual(b, a, at)
}
async function compare(inputs: { [K in ReadName]?: ReadInput<K>[] }, but: (name: ReadName, x: any) => any = (_n, x) => x): Promise<number> {
  let n = 0
  for (const name of Object.keys(inputs) as ReadName[]) for (const input of inputs[name] as ReadInput<typeof name>[]) {
    const here = new Approx(), there = new Approx()
    const a = await lite.read(name, input, here), b = await pg.read(name, input, there)
    same(but(name, structuredClone(a)), but(name, structuredClone(b)), `${name} ${JSON.stringify(input).slice(0, 300)}`)
    same(here.list, there.list, `${name}: the notes`)
    n++
  }
  return n
}
/** Bytes are an estimate of each database. */
const noBytes = (name: ReadName, x: any) => (name === 'log' ? { ...x, bytes: 0, serverBytes: 0 } : x)

before(async () => {
  if (skip) return
  lite = sqliteEngine(); pg = pgEngine()
  await both(async (e) => {
    for (const p of ['demo', 'other']) {
      await generateDemoHistory(e, { projectId: p, now, days: 3, historyDays: 40, tokens: { read: { id: 'tok_r', label: 'Website' }, agent: { id: 'tok_a', label: 'Agent' } },
        content: [{ dataset: 'production', documents: 9, assets: 2, assetBytes: 100 }], files: files.map((hash) => ({ hash, dataset: 'production', kind: 'image', used: true, size: 90_000 })) })
    }
    // TES-996: a change is claimed from the state that was read, once, and its event comes with it.
    const event = { ts: now, project: 'demo', rule: 'r', label: 'R', metric: 'p95', kind: 'fired', value: 1.5, threshold: 1, window: 5, notified: 'a' }
    const state = (rule: string, o: object = {}) => ({ project: 'demo', rule, state: 'ok' as const, since: now - 5, value: null, checked: now, notified: null, ...o })
    for (const rule of ['r', 'gone']) assert.equal(await e.claimAlert(null, state(rule), null), 0)
    assert.equal(await e.claimAlert(null, state('r', { state: 'firing' }), event), null, 'the rule has a state already')
    assert.equal(await e.claimAlert({ state: 'ok', since: now - 6 }, state('r', { state: 'firing' }), event), null, 'another "ok" than the one that was read')
    const id = await e.claimAlert({ state: 'ok', since: now - 5 }, state('r', { state: 'firing', since: now, value: 0.25 }), event)
    assert.ok(id)
    assert.equal(await e.claimAlert({ state: 'ok', since: now - 5 }, state('r', { state: 'firing', since: now + 1 }), event), null, 'claimed already')
    assert.deepEqual([await e.setAlertNotified(id, 'c', 'b'), await e.setAlertNotified(id, 'c', 'a'), await e.setAlertNotified(id, 'd', 'a'), await e.setAlertNotified(id, 'e')], [false, true, false, true])
    assert.deepEqual((await e.read('alertEvents', { project: 'demo' })).map((x) => [x.id, x.notified]), [[id, 'e']])
    await e.keepAlertStates('demo', ['r'])
  })
})

test('every read gives the same answer from both databases, with the same notes', { skip }, async () => {
  const inputs = await readInputs({ project: 'demo', other: 'other', now, files, requests: async (f, limit) => (await lite.read('requests', { f, q: {}, page: { offset: 0, pageSize: limit, sort: 'time', order: 'desc' } })).items })
  // Before the first roll-up, and after it.
  const n = await compare(inputs, noBytes)
  await both((e) => e.retain(policy({ now })))
  assert.ok(n + await compare(inputs, noBytes) > 240)
  assert.deepEqual(pg.health(), { available: true, since: null, problem: null, waiting: { requests: 0, logRows: 0 }, lost: { requests: 0, logRows: 0 } })
  assert.ok((await pg.read('totals', { f: readFilter(null), r: inputs.totals[3].r })).requests > 100_000)
})

test('every dimension, sort and search', { skip }, async () => {
  const r = parseRange({ range: '30d' }, now), short = parseRange({ range: '24h' }, now)
  const paging = { page: 1, pageSize: 20, offset: 0, sort: 'requests', order: 'desc' as const }, q = { since: now - DAY, until: now }
  const dims = (x: Record<string, string>) => parseDims(x, { instance: true, scope: null })
  const filters = [{ client: 'separe-studio*' }, { tag: 'website.*' }, { status: '404,5xx' }, { type: 'post' }, { 'not.source': 'website' }, { ms: '100..' }, { q: 'slug_%' }, { error: 'internal_error' }, { origin: 'http://localhost:3000' }, { tool: 'query' }, { firewall: 'blocked' }, { cache: 'hit' }]
    .map((x) => { try { return readFilter('demo', dims(x as unknown as Record<string, string>)) } catch (e) { throw new Error(`${JSON.stringify(x)}: ${(e as Error).message}`) } })
  await compare({
    explore: GROUP_DIMS.flatMap((d) => [r, short].map((x) => ({ f: readFilter(d === 'project' ? null : 'demo'), r: x, metrics: [...METRICS], groupBy: [d], paging, seriesLimit: 3 }))),
    facets: GROUP_DIMS.map((dim) => ({ f: readFilter(null), r, dim, limit: 50 })),
    queries: [...QUERY_SORTS.map((sort) => ({ f: readFilter('demo'), r, searchIn: 'text' as const, failing: false, sort, order: 'desc' as const, page: null })),
      ...['_type', '100%', 'POST', "'"].map((search) => ({ f: readFilter(null), r, search, searchIn: 'all' as const, failing: search === 'POST', sort: 'count' as const, order: 'asc' as const, page: { offset: 0, pageSize: 50 } }))],
    requests: [...filters.map((f) => ({ f, q, page: { offset: 0, pageSize: 30, sort: 'time', order: 'desc' as const } })), ...REQUEST_SORTS.flatMap((sort) => (['asc', 'desc'] as const).map((order) => ({ f: readFilter('demo'), q: { failed: true }, page: { offset: 5, pageSize: 40, sort, order } })))],
    totals: filters.flatMap((f) => [r, short].map((x) => ({ f, r: x }))), series: filters.flatMap((f) => [r, short].map((x) => ({ f, r: x }))),
  })
})

test('names of an hour, marks and content days', { skip }, async () => {
  const hour = Math.floor(now / 3600_000) * 3600 - 7200
  const [a, b] = await Promise.all([lite, pg].map((e) => e.known({ hours: [{ project: 'demo', hour }, { project: 'nobody', hour }], days: [{ project: 'demo', day: Math.floor(now / DAY) * 86400 - 86400 }], secret: true })))
  assert.deepEqual([b.hours, b.days], [a.hours, a.days])
  assert.ok(a.hours[0].tag.size > 0 && a.days[0].files.size === 3 && a.days[0].missing.size === 1)
  assert.match(b.secret!, /^[\w-]{32}$/)
  assert.equal((await pg.known({ hours: [], days: [], secret: true })).secret, b.secret)
  await both((e) => e.setMark('x', '1'))
  assert.deepEqual([await pg.mark('x'), await pg.mark('y')], [await lite.mark('x'), await lite.mark('y')])
  await both((e) => e.setContentDay('demo', '2026-01-01', [{ dataset: 'production', documents: 1, assets: 1, assetBytes: 1 }], now))
  await both((e) => e.setContentDay('demo', '2026-01-01', [{ dataset: 'other', documents: 2, assets: 1, assetBytes: 1 }], now))
  await compare({ hasContentDay: [{ project: 'demo', day: '2026-01-01' }], storage: [{ project: 'demo' }] })
})

test('texts and numbers no column takes as they are', { skip }, async () => {
  const long = 'x'.repeat(5000), odd = 'a\u0000b \ud800 é 漢'
  await both((e) => {
    const b = requestBatch('odd', 3, now, { rid: long, tag: odd, client: long, ua: odd, bytes: 9e18, reqBytes: 2 ** 60, params: '{"a":"\\u0000"}' })
    b.raw.push(rawRow('odd', now - 40 * DAY)) // its day has no partition yet
    return e.write(b)
  })
  assert.deepEqual(pg.health().lost, { requests: 0, logRows: 0 })
  const rows = async (e: AnalyticsEngine) => (await e.read('requests', { f: readFilter('odd'), q: {}, page: { offset: 0, pageSize: 10, sort: 'time', order: 'desc' } }))
  const [a, b] = [await rows(lite), await rows(pg)]
  assert.deepEqual([b.total, b.items.length], [4, a.items.length])
  assert.deepEqual([b.items[0].requestId?.length, b.items[0].tag], [a.items[0].requestId?.length, a.items[0].tag])
})

test('retention: the days of each project, the size limit, projects that are gone; then an erase', { skip }, async () => {
  await both(async (e) => {
    for (const p of ['short', 'long', 'none']) for (let d = 0; d < 12; d++) await e.write(requestBatch(p, 100, now - d * DAY - 3600_000))
    await e.retain(policy({ now, requestDays: (p) => ({ short: 1, long: 30, demo: 7, other: 7, odd: 7 } as Record<string, number>)[p] ?? null }))
  })
  const projects = ['short', 'long', 'none', 'demo', 'other', 'odd', 'nobody']
  await compare({ storage: projects.map((project) => ({ project })), log: [null, ...projects].map((project) => ({ project })) }, noBytes)
  assert.equal((await pg.read('storage', { project: 'long' })).rows.requests, 1200)
  assert.equal((await pg.read('storage', { project: 'short' })).rows.requests, 100)
  assert.equal(Object.values((await pg.read('storage', { project: 'none' })).rows).reduce((a, b) => a + b, 0), 0)
  await both((e) => e.erase('long'))
  assert.equal(Object.values((await pg.read('storage', { project: 'long' })).rows).reduce((a, b) => a + b, 0), 0)
  await compare({ storage: projects.map((project) => ({ project })), log: [{ project: null }] }, noBytes)
})
