// TES-522, TES-636: the calendar, timeline, map, chart and record layouts of saved views: validation (each
// error names its path and has a hint), the rows each layout reads (a range of days, pins, the chart's grouped numbers,
// `missing` for documents without a date or location), the permission paths (a reader saves only personal views; a
// private type stays 404; a chart never names a document the caller cannot read) and the MCP tools. e2 and e4 are
// drafts: e2's place is an area (GeoJSON), e4's an unusable value.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'
import { chartBuckets, chartValues, pointOf, rowSpan, rangeSpan, overlaps, spanOf } from '../src/views/layouts.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
const V = `/v1/projects/${h.pid}/datasets/production/views`
const P = `/p/${h.pid}/v1`
const ref = (id: string) => ({ _type: 'reference', _ref: id })

const TYPES = [
  { name: 'event', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'starts', type: 'date' }, { name: 'ends', type: 'date' }, { name: 'at', type: 'datetime' },
    { name: 'place', type: 'geopoint' }, { name: 'kind', type: 'string', options: { list: [{ value: 'talk', title: 'Talk' }, { value: 'party', title: 'Party' }, { value: 'trip', title: 'Trip' }] } },
    { name: 'price', type: 'number' }, { name: 'host', type: 'reference', to: [{ type: 'org' }, { type: 'vault' }], weak: true }, { name: 'tags', type: 'array', of: [{ type: 'string' }] },
    { name: 'note', type: 'text', readOnly: true }, { name: 'label', type: 'string', localized: true }, { name: 'when', type: 'date', localized: true },
  ] },
  { name: 'org', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'vault', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }] },
]

test('setup: events with dates, places, kinds and hosts', async () => {
  const r = await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(r.status, 200, r.text)
  const ev = (id: string, x: Record<string, unknown>) => ({ createOrReplace: { _id: id, _type: 'event', ...x } })
  const mutations = [
    { createOrReplace: { _id: 'o1', _type: 'org', name: 'Acme' } },
    { createOrReplace: { _id: 'v1', _type: 'vault', name: 'Secret host' } },
    ev('e1', { title: 'Kickoff', starts: '2026-11-03', ends: '2026-11-05', at: '2026-11-03T09:00:00Z', place: { _type: 'geopoint', lat: 48.14, lng: 17.1 }, kind: 'talk', price: 10, host: ref('o1'), tags: ['a', 'b'] }),
    ev('drafts.e2', { title: 'Party', starts: '2026-11-28', ends: '2026-12-02', at: '2026-11-28T22:30:00Z', place: { type: 'Polygon', coordinates: [[[16, 48], [18, 48], [18, 50], [16, 48]]] }, kind: 'party', price: 5.5, host: ref('v1'), tags: ['a'] }),
    ev('e3', { title: 'Trip', starts: '2026-12-10', kind: 'trip', price: 100, host: ref('o1') }),
    ev('drafts.e4', { title: 'Undated', place: { lat: 'x' } }),
    ev('e5', { title: 'Spans October', starts: '2026-10-20', ends: '2026-11-01', kind: 'talk' }),
  ]
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(m.status, 200, m.text)
})

test('validation: every layout names its path and gives a hint', async () => {
  const bad = async (body: Record<string, unknown>, path: string, msg: RegExp) => {
    const r = await call('PUT', `${V}/x-bad`, { body: { type: 'event', name: 'X', ...body } })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'view_invalid')
    assert.equal(r.json.error.details.path, path)
    assert.ok(r.json.error.hint, `${path} has a hint`)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
  }
  await bad({ kind: 'calendar' }, 'date', /needs date.*Date fields of event: starts, ends, at/)
  await bad({ kind: 'calendar', date: 'title' }, 'date', /"title" is not a date or datetime field/)
  await bad({ kind: 'calendar', date: 'when' }, 'date', /translated per language/)
  await bad({ kind: 'calendar', date: 'nope' }, 'date', /no top-level field "nope"/)
  await bad({ kind: 'timeline', date: '_createdAt' }, 'date', /no top-level field "_createdAt"/)
  await bad({ kind: 'timeline', date: 'starts', endDate: 'starts' }, 'endDate', /another field/)
  await bad({ kind: 'table', date: 'starts' }, 'date', /date applies to calendar and timeline views/)
  await bad({ kind: 'calendar', date: 'starts', endDate: 'ends' }, 'endDate', /endDate applies to timeline views/)
  await bad({ kind: 'map' }, 'geo', /needs geo.*Geopoint fields of event: place/)
  await bad({ kind: 'map', geo: 'title' }, 'geo', /not a geopoint field/)
  await bad({ kind: 'list', geo: 'place' }, 'geo', /geo applies to map views/)
  await bad({ kind: 'chart' }, 'chart', /needs chart/)
  await bad({ kind: 'chart', chart: { by: 'place' } }, 'chart.by', /cannot group by "place"/)
  await bad({ kind: 'chart', chart: { by: 'price' } }, 'chart.by', /cannot group by "price" \(number\)/)
  await bad({ kind: 'chart', chart: { by: 'kind', sum: 'title' } }, 'chart.sum', /not a number field/)
  await bad({ kind: 'chart', chart: { by: 'kind', type: 'pie' } }, 'chart.type', /bar, line/)
  await bad({ kind: 'chart', chart: { by: 'kind', colour: 'red' } }, 'chart.colour', /Unknown chart key/)
  await bad({ kind: 'table', chart: { by: 'kind' } }, 'chart', /chart applies to chart views/)
  await bad({ kind: 'record', columns: ['note'] }, 'columns[0]', /read-only/)
  await bad({ kind: 'record', columns: ['_updatedAt'] }, 'columns[0]', /not a field of event/)
  // TES-522 (0.77): the header belongs to the type (test/views-header.test.ts); a view refuses it with the new place.
  await bad({ header: { description: 'x' } }, 'header', /belongs to the type.*types\/<type>\/header/)
})

test('views of every layout are saved and read back with their keys; dry runs store nothing', async () => {
  const put = async (id: string, body: Record<string, unknown>) => {
    const r = await call('PUT', `${V}/${id}`, { body: { type: 'event', ...body } })
    assert.equal(r.status, 201, r.text)
    return r.json.view
  }
  assert.deepEqual((await put('ev-cal', { name: 'Calendar', kind: 'calendar', date: 'starts', columns: ['kind'] })).date, 'starts')
  const tl = await put('ev-tl', { name: 'Timeline', kind: 'timeline', date: 'starts', endDate: 'ends' })
  assert.deepEqual([tl.kind, tl.date, tl.endDate], ['timeline', 'starts', 'ends'])
  assert.equal((await put('ev-map', { name: 'Map', kind: 'map', geo: 'place' })).geo, 'place')
  assert.deepEqual((await put('ev-chart', { name: 'Chart', kind: 'chart', chart: { by: 'kind', type: 'bar' } })).chart, { by: 'kind' }, 'bar is the default and not stored')
  assert.deepEqual((await put('ev-record', { name: 'Record', kind: 'record', columns: ['starts', 'kind'] })).columns, ['starts', 'kind'])
  const dry = await call('PUT', `${V}/ev-dry?dryRun=true`, { body: { type: 'event', name: 'Dry', kind: 'calendar', date: '_createdAt' } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.view.date, '_createdAt')
  const listed = (await call('GET', `${V}?type=event`)).json.views.map((v: any) => v.id)
  assert.ok(!listed.includes('ev-dry'))
})

const rows = async (id: string, body: Record<string, unknown> = {}, token?: string) => {
  const r = await h.call('POST', `${V}/${id}/rows`, { token, body: { limit: 100, ...body } })
  assert.equal(r.status, 200, r.text)
  return r.json
}

test('calendar rows: documents with a date, in a range of days; missing counts the undated ones', async () => {
  const all = await rows('ev-cal')
  assert.equal(all.missing, 1, 'e4 has no date')
  assert.equal(all.groq.exact, false, 'documents without a date are left out after the query')
  assert.equal((await rows('default.event.table')).groq.exact, true, 'a table is exactly its query')
  assert.deepEqual(all.rows.map((r: any) => r._id).sort(), ['e1', 'e2', 'e3', 'e5'])
  assert.equal(all.rows.find((r: any) => r._id === 'e1').start, '2026-11-03')
  const nov = await rows('ev-cal', { range: { from: '2026-11-01', to: '2026-11-30' } })
  assert.deepEqual(nov.rows.map((r: any) => r._id).sort(), ['e1', 'e2'])
  assert.equal(nov.total, 2)
  assert.equal(nov.groq.exact, false, 'the range is applied after the query')
  assert.match(nov.groq.query, /defined\(starts\)/)
  // A datetime field: 22:30 UTC on the 28th is the 29th in Tokyo.
  const at = await rows('ev-cal', { view: { name: 'At', kind: 'calendar', date: 'at' }, range: { from: '2026-11-29', to: '2026-11-29', tz: 'Asia/Tokyo' } })
  assert.deepEqual(at.rows.map((r: any) => r._id), ['e2'])
  const utc = await rows('ev-cal', { view: { name: 'At', kind: 'calendar', date: 'at' }, range: { from: '2026-11-29', to: '2026-11-29', tz: 'UTC' } })
  assert.deepEqual(utc.rows, [])
  // A built-in date works on a calendar.
  assert.equal((await rows('ev-cal', { view: { name: 'Created', kind: 'calendar', date: '_createdAt' } })).missing, 0)
  // Up to 1000 rows a page for the bulk layouts; 200 for the others.
  assert.equal((await h.call('POST', `${V}/ev-cal/rows`, { body: { limit: 1000 } })).status, 200)
  const tooMany = await h.call('POST', `${V}/default.event.table/rows`, { body: { limit: 1000 } })
  assert.equal(tooMany.status, 400)
  assert.match(tooMany.json.error.hint, /calendar, timeline and map views take up to 1000/)
})

test('range: checked with a hint', async () => {
  const bad = async (id: string, range: unknown, msg: RegExp) => {
    const r = await h.call('POST', `${V}/${id}/rows`, { body: { range } })
    assert.equal(r.status, 400, r.text)
    assert.match(r.json.error.message, msg)
    assert.match(r.json.error.hint, /range: \{ "from"/)
  }
  await bad('ev-cal', { from: '2026-11-01' }, /must be days/)
  await bad('ev-cal', { from: '2026-11-30', to: '2026-11-01' }, /before range.from/)
  await bad('ev-cal', { from: '2025-01-01', to: '2026-12-31' }, /at most 400/)
  await bad('ev-cal', { from: '2026-11-01', to: '2026-11-02', tz: 'Mars/Olympus' }, /IANA time zone/)
  await bad('ev-map', { from: '2026-11-01', to: '2026-11-02' }, /applies to calendar and timeline views/)
})

test('timeline rows: bars that overlap the range, from start to end', async () => {
  const nov = await rows('ev-tl', { range: { from: '2026-11-01', to: '2026-11-30' } })
  // e5 runs from October into 1 November, e2 from 28 November into December; e3 is in December only.
  assert.deepEqual(nov.rows.map((r: any) => r._id).sort(), ['e1', 'e2', 'e5'])
  const e2 = nov.rows.find((r: any) => r._id === 'e2')
  assert.deepEqual([e2.start, e2.end], ['2026-11-28', '2026-12-02'])
  const dec = await rows('ev-tl', { range: { from: '2026-12-03', to: '2026-12-31' } })
  assert.deepEqual(dec.rows.map((r: any) => r._id), ['e3'], 'a bar without an end is one day long')
  assert.equal(dec.rows[0].end, null)
})

test('map rows: pins of points and the middle of other shapes; missing counts the rest', async () => {
  const r = await rows('ev-map')
  assert.deepEqual(r.rows.map((x: any) => [x._id, x.point]).sort(), [['e1', { lat: 48.14, lng: 17.1 }], ['e2', { lat: 49, lng: 17 }]])
  assert.equal(r.missing, 3, 'e3 and e5 have no place, e4 an unusable one')
  assert.equal(r.total, 2)
  assert.equal(r.groq.exact, false, 'documents without a place are left out after the query')
})

test('chart: counts and sums by a select, a reference (private titles stay hidden), a list, a month and the status', async () => {
  const kind = (await rows('ev-chart', { limit: 1 })).chart
  assert.deepEqual(kind.buckets.map((b: any) => [b.value, b.label, b.count]), [['talk', 'Talk', 2], ['party', 'Party', 1], ['trip', 'Trip', 1], [null, 'No value', 1]])
  assert.equal(kind.total, 5)
  assert.equal(kind.measure, 'count')
  const sum = (await rows('ev-chart', { limit: 1, view: { name: 'S', kind: 'chart', chart: { by: 'kind', sum: 'price', type: 'line' } } })).chart
  assert.deepEqual(sum.buckets.map((b: any) => [b.value, b.sum]), [['talk', 10], ['party', 5.5], ['trip', 100], [null, 0]])
  assert.deepEqual([sum.measure, sum.sum, sum.type], ['sum', 'price', 'line'])
  // References: titles the caller may read; a private type's document keeps its id for a reader without access.
  const host = { name: 'H', kind: 'chart', chart: { by: 'host' } }
  const owner = (await rows('ev-chart', { limit: 1, view: host })).chart.buckets.map((b: any) => [b.value, b.label, b.count])
  assert.deepEqual(owner, [['o1', 'Acme', 2], ['v1', 'Secret host', 1], [null, 'No value', 2]])
  const reader = await h.token(['content:read'], { types: { read: ['event', 'org'], write: null } })
  const seen = (await rows('ev-chart', { limit: 1, view: host }, reader)).chart.buckets.map((b: any) => b.label)
  assert.deepEqual(seen, ['Acme', 'v1', 'No value'])
  assert.ok(!JSON.stringify(seen).includes('Secret'))
  const tags = (await rows('ev-chart', { limit: 1, view: { name: 'T', kind: 'chart', chart: { by: 'tags' } } })).chart.buckets.map((b: any) => [b.value, b.count])
  assert.deepEqual(tags, [['a', 2], ['b', 1], [null, 3]])
  const months = (await rows('ev-chart', { limit: 1, view: { name: 'M', kind: 'chart', chart: { by: 'starts' } } })).chart.buckets.map((b: any) => [b.value, b.label, b.count])
  assert.deepEqual(months, [['2026-10', 'Oct 2026', 1], ['2026-11', 'Nov 2026', 2], ['2026-12', 'Dec 2026', 1], [null, 'No value', 1]])
  const status = (await rows('ev-chart', { limit: 1, view: { name: 'St', kind: 'chart', chart: { by: 'status' } } })).chart.buckets.map((b: any) => [b.value, b.count])
  assert.deepEqual(status, [['draft', 2], ['changed', 0], ['published', 3]])
  // The view's filters apply to the chart.
  const filtered = (await rows('ev-chart', { limit: 1, view: { name: 'F', kind: 'chart', chart: { by: 'kind' }, filter: [{ field: 'price', op: '>', value: 6 }] } })).chart
  assert.deepEqual(filtered.buckets.filter((b: any) => b.count).map((b: any) => b.value), ['talk', 'trip'])
})

test('access: a reader saves only personal layouts; a private type stays 404; a writer saves shared ones', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['event', 'org'], write: null } })
  const shared = await call('PUT', `${V}/r-cal`, { token: reader, body: { type: 'event', name: 'Cal', kind: 'calendar', date: 'starts' } })
  assert.equal(shared.status, 403, shared.text)
  const mine = await call('PUT', `${V}/r-cal`, { token: reader, body: { type: 'event', name: 'Cal', kind: 'calendar', date: 'starts', personal: true } })
  assert.equal(mine.status, 201, mine.text)
  const form = await call('PUT', `${V}/r-record`, { token: reader, body: { type: 'event', name: 'Record', kind: 'record', columns: ['starts'], personal: true } })
  assert.equal(form.status, 201, 'a reader may keep a personal record view; creating documents still needs content:write')
  const create = await h.call('POST', `${P}/data/actions/production`, { token: reader, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'r1', attributes: { _type: 'event', title: 'No' } }] } })
  assert.equal(create.status, 403, create.text)
  const hidden = await call('PUT', `${V}/r-vault`, { token: reader, body: { type: 'vault', name: 'V', kind: 'chart', chart: { by: 'name' }, personal: true } })
  assert.equal(hidden.status, 404)
  const rowsOfHidden = await h.call('POST', `${V}/default.vault.table/rows`, { token: reader, body: { view: { name: 'M', kind: 'chart', chart: { by: 'name' } } } })
  assert.equal(rowsOfHidden.status, 404)
})

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: upsert_view takes the new layouts; query_view takes range and returns the chart', async () => {
  const admin = await h.token(['admin'])
  const tools = (await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list' } })).json.result.tools as any[]
  const upsert = tools.find((t) => t.name === 'upsert_view')
  for (const k of ['date', 'endDate', 'geo', 'chart']) assert.ok(upsert.inputSchema.properties[k], k)
  assert.equal(upsert.inputSchema.properties.header, undefined, 'the header is the type\'s (its own route)')
  assert.match(upsert.description, /calendar \(date\), timeline \(date, endDate\), map \(geo\), chart/)
  assert.match(upsert.description, /read_docs \{ "path": "guides\/notion-style-pages\/database-views\.md" \}/, '0.121 (SIZE-2): the manual is a docs page')
  assert.ok(JSON.stringify(upsert).length <= 3500, `upsert_view is at most 3,500 characters (${JSON.stringify(upsert).length})`)
  const query = tools.find((t) => t.name === 'query_view')
  assert.ok(query.inputSchema.properties.range)
  assert.match(query.description, /charts answer chart \{ buckets, total \}/)
  assert.ok(JSON.stringify(query).length <= 3500, `query_view is at most 3,500 characters (${JSON.stringify(query).length})`)

  const writer = await h.token(['content:read', 'content:write'])
  const dry = await mcp(writer, 'upsert_view', { id: 'agent-tl', type: 'event', name: 'Agent timeline', layout: 'timeline', date: 'starts', endDate: 'ends', dryRun: true })
  assert.ok(!dry.isError, dry.text)
  const bad = await mcp(writer, 'upsert_view', { id: 'agent-map', type: 'event', name: 'M', layout: 'map', geo: 'title' })
  assert.ok(bad.isError)
  assert.match(bad.text, /view_invalid/)
  const chart = await mcp(writer, 'upsert_view', { id: 'agent-chart', type: 'event', name: 'By kind', layout: 'chart', chart: { by: 'kind', sum: 'price' } })
  assert.ok(!chart.isError, chart.text)
  assert.equal(chart.json.view.header, undefined)
  const q = await mcp(writer, 'query_view', { id: 'agent-chart', limit: 1 })
  assert.ok(!q.isError, q.text)
  assert.equal(q.json.chart.buckets[2].sum, 100)
  const cal = await mcp(writer, 'query_view', { id: 'ev-cal', range: { from: '2026-12-01', to: '2026-12-31' } })
  assert.ok(!cal.isError, cal.text)
  assert.deepEqual(cal.json.rows.map((r: any) => r._id), ['e3'])
  const reader = await h.token(['content:read'])
  const denied = await mcp(reader, 'upsert_view', { id: 'r-chart', type: 'event', name: 'R', layout: 'chart', chart: { by: 'kind' } })
  assert.ok(denied.isError)
  assert.match(denied.text, /forbidden|content:write/)
})

test('CSV export (and the calendar module\'s view filter) read every document a view matches, whatever its layout', async () => {
  const map = await h.call('POST', `${V}/ev-map/export`, { body: {} })
  assert.equal(map.status, 200, map.text)
  for (const title of ['Kickoff', 'Trip', 'Undated', 'Spans October']) assert.ok(map.text.includes(title), `${title} is in the CSV of the map view`)
  const cal = await h.call('POST', `${V}/ev-cal/export`, { body: {} })
  assert.ok(cal.text.includes('Undated'), 'a calendar view exports its undated documents too')
})

test('chart by month: the buckets always add up to total (a typo year, a year before 1000, a long span)', () => {
  const sum = (docs: { values: unknown[] }[]) => chartBuckets(docs, { kind: 'month', sum: false }).buckets.reduce((n, b) => n + b.count, 0)
  const typo = [chartValues('1926-11-03', 'month', 'UTC'), chartValues('2026-11-03', 'month', 'UTC'), chartValues('2026-11-04', 'month', 'UTC')].map((values) => ({ values }))
  assert.equal(sum(typo), 3, 'a century apart: no month is dropped')
  const unfilled = chartBuckets(typo, { kind: 'month', sum: false }).buckets
  assert.deepEqual(unfilled.map((b) => b.value), ['1926-11', '2026-11'], 'more than 240 months apart: the data months only, in order')
  const early = [chartValues('0202-05-01', 'month', 'UTC'), chartValues('0202-12-01', 'month', 'UTC'), chartValues('0203-02-01', 'month', 'UTC')].map((values) => ({ values }))
  const b = chartBuckets(early, { kind: 'month', sum: false }).buckets
  assert.equal(sum(early), 3)
  assert.deepEqual(b.map((x) => x.value), ['0202-05', '0202-06', '0202-07', '0202-08', '0202-09', '0202-10', '0202-11', '0202-12', '0203-01', '0203-02'], 'years keep four digits')
  const near = [{ values: ['2006-01'] }, { values: ['2025-12'] }]
  assert.equal(chartBuckets(near, { kind: 'month', sum: false }).buckets.length, 240, '240 months are filled')
})

test('layouts.ts: spans, ranges, pins and buckets', () => {
  const tz = 'Europe/Bratislava'
  assert.deepEqual(spanOf('2026-11-03', 'date', 'UTC'), [Date.parse('2026-11-03T00:00:00Z'), Date.parse('2026-11-04T00:00:00Z')])
  assert.equal(spanOf('nope', 'date', 'UTC'), null)
  assert.equal(spanOf(12, 'datetime', 'UTC'), null)
  const s = rowSpan('2026-11-03', '2026-11-01', { start: 'date', end: 'date' }, tz)!
  assert.equal(s[1] - s[0], 86_400_000, 'an end before the start gives a one-day bar')
  assert.ok(overlaps(rowSpan('2026-11-30T23:30:00Z', null, { start: 'datetime' }, tz)!, rangeSpan('2026-12-01', '2026-12-01', tz)), '23:30 UTC is 00:30 in Bratislava')
  assert.deepEqual(pointOf({ lat: 1, lng: 2 }), { lat: 1, lng: 2 })
  assert.equal(pointOf({ lat: 100, lng: 2 }), null)
  assert.deepEqual(pointOf({ type: 'LineString', coordinates: [[0, 0], [2, 4]] }), { lat: 2, lng: 1 })
  assert.deepEqual(chartValues('2026-11-30T23:30:00Z', 'month', tz), ['2026-12'])
  assert.deepEqual(chartValues([{ _ref: 'drafts.a' }, { _ref: 'a' }], 'references', tz), ['a'])
  const months = chartBuckets([{ values: ['2026-01'] }, { values: ['2026-04'] }], { kind: 'month', sum: false }).buckets.map((b) => b.value)
  assert.deepEqual(months, ['2026-01', '2026-02', '2026-03', '2026-04'], 'empty months between')
  const many = chartBuckets(Array.from({ length: 60 }, (_, i) => ({ values: [`v${i}`] })), { kind: 'value', sum: false })
  assert.equal(many.buckets.length, 50)
  assert.equal(many.other, 11)
  assert.match(many.buckets[49].label, /Other \(11\)/)
})

test('TES-636: migration 021 moves saved views of the form layout to the record layout', async () => {
  const { migrationSql } = await import('./engines.ts')
  const r = await call('PUT', `${V}/ev-old-form`, { body: { type: 'event', name: 'Old form', kind: 'record', columns: ['starts'] } })
  assert.equal(r.status, 201, r.text)
  const db = h.app.admin.db
  db.prepare("UPDATE saved_views SET layout = 'form' WHERE kind = 'documents' AND id = 'ev-old-form'").run()
  db.exec(migrationSql(h.app.database, '021_record_layout.sql'))
  assert.equal((db.prepare("SELECT layout FROM saved_views WHERE kind = 'documents' AND id = 'ev-old-form'").get() as { layout: string }).layout, 'record')
  const list = await call('GET', `${V}?type=event`)
  assert.equal(list.json.views.find((v: { id: string }) => v.id === 'ev-old-form')?.kind, 'record', list.text)
})
