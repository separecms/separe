// TES-551 (M6): workflow recipes (src/ai/recipes.ts). A recipe creates its agents (off) and its automation (a draft, off)
// through the ordinary paths; what exists is kept. Covers: the list, the dry run, the install, keeping what exists, the
// automation's dry run (mocked agent steps, the approval), the denials (an editor, an agent's own credential, the
// modules off), an unknown recipe, and the agent path (call_api reads; installing is Studio only).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { getAgent } from '../src/ai/agents.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const R = `/v1/projects/${pid}/ai/recipes`
let admin: Awaited<ReturnType<typeof h.member>>, editor: Awaited<ReturnType<typeof h.member>>
const as = (w: { cookie: string; csrf: string }) => ({ cookie: w.cookie, csrf: w.csrf })

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  admin = await h.member('admin@recipe.test', 'admin')
  editor = await h.member('editor@recipe.test', 'editor')
})

test('recipes: listed for project admins; a dry run creates nothing; the install creates agents (off) and a draft automation', async () => {
  const list = await call('GET', R, as(admin))
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.json.recipes.map((r: any) => r.id), ['research-write-review', 'editor-in-chief'])
  assert.equal((await call('GET', R, as(editor))).status, 403)
  const one = await call('GET', `${R}/research-write-review`, as(admin))
  assert.equal(one.json.recipe.definition.automation.steps.length, 4)
  assert.equal((await call('GET', `${R}/nope`, as(admin))).json.error.code, 'ai_recipe_not_found')

  const dry = await call('POST', `${R}/research-write-review/install`, { body: { dryRun: true }, ...as(admin) })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.agents.map((a: any) => a.status), ['created', 'created', 'created'])
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/agents/researcher`, as(admin))).status, 404, 'a dry run creates nothing')

  assert.equal((await call('POST', `${R}/research-write-review/install`, { body: {}, ...as(editor) })).status, 403)
  const r = await call('POST', `${R}/research-write-review/install`, { body: {}, ...as(admin) })
  assert.equal(r.status, 201, r.text)
  assert.deepEqual([r.json.installed, r.json.automation], [true, { id: 'research-write-review', title: 'Research, write, review', status: 'created', enabled: false }])
  for (const slug of ['researcher', 'writer', 'reviewer']) {
    const a = getAgent(app, pid, slug)
    assert.ok(a && a.kind === 'custom' && !a.enabled, slug)
    assert.equal(a!.limits.maxDelegations, 0)
  }
  assert.equal(getAgent(app, pid, 'writer')!.role, 'contributor')
  const auto = await call('GET', `/v1/projects/${pid}/automations/research-write-review`, as(admin))
  assert.equal(auto.status, 200, auto.text)
  assert.equal(auto.json.enabled, false)
  // The automation's dry run: the agent steps are mocked, the approval simulated.
  const run = await call('POST', `/v1/projects/${pid}/automations/dry-run`, { body: { id: 'research-write-review', sample: { input: { topic: 'Headless CMS basics' } } }, ...as(admin) })
  assert.equal(run.status, 200, run.text)
  assert.ok(['succeeded', 'waiting'].includes(run.json.status), run.text)
  const acts = (await call('GET', `/v1/projects/${pid}/activity?pageSize=200`, as(admin))).json
  assert.match(JSON.stringify(acts), /ai\.recipe_installed/)
})

test('a second recipe keeps the agents that exist and adds the one that delegates; refusals', async () => {
  const r = await call('POST', `${R}/editor-in-chief/install`, { body: {}, ...as(admin) })
  assert.equal(r.status, 201, r.text)
  assert.deepEqual(r.json.agents.map((a: any) => `${a.slug}:${a.status}`), ['researcher:exists', 'writer:exists', 'reviewer:exists', 'editor-in-chief:created'])
  assert.equal(r.json.automation, null)
  assert.equal(getAgent(app, pid, 'editor-in-chief')!.limits.maxDelegations, 3)
  // Installing again changes nothing.
  const again = await call('POST', `${R}/editor-in-chief/install`, { body: {}, ...as(admin) })
  assert.ok(again.json.agents.every((a: any) => a.status === 'exists'))
  // An agent's own credential never installs agents.
  const chief = getAgent(app, pid, 'editor-in-chief')!
  const cred = app.admin.tokens(pid).find((t) => t.agentId === chief.id)!
  const access = app.identity.access({ kind: 'token', token: cred }, pid)
  assert.equal((await call('GET', R, { token: undefined, anonymous: true })).status, 401)
  const { installRecipe } = await import('../src/ai/recipes.ts')
  assert.throws(() => installRecipe(app, { ...access, perms: new Set([...access.perms, 'admin', 'automations:write']) } as never, 'research-write-review', { dryRun: true }), (e: any) => e.code === 'self_modification')
  // The modules off.
  app.admin.updateProject(pid, { settings: { modules: { automations: false } } } as never)
  assert.equal((await call('POST', `${R}/research-write-review/install`, { body: { dryRun: true }, ...as(admin) })).json.error.code, 'module_disabled')
  assert.equal((await call('POST', `${R}/editor-in-chief/install`, { body: { dryRun: true }, ...as(admin) })).status, 200, 'a recipe without an automation needs only the agents module')
  app.admin.updateProject(pid, { settings: { modules: { automations: true, agents: false } } } as never)
  assert.equal((await call('GET', R, as(admin))).json.error.code, 'module_disabled')
  app.admin.updateProject(pid, { settings: { modules: { agents: true } } } as never)
})

test('the agent path: call_api reads the recipes; installing one is Studio only (TES-856), a dry run too', async () => {
  const tok = await h.token(['admin'])
  const api = (method: string, path: string, body?: unknown) => call('POST', '/mcp?toolsets=core', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method, path, ...(body ? { body } : {}) } } } })
  const listed = await api('GET', R)
  assert.ok(!listed.json.result.isError, listed.text)
  assert.match(JSON.stringify(listed.json.result), /editor-in-chief/)
  const res = await api('POST', `${R}/editor-in-chief/install`, { dryRun: true })
  assert.equal(res.json.result.isError, true, res.text)
  assert.equal(res.json.result.structuredContent.error.code, 'studio_only')
  assert.match(res.json.result.structuredContent.error.details.url, /\/settings\/ai\/agents$/)
  assert.equal((await call('POST', `${R}/editor-in-chief/install`, { body: { dryRun: true }, ...as(admin) })).status, 200, 'a person installs it')
})
