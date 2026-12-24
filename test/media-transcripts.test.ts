// TES-457: transcripts of audio and video. The provider is mocked (no network): splitting MP3 and WAV under the
// request limit, the transcript's shape and WebVTT, the route and the MCP tool transcribe_asset (into a draft), the
// governance (ai:use, content:write, the budget, the AI log), private datasets (settings.ai.privateMedia), a provider
// that cannot transcribe (Anthropic), the OpenAI adapter's multipart request, Server admin › AI's Transcription purpose, the
// video field's transcript, the search index and the demo's stored transcript.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { demoChimeWav } from '../src/cli/seed/audio.ts'
import { DEMO_TRANSCRIPT } from '../src/cli/seed/media-posts.ts'
import { joinTranscript, languageTag, sendable, sentenceCues, splitAudio, transcribeLimits, transcriptVtt, WAV } from '../src/media/transcribe.ts'
import { AI_PURPOSES, transcriptionModelOf } from '../src/ai/instance.ts'
import { ChainProvider, OpenAiCompatibleProvider, transcriptionCost, type LlmProvider, type TranscribeRequest } from '../src/ai/provider.ts'
import { extractRows } from '../src/search/extract.ts'
import { search } from '../src/search/service.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { normalizeAiSettings } from '../src/ai/settings.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'
import type { Permission } from '../src/store/types.ts'
import { seededDemo } from './demo-seed.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-transcripts-'))
test.after(() => { agents(app).setProvider(null); rmSync(dir, { recursive: true, force: true }) })
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!

const TYPE = { name: 'episodeT', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'audio', type: 'audio' }, { name: 'clip', type: 'video', options: { external: true } }, { name: 'notes', type: 'string' }] }
const def = app.schemas.get(pid).def as SchemaDefinition
app.schemas.save(pid, { ...def, types: [...def.types, TYPE as never] }, { via: 'code', author: owner.id })

async function call(method: string, path: string, body?: unknown, token?: string, type = 'application/json') {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
  let payload: BodyInit | undefined
  if (body instanceof Uint8Array) { headers['content-type'] = type; payload = body as BodyInit } else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: payload })
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* WebVTT */ }
  return { status: res.status, json, text, headers: res.headers }
}
const token = (permissions: Permission[]) => app.admin.createToken({ projectId: pid, label: `t-${permissions.join('-')}`, permissions }).secret
const writer = token(['content:read', 'content:write', 'assets:write', 'ai:use'])
async function mcp(tok: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, tok)
  return r.json.result ?? r.json
}
const toolJson = (r: any) => JSON.parse(r.content[0].text)
const ownerCtx = async () => ({ project: app.project(pid), ds: app.dataset(app.project(pid)), access: (await import('../src/auth/permissions.ts')).resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })
const setAi = (patch: Record<string, unknown>) => {
  const p = app.admin.project(pid)!
  app.admin.updateProject(pid, { settings: { ...p.settings, ai: { ...(p.settings.ai as object), ...patch } } } as never)
}

// ---------------------------------------------------------------- the mocked provider
const seen: TranscribeRequest[] = []
const whisper = (): LlmProvider => ({
  name: 'openai', model: 'whisper-1', canTranscribe: true,
  complete: async () => { throw new Error('not used') },
  transcribe: async (req) => {
    seen.push(req)
    const n = seen.length
    return { text: `Part ${n} says hello.`, language: 'english', duration: 1.5, model: 'whisper-1', provider: 'openai', usage: { costUsd: 0.00015 },
      segments: [{ start: 0, end: 0.75, text: `Part ${n} says` }, { start: 0.75, end: 1.5, text: ' hello.' }] }
  },
})
agents(app).setProvider(whisper())

async function uploadWav(bytes = demoChimeWav(), dataset = 'production', name = 'talk.wav') {
  const r = await call('POST', `/p/${pid}/v1/assets/files/${dataset}?filename=${name}`, bytes, writer, 'audio/wav')
  assert.ok(r.status === 201 || r.status === 200, r.text) // 200: the same bytes are already in the library (the demo's chime)
  return r.json.document._id as string
}
/** A WAV of `seconds` of silence at 8 kHz mono (16 KB a second). */
function wav(seconds: number): Uint8Array {
  const data = seconds * 16000, b = Buffer.alloc(44 + data)
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(data, 40)
  for (let i = 44; i < b.length; i += 2) b.writeInt16LE((i * 7) % 300 - 150, i) // not all zeros: distinct bytes per file
  return new Uint8Array(b)
}
/** An MP3 of `frames` MPEG-1 Layer III frames (128 kb/s, 44.1 kHz: 417 or 418 bytes, 26 ms each), after an ID3 tag. */
function mp3(frames: number): Uint8Array {
  const id3 = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10, ...new Array(10).fill(0)])
  const out: Buffer[] = [id3]
  for (let i = 0; i < frames; i++) {
    const pad = i % 3 === 0 ? 1 : 0
    const f = Buffer.alloc(417 + pad, i & 0xff)
    f[0] = 0xff; f[1] = 0xfb; f[2] = 0x90 | (pad << 1); f[3] = 0x64
    out.push(f)
  }
  return new Uint8Array(Buffer.concat(out))
}

// ---------------------------------------------------------------- pure helpers
test('splitting: WAV parts keep the format and whole samples, MP3 parts cut at frames; other formats over the limit are refused', () => {
  const w = wav(10) // 160 KB
  const parts = splitAudio(w, 'audio/wav', 'talk.wav', 64 * 1024)
  assert.equal(parts.length, 3)
  assert.ok(parts.every((p) => p.bytes.byteLength <= 64 * 1024 && Buffer.from(p.bytes).toString('latin1', 0, 4) === 'RIFF' && Buffer.from(p.bytes).toString('latin1', 36, 40) === 'data'))
  assert.deepEqual(parts.map((p) => Math.round(p.offset * 1000) / 1000), [0, 4.093, 8.187])
  assert.deepEqual(parts.map((p) => p.filename), ['talk-part1.wav', 'talk-part2.wav', 'talk-part3.wav'])
  const total = parts.reduce((n, p) => n + p.bytes.byteLength - 44, 0)
  assert.equal(total, 160000)

  const m = mp3(400) // ~167 KB, 10.45 s
  const mparts = splitAudio(m, 'audio/mpeg', 'ep.mp3', 50 * 1024)
  assert.ok(mparts.length >= 4, String(mparts.length))
  assert.ok(mparts.every((p) => p.bytes.byteLength <= 50 * 1024))
  assert.equal(mparts.reduce((n, p) => n + p.bytes.byteLength, 0), m.byteLength, 'no byte is lost or doubled')
  assert.ok(mparts.slice(1).every((p) => p.bytes[0] === 0xff && (p.bytes[1] & 0xe0) === 0xe0), 'later parts start on a frame header')
  assert.ok(mparts[1].offset > 2 && mparts[1].offset < 3.2, String(mparts[1].offset))

  assert.equal(splitAudio(m, 'audio/mpeg', 'ep.mp3', 1024 * 1024).length, 1, 'a file under the limit is one part')
  assert.throws(() => splitAudio(new Uint8Array(70 * 1024), 'audio/mp4', 'ep.m4a', 64 * 1024), (e: any) => e.code === 'transcription_too_large' && e.status === 413 && /MP3/.test(e.hint))
})

test('the transcript: parts on one timeline, language tags, WebVTT cues', () => {
  const t = joinTranscript([
    { offset: 0, text: 'One two.', segments: [{ start: 0, end: 1.2, text: ' One two. ' }] },
    { offset: 60.5, text: 'Three.', segments: [{ start: 0.5, end: 2, text: 'Three.' }] },
    { offset: 120, text: 'Four', segments: [], duration: 3 },
  ], 'en')
  assert.equal(t.text, 'One two. Three. Four')
  assert.deepEqual(t.segments.map((s) => [s.start, s.end, s.text]), [[0, 1.2, 'One two.'], [61, 62.5, 'Three.'], [120, 123, 'Four']])
  assert.ok(t.segments.every((s) => typeof s._key === 'string' && s._key.length >= 6))
  assert.deepEqual([languageTag('english'), languageTag('German'), languageTag('pt-BR'), languageTag('sk'), languageTag('klingon')], ['en', 'de', 'pt-br', 'sk', undefined])
  const vtt = transcriptVtt({ segments: [{ start: 0, end: 1.25, text: 'A <b> & B --> C' }, { start: 3661.5, end: 3662, text: 'Late' }] })
  assert.equal(vtt, 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.250\nA &lt;b&gt; &amp; B → C\n\n2\n01:01:01.500 --> 01:01:02.000\nLate\n')
  assert.equal(transcriptVtt({ text: 'No timing' }, 4), 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nNo timing\n')
  assert.equal(transcriptVtt({}), 'WEBVTT\n')
})

// ---------------------------------------------------------------- the route
test('POST …/transcribe returns the transcript, logs the call (feature transcribe, cost) and writes nothing', async () => {
  const id = await uploadWav()
  seen.length = 0
  const dry = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, { dryRun: true }, writer)
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.parts, dry.json.model, seen.length], [true, 1, 'whisper-1', 0])
  assert.equal(dry.json.estimatedCostUsd, 0.0003, 'three seconds of whisper-1')
  const r = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, { lang: 'en', prompt: 'Separe' }, writer)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.transcript._type, 'audioTranscript')
  assert.equal(r.json.transcript.lang, 'en')
  assert.equal(r.json.transcript.text, 'Part 1 says hello.')
  assert.deepEqual(r.json.transcript.segments.map((s: any) => s.text), ['Part 1 says', 'hello.'])
  assert.deepEqual([r.json.parts, r.json.costUsd, seen[0].language, seen[0].prompt, seen[0].mimeType], [1, 0.00015, 'en', 'Separe', 'audio/wav'])
  const log = (await call('GET', `/v1/projects/${pid}/ai/calls?feature=transcribe`, undefined, token(['admin']))).json
  const row = log.calls.find((c: any) => c.feature === 'transcribe' && c.status === 'ok')
  assert.ok(row, JSON.stringify(log).slice(0, 400))
  assert.equal(row.costUsd, 0.00015)
  // Not an audio file; not found.
  const png = await call('POST', `/p/${pid}/v1/assets/production/image-nope-1x1-png/transcribe`, {}, writer)
  assert.deepEqual([png.status, png.json.error.code], [404, 'not_found'])
})

test('long files: parts under the request limit, transcribed one after the other with their offsets', async () => {
  const id = await uploadWav(wav(10), 'production', 'long.wav')
  const prev = { ...transcribeLimits }
  transcribeLimits.partBytes = 64 * 1024
  seen.length = 0
  try {
    const dry = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, { dryRun: true }, writer)
    assert.equal(dry.json.parts, 3)
    const r = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, {}, writer)
    assert.equal(r.status, 200, r.text)
    assert.equal(seen.length, 3)
    assert.equal(r.json.parts, 3)
    assert.equal(r.json.transcript.text, 'Part 1 says hello. Part 2 says hello. Part 3 says hello.')
    assert.deepEqual(r.json.transcript.segments.map((s: any) => s.start), [0, 0.75, 4.093, 4.843, 8.187, 8.937])
    assert.equal(r.json.transcript.lang, 'en', 'from the reported language name')
    assert.equal(r.json.costUsd, 0.00045)
    transcribeLimits.maxBytes = 100 * 1024
    const big = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, {}, writer)
    assert.deepEqual([big.status, big.json.error.code], [413, 'transcription_too_large'])
  } finally { Object.assign(transcribeLimits, prev) }
})

// ---------------------------------------------------------------- denials
test('denials: content:write, ai:use, the budget, a private dataset, and a provider that cannot transcribe', async () => {
  const id = await uploadWav(wav(1), 'production', 'deny.wav')
  const path = `/p/${pid}/v1/assets/production/${id}/transcribe`
  const reader = await call('POST', path, {}, token(['content:read', 'ai:use']))
  assert.deepEqual([reader.status, reader.json.error.code], [403, 'forbidden'])
  const noAi = await call('POST', path, {}, token(['content:read', 'content:write']))
  assert.deepEqual([noAi.status, noAi.json.error.code], [403, 'ai_forbidden'])
  const anon = await call('POST', path, {})
  assert.ok([401, 403].includes(anon.status), String(anon.status))

  // The budget: spent beyond the limit → 402, logged with status budget.
  setAi({ budget: { limitUsd: 0.0001, period: 'day' } })
  try {
    const over = await call('POST', path, {}, writer)
    assert.deepEqual([over.status, over.json.error.code], [402, 'ai_budget_exceeded'])
  } finally { setAi({ budget: null }) }

  // A private dataset: refused until the project allows its media (settings.ai.privateMedia).
  const sid = await uploadWav(wav(2), 'staging', 'private.wav')
  const sp = `/p/${pid}/v1/assets/staging/${sid}/transcribe`
  seen.length = 0
  const priv = await call('POST', sp, {}, writer)
  assert.deepEqual([priv.status, priv.json.error.code, seen.length], [403, 'ai_private_media', 0])
  assert.match(priv.json.error.hint, /privateMedia/)
  setAi({ privateMedia: true })
  try { assert.equal((await call('POST', sp, {}, writer)).status, 200) } finally { setAi({ privateMedia: false }) }

  // Anthropic (no /audio/transcriptions): a clear 409 with the hint.
  agents(app).setProvider({ name: 'anthropic', model: 'claude-sonnet-5-5', complete: async () => ({ output: {} }) })
  try {
    const r = await call('POST', path, {}, writer)
    assert.deepEqual([r.status, r.json.error.code], [409, 'transcription_unavailable'])
    assert.match(r.json.error.hint, /Anthropic/)
    assert.match(r.json.error.hint, /Use for › Transcription/)
  } finally { agents(app).setProvider(whisper()) }
})

// ---------------------------------------------------------------- MCP
test('transcribe_asset: into a draft field (dryRun first), or the transcript back; listed with ai:use only', async () => {
  const id = await uploadWav(wav(3), 'production', 'mcp.wav')
  const docId = 'episode-transcribe-1'
  app.content.actions(await ownerCtx(),
    [{ actionType: 'create', type: 'episodeT', id: docId, attributes: { title: 'Ep 1', audio: { _type: 'audio', asset: { _type: 'reference', _ref: id } } } } as never])
  const list = await call('POST', '/mcp?toolsets=core,media', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, writer)
  const tool = list.json.result.tools.find((t: any) => t.name === 'transcribe_asset')
  assert.ok(tool, 'listed')
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.openWorldHint], [false, true])
  assert.match(tool.description, /whisper|openai/i)
  const without = await call('POST', '/mcp?toolsets=core,media', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, token(['content:read', 'content:write']))
  assert.ok(!without.json.result.tools.some((t: any) => t.name === 'transcribe_asset'), 'not listed without ai:use')

  seen.length = 0
  const dry = toolJson(await mcp(writer, 'transcribe_asset', { documentId: docId, path: 'audio', dryRun: true }))
  assert.deepEqual([dry.dryRun, dry.written, dry.parts, seen.length], [true, false, 1, 0])
  const r = toolJson(await mcp(writer, 'transcribe_asset', { documentId: docId, path: 'audio' }))
  assert.deepEqual([r.written, r.path, r.transcript.text], [true, 'audio', 'Part 1 says hello.'])
  const draft = (await call('GET', `/p/${pid}/v1/data/doc/production/drafts.${docId}`, undefined, writer)).json.documents[0]
  assert.equal(draft.audio.transcript.text, 'Part 1 says hello.')
  assert.equal(draft.audio.asset._ref, id, 'the rest of the value stays')
  const back = toolJson(await mcp(writer, 'transcribe_asset', { assetId: id }))
  assert.equal(back.transcript.segments.length, 2)
  const bad = await mcp(writer, 'transcribe_asset', { documentId: docId, path: 'notes' })
  assert.equal(bad.isError, true)
  assert.match(bad.content[0].text, /transcription_unsupported_field/)

  // WebVTT of the draft (with a token) and of the published document (anonymous; the dataset is public).
  const vtt = await call('GET', `/p/${pid}/v1/transcripts/production/${docId}.vtt?field=audio&perspective=drafts`, undefined, writer)
  assert.equal(vtt.status, 200)
  assert.match(vtt.headers.get('content-type') ?? '', /^text\/vtt/)
  assert.match(vtt.text, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:00\.750\nPart 1 says\n/)
  assert.equal((await call('GET', `/p/${pid}/v1/transcripts/production/${docId}.vtt?field=audio`)).status, 404, 'not published yet')
  assert.equal((await call('GET', `/p/${pid}/v1/transcripts/production/${docId}.vtt?field=audio&perspective=drafts`)).status, 401, 'drafts need a token')
})

test('the demo: the podcast episode has a stored transcript; WebVTT for anyone, search finds what is said', async () => {
  const post = (await call('GET', `/p/${pid}/v1/data/doc/production/separe-sessions-1`)).json.documents[0]
  assert.deepEqual(post.audio.transcript, DEMO_TRANSCRIPT)
  const vtt = await call('GET', `/p/${pid}/v1/transcripts/production/separe-sessions-1.vtt?field=audio`)
  assert.equal(vtt.status, 200, vtt.text)
  assert.equal(vtt.text.split('-->').length - 1, 3)
  assert.match(vtt.text, /00:00:01\.000 --> 00:00:02\.000\nA content model is what the editor fills in\./)
  const missing = await call('GET', `/p/${pid}/v1/transcripts/production/separe-sessions-1.vtt?field=mainImage`)
  assert.deepEqual([missing.status, missing.json.error.code], [404, 'transcript_not_found'])
  assert.equal((await call('GET', `/p/${pid}/v1/transcripts/production/separe-sessions-1.vtt`)).status, 400)

  // The search index holds the transcript (a word only the transcript says).
  const schema = app.schemas.get(pid)
  const rows = extractRows({ schema, languages: ['en', 'de'], defaultLanguage: 'en' }, { _id: 'x1', _type: 'episodeT', title: 'Quiet', audio: { _type: 'audio', transcript: { text: 'The zanzibarquokka speaks.' } }, clip: { _type: 'video', transcript: { segments: [{ start: 0, end: 1, text: 'okapimarmot' }] } } } as never)!
  assert.ok(rows[0].fields.some((f) => f.path === 'audio' && f.text.includes('zanzibarquokka')))
  assert.ok(rows[0].fields.some((f) => f.path === 'clip' && f.text.includes('okapimarmot')))
  const ctx = await ownerCtx()
  app.content.actions(ctx, [{ actionType: 'create', type: 'episodeT', id: 'quokka-ep', attributes: { title: 'Quiet one', audio: { _type: 'audio', transcript: { _type: 'audioTranscript', text: 'The zanzibarquokka speaks at dawn.' } } } }, { actionType: 'publish', id: 'quokka-ep' }] as never)
  await search(app).catchUp(ctx.project, ctx.ds)
  const found = await call('POST', `/p/${pid}/v1/search/production`, { q: 'zanzibarquokka' })
  assert.equal(found.status, 200, found.text)
  assert.deepEqual(found.json.hits.map((x: any) => x._id ?? x.id), ['quokka-ep'])
})

// ---------------------------------------------------------------- the schema
test('the video field takes a transcript; typegen and validation know its shape', async () => {
  const types = generateTypes(app.schemas.get(pid).def as SchemaDefinition, ['en'])
  assert.match(types, /export interface SepareVideo \{[^}]*transcript\?: SepareAudioTranscript/)
  const ctx = await ownerCtx()
  const write = (clip: unknown) => {
    const r = app.content.actions(ctx, [{ actionType: 'create', type: 'episodeT', id: `vid-${Math.random().toString(36).slice(2, 8)}`, attributes: { title: 'Clip', clip } }] as never)
    const v = r.validation[0] as { errors: { path: string; code: string }[]; warnings: { path: string; code: string }[] }
    return [...v.errors, ...v.warnings].map((e) => `${e.path}:${e.code}`)
  }
  assert.deepEqual(write({ _type: 'video', url: 'https://example.com/a.mp4', transcript: { text: 'Hi', lang: 'en', segments: [{ start: 0, end: 1, text: 'Hi' }] } }), [])
  assert.ok(write({ _type: 'video', url: 'https://example.com/a.mp4', transcript: { text: 'Hi', segments: [{ start: 2, end: 1, text: 'x' }] } }).includes('clip.transcript.segments[0]:invalid_audio_transcript'))
})

// ---------------------------------------------------------------- providers and settings
test('the OpenAI adapter: a multipart request to /audio/transcriptions, verbose_json for Whisper, json for gpt-4o transcribe', async () => {
  const sent: { url: string; form: FormData }[] = []
  const fetch = async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), form: init!.body as FormData })
    const model = (init!.body as FormData).get('model')
    const body = model === 'whisper-1'
      ? { text: ' Hello there. ', language: 'english', duration: 90, segments: [{ id: 0, start: 0, end: 2.5, text: ' Hello there.' }] }
      : { text: 'Hello there.', usage: { type: 'tokens', input_tokens: 40, output_tokens: 5 } }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const p = new OpenAiCompatibleProvider({ name: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-0123456789abcdef', model: 'gpt-5.5', transcriptionModel: 'whisper-1', fetch })
  assert.equal(p.canTranscribe, true)
  // A chat chain transcribes with its connection's transcription model, not its chat model (estimates and logs name it).
  const chain = new ChainProvider([{ provider: new OpenAiCompatibleProvider({ name: 'anthropic-like', baseUrl: 'https://x.test/v1', model: 'chat-only' }), vision: null, price: null }, { provider: p, vision: null, price: null }])
  assert.deepEqual([chain.model, chain.canTranscribe, chain.transcriptionModel], ['chat-only', true, 'whisper-1'])
  const r = await p.transcribe({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg', filename: 'a.mp3', language: 'en', prompt: 'Separe' })
  assert.equal(sent[0].url, 'https://api.openai.com/v1/audio/transcriptions')
  assert.deepEqual([sent[0].form.get('model'), sent[0].form.get('response_format'), sent[0].form.getAll('timestamp_granularities[]'), sent[0].form.get('language'), sent[0].form.get('prompt')], ['whisper-1', 'verbose_json', ['segment'], 'en', 'Separe'])
  assert.equal((sent[0].form.get('file') as File).name, 'a.mp3')
  assert.deepEqual([r.text, r.duration, r.segments, r.usage?.costUsd], ['Hello there.', 90, [{ start: 0, end: 2.5, text: 'Hello there.' }], 0.009])
  const g = new OpenAiCompatibleProvider({ name: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-0123456789abcdef', model: 'gpt-5.5', transcriptionModel: 'gpt-4o-transcribe', fetch })
  const r2 = await g.transcribe({ bytes: new Uint8Array([1]), mimeType: 'audio/wav', filename: 'b.wav' })
  assert.deepEqual([sent[1].form.get('response_format'), sent[1].form.get('timestamp_granularities[]'), r2.segments.length, r2.usage?.inputTokens], ['json', null, 0, 40])
  const none = new OpenAiCompatibleProvider({ name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'x/y' })
  assert.equal(none.canTranscribe, false)
  await assert.rejects(() => none.transcribe({ bytes: new Uint8Array([1]), mimeType: 'audio/wav', filename: 'c.wav' }), (e: any) => e.code === 'transcription_unavailable')
})

test('TES-1000: OpenRouter transcribes: Whisper with times, other models as json; the cost and the length it reports count', async () => {
  const sent: FormData[] = []
  const fetch = async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/audio/transcriptions')
    sent.push(init!.body as FormData)
    return new Response(JSON.stringify({ text: ' Hello there. ', usage: { seconds: 12.5, cost: 0.00125 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const of = (transcriptionModel: string) => new OpenAiCompatibleProvider({ name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k', model: 'x/y', transcriptionModel, fetch })
  const audio = { bytes: new Uint8Array([1]), mimeType: 'audio/webm', filename: 'a.webm', durationHint: 60 }
  const r = await of('openai/whisper-1').transcribe(audio)
  assert.deepEqual([r.text, r.duration, r.usage?.costUsd], ['Hello there.', 12.5, 0.00125])
  await of('deepgram/nova-3').transcribe(audio)
  assert.deepEqual(sent.map((f) => [f.get('response_format'), f.getAll('timestamp_granularities[]')]), [['verbose_json', ['segment']], ['json', []]])
})

test('Server admin › AI: Transcription is a purpose; which model a connection transcribes with; privateMedia is a project setting', () => {
  assert.ok((AI_PURPOSES as readonly string[]).includes('transcription'))
  const conn = (kind: string, baseUrl: string | null = null) => ({ id: 'c', kind, label: null, baseUrl, effort: null, headers: [] }) as never
  assert.equal(transcriptionModelOf(conn('openai'), 'gpt-5.5', false), 'whisper-1')
  assert.equal(transcriptionModelOf(conn('openai'), 'gpt-4o-mini-transcribe', false), 'gpt-4o-mini-transcribe')
  assert.equal(transcriptionModelOf(conn('openai-compatible', 'http://localhost:8000/v1'), 'llama3', false), null)
  assert.equal(transcriptionModelOf(conn('openai-compatible', 'http://localhost:8000/v1'), 'Systran/faster-whisper-small', false), 'Systran/faster-whisper-small')
  assert.equal(transcriptionModelOf(conn('openai-compatible', 'http://localhost:8000/v1'), 'parakeet-tdt', true), 'parakeet-tdt', 'the Transcription chain uses its model as set')
  assert.equal(transcriptionModelOf(conn('openai-compatible', 'https://api.openai.com/v1'), 'gpt-5.5', false), 'whisper-1')
  assert.equal(transcriptionModelOf(conn('anthropic'), 'claude-sonnet-5-5', true), null)
  assert.equal(transcriptionModelOf(conn('openrouter'), 'openai/gpt-4o-transcribe', true), 'openai/gpt-4o-transcribe', 'TES-1000: OpenRouter transcribes too')
  assert.equal(transcriptionModelOf(conn('openrouter'), 'anthropic/claude-sonnet-5-5', false), 'openai/whisper-1')
  assert.deepEqual([normalizeAiSettings({}).privateMedia, normalizeAiSettings({ privateMedia: true }).privateMedia, normalizeAiSettings({ privateMedia: 'yes' }).privateMedia], [false, true, false])
})

test('PATCH …/ai privateMedia: project admins may set it, others may not; it must be a boolean', async () => {
  const AI = `/v1/projects/${pid}/ai`
  const admin = token(['admin'])
  const ok = await call('PATCH', AI, { privateMedia: true }, admin)
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.settings.privateMedia, true)
  const bad = await call('PATCH', AI, { privateMedia: 'yes' }, admin)
  assert.deepEqual([bad.status, bad.json.error.code, bad.json.error.details.field], [400, 'invalid_ai_settings', 'privateMedia'])
  const editor = await call('PATCH', AI, { privateMedia: false }, token(['content:read', 'content:write']))
  assert.equal(editor.status, 403)
  assert.equal((await call('PATCH', AI, { privateMedia: false }, admin)).status, 200)
})

// ---------------------------------------------------------------- review fixes (2026-11-22)
const json = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch

test('review 2: gpt-4o transcribe models are priced by tokens, or by the header duration; a model without a price still counts', async () => {
  const tokens = { type: 'tokens', input_tokens: 1200, output_tokens: 40, total_tokens: 1240, input_token_details: { audio_tokens: 1200, text_tokens: 0 } }
  const g = new OpenAiCompatibleProvider({ name: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-4o', transcriptionModel: 'gpt-4o-transcribe', fetch: json({ text: 'hello', usage: tokens }) })
  assert.equal((await g.transcribe({ bytes: new Uint8Array(10), mimeType: 'audio/mpeg', filename: 'a.mp3' })).usage?.costUsd, 0.0076) // 1200 audio × 6 + 40 × 10 per million
  const mini = new OpenAiCompatibleProvider({ name: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-4o', transcriptionModel: 'gpt-4o-mini-transcribe', fetch: json({ text: 'hello' }) })
  assert.equal((await mini.transcribe({ bytes: new Uint8Array(10), mimeType: 'audio/mpeg', filename: 'a.mp3', durationHint: 120 })).usage?.costUsd, 0.006, 'no usage: per minute of the header duration')
  assert.equal(transcriptionCost('large-v3-whisper', null, 600), undefined, 'no price of its own: the governed layer estimates')

  // Through the governed provider, a call without a cost is counted at the default per-minute estimate.
  agents(app).setProvider({ name: 'custom', model: 'large-v3-whisper', canTranscribe: true, complete: async () => ({ output: {} }),
    transcribe: async () => ({ text: 'Free model.', duration: 600, model: 'large-v3-whisper', provider: 'custom', segments: [] }) })
  try {
    const id = await uploadWav(wav(2), 'production', 'free.wav')
    const r = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, {}, writer)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.costUsd, 0.06, '10 minutes at 0.006 USD')
    const row = (await call('GET', `/v1/projects/${pid}/ai/calls?feature=transcribe`, undefined, token(['admin']))).json.calls.find((c: any) => c.status === 'ok' && c.modelAnswered === 'large-v3-whisper')
    assert.deepEqual([row?.costUsd, row?.details?.costEstimated], [0.06, true])
    const dry = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, { dryRun: true }, writer)
    assert.deepEqual([dry.json.estimatedCostUsd, dry.json.costEstimated], [0.0002, true])
  } finally { agents(app).setProvider(whisper()) }
})

test('review 3: a file the budget cannot cover is refused before any part is sent (402 with the estimate)', async () => {
  const id = await uploadWav(wav(10), 'production', 'budget.wav')
  const prev = { ...transcribeLimits }
  transcribeLimits.partBytes = 64 * 1024
  // Under the limit now (so the call is not refused outright), but with less left than the 0.001 USD the file needs.
  setAi({ budget: { limitUsd: 1000, period: 'day' } })
  const spent = (await call('GET', `/v1/projects/${pid}/ai/usage`, undefined, token(['admin']))).json.budget.spentUsd as number
  setAi({ budget: { limitUsd: spent + 0.0005, period: 'day' } })
  seen.length = 0
  try {
    const r = await call('POST', `/p/${pid}/v1/assets/production/${id}/transcribe`, {}, writer)
    assert.deepEqual([r.status, r.json.error.code, seen.length], [402, 'ai_budget_exceeded', 0])
    assert.equal(r.json.error.details.estimatedCostUsd, 0.001)
    assert.equal(r.json.error.details.parts, 3)
    assert.match(r.json.error.message, /estimated at 0\.0010 USD/)
    assert.match(r.json.error.hint, /Nothing was sent/)
  } finally { Object.assign(transcribeLimits, prev); setAi({ budget: null }) }
})

test('review 5: MP3 junk of any length between frames is skipped, not the audio after it; an unreadable tail is refused', () => {
  const frames = (n: number) => mp3(n).subarray(20) // without the ID3 tag
  const before = Buffer.from(frames(300)), junk = Buffer.alloc(70 * 1024, 0), after = Buffer.from(frames(300))
  const all = new Uint8Array(Buffer.concat([before, junk, after]))
  const parts = splitAudio(all, 'audio/mpeg', 'a.mp3', 60 * 1024)
  assert.equal(parts.reduce((n, p) => n + p.bytes.byteLength, 0), before.byteLength + after.byteLength, 'every frame is sent, the junk is not')
  assert.ok(parts.every((p) => p.bytes.byteLength <= 60 * 1024 && p.bytes[0] === 0xff))
  const last = parts.at(-1)!
  assert.ok(last.offset > 10 && last.offset < 15.7, String(last.offset)) // the frames after the junk keep their time
  const tail = new Uint8Array(Buffer.concat([before, Buffer.alloc(70 * 1024, 7)]))
  assert.throws(() => splitAudio(tail, 'audio/mpeg', 'a.mp3', 60 * 1024), (e: any) => e.code === 'transcription_unsupported_asset' && /not audio frames/.test(e.message))
})

test('review 6: text without timed lines becomes sentence cues over the duration; no 0.5 s cues; line breaks never end a cue', () => {
  assert.deepEqual(sentenceCues('One two. Three four five six! Seven?', 10).map((c) => [c.start, c.end, c.text]), [[0, 2.353, 'One two.'], [2.353, 8.235, 'Three four five six!'], [8.235, 10, 'Seven?']])
  const t = joinTranscript([{ offset: 30, text: 'Hello there. General Kenobi.', segments: [], duration: 6 }])
  assert.deepEqual(t.segments.map((s) => [s.start, s.end]), [[30, 32.667], [32.667, 36]])
  const vtt = transcriptVtt({ text: 'First sentence. Second one here.' }, 8)
  assert.equal(vtt.split('-->').length - 1, 2)
  assert.ok(!/00:00:00\.500/.test(transcriptVtt({ segments: [{ start: 0, end: 0, text: 'A line that takes a while to say' }] })), 'a zero-length line lasts as long as it takes to say')
  assert.match(transcriptVtt({ segments: [{ start: 0, end: 1, text: 'one\r\rNOTE hidden' }] }), /\none\nNOTE hidden\n/)
})

test('review 7: every WAV type that is split can also be sent', () => {
  for (const t of WAV) assert.ok(sendable(t), t)
  assert.ok(sendable('audio/vnd.wave'))
})

test('review 1: the core alt text action does not send an image of a private dataset either; the Studio is told which datasets are blocked', async () => {
  const png = new Uint8Array(await (await import('sharp')).default({ create: { width: 32, height: 32, channels: 3, background: '#a1b2c3' } }).png().toBuffer())
  const up = await call('POST', `/p/${pid}/v1/assets/images/staging?filename=secret.png`, png, writer, 'image/png')
  assert.equal(up.status, 201, up.text)
  const r = await call('POST', `/p/${pid}/v1/agent/action/staging`, { action: 'altText', assetId: up.json.document._id }, writer)
  assert.deepEqual([r.status, r.json.error.code], [403, 'ai_private_media'])
  assert.match(r.json.error.hint, /AI may send files of private datasets/)
  const st = (await call('GET', `/p/${pid}/v1/agent/status`, undefined, writer)).json
  assert.ok(st.mediaBlockedDatasets.includes('staging') && !st.mediaBlockedDatasets.includes('production'))
  setAi({ privateMedia: true })
  try { assert.deepEqual((await call('GET', `/p/${pid}/v1/agent/status`, undefined, writer)).json.mediaBlockedDatasets, []) } finally { setAi({ privateMedia: false }) }
})
