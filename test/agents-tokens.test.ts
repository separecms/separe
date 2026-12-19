// WS-G (0.6): agents and tokens.
// TES-206 per-project dataset scopes of personal tokens · TES-207 MCP resources/prompts for every project ·
// TES-208 token origin and policy vs ceiling · TES-209 project archiving · TES-179 embed/geocode tools, stale embeds,
// item-count min on empty lists. Every item has its denial path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { fieldServices } from '../src/server/routes/fields.ts'
import { mcpLimits } from '../src/mcp/server.ts'
import { normalizePolicy, storedPolicy } from '../src/mcp/policy.ts'
import { parseDatasetArgs } from '../src/cli/tokens.ts'
import { validateDocument } from '../src/schema/validate.ts'
import { decideTask } from './task-helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-ws-g-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-g'
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

// No network: oEmbed and Nominatim are stubbed (the SSRF guard still runs on user URLs).
const embedCalls: string[] = []
fieldServices.embed.fetcher = async (url) => {
  embedCalls.push(url)
  if (url.startsWith('https://www.youtube.com/oembed')) {
    return { bytes: new TextEncoder().encode(JSON.stringify({ title: `Video ${embedCalls.length}`, author_name: 'Rick', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg', html: '<iframe></iframe>', width: 200, height: 113 })), contentType: 'application/json' }
  }
  throw new Error(`unexpected fetch ${url}`)
}
fieldServices.geocode.fetcher = async () => ({ bytes: new TextEncoder().encode(JSON.stringify([{ lat: '48.1439', lon: '17.1097', display_name: 'Hlavné námestie, Bratislava', type: 'square' }])) })
fieldServices.geocode.sleep = async () => {}

let cookie = ''
let csrf = ''
interface Res { status: number; json: any }
async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text) } } catch { return { status: res.status, json: text } }
}
let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const ok = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(token, name, args)
  assert.ok(r.ok, `${name} failed: ${JSON.stringify(r.data)}`)
  return r.data
}
const names = async (token: string) => (await rpc(token, 'tools/list')).result.tools.map((t: any) => t.name) as string[]
const projectToken = async (pid: string, body: Record<string, unknown>) => {
  const r = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', ...body } }) // TES-596: admin tokens ask for step-up
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json as { token: any; secret: string }
}
const pat = async (body: Record<string, unknown>) => {
  const r = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'agent', ...body } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return r.json as { token: any; secret: string }
}
const mutate = (pid: string, ds: string, mutations: unknown[], token?: string) => call('POST', `/p/${pid}/v1/data/mutate/${ds}`, { token, body: { mutations } })

let A = ''
let B = ''
const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'video', type: 'embed' },
    { name: 'clips', type: 'array', of: [{ type: 'object', name: 'clip', fields: [{ name: 'media', type: 'embed' }] }] }] },
  { name: 'gallerySet', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'rows', type: 'array', validation: { min: 2 }, of: [{ type: 'object', name: 'rowsItem', fields: [{ name: 'label', type: 'string' }] }] },
    { name: 'needed', type: 'array', validation: [{ required: true }, { min: 1 }], of: [{ type: 'object', name: 'neededItem', fields: [{ name: 'label', type: 'string' }] }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], validation: { min: 2 } }, { name: 'picks', type: 'array', of: [{ type: 'string' }], validation: { min: 1 }, options: { list: ['a', 'b'] } }] },
] }

test('setup: an instance admin, two projects with production + staging, a schema and content in each', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-g', email: 'owner@g.test', password: 'password1234', projectName: 'Alpha' } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  A = s.json.project.id
  const b = await call('POST', '/v1/projects', { body: { name: 'Beta' } })
  assert.equal(b.status, 201)
  B = b.json.project.id
  for (const pid of [A, B]) {
    assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
    assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: SCHEMA })).status, 200)
    for (const ds of ['production', 'staging']) {
      const r = await mutate(pid, ds, [{ createOrReplace: { _id: `p-${ds}`, _type: 'post', title: `${pid === A ? 'Alpha' : 'Beta'} ${ds}` } }])
      assert.equal(r.status, 200, JSON.stringify(r.json))
    }
  }
})

// ------------------------------------------------------------------------------------------------ TES-206
test('TES-206: a personal token limited per project: staging in Alpha, production everywhere else', async () => {
  const { token, secret } = await pat({ datasets: { [A]: ['staging'], '*': ['production'] } })
  assert.deepEqual(token.projectDatasets, { [A]: ['staging'] })
  assert.deepEqual(token.datasets, ['production'])
  const list = await ok(secret, 'list_projects')
  const byId = Object.fromEntries(list.projects.map((p: any) => [p.id, p.datasets]))
  assert.deepEqual(byId[A], ['staging'])
  assert.deepEqual(byId[B], ['production'])
  // Reads follow the per-project scope.
  assert.equal((await ok(secret, 'query', { project: A, dataset: 'staging', query: '*[_type == "post"][0].title' })).result, 'Alpha staging')
  assert.equal((await tool(secret, 'query', { project: A, dataset: 'production', query: '*[0]' })).data.code, 'forbidden')
  assert.equal((await ok(secret, 'query', { project: B, dataset: 'production', query: '*[_type == "post"][0].title' })).result, 'Beta production')
  assert.equal((await tool(secret, 'query', { project: B, dataset: 'staging', query: '*[0]' })).data.code, 'forbidden')
  // Tools without a dataset argument run in the first dataset the credential may use there.
  assert.deepEqual((await ok(secret, 'get_project_context', { project: A })).scope.datasets, ['staging'])
  // 0.12: dataset lists show only the datasets in scope (MCP and HTTP).
  const listed = await ok(secret, 'get_project_context', { project: A, setup: false })
  assert.deepEqual(listed.datasets.map((d: any) => d.name), ['staging'])
  // HTTP: a project API token limited to staging (personal agent tokens are MCP-only).
  const pt = await call('POST', `/v1/projects/${A}/tokens`, { body: { currentPassword: 'password1234', name: 'staging reader', permissions: ['content:read'], datasets: ['staging'] } })
  assert.equal(pt.status, 201, JSON.stringify(pt.json))
  const httpList = await call('GET', `/v1/projects/${A}/datasets`, { token: pt.json.secret ?? pt.json.token })
  assert.equal(httpList.status, 200, JSON.stringify(httpList.json))
  assert.deepEqual(httpList.json.datasets.map((d: any) => d.name), ['staging'])
})

test('TES-206: "*" applies to every project; a list is refused', async () => {
  const list = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', datasets: ['production'] } })
  assert.equal(list.status, 400)
  assert.match(list.json.error.hint, /"\*"/)
  const { token, secret } = await pat({ datasets: { '*': ['production'] } })
  assert.equal(token.projectDatasets, null)
  assert.deepEqual(token.datasets, ['production'])
  for (const pid of [A, B]) {
    assert.ok((await tool(secret, 'query', { project: pid, dataset: 'production', query: 'count(*)' })).ok)
    assert.equal((await tool(secret, 'query', { project: pid, dataset: 'staging', query: 'count(*)' })).data.code, 'forbidden')
  }
  // PATCH with projectDatasets adds a per-project override; datasets again replaces both.
  const p1 = await call('PATCH', `/v1/auth/agent-tokens/${token.id}`, { body: { currentPassword: 'password1234', projectDatasets: { [B]: ['staging'] } } })
  assert.equal(p1.status, 200, JSON.stringify(p1.json))
  assert.deepEqual(p1.json.token.projectDatasets, { [B]: ['staging'] })
  assert.ok((await tool(secret, 'query', { project: B, dataset: 'staging', query: 'count(*)' })).ok)
  const p2 = await call('PATCH', `/v1/auth/agent-tokens/${token.id}`, { body: { currentPassword: 'password1234', datasets: { '*': ['production'] } } })
  assert.equal(p2.json.token.projectDatasets, null)
  assert.equal((await tool(secret, 'query', { project: B, dataset: 'staging', query: 'count(*)' })).data.code, 'forbidden')
})

test('TES-206 denial: scopes are validated, and a token for project A / dataset X cannot read project B', async () => {
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', datasets: { nope0000: ['production'] } } })).status, 403)
  const unknown = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', datasets: { [A]: ['missing'] } } })
  assert.equal(unknown.status, 400)
  assert.match(unknown.json.error.message, /missing/)
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', projectDatasets: { [A]: [] } } })).status, 400)
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', projectDatasets: ['production'] } })).status, 400)

  const { secret } = await pat({ projects: [A], projectDatasets: { [A]: ['staging'] } })
  const q = await tool(secret, 'query', { project: B, dataset: 'production', query: 'count(*)' })
  assert.equal(q.data.code, 'project_not_allowed')
  assert.equal((await tool(secret, 'query', { project: A, dataset: 'production', query: 'count(*)' })).data.code, 'forbidden')
  assert.equal((await rpc(secret, 'resources/read', { uri: `separe://${B}/schema` })).error.code, -32002)
  const other = await rpc(secret, 'resources/read', { uri: `separe://${A}/doc/p-production?dataset=production` })
  assert.equal(other.error.code, -32603)
  assert.equal(other.error.data.code, 'forbidden')
  // Personal tokens still never work outside /mcp. TES-875: a valid one hears why and what works, not "unknown or expired".
  const outside = await call('GET', `/v1/projects/${A}`, { token: secret })
  assert.equal(outside.status, 401)
  assert.equal(outside.json.error.code, 'token_requires_mcp')
  assert.equal(outside.json.error.details.mcpUrl, 'http://cms.test/mcp')
  assert.match(outside.json.error.hint, /separe login --url http:\/\/cms\.test.*project token/)
  // A made-up personal token is still invalid_token (the code says nothing about secrets nobody holds).
  assert.equal((await call('GET', `/v1/projects/${A}`, { token: `tsu_${'x'.repeat(40)}` })).json.error.code, 'invalid_token')
})

test('TES-206: the CLI parses both dataset forms', () => {
  assert.deepEqual(parseDatasetArgs(['production,staging']), { datasets: ['production', 'staging'], projectDatasets: null })
  assert.deepEqual(parseDatasetArgs(['abc=staging', 'production', 'def=production,staging']), { datasets: ['production'], projectDatasets: { abc: ['staging'], def: ['production', 'staging'] } })
})

// ------------------------------------------------------------------------------------------------ TES-207
let multi = ''
test('TES-207: resources of every project of a multi-project credential, with templates and pagination', async () => {
  multi = (await pat({})).secret
  const list = (await rpc(multi, 'resources/list')).result
  const uris = list.resources.map((r: any) => r.uri)
  for (const pid of [A, B]) {
    assert.ok(uris.includes(`separe://${pid}/schema`), uris.join(' '))
    assert.ok(uris.includes(`separe://${pid}/llms.txt`))
    assert.ok(uris.includes(`separe://${pid}/doc/p-production`))
  }
  assert.ok(!uris.includes('separe://schema'), 'multi-project lists use qualified URIs')
  const templates = (await rpc(multi, 'resources/templates/list')).result.resourceTemplates.map((t: any) => t.uriTemplate)
  assert.ok(templates.includes('separe://{project}/schema') && templates.includes('separe://{project}/doc/{id}'))
  // Reading another project's schema and documents.
  const schema = JSON.parse((await rpc(multi, 'resources/read', { uri: `separe://${B}/schema` })).result.contents[0].text)
  assert.deepEqual(schema.types.map((t: any) => t.name), ['post', 'gallerySet'])
  const doc = JSON.parse((await rpc(multi, 'resources/read', { uri: `separe://${B}/doc/p-staging?dataset=staging` })).result.contents[0].text)
  assert.equal(doc.published.title, 'Beta staging')
  assert.match((await rpc(multi, 'resources/read', { uri: `separe://${B}/llms.txt` })).result.contents[0].text, /Beta/)
  // Unqualified URIs keep meaning the default project.
  assert.ok((await rpc(multi, 'resources/read', { uri: 'separe://schema' })).result.contents[0].text)
  // Pagination: every resource exactly once across pages.
  mcpLimits.resourcePage = 3
  try {
    const seen: string[] = []
    let cursor: string | undefined
    for (let i = 0; i < 100; i++) {
      const page = (await rpc(multi, 'resources/list', cursor ? { cursor } : {})).result
      assert.ok(page.resources.length <= 3)
      seen.push(...page.resources.map((r: any) => r.uri))
      cursor = page.nextCursor
      if (!cursor) break
    }
    assert.deepEqual(seen, uris)
    assert.equal((await rpc(multi, 'resources/list', { cursor: 'not-a-cursor' })).error.code, -32602)
  } finally { mcpLimits.resourcePage = 100 }
})

test('TES-207: prompts take a project argument for multi-project credentials', async () => {
  const prompts = (await rpc(multi, 'prompts/list')).result.prompts
  assert.ok(prompts.every((p: any) => p.arguments.some((a: any) => a.name === 'project' && !a.required)))
  const p = (await rpc(multi, 'prompts/get', { name: 'review_drafts', arguments: { project: B } })).result
  assert.match(p.messages[0].content.text, /Project "Beta"/)
  assert.match((await rpc(multi, 'prompts/get', { name: 'review_drafts', arguments: {} })).result.messages[0].content.text, /Project "Alpha"/)
  assert.equal((await rpc(multi, 'prompts/get', { name: 'review_drafts', arguments: { project: 'zzzz9999' } })).error.code, -32602)
})

test('TES-207 denial: resources of projects outside the credential are neither listed nor readable', async () => {
  const { secret } = await pat({ projects: [A] })
  const uris = (await rpc(secret, 'resources/list')).result.resources.map((r: any) => r.uri)
  assert.ok(!uris.some((u: string) => u.includes(B)), uris.join(' '))
  assert.ok(uris.includes('separe://schema'), 'a one-project credential keeps the unqualified URIs')
  assert.equal((await rpc(secret, 'resources/read', { uri: `separe://${B}/schema` })).error.code, -32002)
  assert.equal((await rpc(secret, 'prompts/get', { name: 'review_drafts', arguments: { project: B } })).error.code, -32602)
  // A project token sees only its project, as before.
  const t = (await projectToken(B, { label: 'beta reader', permissions: ['content:read'] })).secret
  const tu = (await rpc(t, 'resources/list')).result.resources.map((r: any) => r.uri)
  assert.ok(tu.includes('separe://schema') && !tu.some((u: string) => u.includes(A)))
  assert.equal((await rpc(t, 'resources/read', { uri: `separe://${A}/schema` })).error.code, -32002)
  // Write-only tokens still read nothing.
  const w = (await projectToken(A, { label: 'forms', permissions: ['content:create'], types: { read: ['*'], write: [] } }).catch(() => null))
  if (w) assert.equal((await rpc(w.secret, 'resources/list')).error.code, -32003)
})

// ------------------------------------------------------------------------------------------------ TES-208
let agentTok = { id: '', secret: '' }
let childId = ''
test('TES-208: a token records who created it; tokens are Studio only, so an agent creates and edits none (no escalation)', async () => {
  const agent = await projectToken(A, { label: 'Ops agent', permissions: ['admin'], policy: { requireApproval: ['content.publish'] } })
  agentTok = { id: agent.token.id, secret: agent.secret }
  const me = (await call('GET', '/v1/auth/me')).json.user
  assert.deepEqual(agent.token.origin, { kind: 'user', id: me.id, label: me.name || 'owner@g.test' })
  // TES-856: create_token and update_token are not tools; the routes refuse every agent with the Studio address.
  const listed = await names(agentTok.secret)
  for (const gone of ['create_token', 'update_token', 'revoke_token']) {
    assert.ok(!listed.includes(gone), `${gone} is not offered`)
    assert.equal((await tool(agentTok.secret, gone, { label: 'Writer bot' })).data.code, 'jsonrpc_-32602', `${gone} is an unknown tool`)
  }
  const made = await call('POST', `/v1/projects/${A}/tokens`, { token: agentTok.secret, body: { label: 'Writer bot', role: 'editor' } })
  assert.equal(made.status, 403, JSON.stringify(made.json))
  assert.equal(made.json.error.code, 'studio_only')
  assert.match(made.json.error.details.url, new RegExp(`/admin/p/${A}/production/settings/api/tokens$`))
  // A person in the Studio creates the token; its origin is that person.
  const child = await projectToken(A, { label: 'Writer bot', role: 'editor', policy: { requireApproval: ['content.publish'] } })
  childId = child.token.id
  assert.equal(child.token.origin.kind, 'user')
  assert.equal(child.token.origin.id, me.id)
  const view = await call('GET', `/v1/projects/${A}/tokens/${childId}`)
  assert.equal(view.status, 200, JSON.stringify(view.json))
  assert.equal(view.json.origin.id, me.id)
  assert.notEqual(view.json.originSummary, 'unknown')
  assert.equal(view.json.token.role, 'editor')
  assert.match(view.json.summary, /publishing/) // TES-791: the policy in words, not group keys
  // The agent cannot drop the child's approvals by editing it.
  const put = await call('PATCH', `/v1/projects/${A}/tokens/${childId}`, { token: agentTok.secret, body: { policy: { requireApproval: [] } } })
  assert.equal(put.status, 403, JSON.stringify(put.json))
  assert.equal(put.json.error.code, 'studio_only')
  assert.deepEqual((await call('GET', `/v1/projects/${A}/tokens/${childId}`)).json.policy.requireApproval, ['content.publish'])
  // The read over MCP stays.
  const viaMcp = await ok(agentTok.secret, 'list_tokens', { id: childId })
  assert.deepEqual(viaMcp.policy.requireApproval, ['content.publish'])
})

test('TES-208: tokens without a policy, and old tokens with an unknown origin', async () => {
  const plain = await projectToken(A, { label: 'Site reader', permissions: ['content:read'] })
  const cmp = (await call('GET', `/v1/projects/${A}/tokens/${plain.token.id}`)).json
  assert.deepEqual(cmp.policy, { requireApproval: [] })
  app.admin.db.prepare('UPDATE api_tokens SET origin = NULL WHERE id = ?').run(plain.token.id) // as if created before 0.6
  const old = (await call('GET', `/v1/projects/${A}/tokens/${plain.token.id}`)).json
  assert.equal(old.origin, null)
  assert.equal(old.originSummary, 'unknown')
  assert.equal((await call('GET', `/v1/projects/${A}/tokens`)).json.tokens.find((t: any) => t.id === plain.token.id).origin, null)
})

test('TES-208 denial: only admins read policies; removed policy fields are refused', async () => {
  const editor = await projectToken(A, { label: 'Editor', permissions: ['content:read', 'content:write'] })
  assert.equal((await call('GET', `/v1/projects/${A}/tokens/${childId}`, { token: editor.secret })).status, 403)
  assert.equal((await tool(editor.secret, 'list_tokens', { id: childId })).data.code, 'forbidden')
  assert.ok(!(await names(editor.secret)).includes('list_tokens'), 'not offered to non-admins')
  assert.equal((await call('GET', `/v1/projects/${B}/tokens/${childId}`)).status, 404)
  assert.throws(() => normalizePolicy({ readOnly: true }), /Unknown policy fields/)
  assert.deepEqual(storedPolicy(JSON.stringify({ requireApproval: ['publish'], deny: ['x'] })), { requireApproval: ['publish'] })
  const put = await call('PATCH', `/v1/projects/${A}/tokens/${childId}`, { body: { policy: { deny: ['publish'] } } })
  assert.equal(put.status, 400)
})

// ------------------------------------------------------------------------------------------------ TES-209
test('TES-209: archive with a dry run first; archived projects are hidden from lists', async () => {
  const dry = await call('POST', `/v1/projects/${B}/archive`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.changed, false)
  assert.ok(dry.json.effects.length)
  assert.equal(app.admin.project(B)!.archivedAt, null)
  // Over MCP: destructive, so it needs confirm (or a dry run).
  assert.equal((await tool(multi, 'set_project_archived', { archived: true, project: B })).data.code, 'confirmation_required')
  assert.equal((await ok(multi, 'set_project_archived', { archived: true, project: B, dryRun: true })).changed, false)
  const done = await ok(multi, 'set_project_archived', { archived: true, project: B, confirm: true })
  assert.equal(done.changed, true)
  assert.ok(done.project.archivedAt)
  assert.equal(done.project.archivedBy.kind, 'personal')
  const list = await call('GET', '/v1/projects')
  assert.deepEqual(list.json.projects.map((p: any) => p.id), [A])
  assert.equal(list.json.archivedCount, 1)
  assert.deepEqual((await call('GET', '/v1/projects?archived=only')).json.projects.map((p: any) => p.id), [B])
  assert.equal((await call('GET', '/v1/projects?archived=include')).json.projects.length, 2)
  assert.equal((await call('GET', '/v1/projects?archived=maybe')).status, 400)
  const mcpList = await ok(multi, 'list_projects')
  assert.deepEqual(mcpList.projects.map((p: any) => p.id), [A])
  assert.equal(mcpList.archivedHidden, 1)
  assert.equal((await ok(multi, 'list_projects', { archived: 'include' })).projects.find((p: any) => p.id === B).archived, true)
  assert.ok(!(await rpc(multi, 'resources/list')).result.resources.some((r: any) => r.uri.includes(B)), 'archived projects are not listed as resources')
})

test('TES-209: archived projects reject writes with project_archived and keep serving reads', async () => {
  const w = await mutate(B, 'production', [{ createOrReplace: { _id: 'nope', _type: 'post', title: 'x' } }])
  assert.equal(w.status, 409)
  assert.equal(w.json.error.code, 'project_archived')
  assert.match(w.json.error.hint, /unarchive/i)
  for (const [method, path, body] of [
    ['PATCH', `/v1/projects/${B}`, { name: 'Renamed' }], ['POST', `/v1/projects/${B}/schema/deploy`, SCHEMA], ['POST', `/v1/projects/${B}/datasets`, { name: 'new' }],
    ['POST', `/v1/projects/${B}/tokens`, { label: 'x' }], ['POST', `/v1/projects/${B}/hooks`, { url: 'https://example.com/h' }],
  ] as const) {
    const r = await call(method, path, { body })
    assert.equal(r.status, 409, `${method} ${path}: ${JSON.stringify(r.json)}`)
    assert.equal(r.json.error.code, 'project_archived')
  }
  // Agents get the same answer, dry runs included; in-process writes cannot bypass it.
  const mcpWrite = await tool(multi, 'create_document', { project: B, type: 'post', attributes: { title: 'x' }, dryRun: true })
  assert.equal(mcpWrite.data.code, 'project_archived')
  assert.equal((await tool(multi, 'upsert_type', { project: B, definition: { name: 'x', type: 'document', fields: [] } })).data.code, 'project_archived')
  assert.throws(() => app.schemas.save(B, SCHEMA as any, { via: 'code', author: 'test' }), /archived/)
  // Reads, delivery (GET and read-only POST) and access revocation keep working.
  assert.equal((await call('GET', `/v1/projects/${B}`)).status, 200)
  const q = await call('GET', `/p/${B}/v1/data/query/production?query=${encodeURIComponent('*[_id == "p-production"][0].title')}`)
  assert.equal(q.json.result, 'Beta production')
  assert.equal((await call('POST', `/p/${B}/v1/data/query/production`, { body: { query: 'count(*[_type == "post"])' } })).json.result, 1)
  assert.equal((await ok(multi, 'query', { project: B, query: 'count(*[_type == "post"])' })).result, 1)
  // 0.30: rejecting an agent's tool call passes the archive guard (an unknown call is a 404, not a 409); approving a
  // call or deciding a draft review stays blocked.
  const decide = (id: string, decision: string) => decideTask(call, `/v1/projects/${B}/tasks`, id, { body: { decision } })
  assert.equal((await decide('call:nope', 'reject')).json.error.code, 'not_found')
  assert.equal((await decide('call:nope', 'approve')).json.error.code, 'project_archived')
  assert.equal((await decide('review:production:p-production', 'approve')).json.error.code, 'project_archived')
  assert.equal((await decide('review:production:p-production', 'reject')).json.error.code, 'project_archived')
  const reader = app.admin.tokens(B).find((t) => t.label === 'beta reader')!
  assert.equal((await call('DELETE', `/v1/projects/${B}/tokens/${reader.id}`)).status, 200)
})

test('TES-209 denial: only admins archive or unarchive', async () => {
  const editor = await projectToken(A, { label: 'A editor', permissions: ['content:read', 'content:write'] })
  assert.equal((await call('POST', `/v1/projects/${A}/archive`, { token: editor.secret })).status, 403)
  assert.equal((await tool(editor.secret, 'set_project_archived', { archived: true, confirm: true })).data.code, 'forbidden')
  assert.ok(!(await names(editor.secret)).includes('set_project_archived'))
  const limited = await pat({ permissions: ['content:read', 'content:write'] })
  assert.equal((await tool(limited.secret, 'set_project_archived', { archived: false, project: B })).data.code, 'forbidden')
  assert.ok(app.admin.isArchived(B))
  // Anonymous callers cannot see archived projects either.
  cookie = ''
  const anon = await http.request(`http://cms.test/v1/projects/${B}/archive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: false }) })
  assert.equal(anon.status, 401)
})

test('TES-209: unarchive makes the project writable and visible again', async () => {
  // Sign in again (the denial test dropped the session).
  const login = await call('POST', '/v1/auth/login', { body: { email: 'owner@g.test', password: 'password1234' } })
  assert.equal(login.status, 200, JSON.stringify(login.json))
  csrf = login.json.csrfToken
  const r = await ok(multi, 'set_project_archived', { archived: false, project: B })
  assert.equal(r.changed, true)
  assert.equal(app.admin.project(B)!.archivedAt, null)
  assert.equal((await mutate(B, 'production', [{ createOrReplace: { _id: 'again', _type: 'post', title: 'x' } }])).status, 200)
  assert.equal((await call('GET', '/v1/projects')).json.projects.length, 2)
  assert.equal((await call('POST', `/v1/projects/${B}/archive`, { body: { archived: false } })).json.changed, false)
})

// ------------------------------------------------------------------------------------------------ TES-179
test('TES-179: resolve_embed and geocode_address over MCP', async () => {
  const writer = (await projectToken(A, { label: 'Writer', permissions: ['content:read', 'content:write'] })).secret
  const e = await ok(writer, 'resolve_embed', { url: 'https://www.youtube.com/watch?v=abc' })
  assert.equal(e.embed.provider, 'youtube')
  assert.match(e.embed.title, /^Video/)
  assert.equal((await tool(writer, 'resolve_embed', { url: 'https://vimeo.com/1', providers: ['youtube'] })).data.code, 'embed_provider_not_allowed')
  assert.equal((await tool(writer, 'resolve_embed', { url: 'http://127.0.0.1/admin' })).data.code, 'private_address')
  const g = await ok(writer, 'geocode_address', { q: 'Hlavné námestie, Bratislava', limit: 1 })
  assert.deepEqual({ lat: g.results[0].lat, lng: g.results[0].lng }, { lat: 48.1439, lng: 17.1097 })
  // Denial: resolving needs content:write (the Studio route's permission), so a read token does not get the tool.
  const reader = (await projectToken(A, { label: 'Reader', permissions: ['content:read'] })).secret
  assert.equal((await tool(reader, 'resolve_embed', { url: 'https://www.youtube.com/watch?v=abc' })).data.code, 'forbidden')
  assert.ok(!(await names(reader)).includes('resolve_embed') && (await names(reader)).includes('geocode_address'))
  assert.ok((await tool(reader, 'geocode_address', { q: 'Bratislava' })).ok)
})

test('TES-179, TES-712: the embed refresh (call_api POST …/embeds/refresh) re-resolves stale previews in drafts and published documents', async () => {
  const old = { _type: 'embed', url: 'https://www.youtube.com/watch?v=old', provider: 'youtube', title: 'Old title', fetchedAt: '2020-01-01T00:00:00.000Z' }
  const fresh = { _type: 'embed', url: 'https://www.youtube.com/watch?v=new', provider: 'youtube', title: 'Fresh', fetchedAt: new Date().toISOString() }
  const r = await mutate(A, 'production', [
    { createOrReplace: { _id: 'emb', _type: 'post', title: 'Published', video: old, clips: [{ _key: 'c1', _type: 'clip', media: { ...old, url: 'https://www.youtube.com/watch?v=clip' } }, { _key: 'c2', _type: 'clip', media: fresh }] } },
    { createOrReplace: { _id: 'drafts.emb', _type: 'post', title: 'Draft', video: old } },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const writer = (await projectToken(A, { label: 'Refresher', permissions: ['content:read', 'content:write'] })).secret
  const refresh = (token: string, body: Record<string, unknown>, dryRun = false) => ok(token, 'call_api', { method: 'POST', path: `/v1/projects/${A}/embeds/refresh`, body, ...(dryRun ? { dryRun: true } : {}) })
  // Dry run: resolves and reports, saves nothing.
  const dry = await refresh(writer, { ids: ['emb'] }, true)
  assert.deepEqual(dry.refreshed.map((x: any) => `${x.id} ${x.path}`), ['drafts.emb video'])
  assert.deepEqual(dry.skipped.map((x: any) => `${x.id} ${x.path}`).sort(), ['emb clips[_key=="c1"].media', 'emb video'])
  const raw = () => app.store.load(app.dataset(app.project(A), 'production'))
  assert.equal((raw().get('drafts.emb') as any).video.title, 'Old title')
  // Without content:publish only the draft is refreshed; the published version is reported as skipped.
  const run = await refresh(writer, { ids: ['emb'] })
  assert.equal(run.refreshed.length, 1)
  assert.match((raw().get('drafts.emb') as any).video.title, /^Video/)
  assert.equal((raw().get('emb') as any).video.title, 'Old title')
  // With content:publish the published document is refreshed in place; fresh embeds are left alone.
  const publisher = (await projectToken(A, { label: 'Publisher', permissions: ['content:read', 'content:write', 'content:publish'] })).secret
  const all = await refresh(publisher, { ids: ['emb'] })
  assert.deepEqual(all.refreshed.map((x: any) => x.path).sort(), ['clips[_key=="c1"].media', 'video'])
  const pub = raw().get('emb') as any
  assert.match(pub.video.title, /^Video/)
  assert.equal(pub.video.url, 'https://www.youtube.com/watch?v=old')
  assert.equal(pub.clips[0]._key, 'c1')
  assert.match(pub.clips[0].media.title, /^Video/)
  assert.equal(pub.clips[1].media.title, 'Fresh')
  assert.equal((await refresh(publisher, { ids: ['emb'] })).refreshed.length, 0, 'nothing is stale any more')
  // The limit caps URLs per call and reports the rest.
  await mutate(A, 'production', [{ createOrReplace: { _id: 'drafts.many', _type: 'post', video: { ...old, url: 'https://www.youtube.com/watch?v=m1' }, clips: [{ _key: 'k', _type: 'clip', media: { _type: 'embed', url: 'https://www.youtube.com/watch?v=m2' } }] } }])
  const capped = await refresh(publisher, { ids: ['many'], limit: 1 })
  assert.equal(capped.refreshed.length, 1)
  assert.equal(capped.remaining, 1)
})

test('TES-179 denial: refreshing needs content:write in that dataset', async () => {
  const reader = (await projectToken(A, { label: 'Reader 2', permissions: ['content:read'] })).secret
  assert.equal((await call('POST', `/v1/projects/${A}/embeds/refresh`, { token: reader, body: {} })).status, 403)
  const staging = (await projectToken(A, { label: 'Staging writer', permissions: ['content:read', 'content:write'], datasets: ['staging'] })).secret
  assert.equal((await call('POST', `/v1/projects/${A}/embeds/refresh`, { token: staging, body: { dataset: 'production' } })).status, 403)
  assert.equal((await tool(staging, 'call_api', { method: 'POST', path: `/v1/projects/${A}/embeds/refresh`, body: { dataset: 'production' } })).data.code, 'forbidden')
})

test('TES-179, 0.17: array min rules apply to non-empty lists (like Sanity); required demands at least one item and wins', () => {
  const schema = app.schemas.get(A)
  const issues = (doc: Record<string, unknown>) => validateDocument({ _id: 'g', _type: 'gallerySet', needed: [{ _key: 'n', _type: 'neededItem', label: 'x' }], ...doc }, schema, { lookup: () => null, isUnique: () => true } as any)
    .errors.map((e) => `${e.path}:${e.code}`).sort()
  assert.deepEqual(issues({}), [])
  assert.deepEqual(issues({ rows: [], tags: [], picks: [] }), [], 'an empty list is not checked against min (use required)')
  assert.deepEqual(issues({ rows: [{ _key: 'a', _type: 'rowsItem', label: 'one' }], tags: ['x'], picks: ['a'] }), ['rows:min', 'tags:min'])
  assert.deepEqual(issues({ rows: [{ _key: 'a', _type: 'rowsItem' }, { _key: 'b', _type: 'rowsItem' }], picks: ['a'] }), [])
  assert.deepEqual(issues({ needed: [], rows: [{ _key: 'a', _type: 'rowsItem' }, { _key: 'b', _type: 'rowsItem' }], picks: ['b'] }), ['needed:required'], 'required and min on an empty list: one issue')
})
