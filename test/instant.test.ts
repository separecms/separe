// TES-787, TES-788: the rules behind an instant Studio (admin/src/lib/instant-core.ts): optimistic writes show at once
// and roll back exactly on a refusal; one Undo stack whose entries run once and expire with their toast; what Space
// does in a list; the rows a peek and a hover preload read; and the shortcut registry's new keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createUndoStack, groupByValue, mapCachedRows, parsePrefetch, patchCache, peekAttrs, peekTargetOf, prefetchKey, prefetchOf, runOptimistic, spaceAction,
  type CacheLike, type QueryKey,
} from '../admin/src/lib/instant-core.ts'
import { SHORTCUTS, isSingleKey, matchesCombo, parseCombo } from '../admin/src/lib/shortcuts.ts'

/** A query cache with TanStack's prefix matching, recording what happened. */
function fakeCache(initial: [QueryKey, unknown][]) {
  const data = new Map(initial.map(([k, v]) => [JSON.stringify(k), { key: k, value: v }]))
  const log: string[] = []
  const matches = (key: QueryKey, prefix: QueryKey) => prefix.every((p, i) => JSON.stringify(p) === JSON.stringify(key[i]))
  const cache: CacheLike & { get: (k: QueryKey) => unknown } = {
    async cancelQueries({ queryKey }) { log.push(`cancel ${JSON.stringify(queryKey)}`) },
    getQueriesData({ queryKey }) { return [...data.values()].filter((e) => matches(e.key, queryKey)).map((e) => [e.key, e.value]) },
    setQueryData(key, value) { data.set(JSON.stringify(key), { key, value }); log.push(`set ${JSON.stringify(key)}`) },
    async invalidateQueries({ queryKey }) { log.push(`invalidate ${JSON.stringify(queryKey)}`) },
    get: (k) => data.get(JSON.stringify(k))?.value,
  }
  return { cache, log }
}

const page1 = { rows: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }

test('an optimistic write shows at once, keeps the change when the write succeeds, and reads the queries again', async () => {
  const { cache, log } = fakeCache([[['docs', 'p', 'ds', 'post', 'list'], page1], [['docs', 'p', 'ds', 'post', 'empty'], undefined], [['other'], { rows: [] }]])
  let seenDuringWrite: unknown
  const r = await runOptimistic(cache, {
    patches: [{ key: ['docs', 'p', 'ds', 'post'], update: (old) => mapCachedRows(old, 'a', (row) => ({ ...row, title: 'A2' })) }],
    settle: [['structure', 'p', 'ds']],
    write: async () => { seenDuringWrite = cache.get(['docs', 'p', 'ds', 'post', 'list']); return 42 },
  })
  assert.deepEqual(r, { ok: true, value: 42 })
  assert.deepEqual(seenDuringWrite, { rows: [{ id: 'a', title: 'A2' }, { id: 'b', title: 'B' }] }, 'the change shows before the write answers')
  assert.deepEqual(cache.get(['docs', 'p', 'ds', 'post', 'list']), { rows: [{ id: 'a', title: 'A2' }, { id: 'b', title: 'B' }] })
  assert.equal(cache.get(['docs', 'p', 'ds', 'post', 'empty']), undefined, 'a query without data stays without')
  assert.ok(log[0].startsWith('cancel'), 'queries in flight are cancelled first')
  assert.ok(log.includes('invalidate ["docs","p","ds","post"]') && log.includes('invalidate ["structure","p","ds"]'))
})

test('a refused write puts every patched query back and runs the rollback; the refusal comes back', async () => {
  const { cache } = fakeCache([[['subs', 't', 'page', 1], { submissions: [{ _id: 's1', status: 'new' }] }], [['subs', 't', 'one', 's1'], { _id: 's1', status: 'new' }]])
  let rolled = false, applied = false
  const err = new Error('forbidden')
  const r = await runOptimistic(cache, {
    patches: [
      { key: ['subs', 't'], update: (old) => ('submissions' in old ? { ...old, submissions: old.submissions.map((s: object) => ({ ...s, status: 'done' })) } : { ...old, status: 'done' }) },
      // A second patch of the same queries: the rollback still ends with the value from before both.
      { key: ['subs', 't'], update: (old) => ({ ...old, touched: true }) },
    ],
    apply: () => { applied = true },
    rollback: () => { rolled = true },
    write: async () => { throw err },
  })
  assert.deepEqual(r, { ok: false, error: err })
  assert.ok(applied && rolled)
  assert.deepEqual(cache.get(['subs', 't', 'page', 1]), { submissions: [{ _id: 's1', status: 'new' }] })
  assert.deepEqual(cache.get(['subs', 't', 'one', 's1']), { _id: 's1', status: 'new' })
})

test('an update that changes nothing writes nothing to the cache', async () => {
  const { cache, log } = fakeCache([[['k', 1], { rows: [{ id: 'x' }] }]])
  const snap = await patchCache(cache, [{ key: ['k'], update: (old) => mapCachedRows(old, 'missing', (r) => r) }])
  assert.equal(log.filter((l) => l.startsWith('set')).length, 0)
  snap.restore()
  assert.equal(log.filter((l) => l.startsWith('set')).length, 0)
})

test('mapCachedRows: infinite pages of rows, a page of rows, a plain array; other shapes are left alone', () => {
  const inf = { pages: [{ rows: [{ id: 'a', t: 1 }] }, { rows: [{ _id: 'b', t: 1 }] }], pageParams: [0, 1] }
  const out = mapCachedRows(inf, 'b', (r) => ({ ...r, t: 2 })) as typeof inf
  assert.equal(out.pages[0], inf.pages[0], 'pages without the row keep their identity')
  assert.deepEqual(out.pages[1].rows, [{ _id: 'b', t: 2 }])
  assert.deepEqual(out.pageParams, [0, 1])
  assert.deepEqual(mapCachedRows([{ id: 'a' }, { id: 'c' }], 'c', (r) => ({ ...r, x: 1 })), [{ id: 'a' }, { id: 'c', x: 1 }])
  const views = { views: [{ id: 'a' }] }
  assert.equal(mapCachedRows(views, 'a', (r) => ({ ...r, x: 1 })), views)
  assert.equal(mapCachedRows(undefined, 'a', (r) => r), undefined)
})

test('groupByValue: one write per old value, in the order the ids came', () => {
  const before: Record<string, { status: string }> = { a: { status: 'new' }, b: { status: 'done' }, c: { status: 'new' } }
  assert.deepEqual(groupByValue(['a', 'b', 'c'], (id) => before[id]), [{ value: { status: 'new' }, ids: ['a', 'c'] }, { value: { status: 'done' }, ids: ['b'] }])
  assert.deepEqual(groupByValue(['x', 'y'], () => null), [{ value: null, ids: ['x', 'y'] }])
})

test('the Undo stack: newest first, an entry runs once (button and ⌘Z take the same one), and it expires with its toast', () => {
  let now = 1000
  const s = createUndoStack({ now: () => now, max: 3 })
  const a = s.push('Note deleted', () => 'a', 8000)
  const b = s.push('Moved to Trash', () => 'b', 8000)
  assert.equal(s.latest()?.id, b.id)
  assert.equal(s.take(b.id)?.label, 'Moved to Trash')
  assert.equal(s.take(b.id), null, 'the second press finds nothing')
  assert.equal(s.latest()?.id, a.id, '⌘Z then takes the one before')
  now += 8001
  assert.equal(s.latest(), null, 'gone with its toast')
  assert.equal(s.take(a.id), null)
  for (let i = 0; i < 5; i++) s.push(`x${i}`, () => i, 8000)
  assert.equal(s.size(), 3, 'at most `max` entries')
  assert.equal(s.latest()?.label, 'x4')
  s.drop(s.latest()!.id)
  assert.equal(s.latest()?.label, 'x3')
})

/** A DOM-free element: `closest` walks a parent chain of attribute bags. */
interface FakeEl { attrs: Record<string, string>; parent?: FakeEl; getAttribute(n: string): string | null; closest(sel: string): FakeEl | null }
function el(attrs: Record<string, string>, parent?: FakeEl): FakeEl {
  const node: FakeEl = {
    attrs, parent,
    getAttribute: (n: string) => attrs[n] ?? null,
    closest(sel: string): FakeEl | null {
      const names = [...sel.matchAll(/\[([a-z-]+)\]/g)].map((m) => m[1])
      for (let n: FakeEl | undefined = node; n; n = n.parent) if (names.some((x) => x in n!.attrs)) return n
      return null
    },
  }
  return node
}

test('peekable rows: the attributes round-trip, and an element inside the row finds it', () => {
  const row = el(peekAttrs({ id: 'drafts.alpha', type: 'post', title: 'Alpha', href: '/admin/p/x/production/content/post/alpha' }))
  const link = el({}, row)
  assert.deepEqual(peekTargetOf(link), { id: 'drafts.alpha', type: 'post', title: 'Alpha', href: '/admin/p/x/production/content/post/alpha' })
  assert.deepEqual(peekTargetOf(el(peekAttrs({ id: 'a', type: 'post' }))), { id: 'a', type: 'post' })
  assert.equal(peekTargetOf(el({})), null)
  assert.equal(peekTargetOf(el({ 'data-peek-id': 'a' })), null, 'a row without a type is not peekable')
  assert.equal(peekTargetOf(null), null)
})

test('Space: opens the focused row, closes it when it shows that row, moves to another row, keeps its meaning elsewhere', () => {
  const a = { id: 'a', type: 'post' }, b = { id: 'b', type: 'post' }
  assert.deepEqual(spaceAction(null, a, false), { kind: 'open', target: a })
  assert.deepEqual(spaceAction(a, a, false), { kind: 'close' })
  assert.deepEqual(spaceAction(a, b, false), { kind: 'open', target: b })
  assert.deepEqual(spaceAction(a, null, true), { kind: 'close' }, 'focus on the page itself closes it')
  assert.deepEqual(spaceAction(a, null, false), { kind: 'none' }, 'a button or a field elsewhere keeps Space')
  assert.deepEqual(spaceAction(null, null, true), { kind: 'none' })
})

test('preload on intent: data-prefetch specs, and a peekable row preloads its document', () => {
  assert.deepEqual(parsePrefetch('doc:post/drafts.a'), { kind: 'doc', type: 'post', id: 'drafts.a' })
  assert.deepEqual(parsePrefetch('type:post'), { kind: 'type', type: 'post' })
  assert.deepEqual(parsePrefetch('release:r1'), { kind: 'release', id: 'r1' })
  for (const bad of ['', 'doc:post', 'doc:/a', 'doc:post/', 'type:', 'nope:x', ':x', null, undefined]) assert.equal(parsePrefetch(bad), null, String(bad))
  assert.deepEqual(prefetchOf(el({}, el({ 'data-prefetch': 'release:r1' }))), { kind: 'release', id: 'r1' })
  assert.deepEqual(prefetchOf(el({}, el(peekAttrs({ id: 'x', type: 'post' })))), { kind: 'doc', type: 'post', id: 'x' })
  assert.equal(prefetchOf(el({})), null)
  assert.equal(prefetchKey({ kind: 'doc', type: 'post', id: 'x' }), 'doc:post/x')
})

test('the registry: Space peeks (a single key, quiet while typing), Esc closes the peek, ⌘Z undoes', () => {
  const space = parseCombo(SHORTCUTS['list.peek'].keys[0])
  assert.equal(isSingleKey(space), true, 'Space follows the single-key rules')
  const ev = (x: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }>) => ({ key: 'x', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...x })
  assert.equal(matchesCombo(ev({ key: ' ' }), space), true)
  assert.equal(matchesCombo(ev({ key: ' ', shiftKey: true }), space), false)
  assert.equal(matchesCombo(ev({ key: 'Escape' }), parseCombo(SHORTCUTS['peek.close'].keys[0])), true)
  const undo = parseCombo(SHORTCUTS.undo.keys[0])
  assert.equal(isSingleKey(undo), false)
  assert.equal(matchesCombo(ev({ key: 'z', metaKey: true }), undo), true)
  assert.equal(matchesCombo(ev({ key: 'z', ctrlKey: true }), undo), true)
  assert.equal(matchesCombo(ev({ key: 'z', metaKey: true, shiftKey: true }), undo), false, '⇧⌘Z is redo, not this')
  assert.equal(matchesCombo(ev({ key: 'z' }), undo), false)
})
