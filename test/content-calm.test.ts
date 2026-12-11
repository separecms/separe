// TES-792, TES-793, TES-794: the Content screens in the Calm look (admin/src/lib/content-calm.ts). Classic answers what
// the screens did before; Calm folds the structure, opens a type list wide, keeps the list's view in the URL and moves
// the editor's panels into one menu. The e2e spec content-calm.spec.ts checks the same in a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTENT_LIST_PARAMS, deskPlan, editorPanels, formatSort, keepListParams, parseFilter, parseSort, readContentList, writeContentList, type DeskPlanInput } from '../admin/src/lib/content-calm.ts'
import { planPanes, PANE_STRIP } from '../admin/src/screens/desk/paneLayout.ts'

const desk = (x: Partial<DeskPlanInput>): DeskPlanInput => ({ calm: false, wide: true, atRoot: false, viewsList: false, docList: false, docOpen: false, full: null, ...x })

test('Classic: the desk is as it was (full width only with ?full=1, no recent pane, nothing folded)', () => {
  assert.deepEqual(deskPlan(desk({ atRoot: true })), { recent: false, wideList: false, fold: false, wideCrumb: false })
  assert.deepEqual(deskPlan(desk({ viewsList: true, docList: true })), { recent: false, wideList: false, fold: false, wideCrumb: false })
  // TES-803: Classic keeps the pane's Open full width button; its crumb stays a plain link.
  assert.equal(deskPlan(desk({ viewsList: true, docList: true, docOpen: true })).wideCrumb, false)
  assert.equal(deskPlan(desk({ viewsList: true, full: '1' })).wideList, true)
  assert.equal(deskPlan(desk({ viewsList: true, full: '1', docOpen: true })).wideList, false)
  assert.equal(deskPlan(desk({ viewsList: true, full: '1', wide: false })).wideList, false)
})

test('Calm: the root shows recent work, a type list opens wide until a document opens, the structure folds', () => {
  assert.deepEqual(deskPlan(desk({ calm: true, atRoot: true })), { recent: true, wideList: false, fold: false, wideCrumb: false })
  assert.deepEqual(deskPlan(desk({ calm: true, viewsList: true, docList: true })), { recent: false, wideList: true, fold: true, wideCrumb: false })
  // A document opens: the list goes back to its pane beside the editor; the structure stays folded, and (TES-803) the
  // list's crumb opens it wide again in place of the pane's Open full width button.
  assert.deepEqual(deskPlan(desk({ calm: true, viewsList: true, docList: true, docOpen: true })), { recent: false, wideList: false, fold: true, wideCrumb: true })
  // A list of several types is a pane in both looks; its structure folds in Calm. It has no wide view, so no wide crumb.
  assert.deepEqual(deskPlan(desk({ calm: true, docList: true })), { recent: false, wideList: false, fold: true, wideCrumb: false })
  assert.equal(deskPlan(desk({ calm: true, docList: true, docOpen: true })).wideCrumb, false)
  // `full` means nothing in Calm.
  assert.equal(deskPlan(desk({ calm: true, viewsList: true, full: '0' })).wideList, true)
  // Phones keep one pane at a time.
  assert.deepEqual(deskPlan(desk({ calm: true, wide: false, atRoot: true, viewsList: true })), { recent: false, wideList: false, fold: false, wideCrumb: false })
  assert.equal(deskPlan(desk({ calm: true, wide: false, viewsList: true, docOpen: true })).wideCrumb, false)
})

test('folded panes take no room: no strip while the panes fit, a strip only for the list that does not', () => {
  const panes = [{ key: 'root', width: 264 }, { key: 'collections', width: 264 }, { key: 'posts', width: 340 }]
  const fold = new Set(['root', 'collections'])
  // 1280 px: Classic shows two strips, the list and the editor; Calm folds the structure and the editor gets the strips' room.
  const classic = planPanes({ width: 1072, panes, doc: true })
  const calm = planPanes({ width: 1072, panes, doc: true, fold })
  assert.deepEqual(classic.collapsed, new Set(['root', 'collections']))
  assert.deepEqual(calm.folded, ['root', 'collections'])
  assert.equal(calm.flex, classic.flex + 2 * PANE_STRIP)
  assert.ok(!calm.collapsed.has('posts'))
  // A crumb opens a folded pane (`expanded`): it shows as a pane, the other stays folded.
  const shown = planPanes({ width: 1072, panes, doc: true, fold, expanded: 'collections' })
  assert.deepEqual(shown.folded, ['root'])
  assert.ok(!shown.collapsed.has('collections'))
  // Too narrow for the list too: the list becomes the one strip.
  const narrow = planPanes({ width: 900, panes, doc: true, fold })
  assert.deepEqual([...narrow.collapsed].filter((k) => !narrow.folded.includes(k)), ['posts'])
  // A wide list (a focused column): the structure folds, nothing shows left of it.
  const wide = planPanes({ width: 1072, panes: panes.slice(0, 2), doc: false, focus: true, fold })
  assert.deepEqual(wide.folded, ['root', 'collections'])
  assert.equal(wide.flex, 1072)
})

const P = (s: string) => new URLSearchParams(s)

test('the list URL: search, language, visibility, sort and the view filters; bad values are ignored', () => {
  const v = readContentList(P('q=+news+&language=de&visibility=private&sort=_updatedAt:desc,title&filter=' + encodeURIComponent('[{"field":"category","op":"==","value":"guides"},{"any":[{"field":"a","op":"defined"}]}]')))
  assert.equal(v.q, 'news')
  assert.equal(v.language, 'de')
  assert.equal(v.visibility, 'private')
  assert.deepEqual(v.sort, [{ field: '_updatedAt', dir: 'desc' }, { field: 'title', dir: 'asc' }])
  assert.deepEqual(v.filter, [{ field: 'category', op: '==', value: 'guides' }, { any: [{ field: 'a', op: 'defined' }] }])
  const bad = readContentList(P('visibility=secret&sort=title:sideways&filter=%7Bnot-json'))
  assert.deepEqual(bad, { q: '', language: null, visibility: null, sort: null, filter: null })
  assert.equal(parseSort('a b:asc'), null)
  assert.equal(parseFilter('[{"op":"=="}]'), null)
  assert.equal(parseFilter('[{"any":[]}]'), null)
  assert.equal(formatSort([{ field: 'title', dir: 'asc' }, { field: '_createdAt', dir: 'desc' }]), 'title:asc,_createdAt:desc')
})

test('writing the list URL keeps the rest; empty values and "all" remove a parameter', () => {
  const n = writeContentList(P('view=post-table&date=publishedAt:last_30_days&q=old'), { q: 'new', language: 'all', visibility: 'public', sort: [{ field: 'title', dir: 'asc' }], filter: [{ field: 'x', op: 'defined' }] })
  assert.equal(n.get('view'), 'post-table')
  assert.equal(n.get('date'), 'publishedAt:last_30_days')
  assert.equal(n.get('q'), 'new')
  assert.equal(n.has('language'), false)
  assert.equal(n.get('visibility'), 'public')
  assert.equal(n.get('sort'), 'title:asc')
  assert.deepEqual(readContentList(n).filter, [{ field: 'x', op: 'defined' }])
  const cleared = writeContentList(n, { q: '', visibility: null, sort: null, filter: null })
  assert.equal(cleared.toString(), 'view=post-table&date=publishedAt%3Alast_30_days')
  // A key the patch does not name is not touched.
  assert.equal(writeContentList(P('q=a&sort=title:asc'), { q: null }).get('sort'), 'title:asc')
})

test('row links and the wide list keep the list view; parameters of the link win', () => {
  const params = P('view=post-cards&q=alt&sort=title:asc&write=body&history=1')
  assert.equal(keepListParams('/p/x/content/posts/abc', params), '/p/x/content/posts/abc?view=post-cards&q=alt&sort=title%3Aasc')
  assert.equal(keepListParams('/p/x/content/posts?view=other', params), '/p/x/content/posts?view=other&q=alt&sort=title%3Aasc')
  assert.equal(keepListParams('/p/x/content/posts', P('')), '/p/x/content/posts')
  assert.equal(keepListParams('/p/x/content/posts', params, ['view']), '/p/x/content/posts?view=post-cards')
  assert.ok(CONTENT_LIST_PARAMS.includes('filter'))
})

test('Classic editor header: every panel is a button; a phone keeps them in the footer menu', () => {
  assert.deepEqual(editorPanels({ calm: false, phone: false, inRelease: false, issues: 0, sites: true }), {
    header: ['sites', 'release', 'validation', 'history', 'references', 'plugins'], menu: [], footer: ['inspect'],
  })
  assert.deepEqual(editorPanels({ calm: false, phone: true, inRelease: true, issues: 2, sites: false }), {
    header: ['plugins'], menu: [], footer: ['release', 'validation', 'history', 'references', 'inspect'],
  })
})

test('Calm editor header: the panels go into one menu; release and validation come back when they have something to say', () => {
  const quiet = editorPanels({ calm: true, phone: false, inRelease: false, issues: 0, sites: true })
  assert.deepEqual(quiet.header, [])
  assert.deepEqual(quiet.menu, ['history', 'references', 'validation', 'release', 'plugins', 'sites', 'inspect'])
  assert.deepEqual(quiet.footer, []) // the footer's ⋯ keeps the publishing actions only
  const busy = editorPanels({ calm: true, phone: false, inRelease: true, issues: 3, sites: false })
  assert.deepEqual(busy.header, ['release', 'validation'])
  assert.deepEqual(busy.menu, ['history', 'references', 'plugins', 'inspect'])
  // The phone width changes nothing in Calm: the menu works at any width.
  assert.deepEqual(editorPanels({ calm: true, phone: true, inRelease: true, issues: 3, sites: false }), busy)
})
