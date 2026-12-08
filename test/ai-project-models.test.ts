// 0.38 (TES-383): a project's own model set and its budget period, against one local mock HTTP server (no network):
//  - a model of a connection's catalog that is not one of the instance's models; OpenRouter image input from the catalog;
//  - the chain's fallback order; POST /v1/projects/:pid/ai/test (saved set, a draft, the instance default) and its
//    denial for anyone but an instance admin; MCP test_ai;
//  - budget periods with a fixed clock: UTC midnight, Monday for a week, the 1st for a month.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { clearModelCache } from '../src/ai/models.ts'
import type { LlmRequest } from '../src/ai/provider.ts'
import { aiProvider, projectAiSettings, recordAiUsage } from '../src/ai/access.ts'
import { budgetClock, budgetExceeded, budgetState, periodBounds } from '../src/ai/budget.ts'

const hits: string[] = []
const llm = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = String(req.url)
    const body = raw ? JSON.parse(raw) : null
    hits.push(`${req.method} ${path}${body?.model ? ` ${body.model}` : ''}`)
    res.setHeader('content-type', 'application/json')
    const send = (status: number, v: unknown) => { res.statusCode = status; res.end(JSON.stringify(v)) }
    if (path === '/or/api/v1/models') return send(200, { data: [
      { id: 'google/gemini-3-flash', name: 'Google: Gemini 3 Flash', context_length: 1000000, architecture: { input_modalities: ['text', 'image'] }, pricing: { prompt: '0.0000003', completion: '0.0000025' } },
      { id: 'meta-llama/llama-4-text', name: 'Meta: Llama 4 (text)', context_length: 131072, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.0000002', completion: '0.0000006' } },
    ] })
    if (path === '/or/api/v1/key') return send(200, { data: { label: 'sk-or-…', usage: 0, limit: null } })
    if (path === '/or/api/v1/chat/completions') {
      if (body.model === 'broken/model') return send(400, { error: { message: 'no such model' } })
      return send(200, { model: body.model, choices: [{ message: { content: JSON.stringify({ answer: `Hi from ${body.model}`, text: 'ok' }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 6, cost: 0.0001 } })
    }
    send(404, { error: { message: `no route ${path}` } })
  })
})
await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()))
const BASE = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/or/api/v1`

const h = await securityHarness()
const { app, call, pid, member, token } = h
agents(app).resetProvider()
after(() => { agents(app).resetProvider(); h.cleanup(); llm.close() })
const AI = `/v1/projects/${pid}/ai`
const admin = await member('admin@models.test', 'admin')
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const owner = () => app.identity.access({ kind: 'user', user: app.admin.listUsers().find((u) => u.isInstanceAdmin)! }, pid)
const ASK: LlmRequest = { system: 's', input: 'i', jsonSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }

const saved = await call('PATCH', '/v1/instance/ai', { body: {
  providers: [{ id: 'openrouter', kind: 'openrouter', baseUrl: BASE }],
  models: [{ provider: 'openrouter', model: 'meta-llama/llama-4-text' }],
  secrets: { openrouter: { apiKey: 'sk-or-test-0123456789abcdef' } },
} })
assert.equal(saved.status, 200, saved.text)

test('a catalog model outside the instance list; vision from the catalog; the chain in order with fallbacks', async () => {
  clearModelCache()
  const put = await call('PATCH', AI, { body: { enabled: true, models: [
    { provider: 'openrouter', model: 'broken/model' },
    { provider: 'openrouter', model: 'google/gemini-3-flash' },
    { provider: 'openrouter', model: 'meta-llama/llama-4-text', vision: false },
  ] } })
  assert.equal(put.status, 200, put.text)
  assert.deepEqual(put.json.settings.models.map((m: any) => [m.model, m.visionDetected]), [['broken/model', null], ['google/gemini-3-flash', true], ['meta-llama/llama-4-text', false]])
  assert.deepEqual(put.json.effective.models.map((m: any) => [m.model, m.vision, m.visionSource]), [['broken/model', null, 'unknown'], ['google/gemini-3-flash', true, 'provider'], ['meta-llama/llama-4-text', false, 'manual']])
  // Saving again keeps the detection (the server's field) for entries that stay.
  const again = await call('PATCH', AI, { body: { models: put.json.settings.models.slice(1) } })
  assert.deepEqual(again.json.settings.models.map((m: any) => m.visionDetected), [true, false])
  await call('PATCH', AI, { body: { models: put.json.settings.models } })
  // A call: the broken main model fails, the first fallback answers.
  hits.length = 0
  const r = await aiProvider(app, owner(), 'action').complete(ASK)
  assert.equal(r.model, 'google/gemini-3-flash')
  assert.deepEqual(hits.filter((x) => x.includes('chat/completions')).map((x) => x.split(' ').at(-1)), ['broken/model', 'google/gemini-3-flash'])
  assert.equal(aiProvider(app, owner(), 'action').canSeeImages, true)
  // Validation: models must be objects with a model id; at most 10; no duplicates.
  const bad = async (models: unknown, field: string) => {
    const x = await call('PATCH', AI, { body: { models } })
    assert.deepEqual([x.status, x.json.error?.code, x.json.error?.details.field], [400, 'invalid_ai_settings', field], x.text)
    assert.ok(x.json.error.hint)
  }
  await bad([{ provider: 'openrouter', model: '' }], 'models[0].model')
  await bad([{ provider: 'openrouter', model: 'x'.repeat(201) }], 'models[0].model')
  await bad([{ provider: 'openrouter', model: 'has spaces' }], 'models[0].model')
  await bad([{ provider: 'openrouter', model: 'a/b', colour: 1 }], 'models[0].colour')
  await bad([{ provider: 'openrouter', model: 'a/b' }, { provider: 'openrouter', model: 'a/b' }], 'models[1]')
  await bad([{ provider: 'openrouter', model: 'a/b', priceInput: -1 }], 'models[0].priceInput')
  await bad(Array.from({ length: 11 }, (_, i) => ({ provider: 'openrouter', model: `m/${i}` })), 'models')
  await bad([], 'models')
})

test('POST …/ai/test: the saved set, a draft, the instance default; instance admins only; MCP test_ai', async () => {
  const saved = await call('POST', `${AI}/test`, { body: {} })
  assert.equal(saved.status, 422, 'the broken main model fails the test')
  assert.equal(saved.json.error.code, 'llm_test_failed')
  assert.deepEqual(saved.json.error.details.results.map((x: any) => [x.model, x.ok]), [['broken/model', false], ['google/gemini-3-flash', true], ['meta-llama/llama-4-text', true]])
  const draft = await call('POST', `${AI}/test`, { body: { models: [{ provider: 'openrouter', model: 'google/gemini-3-flash' }, { provider: 'openrouter', model: 'broken/model' }] } })
  assert.equal(draft.status, 200, draft.text)
  assert.deepEqual([draft.json.ok, draft.json.source, draft.json.results.map((x: any) => [x.role, x.providerId, x.ok])], [false, 'project', [['main', 'openrouter', true], ['fallback', 'openrouter', false]]])
  assert.match(draft.json.results[0].answer, /gemini-3-flash/)
  assert.equal(projectAiSettings(app, pid).models![0].model, 'broken/model', 'a draft is not saved')
  const inst = await call('POST', `${AI}/test`, { body: { models: null } })
  assert.deepEqual([inst.status, inst.json.source, inst.json.results[0].model], [200, 'instance', 'meta-llama/llama-4-text'])
  const invalid = await call('POST', `${AI}/test`, { body: { models: [{ provider: 'nope', model: 'x' }] } })
  assert.deepEqual([invalid.status, invalid.json.error.code], [400, 'invalid_ai_settings'])
  assert.equal((await call('POST', `${AI}/test`, { body: { verify: true } })).status, 400)
  // Denied: a project admin, a token with admin.
  const denied = await call('POST', `${AI}/test`, { ...as(admin), body: {} })
  assert.deepEqual([denied.status, denied.json.error.code], [403, 'forbidden'])
  assert.ok(denied.json.error.hint)
  const tok = await token(['admin'])
  assert.equal((await call('POST', `${AI}/test`, { token: tok, body: {} })).status, 403)
  const mcp = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tool = mcp.json.result.tools.find((t: any) => t.name === 'test_ai')
  assert.ok(tool && tool.title && tool.annotations.readOnlyHint === true && tool.annotations.openWorldHint === true)
  const r = await call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'test_ai', arguments: {} } } })
  assert.equal(r.json.result.isError, true, 'a project token is not an instance admin')
})

test('budget periods: UTC midnight, Monday for a week, the 1st for a month (fixed clock)', () => {
  // Wednesday 2026-11-18 15:30 UTC.
  const wed = new Date('2026-11-18T15:30:00Z')
  assert.deepEqual(periodBounds('day', wed), { start: '2026-11-18T00:00:00.000Z', resetsAt: '2026-11-19T00:00:00.000Z' })
  assert.deepEqual(periodBounds('week', wed), { start: '2026-11-16T00:00:00.000Z', resetsAt: '2026-11-23T00:00:00.000Z' })
  assert.deepEqual(periodBounds('month', wed), { start: '2026-11-01T00:00:00.000Z', resetsAt: '2026-12-01T00:00:00.000Z' })
  // Sunday late belongs to the week that started on Monday; Monday 00:00 starts a new one.
  assert.equal(periodBounds('week', new Date('2026-11-22T23:59:59Z')).start, '2026-11-16T00:00:00.000Z')
  assert.equal(periodBounds('week', new Date('2026-11-23T00:00:00Z')).start, '2026-11-23T00:00:00.000Z')
  // Month and year ends.
  assert.deepEqual(periodBounds('month', new Date('2026-12-31T23:59:59Z')), { start: '2026-12-01T00:00:00.000Z', resetsAt: '2027-01-01T00:00:00.000Z' })
  assert.deepEqual(periodBounds('week', new Date('2026-12-31T12:00:00Z')), { start: '2026-12-28T00:00:00.000Z', resetsAt: '2027-01-04T00:00:00.000Z' })
  assert.equal(periodBounds('day', new Date('2026-02-28T23:00:00Z')).resetsAt, '2026-03-01T00:00:00.000Z')
})

test('budget: only the current period counts; the error says the period and the reset; 0 is unlimited', async () => {
  // A Wednesday far ahead: the budget counts from the period start on, so usage the other tests record with the real
  // clock must lie before it (a fixed date in the current week counted it, 2026-11-16).
  const wed = new Date('2099-11-04T15:30:00Z')
  const add = (ts: string, cost: number) => recordAiUsage(app, { projectId: pid, feature: 'action', status: 'ok', ts, usage: { inputTokens: 1, outputTokens: 1, costUsd: cost } })
  add('2099-11-01T23:00:00Z', 5) // last week (Sunday)
  add('2099-11-02T08:00:00Z', 1) // Monday
  add('2099-11-04T09:00:00Z', 0.5) // today
  const s = (b: Parameters<typeof budgetState>[2]) => budgetState(app, pid, b, wed)
  assert.equal(s({ limitUsd: 10, period: 'day' }).spentUsd, 0.5)
  assert.equal(s({ limitUsd: 10, period: 'week' }).spentUsd, 1.5)
  assert.ok(s({ limitUsd: 10, period: 'month' }).spentUsd >= 6.5)
  assert.deepEqual([s({ limitUsd: 1.5, period: 'week' }).over, s({ limitUsd: 1.6, period: 'week' }).over], [true, false])
  const zero = s({ limitUsd: 0, period: 'day' })
  assert.deepEqual([zero.limitUsd, zero.remainingUsd, zero.over], [null, null, false])
  assert.deepEqual([s(null).period, s(null).limitUsd], ['month', null])
  const err = budgetExceeded(pid, s({ limitUsd: 1, period: 'week' }))
  assert.deepEqual([err.status, err.code], [402, 'ai_budget_exceeded'])
  assert.deepEqual(err.details, { period: 'week', spentUsd: 1.5, limitUsd: 1, periodStart: '2099-11-02T00:00:00.000Z', resetsAt: '2099-11-09T00:00:00.000Z' })
  assert.match(err.message, /this week/)
  assert.match(err.hint!, /2099-11-09 00:00 UTC/)
  assert.match(err.hint!, /Monday/)
  // The live check uses the clock: on that Wednesday a weekly 1 USD limit stops calls, a 0 limit does not.
  budgetClock.now = () => wed
  try {
    await call('PATCH', AI, { body: { models: [{ provider: 'openrouter', model: 'google/gemini-3-flash' }], budget: { limitUsd: 1, period: 'week' } } })
    assert.throws(() => aiProvider(app, owner(), 'action'), (e: any) => e.code === 'ai_budget_exceeded' && e.details.resetsAt === '2099-11-09T00:00:00.000Z')
    const view = (await call('GET', AI)).json.usage
    assert.deepEqual([view.period, view.spentUsd, view.limitUsd, view.over, view.resetsAt], ['week', 1.5, 1, true, '2099-11-09T00:00:00.000Z'])
    await call('PATCH', AI, { body: { budget: { limitUsd: 0, period: 'week' } } })
    assert.ok(aiProvider(app, owner(), 'action'))
  } finally {
    budgetClock.now = () => new Date()
    await call('PATCH', AI, { body: { budget: null } })
  }
})
