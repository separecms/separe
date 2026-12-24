// The bytes of the files a preview link shares: GET /preview/<token>/file/<n> (one file, its preview sizes, its download)
// and GET /preview/<token>/file/all.zip. The route resolves the link before every answer (revoked, expired, sharing
// off, a file that was deleted or made private since), so no address here opens anything on its own: there is no signed
// URL, no asset id and nothing a shared cache may keep. Types and headers are those of /files and /images.
import type { Context } from 'hono'
import { basename, extname } from 'node:path'
import { Readable } from 'node:stream'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { kindOf } from '../media/kinds.ts'
import { MIME_BY_EXT, blobLocalPath, canonicalTransform, isTransformBusy, parseTransform, storedImageSize, transformImage } from '../media/media.ts'
import { isAnimated } from '../media/optimize.ts'
import { attachmentNamed, serveFile } from '../media/serve.ts'
import { zipNames, zipStream, type ZipEntry } from '../media/zip.ts'
import { previewLinks, sharedFileName, type PreviewResolution, type SharedFile } from './service.ts'

type Ok = Extract<PreviewResolution, { state: 'ok' }>
/** Why there is no file in the answer; the route shows the page that says so. */
export type Refused = 'unknown' | 'viewOnly' | 'tooLarge' | 'busy'

/** The sizes a page asks for. Fixed: a visitor cannot make the server render others. */
const SIZES = { thumb: 'w=480&h=480&fit=max&fm=webp&q=72', large: 'w=1800&h=1800&fit=max&fm=webp&q=82' } as const
/** Everything in one archive, up to this much; more is downloaded file by file. */
export const ZIP_LIMITS = { bytes: 1024 ** 3, running: 4, perLink: 2, idleMs: 60_000 } as const

const extOf = (d: Doc): string => extname(String(d.path ?? '')).slice(1).toLowerCase()
export const sizeOf = (d: Doc): number => (typeof d.size === 'number' ? d.size : 0)
export const hasPoster = (d: Doc): boolean => d._type === 'separe.fileAsset' && !!(d.metadata as { thumbnail?: unknown } | undefined)?.thumbnail

/** How a browser shows the file: a rendered image, the stored file as an image, a player, a PDF, or not at all. */
export type Preview = 'rendered' | 'image' | 'video' | 'audio' | 'pdf' | null
export function previewOf(d: Doc): Preview {
  const ext = extOf(d)
  if (d._type === 'separe.imageAsset') return ['jpg', 'png', 'webp', 'avif', 'gif', 'tif'].includes(ext) ? 'rendered' : ['svg', 'bmp', 'ico'].includes(ext) ? 'image' : null
  const kind = kindOf(MIME_BY_EXT[ext])
  return kind === 'video' || kind === 'audio' || kind === 'pdf' ? kind : null
}

const PRIVATE = {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow, noarchive', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin',
}

/** A preview size. Many of them are asked for at once (a page of 100 files) and browsers do not retry an <img>, so a busy server is waited for. */
async function rendition(app: App, d: Doc, path: string, size: keyof typeof SIZES) {
  const own = storedImageSize(basename(String(d.path)))
  const asked = parseTransform(new URLSearchParams(SIZES[size]), '')!
  const params = own ? canonicalTransform(asked, own.width, own.height) : asked
  for (let i = 0; ; i++) {
    try { return await transformImage(path, extOf(d), params, app.cacheDir, { maxCacheBytes: app.config.imageCacheMb * 1024 * 1024 }) } catch (e) {
      if (!isTransformBusy(e)) return null // a file the image library cannot read has no preview
      if (i === 5) return 'busy' as const
      await new Promise((r) => setTimeout(r, 500 * (i + 1)))
    }
  }
}

/** File `n` of the link. `viewPage`: the page that shows it, for a PDF this server does not show on its own. */
export async function sharedFile(app: App, c: Context<any>, res: Ok, n: string, viewPage: string): Promise<Response | Refused> {
  const svc = previewLinks(app)
  const { ctx, link } = res
  const find = () => (/^[1-9]\d{0,2}$/.test(n) ? svc.sharedFiles(ctx, res.row).find((f) => f.n === Number(n))?.doc : undefined)
  const d = find()
  if (!d) return 'unknown'
  const size = c.req.query('size'), dl = c.req.query('dl') !== undefined
  const preview = previewOf(d)
  if (dl && !link.allowDownload) return 'viewOnly'
  if (size === 'thumb' && hasPoster(d)) {
    const poster = await blobLocalPath(app.blobs, app.blobKey(ctx.project.id, `thumbs/${ctx.ds.name}/${d.assetId}.webp`))
    return poster ? serveFile(c, poster, 'image/webp', PRIVATE) : 'unknown'
  }
  const path = await blobLocalPath(app.blobs, app.blobKey(ctx.project.id, String(d.path)))
  if (!path) return 'unknown'
  const ext = extOf(d)
  const type = MIME_BY_EXT[ext] ?? 'application/octet-stream'
  if (dl) {
    // One download however it arrives: a resumed or split one asks for the rest in ranges. A HEAD takes nothing.
    if (c.req.method !== 'HEAD' && /^(bytes=0-.*)?$/.test(c.req.header('range')?.trim() ?? '')) svc.downloaded(link.id)
    return serveFile(c, path, type, { ...PRIVATE, 'content-disposition': attachmentNamed(sharedFileName(d)) })
  }
  if (!preview) return link.allowDownload ? serveFile(c, path, type, { ...PRIVATE, 'content-disposition': attachmentNamed(sharedFileName(d)) }) : 'viewOnly'
  if (preview === 'rendered' && !await isAnimated(path, ext)) {
    const out = await rendition(app, d, path, size === 'thumb' ? 'thumb' : 'large')
    if (out === 'busy') return 'busy'
    if (!out || !find()) return 'unknown' // a size can take seconds: the file as it is now
    // The visitor's own browser may keep a preview, and asks here before it shows it again.
    const keep = { ...PRIVATE, 'cache-control': 'private, no-cache', etag: `"${out.etag}"` }
    return c.req.header('if-none-match') === keep.etag ? c.body(null, 304, keep) : serveFile(c, out.path, out.contentType, { ...keep, 'content-disposition': 'inline' })
  }
  // A PDF opens in the browser from the link's own page, as on /files; an address opened elsewhere downloads it or leads to the page.
  if (preview === 'pdf' && c.req.header('sec-fetch-site') !== 'same-origin' && ctx.project.settings.media?.inlinePdf !== true) {
    if (!link.allowDownload) return c.body(null, 302, { ...PRIVATE, location: viewPage })
    return serveFile(c, path, type, { ...PRIVATE, 'content-disposition': attachmentNamed(sharedFileName(d)) })
  }
  return serveFile(c, path, type, { ...PRIVATE, 'content-disposition': 'inline' })
}

export const zipBytes = (files: SharedFile[]): number => files.reduce((n, f) => n + sizeOf(f.doc), 0)
const running = new Map<string, number>() // archives being sent, by link

/** Every file of the link as one ZIP, streamed (stored, not compressed: media is compressed already). */
export async function sharedZip(app: App, c: Context<any>, res: Ok): Promise<Response | Refused> {
  const svc = previewLinks(app)
  const { ctx, link } = res
  if (!link.allowDownload) return 'viewOnly'
  const files = svc.sharedFiles(ctx, res.row)
  if (zipBytes(files) > ZIP_LIMITS.bytes) return 'tooLarge'
  const headers = { ...PRIVATE, 'content-type': 'application/zip', 'x-content-type-options': 'nosniff', 'content-disposition': attachmentNamed(`files-${new Date().toISOString().slice(0, 10)}.zip`) }
  if (c.req.method === 'HEAD') return new Response(null, { headers })
  const mine = running.get(link.id) ?? 0
  if (mine >= ZIP_LIMITS.perLink || [...running.values()].reduce((a, b) => a + b, 0) >= ZIP_LIMITS.running) return 'busy'
  running.set(link.id, mine + 1)
  let open = true
  const done = () => { if (!open) return; open = false; const left = (running.get(link.id) ?? 1) - 1; if (left > 0) running.set(link.id, left); else running.delete(link.id) }
  try {
    const names = zipNames(files.map((f) => sharedFileName(f.doc)))
    const entries: ZipEntry[] = []
    for (const [i, f] of files.entries()) {
      const path = await blobLocalPath(app.blobs, app.blobKey(ctx.project.id, String(f.doc.path)))
      if (!path) { done(); return 'unknown' }
      entries.push({ name: names[i], path })
    }
    // A visitor who stops reading (or never starts) gives the slot back.
    let last = Date.now()
    const read = async function* () { for await (const chunk of zipStream(entries)) { last = Date.now(); yield chunk } }
    const stream = Readable.from(read(), { objectMode: false })
    const idle = setInterval(() => { if (Date.now() - last > ZIP_LIMITS.idleMs) stream.destroy() }, ZIP_LIMITS.idleMs / 4)
    idle.unref()
    stream.once('close', () => { clearInterval(idle); done() })
    svc.downloaded(link.id)
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers })
  } catch (e) { done(); throw e }
}
