// TES-727: the flat-tree helpers of the Studio's taxonomy manager and page tree (admin/src/components/tree/flat.ts): a
// move SortableTree reports, as the body of the server's move route and as the rows after the move. The browser
// behaviour is in e2e/tests/knowledge-base.spec.ts, taxonomy.spec.ts and menus.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyFlatMove, childrenMap, moveBody, type FlatNode } from '../admin/src/components/tree/flat.ts'

// a
//   a1
//     a1x
//   a2
// b
// c
const node = (id: string, parent: string | null, path: string[], children = 0): FlatNode => ({ id, parent, depth: path.length, path, children })
const tree = (): FlatNode[] => [
  node('a', null, [], 2), node('a1', 'a', ['a'], 1), node('a1x', 'a1', ['a', 'a1']), node('a2', 'a', ['a']),
  node('b', null, []), node('c', null, []),
]
const shape = (nodes: FlatNode[]) => nodes.map((n) => `${'-'.repeat(n.depth)}${n.id}`)

test('children per parent, a top-level row with a missing parent counts as top level', () => {
  const m = childrenMap([...tree(), { id: 'orphan', parent: 'gone', depth: 0, path: [], children: 0 }])
  assert.deepEqual(m.get(null)!.map((n) => n.id), ['a', 'b', 'c', 'orphan'])
  assert.deepEqual(m.get('a')!.map((n) => n.id), ['a1', 'a2'])
})

test('the move body names the sibling to stand before or after, and the parent only when it changes', () => {
  assert.deepEqual(moveBody(tree(), { id: 'c', parent: null, index: 0 }), { id: 'c', before: 'a' })
  assert.deepEqual(moveBody(tree(), { id: 'a', parent: null, index: 2 }), { id: 'a', after: 'c' })
  assert.deepEqual(moveBody(tree(), { id: 'b', parent: 'a', index: 2 }), { id: 'b', parent: 'a', after: 'a2' })
  assert.deepEqual(moveBody(tree(), { id: 'c', parent: 'b', index: 0 }), { id: 'c', parent: 'b' })
  assert.deepEqual(moveBody(tree(), { id: 'a1', parent: null, index: 1 }), { id: 'a1', parent: null, before: 'b' })
  // An orphan moved among the top level keeps its stored parent (it may be one the person cannot read).
  const withOrphan = [...tree(), { id: 'o', parent: 'hidden', depth: 0, path: [], children: 0 }]
  assert.deepEqual(moveBody(withOrphan, { id: 'o', parent: null, index: 0 }), { id: 'o', before: 'a' })
})

test('a move puts the row and its subtree at the new place and depth', () => {
  assert.deepEqual(shape(applyFlatMove(tree(), { id: 'c', parent: null, index: 0 })), ['c', 'a', '-a1', '--a1x', '-a2', 'b'])
  // Indent under the row above: the last child of b.
  const indented = applyFlatMove(tree(), { id: 'c', parent: 'b', index: 0 })
  assert.deepEqual(shape(indented), ['a', '-a1', '--a1x', '-a2', 'b', '-c'])
  assert.deepEqual(indented.find((n) => n.id === 'c')!.path, ['b'])
  assert.equal(indented.find((n) => n.id === 'b')!.children, 1)
  // Outdent a1 with its child: after a, before b; a loses a child.
  const out = applyFlatMove(tree(), { id: 'a1', parent: null, index: 1 })
  assert.deepEqual(shape(out), ['a', '-a2', 'a1', '-a1x', 'b', 'c'])
  assert.deepEqual(out.find((n) => n.id === 'a1x')!.path, ['a1'])
  assert.equal(out.find((n) => n.id === 'a')!.children, 1)
  // To the end of a level with children of its own: after the last sibling's subtree.
  assert.deepEqual(shape(applyFlatMove(tree(), { id: 'a2', parent: null, index: 3 })), ['a', '-a1', '--a1x', 'b', 'c', 'a2'])
  assert.deepEqual(shape(applyFlatMove(tree(), { id: 'b', parent: 'a', index: 1 })), ['a', '-a1', '--a1x', '-b', '-a2', 'c'])
})

test('a move into the row itself or one of its own changes nothing', () => {
  assert.deepEqual(shape(applyFlatMove(tree(), { id: 'a', parent: 'a1', index: 0 })), shape(tree()))
  assert.deepEqual(shape(applyFlatMove(tree(), { id: 'zz', parent: null, index: 0 })), shape(tree()))
})
