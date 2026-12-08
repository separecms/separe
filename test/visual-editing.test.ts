// TES-009: visual editing. Content source maps on queries, stega encoding (off by default, drafts only, strippable),
// preview settings and origins, the preview API (config, document targets, draft-mode tokens) with its denial paths,
// the Studio CSP for preview origins, the MCP tools, the Next draft-mode handlers and the postMessage origin checks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { createClient } from '../sdk/index.js'
import { stegaEncode, stegaDecode, stegaDecodeAll, stegaClean, stegaEncodeResult, stegaSplit, createDataAttribute, decodeDataAttribute, defaultStegaFilter, formatResultPath } from '../sdk/stega.js'
import { verifyPreviewToken as verifyWeb, verifyPreviewSecret } from '../sdk/preview.js'
import { isTrustedMessage, isSafePath, studioEditUrl, fieldLabel, originOf as sdkOriginOf, STUDIO_SOURCE, SITE_SOURCE } from '../sdk/visual-editing.js'
import { defineEnableDraftMode, defineDisableDraftMode } from '../sdk/next/index.js'
import { signPreviewToken, verifyPreviewToken, checkPreviewSettings, previewOrigins, fillPreviewUrl, addPreviewOriginsToCsp } from '../src/preview/preview.ts'
import { buildSourceMap } from '../src/query/sourcemap.ts'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'summary', type: 'string' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })

const mutate = async (mutations: unknown[]) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(r.status, 200, r.text)
}
const post = { _type: 'post', slug: { _type: 'slug', current: 'hello' }, summary: 'A first post', author: { _type: 'reference', _ref: 'ada' }, tags: ['news', 'intro'],
  body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Body text', marks: [] }] }] }
await mutate([
  { createOrReplace: { _id: 'ada', _type: 'author', name: 'Ada Lovelace' } },
  { createOrReplace: { _id: 'p1', ...post, title: 'Hello world' } },
  { createOrReplace: { _id: 'lead1', _type: 'lead', email: 'x@example.com' } },
])
// A draft edit: the drafts perspective shows it, published does not.
await mutate([{ createOrReplace: { _id: 'drafts.p1', ...post, title: 'Hello draft' } }])

const query = async (q: string, extra: Record<string, string> = {}, auth: { token?: string; anonymous?: boolean } = {}) => {
  const qs = new URLSearchParams({ query: q, ...extra })
  return h.call('GET', `${P}/data/query/production?${qs}`, auth)
}

// ---------------------------------------------------------------- source maps

test('resultSourceMap maps projected, renamed, dereferenced and portable-text values to document fields', async () => {
  const r = await query('*[_type == "post"]{title, "headline": summary, "writer": author->name, tags, body}', { resultSourceMap: 'true', perspective: 'drafts' })
  assert.equal(r.status, 200, r.text)
  const sm = r.json.resultSourceMap
  assert.ok(sm, 'resultSourceMap present')
  const at = (path: string) => { const m = sm.mappings[path]; return m && { id: sm.documents[m.document]._id, path: sm.paths[m.path] } }
  assert.equal(r.json.result[0].title, 'Hello draft')
  assert.deepEqual(at('$[0].title'), { id: 'p1', path: 'title' })
  assert.deepEqual(at('$[0].headline'), { id: 'p1', path: 'summary' })
  assert.deepEqual(at('$[0].writer'), { id: 'ada', path: 'name' })
  assert.deepEqual(at('$[0].tags[1]'), { id: 'p1', path: 'tags[1]' })
  assert.deepEqual(at('$[0].body[0].children[0].text'), { id: 'p1', path: 'body[_key=="b1"].children[_key=="s1"].text' })
  // The result itself is unchanged (no hidden identity keys leak into it).
  assert.deepEqual(Object.keys(r.json.result[0]).sort(), ['body', 'headline', 'tags', 'title', 'writer'])
  // Without the flag there is no map, and the ETag differs from the mapped response.
  const plain = await query('*[_type == "post"]{title}', { perspective: 'drafts' })
  assert.equal(plain.json.resultSourceMap, undefined)
  const mapped = await query('*[_type == "post"]{title}', { perspective: 'drafts', resultSourceMap: 'true' })
  assert.notEqual(plain.headers.get('etag'), mapped.headers.get('etag'))
})

test('resultSourceMap over POST and on the published perspective; computed strings stay unmapped', async () => {
  const r = await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == "p1"][0]{title, "x": title + "!"}', perspective: 'published', resultSourceMap: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.result.title, 'Hello world')
  const m = r.json.resultSourceMap.mappings
  assert.ok(m['$.title'])
  assert.equal(r.json.resultSourceMap.documents[m['$.title'].document]._id, 'p1')
  assert.equal(m['$.x'], undefined)
})

test('anonymous callers get no drafts in a source map either', async () => {
  const r = await query('*[_type == "post"]{title}', { resultSourceMap: 'true', perspective: 'drafts' }, { anonymous: true })
  assert.equal(r.status, 401)
})

test('buildSourceMap and formatResultPath', () => {
  assert.equal(formatResultPath([0, 'title', 'odd key', 2]), "$[0].title['odd key'][2]")
  const doc = { _id: 'd', _type: 't', title: 'T' }
  const view = { byId: (id: string) => (id === 'd' ? doc : undefined) } as any
  const sm = buildSourceMap({ _id: 'd', _type: 't', title: 'T' }, view)
  assert.deepEqual(sm.documents, [{ _id: 'd', _type: 't' }])
  assert.equal(sm.paths[sm.mappings['$.title'].path], 'title')
})

// ---------------------------------------------------------------- stega

test('stega round trip, clean and split', () => {
  const payload = { projectId: 'p', dataset: 'production', id: 'p1', type: 'post', path: 'title', studioUrl: 'https://cms.example.com' }
  const s = 'Hello' + stegaEncode(payload)
  assert.notEqual(s, 'Hello')
  assert.equal(stegaClean(s), 'Hello')
  assert.deepEqual(stegaDecode(s), { origin: 'separe', ...payload })
  assert.equal(stegaDecodeAll(s + ' and ' + s).length, 2)
  assert.deepEqual(stegaSplit(s).cleaned, 'Hello')
  // Objects and arrays are cleaned deeply; other zero-width characters (emoji joiners) are left alone.
  assert.deepEqual(stegaClean({ a: [s, 1], b: { c: s } }), { a: ['Hello', 1], b: { c: 'Hello' } })
  const family = '👩‍👩‍👧'
  assert.equal(stegaClean(family), family)
  assert.equal(stegaDecode('plain'), null)
})

test('stegaEncodeResult encodes prose only (no slugs, URLs, dates)', () => {
  const sm = { documents: [{ _id: 'drafts.p1', _type: 'post' }], paths: ['title', 'slug.current', 'url', 'date'], mappings: {
    '$.title': { document: 0, path: 0 }, '$.slug': { document: 0, path: 1 }, '$.link': { document: 0, path: 2 }, '$.when': { document: 0, path: 3 } } }
  const out = stegaEncodeResult({ title: 'Hello', slug: 'hello', link: 'https://x.example', when: '2026-01-01' }, sm, { projectId: 'p', dataset: 'production' })
  assert.notEqual(out.title, 'Hello')
  assert.equal(stegaDecode(out.title)?.id, 'p1', 'drafts. prefix is dropped')
  assert.equal(out.slug, 'hello')
  assert.equal(out.link, 'https://x.example')
  assert.equal(out.when, '2026-01-01')
  assert.equal(defaultStegaFilter({ value: 'Hello', resultPath: ['title'], sourcePath: 'title' }), true)
  assert.equal(defaultStegaFilter({ value: 'x', resultPath: ['_type'], sourcePath: '_type' }), false)
})

test('data-separe attributes', () => {
  const attr = createDataAttribute({ projectId: 'p', dataset: 'production', id: 'drafts.p1', type: 'post' })
  const v = decodeDataAttribute(attr('mainImage'))
  assert.equal(v?.id, 'p1')
  assert.equal(v?.path, 'mainImage')
  assert.equal(decodeDataAttribute('{"origin":"other"}'), null)
  assert.equal(decodeDataAttribute('not json'), null)
  assert.throws(() => createDataAttribute({ projectId: 'p', dataset: 'd', id: '', type: 'post' }))
})

test('client stega is off by default, encodes only outside published, and stegaClean restores the values', async () => {
  const token = await h.token(['content:read'])
  const urls: string[] = []
  const fetch = async (url: string, init?: RequestInit) => { urls.push(url); return h.http.request(url, init) }
  const base = { apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', token, fetch: fetch as any }
  const q = '*[_id == "p1"][0]{title, summary, "slug": slug.current}'

  const off = createClient({ ...base, perspective: 'drafts' })
  const plain = await off.fetch(q)
  assert.equal(plain.title, 'Hello draft')
  assert.doesNotMatch(urls.at(-1)!, /resultSourceMap/)

  const on = createClient({ ...base, perspective: 'drafts', stega: { enabled: true, studioUrl: 'https://cms.example.com' } })
  const encoded = await on.fetch(q)
  assert.match(urls.at(-1)!, /resultSourceMap=true/)
  assert.notEqual(encoded.title, 'Hello draft')
  assert.equal(encoded.slug, 'hello', 'slugs are never encoded')
  assert.deepEqual(stegaClean(encoded), plain)
  assert.deepEqual(stegaDecode(encoded.title), { origin: 'separe', projectId: h.pid, dataset: 'production', id: 'p1', type: 'post', path: 'title', studioUrl: 'https://cms.example.com' })

  // Published perspective: no stega (and no source map request) unless asked for explicitly.
  const pub = await on.fetch(q, {}, { perspective: 'published' })
  assert.equal(pub.title, 'Hello world')
  assert.doesNotMatch(urls.at(-1)!, /resultSourceMap/)
  assert.notEqual((await on.fetch(q, {}, { perspective: 'published', stega: { published: true } })).title, 'Hello world')
  // Per call off.
  assert.equal((await on.fetch(q, {}, { stega: false })).title, 'Hello draft')
  // The raw response carries the map.
  const raw = await off.fetch(q, {}, { resultSourceMap: true, filterResponse: false })
  assert.ok(raw.resultSourceMap?.mappings['$.title'])
})

// ---------------------------------------------------------------- settings, origins, tokens

test('preview settings: origins are validated and normalized', async () => {
  assert.throws(() => checkPreviewSettings({ origins: ['https://x.example/path'] }), /not an origin/)
  assert.throws(() => checkPreviewSettings({ origins: ['javascript:alert(1)'] }), /not an origin/)
  assert.throws(() => checkPreviewSettings({ nope: 1 }), /Unknown settings.preview.nope/)
  assert.deepEqual(checkPreviewSettings({ origins: ['https://X.example:443/', 'http://127.0.0.1:4474'] }), { origins: ['https://x.example', 'http://127.0.0.1:4474'] })
  assert.deepEqual(previewOrigins({ preview: { url: 'https://site.example/api/draft-mode/enable?redirect={path}', origins: ['https://other.example'] }, sites: [{ id: 'blog', name: 'Blog', url: 'https://blog.example', previewUrl: 'https://blog-preview.example/api/x' }] } as any).sort(),
    ['https://blog-preview.example', 'https://blog.example', 'https://other.example', 'https://site.example'])
  assert.equal(fillPreviewUrl('https://s.example/e?redirect={path}&t={type}', { path: '/a b', type: 'post' }), 'https://s.example/e?redirect=%2Fa%20b&t=post')

  const bad = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { origins: ['https://x.example/admin'] } } } })
  assert.equal(bad.status, 400)
  const ok = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { url: 'http://127.0.0.1:4474/api/draft-mode/enable?redirect={path}', secret: 'preview-secret-1', origins: ['https://extra.example'] } } } })
  assert.equal(ok.status, 200, ok.text)
})

test('server and web tokens agree; expired, tampered and foreign tokens fail', async () => {
  const { token } = signPreviewToken('s3cret', { projectId: 'p1', dataset: 'production' })
  assert.equal(verifyPreviewToken(token, 's3cret')?.projectId, 'p1')
  assert.equal(verifyPreviewToken(token, 'other'), null)
  assert.equal((await verifyWeb(token, 's3cret'))?.dataset, 'production')
  assert.equal(await verifyWeb(token, 's3cret', { projectId: 'p2' }), null)
  // Tamper with a character that carries full bits (the last one of a 43-character base64url signature has 2 spare bits).
  const i = token.length - 10
  assert.equal(await verifyWeb(token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1), 's3cret'), null)
  const old = signPreviewToken('s3cret', { projectId: 'p1', dataset: 'production', now: Date.now() - 3_600_000 }).token
  assert.equal(verifyPreviewToken(old, 's3cret'), null)
  assert.equal(await verifyWeb(old, 's3cret'), null)
  assert.equal(await verifyPreviewSecret('s3cret', 's3cret'), true)
  assert.equal(await verifyPreviewSecret(token, 's3cret'), true)
  assert.equal(await verifyPreviewSecret('wrong', 's3cret'), false)
  assert.equal(await verifyPreviewSecret('', 's3cret'), false)
})

// ---------------------------------------------------------------- preview API

test('preview config, document targets and draft-mode tokens', async () => {
  const cfg = await h.call('GET', `${P}/preview/production/config`)
  assert.equal(cfg.status, 200, cfg.text)
  assert.ok(cfg.json.origins.includes('http://127.0.0.1:4474'))
  assert.ok(cfg.json.origins.includes('https://extra.example'))
  assert.equal(cfg.json.token.available, true)
  assert.equal(cfg.headers.get('cache-control'), 'private, no-store')
  assert.equal(JSON.stringify(cfg.json).includes('preview-secret-1'), false, 'the secret is never returned')

  const doc = await h.call('GET', `${P}/preview/production/doc/drafts.p1`)
  assert.equal(doc.status, 200, doc.text)
  assert.equal(doc.json.id, 'p1')
  assert.equal(doc.json.targets[0].path, '/hello')
  assert.equal(doc.json.targets[0].pageUrl, 'http://127.0.0.1:4474/hello')
  assert.equal(doc.json.targets[0].previewUrl, 'http://127.0.0.1:4474/api/draft-mode/enable?redirect=%2Fhello')
  assert.doesNotMatch(doc.json.targets[0].previewUrl, /secret/)

  const tok = await h.call('POST', `${P}/preview/production/token`, { body: {} })
  assert.equal(tok.status, 200, tok.text)
  assert.equal(tok.json.method, 'POST')
  assert.equal(tok.json.field, 'secret')
  assert.equal((await verifyWeb(tok.json.token, 'preview-secret-1', { projectId: h.pid }))?.dataset, 'production')

  assert.equal((await h.call('GET', `${P}/preview/production/doc/missing`)).status, 404)
  const priv = await h.call('GET', `${P}/preview/production/doc/lead1`)
  assert.equal(priv.status, 400)
  assert.equal(priv.json.error?.code ?? priv.json.code, 'preview_unavailable')
})

test('preview API denials: anonymous, tokens without content:read, other datasets, types outside the read scope', async () => {
  for (const [method, path] of [['GET', 'config'], ['GET', 'doc/p1'], ['POST', 'token']] as const) {
    assert.equal((await h.call(method, `${P}/preview/production/${path}`, { anonymous: true, body: method === 'POST' ? {} : undefined })).status, 401, path)
  }
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await h.call('GET', `${P}/preview/production/config`, { token: writeOnly })).status, 403)
  assert.equal((await h.call('POST', `${P}/preview/production/token`, { token: writeOnly, body: {} })).status, 403)
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Authors only', permissions: ['content:read', 'content:write'], types: { read: ['author'], write: ['author'] } } })
  assert.equal(role.status, 201, role.text)
  const scoped = await h.member('authors@ve.test', role.json.role.id)
  assert.equal((await h.call('GET', `${P}/preview/production/doc/p1`, { cookie: scoped.cookie, csrf: scoped.csrf })).status, 404)
  assert.equal((await h.call('GET', `${P}/preview/production/doc/ada`, { cookie: scoped.cookie, csrf: scoped.csrf })).status, 200)
  assert.ok((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status < 300)
  const otherDs = await h.token(['content:read'], { datasets: ['staging'] })
  assert.equal((await h.call('GET', `${P}/preview/production/config`, { token: otherDs })).status, 403)
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${P}/preview/production/doc/p1`, { token: reader })).status, 200)
})

test('without a preview secret the token endpoint explains what to set', async () => {
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { secret: null } } } })
  const r = await h.call('POST', `${P}/preview/production/token`, { body: {} })
  assert.equal(r.status, 409)
  assert.equal(r.json.error?.code ?? r.json.code, 'preview_secret_missing')
  assert.ok(r.json.error?.hint ?? r.json.hint)
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { secret: 'preview-secret-1' } } } })
})

test('only admins see the preview secret; editors get draft-mode tokens', async () => {
  const editor = await h.member('editor@ve.test', 'editor')
  const r = await h.call('GET', `/v1/projects/${h.pid}`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(r.status, 200)
  assert.equal(r.json.project.settings.preview.secret, undefined)
  assert.equal(r.json.project.settings.preview.url, 'http://127.0.0.1:4474/api/draft-mode/enable?redirect={path}')
  const list = await h.call('GET', '/v1/projects', { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(JSON.stringify(list.json).includes('preview-secret-1'), false)
  assert.equal((await h.call('POST', `${P}/preview/production/token`, { cookie: editor.cookie, csrf: editor.csrf, body: {} })).status, 200)
  const own = await h.call('GET', `/v1/projects/${h.pid}`)
  assert.equal(own.json.project.settings.preview.secret, 'preview-secret-1')
})

// ---------------------------------------------------------------- Studio CSP

test('Studio CSP frames only the preview origins of the signed-in user\'s projects', async () => {
  const csp = async (cookie?: string) => (await h.http.request(`http://cms.test/admin/p/${h.pid}/production/presentation`, { headers: cookie ? { cookie } : {} })).headers.get('content-security-policy') ?? ''
  const mine = await csp(h.owner.cookie)
  assert.match(mine, /frame-src [^;]*http:\/\/127\.0\.0\.1:4474/)
  assert.match(mine, /frame-src [^;]*https:\/\/extra\.example/)
  assert.match(mine, /form-action [^;]*http:\/\/127\.0\.0\.1:4474/)
  assert.match(mine, /frame-ancestors 'none'/)
  const anon = await csp()
  assert.doesNotMatch(anon, /127\.0\.0\.1:4474/)
  // A user of another project does not get this project's origins.
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  const stranger = await h.member('stranger@ve.test', 'editor', other.json.project?.id ?? other.json.id)
  assert.doesNotMatch(await csp(stranger.cookie), /127\.0\.0\.1:4474/)
  // TES-287: only pages of this project carry its origins (named in a meta element); instance pages carry none.
  const page = await h.http.request(`http://cms.test/admin/p/${h.pid}/production/content`, { headers: { cookie: h.owner.cookie } })
  assert.match(await page.text(), new RegExp(`<meta name="separe-csp-project" content="${h.pid}">`))
  const home = await h.http.request('http://cms.test/admin/instance', { headers: { cookie: h.owner.cookie } })
  assert.doesNotMatch(home.headers.get('content-security-policy') ?? '', /127\.0\.0\.1:4474/)
  assert.match(await home.text(), /<meta name="separe-csp-project" content="">/)
  // A member of two projects gets each project's origins only on that project's pages.
  const second = (await h.call('POST', '/v1/projects', { body: { name: 'Second' } })).json
  const sid = second.project?.id ?? second.id
  assert.equal((await h.call('PATCH', `/v1/projects/${sid}`, { body: { settings: { preview: { origins: ['https://second.example'] } } } })).status, 200)
  const own = await csp(h.owner.cookie)
  assert.doesNotMatch(own, /second\.example/)
  const there = (await h.http.request(`http://cms.test/admin/p/${sid}/production/presentation`, { headers: { cookie: h.owner.cookie } })).headers.get('content-security-policy') ?? ''
  assert.match(there, /frame-src [^;]*https:\/\/second\.example/)
  assert.doesNotMatch(there, /127\.0\.0\.1:4474/)
  // Not a member: a stranger's page of this project carries no origins (and names no project).
  const strangerPage = await h.http.request(`http://cms.test/admin/p/${h.pid}/production/presentation`, { headers: { cookie: stranger.cookie } })
  assert.doesNotMatch(strangerPage.headers.get('content-security-policy') ?? '', /127\.0\.0\.1:4474/)
  assert.match(await strangerPage.text(), /content=""/)
  // Origins are inserted as plain tokens; nothing can break out of the directive.
  assert.equal(addPreviewOriginsToCsp("frame-src 'self'; form-action 'self'", ['https://a.example', "https://b.example; script-src 'unsafe-inline'"]),
    "frame-src 'self' https://a.example; form-action 'self' https://a.example")
})

// ---------------------------------------------------------------- MCP

const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return r.json.result
}

test('MCP: get_document_urls { preview }, decode_stega and query with resultSourceMap', async () => {
  const token = await h.token(['content:read'])
  const list = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!list.json.result.tools.some((t: any) => t.name === 'get_preview_urls'), 'one URL tool (0.121, DUP-8)')
  const tool = list.json.result.tools.find((t: any) => t.name === 'get_document_urls')
  assert.ok(tool)
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool.annotations.destructiveHint, false)
  const r = await rpc(token, 'get_document_urls', { id: 'p1', preview: true, includeToken: true })
  assert.ok(!r.isError, JSON.stringify(r))
  const out = r.structuredContent ?? JSON.parse(r.content[0].text)
  assert.equal(out.targets[0].path, '/hello')
  assert.equal(out.draftMode.method, 'POST')
  assert.ok(await verifyWeb(out.draftMode.token, 'preview-secret-1'))

  const enc = 'Hi' + stegaEncode({ projectId: h.pid, dataset: 'production', id: 'p1', type: 'post', path: 'title' })
  const d = await rpc(token, 'decode_stega', { text: `<h1>${enc}</h1>` })
  const dj = d.structuredContent ?? JSON.parse(d.content[0].text)
  assert.equal(dj.cleaned, '<h1>Hi</h1>')
  assert.deepEqual(dj.sources[0], { projectId: h.pid, dataset: 'production', id: 'p1', type: 'post', path: 'title' })

  const q = await rpc(token, 'query', { query: '*[_id == "p1"][0]{title}', resultSourceMap: true })
  const qj = q.structuredContent ?? JSON.parse(q.content[0].text)
  assert.equal(qj.resultSourceMap.paths[qj.resultSourceMap.mappings['$.title'].path], 'title')

  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const denied = await h.call('POST', '/mcp?toolsets=all', { token: writeOnly, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_document_urls', arguments: { id: 'p1', preview: true } } } })
  assert.ok(denied.json.error || denied.json.result?.isError, 'a token without content:read cannot read preview targets')
})

// ---------------------------------------------------------------- Next draft mode

test('Next draft-mode handlers: POSTed Studio token, static secret, perspective cookie, denials', async () => {
  const state = { enabled: false }
  const draftMode = async () => ({ enable: () => { state.enabled = true }, disable: () => { state.enabled = false }, isEnabled: state.enabled }) as any
  const enable = defineEnableDraftMode({ secret: 'preview-secret-1', projectId: h.pid, draftMode })
  const disable = defineDisableDraftMode({ draftMode })
  const { token } = signPreviewToken('preview-secret-1', { projectId: h.pid, dataset: 'production' })

  const form = new FormData()
  form.set('secret', token)
  form.set('perspective', 'release:r1,drafts')
  const res = await enable.POST(new Request('https://site.example/api/draft-mode/enable?redirect=%2Fhello', { method: 'POST', body: form }))
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/hello')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.match(res.headers.get('set-cookie') ?? '', /separe-preview-perspective=release%3Ar1%2Cdrafts; Path=\/; HttpOnly; Secure; SameSite=None/)
  assert.equal(state.enabled, true)

  // The static secret in the query still works (scripts, old links).
  state.enabled = false
  const get = await enable.GET(new Request('https://site.example/api/draft-mode/enable?secret=preview-secret-1&redirect=%2F'))
  assert.equal(get.status, 307)
  assert.equal(state.enabled, true)

  // Wrong secret, a token of another project, an expired token, a bad perspective.
  state.enabled = false
  for (const secret of ['nope', signPreviewToken('preview-secret-1', { projectId: 'other', dataset: 'production' }).token, signPreviewToken('preview-secret-1', { projectId: h.pid, dataset: 'production', now: Date.now() - 3_600_000 }).token]) {
    const r = await enable.POST(new Request('https://site.example/api/draft-mode/enable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret }) }))
    assert.equal(r.status, 401)
  }
  assert.equal(state.enabled, false)
  const weird = await enable.POST(new Request('http://localhost:3000/api/draft-mode/enable', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: token, perspective: 'drafts; Path=/x' }) }))
  assert.match(weird.headers.get('set-cookie') ?? '', /separe-preview-perspective=drafts; Path=\/; HttpOnly; SameSite=Lax/)

  const off = await disable.POST(new Request('https://site.example/api/draft-mode/disable?redirect=%2Fhello', { method: 'POST' }))
  assert.equal(off.status, 303)
  assert.match(off.headers.get('set-cookie') ?? '', /Max-Age=0/)
  assert.equal(state.enabled, false)
})

// ---------------------------------------------------------------- overlay protocol

test('postMessage checks: origin, source window and envelope', () => {
  const parent = {}
  const ok = { origin: 'https://cms.example.com', source: parent, data: { source: STUDIO_SOURCE, version: 1, type: 'refresh' } }
  const opts = { origins: ['https://cms.example.com'], source: parent, expectSource: STUDIO_SOURCE }
  assert.equal(isTrustedMessage(ok, opts), true)
  assert.equal(isTrustedMessage({ ...ok, origin: 'https://evil.example' }, opts), false)
  assert.equal(isTrustedMessage({ ...ok, origin: 'null' }, opts), false)
  assert.equal(isTrustedMessage({ ...ok, source: {} }, opts), false)
  assert.equal(isTrustedMessage({ ...ok, data: { ...ok.data, source: SITE_SOURCE } }, opts), false)
  assert.equal(isTrustedMessage({ ...ok, data: 'refresh' }, opts), false)
  assert.equal(isTrustedMessage(ok, { ...opts, origins: [] }), false)
  for (const p of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a\nb']) assert.equal(isSafePath(p), false, p)
  assert.equal(isSafePath('/blog/hello?x=1'), true)
  assert.equal(sdkOriginOf('javascript:alert(1)'), null)
  assert.equal(studioEditUrl('https://cms.example.com', { projectId: 'p', dataset: 'production', id: 'p1', type: 'post', path: 'title' }, '/hello'),
    'https://cms.example.com/admin/p/p/production/presentation?type=post&id=p1&path=title&preview=%2Fhello')
  assert.equal(fieldLabel('body[_key=="a"].children[_key=="b"].text'), 'Body › Children › Text')
  assert.equal(fieldLabel('heroTitle.sk'), 'Hero Title (sk)')
})
