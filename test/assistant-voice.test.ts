// TES-1000: speaking to the assistant: a recording becomes text and nothing else. The limits by content (length, size,
// format), who may (a person signed in with AI; not a token, not anonymous), the AI switch, the budget, a model that
// cannot, what the AI log keeps (never the words), status.voice, and the instance scope. The provider is mocked.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { LlmProvider, TranscribeRequest } from '../src/ai/provider.ts'
import { getAiCallBody, listAiCalls } from '../src/ai/log.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { SepareError } from '../src/lib/errors.ts'
import { probeMedia } from '../src/media/probe.ts'
import { setProjectModules } from '../src/modules.ts'
import { browserWebm, wav } from './recordings.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())

const SAID = 'Add a page about our opening hours.'
const seen: TranscribeRequest[] = []
let fail: SepareError | null = null
const speech = (): LlmProvider => ({ name: 'openai', model: 'gpt-5.5', transcriptionModel: 'whisper-1', canTranscribe: true, complete: async () => { throw new Error('not used') },
  async *chat() { throw new Error('not used') },
  transcribe: async (req) => { seen.push(req); if (fail) throw fail; return { text: ` ${SAID} `, language: 'english', duration: 2, model: 'whisper-1', provider: 'openai', segments: [], usage: { costUsd: 0.0002 } } } } as LlmProvider)
const mute = (): LlmProvider => ({ name: 'anthropic', model: 'claude', complete: async () => { throw new Error('not used') }, async *chat() { throw new Error('not used') } } as LlmProvider)

const PROJECT = `/p/${pid}/v1/ai/assistant/production/transcribe`
const OUTSIDE = '/v1/ai/assistant/transcribe'
/** A multipart upload; the boundary is the form's. */
async function send(path: string, bytes: Uint8Array, who: CallOpts = {}, fields: Record<string, string> = {}, type = 'audio/webm') {
  const form = new FormData()
  form.set('file', new File([bytes as BlobPart], 'voice.webm', { type }))
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  const req = new Request('http://x/', { method: 'POST', body: form })
  const r = await call('POST', path, { ...who, headers: { ...who.headers, 'content-type': req.headers.get('content-type')! }, raw: new Uint8Array(await req.arrayBuffer()) } as never)
  return { ...r, code: r.json?.error?.code as string | undefined }
}
const log = () => listAiCalls(app, { projectId: pid }, { page: 1, pageSize: 50 }).calls
const setAi = (ai: Record<string, unknown>) => app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'], ...ai } } } as never)
let editor: Awaited<ReturnType<typeof h.member>>, viewer: Awaited<ReturnType<typeof h.member>>
before(async () => {
  agents(app).setProvider(speech())
  setAi({})
  setBuiltin(app, pid, 'assistant', { enabled: true })
  editor = await h.member('editor@voice.test', 'editor')
  viewer = await h.member('viewer@voice.test', 'viewer')
})

test('the length of a browser recording: clusters of unknown size, no Duration', () => {
  assert.equal(probeMedia(browserWebm(12), 'audio/webm').duration, 12)
  assert.equal(probeMedia(browserWebm(0), 'audio/webm').duration, undefined)
})

test('a recording becomes text: the answer is the only copy; the log keeps length, model, cost and purpose, never the words', async () => {
  const files = () => readdirSync(join(app.config.dataDir), { recursive: true }).filter((f) => !/\.db(-|$)/.test(String(f))).length
  const before = files()
  const r = await send(PROJECT, browserWebm(4), editor, { language: 'en' })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json, { text: SAID, language: 'en', seconds: 4 })
  assert.match(r.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual([seen.at(-1)!.mimeType, seen.at(-1)!.filename, seen.at(-1)!.language, seen.at(-1)!.durationHint], ['audio/webm', 'voice.webm', 'en', 4])
  assert.equal(files(), before)
  const row = log()[0]
  assert.deepEqual([row.feature, row.status, (row.details as any).purpose, row.costUsd], ['assistant', 'ok', 'voice', 0.0002])
  assert.equal(getAiCallBody(app, row.id), null)
  assert.ok(!JSON.stringify(row).includes('opening hours'))
})

test('a failed call is logged without a body too', async () => {
  fail = new SepareError(502, 'llm_error', 'The model answered 500')
  const r = await send(PROJECT, wav(2), editor)
  fail = null
  assert.equal(r.code, 'llm_error', r.text)
  assert.deepEqual([log()[0].status, getAiCallBody(app, log()[0].id)], ['error', null])
})

test('refused by content, not by the name or the declared type: length, size, format; nothing is sent', async () => {
  const n = seen.length
  const long = await send(PROJECT, wav(303), editor)
  assert.deepEqual([long.status, long.code, long.json.error.details.maxSeconds], [413, 'audio_too_long', 300])
  assert.equal((await send(PROJECT, browserWebm(400), editor)).code, 'audio_too_long')
  const large = await send(PROJECT, new Uint8Array(10 * 1024 * 1024 + 1), editor)
  assert.deepEqual([large.status, large.code], [413, 'payload_too_large'])
  assert.equal((await send(PROJECT, new Uint8Array(12 * 1024 * 1024), editor)).code, 'payload_too_large')
  for (const [name, bytes] of [['text', new TextEncoder().encode('hello there, not a sound')], ['png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], ['empty', new Uint8Array(0)], ['no length', browserWebm(0)]] as const) {
    const r = await send(PROJECT, bytes, editor)
    assert.deepEqual([r.status, r.code], name === 'empty' && r.status === 400 ? [400, r.code] : [415, 'unsupported_audio'], `${name}: ${r.text}`)
  }
  assert.equal((await send(PROJECT, wav(1), editor, { language: '<b>' })).code, 'bad_request')
  assert.equal(seen.length, n)
  assert.equal((await send(PROJECT, wav(300), editor)).status, 200, 'five minutes are fine')
})

test('who may: a person with AI here; anonymous, a role without AI, tokens and a missing CSRF token are refused', async () => {
  assert.equal((await send(PROJECT, wav(1), { anonymous: true })).status, 401)
  assert.equal((await send(OUTSIDE, wav(1), { anonymous: true })).status, 401)
  assert.equal((await send(PROJECT, wav(1), viewer)).status, 403)
  const token = await h.token(['content:read', 'content:write', 'ai:use'])
  assert.deepEqual([(await send(PROJECT, wav(1), { token })).status, (await send(PROJECT, wav(1), { token })).code], [403, 'human_required'])
  assert.equal((await send(OUTSIDE, wav(1), { token })).status, 403)
  assert.equal((await send(PROJECT, wav(1), { cookie: editor.cookie, csrf: '' })).status, 403)
})

test('AI off, the module off, the budget spent, a model that cannot: refused with their codes, and status.voice says the same', async () => {
  const status = async () => (await call('GET', `/p/${pid}/v1/ai/assistant/status`, editor)).json.voice
  assert.deepEqual(await status(), { available: true, maxSeconds: 300 })
  setAi({ enabled: false })
  assert.equal((await send(PROJECT, wav(1), editor)).code, 'ai_disabled')
  assert.equal((await status()).reason.code, 'ai_disabled')
  setAi({})
  setProjectModules(app, pid, { ai: false })
  assert.equal((await send(PROJECT, wav(1), editor)).code, 'module_disabled')
  setProjectModules(app, pid, { ai: null })
  setAi({ budget: { limitUsd: 0.01, period: 'month' } })
  const dear = await send(PROJECT, wav(280), editor) // about 0.028 USD
  assert.deepEqual([dear.status, dear.code], [402, 'ai_budget_exceeded'], dear.text)
  assert.deepEqual([log()[0].feature, log()[0].status, (log()[0].details as any).purpose], ['assistant', 'budget', 'voice'])
  setAi({})
  agents(app).setProvider(mute())
  const none = await send(PROJECT, wav(1), editor)
  assert.deepEqual([none.status, none.code], [409, 'transcription_unavailable'])
  assert.deepEqual([(await status()).available, (await status()).reason.code], [false, 'transcription_unavailable'])
  agents(app).setProvider(speech())
})

test('outside projects: the server\'s model, logged without a project', async () => {
  const r = await send(OUTSIDE, wav(3))
  assert.deepEqual([r.status, r.json.text, r.json.seconds], [200, SAID, 3], r.text)
  assert.equal((await call('GET', '/v1/ai/assistant/status')).json.voice.available, true)
  const row = listAiCalls(app, { projectId: null } as never, { page: 1, pageSize: 5 }).calls.find((c) => (c.details as any)?.purpose === 'voice')
  assert.ok(row, 'in the server\'s AI log')
  assert.equal(getAiCallBody(app, row!.id), null)
})
