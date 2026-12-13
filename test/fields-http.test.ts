// WS-L endpoints and agent paths: GET /v1/field-types, embed resolution (SSRF guard, cache, permissions), geocoding
// (auth, rate limit, cache), ACF import (dry run, save, permissions), MCP list_field_types / get_schema hints and
// GROQ separe::href. No network: the outbound fetchers are stubbed; the SSRF guard runs for real.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { fieldServices } from '../src/server/routes/fields.ts'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-fields-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-fields'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
const tokens: Record<string, string> = {}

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

const calls: string[] = []
fieldServices.embed.fetcher = async (url) => {
  calls.push(url)
  if (url.startsWith('https://www.youtube.com/oembed')) {
    return { bytes: new TextEncoder().encode(JSON.stringify({ type: 'video', title: 'Never gonna', author_name: 'Rick', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg', html: '<iframe src="https://www.youtube.com/embed/x"></iframe>', width: 200, height: 113 })), contentType: 'application/json' }
  }
  if (url === 'https://blog.example.com/post') {
    return { bytes: new TextEncoder().encode('<html><head><title>Fallback &amp; title</title><meta property="og:title" content="A &quot;great&quot; post"><meta property="og:image" content="/cover.jpg"></head></html>'), contentType: 'text/html; charset=utf-8' }
  }
  throw new Error('unexpected fetch ' + url)
}
const geoCalls: string[] = []
fieldServices.geocode.fetcher = async (url, opts) => {
  geoCalls.push(url)
  assert.match(String(opts.headers?.['user-agent']), /^Separe\/\S+ \(self-hosted headless CMS/)
  return { bytes: new TextEncoder().encode(JSON.stringify([{ lat: '48.1439', lon: '17.1097', display_name: 'Hlavné námestie, Bratislava', type: 'square', boundingbox: ['48.1', '48.2', '17.1', '17.2'] }])) }
}
fieldServices.geocode.sleep = async () => {}

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('setup: owner, project, tokens with different permissions', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-fields', email: 'owner@test.dev', password: 'password1234', projectName: 'Fields' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  app.schemas.setOwner(pid, 'live') // 0.17: these tests edit the schema live
  for (const [name, permissions] of Object.entries({ reader: ['content:read'], writer: ['content:read', 'content:write'], schema: ['content:read', 'schema:write'] })) {
    const t = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: name, permissions } })
    assert.equal(t.status, 201)
    tokens[name] = t.json.secret
  }
})

test('GET /v1/field-types lists the registry; anonymous callers are rejected', async () => {
  assert.equal((await call('GET', '/v1/field-types', { anon: true })).status, 401)
  const r = await call('GET', '/v1/field-types', { token: tokens.reader })
  assert.equal(r.status, 200)
  const names = r.json.fieldTypes.map((t: any) => t.name)
  for (const n of ['string', 'array', 'object', 'reference', 'link', 'embed', 'gallery', 'code', 'table', 'user', 'time', 'range', 'message']) assert.ok(names.includes(n), n)
  for (const n of ['select', 'repeater', 'flexible', 'relationship', 'clone', 'richText', 'terms']) assert.ok(!names.includes(n), n)
  const string = r.json.fieldTypes.find((t: any) => t.name === 'string')
  assert.ok(string.optionsSchema.properties.list)
  const layout = await call('GET', '/v1/field-types?category=layout', { token: tokens.reader })
  assert.ok(layout.json.fieldTypes.every((t: any) => t.category === 'layout'))
})

test('embed resolve: oEmbed providers, OpenGraph fallback, cache, provider allowlist, permissions', async () => {
  const path = `/v1/projects/${pid}/embed/resolve`
  assert.equal((await call('POST', path, { anon: true, body: { url: 'https://youtu.be/x' } })).status, 401)
  assert.equal((await call('POST', path, { token: tokens.reader, body: { url: 'https://youtu.be/x' } })).status, 403)
  const yt = await call('POST', path, { token: tokens.writer, body: { url: 'https://youtu.be/x' } })
  assert.equal(yt.status, 200, JSON.stringify(yt.json))
  assert.equal(yt.json.cached, false)
  assert.deepEqual({ ...yt.json.embed, fetchedAt: undefined }, {
    _type: 'embed', url: 'https://youtu.be/x', provider: 'youtube', title: 'Never gonna', authorName: 'Rick', thumbnailUrl: 'https://i.ytimg.com/vi/x/hq.jpg',
    html: '<iframe src="https://www.youtube.com/embed/x"></iframe>', width: 200, height: 113, fetchedAt: undefined,
  })
  assert.match(calls[0], /^https:\/\/www\.youtube\.com\/oembed\?format=json&url=https%3A%2F%2Fyoutu\.be%2Fx/)
  const again = await call('POST', path, { token: tokens.writer, body: { url: 'https://youtu.be/x' } })
  assert.equal(again.json.cached, true)
  assert.equal(calls.length, 1)
  const denied = await call('POST', path, { token: tokens.writer, body: { url: 'https://vimeo.com/1', providers: ['youtube'] } })
  assert.equal(denied.status, 422)
  assert.equal(denied.json.error.code, 'embed_provider_not_allowed')
  // Generic pages go through the SSRF guard (assertPublicUrl, then outboundRequest); a literal public address passes it.
  fieldServices.embed.fetcher = (async (url: string) => {
    if (url === 'https://93.184.216.34/post') return { bytes: new TextEncoder().encode('<title>Plain</title>'), contentType: 'text/html' }
    throw new Error('unexpected')
  }) as typeof fieldServices.embed.fetcher
  const og = await call('POST', path, { token: tokens.writer, body: { url: 'https://93.184.216.34/post' } })
  assert.equal(og.status, 200, JSON.stringify(og.json))
  assert.equal(og.json.embed.title, 'Plain')
})

test('embed resolve: SSRF guard rejects private, loopback and link-local targets before any fetch', async () => {
  // The real transport (outboundRequest) also refuses them at connect time, including after redirects.
  const { EmbedResolver } = await import('../src/media/embed.ts')
  await assert.rejects(new EmbedResolver().resolve('http://127.0.0.1:9/'), (e: any) => e.code === 'private_address')
  const before = calls.length
  for (const url of ['http://127.0.0.1:4400/admin', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://10.0.0.5/x', 'http://192.168.1.1/', 'http://localhost:3000/', 'file:///etc/passwd', 'https://user:pw@example.com/']) {
    const r = await call('POST', `/v1/projects/${pid}/embed/resolve`, { token: tokens.writer, body: { url } })
    assert.equal(r.status, 400, `${url}: ${JSON.stringify(r.json)}`)
    assert.ok(['invalid_url', 'private_address'].includes(r.json.error.code), JSON.stringify(r.json))
  }
  assert.equal(calls.length, before)
  assert.equal((await call('POST', `/v1/projects/${pid}/embed/resolve`, { token: tokens.writer, body: {} })).status, 400)
})

test('embed resolve: generic pages read OpenGraph tags (stubbed transport, entity decoding, relative images)', async () => {
  const { EmbedResolver } = await import('../src/media/embed.ts')
  const r = new EmbedResolver(async () => ({ bytes: new TextEncoder().encode('<html><head><title>Fallback &amp; title</title><meta property="og:title" content="A &quot;great&quot; post"><meta content="/cover.jpg" property="og:image"></head></html>'), contentType: 'text/html' }))
  // Bypass DNS in this unit test: a literal public address passes the guard without a lookup.
  const out = await r.resolve('https://93.184.216.34/post')
  assert.equal(out.embed.title, 'A "great" post')
  assert.equal(out.embed.thumbnailUrl, 'https://93.184.216.34/cover.jpg')
  assert.equal(out.embed.provider, '93.184.216.34')
})

test('geocode: auth required, results normalized and cached, per-caller rate limit', async () => {
  assert.equal((await call('GET', '/v1/geocode?q=Bratislava', { anon: true })).status, 401)
  const r = await call('GET', '/v1/geocode?q=Hlavn%C3%A9%20n%C3%A1mestie&lang=sk', { token: tokens.reader })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.results[0], { lat: 48.1439, lng: 17.1097, address: 'Hlavné námestie, Bratislava', type: 'square', boundingBox: [48.1, 48.2, 17.1, 17.2] })
  assert.match(geoCalls[0], /^https:\/\/nominatim\.openstreetmap\.org\/search\?q=Hlavn.*&format=jsonv2&limit=5&addressdetails=0&accept-language=sk/)
  assert.equal((await call('GET', '/v1/geocode?q=hlavn%C3%A9%20N%C3%A1mestie&lang=sk', { token: tokens.reader })).json.cached, true)
  assert.equal(geoCalls.length, 1)
  assert.equal((await call('GET', '/v1/geocode?q=x', { token: tokens.reader })).status, 400)
  fieldServices.limits.reset()
  let limited = 0
  for (let i = 0; i < 35; i++) if ((await call('GET', `/v1/geocode?q=place${i}`, { token: tokens.writer })).status === 429) limited++
  assert.ok(limited >= 5, `limited ${limited}`)
  fieldServices.limits.reset()
})

test('TES-655: the address search is an instance setting (Server admin › Site address › Address search): another geocoder, off, admins only', async () => {
  const P = '/v1/instance/geocode'
  const before = (await call('GET', P)).json
  assert.deepEqual([before.settings, before.source, before.effective.url], [{ enabled: true, url: null }, 'default', 'https://nominatim.openstreetmap.org/search'])
  // Not for project tokens, not anonymous.
  for (const r of [await call('GET', P, { token: tokens.reader }), await call('PATCH', P, { token: tokens.writer, body: { enabled: false } })]) assert.ok([401, 403].includes(r.status), String(r.status))
  assert.equal((await call('PATCH', P, { anon: true, body: { enabled: false } })).status, 401)
  // Bad values are 422 with a hint; a dry run changes nothing.
  for (const bad of [{ url: 'ftp://geo.example.com/search' }, { url: 'https://geo.example.com/search?key=x' }, { enabled: 'no' }, { nope: 1 }]) {
    const r = await call('PATCH', P, { body: bad })
    assert.equal(r.status, 422, JSON.stringify(bad))
    assert.equal(r.json.error.code, 'invalid_geocode_settings')
    assert.ok(r.json.error.hint)
  }
  const dry = await call('PATCH', P, { body: { url: 'https://geo.example.com/search', dryRun: true } })
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', P)).json.settings.url, null)
  try {
    const own = await call('PATCH', P, { body: { url: 'https://geo.example.com/search' } })
    assert.equal(own.status, 200, JSON.stringify(own.json))
    assert.equal(own.json.effective.url, 'https://geo.example.com/search')
    const r = await call('GET', '/v1/geocode?q=Trnava', { token: tokens.reader })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.match(geoCalls.at(-1)!, /^https:\/\/geo\.example\.com\/search\?q=Trnava/)
    assert.equal((await call('PATCH', P, { body: { enabled: false } })).json.effective.enabled, false)
    const off = await call('GET', '/v1/geocode?q=Trnava', { token: tokens.reader })
    assert.equal(off.status, 503)
    assert.equal(off.json.error.code, 'geocode_disabled')
    assert.match(off.json.error.hint, /Server admin › Site address › Address search/)
    // Agents: update_settings { scope: "instance", section: "geocode" } with the instance admin's personal agent token.
    const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'geo agent' } })).json.secret as string
    const mcp = async (name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
    const read = await mcp('get_settings', { scope: 'instance', section: 'geocode' })
    assert.equal(read.isError, false, JSON.stringify(read))
    assert.equal(read.structuredContent.settings.enabled, false)
    const on = await mcp('update_settings', { scope: 'instance', section: 'geocode', value: { enabled: true } })
    assert.equal(on.isError, false, JSON.stringify(on))
    assert.equal((await call('GET', P)).json.settings.enabled, true)
  } finally {
    const back = await call('PATCH', P, { body: { enabled: true, url: null } })
    assert.deepEqual([back.json.settings, back.json.source], [{ enabled: true, url: null }, 'default'])
  }
})

test('ACF: the converter is CLI only (no HTTP route); its output deploys like any code schema', async () => {
  const acf = JSON.parse(readFileSync(new URL('./fixtures/acf/acf-export.json', import.meta.url), 'utf8'))
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/import-acf?dryRun=true`, { token: tokens.schema, body: acf })).status, 404)
  const { importAcf } = await import('../src/schema/acf.ts')
  const saved = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: tokens.schema, body: { schema: importAcf(acf).schema, takeover: true } })
  assert.equal(saved.status, 200, JSON.stringify(saved.json).slice(0, 2000))
  assert.equal(saved.json.saved, true)
  const schema = (await call('GET', `/v1/projects/${pid}/schema`, { token: tokens.reader })).json
  const event = schema.schema.types.find((t: any) => t.name === 'event')
  assert.equal(event.fields.find((f: any) => f.name === 'speakers').type, 'array')
  const resolved = schema.resolved.types.find((t: any) => t.name === 'event')
  assert.deepEqual(resolved.fields.find((f: any) => f.name === 'speakers'), event.fields.find((f: any) => f.name === 'speakers'), 'no sugar: stored as resolved')
})

test('content written to imported ACF types: loose agent input is normalized', async () => {
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tokens.writer, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'jazz', attributes: { _type: 'event', subtitle: 'Live', event_date: '2026-12-01', doors_open: '7:30 pm', category: 'Concert', audience: 'kids, adults', sold_out: 'true', waiting_list: 'https://tickets.example.com',
    location: '48.14, 17.10', trailer: 'https://youtu.be/x', speakers: [{ name: 'Ada', role: 'host', bio_link: 'https://ada.dev' }], accent: '#ff5500', } }] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const v = r.json.validation[0]
  assert.deepEqual(v.errors, [], JSON.stringify(v.errors))
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id == "drafts.jazz"][0]{doors_open, category, audience, sold_out, location, trailer, "bio": separe::href(speakers[0].bio_link, "en")}')}&perspective=raw`, { token: tokens.writer })
  assert.equal(q.status, 200, JSON.stringify(q.json))
  assert.deepEqual(q.json.result, { doors_open: '19:30', category: 'concert', audience: ['kids', 'adults'], sold_out: true,
    location: { _type: 'geopoint', lat: 48.14, lng: 17.1 }, trailer: { _type: 'embed', url: 'https://youtu.be/x', provider: 'youtube' }, bio: 'https://ada.dev' })
})

test('MCP: list_field_types (read-only), get_schema value hints, upsert_type lists the registry', async () => {
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: tokens.reader, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const list = await rpc('tools/list')
  // 0.17: the field type registry is get_schema { format: "field-types" }.
  assert.ok(!list.result.tools.some((t: any) => t.name === 'list_field_types'))
  const one = await rpc('tools/call', { name: 'get_schema', arguments: { format: 'field-types', type: 'link' } })
  const data = JSON.parse(one.result.content[0].text)
  assert.equal(data.name, 'link')
  assert.match(data.groq, /separe::href/)
  const missing = await rpc('tools/call', { name: 'get_schema', arguments: { format: 'field-types', type: 'nope' } })
  assert.ok(missing.result?.isError || missing.error)
  const schema = await rpc('tools/call', { name: 'get_schema', arguments: { type: 'event' } })
  const ev = JSON.parse(schema.result.content[0].text)
  assert.match(ev.valueHints.speakers, /an array of objects, each with "_type" \("speakersItem"\)/)
  assert.match(ev.valueHints.doors_open, /HH:mm/)
  const writerList = (await call('POST', '/mcp?toolsets=all', { token: tokens.schema, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json
  // TES-747: the pointer to the guide sits on the definition input, where an agent writes the type.
  assert.match(writerList.result.tools.find((t: any) => t.name === 'upsert_type').inputSchema.properties.definition.description, /format: "guide"/)
  const guide = (await call('POST', '/mcp?toolsets=all', { token: tokens.schema, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_schema', arguments: { format: 'guide' } } } })).json
  assert.match(guide.result.content[0].text, /rows are array of a named object/)
})

test('GROQ separe::href resolves every link kind', () => {
  const docs = [
    { _id: 'about', _type: 'page' },
    { _id: 'file-abc-pdf', _type: 'separe.fileAsset', url: 'http://cms.test/files/p/production/abc.pdf' },
    { _id: 'x', _type: 'page', links: [
      { kind: 'internal', reference: { _ref: 'about' }, anchor: 'team' }, { kind: 'external', href: '/contact' }, { kind: 'email', href: 'hi@example.com' },
      { kind: 'phone', href: '+1 (555) 010' }, { kind: 'file', reference: { _ref: 'file-abc-pdf' } }, { kind: 'anchor', anchor: 'top' }, { kind: 'internal', reference: { _ref: 'gone' } },
    ] },
  ] as Doc[]
  const urlOf = (ref: unknown, lang: unknown) => (ref === 'about' ? `/${lang}/about` : null)
  const r = runQuery('*[_id == "x"][0].links[]{"href": separe::href(@, $lang)}', viewFromDocs(docs), { lang: 'sk' }, { urlOf })
  assert.deepEqual((r as any[]).map((x) => x.href), ['/sk/about#team', '/contact', 'mailto:hi@example.com', 'tel:+1555010', 'http://cms.test/files/p/production/abc.pdf', '#top', null])
  assert.equal(runQuery('separe::href("https://example.com", "en")', viewFromDocs([])), 'https://example.com')
})
