// audio-field: the `audio` field type: meta-validation, normalization and value validation (asset, accept, maxDuration
// from the server's own probe, cover, chapters, the reserved transcript), audio sniffing (audio-only WebM and MP4) and
// the codec probe, typegen and JSON Schema, the agent surface (upload_asset's audioValue, create_document with an
// audio value, the field-types catalogue), the SDK's separe/audio and the demo seed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createHttpApp } from '../src/server/http.ts'
import { demoChimeWav } from '../src/cli/seed/audio.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { sniff, extensionFor } from '../src/media/detect.ts'
import { probeMedia } from '../src/media/probe.ts'
import { kindOf } from '../src/media/kinds.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { parseTime } from '../src/schema/fields/types/audio.ts'
import { resolveAudio, audioToHTML, audioToMarkdown, formatDuration, isoDuration } from '../sdk/audio.js'
import type { SchemaDefinition } from '../src/schema/types.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-audio-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
const q = (query: string, params: Record<string, unknown> = {}): any => (app.content.query(ctx, query, params, 'raw') as { result: unknown }).result

const AUDIO_TYPE = {
  name: 'episodeTest', type: 'document',
  fields: [
    { name: 'title', type: 'string' },
    { name: 'audio', type: 'audio' },
    { name: 'short', type: 'audio', options: { maxDuration: 2 } },
    { name: 'bare', type: 'audio', options: { cover: false } },
    { name: 'credited', type: 'audio', fields: [{ name: 'host', type: 'string' }] },
  ],
}
const def = app.schemas.get(pid).def as SchemaDefinition
app.schemas.save(pid, { ...def, types: [...def.types, AUDIO_TYPE as never] }, { via: 'code', author: owner.id })

// ---------------------------------------------------------------- fixtures
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]) }
const full = () => u32(0)
/** An MP4 with one sound track (hdlr "soun", AAC sample description), 5 s at 1000 ticks, moov first. */
function m4a(seedByte = 0): Uint8Array {
  const hdlr = box('hdlr', full(), u32(0), Buffer.from('soun', 'latin1'), Buffer.alloc(12), Buffer.from('Sound\0', 'latin1'))
  const stsd = box('stsd', full(), u32(1), u32(36), Buffer.from('mp4a', 'latin1'), Buffer.alloc(28))
  const moov = box('moov', box('mvhd', full(), u32(0), u32(0), u32(1000), u32(5000), Buffer.alloc(80)),
    box('trak', box('mdia', box('mdhd', full(), u32(0), u32(0), u32(1000), u32(5000), u32(0)), hdlr, box('minf', box('stbl', stsd)))))
  return new Uint8Array(Buffer.concat([box('ftyp', Buffer.from('isom', 'latin1'), u32(512), Buffer.from('isomiso2mp41', 'latin1')), moov, Buffer.from([seedByte])]))
}
/** A WebM header: EBML, a Segment of unknown size with Info (2.5 s) and one track with the given CodecID. */
function webm(codecId: string): Uint8Array {
  const el = (id: number[], body: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([0x80 | body.length]), body])
  const dur = Buffer.alloc(8); dur.writeDoubleBE(2500)
  const ebml = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Buffer.from('webm', 'latin1')))
  const info = el([0x15, 0x49, 0xa9, 0x66], Buffer.concat([el([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])), el([0x44, 0x89], dur)]))
  const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], el([0x86], Buffer.from(codecId, 'latin1'))))
  return new Uint8Array(Buffer.concat([ebml, Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), info, tracks]))
}
const png = async () => new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: '#2b3fd8' } }).png().toBuffer())

const chime = (await app.uploadAsset(ctx, demoChimeWav(), { kind: 'file', filename: 'chime.wav' })).document as Record<string, any>
const voice = (await app.uploadAsset(ctx, webm('A_OPUS'), { kind: 'file', filename: 'voice.webm' })).document as Record<string, any>
const clip = (await app.uploadAsset(ctx, webm('V_VP8'), { kind: 'file', filename: 'clip.webm' })).document as Record<string, any>
const cover = (await app.uploadAsset(ctx, await png(), { kind: 'image', filename: 'cover.png' })).document as Record<string, any>

let n = 0
function write(attributes: Record<string, unknown>) {
  const id = `episode-${++n}`
  const r = app.content.actions(ctx, [{ actionType: 'create', type: 'episodeTest', id, attributes: { title: 'Episode', ...attributes } }])
  const v = r.validation[0] as { valid: boolean; errors: { path: string; code: string }[]; warnings: { path: string; code: string }[] }
  const doc = app.content.getDocuments(ctx.ds, [`drafts.${id}`])[0] as Record<string, any>
  return { id, doc, codes: v.errors.map((e) => `${e.path}:${e.code}`), warn: v.warnings.map((e) => `${e.path}:${e.code}`) }
}

// ---------------------------------------------------------------- media layer

test('uploads: audio-only WebM and MP4 are audio; the header gives the duration and the audio codec', () => {
  assert.equal(sniff(webm('A_OPUS')), 'audio/webm')
  assert.equal(sniff(webm('A_VORBIS')), 'audio/webm')
  assert.equal(sniff(webm('V_VP8')), 'video/webm', 'a track with a video codec stays video')
  assert.equal(sniff(m4a()), 'audio/mp4')
  assert.equal(sniff(demoChimeWav()), 'audio/wav')
  assert.equal(extensionFor('audio/webm'), 'weba')
  assert.equal(kindOf('audio/webm'), 'audio')
  assert.deepEqual(probeMedia(webm('A_OPUS'), 'audio/webm'), { duration: 2.5, codec: 'opus' })
  assert.deepEqual(probeMedia(webm('V_VP8'), 'video/webm'), { duration: 2.5, codec: 'vp8' })
  assert.deepEqual(probeMedia(m4a(), 'audio/mp4'), { duration: 5, codec: 'aac' })
  assert.deepEqual(probeMedia(demoChimeWav(), 'audio/wav'), { duration: 3, codec: 'pcm' })
  assert.deepEqual([voice.mimeType, voice.extension, voice.metadata.codec], ['audio/webm', 'weba', 'opus'])
  assert.equal(clip.mimeType, 'video/webm')
  assert.deepEqual([chime.metadata.duration, chime.metadata.codec], [3, 'pcm'])
})

test('uploads: an audio/webm file is served as audio/webm', async () => {
  const res = await http.request(String(voice.url).replace(/^https?:\/\/[^/]+/, 'http://cms.test'))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'audio/webm')
})

// ---------------------------------------------------------------- normalization and validation

test('audio: an asset id becomes a reference, a cover id an image, chapter times in "m:ss" seconds', () => {
  assert.deepEqual([parseTime('1:15'), parseTime('1:02:03'), parseTime('75.5'), parseTime(12), parseTime('1:75'), parseTime('soon')], [75, 3723, 75.5, 12, undefined, undefined])
  const a = write({ audio: chime._id, credited: { asset: chime._id, host: 'Ada', cover: cover._id, chapters: [{ start: '0:00', title: 'Intro' }, { start: '0:01.5', title: 'Talk' }] } })
  assert.deepEqual(a.codes, [])
  assert.deepEqual(a.warn, [])
  assert.deepEqual(a.doc.audio, { _type: 'audio', asset: { _type: 'reference', _ref: chime._id } })
  assert.deepEqual(a.doc.credited.cover, { _type: 'image', asset: { _type: 'reference', _ref: cover._id } })
  assert.deepEqual(a.doc.credited.chapters.map((c: any) => [c._type, c.start, c.title, typeof c._key]), [['audioChapter', 0, 'Intro', 'string'], ['audioChapter', 1.5, 'Talk', 'string']])
  assert.equal(a.doc.credited.host, 'Ada')
  assert.ok(q('count(*[references($id)])', { id: chime._id }) >= 1, 'the field references its file (usage, delete protection)')
})

test('audio: accept, maxDuration (from the server\'s probe), cover, chapters and the reserved transcript are checked', () => {
  // A video file in an audio field: the default accept is audio/*.
  assert.ok(write({ audio: clip._id }).codes.includes('audio.asset:asset_type'))
  // maxDuration 2 s: the 3 s chime is too long, even when the value claims 1 s.
  const long = write({ short: { asset: chime._id, duration: 1 } })
  assert.ok(long.codes.includes('short.asset:audio_too_long'), long.codes.join())
  assert.deepEqual(write({ short: { asset: voice._id } }).codes, [], 'half a second of slack for rounded durations: 2.5 s passes a 2 s limit')
})

test('audio: problems come back with stable codes and paths', () => {
  const bad = write({ audio: { asset: chime._id, duration: -1, title: 5, chapters: [{ start: -1, title: '' }, { start: 2, title: 'Late' }, { start: 1, title: 'Back' }, { start: 9, title: 'After the end' }],
    transcript: { text: 'Hi', lang: 'english', segments: [{ start: 2, end: 1, text: 'x' }] }, extra: true } })
  assert.ok(bad.codes.includes('audio.duration:type_mismatch'), bad.codes.join())
  assert.ok(bad.codes.includes('audio.title:type_mismatch'))
  assert.ok(bad.codes.includes('audio.chapters[0].start:invalid_audio_chapter'))
  assert.ok(bad.codes.includes('audio.chapters[0].title:invalid_audio_chapter'))
  assert.ok(bad.warn.includes('audio.chapters[2].start:invalid_audio_chapter'), 'out of order')
  assert.ok(bad.warn.includes('audio.chapters[3].start:invalid_audio_chapter'), 'after the end (3 s)')
  assert.ok(bad.codes.includes('audio.transcript.lang:invalid_audio_transcript'))
  assert.ok(bad.codes.includes('audio.transcript.segments[0]:invalid_audio_transcript'))
  assert.ok(bad.warn.includes('audio.extra:unknown_field'))
  assert.ok(write({ bare: { asset: chime._id, cover: cover._id } }).warn.includes('bare.cover:audio_cover_disabled'))
  assert.ok(write({ audio: 'https://example.com/a.mp3' }).codes.includes('audio:type_mismatch'), 'uploads only')
  assert.ok(write({ audio: { asset: 'file-missing-mp3' } }).codes.includes('audio.asset:asset_missing'))
  const ok = write({ audio: { asset: chime._id, transcript: { text: 'A chime.', lang: 'en', segments: [{ start: 0, end: 3, text: 'A chime.' }] } } })
  assert.deepEqual(ok.codes, [], 'a well-formed transcript is accepted (reserved for transcription)')
})

test('audio: a value without a file is empty for required; schema options are checked', () => {
  const t = app.schemas.get(pid).def as SchemaDefinition
  const req = { ...t, types: [...t.types, { name: 'reqAudio', type: 'document', fields: [{ name: 'a', type: 'audio', validation: { required: true } }] } as never] }
  app.schemas.save(pid, req, { via: 'code', author: owner.id })
  const r = app.content.actions(ctx, [{ actionType: 'create', type: 'reqAudio', id: 'req-a', attributes: { a: { _type: 'audio', title: 'Nothing to play' } } }])
  assert.ok((r.validation[0] as { errors: { path: string; code: string }[] }).errors.some((e) => e.path === 'a' && e.code === 'required'))
  const bad = (options: Record<string, unknown>) => ({ ...t, types: [...t.types, { name: 'badAudio', type: 'document', fields: [{ name: 'a', type: 'audio', options }] } as never] })
  const details = (options: Record<string, unknown>) => { try { app.schemas.save(pid, bad(options), { via: 'code', author: owner.id }); return '' } catch (e: any) { return JSON.stringify(e.details) } }
  assert.match(details({ maxDuration: 0 }), /maxDuration must be greater than 0/)
  assert.match(details({ maxDuration: '10' }), /maxDuration must be a number/)
  assert.match(details({ cover: 'yes' }), /cover must be true or false/)
  assert.match(details({ accept: 'video/*' }), /accept lists audio types/)
})

// ---------------------------------------------------------------- typegen, JSON Schema, agents

test('typegen and JSON Schema describe the audio value', () => {
  const schema = app.schemas.get(pid).def as SchemaDefinition
  const ts = generateTypes(schema, ['en'])
  assert.match(ts, /export interface SepareAudio \{ _type\?: "audio"; asset\?: Reference<"separe\.fileAsset">; title\?: string; description\?: string; cover\?: SepareImage; duration\?: number/)
  assert.match(ts, /export interface SepareAudioChapter \{/)
  assert.match(ts, /transcript\?: SepareAudioTranscript/)
  assert.match(ts, /audio\?: SepareAudio\n/)
  assert.match(ts, /credited\?: SepareAudio & \{/)
  const js = schemaJsonSchema(schema, { locales: ['en'], type: 'episodeTest' }) as any
  assert.ok(js.$defs['separe.audio'] && js.$defs['separe.image'] && js.$defs['separe.reference'])
})

async function mcp(name: string, args: Record<string, unknown>, token = seeded.agentToken) {
  const res = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const body = await res.json() as { result: { isError?: boolean; content: { text: string }[] } }
  return { error: !!body.result.isError, text: body.result.content[0].text, json: () => JSON.parse(body.result.content[0].text) }
}

test('MCP: upload_asset returns a ready audioValue; create_document sets an audio field with it', async () => {
  const up = await mcp('upload_asset', { dataUrl: `data:audio/mp4;base64,${Buffer.from(m4a(3)).toString('base64')}`, filename: 'episode.m4a' })
  assert.ok(!up.error, up.text)
  const out = up.json()
  assert.deepEqual(out.audioValue, { _type: 'audio', asset: { _type: 'reference', _ref: out.asset._id }, mimeType: 'audio/mp4', duration: 5, codec: 'aac' })
  assert.ok(out.fileValue, 'fileValue stays for file fields')
  assert.equal(out.videoValue, undefined)
  const created = await mcp('create_document', { type: 'episodeTest', id: 'mcp-episode', attributes: { title: 'From an agent', audio: { ...out.audioValue, title: 'Episode 1', chapters: [{ start: '0:00', title: 'Intro' }] } } })
  assert.ok(!created.error, created.text)
  assert.deepEqual(q('*[_id == "drafts.mcp-episode"][0].audio{title, duration, "src": asset->url, "chapters": chapters[].start}'), { title: 'Episode 1', duration: 5, src: out.asset.url, chapters: [0] })
  // Strict by default: an agent cannot store a video file in an audio field.
  const wrong = await mcp('create_document', { type: 'episodeTest', id: 'mcp-wrong', attributes: { audio: clip._id } })
  assert.ok(wrong.error || /asset_type/.test(wrong.text), wrong.text)
})

test('the field type explains itself to agents (field-types catalogue)', async () => {
  const res = await http.request('http://cms.test/v1/field-types', { headers: { authorization: `Bearer ${seeded.agentToken}` } })
  const { fieldTypes } = (await res.json()) as { fieldTypes: { name: string; agentHint: string; groq?: string; category: string }[] }
  const a = fieldTypes.find((t) => t.name === 'audio')!
  assert.ok(a, 'audio is listed')
  assert.equal(a.category, 'content')
  assert.match(a.agentHint, /audioValue/)
  assert.match(a.groq!, /asset->url/)
})

// ---------------------------------------------------------------- SDK

test('SDK: resolveAudio, audioToHTML, audioToMarkdown and the duration helpers', () => {
  const config = { baseUrl: 'https://cdn.example.com', projectId: 'p1', dataset: 'production' }
  const a = resolveAudio({ asset: { _ref: 'file-abc123-mp3' }, title: 'Episode "1"', duration: 75, chapters: [{ start: 30, title: 'Two' }, { start: 0, title: 'One' }, { start: 5, title: '' }] }, config)!
  assert.equal(a.src, 'https://cdn.example.com/files/p1/production/abc123.mp3')
  assert.equal(a.type, 'audio/mpeg')
  assert.equal(a.durationText, '1:15')
  assert.deepEqual(a.chapters, [{ start: 0, title: 'One', time: '0:00' }, { start: 30, title: 'Two', time: '0:30' }])
  assert.equal(a.cover, null)
  const deref = resolveAudio({ asset: { url: 'https://cdn.example.com/x.weba', mimeType: 'audio/webm', originalFilename: 'note.weba', metadata: { duration: 3725 } } })!
  assert.deepEqual([deref.src, deref.type, deref.title, deref.durationText], ['https://cdn.example.com/x.weba', 'audio/webm', 'note.weba', '1:02:05'])
  assert.equal(audioToHTML({ asset: { _ref: 'file-abc123-mp3' }, title: 'Episode "1"' }, config),
    '<audio controls preload="metadata" aria-label="Episode &quot;1&quot;"><source src="https://cdn.example.com/files/p1/production/abc123.mp3" type="audio/mpeg"></audio>')
  assert.equal(audioToHTML({ asset: { url: 'javascript:alert(1)' } }), '')
  assert.equal(audioToHTML(null), '')
  assert.equal(resolveAudio({ title: 'No file' }), null)
  assert.equal(audioToMarkdown({ asset: { url: 'https://cdn.example.com/a b.mp3' }, title: 'Talk [1]', duration: 61 }), '[Talk \\[1\\] (1:01)](https://cdn.example.com/a%20b.mp3)')
  assert.deepEqual([formatDuration(0), formatDuration(59.6), formatDuration(undefined)], ['0:00', '1:00', ''])
  assert.deepEqual([isoDuration(75), isoDuration(3600), isoDuration(0), isoDuration(null)], ['PT1M15S', 'PT1H', 'PT0S', ''])
})

// ---------------------------------------------------------------- demo

test('demo seed: a post and the field showcase play the synthesized chime', () => {
  const post = q('*[_id == "hello-world"][0].audio{title, duration, codec, "mime": asset->mimeType}')
  assert.deepEqual(post, { title: 'Hello world, read aloud', duration: 3, codec: 'pcm', mime: 'audio/wav' })
  const show = q('*[_id == "field-showcase"][0].episode{title, "cover": defined(cover.asset), "chapters": chapters[].title}')
  assert.deepEqual(show, { title: 'Summit jingle', cover: true, chapters: ['C', 'E', 'G'] })
  const v = app.content.actions(ctx, [{ actionType: 'edit', id: 'field-showcase', patch: { set: { 'episode.title': 'Summit jingle, edited' } } }], { dryRun: true }).validation[0] as { errors: { path: string }[] }
  assert.deepEqual(v.errors.filter((e) => e.path.startsWith('episode')), [])
})
