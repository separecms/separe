// WS-S TES-216: anonymous callers cannot exhaust CPU or memory with one request (query cross products, deep nesting,
// enlarging image transforms), and archives cannot expand without bound.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { runQuery, viewFromDocs, assertResultSize } from '../src/query/index.ts'
import { maybeGunzip, readTarToMap } from '../src/dataops/tar.ts'

const h = await securityHarness()
test.after(() => h.cleanup())

test('a query budget stops cross products; normal queries are unaffected', () => {
  const docs = Array.from({ length: 300 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: `Post ${i}` }))
  const v = viewFromDocs(docs)
  assert.equal((runQuery('*[_type == "post"] | order(title)[0...5]{title}', v, {}, { budget: 100_000 }) as unknown[]).length, 5)
  assert.throws(() => runQuery('*{"a": *{"b": *}}', v, {}, { budget: 1_000_000 }), (e: any) => e.code === 'query_too_expensive')
  assert.throws(() => runQuery('[...*, ...*, ...*, ...*]', v, {}, { budget: 1_000 }), (e: any) => e.code === 'query_too_expensive')
  assert.throws(() => runQuery('('.repeat(200) + '1' + ')'.repeat(200), v), (e: any) => e.code === 'query_too_deep')
  // Shared references: cheap to evaluate, huge to serialize.
  assert.throws(() => assertResultSize(runQuery('*{"all": *}', v, {}, { budget: 10_000_000 }), 1024 * 1024), (e: any) => e.code === 'query_too_expensive')
})

// 0.55 review: chains of postfix and binary operators nest the tree without nesting the parser, so the 64-level limit
// did not see them and a 10 KB query overflowed the stack (a RangeError, HTTP 500).
test('operator chains cannot overflow the stack: the tree depth is bounded, long generated chains still run', () => {
  const v = viewFromDocs([{ _id: 'a', _type: 'post', n: 1 }])
  const deep = (e: any) => e.name === 'QueryError' && e.code === 'query_too_deep'
  for (const q of ['a' + '.a'.repeat(4990), 'a' + '[0]'.repeat(3300), 'a' + '{}'.repeat(4990), 'a' + '->'.repeat(4990), 'a' + '[]'.repeat(4990), '*' + '[a]'.repeat(3300), '*' + '[a]{...}'.repeat(1200), '1' + '+1'.repeat(4990)]) {
    assert.throws(() => runQuery(q, v), deep, q.slice(0, 12))
  }
  // Up to the limit every shape evaluates (no RangeError), also from a call stack that is already deep.
  const nested = (n: number, fn: () => unknown): unknown => (n ? nested(n - 1, fn) : fn())
  for (const q of ['a' + '.a'.repeat(1000), 'a' + '{}'.repeat(1000), '*' + '[n == 1]'.repeat(1000), '*' + '[a]{...}'.repeat(500), '1' + '+1'.repeat(1000)]) {
    assert.doesNotThrow(() => nested(200, () => runQuery(q, v)), q.slice(0, 12))
  }
  assert.equal(runQuery('1' + '+1'.repeat(1000), v), 1001)
  assert.equal((runQuery('*[' + Array.from({ length: 400 }, (_, i) => `_id == "x${i}"`).join(' || ') + ' || _id == "a"]', v) as unknown[]).length, 1, 'a long generated || chain')
})

test('large lists do not overflow the stack as call arguments: [...*], math::min/max', () => {
  const docs = Array.from({ length: 200_000 }, (_, i) => ({ _id: `p${i}`, _type: 'post', n: i }))
  const v = viewFromDocs(docs)
  assert.equal((runQuery('[...*]', v) as unknown[]).length, 200_000)
  assert.equal(runQuery('math::max(*[].n)', v), 199_999)
  assert.equal(runQuery('math::min(*[].n)', v), 0)
  assert.equal(runQuery('math::max([])', v), null)
  assert.equal(runQuery('math::min([3, "x", 1, null, 2])', v), 1)
})

test('long match patterns are not kept in memory', () => {
  const v = viewFromDocs([{ _id: 'a', _type: 'post', title: 'hello world' }])
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  gc()
  const before = process.memoryUsage().heapUsed
  // 40 distinct 200 KB patterns: memoized with their terms they stayed in memory (the cache allowed 2,000 of them).
  for (let i = 0; i < 40; i++) assert.deepEqual(runQuery("*[title match $q]", v, { q: `hello ${`w${i} `.repeat(40_000)}` }), [])
  gc()
  const grown = Math.round((process.memoryUsage().heapUsed - before) / 1048576)
  assert.ok(grown < 15, `heap grew by ${grown} MB`)
  // Short patterns still match (and are memoized).
  assert.equal((runQuery('*[title match "hel* world"]', v) as unknown[]).length, 1)
})

test('over HTTP, an expensive anonymous query is refused with 422', async () => {
  await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  const mutations = Array.from({ length: 400 }, (_, i) => ({ create: { _id: `p${i}`, _type: 'post', title: `Post ${i}` } }))
  assert.equal((await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations } })).status, 200)
  process.env.SEPARE_QUERY_BUDGET = '1000000'
  const r = await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('*{"a": *{"b": *}}')}`, { anonymous: true })
  delete process.env.SEPARE_QUERY_BUDGET
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'query_too_expensive')
})

test('image transforms cannot enlarge without bound (fit=min)', async () => {
  const tok = await h.token(['content:read', 'assets:write'])
  const png = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#00f' } }).png().toBuffer()
  const up = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { token: tok, raw: png })
  const path = new URL(up.json.document.url).pathname
  const res = await h.http.request(`http://cms.test${path}?w=5000&h=5000&dpr=3&fit=min&fm=png`)
  assert.equal(res.status, 200)
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  assert.ok(meta.width! <= 8192 && meta.height! <= 8192 && meta.width! * meta.height! <= 25e6, `${meta.width}x${meta.height}`)
})

test('gzip bombs and huge tar extended headers are refused', async () => {
  process.env.SEPARE_MAX_EXPANDED_MB = '1'
  const bomb = gzipSync(Buffer.alloc(3 * 1024 * 1024))
  await assert.rejects((async () => { for await (const _ of maybeGunzip((async function* () { yield bomb })())) { /* drain */ } })(), (e: any) => e.code === 'too_large')
  delete process.env.SEPARE_MAX_EXPANDED_MB
  // A PAX header that claims 512 MB.
  const header = Buffer.alloc(512)
  header.write('PaxHeader', 0)
  header.write('0000644\0', 100); header.write('0000000\0', 108); header.write('0000000\0', 116)
  header.write((512 * 1024 * 1024).toString(8).padStart(11, '0') + '\0', 124)
  header.write('00000000000\0', 136)
  header.write('x', 156)
  header.write('ustar\0', 257); header.write('00', 263)
  header.fill(' ', 148, 156)
  let sum = 0
  for (const b of header) sum += b
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  await assert.rejects(readTarToMap((async function* () { yield header })()), (e: any) => e.code === 'too_large')
})
