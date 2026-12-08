// GROQ-lite value semantics from the 2026-11-25 review: object equality ignores key order (TES-614), repeated types in
// `_type in [...]` return each document once (TES-615), inclusive slices count negative ends from the end (TES-616) and
// dateTime() is null for a day the calendar does not have (TES-613). Each runs with the index shortcuts on and off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'
import { setQueryOptimizations } from '../src/query/evaluate.ts'

const docs: Doc[] = []
for (let i = 0; i < 12; i++) docs.push({ _id: `p${i}`, _type: i % 3 ? 'post' : 'page', n: i, o: i % 2 ? { a: 1, b: 2 } : { b: 2, a: 1 } })
const view = viewFromDocs(docs)
const both = (fn: () => void) => {
  for (const on of [true, false]) {
    const prev = setQueryOptimizations(on)
    // twice: the value indexes are built on the second use of a view
    try { fn(); fn() } finally { setQueryOptimizations(prev) }
  }
}
const q = (query: string, params: Record<string, unknown> = {}) => runQuery(query, view, params)

test('TES-614: objects compare by value whatever the key order', () => both(() => {
  assert.equal(q('{"a": 1, "b": 2} == {"b": 2, "a": 1}'), true)
  assert.equal(q('{"a": 1, "b": {"x": 1, "y": [1, {"p": 1, "q": 2}]}} == {"b": {"y": [1, {"q": 2, "p": 1}], "x": 1}, "a": 1}'), true)
  assert.equal(q('{"a": 1, "b": 2} != {"b": 2, "a": 1}'), false)
  assert.equal(q('[1, 2] == [2, 1]'), false, 'arrays keep their order')
  assert.equal(q('{"a": 1} == {"a": 1, "b": null}'), false)
  assert.equal(q('count(*[o == {"a": 1, "b": 2}])'), 12)
  assert.equal(q('count(*[o == $o])', { o: { b: 2, a: 1 } }), 12)
  assert.equal(q('{"b": 2, "a": 1} in [{"a": 1, "b": 2}]'), true)
  assert.deepEqual(q('array::unique([{"a": 1, "b": 2}, {"b": 2, "a": 1}, 1, "1", 1])'), [{ a: 1, b: 2 }, 1, '1'])
  assert.equal(q('count(array::unique(*[]._type))'), 2)
}))

test('TES-615: repeated types in _type in [...] return each document once', () => both(() => {
  assert.equal(q('count(*[_type in ["post"]])'), 8)
  assert.equal(q('count(*[_type in ["post", "post"]])'), 8)
  assert.equal(q('count(*[_type in $types])', { types: ['post', 'page', 'post', 'page'] }), 12)
  assert.equal(q('count(*[_type in ["post", "post"] && n == 4])'), 1)
  assert.deepEqual(q('*[_type in ["page", "page"]]._id'), ['p0', 'p3', 'p6', 'p9'])
}))

test('TES-616: negative slice ends count from the end, inclusive and exclusive', () => both(() => {
  assert.deepEqual(q('[1, 2, 3, 4, 5][-2..-1]'), [4, 5])
  assert.deepEqual(q('[1, 2, 3, 4, 5][0..-1]'), [1, 2, 3, 4, 5])
  assert.deepEqual(q('[1, 2, 3, 4, 5][0...-1]'), [1, 2, 3, 4])
  assert.deepEqual(q('[1, 2, 3, 4, 5][-3..-2]'), [3, 4])
  assert.deepEqual(q('[1, 2, 3, 4, 5][1..3]'), [2, 3, 4])
  assert.deepEqual(q('[1, 2, 3, 4, 5][-10..1]'), [1, 2])
  assert.deepEqual(q('[1, 2, 3, 4, 5][3..1]'), [])
  assert.deepEqual(q('[1, 2, 3][5..9]'), [])
  assert.deepEqual(q('*[_type == "page"][-2..-1]._id'), ['p6', 'p9'])
  assert.deepEqual(q('*[_type == "page"] | order(n desc)[0..-1]._id'), ['p9', 'p6', 'p3', 'p0'])
}))

test('TES-613: dateTime() is null for a day the calendar does not have', () => both(() => {
  assert.equal(q('dateTime("2026-02-30T00:00:00Z")'), null)
  assert.equal(q('dateTime("2026-04-31T10:00:00Z")'), null)
  assert.equal(q('dateTime("2026-02-29T00:00:00Z")'), null, '2026 is no leap year')
  assert.equal(q('dateTime("2024-02-29T00:00:00Z")'), '2024-02-29T00:00:00.000Z')
  assert.equal(q('dateTime("2026-02-28T23:30:00-05:00")'), '2026-03-01T04:30:00.000Z', 'a real day with an offset still converts')
  assert.equal(q('dateTime("2026-13-01T00:00:00Z")'), null)
}))
