// TES-517 (B17): the one filter grammar (src/lib/filters.ts) and its two users. Analytics and the activity log parse
// the same query shape, build SQL and a row predicate from the same parsed filters, and their MCP tools map
// { filters, exclude } to the same parameters.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NONE, filterParams, filtersMatch, filtersOut, filtersSql, inRange, invalidFilterValue, numRange, parseCompare, parseFilters, parseTime, rangeSql, usedDims, type FilterGrammar } from '../src/lib/filters.ts'
import { parseDims, dimSql, rowMatches, filtersOut as analyticsOut, parseRange } from '../src/analytics/filters.ts'
import { parseActivityDims, dimsSql, dimsOut, eventMatches, parsePeriod } from '../src/activity/filters.ts'
import type { ActivityEvent } from '../src/activity/types.ts'

const DIMS = ['kind', 'tag', 'q'] as const
const grammar: FilterGrammar<typeof DIMS[number]> = {
  dims: DIMS,
  check: (dim, v) => { if (dim === 'kind' && v !== NONE && !['a', 'b', 'c'].includes(v)) throw invalidFilterValue(dim, v, 'kind is a, b or c'); return v },
  expand: (dim, v) => (dim === 'kind' && v === 'ab' ? ['a', 'b'] : [v]),
}
const code = (fn: () => unknown) => { try { fn() } catch (e) { return (e as { code?: string; status?: number }) } return null }

test('grammar: comma lists, not., (none), text, groups; other parameters are left alone', () => {
  const f = parseFilters({ kind: 'a, b,a', 'not.tag': 'x', q: 'one, two', page: '2', range: '7d', tag: '' }, grammar)
  assert.deepEqual(f, { kind: { in: ['a', 'b'], not: [] }, tag: { in: [], not: ['x'] }, q: { in: ['one, two'], not: [] } })
  assert.deepEqual(usedDims(f), ['kind', 'tag', 'q'])
  assert.deepEqual(filtersOut(f, DIMS), { kind: ['a', 'b'], 'not.tag': ['x'], q: ['one, two'] })
  assert.deepEqual(parseFilters({ kind: 'ab,(none)' }, grammar).kind, { in: ['a', 'b', NONE], not: [] })
  assert.deepEqual(parseFilters({ page: '2' }, grammar), {})
})

test('grammar: unknown not. dimensions, excluded text, invalid values, too many and too long values are 400 with a hint', () => {
  for (const q of [{ 'not.colour': 'red' }, { 'not.q': 'text' }, { kind: 'z' }, { tag: Array.from({ length: 51 }, (_, i) => `t${i}`).join(',') }, { tag: 'x'.repeat(301) }] as Record<string, string>[]) {
    const e = code(() => parseFilters(q, grammar))
    assert.equal(e?.status, 400, JSON.stringify(q).slice(0, 60))
    assert.equal(e?.code, 'bad_request')
  }
  assert.match((code(() => parseFilters({ 'not.colour': 'red' }, grammar)) as any).hint, /kind, tag, q/)
})

test('SQL: OR within a dimension, AND across, exclusions keep rows whose column is NULL, skipped dimensions are named', () => {
  const f = parseFilters({ kind: 'a,(none)', 'not.tag': 'x,(none)', q: 'text' }, grammar)
  const r = filtersSql(f, DIMS, (dim) => (dim === 'q' ? undefined : { col: `c_${dim}` }), { nullable: true })
  assert.deepEqual(r.w, ["(c_kind = ? OR (c_kind IS NULL OR c_kind = ''))", "NOT ((c_tag IS NOT NULL AND c_tag = ?) OR (c_tag IS NULL OR c_tag = ''))"])
  assert.deepEqual(r.a, ['a', 'x'])
  assert.deepEqual(r.skipped, ['q'])
  const flat = filtersSql(f, DIMS, (dim) => ({ col: dim, term: (x) => (dim === 'q' ? { sql: 'text LIKE ?', args: [`%${x}%`], nullSafe: true } : undefined) }), { nullable: false })
  assert.deepEqual(flat.w, ["(kind = ? OR kind = '')", "NOT (tag = ? OR tag = '')", '(text LIKE ?)'])
  assert.deepEqual(flat.a, ['a', 'x', '%text%'])
})

test('predicate: the same filters over a row', () => {
  const f = parseFilters({ kind: 'a,b', 'not.tag': 'x' }, grammar)
  const row = (r: Record<string, string>) => filtersMatch(f, (dim, x) => r[dim] === x)
  assert.ok(row({ kind: 'a', tag: 'y' }))
  assert.ok(!row({ kind: 'c', tag: 'y' }))
  assert.ok(!row({ kind: 'a', tag: 'x' }))
})

test('period: times and compare periods', () => {
  assert.equal(parseTime('1700000000000', 'from'), 1700000000000)
  assert.equal(parseTime('2026-05-01T00:00:00Z', 'from'), Date.UTC(2026, 4, 1))
  assert.equal(code(() => parseTime('yesterday-ish', 'from'))?.status, 400)
  assert.deepEqual(parseCompare({ compare: 'previous' }, 2000, 3000), { from: 1000, to: 2000, label: 'previous' })
  assert.equal(parseCompare({ compare: 'yearAgo' }, Date.UTC(2026, 4, 1), Date.UTC(2026, 4, 2))!.from, Date.UTC(2025, 4, 1))
  assert.deepEqual(parseCompare({ compareFrom: '1000', compareTo: '2000' }, null, 3000), { from: 1000, to: 2000, label: 'custom' })
  assert.equal(parseCompare({}, 1, 2), undefined)
  for (const q of [{ compare: 'lastWeek' }, { compareFrom: '1000' }, { compareFrom: '2000', compareTo: '1000' }] as Record<string, string>[]) assert.equal(code(() => parseCompare(q, 1, 2))?.status, 400)
  assert.equal(code(() => parseCompare({ compare: 'previous' }, null, 2))?.status, 400, 'the whole log has nothing to compare with')
})

test('agents: { filters, exclude } become the same parameters', () => {
  assert.deepEqual(filterParams({ filters: { kind: ['a', 'b'], tag: 'x', q: '' }, exclude: { tag: 'y' } }, DIMS), { kind: 'a,b', tag: 'x', 'not.tag': 'y' })
  assert.equal(code(() => filterParams({ filters: { colour: 'red' } }, DIMS))?.status, 400)
})

test('analytics and the activity log speak the grammar: one query shape, the same errors', () => {
  const an = parseDims({ source: 'website,server', 'not.tag': 'studio.*', status: '5xx', q: 'a, b' }, { instance: false, scope: null })
  const ac = parseActivityDims({ via: 'mcp,api', 'not.action': 'document.*', outcome: 'denied', q: 'a, b' }, { level: 'project' })
  assert.deepEqual(analyticsOut(an), { source: ['website', 'server'], 'not.tag': ['studio.*'], status: ['5xx'], q: ['a, b'] })
  assert.deepEqual(dimsOut(ac), { via: ['mcp', 'api'], 'not.action': ['document.*'], outcome: ['denied'], q: ['a, b'] })
  for (const bad of [{ 'not.colour': 'red' }, { 'not.q': 'x' }] as Record<string, string>[]) {
    const a = code(() => parseDims(bad, { instance: false, scope: null })), b = code(() => parseActivityDims(bad, { level: 'project' }))
    assert.equal(a?.code, 'bad_request'); assert.equal(b?.code, 'bad_request')
    assert.equal((a as any).message, (b as any).message)
  }
  // Exclusions keep rows without a value, in both.
  const asql = dimSql(parseDims({ 'not.tag': 'studio.*', 'not.origin': 'https://a.example' }, { instance: false, scope: null }), { tag: 'tag', origin: 'origin' }, true)
  assert.deepEqual(asql.w, ["NOT ((tag IS NOT NULL AND tag LIKE ? ESCAPE '\\'))", 'NOT ((origin IS NOT NULL AND origin = ?))'])
  const csql = dimsSql(parseActivityDims({ 'not.action': 'document.*', 'not.actorKind': 'plugin' }, { level: 'project' }))
  assert.deepEqual(csql.w, ["NOT (coalesce(via, '') = ?)","NOT ((action IS NOT NULL AND (action = ? OR action LIKE ? ESCAPE '\\')))"])
  assert.ok(rowMatches({ tag: null, source: 'website', status: 200 }, parseDims({ 'not.tag': 'studio.*' }, { instance: false, scope: null })))
  const e = { action: 'schema.saved', actor: { kind: 'user', id: 'usr_1', label: 'A' }, target: { type: null, id: null, label: null }, via: 'studio' } as unknown as ActivityEvent
  assert.ok(eventMatches(e, parseActivityDims({ 'not.action': 'document.*', via: 'studio' }, { level: 'project' })))
  // The same compare periods.
  const now = Date.UTC(2026, 4, 10)
  const r = parseRange({ range: '7d', compare: 'previous' }, now), p = parsePeriod({ range: '7d', compare: 'previous' }, now)
  assert.equal(new Date(r.compare!.from).toISOString(), p.compare!.from)
  assert.equal(new Date(r.compare!.to).toISOString(), p.compare!.to)
})

test('number ranges: a..b with either end open, both ends included, the same in SQL and as a predicate', () => {
  assert.deepEqual(numRange('200..'), { min: 200, max: null })
  assert.deepEqual(numRange('..50'), { min: null, max: 50 })
  assert.deepEqual(numRange('100..500'), { min: 100, max: 500 })
  assert.deepEqual(numRange('0.5..1.5'), { min: 0.5, max: 1.5 })
  for (const bad of ['200', '..', '500..100', 'a..b', '-1..', '1...2', '']) assert.equal(numRange(bad), null, bad)
  assert.deepEqual(rangeSql('ms', numRange('100..500')!), { sql: '(ms >= ? AND ms <= ?)', args: [100, 500], nullSafe: true })
  assert.deepEqual(rangeSql('ms', numRange('..50')!), { sql: '(ms <= ?)', args: [50], nullSafe: true })
  assert.ok(inRange(100, numRange('100..500')!) && inRange(500, numRange('100..500')!) && !inRange(501, numRange('100..500')!) && !inRange(null, numRange('0..')!))
  // The analytics request log's ms: SQL and the predicate agree; a plain number is no range (400 with the range hint).
  const d = parseDims({ ms: '..10,200..', 'not.ms': '1000..' }, { instance: false, scope: null })
  const s = dimSql(d, { ms: 'ms' }, true)
  assert.deepEqual(s.w, ['((ms <= ?) OR (ms >= ?))', 'NOT ((ms >= ?))'])
  assert.deepEqual(s.a, [10, 200, 1000])
  for (const [ms, ok] of [[5, true], [50, false], [300, true], [1500, false]] as const) assert.equal(rowMatches({ ms }, d), ok, String(ms))
  const e = code(() => parseDims({ ms: '200' }, { instance: false, scope: null }))
  assert.equal(e?.status, 400)
  assert.match((e as { hint?: string }).hint ?? '', /ms=200\.\./)
})
