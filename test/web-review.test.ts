// TES-450 R2 (review/web): fixes from the end-to-end review of SEO, share images, GEO, redirects and routing, the SDK
// and the client CLI. Each test names the bug it pins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const M = `/v1/projects/${h.pid}`
const P = `/p/${h.pid}/v1`

assert.equal((await h.call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'oldUrl', type: 'document', fields: [{ name: 'source', type: 'string' }, { name: 'destination', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'source', type: 'string' }, { name: 'destination', type: 'string' }] },
  { name: 'wiki', type: 'document', perDocumentVisibility: true, fields: [{ name: 'source', type: 'string' }, { name: 'destination', type: 'string' }] },
] } } })).status, 200)
const mutate = async (docs: Record<string, unknown>[]) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: docs.map((d) => ({ createOrReplace: d })) } })
  assert.equal(r.status, 200, r.text)
}
await mutate([
  { _id: 'old-1', _type: 'oldUrl', source: '/old-public', destination: '/new-public' },
  { _id: 'memo-1', _type: 'memo', source: '/secret-plan', destination: '/secret-target' },
  { _id: 'wiki-open', _type: 'wiki', _visibility: 'public', source: '/wiki-open', destination: '/wiki-open-new' },
  { _id: 'wiki-closed', _type: 'wiki', _visibility: 'private', source: '/wiki-closed', destination: '/wiki-closed-new' },
])

// Bug: POST /redirects/:dataset/import { fromType } read the published documents of any type, so a caller with
// content:publish but without read access to a private type (or a private document) could copy its fields into
// public redirects, and a dry run listed them.
test('redirect import fromType reads only what the caller may read', async () => {
  const scoped = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: ['*'] } }) // public content of every type, no private content
  const base = `${M}/redirects/production/import`
  const ok = await h.call('POST', base, { token: scoped, body: { fromType: 'oldUrl', dryRun: true } })
  assert.equal(ok.status, 200, ok.text)
  const memo = await h.call('POST', base, { token: scoped, body: { fromType: 'memo', dryRun: true } })
  assert.equal(memo.status, 404, memo.text)
  assert.doesNotMatch(memo.text, /secret/)
  const wiki = await h.call('POST', base, { token: scoped, body: { fromType: 'wiki', dryRun: true } })
  assert.equal(wiki.status, 200, wiki.text)
  assert.equal(wiki.json.created, 1, 'only the public wiki page')
  // MCP takes the same path.
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: scoped, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_redirects', arguments: { import: { fromType: 'memo' }, dryRun: true } } } })
  assert.doesNotMatch(JSON.stringify(mcp.json), /secret-plan/)
  // The owner (who reads everything) still imports from a private type.
  const owner = await h.call('POST', base, { body: { fromType: 'memo', dryRun: true } })
  assert.equal(owner.status, 200, owner.text)
  assert.equal((await h.call('POST', base, { body: { fromType: 'wiki', dryRun: true } })).json.created, 2)
})

// Bug: the public resolver API (/p/:pid/v1/routes/…) answered 401 without a hint (rule 4: a hint whenever there is a
// next step), unlike the plugin routes of the same website (SEO, GEO, share images).
test('the route resolver API: 401 answers carry a hint', async () => {
  assert.equal((await h.call('POST', `${M}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  for (const url of [`${P}/routes/secret/config`, `${P}/routes/production/resolve?path=/&perspective=drafts`, `${P}/routes/secret/sitemap.xml`]) {
    const r = await h.call('GET', url, { anonymous: true })
    // TES-743: a private dataset answers like a missing one; drafts of a public one keep their 401.
    const missing = url.includes('/secret/')
    assert.equal(r.status, missing ? 404 : 401, url)
    assert.equal(r.json.error.code, missing ? 'not_found' : 'unauthorized')
    assert.match(r.json.error.hint ?? '', /token with content:read|<token> with content:read/, url)
  }
  // An unknown site names the sites there are.
  const unknown = await h.call('GET', `${P}/routes/production/config?site=nope`, { anonymous: true })
  assert.equal(unknown.status, 404)
  assert.ok(unknown.json.error.hint, unknown.text)
})
