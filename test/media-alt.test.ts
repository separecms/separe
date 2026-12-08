// OO (media reliability): alt text inheritance from the media library (separe::imageAlt, required alt met by the
// asset's alt, the MCP imageValue) and deduplicated uploads that fill missing metadata. The demo media (TES-550) has
// its own tests: test/demo-media.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createHttpApp } from '../src/server/http.ts'
import { DEMO_PICTURES } from '../src/cli/seed/images.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { seededDemo } from './demo-seed.ts' // one seed per test run, a copy per file

const dir = mkdtempSync(join(tmpdir(), 'separe-media-alt-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
const pid = seeded.project.id
// The demo is English and German; these tests add Czech (falling back to German) as their own fixture.
app.admin.updateProject(pid, { settings: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }, { id: 'cs', title: 'Čeština' }], defaultLanguage: 'en', fallbacks: { cs: ['de'] } } as never } })
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
const q = (query: string, params: Record<string, unknown> = {}): any => (app.content.query(ctx, query, params, 'raw') as { result: unknown }).result

let n = 0
/** A distinct small JPEG per call (the stub "download"). */
const jpeg = async () => new Uint8Array(await sharp({ create: { width: 40 + n, height: 30, channels: 3, background: { r: (n++ * 37) % 255, g: 90, b: 160 } } }).jpeg().toBuffer())
/** The smallest bytes the sniffer reads as MP4. */
const mp4 = () => new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypisom'), 0, 0, 2, 0, ...new TextEncoder().encode('isomiso2'), n++])

test('separe::imageAlt: the field\'s alt wins; an empty one inherits the asset\'s English alt text in every locale', async () => {
  const alt = (id: string, lang: string, path = 'mainImage') => q(`*[_id == $id][0]{"a": separe::imageAlt(${path}, $lang)}.a`, { id, lang })
  // Hello world and its German translation get a photo with alt text in the library and none of their own.
  const coffee = 'Top-down view of a cup of black coffee, a spiral notebook and a brown pen on a table'
  const photo = await app.uploadAsset(ctx, await jpeg(), { kind: 'image', filename: 'coffee.jpg', altText: coffee })
  const image = { _type: 'image', asset: { _type: 'reference', _ref: photo.document._id } }
  app.content.mutate(ctx, [{ patch: { id: 'hello-world', set: { mainImage: image } } }, { patch: { id: 'hello-world--de', set: { mainImage: image } } }] as never)
  // The seed's German translation of the post (TES-431): the image (no alt of its own) is copied from the source.
  assert.equal(q('*[_id == "hello-world--de"][0].mainImage.asset._ref'), q('*[_id == "hello-world"][0].mainImage.asset._ref'))
  assert.equal(alt('hello-world', 'en'), coffee)
  assert.equal(alt('hello-world--de', 'de'), coffee, 'de falls back to the default alt text')
  assert.equal(alt('hello-world--de', 'cs'), coffee, 'cs → de → en')
  assert.equal(alt('connect-an-agent', 'de'), 'The Studio and the website side by side', 'own alt overrides')
  // Galleries and dereferenced values.
  const gallery = q('*[_id == "careers"][0].sections[_type == "gallery"][0].images[]{"a": separe::imageAlt(@, "cs")}.a') as string[]
  assert.equal(gallery[0], DEMO_PICTURES.workshop.alt)
  assert.equal(q('*[_id == "hello-world"][0]{"a": separe::imageAlt(mainImage{..., asset->}, "de")}.a'), coffee)
  // A German post with an English-only asset passes the required alt rule (no false "missing alt").
  const de = q('*[_id == "hello-world--de"][0]')
  assert.deepEqual(app.content.validateDocs(ctx, [de], { forPublish: true })[0].errors.filter((e) => e.path.startsWith('mainImage')), [])
  assert.equal(q('separe::imageAlt(null, "en")'), null)
})

test('separe::imageAlt: language fallbacks (cs → de) and the default alt; null when nothing is set', async () => {
  const a = await app.uploadAsset(ctx, await jpeg(), { kind: 'image', filename: 'fallback.jpg', altText: 'Default text' })
  const id = a.document._id
  app.content.mutate(ctx, [{ patch: { id, set: { altTextI18n: { de: 'Deutscher Text' } } } } as never])
  const alt = (lang: string, image: unknown = { _type: 'image', asset: { _type: 'reference', _ref: id } }) => q('separe::imageAlt($image, $lang)', { image, lang })
  assert.equal(alt('de'), 'Deutscher Text')
  assert.equal(alt('cs'), 'Deutscher Text', 'cs falls back to de (the fixture above)')
  assert.equal(alt('en'), 'Default text')
  assert.equal(alt('fr'), 'Default text', 'a language without its own alt text')
  assert.equal(alt('en', { asset: { _ref: id }, alt: { en: 'Localized own', de: 'Eigener' } }), 'Localized own')
  assert.equal(alt('de', { asset: { _ref: id }, alt: '   ' }), 'Deutscher Text', 'a blank alt inherits')
  const bare = await app.uploadAsset(ctx, await jpeg(), { kind: 'image', filename: 'bare.jpg' })
  assert.equal(alt('en', { asset: { _ref: bare.document._id } }), null)
})

test('validation: a required alt is met by the asset\'s alt text; without one it is still required (alt_text_missing)', async () => {
  const issues = (doc: Record<string, unknown>) => app.content.validateDocs(ctx, [doc], { forPublish: true })[0].errors.map((e) => `${e.path}:${e.code}`)
  const withAlt = q('*[_id == "hello-world"][0]') as Record<string, any>
  assert.equal(withAlt.mainImage.alt, undefined, 'none of its own (the test above)')
  assert.deepEqual(issues(withAlt).filter((i) => i.startsWith('mainImage')), [])
  const bare = await app.uploadAsset(ctx, await jpeg(), { kind: 'image', filename: 'no-alt.jpg' })
  const without = { ...withAlt, mainImage: { _type: 'image', asset: { _type: 'reference', _ref: bare.document._id } } }
  assert.deepEqual(issues(without).filter((i) => i.startsWith('mainImage')), ['mainImage.alt:alt_text_missing'])
  // QQ: one issue per image: the required alt field's issue is the alt_text_missing of the settings.media.altText policy.
  const all = app.content.validateDocs(ctx, [without], { forPublish: true })[0]
  assert.deepEqual([...all.errors, ...all.warnings].filter((e) => e.path.startsWith('mainImage')).map((e) => `${e.path}:${e.code}:${e.level}`), ['mainImage.alt:alt_text_missing:error'])
  // A German post accepts the asset's German alt even when the default one is missing.
  app.content.mutate(ctx, [{ patch: { id: bare.document._id, set: { altTextI18n: { de: 'Nur auf Deutsch' } } } } as never])
  assert.deepEqual(issues({ ...without, _id: 'hello-world--de', _lang: 'de' }).filter((i) => i.startsWith('mainImage')), [])
  assert.deepEqual(issues(without).filter((i) => i.startsWith('mainImage')), ['mainImage.alt:alt_text_missing'])
})

test('uploads: the same bytes again fill a missing title and alt text, never overwrite them', async () => {
  const bytes = await jpeg()
  const first = await app.uploadAsset(ctx, bytes, { kind: 'image', filename: 'dup.jpg' })
  assert.equal(first.document.altText, '')
  const again = await app.uploadAsset(ctx, bytes, { kind: 'image', filename: 'dup.jpg', altText: 'Filled later', title: 'Dup' })
  assert.equal(again.deduplicated, true)
  assert.equal(again.document.altText, 'Filled later')
  assert.equal(again.document.title, 'Dup')
  const third = await app.uploadAsset(ctx, bytes, { kind: 'image', filename: 'dup.jpg', altText: 'Other' })
  assert.equal(third.document.altText, 'Filled later')
})

test('MCP upload_asset: the alt text goes to the asset and imageValue inherits it (no alt copy)', async () => {
  const png = Buffer.from(await sharp({ create: { width: 12, height: 9, channels: 3, background: '#ff8800' } }).png().toBuffer()).toString('base64')
  const res = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${seeded.agentToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upload_asset', arguments: { dataUrl: `data:image/png;base64,${png}`, filename: 'orange.png', altText: 'An orange square' } } }) })
  const body = await res.json() as { result: { isError?: boolean; content: { text: string }[] } }
  assert.ok(!body.result.isError, body.result.content[0].text)
  const out = JSON.parse(body.result.content[0].text)
  assert.equal(out.asset.altText, 'An orange square')
  assert.deepEqual(out.imageValue, { _type: 'image', asset: { _type: 'reference', _ref: out.asset._id } })
  assert.equal(q('separe::imageAlt($v, "en")', { v: out.imageValue }), 'An orange square')
})

test('video probe: a fragmented MP4 (zero mvhd duration) gets its duration from the fragments', async () => {
  const { probeMedia } = await import('../src/media/probe.ts')
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
  const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]) }
  const full = (v: number, flags: number) => u32((v << 24) | flags)
  const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(1, 12); tkhd.writeUInt32BE(1080 * 65536, 76); tkhd.writeUInt32BE(1920 * 65536, 80)
  const mdhd = Buffer.concat([full(0, 0), u32(0), u32(0), u32(15360), u32(0), u32(0)])
  const frag = (base: number, durations: number[]) => box('moof', box('traf',
    box('tfhd', full(0, 0), u32(1)), box('tfdt', full(1, 0), Buffer.from(new BigUint64Array([BigInt(base)]).buffer).reverse()),
    box('trun', full(0, 0x100), u32(durations.length), ...durations.map(u32))))
  const file = Buffer.concat([
    box('ftyp', Buffer.from('isom'), u32(512), Buffer.from('isomiso2')),
    box('moov', box('mvhd', full(0, 0), u32(0), u32(0), u32(1000), u32(0), Buffer.alloc(80)),
      box('trak', box('tkhd', tkhd), box('mdia', box('mdhd', mdhd))), box('mvex', box('trex', full(0, 0), u32(1), u32(1), u32(256), u32(0), u32(0)))),
    frag(0, [15360, 15360]), box('mdat', Buffer.alloc(16)), frag(30720, [7680]), box('mdat', Buffer.alloc(16)),
  ])
  assert.deepEqual(probeMedia(new Uint8Array(file), 'video/mp4'), { duration: 2.5, width: 1080, height: 1920 })
})

test('file delivery: byte ranges for video seeking, a suffix longer than the file, and 416 past the end', async () => {
  const bytes = new Uint8Array(1000).map((_, i) => i % 251)
  bytes.set(mp4().subarray(0, 24))
  const up = await app.uploadAsset(ctx, bytes, { kind: 'file', filename: 'range.mp4' })
  const url = new URL(String(up.document.url)).pathname
  const get = (range?: string) => http.request(`http://cms.test${url}`, { headers: range ? { range } : {} })
  let r = await get('bytes=100-199')
  assert.equal(r.status, 206)
  assert.equal(r.headers.get('content-range'), 'bytes 100-199/1000')
  assert.equal(r.headers.get('content-type'), 'video/mp4')
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), bytes.subarray(100, 200))
  r = await get('bytes=900-')
  assert.equal(r.headers.get('content-range'), 'bytes 900-999/1000')
  r = await get('bytes=-5000')
  assert.equal(r.status, 206)
  assert.equal(r.headers.get('content-range'), 'bytes 0-999/1000')
  r = await get('bytes=5000-')
  assert.equal(r.status, 416)
  assert.equal(r.headers.get('content-range'), 'bytes */1000')
  r = await get()
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('accept-ranges'), 'bytes')
  assert.equal(r.headers.get('content-length'), '1000')
})
