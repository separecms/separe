// TES-453: MCP access to documents and Notion-style pages, as a real agent meets it (scripts/mcp-smoke.mjs walks the
// same paths against a seeded server; test/mcp-smoke-tools.test.ts keeps it in step). The default tool list follows the
// content model (page trees and Notion-style pages bring the page tree tools; views are in the toolset "pages"),
// get_document { format: "text" } returns a page's icon, cover and properties, private types a
// credential was not granted are named in hints, every denial has a hint, moves of published pages and terms are
// publishing for "Ask before publishing", and read_docs cuts the longest docs pages.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { CORE_TOOLS, PAGE_CORE_TOOLS } from '../src/mcp/server.ts'
import { ungrantedHint } from '../src/mcp/tools/search.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { READ_DOCS_MAX } from '../src/mcp/tools/orientation.ts'

const h = await securityHarness()
const { call, http, pid } = h
after(() => h.cleanup())

const NOTE = { name: 'note', type: 'document', title: 'Note', fields: [{ name: 'title', type: 'string' }] }
const KB = { name: 'kb', type: 'document', title: 'Help page', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }
const WIKI = {
  name: 'wiki', type: 'document', title: 'Wiki page', tree: { maxDepth: 3 }, visibility: 'private',
  editor: { mode: 'document', properties: ['state', 'tags', 'minutes', 'confidential', 'related'], icon: true, cover: true },
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'state', type: 'string', title: 'State', options: { list: [{ value: 'current', title: 'Current' }, { value: 'review', title: 'Needs review' }] } },
    { name: 'tags', type: 'array', title: 'Tags', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'minutes', type: 'number', title: 'Reading time' },
    { name: 'confidential', type: 'boolean', title: 'Confidential' },
    { name: 'related', type: 'array', title: 'Related', of: [{ type: 'reference', to: [{ type: 'wiki' }] }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ],
}
const TOPIC = { name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: true } }
const deploy = async (types: unknown[]) => assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)

let rpcId = 0
const rpc = async (token: string, method: string, params: unknown = {}, path = '/mcp') => {
  const r = await http.request(`http://cms.test${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) })
  return await r.json() as any
}
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const j = await rpc(token, 'tools/call', { name, arguments: args })
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}
const listed = async (token: string) => ((await rpc(token, 'tools/list')).result.tools as any[]).map((t) => t.name as string)

let admin = ''
before(async () => { admin = await h.token(['admin']) })

test('the default tool list follows the content model: page trees and Notion-style pages add the page tree tools (views are their toolset)', async () => {
  await deploy([NOTE])
  const plain = await listed(admin)
  assert.deepEqual(plain.sort(), CORE_TOOLS.filter((n) => n !== 'list_projects').sort())
  await deploy([NOTE, KB])
  const pages = await listed(admin)
  for (const n of PAGE_CORE_TOOLS) assert.ok(pages.includes(n), n)
  assert.deepEqual(PAGE_CORE_TOOLS, ['get_page_tree', 'get_backlinks', 'move_page', 'list_mentionable_people']) // TES-901: mentions in page text
  await deploy([NOTE, KB, WIKI, TOPIC])
  const notion = await listed(admin)
  for (const n of PAGE_CORE_TOOLS) assert.ok(notion.includes(n), n)
  for (const n of ['read_page', 'search_knowledge', 'list_views', 'query_view', 'upsert_view', 'sync_page_structure', 'delete_view']) assert.ok(!notion.includes(n), `${n}: in its toolset, not the core list`)
  const views = (await rpc(admin, 'tools/list', {}, '/mcp?toolsets=core,pages')).result.tools.map((t: any) => t.name)
  for (const n of ['list_views', 'query_view', 'upsert_view', 'delete_view', 'export_csv']) assert.ok(views.includes(n), n)
  const init = (await rpc(admin, 'initialize', { protocolVersion: '2025-11-25' })).result.instructions as string
  assert.match(init, /Tools loaded: core \(with get_page_tree, get_backlinks, move_page, list_mentionable_people for this project's page trees/)
  // get_project_context reports them as loaded; an explicit toolset list without core does not get them.
  const ctx = await mcp(admin, 'get_project_context', { setup: false, tools: true })
  assert.ok(ctx.data.tools.loaded.includes('get_page_tree') && !ctx.data.tools.loaded.includes('query_view'))
  assert.ok(ctx.data.toolsets.available.some((g: any) => g.name === 'pages' && g.tools.includes('query_view')), JSON.stringify(ctx.data.toolsets.available))
  const onlyMedia = (await rpc(admin, 'tools/list', {}, '/mcp?toolsets=media')).result.tools.map((t: any) => t.name)
  assert.ok(!onlyMedia.includes('get_page_tree'))
})

test('read_page: icon, cover, properties (choices by title, references by page title) and per-document properties', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=cover.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const asset = up.json.document._id as string
  const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'w-root', _type: 'wiki', title: 'Writing', icon: '✍️', state: 'current' } },
    { createOrReplace: { _id: 'w-style', _type: 'wiki', title: 'Style rules', parent: { _type: 'reference', _ref: 'w-root' }, icon: '📏', state: 'review', tags: ['style', 'voice'], minutes: 4, confidential: false,
      cover: { _type: 'image', asset: { _type: 'reference', _ref: asset } },
      related: [{ _type: 'reference', _ref: 'w-root', _key: 'r1' }],
      body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Short sentences win.', marks: [] }] }] } },
  ] } })
  assert.equal(r.status, 200, r.text)
  const granted = await h.token(['content:read'], { types: { read: ['*', 'wiki'] } })
  const p = await mcp(granted, 'get_document', { format: 'text',  id: 'w-style' })
  assert.ok(p.ok, JSON.stringify(p.data))
  assert.equal(p.data.icon, '📏')
  assert.deepEqual(p.data.cover, { asset })
  const by = Object.fromEntries(p.data.properties.map((x: any) => [x.name, x]))
  assert.deepEqual(Object.keys(by), ['state', 'tags', 'minutes', 'confidential', 'related'])
  assert.equal(by.state.text, 'Needs review')
  assert.equal(by.state.value, 'review')
  assert.equal(by.tags.text, 'style, voice')
  assert.equal(by.minutes.text, '4')
  assert.equal(by.confidential.text, 'no')
  assert.equal(by.related.text, 'Writing')
  for (const line of ['State: Needs review', 'Tags: style, voice', 'Reading time: 4', 'Confidential: no', 'Related: Writing', 'Short sentences win.']) assert.ok(p.data.text.includes(line), line)
  assert.ok(!p.data.text.includes(asset) && !/icon|parent/i.test(p.data.text), 'structure and built-ins are not in the text')
  assert.deepEqual(p.data.breadcrumb, ['Writing'])
  // Documents that are not Notion-style pages have no properties block, just the text.
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'n1', _type: 'note', title: 'A note' } }] } })
  const n = await mcp(granted, 'get_document', { format: 'text',  id: 'n1' })
  assert.equal(n.data.properties, undefined)
  assert.match(n.data.text, /title: A note/)
})

test('private types a credential was not granted: empty answers name them, read_page and get_document hint, get_project_context lists them', async () => {
  const reader = await h.token(['content:read'])
  const s = await mcp(reader, 'search_documents', { knowledge: true, q: 'style' })
  assert.deepEqual(s.data.hits, [])
  assert.match(s.data.hint, /wiki is a private type this credential may not read/)
  assert.match(s.data.hint, /do not search again.*Settings › API › Tokens/)
  const t = await mcp(reader, 'get_page_tree', { types: ['wiki'] })
  assert.deepEqual(t.data.tree, [])
  assert.match(t.data.hint, /wiki/)
  for (const format of ['text', 'json']) {
    const tool = `get_document ${format}`
    const r = await mcp(reader, 'get_document', { id: 'w-style', format })
    assert.equal(r.data.code, 'not_found', tool)
    assert.match(r.data.hint, /private types/, tool)
  }
  assert.deepEqual((await mcp(reader, 'get_project_context', { setup: false })).data.privateContent, { readable: [], notGranted: ['wiki'] })
  const granted = await h.token(['content:read'], { types: { read: ['*', 'wiki'] } })
  assert.deepEqual((await mcp(granted, 'get_project_context', { setup: false })).data.privateContent, { readable: ['wiki'], notGranted: [] })
})

test('TES-972: an agent of the project is told where its own reads are set', () => {
  const { token } = h.app.admin.createToken({ projectId: pid, label: 'Writer', permissions: ['content:read'], types: { read: ['*'], write: null } })
  const access = resolveAccess({ kind: 'token', token: { ...token, agentId: 'agt_1' }, via: 'agent' }, pid, () => undefined)
  const { hint } = ungrantedHint(h.app, h.app.project(pid), access)
  assert.match(hint, /wiki is a private type/)
  assert.match(hint, /this agent's settings \(Reads types\)/)
  assert.doesNotMatch(hint, /Settings › API/)
})

test('denials and unknown tools carry a hint', async () => {
  const contributor = await h.token(['content:read', 'content:write'])
  const pub = await mcp(contributor, 'publish', { ids: ['n1'] })
  assert.equal(pub.data.code, 'forbidden')
  assert.match(pub.data.hint, /cannot publish/)
  const reader = await h.token(['content:read'])
  const w = await mcp(reader, 'create_document', { type: 'note', attributes: { title: 'x' } })
  assert.match(w.data.hint, /may write drafts/)
  const prod = await h.token(['content:read'], { datasets: ['production'] })
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
  const ds = await mcp(prod, 'query', { query: 'count(*)', dataset: 'staging' })
  assert.match(ds.data.hint, /limited to other datasets/)
  const unknown = await rpc(reader, 'tools/call', { name: 'no_such_tool', arguments: {} })
  assert.equal(unknown.error.code, -32602)
  assert.equal(unknown.error.data.code, 'unknown_tool')
  assert.ok(unknown.error.data.hint)
})

test('"Ask before publishing" holds moves of published pages and term writes; callers that cannot publish move drafts', async () => {
  const policy = { requireApproval: ['content.publish'] }
  const editor = await h.token(['content:read', 'content:write', 'content:publish'], { policy, types: { read: ['*', 'wiki'] } })
  const move = await mcp(editor, 'move_page', { id: 'w-style', parent: null })
  assert.equal(move.data.status, 'approval_required', JSON.stringify(move.data))
  assert.ok((await mcp(editor, 'move_page', { id: 'w-style', parent: null, dryRun: true })).data.dryRun, 'a dry run runs at once')
  const sync = await mcp(editor, 'sync_page_structure', { type: 'wiki' })
  assert.equal(sync.data.status, 'approval_required')
  assert.equal((await mcp(editor, 'upsert_terms', { taxonomy: 'topic', terms: [{ title: 'Design' }] })).data.status, 'approval_required')
  const drafts = await mcp(editor, 'upsert_terms', { taxonomy: 'topic', terms: [{ title: 'Design', code: 'design' }], publish: false })
  assert.ok(drafts.ok && drafts.data.status !== 'approval_required', JSON.stringify(drafts.data))
  assert.equal((await mcp(editor, 'move_page', { id: 'drafts-only', parent: null })).data.status, 'approval_required') // a term (move_term is gone)
  assert.equal((await mcp(editor, 'call_api', { method: 'POST', path: `/v1/projects/${h.pid}/embeds/refresh`, body: {} })).data.status, 'approval_required')
  // The same policy on a token that cannot publish: the move only changes drafts, so it runs.
  const contributor = await h.token(['content:read', 'content:write'], { policy, types: { read: ['*', 'wiki'] } })
  const m = await mcp(contributor, 'move_page', { id: 'w-style', parent: null })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.equal(m.data.dryRun, false)
  assert.ok(m.data.results.every((x: any) => x.id.startsWith('drafts.')))
})

test('read_docs: the longest pages come back cut before a heading, with every anchor', async () => {
  // TES-721: the plugin API reference is split; the generated automation reference stays long.
  const r = await mcp(admin, 'read_docs', { path: 'reference/automations.md' })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.equal(r.data.truncated, true)
  assert.ok(r.data.markdown.length <= READ_DOCS_MAX && r.data.chars > READ_DOCS_MAX)
  assert.ok(r.data.headings.length > 10 && r.data.hint)
  const section = await mcp(admin, 'read_docs', { path: 'reference/automations.md', anchor: r.data.headings.at(-1).anchor })
  assert.ok(section.ok && !section.data.truncated)
  // A page under the limit comes back whole. (The index, README.md, grows with every page and may be cut like any long page.)
  const short = await mcp(admin, 'read_docs', { path: 'getting-started/ecosystem.md' })
  assert.equal(short.data.truncated, undefined)
  // TES-721: the error codes index fits whole; a moved page answers from its new path.
  assert.equal((await mcp(admin, 'read_docs', { path: 'reference/http-api/error-codes.md' })).data.truncated, undefined)
  const moved = await mcp(admin, 'read_docs', { path: 'self-hosting/ai.md' })
  assert.ok(moved.ok && moved.data.path === 'guides/ai.md' && moved.data.redirectedFrom === 'self-hosting/ai.md', JSON.stringify(moved.data).slice(0, 200))
})
