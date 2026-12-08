// TES-385: one map field. `geopoint` with options.geometry: point (default, today's shape), points, line, polygon and
// any (GeoJSON), per-field bounds, typegen and JSON Schema, GROQ geo::* on stored shapes, and the project's map style
// (settings.map): validation, HTTP and MCP parity, permissions and the Studio's CSP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { generateQueryTypes } from '../src/query/typegen.ts'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'
import { geoContains } from '../src/query/geo.ts'
import { normalizeGeometry, validateGeometry, checkBounds, holeProblems, pointInRing } from '../src/schema/fields/shared/geometry.ts'
import { addMapOriginsToCsp, checkMapSettings, mapOrigins } from '../src/maps/settings.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const BRATISLAVA = { west: 16.9, south: 48.0, east: 17.4, north: 48.3 }
const SCHEMA: SchemaDefinition = { types: [{
  name: 'venue', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'place', type: 'geopoint', options: { bounds: BRATISLAVA } },
    { name: 'stops', type: 'geopoint', options: { geometry: 'points' } },
    { name: 'route', type: 'geopoint', options: { geometry: 'line' } },
    { name: 'area', type: 'geopoint', options: { geometry: 'polygon', bounds: BRATISLAVA, defaultCenter: { lat: 48.15, lng: 17.11 }, defaultZoom: 12 } },
    { name: 'shape', type: 'geopoint', options: { geometry: 'any' } },
    { name: 'zones', type: 'array', of: [{ type: 'geopoint', options: { geometry: 'polygon' } }] },
  ],
}] }
const SQUARE = [[17.10, 48.14], [17.12, 48.14], [17.12, 48.16], [17.10, 48.16]]

test('geometry helpers: normalization of loose input, validation codes, bounds', () => {
  assert.deepEqual(normalizeGeometry({ type: 'Polygon', coordinates: [SQUARE] }, 'polygon'), { type: 'Polygon', coordinates: [[...SQUARE, SQUARE[0]]] }, 'rings are closed')
  assert.deepEqual(normalizeGeometry([{ lat: 48.1, lng: 17.1 }, { lat: 48.2, lng: 17.2 }], 'line'), { type: 'LineString', coordinates: [[17.1, 48.1], [17.2, 48.2]] })
  assert.deepEqual(normalizeGeometry({ lat: 48.1, lng: 17.1 }, 'any'), { type: 'Point', coordinates: [17.1, 48.1] })
  assert.deepEqual(normalizeGeometry('48.1, 17.1', 'points'), { type: 'MultiPoint', coordinates: [[17.1, 48.1]] })
  assert.deepEqual(normalizeGeometry({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[1, 2], [3, 4]] } }, 'line'), { type: 'LineString', coordinates: [[1, 2], [3, 4]] })
  assert.deepEqual(normalizeGeometry('{"type":"Point","coordinates":[1,2]}', 'any'), { type: 'Point', coordinates: [1, 2] })
  assert.equal(normalizeGeometry('nowhere', 'line'), 'nowhere', 'unreadable input is left for validation')

  const codes = (v: unknown, mode: Parameters<typeof validateGeometry>[1], b?: typeof BRATISLAVA) => validateGeometry(v, mode, b).map((i) => `${i.at ?? ''}:${i.code}:${i.level}`)
  assert.deepEqual(codes({ type: 'LineString', coordinates: [[1, 2], [3, 4]] }, 'line'), [])
  assert.deepEqual(codes({ type: 'LineString', coordinates: [[1, 2]] }, 'line'), ['coordinates:invalid_geometry:error'])
  assert.deepEqual(codes({ type: 'Polygon', coordinates: [SQUARE] }, 'polygon'), ['coordinates[0]:invalid_geometry:error'], 'an open ring')
  assert.deepEqual(codes({ type: 'Point', coordinates: [1, 2] }, 'polygon'), ['type:invalid_geometry:error'])
  assert.deepEqual(codes({ type: 'MultiPoint', coordinates: [[200, 2]] }, 'points'), ['coordinates[0]:invalid_geometry:error'])
  assert.deepEqual(codes({ type: 'Point', coordinates: [1, 2], name: 'x' }, 'any'), ['name:invalid_geometry:warning'])
  assert.deepEqual(codes({ lat: 1, lng: 2 }, 'line'), [':type_mismatch:error'])
  assert.deepEqual(codes({ type: 'MultiPoint', coordinates: [[17.1, 48.1], [10, 48.1]] }, 'points', BRATISLAVA), ['coordinates:outside_bounds:error'])
  const swapped = validateGeometry({ type: 'Point', coordinates: [48.1, 117.1] }, 'any', undefined)[0]
  assert.match(swapped.hint!, /longitude first/)
  assert.equal(validateGeometry({ type: 'MultiPoint', coordinates: Array.from({ length: 10_001 }, () => [1, 1]) }, 'points', undefined)[0].message, 'At most 10000 positions (this value has 10001)')

  assert.equal(checkBounds(BRATISLAVA), null)
  assert.match(checkBounds({ west: 1, south: 5, east: 2, north: 4 })!, /south must be less than north/)
  assert.match(checkBounds({ west: 1, south: 1, east: 2, north: 2, up: 1 })!, /unknown keys: up/)
})

// TES-390: polygon holes. The outer ring is 17.10…17.20 × 48.10…48.20; holes are smaller squares inside it.
const sq = (w: number, s: number, e: number, n: number): [number, number][] => [[w, s], [e, s], [e, n], [w, n], [w, s]]
test('polygon holes: inside the outer ring, not crossing it, not overlapping; closed; inside bounds', () => {
  const OUTER = sq(17.10, 48.10, 17.20, 48.20)
  const HOLE = sq(17.12, 48.12, 17.14, 48.14)
  const codes = (rings: unknown[], b?: typeof BRATISLAVA) => validateGeometry({ type: 'Polygon', coordinates: rings }, 'polygon', b).map((i) => `${i.at ?? ''}:${i.code}`)
  assert.deepEqual(codes([OUTER, HOLE]), [], 'a hole inside the outer ring')
  assert.deepEqual(codes([OUTER, HOLE, sq(17.16, 48.16, 17.18, 48.18)]), [], 'two separate holes')
  assert.deepEqual(codes([OUTER, sq(17.10, 48.12, 17.14, 48.14)]), [], 'a hole may touch the outer ring')

  const outside = validateGeometry({ type: 'Polygon', coordinates: [OUTER, [[17.12, 48.12], [17.25, 48.12], [17.14, 48.14], [17.12, 48.12]]] }, 'polygon', undefined)
  assert.deepEqual(outside.map((i) => `${i.at}:${i.code}:${i.level}`), ['coordinates[1][1]:invalid_geometry:error'])
  assert.equal(outside[0].message, 'A hole must lie inside the outer ring')
  assert.match(outside[0].hint!, /inside the outer ring/)
  assert.deepEqual(outside[0].received, [17.25, 48.12])
  assert.deepEqual(codes([OUTER, sq(17.30, 48.30, 17.32, 48.32)]), ['coordinates[1][0]:invalid_geometry'], 'a hole far away')

  // A concave outer ring (a U): every vertex of the hole is inside, but its edge crosses the notch.
  const U = [[17.10, 48.10], [17.20, 48.10], [17.20, 48.20], [17.16, 48.20], [17.16, 48.14], [17.14, 48.14], [17.14, 48.20], [17.10, 48.20], [17.10, 48.10]]
  const crossing = validateGeometry({ type: 'Polygon', coordinates: [U, [[17.12, 48.16], [17.18, 48.16], [17.18, 48.18], [17.12, 48.16]]] }, 'polygon', undefined)
  assert.deepEqual(crossing.map((i) => `${i.at}:${i.message}`), ['coordinates[1]:A hole must not cross the outer ring'])

  const overlap = validateGeometry({ type: 'Polygon', coordinates: [OUTER, HOLE, sq(17.13, 48.13, 17.15, 48.15)] }, 'polygon', undefined)
  assert.deepEqual(overlap.map((i) => `${i.at}:${i.message}`), ['coordinates[2]:A hole must not overlap another hole (coordinates[1])'])
  assert.deepEqual(codes([OUTER, sq(17.11, 48.11, 17.19, 48.19), HOLE]), ['coordinates[2]:invalid_geometry'], 'a hole inside another hole')

  assert.deepEqual(codes([OUTER, [[17.12, 48.12], [17.14, 48.12], [17.13, 48.13]]]), ['coordinates[1]:invalid_geometry'], 'an open hole (too few positions)')
  assert.deepEqual(codes([OUTER, [[17.12, 48.12], [17.14, 48.12], [17.14, 48.14], [17.12, 48.14]]]), ['coordinates[1]:invalid_geometry'], 'an open hole')
  assert.deepEqual(normalizeGeometry({ type: 'Polygon', coordinates: [OUTER, HOLE.slice(0, -1)] }, 'polygon'), { type: 'Polygon', coordinates: [OUTER, HOLE] }, 'holes are closed on write')

  const BOX = { west: 17.0, south: 48.0, east: 17.3, north: 48.3 }
  assert.deepEqual(codes([sq(17.10, 48.10, 17.35, 48.20), sq(17.31, 48.12, 17.33, 48.14)], BOX), ['coordinates:outside_bounds'], 'bounds cover holes')

  // geo::contains: a point in a hole is not in the area.
  assert.equal(geoContains({ type: 'Polygon', coordinates: [OUTER, HOLE] }, { type: 'Point', coordinates: [17.13, 48.13] }), false)
  assert.equal(geoContains({ type: 'Polygon', coordinates: [OUTER, HOLE] }, { type: 'Point', coordinates: [17.17, 48.17] }), true)

  assert.equal(pointInRing([17.15, 48.15], OUTER), 'in')
  assert.equal(pointInRing([17.10, 48.15], OUTER), 'on')
  assert.equal(pointInRing([17.25, 48.15], OUTER), 'out')
  assert.deepEqual(holeProblems([OUTER, HOLE]), [])
})

test('schema: options.geometry and options.bounds are checked with exact paths', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const issues = checkSchema({ types: [{ name: 'x', type: 'document', fields: [
    { name: 'a', type: 'geopoint', options: { geometry: 'circle' } },
    { name: 'b', type: 'geopoint', options: { bounds: { west: 10, south: 0, east: 5, north: 1 } } },
    { name: 'c', type: 'geopoint', options: { bounds: BRATISLAVA, defaultCenter: { lat: 0, lng: 0 } } },
    { name: 'd', type: 'geopoint', options: { defaultZoom: 30 } },
  ] }] }).map((i) => `${i.path}: ${i.message}`)
  const has = (re: RegExp) => assert.ok(issues.some((i) => re.test(i)), `${re}\n${issues.join('\n')}`)
  has(/fields\[0\]\.options\.geometry: geometry must be one of: point, points, line, polygon, any/)
  has(/fields\[1\]\.options\.bounds: bounds: west must be less than east/)
  has(/fields\[2\]\.options\.defaultCenter: defaultCenter must lie inside bounds/)
  has(/fields\[3\]\.options\.defaultZoom: defaultZoom is 0…22/)
})

test('write pipeline: point keeps its shape; other geometries store normalized GeoJSON; bounds and shapes get codes', () => {
  const { write } = setup(SCHEMA)
  const ok = write('venue', {
    title: 'Ok', place: '48.1486, 17.1077', stops: [{ lat: 48.1, lng: 17.1 }, { lat: 48.2, lng: 17.2 }],
    route: { type: 'LineString', coordinates: [[17.1, 48.1], [17.2, 48.2]] }, area: { type: 'Polygon', coordinates: [SQUARE] },
    shape: { type: 'Feature', geometry: { type: 'Point', coordinates: [17.1, 48.1] } },
    zones: [{ _key: 'z1', type: 'Polygon', coordinates: [SQUARE] }],
  })
  assert.deepEqual(ok.codes, [])
  assert.deepEqual(ok.doc.place, { _type: 'geopoint', lat: 48.1486, lng: 17.1077 }, 'the point shape is unchanged')
  assert.deepEqual(ok.doc.stops, { type: 'MultiPoint', coordinates: [[17.1, 48.1], [17.2, 48.2]] })
  assert.deepEqual(ok.doc.area.coordinates[0].at(-1), SQUARE[0], 'the ring was closed')
  assert.deepEqual(ok.doc.shape, { type: 'Point', coordinates: [17.1, 48.1] })
  assert.equal(ok.doc.zones[0]._key, 'z1', 'array items keep their key')
  assert.equal(ok.doc.zones[0].coordinates[0].length, 5)
  // A GeoJSON Point is accepted by a point field too.
  assert.deepEqual(write('venue', { title: 'G', place: { type: 'Point', coordinates: [17.1, 48.1] } }).doc.place, { _type: 'geopoint', lat: 48.1, lng: 17.1 })

  const bad = write('venue', {
    title: 'Bad', place: { lat: 50, lng: 14.4 }, route: { type: 'LineString', coordinates: [[17.1, 48.1]] },
    area: { type: 'Polygon', coordinates: [[[14.4, 50.0], [14.5, 50.0], [14.5, 50.1], [14.4, 50.0]]] }, shape: { type: 'MultiPolygon', coordinates: [] },
  })
  for (const c of ['place:outside_bounds', 'route.coordinates:invalid_geometry', 'area.coordinates:outside_bounds', 'shape.type:invalid_geometry']) assert.ok(bad.codes.includes(c), `${c} in ${bad.codes.join()}`)
  assert.equal(bad.doc.place.lat, 50, 'drafts keep invalid values (publishing is blocked)')

  // TES-390: holes through the write pipeline (open holes are closed; one outside the outer ring is reported with its path).
  const holed = write('venue', { title: 'Holes', zones: [{ _key: 'z1', type: 'Polygon', coordinates: [SQUARE, [[17.105, 48.145], [17.115, 48.145], [17.115, 48.155]]] }] })
  assert.deepEqual(holed.codes, [])
  assert.equal(holed.doc.zones[0].coordinates[1].length, 4)
  const stray = write('venue', { title: 'Stray', zones: [{ _key: 'z1', type: 'Polygon', coordinates: [SQUARE, [[17.105, 48.145], [17.3, 48.145], [17.115, 48.155]]] }] })
  assert.ok(stray.codes.some((c) => c.includes('coordinates[1][1]') && c.endsWith('invalid_geometry')), stray.codes.join())
})

test('typegen, query typegen, JSON Schema and the agent digest describe each geometry', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  for (const want of [
    'place?: { _type?: "geopoint"; lat: number; lng: number; alt?: number; address?: string; zoom?: number }',
    'stops?: { type: "MultiPoint"; coordinates: [number, number][] }',
    'route?: { type: "LineString"; coordinates: [number, number][] }',
    'area?: { type: "Polygon"; coordinates: [number, number][][] }',
    'shape?: { type: "Point"; coordinates: [number, number] } | { type: "MultiPoint"',
  ]) assert.ok(ts.includes(want), `missing ${want}\n${ts}`)
  const q = generateQueryTypes(SCHEMA, ['en'], [{ name: 'AREA', query: '*[_type == "venue"][0]{area, "kind": shape.type}' }])
  assert.match(q.typescript, /area: \{\n\s+type: "Polygon"\n\s+coordinates: \[number, number\]\[\]\[\]\n\s+\} \| null/)
  assert.match(q.typescript, /kind: "Point" \| "MultiPoint" \| "LineString" \| "Polygon" \| null/)

  const js = schemaJsonSchema(SCHEMA, { locales: ['en'] }) as any
  const props = js.$defs.venue.properties
  assert.equal(props.place.$ref, '#/$defs/separe.geopoint')
  assert.equal(props.area.$ref, '#/$defs/separe.geojsonPolygon')
  assert.deepEqual(props.shape.oneOf.map((x: any) => x.$ref.split('.').pop()), ['geojsonPoint', 'geojsonMultiPoint', 'geojsonLineString', 'geojsonPolygon'])
  assert.equal(js.$defs['separe.geojsonPolygon'].properties.type.const, 'Polygon')

  const digest = schemaDigest(new SchemaIndex(SCHEMA), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /area:geopoint\(polygon\)/)
  assert.match(digest, /place:geopoint\b(?!\()/)
})

test('GROQ: geo() returns GeoJSON for every geometry; contains, intersects and distance work on stored shapes', () => {
  const docs: Doc[] = [
    { _id: 'a', _type: 'venue', place: { _type: 'geopoint', lat: 48.15, lng: 17.11 }, area: { type: 'Polygon', coordinates: [[...SQUARE, SQUARE[0]]] } },
    { _id: 'b', _type: 'venue', place: { _type: 'geopoint', lat: 48.30, lng: 17.30 }, route: { type: 'LineString', coordinates: [[17.0, 48.15], [17.2, 48.15]] } },
  ] as Doc[]
  const view = viewFromDocs(docs)
  assert.deepEqual(runQuery('*[_id == "a"][0]{"p": geo(place), "a": geo(area).type}', view), { p: { type: 'Point', coordinates: [17.11, 48.15] }, a: 'Polygon' })
  assert.deepEqual(runQuery('*[geo::contains(*[_id == "a"][0].area, place)]._id', view), ['a'])
  assert.deepEqual(runQuery('*[defined(route) && geo::intersects(route, *[_id == "a"][0].area)]._id', view), ['b'])
  assert.deepEqual(runQuery('*[_type == "venue"] | order(geo::distance(place, geo::latLng(48.15, 17.11))) [0]._id', view), 'a')
})

test('settings.map: validation, origins and the CSP helper', () => {
  assert.equal(checkMapSettings(undefined), undefined)
  assert.equal(checkMapSettings(null), null)
  assert.deepEqual(checkMapSettings({ style: 'https://api.maptiler.com/maps/streets-v2/style.json?key={key}', apiKey: 'abc123', attribution: '', origins: ['https://tiles.example.com/x'] }),
    { style: 'https://api.maptiler.com/maps/streets-v2/style.json?key={key}', apiKey: 'abc123', origins: ['https://tiles.example.com'] })
  assert.deepEqual(checkMapSettings({ style: 'http://localhost:8080/style.json' }), { style: 'http://localhost:8080/style.json' })
  for (const bad of [{ style: 'http://tiles.example.com/style.json' }, { style: 'ftp://x' }, { zoom: 3 }, { origins: ['http://x.example'] }, { apiKey: 'a b' }, 'x']) {
    assert.throws(() => checkMapSettings(bad), (e: any) => e.code === 'invalid_map_settings' && e.status === 400 && /settings\.map/.test(e.hint), JSON.stringify(bad))
  }
  assert.deepEqual(mapOrigins(undefined), ['https://tiles.openfreemap.org'])
  assert.deepEqual(mapOrigins({ map: { style: 'https://api.maptiler.com/maps/x/style.json?key={key}', origins: ['https://cdn.example.com'] } }),
    ['https://tiles.openfreemap.org', 'https://api.maptiler.com', 'https://cdn.example.com'])
  assert.equal(addMapOriginsToCsp("default-src 'self'; connect-src 'self'; img-src 'self'", ['https://a.example', "https://b.example; script-src 'unsafe-inline'"]),
    "default-src 'self'; connect-src 'self' https://a.example; img-src 'self'")
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP

const dir = mkdtempSync(join(tmpdir(), 'separe-map-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-map'
const http = createHttpApp(app)
let cookie = '', csrf = '', pid = ''
const tokens: Record<string, string> = {}
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anon && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res?.isError, data: res?.structuredContent ?? JSON.parse(res?.content?.[0]?.text ?? 'null'), text: res?.content?.[0]?.text as string }
}

test('settings.map over HTTP: admins set it, editors cannot, invalid values are 400 with a hint', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-map', email: 'owner@map.dev', password: 'password1234', projectName: 'Maps' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken; pid = s.json.project.id
  for (const role of ['admin', 'editor']) {
    const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: role, role } })
    assert.equal(t.status, 201, JSON.stringify(t.json))
    tokens[role] = t.json.secret
  }
  const style = 'https://api.maptiler.com/maps/streets-v2/style.json?key={key}'
  const ok = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { map: { style, apiKey: 'pk_1', attribution: '© Example' } } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.deepEqual(ok.json.project.settings.map, { style, apiKey: 'pk_1', attribution: '© Example' })
  // Deep merge: null clears one key.
  const cleared = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { map: { attribution: null } } } })
  assert.deepEqual(cleared.json.project.settings.map, { style, apiKey: 'pk_1' })
  const bad = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { map: { style: 'http://tiles.example.com/style.json' } } } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_map_settings')
  assert.ok(bad.json.error.hint)
  // The denial path: an editor cannot change project settings, but reads the style (the Studio's map needs it).
  const denied = await call('PATCH', `/v1/projects/${pid}`, { token: tokens.editor, body: { settings: { map: { style: 'https://evil.example/style.json' } } } })
  assert.equal(denied.status, 403)
  const read = await call('GET', `/v1/projects/${pid}`, { token: tokens.editor })
  assert.equal(read.json.project.settings.map.style, style)
})

test('the Studio CSP allows the default map host everywhere and the project style origin on its pages', async () => {
  const csp = async (path: string, withCookie = true) => (await http.request(`http://cms.test${path}`, { headers: withCookie ? { cookie } : {} })).headers.get('content-security-policy') ?? ''
  const page = await csp(`/admin/p/${pid}/production/content`)
  assert.match(page, /connect-src 'self' https:\/\/tiles\.openfreemap\.org https:\/\/api\.maptiler\.com/)
  const home = await csp('/admin/instance')
  assert.match(home, /connect-src 'self' https:\/\/tiles\.openfreemap\.org;/)
  assert.doesNotMatch(await csp(`/admin/p/${pid}/production/content`, false), /api\.maptiler\.com/, 'only for signed-in members of the project')
})

test('MCP: get_settings and update_settings have a map section; admin only for changes', async () => {
  const got = await mcp(tokens.editor, 'get_settings', { section: 'map' })
  assert.equal(got.isError, false, got.text)
  assert.equal(got.data.style, 'https://api.maptiler.com/maps/streets-v2/style.json?key={key}')
  const set = await mcp(tokens.admin, 'update_settings', { section: 'map', value: { style: null, apiKey: null, origins: ['https://tiles.example.com'] } })
  assert.equal(set.isError, false, set.text)
  assert.deepEqual(set.data, { origins: ['https://tiles.example.com'] })
  const bad = await mcp(tokens.admin, 'update_settings', { section: 'map', value: { style: 'nope' } })
  assert.equal(bad.isError, true)
  assert.match(bad.text, /invalid_map_settings/)
  const denied = await mcp(tokens.editor, 'update_settings', { section: 'map', value: { style: null } })
  assert.equal(denied.isError, true)
  assert.equal(app.project(pid).settings.map?.origins?.[0], 'https://tiles.example.com', 'the editor changed nothing')
})

test('Studio: holes round-trip open and closed, clicks insert into the nearest edge, hole problems match the server', async () => {
  const studio = await import('../admin/src/lib/geometry.ts')
  const OUTER = sq(17.10, 48.10, 17.20, 48.20)
  const HOLE = sq(17.12, 48.12, 17.14, 48.14)
  const shape = studio.shapeOf({ type: 'Polygon', coordinates: [OUTER, HOLE] })!
  assert.deepEqual(shape.holes, [HOLE.slice(0, -1)], 'holes are edited open, like the outline')
  assert.deepEqual(studio.toGeoJson(shape), { type: 'Polygon', coordinates: [OUTER, HOLE] }, 'and closed on write')
  assert.deepEqual(studio.toGeoJson({ ...shape, holes: [[], ...shape.holes] })!.coordinates, [OUTER, HOLE], 'an empty hole is not written')
  assert.equal(studio.summarizeGeometry({ type: 'Polygon', coordinates: [OUTER, HOLE] }), 'Area · 4 points · 1 hole')

  const ring = OUTER.slice(0, -1) // (17.10,48.10) (17.20,48.10) (17.20,48.20) (17.10,48.20)
  assert.equal(studio.insertIndex(ring, [17.15, 48.09]), 1, 'near the south edge: between points 1 and 2')
  assert.equal(studio.insertIndex(ring, [17.09, 48.15]), 4, 'near the west edge: after the last point (the closing edge)')
  assert.equal(studio.insertIndex(ring.slice(0, 2), [17.15, 48.30]), 2, 'fewer than three points: appended')

  const U: [number, number][] = [[17.10, 48.10], [17.20, 48.10], [17.20, 48.20], [17.16, 48.20], [17.16, 48.14], [17.14, 48.14], [17.14, 48.20], [17.10, 48.20], [17.10, 48.10]]
  const cases: [number, number][][][] = [
    [OUTER, HOLE], [OUTER, sq(17.30, 48.30, 17.32, 48.32)], [OUTER, HOLE, sq(17.13, 48.13, 17.15, 48.15)],
    [U, [[17.12, 48.16], [17.18, 48.16], [17.18, 48.18], [17.12, 48.16]]],
  ]
  for (const rings of cases) {
    const open = rings.map((r) => r.slice(0, -1))
    assert.deepEqual(studio.holeProblems(open[0], open.slice(1)), holeProblems(rings), JSON.stringify(rings))
  }
  assert.equal(studio.holeProblemText({ hole: 1, position: 0, problem: 'outside' }), 'Point 1 of hole 1 is outside the area.')
})
