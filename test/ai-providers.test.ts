// 0.22 (TES-336, TES-339): AI providers in Server admin › AI, against one local mock HTTP server (no network):
//  - each provider kind: Anthropic, OpenAI, OpenRouter (attribution headers, cost in the response, model list with image
//    input and prices) and a custom OpenAI-compatible endpoint (extra headers sealed like keys; key optional);
//  - the main model and its fallbacks: the order on errors, test connection per model with its answer;
//  - vision: the chain picks a model that accepts images or explains why none does; AI Assets follows it;
//  - costs: reported by the provider, else the price per model, else unknown;
//  - sealed secrets are never returned (API, MCP, audit log, database); 0.21 settings are read as 0.22;
//  - the environment decides and locks; permission denials; doctor reports the saved provider with masked secrets.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
process.env.NODE_ENV = 'test' // the AI Assets mock image provider is test-only
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { agents } from '../src/agent/index.ts'
import { META_KEY } from '../src/ai/instance.ts'
import { clearModelCache } from '../src/ai/models.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { encryptSecret } from '../src/lib/secrets.ts'
import { providerFacts } from '../src/ai/provider-errors.ts'

// ------------------------------------------------------------------------------------------------ the mock providers
const KEYS = { anthropic: 'sk-ant-good-0123456789abcd', openai: 'sk-openai-good-0123456789wxyz', openrouter: 'sk-or-good-0123456789qrst', gateway: 'gw-header-secret-0123456789' }
interface Hit { path: string; headers: IncomingHttpHeaders; body: any }
const hits: Hit[] = []
const answer = (model: string) => JSON.stringify({ answer: `Hello, I am ${model}` })
const llm = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = String(req.url)
    const body = raw ? JSON.parse(raw) : null
    hits.push({ path, headers: req.headers, body })
    res.setHeader('content-type', 'application/json')
    const send = (status: number, v: unknown) => { res.statusCode = status; res.end(JSON.stringify(v)) }
    const bearer = String(req.headers.authorization ?? '')
    // Anthropic
    if (path.startsWith('/anthropic/')) {
      if (req.headers['x-api-key'] !== KEYS.anthropic) return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
      if (path.startsWith('/anthropic/v1/models')) return send(200, { data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }] })
      if (path === '/anthropic/v1/messages') return send(200, { model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: answer(body.model) }], usage: { input_tokens: 20, output_tokens: 8 } })
    }
    // OpenAI
    if (path.startsWith('/openai/v1/')) {
      if (bearer !== `Bearer ${KEYS.openai}`) return send(401, { error: { message: 'Incorrect API key provided' } })
      if (path === '/openai/v1/models') return send(200, { object: 'list', data: [{ id: 'gpt-5.5' }, { id: 'gpt-5.5-mini' }] })
      if (path === '/openai/v1/chat/completions') {
        if ('max_tokens' in body) return send(400, { error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } })
        return send(200, { model: body.model, choices: [{ message: { content: answer(body.model) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
      }
    }
    // OpenRouter
    if (path.startsWith('/openrouter/api/v1/')) {
      if (path === '/openrouter/api/v1/models') return send(200, { data: [
        { id: 'anthropic/claude-sonnet-5-5', name: 'Anthropic: Claude Sonnet 5.5', context_length: 1000000, architecture: { input_modalities: ['text', 'image'] }, pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['structured_outputs', 'response_format'] },
        { id: 'meta-llama/llama-4-text', name: 'Meta: Llama 4 (text)', context_length: 131072, architecture: { input_modalities: ['text'] }, pricing: { prompt: '0.0000002', completion: '0.0000006' }, supported_parameters: ['response_format'] },
      ] })
      if (bearer !== `Bearer ${KEYS.openrouter}`) return send(401, { error: { message: 'No auth credentials found', code: 401 } })
      if (path === '/openrouter/api/v1/key') return send(200, { data: { label: 'sk-or-…qrst', usage: 1.2, limit: null } })
      if (path === '/openrouter/api/v1/chat/completions') return body.model === 'reasoning/thinks-too-long' ? send(200, { model: body.model, choices: [{ message: { content: '{"answ' }, finish_reason: 'length' }], usage: { prompt_tokens: 30, completion_tokens: 1024 } }) : send(200, { model: body.model, choices: [{ message: { content: answer(body.model) }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 10, cost: 0.00042 } })
    }
    // A custom gateway: no key, a header of its own.
    if (path.startsWith('/custom/v1/')) {
      if (req.headers['x-gateway-key'] !== KEYS.gateway) return send(403, { error: { message: 'missing gateway key' } })
      if (path === '/custom/v1/chat/completions') return send(200, { model: body.model, choices: [{ message: { content: answer(body.model) }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5 } })
      return send(404, { error: { message: 'not found' } }) // no /models
    }
    // A broken endpoint (non-retryable error: the chain moves on at once).
    if (path.startsWith('/broken/v1/')) return send(400, { error: { message: 'model is overloaded' } })
    send(404, { error: { message: `no route ${path}` } })
  })
})
await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()))
const BASE = `http://127.0.0.1:${(llm.address() as AddressInfo).port}`
const URLS = { anthropic: `${BASE}/anthropic`, openai: `${BASE}/openai/v1`, openrouter: `${BASE}/openrouter/api/v1`, custom: `${BASE}/custom/v1`, broken: `${BASE}/broken/v1` }

const h = await securityHarness({ publicUrl: 'http://localhost:4499' })
const { app, call, pid } = h
after(() => { llm.close(); h.cleanup() })
beforeEach(async () => { hits.length = 0; clearModelCache(); await call('DELETE', '/v1/instance/ai') })

const lastHit = (prefix: string) => [...hits].reverse().find((x) => x.path.startsWith(prefix))!
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
const IMAGE = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }

const allFour = () => ({
  providers: [
    { id: 'claude', kind: 'anthropic', baseUrl: URLS.anthropic, effort: 'low' },
    { id: 'openai', kind: 'openai', baseUrl: URLS.openai },
    { id: 'openrouter', kind: 'openrouter', baseUrl: URLS.openrouter },
    { id: 'gateway', kind: 'openai-compatible', baseUrl: URLS.custom, headers: ['X-Gateway-Key'] },
  ],
  secrets: { claude: { apiKey: KEYS.anthropic }, openai: { apiKey: KEYS.openai }, openrouter: { apiKey: KEYS.openrouter }, gateway: { headers: { 'X-Gateway-Key': KEYS.gateway } } },
})

// ------------------------------------------------------------------------------------------------ provider kinds
test('each provider kind: request shape, headers, test connection per model with latency and answer', async () => {
  const body = { ...allFour(), models: [
    { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' },
    { provider: 'claude', model: 'claude-sonnet-5-5' },
    { provider: 'openai', model: 'gpt-5.5', vision: true, priceInput: 2, priceOutput: 8 },
    { provider: 'gateway', model: 'llama3.3:70b' },
  ] }
  const dry = await call('PATCH', '/v1/instance/ai', { body: { ...body, dryRun: true, verify: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.source, 'default', 'a dry run saves nothing')
  const results = dry.json.verify.results
  assert.equal(results.length, 4)
  assert.deepEqual(results.map((r: any) => [r.role, r.provider, r.ok]), [['main', 'openrouter', true], ['fallback', 'anthropic', true], ['fallback', 'openai', true], ['fallback', 'openai-compatible', true]])
  for (const r of results) { assert.equal(typeof r.ms, 'number'); assert.match(r.answer, /^Hello, I am /) }
  assert.equal(results[0].usage.costUsd, 0.00042, 'OpenRouter reports the cost')

  // Anthropic: the Messages API with structured output and the key in x-api-key.
  const a = lastHit('/anthropic/v1/messages')
  assert.equal(a.headers['x-api-key'], KEYS.anthropic)
  assert.equal(a.body.output_config.format.type, 'json_schema')
  assert.equal(a.body.output_config.effort, 'low')
  // OpenAI: Bearer, JSON schema output and max_completion_tokens (current models refuse max_tokens).
  const o = lastHit('/openai/v1/chat/completions')
  assert.equal(o.headers.authorization, `Bearer ${KEYS.openai}`)
  assert.equal(o.body.response_format.type, 'json_schema')
  assert.ok('max_completion_tokens' in o.body && !('max_tokens' in o.body))
  // OpenRouter: Bearer, and nothing that names the site or the app (TES-967).
  const r = lastHit('/openrouter/api/v1/chat/completions')
  assert.equal(r.headers.authorization, `Bearer ${KEYS.openrouter}`)
  assert.equal(r.headers['http-referer'], undefined)
  assert.equal(r.headers['x-openrouter-title'], undefined)
  assert.equal(r.headers['x-title'], undefined)
  assert.equal(r.body.model, 'anthropic/claude-sonnet-5-5')
  assert.ok('max_tokens' in r.body)
  // Custom: the extra header, no Authorization without a key.
  const c = lastHit('/custom/v1/chat/completions')
  assert.equal(c.headers['x-gateway-key'], KEYS.gateway)
  assert.equal(c.headers.authorization, undefined)

  const saved = await call('PATCH', '/v1/instance/ai', { body })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.source, 'stored')
  assert.deepEqual([saved.json.effective.provider, saved.json.effective.model], ['openrouter', 'anthropic/claude-sonnet-5-5'], 'the main model is in effect')
  assert.equal(saved.json.effective.fallbacks, 3)
  assert.deepEqual(saved.json.effective.chain.map((e: any) => [e.provider, e.vision, e.visionSource, e.cost]), [
    ['openrouter', true, 'provider', 'provider'], ['anthropic', true, 'provider', null], ['openai', true, 'manual', 'price'], ['openai-compatible', null, 'unknown', null]])
  assert.equal(saved.json.secrets.providers.gateway.headers['X-Gateway-Key'].set, true)
  assert.equal(saved.json.secrets.providers.openrouter.apiKey.hint, 'sk-o…qrst')

  // In effect at once; the test route runs one call per model.
  const t = await call('POST', '/v1/instance/ai/test')
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.ok, true)
  assert.equal(t.json.results.length, 4)
  assert.deepEqual(t.json.results.map((x: any) => x.providerId), ['openrouter', 'claude', 'openai', 'gateway'])
  assert.match(t.json.summary, /answered/)
})

test('model lists: Anthropic, OpenAI and OpenRouter (image input, prices, key check); a custom endpoint without a list; a bad key', async () => {
  const ant = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'anthropic', baseUrl: URLS.anthropic }, secrets: { apiKey: KEYS.anthropic } } })
  assert.equal(ant.status, 200, ant.text)
  assert.deepEqual(ant.json.models.map((m: any) => [m.id, m.vision]), [['claude-opus-5-5', true], ['claude-sonnet-5-5', true]])
  assert.equal(lastHit('/anthropic/v1/models').headers['anthropic-version'], '2023-06-01')
  const oai = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'openai', baseUrl: URLS.openai }, secrets: { apiKey: KEYS.openai } } })
  assert.deepEqual(oai.json.models.map((m: any) => [m.id, m.vision]), [['gpt-5.5', null], ['gpt-5.5-mini', null]])
  const or = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'openrouter', baseUrl: URLS.openrouter }, secrets: { apiKey: KEYS.openrouter } } })
  assert.equal(or.status, 200, or.text)
  assert.equal(or.json.keyChecked, true, 'GET /key proves the key')
  const sonnet = or.json.models.find((m: any) => m.id === 'anthropic/claude-sonnet-5-5')
  assert.deepEqual([sonnet.vision, sonnet.priceInput, sonnet.priceOutput, sonnet.contextLength, sonnet.structuredOutputs], [true, 3, 15, 1000000, true])
  assert.equal(or.json.models.find((m: any) => m.id === 'meta-llama/llama-4-text').vision, false)
  assert.equal(lastHit('/openrouter/api/v1/models').headers.authorization, undefined, 'the public list goes without the key (the keyed list can take half a minute)')
  const bad = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'openrouter', baseUrl: URLS.openrouter }, secrets: { apiKey: 'sk-or-wrong-0123456789' } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'llm_models_unavailable')
  assert.match(bad.json.error.hint, /API key/)
  const custom = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'openai-compatible', baseUrl: URLS.custom, headers: ['X-Gateway-Key'] }, secrets: { headers: { 'X-Gateway-Key': KEYS.gateway } } } })
  assert.equal(custom.status, 422)
  assert.equal(custom.json.error.details.status, 404)
  assert.match(custom.json.error.hint, /Type the model id/)
  const noKey = await call('POST', '/v1/instance/ai/models', { body: { provider: { kind: 'openai' } } })
  assert.equal(noKey.json.error.code, 'invalid_llm_settings')
  // A saved provider by id: its sealed key is used.
  await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  const byId = await call('POST', '/v1/instance/ai/models', { body: { provider: 'openrouter' } })
  assert.equal(byId.status, 200, byId.text)
  assert.equal(byId.json.count, 2)
  assert.equal((await call('POST', '/v1/instance/ai/models', { body: { provider: 'nope' } })).status, 404)
})

// ------------------------------------------------------------------------------------------------ fallbacks
test('fallbacks: on a provider error the next model answers, in order; a refusal does not fall back', async () => {
  const body = { providers: [
    { id: 'broken', kind: 'openai-compatible', baseUrl: URLS.broken },
    { id: 'openai', kind: 'openai', baseUrl: URLS.openai },
    { id: 'openrouter', kind: 'openrouter', baseUrl: URLS.openrouter },
  ], models: [{ provider: 'broken', model: 'big-1' }, { provider: 'openai', model: 'gpt-5.5' }, { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }],
  secrets: { openai: { apiKey: 'sk-openai-revoked-0123456789' }, openrouter: { apiKey: KEYS.openrouter } } }
  // Verify fails: every model is tested and the first failure explains itself.
  const v = await call('PATCH', '/v1/instance/ai', { body: { ...body, verify: true } })
  assert.equal(v.status, 422)
  assert.equal(v.json.error.code, 'llm_test_failed')
  assert.deepEqual(v.json.error.details.results.map((r: any) => r.ok), [false, false, true])
  assert.equal((await call('GET', '/v1/instance/ai')).json.source, 'default', 'nothing saved')
  const saved = await call('PATCH', '/v1/instance/ai', { body })
  assert.equal(saved.status, 200, saved.text)
  hits.length = 0
  const r = await agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA })
  assert.deepEqual(hits.map((x) => x.path), ['/broken/v1/chat/completions', '/openai/v1/chat/completions', '/openrouter/api/v1/chat/completions'], 'tried in order')
  assert.equal(r.provider, 'openrouter')
  assert.equal(r.model, 'anthropic/claude-sonnet-5-5')
  assert.deepEqual(r.fallbackFrom!.map((f) => [f.provider, f.code]), [['openai-compatible', 'agent_provider_error'], ['openai', 'agent_provider_auth']])
  // The test route reports the failing main model as an error, with every result.
  const t = await call('POST', '/v1/instance/ai/test')
  assert.equal(t.status, 422)
  assert.equal(t.json.error.details.results.length, 3)
  // A failing fallback alone is reported, not an error.
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }, { provider: 'broken', model: 'big-1' }] } })
  const t2 = await call('POST', '/v1/instance/ai/test')
  assert.equal(t2.status, 200, t2.text)
  assert.equal(t2.json.ok, false)
  assert.deepEqual(t2.json.results.map((x: any) => x.ok), [true, false])
  assert.match(t2.json.summary, /0 of 1 fallback answered/)
  // All fail: the last error, with the attempts.
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'broken', model: 'big-1' }, { provider: 'openai', model: 'gpt-5.5' }] } })
  await assert.rejects(agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA }), (e: any) => e.code === 'agent_provider_auth' && e.details === undefined && providerFacts(e).attempts.length === 1)
})

// ------------------------------------------------------------------------------------------------ vision
test('vision: images go to a model that accepts them; none: 422 llm_vision_unavailable', async () => {
  // OpenRouter says which models take images (detected when saving); OpenAI and custom models are marked by hand.
  const body = { ...allFour(), models: [
    { provider: 'openrouter', model: 'meta-llama/llama-4-text' },
    { provider: 'gateway', model: 'llama3.3:70b', vision: false },
    { provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' },
  ] }
  const saved = await call('PATCH', '/v1/instance/ai', { body })
  assert.equal(saved.status, 200, saved.text)
  assert.deepEqual(saved.json.settings.models.map((m: any) => m.visionDetected), [false, null, true])
  assert.deepEqual(saved.json.effective.chain.map((e: any) => e.vision), [false, false, true])
  assert.equal(saved.json.effective.canSeeImages, true)
  hits.length = 0
  const r = await agents(app).provider!.complete({ system: 's', input: 'describe', jsonSchema: SCHEMA, images: [IMAGE] })
  assert.equal(r.model, 'anthropic/claude-sonnet-5-5', 'the vision-capable model answered')
  assert.deepEqual(hits.map((x) => x.path), ['/openrouter/api/v1/chat/completions'], 'text-only models are skipped')
  assert.equal(hits[0].body.messages[1].content[1].type, 'image_url')
  // Text requests still go to the main model.
  assert.equal((await agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA })).model, 'meta-llama/llama-4-text')

  // Nothing accepts images: the call explains it and Server admin › AI says so.
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openrouter', model: 'meta-llama/llama-4-text' }, { provider: 'openai', model: 'gpt-5.5', vision: false }] } })
  const view = (await call('GET', '/v1/instance/ai')).json
  assert.equal(view.effective.canSeeImages, false)
  await assert.rejects(agents(app).provider!.complete({ system: 's', input: 'describe', jsonSchema: SCHEMA, images: [IMAGE] }), (e: any) => e.code === 'llm_vision_unavailable' && /Accepts images/.test(e.hint))
  // Unknown models (an OpenAI model not marked) are tried when nothing is known to see images.
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openrouter', model: 'meta-llama/llama-4-text' }, { provider: 'openai', model: 'gpt-5.5' }] } })
  assert.equal((await agents(app).provider!.complete({ system: 's', input: 'describe', jsonSchema: SCHEMA, images: [IMAGE] })).model, 'gpt-5.5')
})

// ------------------------------------------------------------------------------------------------ costs
test('costs: reported by OpenRouter, else the price per model in Server admin › AI, else unknown', async () => {
  await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5', priceInput: 100, priceOutput: 100 }] } })
  const or = await agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA })
  assert.equal(or.usage!.costUsd, 0.00042, 'the provider\'s own report wins over a configured price')
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openai', model: 'gpt-5.5', priceInput: 2, priceOutput: 8 }] } })
  const priced = await agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA })
  assert.equal(priced.usage!.costUsd, 0.006, '1000 × $2/M + 500 × $8/M')
  await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openai', model: 'gpt-5.5' }] } })
  assert.equal((await agents(app).provider!.complete({ system: 's', input: 'i', jsonSchema: SCHEMA })).usage!.costUsd, undefined, 'no price: unknown')
  const bad = await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'openai', model: 'gpt-5.5', priceInput: -1 }] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details.field, 'models[0].priceInput')
})

// ------------------------------------------------------------------------------------------------ secrets
test('secrets: sealed, never returned (API, MCP, audit log, database); a new base URL drops them; header values too', async () => {
  const saved = await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'gateway', model: 'llama3.3:70b' }] } })
  assert.equal(saved.status, 200, saved.text)
  const all = Object.values(KEYS)
  const texts = [saved.text, (await call('GET', '/v1/instance/ai')).text, JSON.stringify(app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY)), JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all())]
  for (const t of texts) for (const k of all) assert.ok(!t.includes(k), `${k.slice(0, 8)}… leaked`)
  const audit = app.admin.db.prepare("SELECT details FROM audit_log WHERE action = 'instance.ai_updated' ORDER BY ts DESC, id DESC LIMIT 1").get() as { details: string }
  assert.match(audit.details, /gateway\.header\.X-Gateway-Key:set/, 'the audit log names which secrets changed')
  // Keep: no secrets in the body keeps them.
  const kept = await call('PATCH', '/v1/instance/ai', { body: { models: [{ provider: 'gateway', model: 'llama3.3:8b' }], verify: true } })
  assert.equal(kept.status, 200, kept.text)
  // Another base URL without the values again drops them; a header must then be given again.
  const moved = await call('PATCH', '/v1/instance/ai', { body: { providers: allFour().providers.map((p) => p.id === 'gateway' ? { ...p, baseUrl: `${BASE}/elsewhere/v1` } : p) } })
  assert.equal(moved.status, 422)
  assert.equal(moved.json.error.code, 'invalid_llm_settings')
  assert.deepEqual(moved.json.error.details.missing, ['providers[3].headers.X-Gateway-Key'])
  // Removing a header removes its sealed value.
  const noHeader = await call('PATCH', '/v1/instance/ai', { body: { providers: allFour().providers.map((p) => p.id === 'gateway' ? { ...p, headers: [] } : p) } })
  assert.equal(noHeader.status, 200, noHeader.text)
  assert.deepEqual(noHeader.json.secrets.providers.gateway.headers, {})
  assert.ok(!JSON.stringify(app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY)).includes('header.X-Gateway-Key'))
  // Validation.
  const cases: [Record<string, unknown>, string][] = [
    [{ providers: [{ kind: 'openai', headers: ['X-A'] }] }, 'providers[0].headers'],
    [{ providers: [{ kind: 'openai-compatible', baseUrl: URLS.custom, headers: ['Host'] }] }, 'providers[0].headers[0]'],
    [{ providers: [{ kind: 'openai-compatible', baseUrl: 'http://169.254.169.254/v1' }] }, 'providers[0].baseUrl'],
    [{ providers: [{ kind: 'openrouter', referer: 'https://www.example.com' }] }, 'providers[0].referer'],
    [{ providers: [{ kind: 'openrouter', title: 'Example CMS' }] }, 'providers[0].title'],
    [{ providers: [{ kind: 'anthropic', id: 'Bad Id' }] }, 'providers[0].id'],
    [{ providers: [{ kind: 'gpt' }] }, 'providers[0].kind'],
    [{ models: [{ provider: 'ghost', model: 'x' }] }, 'models[0].provider'],
    [{ models: [{ provider: 'openai', model: 'gpt-5.5' }, { provider: 'openai', model: 'gpt-5.5' }] }, 'models[1]'],
    [{ secrets: { ghost: { apiKey: 'x' } } }, 'secrets.ghost'],
  ]
  for (const [body, field] of cases) {
    const r = await call('PATCH', '/v1/instance/ai', { body })
    assert.equal(r.status, 422, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.details.field, field, JSON.stringify(body))
  }
})

test('TES-967: a connection stored with a site URL and an app name reads without them and can be saved again', async () => {
  const set = await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  assert.equal(set.status, 200, set.text)
  const row = () => JSON.parse((app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY) as { value: string }).value)
  const stored = row()
  const c = stored.settings.providers.find((p: { id: string }) => p.id === 'openrouter')
  Object.assign(c, { referer: 'https://www.example.com', title: 'Example CMS' })
  app.admin.settings.setRaw(META_KEY, JSON.stringify(stored))
  const view = (await call('GET', '/v1/instance/ai')).json
  const seen = view.settings.providers.find((p: { id: string }) => p.id === 'openrouter')
  assert.ok(!('referer' in seen) && !('title' in seen), JSON.stringify(seen))
  // What the Studio does: send the providers back as they were read.
  const again = await call('PATCH', '/v1/instance/ai', { body: { providers: view.settings.providers } })
  assert.equal(again.status, 200, again.text)
  assert.ok(!JSON.stringify(row()).includes('Example CMS'), 'the next save drops them')
  assert.equal(again.json.secrets.providers.openrouter.apiKey.set, true, 'the key stays')
})

test('only the lists: the flat fields (provider, model, baseUrl, effort, apiKey, secrets.apiKey) are refused with the current shape in the hint', async () => {
  await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  const before = (await call('GET', '/v1/instance/ai')).json.settings
  assert.deepEqual(Object.keys(before).sort(), ['models', 'providers', 'purposes'], 'the settings hold the lists only')
  const cases: [Record<string, unknown>, string][] = [
    [{ provider: 'openai-compatible', baseUrl: URLS.custom, model: 'llama3.3:70b', apiKey: 'sk-flat-0123456789' }, 'provider'],
    [{ model: 'meta-llama/llama-4-text' }, 'model'],
    [{ baseUrl: URLS.openrouter }, 'baseUrl'],
    [{ effort: 'high' }, 'effort'],
    [{ apiKey: 'sk-flat-0123456789' }, 'apiKey'],
    [{ provider: 'none' }, 'provider'],
    [{ provider: 'openai', models: [] }, 'provider'],
  ]
  for (const [body, field] of cases) {
    const r = await call('PATCH', '/v1/instance/ai', { body })
    assert.equal(r.status, 422, `${JSON.stringify(body)}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_llm_settings')
    assert.equal(r.json.error.details.field, field, JSON.stringify(body))
    assert.match(r.json.error.hint, /"providers": \[\{ "id": "anthropic", "kind": "anthropic" \}\].*"secrets": \{ "anthropic": \{ "apiKey"/)
  }
  const flatSecret = await call('PATCH', '/v1/instance/ai', { body: { secrets: { apiKey: 'sk-flat-0123456789' } } })
  assert.equal(flatSecret.status, 422, flatSecret.text)
  assert.equal(flatSecret.json.error.details.field, 'secrets.apiKey')
  assert.match(flatSecret.json.error.hint, /per provider id/)
  assert.deepEqual((await call('GET', '/v1/instance/ai')).json.settings, before, 'nothing changed')
  // A stored row without the lists reads as no LLM.
  app.admin.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(META_KEY, JSON.stringify({
    settings: { provider: 'openai-compatible', model: 'anthropic/claude-sonnet-5-5', baseUrl: URLS.openrouter, effort: null },
    secrets: { apiKey: { value: encryptSecret(KEYS.openrouter), hint: 'sk-o…qrst', updatedAt: '2026-11-01T00:00:00.000Z' } },
    updatedAt: '2026-11-02T00:00:00.000Z', updatedBy: null,
  }))
  const g = (await call('GET', '/v1/instance/ai')).json
  assert.deepEqual([g.settings.providers, g.settings.models, g.effective.available], [[], [], false])
  assert.equal(agents(app).provider, null)
})

// ------------------------------------------------------------------------------------------------ env, permissions, MCP, doctor
test('the environment has no say: SEPARE_LLM_* and ANTHROPIC_API_KEY are ignored; Server admin › AI is the only source', async () => {
  await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  Object.assign(process.env, { SEPARE_LLM_PROVIDER: 'openai-compatible', SEPARE_LLM_BASE_URL: URLS.openai, SEPARE_LLM_MODEL: 'gpt-env', ANTHROPIC_API_KEY: 'sk-ant-env' })
  try {
    const g = (await call('GET', '/v1/instance/ai')).json
    assert.deepEqual([g.source, g.lockedByEnv, g.env], ['stored', undefined, undefined])
    assert.equal(g.effective.model, 'anthropic/claude-sonnet-5-5')
    assert.equal(agents(app).provider?.model, 'anthropic/claude-sonnet-5-5')
    assert.equal((await call('POST', '/v1/instance/ai/models', { body: { provider: 'openrouter' } })).status, 200, 'nothing is locked')
  } finally { for (const k of ['SEPARE_LLM_PROVIDER', 'SEPARE_LLM_BASE_URL', 'SEPARE_LLM_MODEL', 'ANTHROPIC_API_KEY']) delete process.env[k] }
})

test('permissions: the model list and the settings are for instance admins only (project admin, organization administrator, tokens refused); MCP', async () => {
  const pw = await hashPassword('member-password-1')
  app.admin.createUser({ email: 'orgadmin@ai.test', name: 'Org admin', passwordHash: pw, status: 'active' })
  const A = app.admin.project(pid)!.organizationId
  await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'orgadmin@ai.test', role: 'administrator' } })
  const orgAdmin = await h.login('orgadmin@ai.test', 'member-password-1')
  const projectAdmin = await h.member('padmin@ai.test', 'admin')
  const orgToken = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot', role: 'administrator' } })).json.secret as string
  const projectToken = await h.token(['admin'])
  const who = [
    { label: 'project admin', opts: { cookie: projectAdmin.cookie, csrf: projectAdmin.csrf } },
    { label: 'organization administrator', opts: { cookie: orgAdmin.cookie, csrf: orgAdmin.csrf } },
    { label: 'organization token', opts: { token: orgToken } },
    { label: 'project token', opts: { token: projectToken } },
  ]
  const routes = [['POST', '/v1/instance/ai/models', { provider: { kind: 'openrouter', baseUrl: URLS.openrouter }, secrets: { apiKey: KEYS.openrouter } }],
    ['PATCH', '/v1/instance/ai', allFour()], ['GET', '/v1/instance/ai'], ['POST', '/v1/instance/ai/test']] as const
  hits.length = 0
  for (const w of who) for (const [m, path, body] of routes) {
    const r = await call(m, path, { ...w.opts, body })
    assert.ok(r.status === 401 || r.status === 403, `${w.label} ${m} ${path}: ${r.status} ${r.text}`)
  }
  assert.equal(hits.length, 0, 'no provider was called for a refused caller')

  // MCP: an instance admin's agent token lists models and tests AI; the providers and their keys are Studio only
  // (TES-856: 403 studio_only, a dry run too); secrets stay out of the audit log.
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ai agent' } })).json.secret as string
  const names = ((await rpc(pat, 'tools/list')).result.tools as { name: string }[]).map((t) => t.name)
  for (const n of ['get_settings', 'update_settings', 'test_ai', 'list_ai_models']) assert.ok(names.includes(n), n)
  assert.ok(!((await rpc(orgToken, 'tools/list')).result.tools as { name: string }[]).some((t) => t.name === 'list_ai_models'), 'organization tokens never get it')
  const listed = await tool(pat, 'list_ai_models', { provider: { kind: 'openrouter', baseUrl: URLS.openrouter }, secrets: { apiKey: KEYS.openrouter }, vision: true })
  assert.ok(listed.ok, JSON.stringify(listed.data))
  assert.deepEqual(listed.data.models.map((m: any) => m.id), ['anthropic/claude-sonnet-5-5'])
  assert.deepEqual([listed.data.page, listed.data.pageSize, listed.data.total, listed.data.pages], [1, 50, 1, 1], 'TES-715 (CON-3): the paging fields')
  const calledBefore = hits.length
  const dry = await tool(pat, 'update_settings', { scope: 'instance', section: 'ai', value: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }, { provider: 'claude', model: 'claude-sonnet-5-5' }], verify: true }, dryRun: true })
  const refused = await tool(pat, 'update_settings', { scope: 'instance', section: 'ai', value: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] }, confirm: true })
  for (const r of [dry, refused]) {
    assert.deepEqual([r.ok, r.data.code], [false, 'studio_only'], JSON.stringify(r.data))
    assert.match(r.data.details.url, /\/admin\/instance\/ai\/providers$/)
  }
  assert.equal(hits.length, calledBefore, 'no provider was called for the refused calls')
  // A person in the Studio saves them.
  const saved = await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal((await tool(pat, 'test_ai', {})).data.results[0].ok, true)
  const auditText = JSON.stringify(app.admin.db.prepare('SELECT * FROM audit_log').all())
  for (const k of Object.values(KEYS)) assert.ok(!auditText.includes(k), 'secrets stay out of the MCP audit log')
})

test('doctor (TES-339): reports the provider saved in Server admin › AI with masked secrets, checks each key with its model list', async () => {
  const none = await runDoctor({ app, where: 'server', only: ['ai'] })
  assert.equal(none.checks[0].status, 'skip')
  assert.match(none.checks[0].hint!, /Server admin › AI/)
  await call('PATCH', '/v1/instance/ai', { body: { ...allFour(), models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }, { provider: 'claude', model: null }] } })
  const ok = await runDoctor({ app, where: 'server', only: ['ai'] })
  const c = ok.checks[0]
  assert.equal(c.status, 'ok', JSON.stringify(c))
  assert.match(c.message, /^Server admin › AI: OpenRouter, anthropic\/claude-sonnet-5-5 \+ 1 fallback: 2 providers accepted their keys/)
  const text = JSON.stringify(ok)
  for (const k of Object.values(KEYS)) assert.ok(!text.includes(k), 'masked')
  assert.ok(text.includes('sk-o…qrst'), 'the last four characters identify the key')
  const off = await runDoctor({ app, where: 'server', only: ['ai'], offline: true })
  assert.equal(off.checks[0].status, 'skip')
  assert.match(off.checks[0].message, /not verified: offline/)
  // A rejected key fails the check.
  await call('PATCH', '/v1/instance/ai', { body: { secrets: { openrouter: { apiKey: 'sk-or-revoked-0123456789' } } } })
  const bad = await runDoctor({ app, where: 'server', only: ['ai'] })
  assert.equal(bad.checks[0].status, 'fail')
  assert.match(bad.checks[0].message, /OpenRouter: The provider rejected the API key/)
  assert.match(bad.checks[0].hint!, /Server admin › AI/)
  // TES-864: an organization's own connections are a line of their own; a refused key there is a warning.
  const org = app.identity.orgs.list()[0]
  const own = (apiKey: string) => call('PATCH', `/v1/organizations/${org.id}/ai`, { body: { providers: [{ id: 'openrouter', kind: 'openrouter', baseUrl: URLS.openrouter }], secrets: { openrouter: { apiKey } }, models: [{ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-5' }] } })
  const line = async () => (await runDoctor({ app, where: 'server', only: ['ai'] })).checks[1]
  const set = await own(KEYS.openrouter)
  assert.equal(set.status, 200, set.text)
  const good = await line()
  assert.equal(good.status, 'ok', JSON.stringify(good))
  assert.ok(good.message.startsWith(`Organization ${org.name}: OpenRouter, anthropic/claude-sonnet-5-5: the provider accepted the key`), good.message)
  await own('sk-or-revoked-0123456789')
  const refused = await line()
  assert.deepEqual([refused.status, /Organization settings › AI/.test(refused.hint!), JSON.stringify(refused).includes('revoked')], ['warn', true, false], JSON.stringify(refused))
  assert.equal((await call('DELETE', `/v1/organizations/${org.id}/ai`)).status, 200)
})

test('test connection: a reasoning model cut off at the test token limit still proves the key and the model work', async () => {
  const body = { providers: [{ id: 'openrouter', kind: 'openrouter', baseUrl: URLS.openrouter }], secrets: { openrouter: { apiKey: KEYS.openrouter } }, models: [{ provider: 'openrouter', model: 'reasoning/thinks-too-long' }] }
  const r = await call('PATCH', '/v1/instance/ai', { body: { ...body, dryRun: true, verify: true } })
  assert.equal(r.status, 200, r.text)
  const sent = lastHit('/openrouter/api/v1/chat/completions')
  assert.equal(sent.body.max_tokens, 1024, 'room for a model that reasons before it answers')
})

test('a model list cut off while it is read is a 422 with a hint, not a server error', async () => {
  const { listModels } = await import('../src/ai/models.ts')
  // Headers arrive, then the body fails (a timeout or a dropped connection while the body is read).
  const cut = async () => new Response(new ReadableStream({ start(c) { c.error(new Error('aborted')) } }), { status: 200 })
  await assert.rejects(listModels({ kind: 'openai', baseUrl: 'https://models.example.com/v1', apiKey: 'k' }, { fetch: cut, fresh: true }), (e: any) => {
    assert.equal(e.status, 422)
    assert.equal(e.code, 'llm_models_unavailable')
    assert.match(e.message, /did not finish its answer: aborted/)
    assert.ok(e.hint)
    return true
  })
})
