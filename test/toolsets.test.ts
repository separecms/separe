// TES-713: one axis of toolsets. Every tool declares exactly one toolset (src/mcp/toolsets.ts TOOLSETS, or its plugin's
// name); ?toolsets=, a custom agent's tools.toolsets and the assistant's load_tools select by it alone, plus core and
// all. Policy groups and module names select nothing. A name that is not a toolset is never silent: the MCP URL refuses
// it (TES-747: 400, JSON-RPC -32602 unknown_toolset), and an agent with one is refused in the Studio (422 unknown_toolset). Migration 036 rewrites
// the stored toolsets of custom agents.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { providers, globalProviders } from '../src/mcp/registry.ts'
import { agentToolList, catalogFor, MAX_AGENT_TOOLS, personTools } from '../src/mcp/server.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { projectAiSettings } from '../src/ai/access.ts'
import { loadInto, MAX_ASSISTANT_TOOLS, toolsOfName } from '../src/ai/assistant/toolsets.ts'
import { TOOLSETS, TOOLSET_NAMES, closestToolset, inToolsets, pluginToolsets, toolsetCatalog, validToolsets } from '../src/mcp/toolsets.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'
import { getAgent } from '../src/ai/agents.ts'

const h = await securityHarness({}, { rich: true }) // every bundled plugin, a page tree, a Notion-style, a taxonomy and a form type
const { app, call, pid } = h
after(() => h.cleanup())
setInstanceModules(app, Object.fromEntries(MODULES.map((m) => [m, true])))
app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
const ownerAccess = () => resolveAccess({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid, () => undefined)

let pat = ''
async function rpc(method: string, params: Record<string, unknown> = {}, toolsets?: string) {
  pat ||= (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'toolsets' } })).json.secret as string
  const r = await call('POST', `/mcp${toolsets !== undefined ? `?toolsets=${toolsets}` : ''}`, { token: pat, body: { jsonrpc: '2.0', id: 1, method, params } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
/** TES-747: the refusal of a ?toolsets= list with a name that is not a toolset. */
async function refused(toolsets: string) {
  const r = await call('POST', `/mcp?toolsets=${toolsets}`, { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  assert.equal(r.status, 400, r.text)
  assert.equal(r.json.error.code, -32602)
  assert.equal(r.json.error.data.code, 'unknown_toolset')
  return r.json.error.data as { unknown: string[]; valid: string[]; hint: string }
}
const listed = async (toolsets: string) => ((await rpc('tools/list', {}, toolsets)).result.tools as { name: string }[]).map((t) => t.name)
async function context(toolsets: string, args: Record<string, unknown> = {}) {
  const r = await rpc('tools/call', { name: 'get_project_context', arguments: args }, toolsets)
  return JSON.parse(r.result.content[0].text)
}

test('every tool and global tool declares exactly one toolset: a TOOLSETS name, or its plugin\'s name', () => {
  const project = app.project(pid)
  const access = ownerAccess()
  const plugins = new Set(pluginToolsets(app))
  assert.ok(plugins.has('seo') && plugins.has('menus'), 'the bundled plugins have tools')
  const seen: string[] = []
  // Every provider, every surface (the assistant's and agent runs' own tools too), modules on.
  for (const p of providers) for (const t of p({ app, project, access, digest: '' })) {
    seen.push(t.name)
    assert.equal(typeof t.toolset, 'string', `${t.name} declares a toolset`)
    if (t.group === 'plugins.tools') assert.ok(plugins.has(t.toolset), `${t.name}: its plugin's name (${t.toolset})`)
    else assert.ok(TOOLSET_NAMES.includes(t.toolset), `${t.name}: "${t.toolset}" is a toolset`)
  }
  const cred = { projects: () => [], access: () => null, instancePrincipal: () => true, organizationPrincipal: () => null, label: 'x', policy: null, organizations: () => [] } as never
  for (const p of globalProviders) for (const t of p({ app, credential: cred, catalog: true })) {
    seen.push(t.name)
    assert.ok(TOOLSET_NAMES.includes(t.toolset), `${t.name}: "${t.toolset}" is a toolset`)
  }
  assert.ok(seen.length > 250, `${seen.length} tools checked`)
  // The catalog the Studio reads carries the one toolset of each tool.
  for (const t of catalogFor(app, project, access)) assert.ok(TOOLSET_NAMES.includes(t.toolset) || plugins.has(t.toolset), t.name)
  // No toolset shares a name with a plugin, core or all.
  for (const n of TOOLSET_NAMES) assert.ok(!plugins.has(n) && n !== 'core' && n !== 'all', n)
  assert.deepEqual(validToolsets(app).slice(0, 2 + TOOLSETS.length), ['core', 'all', ...TOOLSET_NAMES])
  assert.deepEqual(toolsetCatalog(app).map((t) => t.name), [...TOOLSET_NAMES, ...plugins])
})

test('inToolsets reads only all, core and the tool\'s own toolset', () => {
  const t = { name: 'list_translation_jobs', toolset: 'i18n' }
  const core = new Set(['get_schema'])
  assert.equal(inToolsets(new Set(['i18n']), t, core), true)
  assert.equal(inToolsets(new Set(['all']), t, core), true)
  assert.equal(inToolsets(new Set(['core']), t, core), false)
  assert.equal(inToolsets(new Set(['core']), { name: 'get_schema', toolset: 'content' }, core), true, 'a core tool with core')
  assert.equal(inToolsets(new Set(['content']), { name: 'get_schema', toolset: 'content' }, core), true, 'a core tool with its own toolset')
  for (const old of ['translation', 'content.read', 'content', 'list_translation_jobs', '*']) assert.equal(inToolsets(new Set([old]), t, core), false, old)
})

test('?toolsets=: each toolset lists its own tools; a policy group, a parent group or a module name is refused', async () => {
  const core = await listed('core')
  const i18n = await listed('core,i18n')
  const added = i18n.filter((n) => !core.includes(n))
  assert.ok(added.includes('list_translation_jobs') && added.includes('get_dictionary') && added.includes('list_translation_reviews'), added.join(','))
  const project = app.project(pid)
  const toolsetOf = new Map(catalogFor(app, project, ownerAccess()).map((t) => [t.name, t.toolset]))
  for (const n of added) assert.equal(toolsetOf.get(n), 'i18n', n)
  for (const old of ['content.read', 'content.write', 'admin.members', 'automations.read', 'reviews', 'translation', 'notes', 'comments', 'knowledge', 'views', 'agents', 'plugins', 'plugins.tools', 'ops.backups']) {
    assert.deepEqual((await refused(old)).unknown, [old], `${old} is not a toolset`)
  }
  // The toolsets together are every tool, each listed under one.
  const all = await listed('all')
  const union = new Set<string>()
  for (const ts of validToolsets(app).filter((n) => n !== 'all' && n !== 'core')) for (const n of await listed(ts)) { assert.ok(!union.has(n), `${n} is in one toolset`); union.add(n) }
  assert.deepEqual([...union].sort(), [...all].filter((n) => n !== 'list_projects').sort())
})

test('get_project_context: every tool under its one toolset with a title; unknown names refused with the closest toolset', async () => {
  const bad = await refused('core,translation,notes,contnet,releases')
  assert.deepEqual(bad.unknown, ['translation', 'notes', 'contnet'])
  assert.match(bad.hint, /Did you mean "i18n"\?/)
  assert.ok(bad.valid.includes('i18n') && bad.valid.includes('seo'))
  const ctx = await context('core,releases', { tools: true })
  assert.deepEqual(ctx.toolsets.loaded, ['core', 'releases'])
  const names = new Set<string>()
  for (const g of ctx.toolsets.available) {
    assert.ok(validToolsets(app).includes(g.name), g.name)
    assert.equal(typeof g.title, 'string')
    for (const n of g.tools) { assert.ok(!names.has(n), `${n} is listed once`); names.add(n) }
  }
  assert.ok(!ctx.toolsets.available.some((g: { name: string }) => g.name === 'releases'), 'a loaded toolset is not offered again')
  assert.equal(ctx.toolsets.available.find((g: { name: string }) => g.name === 'i18n').title, 'Translation and localization')
  // Without tools: true, each toolset with its title and count.
  const short = await context('core')
  assert.ok(short.toolsets.available.every((g: { name: string; title: string; count: number }) => g.title && g.count > 0 && !('tools' in g)))
  assert.equal(short.toolsets.unknown, undefined)
})

test('the server instructions name the valid toolsets; a name that is not one is refused before them', async () => {
  const init = (await rpc('initialize', { protocolVersion: '2025-06-18' }, 'core')).result.instructions as string
  assert.match(init, /toolsets: all, content, pages, data, releases, media, schema, i18n, collaboration, forms, automations, email, analytics, ai, admin, instance, organizations/)
  assert.match((await refused('core,content.read')).hint, /Did you mean "content"\?/)
  const clean = (await rpc('initialize', { protocolVersion: '2025-06-18' }, 'core')).result.instructions as string
  assert.doesNotMatch(clean, /Not toolsets/)
})

test('an agent with a name that is not a toolset is refused: 422 unknown_toolset with the valid names and the closest one; agents are changed in the Studio', async () => {
  const base = { enabled: false, role: 'contributor', autonomy: 'approve' }
  const bad = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { ...base, name: 'Old names', slug: 'old-names', tools: { toolsets: ['core', 'content.write'] } } })
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.code, 'unknown_toolset')
  assert.deepEqual(bad.json.error.details.unknown, ['content.write'])
  assert.ok(bad.json.error.details.valid.includes('content'))
  assert.match(bad.json.error.hint, /Did you mean "content"\?/)
  const ok = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { ...base, name: 'New names', slug: 'new-names', tools: { toolsets: ['core', 'i18n', 'seo'] } } })
  assert.equal(ok.status, 201, ok.text)
  assert.deepEqual(ok.json.agent.tools.toolsets, ['core', 'i18n', 'seo'])
  const put = await call('PUT', `/v1/projects/${pid}/ai/agents/new-names`, { body: { tools: { toolsets: ['translation'] } } })
  assert.equal(put.status, 422, put.text)
  assert.match(put.json.error.hint, /Did you mean "i18n"\?/)
  // TES-856: managing agents is Studio only: upsert_ai_agent is no tool, and call_api hears studio_only.
  const mcp = await rpc('tools/call', { name: 'upsert_ai_agent', arguments: { agent: 'new-names', tools: { toolsets: ['reviews'] } } }, 'all')
  assert.equal(mcp.error?.data?.code, 'unknown_tool', JSON.stringify(mcp))
  const api = await rpc('tools/call', { name: 'call_api', arguments: { method: 'PUT', path: `/v1/projects/${pid}/ai/agents/new-names`, body: { tools: { toolsets: ['reviews'] } } } }, 'all')
  assert.equal(JSON.parse(api.result.content[0].text).error.code, 'studio_only', JSON.stringify(api))
  assert.equal(getAgent(app, pid, 'new-names').tools.toolsets.join(','), 'core,i18n,seo', 'nothing saved')
})

test(`036_toolset_names rewrites a stored agent's toolsets to the new names (${ENGINE})`, async () => {
  const made = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: false, role: 'contributor', autonomy: 'approve', name: 'Stored', slug: 'stored', tools: { toolsets: ['core'] } } })
  assert.equal(made.status, 201, made.text)
  const old = { toolsets: ['core', 'content.write', 'translation', 'notes', 'comments', 'plugins.tools', 'seo', 'automations.read', 'automations', 'admin.members', 'knowledge'], deny: ['publish'] }
  app.admin.db.prepare('UPDATE ai_agents SET tools = ? WHERE project_id = ? AND slug = ?').run(JSON.stringify(old), pid, 'stored')
  const kb = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: false, role: 'contributor', autonomy: 'approve', name: 'Wiki', slug: 'wiki', tools: { toolsets: ['core'] } } })
  assert.equal(kb.status, 201, kb.text)
  app.admin.db.prepare('UPDATE ai_agents SET tools = ? WHERE project_id = ? AND slug = ?').run(JSON.stringify({ toolsets: ['core', 'knowledge', 'views'] }), pid, 'wiki')
  const raw = (slug: string) => (app.admin.db.prepare('SELECT tools FROM ai_agents WHERE project_id = ? AND slug = ?').get(pid, slug) as { tools: string }).tools
  const untouched = raw('new-names')
  // The file as the migration runner runs it: as it is on SQLite, untranslated on Postgres (src/store/postgres/db.ts).
  const sql = migrationSql(ENGINE, '036_toolset_names.sql')
  const db = app.admin.db as unknown as { exec(s: string): void; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
  if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
  const a = getAgent(app, pid, 'stored')
  // A content group becomes the three toolsets its tools are in now (content, pages, data); knowledge is in pages already.
  assert.deepEqual(a.tools, { toolsets: ['core', 'content', 'pages', 'data', 'i18n', 'collaboration', 'seo', 'automations', 'admin'], deny: ['publish'] })
  assert.deepEqual(getAgent(app, pid, 'wiki').tools.toolsets, ['core', 'pages'], 'knowledge and views are the pages toolset')
  // The built-in assistant's marker and new names stay as they are.
  assert.deepEqual(getAgent(app, pid, 'assistant').tools.toolsets, ['assistant'])
  assert.deepEqual(getAgent(app, pid, 'new-names').tools.toolsets, ['core', 'i18n', 'seo'])
  assert.equal(raw('new-names'), untouched, 'an agent without old names keeps its stored text byte for byte')
})

test('closestToolset: a near miss, the name before a dot, or a word of a toolset\'s title or description', () => {
  const valid = validToolsets(app)
  assert.equal(closestToolset('contnet', valid), 'content')
  assert.equal(closestToolset('admin.members', valid), 'admin')
  assert.equal(closestToolset('translation', valid), 'i18n')
  assert.equal(closestToolset('discussions', valid), 'collaboration')
  assert.equal(closestToolset('dashboards', valid), 'analytics')
  assert.equal(closestToolset('knowledge', valid), 'pages')
  assert.equal(closestToolset('views', valid), 'pages')
  assert.equal(closestToolset('xyz', valid), undefined)
})

/** TES-713: how many tools each toolset adds to the assistant on the rich project (printed for the report). */
export const ADDS: Record<string, number> = {}

test('every toolset fits on its own: the assistant loads it, a custom agent gets all its tools; content keeps 10 tools of headroom', () => {
  const project = app.project(pid)
  const access = ownerAccess()
  assert.ok(app.schemas.get(pid).taxonomies().length > 0, 'the rich project has a taxonomy type')
  const box = assistant(app).prompt({ project, ds: app.dataset(project, 'production'), access }, projectAiSettings(app, pid), null, null).box
  const base = assistant(app).offered(box, []).length
  const projectTools = personTools(app, project, access) // the project tools an agent may be offered
  for (const ts of validToolsets(app).filter((n) => n !== 'core' && n !== 'all')) {
    const own = toolsOfName(box, ts)
    if (!own.length) continue // instance and organizations: no project tools for the assistant
    const r = loadInto(box, [], [ts])
    assert.deepEqual([r.added, r.tooLarge], [[ts], []], `the assistant loads ${ts}`)
    const offered = assistant(app).offered(box, r.loaded).length
    assert.ok(offered <= MAX_ASSISTANT_TOOLS, `${ts}: ${offered} tools offered`)
    ADDS[ts] = offered - base
    // A custom agent with core and this toolset is offered every tool of it, nothing cut at MAX_AGENT_TOOLS.
    const list = agentToolList(app, project, access, { toolsets: ['core', ts] })
    assert.deepEqual(list.leftOut, [], `an agent with ${ts}: nothing left out`)
    const names = new Set(list.tools.map((t) => t.name))
    for (const t of projectTools.filter((t) => t.toolset === ts)) assert.ok(names.has(t.name), `${ts}: ${t.name} offered to the agent`)
    assert.ok(list.tools.length <= MAX_AGENT_TOOLS)
  }
  assert.ok(assistant(app).offered(box, ['content']).length <= MAX_ASSISTANT_TOOLS - 10, `content: ${assistant(app).offered(box, ['content']).length} tools offered, keep 10 under ${MAX_ASSISTANT_TOOLS}`)
  assert.ok(agentToolList(app, project, access, { toolsets: ['core', 'content'] }).tools.length <= MAX_AGENT_TOOLS - 10, 'content leaves an agent 10 tools of headroom')
  if (process.env.SEPARE_PRINT_TOOLSETS) console.log('ASSISTANT', base, JSON.stringify(ADDS))
})

test('an agent whose toolsets add more than MAX_AGENT_TOOLS is told which tools are left out (GET …/ai/agents/:id, list_ai_agents)', async () => {
  const made = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: false, role: 'editor', autonomy: 'approve', name: 'Big', slug: 'big', tools: { toolsets: ['core', 'content', 'pages', 'data', 'collaboration'] } } })
  assert.equal(made.status, 201, made.text)
  const r = await call('GET', `/v1/projects/${pid}/ai/agents/big`)
  assert.equal(r.status, 200, r.text)
  const tl = r.json.agent.toolList
  assert.equal(tl.max, MAX_AGENT_TOOLS)
  assert.equal(tl.offered, MAX_AGENT_TOOLS)
  assert.ok(tl.leftOut.length > 0, JSON.stringify(tl))
  assert.deepEqual([...tl.leftOut].sort(), tl.leftOut, 'cut by name: the last ones')
  const small = await call('GET', `/v1/projects/${pid}/ai/agents/new-names`)
  assert.deepEqual(small.json.agent.toolList.leftOut, [])
  const mcp = await rpc('tools/call', { name: 'list_ai_agents', arguments: { agent: 'big' } }, 'core,ai')
  assert.deepEqual(JSON.parse(mcp.result.content[0].text).agent.toolList.leftOut, tl.leftOut)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/agents/assistant`)).json.agent.toolList, undefined, 'built-in agents have no tool list')
})
