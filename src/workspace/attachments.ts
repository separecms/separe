// Comment attachments (feat/comment-attachments, TES-521; docs/guides/comments.md#attachments). Files on a comment:
// screenshots, PDFs, office documents, text, CSV and ZIP files.
//
// Storage: the media pipeline's ingest (type from the bytes, SVG sanitized, raster metadata such as GPS stripped,
// dimensions and PDF pages read) and the private blob store (disk or S3: private/<project>/comments/<file>, a key no
// public route resolves). An attachment is never a media library asset: no dataset document, so the library, pickers,
// search, usage counts, GROQ, exports, llms.txt, sitemaps and the delivery API never see it. Metadata lives in
// comment_attachments (004_comment_attachments.sql).
//
// Flow (like the media upload API): POST …/comments/<dataset>/attachments uploads one file (raw body or multipart
// `file`) and answers a pending attachment (catt_…, the uploader's, kept a day); a comment write (add, edit) names the
// pending ids it sends. Agents may also name an asset they can read ({ assetId }) or a URL ({ url }, fetched through
// the SSRF-safe fetcher with the same limits): both become a pending upload of the caller first.
//
// Access: the file is served by GET …/comments/<dataset>/attachments/<id>, to a caller who may read the comment (the
// document's read access, its type and dataset scope, the comment Trash rules) or with a signed URL that API answers
// carry (valid 30 to 60 minutes, bound to the project, dataset and attachment). Always `private` caching, nosniff and a
// sandboxing CSP; inline only for raster images and for a PDF in the Studio's own viewer, everything else downloads.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { blobPut, blobDelete, ingest, fetchUrl } from '../media/media.ts'
import { privateBlobKey } from '../forms/signed.ts'
import { checkUrlSignature, urlSignature, windowExpiry, type SignatureCheck, type UrlSigning } from '../lib/signed-url.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { reserveStorage } from '../organizations/usage.ts'
import { assertDatasetWritable } from '../content/freeze.ts'
import { blobLocalPath } from '../media/media.ts'
import { readFileSync } from 'node:fs'
import { personOf } from '../auth/permissions.ts'

/**
 * The fixed limits (TES-633: no setting changes them). The organization's storage quota applies on top, and the kinds
 * are the safe ones of ATTACHMENT_TYPES.
 */
export const ATTACHMENT_LIMITS = {
  /** Files on one comment or post. */
  perComment: 10,
  /** Bytes of one file. */
  bytes: 25 * 1024 * 1024,
  /** Uploads one person (or token) holds that are not sent with a comment yet, per project. */
  pending: 30,
  /** Uploads one person (or token) makes in a project within `windowMs` (429 comment_rate_limited beyond). */
  perWindow: 60,
  windowMs: 10 * 60_000,
  /** A pending upload not sent with a comment is deleted after this. */
  pendingMs: 24 * 3600_000,
  /** File name characters kept. */
  name: 200,
} as const

/** What an attachment may be, by the type read from its bytes (never the name). Executables, HTML, XML, scripts, audio and video are refused. */
export const ATTACHMENT_TYPES: Record<string, 'image' | 'svg' | 'pdf' | 'office' | 'text' | 'zip'> = {
  'image/jpeg': 'image', 'image/png': 'image', 'image/gif': 'image', 'image/webp': 'image', 'image/avif': 'image', 'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'office', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'office',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'office', 'application/vnd.oasis.opendocument.text': 'office',
  'application/vnd.oasis.opendocument.spreadsheet': 'office', 'application/vnd.oasis.opendocument.presentation': 'office', 'application/msword': 'office',
  'application/vnd.ms-excel': 'office', 'application/vnd.ms-powerpoint': 'office', 'application/rtf': 'office',
  'text/plain': 'text', 'text/csv': 'text', 'text/markdown': 'text',
  'application/zip': 'zip',
}
/** The size a snapshot's attachment record may claim (files written by an earlier, larger limit stay restorable). */
const SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024
/** The files a list may name at all: a comment written under an earlier, larger limit keeps up to this many. */
const KEPT_MAX = 20

/** Served types by stored extension (the extension comes from the sniffed type). */
const SERVED: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation', doc: 'application/msword',
  xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint', rtf: 'application/rtf',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/markdown; charset=utf-8', zip: 'application/zip',
}
/** File names a text file may not carry: it would download as something that runs. */
const RUNNABLE_NAME = /\.(exe|msi|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|mjs|cjs|jse|wsf|wsh|hta|html?|xhtml|svgz?|xml|xsl|sh|bash|zsh|command|app|apk|jar|dll|so|dylib|php|py|rb|pl|lnk|reg|cpl|iso|dmg)$/i
/** A stored file name: <sha1>[-<w>x<h>].<ext>. */
export const ATTACHMENT_FILE = /^[a-f0-9]{40}(?:-\d{1,6}x\d{1,6})?\.([a-z0-9]{1,8})$/
const ID = /^catt_[A-Za-z0-9_-]{1,60}$/

export type AttachmentKind = 'image' | 'pdf' | 'file'

export interface AttachmentRow {
  id: string; project_id: string; /** null: a discussion post's file (TES-585) */ dataset_id: string | null; comment_id: string | null; position: number; file: string; name: string; mime: string
  size: number; width: number | null; height: number | null; pages: number | null; uploaded_by: string; created_at: string
}

/** An attachment as API answers show it. URLs are signed for the caller (valid 30 to 60 minutes). */
export interface AttachmentView {
  id: string
  name: string
  /** The type read from the bytes. */
  mimeType: string
  size: number
  /** image: shown as a thumbnail; pdf: opens in the Studio's PDF viewer; file: a card with Download. SVG is a file. */
  kind: AttachmentKind
  width?: number
  height?: number
  pages?: number
  createdAt: string
  /** The file (inline for raster images and PDFs in the Studio; else a download). */
  url: string
  /** Raster images: a small rendition. */
  thumbUrl?: string
  /** Always a download (Content-Disposition: attachment). */
  downloadUrl: string
  expiresAt: string
}

/** An attachment in a snapshot's comment record: its metadata; the bytes travel as blobs/comment-files/<file>. */
export interface SnapshotAttachment { id: string; position: number; file: string; name: string; mime: string; size: number; width: number | null; height: number | null; pages: number | null; uploaded_by: string; created_at: string }

const n = (v: unknown) => Number(v ?? 0)
/**
 * TES-585: where an attachment belongs: a dataset (comments on its documents), or no dataset (the posts of a project
 * discussion, `DISCUSSIONS`). `dataset` names it in signed URLs; the file store and the limits are the same.
 */
export interface AttachmentScope { datasetId: string | null; dataset: string }
/** TES-585: the scope name of discussion attachments (no dataset is called this: `~` is in no dataset name). */
export const DISCUSSIONS = '~discussions'
export const discussionScope: AttachmentScope = { datasetId: null, dataset: DISCUSSIONS }
const scopeOf = (ctx: Ctx, scope?: AttachmentScope): AttachmentScope => scope ?? { datasetId: ctx.ds.id, dataset: ctx.ds.name }
export const attachmentBlobKey = (projectId: string, file: string) => privateBlobKey(projectId, `comments/${file}`)
export const kindOf = (mime: string): AttachmentKind => (ATTACHMENT_TYPES[mime] === 'image' ? 'image' : mime === 'application/pdf' ? 'pdf' : 'file')
export const servedType = (file: string): string => SERVED[ATTACHMENT_FILE.exec(file)?.[1] ?? ''] ?? 'application/octet-stream'

/** The name a download gets: the uploaded name, ending in the extension of the type read from the bytes. */
export function downloadName(name: string, file: string): string {
  const ext = ATTACHMENT_FILE.exec(file)?.[1] ?? 'bin'
  const clean = name.replace(/[\u0000-\u001f"\\/]/g, '').trim().slice(0, ATTACHMENT_LIMITS.name) || `attachment.${ext}`
  const own = /\.([A-Za-z0-9]{1,8})$/.exec(clean)?.[1]?.toLowerCase()
  const same = own === ext || (own === 'jpeg' && ext === 'jpg') || (own === 'markdown' && ext === 'md')
  return same ? clean : `${clean}.${ext}`
}

export const attachmentTooLarge = (bytes: number, max: number) => new SepareError(413, 'comment_attachment_too_large', `A comment attachment has at most ${Math.round(max / 1048576)} MB (this file has ${(bytes / 1048576).toFixed(1)} MB)`, {
  details: { maxBytes: max }, hint: 'Compress the file or share a link to it instead',
})
const refusedType = (mime: string) => new SepareError(415, 'comment_attachment_type', `This kind of file cannot be attached to a comment (detected ${mime})`, {
  details: { mimeType: mime, allowed: 'images (JPEG, PNG, GIF, WebP, AVIF; SVG as a file), PDF, office documents, text, CSV, Markdown and ZIP' },
  hint: 'Attach an image, a PDF, an office document, a text or CSV file, or a ZIP. Executables, HTML and other files that can run are refused',
})

export class CommentAttachments {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }

  #signing(): UrlSigning { return { purpose: 'comment-attachment', keyFile: secretKeyFile(this.app.config), maxTtlS: 3600 } }

  /** Signed URLs of one attachment for an answer. */
  view(projectId: string, dataset: string, r: AttachmentRow, now = Date.now()): AttachmentView {
    const exp = windowExpiry(3600, now)
    const sig = urlSignature(this.#signing(), `${projectId}/${dataset}/${r.id}`, exp)
    const base = dataset === DISCUSSIONS
      ? `${this.app.config.publicUrl}/v1/projects/${encodeURIComponent(projectId)}/discussions/attachments/${encodeURIComponent(r.id)}?exp=${exp}&sig=${sig}`
      : `${this.app.config.publicUrl}/p/${encodeURIComponent(projectId)}/v1/comments/${encodeURIComponent(dataset)}/attachments/${encodeURIComponent(r.id)}?exp=${exp}&sig=${sig}`
    const kind = kindOf(r.mime)
    return {
      id: r.id, name: r.name, mimeType: r.mime, size: n(r.size), kind, ...(r.width ? { width: n(r.width), height: n(r.height) } : {}), ...(r.pages ? { pages: n(r.pages) } : {}),
      createdAt: r.created_at, url: base, ...(kind === 'image' ? { thumbUrl: `${base}&w=480&h=360&fit=max&auto=format` } : {}), downloadUrl: `${base}&dl=1`, expiresAt: new Date(exp * 1000).toISOString(),
    }
  }

  /** Does `sig` sign this attachment until `exp`? */
  verify(projectId: string, dataset: string, id: string, exp: string | undefined, sig: string | undefined, now = Date.now()): SignatureCheck {
    return checkUrlSignature(this.#signing(), `${projectId}/${dataset}/${id}`, exp, sig, now)
  }

  /** The attachments of comments, in order, by comment id. */
  of(commentIds: string[]): Map<string, AttachmentRow[]> {
    const out = new Map<string, AttachmentRow[]>()
    for (let i = 0; i < commentIds.length; i += 200) {
      const part = commentIds.slice(i, i + 200)
      if (!part.length) continue
      for (const r of stmt(this.#db, `SELECT * FROM comment_attachments WHERE comment_id IN (${part.map(() => '?').join(',')}) ORDER BY position, id`).all(...part) as unknown as AttachmentRow[]) {
        const l = out.get(r.comment_id!) ?? []
        l.push(r)
        out.set(r.comment_id!, l)
      }
    }
    return out
  }

  row(id: string): AttachmentRow | undefined {
    if (typeof id !== 'string' || !ID.test(id)) return undefined
    return stmt(this.#db, 'SELECT * FROM comment_attachments WHERE id = ?').get(id) as AttachmentRow | undefined
  }

  /** Who uploads: the person, else the project token. */
  #uploader(ctx: Ctx): string {
    const p = personOf(ctx.access)
    if (p) return p
    if (ctx.access.principal.kind === 'token') return ctx.access.principal.token.id
    throw new SepareError(403, 'comments_forbidden', 'This credential cannot attach files to comments')
  }

  /**
   * Store one file as a pending attachment of the caller (the caller is checked by the comment service first). The type
   * is read from the bytes; the limits and the per-uploader rate apply. `source` names where it came from in errors.
   */
  async upload(ctx: Ctx, bytes: Uint8Array, filename: string | undefined, scope?: AttachmentScope): Promise<AttachmentView & { pending: true }> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw new SepareError(400, 'empty_upload', 'The file is empty', { hint: 'Send the file as the request body, or as the multipart field "file"' })
    const limits = ATTACHMENT_LIMITS
    if (bytes.byteLength > limits.bytes) throw attachmentTooLarge(bytes.byteLength, limits.bytes)
    const where = scopeOf(ctx, scope)
    if (where.datasetId) assertDatasetWritable(this.app.admin, ctx.project.id, where.dataset)
    const by = this.#uploader(ctx)
    const now = nowIso()
    const since = new Date(Date.parse(now) - ATTACHMENT_LIMITS.windowMs).toISOString()
    // The log of uploads, not the attachments: removing an upload never gives its place back (security review).
    stmt(this.#db, 'DELETE FROM comment_uploads WHERE project_id = ? AND uploaded_by = ? AND created_at < ?').run(ctx.project.id, by, since)
    const recent = n((stmt(this.#db, 'SELECT COUNT(*) AS n FROM comment_uploads WHERE project_id = ? AND uploaded_by = ? AND created_at >= ? AND created_at <= ?').get(ctx.project.id, by, since, now) as { n: unknown }).n)
    if (recent >= ATTACHMENT_LIMITS.perWindow) {
      throw new SepareError(429, 'comment_rate_limited', `At most ${ATTACHMENT_LIMITS.perWindow} comment attachments in ${ATTACHMENT_LIMITS.windowMs / 60_000} minutes per person and project`, {
        details: { retryAfterSeconds: Math.ceil(ATTACHMENT_LIMITS.windowMs / 1000) }, hint: 'Wait a few minutes, or put the files into one ZIP',
      })
    }
    const pending = n((stmt(this.#db, 'SELECT COUNT(*) AS n FROM comment_attachments WHERE project_id = ? AND uploaded_by = ? AND comment_id IS NULL').get(ctx.project.id, by) as { n: unknown }).n)
    if (pending >= ATTACHMENT_LIMITS.pending) {
      throw new SepareError(429, 'comment_attachments_pending', `You hold ${pending} uploaded files that are not sent with a comment yet`, {
        hint: 'Send them with a comment, or remove them (DELETE …/comments/<dataset>/attachments/<id>); unsent uploads are deleted after a day',
      })
    }
    stmt(this.#db, 'INSERT INTO comment_uploads (project_id, uploaded_by, created_at) VALUES (?,?,?)').run(ctx.project.id, by, now)
    const name = (filename ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, ATTACHMENT_LIMITS.name) || 'attachment'
    // Ingest (the media pipeline): the type from the bytes, SVG sanitized, raster metadata (GPS) removed, dimensions.
    const { sniff } = await import('../media/media.ts')
    const sniffed = sniff(bytes, name)
    const cls = ATTACHMENT_TYPES[sniffed]
    if (!cls) throw refusedType(sniffed)
    if (cls === 'text' && RUNNABLE_NAME.test(name)) throw refusedType(`${sniffed} named ${name.split('.').pop()}`)
    const reservation = reserveStorage(this.app, ctx.project.organizationId, bytes.byteLength)
    try {
      let r: Awaited<ReturnType<typeof ingest>>
      try { r = await ingest(bytes, { kind: cls === 'image' ? 'image' : 'file', filename: name, maxBytes: limits.bytes, metadata: 'strip' }) } catch (e) {
        if (e instanceof SepareError && e.code === 'too_large') throw attachmentTooLarge(bytes.byteLength, limits.bytes)
        if (e instanceof SepareError && e.status === 415) throw refusedType(sniffed)
        throw e
      }
      const doc = r.doc as Record<string, unknown> & { metadata?: { dimensions?: { width?: number; height?: number }; pages?: number } }
      const mime = String(doc.mimeType)
      if (!ATTACHMENT_TYPES[mime]) throw refusedType(mime)
      const file = String(doc.file)
      if (!ATTACHMENT_FILE.test(file)) throw refusedType(mime)
      await blobPut(this.app.privateBlobs, attachmentBlobKey(ctx.project.id, file), r.bytes)
      const dims = doc.metadata?.dimensions
      const row: AttachmentRow = {
        id: newId('catt'), project_id: ctx.project.id, dataset_id: where.datasetId as string, comment_id: null, position: 0, file, name, mime, size: r.bytes.byteLength,
        width: dims?.width ? Math.round(dims.width) : null, height: dims?.height ? Math.round(dims.height) : null, pages: typeof doc.metadata?.pages === 'number' ? doc.metadata.pages : null,
        uploaded_by: by, created_at: now,
      }
      stmt(this.#db, `INSERT INTO comment_attachments (id, project_id, dataset_id, comment_id, position, file, name, mime, size, width, height, pages, uploaded_by, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.project_id, row.dataset_id, null, 0, row.file, row.name, row.mime, row.size, row.width, row.height, row.pages, row.uploaded_by, row.created_at)
      return { ...this.view(ctx.project.id, where.dataset, row), pending: true }
    } finally { reservation.release() }
  }

  /**
   * Agents: `{ assetId }` (a media library asset the caller may read) or `{ url }` (fetched through the SSRF-safe
   * fetcher) becomes a pending upload of the caller. Pending ids (catt_…) pass through. Returns the pending ids.
   */
  async resolve(ctx: Ctx, list: unknown, made: string[] = [], scope?: AttachmentScope): Promise<string[] | undefined> {
    if (list === undefined || list === null) return undefined
    if (!Array.isArray(list)) throw badRequest('attachments must be an array', undefined, '["catt_…"] (uploaded with POST …/comments/<dataset>/attachments), { "assetId": "image-…" } or { "url": "https://…" }')
    const limits = ATTACHMENT_LIMITS
    const fresh = list.filter((x) => typeof x !== 'string' && !(x && typeof x === 'object' && !Array.isArray(x) && typeof (x as Record<string, unknown>).id === 'string')).length
    if (list.length > KEPT_MAX || (fresh > 0 && list.length > limits.perComment)) throw tooMany(list.length, limits.perComment)
    const out: string[] = []
    for (const x of list) {
      if (typeof x === 'string') { out.push(x); continue }
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw badRequest('Each attachment is a pending id, { assetId } or { url }')
      const o = x as Record<string, unknown>
      if (typeof o.id === 'string' && Object.keys(o).length === 1) { out.push(o.id); continue }
      if (typeof o.assetId === 'string') {
        const doc = this.app.content.viewFor(ctx, 'raw').byId(o.assetId)
        if (!doc || doc._id !== o.assetId || !['separe.imageAsset', 'separe.fileAsset'].includes(String(doc._type)) || !this.app.content.canRead(ctx, doc) || typeof doc.path !== 'string') {
          throw new SepareError(404, 'not_found', `Asset ${o.assetId.slice(0, 80)} not found`, { hint: 'Use an asset id you may read (list_assets), or upload the file' })
        }
        const path = String(doc.path)
        const local = path.startsWith('private/')
          ? await blobLocalPath(this.app.privateBlobs, privateBlobKey(ctx.project.id, path.slice(8)))
          : await blobLocalPath(this.app.blobs, this.app.blobKey(ctx.project.id, path))
        if (!local) throw new SepareError(404, 'not_found', `The file of asset ${o.assetId.slice(0, 80)} is missing`)
        const bytes = new Uint8Array(readFileSync(local))
        if (bytes.byteLength > limits.bytes) throw attachmentTooLarge(bytes.byteLength, limits.bytes)
        const up = (await this.upload(ctx, bytes, typeof doc.originalFilename === 'string' ? doc.originalFilename : path.split('/').pop(), scope)).id
        made.push(up); out.push(up)
        continue
      }
      if (typeof o.url === 'string') {
        if (!/^https?:\/\//i.test(o.url)) throw badRequest('attachment url must be http or https')
        const { bytes, filename } = await fetchUrl(o.url, limits.bytes, allowPrivateNetwork()).catch((e: unknown) => {
          if (e instanceof SepareError && (e.status === 413 || e.code === 'too_large')) throw attachmentTooLarge(limits.bytes + 1, limits.bytes)
          throw e
        })
        const up = (await this.upload(ctx, bytes, typeof o.name === 'string' ? o.name : filename, scope)).id
        made.push(up); out.push(up)
        continue
      }
      throw badRequest('Each attachment is a pending id, { assetId } or { url }')
    }
    return out
  }

  /**
   * In a comment write: check the attachments it names (`ids`: pending uploads of the caller in this dataset, or
   * attachments of `commentId` itself when it is edited) and return the plan. Throws on unknown ids and the limit.
   */
  plan(ctx: Ctx, ids: string[], commentId: string | null, scope?: AttachmentScope): { keep: AttachmentRow[]; add: AttachmentRow[]; remove: AttachmentRow[] } {
    // A comment that holds more files than the limit (written under an earlier one) can still be edited, as long as it adds none.
    if (ids.length > KEPT_MAX) throw tooMany(ids.length, ATTACHMENT_LIMITS.perComment)
    const by = this.#uploader(ctx)
    const where = scopeOf(ctx, scope)
    const current = commentId ? (this.of([commentId]).get(commentId) ?? []) : []
    const max = ATTACHMENT_LIMITS.perComment
    if (ids.length > max && ids.some((id) => !current.some((r) => r.id === id))) throw tooMany(ids.length, max)
    const seen = new Set<string>()
    const keep: AttachmentRow[] = [], add: AttachmentRow[] = []
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const own = current.find((r) => r.id === id)
      if (own) { keep.push(own); continue }
      const r = this.row(id)
      if (!r || r.comment_id !== null || r.project_id !== ctx.project.id || (r.dataset_id ?? null) !== where.datasetId || r.uploaded_by !== by) {
        throw new SepareError(404, 'comment_attachment_not_found', `Attachment ${String(id).slice(0, 80)} not found`, {
          hint: 'Upload the file first (POST …/comments/<dataset>/attachments) and send its id; an upload is yours, in that dataset, and kept a day until it is sent',
        })
      }
      add.push(r)
    }
    if (add.length && keep.length + add.length > max) throw tooMany(keep.length + add.length, max)
    return { keep, add, remove: current.filter((r) => !seen.has(r.id)) }
  }

  /** In the write's transaction: link the plan to the comment, in the order given. Returns the files no longer used here. */
  apply(commentId: string, order: string[], plan: { keep: AttachmentRow[]; add: AttachmentRow[]; remove: AttachmentRow[] }): string[] {
    for (const r of plan.remove) stmt(this.#db, 'DELETE FROM comment_attachments WHERE id = ?').run(r.id)
    const pos = new Map(order.map((id, i) => [id, i]))
    for (const r of [...plan.keep, ...plan.add]) stmt(this.#db, 'UPDATE comment_attachments SET comment_id = ?, position = ? WHERE id = ?').run(commentId, pos.get(r.id) ?? 0, r.id)
    return plan.remove.map((r) => r.file)
  }

  /** Delete the blobs of `files` that no attachment of the project uses any more (content-addressed: two comments may share one). */
  async dropUnused(projectId: string, files: Iterable<string>): Promise<number> {
    let dropped = 0
    for (const f of new Set(files)) {
      if (!ATTACHMENT_FILE.test(f)) continue
      if (stmt(this.#db, 'SELECT 1 AS x FROM comment_attachments WHERE project_id = ? AND file = ? LIMIT 1').get(projectId, f)) continue
      try { await blobDelete(this.app.privateBlobs, attachmentBlobKey(projectId, f)); dropped++ } catch (e) { console.error('[separe] comment attachment delete failed:', (e as Error).message) }
    }
    return dropped
  }

  #jobs = new Set<Promise<unknown>>()
  /** A fire-and-forget dropUnused for synchronous callers (`idle()` waits for them). */
  dropLater(projectId: string, files: string[]) {
    if (!files.length) return
    const job = this.dropUnused(projectId, files).catch(() => 0).finally(() => this.#jobs.delete(job))
    this.#jobs.add(job)
  }
  /** Wait until the blobs of deleted attachments are gone (tests, shutdown). */
  async idle(): Promise<void> { while (this.#jobs.size) await Promise.all([...this.#jobs]) }

  /** The files of the attachments of these comments (before they are deleted). */
  filesOf(commentIds: string[]): string[] {
    return [...this.of(commentIds).values()].flat().map((r) => r.file)
  }

  /** Remove pending uploads this request made, after the write that would have sent them failed. */
  async discard(projectId: string, ids: string[]): Promise<void> {
    const files: string[] = []
    for (const id of ids) {
      const r = this.row(id)
      if (!r || r.comment_id !== null) continue
      stmt(this.#db, 'DELETE FROM comment_attachments WHERE id = ?').run(id)
      files.push(r.file)
    }
    await this.dropUnused(projectId, files)
  }

  /** The files of a dataset's or a project's attachments, before the dataset or project goes (rows go by the foreign key). */
  filesOfScope(scope: { datasetId?: string; projectId?: string }): { projectId: string; file: string }[] {
    const rows = scope.datasetId
      ? stmt(this.#db, 'SELECT DISTINCT project_id, file FROM comment_attachments WHERE dataset_id = ?').all(scope.datasetId)
      : stmt(this.#db, 'SELECT DISTINCT project_id, file FROM comment_attachments WHERE project_id = ?').all(scope.projectId ?? '')
    return (rows as { project_id: string; file: string }[]).map((r) => ({ projectId: r.project_id, file: r.file }))
  }

  /** Remove a pending upload of the caller (before sending). */
  async removePending(ctx: Ctx, id: string, scope?: AttachmentScope): Promise<void> {
    const r = this.row(id)
    const by = this.#uploader(ctx)
    const where = scopeOf(ctx, scope)
    if (!r || r.comment_id !== null || r.project_id !== ctx.project.id || (r.dataset_id ?? null) !== where.datasetId || r.uploaded_by !== by) {
      throw new SepareError(404, 'comment_attachment_not_found', `Attachment ${String(id).slice(0, 80)} not found`, { hint: 'Only your own uploads that are not sent yet can be removed this way; edit the comment to remove a sent attachment' })
    }
    stmt(this.#db, 'DELETE FROM comment_attachments WHERE id = ?').run(r.id)
    await this.dropUnused(ctx.project.id, [r.file])
  }

  /** The retention job: pending uploads older than a day are deleted (with their blobs when unused). */
  async expirePending(projectId: string, now = Date.now()): Promise<number> {
    const before = new Date(now - ATTACHMENT_LIMITS.pendingMs).toISOString()
    const rows = stmt(this.#db, 'SELECT id, file FROM comment_attachments WHERE project_id = ? AND comment_id IS NULL AND created_at < ?').all(projectId, before) as { id: string; file: string }[]
    if (!rows.length) return 0
    stmt(this.#db, 'DELETE FROM comment_attachments WHERE project_id = ? AND comment_id IS NULL AND created_at < ?').run(projectId, before)
    await this.dropUnused(projectId, rows.map((r) => r.file))
    return rows.length
  }

  /** A person's account is deleted: their pending uploads go (sent attachments stay with their comments, like the text). */
  async forgetUploader(userId: string): Promise<void> {
    const rows = stmt(this.#db, 'SELECT project_id, file FROM comment_attachments WHERE uploaded_by = ? AND comment_id IS NULL').all(userId) as { project_id: string; file: string }[]
    stmt(this.#db, 'DELETE FROM comment_attachments WHERE uploaded_by = ? AND comment_id IS NULL').run(userId)
    for (const r of rows) await this.dropUnused(r.project_id, [r.file])
  }

  // ------------------------------------------------------------------ snapshots

  /** The attachments of snapshot comments, by comment id. */
  snapshotOf(commentIds: string[]): Map<string, SnapshotAttachment[]> {
    const out = new Map<string, SnapshotAttachment[]>()
    for (const [cid, rows] of this.of(commentIds)) {
      out.set(cid, rows.map((r) => ({ id: r.id, position: n(r.position), file: r.file, name: r.name, mime: r.mime, size: n(r.size), width: r.width === null ? null : n(r.width), height: r.height === null ? null : n(r.height), pages: r.pages === null ? null : n(r.pages), uploaded_by: r.uploaded_by, created_at: r.created_at })))
    }
    return out
  }

  /** An attachment record of a snapshot, checked like a write (the type comes from the stored extension); null when it is not one. */
  static record(v: unknown): SnapshotAttachment | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const r = v as Record<string, unknown>
    if (typeof r.id !== 'string' || !ID.test(r.id) || typeof r.file !== 'string') return null
    const m = ATTACHMENT_FILE.exec(r.file)
    const mime = m ? Object.keys(ATTACHMENT_TYPES).find((t) => SERVED[m[1]]?.split(';')[0] === t) : undefined
    if (!mime) return null
    const int = (x: unknown, max: number) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max ? x : null)
    const size = int(r.size, SNAPSHOT_MAX_BYTES)
    if (!size) return null
    const name = typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f]/g, '').slice(0, ATTACHMENT_LIMITS.name) || 'attachment' : 'attachment'
    const created = typeof r.created_at === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(r.created_at) ? r.created_at : nowIso()
    return { id: r.id, position: int(r.position, 1000) ?? 0, file: r.file, name, mime, size, width: int(r.width, 1_000_000), height: int(r.height, 1_000_000), pages: int(r.pages, 1_000_000),
      uploaded_by: typeof r.uploaded_by === 'string' && /^[~A-Za-z0-9_-]{1,64}$/.test(r.uploaded_by) ? r.uploaded_by : '~former', created_at: created }
  }

  /** Put a restored comment's attachments back (in the restore's transaction). Ids taken elsewhere get new ones. */
  restoreRows(projectId: string, datasetId: string | null, commentId: string, list: SnapshotAttachment[], present: (file: string) => boolean): number {
    let k = 0
    stmt(this.#db, 'DELETE FROM comment_attachments WHERE comment_id = ?').run(commentId)
    for (const a of list) {
      if (!present(a.file)) continue
      const taken = stmt(this.#db, 'SELECT 1 AS x FROM comment_attachments WHERE id = ?').get(a.id)
      stmt(this.#db, `INSERT INTO comment_attachments (id, project_id, dataset_id, comment_id, position, file, name, mime, size, width, height, pages, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(taken ? newId('catt') : a.id, projectId, datasetId, commentId, a.position, a.file, a.name, a.mime, a.size, a.width, a.height, a.pages, a.uploaded_by, a.created_at)
      k++
    }
    return k
  }
}

const tooMany = (count: number, max: number) => new SepareError(422, 'comment_attachment_limit', `A comment has at most ${max} attachments (${count} given)`, {
  details: { max }, hint: 'Attach fewer files, put them into one ZIP, or write a reply with the rest',
})

const services = new WeakMap<App, CommentAttachments>()
export function commentAttachments(app: App): CommentAttachments {
  let s = services.get(app)
  if (!s) services.set(app, (s = new CommentAttachments(app)))
  return s
}
