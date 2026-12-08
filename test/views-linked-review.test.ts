// TES-522 (0.77), the review of feat/views-2: call_api's policy groups for the header and rows routes, the Markdown
// line only where the field takes linked views, no named databaseView member, the block next to a `block` member and
// never inline, view ids that would put a private type's name or someone's personal view on a page, the public view
// without linked views, the database header without a tool of its own (a call_api route), the builder's body with `editor.body: null`, a
// dataset-scoped writer on another dataset's header, and agents that cannot read the embedded type.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { parseCall } from '../src/mcp/api.ts'
import { markdownToBlocks } from '../src/content/markdown.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { PAGE_CORE_TOOLS } from '../src/mcp/server.ts'
import { linkedViewsOf } from '../src/schema/type-editor.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const VIEW = (id: string, ds = 'production') => `/v1/views/documents/${id}?scope=project:${h.pid}&dataset=${ds}`
const HP = (type: string, ds = 'production') => `/v1/projects/${h.pid}/datasets/${ds}/types/${type}/header`
const raw = async (query: string) => (await h.call('POST', `${P}/data/query/production`, { body: { query, perspective: 'raw' } })).json.result
const LINE = '[databaseView: query_view { "id": "tasks" }]'
const types = [
  { name: 'page', type: 'document', editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'databaseView' }] }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'salaryReview', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'task', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'state', type: 'string', options: { list: ['a', 'b'] } }] },
]
const issuesOf = async (doc: Record<string, unknown>) => {
  const r = await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'drafts.v', ...doc }] } })
  assert.equal(r.status, 200, r.text)
  return [...r.json.results[0].errors, ...r.json.results[0].warnings] as { code: string; path: string; level: string; message?: string }[]
}

test('setup', async () => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal(r.status, 200, r.text)
  assert.equal((await h.call('PUT', VIEW('tasks'), { body: { type: 'task', name: 'Tasks', kind: 'table' } })).status, 201)
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('PUT', VIEW('mine'), { token: writer, body: { type: 'task', name: 'Mine', kind: 'table', personal: true } })).status, 201)
  assert.equal((await h.call('PUT', VIEW('salaries'), { body: { type: 'salaryReview', name: 'Salaries', kind: 'table' } })).status, 201)
})

test('1. call_api: the header and the rows routes have content groups; rows and export are reads', () => {
  const at = (method: string, rest: string) => parseCall({ method, path: `/v1/projects/demo${rest}`, body: {} })
  assert.equal(at('PATCH', '/datasets/production/types/post/header').group, 'content.write')
  assert.equal(at('GET', '/datasets/production/types/post/header').group, 'content.read')
  for (const r of ['rows', 'export']) {
    const c = at('POST', `/datasets/production/views/x/${r}`)
    assert.deepEqual([c.group, c.readOnly], ['content.read', true], r)
  }
  assert.equal(at('PATCH', '/datasets/production').group, 'admin.datasets', 'a dataset itself stays an admin write')
})

test('2. the Markdown line is a linked view only where the field takes one; a named member is refused', async () => {
  assert.equal(markdownToBlocks(LINE)[0]._type, 'block', 'without the member: text')
  assert.equal(markdownToBlocks(LINE, { linkedViews: true })[0]._type, 'databaseView')
  const c = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'n1', attributes: { _type: 'note', title: 'N', text: `Docs:\n\n${LINE}` } }] } })
  assert.equal(c.status, 200, c.text)
  const text = await raw('*[_id == "drafts.n1"][0].text')
  assert.deepEqual(text.map((b: any) => b._type), ['block', 'block'], 'a field without linked views keeps the line as text')
  assert.match(text[1].children[0].text, /databaseView: query_view/)
  const p = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'page', title: 'P', body: `Tasks:\n\n${LINE}` } }] } })
  assert.equal(p.status, 200, p.text)
  assert.deepEqual((await raw('*[_id == "drafts.p1"][0].body')).map((b: any) => b._type), ['block', 'databaseView'])
  const named = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy?dryRun=true`, { body: { schema: { types: [{ name: 'x', type: 'document', fields: [{ name: 'v', type: 'array', of: [{ type: 'block' }, { type: 'databaseView', name: 'linked' }] }] }] } } })
  assert.equal(named.status, 422, named.text)
  assert.match(named.text, /databaseView.*name/)
})

test('4. membership: next to a block member, never inline in one', async () => {
  for (const members of [[{ type: 'databaseView' }], [{ type: 'block', of: [{ type: 'databaseView' }] }]]) {
    const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy?dryRun=true`, { body: { schema: { types: [{ name: 'x', type: 'document', fields: [{ name: 'v', type: 'array', of: members }] }] } } })
    assert.equal(r.status, 422, `${JSON.stringify(members)}: ${r.text}`)
    assert.match(r.text, /databaseView/)
  }
})

test('5. typegen: the block\'s _type is optional like the other article blocks', () => {
  const ts = generateTypes({ types: [types[0]] } as never, ['en'])
  assert.match(ts, /export interface SepareDatabaseView \{ _type\?: "databaseView"; view: string; filter\?: unknown\[\]; sort\?: /)
})

test('3. validation: no private or unknown type in a default id, no personal view; a missing view warns', async () => {
  const issue = async (view: string) => (await issuesOf({ _type: 'page', title: 'X', body: [{ _type: 'databaseView', _key: 'k', view }] })).filter((i) => i.path.startsWith('body[0]'))
  const priv = await issue('default.salaryReview.table')
  assert.ok(priv.some((i) => i.level === 'error' && i.code === 'view_unavailable'), JSON.stringify(priv))
  const unknown = await issue('default.nothere.table')
  assert.ok(unknown.some((i) => i.level === 'error' && i.code === 'view_unavailable'), JSON.stringify(unknown))
  const personal = await issue('mine')
  assert.ok(personal.some((i) => i.level === 'error' && i.code === 'view_unavailable' && /personal/.test(i.message ?? '')), JSON.stringify(personal))
  const missing = await issue('gone-view')
  assert.ok(missing.length && missing.every((i) => i.level === 'warning' && i.code === 'view_missing'), JSON.stringify(missing))
  assert.deepEqual(await issue('tasks'), [])
  assert.deepEqual(await issue('default.task.table'), [])
})

test('3. the public view of a document has no linked views', async () => {
  const c = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'pub1', attributes: { _type: 'page', title: 'Public', body: [
      { _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Hi', marks: [] }] },
      { _type: 'databaseView', _key: 'k1', view: 'tasks' }, { _type: 'databaseView', _key: 'k2', view: 'salaries' }] } },
    { actionType: 'sanity.action.document.publish', publishedId: 'pub1', draftId: 'drafts.pub1' },
  ] } })
  assert.equal(c.status, 200, c.text)
  const q = encodeURIComponent('*[_id == "pub1"][0]{body}')
  const anon = await h.call('GET', `${P}/data/query/production?query=${q}`, { anonymous: true })
  assert.equal(anon.status, 200, anon.text)
  assert.deepEqual(anon.json.result.body.map((b: any) => b._type), ['block'])
  assert.ok(!anon.text.includes('salaries') && !anon.text.includes('databaseView'))
  const doc = await h.call('GET', `${P}/data/doc/production/pub1`, { anonymous: true })
  assert.ok(!doc.text.includes('databaseView'), doc.text)
  const reader = await h.token(['content:read'])
  const team = await h.call('GET', `${P}/data/query/production?query=${q}`, { token: reader })
  assert.deepEqual(team.json.result.body.map((b: any) => b._type), ['block', 'databaseView', 'databaseView'], 'a project reader keeps them')
})

test('9. the database header has no tool: call_api reaches its route (0.121)', () => {
  assert.ok(!PAGE_CORE_TOOLS.includes('set_database_header'))
})

test('10. the builder: editor.body null means no body, no fallback', () => {
  const pt = { name: 'notes', type: 'array', of: [{ type: 'block' }] }
  assert.deepEqual(linkedViewsOf({ name: 't', type: 'document', editor: { mode: 'document', body: null }, fields: [pt] }), { body: null, on: false })
  assert.equal(linkedViewsOf({ name: 't', type: 'document', editor: { mode: 'document' }, fields: [pt] }).body, 'notes')
})

test('a dataset-scoped writer cannot change another dataset\'s header', async () => {
  assert.ok([200, 201].includes((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status))
  const staging = await h.token(['content:read', 'content:write'], { datasets: ['staging'] })
  const r = await h.call('PATCH', HP('task'), { token: staging, body: { description: 'From staging' } })
  assert.equal(r.status, 403, r.text)
  assert.deepEqual((await h.call('GET', HP('task'))).json.header, {})
  assert.equal((await h.call('PATCH', HP('task', 'staging'), { token: staging, body: { description: 'Staging' } })).status, 200)
})

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  return { isError: !!(r.error || r.result?.isError), text }
}

test('MCP: an agent that cannot read the embedded type reads the page but not the view', async () => {
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 't1', _type: 'task', title: 'Secret task title', state: 'a' } }] } })
  const pageOnly = await h.token(['content:read'], { types: { read: ['page'], write: null } })
  const page = await mcp(pageOnly, 'get_document', { format: 'text',  id: 'p1' })
  assert.ok(!page.isError, page.text)
  assert.match(page.text, /databaseView: query_view/)
  assert.ok(!page.text.includes('Secret task title'))
  const rows = await mcp(pageOnly, 'query_view', { id: 'tasks' })
  assert.ok(rows.isError, rows.text)
  assert.match(rows.text, /view_not_found/)
  assert.ok(!rows.text.includes('Secret task title'))
})
