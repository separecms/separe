// TES-522: the filter value "@page" (the page a linked view sits in) and linked views with their own filters and sort.
// "@page" resolves from the rows request's `page` as the parameter $page; a view that uses it without a page answers
// 400 view_needs_page; a page the caller cannot read answers 404 (never rows for a page out of reach). A `databaseView`
// block may carry { filter?, sort?, filterMode? }: added to the view's filters (or instead of them), its sort replacing
// the view's; the rows route applies them from `linked`, or from the page's block with `block`. Over MCP: query_view
// and export_csv take page, block and linked; read_page writes the block's own filters on its Markdown line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { blocksToMarkdown, markdownToBlocks } from '../src/content/markdown.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const VIEW = (id: string) => `/v1/views/documents/${id}?scope=project:${h.pid}&dataset=production`
const ROWS = (id: string) => `/v1/projects/${h.pid}/datasets/production/views/${id}/rows`
const ids = (r: { json: { rows: { _id: string }[] } }) => r.json.rows.map((x) => x._id).sort()

const types = [
  { name: 'project', type: 'document', perDocumentVisibility: true, editor: { mode: 'document' }, fields: [
    { name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'databaseView' }] },
  ] },
  { name: 'task', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'state', type: 'string', options: { list: ['todo', 'done'] } }, { name: 'points', type: 'number' },
    { name: 'project', type: 'reference', to: [{ type: 'project' }] },
    { name: 'also', type: 'array', of: [{ type: 'reference', to: [{ type: 'project' }] }] },
  ] },
]
const pt = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

test('setup: two projects (one private), tasks of each, a shared view of this page\'s tasks', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  const ref = (id: string) => ({ _type: 'reference', _ref: id })
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'pa', _type: 'project', title: 'Launch', body: [pt('b1', 'Tasks:'), { _type: 'databaseView', _key: 'lv1', view: 'tasks-here', sort: [{ field: 'points', dir: 'desc' }] },
      { _type: 'databaseView', _key: 'lv2', view: 'all-tasks', filter: [{ field: 'project', op: '==', value: '@page' }, { field: 'state', op: '==', value: 'todo' }] }] } },
    { createOrReplace: { _id: 'pb', _type: 'project', title: 'Rebrand' } },
    { createOrReplace: { _id: 'ps', _type: 'project', title: 'Secret merger', _visibility: 'private' } },
    { createOrReplace: { _id: 't1', _type: 'task', title: 'Write the brief', state: 'todo', points: 3, project: ref('pa') } },
    { createOrReplace: { _id: 't2', _type: 'task', title: 'Ship the launch', state: 'done', points: 5, project: ref('pa'), also: [{ ...ref('pb'), _key: 'k1' }] } },
    { createOrReplace: { _id: 't3', _type: 'task', title: 'New logo', state: 'todo', points: 8, project: ref('pb') } },
    { createOrReplace: { _id: 't4', _type: 'task', title: 'HiddenTask', state: 'todo', points: 1, project: ref('pa'), _visibility: 'private' } },
    { createOrReplace: { _id: 't5', _type: 'task', title: 'MergerTask', state: 'todo', points: 2, project: ref('ps') } },
  ] } })
  assert.equal(m.status, 200, m.text)
  const put = await h.call('PUT', VIEW('tasks-here'), { body: { type: 'task', name: 'Tasks of this project', kind: 'table', columns: ['state', 'points'], filter: [{ field: 'project', op: '==', value: '@page' }] } })
  assert.equal(put.status, 201, put.text)
  assert.deepEqual(put.json.view.filter, [{ field: 'project', op: '==', value: '@page' }])
  assert.equal((await h.call('PUT', VIEW('all-tasks'), { body: { type: 'task', name: 'All tasks', kind: 'table', columns: ['state'], sort: [{ field: 'title', dir: 'asc' }] } })).status, 201)
})

test('"@page" is a value of references only; other fields answer view_invalid with a hint', async () => {
  const bad = await h.call('PUT', VIEW('bad'), { body: { type: 'task', name: 'Bad', kind: 'table', filter: [{ field: 'title', op: '==', value: '@page' }] } })
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.code, 'view_invalid')
  assert.equal(bad.json.error.details.path, 'filter[0].value')
  assert.match(bad.json.error.hint, /reference/)
  const list = await h.call('PUT', VIEW('in-list'), { body: { type: 'task', name: 'Also here', kind: 'table', filter: [{ field: 'also', op: 'in', value: '@page' }] } })
  assert.equal(list.status, 201, list.text)
})

test('the rows of a "@page" view: only the page\'s documents, as $page; without a page 400 view_needs_page', async () => {
  const none = await h.call('POST', ROWS('tasks-here'), { body: {} })
  assert.equal(none.status, 400, none.text)
  assert.equal(none.json.error.code, 'view_needs_page')
  assert.match(none.json.error.hint, /page/)
  assert.ok(!none.text.includes('Write the brief'))
  const r = await h.call('POST', ROWS('tasks-here'), { body: { page: 'pa' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), ['t1', 't2', 't4'], 'the admin reads the private task too')
  assert.match(r.json.groq.query, /project\._ref == \$page/)
  assert.equal(r.json.groq.params.page, 'pa')
  assert.equal(r.json.groq.dynamic, true)
  assert.deepEqual(r.json.view.filter, [{ field: 'project', op: '==', value: '@page' }], 'the view as saved')
  // A draft id is the same page; a list of references matches with `in`.
  assert.deepEqual(ids(await h.call('POST', ROWS('tasks-here'), { body: { page: 'drafts.pb' } })), ['t3'])
  assert.deepEqual(ids(await h.call('POST', ROWS('in-list'), { body: { page: 'pb' } })), ['t2'])
  // $page is the view's own parameter.
  const p = await h.call('POST', ROWS('all-tasks'), { body: { where: 'title == $page', params: { page: 'x' } } })
  assert.equal(p.status, 400, p.text)
})

test('denial: a page the caller cannot read answers 404, never rows; private documents stay out', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['*'], write: null } }) // every type, no private content
  const own = await h.call('POST', ROWS('tasks-here'), { token: reader, body: { page: 'pa' } })
  assert.equal(own.status, 200, own.text)
  assert.deepEqual(ids(own), ['t1', 't2'], 'the private task is not listed')
  assert.ok(!own.text.includes('HiddenTask'))
  for (const page of ['ps', 'drafts.ps', 'nope']) {
    const r = await h.call('POST', ROWS('tasks-here'), { token: reader, body: { page } })
    assert.equal(r.status, 404, `${page}: ${r.text}`)
    assert.equal(r.json.error.code, 'page_not_found')
    for (const leak of ['MergerTask', 'Secret merger', '"total"']) assert.ok(!r.text.includes(leak), `${page} leaks ${leak}`)
  }
  // A reader of tasks only cannot use a project page either; the CSV export checks the same.
  const tasksOnly = await h.token(['content:read'], { types: { read: ['task'], write: null } })
  assert.equal((await h.call('POST', ROWS('tasks-here'), { token: tasksOnly, body: { page: 'pa' } })).status, 404)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/tasks-here/export`, { token: tasksOnly, body: { page: 'pa' } })).status, 404)
  const csv = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/tasks-here/export`, { token: reader, body: { page: 'pa' } })
  assert.equal(csv.status, 200, csv.text)
  assert.match(csv.text, /Write the brief/)
  assert.ok(!csv.text.includes('New logo'))
})

test('linked: own filters add to the view\'s or replace them; an own sort replaces the view\'s', async () => {
  const add = await h.call('POST', ROWS('all-tasks'), { body: { page: 'pa', linked: { filter: [{ field: 'project', op: '==', value: '@page' }, { field: 'state', op: '==', value: 'todo' }], sort: [{ field: 'points', dir: 'desc' }] } } })
  assert.equal(add.status, 200, add.text)
  assert.deepEqual(add.json.rows.map((x: any) => x._id), ['t1', 't4'], 'sorted by points, highest first')
  assert.deepEqual(add.json.linked, { filter: [{ field: 'project', op: '==', value: '@page' }, { field: 'state', op: '==', value: 'todo' }], sort: [{ field: 'points', dir: 'desc' }], filterMode: 'and' })
  assert.deepEqual(add.json.view.sort, [{ field: 'title', dir: 'asc' }], 'the saved view is unchanged')
  // On top of the view's own "@page" filter, or instead of it.
  assert.deepEqual(ids(await h.call('POST', ROWS('tasks-here'), { body: { page: 'pa', linked: { filter: [{ field: 'state', op: '==', value: 'done' }] } } })), ['t2'])
  assert.deepEqual(ids(await h.call('POST', ROWS('tasks-here'), { body: { linked: { filter: [{ field: 'state', op: '==', value: 'done' }], filterMode: 'replace' } } })), ['t2'], 'no "@page" left: no page needed')
  // The Portable Text editor keys the block's list items (and an OR group): the keys are not part of a filter.
  const keyed = await h.call('POST', ROWS('all-tasks'), { body: { linked: { filter: [{ _key: 'a', any: [{ _key: 'b', field: 'state', op: '==', value: 'done' }, { _key: 'c', field: 'points', op: '>', value: 7 }] }], sort: [{ _key: 'd', field: 'points', dir: 'asc' }] } } })
  assert.equal(keyed.status, 200, keyed.text)
  assert.equal(keyed.json.warnings, undefined, JSON.stringify(keyed.json.warnings))
  assert.deepEqual(keyed.json.rows.map((x: any) => x._id), ['t2', 't3'])
  assert.match(blocksToMarkdown([{ _type: 'databaseView', _key: 'k', view: 'v', filter: [{ _key: 'a', field: 'x', op: 'defined' }] }]), /"linked": \{"filter":\[\{"field":"x","op":"defined"\}\]\}/)
  // Parts that do not fit the type are left out with a warning; a wrong shape is a 400.
  const warn = await h.call('POST', ROWS('all-tasks'), { body: { linked: { filter: [{ field: 'nope', op: '==', value: 1 }], sort: [{ field: 'also', dir: 'asc' }] } } })
  assert.equal(warn.status, 200, warn.text)
  assert.equal(warn.json.warnings.length, 2, JSON.stringify(warn.json.warnings))
  assert.ok(warn.json.warnings.every((w: string) => w.startsWith('linked ')))
  assert.equal(warn.json.total, 5)
  for (const linked of [[], { filter: 'x' }, { filterMode: 'or' }, { columns: [] }]) {
    const r = await h.call('POST', ROWS('all-tasks'), { body: { linked } })
    assert.equal(r.status, 400, `${JSON.stringify(linked)}: ${r.text}`)
    assert.ok(r.json.error.hint)
  }
  // "@page" inside the own filters needs a page too.
  const np = await h.call('POST', ROWS('all-tasks'), { body: { linked: { filter: [{ field: 'project', op: '==', value: '@page' }] } } })
  assert.equal(np.json.error.code, 'view_needs_page')
})

test('block: the page\'s own block filters and sort apply, read as the caller reads the page', async () => {
  const r = await h.call('POST', ROWS('all-tasks'), { body: { page: 'pa', block: 'lv2' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), ['t1', 't4'])
  const sorted = await h.call('POST', ROWS('tasks-here'), { body: { page: 'pa', block: 'lv1' } })
  assert.deepEqual(sorted.json.rows.map((x: any) => x._id), ['t2', 't1', 't4'], 'the block\'s sort: points, highest first')
  const other = await h.call('POST', ROWS('all-tasks'), { body: { page: 'pa', block: 'lv1' } })
  assert.equal(other.status, 400, 'the block shows another view')
  assert.match(other.json.error.hint, /tasks-here/)
  assert.equal((await h.call('POST', ROWS('all-tasks'), { body: { page: 'pa', block: 'nope' } })).status, 404)
  assert.equal((await h.call('POST', ROWS('all-tasks'), { body: { block: 'lv2' } })).status, 400, 'block needs page')
  const tasksOnly = await h.token(['content:read'], { types: { read: ['task'], write: null } })
  assert.equal((await h.call('POST', ROWS('all-tasks'), { token: tasksOnly, body: { page: 'pa', block: 'lv2' } })).status, 404, 'the page is out of reach')
})

test('the block stores its own filters and sort: the shape is checked, empty parts are dropped', async () => {
  const check = async (block: unknown) => {
    const r = (await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'drafts.px', _type: 'project', title: 'X', body: [block] }] } })).json
    return [...r.results[0].errors, ...r.results[0].warnings] as { code: string; path: string; level: string }[]
  }
  const ok = await check({ _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ field: 'project', op: '==', value: '@page' }, { any: [{ field: 'state', op: '==', value: 'todo' }] }], sort: [{ field: 'points', dir: 'desc' }], filterMode: 'replace' })
  assert.deepEqual(ok, [])
  const bad = await check({ _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ field: 'state', op: 'like' }, 'x'], sort: [{ dir: 'up' }], filterMode: 'or' })
  for (const at of ['filter[0].op', 'filter[1]', 'sort[0]', 'filterMode']) assert.ok(bad.some((i) => i.code === 'type_mismatch' && i.level === 'error' && i.path.endsWith(at)), `${at}: ${JSON.stringify(bad)}`)
  const w = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'pn', attributes: { _type: 'project', title: 'N', body: [{ _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [], sort: [], filterMode: 'and' }] } }] } })
  assert.equal(w.status, 200, w.text)
  const stored = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == "drafts.pn"][0].body[0]', perspective: 'raw' } })).json.result
  assert.deepEqual(stored, { _type: 'databaseView', _key: 'k', view: 'all-tasks' })
})

test('Markdown: the line carries the block\'s own filters as linked and reads back', () => {
  const block = { _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ field: 'project', op: '==', value: '@page' }], sort: [{ field: 'points', dir: 'desc' }] }
  const md = blocksToMarkdown([block])
  assert.equal(md, '[databaseView: query_view { "id": "all-tasks", "linked": {"filter":[{"field":"project","op":"==","value":"@page"}],"sort":[{"field":"points","dir":"desc"}]} }]')
  const back = markdownToBlocks(md, { linkedViews: true })[0] as Record<string, unknown>
  assert.deepEqual({ ...back, _key: 'k' }, block)
  assert.equal(markdownToBlocks('[databaseView: query_view { "id": "x", "other": 1 }]', { linkedViews: true })[0]._type, 'block', 'unknown keys stay text')
  assert.equal(markdownToBlocks('[databaseView: query_view { "id": "x" }]', { linkedViews: true })[0]._type, 'databaseView')
})

let rpc = 0
async function mcp(token: string | undefined, method: string, params: Record<string, unknown>) {
  return (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method, params } })).json
}
const call = async (token: string | undefined, name: string, args: Record<string, unknown>) => {
  const r = await mcp(token, 'tools/call', { name, arguments: args })
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('review: the calendar and its views read a "@page" view outside any page as matching nothing', async () => {
  const { setInstanceModules, onlyModules } = await import('../src/modules.ts')
  setInstanceModules(h.app, onlyModules(['calendar']), { replace: true })
  const r = await h.call('GET', `${P}/calendar/production?from=2026-11-01&to=2026-11-30&view=tasks-here`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.entries, [])
  // An OR group with "@page" keeps its other condition.
  assert.equal((await h.call('PUT', VIEW('page-or-done'), { body: { type: 'task', name: 'Here or done', kind: 'table', filter: [{ any: [{ field: 'project', op: '==', value: '@page' }, { field: 'state', op: '==', value: 'done' }] }] } })).status, 201)
  const { ViewService } = await import('../src/views/service.ts')
  const { resolveAccess } = await import('../src/auth/permissions.ts')
  const project = h.app.project(h.pid)
  const access = resolveAccess({ kind: 'user', user: h.app.admin.listUsers()[0] } as never, h.pid, () => 'owner')
  const out = new ViewService(h.app).rows({ project, ds: h.app.dataset(project), access }, 'page-or-done', { limit: 50 }, { matchesOnly: true, outsidePage: true })
  assert.deepEqual(out.rows.map((x) => x._id), ['t2'])
  assert.equal((await h.call('POST', ROWS('page-or-done'), { body: {} })).json.error.code, 'view_needs_page', 'the rows route still asks for a page')
})

test('review: the Markdown line survives U+2028, long values are refused, unknown condition keys warn', async () => {
  const block = { _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ field: 'title', op: '==', value: 'a\u2028b\u2029c' }] }
  const md = blocksToMarkdown([block])
  assert.ok(!/[\u2028\u2029]/.test(md), 'escaped on the line')
  const back = markdownToBlocks(md, { linkedViews: true })[0] as Record<string, any>
  assert.equal(back._type, 'databaseView')
  assert.equal(back.filter[0].value, 'a\u2028b\u2029c')
  // A hand-written line with the raw characters reads back too.
  assert.equal(markdownToBlocks(`[databaseView: query_view { "id": "x", "linked": {"filter":[{"field":"t","op":"==","value":"a\u2028b"}]} }]`, { linkedViews: true })[0]._type, 'databaseView')
  const check = async (b: unknown) => {
    const r = (await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'drafts.px', _type: 'project', title: 'X', body: [b] }] } })).json
    return [...r.results[0].errors, ...r.results[0].warnings] as { code: string; path: string; level: string }[]
  }
  const long = await check({ _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ field: 'title', op: '==', value: 'x'.repeat(1001) }] })
  assert.ok(long.some((i) => i.code === 'type_mismatch' && i.level === 'error' && i.path.endsWith('filter[0].value')), JSON.stringify(long))
  const extra = await check({ _type: 'databaseView', _key: 'k', view: 'all-tasks', filter: [{ _key: 'a', field: 'title', op: 'defined', note: 'x' }, { any: [{ field: 'title', op: 'defined' }], label: 'y' }] })
  assert.deepEqual(extra.map((i) => [i.code, i.level, i.path.replace(/^body\[0\]\./, '')]).sort(), [['unknown_field', 'warning', 'filter[0].note'], ['unknown_field', 'warning', 'filter[1].label']])
  // read_page and get_document name the page and the block on the line, ready for query_view.
  const agent = await h.token(['content:read'])
  const read = await call(agent, 'get_document', { format: 'text',  id: 'pa' })
  assert.match(read.text, /query_view \{ \\"id\\": \\"all-tasks\\", \\"pageId\\": \\"pa\\", \\"block\\": \\"lv2\\", \\"linked\\"/)
})

test('review: a page that exists only in a release resolves in that release; page_not_found otherwise', async () => {
  const act = (actions: unknown[]) => h.call('POST', `${P}/data/actions/production`, { body: { actions } })
  const rel = await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Next' } }])
  assert.equal(rel.status, 200, rel.text)
  const release = rel.json.releases[0].id
  const v = await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'pr', versionId: `versions.${release}.pr`, document: { _type: 'project', title: 'In a release' } }])
  assert.equal(v.status, 200, v.text)
  assert.equal((await h.call('POST', ROWS('tasks-here'), { body: { page: 'pr' } })).json.error.code, 'page_not_found', 'not in the drafts')
  const r = await h.call('POST', ROWS('tasks-here'), { body: { page: `versions.${release}.pr` } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.groq.params.page, 'pr', '"@page" is the page\'s id')
  const tasksOnly = await h.token(['content:read'], { types: { read: ['task'], write: null } })
  assert.equal((await h.call('POST', ROWS('tasks-here'), { token: tasksOnly, body: { page: `versions.${release}.pr` } })).status, 404)
})

test('MCP: query_view and export_csv take pageId, block and linked (described, annotated); the text form shows linked', async () => {
  const agent = await h.token(['content:read', 'content:write'])
  const tools = (await mcp(agent, 'tools/list', {})).result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> }; annotations?: Record<string, unknown> }[]
  for (const name of ['query_view', 'export_csv']) {
    const t = tools.find((x) => x.name === name)!
    for (const k of ['pageId', 'block', 'linked']) assert.ok(k in t.inputSchema.properties, `${name}.${k}`)
    assert.equal(t.annotations?.readOnlyHint, true, name)
  }
  assert.match(tools.find((x) => x.name === 'upsert_view')!.description, /@page/)
  assert.match(tools.find((x) => x.name === 'query_view')!.description, /A linked view: pageId \(for "@page"\) and block, or linked/)
  const r = await call(agent, 'query_view', { id: 'tasks-here', pageId: 'pa' })
  assert.ok(!r.isError, r.text)
  assert.deepEqual(r.json.rows.map((x: any) => x._id).sort(), ['t1', 't2'], 'the agent token reads no private documents')
  const b = await call(agent, 'query_view', { id: 'all-tasks', pageId: 'pa', block: 'lv2' })
  assert.deepEqual(b.json.rows.map((x: any) => x._id), ['t1'])
  const l = await call(agent, 'query_view', { id: 'all-tasks', pageId: 'pb', linked: { filter: [{ field: 'project', op: '==', value: '@page' }] } })
  assert.deepEqual(l.json.rows.map((x: any) => x._id), ['t3'])
  const need = await call(agent, 'query_view', { id: 'tasks-here' })
  assert.ok(need.isError)
  assert.match(need.text, /view_needs_page/)
  const csv = await call(agent, 'export_csv', { id: 'tasks-here', pageId: 'pb' })
  assert.ok(!csv.isError, csv.text)
  assert.equal(csv.json.rows, 1)
  const read = await call(agent, 'get_document', { format: 'text',  id: 'pa' })
  assert.ok(!read.isError, read.text)
  assert.match(read.text, /linked/)
  // Denial: the private project is out of the agent's reach.
  const denied = await call(agent, 'query_view', { id: 'tasks-here', pageId: 'ps' })
  assert.ok(denied.isError)
  assert.ok(!denied.text.includes('MergerTask'))
})
