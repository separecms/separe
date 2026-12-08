// 0.54 (TES-448): nested table views ("Sub-pages", src/views/nest.ts): rows in page-tree order, siblings in the given
// order, filters keep ancestors as context rows, expand/collapse defaults and overrides, broken parents and cycles.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nestRows, type NestInput } from '../src/views/nest.ts'

// a ─ a1 ─ a1x
//   └ a2
// b ─ b1
// c (its parent is not a page of the type)
const all = [
  { id: 'b', parent: null }, { id: 'a1x', parent: 'a1' }, { id: 'a', parent: null }, { id: 'b1', parent: 'b' },
  { id: 'a2', parent: 'a' }, { id: 'a1', parent: 'a' }, { id: 'c', parent: 'gone' },
]
const ids = new Set(all.map((d) => d.id))
const run = (x: Partial<NestInput> = {}) => nestRows({ all, matches: ids, filtered: false, ...x })
const shape = (rows: ReturnType<typeof nestRows>) => rows.map((r) => `${'  '.repeat(r.depth)}${r.id}${r.children ? `(${r.children}${r.expanded ? '+' : '-'})` : ''}${r.context ? '*' : ''}`)

test('without a filter only the top level shows, in the given order; a missing parent puts a page at the top', () => {
  assert.deepEqual(shape(run()), ['b(1-)', 'a(2-)', 'c'])
  assert.deepEqual(run()[1], { id: 'a', parent: null, depth: 0, children: 2, expanded: false, context: false })
})

test('expand shows sub-pages, siblings keep the given order (the view sort); "all" opens everything; collapse wins', () => {
  assert.deepEqual(shape(run({ expand: ['a'] })), ['b(1-)', 'a(2+)', '  a2', '  a1(1-)', 'c'])
  assert.deepEqual(shape(run({ expand: ['a', 'a1'] })), ['b(1-)', 'a(2+)', '  a2', '  a1(1+)', '    a1x', 'c'])
  assert.deepEqual(shape(run({ expand: 'all' })), ['b(1+)', '  b1', 'a(2+)', '  a2', '  a1(1+)', '    a1x', 'c'])
  assert.deepEqual(shape(run({ expand: 'all', collapse: ['a1', 'b'] })), ['b(1-)', 'a(2+)', '  a2', '  a1(1-)', 'c'])
  assert.deepEqual(shape(run({ expand: ['a1'] })), ['b(1-)', 'a(2-)', 'c'], 'a child opens only under an open parent')
  assert.equal(run({ expand: 'all' }).find((r) => r.id === 'a1x')!.parent, 'a1')
})

test('a filter keeps matches and their ancestors (context rows), and opens the ancestors so every match shows', () => {
  const rows = run({ matches: new Set(['a1x', 'b']), filtered: true })
  assert.deepEqual(shape(rows), ['b', 'a(1+)*', '  a1(1+)*', '    a1x'], 'b1, a2 and c do not match; a has one kept child')
  assert.deepEqual(shape(run({ matches: new Set(['a1x', 'b']), filtered: true, collapse: ['a1'] })), ['b', 'a(1+)*', '  a1(1-)*'])
  // A match whose sub-pages also match is an ancestor too: it opens; a match without matching sub-pages has none.
  assert.deepEqual(shape(run({ matches: new Set(['a', 'a2']), filtered: true })), ['a(1+)', '  a2'])
  assert.deepEqual(shape(run({ matches: new Set(), filtered: true })), [])
})

test('broken data: a parent cycle is cut at its first page, so its pages show once', () => {
  const rows = nestRows({ all: [{ id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }, { id: 'z', parent: null }], matches: new Set(['x', 'y', 'z']), filtered: false, expand: 'all' })
  assert.deepEqual(rows.map((r) => r.id).sort(), ['x', 'y', 'z'])
  const closed = nestRows({ all: [{ id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }], matches: new Set(['x', 'y']), filtered: false })
  assert.deepEqual(shape(closed), ['x(1-)'])
  assert.deepEqual(shape(nestRows({ all: [{ id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }], matches: new Set(['x', 'y']), filtered: false, expand: ['x'] })), ['x(1+)', '  y'])
})
