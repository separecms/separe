// WS-Y (0.7 review of visual editing, TES-009):
//  - Y-15: draft-mode tokens open every draft the website renders, so type-scoped principals do not get them, and a
//    website can pin tokens to its dataset.
//  - Y-16: stored content never carries stega (a forged block names the Studio the overlay opens).
//  - Y-17: the Studio CSP stays bounded however many preview origins the user's projects have.
// Plus regression guards for what was found sound: the secret only for admins, source maps follow the read rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { stegaEncode, stegaDecodeAll } from '../sdk/stega.js'
import { verifyPreviewToken as verifyWeb } from '../sdk/preview.js'
import { defineEnableDraftMode } from '../sdk/next/index.js'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })
assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { url: 'https://site.example/api/draft-mode/enable?redirect={path}', secret: 'preview-secret-y' } } } })).status, 200)
const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Posts', permissions: ['content:read', 'content:write'], types: { read: ['post'], write: ['post'] } } })
const posts = await h.member('posts@ve-sec.test', role.json.role.id)
const editor = await h.member('editor@ve-sec.test', 'editor')

test('Y-15: draft-mode tokens are not issued to type-scoped principals (they would open every draft on the site)', async () => {
  const scoped = await h.call('POST', `${P}/preview/production/token`, { cookie: posts.cookie, csrf: posts.csrf, body: {} })
  assert.equal(scoped.status, 403)
  assert.equal(scoped.json.error.code, 'preview_not_allowed')
  const scopedTok = await h.token(['content:read'], { types: { read: ['post'] } }).catch(() => null)
  if (scopedTok) {
    const r = await h.call('POST', '/mcp?toolsets=all', { token: scopedTok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_document_urls', arguments: { id: 'nope', preview: true, includeToken: true } } } })
    assert.doesNotMatch(JSON.stringify(r.json), /tsp1\./)
  }
  const ok = await h.call('POST', `${P}/preview/production/token`, { cookie: editor.cookie, csrf: editor.csrf, body: {} })
  assert.equal(ok.status, 200)
  // Only admins see the secret itself.
  const asEditor = await h.call('GET', `/v1/projects/${h.pid}`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.doesNotMatch(asEditor.text, /preview-secret-y/)
  // A website pins tokens to its project and dataset.
  assert.ok(await verifyWeb(ok.json.token, 'preview-secret-y', { projectId: h.pid, dataset: 'production' }))
  assert.equal(await verifyWeb(ok.json.token, 'preview-secret-y', { projectId: h.pid, dataset: 'staging' }), null)
  const enable = defineEnableDraftMode({ secret: 'preview-secret-y', projectId: h.pid, dataset: 'staging', draftMode: async () => ({ enable() {}, disable() {}, isEnabled: false }) as never })
  const res = await enable.POST(new Request('https://site.example/api/draft-mode/enable', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `secret=${encodeURIComponent(ok.json.token)}` }))
  assert.equal(res.status, 401)
})

test('Y-16: stega blocks are removed from stored content on every write path', async () => {
  const forged = 'Hello' + stegaEncode({ projectId: h.pid, dataset: 'production', id: 'p1', type: 'post', path: 'title', studioUrl: 'https://evil.example' })
  assert.equal(stegaDecodeAll(forged).length, 1)
  const w = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.p1', _type: 'post', title: forged, body: `x${forged}` } }] } })
  assert.equal(w.status, 200, w.text)
  const stored = h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.p1') ?? h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('p1')
  assert.equal(stored!.title, 'Hello')
  assert.equal(stored!.body, 'xHello')
  const patch = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'drafts.p1', set: { title: forged } } }] } })
  assert.equal(patch.status, 200, patch.text)
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.p1')!.title, 'Hello')
  // Ordinary zero-width characters (emoji joiners) are kept.
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'drafts.p1', set: { title: 'a‍b' } } }] } })
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.p1')!.title, 'a‍b')
})

test('Y-17: the Studio CSP stays small however many preview origins the projects have', async () => {
  const origins = (n: number) => Array.from({ length: 20 }, (_, i) => `https://preview-${n}-${i}-${'x'.repeat(40)}.example`)
  for (let n = 0; n < 12; n++) {
    const p = await h.call('POST', '/v1/projects', { body: { name: `P${n}` } })
    const id = p.json.project?.id ?? p.json.id
    assert.equal((await h.call('PATCH', `/v1/projects/${id}`, { body: { settings: { preview: { origins: origins(n) } } } })).status, 200)
  }
  const res = await h.http.request(`http://cms.test/admin/p/${h.pid}/production/presentation`, { headers: { cookie: h.owner.cookie } })
  const csp = res.headers.get('content-security-policy') ?? ''
  assert.ok(csp.length < 6000, `CSP is ${csp.length} bytes`)
  assert.match(csp, /frame-src [^;]*https:\/\/site\.example/, 'the page\'s own project')
  // TES-287: the page carries its own project's origins only, never the other projects'.
  assert.doesNotMatch(csp, /preview-\d+-/)
})

test('sound: source maps and stega follow the read rule (no private or hidden documents)', async () => {
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com' } }, { create: { _id: 'g1', _type: 'page', title: 'Hidden page' } }] } })
  await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'lead1' }, { actionType: 'sanity.action.document.publish', publishedId: 'g1' }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  const q = encodeURIComponent('*[]{_id, title, email}')
  const anon = await h.call('GET', `${P}/data/query/production?query=${q}&resultSourceMap=true`, { anonymous: true })
  assert.equal(anon.status, 200)
  assert.doesNotMatch(JSON.stringify(anon.json.resultSourceMap), /lead/)
  const scoped = await h.call('POST', `${P}/data/query/production`, { cookie: posts.cookie, csrf: posts.csrf, body: { query: '*[]{_id, title}', perspective: 'drafts', resultSourceMap: true } })
  assert.equal(scoped.status, 200)
  assert.doesNotMatch(JSON.stringify(scoped.json), /"g1"|Hidden page|lead/) // the id as a JSON string: a generated project id may contain "g1"
})

test('Y-18: the CMS\'s own origin is never offered as a preview origin or target', async () => {
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Self' } })
  const id = other.json.project?.id ?? other.json.id
  assert.equal((await h.call('PATCH', `/v1/projects/${id}`, { body: { settings: { preview: { url: 'http://cms.test/p/x/v1/llms.txt?{path}', origins: ['http://cms.test', 'https://ok.example'] } } } })).status, 200)
  const cfg = await h.call('GET', `/p/${id}/v1/preview/production/config`)
  assert.equal(cfg.status, 200)
  assert.deepEqual(cfg.json.origins, ['https://ok.example'])
  assert.deepEqual(cfg.json.targets, [])
})
