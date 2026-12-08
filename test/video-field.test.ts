// TES-386: the `video` field type: normalization and validation (uploads, external sources, poster, WebVTT tracks,
// playback hints), the GROQ helpers (separe::videoSrc, videoPoster, videoTracks), WebVTT sniffing, the codec probe,
// typegen and JSON Schema, MCP upload_asset's videoValue and the SDK's resolveVideo / videoToHTML.
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createHttpApp } from '../src/server/http.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { sniff } from '../src/media/detect.ts'
import { probeMedia } from '../src/media/probe.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { videoProvider as serverProvider } from '../src/schema/fields/types/video.ts'
import { resolveVideo, videoToHTML, videoToMarkdown, videoEmbedUrl, videoProvider, fileAssetUrl, muxPlaybackId } from '../sdk/video.js'
import type { SchemaDefinition } from '../src/schema/types.ts'
import { securityHarness } from './security-helpers.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-video-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
const q = (query: string, params: Record<string, unknown> = {}): any => (app.content.query(ctx, query, params, 'raw') as { result: unknown }).result

const VIDEO_TYPE = {
  name: 'clipTest', type: 'document',
  fields: [
    { name: 'title', type: 'string' },
    { name: 'upload', type: 'video' },
    { name: 'any', type: 'video', options: { external: true } },
    { name: 'streams', type: 'video', options: { external: ['hls', 'mux'] } },
    { name: 'captioned', type: 'video', fields: [{ name: 'caption', type: 'string' }] },
  ],
}
const def = app.schemas.get(pid).def as SchemaDefinition
app.schemas.save(pid, { ...def, types: [...def.types, VIDEO_TYPE as never] }, { via: 'code', author: owner.id })

// ---------------------------------------------------------------- fixtures
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]) }
const full = () => u32(0)
/** A tiny MP4 header: 5 s at 1000 ticks, 1920 × 1080, H.264 sample description. */
function mp4(seedByte = 0): Uint8Array {
  const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(1, 12); tkhd.writeUInt32BE(1920 * 65536, 76); tkhd.writeUInt32BE(1080 * 65536, 80)
  const stsd = box('stsd', full(), u32(1), u32(86), Buffer.from('avc1', 'latin1'), Buffer.alloc(78))
  const moov = box('moov', box('mvhd', full(), u32(0), u32(0), u32(1000), u32(5000), Buffer.alloc(80)),
    box('trak', box('tkhd', tkhd), box('mdia', box('mdhd', full(), u32(0), u32(0), u32(1000), u32(5000), u32(0)), box('minf', box('stbl', stsd)))))
  return new Uint8Array(Buffer.concat([box('ftyp', Buffer.from('isom', 'latin1'), u32(512), Buffer.from('isomiso2avc1mp41', 'latin1')), moov, Buffer.from([seedByte])]))
}
const vtt = (text: string) => new TextEncoder().encode(`WEBVTT\n\n00:00.000 --> 00:01.500\n${text}\n`)
const png = async () => new Uint8Array(await sharp({ create: { width: 64, height: 36, channels: 3, background: '#2b3fd8' } }).png().toBuffer())

const video = (await app.uploadAsset(ctx, mp4(), { kind: 'file', filename: 'clip.mp4' })).document as Record<string, any>
const subsEn = (await app.uploadAsset(ctx, vtt('Hello'), { kind: 'file', filename: 'clip.en.vtt' })).document as Record<string, any>
const subsSk = (await app.uploadAsset(ctx, vtt('Ahoj'), { kind: 'file', filename: 'clip.sk.vtt' })).document as Record<string, any>
const poster = (await app.uploadAsset(ctx, await png(), { kind: 'image', filename: 'poster.png' })).document as Record<string, any>
const pdfLike = (await app.uploadAsset(ctx, new TextEncoder().encode('just some notes'), { kind: 'file', filename: 'notes.txt' })).document as Record<string, any>

let n = 0
function write(attributes: Record<string, unknown>) {
  const id = `clip-${++n}`
  const r = app.content.actions(ctx, [{ actionType: 'create', type: 'clipTest', id, attributes: { title: 'Clip', ...attributes } }])
  const v = r.validation[0] as { valid: boolean; errors: { path: string; code: string }[]; warnings: { path: string; code: string }[] }
  const doc = app.content.getDocuments(ctx.ds, [`drafts.${id}`])[0] as Record<string, any>
  return { id, doc, codes: v.errors.map((e) => `${e.path}:${e.code}`), warn: v.warnings.map((e) => `${e.path}:${e.code}`) }
}

// ---------------------------------------------------------------- media layer

test('uploads: WebVTT is sniffed as text/vtt (served as such), and the MP4 header gives duration, size and codec', () => {
  assert.equal(sniff(vtt('x')), 'text/vtt')
  assert.equal(sniff(new TextEncoder().encode('﻿WEBVTT - with a header\n\n')), 'text/vtt')
  assert.equal(sniff(new TextEncoder().encode('WEBVTTX not a caption file')), 'text/plain')
  assert.equal(subsEn.mimeType, 'text/vtt')
  assert.equal(subsEn.extension, 'vtt')
  assert.equal(video.mimeType, 'video/mp4')
  assert.deepEqual(probeMedia(mp4(), 'video/mp4'), { duration: 5, width: 1920, height: 1080, codec: 'h264' })
  assert.equal(video.metadata.codec, 'h264')
  assert.equal(video.metadata.duration, 5)
})

// ---------------------------------------------------------------- normalization and validation

test('video: an asset id or an asset document becomes a reference; a URL string becomes an external source', () => {
  const a = write({ upload: video._id, captioned: { asset: video, caption: 'Launch' } })
  assert.deepEqual(a.codes, [])
  assert.deepEqual(a.doc.upload, { _type: 'video', asset: { _type: 'reference', _ref: video._id } })
  assert.deepEqual(a.doc.captioned, { _type: 'video', asset: { _type: 'reference', _ref: video._id }, caption: 'Launch' })
  const b = write({ any: 'https://youtu.be/dQw4w9WgXcQ', streams: { url: 'https://stream.mux.com/abc123.m3u8', provider: 'youtube' } })
  assert.deepEqual(b.codes, [])
  assert.deepEqual(b.doc.any, { _type: 'video', url: 'https://youtu.be/dQw4w9WgXcQ', provider: 'youtube' })
  assert.equal(b.doc.streams.provider, 'mux', 'the provider comes from the URL, not the input')
})

test('video: the source rules (both set, uploads only, allowed providers, URL shape, asset MIME type)', () => {
  assert.ok(write({ any: { asset: video._id, url: 'https://example.com/a.mp4' } }).codes.includes('any.url:video_source_conflict'))
  assert.ok(write({ upload: 'https://example.com/a.mp4' }).codes.includes('upload.url:video_source_not_allowed'))
  assert.ok(write({ streams: 'https://vimeo.com/76979871' }).codes.includes('streams.url:video_source_not_allowed'))
  assert.deepEqual(write({ streams: 'https://cdn.example.com/live/index.m3u8' }).codes, [])
  assert.ok(write({ any: { url: 'ftp://example.com/a.mp4' } }).codes.includes('any.url:invalid_video_url'))
  assert.ok(write({ upload: { asset: pdfLike._id } }).codes.includes('upload.asset:asset_type'), 'a text file is not a video')
  assert.ok(write({ upload: { asset: 'file-missing-mp4' } }).codes.includes('upload.asset:asset_missing'))
})

test('video: poster, metadata, hints and tracks are validated; autoplay without mute warns', () => {
  const ok = write({ upload: {
    asset: video._id, poster: poster._id, posterTime: 1.5, duration: 5, width: 1920, height: 1080, codec: 'h264', alt: 'A product tour', description: 'Two minutes',
    autoplay: true, muted: true, loop: true, controls: false, playsInline: true,
    tracks: [{ kind: 'subtitles', srclang: 'en', label: 'English', asset: subsEn._id, default: true }, { kind: 'captions', lang: 'sk', asset: { _ref: subsSk._id } }],
  } })
  assert.deepEqual(ok.codes, [])
  assert.deepEqual(ok.warn, [])
  assert.deepEqual(ok.doc.upload.poster, { _type: 'image', asset: { _type: 'reference', _ref: poster._id } })
  assert.equal(ok.doc.upload.tracks[0]._type, 'videoTrack')
  assert.equal(ok.doc.upload.tracks[0].lang, 'en', 'srclang is accepted as lang')
  assert.equal(typeof ok.doc.upload.tracks[1]._key, 'string', 'tracks get keys')

  const bad = write({ upload: {
    asset: video._id, poster: video._id, duration: -1, autoplay: 'yes', extra: 1,
    tracks: [{ kind: 'karaoke', lang: 'english!', asset: video._id }, { kind: 'subtitles', lang: 'en' }],
  } })
  for (const c of ['upload.poster.asset:asset_missing', 'upload.duration:type_mismatch', 'upload.autoplay:type_mismatch', 'upload.tracks[0].kind:invalid_video_track',
    'upload.tracks[0].lang:invalid_video_track', 'upload.tracks[0].asset:asset_type', 'upload.tracks[1].asset:invalid_video_track']) assert.ok(bad.codes.includes(c), `${c} in ${bad.codes.join()}`)
  assert.ok(bad.warn.includes('upload.extra:unknown_field'), bad.warn.join())
  assert.ok(write({ upload: { asset: video._id, autoplay: true } }).warn.includes('upload.autoplay:video_autoplay_unmuted'))
})

test('video: a value without a source is empty for required; schema options are checked', () => {
  const t = app.schemas.get(pid).def as SchemaDefinition
  const req = { ...t, types: [...t.types, { name: 'reqVideo', type: 'document', fields: [{ name: 'v', type: 'video', validation: { required: true } }] } as never] }
  app.schemas.save(pid, req, { via: 'code', author: owner.id })
  const r = app.content.actions(ctx, [{ actionType: 'create', type: 'reqVideo', id: 'req-1', attributes: { v: { _type: 'video', alt: 'Nothing to play' } } }])
  assert.ok((r.validation[0] as { errors: { path: string; code: string }[] }).errors.some((e) => e.path === 'v' && e.code === 'required'))
  const bad = { ...t, types: [...t.types, { name: 'badVideo', type: 'document', fields: [{ name: 'v', type: 'video', options: { external: ['dailymotion'] } }] } as never] }
  assert.throws(() => app.schemas.save(pid, bad, { via: 'code', author: owner.id }), (e: any) => /external must be true, false or a list of/.test(JSON.stringify(e.details)))
})

// ---------------------------------------------------------------- GROQ

test('GROQ: separe::videoSrc, videoPoster and videoTracks resolve uploads, posters, tracks and external sources', () => {
  const up = write({ upload: { asset: video._id, width: 1920, poster: poster._id, tracks: [{ kind: 'subtitles', lang: 'en', asset: subsEn._id, default: true }, { kind: 'captions', lang: 'sk', asset: subsSk._id }] } })
  const r = q(`*[_id == $id][0]{"src": separe::videoSrc(upload), "poster": separe::videoPoster(upload), "small": separe::videoPoster(upload, {"w": 320, "fm": "webp"}), "tracks": separe::videoTracks(upload, "en")}`, { id: `drafts.${up.id}` })
  assert.equal(r.src, video.url)
  assert.match(r.poster, new RegExp(`^${poster.url.replace(/[.?]/g, '\\$&')}\\?w=1920&auto=format$`))
  assert.match(r.small, /\?w=320&fm=webp$/)
  assert.deepEqual(r.tracks, [
    { kind: 'subtitles', srclang: 'en', label: 'English', src: subsEn.url, default: true },
    { kind: 'captions', srclang: 'sk', label: 'Slovak', src: subsSk.url, default: false },
  ])
  const yt = write({ any: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', autoplay: true, muted: true, embed: { _type: 'embed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' } } })
  assert.deepEqual(yt.codes, [])
  const y = q('*[_id == $id][0]{"src": separe::videoSrc(any), "poster": separe::videoPoster(any), "tracks": separe::videoTracks(any)}', { id: `drafts.${yt.id}` })
  assert.deepEqual(y, { src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1', poster: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', tracks: [] })
  const mux = q('{"src": separe::videoSrc($v), "poster": separe::videoPoster($v)}', { v: { _type: 'video', url: 'https://stream.mux.com/abc123.m3u8' } })
  assert.deepEqual(mux, { src: 'https://stream.mux.com/abc123.m3u8', poster: 'https://image.mux.com/abc123/thumbnail.webp' })
  assert.equal(q('separe::videoSrc($v)', { v: 'not a video' }), null)
  assert.equal(q('separe::videoTracks($v)', { v: null }), null)
  assert.ok(q('count(*[references($id)])', { id: subsEn._id }) >= 1, 'tracks reference their files (usage, delete protection)')
})

// ---------------------------------------------------------------- typegen, JSON Schema, agents

test('typegen and JSON Schema describe the video value', () => {
  const schema = app.schemas.get(pid).def as SchemaDefinition
  const ts = generateTypes(schema, ['en'])
  assert.match(ts, /export interface SepareVideo \{ _type\?: "video"; asset\?: Reference<"separe\.fileAsset">; url\?: string; provider\?: "youtube" \| "vimeo" \| "mux" \| "hls" \| "url"/)
  assert.match(ts, /export interface SepareVideoTrack \{/)
  assert.match(ts, /upload\?: SepareVideo\n/)
  assert.match(ts, /captioned\?: SepareVideo & \{/)
  const js = schemaJsonSchema(schema, { locales: ['en'], type: 'clipTest' }) as any
  assert.ok(js.$defs['separe.video'] && js.$defs['separe.image'] && js.$defs['separe.reference'] && js.$defs['separe.embed'])
})

test('MCP upload_asset returns a ready videoValue with the probed metadata', async () => {
  const b64 = Buffer.from(mp4(7)).toString('base64')
  const res = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${seeded.agentToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upload_asset', arguments: { dataUrl: `data:video/mp4;base64,${b64}`, filename: 'tour.mp4' } } }) })
  const body = await res.json() as { result: { isError?: boolean; content: { text: string }[] } }
  assert.ok(!body.result.isError, body.result.content[0].text)
  const out = JSON.parse(body.result.content[0].text)
  assert.deepEqual(out.videoValue, { _type: 'video', asset: { _type: 'reference', _ref: out.asset._id }, mimeType: 'video/mp4', duration: 5, width: 1920, height: 1080, codec: 'h264' })
  assert.ok(out.fileValue, 'fileValue stays for file fields')
  assert.deepEqual(write({ upload: out.videoValue }).codes, [])
})

test('the field type explains itself to agents (field-types catalogue)', async () => {
  const res = await http.request('http://cms.test/v1/field-types', { headers: { authorization: `Bearer ${seeded.agentToken}` } })
  const { fieldTypes } = (await res.json()) as { fieldTypes: { name: string; agentHint: string; groq?: string }[] }
  const v = fieldTypes.find((t) => t.name === 'video')!
  assert.ok(v, 'video is listed')
  assert.match(v.agentHint, /videoValue/)
  assert.match(v.groq!, /separe::videoSrc/)
})

test('files of public datasets carry CORS for <video crossorigin> and cross-origin <track>s; private datasets do not', async () => {
  const h = await securityHarness()
  try {
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
    const up = async (dataset: string) => {
      const r = await h.call('POST', `/p/${h.pid}/v1/assets/files/${dataset}`, { raw: vtt(`in ${dataset}`), headers: { 'content-type': 'text/vtt' } })
      assert.ok(r.status < 300, r.text)
      return String(r.json.document.url)
    }
    const pub = await h.http.request(await up('production'), { headers: { origin: 'https://site.example', range: 'bytes=0-' } })
    assert.equal(pub.status, 206)
    assert.equal(pub.headers.get('access-control-allow-origin'), '*')
    assert.match(pub.headers.get('content-type') ?? '', /^text\/vtt/)
    const priv = await h.http.request(await up('secret'), { headers: { origin: 'https://site.example' } })
    assert.equal(priv.status, 200, 'the uploader\'s signed URL')
    assert.equal(priv.headers.get('access-control-allow-origin'), null)
  } finally { h.cleanup() }
})

// ---------------------------------------------------------------- SDK

test('SDK: videoProvider agrees with the server, embed URLs, file URLs from ids and Mux ids', () => {
  for (const u of ['https://youtu.be/abc', 'https://www.youtube.com/watch?v=abc', 'https://vimeo.com/123', 'https://stream.mux.com/x.m3u8', 'https://cdn.example.com/a/b.m3u8', 'https://cdn.example.com/a.mp4', 'ftp://x', 'nope']) {
    assert.equal(videoProvider(u) ?? undefined, serverProvider(u), u)
  }
  assert.equal(videoEmbedUrl('https://youtu.be/dQw4w9WgXcQ', { loop: true, controls: false }), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?loop=1&playlist=dQw4w9WgXcQ&controls=0')
  assert.equal(videoEmbedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
  assert.equal(videoEmbedUrl('https://vimeo.com/76979871', { muted: true }), 'https://player.vimeo.com/video/76979871?muted=1')
  assert.equal(videoEmbedUrl('https://example.com/a.mp4'), null)
  assert.equal(fileAssetUrl('file-abc123-mp4', { baseUrl: 'https://cdn.example.com', projectId: 'p1', dataset: 'production' }), 'https://cdn.example.com/files/p1/production/abc123.mp4')
  assert.equal(fileAssetUrl({ _ref: 'file-abc123-mp4' }, { baseUrl: '/media/files' }), '/media/files/abc123.mp4')
  assert.equal(fileAssetUrl({ _ref: 'file-abc123-mp4' }), null)
  assert.equal(muxPlaybackId('https://stream.mux.com/abc123.m3u8?token=x'), 'abc123')
})

test('SDK: resolveVideo and videoToHTML render uploads with tracks, iframes for YouTube and escape everything', () => {
  const config = { baseUrl: 'https://cdn.example.com', projectId: 'p1', dataset: 'production' }
  const v = resolveVideo({ asset: { _ref: 'file-abc123-mp4' }, width: 1280, height: 720, alt: 'Tour "1"', autoplay: true, tracks: [{ kind: 'captions', lang: 'en', asset: { _ref: 'file-def456-vtt' } }] }, config)!
  assert.equal(v.kind, 'video')
  assert.equal(v.src, 'https://cdn.example.com/files/p1/production/abc123.mp4')
  assert.equal(v.type, 'video/mp4')
  assert.equal(v.muted, true, 'autoplay implies muted')
  assert.equal(v.aspectRatio, 1280 / 720)
  assert.deepEqual(v.tracks, [{ kind: 'captions', srclang: 'en', label: 'English', src: 'https://cdn.example.com/files/p1/production/def456.vtt', default: false }])
  const html = videoToHTML({ asset: { _ref: 'file-abc123-mp4' }, alt: 'Tour "1"', tracks: [{ kind: 'captions', lang: 'en', asset: { _ref: 'file-def456-vtt' } }] }, config)
  assert.equal(html, '<video aria-label="Tour &quot;1&quot;" controls playsinline crossorigin="anonymous" preload="metadata"><source src="https://cdn.example.com/files/p1/production/abc123.mp4" type="video/mp4"><track kind="captions" srclang="en" label="English" src="https://cdn.example.com/files/p1/production/def456.vtt"></video>')
  const yt = videoToHTML({ url: 'https://youtu.be/dQw4w9WgXcQ', embed: { title: 'Trailer <1>' } })
  assert.match(yt, /^<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ" title="Trailer &lt;1&gt;"/)
  assert.equal(videoToHTML({ url: 'javascript:alert(1)' }), '')
  assert.equal(videoToHTML(null), '')
  assert.equal(resolveVideo({ url: 'https://stream.mux.com/abc.m3u8' })!.type, 'application/x-mpegURL')
  assert.equal(videoToMarkdown({ url: 'https://vimeo.com/123', alt: 'Demo' }), '[Demo](https://vimeo.com/123)')
})

test('SDK: <Video> from separe/react renders the player tree and attaches hls.js only when needed (React stubbed)', async () => {
  const stub = 'data:text/javascript,' + encodeURIComponent('export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })')
  const hooks = registerHooks({ resolve: (specifier, ctx, next) => (specifier === 'react' ? { url: stub, shortCircuit: true } : next(specifier, ctx)) })
  try {
    const { Video } = await import('../sdk/react.js')
    type El = { type: string; props: Record<string, any>; children: El[] }
    const config = { baseUrl: 'https://cdn.example.com', projectId: 'p1', dataset: 'production' }
    const v = Video({ value: { asset: { _ref: 'file-abc123-mp4' }, width: 1280, height: 720, loop: true, tracks: [{ kind: 'subtitles', lang: 'sk', asset: { _ref: 'file-def456-vtt' } }] }, options: config, className: 'hero', 'data-x': 1 }) as El
    assert.equal(v.type, 'video')
    assert.deepEqual([v.props.className, v.props.loop, v.props.controls, v.props.playsInline, v.props.crossOrigin, v.props['data-x'], v.props.style.aspectRatio], ['hero', true, true, true, 'anonymous', 1, String(1280 / 720)])
    assert.equal(v.props.ref, undefined, 'no ref without hls: server-component safe')
    assert.deepEqual(v.children.map((c) => c.type), ['source', 'track'])
    assert.equal(v.children[1].props.srcLang, 'sk')
    const yt = Video({ value: { url: 'https://youtu.be/dQw4w9WgXcQ' } }) as El
    assert.equal(yt.type, 'iframe')
    assert.equal(yt.props.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
    assert.equal(Video({ value: null }), null)
    // TES-391: as a @portabletext/react type component, the renderer's props stay off the element.
    const pt = Video({ value: { _type: 'video', _key: 'k', url: 'https://example.com/a.mp4' }, isInline: false, index: 2, renderNode: () => null }) as El
    assert.deepEqual([pt.type, 'isInline' in pt.props, 'index' in pt.props, 'renderNode' in pt.props], ['video', false, false, false])

    let created = 0, destroyed = 0
    class Hls { static isSupported() { return true } loadSource(src: string) { assert.equal(src, 'https://stream.mux.com/abc.m3u8') } attachMedia() { created++ } destroy() { destroyed++ } }
    const hls = Video({ value: { url: 'https://stream.mux.com/abc.m3u8' }, hls: Hls }) as El
    const el = { canPlayType: () => '', isConnected: true }
    const cleanup = hls.props.ref(el)
    hls.props.ref(el) // a re-render keeps the player
    assert.equal(created, 1)
    cleanup(); await new Promise((r) => setTimeout(r, 0))
    assert.equal(destroyed, 0, 'still in the page')
    el.isConnected = false
    cleanup(); await new Promise((r) => setTimeout(r, 0))
    assert.equal(destroyed, 1)
    const native = Video({ value: { url: 'https://stream.mux.com/abc.m3u8' }, hls: Hls }) as El
    native.props.ref({ canPlayType: () => 'maybe', isConnected: true })
    assert.equal(created, 1, 'Safari plays HLS itself')
  } finally { hooks.deregister() }
})
