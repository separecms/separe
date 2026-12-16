// TES-192/194: the lazy views, the equality index and the top-k ordering must return exactly what the plain
// evaluator returns (same documents, same order). Differential test over generated data and queries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runQuery, viewFromDocs, perspectiveViews, filterView, type Doc } from '../src/query/index.ts'
import { setQueryOptimizations } from '../src/query/evaluate.ts'

function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

function dataset(seed: number, n: number): Doc[] {
  const r = rng(seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const values: unknown[] = ['x', 'y', 'z', '', 0, 1, 2, -1, 1.5, true, false, null, ['x'], { a: 1 }, undefined]
  const docs: Doc[] = []
  for (let i = 0; i < n; i++) {
    const d: Doc = { _id: `${pick(['', '', 'drafts.'])}d${i % Math.ceil(n * 0.9)}`, _type: pick(['a', 'a', 'b', 'c']) }
    for (const f of ['f', 'n', 's']) { const v = pick(values); if (v !== undefined) d[f] = v }
    if (r() < 0.7) d.g = { h: pick(values), k: pick(['x', 'y']) }
    d.num = Math.floor(r() * 5)
    d.title = pick(['Hello world', 'hello there', 'World news', 'Ünïcode wörld', 'misc'])
    // WS-X: references (top level, nested, in arrays) for the reverse-reference index.
    if (r() < 0.5) d.author = { _type: 'reference', _ref: pick(['d1', 'd2', 'd3']) }
    if (r() < 0.4) d.tags = [{ _key: 'k', _ref: pick(['d2', 'd4']) }, { _key: 'l', nested: { _ref: pick(['d5', 'd1']) } }]
    // TES-289: texts for the token index (strings, arrays of strings, nested, missing, non-strings).
    if (r() < 0.6) d.words = pick([['alpha beta', 'gamma'], ['Beta-delta'], 'alpha', ['x', 3, null], 7, ['wörld news'], []])
    if (r() < 0.5) d.text = { en: pick(['Alpha and omega', 'beta release notes', 'Gamma rays, alpha!', '']), de: pick(['Alpha', null]) }
    docs.push(d)
  }
  return docs
}

const QUERIES: [string, Record<string, unknown>][] = []
for (const v of ['x', 'y', '', 0, 1, -1, 1.5, true, false, null]) {
  QUERIES.push(['*[_type == "a" && f == $v]', { v }], ['*[f == $v]{_id, f}', { v }], ['*[$v == g.h && _type in ["a", "c"]]._id', { v }],
    ['*[_type == "b" && g.h == $v && num > 1]', { v }], ['count(*[s == $v])', { v }], ['*[_type == "a" && (f == $v || s == $v)]._id', { v }])
}
QUERIES.push(['*[_type == "a" && f == "x"][0]', {}], ['*[_type == "a" && g.k == "y"] | order(num desc)[0...3]._id', {}])
for (const [a, b] of [[0, 1], [0, 5], [2, 7], [0, 0], [3, 3], [10, 20], [0, 400]]) {
  QUERIES.push([`*[_type == "a"] | order(num desc)[${a}...${b}]._id`, {}], [`*[_type == "a"] | order(num, s desc)[${a}..${b}]._id`, {}],
    [`* | order(f)[${a}...${b}]{_id, f}`, {}], [`*[_type in ["a", "b"]] | order(n asc, _id desc)[$a...$b]._id`, { a, b }])
}
for (const i of [0, 1, 4, 50]) QUERIES.push([`*[_type == "c"] | order(g.h desc)[${i}]._id`, {}], [`* | order(title)[$i]`, { i }])
QUERIES.push(['*[title match "world"]._id', {}], ['*[title match "wör*"]._id', {}], ['*[_type == "a" && title match $q] | order(num)[0...4]._id', { q: 'hello' }])
QUERIES.push(['*[_type == "a"] | order(num desc)[-3...2]._id', {}], ['*[_type == "a"] | order(num)[-1]._id', {}])
// WS-X: references() index and early exit of a sliced filter.
for (const id of ['d1', 'd2', 'd5', 'nope']) {
  QUERIES.push(['*[references($id)]._id', { id }], ['*[_type == "a" && references($id)]._id', { id }], [`count(*[references("${id}")])`, {}],
    ['*[_type in ["a", "b"] && references($id) && num > 1]._id', { id }], ['*[references([$id, "d4"])]._id', { id }], ['*[references($id, "d3")][0...3]._id', { id }])
}
for (const [a, b] of [[0, 1], [0, 5], [2, 7], [0, 0], [3, 3], [10, 2000]]) {
  QUERIES.push([`*[_type == "a" && num > 1][${a}...${b}]._id`, {}], [`*[f == "x"][${a}..${b}]{_id}`, {}], [`*[title match "world"][${a}...${b}]._id`, {}], ['*[num > $n][$a...$b]._id', { n: 2, a, b }])
}
for (const i of [0, 3, 1000]) QUERIES.push([`*[_type == "b" && num >= 2][${i}]._id`, {}], ['*[num == 4][$i]', { i }])
QUERIES.push(['*[title match ["hello", "wor*"]]._id', {}], ['*[[title, f] match "x world"]._id', {}], ['*[title match "*"]._id', {}], ['*[title match ""]._id', {}])
// TES-289: the token index for unsliced `match` (exact and prefix terms, several terms and patterns, arrays of paths,
// type hints, parameters that are not strings, conjuncts the index must not use).
for (const q of ['alpha', 'alp*', 'beta delta', 'BETA*', 'alpha gamma', 'omega', 'zzz', 'a*', '', '*', 'news wör*', ['alpha', 'beta*'], [], 3, null]) {
  QUERIES.push(['*[words match $q]._id', { q }], ['count(*[_type == "a" && text.en match $q])', { q }], ['*[[text.en, text.de, words] match $q]._id', { q }],
    ['*[_type in ["a", "c"] && words match $q && num > 1]{_id, num}', { q }], ['*[!(words match $q)]._id', { q }], ['*[words match $q || num == 2]._id', { q }],
    ['*[text match $q]._id', { q }], ['*[words match $q] | order(num desc, _id)._id', { q }])
}
QUERIES.push(['count(*[title match "world" && words match "alpha"])', {}], ['*[[title, words] match ["hello", "alpha"]]._id', {}])

// TES-482: paths into the enclosing scope (`^._id`) use the equality and reverse-reference indexes like parameters:
// the other side of a reference (inverse relations), `references(^._id)` and `<id> in <path>[]._ref`.
QUERIES.push(
  ['*[_type == "a"]{_id, "from": *[_type == "b" && author._ref == ^._id]._id}', {}],
  ['*[_id in ["d1", "d2", "d3", "drafts.d1"]]{_id, "n": count(*[author._ref == ^._id])}', {}],
  ['*[_type == "a"] | order(count(*[author._ref == ^._id]) desc, _id)[0...10]._id', {}],
  ['*[_type == "a"]{_id, "tagged": *[^._id in tags[]._ref]._id}', {}],
  ['*[_type == "c"]{_id, "nested": *[_type in ["a", "b"] && ^._id in tags[].nested._ref && num > 0]._id}', {}],
  ['*[_type == "c"]{_id, "refs": *[references(^._id)]._id, "typed": count(*[_type == "a" && references(^._id)])}', {}],
  ['*[_type == "a"][0...20]{_id, "same": *[_type == "b" && f == ^.f]._id, "deep": *[g.h == ^.g.h][0...3]._id}', {}],
  ['*[_type == "c"][0...5]{"x": *[_type == "b"][0...5]{"y": *[author._ref == ^.^._id]._id, "z": *[^.^._id in tags[]._ref]._id}}', {}],
  // At the top level `^` is nothing: the same answers as the scan.
  ['*[author._ref == ^._id]._id', {}], ['*[^._id in tags[]._ref]._id', {}], ['*[references(^._id)]._id', {}], ['*[f == ^.f]._id', {}],
  // Not what the index covers: a path through `->`, a path that does not end in `_ref`.
  ['*[_type == "a"]{_id, "via": *[^._id in author->tags[]._ref]._id}', {}], ['*[_type == "a"][0...10]{_id, "k": *[^._id in tags[]._key]._id}', {}],
)
// TES-739: correlated sub-filters (the rollups of a database view) are kept per view, and the conjuncts the type list
// and the value index answer are checked directly. Rollup-shaped queries, the same rollup in a filter and an order,
// parameters inside the sub-filter, functions, `in` lists, and conditions the cache must leave alone (an outer value
// that is not a primitive, `->`, `match`).
QUERIES.push(
  ['*[_type == "a"]{_id, "c": count(*[_type == "b" && author._ref == ^._id && defined(_id) && _template != true]), "f": count(*[_type == "b" && author._ref == ^._id && (f == true)]), "l": (*[_type == "b" && author._ref == ^._id][defined(num)] | order(num desc))[0].num}', {}],
  ['*[_type == "a" && count(*[author._ref == ^._id && num > 1]) > 0] | order(count(*[author._ref == ^._id && num > 1]) desc, _id)._id', {}],
  ['*[_type == "c"]{_id, "x": *[f == ^.f && lower(coalesce(s, "X")) == "x" && length(title) > 3 && !(num == 2)]._id, "r": count(*[_type == "a" && references(^._id) && -num < 0])}', {}],
  ['*[_type == "a"]{_id, "c": count(*[author._ref == ^._id && _type in ["a", "b"] && num in [1, 2]]), "d": *[g.k == ^.g.k && [num, 1][0] >= 1][0...2]._id}', {}],
  ['*[_type == "a"][0...20]{_id, "t": *[tags == ^.tags]._id, "w": *[author._ref == ^._id && author->_type == "a"]._id, "m": count(*[author._ref == ^._id && title match "world"])}', {}],
  ['*[_type == "a"]{_id, "s": *[_type == "b" && author._ref == ^._id] | order(num, _id)}[0...30]', {}],
)
for (const n of [0, 2, 'x']) QUERIES.push(['*[_type == "a"]{_id, "c": count(*[author._ref == ^._id && num > $n]), "t": count(*[_type in $types && author._ref == ^._id])}', { n, types: ['a', 'c'] }])
for (const t of ['a', 'b', 'nope']) QUERIES.push(['*[_type == "c"]{"x": *[_type == $t && f == ^.f]._id}', { t }])
for (const id of ['d1', 'd2', 'd4', 'd5', 'nope', 3, null]) QUERIES.push(['*[$id in tags[]._ref]._id', { id }], ['*[_type == "a" && $id in tags[].nested._ref]._id', { id }], ['count(*[$id in author._ref])', { id }])
QUERIES.push(['*["d2" in tags[]._ref]._id', {}])

function compare(views: Record<string, () => import('../src/query/index.ts').DatasetView>) {
  for (const [name, mk] of Object.entries(views)) {
    for (const [q, params] of QUERIES) {
      setQueryOptimizations(false)
      const expected = runQuery(q, mk(), params)
      setQueryOptimizations(true)
      const view = mk()
      // Three runs on the same view: scan, then the index is built, then it is used.
      for (let k = 0; k < 3; k++) assert.deepEqual(runQuery(q, view, params), expected, `${name}: ${q} ${JSON.stringify(params)} (run ${k + 1})`)
    }
  }
}

test('equality index and top-k return the same results as the plain evaluator', () => {
  for (const seed of [1, 2, 3]) {
    const docs = dataset(seed, 600)
    const map = new Map(docs.map((d) => [d._id, d]))
    compare({
      list: () => viewFromDocs(docs),
      raw: () => perspectiveViews(map).raw,
      published: () => perspectiveViews(map).published,
      drafts: () => perspectiveViews(map).drafts,
      filtered: () => filterView(perspectiveViews(map).published, (d) => d._type !== 'b', (t) => t === 'b'),
    })
  }
})

test('lazy perspective views match the materialized definitions', () => {
  const docs = dataset(7, 400)
  const raw = new Map(docs.map((d) => [d._id, d]))
  const v = perspectiveViews(raw)
  const pub = [...raw.values()].filter((d) => !d._id.startsWith('drafts.'))
  const drafts: Doc[] = []
  for (const d of raw.values()) {
    if (d._id.startsWith('drafts.')) drafts.push({ ...d, _id: d._id.slice(7), _originalId: d._id })
    else if (!raw.has(`drafts.${d._id}`)) drafts.push(d)
  }
  for (const [lazy, eager] of [[v.raw, viewFromDocs([...raw.values()])], [v.published, viewFromDocs(pub)], [v.drafts, viewFromDocs(drafts)]] as const) {
    assert.deepEqual(lazy.all(), eager.all())
    for (const t of ['a', 'b', 'c', 'nope']) assert.deepEqual(lazy.byType(t), eager.byType(t))
    for (const id of ['d1', 'drafts.d1', 'd5', 'd17', 'missing', ...[...raw.keys()].slice(0, 50)]) assert.deepEqual(lazy.byId(id), eager.byId(id))
  }
  for (const [name, eager] of [['raw', [...raw.values()]], ['published', pub], ['drafts', drafts]] as const) {
    const c: Record<string, number> = {}
    for (const d of eager) c[d._type] = (c[d._type] ?? 0) + 1
    assert.deepEqual(v.counts(name), c)
  }
  // Overlay documents are shared between byId, byType and all() within a generation.
  const draft = v.drafts.all().find((d) => d._originalId)!
  assert.equal(v.drafts.byId(draft._id), draft)
  assert.ok(v.drafts.byType(draft._type).includes(draft))
})

test('TES-854: counts follow each advance, also for drafts no view has overlaid, type changes and several commits at once', () => {
  let seed = 854
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
  const raw = new Map(dataset(3, 300).map((d) => [d._id, d]))
  let v = perspectiveViews(raw)
  v.raw.byType('a') // the counts are built with the raw type lists; no drafts list or overlay is made
  for (let step = 0; step < 300; step++) {
    const commits: Map<string, Doc | undefined>[] = []
    for (let k = rand() < 0.2 ? 3 : 1; k > 0; k--) {
      const c = new Map<string, Doc | undefined>()
      for (let n = 1 + Math.floor(rand() * 3); n > 0; n--) {
        const base = `d${Math.floor(rand() * 120)}`
        const id = rand() < 0.5 ? `drafts.${base}` : base
        if (!c.has(id)) c.set(id, raw.get(id))
        if (rand() < 0.25) raw.delete(id)
        else raw.set(id, { _id: id, _type: pick(['a', 'b', 'c']), n: step } as Doc)
      }
      commits.push(c)
    }
    const a = v.advance(commits)
    assert.ok(a, `step ${step}: advanced`)
    v = a.views
    const fresh = perspectiveViews(raw)
    for (const p of ['raw', 'published', 'drafts'] as const) assert.deepEqual(v.counts(p), fresh.counts(p), `step ${step}: ${p}`)
  }
})

test('TES-289: the token index is built on the second use, not charged to that query (TES-570), then charged per candidate', async () => {
  const { prepareQuery } = await import('../src/query/index.ts')
  const { evaluate } = await import('../src/query/evaluate.ts')
  const docs: Doc[] = Array.from({ length: 5000 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: i % 1000 === 0 ? `rare zephyr ${i}` : `common words number ${i % 37}` }))
  const view = perspectiveViews(new Map(docs.map((d) => [d._id, d]))).published
  const { ast } = prepareQuery('count(*[_type == "post" && title match $q])')
  const cost = () => {
    const budget = { left: 1e9, limit: 1e9 }
    const n = evaluate(ast, { data: view, params: { q: 'zephyr' }, now: '', budget })
    return { n, used: 1e9 - budget.left }
  }
  const scan = cost(), build = cost(), hit = cost()
  for (const r of [scan, build, hit]) assert.equal(r.n, 5)
  // Building reads every document and token of the type; that is the server's work, shared by later queries, so the
  // query that triggers it is charged as one that finds it built.
  assert.equal(build.used, hit.used, `the build is not charged to the query (${build.used} vs a hit's ${hit.used})`)
  assert.ok(hit.used * 50 < scan.used, `an indexed match is charged per candidate (${hit.used} vs ${scan.used})`)
})

test('TES-739: a correlated sub-filter is evaluated once per view and outer value; the caller gets its own array', async () => {
  const { prepareQuery } = await import('../src/query/index.ts')
  const { evaluate } = await import('../src/query/evaluate.ts')
  const docs: Doc[] = []
  for (let i = 0; i < 200; i++) docs.push({ _id: `a${i}`, _type: 'author' })
  for (let i = 0; i < 6000; i++) docs.push({ _id: `p${i}`, _type: 'post', author: { _type: 'reference', _ref: `a${i % 200}` }, featured: i % 3 === 0, n: i % 7 })
  const rollups = '*[_type == "author" && count(*[_type == "post" && author._ref == ^._id && featured == true]) > 0] | order(count(*[_type == "post" && author._ref == ^._id && featured == true]) desc, _id)[0...5]{_id, "posts": *[_type == "post" && author._ref == ^._id && featured == true]}'
  const { ast } = prepareQuery(rollups)
  const run = (view: import('../src/query/index.ts').DatasetView, params: Record<string, unknown> = {}, identity?: string | null) => {
    const budget = { left: 1e9, limit: 1e9 }
    const result = evaluate(ast, { data: view, params, now: '', budget, identity }) as { _id: string; posts: Doc[] }[]
    return { result, used: 1e9 - budget.left }
  }
  const view = viewFromDocs(docs)
  const first = run(view), again = run(view)
  assert.deepEqual(again.result, first.result)
  assert.equal(first.result[0].posts.length, 10)
  assert.ok(again.used * 3 < first.used, `the second run reads the kept matches (${again.used} vs ${first.used})`)
  // The arrays are the caller's: changing one changes nothing kept.
  first.result[0].posts.length = 0
  assert.equal(run(view).result[0].posts.length, 10)
  // Another view (the next dataset version) evaluates again, with its own documents.
  const next = viewFromDocs(docs.map((d) => (d._id === 'p0' ? { ...d, featured: false } : d)))
  assert.deepEqual(run(view).result.map((r) => r._id), ['a0', 'a1', 'a10', 'a100', 'a101'])
  assert.deepEqual(run(next).result.map((r) => r._id), ['a1', 'a10', 'a100', 'a101', 'a102'], 'a0 has 9 featured posts in the next version')
  // Parameters and the reader's identity: a condition that reads $identity is never kept; one with a parameter is kept
  // per value.
  const byReader = prepareQuery('*[_type == "author"][0...3]{_id, "mine": count(*[_type == "post" && author._ref == ^._id && $identity == "u1"]), "n": count(*[_type == "post" && author._ref == ^._id && n == $n])}').ast
  const reader = (identity: string, n: number) => evaluate(byReader, { data: view, params: { n }, now: '', identity }) as { mine: number; n: number }[]
  assert.deepEqual(reader('u1', 1).map((r) => r.mine), [30, 30, 30])
  assert.deepEqual(reader('u2', 1).map((r) => r.mine), [0, 0, 0])
  const withN = (n: number) => ['a0', 'a1', 'a2'].map((a) => docs.filter((d) => (d.author as { _ref: string } | undefined)?._ref === a && d.n === n).length)
  assert.deepEqual(reader('u1', 1).map((r) => r.n), withN(1))
  assert.deepEqual(reader('u1', 0).map((r) => r.n), withN(0))
  assert.notDeepEqual(withN(1), withN(0))
})

test('TES-739: kept matches belong to one view: a reader with a narrower scope never sees a wider reader\'s', async () => {
  const { prepareQuery } = await import('../src/query/index.ts')
  const { evaluate } = await import('../src/query/evaluate.ts')
  const docs: Doc[] = [{ _id: 'a0', _type: 'author' }]
  for (let i = 0; i < 40; i++) docs.push({ _id: `p${i}`, _type: 'post', author: { _type: 'reference', _ref: 'a0' }, secret: i % 2 === 0 })
  const { ast } = prepareQuery('*[_type == "author"]{_id, "n": count(*[_type == "post" && author._ref == ^._id]), "ids": *[_type == "post" && author._ref == ^._id]._id}')
  const run = (view: import('../src/query/index.ts').DatasetView) => evaluate(ast, { data: view, params: {}, now: '' }) as { n: number; ids: string[] }[]
  // The wide reader first, so its matches are kept; then the views a scope makes from the same base (as viewFor does).
  const base = viewFromDocs(docs)
  assert.equal(run(base)[0].n, 40)
  const scoped = filterView(base, (d) => d.secret !== true, (t) => t === 'post')
  const [row] = run(scoped)
  assert.equal(row.n, 20)
  assert.ok(row.ids.every((id) => Number(id.slice(1)) % 2 === 1), row.ids.join())
  // And the other way round: a narrow reader first does not shorten the wide reader's answer.
  const base2 = viewFromDocs(docs)
  assert.equal(run(filterView(base2, (d) => d.secret !== true, (t) => t === 'post'))[0].n, 20)
  assert.equal(run(base2)[0].n, 40)
})

test('TES-482: the other side of a relation is read through the indexes, not with a scan per row', () => {
  // 400 authors and tags, 8,000 posts: sorting a list of authors by their posts compares 3.2 million pairs without an index.
  const docs: Doc[] = []
  for (let i = 0; i < 400; i++) docs.push({ _id: `a${i}`, _type: 'author' }, { _id: `t${i}`, _type: 'tag' })
  for (let i = 0; i < 8000; i++) docs.push({ _id: `p${i}`, _type: 'post', author: { _type: 'reference', _ref: `a${i % 400}` }, tags: [{ _key: 'x', _type: 'reference', _ref: `t${i % 400}` }, { _key: 'y', _type: 'reference', _ref: `t${(i + 1 + (i % 7)) % 400}` }] })
  const one = '*[_type == "author"] | order(count(*[_type == "post" && author._ref == ^._id]) desc, _id)[0...3]{_id, "n": count(*[_type == "post" && author._ref == ^._id])}'
  const many = '*[_type == "tag" && count(*[_type == "post" && ^._id in tags[]._ref]) > 0] | order(_id)[0...2]{_id, "n": count(*[_type == "post" && ^._id in tags[]._ref])}'
  const backlinks = 'count(*[_type == "author" && count(*[references(^._id)]) == 20])'
  const budget = 2_000_000
  const view = viewFromDocs(docs)
  assert.deepEqual(runQuery(one, view, {}, { budget }), [{ _id: 'a0', n: 20 }, { _id: 'a1', n: 20 }, { _id: 'a10', n: 20 }])
  const tagged = (id: string) => docs.filter((d) => d._type === 'post' && (d.tags as { _ref: string }[]).some((t) => t._ref === id)).length
  assert.deepEqual(runQuery(many, view, {}, { budget }), [{ _id: 't0', n: tagged('t0') }, { _id: 't1', n: tagged('t1') }])
  assert.equal(runQuery(backlinks, view, {}, { budget }), 400)
  setQueryOptimizations(false)
  try {
    for (const q of [one, many, backlinks]) assert.throws(() => runQuery(q, viewFromDocs(docs), {}, { budget }), /too expensive/)
  } finally { setQueryOptimizations(true) }
})
