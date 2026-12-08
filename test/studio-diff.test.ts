// 2026-11-16 (detail pages): the Studio's diff helpers (admin/src/lib/diff.ts): the line diff and its side-by-side rows
// on the automation Versions tab, and the field-by-field comparison on a document's History view.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedLines, diffLines, fieldDiff, sideBySide } from '../admin/src/lib/diff.ts'

test('diffLines: unchanged, removed and added lines in order', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nc'), [
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'x' }, { op: ' ', text: 'c' },
  ])
  assert.deepEqual(diffLines('a', 'a'), [{ op: ' ', text: 'a' }])
  assert.deepEqual(diffLines('a\nb', 'a'), [{ op: ' ', text: 'a' }, { op: '-', text: 'b' }])
  assert.deepEqual(diffLines('a', 'a\nb'), [{ op: ' ', text: 'a' }, { op: '+', text: 'b' }])
  assert.equal(changedLines(diffLines('a\nb\nc', 'a\nx\nc')), 2)
  assert.equal(changedLines(diffLines('same', 'same')), 0)
})

test('sideBySide: pairs a removed run with the added run after it; line numbers per side', () => {
  const rows = sideBySide(diffLines('a\nb\nc\nd', 'a\nB\nd\ne'))
  assert.deepEqual(rows, [
    { kind: 'same', left: { n: 1, text: 'a' }, right: { n: 1, text: 'a' } },
    { kind: 'change', left: { n: 2, text: 'b' }, right: { n: 2, text: 'B' } },
    { kind: 'removed', left: { n: 3, text: 'c' }, right: undefined },
    { kind: 'same', left: { n: 4, text: 'd' }, right: { n: 3, text: 'd' } },
    { kind: 'added', left: undefined, right: { n: 4, text: 'e' } },
  ])
})

test('sideBySide: a longer added run continues on the right only', () => {
  const rows = sideBySide([{ op: '-', text: 'x' }, { op: '+', text: 'y1' }, { op: '+', text: 'y2' }])
  assert.deepEqual(rows.map((r) => r.kind), ['change', 'added'])
  assert.deepEqual(rows[1].right, { n: 2, text: 'y2' })
  assert.deepEqual(sideBySide([]), [])
})

test('fieldDiff: schema order first, system keys left out, changed by value', () => {
  const rows = fieldDiff(
    { _id: 'a', _rev: '1', title: 'Old', body: [{ _key: 'k', text: 'x' }], zeta: 1 },
    { _id: 'a', _rev: '2', title: 'New', body: [{ _key: 'k', text: 'x' }], alpha: true },
    ['body', 'title'],
  )
  assert.deepEqual(rows.map((r) => r.key), ['body', 'title', 'alpha', 'zeta'])
  assert.deepEqual(rows.map((r) => r.changed), [false, true, true, true])
  assert.equal(rows[3].after, undefined)
  // Missing and null count as the same empty value.
  assert.equal(fieldDiff({ a: null }, {})[0].changed, false)
})
