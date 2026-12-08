// TES-550: the demo's real photos and videos from Pexels. The files never go into the repository (the Pexels License
// does not allow redistributing them as a collection); the manifest does (./seed/demo-media.json): per file the
// Pexels id, the photographer, the page and file URLs, the SHA-256 and size, the format and frame, what it
// demonstrates and its alt text. `separe-server seed --fetch-media` downloads the files into a cache outside the
// repository, checks them against the manifest and derives the extra formats with sharp (a PNG cut-out, WebP, AVIF,
// an animated GIF). `separe-server seed` uses the cache when it is there (./seed/photos.ts) and otherwise keeps the
// pictures it draws. Tests, the gates and the seed itself never touch the network.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { printError, CliError } from '../../sdk/cli/tty.ts'
import { probeMedia } from '../media/probe.ts'

export interface DemoMediaItem {
  /** Stable key: the seed's placements and the derived files name it. */
  key: string
  kind: 'image' | 'video'
  pexelsId: number
  /** As Pexels credits them. */
  photographer: string
  /** The Pexels page of the photo or video. */
  page: string
  /** The exact file: images.pexels.com/photos/… or videos.pexels.com/video-files/…. */
  url: string
  sha256: string
  bytes: number
  format: 'jpeg' | 'mp4'
  width: number
  height: number
  /** The frame, as people say it: 16:9, 3:2, 2:3, 9:16, 1:1, 4:5, 21:9, 4:3, 3:4, 32:9. */
  aspect: string
  /** Videos: seconds. */
  duration?: number
  /** The name in the cache and in the media library. */
  filename: string
  title: string
  /** Images: English alt text (the demo's default language). */
  alt?: string
  /** Images: the alt text in the demo's other languages ({ de }). */
  altI18n?: Record<string, string>
  /** What the file shows and where the demo uses it (the media library's description). */
  description: string
  /** What the file is in the dataset for: a frame, a size, a format. */
  demonstrates: string
  tags: string[]
  /** The media library folder, as a path: "Photography/Architecture". */
  folder: string
  /** A picture the seed draws (./seed/images.ts) that this photo stands in for wherever the content uses it. */
  replaces?: string
  /** Videos: the image item that is the poster. */
  poster?: string
  /** Images: the focal point stored on the asset. */
  hotspot?: { x: number; y: number; width: number; height: number }
}

export interface DemoMediaDerived {
  key: string
  /** The item it is made from. */
  from: string
  /** cutout: the white background made transparent (PNG); convert: re-encoded (WebP, AVIF); animate: a slow pan as an animated GIF. */
  recipe: 'cutout' | 'convert' | 'animate'
  format: 'png' | 'webp' | 'avif' | 'gif'
  /** The output width; animate: the frame size. */
  width: number
  height?: number
  filename: string
  title: string
  alt: string
  altI18n?: Record<string, string>
  description: string
  demonstrates: string
  tags: string[]
  folder: string
}

export interface DemoMediaManifest {
  version: 1
  source: string
  license: string
  licenseUrl: string
  items: DemoMediaItem[]
  derived: DemoMediaDerived[]
}

/** The hard limits of the dataset. The fetch checks them before it downloads anything and again at the end. */
export const DEMO_MEDIA_LIMITS = {
  /** Downloaded and derived images. */
  images: 32,
  videos: 8,
  /** Everything in the cache: downloads and derived files. */
  totalBytes: 150 * 1024 * 1024,
  videoBytes: 20 * 1024 * 1024,
  videoSeconds: 15,
} as const

const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

/** The cache the fetch writes and the seed reads: ~/.cache/separe/demo-media (outside every repository). */
export function defaultDemoMediaDir(): string {
  return join(homedir(), '.cache', 'separe', 'demo-media')
}

/** The manifest in the repository. */
export function loadDemoMediaManifest(): DemoMediaManifest {
  return JSON.parse(readFileSync(new URL('./seed/demo-media.json', import.meta.url), 'utf8')) as DemoMediaManifest
}

/**
 * What is wrong with a manifest: limits, unique keys and file names, the fields each item needs. Empty when it is fine.
 * The fetch refuses a manifest with problems before it downloads anything.
 */
export function checkDemoMediaManifest(m: DemoMediaManifest, limits = DEMO_MEDIA_LIMITS): string[] {
  const problems: string[] = []
  const images = m.items.filter((i) => i.kind === 'image'), videos = m.items.filter((i) => i.kind === 'video')
  if (images.length + m.derived.length > limits.images) problems.push(`${images.length + m.derived.length} images (downloaded and derived), more than ${limits.images}`)
  if (videos.length > limits.videos) problems.push(`${videos.length} videos, more than ${limits.videos}`)
  const total = m.items.reduce((s, i) => s + i.bytes, 0)
  if (total > limits.totalBytes) problems.push(`the downloads are ${MB(total)}, more than ${MB(limits.totalBytes)}`)
  for (const v of videos) {
    if (v.bytes > limits.videoBytes) problems.push(`${v.key}: ${MB(v.bytes)}, more than ${MB(limits.videoBytes)} for a video`)
    if (!(typeof v.duration === 'number' && v.duration > 0 && v.duration <= limits.videoSeconds)) problems.push(`${v.key}: a video needs a duration of at most ${limits.videoSeconds} s (has ${v.duration ?? 'none'})`)
  }
  const keys = new Set<string>(), files = new Set<string>()
  for (const x of [...m.items, ...m.derived]) {
    if (keys.has(x.key)) problems.push(`${x.key}: the key is used twice`)
    if (files.has(x.filename)) problems.push(`${x.filename}: the file name is used twice`)
    keys.add(x.key); files.add(x.filename)
    if (!/^[a-z0-9][a-z0-9.-]*\.[a-z0-9]+$/.test(x.filename)) problems.push(`${x.key}: the file name "${x.filename}" is not a plain lower-case name`)
  }
  for (const i of m.items) {
    if (!/^[0-9a-f]{64}$/.test(i.sha256)) problems.push(`${i.key}: sha256 is not a SHA-256 hex digest`)
    if (!(Number.isInteger(i.bytes) && i.bytes > 0)) problems.push(`${i.key}: bytes must be a positive integer`)
    if (i.kind === 'image' && !i.alt) problems.push(`${i.key}: an image needs alt text`)
    if (i.poster && m.items.find((p) => p.key === i.poster)?.kind !== 'image') problems.push(`${i.key}: the poster "${i.poster}" is not an image of the manifest`)
  }
  for (const d of m.derived) {
    const from = m.items.find((i) => i.key === d.from)
    if (from?.kind !== 'image') problems.push(`${d.key}: made from "${d.from}", which is not an image of the manifest`)
  }
  return problems
}

export type ItemStatus = 'cached' | 'downloaded' | 'resumed' | 'failed' | 'missing'
export interface FetchReport {
  dir: string
  dryRun: boolean
  items: { key: string; status: ItemStatus; bytes: number; error?: string }[]
  derived: { key: string; status: 'cached' | 'made' | 'failed' | 'skipped' | 'missing'; bytes: number; error?: string }[]
  /** The bytes of the manifest's files in the cache after the run. */
  totalBytes: number
  /** The bytes downloaded by this run. */
  downloadedBytes: number
  ms: number
  ok: boolean
  problems: string[]
}

interface CacheIndex {
  version: 1
  derived: Record<string, { filename: string; sha256: string; bytes: number; signature: string }>
}

const INDEX = 'index.json'
const readIndex = (dir: string): CacheIndex => {
  try { const x = JSON.parse(readFileSync(join(dir, INDEX), 'utf8')); if (x?.version === 1 && x.derived) return x } catch { /* none yet */ }
  return { version: 1, derived: {} }
}

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256')
  await pipeline(createReadStream(path), h)
  return h.digest('hex')
}
const sizeOf = (p: string) => { try { return statSync(p).size } catch { return -1 } }

/** A downloaded file is in the cache when its size and checksum match the manifest. */
async function cachedItem(dir: string, item: DemoMediaItem): Promise<boolean> {
  const p = join(dir, item.filename)
  return sizeOf(p) === item.bytes && (await sha256File(p)) === item.sha256
}

/** The version of the recipes below: bump it when one changes, so the fetch makes the derived files again. */
const RECIPES = 2
/** What a derived file was made from and how: a change to either makes it again. */
const signature = (d: DemoMediaDerived, from: DemoMediaItem) => createHash('sha256').update(JSON.stringify([RECIPES, from.sha256, d.recipe, d.format, d.width, d.height ?? null])).digest('hex').slice(0, 16)

/**
 * Download the manifest's files into `dir`, check them and derive the extra formats. Idempotent (a file whose size
 * and checksum match is kept) and resumable (a `.part` file continues with an HTTP Range request). A file that fails
 * (HTTP error, wrong checksum, a video over the limits) is reported and removed; the others stay.
 */
export async function fetchDemoMedia(opts: { dir: string; manifest?: DemoMediaManifest; fetch?: typeof fetch; dryRun?: boolean; log?: (line: string) => void; concurrency?: number; limits?: typeof DEMO_MEDIA_LIMITS }): Promise<FetchReport> {
  const started = Date.now()
  const m = opts.manifest ?? loadDemoMediaManifest()
  const limits = opts.limits ?? DEMO_MEDIA_LIMITS
  const log = opts.log ?? (() => {})
  const doFetch = opts.fetch ?? globalThis.fetch
  const dir = resolve(opts.dir)
  const report: FetchReport = { dir, dryRun: !!opts.dryRun, items: [], derived: [], totalBytes: 0, downloadedBytes: 0, ms: 0, ok: false, problems: checkDemoMediaManifest(m, limits) }
  if (report.problems.length) { report.ms = Date.now() - started; return report }
  if (!opts.dryRun) mkdirSync(dir, { recursive: true })

  const one = async (item: DemoMediaItem) => {
    if (await cachedItem(dir, item)) return { key: item.key, status: 'cached' as ItemStatus, bytes: item.bytes }
    if (opts.dryRun) return { key: item.key, status: 'missing' as ItemStatus, bytes: item.bytes }
    const target = join(dir, item.filename), part = `${target}.part`
    rmSync(target, { force: true }) // a file that does not match is downloaded again
    try {
      let offset = Math.max(0, sizeOf(part))
      if (offset > item.bytes) { rmSync(part, { force: true }); offset = 0 }
      let resumed = false
      if (offset < item.bytes) {
        const res = await doFetch(item.url, { headers: offset ? { range: `bytes=${offset}-` } : {}, redirect: 'follow' })
        if (res.status === 206 && offset) resumed = true
        else if (res.status === 200) offset = 0
        else throw new Error(`HTTP ${res.status} from ${item.url}`)
        const length = Number(res.headers.get('content-length') ?? NaN)
        if (Number.isFinite(length) && offset + length > item.bytes) { await res.body?.cancel(); throw new Error(`the server sends ${offset + length} bytes, the manifest says ${item.bytes}`) }
        if (!res.body) throw new Error('empty response')
        let written = offset
        const counter = new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, ctl) {
          written += chunk.byteLength
          if (written > item.bytes) ctl.error(new Error(`more than the ${item.bytes} bytes the manifest says`))
          else ctl.enqueue(chunk)
        } })
        await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as never), createWriteStream(part, { flags: offset ? 'a' : 'w' }))
        report.downloadedBytes += written - offset
      }
      if (sizeOf(part) !== item.bytes) throw new Error(`${sizeOf(part)} bytes, the manifest says ${item.bytes}`)
      const sum = await sha256File(part)
      if (sum !== item.sha256) { rmSync(part, { force: true }); throw new Error(`checksum mismatch: the file is ${sum.slice(0, 12)}…, the manifest says ${item.sha256.slice(0, 12)}… (Pexels changed the file; update the manifest or drop the item)`) }
      if (item.kind === 'video') {
        const d = probeMedia(readFileSync(part), 'video/mp4').duration
        if (!d || d > limits.videoSeconds + 0.5) { rmSync(part, { force: true }); throw new Error(`the video is ${d ?? 'of unknown length'} s, the limit is ${limits.videoSeconds} s`) }
      }
      renameSync(part, target)
      return { key: item.key, status: (resumed ? 'resumed' : 'downloaded') as ItemStatus, bytes: item.bytes }
    } catch (e) {
      return { key: item.key, status: 'failed' as ItemStatus, bytes: 0, error: (e as Error).message }
    }
  }

  // A few downloads at a time, in manifest order in the report.
  const results: FetchReport['items'] = new Array(m.items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, m.items.length) }, async () => {
    while (next < m.items.length) {
      const i = next++
      results[i] = await one(m.items[i])
      const r = results[i]
      log(`  ${r.status === 'failed' ? '✖' : r.status === 'missing' ? '·' : '✓'} ${m.items[i].filename}  ${r.status}${r.status === 'failed' ? `: ${r.error}` : ` (${MB(m.items[i].bytes)})`}`)
    }
  }))
  report.items = results

  // Derived formats, from the downloaded files.
  const index = readIndex(dir)
  const { default: sharp } = await import('sharp')
  for (const d of m.derived) {
    const from = m.items.find((i) => i.key === d.from)!
    const sig = signature(d, from)
    const out = join(dir, d.filename)
    const known = index.derived[d.key]
    if (known && known.signature === sig && sizeOf(out) === known.bytes) { report.derived.push({ key: d.key, status: 'cached', bytes: known.bytes }); continue }
    const source = report.items.find((r) => r.key === from.key)
    if (opts.dryRun) { report.derived.push({ key: d.key, status: 'missing', bytes: 0 }); continue }
    if (!source || source.status === 'failed') { report.derived.push({ key: d.key, status: 'skipped', bytes: 0, error: `${from.key} is not in the cache` }); continue }
    try {
      const bytes = await deriveFile(sharp, readFileSync(join(dir, from.filename)), d)
      writeFileSync(out, bytes)
      index.derived[d.key] = { filename: d.filename, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength, signature: sig }
      report.derived.push({ key: d.key, status: 'made', bytes: bytes.byteLength })
      log(`  ✓ ${d.filename}  made from ${from.filename} (${MB(bytes.byteLength)})`)
    } catch (e) {
      report.derived.push({ key: d.key, status: 'failed', bytes: 0, error: (e as Error).message })
      log(`  ✖ ${d.filename}  ${(e as Error).message}`)
    }
  }
  if (!opts.dryRun) writeFileSync(join(dir, INDEX), JSON.stringify(index, null, 2) + '\n')

  report.totalBytes = report.items.reduce((s, r) => s + (r.status === 'failed' || r.status === 'missing' ? 0 : r.bytes), 0) + report.derived.reduce((s, r) => s + r.bytes, 0)
  if (report.totalBytes > limits.totalBytes) report.problems.push(`the cache holds ${MB(report.totalBytes)}, more than ${MB(limits.totalBytes)}`)
  report.ok = !report.problems.length && report.items.every((r) => r.status !== 'failed') && report.derived.every((r) => r.status !== 'failed' && r.status !== 'skipped')
  report.ms = Date.now() - started
  return report
}

type Sharp = typeof import('sharp').default

/** Make one derived file. Deterministic for the same source and sharp version. */
export async function deriveFile(sharp: Sharp, src: Uint8Array, d: DemoMediaDerived): Promise<Uint8Array> {
  if (d.recipe === 'convert') {
    const img = sharp(src).rotate().resize({ width: d.width, withoutEnlargement: true })
    const buf = d.format === 'avif' ? await img.avif({ quality: 50, effort: 4 }).toBuffer() : d.format === 'webp' ? await img.webp({ quality: 80 }).toBuffer() : await img.png().toBuffer()
    return new Uint8Array(buf)
  }
  if (d.recipe === 'cutout') return cutout(sharp, src, d.width)
  if (d.recipe === 'animate') {
    // A slow pan across the photo: eight frames, cropped from a strip as wide as two frames.
    const w = d.width, h = d.height ?? Math.round(d.width * 9 / 16), frames = 8
    const strip = await sharp(src).rotate().resize({ width: w * 2, height: h, fit: 'cover' }).toBuffer()
    const shots = await Promise.all(Array.from({ length: frames }, (_, i) => sharp(strip).extract({ left: Math.round((w * i) / (frames - 1)), top: 0, width: w, height: h }).png().toBuffer()))
    return new Uint8Array(await sharp(shots, { join: { animated: true } }).gif({ delay: 180, loop: 0, colours: 96, effort: 7 }).toBuffer())
  }
  throw new Error(`unknown recipe ${String((d as { recipe: unknown }).recipe)}`)
}

/**
 * A product on a white background, cut out: the near-white pixels connected to the border become transparent (a
 * flood fill, so white inside the object stays), with a one-pixel soft edge. Then trimmed to the object.
 */
async function cutout(sharp: Sharp, src: Uint8Array, width: number): Promise<Uint8Array> {
  const { data, info } = await sharp(src).rotate().resize({ width, withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  const px = w * h
  const white = (i: number) => { const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2]; return Math.min(r, g, b) >= 150 && Math.max(r, g, b) - Math.min(r, g, b) <= 24 }
  const bg = new Uint8Array(px)
  const stack: number[] = []
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x) }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()!
    if (bg[i] || !white(i)) continue
    bg[i] = 1
    const x = i % w, y = (i - x) / w
    if (x > 0) stack.push(i - 1)
    if (x < w - 1) stack.push(i + 1)
    if (y > 0) stack.push(i - w)
    if (y < h - 1) stack.push(i + w)
  }
  const rgba = Buffer.alloc(px * 4)
  for (let i = 0; i < px; i++) {
    rgba[i * 4] = data[i * 3]; rgba[i * 4 + 1] = data[i * 3 + 1]; rgba[i * 4 + 2] = data[i * 3 + 2]
    if (bg[i]) { rgba[i * 4 + 3] = 0; continue }
    const x = i % w, y = (i - x) / w
    const edge = (x > 0 && bg[i - 1]) || (x < w - 1 && bg[i + 1]) || (y > 0 && bg[i - w]) || (y < h - 1 && bg[i + w])
    rgba[i * 4 + 3] = edge ? 160 : 255
  }
  return new Uint8Array(await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).trim({ threshold: 0 }).png({ compressionLevel: 9 }).toBuffer())
}

/** A file of the cache, ready for the seed. */
export interface CachedDemoFile<T> { entry: T; bytes: Uint8Array }

/**
 * The manifest's files that are in `dir` and match the manifest (size and SHA-256; derived files: the signature the
 * fetch recorded). Missing or changed files are left out, so a partial cache gives a partial set. Never fetches.
 */
export async function readDemoMediaCache(dir: string, manifest: DemoMediaManifest = loadDemoMediaManifest()): Promise<{ items: CachedDemoFile<DemoMediaItem>[]; derived: CachedDemoFile<DemoMediaDerived>[] }> {
  if (!existsSync(dir)) return { items: [], derived: [] }
  const items: CachedDemoFile<DemoMediaItem>[] = []
  for (const item of manifest.items) {
    const p = join(dir, item.filename)
    if (sizeOf(p) !== item.bytes) continue
    const bytes = new Uint8Array(readFileSync(p))
    if (createHash('sha256').update(bytes).digest('hex') === item.sha256) items.push({ entry: item, bytes })
  }
  const index = readIndex(dir)
  const derived: CachedDemoFile<DemoMediaDerived>[] = []
  for (const d of manifest.derived) {
    const from = items.find((i) => i.entry.key === d.from)
    const known = index.derived[d.key]
    if (!from || !known || known.signature !== signature(d, from.entry)) continue
    const p = join(dir, d.filename)
    if (sizeOf(p) !== known.bytes) continue
    derived.push({ entry: d, bytes: new Uint8Array(readFileSync(p)) })
  }
  return { items, derived }
}

/**
 * TES-550, TES-654: `separe seed --fetch-media`: fill the cache before the seed. It downloads the files of the manifest
 * (src/cli/seed/demo-media.json), checks their size and SHA-256 and derives a PNG cut-out, WebP, AVIF and an animated
 * GIF; safe to run again (it keeps what matches and continues a broken download). Prints a summary; false when files
 * failed or the manifest is over its limits (the seed then uses the files that are there).
 */
export async function fetchDemoMediaForSeed(dir: string, deps: { fetch?: typeof fetch; print?: (line: string) => void } = {}): Promise<boolean> {
  const print = deps.print ?? ((l: string) => console.log(l))
  const report = await fetchDemoMedia({ dir, fetch: deps.fetch, log: print })
  if (report.problems.length) {
    printError(new CliError(`The demo media is over its limits: ${report.problems.join('; ')}`, { code: 'demo_media_limits', hint: 'Shrink src/cli/seed/demo-media.json (fewer or smaller files); the limits are DEMO_MEDIA_LIMITS in src/cli/demo-media.ts' }))
    return false
  }
  const count = (s: string) => report.items.filter((r) => r.status === s).length
  print('')
  print(`  Demo media: ${dir}`)
  print(`  Files:    ${count('cached')} cached, ${count('downloaded') + count('resumed')} downloaded${count('resumed') ? ` (${count('resumed')} resumed)` : ''}, ${count('failed')} failed`)
  print(`  Derived:  ${report.derived.filter((d) => d.status === 'made' || d.status === 'cached').length} of ${report.derived.length}`)
  print(`  Size:     ${MB(report.totalBytes)} of ${MB(DEMO_MEDIA_LIMITS.totalBytes)}${report.downloadedBytes ? `, ${MB(report.downloadedBytes)} downloaded in ${(report.ms / 1000).toFixed(1)} s` : ''}`)
  if (!report.ok) print('  Some files failed; seed again with --fetch-media to retry them. This seed uses the files that are there.')
  return report.ok
}
