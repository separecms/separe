// TES-415: the desk pane layout rules (admin/src/screens/desk/paneLayout.ts). The Studio e2e (desk-panes.spec.ts) checks
// them in a browser; these cases pin the arithmetic at the widths from the owner's screenshots.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planPanes, EDITOR_KEEP, EDITOR_MIN, EDITOR_TARGET, PANE_STRIP } from '../admin/src/screens/desk/paneLayout.ts'

// Content › Content collections › Blog posts › editor, at the default widths.
const panes = [{ key: 'root', width: 264 }, { key: 'collections', width: 264 }, { key: 'posts', width: 340 }]
const open = (plan: ReturnType<typeof planPanes>) => panes.filter((p) => !plan.collapsed.has(p.key)).map((p) => p.key)

test('a wide desk collapses the oldest panes until the editor has its target width', () => {
  // 1714 px window, app sidebar open: the desk is 1506 px. It used to leave the editor 638 px.
  const plan = planPanes({ width: 1506, panes, doc: true })
  assert.deepEqual(open(plan), ['collections', 'posts']) // Content collapses; the editor gets 858 px
  assert.ok(plan.flex >= EDITOR_TARGET, `editor ${plan.flex}`)
  assert.equal(plan.mode, 'columns')
  // 2560 px: everything fits.
  assert.deepEqual(open(planPanes({ width: 2352, panes, doc: true })), ['root', 'collections', 'posts'])
})

test('the list next to the editor stays while the editor keeps 600 px, then collapses', () => {
  const at1280 = planPanes({ width: 1072, panes, doc: true })
  assert.deepEqual(open(at1280), ['posts'])
  assert.ok(at1280.flex >= EDITOR_KEEP)
  // The owner's 1140 px window (desk 932 px): the list collapses too and the editor gets the rest.
  const at1140 = planPanes({ width: 932, panes, doc: true })
  assert.deepEqual(open(at1140), [])
  assert.equal(at1140.flex, 932 - 3 * PANE_STRIP)
})

test('the sum of the panes never exceeds the desk', () => {
  for (let width = 600; width <= 2600; width += 7) {
    for (const expanded of [null, 'root', 'collections', 'posts']) {
      const plan = planPanes({ width, panes, doc: true, expanded, userCollapsed: new Set(['collections']) })
      if (plan.mode === 'single') continue
      const used = panes.reduce((n, p) => n + (plan.hidden.includes(p.key) ? 0 : plan.collapsed.has(p.key) ? PANE_STRIP : plan.widths[p.key]), 0) + (plan.hidden.length ? PANE_STRIP : 0)
      assert.ok(used + EDITOR_MIN <= width, `width ${width}, expanded ${expanded}: panes ${used}`)
      assert.equal(plan.flex, width - used)
    }
  }
})

test('a pane collapsed by hand stays collapsed; an expanded one stays open and the others collapse around it', () => {
  const manual = planPanes({ width: 2352, panes, doc: true, userCollapsed: new Set(['posts']) })
  assert.deepEqual(open(manual), ['root', 'collections'])
  assert.equal(manual.auto.has('posts'), false) // not remembered as collapsed for lack of room
  const expanded = planPanes({ width: 1506, panes, doc: true, expanded: 'root' })
  assert.deepEqual(open(expanded), ['root', 'posts'])
  assert.ok(expanded.flex >= EDITOR_KEEP)
  // At 932 px the expanded pane takes room from the editor, never below its minimum.
  const tight = planPanes({ width: 932, panes, doc: true, expanded: 'root' })
  assert.deepEqual(open(tight), ['root'])
  assert.ok(tight.flex >= EDITOR_MIN)
  // Expanding a pane the user collapsed wins over the manual collapse.
  assert.deepEqual(open(planPanes({ width: 2352, panes, doc: true, userCollapsed: new Set(['posts']), expanded: 'posts' })), ['root', 'collections', 'posts'])
})

test('TES-350: a pane collapsed for lack of room stays collapsed until the desk is wider than when it collapsed', () => {
  // The posts list was narrowed to 260 px: at 1330 px both panes would fit again, but Content stays a strip.
  const two = [{ key: 'root', width: 264 }, { key: 'posts', width: 260 }]
  const sticky = new Map([['root', 1330]])
  const openOf = (width: number, doc: boolean) => { const plan = planPanes({ width, panes: two, doc, sticky }); return two.filter((p) => !plan.collapsed.has(p.key)).map((p) => p.key) }
  assert.deepEqual(openOf(1330, true), ['posts'])
  assert.deepEqual(openOf(1400, true), ['root', 'posts'])
  assert.deepEqual(openOf(1330, false), ['root', 'posts']) // without a document the rule does not apply
})

test('a docked plugin panel raises the target', () => {
  const plan = planPanes({ width: 1506, panes, doc: true, extra: 320 })
  assert.ok(plan.flex >= EDITOR_KEEP + 320)
  assert.ok(plan.flex >= EDITOR_TARGET || open(plan).length === 0)
})

test('no document open: the placeholder needs 320 px', () => {
  assert.deepEqual(open(planPanes({ width: 932, panes, doc: false })), ['posts'])
})

test('very deep paths fold the oldest strips into one, then show one pane at a time', () => {
  const deep = Array.from({ length: 10 }, (_, i) => ({ key: `p${i}`, width: 264 }))
  const plan = planPanes({ width: 800, panes: deep, doc: true })
  assert.equal(plan.mode, 'columns')
  assert.ok(plan.hidden.length > 0)
  assert.ok(plan.flex >= EDITOR_MIN)
  assert.deepEqual(plan.hidden, deep.slice(0, plan.hidden.length).map((p) => p.key)) // the oldest ones
  // Picking a folded pane from the "more" strip opens it: it narrows and more strips fold instead.
  const picked = planPanes({ width: 816, panes: deep, doc: true, expanded: 'p1' })
  assert.equal(picked.collapsed.has('p1'), false)
  assert.ok(picked.widths.p1 >= 200 && picked.flex >= EDITOR_MIN, JSON.stringify(picked))
  assert.equal(picked.hidden.includes('p1'), false)
  assert.equal(planPanes({ width: 500, panes: deep, doc: true }).mode, 'single')
  assert.equal(planPanes({ width: 0, panes: deep, doc: true }).mode, 'columns') // not measured yet
})

test('0.54: a focused column (a Notion-style pages home) collapses every older pane, except the one expanded', () => {
  const two = [{ key: 'root', width: 264 }]
  // Even on a wide desk with room to spare, and with no document open (the database).
  const plan = planPanes({ width: 2352, panes: two, doc: false, focus: true })
  assert.deepEqual([...plan.collapsed], ['root'])
  assert.equal(plan.auto.size, 0, 'not remembered as a collapse for lack of room')
  assert.equal(plan.flex, 2352 - PANE_STRIP)
  // The user expanded it (the Content back link or the strip): it stays open.
  assert.deepEqual([...planPanes({ width: 2352, panes: two, doc: true, focus: true, expanded: 'root' }).collapsed], [])
  // Before the desk is measured too, so the first paint does not shift.
  assert.deepEqual([...planPanes({ width: 0, panes: two, doc: false, focus: true }).collapsed], ['root'])
  // Without focus the same desk keeps it open.
  assert.deepEqual([...planPanes({ width: 2352, panes: two, doc: false }).collapsed], [])
})

test('TES-793: folded structure panes share one strip at the left edge, and none while one of them is open', () => {
  const fold = new Set(['root', 'collections'])
  const wide = [{ key: 'root', width: 264 }, { key: 'collections', width: 264 }, { key: 'posts', width: 400 }]
  // A wide list: both structure panes fold; the strip shows the nearest one and takes its width.
  const folded = planPanes({ width: 1200, panes: wide, doc: false, fold })
  assert.deepEqual(folded.folded, ['root', 'collections'])
  assert.equal(folded.foldStrip, 'collections')
  assert.equal(folded.flex, 1200 - 400 - PANE_STRIP)
  // The strip opens Content collections: no strip now (its Collapse folds it back), so a second click cannot swap it for Content.
  const shown = planPanes({ width: 1200, panes: wide, doc: false, fold, expanded: 'collections' })
  assert.deepEqual(shown.folded, ['root'])
  assert.equal(shown.foldStrip, null)
  assert.equal(shown.flex, 1200 - 400 - 264)
  // Nothing folded: no strip.
  assert.equal(planPanes({ width: 1200, panes: wide, doc: false }).foldStrip, null)
})
