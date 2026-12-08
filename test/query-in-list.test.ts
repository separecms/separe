// 0.55 review: `x in $list` looks a parameter list up in a Set (built once per query run) instead of scanning the list
// for every element a filter visits. It must answer exactly what the scan answers; `$list + []` is not a parameter, so
// it takes the scan and is the reference here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'

function dataset(n: number): Doc[] {
  const values: unknown[] = ['x', 'y', 'z', '', 0, 1, 2, -1, 1.5, true, false, null, ['x'], { a: 1 }, undefined]
  const docs: Doc[] = []
  for (let i = 0; i < n; i++) {
    const d: Doc = { _id: `${i % 3 === 0 ? 'drafts.' : ''}d${i}`, _type: ['a', 'a', 'b', 'c'][i % 4] }
    const f = values[i % values.length], s = values[(i * 7) % values.length]
    if (f !== undefined) d.f = f
    if (s !== undefined) d.s = s
    if (i % 3) d.g = { h: values[(i * 5) % values.length] ?? null }
    d.num = i % 5
    if (i % 2) d.author = { _type: 'reference', _ref: `d${i % 4}` }
    docs.push(d)
  }
  return docs
}

test('`in` with a parameter list returns what the scan returns, for every kind of value', () => {
  const view = viewFromDocs(dataset(400))
  const filler = Array.from({ length: 20 }, (_, i) => `filler${i}`)
  const lists: unknown[][] = [
    [...filler, 'x', 0, true, null],
    [...filler, 'y', 1.5, false, -1, ''],
    [...filler, ['x'], { a: 1 }, 2],
    [...filler, -0, 'd3', 'drafts.d6', 'd13'],
    ['x', 1], // short: the scan either way
  ]
  let matched = 0
  for (const list of lists) {
    for (const field of ['f', 's', 'g.h', 'g', 'num', '_id', 'author._ref', 'missing']) {
      for (const q of [`*[${field} in $list]._id`, `*[!(${field} in $list)]._id`, `*[_type == "a" && ${field} in $list]._id`]) {
        const got = runQuery(q, view, { list }) as string[]
        assert.deepEqual(got, runQuery(q.replace('$list', '($list + [])'), view, { list }), `${q} ${JSON.stringify(list.slice(-4))}`)
        matched += got.length
      }
    }
  }
  assert.ok(matched > 1000, 'the queries match documents')
  // Objects and arrays in the list are compared by value, as before.
  assert.deepEqual(runQuery('[{"a": 1} in $list, ["x"] in $list, ["y"] in $list, null in $list, 2 in $list, "2" in $list]', view, { list: lists[2] }), [true, true, false, false, true, false])
})

test('a list changed between two runs is read again', () => {
  const view = viewFromDocs(dataset(400))
  const ids = Array.from({ length: 30 }, (_, i) => `d${i * 3 + 1}`)
  assert.equal(runQuery('count(*[_id in $ids])', view, { ids }), 30)
  ids.length = 0
  for (let i = 0; i < 20; i++) ids.push(`d${i * 3 + 100}`)
  assert.equal(runQuery('count(*[_id in $ids])', view, { ids }), 20)
})

test('the list is charged once per run, not once per element', () => {
  const docs: Doc[] = Array.from({ length: 5000 }, (_, i) => ({ _id: `p${i}`, _type: 'post' }))
  const ids = Array.from({ length: 2000 }, (_, i) => `p${i * 2}`)
  // 5,000 documents against 2,000 ids were 10 million comparisons; now 5,000 lookups, well inside a small budget.
  assert.equal((runQuery('*[_id in $ids]', viewFromDocs(docs), { ids }, { budget: 60_000 }) as unknown[]).length, 2000)
  assert.throws(() => runQuery('*[_id in $ids]', viewFromDocs(docs), { ids }, { budget: 5_000 }), (e: any) => e.code === 'query_too_expensive')
})
