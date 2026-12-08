// WS-Y (0.6 security audit): GROQ-lite functions whose work grows with their arguments are charged against the
// query budget, so one anonymous query on a public dataset cannot block the server (Y-01 match/score, Y-02 geo::*).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { runQuery, viewFromDocs } from '../src/query/index.ts'

const body = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ')
const docs = Array.from({ length: 20 }, (_, i) => ({ _id: `d${i}`, _type: 'post', title: `Post ${i}`, body }))
const v = viewFromDocs(docs)
const BUDGET = 20_000_000

const ring = (n: number, off: number) => ({ type: 'Polygon', coordinates: [Array.from({ length: n }, (_, i) => [Math.cos(i / n * 6.28) + off, Math.sin(i / n * 6.28)])] })

test('Y-01: match and score() charge the words they compare (a 50 KB $q cannot run for seconds)', () => {
  // 9000 terms that all match the last word of a 3000-word body: before the fix ~1.5 s for 20 documents.
  const q = Array.from({ length: 9000 }, () => 'w2999*').join(' ')
  for (const query of ['*[_type == "post"] | score(body match $q)', '*[_type == "post" && body match $q][0]._id']) {
    // Before the fix nothing threw: the work ran to the end (seconds). Refusal proves the charge comes first.
    assert.throws(() => runQuery(query, v, { q }, { budget: BUDGET }), (e: any) => e.code === 'query_too_expensive', query)
  }
  // Exact terms are looked up, not scanned: many of them stay cheap and correct.
  const exact = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' ')
  assert.equal((runQuery('*[_type == "post" && body match $q]', v, { q: exact }, { budget: BUDGET }) as unknown[]).length, 20)
  const scored = runQuery('*[_type == "post"][0...2] | score(body match $q, boost(title match "post", 3))', v, { q: 'w1 w2 w2999 nothere w10*' }, { budget: BUDGET }) as { _score: number }[]
  // w1, w2, w2999 once each; w10* matches w10, w100…w109, w1000…w1099 (111 words); title boost 3.
  assert.equal(scored[0]._score, 3 + 111 + 3)
  assert.equal(runQuery('"Hello World" match "hel* wor*"', v), true)
  assert.equal(runQuery('["a b", "c"] match ["a", "c"]', v), true)
  assert.equal(runQuery('"a b" match "a z"', v), false)
})

test('Y-02: geo::intersects / geo::contains charge vertex pairs (large polygons cannot run for seconds)', () => {
  const a = ring(3500, 0), b = ring(3500, 5)
  for (const fn of ['intersects', 'contains']) {
    assert.throws(() => runQuery(`*[_type == "post"]{"x": geo::${fn}($a, $b)}`, v, { a, b }, { budget: BUDGET }), (e: any) => e.code === 'query_too_expensive', fn)
  }
  // Ordinary use stays well inside the budget.
  const square = { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] }
  assert.equal(runQuery('geo::contains($s, geo::latLng(5, 5))', v, { s: square }, { budget: 1000 }), true)
  assert.equal(runQuery('geo::intersects($s, geo::latLng(50, 50))', v, { s: square }, { budget: 1000 }), false)
})

test('Y-01/Y-02 over HTTP: an anonymous query with a hostile $q is refused with 422 query_too_expensive', async () => {
  const h = await securityHarness()
  try {
    await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] } } })
    const mutations = Array.from({ length: 20 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'post', title: `Post ${i}`, body } }))
    assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production?publish=true`, { body: { mutations } })).status, 200)
    await h.call('POST', `/p/${h.pid}/v1/data/actions/production`, { body: { actions: mutations.map((m) => ({ actionType: 'sanity.action.document.publish', publishedId: m.create._id })) } })
    const q = Array.from({ length: 9000 }, () => 'w2999*').join(' ')
    const t = performance.now()
    const r = await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { anonymous: true, body: { query: '*[_type == "post"] | score(body match $q)', params: { q } } })
    assert.equal(r.status, 422, r.text.slice(0, 200))
    assert.equal(r.json.error.code, 'query_too_expensive')
    assert.ok(performance.now() - t < 5000) // generous: gates run beside other workstreams
  } finally { h.cleanup() }
})
