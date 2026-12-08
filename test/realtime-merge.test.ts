// TES-434: the Studio's merge rules for concurrent edits (admin/src/lib/realtime/merge.ts), the Portable Text patches
// for an open editor (pt-patches.ts), and the field hash the Studio and the server must agree on (hash.ts mirrors
// src/content/field-hash.ts). internal/realtime-design.md#the-sync-model has the rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { merge3, mergeText } from '../admin/src/lib/realtime/merge.ts'
import { ptPatches } from '../admin/src/lib/realtime/pt-patches.ts'
import { blockPatches, draftSavePatches, MAX_SAVE_IF_MATCH } from '../admin/src/lib/realtime/block-patches.ts'
import { parsePath, setPath, unsetPath, insertAt } from '../src/content/paths.ts'
import { fieldHash as studioHash, canonicalJson as studioCanonical } from '../admin/src/lib/realtime/hash.ts'
import { fieldHash as serverHash, canonicalJson as serverCanonical } from '../src/content/field-hash.ts'

const span = (key: string, text: string, marks: string[] = []) => ({ _type: 'span', _key: key, text, marks })
const block = (key: string, ...children: ReturnType<typeof span>[]) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children })

test('the Studio and the server hash every value alike', () => {
  const values: unknown[] = [undefined, null, '', 'Hello', 'Žluťoučký kůň 🐎', 0, 1.5, -3, true, false, [], {}, [1, 'a', null], { b: 1, a: [{ y: 2, x: 'é' }] },
    [block('a', span('s', 'Text', ['strong']))], { en: 'Hi', de: 'Hallo' }, { _type: 'reference', _ref: 'x' }, '"quoted" \\ \n']
  for (const v of values) {
    assert.equal(studioCanonical(v), serverCanonical(v), JSON.stringify(v))
    assert.equal(studioHash(v), serverHash(v), JSON.stringify(v))
  }
})

test('merge3: one side changed, both the same, atomic values', () => {
  assert.deepEqual(merge3('a', 'a', 'b'), { value: 'b', conflicts: [] })
  assert.deepEqual(merge3('a', 'b', 'a'), { value: 'b', conflicts: [] })
  assert.deepEqual(merge3('a', 'c', 'c'), { value: 'c', conflicts: [] })
  // Numbers, dates and choices never merge as text: mine wins and the path is reported.
  assert.deepEqual(merge3(1, 2, 3, 'all', 'count'), { value: 2, conflicts: ['count'] })
  assert.deepEqual(merge3('2026-01-01', '2026-01-05', '2026-03-01', 'none', 'date'), { value: '2026-01-05', conflicts: ['date'] })
  assert.deepEqual(merge3('2026-01-01', '2026-01-05', '2026-03-01', 'spans', 'date'), { value: '2026-01-05', conflicts: ['date'] })
  // A field both cleared and changed.
  assert.deepEqual(merge3('a', undefined, 'b', 'none', 'x'), { value: undefined, conflicts: ['x'] })
})

test('merge3: text edits in different places merge; the same characters are a conflict', () => {
  const base = 'The quick brown fox jumps over the lazy dog.'
  const mine = 'The quick brown fox leaps over the lazy dog.'
  const theirs = 'The very quick brown fox jumps over the lazy dog!'
  assert.deepEqual(merge3(base, mine, theirs, 'all', 'title'), { value: 'The very quick brown fox leaps over the lazy dog!', conflicts: [] })
  // Both rewrote the same word: mine is kept and reported.
  const r = merge3('Hello world', 'Hello there', 'Goodbye', 'all', 'title')
  assert.deepEqual(r.conflicts, ['title'])
  assert.equal(r.value, 'Hello there')
  assert.equal(mergeText('abc', 'abcd', 'zabc'), 'zabcd')
  // Localized fields: per language, as text.
  assert.deepEqual(merge3({ en: 'Hi there', de: 'Hallo' }, { en: 'Hi there!', de: 'Hallo' }, { en: 'Hi there', de: 'Hallo zusammen' }, 'all', 'title'),
    { value: { en: 'Hi there!', de: 'Hallo zusammen' }, conflicts: [] })
})

test('merge3: objects per key; arrays by key', () => {
  assert.deepEqual(merge3({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 }, 'none', 'seo'), { value: { a: 2, b: 3 }, conflicts: [] })
  // Keyed array: theirs added c after a, mine added d at the end and changed b.
  const base = [{ _key: 'a', v: 1 }, { _key: 'b', v: 1 }]
  const mine = [{ _key: 'a', v: 1 }, { _key: 'b', v: 2 }, { _key: 'd', v: 1 }]
  const theirs = [{ _key: 'a', v: 1 }, { _key: 'c', v: 1 }, { _key: 'b', v: 1 }]
  assert.deepEqual(merge3(base, mine, theirs, 'none', 'items').value, [{ _key: 'a', v: 1 }, { _key: 'c', v: 1 }, { _key: 'b', v: 2 }, { _key: 'd', v: 1 }])
  // Deleted on one side, unchanged on the other: deleted. Deleted on one side, changed on the other: kept and reported.
  assert.deepEqual(merge3(base, [{ _key: 'a', v: 1 }], [{ _key: 'a', v: 1 }, { _key: 'b', v: 1 }], 'none', 'items'), { value: [{ _key: 'a', v: 1 }], conflicts: [] })
  assert.deepEqual(merge3(base, [{ _key: 'a', v: 1 }], [{ _key: 'a', v: 1 }, { _key: 'b', v: 5 }], 'none', 'items'),
    { value: [{ _key: 'a', v: 1 }, { _key: 'b', v: 5 }], conflicts: ['items[_key=="b"]'] })
  // Mine reordered, theirs did not: mine's order, with theirs' edit.
  assert.deepEqual(merge3(base, [{ _key: 'b', v: 1 }, { _key: 'a', v: 1 }], [{ _key: 'a', v: 9 }, { _key: 'b', v: 1 }], 'none', 'items').value, [{ _key: 'b', v: 1 }, { _key: 'a', v: 9 }])
  // Arrays without keys are atomic.
  assert.deepEqual(merge3(['x'], ['x', 'y'], ['z'], 'none', 'tags'), { value: ['x', 'y'], conflicts: ['tags'] })
})

test('merge3: Portable Text: different paragraphs, and different places in one paragraph, merge', () => {
  const base = [block('p1', span('s1', 'First paragraph.')), block('p2', span('s2', 'Second paragraph.'))]
  const mine = [block('p1', span('s1', 'First paragraph, edited by me.')), block('p2', span('s2', 'Second paragraph.'))]
  const theirs = [block('p1', span('s1', 'First paragraph.')), block('p2', span('s2', 'Second paragraph, by them.')), block('p3', span('s3', 'Third.'))]
  assert.deepEqual(merge3(base, mine, theirs, 'spans', 'body'), {
    value: [block('p1', span('s1', 'First paragraph, edited by me.')), block('p2', span('s2', 'Second paragraph, by them.')), block('p3', span('s3', 'Third.'))], conflicts: [] })
  // The same span, different places.
  const one = [block('p1', span('s1', 'Alpha beta gamma delta.'))]
  const r = merge3(one, [block('p1', span('s1', 'Alpha BETA gamma delta.'))], [block('p1', span('s1', 'Alpha beta gamma DELTA.'))], 'spans', 'body')
  assert.deepEqual(r, { value: [block('p1', span('s1', 'Alpha BETA gamma DELTA.'))], conflicts: [] })
  // A style both changed differently: mine, reported at the block's style.
  const s = merge3(one, [{ ...one[0], style: 'h2' }], [{ ...one[0], style: 'h3' }], 'spans', 'body')
  assert.deepEqual(s.conflicts, ['body[_key=="p1"].style'])
})

test('ptPatches: per span text, per block, inserts and removals; null when it must remount', () => {
  const prev = [block('p1', span('s1', 'Hello')), block('p2', span('s2', 'World'))]
  const next = [block('p1', span('s1', 'Hello there')), block('p3', span('s3', 'New')), block('p2', span('s2', 'World', ['strong']))]
  const p = ptPatches(prev, next)!
  assert.deepEqual(p.map((x) => [x.type, JSON.stringify(x.path)]), [
    ['diffMatchPatch', '[{"_key":"p1"},"children",{"_key":"s1"},"text"]'],
    ['insert', '[{"_key":"p1"}]'],
    ['set', '[{"_key":"p2"}]'],
  ])
  assert.ok(p.every((x) => x.origin === 'remote'))
  assert.deepEqual(ptPatches(prev, [prev[1]])!.map((x) => x.type), ['unset'])
  assert.deepEqual(ptPatches(prev, [block('p0', span('s0', 'Before')), ...prev])!.map((x) => [x.type, (x as any).position]), [['insert', 'before']])
  assert.equal(ptPatches(prev, [prev[1], prev[0]]), null, 'a move remounts')
  assert.equal(ptPatches([], next), null, 'an empty editor remounts')
  assert.deepEqual(ptPatches(prev, prev), [])
})

// ------------------------------------------------------------------ TES-434 leftovers: block-level patches
const long = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => block(`${prefix}${i}`, span(`${prefix}${i}s`, `Paragraph ${i}: ${'lorem ipsum dolor sit amet '.repeat(4)}`)))
/** Apply a plan as the server's patch does (src/content/write.ts applyPatch): set, unset, then each insert. */
function applyPlan(doc: Record<string, unknown>, plan: NonNullable<ReturnType<typeof blockPatches>>) {
  const d = structuredClone(doc)
  for (const [path, v] of Object.entries(plan.set)) setPath(d, parsePath(path), structuredClone(v))
  for (const path of plan.unset) unsetPath(d, parsePath(path))
  for (const p of plan.inserts) insertAt(d, { ...p.insert!, items: structuredClone(p.insert!.items) })
  return d
}

test('blockPatches: only the changed blocks, each guarded; applied by the server it gives the new value', () => {
  const base = long(60)
  const mine = structuredClone(base)
  mine[10] = block('p10', span('p10s', 'Rewritten paragraph ten'))
  mine.splice(20, 1) // p20 removed
  mine.splice(30, 0, block('n1', span('n1s', 'New one')), block('n2', span('n2s', 'New two'))) // after p31 (the removal shifted the indexes)
  mine.unshift(block('n0', span('n0s', 'At the top')))
  mine.push(block('n9', span('n9s', 'At the end')))
  const plan = blockPatches('body', base, mine)!
  assert.ok(plan, 'a plan')
  assert.deepEqual(Object.keys(plan.set), ['body[_key=="p10"]'])
  assert.deepEqual(plan.unset, ['body[_key=="p20"]'])
  assert.equal(plan.ifMatch['body[_key=="p10"]'], studioHash(base[10]))
  assert.equal(plan.ifMatch['body[_key=="p20"]'], studioHash(base[20]))
  assert.deepEqual(plan.inserts.map((p) => [p.insert!.before ?? null, p.insert!.after ?? null, (p.insert!.items as any[]).map((b) => b._key)]), [
    ['body[_key=="p0"]', null, ['n0']],
    [null, 'body[_key=="p30"]', ['n1', 'n2']],
    [null, 'body[_key=="p59"]', ['n9']],
  ])
  // An insert checks that its anchor is still there and its new keys are not yet.
  assert.deepEqual(plan.inserts[1].ifMatch, { 'body[_key=="p30"]._key': studioHash('p30'), 'body[_key=="n1"]._key': studioHash(null), 'body[_key=="n2"]._key': studioHash(null) })
  assert.deepEqual(applyPlan({ _id: 'x', _type: 'post', body: base }, plan).body, mine)
})

test('blockPatches: the whole field when that is simpler or not smaller', () => {
  const base = long(60)
  assert.equal(blockPatches('body', long(3), [...long(3).slice(0, 2), block('x', span('xs', 'short'))]), null, 'a short field')
  assert.equal(blockPatches('body', base, [base[1], base[0], ...base.slice(2)]), null, 'a move')
  assert.equal(blockPatches('body', base, long(60, 'q')), null, 'no block kept')
  assert.equal(blockPatches('body', base, base.map((b, i) => (i % 2 ? b : block(b._key, span(`${b._key}s`, 'changed'))))), null, 'most blocks changed')
  assert.equal(blockPatches('body', base, []), null, 'emptied')
  assert.equal(blockPatches('body', undefined, base), null, 'a new field')
  const odd = [...base.slice(0, 59), { ...base[59], _key: 'a"]b' }]
  assert.equal(blockPatches('body', odd, [...odd.slice(0, 58), odd[59]]), null, 'a key a path cannot name')
  assert.equal(blockPatches('seo.body', base, base.slice(1)), null, 'only top-level field names')
})

test('blockPatches: one locale of a localized body; the payload saving on a long body', (t) => {
  const en = long(80)
  const de = long(40, 'd')
  const mineEn = structuredClone(en)
  mineEn[42] = block('p42', span('p42s', 'One sentence changed in a long English body.'))
  const plan = blockPatches('body', { en, de }, { en: mineEn, de })!
  assert.deepEqual(Object.keys(plan.set), ['body.en[_key=="p42"]'])
  assert.deepEqual(applyPlan({ _id: 'x', _type: 'post', body: { en, de } }, plan).body, { en: mineEn, de })
  assert.equal(blockPatches('body', { en, de }, { en: mineEn, de: de.slice(1) }), null, 'two locales changed: the whole field')

  // What a save sends: one changed paragraph of a 200-paragraph body.
  const body = long(200)
  const edited = structuredClone(body)
  edited[120] = block('p120', span('p120s', `${(body[120].children[0] as { text: string }).text} One more sentence.`))
  const whole = JSON.stringify({ set: { body: edited }, ifMatch: { body: studioHash(body) } }).length
  const p = blockPatches('body', body, edited)!
  const blocks = JSON.stringify({ set: p.set, ifMatch: p.ifMatch }).length
  assert.ok(blocks * 50 < whole, `block patch ${blocks} B vs whole field ${whole} B`)
  t.diagnostic(`one changed paragraph of 200: ${blocks} B instead of ${whole} B (${Math.round(whole / blocks)}x less)`)
})

test('draftSavePatches: several long fields stay under the server\'s 100 ifMatch paths (the biggest go whole)', () => {
  const field = (prefix: string) => long(120, prefix)
  const edit = (blocks: ReturnType<typeof long>, n: number) => blocks.map((b, i) => (i < n ? block(b._key, span(`${b._key}s`, `Changed ${i}`)) : b))
  const base: Record<string, unknown> = { body: field('a'), intro: field('b'), notes: field('c') }
  const entries: [string, unknown][] = [['body', edit(base.body as any, 35)], ['intro', edit(base.intro as any, 34)], ['notes', edit(base.notes as any, 33)], ['title', 'New title']]
  // Each alone would be a block patch; together they would guard 103 paths.
  for (const [k, v] of entries.slice(0, 3)) assert.ok(blockPatches(k, base[k], v), k)
  const { patch, inserts } = draftSavePatches(entries, (k) => base[k], (v) => v === undefined)
  const paths = Object.keys(patch.ifMatch!)
  assert.ok(paths.length <= MAX_SAVE_IF_MATCH, `${paths.length} paths`)
  assert.ok(paths.includes('body'), 'the field with the most changed blocks goes whole')
  assert.ok(paths.includes('title'))
  assert.ok(paths.some((p) => p.startsWith('notes[_key==')), 'the others stay block patches')
  assert.deepEqual(patch.set!.body, entries[0][1])
  assert.deepEqual(inserts, [])
  // One long field alone: block patches; an emptied field: unset with its guard.
  const one = draftSavePatches([['body', entries[0][1]], ['intro', undefined]], (k) => base[k], (v) => v === undefined)
  assert.ok(Object.keys(one.patch.set!).every((p) => p.startsWith('body[_key==')))
  assert.deepEqual(one.patch.unset, ['intro'])
  assert.equal(one.patch.ifMatch!.intro, studioHash(base.intro))
})
