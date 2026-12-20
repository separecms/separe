// TES-550: the demo's Pexels photos and videos. The manifest in the repository (shape, limits, coverage), the fetch
// against a local HTTP server (download, idempotence, resume, a checksum mismatch, the limits, the derived formats),
// and the seed with a small fixture cache made by that fetch. Nothing here touches the network.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { checkDemoMediaManifest, fetchDemoMediaForSeed, fetchDemoMedia, loadDemoMediaManifest, readDemoMediaCache, DEMO_MEDIA_LIMITS, type DemoMediaItem, type DemoMediaManifest } from '../src/cli/demo-media.ts'
import { DEMO_PICTURES } from '../src/cli/seed/images.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { seed } from '../src/cli/seed.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { assetFolders } from '../src/media/folders.ts'
import { mediaLibrary } from '../src/media/library.ts'
import type { Ctx } from '../src/content/service.ts'

const tmp = mkdtempSync(join(tmpdir(), 'separe-demo-media-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const manifest = loadDemoMediaManifest()
const MB = 1024 * 1024
const ratio = (i: { width: number; height: number }) => i.width / i.height

test('manifest: Pexels files with checksums, credits, alt text in English and German, within the limits', () => {
  assert.deepEqual(checkDemoMediaManifest(manifest), [])
  const images = manifest.items.filter((i) => i.kind === 'image'), videos = manifest.items.filter((i) => i.kind === 'video')
  assert.ok(images.length >= 20 && images.length + manifest.derived.length <= DEMO_MEDIA_LIMITS.images, `${images.length} images`)
  assert.ok(videos.length >= 6 && videos.length <= DEMO_MEDIA_LIMITS.videos, `${videos.length} videos`)
  assert.ok(manifest.items.reduce((s, i) => s + i.bytes, 0) <= DEMO_MEDIA_LIMITS.totalBytes - 10 * MB, 'room for the derived files')
  assert.equal(manifest.license, 'Pexels License')
  for (const i of manifest.items) {
    assert.match(i.url, i.kind === 'image' ? /^https:\/\/images\.pexels\.com\/photos\/\d+\/[\w.-]+\.jpe?g(\?[\w=&.-]*)?$/ : /^https:\/\/videos\.pexels\.com\/video-files\/\d+\/[\w-]+\.mp4$/, i.key)
    assert.ok(i.url.includes(`/${i.pexelsId}/`), `${i.key}: the URL is the item's Pexels id`)
    assert.match(i.page, new RegExp(`^https://www\\.pexels\\.com/(photo|video)/[\\w-]+-${i.pexelsId}/$`), i.key)
    assert.ok(i.photographer.trim() && i.demonstrates.trim() && i.description.trim() && i.title.trim(), i.key)
    assert.ok(i.tags.length >= 3 && i.tags.length <= 6, i.key)
    assert.equal(i.format, i.kind === 'image' ? 'jpeg' : 'mp4')
    assert.match(i.aspect, /^\d+:\d+$/)
    const [a, b] = i.aspect.split(':').map(Number)
    assert.ok(Math.abs(ratio(i) - a / b) / (a / b) < 0.06, `${i.key}: ${i.width}×${i.height} is ${i.aspect}`)
    assert.match(i.folder, /^(Photography\/[A-Z][\w ]+|Video)$/, i.key)
    if (i.replaces) assert.ok(i.replaces === 'clip' ? i.kind === 'video' : i.kind === 'image' && i.replaces in DEMO_PICTURES, `${i.key} replaces ${i.replaces}`)
  }
  for (const i of [...images, ...manifest.derived]) {
    assert.ok(i.alt && i.alt.length > 30 && /^[\x20-\x7e]+$/.test(i.alt), `${i.key}: descriptive English alt`)
    assert.ok(i.altI18n?.de && i.altI18n.de.length > 30 && i.altI18n.de !== i.alt, `${i.key}: German alt text (the demo's second language)`)
  }
  const alts = [...images, ...manifest.derived].map((i) => i.alt)
  assert.equal(new Set(alts).size, alts.length, 'unique alt texts')
  assert.equal(new Set([...manifest.items, ...manifest.derived].map((i) => i.title)).size, manifest.items.length + manifest.derived.length, 'unique titles')
  // Every drawn picture is replaced at most once; the sample clip has one stand-in.
  const replaces = manifest.items.map((i) => i.replaces).filter(Boolean)
  assert.equal(new Set(replaces).size, replaces.length)
  assert.ok(replaces.includes('clip'))
})

test('manifest coverage: every frame, small to very large, every format, video in landscape and portrait', () => {
  const images = manifest.items.filter((i) => i.kind === 'image'), videos = manifest.items.filter((i) => i.kind === 'video')
  const aspects = new Set(images.map((i) => i.aspect))
  for (const a of ['16:9', '3:2', '2:3', '9:16', '1:1', '4:5']) assert.ok(aspects.has(a), `an image in ${a}`)
  assert.ok(images.some((i) => ratio(i) >= 21 / 9 - 0.05), 'a panorama, 21:9 or wider')
  const long = images.map((i) => Math.max(i.width, i.height))
  assert.ok(Math.min(...long) <= 700, 'a small image (about 640 px)')
  assert.ok(Math.max(...long) >= 5500, 'a very large image (about 6000 px)')
  assert.deepEqual([...new Set(manifest.derived.map((d) => d.format))].sort(), ['avif', 'gif', 'png', 'webp'])
  assert.ok(manifest.derived.some((d) => d.recipe === 'cutout' && d.format === 'png'), 'a PNG with transparency')
  assert.ok(videos.some((v) => v.width > v.height) && videos.some((v) => v.height > v.width && v.aspect === '9:16'), 'landscape and 9:16 video')
  assert.ok(videos.some((v) => v.width >= 1920 || v.height >= 1920), 'at least one 1080p video')
  for (const v of videos) assert.ok(v.duration! <= DEMO_MEDIA_LIMITS.videoSeconds && v.bytes <= DEMO_MEDIA_LIMITS.videoBytes, v.key)
})

test('manifest limits: too many videos, a long or heavy video and a large total are refused before any download', async () => {
  const video = manifest.items.find((i) => i.kind === 'video')!
  const many = { ...manifest, items: [...manifest.items, ...Array.from({ length: 9 }, (_, n) => ({ ...video, key: `extra-${n}`, filename: `extra-${n}.mp4`, title: `Extra ${n}` }))] }
  assert.ok(checkDemoMediaManifest(many).some((p) => /videos, more than 8/.test(p)))
  const heavy = { ...manifest, items: [{ ...video, bytes: 21 * MB, duration: 16 }] }
  const problems = checkDemoMediaManifest(heavy)
  assert.ok(problems.some((p) => /more than 20\.0 MB for a video/.test(p)) && problems.some((p) => /at most 15 s/.test(p)), problems.join('; '))
  const big = { ...manifest, items: manifest.items.map((i) => ({ ...i, bytes: i.kind === 'image' ? 10 * MB : i.bytes })) }
  assert.ok(checkDemoMediaManifest(big).some((p) => /the downloads are .+ more than 150\.0 MB/.test(p)))
  let calls = 0
  const r = await fetchDemoMedia({ dir: join(tmp, 'refused'), manifest: heavy, fetch: (async () => { calls++; throw new Error('no') }) as typeof fetch })
  assert.equal(calls, 0)
  assert.equal(r.ok, false)
  assert.ok(!existsSync(join(tmp, 'refused')), 'nothing written')
})

// ---------------------------------------------------------------- a fixture cache, served by a local HTTP server

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]) }
/** The smallest MP4 the probe reads: a duration (mvhd) and a frame size (tkhd). */
function tinyMp4(seconds: number, w: number, h: number, salt: number): Buffer {
  const tkhd = Buffer.alloc(84); tkhd.writeUInt32BE(1, 12); tkhd.writeUInt32BE(w * 65536, 76); tkhd.writeUInt32BE(h * 65536, 80)
  return Buffer.concat([box('ftyp', Buffer.from('isom'), u32(512), Buffer.from('isomiso2')),
    box('moov', box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(Math.round(seconds * 1000)), Buffer.alloc(80)), box('trak', box('tkhd', tkhd))),
    box('mdat', Buffer.alloc(64, salt))])
}
/** A small file per item, in its frame: a product on white for the cut-out, flat colours for the rest. */
async function fixtureBytes(i: DemoMediaItem, n: number): Promise<Buffer> {
  if (i.kind === 'video') return tinyMp4(Math.min(i.duration ?? 5, 10), i.width, i.height, n)
  const h = 40, w = Math.max(12, Math.round(h * ratio(i)))
  const white = manifest.derived.some((d) => d.recipe === 'cutout' && d.from === i.key)
  const base = sharp({ create: { width: w, height: h, channels: 3, background: white ? '#ffffff' : { r: (n * 47) % 256, g: (n * 89) % 256, b: 160 } } })
  // Two dark blocks with white between them (the gap between two ear cups): the cut-out keeps the gap transparent.
  const mark = await sharp({ create: { width: 5, height: 14, channels: 3, background: '#20304a' } }).png().toBuffer()
  return base.composite([{ input: mark, top: 13, left: 3 }, { input: mark, top: 13, left: w - 8 }]).jpeg({ quality: 90 }).toBuffer()
}

const files = new Map<string, Buffer>()
const tamper = new Set<string>(), oversize = new Set<string>()
const requests: { path: string; range?: string }[] = []
const server = createServer((req: IncomingMessage, res) => {
  const path = new URL(req.url!, 'http://x').pathname.slice(1)
  requests.push({ path, range: req.headers.range })
  let body = files.get(path)
  if (!body) { res.writeHead(404).end(); return }
  if (tamper.has(path)) { body = Buffer.from(body); body[body.length - 1] ^= 0xff }
  if (oversize.has(path)) body = Buffer.concat([body, Buffer.alloc(100)])
  const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
  if (m) {
    const from = Number(m[1])
    res.writeHead(206, { 'content-length': body.length - from, 'content-range': `bytes ${from}-${body.length - 1}/${body.length}`, 'content-type': 'application/octet-stream' })
    res.end(body.subarray(from))
    return
  }
  res.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' }).end(body)
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

// The fixture: the real manifest's keys, texts and placements, with small files on the local server. The derived
// files are made small too.
const fixture: DemoMediaManifest = { ...manifest, items: [], derived: manifest.derived.map((d) => ({ ...d, width: 32, ...(d.height ? { height: 18 } : {}) })) }
for (const [n, i] of manifest.items.entries()) {
  const bytes = await fixtureBytes(i, n)
  files.set(i.filename, bytes)
  fixture.items.push({ ...i, url: `${base}/${i.filename}`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
}
const cache = join(tmp, 'cache')
const sum = (dir: string, f: string) => createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')

test('fetch: downloads and checks every file, derives PNG, WebP, AVIF and GIF; a second run downloads nothing', async () => {
  const dry = await fetchDemoMedia({ dir: cache, manifest: fixture, dryRun: true })
  assert.ok(dry.items.every((r) => r.status === 'missing') && !existsSync(cache), 'a dry run writes nothing')
  assert.equal(requests.length, 0)
  const lines: string[] = []
  const r = await fetchDemoMedia({ dir: cache, manifest: fixture, log: (l) => lines.push(l) })
  assert.equal(r.ok, true, JSON.stringify(r, null, 2))
  assert.ok(r.items.every((x) => x.status === 'downloaded'))
  assert.ok(r.derived.every((x) => x.status === 'made'))
  for (const i of fixture.items) assert.equal(sum(cache, i.filename), i.sha256)
  assert.equal(r.totalBytes, r.items.reduce((s, x) => s + x.bytes, 0) + r.derived.reduce((s, x) => s + x.bytes, 0))
  const meta = async (key: string) => sharp(readFileSync(join(cache, fixture.derived.find((d) => d.key === key || d.format === key)!.filename)), { animated: true }).metadata()
  const png = await meta('png'), gif = await meta('gif'), avif = await meta('avif'), webp = await meta('webp')
  assert.equal(png.format, 'png'); assert.equal(png.hasAlpha, true)
  const { data, info } = await sharp(readFileSync(join(cache, fixture.derived.find((d) => d.format === 'png')!.filename))).raw().toBuffer({ resolveWithObject: true })
  assert.ok(info.channels === 4 && data.some((_, k) => k % 4 === 3 && data[k] === 0), 'transparent pixels where the white background was')
  assert.equal(gif.format, 'gif'); assert.equal(gif.pages, 8)
  assert.equal(avif.format, 'heif'); assert.equal(webp.format, 'webp')
  assert.ok(lines.some((l) => /✓ .+ made from /.test(l)))

  requests.length = 0
  const again = await fetchDemoMedia({ dir: cache, manifest: fixture })
  assert.equal(again.ok, true)
  assert.ok(again.items.every((x) => x.status === 'cached') && again.derived.every((x) => x.status === 'cached'))
  assert.equal(requests.length, 0, 'idempotent: nothing downloaded again')
})

test('fetch: a broken download resumes with a Range request; a wrong checksum or an oversized file is refused and removed', async () => {
  const dir = join(tmp, 'resume')
  const [a, b, c] = fixture.items.filter((i) => i.kind === 'image')
  const full = files.get(a.filename)!
  await fetchDemoMedia({ dir, manifest: { ...fixture, items: [a], derived: [] } })
  rmSync(join(dir, a.filename))
  writeFileSync(join(dir, `${a.filename}.part`), full.subarray(0, Math.floor(full.length / 2)))
  requests.length = 0
  const resumed = await fetchDemoMedia({ dir, manifest: { ...fixture, items: [a], derived: [] } })
  assert.equal(resumed.items[0].status, 'resumed')
  assert.equal(requests[0].range, `bytes=${Math.floor(full.length / 2)}-`)
  assert.equal(sum(dir, a.filename), a.sha256)
  assert.ok(!existsSync(join(dir, `${a.filename}.part`)))

  tamper.add(b.filename); oversize.add(c.filename)
  try {
    const r = await fetchDemoMedia({ dir, manifest: { ...fixture, items: [a, b, c], derived: [] } })
    assert.equal(r.ok, false)
    const by = Object.fromEntries(r.items.map((x) => [x.key, x]))
    assert.equal(by[a.key].status, 'cached')
    assert.equal(by[b.key].status, 'failed')
    assert.match(by[b.key].error!, /checksum mismatch/)
    assert.equal(by[c.key].status, 'failed')
    assert.match(by[c.key].error!, /the server sends \d+ bytes, the manifest says \d+/)
    for (const x of [b, c]) assert.ok(!existsSync(join(dir, x.filename)) && !existsSync(join(dir, `${x.filename}.part`)), `${x.key}: nothing left`)
  } finally { tamper.clear(); oversize.clear() }

  // A video longer than the limit is refused after the download, even when the manifest says less.
  const video = fixture.items.find((i) => i.kind === 'video')!
  const long = tinyMp4(30, 640, 360, 7)
  files.set('long.mp4', long)
  const r = await fetchDemoMedia({ dir, manifest: { ...fixture, items: [{ ...video, poster: undefined, key: 'long', filename: 'long.mp4', url: `${base}/long.mp4`, bytes: long.length, sha256: createHash('sha256').update(long).digest('hex') }], derived: [] } })
  assert.match(r.items[0].error!, /the video is 30 s, the limit is 15 s/)
  assert.ok(!existsSync(join(dir, 'long.mp4')))
})

test('readDemoMediaCache: only files that match the manifest; an empty or missing cache gives nothing', async () => {
  assert.deepEqual(await readDemoMediaCache(join(tmp, 'none'), fixture), { items: [], derived: [] })
  const all = await readDemoMediaCache(cache, fixture)
  assert.equal(all.items.length, fixture.items.length)
  assert.equal(all.derived.length, fixture.derived.length)
  const changed = { ...fixture, items: fixture.items.map((i, n) => (n === 0 ? { ...i, sha256: '0'.repeat(64) } : i)) }
  assert.equal((await readDemoMediaCache(cache, changed)).items.length, fixture.items.length - 1)
})

test('separe demo --photos: offline, every file fails and the seed goes on with what is there', async () => {
  const out: string[] = []
  const ok = await fetchDemoMediaForSeed(join(tmp, 'empty-cache'), { print: (l: string) => out.push(l), fetch: (async () => { throw new Error('offline') }) as typeof fetch })
  assert.equal(ok, false)
  assert.match(out.join('\n'), new RegExp(`0 cached, 0 downloaded, ${manifest.items.length} failed`))
  assert.match(out.join('\n'), /run separe demo --photos again to retry them/)
})

test('seed with the demo media cache: photos and videos with credits, folders and German alt text, placed in the content', { timeout: 120_000 }, async () => {
  const realFetch = globalThis.fetch
  const fetched: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => { fetched.push(String(input)); throw new Error('no network in the seed') }) as typeof fetch
  const dir = join(tmp, 'data')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  const log = console.log
  let out = ''
  console.log = (s: string) => { out += s }
  let seeded
  try { seeded = await seed(app, { secondOrganization: false, useCases: false, mediaCache: cache, mediaManifest: fixture }) } finally { console.log = log; globalThis.fetch = realFetch }
  assert.deepEqual(fetched.filter((u) => !u.startsWith('http://cms.test')), [], 'the seed never fetches')
  assert.match(out, new RegExp(`Media: {9}${fixture.items.length + fixture.derived.length} Pexels photos, videos and derived formats`))
  const pid = seeded.project.id
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
  const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid)), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') }
  const q = (query: string, params: Record<string, unknown> = {}): any => (app.content.query(ctx, query, params, 'raw') as { result: unknown }).result
  const asset = (key: string) => q('*[_type in ["separe.imageAsset", "separe.fileAsset"] && originalFilename == $f][0]', { f: [...fixture.items, ...fixture.derived].find((i) => i.key === key)!.filename })

  // Metadata: credit, source, licence, alt text in English and German.
  const tatras = fixture.items.find((i) => i.replaces === 'mountains')!
  const a = asset(tatras.key)
  assert.equal(a.creditLine, `Photo: ${tatras.photographer} / Pexels`)
  assert.deepEqual(a.source, { name: 'Pexels', url: tatras.page, id: String(tatras.pexelsId) })
  assert.equal(a.license, 'Pexels License')
  assert.equal(a.altText, tatras.alt)
  assert.deepEqual(a.altTextI18n, tatras.altI18n)
  const video = fixture.items.find((i) => i.kind === 'video')!
  assert.equal(asset(video.key).creditLine, `Video: ${video.photographer} / Pexels`)
  assert.equal(asset(video.key).mimeType, 'video/mp4')

  // Folders: Photography › …, Video, Formats.
  const paths = assetFolders(app).list(ctx).folders.map((f) => f.path)
  for (const p of new Set([...fixture.items, ...fixture.derived].map((i) => i.folder.replace(/\//g, ' / ')))) assert.ok(paths.includes(p), p)
  assert.ok(paths.includes('Illustrations'), 'the drawn pictures stay in the library')

  // The photo stands in for the drawn picture, without the drawing's alt; the website's alt is the photo's, also in German.
  const notebook = fixture.items.find((i) => i.replaces === 'notebook')!
  const hello = q('*[_id == "hello-world"][0]{ mainImage, "de": separe::imageAlt(mainImage, "de"), "en": separe::imageAlt(mainImage, "en") }')
  assert.equal(hello.mainImage.asset._ref, asset(notebook.key)._id)
  assert.equal(hello.mainImage.alt, undefined)
  assert.deepEqual([hello.en, hello.de], [notebook.alt, notebook.altI18n!.de])
  const story = q('*[_id == "summit-venue-photo-story"][0].body[_type == "gallery"][0].images[]')
  assert.ok(story.every((i: any) => !i.alt && i.caption), 'gallery images keep their captions, the alt comes from the photo')
  assert.ok(story.some((i: any) => i.hotspot || i.crop), 'and their crops and hotspots')

  // Placements: a team gallery, the split and full-bleed heroes, video in landscape and portrait, five formats.
  assert.ok(q('count(*[_id == "about"][0].sections[_type == "gallery" && _key == "media-team"][0].images)') >= 3)
  assert.ok(q('*[_id == "about"][0].sections[_type == "video"][0].file.asset._ref'))
  assert.equal(q('*[_id == "team"][0].sections[0].variant'), 'split')
  assert.equal(q('*[_id == "services"][0].sections[0].variant'), 'background')
  const videos = q('*[_id == "video-on-a-fast-website"][0].body[_type == "video"]{ "ref": asset._ref, width, height, "poster": defined(poster) }')
  assert.equal(videos.length, 2)
  assert.ok(videos.every((v: any) => v.ref && v.poster))
  assert.ok(videos[0].width > videos[0].height && videos[1].height > videos[1].width, 'landscape, then portrait')
  const formats = q('*[_id == "web-design"][0].sections[_key == "media-formats"][0].images[].asset->mimeType')
  assert.deepEqual([...formats].sort(), ['image/avif', 'image/gif', 'image/png', 'image/webp'])
  const showcase = q('*[_id == "field-showcase"][0]{ clip, "src": separe::videoSrc(clip) }')
  assert.equal(showcase.clip.asset._ref, asset('video-4k')._id)
  assert.match(showcase.src, /^http:\/\/cms\.test\/.+\.mp4$/)
  // The sample clip is the uploaded Pexels clip everywhere (the Careers hero, the article block), with its poster.
  const careers = q('*[_id == "careers"][0].sections[0].clip')
  assert.ok(careers.asset._ref && !careers.url && careers.poster)

  // TES-547 with the cache: the image editor demo fixes the Tatras photo the content shows (as the drawn lake without it).
  const lib = mediaLibrary(app)
  const photo = q('*[_type == "separe.imageAsset" && title == $t && !defined(replacedBy)][0]', { t: tatras.title }) as { _id: string; metadata: { dimensions: { width: number; height: number } }; altText: string; creditLine: string; folder?: string }
  const versions = lib.versions(ctx, lib.get(ctx, photo._id))
  assert.equal(versions.length, 3, 'the fixed file, the sideways upload and the first upload')
  assert.equal(versions[0]._id, photo._id)
  const sideways = versions[1].dimensions as { width: number; height: number }
  assert.deepEqual([photo.metadata.dimensions.width, photo.metadata.dimensions.height], [sideways.height, sideways.width])
  assert.equal(photo.altText, tatras.alt, 'the alt text was kept')
  assert.equal(photo.creditLine, `Photo: ${tatras.photographer} / Pexels`, 'and the credit')
  assert.ok(q(`count(*[references("${photo._id}")])`) > 0, 'the content uses the fixed file')
  const folder = (lib.get(ctx, photo._id) as { folder?: string }).folder
  assert.equal(folder, assetFolders(app).list(ctx).folders.find((f) => f.path === 'Photography / Nature')!.id, 'it stays in its Photography folder')
  for (const v of versions) assert.equal((lib.get(ctx, v._id) as { folder?: string }).folder, folder, v._id)
  // The drawn lake is left alone: one version.
  const drawn = q('*[_type == "separe.imageAsset" && title == "Lake in the High Tatras"][0]') as { _id: string }
  assert.equal(lib.versions(ctx, lib.get(ctx, drawn._id)).length, 1)
})
