// TES-601: anonymous GROQ queries spend a per-network budget of evaluation time (src/server/routes/data.ts). Cache hits
// are free; signed-in callers and tokens are not limited; an IPv6 /64 is one network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { CostBucket, networkKey } from '../src/lib/rate-limit.ts'
import { anonymousQueryBudget, ANONYMOUS_QUERY_BUDGET } from '../src/server/routes/data.ts'
import { loadGraphql } from '../src/graphql/build.ts'
import { runGraphql } from '../src/graphql/service.ts'
import { setInstanceModules } from '../src/modules.ts'

const trustProxy = process.env.SEPARE_TRUSTED_PROXIES
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests count as loopback peers: X-Forwarded-For is the client
const h = await securityHarness()
test.after(() => { h.cleanup(); if (trustProxy === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trustProxy })

const P = `/p/${h.pid}/v1/data/query/production`
const budget = anonymousQueryBudget(h.app)
let clock = 1_000_000
budget.now = () => clock

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
const mutations = Array.from({ length: 5 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'post', title: `Post ${i}` } }))
assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations } })).status, 200)
await h.call('POST', `/p/${h.pid}/v1/data/actions/production`, { body: { actions: mutations.map((m) => ({ actionType: 'sanity.action.document.publish', publishedId: m.create._id })) } })

const from = (ip: string) => ({ anonymous: true, headers: { 'x-forwarded-for': ip } })
const query = (q: string, ip: string, extra: Record<string, unknown> = {}) => h.call('POST', P, { ...from(ip), body: { query: q, ...extra } })
const get = (q: string, ip: string) => h.call('GET', `${P}?query=${encodeURIComponent(q)}`, from(ip))

test('CostBucket: spends, refuses when empty, refills, and charges a call in full', () => {
  const b = new CostBucket(1000, 100)
  let now = 0
  b.now = () => now
  assert.deepEqual(b.check('a'), { ok: true, remaining: 1000, retryAfter: 0 })
  b.charge('a', 600)
  assert.equal(b.check('a').remaining, 400)
  b.charge('a', 900) // more than is left: charged in full, the level goes below zero
  const d = b.check('a')
  assert.equal(d.ok, false)
  assert.equal(d.retryAfter, 5) // 500 below zero at 100 a second
  now += 5_001
  assert.equal(b.check('a').ok, true)
  now += 60_000
  assert.equal(b.check('a').remaining, 1000, 'never above the capacity')
  assert.equal(b.check('b').ok, true, 'keys are separate')
  b.charge('a', -5); b.charge('a', NaN)
  assert.equal(b.check('a').remaining, 1000, 'no negative or NaN charges')
})

test('TES-601: an anonymous cache miss spends the network budget, a hit does not', async () => {
  budget.reset()
  const key = networkKey('203.0.113.10')
  const r = await query('*[_type == "post"]{title, "n": 1}', '203.0.113.10')
  assert.equal(r.status, 200, r.text)
  const after = budget.check(key).remaining
  assert.ok(after < ANONYMOUS_QUERY_BUDGET.burstMs, 'the miss was charged')
  const hit = await query('*[_type == "post"]{title, "n": 1}', '203.0.113.10')
  assert.equal(hit.status, 200)
  assert.equal(budget.check(key).remaining, after, 'the hit cost nothing')
})

test('TES-601: an empty budget answers 429 query_rate_limited with Retry-After, for misses only', async () => {
  budget.reset()
  const ip = '203.0.113.20'
  const cached = '*[_type == "post"] | order(title asc)[0...2]{title}'
  assert.equal((await get(cached, ip)).status, 200) // cached before the budget runs out
  budget.charge(networkKey(ip), ANONYMOUS_QUERY_BUDGET.burstMs + 3_000) // 3 s below zero: 30 s at 100 ms a second
  const r = await get('*[_type == "post"]{_id, "x": 2}', ip)
  assert.equal(r.status, 429, r.text)
  assert.equal(r.json.error.code, 'query_rate_limited')
  assert.match(r.json.error.hint, /read token/)
  const wait = r.json.error.details.retryAfter
  assert.ok(wait === 30 || wait === 31, String(wait)) // plus what the first (uncached) GET cost
  assert.equal(r.headers.get('retry-after'), String(wait))
  assert.equal(r.json.error.details.budgetMs, ANONYMOUS_QUERY_BUDGET.burstMs)
  // POST too, and with a source map.
  assert.equal((await query('*[_type == "post"]{_id, "x": 3}', ip)).status, 429)
  // The cached query still answers: hits never spend the budget.
  const hit = await get(cached, ip)
  assert.equal(hit.status, 200, hit.text)
  assert.equal(hit.json.result.length, 2)
  // Another network is not affected; the same IPv6 /64 is one network.
  assert.equal((await query('*[_type == "post"]{_id, "x": 4}', '198.51.100.7')).status, 200)
  budget.charge(networkKey('2001:db8:5:6::1'), ANONYMOUS_QUERY_BUDGET.burstMs + 1)
  assert.equal((await query('*[_type == "post"]{_id, "x": 5}', '2001:db8:5:6:ffff::2')).status, 429, 'same /64')
  assert.equal((await query('*[_type == "post"]{_id, "x": 5}', '2001:db8:5:7::1')).status, 200, 'another /64')
  // The budget refills.
  clock += 32_000
  assert.equal((await get('*[_type == "post"]{_id, "x": 2}', ip)).status, 200)
})

test('TES-601: tokens, signed-in callers and the Studio are never limited', async () => {
  budget.reset()
  const ip = '203.0.113.30'
  budget.charge(networkKey(ip), ANONYMOUS_QUERY_BUDGET.burstMs * 10)
  assert.equal((await query('*[_type == "post"]{_id, "y": 1}', ip)).status, 429)
  const read = await h.token(['content:read'])
  const t = await h.call('POST', P, { token: read, headers: { 'x-forwarded-for': ip }, body: { query: '*[_type == "post"]{_id, "y": 2}' } })
  assert.equal(t.status, 200, t.text)
  const s = await h.call('POST', P, { headers: { 'x-forwarded-for': ip }, body: { query: '*[_type == "post"]{_id, "y": 3}', perspective: 'drafts' } })
  assert.equal(s.status, 200, s.text)
  assert.equal(budget.check(networkKey(ip)).ok, false, 'token and session queries charge nothing')
})

test('TES-601: a query that fails over the evaluation budget is still charged', async () => {
  budget.reset()
  const ip = '203.0.113.40'
  // Review: a parse error is charged too (at least the minimum), and with an empty budget it is a 429 as well.
  assert.equal((await query('*[_type == ', ip)).status, 400)
  assert.ok(budget.check(networkKey(ip)).remaining <= ANONYMOUS_QUERY_BUDGET.burstMs - ANONYMOUS_QUERY_BUDGET.minMissMs)
  const big = Array.from({ length: 9000 }, () => 'w*').join(' ')
  const before = budget.check(networkKey(ip)).remaining
  const r = await query('*[_type == "post"] | score(title match $q)', ip, { params: { q: big } })
  assert.ok(r.status === 200 || r.status === 422, r.text.slice(0, 200))
  assert.ok(budget.check(networkKey(ip)).remaining <= before - ANONYMOUS_QUERY_BUDGET.minMissMs, 'the evaluation time was charged')
  budget.charge(networkKey(ip), ANONYMOUS_QUERY_BUDGET.burstMs * 2)
  const refused = await query('*[_type == ', ip)
  assert.equal(refused.status, 429, 'an empty budget refuses parse errors too')
  assert.equal(refused.json.error.code, 'query_rate_limited')
})

test('TES-601 review: every unique cheap miss costs at least the minimum, so many of them are not free', async () => {
  budget.reset()
  const ip = '203.0.113.50', key = networkKey(ip)
  const n = 200
  for (let i = 0; i < n; i++) assert.equal((await query('*[_id == $id][0]{title}', ip, { params: { id: `p${i % 5}`, nonce: i } })).status, 200)
  assert.ok(budget.check(key).remaining <= ANONYMOUS_QUERY_BUDGET.burstMs - n * ANONYMOUS_QUERY_BUDGET.minMissMs, String(budget.check(key).remaining))
  // Repeats of one query are hits: free.
  await query('*[_id == $id][0]{title}', ip, { params: { id: 'p1', nonce: 0 } }) // a miss once
  const left = budget.check(key).remaining
  for (let i = 0; i < 20; i++) await query('*[_id == $id][0]{title}', ip, { params: { id: 'p1', nonce: 0 } })
  assert.equal(budget.check(key).remaining, left)
})

test('TES-601 review: a token that does not read the dataset (write-only) is metered like an anonymous caller', async () => {
  budget.reset()
  const ip = '203.0.113.60'
  const forms = await h.token(['dictionary:register'])
  const q = (x: number) => h.call('POST', P, { token: forms, headers: { 'x-forwarded-for': ip }, body: { query: `*[_type == "post"]{_id, "w": ${x}}` } })
  assert.equal((await q(1)).status, 200)
  assert.ok(budget.check(networkKey(ip)).remaining < ANONYMOUS_QUERY_BUDGET.burstMs, 'charged')
  budget.charge(networkKey(ip), ANONYMOUS_QUERY_BUDGET.burstMs * 2)
  const r = await q(2)
  assert.equal(r.status, 429, r.text)
})

test('TES-601 review: two networks cannot move unique anonymous results into the space of token and session results', async () => {
  budget.reset()
  const qc = h.app.content.queryCache
  const saved = { ...qc.options }
  Object.assign(qc.options, { maxEntries: 40 }) // anonymous: 10 entries
  qc.clear()
  try {
    // A website's server queries with its token (here: the owner's session): those results fill most of the cache.
    const site = Array.from({ length: 25 }, (_, i) => `*[_type == "post"][${i % 5}]{title, "i": ${i}}`)
    for (const q of site) assert.equal((await h.call('POST', P, { body: { query: q } })).status, 200)
    // The attack: network X misses each unique query once, network Y asks it again (a hit).
    for (let i = 0; i < 200; i++) {
      if (i % 50 === 0) budget.reset()
      await query('*[_id == $id][0]', '198.51.100.1', { params: { id: 'p1', n: i } })
      await query('*[_id == $id][0]', '198.51.100.2', { params: { id: 'p1', n: i } })
    }
    assert.ok(qc.stats().anonymous.entries <= 10, String(qc.stats().anonymous.entries))
    const before = qc.stats().hits
    for (const q of site) assert.equal((await h.call('POST', P, { body: { query: q } })).status, 200)
    assert.equal(qc.stats().hits - before, site.length, 'every token or session result is still cached')
  } finally { Object.assign(qc.options, saved); qc.clear() }
})

test('TES-601 review: large anonymous results cannot push token and session results out by bytes', async () => {
  budget.reset()
  const qc = h.app.content.queryCache
  const saved = { ...qc.options }
  Object.assign(qc.options, { maxEntries: 2000, maxBytes: 2_000_000, maxEntryBytes: 500_000 }) // anonymous: 500 KB, 62 KB per result
  qc.clear()
  try {
    const site = Array.from({ length: 20 }, (_, i) => `*[_type == "post"]{title, "i": ${i}}`)
    for (const q of site) await h.call('POST', P, { body: { query: q } })
    const pad = 'x'.repeat(40_000)
    for (let i = 0; i < 12; i++) assert.equal((await query('*[_type == "post"]{title, "pad": $pad, "n": $n}', '198.51.100.3', { params: { pad, n: i } })).status, 200)
    assert.ok(qc.stats().anonymous.bytes <= 500_000, String(qc.stats().anonymous.bytes))
    const before = qc.stats().hits
    for (const q of site) await h.call('POST', P, { body: { query: q } })
    assert.equal(qc.stats().hits - before, site.length, 'every token or session result is still cached')
  } finally { Object.assign(qc.options, saved); qc.clear() }
})


test('TES-756: a GraphQL operation of an anonymous caller spends the same budget; the same operation again is free, and one over the limits never runs', async () => {
  setInstanceModules(h.app, { graphql: true })
  budget.reset()
  const ip = '203.0.113.60', key = networkKey(ip)
  const G = `/p/${h.pid}/v1/data/graphql/production`
  const run = (query: string) => h.call('POST', G, { ...from(ip), body: { query } })
  const left = () => budget.check(key).remaining

  const wide = `{ ${Array.from({ length: 9 }, (_, i) => `a${i}: allPost(limit: 100) { _id title _createdAt }`).join(' ')} }`
  const first = await run(wide)
  assert.equal(first.status, 200, first.text)
  assert.equal(first.json.data.a8.length, 5)
  const after = left()
  assert.ok(after < ANONYMOUS_QUERY_BUDGET.burstMs, 'the miss was charged')
  assert.equal((await run(wide)).status, 200)
  assert.equal(left(), after, 'the same operation again cost nothing')

  // Refused from its text alone: nothing was read, and the network pays what every refused query costs.
  const over = await run(`{ ${Array.from({ length: 200 }, (_, i) => `a${i}: allPost(limit: 100) { title }`).join(' ')} }`)
  assert.deepEqual([over.status, over.json.errors[0].extensions.code], [400, 'graphql_too_complex'])
  assert.ok(after - left() < 20, String(after - left()))

  budget.charge(key, ANONYMOUS_QUERY_BUDGET.burstMs + 3_000)
  assert.equal((await run(wide)).status, 200, 'what is cached is still answered')
  for (const query of ['{ allPost { title } }', `${wide} `]) { // a new operation, and a cached result that needs a new response
    const r = await run(query)
    assert.equal(r.status, 429, r.text)
    assert.equal(r.json.errors[0].extensions.code, 'query_rate_limited')
    assert.ok(r.headers.get('retry-after'))
  }
  assert.equal((await h.call('POST', G, { ...from(ip), anonymous: false, token: await h.token(['content:read']), body: { query: '{ allPost { title } }' } })).status, 200, 'tokens are not limited')
})

test('GraphQL: the check of a new document spends the budget too, also when its result is cached', async () => {
  setInstanceModules(h.app, { graphql: true })
  budget.reset()
  const ip = '203.0.113.61', key = networkKey(ip)
  const run = async (query: string) => {
    const r = await h.call('POST', `/p/${h.pid}/v1/data/graphql/production`, { ...from(ip), body: { query } })
    return { status: r.status, code: r.json.errors?.[0].extensions.code as string | undefined }
  }
  const left = () => budget.check(key).remaining
  const known = '{ postCount }'
  assert.equal((await run(known)).status, 200)

  // Other texts of a cached query: the result is a hit, the check is not.
  let before = left()
  for (let i = 1; i <= 101; i++) assert.equal((await run(`{ postCount }${' '.repeat(i)}`)).status, 200)
  assert.ok(before - left() >= 101 * ANONYMOUS_QUERY_BUDGET.minMissMs * 0.9, String(before - left()))
  // More documents than a schema keeps: the first one is checked again, and paid again.
  before = left()
  assert.equal((await run(known)).status, 200)
  assert.ok(before - left() > 0, 'checked again')
  before = left()
  assert.equal((await run(known)).status, 200)
  assert.equal(left(), before, 'a document that is known, with its result cached, is free')

  budget.charge(key, ANONYMOUS_QUERY_BUDGET.burstMs + 3_000)
  assert.deepEqual(await run(known), { status: 200, code: undefined }, 'still answered')
  // The budget is asked before the document is parsed and validated: each of these has an error of its own to report.
  const g = await loadGraphql(), project = h.app.project(h.pid)
  const ctx = { project, ds: h.app.dataset(project), access: h.app.identity.access({ kind: 'anonymous' }, h.pid) }
  for (const query of ['{ postCount', '{ nothing }', 'mutation { a }']) {
    assert.deepEqual(await run(query), { status: 429, code: 'query_rate_limited' }, query)
    assert.throws(() => runGraphql(g, h.app, ctx, { query }, 'published', { readsSchema: false, anonymous: true, beforeEvaluate: () => { throw new Error('refused') } }), /^Error: refused$/, query)
  }
})
