// TES-792, TES-793, TES-794, TES-822: how the Content screens behave (admin/src/lib/content-screens.ts), the same in
// both looks: the structure folds, a type list opens wide, the list's view is in the URL and the editor's panels sit in
// one menu. The e2e spec content-screens.spec.ts checks the same in a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTENT_LIST_PARAMS, deletedVersions, deskPlan, editorPanels, formatSort, keepListParams, parseFilter, parseSort, readContentList, stepTo, writeContentList, type DeskPlanInput } from '../admin/src/lib/content-screens.ts'
import { planPanes, PANE_STRIP } from '../admin/src/screens/desk/paneLayout.ts'

const desk = (x: Partial<DeskPlanInput>): DeskPlanInput => ({ wide: true, viewsList: false, docList: false, docOpen: false, ...x })

test('the desk: no empty column, a type list opens wide until a document opens, the structure folds', () => {
  // TES-883: the root or a folder, no list open.
  assert.deepEqual(deskPlan(desk({})), { recent: true, wideList: false, fold: false, wideCrumb: false })
  assert.deepEqual(deskPlan(desk({ viewsList: true, docList: true })), { recent: false, wideList: true, fold: true, wideCrumb: false })
  // A document opens: the list goes back to its pane beside the editor; the structure stays folded, and (TES-803) the
  // list's crumb opens it wide again.
  assert.deepEqual(deskPlan(desk({ viewsList: true, docList: true, docOpen: true })), { recent: false, wideList: false, fold: true, wideCrumb: true })
  // A list of several types, a page tree or a taxonomy is a pane with its recent edits beside it; its structure folds
  // the same way. It has no wide view, so no wide crumb.
  assert.deepEqual(deskPlan(desk({ docList: true })), { recent: true, wideList: false, fold: true, wideCrumb: false })
  assert.deepEqual(deskPlan(desk({ docList: true, docOpen: true })), { recent: false, wideList: false, fold: true, wideCrumb: false })
  // Phones keep one pane at a time.
  assert.deepEqual(deskPlan(desk({ wide: false, viewsList: true })), { recent: false, wideList: false, fold: false, wideCrumb: false })
  assert.equal(deskPlan(desk({ wide: false, viewsList: true, docOpen: true })).wideCrumb, false)
})

test('TES-883: the next document of a list, also after the open one left it', () => {
  const ids = ['a', 'b', 'c']
  assert.equal(stepTo(ids, 'a', 1), 'b')
  assert.equal(stepTo(ids, 'a', -1), 'a')
  assert.equal(stepTo(ids, 'c', 1), 'c')
  assert.equal(stepTo(ids, null, 1), 'a')
  assert.equal(stepTo(ids, null, -1), 'c')
  // It stood second (index 1) and left the list: J opens what took its place, K the one before.
  assert.equal(stepTo(ids, 'gone', 1, 1), 'b')
  assert.equal(stepTo(ids, 'gone', -1, 1), 'a')
  assert.equal(stepTo(ids, 'gone', -1, 0), 'a')
  assert.equal(stepTo([], 'gone', 1, 0), undefined)
})

test('folded panes share one strip: the way back to them, and a strip for the list only when it does not fit', () => {
  const panes = [{ key: 'root', width: 264 }, { key: 'collections', width: 264 }, { key: 'posts', width: 340 }]
  const fold = new Set(['root', 'collections'])
  // 1280 px: without folding the structure would be two strips; folded, they share one and the editor gets the rest.
  const strips = planPanes({ width: 1072, panes, doc: true })
  const folded = planPanes({ width: 1072, panes, doc: true, fold })
  assert.deepEqual(strips.collapsed, new Set(['root', 'collections']))
  assert.deepEqual(folded.folded, ['root', 'collections'])
  assert.equal(folded.flex, strips.flex + PANE_STRIP)
  assert.equal(folded.foldStrip, 'collections')
  assert.ok(!folded.collapsed.has('posts'))
  // A crumb opens a folded pane (`expanded`): it shows as a pane, the other stays folded.
  const shown = planPanes({ width: 1072, panes, doc: true, fold, expanded: 'collections' })
  assert.deepEqual(shown.folded, ['root'])
  assert.ok(!shown.collapsed.has('collections'))
  // Too narrow for the list too: the list becomes the one strip.
  const narrow = planPanes({ width: 900, panes, doc: true, fold })
  assert.deepEqual([...narrow.collapsed].filter((k) => !narrow.folded.includes(k)), ['posts'])
  // A wide list (a focused column): the structure folds into the one strip left of it.
  const wide = planPanes({ width: 1072, panes: panes.slice(0, 2), doc: false, focus: true, fold })
  assert.deepEqual(wide.folded, ['root', 'collections'])
  assert.equal(wide.flex, 1072 - PANE_STRIP)
  assert.equal(wide.foldStrip, 'collections')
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

test('the editor header: the panels go into one menu; release and validation come back when they have something to say', () => {
  const quiet = editorPanels({ inRelease: false, issues: 0, sites: true })
  assert.deepEqual(quiet.header, [])
  assert.deepEqual(quiet.menu, ['history', 'references', 'validation', 'release', 'plugins', 'sites', 'inspect'])
  const busy = editorPanels({ inRelease: true, issues: 3, sites: false })
  assert.deepEqual(busy.header, ['release', 'validation'])
  assert.deepEqual(busy.menu, ['history', 'references', 'plugins', 'inspect'])
})

test('TES-872: the delete dialog names only the versions the document has', () => {
  assert.equal(deletedVersions('draft'), 'The draft is deleted (it was never published).')
  assert.equal(deletedVersions('changed'), 'Both the draft and the published version are deleted.')
  assert.equal(deletedVersions('published'), 'The published version is deleted.')
  assert.equal(deletedVersions(undefined), 'Both the draft and the published version are deleted.')
})
