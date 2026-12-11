// TES-779: the list header's view in the URL (admin/src/lib/list-view.ts): every list screen reads and writes its search
// and filter dimensions with these helpers, so a reload or a shared link shows the same view.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeFilterCount, clearListView, dimParams, displayChanged, drillDim, groupRows, listViewQuery, readDims, readDisplay, readListView, splitValues, viewLink, writeDisplay, writeListView, type ListDisplaySpec, type ListViewSpec } from '../admin/src/lib/list-view.ts'

const SPEC = {
  dims: [
    { id: 'status', label: 'Status', hint: 'Where it is', single: true },
    { id: 'source', label: 'Source', hint: 'What sent it' },
    { id: 'via', label: 'Via', hint: 'How', exclude: true },
  ],
} satisfies ListViewSpec

const P = (s: string) => new URLSearchParams(s)

test('values split on commas, trimmed, without empties or repeats', () => {
  assert.deepEqual(splitValues('a, b,a,,c '), ['a', 'b', 'c'])
  assert.deepEqual(splitValues(''), [])
  assert.deepEqual(splitValues(null), [])
})

test('reading: the search, list values, one value for a single dimension, not. only where a dimension allows it', () => {
  const v = readListView(P('q=+hello+&status=sent,failed&source=forms,auth&not.source=x&via=mcp&not.via=api,mcp&other=1'), SPEC)
  assert.equal(v.q, 'hello')
  assert.deepEqual(v.dims, {
    status: { in: ['sent'], not: [] },
    source: { in: ['forms', 'auth'], not: [] },
    via: { in: ['mcp'], not: ['api'] },
  })
  assert.deepEqual(readListView(P(''), SPEC), { q: '', dims: {} })
  assert.deepEqual(readListView(P('not.via=api'), SPEC).dims, { via: { in: [], not: ['api'] } })
})

test('the search parameter can be renamed or left out', () => {
  assert.equal(readListView(P('search=x&q=y'), { ...SPEC, search: 'search' }).q, 'x')
  assert.equal(readListView(P('q=y'), { ...SPEC, search: null }).q, '')
})

test('writing: set and clear the search and dimensions, keep other parameters, back to page 1', () => {
  const n = writeListView(P('sort=title&order=asc&page=3&pageSize=100&scope=instance'), { q: ' news ', dims: { source: { in: ['forms'], not: ['x'] }, via: { in: [], not: ['api'] } } }, SPEC)
  assert.equal(n.get('q'), 'news')
  assert.equal(n.get('source'), 'forms')
  assert.equal(n.has('not.source'), false, 'a dimension without exclusion never writes not.')
  assert.equal(n.get('not.via'), 'api')
  assert.equal(n.get('page'), null, 'a filter change returns to page 1')
  assert.equal(n.get('sort'), 'title')
  assert.equal(n.get('order'), 'asc')
  assert.equal(n.get('pageSize'), '100')
  assert.equal(n.get('scope'), 'instance')
  const cleared = writeListView(n, { q: '', dims: { source: null, via: null } }, SPEC)
  assert.equal(cleared.toString(), 'sort=title&order=asc&pageSize=100&scope=instance')
})

test('writing a single dimension keeps one value; an unknown dimension is ignored; no change keeps the page', () => {
  assert.equal(writeListView(P(''), { dims: { status: { in: ['a', 'b'], not: ['c'] } } }, SPEC).toString(), 'status=a')
  assert.equal(writeListView(P('page=2'), { dims: { nope: { in: ['a'], not: [] } } }, SPEC).toString(), 'page=2')
  assert.equal(writeListView(P('q=x&page=2'), { q: 'x' }, SPEC).toString(), 'q=x&page=2')
})

test('a URL written and read again gives the same view', () => {
  const view = { q: 'hello world', dims: { status: { in: ['failed'], not: [] }, source: { in: ['forms', 'auth'], not: [] }, via: { in: ['mcp'], not: ['api'] } } }
  const params = writeListView(P(''), view, SPEC)
  assert.deepEqual(readListView(P(params.toString()), SPEC), view)
})

test('clearing removes the search and every dimension, nothing else', () => {
  assert.equal(clearListView(P('q=x&status=a&source=b&via=c&not.via=d&sort=time&page=2&live=1'), SPEC).toString(), 'sort=time&live=1')
})

test('the API query and the count of active filters', () => {
  const state = readListView(P('q=x&source=a,b&not.via=c'), SPEC)
  assert.deepEqual(listViewQuery(state, SPEC), { source: 'a,b', 'not.via': 'c', q: 'x' })
  assert.deepEqual(listViewQuery(state, { ...SPEC, search: 'search' }), { source: 'a,b', 'not.via': 'c', search: 'x' })
  assert.equal(activeFilterCount(state), 3)
  assert.equal(activeFilterCount({ q: '', dims: {} }), 0)
  assert.deepEqual(dimParams({ a: { in: [], not: [] }, b: undefined }), {})
})

test('readDims reads only the dimensions given (the analytics, activity and security filters use it too)', () => {
  assert.deepEqual(readDims(P('a=1&not.a=2&b=3'), [{ id: 'a', exclude: true }]), { a: { in: ['1'], not: ['2'] } })
  assert.deepEqual(readDims(P('a=1&not.a=1'), [{ id: 'a', exclude: true }]), { a: { in: ['1'], not: [] } }, 'a value is never both shown and left out')
})

test('drill: show only a value, or leave it out', () => {
  assert.deepEqual(drillDim(undefined, 'a'), { in: ['a'], not: [] })
  assert.deepEqual(drillDim({ in: ['a', 'b'], not: ['c'] }, 'c'), { in: ['c'], not: [] })
  assert.deepEqual(drillDim({ in: ['a', 'b'], not: [] }, 'a', true), { in: ['b'], not: ['a'] })
})

test('the link to a view keeps the filters, search and sort, not the page or a dialog', () => {
  assert.equal(viewLink('https://cms.test/admin/p/x/trash?q=a&type=post&sort=title&order=asc&page=4'), 'https://cms.test/admin/p/x/trash?q=a&type=post&sort=title&order=asc')
  assert.equal(viewLink('https://cms.test/admin/media?kind=image&asset=img-1', ['asset']), 'https://cms.test/admin/media?kind=image')
  assert.equal(viewLink('https://cms.test/admin/tasks'), 'https://cms.test/admin/tasks')
})

// TES-797: Display's Group by and the shown properties, in the URL like the sort.
const DISPLAY = {
  groups: [{ id: 'status', label: 'Status' }, { id: 'form', label: 'Form' }],
  properties: [{ id: 'status', label: 'Status' }, { id: 'assignee', label: 'Assignee' }, { id: 'page', label: 'Page', hidden: true }],
} satisfies ListDisplaySpec

test('display: the grouping and the shown properties read from and write to the URL; the default leaves no trace', () => {
  assert.deepEqual(readDisplay(P(''), DISPLAY), { group: null, shown: ['status', 'assignee'] })
  assert.deepEqual(readDisplay(P('group=form&props=page,status,nope'), DISPLAY), { group: 'form', shown: ['status', 'page'] }, 'the spec\'s order; unknown ids dropped')
  assert.deepEqual(readDisplay(P('group=nope&props='), DISPLAY), { group: null, shown: [] }, 'an unknown grouping is none; an empty props shows none')
  assert.equal(writeDisplay(P('q=a&page=3'), { group: 'status' }, DISPLAY).toString(), 'q=a&page=3&group=status', 'the page stays')
  assert.equal(writeDisplay(P('group=status'), { group: null }, DISPLAY).toString(), '')
  assert.equal(writeDisplay(P(''), { shown: ['assignee', 'page'] }, DISPLAY).toString(), 'props=assignee%2Cpage')
  assert.equal(writeDisplay(P('props=page'), { shown: ['assignee', 'status'] }, DISPLAY).toString(), '', 'back to the default: no props')
  assert.equal(displayChanged(P('sort=x'), DISPLAY), false)
  assert.equal(displayChanged(P('props='), DISPLAY), true)
  assert.equal(displayChanged(P('group=form'), DISPLAY), true)
})

test('display: rows group in the order each group first appears and keep their order inside it', () => {
  const rows = [{ id: 1, s: 'b' }, { id: 2, s: 'a' }, { id: 3, s: 'b' }, { id: 4, s: 'c' }, { id: 5, s: 'a' }]
  const g = groupRows(rows, (r) => r.s)
  assert.deepEqual(g.groups.map((x) => [x.key, x.rows.map((r) => r.id)]), [['b', [1, 3]], ['a', [2, 5]], ['c', [4]]])
  assert.deepEqual(g.rows.map((r) => r.id), [1, 3, 2, 5, 4])
})
