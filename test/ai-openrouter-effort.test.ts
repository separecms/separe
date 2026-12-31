// TES-932: the reasoning effort of a chat request (a persona's, or low after a cut-off answer) through OpenRouter. It
// goes out as `reasoning: { effort }`, and only to a model that OpenRouter's public list says takes that effort and
// reasons by default: elsewhere it would be refused or switch reasoning on. A mock OpenRouter, no real model.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { currentProvider } from '../src/ai/instance.ts'
import { clearModelCache } from '../src/ai/models.ts'

const MODELS = [
  { id: 'acme/thinker', reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['high', 'medium', 'low', 'none'], default_effort: 'medium' } },
  { id: 'acme/always', reasoning: { mandatory: true, supported_efforts: null } },
  { id: 'acme/no-low', reasoning: { mandatory: true, supported_efforts: ['xhigh', 'high'], default_effort: 'high' } },
  { id: 'acme/off-by-default', reasoning: { mandatory: false, default_enabled: false, supported_efforts: ['high', 'low'], default_effort: 'high' } },
  { id: 'acme/no-choice', reasoning: { mandatory: true } },
  { id: 'acme/plain' },
]
let lists = 0, listDown = false, listKey: string | undefined
const chats: any[] = []
const mock = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    if (req.url === '/api/v1/models') {
      lists++; listKey = req.headers.authorization
      res.writeHead(listDown ? 500 : 200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: MODELS }))
    }
    if (req.url === '/api/v1/key') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":{}}') }
    chats.push(JSON.parse(raw))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
})
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
const HOST = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/api/v1`
const h = await securityHarness()
after(() => { h.cleanup(); mock.close() })

const use = async (model: string, provider: Record<string, unknown> = { kind: 'openrouter' }) => {
  const r = await h.call('PATCH', '/v1/instance/ai', { body: { providers: [{ id: 'main', baseUrl: HOST, ...provider }], models: [{ provider: 'main', model }], secrets: { main: { apiKey: 'sk-or-mock-0123456789' } } } })
  assert.equal(r.status, 200, r.text)
  clearModelCache()
  lists = 0; chats.length = 0
}
/** One chat request with this effort; what was sent as `reasoning`. */
const ask = async (effort?: 'low' | 'medium' | 'high') => {
  for await (const _ of currentProvider(h.app)!.chat!({ system: [{ text: 's' }], messages: [{ role: 'user', content: 'q' }], ...(effort ? { effort } : {}) })) { /* until done */ }
  return chats.at(-1).reasoning
}

test('a model that reasons and takes the effort gets it; the list is read once, without the key, and only when there is an effort', async () => {
  await use('acme/thinker')
  assert.equal(await ask(), undefined)
  assert.equal(lists, 0)
  assert.deepEqual(await ask('low'), { effort: 'low' })
  assert.deepEqual(await ask('high'), { effort: 'high' })
  assert.deepEqual([lists, listKey], [1, undefined])
  await use('acme/thinker:nitro')
  assert.deepEqual(await ask('low'), { effort: 'low' }, 'a variant has the efforts of its model')
  await use('acme/always')
  assert.deepEqual(await ask('medium'), { effort: 'medium' }, 'supported_efforts null: every level')
})

test('any other model gets none: the effort is not one of its own, it does not reason by default, or the list does not say', async () => {
  for (const model of ['acme/no-low', 'acme/off-by-default', 'acme/no-choice', 'acme/plain', 'acme/unlisted']) {
    await use(model)
    assert.equal(await ask('low'), undefined, model)
    assert.equal(chats.length, 1, 'the request goes out as before')
  }
  await use('acme/thinker')
  listDown = true
  try { assert.equal(await ask('low'), undefined, 'the list cannot be read') } finally { listDown = false }
})

test('other OpenAI-compatible connections never get it: a strict server refuses an unknown parameter', async () => {
  await use('acme/thinker', { kind: 'openai-compatible' })
  assert.equal(await ask('low'), undefined)
  assert.equal(lists, 0)
})

test('the model list shows the efforts of a model that reasons by default', async () => {
  await use('acme/thinker')
  const r = await h.call('POST', '/v1/instance/ai/models', { body: { provider: 'main' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(Object.fromEntries(r.json.models.map((m: any) => [m.id, m.efforts])), {
    'acme/thinker': ['high', 'medium', 'low'], 'acme/always': ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'], 'acme/no-low': ['xhigh', 'high'],
    'acme/off-by-default': undefined, 'acme/no-choice': undefined, 'acme/plain': undefined,
  })
})
