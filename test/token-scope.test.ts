// TES-816: a credential with only module permissions (analytics:read, email:read, automations:*, …) reads content like
// an anonymous visitor: published documents of public datasets. Drafts, private datasets, history, the schema, the
// project, exports, assets, search, live and the MCP read tools need content:read. Only content:write,
// content:publish, assets:write, schema:write and admin include it.
import './all-modules.ts' // analytics and email are optional modules
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { expand, readsAnything } from '../src/auth/permissions.ts'
import { PERMISSIONS, type Permission } from '../src/store/types.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const PROJECT = `/v1/projects/${h.pid}`

const ok = (r: { status: number; text: string }, status = 200) => assert.equal(r.status, status, r.text)
ok(await h.call('POST', `${PROJECT}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } }))
ok(await h.call('POST', `${PROJECT}/datasets`, { body: { name: 'secret', visibility: 'private' } }), 201)
ok(await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'pub', _type: 'post', title: 'Public post' } },
  { create: { _id: 'drafts.wip', _type: 'post', title: 'Unpublished draft' } },
  { create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com' } },
] } }))
ok(await h.call('POST', `${P}/data/mutate/secret`, { body: { mutations: [{ create: { _id: 'sec1', _type: 'post', title: 'Secret post' } }] } }))

/** Every permission that reads only its own area (TES-816), as a token's whole permission list. */
const MODULE_ONLY: Permission[][] = [['analytics:read'], ['email:read'], ['email:manage'], ['automations:read'], ['automations:write'], ['automations:run'],
  ['activity:read'], ['files:manage'], ['firewall:write'], ['discussions:read'], ['discussions:write'], ['preview:share'], ['ai:use'],
  ['analytics:read', 'email:read', 'activity:read', 'automations:read']]

const q = (ds: string, query: string, perspective = 'published') => `${P}/data/query/${ds}?query=${encodeURIComponent(query)}&perspective=${perspective}`
const mcp = (token: string, method: string, params: unknown = {}) => h.call('POST', `/mcp?project=${h.pid}&toolsets=all`, { token, body: { jsonrpc: '2.0', id: 1, method, params } })
const tool = async (token: string, name: string, args: Record<string, unknown>) => (await mcp(token, 'tools/call', { name, arguments: args })).json.result

test('only the content permissions and admin include content:read', () => {
  for (const p of PERMISSIONS) {
    const reads = expand([p]).has('content:read')
    assert.equal(reads, ['content:read', 'content:write', 'content:publish', 'assets:write', 'schema:write', 'admin'].includes(p), p)
  }
  assert.ok(!expand(['analytics:read', 'email:read', 'automations:run', 'files:manage']).has('content:read'))
  assert.ok(readsAnything({ perms: expand(['analytics:read']) }))
  assert.ok(!readsAnything({ perms: expand(['content:create', 'dictionary:register']) }))
})

test('a token with only module permissions reads nothing beyond the anonymous view (HTTP)', async () => {
  for (const perms of MODULE_ONLY) {
    const token = await h.token(perms)
    const as = { token }
    const label = perms.join(',')
    const denied = async (method: string, path: string, body?: unknown) => {
      const r = await h.call(method, path, { ...as, ...(body !== undefined ? { body } : {}) })
      assert.equal(r.status, 403, `${label} ${method} ${path}: ${r.status} ${r.text.slice(0, 200)}`)
      assert.equal(r.json.error.code, 'forbidden', `${label} ${path}`)
      assert.equal(r.json.error.details?.required, 'content:read', `${label} ${path}`)
      assert.doesNotMatch(r.text, /Unpublished draft|Secret post|jane@example\.com/)
    }
    await denied('GET', q('production', '*[_type == "post"]{title}', 'drafts'))
    await denied('GET', q('production', '*{title}', 'raw'))
    await denied('POST', `${P}/data/query/secret`, { query: '*{title}' })
    await denied('GET', `${P}/data/doc/secret/sec1`)
    await denied('GET', `${P}/data/info/production/pub`)
    await denied('GET', `${P}/data/history/production/documents/pub`)
    await denied('GET', `${PROJECT}/schema`)
    await denied('GET', PROJECT)
    await denied('GET', `${PROJECT}/export?dataset=production`)
    await denied('GET', `${P}/assets/production`)
    await denied('GET', `${P}/search/secret?q=Secret`)
    await denied('GET', `${P}/data/live/production?includeDrafts=true`)
    // The anonymous view stays: published documents of a public dataset, without drafts or private types.
    const pub = await h.call('GET', q('production', '*[_type in ["post", "lead"]]{title}'), as)
    ok(pub)
    assert.deepEqual(pub.json.result, [{ title: 'Public post' }], label)
    const docs = await h.call('GET', `${P}/data/doc/production/pub,drafts.wip,lead1`, as)
    ok(docs)
    assert.deepEqual(docs.json.documents.map((d: { _id: string }) => d._id), ['pub'], label)
  }
})

test('a module permission still reads its own area', async () => {
  const analyst = await h.token(['analytics:read'])
  ok(await h.call('GET', `${PROJECT}/analytics/requests`, { token: analyst }))
  ok(await h.call('GET', `${PROJECT}/analytics/settings`, { token: analyst }))
  const mailer = await h.token(['email:read'])
  ok(await h.call('GET', `${PROJECT}/email/messages`, { token: mailer }))
})

test('MCP: module-only credentials keep their tools, never the content tools or the content model', async () => {
  const analyst = await h.token(['analytics:read'])
  const init = await mcp(analyst, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  ok(init)
  const instructions: string = init.json.result.instructions
  assert.match(instructions, /does not read content \(no content:read\)/)
  assert.doesNotMatch(instructions, /\bpost\b|\blead\b/, 'no content model')
  assert.equal(init.json.result.capabilities.resources, undefined)
  const names = ((await mcp(analyst, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name)
  assert.ok(names.includes('get_analytics_overview'), names.join(', '))
  for (const t of ['query', 'get_document', 'get_schema', 'get_history', 'search_documents', 'list_assets', 'export_dataset', 'get_project_context']) assert.ok(!names.includes(t), t)
  for (const [name, args] of [['query', { query: '*[_type == "post"]{title}', dataset: 'secret' }], ['get_document', { id: 'wip' }], ['get_schema', {}],
    ['get_history', { id: 'pub' }], ['search_documents', { query: 'Secret', dataset: 'secret' }], ['list_assets', {}], ['export_dataset', { dataset: 'production' }]] as const) {
    const r = await tool(analyst, name, args)
    assert.equal(r.isError, true, name)
    assert.equal(r.structuredContent.error.code, 'forbidden', `${name}: ${JSON.stringify(r.structuredContent)}`)
    assert.doesNotMatch(JSON.stringify(r), /Unpublished draft|Secret post/)
  }
  const resources = await mcp(analyst, 'resources/list')
  assert.ok(resources.json.error, 'no resources without content:read')
  const overview = await tool(analyst, 'get_analytics_overview', {})
  assert.equal(overview.isError, false, JSON.stringify(overview))
  // The router tools run with the credential's own access: its routes work, content routes refuse.
  const settings = await tool(analyst, 'get_settings', { section: 'analytics' })
  assert.equal(settings.isError, false, JSON.stringify(settings))
  const viaApi = await tool(analyst, 'call_api', { method: 'GET', path: `${PROJECT}/schema` })
  assert.match(JSON.stringify(viaApi), /forbidden/)
  assert.doesNotMatch(JSON.stringify(viaApi), /"lead"/)
  const viaTool = await tool(analyst, 'call_tool', { name: 'query', arguments: { query: '*', dataset: 'secret' } })
  assert.equal(viaTool.structuredContent.error.code, 'forbidden')
  // Search every project: the public view of public datasets; a private dataset it cannot read is not even named.
  const everywhere = await tool(analyst, 'search_everywhere', { q: 'post' })
  assert.equal(everywhere.isError, false, JSON.stringify(everywhere))
  assert.doesNotMatch(JSON.stringify(everywhere.structuredContent), /secret|Unpublished draft/)
  // A write-only token still hears that it is write-only.
  const intake = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const wo = await tool(intake, 'query', { query: '*' })
  assert.equal(wo.structuredContent.error.code, 'write_only_token')
})

test('content:read, and the permissions that include it, still read content', async () => {
  for (const perms of [['content:read'], ['content:write'], ['content:publish'], ['assets:write'], ['schema:write'], ['analytics:read', 'content:read']] as Permission[][]) {
    const token = await h.token(perms)
    const drafts = await h.call('GET', q('production', '*[_type == "post"]{title}', 'drafts'), { token })
    ok(drafts)
    assert.ok(drafts.json.result.some((d: { title: string }) => d.title === 'Unpublished draft'), perms.join(','))
    const secret = await h.call('POST', `${P}/data/query/secret`, { token, body: { query: '*{title}' } })
    ok(secret)
    assert.deepEqual(secret.json.result, [{ title: 'Secret post' }])
    ok(await h.call('GET', `${PROJECT}/schema`, { token }))
    const r = await tool(token, 'query', { query: '*[_type == "post"]{title}', dataset: 'secret' })
    assert.equal(r.isError, false, JSON.stringify(r))
    assert.deepEqual(r.structuredContent.result, [{ title: 'Secret post' }])
  }
})

test('a custom role with only module permissions reads no content either', async () => {
  const role = await h.call('POST', `${PROJECT}/roles`, { body: { name: 'Analyst', permissions: ['analytics:read'] } })
  ok(role, 201)
  const m = await h.member('analyst@sec.test', role.json.role.id)
  const as = { cookie: m.cookie, csrf: m.csrf }
  assert.equal((await h.call('GET', q('production', '*{title}', 'drafts'), as)).status, 403)
  assert.equal((await h.call('POST', `${P}/data/query/secret`, { ...as, body: { query: '*' } })).status, 403)
  ok(await h.call('GET', `${PROJECT}/analytics/requests`, as))
})
