// TES-770: attachments of the Studio assistant: an image, a PDF or a text file a person adds to their message.
//
// Flow: POST …/ai/assistant/attachments uploads one file (raw body or multipart `file`) and answers a pending
// attachment (aiatt_…, the uploader's, kept a day); the next message names it (`attachments: ["aiatt_…"]`) and it joins
// that message and its conversation. The model gets it in that message only: images and PDFs as the provider's own
// content parts, text files as data in the message. Later turns read a note that it was attached.
//
// Security:
//  - The kind comes from the bytes (src/media/detect.ts sniff), never from the name: PNG, JPEG, WebP and GIF images,
//    PDFs, and UTF-8 text (txt, md, csv, json; anything that sniffs as HTML, SVG, XML or binary is refused).
//  - Limits: ATTACHMENT_LIMITS (size per kind, per message, waiting uploads per person).
//  - Private: the bytes are a private blob (no public route resolves it); GET …/attachments/:id serves it to its owner
//    only, in the scope it was uploaded in. It never becomes a media asset, so no upload permission is bypassed.
//  - Deleted with its conversation (and so by the AI retention), with the person's account, or after a day unsent.
//  - Untrusted: a turn with an attachment is tainted like a read of untrusted content (src/ai/runtime/taint.ts).
//  - The model must read it: an image needs a model that sees images, a PDF one that reads PDFs (422 with a hint).
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import type { App } from '../../server/context.ts'
import type { ChatAttachment, LlmProvider } from '../provider.ts'
import { attachmentSupport, attachmentsUnreadable } from '../provider.ts'
import { SepareError } from '../../lib/errors.ts'
import { newId, nowIso } from '../../lib/ids.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { sniff } from '../../media/detect.ts'
import { blobDelete, blobLocalPath, blobPut } from '../../media/media.ts'
import { wrapData } from './prompt.ts'

/** The fixed limits of assistant attachments. */
export const ATTACHMENT_LIMITS = {
  /** Files on one message. */
  perMessage: 4,
  /** Uploads one person holds that are not sent yet, per scope. */
  pending: 10,
  /** Bytes of one image, one PDF and one text file. */
  imageBytes: 5 * 1024 * 1024,
  pdfBytes: 10 * 1024 * 1024,
  textBytes: 200 * 1024,
  /** An upload not sent with a message is deleted after this. */
  pendingMs: 24 * 3600_000,
  /** File name characters kept. */
  name: 120,
} as const
/** The largest upload of any kind (the route refuses a larger body before reading it). */
export const MAX_ATTACHMENT_BYTES = Math.max(ATTACHMENT_LIMITS.imageBytes, ATTACHMENT_LIMITS.pdfBytes, ATTACHMENT_LIMITS.textBytes)

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json'])
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md', 'text/csv': 'csv', 'application/json': 'json' }

export type AttachmentKind = 'image' | 'pdf' | 'text'
export interface AttachmentView {
  id: string; name: string; kind: AttachmentKind; mime: string; size: number; width: number | null; height: number | null
  /** About how many input tokens the model reads for it (images and PDFs are not free). */
  estTokens: number
  createdAt: string
}
interface Row { id: string; user_id: string; project_id: string | null; conversation_id: string | null; message_id: string | null; name: string; mime: string; kind: AttachmentKind; size: number; width: number | null; height: number | null; est_tokens: number; blob_key: string; created_at: string }

const view = (r: Row): AttachmentView => ({ id: r.id, name: r.name, kind: r.kind, mime: r.mime, size: Number(r.size), width: r.width === null ? null : Number(r.width), height: r.height === null ? null : Number(r.height), estTokens: Number(r.est_tokens), createdAt: r.created_at })
const blobKey = (projectId: string | null, id: string, mime: string) => `private/${projectId ?? '_instance'}/assistant/${id}.${EXT[mime] ?? 'bin'}`
const cleanName = (n: string | undefined, mime: string) => (n ?? '').replace(/[\u0000-\u001f\u007f/\\]/g, '').trim().slice(0, ATTACHMENT_LIMITS.name) || `attachment.${EXT[mime] ?? 'bin'}`
const mb = (n: number) => `${Math.round(n / 1048576)} MB`

export const attachmentTooLarge = (bytes: number, max: number) => new SepareError(413, 'ai_attachment_too_large', `An attachment of this kind has at most ${max >= 1048576 ? mb(max) : `${Math.round(max / 1024)} KB`} (this file has ${(bytes / 1048576).toFixed(1)} MB)`, {
  details: { maxBytes: max }, hint: 'Make the image smaller, split the file, or paste the part that matters into the message',
})
const refused = (mime: string) => new SepareError(415, 'ai_attachment_type', `The assistant cannot read this kind of file (detected ${mime})`, {
  details: { mimeType: mime, allowed: 'images (PNG, JPEG, WebP, GIF), PDF, and text files (txt, md, csv, json)' }, hint: 'Attach an image, a PDF or a text file, or paste the text into the message',
})
const notFound = () => new SepareError(404, 'ai_attachment_not_found', 'Attachment not found', { hint: 'Upload the file again (POST …/ai/assistant/attachments); an attachment not sent within a day is deleted' })

/** The kind of a file from its bytes (and, for text only, its name's extension), or 415. */
export function attachmentKind(bytes: Uint8Array, name: string): { kind: AttachmentKind; mime: string } {
  const mime = sniff(bytes, name)
  if (IMAGE_TYPES.has(mime)) return { kind: 'image', mime }
  if (mime === 'application/pdf') return { kind: 'pdf', mime }
  if (TEXT_TYPES.has(mime) && !bytes.includes(0)) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw refused('application/octet-stream') }
    return { kind: 'text', mime }
  }
  throw refused(mime)
}

/** About how many input tokens an attachment costs (providers resize images to about 1,600 tokens at most). */
function estimate(kind: AttachmentKind, bytes: Uint8Array, w: number | null, h: number | null): number {
  if (kind === 'image') return w && h ? Math.min(1_600, Math.max(85, Math.ceil((w * h) / 750))) : 1_600
  if (kind === 'pdf') { const pages = (Buffer.from(bytes).toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length || 1; return pages * 1_500 }
  return Math.ceil(bytes.byteLength / 4)
}

export class AssistantAttachments {
  app: App
  constructor(app: App) { this.app = app }

  /**
   * Store one upload of a person in a scope (a project, or null outside projects) after the checks: the kind from the
   * bytes, its size, the person's waiting uploads, and that the model can read it (`provider`).
   */
  async upload(o: { userId: string; projectId: string | null; bytes: Uint8Array; name?: string; provider: Pick<LlmProvider, 'canSeeImages' | 'canReadPdf'> }): Promise<AttachmentView> {
    if (!o.bytes.byteLength) throw new SepareError(400, 'bad_request', 'The file is empty', { hint: 'Send the file as the request body or as the multipart field "file"' })
    const { kind, mime } = attachmentKind(o.bytes, o.name ?? '')
    const max = kind === 'image' ? ATTACHMENT_LIMITS.imageBytes : kind === 'pdf' ? ATTACHMENT_LIMITS.pdfBytes : ATTACHMENT_LIMITS.textBytes
    if (o.bytes.byteLength > max) throw attachmentTooLarge(o.bytes.byteLength, max)
    const can = attachmentSupport(o.provider)
    if (kind === 'image' && !can.images) throw attachmentsUnreadable('image')
    if (kind === 'pdf' && !can.pdf) throw attachmentsUnreadable('pdf')
    this.sweep()
    const waiting = Number((stmt(this.app.admin.db, `SELECT COUNT(*) AS n FROM ai_attachments WHERE user_id = ? AND message_id IS NULL AND ${o.projectId === null ? 'project_id IS NULL' : 'project_id = ?'}`)
      .get(...(o.projectId === null ? [o.userId] : [o.userId, o.projectId])) as { n: number }).n)
    if (waiting >= ATTACHMENT_LIMITS.pending) throw new SepareError(429, 'ai_attachment_limit', `${ATTACHMENT_LIMITS.pending} attachments already wait to be sent`, { hint: 'Send them with a message, or remove some from the message first' })
    let w: number | null = null, h: number | null = null
    if (kind === 'image') {
      try { const m = await sharp(o.bytes, { animated: false }).metadata(); w = m.width ?? null; h = m.height ?? null } catch { throw refused(mime) } // bytes that only start like an image
    }
    const id = newId('aiatt')
    const key = blobKey(o.projectId, id, mime)
    await blobPut(this.app.privateBlobs, key, o.bytes)
    const row: Row = { id, user_id: o.userId, project_id: o.projectId, conversation_id: null, message_id: null, name: cleanName(o.name, mime), mime, kind, size: o.bytes.byteLength, width: w, height: h, est_tokens: estimate(kind, o.bytes, w, h), blob_key: key, created_at: nowIso() }
    stmt(this.app.admin.db, 'INSERT INTO ai_attachments (id, user_id, project_id, conversation_id, message_id, name, mime, kind, size, width, height, est_tokens, blob_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.project_id, null, null, row.name, row.mime, row.kind, row.size, row.width, row.height, row.est_tokens, row.blob_key, row.created_at)
    return view(row)
  }

  /** One attachment of this person in this scope, or 404 (someone else's does not exist for them). */
  own(id: string, userId: string, projectId: string | null): Row {
    const r = stmt(this.app.admin.db, 'SELECT * FROM ai_attachments WHERE id = ?').get(id) as Row | undefined
    if (!r || r.user_id !== userId || (r.project_id ?? null) !== projectId) throw notFound()
    return r
  }

  /** The bytes of an attachment for its owner (the route sends them). */
  async file(id: string, userId: string, projectId: string | null): Promise<{ row: AttachmentView; path: string }> {
    const r = this.own(id, userId, projectId)
    const path = await blobLocalPath(this.app.privateBlobs, r.blob_key)
    if (!path) throw notFound()
    return { row: view(r), path }
  }

  /** Remove a waiting upload (the person took it off the message before sending). */
  async remove(id: string, userId: string, projectId: string | null) {
    const r = this.own(id, userId, projectId)
    if (r.message_id) throw new SepareError(409, 'ai_attachment_sent', 'This attachment was sent with a message', { hint: 'It is deleted with its conversation' })
    await this.#drop([r])
  }

  /**
   * The attachments a message names, checked (the person's own, in this scope, not sent before, at most perMessage, and
   * readable by the model) and read: what the model gets (images and PDFs as parts, text files as data) and what the
   * panel shows. claim() then ties them to the stored message.
   */
  async load(ids: unknown, o: { userId: string; projectId: string | null; provider: Pick<LlmProvider, 'canSeeImages' | 'canReadPdf'> }): Promise<{ ids: string[]; parts: ChatAttachment[]; text: string; views: AttachmentView[] }> {
    if (ids === undefined || ids === null) return { ids: [], parts: [], text: '', views: [] }
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new SepareError(400, 'bad_request', 'attachments must be a list of attachment ids', { hint: 'Upload each file with POST …/ai/assistant/attachments and send { "attachments": ["aiatt_…"] }' })
    const unique = [...new Set(ids as string[])]
    if (unique.length > ATTACHMENT_LIMITS.perMessage) throw new SepareError(400, 'ai_attachment_limit', `A message has at most ${ATTACHMENT_LIMITS.perMessage} attachments`, { hint: 'Send the others with the next message' })
    const rows = unique.map((id) => this.own(id, o.userId, o.projectId))
    if (rows.some((r) => r.message_id)) throw new SepareError(409, 'ai_attachment_sent', 'An attachment was sent with another message already', { hint: 'Upload the file again to send it once more' })
    const can = attachmentSupport(o.provider)
    if (rows.some((r) => r.kind === 'image') && !can.images) throw attachmentsUnreadable('image')
    if (rows.some((r) => r.kind === 'pdf') && !can.pdf) throw attachmentsUnreadable('pdf')
    const parts: ChatAttachment[] = []
    const texts: string[] = []
    for (const r of rows) {
      const path = await blobLocalPath(this.app.privateBlobs, r.blob_key)
      if (!path) throw notFound()
      const bytes = readFileSync(path)
      if (r.kind === 'text') texts.push(`The person attached the file "${r.name}":\n${wrapData(`attachment:${r.name}`, new TextDecoder().decode(bytes))}`)
      else parts.push({ kind: r.kind, mediaType: r.mime, data: bytes.toString('base64'), name: r.name })
    }
    return { ids: unique, parts, text: texts.join('\n\n'), views: rows.map(view) }
  }

  /** Tie loaded attachments to the message they were sent with (only unsent ones: two requests never both claim one). */
  claim(ids: string[], conversationId: string, messageId: string) {
    for (const id of ids) stmt(this.app.admin.db, 'UPDATE ai_attachments SET conversation_id = ?, message_id = ? WHERE id = ? AND message_id IS NULL').run(conversationId, messageId, id)
  }

  /** The attachments of a conversation's messages, by message id (the panel shows them under the person's message). */
  ofConversation(conversationId: string): Map<string, AttachmentView[]> {
    const out = new Map<string, AttachmentView[]>()
    for (const r of stmt(this.app.admin.db, 'SELECT * FROM ai_attachments WHERE conversation_id = ? ORDER BY created_at, id').all(conversationId) as unknown as Row[]) {
      if (!r.message_id) continue
      const list = out.get(r.message_id) ?? []
      list.push(view(r))
      out.set(r.message_id, list)
    }
    return out
  }

  /** A conversation is deleted (by its owner or the retention): its attachments go with it. */
  deleteForConversation(conversationId: string) {
    void this.#drop(stmt(this.app.admin.db, 'SELECT * FROM ai_attachments WHERE conversation_id = ?').all(conversationId) as unknown as Row[])
  }

  /** A person's account is deleted: every attachment of theirs. */
  deleteForUser(userId: string) {
    void this.#drop(stmt(this.app.admin.db, 'SELECT * FROM ai_attachments WHERE user_id = ?').all(userId) as unknown as Row[])
  }

  /** Uploads not sent within ATTACHMENT_LIMITS.pendingMs (at most every ten minutes per process). */
  #swept = 0
  sweep(force = false) {
    if (!force && Date.now() - this.#swept < 10 * 60_000) return
    this.#swept = Date.now()
    const before = new Date(Date.now() - ATTACHMENT_LIMITS.pendingMs).toISOString()
    void this.#drop(stmt(this.app.admin.db, 'SELECT * FROM ai_attachments WHERE message_id IS NULL AND created_at < ?').all(before) as unknown as Row[])
  }

  /** Rows first (nothing names a dropped file any more), then the blobs. */
  async #drop(rows: Row[]) {
    for (const r of rows) stmt(this.app.admin.db, 'DELETE FROM ai_attachments WHERE id = ?').run(r.id)
    for (const r of rows) {
      try { await blobDelete(this.app.privateBlobs, r.blob_key) } catch (e) { console.error('[separe] assistant attachment delete failed:', (e as Error).message) }
    }
  }
}

const services = new WeakMap<App, AssistantAttachments>()
export function assistantAttachments(app: App): AssistantAttachments {
  let s = services.get(app)
  if (!s) services.set(app, (s = new AssistantAttachments(app)))
  return s
}

/** The note later turns read in place of an attachment (the model saw it in the message it came with). */
export const attachmentNote = (views: AttachmentView[]) => views.length ? `\n\n[Separe] The person attached ${views.map((v) => `"${v.name}" (${v.kind === 'text' ? 'a text file' : v.kind === 'pdf' ? 'a PDF' : 'an image'})`).join(', ')} to this message; you read ${views.length === 1 ? 'it' : 'them'} then.` : ''
