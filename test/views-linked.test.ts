// TES-522 (0.77, TES-482 milestone 2): linked views in a page. The `databaseView` block of rich text names a saved
// view of another type ({ _type: "databaseView", _key, view }); whoever reads the page reads the view's rows with their
// own access (the view by id, its rows, MCP query_view). The schema accepts the member only inside an array; values are
// checked (a view id, no stray keys); Markdown and read_page carry it as one line; a reader who cannot read the view's
// type, a deleted view or type, someone else's personal view all answer 404 (no rows, titles or counts); private
// documents stay out of the rows; a view whose field the schema lost still answers, with a warning.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { blocksToMarkdown, markdownToBlocks } from '../src/content/markdown.ts'
import { LINKED_VIEW_ID } from '../src/schema/fields/types/database-view.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const VIEW = (id: string) => `/v1/views/documents/${id}?scope=project:${h.pid}&dataset=production`
const ROWS = (id: string) => `/v1/projects/${h.pid}/datasets/production/views/${id}/rows`
const linked = (view: unknown, key = 'lv1') => ({ _type: 'databaseView', _key: key, view })

const types = (extra: Record<string, unknown>[] = []) => [
  { name: 'project', type: 'document', editor: { mode: 'document' }, fields: [
    { name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'databaseView' }] },
  ] },
  { name: 'task', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'state', type: 'string', options: { list: ['todo', 'done'] } }, { name: 'points', type: 'number' }, ...extra,
  ] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'vault', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
]
const deploy = async (t: unknown[], force = false) => { const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: t }, ...(force ? { force: true } : {}) } }); assert.equal(r.status, 200, r.text); return r }
const raw = async (query: string, token?: string) => (await h.call('POST', `${P}/data/query/production`, { token, body: { query, perspective: 'raw' } })).json.result

test('setup: projects with a body, tasks (one private), a private type and saved views', async () => {
  await deploy(types())
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 't1', _type: 'task', title: 'Write the brief', state: 'todo', points: 3 } },
    { createOrReplace: { _id: 't2', _type: 'task', title: 'Ship it', state: 'done', points: 5 } },
    { createOrReplace: { _id: 't3', _type: 'task', title: 'SecretTask', state: 'todo', points: 100, _visibility: 'private' } },
    { createOrReplace: { _id: 'v1', _type: 'vault', title: 'Vault item' } },
  ] } })
  assert.equal(m.status, 200, m.text)
  for (const [id, body] of [
    ['tasks-table', { type: 'task', name: 'All tasks', kind: 'table', columns: ['state', 'points'] }],
    ['tasks-board', { type: 'task', name: 'By state', kind: 'board', groupBy: 'state' }],
    ['vault-table', { type: 'vault', name: 'Vault', kind: 'table' }],
  ] as const) assert.equal((await h.call('PUT', VIEW(id), { body })).status, 201)
})

test('schema: databaseView is a member of an array, never a field of its own', async () => {
  const bad = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy?dryRun=true`, { body: { schema: { types: [{ name: 'x', type: 'document', fields: [{ name: 'v', type: 'databaseView' }] }] } } })
  assert.equal(bad.status, 422, bad.text)
  assert.match(bad.text, /databaseView.*block of rich text/)
  const ok = await h.call('GET', `/v1/field-types`)
  const def = ok.json.fieldTypes.find((t: any) => t.name === 'databaseView')
  assert.ok(def, 'listed in the field types')
  assert.match(def.agentHint, /list_views/)
  assert.ok(LINKED_VIEW_ID.test('tasks-table') && LINKED_VIEW_ID.test('default.task.table') && !LINKED_VIEW_ID.test('default.task.chart') && !LINKED_VIEW_ID.test('a b'))
})

test('writes: a linked view is stored with its view id; the value is checked', async () => {
  const create = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'project', title: 'Launch', body: [
    { _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Our tasks:', marks: [] }] }, linked(' tasks-table ', 'lv1'),
  ] } }] } })
  assert.equal(create.status, 200, create.text)
  const doc = await raw('*[_id == "drafts.p1"][0].body[1]')
  assert.deepEqual(doc, { _type: 'databaseView', _key: 'lv1', view: 'tasks-table' }, 'trimmed, nothing added')
  const check = async (block: unknown) => (await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'drafts.px', _type: 'project', title: 'X', body: [block] }] } })).json
  const issues = (r: any) => [...r.results[0].errors, ...r.results[0].warnings]
  const missing = issues(await check(linked(undefined)))
  assert.ok(missing.some((i: any) => i.code === 'required' && /view$/.test(i.path) && i.level === 'error' && /list_views/.test(i.hint)), JSON.stringify(missing))
  const wrong = issues(await check(linked('not a view id')))
  assert.ok(wrong.some((i: any) => i.code === 'type_mismatch' && /view$/.test(i.path)), JSON.stringify(wrong))
  const extra = issues(await check({ ...linked('tasks-table'), title: 'Leaked title' }))
  assert.ok(extra.some((i: any) => i.code === 'unknown_field' && i.level === 'warning'), JSON.stringify(extra))
  // A field that does not allow linked views refuses the block.
  const note = await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'drafts.n1', _type: 'note', title: 'N', text: [linked('tasks-table')] }] } })
  assert.ok(note.json.results[0].errors.some((i: any) => i.code === 'unknown_member_type' && i.path === 'text[0]'), note.text)
})

test('Markdown: read_page and get_document write the block as one line that reads back as the block', async () => {
  const md = blocksToMarkdown([{ _type: 'block', _key: 'a', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Tasks:', marks: [] }] }, linked('tasks-table')])
  assert.equal(md, 'Tasks:\n\n[databaseView: query_view { "id": "tasks-table" }]')
  const back = markdownToBlocks(md, { linkedViews: true }) // a field with a databaseView member
  assert.deepEqual([back[0]._type, back[1]._type, (back[1] as any).view], ['block', 'databaseView', 'tasks-table'])
  assert.equal(markdownToBlocks('Not a block: [databaseView: query_view { "id": "x" }] inline', { linkedViews: true })[0]._type, 'block', 'only a line of its own')
  // An agent writes it as Markdown in a page body.
  const w = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'project', title: 'From Markdown', body: 'Board:\n\n[databaseView: query_view { "id": "tasks-board" }]' } }] } })
  assert.equal(w.status, 200, w.text)
  const body = await raw('*[_id == "drafts.p2"][0].body')
  assert.deepEqual(body.map((b: any) => b._type), ['block', 'databaseView'])
  assert.equal(body[1].view, 'tasks-board')
})

test('a reader of both types reads the linked view\'s rows; private documents stay out', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['*'], write: null } }) // every type, without private content
  const view = await h.call('GET', VIEW('tasks-table'), { token: reader })
  assert.equal(view.status, 200, view.text)
  assert.equal(view.json.view.type, 'task')
  const rows = await h.call('POST', ROWS('tasks-table'), { token: reader, body: {} })
  assert.equal(rows.status, 200, rows.text)
  assert.deepEqual(rows.json.rows.map((r: any) => r._id).sort(), ['t1', 't2'])
  assert.equal(rows.json.total, 2, 'the private task is not counted')
  assert.ok(!rows.text.includes('SecretTask'))
})

test('a reader of the page who cannot read the view\'s type gets 404: no rows, titles or counts', async () => {
  const pageOnly = await h.token(['content:read'], { types: { read: ['project'], write: null } })
  const page = await h.call('POST', `${P}/data/query/production`, { token: pageOnly, body: { query: '*[_id == "p1"][0].body[1]', perspective: 'drafts' } })
  assert.deepEqual(page.json.result, { _type: 'databaseView', _key: 'lv1', view: 'tasks-table' }, 'the page holds the view id only')
  for (const [method, path, body] of [['GET', VIEW('tasks-table'), undefined], ['POST', ROWS('tasks-table'), {}], ['POST', ROWS('tasks-board'), { limit: 1 }], ['POST', `/v1/projects/${h.pid}/datasets/production/views/tasks-table/export`, {}]] as const) {
    const r = await h.call(method, path, { token: pageOnly, body })
    assert.equal(r.status, 404, `${method} ${path}: ${r.text}`)
    for (const leak of ['Write the brief', 'Ship it', '"total"', 'All tasks']) assert.ok(!r.text.includes(leak), `${path} leaks ${leak}`)
  }
  // A private type: also for a reader of "every type".
  const everyType = await h.token(['content:read'], { types: { read: ['*'], write: null } })
  for (const r of [await h.call('GET', VIEW('vault-table'), { token: everyType }), await h.call('POST', ROWS('vault-table'), { token: everyType, body: {} })]) {
    assert.equal(r.status, 404, r.text)
    assert.ok(!r.text.includes('Vault item'))
  }
  // Someone else's personal view: 404 too.
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('PUT', VIEW('mine'), { token: writer, body: { type: 'task', name: 'Mine', kind: 'table', personal: true } })).status, 201)
  assert.equal((await h.call('GET', VIEW('mine'), { token: everyType })).status, 404)
  assert.equal((await h.call('POST', ROWS('mine'), { token: everyType, body: {} })).status, 404)
  assert.equal((await h.call('GET', VIEW('mine'), { token: writer })).status, 200, 'its owner reads it')
})

test('the embedded view deleted, or its type removed: 404 view_not_found / not_found, the page keeps the block', async () => {
  assert.equal((await h.call('PUT', VIEW('tasks-gone'), { body: { type: 'task', name: 'Gone', kind: 'list' } })).status, 201)
  assert.equal((await h.call('DELETE', VIEW('tasks-gone'))).status, 200)
  const gone = await h.call('GET', VIEW('tasks-gone'))
  assert.equal(gone.status, 404)
  assert.equal(gone.json.error.code, 'view_not_found')
  assert.equal((await h.call('POST', ROWS('tasks-gone'), { body: {} })).status, 404)
  // The type goes away: its views and default views answer 404; the page still validates (the block names an id only).
  const t = types()
  await deploy([t[0], t[2], t[3]], true)
  for (const id of ['tasks-table', 'default.task.table']) {
    assert.equal((await h.call('GET', VIEW(id))).status, 404, id)
    assert.equal((await h.call('POST', ROWS(id), { body: {} })).status, 404, id)
  }
  const page = await h.call('POST', `${P}/data/validate/production`, { body: { ids: ['drafts.p1'] } })
  assert.equal(page.status, 200, page.text)
  assert.deepEqual(page.json.results[0].errors, [], 'the block names an id only: nothing to fix in the page')
  await deploy(types(), true)
  assert.equal((await h.call('GET', VIEW('tasks-table'))).status, 200, 'the view is back with its type')
})

test('a view that refers to a removed field still shows its rows, with a warning', async () => {
  await deploy(types([{ name: 'due', type: 'date' }]))
  assert.equal((await h.call('PUT', VIEW('tasks-due'), { body: { type: 'task', name: 'Due', kind: 'table', columns: ['due', 'state'], sort: [{ field: 'due', dir: 'asc' }] } })).status, 201)
  await deploy(types(), true)
  const r = await h.call('POST', ROWS('tasks-due'), { body: {} })
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.warnings?.some((w: string) => /due/.test(w)), JSON.stringify(r.json.warnings))
  assert.deepEqual(r.json.rows.map((x: any) => x._id).sort(), ['t1', 't2', 't3'])
  assert.ok(r.json.rows.every((x: any) => !('due' in x.values)))
})

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: an agent adds a linked view with the page tools, reads it with read_page and query_view', async () => {
  const agent = await h.token(['content:read', 'content:write'])
  const created = await mcp(agent, 'create_document', { type: 'project', id: 'p3', attributes: { title: 'Agent page', body: [linked('tasks-board', 'k1')] } })
  assert.ok(!created.isError, created.text)
  const strict = await mcp(agent, 'create_document', { type: 'project', id: 'p4', attributes: { title: 'No view', body: [{ _type: 'databaseView', _key: 'k2' }] } })
  assert.ok(strict.isError, 'a block without a view is refused (strict)')
  assert.match(strict.text, /view/)
  const edit = await mcp(agent, 'edit_document', { id: 'p3', insert: { after: 'body[-1]', items: [linked('tasks-table', 'k3')] } })
  assert.ok(!edit.isError, edit.text)
  const read = await mcp(agent, 'get_document', { format: 'text',  id: 'p3' })
  assert.ok(!read.isError, read.text)
  assert.match(read.text, /\[databaseView: query_view \{ \\?"id\\?": \\?"tasks-board\\?", \\?"pageId\\?": \\?"p3\\?", \\?"block\\?": \\?"k1\\?" \}\]/) // TES-522: the page and the block, ready for query_view
  assert.match(read.text, /tasks-table/)
  const rows = await mcp(agent, 'query_view', { id: 'tasks-board', limit: 1 })
  assert.ok(!rows.isError, rows.text)
  assert.ok(rows.json.groups.length >= 2)
  const pageOnly = await h.token(['content:read'], { types: { read: ['project'], write: null } })
  const denied = await mcp(pageOnly, 'query_view', { id: 'tasks-board' })
  assert.ok(denied.isError)
  assert.ok(!denied.text.includes('Ship it'))
})
