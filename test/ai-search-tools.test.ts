// TES-675: the assistant's search_documents and search_knowledge, and MCP search_documents { knowledge }, run on the project's search
// engine (src/search/service.ts) with the argument names of MCP search_documents: stems, typo corrections, the
// caller's own access (a run never finds what its person may not read), the same answer as the MCP tool for the same
// input, and citations for every hit.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { assistantTools } from '../src/ai/assistant/tools.ts'
import { searchKnowledge } from '../src/ai/knowledge.ts'
import { checkUnknownArgs, type ToolRunEnv } from '../src/mcp/registry.ts'
import type { ToolOutput } from '../src/ai/runtime/output.ts'
import type { Citation } from '../src/ai/assistant/store.ts'
import type { Access } from '../src/auth/permissions.ts'

const h = await securityHarness()
const { app, call, http, pid } = h
after(() => h.cleanup())

const block = (text: string) => [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text, marks: [] }] }]
const mutate = (ds: string, mutations: unknown[]) => call('POST', `/p/${pid}/v1/data/mutate/${ds}`, { body: { mutations } })
const rpc = async (secret: string, method: string, params: unknown) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return (await r.json() as any)
}
const mcp = async (secret: string, name: string, args: Record<string, unknown>) => {
  const j = await rpc(secret, 'tools/call', { name, arguments: args })
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}

let token = ''
let ownerAccess: Access
let notesAccess: Access

/** Run one of the assistant's tools as a run of `access` would, on the production dataset; returns its data and citations. */
async function assistant(access: Access, name: string, args: Record<string, unknown>, knowledge: ToolRunEnv['knowledge'] = [{ dataset: 'handbook' }]) {
  const project = app.project(pid)
  const tool = assistantTools({ app, project, access, digest: '' }).find((t) => t.name === name)!
  checkUnknownArgs(tool, args)
  const cited: Citation[] = []
  const env = { surface: 'assistant', knowledge, cite: (c: Citation) => cited.push(c) } as unknown as ToolRunEnv
  const out = await tool.run(args, { project, ds: app.dataset(project, 'production'), access }, env) as ToolOutput
  return { data: out.data as any, summary: out.summary, cited, tool }
}

before(async () => {
  const types = [
    { name: 'kbPage', type: 'document', title: 'Handbook page', tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    { name: 'note', type: 'document', title: 'Note', fields: [{ name: 'title', type: 'string' }, { name: 'publishedAt', type: 'datetime' }] },
    { name: 'memo', type: 'document', title: 'Memo', fields: [{ name: 'title', type: 'string' }] },
  ]
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'handbook', visibility: 'private' } })).status, 201)
  let r = await mutate('handbook', [
    { createOrReplace: { _id: 'people', _type: 'kbPage', title: 'People', order: 10 } },
    { createOrReplace: { _id: 'holidays', _type: 'kbPage', title: 'Holidays', parent: { _type: 'reference', _ref: 'people' }, body: block('Everyone gets 25 days of paid holidays & <two> floating days.') } },
    { createOrReplace: { _id: 'refunds', _type: 'kbPage', title: 'Money back', body: block('We are refunding every order within 14 days.') } },
  ])
  assert.equal(r.status, 200, r.text)
  r = await mutate('production', [
    { createOrReplace: { _id: 'n1', _type: 'note', title: 'Holidays in the office', publishedAt: '2026-03-01T10:00:00Z' } },
    { createOrReplace: { _id: 'n2', _type: 'note', title: 'Holidays abroad', publishedAt: '2025-03-01T10:00:00Z' } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Holidays budget memo' } },
  ])
  assert.equal(r.status, 200, r.text)
  token = await h.token(['content:read'])
  ownerAccess = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid)
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Notes only', permissions: ['content:read'], types: { read: ['note'] } } })
  assert.equal(role.status, 201, role.text)
  notesAccess = app.identity.access({ kind: 'user', user: (await h.member('notes@kb.test', role.json.role.id)).user } as never, pid)
})

test('knowledge search uses the search engine: stems, typos, plain snippets, breadcrumbs', () => {
  const sources = [{ dataset: 'handbook' }]
  // A stem: "refunds" finds "refunding".
  const stem = searchKnowledge(app, ownerAccess, 'refunds', { sources })
  assert.deepEqual(stem.hits.map((x) => [x.id, x.matched]), [['refunds', 'words']])
  assert.match(stem.hits[0].snippet, /refunding every order/)
  // A typo is corrected when nothing matches as typed.
  const typo = searchKnowledge(app, ownerAccess, 'holidasy', { sources })
  assert.deepEqual(typo.hits.map((x) => [x.id, x.matched]), [['holidays', 'typos']])
  // The snippet is plain text (no <mark>, no entities); the hit has its breadcrumb and Studio path.
  const hit = searchKnowledge(app, ownerAccess, 'paid holidays', { sources }).hits[0]
  assert.equal(hit.id, 'holidays')
  assert.match(hit.snippet, /25 days of paid holidays & <two> floating days/)
  assert.deepEqual(hit.breadcrumb, ['People'])
  assert.equal(hit.path, `/p/${pid}/handbook/content/kbPage/holidays`)
  // Nothing matches: no hits, and nothing is read by a scan.
  assert.deepEqual(searchKnowledge(app, ownerAccess, 'zeppelin', { sources }).hits, [])
  assert.deepEqual(searchKnowledge(app, ownerAccess, '…', { sources }).hits, [])
})

test('knowledge search: sources take turns (scores of datasets do not compare), source types and limit apply', () => {
  const both = searchKnowledge(app, ownerAccess, 'holidays', { sources: [{ dataset: 'handbook' }, { dataset: 'production' }] })
  assert.deepEqual(both.hits.map((x) => x.dataset), ['handbook', 'production', 'production', 'production'])
  assert.equal(both.hits[0].id, 'holidays')
  const typed = searchKnowledge(app, ownerAccess, 'holidays', { sources: [{ dataset: 'production', types: ['memo'] }, { dataset: 'handbook' }], limit: 2 })
  assert.deepEqual(typed.hits.map((x) => x.id), ['m1', 'holidays'])
  assert.deepEqual(searchKnowledge(app, ownerAccess, 'holidays', { sources: [{ dataset: 'production', types: ['memo'] }], types: ['note'] }).hits, [])
  // A source that matched whole words comes before one that matched only with a typo corrected.
  const mixed = searchKnowledge(app, ownerAccess, 'refunding', { sources: [{ dataset: 'production' }, { dataset: 'handbook' }] })
  assert.equal(mixed.hits[0].id, 'refunds')
})

test('the assistant\'s search_documents takes the MCP tool\'s arguments and answers like it', async () => {
  const listed = (await rpc(token, 'tools/list', {})).result.tools.find((t: any) => t.name === 'search_documents')
  const own = assistantTools({ app, project: app.project(pid), access: ownerAccess, digest: '' }).find((t) => t.name === 'search_documents')!
  const props = (own.inputSchema as any).properties as Record<string, unknown>
  assert.deepEqual((own.inputSchema as any).required, ['q'])
  assert.ok(!('query' in props) && !('dataset' in props))
  for (const [name, schema] of Object.entries(props)) assert.deepEqual(schema, listed.inputSchema.properties[name], `${name}: the schema of the MCP tool`)
  for (const args of [
    { q: 'holidays' },
    { q: 'holidasy' },
    { q: 'holidays', types: ['note'], sort: 'title', order: 'asc', pageSize: 1, page: 2 },
    { q: 'holidays', filter: '_type == $t', params: { t: 'memo' } },
    { q: 'holidays', dateField: 'publishedAt', dateFrom: '2026-01-01', dateTo: '2026-12-31' },
    { q: 'holidays', updatedFrom: '2020-01-01', lang: 'en', perspective: 'published' },
  ] as Record<string, unknown>[]) {
    const [a, m] = [await assistant(ownerAccess, 'search_documents', args), await mcp(token, 'search_documents', args)]
    assert.ok(m.ok, JSON.stringify(m.data))
    assert.ok(a.data.hits.length, JSON.stringify(args))
    assert.deepEqual({ ...JSON.parse(JSON.stringify(a.data)), ms: 0 }, { ...m.data, ms: 0 }, JSON.stringify(args))
    // Every hit is citable.
    assert.deepEqual(a.cited.map((c) => [c.id, c.dataset, c.title, c.path]), a.data.hits.map((x: any) => [x.id, 'production', x.title, `/p/${pid}/production/content/${x.type}/${x.id}`]))
  }
  assert.deepEqual((await assistant(ownerAccess, 'search_documents', { q: 'holidays', dateField: 'publishedAt', dateFrom: '2026-01-01' })).data.hits.map((x: any) => x.id), ['n1'])
  // The old argument names are refused, with the names the tool takes.
  for (const args of [{ query: 'holidays' }, { q: 'holidays', type: 'note' }, { q: 'holidays', limit: 3 }]) {
    await assert.rejects(assistant(ownerAccess, 'search_documents', args), (e: any) => e.code === 'invalid_arguments' && /search_documents takes/.test(e.hint))
  }
  await assert.rejects(assistant(ownerAccess, 'search_knowledge', { query: 'holidays' }), (e: any) => e.code === 'invalid_arguments')
  const refused = await mcp(token, 'search_documents', { knowledge: true, query: 'holidays' })
  assert.equal(refused.ok, false)
  assert.equal(refused.data.code, 'invalid_arguments') // q is missing
})

test('search_knowledge: the assistant and MCP find the same pages, with citations', async () => {
  const a = await assistant(ownerAccess, 'search_knowledge', { q: 'paid holidays' })
  assert.equal(a.data.hits[0].id, 'holidays')
  assert.equal(a.data.hits[0].path, undefined)
  assert.deepEqual(a.cited[0], { id: 'holidays', dataset: 'handbook', type: 'kbPage', title: 'Holidays', path: `/p/${pid}/handbook/content/kbPage/holidays`, breadcrumb: ['People'] })
  const all = await h.token(['content:read'], { datasets: ['production', 'handbook'] })
  const m = await mcp(all, 'search_documents', { knowledge: true, q: 'paid holidays', dataset: 'handbook' })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.deepEqual(m.data.hits.map((x: any) => [x.id, x.matched, x.snippet]), a.data.hits.filter((x: any) => x.dataset === 'handbook').map((x: any) => [x.id, x.matched, x.snippet]))
  assert.equal(m.data.hits[0].studioUrl, `http://cms.test/admin/p/${pid}/handbook/content/kbPage/holidays`)
  const none = await mcp(all, 'search_documents', { knowledge: true, q: 'zeppelin', dataset: 'handbook' })
  assert.match(none.data.hint, /Nothing matched/)
  // DUP-4: the knowledge search takes q, dataset, types and pageSize; the dataset search's own arguments are refused.
  const mixed = await mcp(all, 'search_documents', { knowledge: true, q: 'holidays', facets: ['type'] })
  assert.equal(mixed.ok, false)
  assert.equal(mixed.data.code, 'bad_request')
  assert.match(mixed.data.hint, /Leave knowledge out/)
  const one = await mcp(all, 'search_documents', { knowledge: true, q: 'holidays', dataset: 'handbook', pageSize: 1 })
  assert.equal(one.data.hits.length, 1)
})

test('access: an assistant run never finds what its person may not read', async () => {
  // This member reads notes only: no memo in the open dataset, no handbook page from the knowledge source.
  const docs = await assistant(notesAccess, 'search_documents', { q: 'holidays' })
  assert.deepEqual(docs.data.hits.map((x: any) => x.id).sort(), ['n1', 'n2'])
  assert.equal(docs.data.total, 2)
  assert.deepEqual(docs.cited.map((c) => c.id).sort(), ['n1', 'n2'])
  assert.deepEqual((await assistant(notesAccess, 'search_documents', { q: 'memo' })).data.hits, [])
  assert.deepEqual((await assistant(notesAccess, 'search_documents', { q: 'holidays', filter: '_type == "memo"' })).data.hits, [])
  const kb = await assistant(notesAccess, 'search_knowledge', { q: 'holidays' })
  assert.deepEqual(kb.data.hits.map((x: any) => x.id).sort(), ['n1', 'n2'])
  assert.ok(kb.cited.every((c) => c.type === 'note'))
  for (const q of ['refunding', 'paid', 'budget']) {
    const r = await assistant(notesAccess, 'search_knowledge', { q })
    assert.deepEqual(r.data.hits, [], q)
    assert.deepEqual(r.cited.filter((c) => c.dataset !== 'docs'), [], q) // TES-770: the public Separe docs may answer; no project page does
  }
  // A token limited to production gets nothing from the private handbook dataset, typos and substrings included.
  app.admin.updateProject(pid, { settings: { ai: { knowledge: { sources: [{ dataset: 'handbook' }] } } } } as never)
  const prod = await h.token(['content:read'], { datasets: ['production'] })
  for (const q of ['refunding', 'holidasy', 'olida']) {
    const r = await mcp(prod, 'search_documents', { knowledge: true, q })
    assert.ok(r.ok, JSON.stringify(r.data))
    assert.deepEqual(r.data.hits, [], q)
  }
})

// TES-770: Q&A. search_knowledge also searches the Separe docs (public product docs, cited as docs:<path>) and says
// found: false with a note to answer "not found" when no source matches; MCP search_documents { knowledge: true,
// docs: true } answers the same way, with the caller's own access to the project's pages.
test('Q&A: docs sections next to the knowledge base, cited as docs; found: false and the note when nothing matches', async () => {
  const a = await assistant(ownerAccess, 'search_knowledge', { q: 'How do webhooks retry?' })
  assert.ok(a.data.docs?.length, 'filler words left out, the docs answer')
  assert.ok(a.data.docs.length <= 3)
  assert.ok(a.data.docs.every((d: any) => typeof d.path === 'string' && d.path.endsWith('.md') && 'anchor' in d && d.snippet))
  assert.equal(a.data.found, true)
  assert.ok(a.cited.some((c) => c.dataset === 'docs' && c.type === 'separe.docs' && c.id === a.data.docs[0].path))
  const own = await assistant(ownerAccess, 'search_knowledge', { q: 'paid holidays', docs: false })
  assert.equal(own.data.docs, undefined)
  assert.ok(own.cited.every((c) => c.dataset !== 'docs'))
  const none = await assistant(ownerAccess, 'search_knowledge', { q: 'zeppelinquark' })
  assert.deepEqual(none.data.hits, [])
  assert.equal(none.data.found, false)
  assert.match(none.data.note, /did not find it/)
  assert.deepEqual(none.cited, [])
})

test('Q&A over MCP: knowledge with docs, found and the note; docs without knowledge is refused; scope and private types hold', async () => {
  app.admin.updateProject(pid, { settings: { ai: { knowledge: { sources: [{ dataset: 'handbook' }] } } } } as never)
  const all = await h.token(['content:read'], { datasets: ['production', 'handbook'] })
  const m = await mcp(all, 'search_documents', { knowledge: true, docs: true, q: 'webhooks retry' })
  assert.ok(m.ok, JSON.stringify(m.data))
  assert.deepEqual(m.data.sources, ['handbook', 'docs'])
  assert.ok(m.data.docs.length && m.data.docs[0].uri.startsWith('separe://docs/'))
  assert.equal(m.data.found, true)
  const kb = await mcp(all, 'search_documents', { knowledge: true, docs: true, q: 'paid holidays' })
  assert.equal(kb.data.hits[0].id, 'holidays')
  const none = await mcp(all, 'search_documents', { knowledge: true, docs: true, q: 'zeppelinquark' })
  assert.equal(none.data.found, false)
  assert.match(none.data.note, /did not find it/)
  const bare = await mcp(all, 'search_documents', { knowledge: true, q: 'webhooks' })
  assert.equal(bare.data.docs, undefined, 'the docs only on request over MCP')
  const wrong = await mcp(all, 'search_documents', { docs: true, q: 'webhooks' })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.data.code, 'bad_request')
  assert.match(wrong.data.hint, /knowledge: true/)
  // A token without the handbook dataset: the docs still answer, no handbook page does; the dataset itself is refused.
  const prod = await h.token(['content:read'], { datasets: ['production'] })
  const scoped = await mcp(prod, 'search_documents', { knowledge: true, docs: true, q: 'paid holidays' })
  assert.ok(scoped.ok, JSON.stringify(scoped.data))
  assert.deepEqual(scoped.data.hits.filter((x: any) => x.dataset === 'handbook'), [])
  const refused = await mcp(prod, 'search_documents', { knowledge: true, docs: true, q: 'paid holidays', dataset: 'handbook' })
  assert.equal(refused.ok, false)
  // A type outside the token's read scope never shows (memo: notes only).
  const notes = await h.token(['content:read'], { datasets: ['production'], types: { read: ['note'] } })
  app.admin.updateProject(pid, { settings: { ai: { knowledge: { sources: [{ dataset: 'production' }] } } } } as never)
  const typed = await mcp(notes, 'search_documents', { knowledge: true, docs: true, q: 'holidays budget memo' })
  assert.ok(typed.ok, JSON.stringify(typed.data))
  assert.ok(typed.data.hits.every((x: any) => x.type === 'note'), JSON.stringify(typed.data.hits))
})
