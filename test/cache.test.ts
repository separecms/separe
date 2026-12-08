// WS-M: query result cache, HTTP caching (ETag/304, Cache-Control, tags), metrics, invalidation, CDN purge, and
// the guarantees: no cached result crosses principals with different scopes, private types never reach anonymous or
// write-only principals, drafts/raw never get public caching.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { QueryCache, etagOf } from '../src/cache/query-cache.ts'
import { purger } from '../src/cache/index.ts'
import { requestsFor } from '../src/cache/purge.ts'
import { etagMatches } from '../src/cache/http.ts'

// ---------------------------------------------------------------- unit: the LRU
const payload = (s: string) => ({ resultJson: s, tagsJson: '[]', cacheTags: [], etag: etagOf('q', s, '[]'), ms: 1 })

test('query cache: LRU by entries and bytes, TTL, generations, oversize entries, stats', () => {
  let now = 1000
  const c = new QueryCache({ enabled: true, maxEntries: 3, maxBytes: 10_000, ttlMs: 5000, timeTtlMs: 1000, maxEntryBytes: 4000 })
  c.now = () => now
  for (const k of ['a', 'b', 'c']) assert.ok(c.set(k, 'p1', 'ds1', 1, payload(k), 5000))
  assert.ok(c.get('a', 'p1', 'ds1', 1)) // a becomes most recent
  c.set('d', 'p1', 'ds1', 1, payload('d'), 5000) // evicts b (least recently used)
  assert.equal(c.get('b', 'p1', 'ds1', 1), undefined)
  assert.ok(c.get('a', 'p1', 'ds1', 1) && c.get('c', 'p1', 'ds1', 1) && c.get('d', 'p1', 'ds1', 1))
  assert.equal(c.stats('p1').evictions, 1)
  // Bytes bound: one big entry pushes the others out; an entry over maxEntryBytes is refused.
  assert.equal(c.set('huge', 'p1', 'ds1', 1, payload('x'.repeat(3000)), 5000), false)
  assert.equal(c.stats().tooLarge, 1)
  assert.ok(c.set('big', 'p1', 'ds1', 1, payload('x'.repeat(1700)), 5000))
  assert.ok(c.stats().bytes <= 10_000)
  // TTL
  now += 5001
  assert.equal(c.get('big', 'p1', 'ds1', 1), undefined)
  assert.ok(c.stats('p1').expirations >= 1)
  // A newer generation drops the dataset's entries (other datasets keep theirs).
  c.set('e', 'p1', 'ds1', 1, payload('e'), 5000)
  c.set('f', 'p1', 'ds2', 7, payload('f'), 5000)
  assert.equal(c.get('e', 'p1', 'ds1', 2), undefined)
  assert.ok(c.stats('p1').invalidations >= 1)
  assert.ok(c.get('f', 'p1', 'ds2', 7))
  // Per-project invalidation and stats.
  c.set('g', 'p2', 'ds3', 1, payload('g'), 5000)
  assert.equal(c.invalidate('p2'), 1)
  assert.equal(c.get('g', 'p2', 'ds3', 1), undefined)
  const s = c.stats('p1')
  assert.ok(s.hits >= 4 && s.misses >= 2 && typeof s.hitRatio === 'number')
})

test('TES-601: anonymous results live in their own quarter (entries and bytes) and never push out the others', () => {
  const c = new QueryCache({ enabled: true, maxEntries: 8, maxBytes: 40_000, ttlMs: 5000, timeTtlMs: 1000, maxEntryBytes: 10_000 }) // anonymous: 2 entries, 10,000 bytes, 1,250 per entry
  for (const k of ['t1', 't2', 't3', 't4', 't5', 't6']) assert.ok(c.set(k, 'p1', 'ds1', 1, payload(k), 5000))
  // By count: many unique anonymous results churn two slots.
  for (let i = 0; i < 50; i++) c.set(`anon${i}`, 'p1', 'ds1', 1, payload('x'), 5000, true)
  assert.deepEqual(c.stats().anonymous.entries, 2)
  for (const k of ['t1', 't2', 't3', 't4', 't5', 't6']) assert.ok(c.get(k, 'p1', 'ds1', 1), `${k} kept`)
  // Hits from anywhere never move an anonymous result into the other segment.
  for (let i = 0; i < 5; i++) c.get('anon49', 'p1', 'ds1', 1)
  c.set('anon50', 'p1', 'ds1', 1, payload('x'), 5000, true)
  c.set('anon51', 'p1', 'ds1', 1, payload('x'), 5000, true)
  assert.equal(c.get('anon49', 'p1', 'ds1', 1), undefined, 'still anonymous: pushed out by newer anonymous results')
  // By bytes: a large anonymous result is not stored, and several medium ones fill only their quarter.
  assert.equal(c.set('big', 'p1', 'ds1', 1, payload('x'.repeat(2000)), 5000, true), false)
  for (let i = 0; i < 20; i++) c.set(`mid${i}`, 'p1', 'ds1', 1, payload('x'.repeat(500)), 5000, true)
  assert.ok(c.stats().anonymous.bytes <= 10_000)
  for (const k of ['t1', 't2', 't3', 't4', 't5', 't6']) assert.ok(c.get(k, 'p1', 'ds1', 1), `${k} kept after the large ones`)
  // Results for tokens and sessions keep the whole cache: they push out anonymous results when it is full.
  c.set('t7', 'p1', 'ds1', 1, payload('t7'), 5000)
  c.set('t8', 'p1', 'ds1', 1, payload('t8'), 5000)
  c.set('t9', 'p1', 'ds1', 1, payload('t9'), 5000)
  assert.equal(c.stats().entries, 8)
  assert.ok(c.stats().anonymous.entries <= 1)
  assert.ok(c.get('t9', 'p1', 'ds1', 1))
  assert.equal(c.stats('p1').anonymous.entries, c.stats().anonymous.entries)
})


test('If-None-Match: weak comparison, lists and *', () => {
  assert.ok(etagMatches('"abc"', '"abc"'))
  assert.ok(etagMatches('W/"abc"', '"abc"'))
  assert.ok(etagMatches('"x", "abc"', '"abc"'))
  assert.ok(etagMatches('*', '"abc"'))
  assert.ok(!etagMatches('"abd"', '"abc"'))
  assert.ok(!etagMatches(undefined, '"abc"'))
})

// ---------------------------------------------------------------- integration
const dir = mkdtempSync(join(tmpdir(), 'separe-cache-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
process.env.SEPARE_METRICS_TOKEN = 'metrics-secret'
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const http = createHttpApp(app)
let pid = ''
const tok: Record<string, string> = {}
let ownerSession: { cookie: string; headers: Record<string, string> } = { cookie: '', headers: {} } // the instance admin (env: references)
let scopedCookie = ''

async function call(method: string, path: string, opts: { token?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
/** The in-process cache outcome of one request, from the project's counters (anonymous responses carry no header). */
async function cached(path: string, opts: Parameters<typeof call>[2] = {}) {
  const before = app.content.queryCache.stats(pid)
  const res = await call('GET', path, opts)
  const after = app.content.queryCache.stats(pid)
  const cache = after.hits > before.hits ? 'HIT' : after.bypasses > before.bypasses ? 'BYPASS' : after.misses > before.misses ? 'MISS' : 'NONE'
  return { ...res, cache }
}
const q = (query: string, params: Record<string, unknown> = {}, ds = 'production', extra = '') =>
  `/p/${pid}/v1/data/query/${ds}?query=${encodeURIComponent(query)}${Object.entries(params).map(([k, v]) => `&${encodeURIComponent('$' + k)}=${encodeURIComponent(JSON.stringify(v))}`).join('')}${extra}`

test('setup: public and private types, a private dataset, tokens and a scoped member', async () => {
  const owner = app.admin.createUser({ email: 'owner@cache.test', name: 'Owner', passwordHash: await hashPassword('password1234'), isInstanceAdmin: true })
  const project = app.admin.createProject({ name: 'Cache', ownerId: owner.id })
  pid = project.id
  app.admin.createDataset(pid, 'staging', 'private')
  app.schemas.save(pid, { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
    { name: 'secretNote', type: 'document', visibility: 'private', fields: [{ name: 'text', type: 'string' }] },
  ] } as any, { via: 'code', author: owner.id, force: true })
  for (const ds of ['production', 'staging']) {
    const ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), ds), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
    app.content.actions(ctx as any, [
      { actionType: 'create', type: 'author', id: 'a1', attributes: { name: 'Ada' } }, { actionType: 'publish', id: 'a1' },
      { actionType: 'create', type: 'post', id: 'p1', attributes: { title: 'Hello', slug: 'hello', author: 'a1' } }, { actionType: 'publish', id: 'p1' },
      { actionType: 'create', type: 'post', id: 'p2', attributes: { title: 'Second', slug: 'second' } }, { actionType: 'publish', id: 'p2' },
      { actionType: 'create', type: 'secretNote', id: 's1', attributes: { text: 'top secret' } }, { actionType: 'publish', id: 's1' },
    ])
  }
  const mk = (label: string, permissions: any[]) => app.admin.createToken({ projectId: pid, label, permissions }).secret
  tok.admin = mk('admin', ['admin'])
  tok.read = mk('read', ['content:read'])
  // WS-S (TES-217): tokens read private types only when granted.
  tok.priv = app.admin.createToken({ projectId: pid, label: 'private reader', permissions: ['content:read'], types: { read: null, write: null } }).secret
  tok.writeOnly = mk('forms', ['content:create'])
  // Every permission but content:create implies content:read, so "no read on production" is a token for another dataset.
  tok.otherDs = app.admin.createToken({ projectId: pid, label: 'staging only', permissions: ['content:read'], datasets: ['staging'] }).secret
  // A member whose custom role reads posts only (C15 types.read): applies to drafts/raw and private datasets.
  const role = app.identity.store.createRole(pid, { name: 'Posts only', permissions: ['content:read', 'content:write'], types: { read: ['post'], write: ['post'] } })
  const user = app.admin.createUser({ email: 'scoped@cache.test', name: 'Scoped', passwordHash: await hashPassword('password1234') })
  app.identity.store.setMember(pid, user.id, 'viewer', role.id)
  const login = await call('POST', '/v1/auth/login', { body: { email: 'scoped@cache.test', password: 'password1234' } })
  assert.equal(login.status, 200)
  scopedCookie = login.headers.get('set-cookie')!.split(';')[0]
  const ownerLogin = await call('POST', '/v1/auth/login', { body: { email: 'owner@cache.test', password: 'password1234' } })
  ownerSession = { cookie: ownerLogin.headers.get('set-cookie')!.split(';')[0], headers: { 'x-csrf-token': ownerLogin.json.csrfToken } }
})

test('anonymous delivery: MISS then HIT, strong ETag, 304, public Cache-Control with s-maxage, tags, Vary', async () => {
  const path = q('*[_type == "post"] | order(title){_id, title}')
  const a = await cached(path)
  assert.equal(a.status, 200)
  assert.equal(a.cache, 'MISS')
  assert.equal(a.headers.get('x-separe-cache'), null, 'no cache status for anonymous callers (write side channel)')
  assert.equal(a.headers.get('server-timing'), null)
  assert.deepEqual(a.json.result.map((d: any) => d._id), ['p1', 'p2'])
  const etag = a.headers.get('etag')!
  assert.match(etag, /^"[\w-]+"$/, 'strong ETag')
  assert.equal(a.headers.get('cache-control'), 'public, max-age=60, s-maxage=60, stale-while-revalidate=600')
  const tags = a.headers.get('cache-tag')!.split(',')
  for (const t of [`separe:${pid}`, `separe:${pid}:ds:production`, `separe:${pid}:type:post`, `separe:${pid}:doc:p1`]) assert.ok(tags.includes(t), t)
  assert.equal(a.headers.get('surrogate-key'), tags.join(' '))
  assert.match(a.headers.get('vary')!, /Authorization/)
  assert.match(a.headers.get('vary')!, /Cookie/)
  assert.ok(a.json.cacheTags.includes(`separe:${pid}:type:post`))

  const b = await cached(path)
  assert.equal(b.cache, 'HIT')
  assert.equal(b.text, a.text, 'a hit returns the same body')
  assert.equal(b.headers.get('etag'), etag)
  for (const inm of [etag, `W/${etag}`, `"nope", ${etag}`, '*']) {
    const c = await call('GET', path, { headers: { 'if-none-match': inm } })
    assert.equal(c.status, 304, inm)
    assert.equal(c.text, '')
    assert.equal(c.headers.get('etag'), etag)
  }
  assert.equal((await call('GET', path, { headers: { 'if-none-match': '"other"' } })).status, 200)
})

test('TES-607: a type filter by parameter is tagged with the types from params (Cache-Tag and cacheTags)', async () => {
  const typed = await call('GET', q('*[_type == $type]{_id}', { type: 'post' }))
  assert.equal(typed.status, 200)
  const tags = typed.headers.get('cache-tag')!.split(',')
  assert.ok(tags.includes(`separe:${pid}:type:post`))
  assert.ok(!tags.includes(`separe:${pid}:untyped`))
  assert.ok(typed.json.cacheTags.includes(`separe:${pid}:type:post`))
  // The same query text with another parameter value is another cache entry with its own tags.
  const other = await call('GET', q('*[_type == $type]{_id}', { type: 'page' }))
  assert.ok(other.json.cacheTags.includes(`separe:${pid}:type:page`))
  assert.ok(!other.json.cacheTags.includes(`separe:${pid}:type:post`))
  // `||` around the type test: every change may affect the result.
  const any = await call('GET', q('*[_type == "post" || _id == "x"]{_id}'))
  assert.ok(any.json.cacheTags.includes(`separe:${pid}:untyped`))
  assert.ok(any.headers.get('cache-tag')!.split(',').includes(`separe:${pid}:untyped`))
})

test('automatic expiry: a publish invalidates; a draft edit misses in-process but keeps the published ETag', async () => {
  const path = q('*[_type == "post"] | order(title){_id, title}')
  const etag = (await call('GET', path)).headers.get('etag')!
  // Draft edit: generation changes (MISS), published result does not (same ETag → 304).
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tok.admin, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Draft title' } } }] } })).status, 200)
  const d = await cached(path, { headers: { 'if-none-match': etag } })
  assert.equal(d.status, 304)
  assert.equal(d.cache, 'MISS')
  // Publish: new result, new ETag.
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tok.admin, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })).status, 200)
  const p = await call('GET', path, { headers: { 'if-none-match': etag } })
  assert.equal(p.status, 200)
  assert.notEqual(p.headers.get('etag'), etag)
  assert.ok(p.json.result.some((x: any) => x.title === 'Draft title'))
})

test('authenticated, drafts and raw reads are private, no-store (with ETag) and carry no CDN tags', async () => {
  for (const [token, extra] of [[tok.read, ''], [tok.read, '&perspective=drafts'], [tok.admin, '&perspective=raw']]) {
    const path = q('*[_type == "post"]{_id}', {}, 'production', extra)
    const r = await call('GET', path, { token })
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    assert.equal(r.headers.get('cache-tag'), null)
    assert.equal(r.headers.get('surrogate-key'), null)
    const etag = r.headers.get('etag')!
    assert.ok(etag)
    assert.equal((await call('GET', path, { token, headers: { 'if-none-match': etag } })).status, 304)
  }
  // Private dataset, POST queries: never public either.
  assert.equal((await call('GET', q('*[_type == "post"]{_id}', {}, 'staging'), { token: tok.read })).headers.get('cache-control'), 'private, no-store')
  const post = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '*[_type == "post"]{_id}' } })
  assert.equal(post.status, 200)
  assert.equal(post.headers.get('cache-control'), 'private, no-store')
  assert.equal(post.headers.get('etag'), null)
})

test('leak: a cached private-type result never reaches anonymous readers (either order)', async () => {
  const path = q('*[_type == "secretNote"]{_id, text}')
  const full = await call('GET', path, { token: tok.priv })
  assert.deepEqual(full.json.result, [{ _id: 's1', text: 'top secret' }])
  assert.equal((await call('GET', path, { token: tok.priv })).headers.get('x-separe-cache'), 'HIT')
  const anon = await call('GET', path)
  assert.deepEqual(anon.json.result, [])
  assert.ok(!anon.text.includes('top secret'))
  assert.notEqual(anon.headers.get('etag'), full.headers.get('etag'))
  // Reverse order with a new query: anonymous first, then the token still sees the private document.
  const path2 = q('*[_type == "secretNote" && defined(text)]._id')
  assert.deepEqual((await call('GET', path2)).json.result, [])
  assert.deepEqual((await call('GET', path2, { token: tok.priv })).json.result, ['s1'])
  // Same permissions without the private-type grant (WS-S): a different scope, so no shared entry.
  assert.deepEqual((await call('GET', path, { token: tok.read })).json.result, [])
  assert.equal((await call('GET', q('count(*[_type == "secretNote"])'), { token: tok.read })).json.result, 0)
  // A token without content:read on this dataset reads like the public: no private documents with a warm cache.
  assert.deepEqual((await call('GET', path, { token: tok.otherDs })).json.result, [])
  // Derefs and counts through the cache stay closed too.
  assert.equal((await call('GET', q('count(*[_type == "secretNote"])'), { token: tok.priv })).json.result, 1)
  assert.equal((await call('GET', q('count(*[_type == "secretNote"])'))).json.result, 0)
})

test('leak: write-only tokens and anonymous callers are refused before any cache lookup', async () => {
  const path = q('*[_type == "post"]{_id}')
  await call('GET', path, { token: tok.read })
  await call('GET', path)
  const w = await call('GET', path, { token: tok.writeOnly })
  assert.equal(w.status, 403)
  assert.equal(w.json.error.code, 'write_only_token')
  // Private dataset: cached for a reader, still 401 for anonymous.
  const priv = q('*[_type == "post"]{_id}', {}, 'staging')
  assert.equal((await call('GET', priv, { token: tok.priv })).status, 200)
  assert.equal((await call('GET', priv, { token: tok.priv })).headers.get('x-separe-cache'), 'HIT')
  assert.equal((await call('GET', priv)).status, 404) // TES-743: a private dataset answers like a missing one
  // Drafts perspective: cached for a reader, still 401 for anonymous.
  const drafts = q('*[_type == "post"]{_id, title}', {}, 'production', '&perspective=drafts')
  await call('GET', drafts, { token: tok.read })
  assert.equal((await call('GET', drafts)).status, 401)
})

test('leak: principals with different type scopes never share a cached result', async () => {
  const path = q('*[_type in ["post", "secretNote", "author"]] | order(_id)._id', {}, 'staging')
  const full = await call('GET', path, { token: tok.priv })
  assert.deepEqual(full.json.result, ['a1', 'p1', 'p2', 's1'])
  assert.deepEqual((await call('GET', path, { token: tok.read })).json.result, ['a1', 'p1', 'p2'])
  const scoped = await call('GET', path, { cookie: scopedCookie })
  assert.equal(scoped.status, 200)
  assert.deepEqual(scoped.json.result, ['p1', 'p2'])
  assert.equal(scoped.headers.get('x-separe-cache'), 'MISS')
  assert.equal(scoped.headers.get('cache-control'), 'private, no-store')
  // And back: the full reader still gets everything (from its own entry).
  const again = await call('GET', path, { token: tok.priv })
  assert.deepEqual(again.json.result, ['a1', 'p1', 'p2', 's1'])
  assert.equal(again.headers.get('x-separe-cache'), 'HIT')
  // Same on the drafts perspective of a public dataset (scopes apply to drafts/raw).
  const d = q('*[_type in ["post", "author"]] | order(_id)._id', {}, 'production', '&perspective=drafts')
  assert.deepEqual((await call('GET', d, { token: tok.read })).json.result, ['a1', 'p1', 'p2'])
  assert.deepEqual((await call('GET', d, { cookie: scopedCookie })).json.result, ['p1', 'p2'])
})

test('drafts never leak into published results through the cache', async () => {
  const ctxPath = (extra: string) => q('*[_id == "p2"][0].title', {}, 'production', extra)
  await call('POST', `/p/${pid}/v1/data/actions/production`, { token: tok.admin, body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Unpublished draft' } } }] } })
  assert.equal((await call('GET', ctxPath('&perspective=drafts'), { token: tok.read })).json.result, 'Unpublished draft')
  assert.equal((await call('GET', ctxPath(''), { token: tok.read })).json.result, 'Second')
  assert.equal((await call('GET', ctxPath(''))).json.result, 'Second')
})

test('per-project settings.cache: HTTP lifetimes, query cache switch, validation', async () => {
  const set = (cache: unknown) => call('PATCH', `/v1/projects/${pid}`, { token: tok.admin, body: { settings: { cache } } })
  assert.equal((await set({ maxAge: 10, sMaxAge: 300, staleWhileRevalidate: 30 })).status, 200)
  const r = await call('GET', q('*[_type == "author"]{name}'))
  assert.equal(r.headers.get('cache-control'), 'public, max-age=10, s-maxage=300, stale-while-revalidate=30')
  assert.equal((await set({ query: false })).status, 200)
  assert.equal((await cached(q('*[_type == "author"]{name}'))).cache, 'BYPASS')
  assert.equal((await call('GET', q('*[_type == "author"]{name}'), { token: tok.priv })).headers.get('x-separe-cache'), 'BYPASS')
  for (const bad of [{ maxAge: -1 }, { maxAge: 'soon' }, { nope: 1 }, { purge: { provider: 'cloudflare', zoneId: 'z', apiToken: 'plain-secret' } }, { purge: { provider: 'generic', url: 'ftp://x' } },
    { purge: { provider: 'generic', url: 'https://purge.test', headers: { 'X-Api-Key': 'plain' } } }, { purge: { provider: 'fastly', apiToken: 'env:FASTLY' } }]) {
    const res = await set(bad)
    assert.equal(res.status, 400, JSON.stringify(bad))
    assert.equal(res.json.error.code, 'invalid_cache_settings')
    assert.ok(res.json.error.hint)
  }
  assert.equal((await set(null)).status, 200)
  assert.equal((await call('GET', q('*[_type == "author"]{name}'))).headers.get('cache-control'), 'public, max-age=60, s-maxage=60, stale-while-revalidate=600')
})

test('time-dependent queries expire after the short TTL', async () => {
  const qc = app.content.queryCache
  const real = qc.now
  let now = Date.now()
  qc.now = () => now
  try {
    const path = q('{"at": now(), "n": count(*[_type == "post"])}')
    assert.equal((await cached(path)).cache, 'MISS')
    assert.equal((await cached(path)).cache, 'HIT')
    now += qc.options.timeTtlMs + 1
    assert.equal((await cached(path)).cache, 'MISS')
    // A plain query keeps its entry for the normal TTL.
    const plain = q('count(*[_type == "post"])')
    await call('GET', plain)
    now += qc.options.timeTtlMs + 1
    assert.equal((await cached(plain)).cache, 'HIT')
  } finally { qc.now = real }
})

test('single documents: public caching for anonymous reads, ETag and 304', async () => {
  const r = await call('GET', `/p/${pid}/v1/data/doc/production/p1,p2`)
  assert.equal(r.status, 200)
  assert.match(r.headers.get('cache-control')!, /^public, /)
  assert.ok(r.headers.get('cache-tag')!.includes(`separe:${pid}:doc:p1`))
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/p1,p2`, { headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
  const t = await call('GET', `/p/${pid}/v1/data/doc/production/p1`, { token: tok.read })
  assert.equal(t.headers.get('cache-control'), 'private, no-store')
  // Private documents stay hidden from anonymous readers.
  assert.deepEqual((await call('GET', `/p/${pid}/v1/data/doc/production/s1`)).json.documents, [])
})

test('TES-473: POST /data/doc reads a list of ids with the same rules; never cached; private datasets refused', async () => {
  const r = await call('POST', `/p/${pid}/v1/data/doc/production`, { body: { ids: ['p1', 'p2', 's1'] } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.documents.map((d: any) => d._id).sort(), ['p1', 'p2'], 'the private document stays hidden from anonymous readers')
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.equal(r.headers.get('cache-tag'), null)
  // Denied: anonymous on a private dataset; a bad body or more than 100 ids is a 400 with a hint.
  assert.equal((await call('POST', `/p/${pid}/v1/data/doc/staging`, { body: { ids: ['p1'] } })).status, 404) // TES-743
  assert.equal((await call('POST', `/p/${pid}/v1/data/doc/production`, { body: { ids: 'p1' } })).status, 400)
  const many = await call('POST', `/p/${pid}/v1/data/doc/production`, { body: { ids: Array.from({ length: 101 }, (_, i) => `x${i}`) } })
  assert.equal(many.status, 400)
  assert.ok(many.json.error.hint)
  assert.equal((await call('POST', `/p/${pid}/v1/data/doc/staging`, { token: tok.read, body: { ids: ['p1'] } })).status, 200)
})

test('metrics and cache status: admins and the metrics token only', async () => {
  assert.equal((await call('GET', '/v1/instance/metrics')).status, 401)
  assert.equal((await call('GET', '/v1/instance/metrics', { token: tok.admin })).status, 403) // a project token is not an instance admin
  const m = await call('GET', '/v1/instance/metrics', { token: 'metrics-secret' })
  assert.equal(m.status, 200)
  assert.ok(m.json.queryCache.hits > 0 && m.json.queryCache.misses > 0)
  assert.ok(m.json.process.rss > 0)
  const prom = await call('GET', '/v1/instance/metrics?format=prometheus', { token: 'metrics-secret' })
  assert.match(prom.text, /^separe_query_cache_hits_total \d+$/m)
  assert.equal((await call('GET', `/v1/projects/${pid}/cache`)).status, 401)
  assert.equal((await call('GET', `/v1/projects/${pid}/cache`, { token: tok.read })).status, 403)
  const s = await call('GET', `/v1/projects/${pid}/cache`, { token: tok.admin })
  assert.equal(s.status, 200)
  assert.equal(s.json.queryCache.enabled, true)
  assert.ok(s.json.queryCache.project.hits > 0)
  assert.deepEqual(s.json.http.public, { maxAge: 60, sMaxAge: 60, staleWhileRevalidate: 600 })
  // Invalidate: the next read misses.
  const path = q('*[_type == "author"][0].name')
  await call('GET', path)
  assert.equal((await cached(path)).cache, 'HIT')
  assert.equal((await call('POST', `/v1/projects/${pid}/cache/invalidate`, { token: tok.read, body: {} })).status, 403)
  const inv = await call('POST', `/v1/projects/${pid}/cache/invalidate`, { token: tok.admin, body: { dataset: 'production' } })
  assert.equal(inv.status, 200)
  assert.ok(inv.json.dropped > 0)
  assert.equal((await cached(path)).cache, 'MISS')
})

test('CDN purge on publish: public changes only, batched, generic / Cloudflare / Fastly requests', async () => {
  const sent: { url: string; init: { method: string; headers: Record<string, string>; body: string } }[] = []
  const p = purger(app)
  p.send = async (url, init) => { sent.push({ url, init }); return { status: 200, text: '{}' } }
  p.delayMs = 5
  process.env.PURGE_KEY = 'k-123'
  const purgeSettings = { settings: { cache: { purge: { provider: 'generic', url: 'https://purge.test/hook', headers: { 'X-Purge-Key': 'env:PURGE_KEY' } } } } }
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { token: tok.admin, body: purgeSettings })).status, 403, 'only instance admins set env: references')
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { ...ownerSession, body: purgeSettings })).status, 200)
  const act = (actions: unknown[], ds = 'production') => call('POST', `/p/${pid}/v1/data/actions/${ds}`, { token: tok.admin, body: { actions } })
  // Draft-only edits, private types and private datasets do not purge.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'a1', patch: { set: { name: 'Draft' } } }])
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { set: { text: 'x' } } }, { actionType: 'sanity.action.document.publish', publishedId: 's1' }])
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'Staging' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }], 'staging')
  await p.drain()
  assert.equal(sent.length, 0)
  // Two publishes in a burst: one purge request with the dataset tag.
  await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a1' }])
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p2', patch: { set: { title: 'Again' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  await p.drain()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].url, 'https://purge.test/hook')
  assert.equal((sent[0].init.headers as Record<string, string>)['x-purge-key'], 'k-123')
  const body = JSON.parse(String(sent[0].init.body))
  assert.deepEqual(body.tags, [`separe:${pid}:ds:production`])
  assert.deepEqual(body.documents.map((d: any) => d._id).sort(), ['a1', 'p2'])
  const st = await call('GET', `/v1/projects/${pid}/cache`, { token: tok.admin })
  assert.equal(st.json.purge.sent, 1)
  assert.ok(!JSON.stringify(st.json).includes('k-123'), 'no secrets in the status')
  // Manual purge through the invalidate endpoint.
  const inv = await call('POST', `/v1/projects/${pid}/cache/invalidate`, { token: tok.admin, body: { purgeCdn: true } })
  assert.deepEqual(inv.json.purged, [`separe:${pid}:ds:production`])
  assert.equal(sent.length, 2)
  // Provider request shapes (tags scope).
  process.env.CF_TOKEN = 'cf-1'
  const cf = requestsFor({ provider: 'cloudflare', zoneId: 'zone1', apiToken: 'env:CF_TOKEN', scope: 'tags' }, pid, 'production', [`separe:${pid}:type:post`, `separe:${pid}:doc:p1`], [])
  assert.equal(cf[0].url, 'https://api.cloudflare.com/client/v4/zones/zone1/purge_cache')
  assert.equal(cf[0].headers.authorization, 'Bearer cf-1')
  assert.deepEqual(JSON.parse(cf[0].body), { tags: [`separe:${pid}:type:post`, `separe:${pid}:doc:p1`] })
  process.env.FASTLY_TOKEN = 'f-1'
  const fa = requestsFor({ provider: 'fastly', serviceId: 'svc', apiToken: 'env:FASTLY_TOKEN' }, pid, 'production', ['a', 'b'], [])
  assert.equal(fa[0].url, 'https://api.fastly.com/service/svc/purge')
  assert.equal(fa[0].headers['surrogate-key'], 'a b')
  assert.equal(fa[0].headers['fastly-key'], 'f-1')
  await call('PATCH', `/v1/projects/${pid}`, { token: tok.admin, body: { settings: { cache: null } } })
})

test('MCP: cache_status is an admin tool; the query tool goes through the cache', async () => {
  const rpc = (token: string, method: string, params: unknown) => call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
  const names = async (token: string) => (await rpc(token, 'tools/list', {})).json.result.tools.map((t: any) => t.name)
  // 0.17: the cache status is an admin route reached through call_api; a reader is refused by the route itself.
  const status = await rpc(tok.admin, 'tools/call', { name: 'call_api', arguments: { path: `/v1/projects/${pid}/cache` } })
  assert.equal(status.json.result.isError, false, JSON.stringify(status.json).slice(0, 300))
  assert.ok(!(await names(tok.read)).includes('cache_status'))
  const denied = await rpc(tok.read, 'tools/call', { name: 'call_api', arguments: { path: `/v1/projects/${pid}/cache` } })
  assert.ok(denied.json.error || denied.json.result?.isError, JSON.stringify(denied.json).slice(0, 200))
  const before = app.content.queryCache.stats(pid).hits
  for (let i = 0; i < 2; i++) {
    const r = await rpc(tok.read, 'tools/call', { name: 'query', arguments: { query: '*[_type == "post"] | order(_id)._id', perspective: 'published' } })
    assert.deepEqual(JSON.parse(r.json.result.content[0].text).result, ['p1', 'p2'])
  }
  assert.ok(app.content.queryCache.stats(pid).hits > before)
  const st = JSON.parse((await rpc(tok.admin, 'tools/call', { name: 'call_api', arguments: { path: `/v1/projects/${pid}/cache` } })).json.result.content[0].text)
  assert.ok(st.queryCache.project.hits > 0, JSON.stringify(st).slice(0, 300))
  const s = await rpc(tok.admin, 'tools/call', { name: 'call_api', arguments: { method: 'POST', path: `/v1/projects/${pid}/cache/invalidate`, body: {} } })
  const out = JSON.parse(s.json.result.content[0].text)
  assert.ok(out.dropped >= 1 || out.invalidated?.dropped >= 1 || JSON.stringify(out).includes('dropped'), JSON.stringify(out))
})

test('TES-011 guards: the WS-S evaluation budget applies to cached queries (422), 64 KB parameters', async () => {
  const prev = process.env.SEPARE_QUERY_BUDGET
  process.env.SEPARE_QUERY_BUDGET = '20'
  try {
    // O(n²): a sub-query per document.
    const heavy = await call('GET', q('*[_type == "post"]{"others": *[_type == "post" && _id != ^._id]{_id, title}}'), { token: tok.read })
    assert.equal(heavy.status, 422)
    assert.equal(heavy.json.error.code, 'query_too_expensive')
    assert.match(heavy.json.error.hint, /SEPARE_QUERY_BUDGET/)
    process.env.SEPARE_QUERY_BUDGET = '0' // unlimited
    assert.equal((await call('GET', q('*[_type == "post"]{"others": *[_type == "post" && _id != ^._id]{_id, title}}'), { token: tok.read })).status, 200)
  } finally {
    if (prev === undefined) delete process.env.SEPARE_QUERY_BUDGET
    else process.env.SEPARE_QUERY_BUDGET = prev
  }
  const big = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '*[_id in $ids]', params: { ids: Array.from({ length: 9000 }, (_, i) => `document-id-${i}`) } } })
  assert.equal(big.status, 400)
  assert.equal(big.json.error.code, 'param_too_large')
})
