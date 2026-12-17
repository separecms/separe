// 0.37 (TES-372): AI governance per project (internal/PLAN-0.37.md decisions 1–5, 4b, 7): settings and who may change
// which field, the ai:use permission matrix, the project's model chain, budgets, the AI log (every consumer, refused
// calls, bodies for admins only, retention), the HTTP routes and MCP tools. Fake providers only: no network.
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { ChainProvider, type LlmProvider, type LlmRequest } from '../src/ai/provider.ts'
import { aiProvider, aiStatus, GovernedProvider, projectAiSettings, recordAiUsage } from '../src/ai/access.ts'
import { getAiCall, getAiCallBody, listAiCalls, pruneAiLog, MAX_BODY_BYTES } from '../src/ai/log.ts'
import { normalizeAiSettings, defaultAiSettings } from '../src/ai/settings.ts'
import { resolveAccess, ROLE_PERMISSIONS } from '../src/auth/permissions.ts'
import { translation } from '../src/i18n/translation/index.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness()
const { app, call, pid, member, token } = h
after(() => { agents(app).resetProvider(); h.cleanup() })
const AI = `/v1/projects/${pid}/ai`
const P = `/p/${pid}/v1`

/** A fake model: fills every requested property; `translations` mirror their input; reports a cost when asked. */
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  calls: LlmRequest[] = []
  cost: number | undefined
  async complete(req: LlmRequest) {
    this.calls.push(req)
    const props = (req.jsonSchema as any).properties ?? {}
    let output: Record<string, unknown>
    if (props.translations) output = { translations: (JSON.parse(req.input).strings as string[]).map((s) => `[ai] ${s}`) }
    else output = Object.fromEntries(Object.keys(props).map((k) => [k, k === 'text' ? 'Hi' : `Generated ${k}`.slice(0, 40)]))
    return { output, usage: { inputTokens: 100, outputTokens: 20, ...(this.cost !== undefined ? { costUsd: this.cost } : {}) }, model: 'fake-1' }
  }
}
const fake = new Fake()

await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })
const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'excerpt', type: 'text', localized: true }] },
  { name: 'note', type: 'document', fields: [{ name: 'body', type: 'text' }] },
] } } })
assert.equal(deployed.status, 200, deployed.text)
await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: { en: 'Hello' }, excerpt: { en: 'An excerpt' } } }] } })

const editor = await member('editor@ai.test', 'editor')
const admin = await member('admin@ai.test', 'admin')
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const action = (who?: { cookie: string; csrf: string }, tok?: string) => call('POST', `${P}/agent/action/production`, { ...(who ? as(who) : {}), ...(tok ? { token: tok } : {}), body: { action: 'transform', documentId: 'p1', paths: ['excerpt'], instruction: 'Shorter', dryRun: true } })

test('settings: defaults, normalization, PATCH /v1/projects refuses settings.ai', async () => {
  assert.deepEqual(projectAiSettings(app, pid), defaultAiSettings())
  assert.deepEqual(defaultAiSettings().roles, ['owner', 'admin'])
  assert.equal('assistant' in defaultAiSettings(), false, 'TES-551: the assistant is an agent (src/ai/agents.ts)')
  assert.equal(defaultAiSettings().logRetentionDays, 90)
  const n = normalizeAiSettings({ enabled: 'yes', models: [], monthlyBudgetUsd: -1, roles: 'x', assistant: { name: '  ', persona: 3 }, logRetentionDays: 2 })
  assert.deepEqual(n, defaultAiSettings())
  // The shapes of 0.37 (model keys, monthlyBudgetUsd) are not read any more.
  const old = normalizeAiSettings({ enabled: true, models: ['openrouter/anthropic/claude-sonnet-5-5'], monthlyBudgetUsd: 25 })
  assert.deepEqual([old.models, old.budget], [null, null])
  const p = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { ai: { enabled: true } } } })
  assert.equal(p.status, 400)
  assert.match(p.json.error.hint, /PATCH \/v1\/projects\/<project>\/ai/)
  // ai:use is never part of a role list (it is granted per project).
  for (const perms of Object.values(ROLE_PERMISSIONS)) assert.ok(!perms.includes('ai:use'))
})

test('no LLM: 409 llm_not_configured for everyone, status says why; nothing logged', async () => {
  agents(app).setProvider(null)
  const r = await action()
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'llm_not_configured')
  assert.ok(r.json.error.hint)
  const st = await call('GET', `${P}/agent/status`)
  assert.deepEqual([st.json.enabled, st.json.available, st.json.reason], [false, false, 'llm_not_configured'])
  assert.equal(listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 10 }).total, 0)
  agents(app).setProvider(fake)
})

test('permission matrix: instance admin on an AI-off project, members by role, custom role ids, tokens with ai:use', async () => {
  // AI off: the instance admin may (superadmin everywhere), a project admin and an editor may not.
  assert.equal((await action()).status, 200)
  const offAdmin = await action(admin)
  assert.deepEqual([offAdmin.status, offAdmin.json.error.code], [403, 'ai_disabled'])
  assert.ok(offAdmin.json.error.hint.includes('enabled'))
  assert.equal((await call('GET', `${P}/agent/status`, as(editor))).json.reason, 'ai_disabled')

  assert.equal((await call('PATCH', AI, { body: { enabled: true } })).status, 200)
  // On, default roles owner + admin: the admin may, the editor is forbidden.
  assert.equal((await action(admin)).status, 200)
  const ed = await action(editor)
  assert.deepEqual([ed.status, ed.json.error.code, ed.json.error.details.required], [403, 'ai_forbidden', 'ai:use'])
  assert.match(ed.json.error.hint, /roles/)
  const st = (await call('GET', `${P}/agent/status`, as(editor))).json
  assert.deepEqual([st.enabled, st.available, st.canUse, st.reason], [false, true, false, 'ai_forbidden'])

  // A custom role, allowed by its id.
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Writer', permissions: ['content:read', 'content:write'] } })
  assert.equal(role.status, 201, role.text)
  const writer = await member('writer@ai.test', role.json.role.id)
  assert.equal((await action(writer)).json.error.code, 'ai_forbidden')
  assert.equal((await call('PATCH', AI, { body: { roles: ['owner', 'admin', 'Writer'] } })).json.settings.roles.at(-1), role.json.role.id, 'a custom role name is stored as its id')
  assert.equal((await action(writer)).status, 200)
  assert.equal((await action(editor)).json.error.code, 'ai_forbidden', 'the editor is still not listed')
  // A custom role that grants ai:use itself.
  const role2 = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'AI writer', permissions: ['content:read', 'content:write', 'ai:use'] } })
  assert.equal(role2.status, 201, role2.text)
  assert.equal((await action(await member('aiwriter@ai.test', role2.json.role.id))).status, 200)

  // Tokens: only with ai:use (or a role listed in roles).
  const plain = await token(['content:read', 'content:write'])
  const withAi = await token(['content:read', 'content:write', 'ai:use'])
  assert.equal((await action(undefined, plain)).json.error.code, 'ai_forbidden')
  assert.match((await action(undefined, plain)).json.error.hint, /ai:use/)
  assert.equal((await action(undefined, withAi)).status, 200)
  const adminTok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'admin role', role: 'admin' } })
  assert.equal((await action(undefined, adminTok.json.secret)).status, 200, 'role admin is in roles')
  // Turned off again: tokens with ai:use stop too.
  assert.equal((await call('PATCH', AI, { body: { enabled: false } })).status, 200)
  assert.equal((await action(undefined, withAi)).json.error.code, 'ai_disabled')
  assert.equal((await call('PATCH', AI, { body: { enabled: true, roles: ['owner', 'admin', 'editor'] } })).status, 200)
  assert.equal((await action(editor)).status, 200, 'editor listed')
  // resolveAccess without a context never grants ai:use (callers that never use AI).
  assert.ok(!resolveAccess({ kind: 'user', user: editor.user }, pid, () => 'owner').perms.has('ai:use'))
})

test('field authority: project admins change roles, knowledge and the assistant agent; instance fields need an instance admin', async () => {
  for (const [field, value] of [['enabled', false], ['models', null], ['budget', { limitUsd: 5, period: 'week' }], ['logRetentionDays', 30]] as const) {
    const current = projectAiSettings(app, pid) as unknown as Record<string, unknown>
    if (JSON.stringify(current[field]) === JSON.stringify(value)) continue
    const r = await call('PATCH', AI, { ...as(admin), body: { [field]: value } })
    assert.equal(r.status, 403, `${field}: ${r.text}`)
    assert.equal(r.json.error.code, 'forbidden')
    assert.ok(r.json.error.hint.includes(field) && r.json.error.details.fields.includes(field))
  }
  // The whole object back unchanged is fine; roles and knowledge are the project admin's.
  const whole = projectAiSettings(app, pid)
  const ok = await call('PATCH', AI, { ...as(admin), body: { ...whole, roles: ['owner', 'admin', 'editor'], knowledge: { sources: [{ dataset: 'production', types: ['note'] }] } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.changed.sort(), ['knowledge'])
  const ev = activityEvents(app, { projectId: pid, action: 'ai.settings_updated' })[0]
  assert.deepEqual(ev.details?.fields, ['knowledge'])
  // TES-551: the assistant's name and switch are its agent; a project admin changes them, an editor cannot.
  const agent = await call('PUT', `${AI}/agents/assistant`, { ...as(admin), body: { enabled: true, name: 'Helper' } })
  assert.equal(agent.status, 200, agent.text)
  assert.deepEqual(agent.json.changed.sort(), ['enabled', 'name'])
  assert.equal((await call('PUT', `${AI}/agents/assistant`, { ...as(editor), body: { name: 'Mine' } })).status, 403)
  // Editors cannot change anything.
  assert.equal((await call('PATCH', AI, { ...as(editor), body: { roles: ['owner'] } })).status, 403)
  const seen = await call('GET', AI, as(editor))
  assert.equal(seen.status, 200)
  assert.equal(seen.json.effective.canUse, true)
  assert.equal(seen.json.effective.canConfigure, false)
  // Dry run: validated, nothing stored.
  const dry = await call('PATCH', AI, { body: { budget: { limitUsd: 12.345, period: 'day' }, dryRun: true } })
  assert.deepEqual([dry.json.dryRun, dry.json.preview.budget, projectAiSettings(app, pid).budget], [true, { limitUsd: 12.35, period: 'day' }, null])
})

test('validation: 400 invalid_ai_settings with the field and a hint', async () => {
  const bad = async (body: Record<string, unknown>, field: string) => {
    const r = await call('PATCH', AI, { body })
    assert.equal(r.status, 400, `${field}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_ai_settings')
    assert.equal(r.json.error.details.field, field)
    assert.ok(r.json.error.hint)
  }
  await bad({ roles: ['owner', 'nobody'] }, 'roles[1]')
  await bad({ assistant: { name: 'x' } }, 'assistant') // TES-551: the assistant is an agent now (the hint says where)
  await bad({ contexts: [] }, 'contexts') // and AI context entries are instructions
  await bad({ knowledge: { sources: [{ dataset: 'nope' }] } }, 'knowledge.sources[0].dataset')
  await bad({ knowledge: { sources: [{ dataset: 'production', types: ['ghost'] }] } }, 'knowledge.sources[0].types')
  await bad({ logRetentionDays: 3 }, 'logRetentionDays')
  await bad({ budget: { limitUsd: -1, period: 'month' } }, 'budget.limitUsd')
  await bad({ budget: { limitUsd: 5, period: 'year' } }, 'budget.period')
  await bad({ monthlyBudgetUsd: 5 }, 'monthlyBudgetUsd')
  await bad({ models: ['nope/x'] }, 'models[0]')
  await bad({ models: [{ provider: 'nope', model: 'x' }] }, 'models[0].provider')
  await bad({ colour: 'red' }, 'colour')
})

test('the AI log: every call with principal, feature, model, tokens, latency and bodies (admins only)', async () => {
  const before = listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 500 }).total
  const r = await action(editor)
  assert.equal(r.status, 200, r.text)
  const list = await call('GET', `${AI}/calls?feature=action&pageSize=5`)
  assert.equal(list.status, 200)
  assert.ok(list.json.total > before)
  const c = list.json.calls[0]
  assert.deepEqual([c.status, c.feature, c.principal.kind, c.principal.label, c.provider, c.modelAnswered, c.tokens.input, c.tokens.output, c.hasBody, c.dataset],
    ['ok', 'action', 'user', 'editor@ai.test', 'fake', 'fake-1', 100, 20, true, 'production'])
  assert.equal(c.details.action, 'transform')
  assert.equal(typeof c.latencyMs, 'number')
  assert.ok(c.requestId)
  assert.ok(!('body' in c), 'lists stay light')
  // Bodies: the request (system, messages, schema) and the response (output, stop reason, usage); admins only.
  const denied = await call('GET', `${AI}/calls/${c.id}`, as(editor))
  assert.equal(denied.status, 403)
  assert.ok(denied.json.error.hint)
  assert.equal((await call('GET', `${AI}/calls`, as(editor))).status, 403, 'the list needs admin or activity:read')
  const detail = await call('GET', `${AI}/calls/${c.id}`, as(admin))
  assert.equal(detail.status, 200, detail.text)
  const body = detail.json.body.body
  assert.match(body.request.system, /./)
  assert.equal(body.request.messages[0].role, 'user')
  assert.ok(body.request.responseFormat.schema)
  assert.ok(body.response.output && body.response.stopReason && body.response.usage)
  assert.equal(activityEvents(app, { projectId: pid, action: 'ai.log_viewed' })[0].details?.callId, c.id)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/calls/aic_nope`, as(admin))).status, 404)
  // Refused calls are logged too.
  const tok = await token(['content:read', 'content:write'])
  await action(undefined, tok)
  const refused = (await call('GET', `${AI}/calls?status=refused`)).json.calls[0]
  assert.deepEqual([refused.errorCode, refused.principal.kind, refused.hasBody], ['ai_forbidden', 'token', false])
  // Instance views.
  assert.equal((await call('GET', '/v1/instance/ai/calls?pageSize=1')).json.calls.length, 1)
  assert.equal((await call('GET', '/v1/instance/ai/calls', as(admin))).status, 403)
  assert.equal((await call('GET', `/v1/instance/ai/calls/${c.id}`)).json.call.id, c.id)
})

test('bodies: secrets and images are scrubbed, large bodies are capped with a marker', () => {
  const id = recordAiUsage(app, { projectId: pid, feature: 'plugin', plugin: 'probe', status: 'ok', bodies: {
    request: { system: 'key sk-ant-abcdefghijklmnop0123 here', headers: { authorization: 'Bearer abcdefghijklmnopqrstu' }, images: [{ mediaType: 'image/png', data: 'A'.repeat(4000) }], big: 'x'.repeat(MAX_BODY_BYTES * 2) },
  } })
  const b = getAiCallBody(app, id)!
  const text = JSON.stringify(b.body)
  assert.ok(!text.includes('sk-ant-abcdefghijklmnop0123') && !text.includes('abcdefghijklmnopqrstu') && !text.includes('AAAAAAAA'))
  assert.equal(b.truncated, true)
  assert.ok(b.bytes <= MAX_BODY_BYTES)
  assert.match(text, /truncated/)
  assert.equal(listAiCalls(app, { projectId: pid, feature: 'plugin:probe' }, { page: 1, pageSize: 5 }).calls[0].feature, 'plugin:probe')
})

test('TES-680: a call of a personal agent credential records its person; a project token records nobody', async () => {
  const user = app.admin.userByEmail('owner@sec.test')!
  const personal = recordAiUsage(app, { projectId: pid, feature: 'action', status: 'ok', principal: { kind: 'personal', user, credential: { id: 'pat_680', label: 'Laptop' } as never } })
  assert.deepEqual(getAiCall(app, personal)!.principal, { kind: 'agent', id: 'pat_680', label: 'Laptop', userId: user.id })
  const tok = app.admin.tokenBySecret(await token(['content:read']))!
  const plain = recordAiUsage(app, { projectId: pid, feature: 'action', status: 'ok', access: resolveAccess({ kind: 'token', token: tok }, pid, () => undefined) })
  assert.equal(getAiCall(app, plain)!.principal.userId, null)
})

test('budget: a call after the period\'s spend reached the limit fails with 402 ai_budget_exceeded (logged as budget); 0 is unlimited', async () => {
  fake.cost = 0.02
  try {
    assert.equal((await call('PATCH', AI, { body: { budget: { limitUsd: 1000, period: 'month' } } })).status, 200)
    assert.equal((await action()).status, 200)
    const usage = (await call('GET', AI)).json.usage
    assert.ok(usage.spentUsd >= 0.02)
    assert.deepEqual([usage.period, usage.limitUsd, usage.over], ['month', 1000, false])
    assert.ok(usage.resetsAt > new Date().toISOString() && usage.start <= new Date().toISOString())
    assert.equal((await call('PATCH', AI, { body: { budget: { limitUsd: 0.01, period: 'day' } } })).status, 200)
    const r = await action(editor)
    assert.deepEqual([r.status, r.json.error.code], [402, 'ai_budget_exceeded'])
    const d = r.json.error.details
    assert.deepEqual([d.period, d.limitUsd], ['day', 0.01])
    assert.ok(d.spentUsd >= 0.02)
    assert.match(d.resetsAt, /T00:00:00\.000Z$/)
    assert.equal(Date.parse(d.resetsAt) - Date.parse(d.periodStart), 86_400_000)
    assert.match(r.json.error.message, /today/)
    assert.match(r.json.error.hint, /"budget"/)
    assert.ok(r.json.error.hint.includes(d.resetsAt.slice(0, 10)), 'the hint says when it resets')
    assert.equal((await call('GET', `${P}/agent/status`, as(editor))).json.reason, 'ai_budget_exceeded')
    assert.equal((await call('GET', `${AI}/calls?status=budget`)).json.calls[0].errorCode, 'ai_budget_exceeded')
    // Instance admins are within the budget too; the instance overview shows the project over budget.
    assert.equal((await action()).json.error.code, 'ai_budget_exceeded')
    const all = (await call('GET', '/v1/instance/ai/projects')).json.projects.find((p: any) => p.id === pid)
    assert.deepEqual([all.enabled, all.budget, all.spend.period, all.spend.over], [true, { limitUsd: 0.01, period: 'day' }, 'day', true])
    assert.equal((await call('GET', '/v1/instance/ai/projects', as(admin))).status, 403)
    // Usage totals.
    const u = await call('GET', `${AI}/usage?days=7`, as(admin))
    assert.equal(u.status, 200, u.text)
    assert.ok(u.json.total.calls > 0 && u.json.total.costUsd >= 0.02)
    assert.ok(u.json.byFeature.some((f: any) => f.feature === 'action') && u.json.byDay.length >= 1 && u.json.byUser.length >= 1 && u.json.byModel.length >= 1)
    assert.deepEqual([u.json.budget.limitUsd, u.json.budget.period, u.json.budget.over], [0.01, 'day', true])
    assert.equal((await call('GET', `${AI}/usage`, as(editor))).status, 403)
    assert.ok((await call('GET', '/v1/instance/ai/usage')).json.byProject.some((p: any) => p.projectId === pid))
    // A limit of 0 is unlimited: calls go through, the view says so.
    const zero = await call('PATCH', AI, { body: { budget: { limitUsd: 0, period: 'week' } } })
    assert.equal(zero.status, 200, zero.text)
    assert.deepEqual([zero.json.settings.budget, zero.json.usage.limitUsd, zero.json.usage.remainingUsd, zero.json.usage.over, zero.json.usage.period], [{ limitUsd: 0, period: 'week' }, null, null, false, 'week'])
    assert.equal((await action(editor)).status, 200)
  } finally {
    fake.cost = undefined
    await call('PATCH', AI, { body: { budget: null } })
  }
})

test('every consumer goes through the governance: MCP run_agent_action, AI translation, plugins (see plugin-api-v2), automations (see automations-engine)', async () => {
  const mcp = async (tok: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const withAi = await token(['content:read', 'content:write', 'ai:use'])
  const without = await token(['content:read', 'content:write'])
  const names = async (tok: string) => (await mcp(tok, 'tools/list')).result.tools.map((t: any) => t.name)
  assert.ok((await names(withAi)).includes('run_agent_action'))
  assert.ok(!(await names(without)).includes('run_agent_action'), 'hidden from callers without ai:use')
  const r = await mcp(withAi, 'tools/call', { name: 'run_agent_action', arguments: { action: 'summarize', documentId: 'p1', paths: ['excerpt'], dryRun: true } })
  assert.equal(r.result.isError, false, JSON.stringify(r))
  const mcpCall = listAiCalls(app, { projectId: pid, feature: 'action' }, { page: 1, pageSize: 1 }).calls[0]
  assert.equal(mcpCall.principal.kind, 'agent')

  // AI translation (the llm provider): logged as translate; refused while AI is off.
  const T = `/v1/projects/${pid}/translation`
  assert.equal((await call('PATCH', AI, { body: { enabled: false } })).status, 200)
  const off = await call('POST', `${T}/jobs`, { ...as(admin), body: { ids: ['p1'], targetLocales: ['sk'], provider: 'llm' } })
  assert.equal(off.status, 400)
  assert.match(off.json.error.message, /not allowed to use the server's models/)
  assert.equal((await call('PATCH', AI, { body: { enabled: true } })).status, 200)
  const job = await call('POST', `${T}/jobs`, { ...as(admin), body: { ids: ['p1'], targetLocales: ['sk'], provider: 'llm' } })
  assert.equal(job.status, 201, job.text)
  await translation(app).idle()
  const tr = listAiCalls(app, { projectId: pid, feature: 'translate' }, { page: 1, pageSize: 5 }).calls
  assert.ok(tr.length >= 1 && tr[0].status === 'ok' && tr[0].principal.label === 'admin@ai.test', JSON.stringify(tr[0]))
  assert.equal((await call('GET', `${T}/jobs/${job.json.id}`, as(admin))).json.counts.translated, 1)
})

test('project models: the project\'s own set (any model of a connection) is its chain; connections must exist', async () => {
  agents(app).resetProvider()
  try {
    const saved = await call('PATCH', '/v1/instance/ai', { body: {
      providers: [{ id: 'claude', kind: 'anthropic' }, { id: 'oai', kind: 'openai' }],
      models: [{ provider: 'claude', model: 'claude-sonnet-5-5' }, { provider: 'oai', model: 'gpt-5.5' }],
      secrets: { claude: { apiKey: 'sk-ant-test-0123456789abcdef' }, oai: { apiKey: 'sk-test-0123456789abcdef' } },
    } })
    assert.equal(saved.status, 200, saved.text)
    const view = (await call('GET', AI)).json
    assert.deepEqual(view.effective.instanceModels.map((m: any) => m.key), ['claude/claude-sonnet-5-5', 'oai/gpt-5.5'])
    assert.deepEqual(view.effective.connections.map((c: any) => [c.id, c.kind]), [['claude', 'anthropic'], ['oai', 'openai']])
    assert.equal(view.effective.source, 'instance')
    // gpt-5.5-mini is not one of the instance's models: a project may still use it through the oai connection.
    const put = await call('PATCH', AI, { body: { models: [{ provider: 'oai', model: 'gpt-5.5-mini', priceInput: 0.25, priceOutput: 2 }, { provider: 'claude', model: 'claude-haiku-5-5' }] } })
    assert.equal(put.status, 200, put.text)
    assert.deepEqual(put.json.settings.models, [
      { provider: 'oai', model: 'gpt-5.5-mini', vision: null, visionDetected: null, priceInput: 0.25, priceOutput: 2 },
      { provider: 'claude', model: 'claude-haiku-5-5', vision: null, visionDetected: null, priceInput: null, priceOutput: null },
    ])
    assert.deepEqual(put.json.effective.models.map((m: any) => [m.key, m.provider, m.vision, m.role]), [['oai/gpt-5.5-mini', 'openai', null, 'main'], ['claude/claude-haiku-5-5', 'anthropic', true, 'fallback']])
    assert.equal((await call('PATCH', AI, { ...as(admin), body: { models: [{ provider: 'oai', model: 'gpt-5.5' }] } })).status, 403)
    const unknown = await call('PATCH', AI, { body: { models: [{ provider: 'mistral', model: 'large' }] } })
    assert.deepEqual([unknown.status, unknown.json.error.code, unknown.json.error.details.field], [400, 'invalid_ai_settings', 'models[0].provider'])
    assert.match(unknown.json.error.hint, /claude \(Anthropic/)
    assert.match(unknown.json.error.hint, /oai \(OpenAI\)/)
    const owner = app.identity.access({ kind: 'user', user: app.admin.listUsers().find((u) => u.isInstanceAdmin)! }, pid)
    const p = aiProvider(app, owner, 'action')
    assert.ok(p instanceof GovernedProvider)
    const chain = (p as GovernedProvider).inner as ChainProvider
    assert.ok(chain instanceof ChainProvider)
    assert.deepEqual(chain.entries.map((e) => [e.provider.model, e.vision, e.price]), [['gpt-5.5-mini', null, { input: 0.25, output: 2 }], ['claude-haiku-5-5', true, null]])
    assert.equal((aiProvider(app, owner, 'action') as GovernedProvider).inner, chain, 'cached per model set')
    assert.equal(aiStatus(app, owner).model, 'gpt-5.5-mini')
    assert.equal(aiStatus(app, owner).canSeeImages, true, 'the Claude fallback sees images')
    assert.equal((await call('GET', AI)).json.effective.source, 'project')
    // A connection removed from Server admin › AI: the remaining entries are used; none left = llm_not_configured with a hint.
    await call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'claude', kind: 'anthropic' }], models: [{ provider: 'claude', model: 'claude-opus-5-5' }] } })
    assert.equal(aiStatus(app, owner).model, 'claude-haiku-5-5')
    assert.equal((await call('GET', AI)).json.effective.models[0].missing, true)
    await call('PATCH', AI, { body: { models: [{ provider: 'claude', model: 'claude-haiku-5-5' }] } })
    await call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'oai', kind: 'openai' }], models: [{ provider: 'oai', model: 'gpt-5.5' }], secrets: { oai: { apiKey: 'sk-test-0123456789abcdef' } } } })
    const gone = aiStatus(app, owner)
    assert.deepEqual([gone.available, gone.reason], [false, 'llm_not_configured'])
    assert.match(gone.hint!, /models/)
    assert.equal((await call('PATCH', AI, { body: { models: null } })).status, 200)
    assert.equal(aiStatus(app, owner).model, 'gpt-5.5')
  } finally {
    await call('DELETE', '/v1/instance/ai')
    agents(app).setProvider(fake)
  }
})

test('MCP tools: settings (governance is Studio only), usage, calls and a call body; annotated; denied without the permission', async () => {
  const mcp = async (tok: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { error: !!r.json.result?.isError, json }
  }
  const adminTok = await token(['admin'])
  const reader = await token(['content:read'])
  const list = (await call('POST', '/mcp?toolsets=all', { token: adminTok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  const byName = Object.fromEntries(list.map((t: any) => [t.name, t]))
  for (const n of ['get_settings', 'update_settings', 'test_ai', 'get_ai_usage', 'list_ai_calls']) {
    assert.ok(byName[n], n)
    assert.ok(byName[n].title && byName[n].annotations, n)
  }
  assert.equal(byName.list_ai_calls.annotations.readOnlyHint, true)
  assert.ok(!byName.get_ai_call, 'one call is list_ai_calls { id } (0.121)')
  assert.equal(byName.update_settings.annotations.idempotentHint, true)
  const s = await mcp(adminTok, 'get_settings', { section: 'ai' })
  assert.equal(s.json.settings.enabled, true)
  // TES-856: who may use AI, the models and the budget are Studio only, a dry run too; the refusal names the screen.
  for (const [value, dryRun] of [[{ roles: ['owner', 'admin'] }, true], [{ enabled: false }, false]] as const) {
    const refused = await mcp(adminTok, 'update_settings', { section: 'ai', value, dryRun })
    assert.equal(refused.error, true, JSON.stringify(refused.json))
    assert.equal(refused.json.error.code, 'studio_only')
    assert.match(refused.json.error.details.url, /\/settings\/ai\/settings$/)
  }
  assert.deepEqual(projectAiSettings(app, pid).roles, ['owner', 'admin', 'editor'], 'nothing saved')
  assert.equal(projectAiSettings(app, pid).enabled, true, 'nothing saved')
  // A person in the Studio previews the same change.
  const dry = await call('PATCH', `/v1/projects/${pid}/ai`, { body: { roles: ['owner', 'admin'], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.changed, ['roles'])
  const calls = await mcp(adminTok, 'list_ai_calls', { status: 'ok', pageSize: 2 })
  assert.ok(calls.json.calls.length >= 1)
  const one = await mcp(adminTok, 'list_ai_calls', { id: calls.json.calls[0].id })
  const missing = await mcp(adminTok, 'list_ai_calls', { id: 'aic_nope' })
  assert.equal(missing.error, true)
  assert.match(JSON.stringify(missing.json), /not_found.*hint|hint.*not_found/)
  assert.ok(one.json.body.body.response)
  assert.ok((await mcp(adminTok, 'get_ai_usage', { days: 30 })).json.total.calls > 0)
  // A reader: may read the settings, but not the log, its bodies or the usage.
  assert.equal((await mcp(reader, 'get_settings', { section: 'ai' })).error, false)
  for (const [n, args] of [['list_ai_calls', { id: calls.json.calls[0].id }], ['list_ai_calls', {}], ['get_ai_usage', {}], ['update_settings', {}], ['test_ai', {}]] as const) {
    const r = await mcp(reader, n, args)
    assert.equal(r.error, true, `${n} ${JSON.stringify(args)}`)
  }
  // A member with activity:read lists the log but never reads a call's body (admins only).
  const auditor = await token(['content:read', 'activity:read'])
  assert.equal((await mcp(auditor, 'list_ai_calls', {})).error, false)
  const body = await mcp(auditor, 'list_ai_calls', { id: calls.json.calls[0].id })
  assert.equal(body.error, true)
  assert.match(JSON.stringify(body.json), /forbidden/)
})

test('retention: calls and bodies older than logRetentionDays are deleted', async () => {
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString()
  const id = recordAiUsage(app, { projectId: pid, feature: 'action', status: 'ok', ts: old, bodies: { request: { system: 'old' } } })
  const recent = recordAiUsage(app, { projectId: pid, feature: 'action', status: 'ok', ts: new Date(Date.now() - 10 * 86_400_000).toISOString() })
  assert.ok(getAiCallBody(app, id))
  pruneAiLog(app) // 90 days: both stay
  assert.ok(getAiCallBody(app, id))
  app.admin.updateProject(pid, { settings: { ai: { ...projectAiSettings(app, pid), logRetentionDays: 30 } } })
  assert.ok(pruneAiLog(app) >= 1)
  assert.equal(getAiCallBody(app, id), null)
  const left = listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 500 }).calls.map((c) => c.id)
  assert.ok(!left.includes(id) && left.includes(recent))
})
