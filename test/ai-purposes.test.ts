// TES-520: a model chain per purpose (Server admin › AI › Use for), against one local mock HTTP server (no network):
//  - storing `purposes` next to the default chain, its validation (unknown purpose, unknown connection, empty list,
//    duplicates) and null clearing one purpose; the denial for anyone but an instance admin;
//  - the resolution order of providerFor: the project's own models, else the purpose's chain, else the default chain;
//  - translation jobs (the AI provider) and the Studio assistant calling the model of their purpose, agent actions the
//    default model, and the AI log recording the feature;
//  - Test connection covering the purpose chains; MCP get_settings / update_settings { scope: "instance", section: "ai" }.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { translation } from '../src/i18n/translation/index.ts'
import type { LlmRequest } from '../src/ai/provider.ts'
import { aiProvider, aiStatus, providerFor } from '../src/ai/access.ts'
import { AI_PURPOSES } from '../src/ai/instance.ts'
import { listAiCalls } from '../src/ai/log.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

// The mock answers every model; "broken/model" fails. It records the model of every completion.
const hits: string[] = []
const llm = createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const path = String(req.url)
    const body = raw ? JSON.parse(raw) : null
    const send = (status: number, v: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)) }
    if (!path.endsWith('/chat/completions')) return send(404, { error: { message: `no route ${path}` } })
    try {
    hits.push(String(body.model))
    if (body.model === 'broken/model') return send(400, { error: { message: 'no such model' } })
    if (body.stream) { // the assistant's chat
      res.setHeader('content-type', 'text/event-stream')
      const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      return res.end(chunk({ role: 'assistant', content: `Hello from ${body.model}.` }, 'stop') + `data: ${JSON.stringify({ model: body.model, choices: [], usage: { prompt_tokens: 20, completion_tokens: 5 } })}\n\n` + 'data: [DONE]\n\n')
    }
    const system = String(body.messages?.[0]?.content ?? '')
    const content = body.messages?.at(-1)?.content
    const user = Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? '').join('') : String(content ?? '')
    let out: unknown = { answer: `Hi from ${body.model}`, text: 'ok' }
    if (/professional translator/.test(system)) {
      const strings = (JSON.parse(user.slice(user.indexOf('{'))) as { strings: string[] }).strings
      out = { translations: strings.map((s) => `[${body.model}] ${s}`) }
    }
    send(200, { model: body.model, choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 6 } })
    } catch (e) { send(500, { error: { message: `mock failed: ${(e as Error).message}` } }) }
  })
})
await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()))
const BASE = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`

const h = await securityHarness()
const { app, call, pid, member, token } = h
agents(app).resetProvider()
after(() => { agents(app).resetProvider(); h.cleanup(); llm.close() })
const AI = '/v1/instance/ai'
const PAI = `/v1/projects/${pid}/ai`
const owner = () => app.identity.access({ kind: 'user', user: app.admin.listUsers().find((u) => u.isInstanceAdmin)! }, pid)
const ASK: LlmRequest = { system: 's', input: 'i', jsonSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
/** MCP as an instance admin's agent token (or `opts.token`). */
const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'purposes agent' } })).json.secret as string
const mcp = async (name: string, args: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token: pat, ...opts, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { error: !!r.json.result?.isError, json, text }
}

const saved = await call('PATCH', AI, { body: {
  providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: BASE }, { id: 'second', kind: 'openai-compatible', baseUrl: BASE }],
  models: [{ provider: 'main', model: 'default-model' }],
} })
assert.equal(saved.status, 200, saved.text)
assert.equal((await call('PATCH', PAI, { body: { enabled: true } })).status, 200)
assert.equal((await call('PUT', `${PAI}/agents/assistant`, { body: { enabled: true } })).status, 200) // TES-551: the assistant agent

test('purposes are stored next to the default chain; null clears one; the view says what each purpose uses', async () => {
  const before = await call('GET', AI)
  assert.deepEqual(before.json.purposes.map((p: any) => p.id), [...AI_PURPOSES])
  assert.deepEqual(before.json.settings.purposes, {})
  assert.deepEqual(Object.values(before.json.effective.purposes).map((p: any) => p.source), AI_PURPOSES.map(() => 'default'))

  const dry = await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'translate-model' }] }, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.preview.settings.purposes.translation[0].model, 'translate-model')
  assert.deepEqual(dry.json.settings.purposes, {}) // nothing saved

  const put = await call('PATCH', AI, { body: { purposes: {
    translation: [{ provider: 'second', model: 'translate-model', priceInput: 1, priceOutput: 2 }, { provider: 'main', model: 'default-model' }],
    assistant: [{ provider: 'main', model: 'assistant-model', vision: true }],
  } } })
  assert.equal(put.status, 200, put.text)
  assert.deepEqual(put.json.settings.purposes.translation.map((m: any) => [m.provider, m.model, m.priceInput]), [['second', 'translate-model', 1], ['main', 'default-model', null]])
  assert.deepEqual(put.json.settings.models.map((m: any) => m.model), ['default-model']) // the default chain is untouched
  assert.deepEqual(put.json.effective.purposes.translation.chain.map((e: any) => [e.role, e.model]), [['main', 'translate-model'], ['fallback', 'default-model']])
  assert.equal(put.json.effective.purposes.assistant.source, 'purpose')
  assert.equal(put.json.effective.purposes.assistant.chain[0].vision, true)

  // A patch that names one purpose leaves the other; null clears one.
  const one = await call('PATCH', AI, { body: { purposes: { assistant: null } } })
  assert.equal(one.status, 200, one.text)
  assert.deepEqual(Object.keys(one.json.settings.purposes), ['translation'])
  assert.equal(one.json.effective.purposes.assistant.source, 'default')
  assert.deepEqual(one.json.effective.purposes.assistant.chain.map((e: any) => e.model), ['default-model'])
  // The activity log names the chains, never a key.
  const audit = app.admin.db.prepare("SELECT details FROM audit_log WHERE action = 'instance.ai_updated' ORDER BY ts DESC, id DESC LIMIT 1").get() as { details: string }
  assert.deepEqual(JSON.parse(audit.details).purposes, { translation: ['second:translate-model', 'main:default-model'] })
  assert.equal((await call('PATCH', AI, { body: { purposes: { assistant: [{ provider: 'main', model: 'assistant-model' }] } } })).status, 200)
})

test('validation: unknown purpose, unknown connection, empty list, duplicates, not an object: 422 with a hint', async () => {
  const bad = async (purposes: unknown, field: string, hint: RegExp) => {
    const r = await call('PATCH', AI, { body: { purposes } })
    assert.equal(r.status, 422, r.text)
    assert.equal(r.json.error.code, 'invalid_llm_settings')
    assert.equal(r.json.error.details.field, field)
    assert.match(r.json.error.hint, hint)
  }
  await bad({ seo: [{ provider: 'main', model: 'x' }] }, 'purposes.seo', /Purposes: assistant, translation/)
  await bad({ translation: [{ provider: 'gone', model: 'x' }] }, 'purposes.translation[0].provider', /names the id of a provider/)
  await bad({ translation: [] }, 'purposes.translation', /null/)
  await bad({ translation: 'default-model' }, 'purposes.translation', /Purposes:/)
  await bad({ assistant: [{ provider: 'main', model: 'a' }, { provider: 'main', model: 'a' }] }, 'purposes.assistant[1]', /./)
  await bad({ assistant: [{ provider: 'main', model: 'a', temperature: 1 }] }, 'purposes.assistant[0].temperature', /Model fields/)
  await bad([], 'purposes', /Purposes:/)
  // A custom endpoint needs a model id in a purpose too.
  const noModel = await call('PATCH', AI, { body: { purposes: { assistant: [{ provider: 'main' }] } } })
  assert.equal(noModel.status, 422, noModel.text)
  assert.deepEqual(noModel.json.error.details.missing, ['purposes.assistant[0].model'])
  // Nothing of the above was saved.
  assert.deepEqual(Object.keys((await call('GET', AI)).json.settings.purposes).sort(), ['assistant', 'translation'])
})

test('denied: only an instance admin reads or changes the purposes', async () => {
  const admin = await member('admin@purposes.test', 'admin')
  const as = { cookie: admin.cookie, csrf: admin.csrf }
  const denied = (status: number) => assert.ok(status === 401 || status === 403, `status ${status}`)
  denied((await call('GET', AI, as)).status)
  denied((await call('PATCH', AI, { ...as, body: { purposes: { translation: null } } })).status)
  const tok = await token(['admin'])
  denied((await call('PATCH', AI, { token: tok, body: { purposes: { translation: null } } })).status)
  const viaMcp = await mcp('update_settings', { scope: 'instance', section: 'ai', value: { purposes: { translation: null } }, confirm: true }, { token: tok })
  assert.equal(viaMcp.error, true, viaMcp.text)
  assert.ok((await call('GET', AI)).json.settings.purposes.translation) // unchanged
})

test('resolution: the project\'s own models, else the purpose\'s chain, else the default chain', async () => {
  const model = (purpose?: 'assistant' | 'translation') => providerFor(app, pid, purpose)?.model
  assert.deepEqual([model(), model('assistant'), model('translation')], ['default-model', 'assistant-model', 'translate-model'])
  // What each feature gets: actions, automations and plugins the default chain.
  const a = owner()
  assert.deepEqual((['action', 'automation', 'plugin', 'assistant', 'translate'] as const).map((f) => aiStatus(app, a, f).model), ['default-model', 'default-model', 'default-model', 'assistant-model', 'translate-model'])
  // The project's own models win over every purpose.
  assert.equal((await call('PATCH', PAI, { body: { models: [{ provider: 'second', model: 'project-model' }] } })).status, 200)
  assert.deepEqual([model(), model('assistant'), model('translation')], ['project-model', 'project-model', 'project-model'])
  assert.equal((await call('PATCH', PAI, { body: { models: null } })).status, 200)
  // A purpose without a chain falls back to the default chain.
  assert.equal((await call('PATCH', AI, { body: { purposes: { assistant: null } } })).status, 200)
  assert.deepEqual([model('assistant'), model('translation')], ['default-model', 'translate-model'])
  assert.equal((await call('PATCH', AI, { body: { purposes: { assistant: [{ provider: 'main', model: 'assistant-model' }] } } })).status, 200)
  // A provider set in code replaces all of them.
  agents(app).setProvider({ name: 'code', model: 'code-model', complete: async () => { throw new Error('unused') } })
  try { assert.deepEqual([model(), model('translation')], ['code-model', 'code-model']) } finally { agents(app).resetProvider() }
})

test('translation jobs use the translation chain (with its fallback), actions the default chain; the AI log records the feature', async () => {
  const T = `/v1/projects/${pid}/translation`
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }] }] } } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'n1', _type: 'note', title: { en: 'Hello' } } }, { create: { _id: 'n2', _type: 'note', title: { en: 'Bye' } } }] } })).status, 200)
  const settings = await call('GET', `${T}/settings`)
  assert.equal(settings.json.defaultProvider, 'llm') // AI is configured and on for the project
  hits.length = 0
  const job = await call('POST', `${T}/jobs`, { body: { ids: ['n1'], targetLocales: ['sk'] } })
  assert.equal(job.status, 201, job.text)
  assert.equal(job.json.provider, 'llm')
  await translation(app).idle()
  assert.deepEqual(hits, ['translate-model'])
  const d = app.content.getDocuments(app.dataset(app.project(pid), 'production'), ['drafts.n1'])[0] as any
  assert.equal(d.title.sk, '[translate-model] Hello')
  // An action asks the default chain.
  hits.length = 0
  await aiProvider(app, owner(), 'action').complete(ASK)
  assert.deepEqual(hits, ['default-model'])
  // The main translation model fails: its fallback answers.
  assert.equal((await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'broken/model' }, { provider: 'main', model: 'fallback-model' }] } } })).status, 200)
  hits.length = 0
  const again = await call('POST', `${T}/jobs`, { body: { ids: ['n2'], targetLocales: ['sk'] } })
  assert.equal(again.status, 201, again.text)
  await translation(app).idle()
  assert.deepEqual(hits, ['broken/model', 'fallback-model'])
  const calls = listAiCalls(app, { projectId: pid, feature: 'translate' }, { page: 1, pageSize: 10 }).calls as any[]
  assert.equal(calls.length, 2)
  assert.deepEqual([calls[0].feature, calls[0].modelRequested, calls[0].modelAnswered, calls[0].connectionId, calls[0].fallback], ['translate', 'broken/model', 'fallback-model', 'main', true])
  assert.deepEqual([calls[1].modelRequested, calls[1].connectionId], ['translate-model', 'second'])
  // TES-967: a purpose with one model that fails: the main models do not step in.
  assert.equal((await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'broken/model' }] } } })).status, 200)
  hits.length = 0
  await assert.rejects(aiProvider(app, owner(), 'translate').complete(ASK))
  assert.deepEqual([...new Set(hits)], ['broken/model'])
  assert.equal((await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'translate-model' }] } } })).status, 200)
})

test('the assistant chats with the assistant chain', async () => {
  hits.length = 0
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Hello' } })
  assert.equal(r.status, 200, r.text)
  assert.match(r.text, /Hello from assistant-model\./)
  assert.deepEqual(hits, ['assistant-model'])
  const logged = listAiCalls(app, { projectId: pid, feature: 'assistant' }, { page: 1, pageSize: 5 }).calls as any[]
  assert.deepEqual([logged[0].feature, logged[0].modelAnswered], ['assistant', 'assistant-model'])
  assert.equal((await call('GET', `/p/${pid}/v1/ai/assistant`)).json.model ?? 'assistant-model', 'assistant-model')
})

test('Test connection covers the purpose chains; a failing purpose main model is llm_test_failed', async () => {
  hits.length = 0
  const ok = await call('POST', `${AI}/test`)
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.ok, true)
  assert.deepEqual(ok.json.results.map((x: any) => x.model), ['default-model'])
  assert.deepEqual(Object.keys(ok.json.purposes).sort(), ['assistant', 'translation'])
  assert.deepEqual(ok.json.purposes.translation.results.map((x: any) => [x.model, x.ok, x.providerId]), [['translate-model', true, 'second']])
  assert.match(ok.json.summary, /Translation: translate-model answered/)
  assert.deepEqual([...hits].sort(), ['assistant-model', 'default-model', 'translate-model'])
  // Saving with verify tests the purpose chains too, and saves nothing when one fails.
  const bad = await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'broken/model' }] }, verify: true } })
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.code, 'llm_test_failed')
  assert.equal(bad.json.error.details.purpose, 'translation')
  assert.match(bad.json.error.message, /translation/)
  assert.equal((await call('GET', AI)).json.settings.purposes.translation[0].model, 'translate-model')
  // A failing fallback of a purpose is reported, not an error.
  assert.equal((await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'translate-model' }, { provider: 'main', model: 'broken/model' }] } } })).status, 200)
  const partial = await call('POST', `${AI}/test`)
  assert.equal(partial.status, 200, partial.text)
  assert.equal(partial.json.ok, false)
  assert.deepEqual(partial.json.purposes.translation.results.map((x: any) => x.ok), [true, false])
  // MCP: test_ai with scope instance returns the same shape.
  const viaMcp = await mcp('test_ai', { scope: 'instance' })
  assert.equal(viaMcp.error, false, viaMcp.text)
  assert.ok(viaMcp.json.purposes.assistant)
})

test('MCP: get_settings { scope: "instance", section: "ai" } reads the purposes; changing them is Studio only', async () => {
  const about = await mcp('get_settings', { scope: 'instance', section: 'ai', about: true })
  assert.equal(about.error, false, about.text)
  assert.match(about.json.sections.ai.about, /purposes/)
  const read = await mcp('get_settings', { scope: 'instance', section: 'ai' })
  assert.equal(read.json.settings.purposes.assistant[0].model, 'assistant-model')
  // TES-856: the AI providers are Studio only; an agent hears studio_only with the Studio address.
  const refused = await mcp('update_settings', { scope: 'instance', section: 'ai', value: { purposes: { translation: null } }, confirm: true })
  assert.equal(refused.error, true)
  assert.equal(refused.json.error.code, 'studio_only', refused.text)
  assert.match(refused.json.error.details.url, /\/admin\/instance\/ai\/providers$/)
  assert.deepEqual(Object.keys((await call('GET', AI)).json.settings.purposes).sort(), ['assistant', 'translation'], 'nothing changed')
  // A person in the Studio changes them; an unknown purpose names the known ones.
  const unknown = await call('PATCH', AI, { body: { purposes: { chat: null } } })
  assert.equal(unknown.status, 422, unknown.text)
  assert.match(unknown.text, /invalid_llm_settings/)
  assert.match(unknown.text, /Purposes: assistant, translation/)
  const up = await call('PATCH', AI, { body: { purposes: { translation: null } } })
  assert.equal(up.status, 200, up.text)
  assert.deepEqual(Object.keys((await call('GET', AI)).json.settings.purposes), ['assistant'])
})

test('removing a connection drops the purpose entries that used it; turning AI off clears the purposes', async () => {
  assert.equal((await call('PATCH', AI, { body: { purposes: { translation: [{ provider: 'second', model: 'translate-model' }, { provider: 'main', model: 'default-model' }], assistant: [{ provider: 'second', model: 'assistant-model' }] } } })).status, 200)
  const r = await call('PATCH', AI, { body: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: BASE }] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.settings.purposes, { translation: [{ provider: 'main', model: 'default-model', vision: null, visionDetected: null, priceInput: null, priceOutput: null }] })
  assert.equal(r.json.effective.purposes.assistant.source, 'default')
  const off = await call('PATCH', AI, { body: { providers: [] } })
  assert.equal(off.status, 200, off.text)
  assert.deepEqual(off.json.settings.purposes, {})
  assert.equal(providerFor(app, pid, 'translation'), null)
})
