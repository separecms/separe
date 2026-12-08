// TES-522, the review of feat/views: the bulk layouts' row cap, views whose fields were removed (the rows warn, a
// rename goes through, only new or changed parts are checked), `groq.exact` of
// calendars and maps, the record and chart field lists, and the access paths of the new layouts: a type-scoped reader
// and a public referenced type, private documents (per-document visibility), a dataset-scoped token, and a role that
// writes another type only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
const V = `/v1/projects/${h.pid}/datasets/production/views`
const P = `/p/${h.pid}/v1`
const ref = (id: string) => ({ _type: 'reference', _ref: id })

const event = (extra: Record<string, unknown>[] = []) => ({ name: 'event', type: 'document', perDocumentVisibility: true, fields: [
  { name: 'title', type: 'string' }, { name: 'starts', type: 'date' }, { name: 'place', type: 'geopoint' }, { name: 'kind', type: 'string', options: { list: ['talk', 'party'] } },
  { name: 'host', type: 'reference', to: [{ type: 'person' }, { type: 'org' }], weak: true }, { name: 'price', type: 'number' }, { name: 'notes', type: 'text' },
  { name: 'order', type: 'number' }, { name: 'label', type: 'string', localized: true }, ...extra,
] })
const others = [
  { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'org', type: 'document', perDocumentVisibility: true, fields: [{ name: 'name', type: 'string' }] },
]
const deploy = async (types: unknown[]) => { const r = await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types } } }); assert.equal(r.status, 200, r.text) }
const rows = async (id: string, body: Record<string, unknown>, token?: string) => h.call('POST', `${V}/${id}/rows`, { token, body })

test('setup: events (one private), a public person and a private org', async () => {
  await deploy([event(), ...others])
  const mutations = [
    { createOrReplace: { _id: 'p1', _type: 'person', name: 'Jane Person' } },
    { createOrReplace: { _id: 'o1', _type: 'org', name: 'Hidden Org', _visibility: 'private' } },
    { createOrReplace: { _id: 'e1', _type: 'event', title: 'Pub', starts: '2026-11-03', place: { lat: 1, lng: 2 }, kind: 'talk', host: ref('p1'), price: 1, notes: 'Bring snacks' } },
    { createOrReplace: { _id: 'e2', _type: 'event', title: 'SecretEvent', starts: '2026-11-04', place: { lat: 3, lng: 4 }, kind: 'party', host: ref('o1'), price: 1000, _visibility: 'private' } },
    { createOrReplace: { _id: 'e3', _type: 'event', title: 'Pub2', kind: 'talk', host: ref('o1') } },
  ]
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(m.status, 200, m.text)
})

test('the 1,000-row page of calendars, timelines and maps carries no columns, media or meta; up to 200 rows do', async () => {
  const reader = await h.token(['content:read'])
  const def = { name: 'c', kind: 'calendar', date: 'starts', columns: ['notes', 'price'] }
  const big = await rows('default.event.table', { limit: 1000, view: def, meta: { t: '_type' } }, reader)
  assert.equal(big.status, 200, big.text)
  assert.ok(big.json.rows.length > 0)
  for (const r of big.json.rows) {
    assert.deepEqual(r.values, {}, 'no column values above 200 rows')
    assert.equal(r.meta, undefined)
    assert.ok(r.start && r.title)
  }
  const small = await rows('default.event.table', { limit: 200, view: def }, reader)
  assert.equal(small.json.rows.find((r: any) => r._id === 'e1').values.notes, 'Bring snacks', 'a normal page keeps its columns')
  const table = await rows('default.event.table', { limit: 1000, view: { name: 't', kind: 'table' } }, reader)
  assert.equal(table.status, 400, 'other layouts stay at 200')
})

test('form and chart fields: the same lists as the Studio (no parent, order or icon in record views; no translated field in charts)', async () => {
  const bad = async (body: Record<string, unknown>, path: string, msg: RegExp) => {
    const r = await call('PUT', `${V}/x-bad?dryRun=true`, { body: { type: 'event', name: 'X', ...body } })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.details.path, path)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
  }
  await bad({ kind: 'record', columns: ['order'] }, 'columns[0]', /cannot be filled in a record view/)
  await bad({ kind: 'chart', chart: { by: 'label' } }, 'chart.by', /translated/)
  const ok = await call('PUT', `${V}/x-ok?dryRun=true`, { body: { type: 'event', name: 'X', kind: 'record', columns: ['title', 'kind', 'starts'] } })
  assert.equal(ok.status, 200, ok.text)
})

test('access: a type-scoped reader gets ids, not titles, for a public type it may not read', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['event'], write: null } })
  const r = await rows('default.event.table', { limit: 1, view: { name: 'c', kind: 'chart', chart: { by: 'host' } } }, reader)
  assert.equal(r.status, 200, r.text)
  const labels = r.json.chart.buckets.map((b: any) => b.label)
  assert.ok(labels.includes('p1') && !labels.includes('Jane Person'), JSON.stringify(labels))
})

test('access: private documents are left out of charts, maps and calendars for a reader of every type', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['*'], write: null } })
  const chart = (await rows('default.event.table', { limit: 1, view: { name: 'c', kind: 'chart', chart: { by: 'host', sum: 'price' } } }, reader)).json.chart
  assert.equal(chart.total, 2)
  assert.ok(!chart.buckets.some((b: any) => b.sum >= 1000), 'the private event\'s price is not summed')
  assert.ok(!JSON.stringify(chart).includes('Hidden Org'), 'the private org\'s name is not a label')
  const map = (await rows('default.event.table', { limit: 1000, view: { name: 'm', kind: 'map', geo: 'place' } }, reader)).json
  assert.deepEqual([map.rows.map((x: any) => x._id), map.missing], [['e1'], 1])
  const cal = (await rows('default.event.table', { limit: 1000, view: { name: 'c', kind: 'calendar', date: 'starts' }, range: { from: '2026-11-01', to: '2026-11-30' } }, reader)).json
  assert.deepEqual([cal.rows.map((x: any) => x._id), cal.missing], [['e1'], 1])
})

test('access: a token of one dataset is refused on another dataset\'s rows, with range or chart', async () => {
  assert.ok([200, 201].includes((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status))
  const staging = await h.token(['content:read'], { datasets: ['staging'] })
  const cal = await rows('default.event.table', { limit: 10, view: { name: 'c', kind: 'calendar', date: 'starts' }, range: { from: '2026-11-01', to: '2026-11-30' } }, staging)
  assert.equal(cal.status, 403, cal.text)
  const chart = await rows('default.event.table', { limit: 1, view: { name: 'c', kind: 'chart', chart: { by: 'kind' } } }, staging)
  assert.equal(chart.status, 403, chart.text)
})

test('access: a role that writes another type only cannot move an event\'s date through the actions route', async () => {
  const orgWriter = await h.token(['content:read', 'content:write'], { types: { read: ['*'], write: ['org'] } })
  const r = await h.call('POST', `${P}/data/actions/production`, { token: orgWriter, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'e1', patch: { set: { starts: '2026-11-20' } } }] } })
  assert.equal(r.status, 403, r.text)
  const after = await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id in ["e1", "drafts.e1"]].starts', perspective: 'raw' } })
  assert.deepEqual(after.json.result, ['2026-11-03'])
})

test('a removed field: the rows warn, a rename keeps the unchanged parts, a new missing field is refused', async () => {
  const saved = await call('PUT', `${V}/ev-cal`, { body: { type: 'event', name: 'Cal', kind: 'calendar', date: 'starts', columns: ['notes'], sort: [{ field: 'notes', dir: 'asc' }], filter: [{ field: 'notes', op: 'defined' }] } })
  assert.equal(saved.status, 201, saved.text)
  const chart = await call('PUT', `${V}/ev-chart`, { body: { type: 'event', name: 'Chart', kind: 'chart', chart: { by: 'kind', sum: 'price' } } })
  assert.equal(chart.status, 201, chart.text)
  // The schema loses starts, notes, kind and price.
  await deploy([{ ...event(), fields: event().fields.filter((f) => !['starts', 'notes', 'kind', 'price'].includes(String(f.name))) }, ...others])
  const r = await rows('ev-cal', {})
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.warnings.some((w: string) => /date starts/.test(w)), JSON.stringify(r.json.warnings))
  assert.deepEqual(r.json.rows, [])
  // The Studio renames a view with its stored definition: the unchanged parts are kept as they are.
  const head = await call('PUT', `${V}/ev-cal`, { body: { type: 'event', name: 'Cal renamed', kind: 'calendar', date: 'starts', columns: ['notes'], sort: [{ field: 'notes', dir: 'asc' }], filter: [{ field: 'notes', op: 'defined' }] } })
  assert.equal(head.status, 200, head.text)
  assert.deepEqual([head.json.view.date, head.json.view.name], ['starts', 'Cal renamed'])
  const chartHead = await call('PUT', `${V}/ev-chart`, { body: { type: 'event', name: 'Chart renamed', kind: 'chart', chart: { by: 'kind', sum: 'price' } } })
  assert.equal(chartHead.status, 200, chartHead.text)
  // The database header of the type is saved whatever its views name (test/views-header.test.ts).
  const typeHead = await h.call('PATCH', `/v1/projects/${h.pid}/datasets/production/types/event/header`, { body: { description: 'Still here' } })
  assert.equal(typeHead.status, 200, typeHead.text)
  // A changed part is checked: another missing field is refused.
  const changed = await call('PUT', `${V}/ev-cal`, { body: { type: 'event', name: 'Cal', kind: 'calendar', date: 'gone' } })
  assert.equal(changed.status, 422)
  assert.equal(changed.json.error.details.path, 'date')
  const newCol = await call('PUT', `${V}/ev-cal`, { body: { type: 'event', name: 'Cal', kind: 'calendar', date: 'starts', columns: ['notes', 'gone'] } })
  assert.equal(newCol.status, 422)
  assert.equal(newCol.json.error.details.path, 'columns[1]')
})
