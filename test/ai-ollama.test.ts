// TES-943: Ollama and Ollama Cloud in Server admin › AI and at an organization, against one stand-in HTTP server (no
// network): the model list without models that cannot chat, the key check, Test connection in plain words (tools,
// structured output, context, and the setting to change), the errors people meet (402, 400, 404), what goes over the wire
// (the JSON schema in the prompt), no cost for a local model, and that a custom connection to Ollama stays as it was.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
process.env.NODE_ENV = 'test'
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { clearModelCache, listedContextLength } from '../src/ai/models.ts'
import { contextCheck, ollamaBaseUrl, runsInCloud } from '../src/ai/ollama.ts'
import { currentProvider } from '../src/ai/instance.ts'
import { ChainProvider } from '../src/ai/provider.ts'

const KEY = 'ollama-key-good-0123456789'
interface Model { capabilities: string[]; max: number; numCtx?: number; running?: number; tools?: 'refuse' | 'ignore'; json?: 'prose' | 'other'; error?: [number, string] }
const LOCAL: Record<string, Model> = {
  'qwen3:8b': { capabilities: ['completion', 'tools'], max: 262_144, running: 4096 },
  'qwen3-64k:latest': { capabilities: ['completion', 'tools', 'vision'], max: 262_144, numCtx: 64_000, running: 64_000 },
  'tiny:1b': { capabilities: ['completion'], max: 8192, running: 4096, tools: 'refuse' },
  'chatty:7b': { capabilities: ['completion', 'tools'], max: 131_072, running: 131_072, tools: 'ignore', json: 'other' },
  'prose:7b': { capabilities: ['completion', 'tools'], max: 131_072, running: 131_072, json: 'prose' },
  'nomic-embed-text:latest': { capabilities: ['embedding'], max: 2048 },
}
const CLOUD: Record<string, Model> = {
  'gemma4:31b': { capabilities: ['completion', 'tools', 'vision'], max: 262_144 },
  'poor:1t': { capabilities: ['completion', 'tools'], max: 262_144, error: [402, 'this model requires a subscription, upgrade for access'] },
  'judge:9b': { capabilities: ['completion'], max: 32_000, error: [400, 'this model only supports the systemone endpoint'] },
  clef: { capabilities: [], max: 32_000 },
}
const hits: { path: string; auth: string; body: any }[] = []
let credit = 12.5
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const cloud = String(req.url).startsWith('/cloud/')
    const path = String(req.url).replace(/^\/cloud/, '')
    const body = raw ? JSON.parse(raw) : null
    const auth = String(req.headers.authorization ?? '')
    hits.push({ path: String(req.url), auth, body })
    const models = cloud ? CLOUD : LOCAL
    const send = (status: number, v: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)) }
    if (path === '/api/tags') return send(200, { models: Object.keys(models).map((name) => ({ name, model: name })) }) // public on the cloud too
    if (cloud && auth !== `Bearer ${KEY}`) return send(401, { error: 'unauthorized' })
    if (path === '/api/balance' && cloud) return send(200, { included: { balance_usd: credit, allowance_usd: 100 }, purchased: { balance_usd: 0 } })
    if (path === '/api/show') { const m = models[body.model]; return m ? send(200, { capabilities: m.capabilities, model_info: { 'general.architecture': 'x', 'x.context_length': m.max }, ...(m.numCtx ? { parameters: `temperature 0.7\nnum_ctx                        ${m.numCtx}` } : {}) }) : send(404, { error: 'model not found' }) }
    if (path === '/api/ps' && !cloud) return send(200, { models: Object.entries(LOCAL).filter(([, m]) => m.running).map(([name, m]) => ({ name, model: name, context_length: m.running })) })
    if (path !== '/v1/chat/completions') return send(404, { error: 'not found' })
    const m = models[body.model]
    if (!m) return send(404, { error: { message: `model '${body.model}' not found`, type: 'not_found_error' } })
    if (m.error) return send(m.error[0], { error: { message: m.error[1], type: 'api_error' } })
    if (body.tools) {
      if (m.tools === 'refuse') return send(400, { error: { message: `registry.ollama.ai/library/${body.model} does not support tools`, type: 'invalid_request_error' } })
      res.setHeader('content-type', 'text/event-stream')
      const delta = m.tools === 'ignore' ? { content: 'Ready!' } : { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'report_ready', arguments: '{"ready":true}' } }] }
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ delta: {}, finish_reason: m.tools === 'ignore' ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 5, completion_tokens: 5 } })}\n\n`)
      return res.end('data: [DONE]\n\n')
    }
    const content = m.json === 'prose' ? 'I am a model, how nice.' : m.json === 'other' ? '{"greeting":"hi"}' : JSON.stringify({ answer: `Hello, I am ${body.model}` })
    send(200, { model: body.model, choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const ROOT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const h = await securityHarness({ publicUrl: 'http://localhost:4498' })
const { app, call } = h
after(() => { server.close(); h.cleanup() })
beforeEach(async () => { hits.length = 0; credit = 12.5; clearModelCache(); await call('DELETE', '/v1/instance/ai') })

const local = { id: 'ollama', kind: 'ollama', baseUrl: `${ROOT}/v1` }
const cloud = { id: 'ollama-cloud', kind: 'ollama-cloud', baseUrl: `${ROOT}/cloud/v1` }
const secrets = { 'ollama-cloud': { apiKey: KEY } }
const list = (provider: unknown, apiKey?: string) => call('POST', '/v1/instance/ai/models', { body: { provider, ...(apiKey ? { secrets: { apiKey } } : {}) } })
const verify = (provider: any, model: string) => call('PATCH', '/v1/instance/ai', { body: { providers: [provider], models: [{ provider: provider.id, model }], ...(provider.kind === 'ollama-cloud' ? { secrets } : {}), dryRun: true, verify: true } })
const checksOf = (r: any) => Object.fromEntries(r.json.verify.results[0].checks.map((c: any) => [c.id, c]))

test('the addresses are filled in, and an address typed without /v1 works', async () => {
  const kinds = (await call('GET', '/v1/instance/ai')).json.providers
  assert.deepEqual(kinds.filter((k: any) => k.id.startsWith('ollama')).map((k: any) => [k.id, k.label, k.needsKey, k.needsBaseUrl, k.defaultBaseUrl]), [
    ['ollama', 'Ollama', false, false, 'http://localhost:11434/v1'], ['ollama-cloud', 'Ollama Cloud', true, false, 'https://ollama.com/v1']])
  for (const [typed, want] of [['http://gpu:11434', 'http://gpu:11434/v1'], ['http://gpu:11434/', 'http://gpu:11434/v1'], ['http://gpu:11434/api', 'http://gpu:11434/v1'], ['http://gpu:11434/v1', 'http://gpu:11434/v1'], ['https://x.test/ollama/v1', 'https://x.test/ollama/v1']]) assert.equal(ollamaBaseUrl(typed), want)
  const r = await call('PATCH', '/v1/instance/ai', { body: { providers: [{ kind: 'ollama', baseUrl: ROOT }], models: [{ model: 'qwen3:8b' }] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.settings.providers[0].id, r.json.settings.providers[0].baseUrl], ['ollama', `${ROOT}/v1`])
})

test('local model list: what each model can do and the context it runs with; embedding models are left out', async () => {
  const r = await list(local)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.models.map((m: any) => [m.id, m.tools, m.vision, m.contextLength]), [
    ['chatty:7b', true, false, 131_072], ['prose:7b', true, false, 131_072], ['qwen3-64k:latest', true, true, 64_000], ['qwen3:8b', true, false, 4096], ['tiny:1b', false, false, 4096]])
  assert.match(r.json.note, /1 model that cannot chat is left out/)
  assert.equal(r.json.keyChecked, false)
})

test('nothing runs at the address: a clear answer with what to do, not an internal error', async () => {
  const free = createServer(); await new Promise<void>((r) => free.listen(0, '127.0.0.1', r)); const { port } = free.address() as AddressInfo; await new Promise((r) => free.close(r))
  for (const host of ['127.0.0.1', 'localhost']) { // localhost: ::1 and 127.0.0.1 both refuse
    const r = await list({ ...local, baseUrl: `http://${host}:${port}/v1` })
    assert.deepEqual([r.status, r.json.error?.code], [422, 'llm_models_unavailable'], r.text)
    assert.match(r.json.error.message, /is not reachable: .*ECONNREFUSED/)
    assert.match(r.json.error.hint, /^Start Ollama and check the address/)
  }
})

test('cloud: the key is checked for free, decision models are left out, an empty account is said', async () => {
  const none = await list(cloud)
  assert.equal(none.status, 422)
  assert.match(none.json.error.message, /needs an API key/)
  const bad = await list(cloud, 'wrong-key-0123456789')
  assert.equal(bad.status, 422, 'the model list is public, so the balance proves the key')
  assert.equal(bad.json.error.details.status, 401)
  const ok = await list(cloud, KEY)
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.keyChecked, true)
  assert.deepEqual(ok.json.models.map((m: any) => [m.id, m.contextLength]), [['gemma4:31b', 262_144], ['judge:9b', 32_000], ['poor:1t', 262_144]])
  assert.doesNotMatch(ok.json.note, /credit/)
  credit = 0; clearModelCache()
  assert.match((await list(cloud, KEY)).json.note, /no credit left/)
})

test('test connection, local: a small context names the exact setting; a model set up for 64k passes everything', async () => {
  const small = checksOf(await verify(local, 'qwen3:8b'))
  assert.deepEqual([small.structured.status, small.tools.status, small.context.status], ['ok', 'ok', 'warn'])
  assert.match(small.context.message, /4,096 tokens.*need 64,000/)
  for (const part of ['OLLAMA_CONTEXT_LENGTH=64000 ollama serve', 'PARAMETER num_ctx 64000', 'FROM qwen3:8b', 'ollama create qwen3-8b-64k']) assert.ok(small.context.fix.includes(part), part)
  assert.equal(listedContextLength('qwen3:8b'), 4096, 'the assistant compacts for the context it really has')
  const good = checksOf(await verify(local, 'qwen3-64k:latest'))
  assert.deepEqual([good.structured.status, good.tools.status, good.context.status], ['ok', 'ok', 'ok'])
})

test('test connection, local: no tools, a model that is too small, JSON of another shape, no JSON, not downloaded, not running', async () => {
  const tiny = await verify(local, 'tiny:1b')
  assert.equal(tiny.status, 200, 'the connection works for AI actions')
  assert.match(checksOf(tiny).tools.message, /Does not support tools/)
  assert.match(checksOf(tiny).context.message, /at most 8,192 tokens/)
  const chatty = checksOf(await verify(local, 'chatty:7b'))
  assert.match(chatty.tools.message, /Does not call tools/)
  assert.deepEqual([chatty.structured.status, chatty.context.status], ['warn', 'ok'])
  const prose = await verify(local, 'prose:7b')
  assert.equal(prose.status, 422)
  assert.match(prose.json.error.hint, /not with the JSON Separe asked for/)
  const missing = await verify(local, 'nope:1b')
  assert.match(missing.json.error.hint, /ollama pull nope:1b/)
  const off = await verify({ ...local, baseUrl: 'http://127.0.0.1:9/v1' }, 'qwen3:8b')
  assert.equal(off.json.error.details.code, 'agent_provider_unreachable')
  assert.match(off.json.error.hint, /Start Ollama.*host\.docker\.internal/)
})

test('test connection, cloud: works, no credit (402), a model that refuses chat (400), a wrong key', async () => {
  const ok = await verify(cloud, 'gemma4:31b')
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(Object.values(checksOf(ok)).map((c: any) => c.status), ['ok', 'ok', 'ok'])
  const poor = await verify(cloud, 'poor:1t')
  assert.equal(poor.json.error.details.code, 'agent_provider_no_credit')
  assert.match(poor.json.error.hint, /The key is right.*no credit/)
  assert.match((await verify(cloud, 'judge:9b')).json.error.hint, /refused to chat.*Decision models/)
  const key = await call('PATCH', '/v1/instance/ai', { body: { providers: [cloud], models: [{ provider: cloud.id, model: 'gemma4:31b' }], secrets: { [cloud.id]: { apiKey: 'wrong-0123456789' } }, dryRun: true, verify: true } })
  assert.match(key.json.error.hint, /ollama\.com\/settings\/keys/)
})

test('over the wire: the JSON schema is in the prompt; local also sends response_format, the cloud does not enforce one', async () => {
  await verify(local, 'qwen3:8b')
  await verify(cloud, 'gemma4:31b')
  const chat = (p: string) => hits.find((x) => x.path === p && !x.body.tools)!
  for (const p of ['/v1/chat/completions', '/cloud/v1/chat/completions']) assert.match(chat(p).body.messages[0].content, /JSON Schema.*"answer"/s)
  assert.equal(chat('/v1/chat/completions').body.response_format.type, 'json_schema')
  assert.equal('response_format' in chat('/cloud/v1/chat/completions').body, false)
  assert.equal(chat('/v1/chat/completions').auth, '')
  assert.equal(chat('/cloud/v1/chat/completions').auth, `Bearer ${KEY}`)
  assert.equal(runsInCloud('ollama', 'gemma4:cloud'), true)
  assert.equal(runsInCloud('ollama', 'gemma4'), false)
})

test('saved: images from Ollama, a local model costs nothing, a cloud model has no known price', async () => {
  const r = await call('PATCH', '/v1/instance/ai', { body: { providers: [local, cloud], secrets, models: [{ provider: 'ollama', model: 'qwen3-64k:latest' }, { provider: cloud.id, model: 'gemma4:31b' }, { provider: 'ollama', model: 'qwen3:8b', priceInput: 1 }] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.effective.chain.map((e: any) => [e.provider, e.vision, e.cost]), [['ollama', true, 'free'], ['ollama-cloud', true, null], ['ollama', false, 'price']])
  const p = currentProvider(app) as ChainProvider
  const out = await p.complete({ system: 's', input: 'i', jsonSchema: { type: 'object' } })
  assert.equal(out.usage?.costUsd, 0)
  assert.equal((await call('POST', '/v1/instance/ai/test')).json.results[0].checks.length, 3)
})

test('a custom connection that points at Ollama keeps working as before', async () => {
  const r = await call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'custom', kind: 'openai-compatible', baseUrl: `${ROOT}/v1` }], models: [{ provider: 'custom', model: 'qwen3:8b' }], verify: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.verify.results[0].checks, undefined)
  assert.equal(hits.filter((x) => x.path.startsWith('/api/')).length, 0)
  assert.doesNotMatch(hits.find((x) => x.path === '/v1/chat/completions')!.body.messages[0].content, /JSON Schema/)
})

test('addresses: link-local is refused for Ollama too', async () => {
  const r = await call('PATCH', '/v1/instance/ai', { body: { providers: [{ kind: 'ollama', baseUrl: 'http://169.254.169.254' }], models: [{ model: 'x' }] } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.code, 'invalid_llm_settings')
})

test('the words for a context nobody could read', () => {
  assert.equal(contextCheck('ollama', 'x', null, 131_072).status, 'unknown')
  assert.match(contextCheck('ollama', 'x', null, null).message, /ollama ps/)
  assert.equal(contextCheck('ollama', 'x:cloud', null, null).fix, undefined)
})
