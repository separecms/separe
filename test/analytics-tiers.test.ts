// TES-508: the day and month rows of the hourly rollups. Reports over long ranges read whole UTC months and days from
// them and only the edge hours from the hourly tables; the results must be the ones the hourly rows give.
//  - tierSpans covers exactly the hours of a range, with whole units between the retention cut and the watermark only;
//  - the dense histogram accumulator gives the strings decode() and encode() give;
//  - parity on random data: a store that rolled up and one that never did answer every rollup read identically, for
//    presets, calendar ranges in time zones with DST and half-hour offsets, random ranges with partial first and last
//    buckets, during a backfill, after late writes into rolled hours, and across the retention cut;
//  - 0.202: the agent (MCP) and firewall counts have day and month rows too, series by whole UTC days read day rows
//    (zones east or west of UTC keep hourly rows: no local day holds a whole UTC day), the step that adds the new rows
//    to a file rolled up before gives the same results, and the overview's top lists from one grouping equal one
//    grouping per dimension.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { CUBE_DIMS, type CubeDim } from '../src/analytics/tiers.ts'
import { newBatch, SEP, type Batch } from '../src/analytics/batch.ts'
import { seriesTiers } from '../src/analytics/store.ts'
import type { Filter, Range } from '../src/analytics/reads.ts'
import { tierSpans } from '../src/analytics/tiers.ts'
import { accAdd, accEncode, decode, encode, histAcc } from '../src/analytics/hist.ts'
import { alignOffset, parseRange, type ResolvedRange } from '../src/analytics/filters.ts'
import { sideDir } from '../src/store/side-migrations.ts'

const HOUR = 3600, DAY = 86400

test('tierSpans: every hour of the range exactly once, whole days and months before the watermark only', () => {
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const base = Date.UTC(2025, 9, 1) / 1000
  for (let i = 0; i < 400; i++) {
    const from = base + Math.floor(rnd() * 420 * DAY) - (i % 3 === 0 ? 0 : Math.floor(rnd() * HOUR))
    const to = from + Math.floor(rnd() * (i % 4 === 0 ? 3 * DAY : 400 * DAY)) + 1
    const until = i % 5 === 0 ? null : Math.floor((from + rnd() * (to - from + 40 * DAY) - 20 * DAY) / HOUR) * HOUR
    const first = i % 7 < 3 ? Math.floor((from + rnd() * (to - from + 40 * DAY) - 20 * DAY) / HOUR) * HOUR : 0 // the retention cut
    const spans = tierSpans(from, to, { from: first, until })
    // the hours the hourly predicate (bucket >= from AND bucket < to) reads
    const want: number[] = []
    for (let h = Math.ceil(from / HOUR) * HOUR; h < to; h += HOUR) want.push(h)
    const got: number[] = []
    for (const s of spans) {
      if (s.tier !== 'hour') {
        assert.ok(until !== null && s.to <= until, 'whole units end before the watermark')
        assert.ok(s.from >= first, 'and start after the retention cut')
        if (s.tier === 'day') assert.ok(s.from % DAY === 0 && s.to % DAY === 0)
        else { const a = new Date(s.from * 1000), b = new Date(s.to * 1000); assert.ok(a.getUTCDate() === 1 && a.getUTCHours() === 0 && b.getUTCDate() === 1 && b.getUTCHours() === 0) }
      }
      for (let h = Math.ceil(s.from / HOUR) * HOUR; h < s.to; h += HOUR) got.push(h)
    }
    assert.deepEqual(got, want, `${from}..${to} until ${until}: ${JSON.stringify(spans)}`)
  }
  // A year before a current watermark: months in the middle, days and hours at the edges.
  const now = Date.UTC(2026, 10, 22, 9, 41, 7) / 1000
  assert.deepEqual(tierSpans(now - 365 * DAY, now, { from: 0, until: Math.floor(now / HOUR) * HOUR }).map((s) => s.tier), ['hour', 'day', 'month', 'day', 'hour'])
  assert.deepEqual(tierSpans(now - 2 * HOUR, now, { from: 0, until: Math.floor(now / HOUR) * HOUR }), [{ tier: 'hour', from: now - 2 * HOUR, to: now }])
})

test('the dense histogram accumulator: the same strings as decode and encode, also for odd input', async () => {
  const slow = (xs: unknown[]) => { const h = new Map(); for (const x of xs) decode(x as string, h); return encode(h) }
  const fast = (xs: unknown[]) => { const a = histAcc(); for (const x of xs) accAdd(a, x); return accEncode(a) }
  const cases: unknown[][] = [[], [''], [null], ['3:1'], ['0:2,5:7,64:1', '5:3,10:1'], ['12:1000000000000', '12:1'], ['3:0,4:2'],
    ['3:1', '99:2'], ['3:1,', '4:1'], ['a:1', '3:1'], ['3:1', '1.5:2'], ['3:-1', '3:4'], [':1', '2:2'], ['2:2', '2'], ['007:3', '7:1']]
  for (const c of cases) assert.equal(fast(c), slow(c), JSON.stringify(c))
  let seed = 3
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  for (let i = 0; i < 200; i++) {
    const xs = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => { const h = new Map<number, number>(); for (let j = 0; j < 1 + rnd() * 8; j++) h.set(Math.floor(rnd() * 65), 1 + Math.floor(rnd() * 500)); return encode(h) })
    assert.equal(fast(xs), slow(xs))
  }
})

// ------------------------------------------------------------------------------------------------ parity on random data
const NOW = Date.UTC(2026, 10, 22, 9, 41, 7, 123) // a Sunday morning, mid-hour
function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) }
const pick = <T>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
const histOf = (r: () => number) => { const h = new Map<number, number>(); for (let j = 0; j < 1 + r() * 5; j++) h.set(Math.floor(r() * 60), 1 + Math.floor(r() * 40)); return h }

/** Random rows in every tiered family for the given hours (epoch seconds), several keys per hour. */
function batchFor(r: () => number, hours: number[]): Batch {
  const b = newBatch()
  for (const bucket of hours) {
    for (let i = 0; i < 1 + Math.floor(r() * 4); i++) {
      const project = pick(r, ['p1', 'p2', 'p3', '']), dataset = pick(r, ['production', 'staging', '']), grp = pick(r, ['query', 'documents', 'mcp']), principal = pick(r, ['anonymous', 'token', 'user'])
      const n = 1 + Math.floor(r() * 50), ms = r() * 40, s4 = Math.floor(r() * n * 0.2), s5 = Math.floor(r() * n * 0.05)
      const add = <T>(m: Map<string, T>, k: (string | number)[], v: T, merge: (a: T, b: T) => void) => { const key = k.join(SEP); const have = m.get(key); if (have) merge(have, v); else m.set(key, v) }
      const sum = (a: any, x: any) => { for (const f of Object.keys(x)) { if (f === 'hist') for (const [hb, hn] of x.hist) a.hist.set(hb, (a.hist.get(hb) ?? 0) + hn); else if (f === 'msMax') a.msMax = Math.max(a.msMax, x.msMax); else if (typeof x[f] === 'number') a[f] += x[f] } }
      add(b.hour, [project, bucket, dataset, grp, principal], { n, s2: n - s4 - s5, s3: 0, s4, s5, msSum: ms * n, msMax: ms * 3, bytes: n * 100, hit: Math.floor(n / 3), miss: Math.floor(n / 4), nm: 1, fwBlock: s4 ? 1 : 0, fwLimit: 0, fwLog: 0, hist: histOf(r) }, sum)
      const method = pick(r, ['GET', 'POST']), route = pick(r, ['/p/:pid/v1/data/query/:dataset', '/v1/projects/:pid', '/mcp'])
      add(b.route, [project, bucket, dataset, method, route, route === '/mcp' ? 'mcp' : 'query'], { n, s4, s5, msSum: ms * n, msMax: ms * 2, bytes: n * 50, hit: 1, miss: 1, hist: histOf(r) }, sum)
      add(b.query, [project, bucket, dataset, pick(r, ['fpa', 'fpb', 'fpc'])], { n, msSum: ms * n, msMax: ms * 2, bytes: n * 10, hit: 1, miss: 2, bypass: 0, errors: s4, hist: histOf(r) }, sum)
      const cube: (string | number)[] = [project, bucket, dataset, grp, principal, pick(r, ['website', 'studio', 'mcp']), pick(r, ['', 'https://a.test', 'https://b.test']), pick(r, ['', 'separe-js', 'curl']),
        pick(r, ['', 'website.home', 'studio.list']), method, route, pick(r, [200, 304, 404, 500]), pick(r, ['', 'hit', 'miss']), pick(r, ['', 'block']), pick(r, ['', 'query']), pick(r, ['', 'token:t1', 'user:u1']), pick(r, ['', 'post', 'page,post'])]
      assert.equal(cube.length, 2 + CUBE_DIMS.length)
      add(b.dimHour!, cube, { n, msSum: ms * n, msMax: ms * 2, bytes: n * 10, hist: histOf(r) }, sum)
      const cred = pick(r, ['agent:a1', 'token:t2'])
      add(b.mcp, [project, bucket, pick(r, ['query', 'get_document']), cred, pick(r, ['ok', 'error', 'denied'])], { credKind: cred.slice(0, cred.indexOf(':')), label: pick(r, [null, cred === 'token:t2' ? 'CI token' : 'Agent one']), n, msSum: ms },
        (a, x) => { a.n += x.n; a.msSum += x.msSum; a.label = x.label ?? a.label })
      add(b.firewall, [project, bucket, 'cms', pick(r, ['block', 'rate_limit']), 'r1'], n, () => {})
    }
  }
  return b
}

/** Hours with data: random ones over 14 months, every hour of the DST days, month and day boundaries. */
function dataHours(r: () => number): number[] {
  const end = Math.floor(NOW / 1000 / HOUR) * HOUR, start = end - 425 * DAY
  const hours = new Set<number>()
  for (let h = start; h <= end; h += HOUR) if (r() < 0.03) hours.add(h)
  for (const d of [Date.UTC(2026, 2, 29), Date.UTC(2026, 9, 25), Date.UTC(2025, 9, 26), Date.UTC(2026, 3, 5), Date.UTC(2026, 9, 4)]) for (let i = -3; i < 27; i++) hours.add(d / 1000 + i * HOUR)
  for (let m = 0; m < 16; m++) { const t = Date.UTC(2025, 8 + m, 1) / 1000; for (const o of [-2, -1, 0, 1]) hours.add(t + o * HOUR) }
  for (let i = 0; i < 6; i++) hours.add(end - i * HOUR)
  return [...hours].filter((h) => h <= end).sort((a, b) => a - b)
}

/** The ranges compared: presets, calendar ranges in several zones, random custom ranges and boundary cases. */
function ranges(r: () => number): Range[] {
  const out: Range[] = []
  for (const range of ['6h', '24h', '7d', '30d', '90d', '1y']) out.push(parseRange({ range }, NOW))
  // The day after a DST change (Europe, North America, Lord Howe's half hour), a first of the month, now.
  const nows = [NOW, Date.UTC(2026, 2, 30, 12), Date.UTC(2026, 10, 2, 3, 30), Date.UTC(2026, 3, 6, 18), Date.UTC(2026, 9, 1, 0, 0, 0, 1)]
  const zones = ['UTC', 'Europe/Bratislava', 'Asia/Kolkata', 'America/St_Johns', 'Australia/Lord_Howe', 'America/Los_Angeles']
  for (const [i, tz] of zones.entries()) {
    for (const [j, now] of nows.entries()) {
      if ((i + j) % 2) continue
      for (const range of ['yesterday', 'thisMonth', 'lastMonth', '1y']) out.push(parseRange({ range, tz, compare: 'previous' }, now))
    }
  }
  const lo = NOW - 430 * DAY * 1000
  for (let i = 0; i < 24; i++) {
    const from = lo + Math.floor(r() * 430 * DAY * 1000)
    out.push({ from, to: Math.min(from + 1 + Math.floor(r() * (i % 3 ? 120 : 400) * DAY * 1000), from + 400 * DAY * 1000) })
  }
  const m = Date.UTC(2026, 4, 1), d = Date.UTC(2026, 6, 14)
  out.push({ from: m, to: Date.UTC(2026, 7, 1) }, { from: m - 1, to: Date.UTC(2026, 7, 1) + 1 }, { from: m + 1, to: Date.UTC(2026, 7, 1) - 1 }, { from: d, to: d + DAY * 1000 }, { from: d + 1800_000, to: d + 3 * DAY * 1000 - 1800_000 },
    { from: NOW - 400 * DAY * 1000, to: NOW }, { from: NOW - 800 * DAY * 1000, to: NOW - 400 * DAY * 1000 })
  return out
}

const FILTERS: Filter[] = [
  { project: null, scope: null }, { project: 'p1', scope: null }, { project: 'p2', scope: ['production'] },
  { project: null, scope: null, dataset: 'staging', group: 'query', actorKind: 'token' },
]
const CUBE_FILTERS: Filter[] = [FILTERS[0], FILTERS[2], { project: null, scope: null, dims: { source: { in: ['website'], not: [] }, status: { in: ['error'], not: [] } } },
  { project: 'p1', scope: null, dims: { tag: { in: ['website.*'], not: [] }, origin: { in: [], not: [''] } } }]

/** The zones of the daily series of a range: its own (UTC for custom ranges) and London (UTC+0 in winter, +1 in summer). */
const seriesZones = (r: Range) => [...new Set([(r as Partial<ResolvedRange>).tz ?? 'UTC', 'Europe/London'])]
const offOf = (r: Range, tz: string, step: number) => alignOffset({ ...r, step, label: 'custom', tz }, step)

/** Every tiered read (and the instance reads that changed plan) of one store, for one range. */
async function reads(s: AnalyticsStore, r: Range) {
  const out: Record<string, unknown> = {}
  // Series by days in the reader's zone: day rows where the days are UTC days, hourly rows otherwise.
  for (const [z, tz] of seriesZones(r).entries()) {
    const off = offOf(r, tz, DAY)
    for (const [i, f] of (z ? FILTERS.slice(0, 1) : FILTERS).entries()) out[`timeseries ${tz} ${i}`] = await s.timeseries(f, r, 'rollup_hour', DAY, off)
    for (const [i, f] of (z ? CUBE_FILTERS.slice(2, 3) : CUBE_FILTERS).entries()) {
      out[`cube series ${tz} ${i}`] = await s.cubeSeries(f, r, 'dim_hour', DAY, off)
      if (i !== 2) continue // one filter with dimensions is enough for the per-group series
      out[`cube group series ${tz} ${i}`] = (await s.cubeGroupSeries(f, r, 'dim_hour', ['source', 'types'], DAY, off)).map((x) => ({ key: x.key, metrics: x.metrics, hist: encode(x.hist), raw: x.raw }))
        .sort((a, b) => JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)))
    }
  }
  for (const [i, f] of FILTERS.slice(0, 1).entries()) {
    out[`mcp daily ${i}`] = await s.mcp(f, r, DAY)
    out[`mcp by bucket ${i}`] = (await s.mcpByBucket(f, r, DAY)).sort((a, b) => a.t - b.t || a.tool.localeCompare(b.tool) || a.credential.localeCompare(b.credential) || a.outcome.localeCompare(b.outcome))
    out[`firewall daily ${i}`] = (await s.firewallSeries(f, r, DAY)).sort((a, b) => a.t - b.t || a.source.localeCompare(b.source) || a.action.localeCompare(b.action))
  }
  for (const [i, f] of FILTERS.entries()) {
    out[`totals ${i}`] = await s.totals(f, r, 'rollup_hour')
    for (const by of ['grp', 'principal', 'dataset', 'project'] as const) out[`breakdown ${by} ${i}`] = await s.breakdown(f, r, 'rollup_hour', by)
    out[`routes ${i}`] = await s.routes(f, r, 'hour')
    out[`queries ${i}`] = (await s.queries(f, r, {}, 'hour')).map((q) => ({ ...q, firstSeen: null, lastSeen: null }))
    out[`mcp ${i}`] = await s.mcp(f, r, 3600)
    out[`firewall ${i}`] = await s.firewall(f, r)
  }
  for (const [i, f] of CUBE_FILTERS.entries()) {
    out[`cube totals ${i}`] = await s.cubeTotals(f, r, 'dim_hour')
    for (const by of [['source'], ['types'], ['project', 'route'], ['origin', 'status']] as const) out[`cube ${by.join(',')} ${i}`] = (await s.cubeGroup(f, r, 'dim_hour', [...by] as any)).map((x) => ({ key: x.key, metrics: x.metrics, hist: encode(x.hist), raw: x.raw }))
    out[`cube top ${i}`] = (await s.cubeGroup(f, r, 'dim_hour', ['client'], { limit: 2 })).map((x) => ({ key: x.key, metrics: x.metrics }))
  }
  return out
}

/** Equal, except for latency sums: a sum of sums of real numbers can differ in the last bit, then by one rounding unit (0.01 ms). */
function same(a: unknown, b: unknown, path: string) {
  if (typeof a === 'number' && typeof b === 'number' && /(avgMs|totalMs|ms_sum|msSum)$/.test(path)) { assert.ok(Math.abs(a - b) <= 0.0100001 + Math.abs(a) * 1e-12, `${path}: ${a} vs ${b}`); return }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    assert.equal(Array.isArray(a), Array.isArray(b), path)
    const ka = Object.keys(a), kb = Object.keys(b)
    assert.deepEqual(ka, kb, path)
    for (const k of ka) same((a as any)[k], (b as any)[k], `${path}.${k}`)
    return
  }
  assert.deepEqual(a, b, path)
}

test('parity: day and month rows give the results of the hourly rows (backfill, late writes, retention cut)', async () => {
  const r = rng(508)
  const tiered = new AnalyticsStore(':memory:'), hourly = new AnalyticsStore(':memory:')
  const hours = dataHours(r)
  for (let i = 0; i < hours.length; i += 400) { const b = batchFor(r, hours.slice(i, i + 400)); tiered.write(b); hourly.write(b) }
  const rs = ranges(r)
  const compare = async (label: string, every = 1) => {
    let n = 0
    for (const [i, range] of rs.entries()) {
      if (i % every) continue
      const parts = (x: Range & { compare?: Range }) => [x, ...(x.compare ? [x.compare] : []), { from: x.from - (x.to - x.from), to: x.from }]
      for (const x of parts(range)) { same(await reads(tiered, x), await reads(hourly, x), `${label} ${new Date(x.from).toISOString()}..${new Date(x.to).toISOString()}`); n++ }
    }
    return n
  }
  assert.equal(hourly.tiersUntil(), null)

  // A backfill in progress: the watermark somewhere in the history.
  assert.equal(tiered.rollUp(NOW, 24 * 100), false)
  assert.ok(tiered.tiersUntil()! < NOW / 1000 - 200 * DAY)
  await compare('backfill', 4)
  while (!tiered.rollUp(NOW)) { /* the rest of the history */ }
  assert.equal(tiered.tiersUntil(), Math.floor(NOW / 1000 / HOUR) * HOUR)
  const rows = (t: string) => Number((tiered.db.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n)
  assert.ok(rows('dim_month') > 0 && rows('dim_day') > rows('dim_month') && rows('rollup_month') > 0 && rows('query_day') > 0 && rows('route_month') > 0)
  const compared = await compare('rolled up')
  assert.ok(compared > 120, `${compared} ranges`)

  // Late writes: hours before the watermark (a late flush, a generated history) add themselves to the day and month rows.
  const late = batchFor(r, [hours[3], hours[Math.floor(hours.length / 2)], Math.floor(NOW / 1000 / HOUR) * HOUR - HOUR, Math.floor(NOW / 1000 / HOUR) * HOUR - 410 * DAY])
  tiered.write(late); hourly.write(late)
  await compare('late writes', 4)

  // Retention: the hourly rows before the cut go, the day and month the cut falls in are read from finer rows.
  const cutOf = (now: number) => Math.ceil((now / 1000 - 400 * DAY) / HOUR) * HOUR
  for (const [i, now] of [NOW + 20 * DAY * 1000, NOW + 20 * DAY * 1000 + 600_000, NOW + 21 * DAY * 1000 + 3 * HOUR * 1000].entries()) {
    if (i === 1) {
      // The same hour of the cut as the last run, but a write of hours just before the cut (in the day and the month
      // the cut falls in) since: the next run removes it again.
      assert.equal(cutOf(now), cutOf(NOW + 20 * DAY * 1000))
      const old = batchFor(r, [cutOf(now) - 5 * HOUR, cutOf(now) - 3 * DAY])
      tiered.write(old); hourly.write(old)
    }
    const opts = { now, rawDays: () => 7, minuteDays: 30, hourDays: 400, minuteStatsHours: 48 }
    tiered.compact(opts); hourly.compact(opts)
    await compare(`compacted at ${new Date(now).toISOString()}`, 4)
  }
  const cut = Math.ceil((NOW / 1000 + 21 * DAY + 3 * HOUR - 400 * DAY) / HOUR) * HOUR
  assert.equal(Number((tiered.db.prepare('SELECT count(*) n FROM rollup_day WHERE bucket < ?').get(Math.floor(cut / DAY) * DAY) as { n: number }).n), 0, 'days before the cut are gone')

  // A project's data goes from every resolution.
  tiered.purge('p1')
  for (const t of ['rollup_day', 'rollup_month', 'dim_day', 'dim_month', 'route_month', 'query_day']) assert.equal(Number((tiered.db.prepare(`SELECT count(*) n FROM ${t} WHERE project = 'p1'`).get() as { n: number }).n), 0, t)
  tiered.close(); hourly.close()
})

test('seriesTiers: day rows only for series whose buckets are whole UTC days', () => {
  assert.equal(seriesTiers(DAY, 0), 'day')
  for (const [step, off] of [[DAY, 3600], [DAY, -5 * 3600], [DAY, 19800], [21600, 0], [3600, 0], [60, 0]]) assert.equal(seriesTiers(step, off), false, `${step} ${off}`)
  // A zone at UTC+0 when the range starts (London in winter) has UTC days, also when the range runs into summer time.
  const winter = parseRange({ range: '1y', tz: 'Europe/London' }, Date.UTC(2026, 11, 14))
  assert.equal(seriesTiers(DAY, alignOffset(winter, DAY)), 'day')
  assert.equal(seriesTiers(DAY, alignOffset(parseRange({ range: '1y', tz: 'Europe/Bratislava' }, Date.UTC(2026, 11, 14)), DAY)), false)
})

test('0.202: the step that adds agent and firewall day and month rows to a rolled-up file gives the hourly results', async () => {
  const r = rng(202)
  const tiered = new AnalyticsStore(':memory:'), hourly = new AnalyticsStore(':memory:')
  const hours = dataHours(r)
  for (let i = 0; i < hours.length; i += 400) { const b = batchFor(r, hours.slice(i, i + 400)); tiered.write(b); hourly.write(b) }
  while (!tiered.rollUp(NOW, 24 * 200)) { /* the history */ }
  // A file rolled up before the step: the agent and firewall rows only per hour; then the step itself.
  const step = readFileSync(join(sideDir('analytics'), '002_agent_firewall_days.sql'), 'utf8')
  const count = (t: string) => Number((tiered.db.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n)
  const before = Object.fromEntries(['mcp_day', 'mcp_month', 'firewall_day', 'firewall_month'].map((t) => [t, tiered.db.prepare(`SELECT * FROM ${t} ORDER BY project, bucket`).all()]))
  for (const t of ['mcp_day', 'mcp_month', 'firewall_day', 'firewall_month']) tiered.db.exec(`DROP TABLE ${t}`)
  tiered.db.exec(step)
  for (const t of ['mcp_day', 'mcp_month', 'firewall_day', 'firewall_month']) {
    assert.ok(count(t) > 0, t)
    assert.deepEqual(tiered.db.prepare(`SELECT * FROM ${t} ORDER BY project, bucket`).all(), before[t], `${t}: the step gives the rows the roll-up gave`)
  }
  for (const range of ranges(r).filter((_, i) => i % 3 === 0)) {
    for (const [i, f] of FILTERS.entries()) {
      for (const step of [3600, DAY]) same(await tiered.mcp(f, range, step), await hourly.mcp(f, range, step), `mcp ${i} ${step} ${range.from}..${range.to}`)
      same(await tiered.firewall(f, range), await hourly.firewall(f, range), `firewall ${i} ${range.from}..${range.to}`)
    }
  }
  // The reads do use the new rows: a changed month row shows in a year's numbers.
  const year = parseRange({ range: '1y' }, NOW)
  const calls = async () => (await tiered.mcp(FILTERS[0], year, DAY)).all.reduce((a: number, x: { n: number }) => a + x.n, 0)
  const blocked = async () => (await tiered.firewall(FILTERS[0], year)).reduce((a, x) => a + x.n, 0)
  const [c0, b0] = [await calls(), await blocked()]
  tiered.db.exec('UPDATE mcp_month SET n = n + 1; UPDATE firewall_month SET n = n + 1')
  assert.ok(await calls() > c0 && await blocked() > b0, 'a year reads month rows')
  // A file that never rolled up gets nothing from the step (its first roll-up starts at its oldest hour).
  hourly.db.exec('DELETE FROM mcp_day; DELETE FROM firewall_day;')
  hourly.db.exec(step.replace(/CREATE TABLE IF NOT EXISTS[^;]+;/g, ''))
  assert.equal(Number((hourly.db.prepare('SELECT count(*) n FROM mcp_day').get() as { n: number }).n), 0)
  tiered.close(); hourly.close()
})

test('the overview top lists: one grouping by every dimension gives what one grouping per dimension gives', async () => {
  const r = rng(77)
  const s = new AnalyticsStore(':memory:')
  const hours = dataHours(r)
  for (let i = 0; i < hours.length; i += 400) s.write(batchFor(r, hours.slice(i, i + 400)))
  while (!s.rollUp(NOW, 24 * 200)) { /* the history */ }
  const lists: { dim: CubeDim; limit?: number }[] = [{ dim: 'source', limit: 8 }, { dim: 'origin', limit: 2 }, { dim: 'client' }, { dim: 'tag', limit: 6 }, { dim: 'types', limit: 2 }, { dim: 'status', limit: 3 }, { dim: 'types' }]
  const out = (x: { key: unknown; metrics: unknown; hist: Map<number, number>; raw: unknown }) => ({ key: x.key, metrics: x.metrics, hist: encode(x.hist), raw: x.raw })
  let n = 0
  for (const range of ranges(r).filter((_, i) => i % 2 === 0)) {
    for (const [i, f] of CUBE_FILTERS.entries()) {
      const each = await s.cubeGroupEach(f, range, 'dim_hour', lists)
      for (const [j, l] of lists.entries()) { same(each[j].map(out), (await s.cubeGroup(f, range, 'dim_hour', [l.dim], { limit: l.limit })).map(out), `${l.dim} ${l.limit} filter ${i} ${range.from}..${range.to}`); n++ }
    }
  }
  assert.ok(n > 300)
  s.close()
})

test('roll-up: a new file starts its watermark at the current hour, one call catches up, nothing to roll is cheap', () => {
  const s = new AnalyticsStore(':memory:')
  assert.equal(s.rollUp(NOW), true)
  assert.equal(s.tiersUntil(), Math.floor(NOW / 1000 / HOUR) * HOUR)
  // The next hour: the hour that ended is rolled up.
  const hour = Math.floor(NOW / 1000 / HOUR) * HOUR
  s.write(batchFor(rng(1), [hour]))
  assert.equal(Number((s.db.prepare('SELECT count(*) n FROM rollup_day').get() as { n: number }).n), 0, 'the current hour is not rolled up yet')
  assert.equal(s.rollUp(NOW + HOUR * 1000), true)
  assert.ok(Number((s.db.prepare('SELECT count(*) n FROM rollup_day').get() as { n: number }).n) > 0)
  assert.equal(s.tiersUntil(), hour + HOUR)
  assert.equal(s.rollUp(NOW + HOUR * 1000), true, 'nothing left')
  s.close()
})

test('a roll-up in steps: late writes between the steps and restarts in the middle give the hourly results', async () => {
  const r = rng(994)
  const dir = mkdtempSync(join(tmpdir(), 'separe-tiers-'))
  const file = join(dir, 'a.db')
  let tiered = new AnalyticsStore(file)
  const hourly = new AnalyticsStore(':memory:')
  try {
    const hours = dataHours(r).filter((_, i) => i % 3 === 0)
    for (let i = 0; i < hours.length; i += 400) { const b = batchFor(r, hours.slice(i, i + 400)); tiered.write(b); hourly.write(b) }
    let steps = 0, restarts = 0
    for (let done = false; !done;) {
      tiered.retention.steps.ms = 0 // the smallest steps
      const work = tiered.retention.rollUp(NOW, 24 * 200)
      for (let x = work.next(); ; x = work.next()) {
        if (x.done) { done = x.value; break }
        steps++
        // Hours the roll-up has passed, the one it is in and hours it has not reached: each late row counts once.
        const late = batchFor(r, [pick(r, hours), pick(r, hours), Math.floor(NOW / 1000 / HOUR) * HOUR])
        tiered.write(late); hourly.write(late)
        if (steps % 25 === 0) { tiered.close(); tiered = new AnalyticsStore(file); restarts++; break }
      }
    }
    assert.ok(steps > 20 && restarts > 3, `${steps} steps, ${restarts} restarts`)
    assert.equal(tiered.retention.cursor(), null)
    for (const range of ranges(r).filter((_, i) => i % 6 === 0)) same(await reads(tiered, range), await reads(hourly, range), `${range.from}..${range.to}`)
  } finally { tiered.close(); hourly.close(); rmSync(dir, { recursive: true, force: true }) }
})
