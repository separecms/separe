// 0.37 (K1, TES-375): page trees and the knowledge base for agents. The `tree` type option (meta-validation, built-in
// parent + order, typegen, schema diff), validation (cycles, maxDepth, a parent of another type), moving a page with its
// subtree, deleting a page with children (refused; re-parented on request), the tree API with its denial paths, and the
// MCP tools search_documents { knowledge } / get_page_tree / read_page / move_page with the caller's access (private datasets, dataset
// scopes, read types) and agent policies.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { defineType } from '../sdk/schema.js'
import { readPage, searchKnowledge } from '../src/ai/knowledge.ts'

const h = await securityHarness()
const { app, call, http, pid } = h
after(() => h.cleanup())

const KB_PAGE = { name: 'kbPage', type: 'document', title: 'Handbook page', tree: { maxDepth: 3 }, fields: [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'summary', type: 'text' },
  { name: 'body', type: 'array', of: [{ type: 'block' }] },
] }
const NOTE = { name: 'note', type: 'document', title: 'Note', fields: [{ name: 'title', type: 'string' }] }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const block = (text: string) => [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text, marks: [] }] }]

const mutate = (ds: string, mutations: unknown[], opts: Record<string, unknown> = {}) => call('POST', `/p/${pid}/v1/data/mutate/${ds}`, { body: { mutations }, ...opts })
const tree = (ds: string, type: string, qs = '', opts: Record<string, unknown> = {}) => call('GET', `/p/${pid}/v1/tree/${ds}/${type}${qs}`, opts)
const mcp = async (secret: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}

let owner = ''
let notesUser: Awaited<ReturnType<typeof h.member>>['user'] | null = null
before(async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [KB_PAGE, NOTE] } } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'handbook', visibility: 'private' } })).status, 201)
  // handbook: Engineering › On-call › Escalation; People › Holidays; production: one public note.
  const r = await mutate('handbook', [
    { createOrReplace: { _id: 'eng', _type: 'kbPage', title: 'Engineering', order: 10 } },
    { createOrReplace: { _id: 'people', _type: 'kbPage', title: 'People', order: 20 } },
    { createOrReplace: { _id: 'oncall', _type: 'kbPage', title: 'On-call', parent: ref('eng'), summary: 'Who answers the pager and when.', order: 10 } },
    { createOrReplace: { _id: 'deploys', _type: 'kbPage', title: 'Deploys', parent: ref('eng'), order: 20 } },
    { createOrReplace: { _id: 'escalation', _type: 'kbPage', title: 'Escalation', parent: ref('oncall'), body: block('Page the incident commander after 15 minutes without an answer.') } },
    { createOrReplace: { _id: 'holidays', _type: 'kbPage', title: 'Holidays', parent: ref('people'), body: block('Everyone gets 25 days of paid holidays.') } },
  ])
  assert.equal(r.status, 200, r.text)
  assert.equal((await mutate('production', [{ createOrReplace: { _id: 'n1', _type: 'note', title: 'Holidays in the office' } }])).status, 200)
  owner = await h.token(['content:read', 'content:write', 'content:publish'])
})

test('meta-validation: the tree option, its keys and the built-in field names', () => {
  const issues = (t: Record<string, unknown>) => checkSchema({ types: [t] }).map((i) => `${i.path}: ${i.message}`)
  assert.deepEqual(issues(KB_PAGE), [])
  assert.match(issues({ ...KB_PAGE, type: 'object' }).join('\n'), /Only document types can be trees/)
  assert.match(issues({ ...KB_PAGE, tree: { maxDepth: 0 } }).join('\n'), /maxDepth must be an integer from 1 to 20/)
  assert.match(issues({ ...KB_PAGE, tree: { depth: 2 } }).join('\n'), /Unknown tree option "depth"/)
  assert.match(issues({ ...KB_PAGE, tree: { orderable: 'yes' } }).join('\n'), /orderable must be true or false/)
  assert.match(issues({ ...KB_PAGE, tree: true }).join('\n'), /tree must be an object/)
  assert.match(issues({ ...KB_PAGE, singleton: true }).join('\n'), /cannot be a singleton/)
  assert.match(issues({ ...KB_PAGE, taxonomy: { hierarchical: true } }).join('\n'), /taxonomy already has a term tree/)
  assert.match(issues({ ...KB_PAGE, fields: [...KB_PAGE.fields, { name: 'parent', type: 'reference', to: [{ type: 'kbPage' }] }] }).join('\n'), /"parent" is built into every tree page/)
  // The SDK helper refuses the obvious mistakes early.
  assert.throws(() => defineType({ name: 'x', type: 'object', tree: {}, fields: [] } as never), /"tree" needs a document type/)
  assert.deepEqual(defineType({ name: 'kb', type: 'document', tree: { maxDepth: 2 } }).tree, { maxDepth: 2 })
})

test('expansion and typegen: built-in parent (same type) and hidden order; orderable: false has no order', () => {
  const t = expandSchema({ types: [KB_PAGE] } as never).types[0]
  const parent = t.fields.find((f) => f.name === 'parent')!
  assert.equal(parent.type, 'reference')
  assert.deepEqual(parent.to, [{ type: 'kbPage' }])
  assert.equal(t.fields.find((f) => f.name === 'order')?.hidden, true)
  assert.deepEqual(t.orderings?.[0].by, [{ field: 'order', direction: 'asc' }])
  assert.deepEqual(t.tree, { maxDepth: 3, orderable: true })
  const flat = expandSchema({ types: [{ ...KB_PAGE, tree: { orderable: false } }] } as never).types[0]
  assert.ok(!flat.fields.some((f) => f.name === 'order'))
  const ts = generateTypes({ types: [KB_PAGE] } as never, ['en'])
  assert.match(ts, /export interface KbPage[^}]*parent\?: [^\n]*Reference/s)
  assert.match(ts, /export interface KbPage[^}]*order\?: number/s)
  // Schema diff: switching the option on is not breaking; a tighter maxDepth is.
  const kinds = (a: unknown, b: unknown) => diffSchemas({ types: [a] } as never, { types: [b] } as never).map((c) => `${c.kind}:${c.breaking}`)
  assert.ok(kinds(NOTE, { ...NOTE, tree: {} }).includes('tree_enabled:false'))
  assert.ok(kinds(KB_PAGE, { ...KB_PAGE, tree: { maxDepth: 2 } }).includes('tree_max_depth_tightened:true'))
})

test('validation: cycles, self-parent, maxDepth and a parent of another type are refused', async () => {
  let r = await mutate('handbook', [{ patch: { id: 'eng', set: { parent: ref('escalation') } } }])
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.details[0].code, 'tree_cycle')
  assert.match(r.json.error.details[0].message, /inside this page's own subtree/)
  r = await mutate('handbook', [{ patch: { id: 'eng', set: { parent: ref('eng') } } }])
  assert.equal(r.json.error.details[0].code, 'tree_cycle')
  // Escalation is level 3 of 3: a child below it is too deep, and moving On-call (2 levels) under Deploys is too.
  r = await mutate('handbook', [{ create: { _id: 'deep', _type: 'kbPage', title: 'Too deep', parent: ref('escalation') } }])
  assert.equal(r.json.error.details[0].code, 'tree_max_depth')
  r = await mutate('handbook', [{ patch: { id: 'oncall', set: { parent: ref('deploys') } } }])
  assert.equal(r.json.error.details[0].code, 'tree_max_depth')
  assert.match(r.json.error.details[0].message, /puts descendants 4 levels deep/)
  assert.equal((await mutate('production', [{ create: { _id: 'n-parent', _type: 'kbPage', title: 'X', parent: ref('n1') } }])).json.error.details[0].code, 'reference_type')
})

test('GROQ: children, breadcrumbs (separe::ancestors / path) and subtrees (separe::descendants) of pages', async () => {
  const q = async (query: string, params: Record<string, unknown> = {}) => {
    const qs = new URLSearchParams({ query })
    for (const [k, v] of Object.entries(params)) qs.set(`$${k}`, JSON.stringify(v))
    const r = await call('GET', `/p/${pid}/v1/data/query/handbook?${qs}`)
    assert.equal(r.status, 200, r.text)
    return r.json.result
  }
  assert.deepEqual(await q('*[_type == "kbPage" && parent._ref == $id] | order(order asc).title', { id: 'eng' }), ['On-call', 'Deploys'])
  assert.deepEqual(await q('*[_id == $id][0]{ "crumbs": separe::ancestors(_id)[].title, "path": separe::path(_id, null, " › ") }', { id: 'escalation' }),
    { crumbs: ['Engineering', 'On-call'], path: 'Engineering › On-call › Escalation' })
  assert.deepEqual((await q('*[_type == "kbPage" && _id in separe::descendants($id)]._id', { id: 'eng' })).sort(), ['deploys', 'eng', 'escalation', 'oncall'])
})

test('tree API: display order, child counts, root with ancestors, depth; denial paths', async () => {
  const r = await tree('handbook', 'kbPage')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`), ['eng', '-oncall', '--escalation', '-deploys', 'people', '-holidays'])
  assert.deepEqual(r.json.type, { name: 'kbPage', title: 'Handbook page', maxDepth: 3, orderable: true })
  assert.equal(r.json.nodes[0].children, 2)
  assert.deepEqual(r.json.nodes[2].path, ['eng', 'oncall'])
  const sub = await tree('handbook', 'kbPage', '?root=oncall&depth=1')
  assert.deepEqual(sub.json.root.ancestors, [{ id: 'eng', title: 'Engineering' }])
  assert.deepEqual(sub.json.nodes.map((n: any) => n.id), ['escalation'])
  assert.equal((await tree('handbook', 'kbPage', '?depth=1')).json.nodes.length, 2)
  assert.equal((await tree('handbook', 'note')).json.error.code, 'not_a_tree')
  // Denied: anonymous, no content:read, a dataset outside the token's scope, a type outside its read scope.
  assert.equal((await tree('handbook', 'kbPage', '', { anonymous: true })).status, 404) // TES-743: a private dataset answers like a missing one
  assert.equal((await tree('handbook', 'kbPage', '', { token: await h.token(['dictionary:register']) })).status, 403)
  assert.equal((await tree('handbook', 'kbPage', '', { token: await h.token(['content:read'], { datasets: ['production'] }) })).status, 403)
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Notes only', permissions: ['content:read'], types: { read: ['note'] } } })
  assert.equal(role.status, 201, role.text)
  const notes = await h.member('notes@kb.test', role.json.role.id)
  notesUser = notes.user
  assert.equal((await tree('handbook', 'kbPage', '', notes)).status, 404)
  const writeDenied = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { ...notes, body: { id: 'deploys', parent: null } })
  assert.equal(writeDenied.status, 403)
})

test('move: a page moves with its subtree; siblings renumber; cycles are refused', async () => {
  let r = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body: { id: 'oncall', parent: 'people', before: 'holidays' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.order, ['oncall', 'holidays'])
  const t = (await tree('handbook', 'kbPage')).json.nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`)
  assert.deepEqual(t, ['eng', '-deploys', 'people', '-oncall', '--escalation', '-holidays'])
  r = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body: { id: 'people', parent: 'escalation' } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'tree_cycle')
  // Dry run changes nothing; then back where it was.
  r = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body: { id: 'oncall', parent: 'eng', index: 0, dryRun: true } })
  assert.equal(r.json.dryRun, true)
  assert.equal((await tree('handbook', 'kbPage', '?root=oncall&depth=1')).json.root.parent, 'people')
  r = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body: { id: 'oncall', parent: 'eng', index: 0 } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.order, ['oncall', 'deploys'])
})

test('move: TES-531 a before/after that is not a sibling or an index that is not a number answers 400 with a hint', async () => {
  const move = (body: object) => call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body: { id: 'oncall', ...body } })
  for (const body of [{ parent: 'eng', before: 'holidays' }, { parent: 'eng', after: 'nope' }, { parent: 'eng', index: 'first' }, { before: 42 }]) {
    const r = await move(body)
    assert.equal(r.status, 400, JSON.stringify(body) + r.text)
    assert.equal(r.json.error.code, 'bad_request')
    assert.ok(r.json.error.hint, 'a hint')
  }
  assert.equal((await tree('handbook', 'kbPage', '?root=oncall&depth=1')).json.root.parent, 'eng', 'nothing moved')
  // A sibling under the new parent is accepted.
  const ok = await move({ parent: 'eng', after: 'deploys' })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.order, ['deploys', 'oncall'])
  assert.equal((await move({ parent: 'eng', before: 'deploys' })).status, 200, 'and back')
})

test('delete: a page with child pages is refused with a hint; whole subtrees and reparenting work', async () => {
  await mutate('handbook', [
    { createOrReplace: { _id: 'tmp', _type: 'kbPage', title: 'Temporary', parent: ref('people'), order: 5 } },
    { createOrReplace: { _id: 'drafts.tmp-a', _type: 'kbPage', title: 'Draft child A', parent: ref('tmp'), order: 10 } },
    { createOrReplace: { _id: 'tmp-b', _type: 'kbPage', title: 'Child B', parent: ref('tmp'), order: 20 } },
  ])
  let r = await mutate('handbook', [{ delete: { id: 'tmp' } }])
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'page_has_children')
  assert.deepEqual(r.json.error.details.children.sort(), ['tmp-a', 'tmp-b'])
  assert.match(r.json.error.hint, /"children": "reparent"/)
  // The MCP delete is refused the same way (a draft-only child counts too).
  const viaMcp = await mcp(owner, 'delete_document', { ids: ['tmp'], dataset: 'handbook', confirm: true })
  assert.equal(viaMcp.ok, false)
  assert.equal(viaMcp.data.code, 'page_has_children')
  // Re-parent: the children take the page's place under People, in their order.
  r = await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/delete`, { body: { id: 'tmp', children: 'reparent' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.reparented, ['tmp-a', 'tmp-b'])
  const people = (await tree('handbook', 'kbPage', '?root=people&depth=1')).json.nodes.map((n: any) => n.id)
  assert.deepEqual(people, ['tmp-a', 'tmp-b', 'holidays'])
  // A subtree deleted in one request is fine.
  r = await mutate('handbook', [{ createOrReplace: { _id: 'sub', _type: 'kbPage', title: 'Sub' } }, { createOrReplace: { _id: 'sub-c', _type: 'kbPage', title: 'Sub child', parent: ref('sub') } }])
  assert.equal(r.status, 200, r.text)
  r = await mutate('handbook', [{ delete: { id: 'sub' } }, { delete: { id: 'sub-c' } }, { delete: { id: 'drafts.tmp-a' } }, { delete: { id: 'tmp-b' } }])
  assert.equal(r.status, 200, r.text)
  assert.equal((await call('POST', `/p/${pid}/v1/tree/handbook/kbPage/delete`, { body: { id: 'holidays', children: 'everything' } })).status, 400)
})

test('MCP: search_documents { knowledge }, get_page_tree, read_page and move_page with citations and breadcrumbs', async () => {
  app.admin.updateProject(pid, { settings: { ai: { knowledge: { sources: [{ dataset: 'handbook' }] } } } } as never)
  const s = await mcp(owner, 'search_documents', { knowledge: true, q: 'incident commander' })
  assert.ok(s.ok, JSON.stringify(s.data))
  assert.deepEqual(s.data.sources, ['handbook'])
  assert.equal(s.data.hits[0].id, 'escalation')
  assert.deepEqual(s.data.hits[0].breadcrumb, ['Engineering', 'On-call'])
  assert.equal(s.data.hits[0].studioUrl, `http://cms.test/admin/p/${pid}/handbook/content/kbPage/escalation`)
  // dataset narrows the search to one dataset (the public note, not the handbook page).
  const pub = await mcp(owner, 'search_documents', { knowledge: true, q: 'holidays', dataset: 'production' })
  assert.deepEqual(pub.data.hits.map((x: any) => x.id), ['n1'])
  const t = await mcp(owner, 'get_page_tree', { dataset: 'handbook', depth: 3 })
  assert.ok(t.ok, JSON.stringify(t.data))
  assert.deepEqual(t.data.tree.map((p: any) => p.id), ['eng', 'people'])
  assert.deepEqual([t.data.page, t.data.total, t.data.pages], [1, 2, 1])
  assert.deepEqual(t.data.tree[0].children.map((p: any) => p.id), ['oncall', 'deploys'])
  assert.equal(t.data.tree[0].children[0].children[0].id, 'escalation')
  const sub = await mcp(owner, 'get_page_tree', { dataset: 'handbook', root: 'oncall' })
  assert.deepEqual(sub.data.root.ancestors, [{ id: 'eng', title: 'Engineering' }])
  const p = await mcp(owner, 'get_document', { format: 'text',  id: 'escalation', dataset: 'handbook' })
  assert.ok(p.ok, JSON.stringify(p.data))
  assert.deepEqual(p.data.breadcrumb, ['Engineering', 'On-call'])
  assert.match(p.data.text, /incident commander/)
  const m = await mcp(owner, 'move_page', { id: 'deploys', parent: null, after: 'people', dataset: 'handbook' })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.deepEqual(m.data.order, ['eng', 'people', 'deploys'])
  const back = await mcp(owner, 'move_page', { id: 'deploys', parent: 'eng', dataset: 'handbook' })
  assert.ok(back.ok, JSON.stringify(back.data))
  // Annotations: the three reads are read-only; move_page is a write.
  const list = await http.request('http://cms.test/mcp?toolsets=core', { method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  const tools = ((await list.json()) as any).result.tools as any[]
  const by = (n: string) => tools.find((x) => x.name === n)
  assert.equal(by('search_knowledge'), undefined, 'the knowledge search is search_documents { knowledge } (DUP-4)')
  for (const n of ['search_documents', 'get_page_tree']) assert.equal(by(n)?.annotations.readOnlyHint, true, n)
  assert.equal(by('move_page')?.annotations.readOnlyHint, false)
  assert.ok(!by('read_page'), 'a page as text is get_document { format: "text" }')
})

test('MCP access: scoped tokens and members never see a private dataset they may not read; policies apply', async () => {
  // A token limited to production: the knowledge sources (handbook) contribute nothing, and naming the dataset is refused.
  const prod = await h.token(['content:read'], { datasets: ['production'] })
  const s = await mcp(prod, 'search_documents', { knowledge: true, q: 'incident commander' })
  assert.ok(s.ok, JSON.stringify(s.data))
  assert.deepEqual(s.data.hits, [])
  for (const [name, args] of [['get_document', { id: 'escalation', dataset: 'handbook', format: 'text' }], ['get_page_tree', { dataset: 'handbook' }], ['search_documents', { knowledge: true, q: 'holidays', dataset: 'handbook' }]] as const) {
    const r = await mcp(prod, name, args)
    assert.equal(r.ok, false, name)
    assert.equal(r.data.code, 'forbidden', name)
  }
  // A member whose role reads notes only gets no pages either (the same service the MCP tools and the assistant use).
  const access = app.identity.access({ kind: 'user', user: notesUser! } as never, pid)
  assert.deepEqual(searchKnowledge(app, access, 'holidays', { sources: [{ dataset: 'handbook' }, { dataset: 'production' }] }).hits.map((x) => x.id), ['n1'])
  assert.throws(() => readPage(app, access, { id: 'holidays', dataset: 'handbook' }), /not found/i)
  // A write-only token has no read tools at all; move_page needs content:write.
  const reader = await h.token(['content:read'])
  const mv = await mcp(reader, 'move_page', { id: 'deploys', parent: null, dataset: 'handbook' })
  assert.equal(mv.ok, false)
  assert.equal(mv.data.code, 'forbidden')
  // Agent policies: a token that needs approval for writes queues move_page; reads run.
  const careful = await h.token(['content:read', 'content:write'], { policy: { requireApproval: ['writes'] } })
  const queued = await mcp(careful, 'move_page', { id: 'deploys', parent: null, dataset: 'handbook' })
  assert.equal(queued.data.status, 'approval_required')
  assert.ok((await mcp(careful, 'get_document', { format: 'text',  id: 'holidays', dataset: 'handbook' })).ok)
  // The assistant's own AI switch does not matter: these are plain content reads (AI is off in this project).
  assert.equal(app.admin.project(pid)!.settings.ai?.enabled ?? false, false)
})

test('move: TES-531 review: valid positions at the edges, drafts. ids, an empty parent, and next to an orphan', async () => {
  // A level of its own: pages t1 t2 t3 under a fresh parent, and an orphan at the top level.
  const r = await mutate('handbook', [
    { createOrReplace: { _id: 'edge', _type: 'kbPage', title: 'Edge cases', order: 900 } },
    { createOrReplace: { _id: 't1', _type: 'kbPage', title: 'T1', parent: ref('edge'), order: 10 } },
    { createOrReplace: { _id: 't2', _type: 'kbPage', title: 'T2', parent: ref('edge'), order: 20 } },
    { createOrReplace: { _id: 't3', _type: 'kbPage', title: 'T3', parent: ref('edge'), order: 30 } },
    { createOrReplace: { _id: 'stray', _type: 'kbPage', title: 'Stray (its parent is gone)', parent: { _type: 'reference', _ref: 'gone-page', _weak: true }, order: 950 } },
  ])
  assert.equal(r.status, 200, r.text)
  const move = (body: object) => call('POST', `/p/${pid}/v1/tree/handbook/kbPage/move`, { body })
  let m = await move({ id: 't3', parent: 'edge', before: 't1' })
  assert.equal(m.status, 200, m.text)
  assert.deepEqual(m.json.order, ['t3', 't1', 't2'], 'before the first sibling')
  m = await move({ id: 't3', parent: 'edge', after: 't2' })
  assert.deepEqual(m.json.order, ['t1', 't2', 't3'], 'after the last sibling')
  m = await move({ id: 't2', parent: 'edge', index: 0 })
  assert.deepEqual(m.json.order, ['t2', 't1', 't3'], 'index 0')
  m = await move({ id: 't2', parent: 'edge', after: 'drafts.t1' })
  assert.equal(m.status, 200, m.text)
  assert.deepEqual(m.json.order, ['t1', 't2', 't3'], 'a drafts. id names the page')
  // An empty parent is the top level.
  m = await move({ id: 't3', parent: '' })
  assert.equal(m.status, 200, m.text)
  assert.equal((await tree('handbook', 'kbPage', '?root=t3&depth=1')).json.root.parent, null)
  // The Studio lists the orphan at the top level: a drop next to it works.
  m = await move({ id: 't3', parent: null, before: 'stray' })
  assert.equal(m.status, 200, m.text)
  assert.equal(m.json.order.indexOf('t3'), m.json.order.indexOf('stray') - 1, JSON.stringify(m.json.order))
  m = await move({ id: 't3', parent: null, after: 'stray' })
  assert.equal(m.status, 200, m.text)
  // Clean up: the levels other tests read stay as they were.
  assert.equal((await mutate('handbook', [{ delete: { id: 't1' } }, { delete: { id: 't2' } }, { delete: { id: 't3' } }, { delete: { id: 'stray' } }, { delete: { id: 'edge' } }])).status, 200)
})
