// TES-570: an index build is the server's work, shared by every later query of the dataset version, so it is not
// charged to the query that triggers it. The budget still refuses a query that is expensive by itself, a build has
// its own bound, and concurrent queries share one build. Budgets are lowered here instead of writing a large dataset.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, perspectiveViews, type Doc } from '../src/query/index.ts'
import { indexBuildCount } from '../src/query/evaluate.ts'
import { securityHarness } from './security-helpers.ts'

// 12,000 posts (an index of that many documents is built on its first use): two words each, one of them unique.
const docs: Doc[] = Array.from({ length: 12_000 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: `group${i % 50} word${i}` }))
const fresh = () => perspectiveViews(new Map(docs.map((d) => [d._id, d]))).published
const expensive = (e: unknown) => (e as { code?: string }).code === 'query_too_expensive'

test('a query that triggers a build larger than its budget succeeds, and the next query reuses the index', () => {
  const view = fresh()
  const budget = 10_000 // the build reads 12,000 documents and 24,000 words; a scan would be about 100,000 steps
  const before = indexBuildCount()
  assert.deepEqual(runQuery('*[_type == "post" && title match $q]._id', view, { q: 'word77' }, { budget }), ['p77'])
  assert.equal(indexBuildCount(), before + 1, 'the first query built the token index')
  assert.deepEqual(runQuery('*[_type == "post" && title match $q]._id', view, { q: 'word9001' }, { budget }), ['p9001'])
  assert.deepEqual(runQuery('count(*[_type == "post" && title match "group7 word4007"])', view, {}, { budget }), 1)
  assert.equal(indexBuildCount(), before + 1, 'later queries reuse it')
  // Without a budget the result is the same.
  assert.deepEqual(runQuery('*[_type == "post" && title match $q]._id', fresh(), { q: 'word77' }, { budget: 0 }), ['p77'])
})

test('a query that is expensive by itself is still refused with query_too_expensive', () => {
  const view = fresh()
  const budget = 10_000
  runQuery('*[_type == "post" && title match "word1"]._id', view, {}, { budget }) // the index is built
  for (const q of [
    '*[_type == "post" && title match "group1"]{_id, title}', // 240 candidates: cheap
  ]) assert.equal((runQuery(q, view, {}, { budget }) as unknown[]).length, 240)
  for (const q of [
    '*[_type == "post" && title match "word*"]._id', // the prefix reads every posting list (12,000 documents)
    '*[_type == "post"] | order(title)[0...10]._id', // no index: a scan and a sort of 12,000 documents
    '*[_type == "post" && title match "group*"]{_id, "n": count(*[_type == "post" && title match "group1"])}', // a sub-query per candidate
  ]) {
    assert.throws(() => runQuery(q, view, {}, { budget }), (e: Error) => expensive(e) && !/was not built/.test(e.message), q)
  }
})

test('token builds stop at their allowance, once per dataset version, and the scan that replaces them says so', () => {
  const view = fresh()
  const budget = 1_000 // the token builds of a view may take 4,000 steps; this one needs 36,000
  const before = indexBuildCount()
  const q = '*[_type == "post" && title match $q]._id'
  for (let i = 0; i < 3; i++) {
    assert.throws(() => runQuery(q, view, { q: 'word77' }, { budget }), (e: Error) =>
      expensive(e) && /The word index for title match over 12,000 "post" documents was not built: the word indexes of this dataset version may take 4,000 steps/.test(e.message))
  }
  assert.equal(indexBuildCount(), before, 'no index was kept')
  // A query whose scan fits its budget still answers (a slice stops the scan at the first match).
  assert.deepEqual(runQuery('*[_type == "post" && title match $q][0]._id', view, { q: 'word3' }, { budget }), 'p3')

  // The allowance is shared by the token indexes of a view: 40,000 steps hold one index of 36,000, not a second one.
  const shared = fresh()
  assert.deepEqual(runQuery(q, shared, { q: 'word77' }, { budget: 10_000 }), ['p77'])
  assert.equal(indexBuildCount(), before + 1)
  assert.throws(() => runQuery('*[_type == "post" && [title] match $q]._id', shared, { q: 'word77' }, { budget: 10_000 }), (e: Error) => expensive(e) && /\[title\] match .* was not built/.test(e.message))
  assert.equal(indexBuildCount(), before + 1)
  assert.deepEqual(runQuery(q, shared, { q: 'word78' }, { budget: 10_000 }), ['p78'], 'the first index still serves')
})

test('concurrent queries share one index build; a refused query keeps the budget hint (HTTP)', async () => {
  const h = await securityHarness()
  try {
    await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    const mutations = Array.from({ length: 40 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'post', title: `group${i % 4} word${i}` } }))
    assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production?publish=true`, { body: { mutations } })).status, 200)
    await h.call('POST', `/p/${h.pid}/v1/data/actions/production`, { body: { actions: mutations.map((m) => ({ actionType: 'sanity.action.document.publish', publishedId: m.create._id })) } })
    const ask = (q: string, anonymous = true) => h.call('POST', `/p/${h.pid}/v1/data/query/production`, { anonymous, body: { query: '*[_type == "post" && title match $q] | order(_id)._id', params: { q } } })
    const before = indexBuildCount()
    // Six readers at once on the same dataset version, each with a different word (no cache hits): the first scans
    // (40 documents: the index waits for its second use), the second builds, the others use that index.
    const answers = await Promise.all(['word1', 'word2', 'word3', 'group1', 'word39', 'nothing'].map((q) => ask(q)))
    assert.deepEqual(answers.map((r) => r.status), [200, 200, 200, 200, 200, 200])
    assert.deepEqual(answers.map((r) => r.json.result), [['p1'], ['p2'], ['p3'], ['p1', 'p13', 'p17', 'p21', 'p25', 'p29', 'p33', 'p37', 'p5', 'p9'], ['p39'], []])
    assert.equal(indexBuildCount() - before, 1, 'one build for all of them')

    const prev = process.env.SEPARE_QUERY_BUDGET
    process.env.SEPARE_QUERY_BUDGET = '20'
    try {
      const r = await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { anonymous: true, body: { query: '*[_type == "post"]{_id, "all": *[_type == "post"]._id}' } })
      assert.equal(r.status, 422)
      assert.equal(r.json.error.code, 'query_too_expensive')
      assert.match(r.json.error.hint, /SEPARE_QUERY_BUDGET/)
    } finally {
      if (prev === undefined) delete process.env.SEPARE_QUERY_BUDGET
      else process.env.SEPARE_QUERY_BUDGET = prev
    }
  } finally { h.cleanup() }
})
