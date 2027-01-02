// TES-856: the agent boundaries (src/auth/agent-boundaries.ts). Every write route and every MCP tool has a tier; a
// Studio-only change is refused to every agent (OAuth connection, project, organization and instance tokens, an AI
// agent's run, call_api) with 403 studio_only and the Studio address; "no reads" areas refuse agents' reads too; an
// approval-tier call waits for a person whatever the agent policy, and runs once a person approves it. People signed
// in to the Studio keep every route. Scripted stand-in model only.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { catalogFor } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'
import { routeRule, toolHasTier, toolBoundary, routeBoundary } from '../src/auth/agent-boundaries.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { runInAiCall } from '../src/ai/runtime/scope.ts'
import { decideCall } from '../src/ai/autonomy.ts'
import { callApi, routeTable } from '../src/mcp/dispatch.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  chats: ChatRequest[] = []
  script: ((req: ChatRequest) => Step)[] = []
  async complete(_req: LlmRequest) { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(req)
    const n = this.chats.length
    const r: Step = (this.script.shift() ?? ((): Step => ({ text: 'Done.' })))(req)
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: c.args }))
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}

const h = await securityHarness({}, { rich: true })
const { app, call, pid } = h
const fake = new Fake()
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const P = `/v1/projects/${pid}`
const PW = 'owner-password-1'
const oid = app.admin.project(pid)!.organizationId as string

async function mcp(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  const text = res?.content?.[0]?.text ?? ''
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { isError: !!res?.isError, data, raw: r.json }
}
const listed = async (token: string) => ((await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
const codeOf = (d: any) => d?.error?.code ?? d?.code

// An OAuth connection over several projects acts as its person with the agent tag (the "OAuth agent principal").
const REDIRECT = 'http://127.0.0.1:43110/callback'
async function oauth(): Promise<string> {
  const clientId = (await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Boundary client', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })).json.client_id as string
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'content:read content:write content:publish admin', resource: 'http://cms.test/mcp' })
  const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  assert.equal(a.status, 302, a.text)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const ok = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { body: { currentPassword: PW, organizations: '*', permissions: ['content:write', 'content:publish', 'admin'] } })
  assert.equal(ok.status, 200, ok.text)
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  const tok = await h.http.request('http://cms.test/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId }).toString() })
  return ((await tok.json()) as { access_token: string }).access_token
}

let projectToken = '', orgToken = '', instanceToken = '', connection = ''
before(async () => {
  setInstanceModules(app, Object.fromEntries(MODULES.map((m) => [m, true])))
  projectToken = await h.token(['admin'])
  orgToken = (await call('POST', `/v1/organizations/${oid}/tokens`, { body: { currentPassword: PW, label: 'org admin', role: 'administrator' } })).json.secret
  const it = await call('POST', '/v1/instance/tokens', { body: { currentPassword: PW, label: 'ops', scope: 'ops', expiresInDays: 30 } })
  assert.equal(it.status, 201, it.text)
  instanceToken = it.json.secret
  connection = await oauth()
  assert.ok(orgToken && instanceToken && connection)
})

test('every write route and every MCP tool has a tier', () => {
  const routes = routeTable(app).filter((r) => !['GET', 'HEAD', 'OPTIONS', 'ALL'].includes(r.method))
  assert.ok(routes.length > 400, `${routes.length} write routes`)
  const missing = routes.filter((r) => !routeRule(r.method, r.path.replace(/:[a-zA-Z]+(\{[^}]*\})?/g, 'x').replace(/\*$/, 'x'))).map((r) => `${r.method} ${r.path}`)
  assert.deepEqual(missing, [], 'a new write route needs a rule in ROUTE_RULES (src/auth/agent-boundaries.ts)')
  const owner = app.admin.userByEmail('owner@sec.test')!
  const tools = catalogFor(app, app.project(pid), resolveAccess({ kind: 'user', user: owner }, pid, () => undefined)) as { name: string }[]
  assert.ok(tools.length > 250)
  assert.deepEqual(tools.filter((t) => !toolHasTier(t.name)).map((t) => t.name), [], 'a new tool goes into AGENT_TOOLS, APPROVAL_TOOLS or BY_CALL (src/auth/agent-boundaries.ts)')
  // The removed tools stay removed: their changes are made in the Studio.
  for (const gone of ['set_brand_image', 'create_token', 'update_token', 'revoke_token', 'invite_members', 'update_members', 'upsert_role', 'delete_role', 'set_user_role',
    'upsert_ai_agent', 'delete_ai_agent', 'upsert_ai_goal', 'delete_ai_goal', 'upsert_ai_instruction', 'delete_ai_instruction', 'upsert_ai_eval_case', 'delete_ai_eval_case',
    'upsert_chat_connection', 'test_chat_connection', 'upsert_notification_channel', 'delete_notification_channel', 'test_notification_channel', 'delete_dataset',
    'restore_snapshot', 'prune_revisions', 'purge_deleted_document', 'start_update', 'delete_server_backup', 'delete_other_files', 'get_firewall', 'update_firewall', 'test_firewall',
    'update_firewall_lists', 'list_traffic', 'block_client', 'unblock_client', 'list_sign_ins', 'list_user_sign_ins', 'read_user_ai_preferences']) {
    assert.ok(!tools.some((t) => t.name === gone), `${gone} is not a tool`)
  }
})

test('the table: values decide the tier of settings that mix tiers', () => {
  assert.equal(toolBoundary('update_settings', { section: 'brand', value: { name: 'X' } }).tier, 'studio')
  assert.equal(toolBoundary('update_settings', { section: 'sites', value: {} }).tier, 'agent')
  assert.equal(toolBoundary('update_settings', { section: 'email', value: { sandbox: true } }).tier, 'agent')
  assert.equal(toolBoundary('update_settings', { section: 'email', value: { provider: 'smtp' } }).tier, 'studio')
  assert.equal(toolBoundary('update_settings', { scope: 'instance', section: 'ai', value: {} }).tier, 'studio')
  assert.equal(toolBoundary('update_settings', { section: 'modules', value: { forms: true } }).tier, 'approval')
  assert.equal(toolBoundary('set_ai_agents_paused', { paused: true }).tier, 'agent')
  assert.equal(toolBoundary('set_ai_agents_paused', { paused: false }).tier, 'studio')
  assert.equal(toolBoundary('promote_dataset', {}).tier, 'approval')
  assert.equal(routeBoundary(app, 'PATCH', P, { name: 'Renamed' })?.tier, 'studio')
  assert.equal(routeBoundary(app, 'PATCH', P, { settings: { history: { keep: 10 } } })?.tier, 'agent')
  assert.equal(routeBoundary(app, 'GET', `${P}/firewall`)?.tier, 'studio', 'the firewall has no reads for agents')
  assert.equal(routeBoundary(app, 'GET', `${P}/members`), null, 'other reads stay open')
  // TES-888: less sharing and less recording are an agent's; more waits for a person.
  assert.equal(toolBoundary('update_settings', { section: 'previewLinks', value: { share: 'nobody' } }).tier, 'agent')
  assert.equal(toolBoundary('update_settings', { section: 'previewLinks', value: { share: 'editors' } }).tier, 'approval')
  assert.equal(routeBoundary(app, 'PATCH', `${P}/preview-links/settings`, { share: 'admins' })?.tier, 'approval')
  for (const scope of ['project', 'organization', 'instance']) {
    assert.equal(toolBoundary('update_settings', { scope, section: 'clientDetails', value: { forms: false, ip: 'hashed' } }).tier, 'agent', scope)
    assert.equal(toolBoundary('update_settings', { scope, section: 'clientDetails', value: { security: true } }).tier, 'approval', scope)
    assert.equal(toolBoundary('update_settings', { scope, section: 'clientDetails', value: { forms: null } }).tier, 'approval', scope)
  }
  assert.equal(routeBoundary(app, 'PATCH', '/v1/instance/client-details', { forms: true })?.tier, 'approval')
  assert.equal(routeBoundary(app, 'PATCH', `${P}/client-details`, { ip: 'none' })?.tier, 'agent')
  assert.equal(routeBoundary(app, 'PUT', '/v1/instance/site-address/serve-probe', { enabled: true })?.tier, 'approval')
})

test('Studio-only writes are refused to a project token, an organization token, an instance token and an OAuth connection', async () => {
  const t = await call('POST', `${P}/tokens`, { token: projectToken, body: { label: 'more', permissions: ['admin'] } })
  assert.equal(t.status, 403, t.text)
  assert.equal(t.json.error.code, 'studio_only')
  assert.match(t.json.error.details.url, new RegExp(`/admin/p/${pid}/production/settings/api/tokens$`))
  assert.equal(t.json.error.details.area, 'tokens')
  assert.match(t.json.error.hint, /Studio|link/)
  const brand = await call('PATCH', P, { token: projectToken, body: { name: 'Renamed by an agent' } })
  assert.equal(brand.json.error?.code, 'studio_only', brand.text)
  assert.notEqual(app.admin.project(pid)!.name, 'Renamed by an agent')
  const members = await call('POST', `/v1/organizations/${oid}/invitations`, { token: orgToken, body: { email: 'new@sec.test', role: 'member' } })
  assert.equal(members.json.error?.code, 'studio_only', members.text)
  assert.match(members.json.error.details.url, new RegExp(`/admin/organizations/${oid}/`))
  const users = await call('POST', '/v1/instance/users', { token: instanceToken, body: { email: 'x@sec.test' } })
  assert.equal(users.json.error?.code, 'studio_only', users.text)
  assert.match(users.json.error.details.url, /\/admin\/instance\/users$/)
  // An OAuth connection: the tool is not offered, update_settings refuses the brand, and call_api refuses the route.
  const names = await listed(connection)
  assert.ok(!names.includes('create_token') && !names.includes('set_brand_image'))
  assert.ok(names.includes('list_tokens'), 'reads stay')
  const s = await mcp(connection, 'update_settings', { project: pid, section: 'brand', value: { name: 'X' } })
  assert.equal(codeOf(s.data), 'studio_only', JSON.stringify(s.raw))
  const api = await mcp(connection, 'call_api', { project: pid, method: 'DELETE', path: `${P}/datasets/production`, body: { confirm: true } })
  assert.equal(codeOf(api.data), 'studio_only', JSON.stringify(api.raw))
  assert.ok(app.admin.dataset(pid, 'production'), 'the dataset is still there')
  const tokenApi = await mcp(projectToken, 'call_api', { method: 'POST', path: `${P}/tokens`, body: { label: 'via call_api', permissions: ['admin'] } })
  assert.equal(codeOf(tokenApi.data), 'studio_only', JSON.stringify(tokenApi.raw))
  // TES-951: an automation secret is a credential too; its name and hosts stay readable.
  assert.equal((await call('PUT', `${P}/automation-secrets/PERSON_KEY`, { body: { value: 'not-a-real-secret-123', hosts: ['api.example.com'] } })).status, 201)
  for (const [method, body] of [['PUT', { value: 'from-an-agent-1234' }], ['PUT', { hosts: ['evil.example'] }], ['DELETE', undefined]] as const) {
    const r = await call(method, `${P}/automation-secrets/PERSON_KEY`, { token: projectToken, body })
    assert.equal(r.json.error?.code, 'studio_only', r.text)
    assert.match(r.json.error.details.url, /\/automations\?view=secrets$/)
    assert.equal(codeOf((await mcp(connection, 'call_api', { project: pid, method, path: `${P}/automation-secrets/PERSON_KEY`, body, confirm: true })).data), 'studio_only')
  }
  const kept = await call('GET', `${P}/automation-secrets`, { token: projectToken })
  assert.deepEqual(kept.json.secrets.map((x: any) => [x.name, x.hosts]), [['PERSON_KEY', ['api.example.com']]], kept.text)
})

test('no reads: the firewall and security traffic refuse agents\' reads; people in the Studio read them', async () => {
  const fw = await call('GET', `${P}/firewall`, { token: projectToken })
  assert.equal(fw.status, 403, fw.text)
  assert.equal(fw.json.error.code, 'studio_only')
  assert.match(fw.json.error.message, /cannot read/)
  const traffic = await mcp(connection, 'call_api', { method: 'GET', path: '/v1/instance/security/traffic' })
  assert.equal(codeOf(traffic.data), 'studio_only', JSON.stringify(traffic.raw))
  assert.equal((await call('GET', `${P}/firewall`)).status, 200, 'the owner in the Studio reads the firewall')
  // The website's firewall helper keeps its token routes.
  assert.notEqual((await call('GET', `${P}/firewall/snapshot`, { token: projectToken })).json?.error?.code, 'studio_only')
})

test('approval tier: a call waits for a person even with an empty policy, over MCP and over HTTP, and runs once approved', async () => {
  // MCP: update_settings modules with a token without any agent policy.
  const before = app.admin.project(pid)!.settings?.modules
  const held = await mcp(projectToken, 'update_settings', { section: 'modules', value: { forms: false } })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.raw))
  assert.deepEqual(app.admin.project(pid)!.settings?.modules, before, 'nothing changed yet')
  const tasks = await call('GET', `${P}/tasks?kind=tool_call`)
  assert.ok((tasks.json.tasks as any[]).some((t) => t.id === `call:${held.data.approval.id}`), 'the call waits in Tasks')
  const yes = await call('POST', `${P}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
  assert.equal(yes.status, 200, yes.text)
  assert.equal((await call('GET', `${P}/modules`)).json.modules?.forms?.enabled ?? app.admin.project(pid)!.settings?.modules?.forms, false, 'the approved call ran')
  // HTTP: the same tier holds a token's call as call_api (202 with the approval).
  const viaHttp = await call('POST', `${P}/cors`, { token: projectToken, body: { origin: 'https://agent.example', allowCredentials: false } })
  assert.equal(viaHttp.status, 202, viaHttp.text)
  assert.equal(viaHttp.json.status, 'approval_required')
  assert.ok(!JSON.stringify((await call('GET', `${P}/cors`)).json).includes('agent.example'), 'not added yet')
  const ok = await call('POST', `${P}/tasks/decide`, { body: { ids: [`call:${viaHttp.json.approval.id}`], decision: 'approve' } })
  assert.equal(ok.status, 200, ok.text)
  assert.ok(JSON.stringify((await call('GET', `${P}/cors`)).json).includes('agent.example'), 'added once approved')
  // An agent never approves: the decision needs a person.
  const again = await mcp(projectToken, 'update_settings', { section: 'modules', value: { forms: true } })
  const self = await call('POST', `${P}/tasks/decide`, { token: projectToken, body: { ids: [`call:${again.data.approval.id}`], decision: 'approve' } })
  assert.equal(self.json.ok ?? 0, 0, self.text)
  assert.equal(self.json.results?.[0]?.error?.code ?? self.json.error?.code, 'human_required')
})

test('TES-1032: a new address for form submissions waits for a person, over MCP and HTTP; the rest of a form does not', async () => {
  assert.equal((await call('PATCH', `${P}/modules`, { body: { modules: { forms: true } } })).status, 200)
  assert.ok((await call('PUT', `${P}/schema/owner`, { body: { owner: 'live' } })).status < 300)
  const made = await call('POST', `${P}/forms`, { body: { title: 'Lead', typeName: 'recipientsLead', fields: [{ name: 'email', type: 'email' }], notify: ['team@acme.test', 'boss@acme.test'] } })
  assert.ok(made.status < 300, made.text)
  const emails = () => app.admin.project(pid)!.settings.forms?.recipientsLead?.notify?.emails ?? []
  const F = `${P}/forms/recipientsLead`
  // An agent: other settings, a dry run, the same addresses in another spelling and taking one away.
  for (const body of [{ retentionDays: 90 }, { notify: ['eve@evil.test'], dryRun: true }, { notify: { emails: ['Team@Acme.test ', 'boss@acme.test'] } }, { notify: ['team@acme.test'] }]) {
    const r = await call('PATCH', F, { token: projectToken, body })
    assert.equal(r.status, 200, `${JSON.stringify(body)} ${r.text}`)
  }
  assert.deepEqual(emails(), ['team@acme.test'])
  for (const notify of [['team@acme.test', 'eve@evil.test'], { emails: ['eve@evil.test'] }]) {
    const http = await call('PATCH', F, { token: projectToken, body: { notify } })
    assert.deepEqual([http.status, http.json.status], [202, 'approval_required'], http.text)
  }
  const create = await call('POST', `${P}/forms`, { token: projectToken, body: { title: 'Two', typeName: 'recipientsTwo', fields: [{ name: 'email', type: 'email' }], notify: ['eve@evil.test'] } })
  assert.deepEqual([create.status, create.json.status], [202, 'approval_required'], create.text)
  const held = await mcp(projectToken, 'update_form', { type: 'recipientsLead', notify: ['team@acme.test', 'new@acme.test'] })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.raw))
  const free = await mcp(projectToken, 'update_form', { type: 'recipientsLead', notify: ['team@acme.test'], retentionDays: 60 })
  assert.notEqual(free.data.status, 'approval_required', JSON.stringify(free.raw))
  assert.deepEqual(emails(), ['team@acme.test'], 'nothing was added yet')
  const yes = await call('POST', `${P}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
  assert.equal(yes.status, 200, yes.text)
  assert.deepEqual(emails(), ['team@acme.test', 'new@acme.test'], 'the approved call added it')
  // A person in the Studio adds one at once.
  assert.equal((await call('PATCH', F, { body: { notify: ['team@acme.test', 'person@acme.test'] } })).status, 200)
  assert.deepEqual(emails(), ['team@acme.test', 'person@acme.test'])
})

test('a person in the Studio keeps the same routes', async () => {
  const t = await call('POST', `${P}/tokens`, { body: { label: 'person', permissions: ['content:read'], currentPassword: PW } })
  assert.equal(t.status, 201, t.text)
  const m = await call('PATCH', `${P}/modules`, { body: { modules: { forms: true } } })
  assert.equal(m.status, 200, m.text)
  assert.equal((await call('PATCH', P, { body: { name: 'Security (renamed)' } })).status, 200)
  assert.equal((await call('POST', `${P}/cors`, { body: { origin: 'https://person.example', allowCredentials: false } })).status, 201)
})

test('an AI agent\'s run: a Studio-only call is refused, an approval-tier call is held for a person', async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  const made = await call('POST', `${P}/ai/agents`, { body: { enabled: true, name: 'Helper', slug: 'admin-helper', role: 'editor', autonomy: 'auto', tools: { toolsets: ['core'] }, instructions: 'Help.' } })
  assert.equal(made.status, 201, made.text)
  fake.script = [
    () => ({ calls: [{ name: 'call_api', args: { method: 'PATCH', path: P, body: { name: 'Agent brand' } } }] }),
    () => ({ calls: [{ name: 'call_api', args: { method: 'POST', path: `${P}/tokens`, body: { label: 'agent', permissions: ['admin'] } } }] }),
  ]
  const r = await call('POST', `${P}/ai/runs`, { body: { agent: 'admin-helper', task: 'Change the brand, make a token, turn forms off' } })
  assert.equal(r.status, 202, r.text)
  await agentRunner(app).runToEnd(r.json.run.id)
  const run = (await call('GET', `${P}/ai/runs/${r.json.run.id}`)).json
  const steps = JSON.stringify(run.steps)
  assert.match(steps, /studio_only/, 'the Studio-only calls were refused')
  assert.notEqual(app.admin.project(pid)!.name, 'Agent brand')
  assert.equal(app.admin.tokens?.(pid)?.some?.((t: any) => t.label === 'agent') ?? false, false)
  assert.equal((run.steps as any[]).filter((s) => s.kind === 'tool' && /studio_only/.test(s.error ?? '')).length, 2, steps)
  // An approval-tier call is on the fixed floor at every autonomy level, and an in-process dispatch of one inside a run
  // goes through only when a person approved that call.
  const d = decideCall('auto', { name: 'call_api', group: 'settings', approval: toolBoundary('call_api', { method: 'PATCH', path: `${P}/modules`, body: {} }, app).tier === 'approval' }, { tainted: false })
  assert.deepEqual(d, { kind: 'approval', floor: 'boundary' })
  const principal = { kind: 'token' as const, token: app.admin.tokenBySecret(projectToken)! }
  const scope = (floorApproved: boolean) => ({ runId: 'run_x', projectId: pid, agentId: 'agt_x', floorApproved, writes: 0 })
  await assert.rejects(runInAiCall(scope(false), () => callApi(app, principal, { method: 'PATCH', path: `${P}/modules`, body: { modules: { forms: false } } })), (e: any) => e.code === 'approval_required')
  await runInAiCall(scope(true), () => callApi(app, principal, { method: 'PATCH', path: `${P}/modules`, body: { modules: { forms: true } } }))
})
