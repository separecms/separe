// 0.54 (N, TES-448): saved database views. Runs against a realistic dataset (36 pages in a nested tree, published,
// draft-only and changed pages, schema fields of every kind and per-document properties) and checks every filter
// operator against the same data filtered in JavaScript, sorting, paging, boards (groups, counts, one column),
// drafts vs published, the store (create, replace, positions, dry runs, delete, limits), every view_invalid path,
// default views, warnings for views a schema change broke, and access: dataset scopes, type scopes (read and write),
// private types for anonymous, write-only and ungranted tokens, plus the MCP tools (happy path, denial, annotations).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'
import { SavedViewStore, datasetScope } from '../src/views/store.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
// TES-517: saved views are /v1/views/documents; the paths below are written relative to the dataset (documentViewsUrl).
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
const V = (ds = 'production') => `/v1/projects/${h.pid}/datasets/${ds}/views`
const P = `/p/${h.pid}/v1`

const body = { name: 'body', type: 'array', of: [{ type: 'block' }] }
const TYPES = [
  { name: 'person', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'bio', type: 'text' }] },
  { name: 'note', type: 'document', tree: { maxDepth: 6 },
    editor: { mode: 'document', properties: ['status', 'priority', 'due', 'done', 'tags', 'author', 'related'], icon: true, cover: true },
    fields: [
      { name: 'title', type: 'string' },
      { name: 'status', type: 'string', options: { list: [{ value: 'todo', title: 'To do' }, { value: 'doing', title: 'Doing' }, { value: 'done', title: 'Done' }] } },
      { name: 'priority', type: 'number' }, { name: 'due', type: 'date' }, { name: 'done', type: 'boolean' },
      { name: 'tags', type: 'array', of: [{ type: 'string' }] },
      { name: 'author', type: 'reference', to: [{ type: 'person' }] },
      { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'note' }] }] },
      { name: 'seo', type: 'object', fields: [{ name: 'title', type: 'string' }] },
      { name: 'slug', type: 'slug' },
      // Fields only some pages fill in (TES-650: a page's properties are always fields of its type).
      { name: 'owner', type: 'string' }, { name: 'effort', type: 'number' },
      { name: 'area', type: 'string', options: { list: ['Web', 'API', 'Ops'] } }, { name: 'labels', type: 'array', of: [{ type: 'string' }] },
      body,
    ] },
  { name: 'faq', type: 'document', fields: [{ name: 'question', type: 'string', localized: true }, { name: 'rank', type: 'number' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'featured', type: 'boolean' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'stage', type: 'string', options: { list: ['new', 'won'] } }] },
]

// ------------------------------------------------------------------------------------------------ data

interface Page { id: string; title: string; status: string; priority: number; due: string; done: boolean; tags: string[]; author: string; related: string[]; parent: string | null
  owner?: string; effort?: number; area?: string; labels?: string[]; published: boolean; draft: boolean }
const N = 36
const pages: Page[] = Array.from({ length: N }, (_, k) => {
  const i = k + 1
  return {
    id: `n${String(i).padStart(2, '0')}`, title: `Page ${String(i).padStart(2, '0')} ${['alpha', 'beta', 'gamma'][i % 3]}`, status: ['todo', 'doing', 'done'][i % 3], priority: i % 5,
    due: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, done: i % 4 === 0, tags: i % 2 ? ['web'] : ['api', 'web'], author: `p${i % 3}`,
    related: i > 1 ? [`n${String(i - 1).padStart(2, '0')}`] : [], parent: i <= 6 ? null : `n${String(Math.ceil(i / 6) - 1).padStart(2, '0')}`,
    ...(i % 5 === 0 ? {} : { owner: ['Ana', 'Ben', 'Cy'][i % 3], effort: i, area: i % 2 ? 'Web' : 'API', labels: i % 3 ? ['x'] : ['x', 'y'] }),
    published: i <= 24, draft: i > 24 || (i >= 10 && i <= 12),
  }
})
const docOf = (p: Page, changed = false) => ({
  _type: 'note', title: changed ? `${p.title} (edited)` : p.title, icon: '📄', status: p.status, priority: p.priority, due: p.due, done: p.done, tags: p.tags,
  author: { _type: 'reference', _ref: p.author }, ...(p.related.length ? { related: p.related.map((r) => ({ _type: 'reference', _ref: r, _key: r })) } : {}),
  ...(p.parent ? { parent: { _type: 'reference', _ref: p.parent } } : {}), slug: { _type: 'slug', current: p.id },
  ...(p.owner ? { owner: p.owner, effort: p.effort, area: p.area, labels: p.labels } : {}),
})
const statusOf = (p: Page) => (p.published && p.draft ? 'changed' : p.draft ? 'draft' : 'published')

test('setup: schema and 36 pages (published, draft-only, changed) in a tree', async () => {
  const r = await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(r.status, 200, r.text)
  const mutations: unknown[] = [0, 1, 2].map((i) => ({ createOrReplace: { _id: `p${i}`, _type: 'person', title: `Person ${i}` } }))
  for (const p of pages) {
    if (p.published) mutations.push({ createOrReplace: { _id: p.id, ...docOf(p) } })
    if (p.draft) mutations.push({ createOrReplace: { _id: `drafts.${p.id}`, ...docOf(p, p.published) } })
  }
  for (const [i, q] of ['Zebra crossing?', 'Apple pie?', 'Mango?'].entries()) mutations.push({ createOrReplace: { _id: `faq${i}`, _type: 'faq', question: { en: q }, rank: i } })
  mutations.push({ createOrReplace: { _id: 'post1', _type: 'post', title: 'Post', featured: true } }, { createOrReplace: { _id: 'lead1', _type: 'lead', title: 'Lead', stage: 'new' } })
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(m.status, 200, m.text)
  assert.equal((await call('POST', `${P}/data/query/production`, { body: { query: 'count(*[_type == "note"])', perspective: 'drafts' } })).json.result, N)
})

// ------------------------------------------------------------------------------------------------ helpers

const rows = async (id: string, b: Record<string, unknown> = {}, opts: { token?: string; ds?: string } = {}) => call('POST', `${V(opts.ds)}/${id}/rows`, { token: opts.token, body: b })
/** Every row of an unsaved table view with this filter (all pages, 200 per page). */
async function ids(filter: unknown[], extra: Record<string, unknown> = {}): Promise<string[]> {
  const r = await rows('default.note.table', { limit: 200, view: { name: 'Q', kind: 'table', filter, sort: [{ field: '_id', dir: 'asc' }], ...extra } })
  assert.equal(r.status, 200, r.text)
  return r.json.rows.map((x: { _id: string }) => x._id)
}
const expect = (pred: (p: Page) => boolean) => pages.filter(pred).map((p) => p.id).sort()

// ------------------------------------------------------------------------------------------------ default views, list

test('list: default views of a type without saved views (Table; Board when groupable), unknown and unreadable types', async () => {
  const r = await call('GET', `${V()}?type=note`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.views.map((v: any) => [v.id, v.name, v.kind, v.groupBy ?? null, v.default]), [['default.note.table', 'Table', 'table', null, true], ['default.note.board', 'Board', 'board', 'status', true]])
  assert.deepEqual(r.json.views[0].columns, ['_status', 'status', 'priority', 'due', 'done', 'tags', 'author', 'related'])
  assert.deepEqual(r.json.views[0].sort, [{ field: '_updatedAt', dir: 'desc' }])
  assert.ok(!r.json.views[1].columns.includes('status'), 'the board does not repeat its group as a column')
  // A boolean is groupable too; a type with nothing groupable gets only a table.
  assert.deepEqual((await call('GET', `${V()}?type=post`)).json.views.map((v: any) => [v.id, v.groupBy ?? null]), [['default.post.table', null], ['default.post.board', 'featured']])
  assert.deepEqual((await call('GET', `${V()}?type=person`)).json.views.map((v: any) => v.id), ['default.person.table'])
  // Long texts are not default columns; a type with nothing else shows when it was edited.
  assert.deepEqual((await call('GET', `${V()}?type=post`)).json.views[0].columns, ['status', 'featured'])
  assert.deepEqual((await call('GET', `${V()}?type=person`)).json.views[0].columns, ['status', '_updatedAt'])
  const missing = await call('GET', `${V()}?type=nope`)
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'not_found')
  assert.match(missing.json.error.hint, /Document types you can read: .*note/)
  assert.equal((await call('GET', `${V()}?type=separe.imageAsset`)).status, 404, 'asset types have no views')
  // One view by id, and a default board that does not exist.
  assert.equal((await call('GET', `${V()}/default.note.board`)).json.view.groupBy, 'status')
  const noBoard = await call('GET', `${V()}/default.person.board`)
  assert.equal(noBoard.status, 404)
  assert.equal(noBoard.json.error.code, 'view_not_found')
  assert.match(noBoard.json.error.hint, /no groupable property/)
  assert.equal((await call('GET', `${V()}/nothing-here`)).json.error.code, 'view_not_found')
  assert.equal((await call('GET', `${V('staging')}?type=note`)).status, 404, 'unknown dataset')
})

// ------------------------------------------------------------------------------------------------ rows: filters

test('rows: every filter operator matches the same filter in JavaScript', async () => {
  assert.deepEqual(await ids([]), expect(() => true))
  assert.deepEqual(await ids([{ field: 'status', op: '==', value: 'done' }]), expect((p) => p.status === 'done'))
  assert.deepEqual(await ids([{ field: 'status', op: '!=', value: 'done' }]), expect((p) => p.status !== 'done'))
  assert.deepEqual(await ids([{ field: 'priority', op: '<', value: 2 }]), expect((p) => p.priority < 2))
  assert.deepEqual(await ids([{ field: 'priority', op: '<=', value: '2' }]), expect((p) => p.priority <= 2), 'numeric strings are numbers')
  assert.deepEqual(await ids([{ field: 'priority', op: '>', value: 3 }]), expect((p) => p.priority > 3))
  assert.deepEqual(await ids([{ field: 'priority', op: '>=', value: 3 }]), expect((p) => p.priority >= 3))
  assert.deepEqual(await ids([{ field: 'due', op: '>=', value: '2026-11-20' }]), expect((p) => p.due >= '2026-11-20'))
  assert.deepEqual(await ids([{ field: 'due', op: '<', value: '2026-11-05' }]), expect((p) => p.due < '2026-11-05'))
  assert.deepEqual(await ids([{ field: 'title', op: 'match', value: 'gamma' }]), expect((p) => p.title.includes('gamma')))
  assert.deepEqual(await ids([{ field: 'done', op: 'true' }]), expect((p) => p.done))
  assert.deepEqual(await ids([{ field: 'done', op: 'false' }]), expect((p) => !p.done))
  assert.deepEqual(await ids([{ field: 'tags', op: 'in', value: 'api' }]), expect((p) => p.tags.includes('api')))
  assert.deepEqual(await ids([{ field: 'author', op: '==', value: 'p1' }]), expect((p) => p.author === 'p1'))
  assert.deepEqual(await ids([{ field: 'author', op: '!=', value: 'p1' }]), expect((p) => p.author !== 'p1'))
  assert.deepEqual(await ids([{ field: 'related', op: 'in', value: 'n05' }]), expect((p) => p.related.includes('n05')))
  assert.deepEqual(await ids([{ field: 'related', op: '!defined' }]), expect((p) => !p.related.length))
  assert.deepEqual(await ids([{ field: 'related', op: 'defined' }]), expect((p) => p.related.length > 0))
  assert.deepEqual(await ids([{ field: 'parent', op: '!defined' }]), expect((p) => !p.parent), 'top-level pages of the tree')
  assert.deepEqual(await ids([{ field: 'parent', op: '==', value: 'n02' }]), expect((p) => p.parent === 'n02'), 'children of a page')
  assert.deepEqual(await ids([{ field: 'slug', op: '==', value: 'n07' }]), ['n07'], 'a slug compares its current value')
  assert.deepEqual(await ids([{ field: 'seo.title', op: 'defined' }]), [], 'a nested path')
  assert.deepEqual(await ids([{ field: '_id', op: '==', value: 'n03' }]), ['n03'])
  // AND of several filters.
  assert.deepEqual(await ids([{ field: 'status', op: '==', value: 'todo' }, { field: 'priority', op: '>=', value: 2 }, { field: 'tags', op: 'in', value: 'web' }]),
    expect((p) => p.status === 'todo' && p.priority >= 2 && p.tags.includes('web')))
})

test('rows: filters on fields only some pages fill in (text, number, select, list, defined)', async () => {
  assert.deepEqual(await ids([{ field: 'owner', op: '==', value: 'Ana' }]), expect((p) => p.owner === 'Ana'))
  assert.deepEqual(await ids([{ field: 'owner', op: '!=', value: 'Ana' }]), expect((p) => p.owner !== 'Ana'))
  assert.deepEqual(await ids([{ field: 'effort', op: '>', value: 20 }]), expect((p) => (p.effort ?? -1) > 20))
  assert.deepEqual(await ids([{ field: 'effort', op: '<=', value: 4 }]), expect((p) => p.effort !== undefined && p.effort <= 4))
  assert.deepEqual(await ids([{ field: 'area', op: '==', value: 'API' }]), expect((p) => p.area === 'API'))
  assert.deepEqual(await ids([{ field: 'labels', op: 'in', value: 'y' }]), expect((p) => !!p.labels?.includes('y')))
  assert.deepEqual(await ids([{ field: 'owner', op: 'match', value: 'Be*' }]), expect((p) => p.owner === 'Ben'))
  assert.deepEqual(await ids([{ field: 'owner', op: '!defined' }]), expect((p) => !p.owner))
  assert.deepEqual(await ids([{ field: 'owner', op: 'defined' }]), expect((p) => !!p.owner))
})

test('rows: the publication status (status when the type has its own status field: _status), drafts vs published', async () => {
  assert.deepEqual(await ids([{ field: '_status', op: '==', value: 'draft' }]), expect((p) => statusOf(p) === 'draft'))
  assert.deepEqual(await ids([{ field: '_status', op: '==', value: 'changed' }]), expect((p) => statusOf(p) === 'changed'))
  assert.deepEqual(await ids([{ field: '_status', op: '!=', value: 'published' }]), expect((p) => p.draft))
  const all = (await rows('default.note.table', { limit: 200 })).json
  assert.equal(all.total, N)
  const byId = new Map(all.rows.map((r: any) => [r._id, r]))
  for (const p of pages) assert.equal((byId.get(p.id) as any).status, statusOf(p), p.id)
  assert.equal((byId.get('n10') as any).title, 'Page 10 beta (edited)', 'drafts show the latest edit')
  const pub = (await rows('default.note.table', { limit: 200, perspective: 'published' })).json
  assert.equal(pub.total, pages.filter((p) => p.published).length)
  assert.ok(pub.rows.every((r: any) => r.status === 'published'))
  assert.equal(pub.rows.find((r: any) => r._id === 'n10').title, 'Page 10 beta', 'published shows what is live')
  // A type without its own status field uses status for the publication status.
  const posts = await rows('default.post.table', { view: { name: 'P', filter: [{ field: 'status', op: '==', value: 'published' }] } })
  assert.deepEqual(posts.json.rows.map((r: any) => r._id), ['post1'])
  assert.equal((await rows('default.note.table', { perspective: 'raw' })).status, 400)
})

// ------------------------------------------------------------------------------------------------ rows: values, sort, paging

test('rows: localized fields filter and sort in the requested locale and return their locale map', async () => {
  const r = await rows('default.faq.table', { lang: 'en', view: { name: 'L', columns: ['question'], sort: [{ field: 'question', dir: 'asc' }], filter: [{ field: 'question', op: 'match', value: 'a*' }] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.rows.map((x: any) => x._id), ['faq1'])
  const all = await rows('default.faq.table', { view: { name: 'L', columns: ['question'], sort: [{ field: 'question', dir: 'asc' }] } })
  assert.deepEqual(all.json.rows.map((x: any) => x._id), ['faq1', 'faq2', 'faq0'])
  assert.deepEqual(all.json.rows[0].values.question, { en: 'Apple pie?' })
  assert.equal((await rows('default.faq.table', { lang: 3 })).status, 400)
})

test('rows: title, icon, column values as stored, localized and missing values', async () => {
  const r = await rows('default.note.table', { limit: 200, view: { name: 'V', columns: ['status', 'author', 'tags', 'owner', 'labels', 'seo.title', '_status', '_createdAt'], sort: [{ field: '_id', dir: 'asc' }] } })
  const n04 = r.json.rows.find((x: any) => x._id === 'n04')
  assert.deepEqual([n04.title, n04.icon], ['Page 04 beta', '📄'])
  assert.equal(n04.values.status, 'doing')
  assert.deepEqual(n04.values.author, { _type: 'reference', _ref: 'p1' })
  assert.deepEqual(n04.values.tags, ['api', 'web'])
  assert.equal(n04.values['owner'], 'Ben')
  assert.deepEqual(n04.values['labels'], ['x'])
  assert.equal(n04.values['seo.title'], null)
  assert.equal(n04.values._status, 'published')
  assert.equal(typeof n04.values._createdAt, 'string')
  assert.equal(r.json.rows.find((x: any) => x._id === 'n05').values['owner'], null, 'a page without the property')
  assert.deepEqual(Object.keys(n04.values), ['status', 'author', 'tags', 'owner', 'labels', 'seo.title', '_status', '_createdAt'])
})

test('rows: sorting by a field, a property, the title and several keys; stable ties', async () => {
  const order = async (sort: unknown[]) => (await rows('default.note.table', { limit: 200, view: { name: 'S', sort } })).json.rows.map((x: any) => x._id)
  const byPriority = [...pages].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id)).map((p) => p.id)
  assert.deepEqual(await order([{ field: 'priority', dir: 'asc' }]), byPriority)
  const byEffort = await order([{ field: 'effort', dir: 'desc' }])
  const withEffort = pages.filter((p) => p.effort !== undefined).sort((a, b) => b.effort! - a.effort!).map((p) => p.id)
  assert.deepEqual(byEffort.filter((id: string) => withEffort.includes(id)), withEffort)
  const titles = await order([{ field: 'title', dir: 'desc' }])
  assert.equal(titles[0], 'n36')
  const two = await order([{ field: 'status', dir: 'asc' }, { field: 'due', dir: 'desc' }])
  const exp = [...pages].sort((a, b) => a.status.localeCompare(b.status) || b.due.localeCompare(a.due) || a.id.localeCompare(b.id)).map((p) => p.id)
  assert.deepEqual(two, exp)
  // The default sort is newest first.
  const d = (await rows('default.note.table', { limit: 200 })).json.rows.map((x: any) => x._updatedAt)
  assert.deepEqual(d, [...d].sort().reverse())
})

test('rows: paging with the cursor covers every row once; limits and bad cursors are refused', async () => {
  const view = { name: 'P', sort: [{ field: 'due', dir: 'asc' }] }
  const seen: string[] = []
  let cursor: string | null = null
  let pagesRead = 0
  do {
    const r = await rows('default.note.table', { limit: 10, cursor, view })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.total, N)
    seen.push(...r.json.rows.map((x: any) => x._id))
    cursor = r.json.next
    pagesRead++
  } while (cursor)
  assert.equal(pagesRead, 4)
  const once = (await rows('default.note.table', { limit: 200, view })).json.rows.map((x: any) => x._id)
  assert.deepEqual(seen, once)
  for (const limit of [0, 201, 1.5]) assert.equal((await rows('default.note.table', { limit })).status, 400)
  const bad = await rows('default.note.table', { cursor: 'nope' })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /next value of the previous answer/)
  assert.equal((await rows('default.note.table', { cursor: 5 })).status, 400)
})

// ------------------------------------------------------------------------------------------------ nested (Sub-pages)

test('nested: rows follow the page tree, siblings sorted, filters keep ancestors, expand/collapse, paging over visible rows', async () => {
  const sort = [{ field: 'title', dir: 'asc' }]
  const view = { name: 'Tree', kind: 'table', nested: true, sort }
  const top = await rows('default.note.table', { limit: 200, view })
  assert.equal(top.status, 200, top.text)
  assert.equal(top.json.view.nested, true)
  assert.equal(top.json.total, N, 'total counts the matching pages')
  assert.deepEqual(top.json.rows.map((r: any) => [r._id, r.depth, r.parent, r.children, r.expanded]),
    [['n01', 0, null, 6, false], ['n02', 0, null, 6, false], ['n03', 0, null, 6, false], ['n04', 0, null, 6, false], ['n05', 0, null, 6, false], ['n06', 0, null, 0, false]])
  // Expanded: the children under their parent, sorted by the view (title desc here), one level deeper.
  const open = await rows('default.note.table', { limit: 200, view: { ...view, sort: [{ field: 'title', dir: 'desc' }] }, expand: ['n02'] })
  assert.deepEqual(open.json.rows.map((r: any) => r._id), ['n06', 'n05', 'n04', 'n03', 'n02', 'n18', 'n17', 'n16', 'n15', 'n14', 'n13', 'n01'])
  assert.deepEqual(open.json.rows.filter((r: any) => r.depth === 1).map((r: any) => r.parent), Array(6).fill('n02'))
  // "all", collapse wins, and paging over the visible rows covers each once.
  const every = await rows('default.note.table', { limit: 200, view, expand: 'all', collapse: ['n01'] })
  assert.equal(every.json.rows.length, N - 6)
  const seen: string[] = []
  let cursor: string | null = null
  do {
    const r = await rows('default.note.table', { limit: 7, cursor, view, expand: 'all' })
    assert.equal(r.status, 200, r.text)
    seen.push(...r.json.rows.map((x: any) => x._id))
    cursor = r.json.next
  } while (cursor)
  assert.equal(seen.length, N)
  assert.equal(new Set(seen).size, N)
  // A filter: the match and its ancestor (context, expanded); total is the matches.
  const hit = await rows('default.note.table', { limit: 200, view: { ...view, filter: [{ field: '_id', op: '==', value: 'n08' }] } })
  assert.equal(hit.json.total, 1)
  assert.deepEqual(hit.json.rows.map((r: any) => [r._id, r.depth, !!r.context, r.expanded]), [['n01', 0, true, true], ['n08', 1, false, false]])
  const folded = await rows('default.note.table', { limit: 200, view: { ...view, filter: [{ field: '_id', op: '==', value: 'n08' }] }, collapse: ['n01'] })
  assert.deepEqual(folded.json.rows.map((r: any) => r._id), ['n01'])
  // Without a sort, siblings keep the tree order (order asc); flat views and boards carry no tree fields.
  assert.equal((await rows('default.note.table', { limit: 5, view: { name: 'T', nested: true } })).status, 200)
  const flat = await rows('default.note.table', { limit: 5, view: { name: 'F', sort } })
  assert.equal(flat.json.rows[0].depth, undefined)
  const board = await rows('default.note.board', { limit: 5, view: { name: 'B', kind: 'board', groupBy: 'status', nested: true } })
  assert.equal(board.status, 200, board.text)
  assert.equal(board.json.rows[0].depth, undefined, 'boards ignore nested')
  // Bad expand/collapse bodies.
  assert.equal((await rows('default.note.table', { view, expand: 'some' })).status, 400)
  assert.equal((await rows('default.note.table', { view, collapse: [1] })).status, 400)
})

test('nested: saved with the view; only tree types; must be a boolean', async () => {
  const put = await call('PUT', `${V()}/tree-view`, { body: { type: 'note', name: 'Tree', kind: 'table', nested: true } })
  assert.equal(put.status, 201, put.text)
  assert.equal(put.json.view.nested, true)
  assert.equal((await call('GET', `${V()}/tree-view`)).json.view.nested, true)
  const off = await call('PUT', `${V()}/tree-view`, { body: { type: 'note', name: 'Tree', kind: 'table', nested: false } })
  assert.equal(off.json.view.nested, undefined, 'false is not stored')
  const flat = await call('PUT', `${V()}/flat-post`, { body: { type: 'post', name: 'Posts', nested: true, dryRun: true } })
  assert.equal(flat.status, 422)
  assert.equal(flat.json.error.code, 'view_invalid')
  assert.equal(flat.json.error.details.path, 'nested')
  assert.match(flat.json.error.hint, /tree/)
  const bad = await call('PUT', `${V()}/tree-view`, { body: { type: 'note', name: 'Tree', nested: 'yes' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details.path, 'nested')
  assert.equal((await call('DELETE', `${V()}/tree-view`)).status, 200)
})

// ------------------------------------------------------------------------------------------------ boards

test('boards: groups in list order with counts over the whole view, one column at a time, "No value"', async () => {
  const r = await rows('default.note.board', { limit: 5 })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.groups, [
    { value: 'todo', title: 'To do', count: pages.filter((p) => p.status === 'todo').length },
    { value: 'doing', title: 'Doing', count: pages.filter((p) => p.status === 'doing').length },
    { value: 'done', title: 'Done', count: pages.filter((p) => p.status === 'done').length },
    { value: null, title: 'No value', count: 0 },
  ])
  assert.equal(r.json.rows.length, 5)
  assert.ok(r.json.rows.every((x: any) => ['todo', 'doing', 'done'].includes(x.group)))
  const done = await rows('default.note.board', { group: 'done', limit: 200 })
  assert.deepEqual(done.json.rows.map((x: any) => x._id).sort(), expect((p) => p.status === 'done'))
  assert.equal(done.json.total, 12)
  assert.equal((await rows('default.note.board', { group: null })).json.total, 0)
  // A board over a select field: its options first, then "No value" for pages without it.
  const area = await rows('default.note.table', { view: { name: 'By area', kind: 'board', groupBy: 'area' } })
  assert.deepEqual(area.json.groups.map((g: any) => [g.value, g.count]), [['Web', pages.filter((p) => p.area === 'Web').length], ['API', pages.filter((p) => p.area === 'API').length], ['Ops', 0], [null, pages.filter((p) => !p.area).length]])
  // A boolean board.
  const flag = await rows('default.note.table', { view: { name: 'Done?', kind: 'board', groupBy: 'done' } })
  assert.deepEqual(flag.json.groups.map((g: any) => [g.value, g.count]), [[true, pages.filter((p) => p.done).length], [false, pages.filter((p) => !p.done).length], [null, 0]])
  assert.equal((await rows('default.note.table', { view: { name: 'Done?', kind: 'board', groupBy: 'done' }, group: true, limit: 200 })).json.total, pages.filter((p) => p.done).length)
  // Filters apply before grouping.
  const filtered = await rows('default.note.board', { view: { name: 'B', kind: 'board', groupBy: 'status', filter: [{ field: 'priority', op: '==', value: 0 }] } })
  assert.equal(filtered.json.groups.reduce((n: number, g: any) => n + g.count, 0), pages.filter((p) => p.priority === 0).length)
  // groupOrder: the view's own order of the columns first (a value that is no column is skipped), the rest as usual.
  const ordered = await rows('default.note.board', { view: { name: 'B', kind: 'board', groupBy: 'status', groupOrder: ['done', 'gone', null] } })
  assert.equal(ordered.status, 200, ordered.text)
  assert.deepEqual(ordered.json.groups.map((g: any) => g.value), ['done', null, 'todo', 'doing'])
  assert.deepEqual(ordered.json.view.groupOrder, ['done', 'gone', null])
  // Only a board has it, and it is a list of values.
  for (const view of [{ name: 'T', kind: 'table', groupOrder: ['done'] }, { name: 'B', kind: 'board', groupBy: 'status', groupOrder: [{ value: 'done' }] }]) {
    const bad = await rows('default.note.board', { view })
    assert.equal(bad.status, 422, bad.text)
    assert.equal(bad.json.error.code, 'view_invalid')
    assert.equal(bad.json.error.details.path, 'groupOrder')
    assert.ok(bad.json.error.hint)
  }
})

// ------------------------------------------------------------------------------------------------ store, validation

const view = (extra: Record<string, unknown> = {}) => ({ type: 'note', name: 'Open work', kind: 'table', columns: ['status', 'owner'], sort: [{ field: 'priority', dir: 'desc' }], filter: [{ field: 'status', op: '!=', value: 'done' }], ...extra })

test('store: create (201), dry run, replace (200), positions, list in tab order, saved views replace the defaults', async () => {
  const dry = await call('PUT', `${V()}/open-work?dryRun=true`, { body: view() })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.created, true)
  assert.equal(dry.json.view.name, 'Open work')
  assert.equal((await call('GET', `${V()}/open-work`)).status, 404, 'a dry run stores nothing')
  const c = await call('PUT', `${V()}/open-work`, { body: view() })
  assert.equal(c.status, 201, c.text)
  assert.deepEqual(c.json.view, { ...c.json.view, id: 'open-work', type: 'note', kind: 'table', position: 0, columns: ['status', 'owner'], filter: [{ field: 'status', op: '!=', value: 'done' }] })
  assert.ok(c.json.view.createdBy && c.json.view.updatedAt)
  const b = await call('PUT', `${V()}/by-status`, { body: { type: 'note', name: 'By status', kind: 'board', groupBy: 'status', dryRun: true } })
  assert.equal(b.json.dryRun, true)
  assert.equal((await call('PUT', `${V()}/by-status`, { body: { type: 'note', name: 'By status', kind: 'board', groupBy: 'status' } })).json.view.position, 1)
  const first = await call('PUT', `${V()}/first`, { body: { type: 'note', name: 'First', position: 0 } })
  assert.equal(first.json.view.position, 0)
  const list = (await call('GET', `${V()}?type=note`)).json.views
  assert.deepEqual(list.map((v: any) => v.id), ['first', 'open-work', 'by-status'], 'position, then name')
  assert.ok(list.every((v: any) => !v.default))
  // Replace keeps the position unless one is given.
  const r = await call('PUT', `${V()}/open-work`, { body: view({ name: 'Open work (P1)' }) })
  assert.equal(r.status, 200)
  assert.equal(r.json.created, false)
  assert.equal(r.json.view.position, 0)
  assert.equal(r.json.view.name, 'Open work (P1)')
  // Rows of a saved view use its definition.
  const rr = await rows('open-work', { limit: 200 })
  assert.deepEqual(rr.json.rows.map((x: any) => x._id).sort(), expect((p) => p.status !== 'done'))
  assert.equal(rr.json.rows[0].values.status !== undefined, true)
  assert.equal(rr.json.view.id, 'open-work')
  // Without type: every saved view of every readable type.
  assert.deepEqual((await call('GET', V())).json.views.map((v: any) => v.id).sort(), ['by-status', 'first', 'open-work'])
})

test('validation: every view_invalid path has a hint; unknown views are view_not_found', async () => {
  const bad = async (b: unknown, path: string, msg: RegExp, id = 'x1') => {
    const r = await call('PUT', `${V()}/${id}`, { body: b })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'view_invalid')
    assert.equal(r.json.error.details.path, path)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
    assert.ok(r.json.error.hint, `${path} has a hint`)
  }
  await bad(view({ name: '' }), 'name', /name must be 1–100 characters/)
  await bad(view({ name: 'x'.repeat(101) }), 'name', /name must be/)
  await bad(view({ kind: 'feed' }), 'kind', /kind must be one of table, board, list, gallery/)
  await bad(view({ type: undefined }), 'type', /type is required/)
  await bad(view({ layout: 'wide' }), 'layout', /Unknown view key "layout"/)
  await bad(view({ columns: 'status' }), 'columns', /columns must be a list/)
  await bad(view({ columns: ['nope'] }), 'columns[0]', /"note" has no field "nope"/)
  await bad(view({ columns: ['status', 'status'] }), 'columns[1]', /listed twice/)
  await bad(view({ columns: ['seo.nope'] }), 'columns[0]', /"seo" has no field "nope"/)
  await bad(view({ columns: ['a-b'] }), 'columns[0]', /not a field path/)
  await bad(view({ columns: ['extra:Owner'] }), 'columns[0]', /not a field path/) // TES-650: no properties of a page's own
  await bad(view({ sort: [{ field: 'tags' }] }), 'sort[0].field', /cannot be sorted/)
  await bad(view({ sort: [{ field: '_status' }] }), 'sort[0].field', /publication status/)
  await bad(view({ sort: [{ field: 'title', dir: 'up' }] }), 'sort[0].dir', /dir must be "asc" or "desc"/)
  await bad(view({ sort: Array(6).fill({ field: 'title' }) }), 'sort', /at most 5/)
  await bad(view({ filter: [{ field: 'status', op: 'like', value: 'x' }] }), 'filter[0].op', /Unknown operator "like"/)
  await bad(view({ filter: [{ field: 'priority', op: 'match', value: '1' }] }), 'filter[0].op', /"match" does not apply to priority \(number\)/)
  await bad(view({ filter: [{ field: 'tags', op: '==', value: 'x' }] }), 'filter[0].op', /does not apply to tags \(strings\)/)
  await bad(view({ filter: [{ field: 'status', op: '==' }] }), 'filter[0].value', /needs a value/)
  await bad(view({ filter: [{ field: 'priority', op: '>', value: 'high' }] }), 'filter[0].value', /needs a number/)
  await bad(view({ filter: [{ field: 'due', op: '>', value: 'soon' }] }), 'filter[0].value', /needs a date/)
  await bad(view({ filter: [{ field: 'done', op: '==', value: true }] }), 'filter[0].op', /"==" does not apply to done \(boolean\)/)
  await bad(view({ filter: [{ field: 'status', op: 'match', value: 'do' }] }), 'filter[0].op', /does not apply to status \(string\)/)
  await bad(view({ sort: [{ field: 'author' }] }), 'sort[0].field', /cannot be sorted/)
  await bad(view({ filter: [{ field: '_status', op: '==', value: 'live' }] }), 'filter[0].value', /draft, changed or published/)
  await bad(view({ filter: [{ field: '_status', op: 'match', value: 'd' }] }), 'filter[0].op', /does not apply/)
  await bad(view({ filter: ['status'] }), 'filter[0]', /A filter is/)
  await bad(view({ kind: 'board' }), 'groupBy', /A board view needs groupBy/)
  await bad(view({ kind: 'board', groupBy: 'priority' }), 'groupBy', /cannot group a board/)
  await bad(view({ kind: 'board', groupBy: 'title' }), 'groupBy', /Groupable here: status, done/)
  await bad({ type: 'person', name: 'X', columns: ['owner'] }, 'columns[0]', /"person" has no field "owner"/)
  await bad(view({ position: -1 }), 'position', /position must be an integer/)
  await bad(view(), 'id', /default view and cannot be saved/, 'default.note.table')
  await bad(view(), 'id', /A view id is 1–64 letters/, 'with space')
  await bad({ type: 'post', name: 'Moved' }, 'type', /belongs to note; a view cannot move/, 'open-work')
  const notJson = await call('PUT', `${V()}/x1`, { body: [1, 2] })
  assert.equal(notJson.status, 400)
  const unknownType = await call('PUT', `${V()}/x1`, { body: view({ type: 'ghost' }) })
  assert.equal(unknownType.status, 404)
  assert.equal(unknownType.json.error.code, 'not_found')
  for (const [m, path] of [['GET', `${V()}/ghost`], ['DELETE', `${V()}/ghost`], ['POST', `${V()}/ghost/rows`]] as const) {
    const r = await call(m, path, m === 'POST' ? { body: {} } : {})
    assert.equal(r.status, 404, `${m} ${path}`)
    assert.equal(r.json.error.code, 'view_not_found')
    assert.match(r.json.error.hint, /list_views|views\?type=/)
  }
  const del = await call('DELETE', `${V()}/default.note.table`)
  assert.equal(del.json.error.code, 'view_invalid')
  // An unsaved definition on rows is checked like a save.
  const inline = await rows('default.note.table', { view: { name: 'X', filter: [{ field: 'nope', op: 'defined' }] } })
  assert.equal(inline.json.error.details.path, 'filter[0].field')
  assert.equal((await rows('default.note.table', { view: { name: 'X', type: 'post' } })).json.error.code, 'view_invalid')
})

test('store: at most 50 views per type; delete with a dry run; the store directly', async () => {
  const store = new SavedViewStore(h.app.admin.db)
  const ds = h.app.dataset(h.app.project(h.pid), 'production')
  const scope = datasetScope(ds.id)
  for (let i = store.count('documents', scope, null, 'post'); i < 50; i++) store.put({ kind: 'documents', scope, datasetId: ds.id, owner: null, id: `post-${i}`, type: 'post', name: `V${i}`, layout: 'table', config: { columns: [], sort: [], filter: [] }, position: i }, null)
  const full = await call('PUT', `${V()}/post-50`, { body: { type: 'post', name: 'One more' } })
  assert.equal(full.status, 422)
  assert.match(full.json.error.message, /already has 50 shared views/)
  assert.equal((await call('PUT', `${V()}/post-3`, { body: { type: 'post', name: 'Replace is fine' } })).status, 200)
  for (let i = 0; i < 50; i++) store.delete('documents', scope, `post-${i}`)
  assert.equal(store.count('documents', scope, null, 'post'), 0)
  assert.equal(store.nextPosition('documents', scope, 'post'), 0)
  const dry = await call('DELETE', `${V()}/first?dryRun=true`)
  assert.deepEqual([dry.status, dry.json.deleted, dry.json.dryRun, dry.json.view.id], [200, false, true, 'first'])
  assert.equal((await call('GET', `${V()}/first`)).status, 200)
  const del = await call('DELETE', `${V()}/first`)
  assert.deepEqual([del.status, del.json.deleted], [200, true])
  assert.equal((await call('GET', `${V()}/first`)).status, 404)
  assert.equal((await call('DELETE', `${V()}/first`)).json.error.code, 'view_not_found')
})

test('schema changes: a saved view naming a removed field still runs, with warnings', async () => {
  assert.equal((await call('PUT', `${V()}/old-fields`, { body: { type: 'post', name: 'Old', columns: ['featured'], filter: [{ field: 'featured', op: 'true' }], sort: [{ field: 'featured', dir: 'asc' }] } })).status, 201)
  const types = TYPES.map((t) => (t.name === 'post' ? { ...t, fields: [{ name: 'title', type: 'string' }] } : t))
  assert.equal((await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types }, force: true } })).status, 200)
  const r = await rows('old-fields')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.rows.map((x: any) => x._id), ['post1'])
  assert.equal(r.json.warnings.length, 3)
  assert.match(r.json.warnings.join('\n'), /filter featured: "post" has no field "featured"/)
  assert.equal((await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })).status, 200)
  assert.equal((await call('DELETE', `${V()}/old-fields`)).status, 200)
})

// ------------------------------------------------------------------------------------------------ access

test('access: content:read lists and reads rows, content:write saves and deletes; dataset scopes', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await call('GET', `${V()}?type=note`, { token: reader })).status, 200)
  assert.equal((await rows('open-work', {}, { token: reader })).status, 200)
  const put = await call('PUT', `${V()}/reader-view`, { token: reader, body: view() })
  assert.equal(put.status, 403)
  assert.equal(put.json.error.code, 'forbidden')
  assert.equal((await call('DELETE', `${V()}/open-work`, { token: reader })).status, 403)
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await call('PUT', `${V()}/writer-view`, { token: writer, body: view() })).status, 201)
  assert.equal((await call('DELETE', `${V()}/writer-view`, { token: writer })).status, 200)
  // Every permission except the write-only ones implies content:read (src/auth/permissions.ts expand); write-only tokens: below.
  // A token of another dataset.
  assert.equal((await call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300, true)
  const staging = await h.token(['content:read', 'content:write'], { datasets: ['staging'] })
  assert.equal((await call('GET', `${V()}?type=note`, { token: staging })).status, 403)
  assert.equal((await rows('open-work', {}, { token: staging })).status, 403)
  const own = await call('GET', `${V('staging')}?type=note`, { token: staging })
  assert.equal(own.status, 200)
  assert.equal(own.json.views[0].id, 'default.note.table', 'views are per dataset')
  // Anonymous: never, even on public datasets.
  for (const [m, path] of [['GET', `${V()}?type=note`], ['GET', `${V()}/open-work`], ['POST', `${V()}/open-work/rows`]] as const) {
    const r = await call(m, path, { anonymous: true, ...(m === 'POST' ? { body: {} } : {}) })
    assert.ok(r.status === 401 || r.status === 403, `${m} ${path}: ${r.status}`)
  }
})

test('access: types.read hides other types (404), types.write limits saving; rows only show readable documents', async () => {
  const role = await call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write'], types: { read: ['post'], write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('posts@views.test', role.json.role?.id ?? role.json.id)
  const as = { cookie: m.cookie, csrf: m.csrf }
  const list = await call('GET', `${V()}?type=note`, as)
  assert.equal(list.status, 404, 'a type outside the read scope is not found')
  assert.doesNotMatch(list.json.error.hint, /note/)
  assert.equal((await call('GET', `${V()}/open-work`, as)).json.error.code, 'view_not_found')
  assert.equal((await call('POST', `${V()}/open-work/rows`, { ...as, body: {} })).json.error.code, 'view_not_found')
  assert.equal((await call('DELETE', `${V()}/open-work`, as)).status, 404)
  assert.equal((await call('PUT', `${V()}/open-work`, { ...as, body: { type: 'post', name: 'Hijack' } })).status, 404, 'cannot overwrite a view of an unreadable type')
  assert.deepEqual((await call('GET', V(), as)).json.views.filter((v: any) => v.type !== 'post'), [], 'the list without type hides other types')
  const ok = await call('PUT', `${V()}/posts-view`, { ...as, body: { type: 'post', name: 'Posts' } })
  assert.equal(ok.status, 201, ok.text)
  assert.equal((await call('POST', `${V()}/posts-view/rows`, { ...as, body: {} })).json.rows.length, 1)
  // A role that reads notes but writes only posts cannot save note views.
  const r2 = await call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Read all, write posts', permissions: ['content:read', 'content:write'], types: { write: ['post'] } } })
  const m2 = await h.member('readall@views.test', r2.json.role?.id ?? r2.json.id)
  const as2 = { cookie: m2.cookie, csrf: m2.csrf }
  assert.equal((await call('GET', `${V()}?type=note`, as2)).status, 200)
  const denied = await call('PUT', `${V()}/note-by-poster`, { ...as2, body: view() })
  assert.equal(denied.status, 403)
  assert.equal((await call('DELETE', `${V()}/open-work`, as2)).status, 403)
  assert.equal((await call('DELETE', `${V()}/posts-view`, as2)).status, 200)
})

test('access: private types need the grant; write-only tokens cannot read views', async () => {
  assert.equal((await call('GET', `${V()}?type=lead`)).status, 200, 'owners read private types')
  assert.equal((await call('PUT', `${V()}/leads`, { body: { type: 'lead', name: 'Leads', kind: 'board', groupBy: 'stage' } })).status, 201)
  const ungranted = await h.token(['content:read'], { types: { read: ['*'] } })
  assert.equal((await call('GET', `${V()}?type=lead`, { token: ungranted })).status, 404)
  assert.equal((await rows('leads', {}, { token: ungranted })).json.error.code, 'view_not_found')
  assert.equal((await rows('default.lead.table', {}, { token: ungranted })).status, 404)
  assert.ok(!(await call('GET', V(), { token: ungranted })).json.views.some((v: any) => v.type === 'lead'))
  const granted = await h.token(['content:read'], { types: { read: ['*', 'lead'] } })
  const r = await rows('leads', {}, { token: granted })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.groups.map((g: any) => [g.value, g.count]), [['new', 1], ['won', 0], [null, 0]])
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await call('GET', `${V()}?type=lead`, { token: writeOnly })).status, 403)
  assert.equal((await rows('leads', {}, { token: writeOnly })).status, 403)
  assert.equal((await call('PUT', `${V()}/wo`, { token: writeOnly, body: { type: 'lead', name: 'X' } })).status, 403)
})

// ------------------------------------------------------------------------------------------------ MCP

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: tools are listed with titles and annotations', async () => {
  const admin = await h.token(['admin'])
  const list = (await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list', params: {} } })).json.result.tools
  const t = (n: string) => list.find((x: { name: string }) => x.name === n)
  assert.deepEqual(['list_views', 'upsert_view', 'delete_view', 'query_view'].map((n) => [n, !!t(n)?.title, t(n)?.annotations.readOnlyHint, t(n)?.annotations.destructiveHint]),
    [['list_views', true, true, false], ['upsert_view', true, false, false], ['delete_view', true, false, true], ['query_view', true, true, false]])
  assert.match(t('upsert_view').description, /view_invalid/)
  assert.match(t('query_view').description, /next/)
})

test('MCP: list, save (dry run), query and delete as an agent; a reader cannot save', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const l = await mcp(writer, 'list_views', { type: 'note' })
  assert.ok(!l.isError, l.text)
  assert.ok(l.json.views.some((v: any) => v.id === 'open-work'))
  const dry = await mcp(writer, 'upsert_view', { id: 'agent-board', type: 'note', name: 'Agent board', layout: 'board', groupBy: 'area', dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.dryRun, true)
  const bad = await mcp(writer, 'upsert_view', { id: 'agent-board', type: 'note', name: 'Agent board', layout: 'board' })
  assert.ok(bad.isError)
  assert.match(bad.text, /view_invalid/)
  const saved = await mcp(writer, 'upsert_view', { kind: 'documents', id: 'agent-board', type: 'note', name: 'Agent board', layout: 'board', groupBy: 'area', filter: [{ field: 'effort', op: '>=', value: 10 }] })
  assert.ok(!saved.isError, saved.text)
  const q = await mcp(writer, 'query_view', { id: 'agent-board', limit: 100 })
  assert.ok(!q.isError, q.text)
  assert.deepEqual(q.json.rows.map((r: any) => r._id).sort(), expect((p) => (p.effort ?? 0) >= 10))
  assert.equal(q.json.groups[0].value, 'Web')
  const col = await mcp(writer, 'query_view', { id: 'agent-board', group: 'API', limit: 100 })
  assert.ok(col.json.rows.every((r: any) => r.group === 'API'))
  const adhoc = await mcp(writer, 'query_view', { id: 'default.note.table', view: { name: 'X', filter: [{ field: 'status', op: '==', value: 'todo' }] }, limit: 100, perspective: 'published' })
  assert.deepEqual(adhoc.json.rows.map((r: any) => r._id).sort(), expect((p) => p.status === 'todo' && p.published))
  const reader = await h.token(['content:read'])
  assert.ok(!(await mcp(reader, 'query_view', { id: 'agent-board' })).isError)
  const denied = await mcp(reader, 'upsert_view', { id: 'r', type: 'note', name: 'R' })
  assert.ok(denied.isError, 'a reader cannot save views')
  assert.ok((await mcp(reader, 'delete_view', { id: 'agent-board' })).isError)
  const ddry = await mcp(writer, 'delete_view', { id: 'agent-board', dryRun: true })
  assert.equal(ddry.json.deleted, false)
  assert.equal((await mcp(writer, 'delete_view', { id: 'agent-board' })).json.error.code, 'confirmation_required') // TES-453
  const del = await mcp(writer, 'delete_view', { id: 'agent-board', confirm: true })
  assert.equal(del.json.deleted, true)
  assert.match((await mcp(writer, 'query_view', { id: 'agent-board' })).text, /view_not_found/)
})
