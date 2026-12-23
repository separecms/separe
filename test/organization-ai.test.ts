// TES-864: AI connections per organization, against one local mock HTTP server (no network, no real model). Whose
// connection a project uses (its own models, the organization's, the server's) and the project's choice; nothing changes
// without one; who pays and the budget; removal, a moved project, a suspended organization and a key that cannot be read;
// who may read and change it; private addresses; and that a key never leaves the server.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-organization-ai-012345'
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the mock provider listens on loopback; one test turns it off
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { aiProvider, aiStatus, projectAiSettings, recordAiUsage, serverAiProvider } from '../src/ai/access.ts'
import { agentsStopped } from '../src/ai/kill.ts'
import { budgetClock, budgetState, overBudget, tightestBudget } from '../src/ai/budget.ts'
import { projectConnection } from '../src/ai/connection.ts'
import { organizationLlmKey } from '../src/ai/instance.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { replayModels } from '../src/ai/runtime/replay.ts'
import { exportSettingsFile } from '../src/setup/settings-file.ts'
import type { LlmRequest } from '../src/ai/provider.ts'

const KEYS = { server: 'sk-server-0123456789abcdef', alpha: 'sk-alpha-0123456789abcdef', bravo: 'sk-bravo-0123456789abcdef' }
/** Every call the mock answered: "<key's owner> <model>". */
const hits: string[] = []
let failing = false
const llm = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    const send = (status: number, v: unknown) => { res.statusCode = status; res.end(JSON.stringify(v)) }
    if (req.method === 'GET') return send(200, { data: [{ id: 'mock-1' }] })
    const who = Object.entries(KEYS).find(([, k]) => req.headers.authorization === `Bearer ${k}`)?.[0]
    if (!who || failing) return send(401, { error: { message: 'Incorrect API key' } })
    const body = JSON.parse(raw)
    hits.push(`${who} ${body.model}`)
    send(200, { model: body.model, choices: [{ message: { content: JSON.stringify({ text: 'ok', answer: 'ok' }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } })
  })
})
await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()))
const BASE = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`

const h = await securityHarness()
const { app, call, pid } = h
agents(app).resetProvider()
after(() => { agents(app).resetProvider(); h.cleanup(); llm.close() })

const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const ok = async (p: Promise<Res>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = async (p: Promise<Res>, status: number, code: string) => { const r = await p; assert.deepEqual([r.status, r.json.error?.code], [status, code], r.text); return r.json.error }
const ORG = app.admin.project(pid)!.organizationId!
const orgMember = async (email: string, role: string, oid = ORG): Promise<CallOpts> => {
  app.admin.createUser({ email, name: email, passwordHash: (await import('./password-helpers.ts')).quickPasswordHash(PW), status: 'active' })
  await ok(call('POST', `/v1/organizations/${oid}/members`, { body: { email, role, currentPassword: OWNER_PW } }))
  const s = await h.login(email, PW)
  return { cookie: s.cookie, csrf: s.csrf }
}
const other = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const boss = await orgMember('boss@alpha.test', 'administrator')
const developer = await orgMember('dev@alpha.test', 'developer')
const plain = await orgMember('member@alpha.test', 'member')
const stranger = await orgMember('admin@bravo.test', 'administrator', other)
const pa = await h.member('padmin@alpha.test', 'admin')
const projectAdmin: CallOpts = { cookie: pa.cookie, csrf: pa.csrf }

const O = `/v1/organizations/${ORG}/ai`, P = `/v1/projects/${pid}/ai`
const setting = (model: string, key?: string) => ({ providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: BASE }], models: [{ provider: 'main', model, priceInput: 1, priceOutput: 1 }], ...(key ? { secrets: { main: { apiKey: key } } } : {}) })
const access = () => app.identity.access({ kind: 'user', user: pa.user }, pid)
const ASK: LlmRequest = { system: 's', input: 'i', jsonSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
/** One call of the project; which key and model answered. */
const ask = async () => { hits.length = 0; await aiProvider(app, access(), 'action').complete(ASK); return hits.join(', ') }
const why = () => { try { aiProvider(app, access(), 'action'); return null } catch (e) { return (e as { code: string }).code } }
const source = () => projectConnection(app, pid).source

await ok(call('PATCH', '/v1/instance/ai', { body: setting('server-model', KEYS.server) }))

test('without a connection of the organization everything is as the server decides', async () => {
  assert.equal(projectAiSettings(app, pid).connection, 'auto')
  assert.equal(why(), 'ai_disabled')
  await ok(call('PATCH', P, { body: { enabled: true } }))
  assert.equal(await ask(), 'server server-model')
  const v = await ok(call('GET', P, projectAdmin))
  assert.deepEqual([v.effective.source, v.effective.organization.available, v.usage.paidBy], ['instance', false, 'instance'])
  assert.equal(listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 1 }).calls[0].paidBy, 'instance')
  // Choosing the organization's connection before there is one changes nothing.
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'organization' } }))
  assert.deepEqual([source(), await ask()], ['instance', 'server server-model'])
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'auto' } }))
})

test('only administrators of the organization read and change its connections', async () => {
  for (const [method, path, body] of [['GET', O], ['PATCH', O, setting('x')], ['DELETE', O], ['POST', `${O}/test`], ['POST', `${O}/models`, {}]] as const) {
    for (const [who, status] of [[plain, 403], [developer, 403], [stranger, 404], [projectAdmin, 0], [{ token: await h.token(['admin']) }, 0], [{ anonymous: true }, 401]] as [CallOpts, number][]) {
      const r = await call(method, path, { ...who, ...(body ? { body } : {}) })
      if (status) assert.equal(r.status, status, `${method} ${path}: ${r.text}`)
      else assert.ok([401, 403, 404].includes(r.status), `${method} ${path}: ${r.status} ${r.text}`)
    }
  }
  assert.equal(app.admin.settings.get(organizationLlmKey(ORG)) ?? null, null, 'nothing was saved')
  const v = await ok(call('PATCH', O, { ...boss, body: { ...setting('alpha-model', KEYS.alpha), verify: true } }))
  assert.deepEqual([v.source, v.effective.model, v.secrets.providers.main.apiKey.set, v.verify.ok], ['stored', 'alpha-model', true, true])
  assert.equal((await ok(call('GET', '/v1/instance/ai'))).effective.model, 'server-model', 'the server keeps its own')
  assert.equal((await ok(call('POST', `${O}/test`, boss))).results[0].model, 'alpha-model')
})

test('precedence: the project\'s own models, the organization\'s, the server\'s; and the project\'s choice', async () => {
  assert.deepEqual([source(), await ask()], ['organization', 'alpha alpha-model'])
  const v = await ok(call('GET', P, projectAdmin))
  assert.deepEqual([v.effective.source, v.effective.organization.model, v.effective.models[0].model], ['organization', 'alpha-model', 'alpha-model'])
  // The server's permission is not asked: the organization pays.
  await ok(call('PATCH', P, { body: { enabled: false } }))
  assert.equal(await ask(), 'alpha alpha-model')
  assert.equal(agentsStopped(app, pid), null)
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'instance' } }))
  assert.equal(why(), 'ai_disabled')
  await ok(call('PATCH', P, { body: { enabled: true } }))
  assert.equal(await ask(), 'server server-model')
  // Models of its own (an instance admin's) come first, unless the project chose the organization's connection.
  await ok(call('PATCH', P, { body: { connection: 'auto', models: [{ provider: 'main', model: 'own-model' }] } }))
  assert.deepEqual([source(), await ask()], ['project', 'server own-model'])
  assert.deepEqual(replayModels(app, pid, null as never).map((m: { model: string }) => m.model), ['own-model'])
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'organization' } }))
  assert.deepEqual([source(), await ask()], ['organization', 'alpha alpha-model'])
  assert.deepEqual(replayModels(app, pid, null as never).map((m: { model: string }) => m.model), ['alpha-model'])
  await ok(call('PATCH', P, { body: { connection: 'auto', models: null } }))
  assert.equal((await refused(call('PATCH', P, { ...projectAdmin, body: { connection: 'mine' } }), 400, 'invalid_ai_settings')).details.field, 'connection')
  const list = await ok(call('GET', O, boss))
  assert.deepEqual(list.projects.map((p: { id: string; source: string }) => [p.id, p.source]), [[pid, 'organization']])
})

test('the organization pays: its calls are logged so; the project\'s budget holds for each payer\'s money by itself', async () => {
  app.admin.db.exec('DELETE FROM ai_calls')
  await ok(call('PATCH', P, { body: { budget: { limitUsd: 1, period: 'month' } } }))
  const held = await (async () => { await ask(); return aiProvider(app, access(), 'action') })().catch((e) => e) // one dollar at the prices above
  assert.equal(held.code, 'ai_budget_exceeded')
  recordAiUsage(app, { projectId: pid, access: access(), feature: 'action', paidBy: 'organization', payerId: ORG, usage: { costUsd: 1 }, status: 'ok' })
  const b = projectAiSettings(app, pid).budget
  assert.equal(overBudget(app, pid, b)?.code, 'ai_budget_exceeded', 'the project\'s own budget still holds')
  const s = budgetState(app, pid, b)
  assert.deepEqual([s.paidBy, s.spentUsd, s.limitUsd, s.over], ['organization', 2, 1, true])
  assert.ok(listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 5 }).calls.every((c) => c.status === 'budget' || c.paidBy === 'organization'))
  // Back on the server's connection only the server's calls count.
  await ok(call('PATCH', P, { body: { connection: 'instance' } }))
  assert.deepEqual([budgetState(app, pid, b).spentUsd, budgetState(app, pid, b).over], [0, false])
  await ask()
  assert.equal(why(), 'ai_budget_exceeded')
  // A plugin's own services (an image provider) are not the organization's: their spend still meets the budget.
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'auto' } }))
  app.admin.db.exec('DELETE FROM ai_calls')
  assert.equal(aiStatus(app, access(), 'plugin').canUse, true)
  recordAiUsage(app, { projectId: pid, access: access(), feature: 'plugin', provider: 'images', usage: { costUsd: 1 }, status: 'ok' })
  assert.deepEqual([why(), aiStatus(app, access(), 'plugin').reason], [null, 'ai_budget_exceeded'])
  await ok(call('PATCH', P, { body: { budget: null } }))
})

test('an organization\'s spending cap: only its connection\'s money counts, and at the cap nothing calls it and nothing takes over', async () => {
  app.admin.db.exec('DELETE FROM ai_calls')
  const cap = (limitUsd: number | null, who: CallOpts = boss) => call('PATCH', O, { ...who, body: { budget: limitUsd === null ? null : { limitUsd, period: 'month' } } })
  // Who may set it: the organization's administrators and the instance admin, never a project admin or another organization.
  for (const [who, status] of [[plain, 403], [developer, 403], [stranger, 404], [{ anonymous: true }, 401]] as [CallOpts, number][]) assert.equal((await cap(1, who)).status, status)
  assert.ok([403, 404].includes((await cap(1, projectAdmin)).status))
  assert.equal((await refused(cap(-1), 422, 'invalid_llm_settings')).details.field, 'budget.limitUsd')
  await refused(call('PATCH', '/v1/instance/ai', { body: { budget: { limitUsd: 1 } } }), 422, 'invalid_llm_settings')
  const dry = await ok(call('PATCH', O, { ...boss, body: { budget: { limitUsd: 2 }, dryRun: true } }))
  assert.deepEqual([dry.preview.settings.budget, dry.usage.limitUsd], [{ limitUsd: 2, period: 'month' }, null])
  const v = await ok(cap(2))
  assert.deepEqual([v.settings.budget, v.settings.models[0].model, v.secrets.providers.main.apiKey.set, v.usage.spentUsd], [{ limitUsd: 2, period: 'month' }, 'alpha-model', true, 0], 'the connection stays as it was')
  // The server's money and another organization's do not count.
  recordAiUsage(app, { projectId: pid, access: access(), feature: 'action', usage: { costUsd: 50 }, status: 'ok' })
  recordAiUsage(app, { projectId: pid, access: access(), feature: 'action', paidBy: 'organization', payerId: other, usage: { costUsd: 50 }, status: 'ok' })
  assert.equal(await ask(), 'alpha alpha-model')
  const held = aiProvider(app, access(), 'action')
  const digest = serverAiProvider(app, ORG, access(), 'digest')
  await digest.complete(ASK) // the organization's digests count too: 2 of 2 dollars
  const now = await ok(call('GET', O, boss))
  assert.deepEqual([now.usage.spentUsd, now.usage.calls, now.usage.over, now.usage.remainingUsd], [2, 2, true, 0])
  hits.length = 0
  const err = (() => { try { aiProvider(app, access(), 'action') } catch (e) { return e as { code: string; message: string; hint: string; details: Record<string, unknown> } } })()!
  assert.deepEqual([err.code, err.details.scope, err.details.organizationId], ['ai_budget_exceeded', 'organization', ORG])
  assert.ok(!/USD|\d\.\d\d/.test(err.message + err.hint) && !('spentUsd' in err.details), 'members of one project do not read what all of them spent')
  await assert.rejects(held.complete(ASK), { code: 'ai_budget_exceeded' })
  await assert.rejects(digest.complete(ASK), { code: 'ai_budget_exceeded' })
  await refused(call('POST', `${O}/test`, { ...boss, body: {} }), 402, 'ai_budget_exceeded')
  await refused(call('POST', `${P}/test`, { body: {} }), 402, 'ai_budget_exceeded')
  assert.deepEqual(hits, [], 'neither the organization\'s key nor the server\'s was used')
  // The server's own money is not capped: a project on it, and a plugin's own services.
  assert.equal(aiStatus(app, access(), 'plugin').canUse, true)
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'instance' } }))
  assert.equal(await ask(), 'server server-model')
  await ok(call('PATCH', P, { ...projectAdmin, body: { connection: 'auto' } }))
  // An agent cannot raise it, over MCP or with the organization's token.
  const secret = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss, body: { label: 'cap', role: 'administrator', currentPassword: PW } }))).secret as string
  const r = await call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: { scope: 'organization', organizationId: ORG, section: 'ai', value: { budget: null }, confirm: true } } } })
  assert.match(r.json.result.content[0].text, /studio_only/)
  assert.equal(why(), 'ai_budget_exceeded')
  // Raised by a person: the next call goes through, also of work that kept its provider.
  await ok(cap(10))
  hits.length = 0
  await held.complete(ASK)
  assert.deepEqual(hits, ['alpha alpha-model'])
})

test('of the project\'s budget and the organization\'s cap the stricter one stops the call; the next period starts at zero', async () => {
  app.admin.db.exec('DELETE FROM ai_calls')
  const set = async (project: number, organization: number) => {
    await ok(call('PATCH', P, { body: { budget: { limitUsd: project, period: 'month' } } }))
    await ok(call('PATCH', O, { ...boss, body: { budget: { limitUsd: organization, period: 'day' } } }))
    return tightestBudget(app, pid, projectAiSettings(app, pid).budget)!
  }
  await set(100, 100)
  await ask()
  const scope = () => { try { aiProvider(app, access(), 'action'); return null } catch (e) { return ((e as { details: { scope?: string } }).details.scope ?? 'project') } }
  assert.equal((await set(1, 5)).organizationId, null)
  assert.equal(scope(), 'project')
  assert.equal((await set(5, 1)).organizationId, ORG)
  assert.equal(scope(), 'organization')
  await set(5, 5)
  assert.equal(scope(), null)
  await set(5, 1)
  const real = budgetClock.now
  try {
    budgetClock.now = () => new Date(Date.now() + 86_400_000)
    assert.equal(scope(), null, 'a new day')
  } finally { budgetClock.now = real }
  await ok(call('PATCH', P, { body: { budget: null } }))
  await ok(call('PATCH', O, { ...boss, body: { budget: null } }))
  assert.equal(scope(), null)
})

test('the organization\'s digest summaries use its connection; the server\'s own keep the server\'s', async () => {
  hits.length = 0
  await serverAiProvider(app, ORG, access(), 'digest').complete(ASK)
  await serverAiProvider(app, other, access(), 'digest').complete(ASK)
  await serverAiProvider(app, null, access(), 'digest').complete(ASK)
  assert.deepEqual(hits, ['alpha alpha-model', 'server server-model', 'server server-model'])
})

test('a failing provider of the organization: no fallback to the server, and the message names the organization', async () => {
  failing = true
  hits.length = 0
  try {
    await assert.rejects(aiProvider(app, access(), 'action').complete(ASK), (e: Error & { hint?: string }) => {
      assert.ok(!/Server admin/.test(`${e.message} ${e.hint}`), `${e.message} ${e.hint}`)
      return true
    })
    assert.equal(listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 1 }).calls[0].paidBy, 'organization')
    assert.deepEqual(hits, [])
  } finally { failing = false }
})

test('the key never leaves the server', async () => {
  const seen = [
    (await call('GET', O, boss)).text, (await call('GET', P, projectAdmin)).text, (await call('GET', P)).text, (await call('GET', '/v1/instance/ai/projects')).text,
    (await call('GET', `/v1/organizations/${ORG}`, boss)).text, (await call('GET', `/v1/organizations/${ORG}/activity`, boss)).text, (await call('GET', '/v1/instance/activity')).text,
    JSON.stringify(await exportSettingsFile(app, pid)), JSON.stringify(app.admin.settings.get(organizationLlmKey(ORG))), JSON.stringify(app.admin.db.prepare('SELECT * FROM ai_calls').all()),
  ]
  for (const [i, text] of seen.entries()) assert.ok(!text.includes(KEYS.alpha), `answer ${i}`)
  assert.ok(seen[5].includes('organization.ai_updated'), seen[5].slice(0, 400))
  assert.ok(!seen[1].includes(BASE), 'a project admin does not see the address')
})

test('an agent reads where the connection comes from and tests it, and never changes it', async () => {
  const secret = (await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { ...boss, body: { label: 'ops', role: 'administrator', currentPassword: PW } }))).secret as string
  const tool = async (token: string, name: string, args: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  const read = await tool(secret, 'get_settings', { scope: 'organization', organizationId: ORG, section: 'ai' })
  assert.ok(!read.isError, JSON.stringify(read))
  assert.ok(read.content[0].text.includes('alpha-model') && !read.content[0].text.includes(KEYS.alpha))
  const tested = await tool(secret, 'test_ai', { scope: 'organization', organizationId: ORG })
  assert.ok(!tested.isError, JSON.stringify(tested))
  const write = await tool(secret, 'update_settings', { scope: 'organization', organizationId: ORG, section: 'ai', value: { providers: [], models: [] }, confirm: true })
  assert.equal(write.isError, true)
  assert.match(write.content[0].text, /studio_only/)
  assert.match(write.content[0].text, /settings\/ai\/connections/)
  const projectToken = await h.token(['admin'])
  const choice = await tool(projectToken, 'update_settings', { section: 'ai', value: { connection: 'instance' } })
  assert.match(choice.content[0].text, /studio_only/)
  assert.equal(projectAiSettings(app, pid).connection, 'auto')
  assert.match((await tool(projectToken, 'get_settings', { section: 'ai' })).content[0].text, /"source": ?"organization"/)
})

test('an organization\'s provider address must be public, unless the server allows its private network', async () => {
  delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
  try {
    const e = await refused(call('PATCH', O, { ...boss, body: setting('alpha-model') }), 422, 'invalid_llm_settings')
    assert.equal(e.details.field, 'providers[0].baseUrl')
    await refused(call('POST', `${O}/models`, { ...boss, body: { provider: { id: 'x', kind: 'openai-compatible', baseUrl: BASE } } }), 422, 'invalid_llm_settings')
    // TES-943: Ollama's own default address is this server's network too.
    await refused(call('PATCH', O, { ...boss, body: { providers: [{ kind: 'ollama' }], models: [{ model: 'x' }] } }), 422, 'invalid_llm_settings')
    await refused(call('POST', `${O}/models`, { ...boss, body: { provider: { kind: 'ollama' } } }), 422, 'invalid_llm_settings')
    // A saved address is checked again at every call.
    await assert.rejects(ask())
    assert.deepEqual(hits, [])
    assert.equal((await call('PATCH', '/v1/instance/ai', { body: setting('server-model') })).status, 200, 'the server\'s own may be private')
  } finally { process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' }
  await refused(call('PATCH', O, { ...boss, body: { ...setting('m'), providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: 'http://169.254.169.254/v1' }] } }), 422, 'invalid_llm_settings')
})

test('a suspended organization refuses its administrators\' writes; they still read, and the instance admin still changes', async () => {
  await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: true } }))
  try {
    hits.length = 0
    await refused(call('PATCH', O, { ...boss, body: setting('m') }), 423, 'organization_suspended')
    await refused(call('PATCH', O, { ...boss, body: { ...setting('m'), dryRun: true } }), 423, 'organization_suspended')
    await refused(call('DELETE', O, boss), 423, 'organization_suspended')
    await refused(call('POST', `${O}/test`, { ...boss, body: {} }), 423, 'organization_suspended')
    await refused(call('POST', `${O}/models`, { ...boss, body: { provider: 'main' } }), 423, 'organization_suspended')
    assert.deepEqual(hits, [])
    await ok(call('GET', O, boss))
    await ok(call('PATCH', O, { body: { ...setting('m'), dryRun: true } }))
  } finally { await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: false } })) }
})

test('a suspended organization\'s key is not used, and the server does not pay in its place', async () => {
  const held = aiProvider(app, access(), 'action')
  await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: true } }))
  try {
    hits.length = 0
    assert.equal(why(), 'organization_suspended')
    await assert.rejects(held.complete(ASK), { code: 'organization_suspended' })
    assert.deepEqual(hits, [])
  } finally { await ok(call('PATCH', `/v1/organizations/${ORG}`, { body: { suspended: false } })) }
  assert.equal(await ask(), 'alpha alpha-model')
})

test('a key that cannot be read is an error of the organization\'s connection, never the server\'s turn', async () => {
  const raw = app.admin.settings.get<Record<string, any>>(organizationLlmKey(ORG))!
  const broken = structuredClone(raw)
  broken.secrets['main.apiKey'] = { ...broken.secrets['main.apiKey'], value: String(broken.secrets['main.apiKey'].value).slice(0, -8) + 'AAAAAAAA' }
  app.admin.settings.set(organizationLlmKey(ORG), { ...broken, updatedAt: 'broken' })
  try {
    assert.equal(aiStatus(app, access()).available, false, JSON.stringify(broken))
    assert.equal(why(), 'llm_not_configured')
    const v = await ok(call('GET', P, projectAdmin))
    assert.equal(v.effective.organization.working, false)
  } finally { app.admin.settings.set(organizationLlmKey(ORG), raw) }
  assert.equal(await ask(), 'alpha alpha-model')
})

test('a moved project leaves the organization\'s key behind at once, also in work under way', async () => {
  await ok(call('PATCH', `/v1/organizations/${other}/ai`, { ...stranger, body: setting('bravo-model', KEYS.bravo) }))
  const move = (organizationId: string, dryRun = false) => ok(call('POST', `/v1/projects/${pid}/transfer`, { body: { organizationId, dryRun, confirm: true, currentPassword: OWNER_PW } }))
  const held = aiProvider(app, access(), 'action')
  assert.ok((await move(other, true)).effects.some((x: string) => x.includes('AI connection of "Bravo"')))
  await move(other)
  hits.length = 0
  await held.complete(ASK)
  assert.deepEqual(hits, ['bravo bravo-model'])
  // Bravo removes its connection: back to the server's, which needs the permission.
  await ok(call('DELETE', `/v1/organizations/${other}/ai`, stranger))
  hits.length = 0
  await held.complete(ASK)
  assert.deepEqual(hits, ['server server-model'])
  await ok(call('PATCH', P, { body: { enabled: false } }))
  assert.equal(why(), 'ai_disabled')
  await move(ORG)
  assert.equal(await ask(), 'alpha alpha-model')
})

test('removing the connection falls back; deleting an organization removes its row', async () => {
  const held = aiProvider(app, access(), 'action')
  await ok(call('DELETE', O, boss))
  assert.equal(why(), 'ai_disabled')
  hits.length = 0
  await assert.rejects(held.complete(ASK), { code: 'ai_disabled' })
  assert.deepEqual(hits, [])
  await ok(call('PATCH', `/v1/organizations/${other}/ai`, { ...stranger, body: setting('bravo-model', KEYS.bravo) }))
  app.identity.orgs.delete(other)
  assert.equal(app.admin.db.prepare('SELECT key FROM meta WHERE key = ?').all(organizationLlmKey(other)).length, 0)
})
