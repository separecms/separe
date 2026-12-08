// TES-601 (review): `visibility: "public"` on the query endpoint evaluates what an anonymous caller reads, whatever the
// token may read. separeFetch sends it with its server token outside draft mode, so a token with private-type grants
// (or an admin token) never puts private documents on a public page, and the site is not charged to the anonymous
// query budget.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { anonymousQueryBudget, ANONYMOUS_QUERY_BUDGET } from '../src/server/routes/data.ts'
import { networkKey } from '../src/lib/rate-limit.ts'
import { createClient } from '../sdk/index.js'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1/data/query/production`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', perDocumentVisibility: true, fields: [{ name: 'slug', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'slug', type: 'string' }, { name: 'email', type: 'string' }] },
] } } })
const muts = [{ create: { _id: 'pub', _type: 'page', slug: 'a' } }, { create: { _id: 'secret', _type: 'page', slug: 'a' } }, { create: { _id: 'l1', _type: 'lead', slug: 'a', email: 'x@y.test' } }]
assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: muts } })).status, 200)
const pub = await h.call('POST', `/p/${h.pid}/v1/data/actions/production`, { body: { actions: [...muts.map((m) => ({ actionType: 'sanity.action.document.publish', publishedId: m.create._id })),
  { actionType: 'separe.action.document.visibility', publishedId: 'secret', visibility: 'private' }] } })
assert.equal(pub.status, 200, pub.text)
await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.pub', _type: 'page', slug: 'a' } }] } })

const Q = '*[slug == $s] | order(_id asc)._id'
const ask = async (opts: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const r = await h.call('POST', P, { ...opts, body: { query: Q, params: { s: 'a' }, ...extra } })
  return { status: r.status, result: r.json?.result, code: r.json?.error?.code, cache: r.headers.get('cache-control') }
}

test('an admin token or a token with private grants and visibility "public" reads exactly what anonymous callers read', async () => {
  const anon = await ask({ anonymous: true })
  assert.deepEqual(anon.result, ['pub'])
  const grant = await h.token(['content:read'], { types: { read: ['*', 'lead', 'page'] } })
  const admin = await h.token(['admin'])
  // Without the flag a token keeps reading what it may (today's semantics).
  assert.deepEqual((await ask({ token: grant })).result, ['l1', 'pub', 'secret'])
  assert.deepEqual((await ask({ token: admin })).result, ['l1', 'pub', 'secret'])
  for (const token of [grant, admin]) {
    const r = await ask({ token }, { visibility: 'public' })
    assert.equal(r.status, 200)
    assert.deepEqual(r.result, anon.result)
    assert.match(r.cache ?? '', /private/, 'a token request is never cached publicly')
  }
  // GET with the query parameter too, and the SDK's option.
  const g = await h.call('GET', `${P}?query=${encodeURIComponent(Q)}&%24s=%22a%22&visibility=public`, { token: admin })
  assert.deepEqual(g.json.result, ['pub'])
  const client = createClient({ projectId: h.pid, dataset: 'production', apiHost: 'http://cms.test', apiVersion: '2026-11-01', token: admin,
    fetch: (u: string, i?: RequestInit) => Promise.resolve(h.http.request(u, i)) } as never)
  assert.deepEqual(await client.fetch(Q, { s: 'a' }, { visibility: 'public' }), ['pub'])
  assert.deepEqual(await client.fetch(Q, { s: 'a' }), ['l1', 'pub', 'secret'])
})

test('visibility "public" reads only the published perspective and refuses other values', async () => {
  const admin = await h.token(['admin'])
  const drafts = await ask({ token: admin }, { visibility: 'public', perspective: 'drafts' })
  assert.equal(drafts.status, 400)
  assert.equal((await ask({ token: admin }, { visibility: 'private' })).status, 400)
  assert.deepEqual((await ask({ token: admin }, { perspective: 'drafts' })).result, ['l1', 'pub', 'secret'], 'draft reads without the flag are unchanged')
})

test('a reading token with visibility "public" is not charged to the anonymous budget; a write-only token is', async () => {
  const budget = anonymousQueryBudget(h.app)
  budget.reset()
  const read = await h.token(['content:read'])
  const r = await ask({ token: read }, { visibility: 'public', params: { s: 'a', n: 1 } })
  assert.equal(r.status, 200)
  assert.equal(budget.check(networkKey('local')).remaining, ANONYMOUS_QUERY_BUDGET.burstMs)
  const forms = await h.token(['dictionary:register'])
  assert.equal((await ask({ token: forms }, { visibility: 'public', params: { s: 'a', n: 2 } })).status, 200)
  assert.ok(budget.check(networkKey('local')).remaining < ANONYMOUS_QUERY_BUDGET.burstMs)
})

test('final review: a token that reads a private dataset gets its public view; the server says it applied it', async () => {
  assert.ok((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'members', visibility: 'private' } })).status < 300)
  const M = `/p/${h.pid}/v1/data/query/members`
  const mm = [{ create: { _id: 'm1', _type: 'page', slug: 'a' } }, { create: { _id: 'm2', _type: 'page', slug: 'a' } }, { create: { _id: 'ml', _type: 'lead', slug: 'a' } }]
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/members`, { body: { mutations: mm } })).status, 200)
  await h.call('POST', `/p/${h.pid}/v1/data/actions/members`, { body: { actions: [...mm.map((m) => ({ actionType: 'sanity.action.document.publish', publishedId: m.create._id })),
    { actionType: 'separe.action.document.visibility', publishedId: 'm2', visibility: 'private' }] } })
  const body = { query: Q, params: { s: 'a' }, visibility: 'public' }
  const read = await h.token(['content:read'])
  const admin = await h.token(['admin'])
  for (const token of [read, admin]) {
    const r = await h.call('POST', M, { token, body })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.result, ['m1'], 'no private type, no private document')
    assert.equal(r.headers.get('separe-visibility'), 'public')
  }
  assert.deepEqual((await h.call('POST', M, { token: admin, body: { query: Q, params: { s: 'a' } } })).json.result, ['m1', 'm2', 'ml'], 'without the flag: what the token reads')
  // Anonymous callers are unchanged (a private dataset needs a token); a token that cannot read the dataset is refused.
  assert.equal((await h.call('POST', M, { anonymous: true, body })).status, 404) // TES-743: like a missing dataset
  const forms = await h.token(['dictionary:register'])
  assert.equal((await h.call('POST', M, { token: forms, body })).status, 403)
  // No flag, no header.
  assert.equal((await h.call('POST', P, { token: read, body: { query: Q, params: { s: 'a' } } })).headers.get('separe-visibility'), null)
  // The SDK works on a private dataset with a token and the flag.
  const client = createClient({ projectId: h.pid, dataset: 'members', apiHost: 'http://cms.test', apiVersion: '2026-11-01', token: read,
    fetch: (u: string, i?: RequestInit) => Promise.resolve(h.http.request(u, i)) } as never)
  assert.deepEqual(await client.fetch(Q, { s: 'a' }, { visibility: 'public' }), ['m1'])
})
