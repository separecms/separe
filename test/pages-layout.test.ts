// 0.54 (TES-447): the pages sidebar's pure layout helpers (admin/src/screens/pages/layout.ts): the width clamp and its
// storage keys. The ⌘\ shortcut is in the shortcut registry (test/shortcuts.test.ts). The browser behaviour is in
// e2e/tests/pages-layout.spec.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTION_INDENT, SIDEBAR, clampSidebar, sidebarKeys } from '../admin/src/screens/pages/layout.ts'

test('the sidebar width stays from 220 to 480 px, defaults to 300 and rounds', () => {
  assert.deepEqual(SIDEBAR, { default: 300, min: 220, max: 480 })
  assert.equal(clampSidebar(300), 300)
  assert.equal(clampSidebar(100), 220)
  assert.equal(clampSidebar(9999), 480)
  assert.equal(clampSidebar(333.6), 334)
  for (const bad of [undefined, null, 'wide', Number.NaN, Number.POSITIVE_INFINITY, {}]) assert.equal(clampSidebar(bad), 300, String(bad))
})

test('storage keys are per project and type; the tree indents 12 px a level', () => {
  assert.deepEqual(sidebarKeys('p1', 'wiki'), { width: 'pages.sidebar.width.p1.wiki', hidden: 'pages.sidebar.collapsed.p1.wiki' })
  assert.equal(NOTION_INDENT, 12)
})
