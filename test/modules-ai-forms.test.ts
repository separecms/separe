// 0.54: AI and Forms and submissions are modules (src/modules.ts), on by default. Their state at every level (default,
// the stored instance map, organization, project), the routes they gate, the MCP tools, the AI
// governance refusal, automation steps and triggers, plugins that need the AI module, and the denial paths.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const { securityHarness } = await import('./security-helpers.ts')
const { DEFAULT_ON, MODULES, moduleEnabled, moduleStates, setInstanceModules, onlyModules, setOrganizationModules, moduleForPath } = await import('../src/modules.ts')
const { agents } = await import('../src/agent/index.ts')
const { aiProvider, aiStatus } = await import('../src/ai/access.ts')
const { stepTypesFor } = await import('../src/automations/plugin-steps.ts')

// A plugin whose manifest says it needs a language model ("llm": "required").
const needsLlm = {
  name: 'needs-llm', version: '1.0.0', manifest: { manifestVersion: 1, name: 'needs-llm', version: '1.0.0', title: 'Needs an LLM', description: 'A test plugin that needs the AI module.', compatibility: { separe: '>=0.1.0 <1.0.0', pluginApi: 2 }, llm: 'required' },
  routes(router: any, api: any) { router.get('/:pid/status', (c: any) => { api.context(c); return c.json({ ok: true }) }) },
}
const h = await securityHarness({}, { plugins: [{ use: needsLlm, enabled: true }] })
const { app, call, pid, member, token } = h
after(() => h.cleanup())

// A provider that is never called: the AI must be "available" so that only the module decides.
agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async () => { throw new Error('not called') } } as never)

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', fields: [{ name: 'email', type: 'email', validation: { required: true } }], form: { enabled: true } },
] }
// TES-687: the magic link is switched with the sign-in methods; the module switch refuses it.
const setModules = (enabled: readonly string[]) => call('PATCH', '/v1/instance/modules', { body: { modules: { ...onlyModules(enabled), magic_link: undefined } } })
const ALL_BUT = (...off: string[]) => MODULES.filter((m) => !off.includes(m))
const meta = (key: string, value: unknown) => app.admin.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
const access = () => app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid)
const intake = (body: Record<string, unknown> = { email: 'a@b.test' }) => call('POST', `/p/${pid}/v1/forms/production/lead`, { anonymous: true, body, headers: { 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } })

const AI_ROUTES = () => [
  ['GET', '/v1/instance/ai'], ['GET', '/v1/instance/ai/calls'], ['GET', '/v1/instance/ai/usage'], ['GET', '/v1/instance/ai/conversations'], ['GET', '/v1/instance/ai/projects'],
  ['GET', `/v1/projects/${pid}/ai`], ['GET', `/v1/projects/${pid}/ai/usage`], ['GET', `/v1/projects/${pid}/ai/calls`],
  ['GET', `/p/${pid}/v1/ai/assistant/status`], ['GET', `/p/${pid}/v1/ai/assistant/conversations`],
  ['POST', `/p/${pid}/v1/agent/action/production`],
] as const
const FORM_ROUTES = () => [
  ['GET', `/p/${pid}/v1/forms/production`], ['GET', `/p/${pid}/v1/forms/production/lead/submissions`], ['GET', `/p/${pid}/v1/forms/production/lead/export`],
  ['POST', `/p/${pid}/v1/forms/production/lead/test`], ['GET', `/v1/projects/${pid}/forms/lead`],
] as const

test('setup: a form type', async () => {
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(r.status, 200, r.text)
})

test('a new instance has ai, forms, discussions and type_locks on (source default); the others off', () => {
  assert.deepEqual([...DEFAULT_ON].sort(), ['ai', 'discussions', 'forms', 'type_locks'])
  for (const m of moduleStates(app, pid)) assert.deepEqual([m.name, m.enabled, m.source], [m.name, DEFAULT_ON.includes(m.name), 'default'])
})

test('the stored map decides the modules it names, ai, forms and discussions included', async () => {
  meta('instance.modules', { analytics: true })
  assert.equal(moduleStates(app).find((m) => m.name === 'ai')!.source, 'default', 'a module the map leaves out keeps its default')
  assert.equal(moduleStates(app).find((m) => m.name === 'analytics')!.source, 'instance')
  const view = await call('GET', '/v1/instance/modules')
  assert.deepEqual(view.json.modules.filter((m: any) => m.enabled).map((m: any) => m.name).sort(), ['ai', 'analytics', 'discussions', 'forms', 'type_locks'])
  assert.deepEqual(view.json.stored, { analytics: true })
  assert.ok(view.json.modules.every((m: any) => typeof m.whenOff === 'string' && m.whenOff.length > 10), 'every module says what stays when it is off')
  setInstanceModules(app, onlyModules(['analytics']), { replace: true })
  assert.equal(moduleEnabled(app, 'ai'), false)
  assert.equal(moduleEnabled(app, 'forms'), false)
  assert.equal(moduleEnabled(app, 'analytics'), true)
  assert.deepEqual(JSON.parse((app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get('instance.modules') as { value: string }).value), onlyModules(['analytics']), 'one shape: { "<module>": true | false }')
  setInstanceModules(app, { ai: null, forms: null })
  assert.equal(moduleEnabled(app, 'ai'), true, 'null puts a module back to its default')
})

test('moduleForPath: AI and form routes, while private files and the agent status stay core', () => {
  assert.deepEqual(moduleForPath('/v1/instance/ai/calls'), { module: 'ai' })
  assert.deepEqual(moduleForPath('/v1/projects/p1/ai'), { module: 'ai', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/p/p1/v1/ai/assistant/production'), { module: 'ai', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/p/p1/v1/agent/action/production'), { module: 'ai', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/p/p1/v1/forms/production/lead'), { module: 'forms', projectId: 'p1' })
  assert.deepEqual(moduleForPath('/v1/projects/p1/forms/lead'), { module: 'forms', projectId: 'p1' })
  assert.equal(moduleForPath('/p/p1/v1/agent/status'), null)
  assert.equal(moduleForPath('/p/p1/v1/assets/private-url/production/a1'), null)
  assert.equal(moduleForPath('/files/private/p1/x.pdf'), null)
  assert.equal(moduleForPath('/v1/projects/p1/aisle'), null)
})

test('ai on: the AI routes answer; ai off: 404 module_disabled with a hint, and the AI governance refuses', async () => {
  assert.equal((await setModules([...MODULES])).status, 200)
  for (const [m, path] of AI_ROUTES()) {
    const r = await call(m, path, m === 'POST' ? { body: { action: 'summarize', documentId: 'nope', dryRun: true } } : {})
    assert.notEqual(r.json?.error?.code, 'module_disabled', `${m} ${path} while on`)
  }
  assert.equal(aiStatus(app, access()).available, true)
  assert.equal((await setModules(ALL_BUT('ai'))).status, 200)
  for (const [m, path] of AI_ROUTES()) {
    const r = await call(m, path, m === 'POST' ? { body: { action: 'summarize', documentId: 'nope', dryRun: true } } : {})
    assert.equal(r.status, 404, `${m} ${path}`)
    assert.equal(r.json.error.code, 'module_disabled', `${m} ${path}`)
    assert.equal(r.json.error.details.module, 'ai')
    assert.match(r.json.error.hint, /Server admin › Modules & plugins/)
  }
  // The Studio's status route stays: it says why (no ✨, no assistant).
  const st = await call('GET', `/p/${pid}/v1/agent/status`)
  assert.equal(st.status, 200)
  assert.deepEqual([st.json.enabled, st.json.available, st.json.reason, st.json.assistant.enabled, st.json.model], [false, false, 'module_disabled', false, null])
  assert.throws(() => aiProvider(app, access(), 'automation'), (e: any) => e.code === 'module_disabled')
  assert.ok(!stepTypesFor(app, app.admin.project(pid)!).some((s) => s.type.startsWith('ai.')), 'no AI steps in automations')
  assert.equal((await setModules([...MODULES])).status, 200)
  assert.ok(stepTypesFor(app, app.admin.project(pid)!).some((s) => s.type.startsWith('ai.')))
  assert.equal(aiStatus(app, access()).canUse, true)
})

test('forms off: intake and Inbox answer 404 module_disabled, submissions stay readable in Content; on again: intake works', async () => {
  assert.equal((await intake()).status < 300, true, 'intake while on')
  const triggers = async () => ((await call('GET', `/v1/projects/${pid}/automations/trigger-types`)).json.triggerTypes as { type: string }[]).map((t) => t.type)
  assert.ok((await triggers()).includes('form.submitted'))
  assert.equal((await setModules(ALL_BUT('forms'))).status, 200)
  const r = await intake()
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.equal(r.json.error.details.module, 'forms')
  for (const [m, path] of FORM_ROUTES()) {
    const x = await call(m, path, m === 'POST' ? { body: {} } : {})
    assert.equal(x.json?.error?.code, 'module_disabled', `${m} ${path}`)
  }
  // The documents stay: a member reads them in Content (the form type is still in the schema).
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "lead"]{email}')}`)
  assert.equal(q.status, 200, q.text)
  assert.ok(q.json.result.length >= 1)
  assert.ok(app.schemas.get(pid).documentTypes().some((t) => t.name === 'lead'), 'the type stays')
  // The default desk lists the form type while there is no Submissions screen.
  const desk = await call('GET', `/v1/projects/${pid}/structure`)
  assert.match(JSON.stringify(desk.json), /form-submissions/)
  assert.ok(!(await triggers()).includes('form.submitted'), 'no form triggers while off')
  assert.equal((await setModules([...MODULES])).status, 200)
  assert.ok((await intake()).status < 300, 'intake works again')
  assert.doesNotMatch(JSON.stringify((await call('GET', `/v1/projects/${pid}/structure`)).json), /form-submissions/)
})

test('MCP: AI and form tools are listed only while their module is on', async () => {
  const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'mcp', role: 'admin' } })
  assert.equal(tok.status, 201, tok.text)
  const names = async () => ((await call('POST', '/mcp?toolsets=all', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
  const AI = ['test_ai', 'get_ai_usage', 'list_ai_calls', 'list_ai_runs']
  const FORMS = ['list_submissions', 'update_submission_status', 'get_form', 'create_form', 'update_form', 'send_test_submission']
  let list = await names()
  for (const n of [...AI, ...FORMS]) assert.ok(list.includes(n), `${n} offered while on`)
  await setModules(ALL_BUT('ai', 'forms'))
  list = await names()
  for (const n of [...AI, ...FORMS]) assert.ok(!list.includes(n), `${n} hidden while off`)
  assert.ok(list.includes('query') && list.includes('search_documents'), 'content and knowledge tools stay')
  const called = await call('POST', '/mcp', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_submissions', arguments: {} } } })
  assert.ok(called.json.error || called.json.result?.isError, 'a hidden tool cannot be called')
  // 0.121: the agents module needs AI: with AI off and agents on, no agent, run or eval tool is offered (their routes
  // answer module_disabled for ai), and a call by name is refused.
  // TES-856: delete_ai_agent is no tool (managing agents is Studio only).
  const AGENTS = ['start_ai_run', 'cancel_ai_run', 'update_ai_run', 'revert_ai_run', 'set_ai_agents_paused', 'list_ai_eval_cases', 'run_ai_evals', 'get_ai_eval_run', 'list_ai_agents', 'propose_instruction']
  await setModules(ALL_BUT('ai'))
  list = await names()
  for (const n of AGENTS) assert.ok(!list.includes(n), `${n} hidden while AI is off`)
  const run = await call('POST', '/mcp', { token: tok.json.secret, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_ai_eval_cases', arguments: {} } } })
  assert.ok(run.json.error || run.json.result?.isError, 'a hidden agents tool cannot be called')
  const route = await call('GET', `/v1/projects/${pid}/ai/evals/cases`, { token: tok.json.secret })
  assert.deepEqual([route.status, route.json.error.code, route.json.error.details.module], [404, 'module_disabled', 'ai'])
  assert.ok(route.json.error.hint)
  await setModules([...MODULES])
  list = await names()
  for (const n of AGENTS) assert.ok(list.includes(n), `${n} offered again`)
  assert.ok(!list.includes('delete_ai_agent') && !list.includes('upsert_ai_agent'), 'managing agents is Studio only')
})

// TES-742: a tool that exists but this credential's scope does not grant says so (tool_not_granted, with the toolset
// and how to get it); a name that is no tool stays unknown_tool, and so does a granted-elsewhere tool of a module that is off.
test('MCP: a read token calling a form tool gets tool_not_granted, not unknown_tool; off modules stay hidden', async () => {
  await call('PUT', `/v1/projects/${pid}/schema`, { body: SCHEMA })
  const mk = async (types?: unknown, permissions?: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'reader', ...(permissions ? { permissions } : { role: 'viewer' }), ...(types ? { types } : {}) } })).json.secret as string
  const reader = await mk()
  const rpc = (tok: string, name: string) => call('POST', '/mcp', { token: tok, body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: {} } } })
  const errorOf = (r: Awaited<ReturnType<typeof rpc>>) => r.json.error?.data ?? r.json.result?.structuredContent?.error
  const held = await rpc(reader, 'list_submissions')
  const e = errorOf(held)
  assert.equal(e?.code, 'tool_not_granted', held.text)
  assert.equal(e.details.tool, 'list_submissions')
  assert.equal(e.details.toolset, 'forms')
  assert.match(e.hint, /types\.read/)
  assert.doesNotMatch(e.hint, /spelling/)
  // A name that is no tool at all: unknown_tool, as before.
  assert.equal(errorOf(await rpc(reader, 'list_submisions'))?.code, 'unknown_tool')
  // TES-865: naming the type is not enough for a viewer token: submissions need content:private-fields, and the error says so.
  const named = errorOf(await rpc(await mk({ read: ['*', 'lead'] }), 'list_submissions'))
  assert.equal(named?.code, 'tool_not_granted')
  assert.equal(named.details.permission, 'content:private-fields')
  // Granted: the token that names the private type and reads personal data runs it.
  const granted = await rpc(await mk({ read: ['*', 'lead'] }, ['content:read', 'content:private-fields']), 'list_submissions')
  assert.ok(!granted.json.error && !granted.json.result?.isError, granted.text)
  // The forms module off: the tool is not revealed to the reader.
  await setModules(ALL_BUT('forms'))
  try {
    assert.equal(errorOf(await rpc(reader, 'list_submissions'))?.code, 'unknown_tool')
  } finally { await setModules([...MODULES]) }
})

test('TES-621: the AI instance tools follow the instance switch; the AI preference tools stay for their owner', async () => {
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { label: 'instance agent', currentPassword: 'owner-password-1' } })
  assert.equal(pat.status, 201, pat.text)
  const rpc = (id: number, method: string, params?: unknown) => call('POST', '/mcp?toolsets=all', { token: pat.json.secret, body: { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) } })
  const names = async () => ((await rpc(1, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name)
  const INSTANCE_AI = ['list_ai_models']
  const PREFERENCES = ['list_my_ai_preferences', 'delete_my_ai_preference']
  let list = await names()
  for (const n of [...INSTANCE_AI, ...PREFERENCES]) assert.ok(list.includes(n), `${n} offered while on`)
  // TES-627: the trace export is part of the instance "ai" settings section.
  const ai = await rpc(4, 'tools/call', { name: 'get_settings', arguments: { scope: 'instance', section: 'ai' } })
  assert.ok(!ai.json.result?.isError, ai.text)
  assert.equal(ai.json.result.structuredContent.traceExport.settings.enabled, false)
  await setModules(ALL_BUT('ai'))
  try {
    list = await names()
    for (const n of INSTANCE_AI) assert.ok(!list.includes(n), `${n} hidden while off`)
    for (const n of PREFERENCES) assert.ok(list.includes(n), `${n} stays while off`)
    const hidden = await rpc(2, 'tools/call', { name: 'list_ai_models', arguments: { provider: 'x' } })
    assert.equal(hidden.json.error?.data?.code ?? hidden.json.result?.structuredContent?.error?.code, 'unknown_tool', hidden.text)
    const own = await rpc(3, 'tools/call', { name: 'list_my_ai_preferences', arguments: {} })
    assert.ok(!own.json.error && !own.json.result?.isError, own.text)
  } finally { await setModules([...MODULES]) }
})

test('plugins that need an LLM ("llm": "required") are off wherever the AI module is off', async () => {
  const project = app.admin.project(pid)!
  assert.equal(app.plugins.isEnabled(project, 'needs-llm'), true)
  await setModules(ALL_BUT('ai'))
  assert.equal(app.plugins.isEnabled(app.admin.project(pid)!, 'needs-llm'), false)
  const st = await call('GET', `/plugins/needs-llm/${pid}/status`)
  assert.equal(st.json.error.code, 'plugin_disabled')
  const listed = (await call('GET', `/v1/projects/${pid}/plugins`)).json.plugins.find((p: any) => p.name === 'needs-llm')
  assert.equal(listed.offByModule, 'ai')
  await setModules([...MODULES])
  assert.equal(app.plugins.isEnabled(app.admin.project(pid)!, 'needs-llm'), true)
})

test('a project admin turns ai or forms off for one project; an organization can narrow them', async () => {
  const off = await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: false, forms: false } } })
  assert.equal(off.status, 200, off.text)
  const mods = (await call('GET', `/v1/projects/${pid}`)).json.modules
  assert.deepEqual(mods.find((m: any) => m.name === 'ai'), { name: 'ai', enabled: false, source: 'project' })
  assert.equal((await intake()).json.error.code, 'module_disabled')
  assert.equal((await call('GET', `/v1/projects/${pid}/ai`)).json.error.code, 'module_disabled')
  assert.equal(moduleEnabled(app, 'ai'), true, 'still on for the instance')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: true, forms: true } } })).status, 200)
  assert.equal(moduleEnabled(app, 'ai', pid), true)
  // Organization: it turns ai off for its projects.
  const org = app.identity.orgs.create({ name: 'Narrow', slug: `narrow-${Date.now()}` })
  app.identity.orgs.setProjectOrganization(pid, org.id)
  assert.deepEqual(setOrganizationModules(app, org.id, { ai: false, forms: true }), { ai: false }, 'an organization only turns things off')
  assert.deepEqual(app.identity.orgs.get(org.id)!.settings.modules, { ai: false })
  assert.deepEqual(moduleStates(app, pid).filter((m) => m.name === 'ai' || m.name === 'forms').map((m) => [m.name, m.enabled]), [['ai', false], ['forms', true]])
  assert.equal(moduleStates(app, pid).find((m) => m.name === 'ai')!.source, 'organization')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: true } } })).status, 200)
  assert.equal(moduleEnabled(app, 'ai', pid), false, 'a project cannot turn on what its organization turned off')
  assert.equal((await call('GET', `/v1/projects/${pid}/ai`)).json.error.code, 'module_disabled')
  setOrganizationModules(app, org.id, { ai: null })
  assert.equal(app.identity.orgs.get(org.id)!.settings.modules, undefined)
  assert.equal(moduleEnabled(app, 'ai', pid), true)
})

test('denials: only instance admins change the instance modules; editors cannot change a project\'s', async () => {
  const pa = await member('padmin@sec.test', 'admin')
  const ed = await member('editor@sec.test', 'editor')
  const r = await call('PATCH', '/v1/instance/modules', { cookie: pa.cookie, csrf: pa.csrf, body: { modules: { ai: false, forms: false, automations: false, firewall: false, translation: false, analytics: false, profiles: false, calendar: false } } })
  assert.equal(r.status, 403)
  assert.equal(moduleEnabled(app, 'ai'), true)
  const e = await call('PATCH', `/v1/projects/${pid}/modules`, { cookie: ed.cookie, csrf: ed.csrf, body: { modules: { forms: false } } })
  assert.equal(e.status, 403)
  assert.equal(moduleEnabled(app, 'forms', pid), true)
  const t = await token(['content:read'])
  const mcp = await call('POST', '/mcp', { token: t, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'update_settings', arguments: { enabled: [] } } } })
  assert.ok(mcp.json.error || mcp.json.result?.isError, 'a project token cannot set the instance modules')
  assert.equal(moduleEnabled(app, 'ai'), true)
})
