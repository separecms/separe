// TES-021: GROQ coverage. score()/boost(), conditional projections, geo::*, delta::* in webhook filters, $identity.
// Evaluator semantics run on a plain view; $identity and delta::* go through the HTTP API (principals, cache, outbox).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runQuery, viewFromDocs, parse, QueryError, type Doc } from '../src/query/index.ts'
import { evaluateIn } from '../src/query/evaluate.ts'
import { geoContains, geoDistance, geoIntersects, toGeo } from '../src/query/geo.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { deltaOf } from '../src/webhooks/worker.ts'

// ------------------------------------------------------------------------------------------------ evaluator

const docs: Doc[] = [
  { _id: 'p1', _type: 'post', title: 'Separe CMS guide', body: 'how to use separe with next', loc: { _type: 'geopoint', lat: 48.1486, lng: 17.1077 } },
  { _id: 'p2', _type: 'post', title: 'Cooking pasta', body: 'separe separe separe', loc: { _type: 'geopoint', lat: 50.0755, lng: 14.4378 } },
  { _id: 'p3', _type: 'post', title: 'Gardening', body: 'nothing here' },
  { _id: 'page', _type: 'page', sections: [{ _type: 'hero', _key: 'a', heading: 'Hi' }, { _type: 'text', _key: 'b', body: 'Text' }, { _type: 'gallery', _key: 'c', images: [1, 2] }] },
]
const view = viewFromDocs(docs)
const q = (query: string, params: Record<string, unknown> = {}) => runQuery(query, view, params)

test('parser: score pipe, conditional projection entries and tuples parse; errors say where they belong', () => {
  assert.equal((parse('*[_type == "post"] | score(title match "x")') as { t: string }).t, 'score')
  assert.throws(() => parse('*[_type == "post"] | score()'), /at least one scoring expression/)
  assert.throws(() => parse('* | sum(x)'), /Unsupported pipe function "sum" \(supported: order\(\), score\(\)\)/)
  const obj = parse('{_type == "a" => {x}, "y": 1}') as { t: string; entries: object[] }
  assert.equal(obj.t, 'object')
  assert.ok('cond' in obj.entries[0])
  assert.equal((parse('(a, b.c)') as { t: string }).t, 'tuple')
  assert.throws(() => q('(1, 2)'), /only valid as a delta::changedAny\(\) \/ delta::changedOnly\(\) selector/)
})

test('TES-710: path() globs ids on the right of in (* one segment, ** any); as a value it is the pattern', () => {
  const ids = viewFromDocs([{ _id: 'a', _type: 't' }, { _id: 'drafts.a', _type: 't' }, { _id: 'versions.r1.a', _type: 't' }, { _id: 'drafts.b.c', _type: 't' }])
  const qi = (query: string) => (runQuery(query, ids, {}) as { _id: string }[]).map((d) => d._id)
  assert.deepEqual(qi('*[_id in path("drafts.**")]'), ['drafts.a', 'drafts.b.c'])
  assert.deepEqual(qi('*[_id in path("drafts.*")]'), ['drafts.a'])
  assert.deepEqual(qi('*[_id in path("*")]'), ['a'])
  assert.deepEqual(qi('*[_id in path("versions.*.a")]'), ['versions.r1.a'])
  assert.deepEqual(qi('*[!(_id in path("drafts.**"))]'), ['a', 'versions.r1.a'])
  assert.deepEqual(q('{"v": path("a.*"), "n": 1 in path("*"), "x": "a+b" in path("a+b"), "bad": path(1)}'), { v: 'a.*', n: null, x: true, bad: null })
})

test('score(): keeps every element, adds _score (match counts occurrences, boost multiplies, predicates add 1) and does not sort', () => {
  const r = q('*[_type == "post"] | score(title match "separe", boost(body match "separe", 2)){_id, _score}') as { _id: string; _score: number }[]
  assert.deepEqual(r, [{ _id: 'p1', _score: 3 }, { _id: 'p2', _score: 6 }, { _id: 'p3', _score: 0 }])
  assert.deepEqual(q('*[_type == "post"] | score(title match $q) | order(_score desc)[_score > 0]._id', { q: 'cooking' }), ['p2'])
  assert.deepEqual(q('*[_type == "post"] | score(_id == "p3", defined(loc) && title match "guide") | order(_score desc, _id asc)[0...2]{_id, _score}'),
    [{ _id: 'p1', _score: 2 }, { _id: 'p2', _score: 1 }])
  // Scores add up across score() calls; documents are copied, never mutated.
  assert.deepEqual(q('*[_id == "p1"] | score(title match "separe") | score(boost(title match "guide", 10))[0]._score'), 11)
  assert.equal((docs[0] as Record<string, unknown>)._score, undefined)
  assert.throws(() => q('*[boost(title match "x", 2)]'), /only valid inside score\(\)/)
  assert.throws(() => q('* | score(boost(title match "x", -1))'), /weight must be a number of 0 or more/)
})

test('conditional projections spread their object only when the condition is true', () => {
  assert.deepEqual(q('*[_id == "page"][0].sections[]{_type, _type == "hero" => {heading}, _type == "gallery" => {"n": count(images)}}'),
    [{ _type: 'hero', heading: 'Hi' }, { _type: 'text' }, { _type: 'gallery', n: 2 }])
})

test('geo::*: distance in metres (as Sanity), contains/intersects on geopoints, GeoJSON and arrays of points', () => {
  // Sanity's documented example (Oslo to 37.7749, 122.4194).
  assert.equal(Math.round(geoDistance({ lat: 59.911491, lng: 10.757933 }, { lat: 37.7749, lng: 122.4194 })!), 7506714)
  assert.equal(Math.round(q('geo::distance(geo::latLng(48.1486, 17.1077), geo::latLng(48.1486, 17.1077))') as number), 0)
  assert.equal(geoDistance({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }, { lat: 1, lng: 1 }), null, 'points only')
  assert.equal(q('geo::latLng(91, 0)'), null)
  assert.equal(toGeo({ lat: 'x', lng: 1 }), null)
  const slovakia = { type: 'Polygon', coordinates: [[[16.8, 47.7], [22.6, 47.7], [22.6, 49.6], [16.8, 49.6], [16.8, 47.7]]] }
  assert.deepEqual(q('*[_type == "post" && geo::contains($area, loc)]._id', { area: slovakia }), ['p1'])
  assert.deepEqual(q('*[_type == "post" && geo::distance(loc, $here) < 10000]._id', { here: { lat: 48.15, lng: 17.11 } }), ['p1'])
  // An array of { lat, lng } is a polygon (Separe addition); points on the boundary intersect but polygons with holes exclude them.
  const square = [{ lat: 0, lng: 0 }, { lat: 0, lng: 10 }, { lat: 10, lng: 10 }, { lat: 10, lng: 0 }]
  assert.equal(geoContains(square, { lat: 5, lng: 5 }), true)
  assert.equal(geoContains(square, { lat: 11, lng: 5 }), false)
  assert.equal(geoIntersects(square, { lat: 0, lng: 5 }), true)
  const holed = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10]], [[4, 4], [6, 4], [6, 6], [4, 6]]] }
  assert.equal(geoContains(holed, { lat: 5, lng: 5 }), false)
  assert.equal(geoIntersects({ type: 'LineString', coordinates: [[-5, 5], [15, 5]] }, square), true)
  assert.equal(geoIntersects({ type: 'LineString', coordinates: [[20, 20], [30, 30]] }, square), false)
  assert.equal(geoContains(square, { type: 'LineString', coordinates: [[1, 1], [9, 9]] }), true)
  assert.equal(geoContains(square, { type: 'LineString', coordinates: [[1, 1], [19, 9]] }), false)
  assert.equal(geoIntersects(square, [{ lat: 2, lng: 2 }, { lat: 2, lng: 3 }, { lat: 3, lng: 3 }]), true, 'a polygon inside another')
  assert.equal(geoIntersects('nope', square), null)
})

test('delta::* and before()/after(): changedAny, changedOnly with paths and tuples, operation; errors outside webhooks', () => {
  const before = { _id: 'p', _type: 'post', _rev: '1', _updatedAt: 'a', title: 'A', slug: { current: 'a' }, tags: ['x'], authors: [{ name: 'Ada', year: 1815 }] }
  const ev = (filter: string, after: Record<string, unknown> | null, b: Record<string, unknown> | null = before) => {
    const d = deltaOf({ op: after ? 'published' : 'deleted', doc: (after ?? b) as Doc, before: b as Doc | null })
    return evaluateIn(parse(filter), { data: viewFromDocs([]), params: {}, now: '', delta: d }, after ?? b)
  }
  const retitled = { ...before, _rev: '2', _updatedAt: 'b', title: 'B' }
  assert.equal(ev('delta::changedAny(title)', retitled), true)
  assert.equal(ev('delta::changedAny(slug.current)', retitled), false)
  assert.equal(ev('delta::changedAny((slug, tags))', retitled), false)
  assert.equal(ev('delta::changedOnly(title)', retitled), true, '_rev and _updatedAt do not count')
  assert.equal(ev('delta::changedOnly((title, tags))', retitled), true)
  assert.equal(ev('delta::changedOnly(tags)', retitled), false)
  const older = { ...before, authors: [{ name: 'Ada', year: 1816 }] }
  assert.equal(ev('delta::changedOnly(authors[].year)', older), true)
  assert.equal(ev('delta::changedOnly(authors[name == "Ada"].year)', older), true)
  assert.equal(ev('delta::changedOnly(authors[].name)', older), false)
  assert.equal(ev('delta::changedAny(authors[0].year)', older), true)
  assert.equal(ev('delta::changedOnly(title)', before), false, 'no change at all')
  assert.equal(ev('before().title != after().title && delta::operation() == "update"', retitled), true)
  assert.equal(ev('delta::operation()', retitled, null), 'create')
  assert.equal(ev('delta::changedAny(title)', retitled, null), true, 'a create changes every present value')
  assert.equal(ev('delta::operation() == "delete" && after() == null', null), true)
  assert.throws(() => ev('delta::changedAny(count(tags))', retitled), /selector is a path/)
  assert.throws(() => q('delta::changedAny(title)'), /only available in webhook filters and projections/)
  assert.throws(() => q('before()'), QueryError)
})

test('$identity and identity(): bound value wins over params; unbound evaluation gives null', () => {
  assert.equal(runQuery('$identity', view, {}, { identity: 'u1' }), 'u1')
  assert.equal(runQuery('identity()', view, { identity: 'spoof' }, { identity: null }), null)
  assert.equal(runQuery('$identity', view, {}), null)
})

// ------------------------------------------------------------------------------------------------ over HTTP

const dir = mkdtempSync(join(tmpdir(), 'separe-groq-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-groq'
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))
let cookie = '', csrf = '', pid = '', userId = ''

async function call(method: string, path: string, body?: unknown, auth: { token?: string; anonymous?: boolean } = {}) {
  const headers: Record<string, string> = auth.token ? { authorization: `Bearer ${auth.token}` } : auth.anonymous ? {} : { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (!auth.token && !auth.anonymous && set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, cache: res.headers.get('x-separe-cache') }
}
const query = (query: string, params: Record<string, unknown> = {}, auth: { token?: string; anonymous?: boolean } = {}) =>
  call('POST', `/p/${pid}/v1/data/query/production`, { query, params }, auth)

test('setup: project, schema, content', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-groq', email: 'owner@groq.dev', password: 'password1234', projectName: 'GROQ' })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken; pid = s.json.project.id; userId = s.json.user.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'owner', type: 'string' }] },
  ] } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'mine', attributes: { _type: 'post', title: 'Mine', owner: userId } },
    { actionType: 'sanity.action.document.publish', publishedId: 'mine' },
  ] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('$identity: own id for users and tokens, null for anonymous; never another principal\'s cached result; cannot be passed in', async () => {
  const tok = await call('POST', `/v1/projects/${pid}/tokens`, { label: 'reader', permissions: ['content:read'] })
  assert.equal(tok.status, 201)
  const other = await call('POST', `/v1/projects/${pid}/tokens`, { label: 'other', permissions: ['content:read'] })
  const Q = '{"me": $identity, "fn": identity(), "mine": *[_type == "post" && owner == $identity]._id}'

  const asUser = await query(Q)
  assert.equal(asUser.status, 200, JSON.stringify(asUser.json))
  assert.deepEqual(asUser.json.result, { me: userId, fn: userId, mine: ['mine'] })
  const again = await query(Q)
  assert.equal(again.cache, 'HIT')

  // Same query, same read scope, different principal: a cache entry of its own, with its own id.
  const asToken = await query(Q, {}, { token: tok.json.secret })
  assert.deepEqual(asToken.json.result, { me: tok.json.token.id, fn: tok.json.token.id, mine: [] })
  assert.notEqual(asToken.cache, 'HIT')
  const asOther = await query(Q, {}, { token: other.json.secret })
  assert.equal(asOther.json.result.me, other.json.token.id)

  const anon = await query(Q, {}, { anonymous: true })
  assert.equal(anon.status, 200, JSON.stringify(anon.json))
  assert.deepEqual(anon.json.result, { me: null, fn: null, mine: [] })
  assert.ok(!JSON.stringify(anon.json).includes(userId), 'anonymous responses never contain a user id')

  // A client cannot impersonate someone through params (also over GET).
  const spoof = await query(Q, { identity: userId }, { token: tok.json.secret })
  assert.equal(spoof.status, 400)
  assert.equal(spoof.json.error.code, 'param_reserved')
  const get = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('$identity')}&%24identity=%22${userId}%22`, undefined, { anonymous: true })
  assert.equal(get.status, 400)
  assert.equal(get.json.error.code, 'param_reserved')
})

test('delta::* outside webhooks is a 400 with the reason', async () => {
  const r = await query('*[delta::changedAny(title)]')
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'query_parse_error')
  assert.match(r.json.error.message, /only available in webhook filters/)
})

test('webhooks: filters with delta::changedAny fire only on the change; projections see before()/after()/operation()', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/hooks`, { name: 'bad', url: 'https://hooks.example.com/x', filter: '_type == "post" &&' })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'query_parse_error')
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'titles', url: 'https://hooks.example.com/x',
    filter: '_type == "post" && delta::changedAny(title)', projection: '{_id, "op": delta::operation(), "was": before().title, "now": after().title}' })).json.hook
  assert.ok(hook?.id)
  const rows = () => app.admin.db.prepare('SELECT body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, rowid').all(hook.id).map((r: any) => JSON.parse(r.body))
  const act = async (list: unknown[]) => { const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { actions: list }); assert.equal(r.status, 200, JSON.stringify(r.json)) }

  await act([{ actionType: 'sanity.action.document.create', publishedId: 'd1', attributes: { _type: 'post', title: 'One' } }, { actionType: 'sanity.action.document.publish', publishedId: 'd1' }])
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'd1', patch: { set: { body: 'only the body' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'd1' }])
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'd1', patch: { set: { title: 'Two' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'd1' }])
  assert.deepEqual(rows(), [
    { _id: 'd1', op: 'create', was: null, now: 'One', _operation: 'published' },
    { _id: 'd1', op: 'update', was: 'One', now: 'Two', _operation: 'published' },
  ])
  const patched = await call('PATCH', `/v1/projects/${pid}/hooks/${hook.id}`, { filter: 'delta::changedOnly(' })
  assert.equal(patched.status, 400)
})
