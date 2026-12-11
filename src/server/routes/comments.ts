// TES-521: comments (the `comments` module; src/comments/service.ts has the rules, docs/guides/comments.md the guide).
// Comments are private: every route needs a person (Studio session, a person's agent credential) with content:read, or
// a project token with content:write, and read access to the document. Data-plane routes of a dataset:
//   GET    /p/:pid/:ver/comments/:dataset                  threads: documentId?, status? (open|resolved|all), awaiting?, page?, pageSize?, sort? (time), order?
//   GET    /p/:pid/:ver/comments/:dataset/counts           ?ids=a,b,… open and resolved threads per document (the document list)
//   POST   /p/:pid/:ver/comments/:dataset/counts           { ids: [...] } the same, for long id lists (TES-538: no URL limit behind proxies)
//   GET    /p/:pid/:ver/comments/:dataset/people           ?documentId= the people who may be mentioned there
//   GET    /p/:pid/:ver/comments/:dataset/:id              one thread (the id of any of its comments)
//   POST   /p/:pid/:ver/comments/:dataset                  { documentId, body, anchor?, threadId?, dryRun? } a thread or a reply   (201)
//   PATCH  /p/:pid/:ver/comments/:dataset/:id              { body, dryRun? } edit your own comment
//   POST   /p/:pid/:ver/comments/:dataset/:id/resolve      { resolved?: true | false } resolve or reopen the thread
//   DELETE /p/:pid/:ver/comments/:dataset/:id              move to the Trash (your own; admins: any)
// TES-649: the Trash lists, restores and deletes trashed comments for good (…/trash/<dataset>?kind=comments).
// feat/comment-attachments (src/comments/attachments.ts):
//   POST   /p/:pid/:ver/comments/:dataset/attachments      ?documentId=&filename= one file (raw body or multipart `file`) → a pending attachment (201)
//   DELETE /p/:pid/:ver/comments/:dataset/attachments/:aid remove your pending upload
//   GET    /p/:pid/:ver/comments/:dataset/attachments/:aid the file: a signed URL (exp, sig) or a caller who may read the comment
//   POST   /p/:pid/:ver/comments/:dataset/:id/reactions    { emoji } add your reaction
//   DELETE /p/:pid/:ver/comments/:dataset/:id/reactions    ?emoji= remove it
//   GET    …/comments/:dataset?awaiting=me                 the open threads that wait for your answer, grouped by document
// A person's notifications in a project (their comment emails are switched in Account › Notifications,
// /v1/auth/notifications, kinds comments.mention and comments.reply):
//   GET    /v1/projects/:pid/comments/notifications        ?unread=true&limit=
//   POST   /v1/projects/:pid/comments/notifications/read   { ids } | { all: true }
// While the module is off the comment routes answer 404 module_disabled (src/modules.ts ROUTE_RULES), except a person's
// notifications: they are core (TES-482 N3) and then list page mentions only.
import { allowWhilePaused } from '../read-only.ts' // TES-460
import { Hono, type Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/types.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { refuseOffsetPaging } from '../../lib/paging.ts'
import { comments } from '../../comments/service.ts'
import { attachmentBlobKey, commentAttachments, ATTACHMENT_LIMITS, attachmentTooLarge, downloadName, servedType, type AttachmentRow } from '../../comments/attachments.ts' // feat/comment-attachments
import { assetSecurityHeaders, blobLocalPath, parseTransform, transformPrivateImage } from '../../media/media.ts'
import { isAnimated, servesStored } from '../../media/optimize.ts'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

/** Pending ids for the service (a dry run never fetches: an asset or a URL in it is not checked). */
const pendingIds = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : v)

export function registerComments(http: Http, app: App, h: Helpers) {
  const svc = comments(app)
  const r = new Hono<Env>()
  const cctx = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    c.header('Cache-Control', 'private, no-store')
    return ctx
  }
  const object = async (c: Context<Env>, hint: string) => {
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('Body must be an object', undefined, hint)
    return b
  }
  const dry = (c: Context<Env>, b: Record<string, unknown>) => h.bool(c.req.query('dryRun')) || b.dryRun === true

  const att = commentAttachments(app)
  r.get('/comments/:dataset', (c) => {
    const ctx = cctx(c)
    const q = c.req.query()
    refuseOffsetPaging(q)
    return c.json(svc.list(ctx, { documentId: q.documentId, status: q.status || undefined, awaiting: q.awaiting || undefined, page: q.page, pageSize: q.pageSize, sort: q.sort, order: q.order }))
  })
  r.get('/comments/:dataset/counts', (c) => {
    const ctx = cctx(c)
    const ids = (c.req.query('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    if (!ids.length) throw badRequest('ids is required: document ids separated by commas', undefined, '?ids=post-1,post-2')
    return c.json({ counts: svc.counts(ctx, ids) })
  })
  r.post('/comments/:dataset/counts', async (c) => {
    const ctx = cctx(c)
    const b = await object(c, 'Body: { "ids": ["post-1", "post-2"] } (at most 500)')
    if (!Array.isArray(b.ids) || !b.ids.length || !b.ids.every((x) => typeof x === 'string' && x.length <= 200)) throw badRequest('ids is required: an array of document ids', undefined, '{ "ids": ["post-1", "post-2"] }')
    return c.json({ counts: svc.counts(ctx, b.ids as string[]) })
  })
  allowWhilePaused(r, 'POST', '/comments/:dataset/counts') // TES-460: answers while saving is paused
  r.get('/comments/:dataset/people', (c) => {
    const ctx = cctx(c)
    return c.json({ people: svc.people(ctx, c.req.query('documentId')) })
  })
  // ---------------------------------------------------------------- feat/comment-attachments
  r.post('/comments/:dataset/attachments', async (c) => {
    const ctx = cctx(c)
    svc.assertCanComment(ctx, c.req.query('documentId'))
    const { bytes, filename } = await attachmentUpload(c)
    return c.json({ attachment: await att.upload(ctx, bytes, filename) }, 201)
  })
  r.delete('/comments/:dataset/attachments/:aid', async (c) => {
    const ctx = cctx(c)
    svc.check(ctx, { write: true })
    await att.removePending(ctx, c.req.param('aid'))
    return c.json({ removed: c.req.param('aid') })
  })
  r.get('/comments/:dataset/attachments/:aid', async (c) => {
    const pid = c.req.param('pid')!, dataset = c.req.param('dataset')!, aid = c.req.param('aid')
    const ds = app.admin.project(pid) ? app.admin.dataset(pid, dataset) : undefined
    const row = att.row(aid)
    const missing = () => new SepareError(404, 'comment_attachment_not_found', 'Attachment not found', { hint: 'List the comment again: its answer carries fresh signed URLs' })
    if (!ds || !row || row.project_id !== pid || row.dataset_id !== ds.id) throw missing()
    const check = att.verify(pid, dataset, aid, c.req.query('exp'), c.req.query('sig'))
    let signed = false
    if (check === 'ok') signed = true
    else {
      // Without a valid signature: a caller who may read the comment (the Studio, a token). Anyone else learns nothing.
      const pr = c.get('principal')
      if (!pr || pr.kind === 'anonymous') {
        if (check === 'expired') throw new SepareError(410, 'url_expired', 'This attachment link has expired', { hint: 'List the comment again (GET …/comments/<dataset>?documentId=…): its answer carries fresh signed URLs' })
        if (check === 'invalid') throw new SepareError(403, 'invalid_signature', 'Missing or invalid signature', { hint: 'Use the url of the attachment from a comment list, or send a credential that may read the comment' })
        throw unauthorized('Comment attachments are private', 'Use a signed url from a comment list, or send Authorization: Bearer <token>')
      }
      svc.assertCanSeeAttachment(h.pctx(c), row)
    }
    // A comment moved to the Trash: a signed URL handed out before no longer opens it for everyone who could read it.
    const state = svc.attachmentState(row)
    if (state === 'gone') throw missing()
    if (state === 'trashed' && signed) {
      const pr = c.get('principal')
      if (!pr || pr.kind === 'anonymous') throw missing()
      svc.assertCanSeeAttachment(h.pctx(c), row)
    }
    return sendAttachment(c, app, pid, row, signed, missing)
  })
  r.post('/comments/:dataset/:id/reactions', async (c) => {
    const ctx = cctx(c)
    const b = await object(c, 'Body: { "emoji": "👍" }')
    return c.json({ comment: svc.react(ctx, c.req.param('id'), b.emoji, true) })
  })
  r.delete('/comments/:dataset/:id/reactions', (c) => c.json({ comment: svc.react(cctx(c), c.req.param('id'), c.req.query('emoji'), false) }))

  r.get('/comments/:dataset/:id', (c) => c.json({ thread: svc.thread(cctx(c), c.req.param('id')) }))
  r.post('/comments/:dataset', async (c) => {
    const ctx = cctx(c)
    const b = await object(c, 'Body: { "documentId": "…", "body": "Text, mention with <@user id>", "anchor"?: { "field"?, "block"?, "text"? }, "threadId"?: "<comment id, to reply>", "attachments"?: ["catt_…" | { "assetId" } | { "url" }], "dryRun"?: true }')
    // Attachments given as an asset or a URL become pending uploads first (after the write checks, before any fetch).
    const dryRun = dry(c, b)
    // Every check before anything is fetched or copied; uploads made here go again when the write fails.
    if (b.attachments !== undefined && !dryRun) svc.assertCanComment(ctx, b.threadId !== undefined && b.threadId !== null && b.threadId !== '' ? svc.documentOfComment(ctx, b.threadId) : b.documentId)
    const made: string[] = []
    try {
      const attachments = dryRun ? b.attachments : await att.resolve(ctx, b.attachments, made)
      const out = svc.add(ctx, { documentId: b.documentId, body: b.body, anchor: b.anchor, threadId: b.threadId, attachments: pendingIds(attachments) }, { dryRun })
      return c.json(out, out.dryRun ? 200 : 201)
    } catch (e) { await att.discard(ctx.project.id, made); throw e }
  })
  r.patch('/comments/:dataset/:id', async (c) => {
    const ctx = cctx(c)
    const b = await object(c, 'Body: { "body"?: "The new text", "attachments"?: ["catt_…"] (the files after the edit), "dryRun"?: true }')
    const dryRun = dry(c, b)
    // Authorship and access before anything is fetched or copied; uploads made here go again when the edit fails.
    if (b.attachments !== undefined && !dryRun) svc.assertCanEdit(ctx, c.req.param('id'))
    const made: string[] = []
    try {
      const attachments = dryRun ? b.attachments : await att.resolve(ctx, b.attachments, made)
      return c.json(svc.edit(ctx, c.req.param('id'), { body: b.body, attachments: pendingIds(attachments) }, { dryRun }))
    } catch (e) { await att.discard(ctx.project.id, made); throw e }
  })
  r.post('/comments/:dataset/:id/resolve', async (c) => {
    const ctx = cctx(c)
    const b = await object(c, 'Body: { "resolved"?: true | false } (false reopens the thread)')
    if (b.resolved !== undefined && typeof b.resolved !== 'boolean') throw badRequest('resolved must be true or false')
    return c.json({ thread: svc.resolve(ctx, c.req.param('id'), b.resolved !== false) })
  })
  r.delete('/comments/:dataset/:id', (c) => c.json({ comment: svc.trash(cctx(c), c.req.param('id')) }))
  http.route('/p/:pid/:ver', r)

  // ================================================================ a person's notifications
  const personal = (c: Context<Env>) => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    // TES-482 (N3): the route is core now (no module gate in front of it): only people with read access to the project's
    // content have notifications here; anyone else is refused, as the other project routes refuse them.
    h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return a
  }
  http.get('/v1/projects/:pid/comments/notifications', (c) => {
    const a = personal(c)
    const q = c.req.query()
    return c.json(svc.notifications(a, app.project(a.projectId), { unread: h.bool(q.unread), limit: queryInt(q.limit, { def: 50, max: 100 }) }))
  })
  http.post('/v1/projects/:pid/comments/notifications/read', async (c) => {
    const a = personal(c)
    const b = await h.body(c)
    if (!isObj(b) || (b.all !== true && !(Array.isArray(b.ids) && b.ids.every((x) => typeof x === 'string')))) throw badRequest('ids or all is required', undefined, 'Body: { "ids": ["cnt_…"] } or { "all": true }')
    return c.json({ read: svc.markRead(a, a.projectId, { all: b.all === true, ids: b.ids as string[] | undefined }) })
  })
}

/**
 * The bytes of a comment attachment (TES-585: also of a discussion post) to a caller already checked: inline for raster
 * images (with renditions) and a PDF in the Studio's own viewer, else a download; private caching while `signed` holds.
 */
export async function sendAttachment(c: Context<Env>, app: App, pid: string, row: AttachmentRow, signed: boolean, missing: () => SepareError): Promise<Response> {
  const path = await blobLocalPath(app.privateBlobs, attachmentBlobKey(pid, row.file))
  if (!path) throw missing()
  const type = servedType(row.file)
  const ext = row.file.split('.').pop() ?? ''
  const dl = c.req.query('dl') !== undefined
  const raster = /^image\/(jpeg|png|gif|webp|avif)$/.test(type)
  // Inline: raster images, and a PDF only in the Studio's own viewer (same-origin), as the media files route does.
  const inline = !dl && (raster || (type === 'application/pdf' && c.req.header('sec-fetch-site') === 'same-origin'))
  const name = downloadName(row.name, row.file)
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const star = /[^\x20-\x7e]/.test(name) ? `; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())}` : ''
  const exp = Number(c.req.query('exp'))
  const left = signed ? Math.max(0, Math.min(exp - Math.floor(Date.now() / 1000), 3600)) : 0
  const headers = (contentType: string): Record<string, string> => ({
    'content-type': contentType, ...assetSecurityHeaders(contentType),
    // Never in a shared cache or a CDN: private to the browser, for as long as the signature holds.
    'cache-control': left > 0 ? `private, max-age=${left}` : 'private, no-store', 'referrer-policy': 'no-referrer',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"${star}`,
    ...(type === 'application/pdf' ? { 'x-frame-options': 'SAMEORIGIN' } : {}),
  })
  if (raster && !dl) {
    const url = new URL(c.req.url)
    const params = parseTransform(url.searchParams, c.req.header('accept') ?? '')
    if (params && !(await isAnimated(path, ext) && servesStored(url.searchParams))) {
      // In memory: never in the shared image cache. TES-707: under load AVIF may be WebP, and a variant not ready in
      // time is the stored file; neither is kept by the browser (private, no-store).
      const vary: Record<string, string> = url.searchParams.get('auto') === 'format' ? { vary: 'Accept' } : {}
      const out = await transformPrivateImage(path, ext, params, { autoFormat: url.searchParams.get('auto') === 'format' && !url.searchParams.has('fm') })
      if (out) return c.body(new Uint8Array(out.body), 200, { ...headers(out.contentType), 'content-length': String(out.body.length), ...vary, ...(out.fallback ? { 'cache-control': 'private, no-store', 'x-image-fallback': out.fallback } : {}) })
      return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers(type), 'content-length': String(statSync(path).size), 'cache-control': 'private, no-store', 'x-image-fallback': 'original' } })
    }
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers(type), 'content-length': String(statSync(path).size) } })
}

/**
 * The file of an attachment upload: a multipart "file" field, or the raw body with `?filename=`. Too large by its
 * declared length: 413 before it is read. TES-770: the assistant's attachments pass their own limit and error.
 */
export async function attachmentUpload(c: Context<Env>, o: { max: number; tooLarge: (bytes: number, max: number) => Error } = { max: ATTACHMENT_LIMITS.bytes, tooLarge: attachmentTooLarge }): Promise<{ bytes: Uint8Array; filename: string | undefined }> {
  const max = o.max
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > max + 1024 * 1024) throw o.tooLarge(declared, max)
  const filename = c.req.query('filename')
  if ((c.req.header('content-type') ?? '').startsWith('multipart/form-data')) {
    const file = (await c.req.formData()).get('file')
    if (!(file instanceof File)) throw badRequest('A multipart upload needs a "file" field')
    return { bytes: new Uint8Array(await file.arrayBuffer()), filename: filename ?? file.name }
  }
  return { bytes: new Uint8Array(await c.req.arrayBuffer()), filename }
}
