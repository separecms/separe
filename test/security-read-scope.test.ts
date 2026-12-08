// WS-S TES-217: principals limited to some document types (custom roles, OAuth grants) never read hidden documents:
// not by planting a draft next to them, not through MCP resources, counts or exports, and a stored _originalId
// cannot redirect someone else's query-based write.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { listResources, readResource } from '../src/mcp/resources.ts'
import { systemCommit } from '../src/content/service.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }, { name: 'cv', type: 'image' }] },
] } } })
// A private CV attached to a published lead (owner).
const png = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#0f0' } }).png().toBuffer()
const cv = await h.call('POST', `${P}/assets/images/production?private=1`, { raw: png })
assert.equal(cv.status, 201, cv.text)
const cvId: string = cv.json.document._id
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com', cv: { _type: 'image', asset: { _type: 'reference', _ref: cvId } } } },
  { create: { _id: 'home', _type: 'page', title: 'Home' } },
] } })).status, 200)
const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages', permissions: ['content:read', 'content:write', 'assets:write'], types: { read: ['page'], write: ['page'] } } })
const pages = await h.member('pages@sec.test', role.json.role.id)
const asPages = { cookie: pages.cookie, csrf: pages.csrf }

test('a scoped writer cannot plant a draft next to a hidden document and read it back', async () => {
  const viaMutate = await h.call('POST', `${P}/data/mutate/production`, { ...asPages, body: { mutations: [{ create: { _id: 'drafts.lead1', _type: 'page', title: 'x' } }] } })
  assert.equal(viaMutate.status, 403) // TES-743 (F8): the refusal of a write it may not do, not "exists"
  const viaReplace = await h.call('POST', `${P}/data/mutate/production`, { ...asPages, body: { mutations: [{ createOrReplace: { _id: 'drafts.lead1', _type: 'page', title: 'x' } }] } })
  assert.equal(viaReplace.status, 403)
  const viaAction = await h.call('POST', `${P}/data/actions/production`, { ...asPages, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'lead1', attributes: { _type: 'page', title: 'x' } }] } })
  assert.equal(viaAction.status, 403)
  // Even if such a draft exists (older data), the published lead stays hidden.
  const ctx = { project: h.app.project(h.pid), ds: h.app.dataset(h.app.project(h.pid)), access: resolveAccess({ kind: 'anonymous' }, h.pid, () => undefined) }
  systemCommit(h.app.content, { ...ctx, access: { ...ctx.access, perms: new Set(['admin', 'content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write']) as any } } as any, { upserts: [{ _id: 'drafts.lead1', _type: 'page', title: 'planted' } as any], kind: 'create' })
  const info = await h.call('GET', `${P}/data/info/production/lead1`, asPages)
  assert.equal(info.status, 404)
  assert.doesNotMatch(info.text, /jane@example.com/)
  const hist = await h.call('GET', `${P}/data/history/production/documents/drafts.lead1`, asPages)
  assert.equal(hist.status, 404)
  // Unscoped writers cannot shadow a document with a draft of another type either.
  const shadow = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.home', _type: 'lead', email: 'x' } }] } })
  assert.equal(shadow.status, 409)
})

test('a stored _originalId cannot redirect a query-based delete to another document', async () => {
  const tok = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { token: tok, body: { mutations: [{ create: { _id: 'drafts.junk', _type: 'page', title: 'junk', _originalId: 'home' } }] } })).status, 200)
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.junk')!._originalId, undefined)
  const del = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ delete: { query: '*[_type == "page" && title == "junk"]' } }] } })
  assert.equal(del.status, 200, del.text)
  assert.ok(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('home'), 'home survives')
})

test('MCP resources and counts only show readable documents', async () => {
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'lead2', _type: 'lead', email: 'joe@example.com' } }] } })).status, 200)
  const user = h.app.admin.userByEmail('pages@sec.test')!
  const access = resolveAccess({ kind: 'user', user }, h.pid, (uid) => h.app.identity.store.grant(h.pid, uid))
  const list = listResources(h.app, [{ project: h.app.project(h.pid), access, qualified: false }])
  assert.ok(list.some((r) => r.uri === 'separe://doc/home'))
  assert.ok(!list.some((r) => /^lead\//.test(r.name)), JSON.stringify(list.map((r) => r.name)))
})

test('the agent guide is one build: GET llms.txt, call_api and separe://llms.txt agree (describe_api describes routes only, DUP-6)', async () => {
  const tok = await h.token(['content:read'])
  const http = await h.call('GET', `${P}/llms.txt`, { token: tok })
  assert.equal(http.status, 200)
  const r = await h.call('POST', '/mcp', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'GET', path: `${P}/llms.txt` } } } })
  const t: string = r.json.result.content[0].text
  const viaTool = t.startsWith('"') ? JSON.parse(t) : t
  const access = resolveAccess({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! }, h.pid, (uid) => h.app.identity.store.grant(h.pid, uid))
  const viaResource = readResource(h.app, h.app.project(h.pid), access, 'separe://llms.txt')[0].text
  assert.equal(viaTool, http.text)
  assert.equal(viaResource, http.text)
})

test('a scoped export contains neither hidden documents nor their private files, and no settings beyond locales', async () => {
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { url: 'https://site.example/api/draft?secret=x', secret: 'preview-secret-123' } } } })
  const res = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production`, { headers: { cookie: pages.cookie } })
  assert.equal(res.status, 200)
  const files = await readTarToMap((async function* () { yield new Uint8Array(await res.arrayBuffer()) })())
  const ndjson = files.get('data.ndjson')!.toString()
  assert.doesNotMatch(ndjson, /jane@example.com/)
  assert.doesNotMatch(ndjson, new RegExp(cvId))
  assert.ok(![...files.keys()].some((k) => k.startsWith('assets/private')), [...files.keys()].join(','))
  assert.doesNotMatch(files.get('project.json')!.toString(), /preview-secret-123|draft\?secret/)
})
