// 0.98: the memo of computed public responses (src/cache/computed.ts): single-flight, LRU by entries and bytes,
// failures not kept, values too large not kept, the optional TTL, and stampKey().
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ComputedCache, stampKey } from '../src/cache/computed.ts'

const memo = (o: Partial<{ maxEntries: number; maxBytes: number; maxEntryBytes: number; ttlMs: number }> = {}) =>
  new ComputedCache<{ v: string; bytes: number }>({ maxEntries: 3, maxBytes: 100, sizeOf: (x) => x.bytes, ...o })

test('single-flight: concurrent misses of one key run the computation once', async () => {
  const m = memo()
  let runs = 0
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const compute = async () => { runs++; await gate; return { v: 'a', bytes: 1 } }
  const all = Promise.all([m.get('k', compute), m.get('k', compute), m.get('k', compute)])
  await new Promise((r) => setImmediate(r))
  release()
  const out = await all
  assert.equal(runs, 1)
  assert.ok(out.every((x) => x === out[0]), 'every caller gets the same value')
  assert.deepEqual({ ...m.stats(), bytes: undefined }, { entries: 1, bytes: undefined, hits: 0, misses: 1, joins: 2, evictions: 0, tooLarge: 0 })
  await m.get('k', compute)
  assert.equal(runs, 1)
  assert.equal(m.stats().hits, 1)
})

test('a failed computation is not kept: waiting callers get the error, the next call computes again', async () => {
  const m = memo()
  let runs = 0
  const boom = () => { runs++; throw new Error('boom') }
  const [a, b] = await Promise.allSettled([m.get('k', boom), m.get('k', boom)])
  assert.equal(a.status, 'rejected')
  assert.equal(b.status, 'rejected')
  assert.equal(runs, 1)
  assert.equal(m.stats().entries, 0)
  assert.deepEqual(await m.get('k', () => ({ v: 'ok', bytes: 1 })), { v: 'ok', bytes: 1 })
})

test('LRU: the least recently used entry goes first, by entries and by bytes', async () => {
  const m = memo()
  for (const k of ['a', 'b', 'c']) await m.get(k, () => ({ v: k, bytes: 10 }))
  await m.get('a', () => { throw new Error('a is kept') }) // a is now the most recently used
  await m.get('d', () => ({ v: 'd', bytes: 10 })) // four entries: b goes
  assert.equal(m.peek('b'), undefined)
  assert.deepEqual(['a', 'c', 'd'].map((k) => m.peek(k)?.v), ['a', 'c', 'd'])
  assert.equal(m.stats().evictions, 1)
  // Bytes: 30 kept, a value of 45 fits only once the oldest go (c, then a: 10 + 45 = 55 ≤ 100 keeps d).
  await m.get('e', () => ({ v: 'e', bytes: 45 }))
  await m.get('f', () => ({ v: 'f', bytes: 40 }))
  assert.equal(m.stats().bytes <= 100, true)
  assert.equal(m.peek('f')?.v, 'f')
  assert.equal(m.peek('e')?.v, 'e')
  assert.deepEqual(['a', 'c'].map((k) => m.peek(k)), [undefined, undefined])
})

test('a value over maxEntryBytes is returned but not kept; delete and clear', async () => {
  const m = memo({ maxEntryBytes: 20 })
  let runs = 0
  const big = () => { runs++; return { v: 'big', bytes: 21 } }
  assert.equal((await m.get('big', big)).v, 'big')
  await m.get('big', big)
  assert.equal(runs, 2)
  assert.equal(m.stats().tooLarge, 2)
  await m.get('x', () => ({ v: 'x', bytes: 5 }))
  assert.equal(m.delete('x'), true)
  assert.equal(m.stats().bytes, 0)
  await m.get('y', () => ({ v: 'y', bytes: 5 }))
  m.clear()
  assert.deepEqual([m.stats().entries, m.stats().bytes], [0, 0])
})

test('ttlMs: an expired value is computed again', async () => {
  const m = memo({ ttlMs: 1 })
  let runs = 0
  const c = () => ({ v: String(++runs), bytes: 1 })
  await m.get('k', c)
  await new Promise((r) => setTimeout(r, 5))
  assert.equal((await m.get('k', c)).v, '2')
  assert.equal(m.stats().bytes, 1)
})

test('stampKey: stable, order-sensitive, undefined reads as null', () => {
  assert.equal(stampKey('a', 1, { x: 1 }), stampKey('a', 1, { x: 1 }))
  assert.notEqual(stampKey('a', 'b'), stampKey('b', 'a'))
  assert.equal(stampKey('a', undefined), stampKey('a', null))
  assert.match(stampKey('x'), /^[\w-]{27}$/)
})
