// TES-585: project discussions (the `workspace.discussions` part; src/discussions/service.ts has the rules,
// docs/guides/discussions.md the guide). Project-level routes: every one needs a person with discussions:read (a Studio
// session, a person's agent credential) or a project token with discussions:write. While the module is off they answer
// 404 module_disabled (its scope in src/server/http.ts).
//   GET    /v1/projects/:pid/discussions                      ?category=&filter=&q=&page=&pageSize=&order=  the list (pinned first)
//   POST   /v1/projects/:pid/discussions                      { title, body, categoryId?, attachments?, dryRun? } start one (201)
//   GET    /v1/projects/:pid/discussions/people               the people who may be mentioned
//   GET    /v1/projects/:pid/discussions/unread-count         { unread }: live discussions with activity since you read them (the sidebar)
//   GET    /v1/projects/:pid/discussions/categories           the categories
//   POST   /v1/projects/:pid/discussions/categories           { name, description?, color?, position? } (admin, 201)
//   PATCH  /v1/projects/:pid/discussions/categories/:cid      the same fields (admin)
//   DELETE /v1/projects/:pid/discussions/categories/:cid      its discussions stay, without a category (admin)
//   POST   /v1/projects/:pid/discussions/attachments          ?filename= one file (raw body or multipart `file`) → a pending attachment (201)
//   DELETE /v1/projects/:pid/discussions/attachments/:aid     remove your pending upload
//   GET    /v1/projects/:pid/discussions/attachments/:aid     the file: a signed URL (exp, sig) or a caller who may read its post
//   PATCH  /v1/projects/:pid/discussions/posts/:postId        { body?, attachments?, dryRun? } edit your own post
//   DELETE /v1/projects/:pid/discussions/posts/:postId        move a reply to the Trash (yours; admins: any)
//   POST   /v1/projects/:pid/discussions/posts/:postId/reactions  { emoji }
//   DELETE /v1/projects/:pid/discussions/posts/:postId/reactions  ?emoji=
//   GET    /v1/projects/:pid/discussions/:id                  one discussion with its posts
//   PATCH  /v1/projects/:pid/discussions/:id                  { title?, categoryId?, pinned?, locked?, answerId?, dryRun? }
//   DELETE /v1/projects/:pid/discussions/:id                  move it to the Trash (its author; admins: any)
//   POST   /v1/projects/:pid/discussions/:id/replies          { body, attachments?, dryRun? } (201)
//   POST   /v1/projects/:pid/discussions/:id/follow           { following?: true | false }
//   POST   /v1/projects/:pid/discussions/:id/read             mark it read for you
//   GET    /v1/projects/:pid/discussions/:id/history          its activity (who started, replied, edited, moderated)
// Notifications of posts are in the person's Inbox (TES-879: GET /v1/projects/:pid/inbox?tab=updates, core).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { refuseOffsetPaging } from '../../lib/paging.ts'
import { discussions, type DCtx } from '../../discussions/service.ts'
import { commentAttachments, DISCUSSIONS } from '../../workspace/attachments.ts'
import { attachmentUpload } from './comments.ts'
import { sendAttachment } from './comments.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

const pendingIds = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : v)

export function registerDiscussions(http: Http, app: App, h: Helpers) {
  const svc = discussions(app)
  const att = commentAttachments(app)
  const r = http.scope({ base: '/v1/projects/:pid/discussions' })
  const dctx = (c: Context<Env>): DCtx => {
    const access = h.access(c, c.req.param('pid')!)
    c.header('Cache-Control', 'private, no-store')
    return { project: app.project(access.projectId), access }
  }
  const object = async (c: Context<Env>, hint: string) => {
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('Body must be an object', undefined, hint)
    return b
  }
  const dry = (c: Context<Env>, b: Record<string, unknown>) => h.bool(c.req.query('dryRun')) || b.dryRun === true
  /** Attachments as an asset or a URL become pending uploads first (after the write checks); uploads made here go again when the write fails. */
  const withFiles = async <T>(c: Context<Env>, ctx: DCtx, b: Record<string, unknown>, write: (attachments: unknown) => T): Promise<T> => {
    const dryRun = dry(c, b)
    if (b.attachments !== undefined && !dryRun) svc.assertCanPost(ctx)
    const made: string[] = []
    try {
      const attachments = dryRun ? b.attachments : await svc.resolveAttachments(ctx, b.attachments, made)
      return write(pendingIds(attachments))
    } catch (e) { await svc.discardUploads(ctx, made); throw e }
  }

  r.get('/', (c) => {
    const ctx = dctx(c)
    const q = c.req.query()
    refuseOffsetPaging(q)
    return c.json(svc.list(ctx, { category: q.category, filter: q.filter || undefined, q: q.q, page: q.page, pageSize: q.pageSize, sort: q.sort, order: q.order }))
  })
  r.post('/', { dryRun: true }, async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "title": "…", "body": "Text, mention with <@user id>", "categoryId"?: "dcat_…", "attachments"?: ["catt_…" | { "assetId" } | { "url" }], "dryRun"?: true }')
    const out = await withFiles(c, ctx, b, (attachments) => svc.start(ctx, { title: b.title, body: b.body, categoryId: b.categoryId, attachments }, { dryRun: dry(c, b) }))
    return c.json(out, out.dryRun ? 200 : 201)
  })
  r.get('/people', (c) => c.json({ people: svc.people(dctx(c)) }))
  r.get('/unread-count', (c) => c.json(svc.unreadCount(dctx(c)))) // TES-585 (review): the sidebar's count, one query

  // ---------------------------------------------------------------- categories
  r.get('/categories', (c) => c.json({ categories: svc.categories(dctx(c)) }))
  r.post('/categories', async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "name": "Questions", "description"?: "…", "color"?: "blue", "position"?: 0 }')
    return c.json({ category: svc.createCategory(ctx, b) }, 201)
  })
  r.patch('/categories/:cid', async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "name"?, "description"?, "color"?, "position"? }')
    return c.json({ category: svc.updateCategory(ctx, c.req.param('cid'), b) })
  })
  r.delete('/categories/:cid', (c) => c.json(svc.deleteCategory(dctx(c), c.req.param('cid'))))

  // ---------------------------------------------------------------- attachments (the comment attachment store)
  r.post('/attachments', async (c) => {
    const ctx = dctx(c)
    svc.assertCanPost(ctx)
    const { bytes, filename } = await attachmentUpload(c)
    return c.json({ attachment: await svc.upload(ctx, bytes, filename) }, 201)
  })
  r.delete('/attachments/:aid', async (c) => {
    const ctx = dctx(c)
    await svc.removeUpload(ctx, c.req.param('aid'))
    return c.json({ removed: c.req.param('aid') })
  })
  r.get('/attachments/:aid', { fromAnywhere: true }, async (c) => {
    const pid = c.req.param('pid')!, aid = c.req.param('aid')
    const row = app.admin.project(pid) ? att.row(aid) : undefined
    const missing = () => new SepareError(404, 'comment_attachment_not_found', 'Attachment not found', { hint: 'Read the discussion again: its answer carries fresh signed URLs' })
    if (!row || row.project_id !== pid || row.dataset_id !== null) throw missing()
    const check = att.verify(pid, DISCUSSIONS, aid, c.req.query('exp'), c.req.query('sig'))
    const signed = check === 'ok'
    const anonymous = () => { const pr = c.get('principal'); return !pr || pr.kind === 'anonymous' }
    if (!signed) {
      if (anonymous()) {
        if (check === 'expired') throw new SepareError(410, 'url_expired', 'This attachment link has expired', { hint: 'Read the discussion again (GET …/discussions/<id>): its answer carries fresh signed URLs' })
        if (check === 'invalid') throw new SepareError(403, 'invalid_signature', 'Missing or invalid signature', { hint: 'Use the url of the attachment from a discussion, or send a credential that may read it' })
        throw unauthorized('Discussion attachments are private', 'Use a signed url from a discussion, or send Authorization: Bearer <token>')
      }
      svc.assertCanSeeAttachment(dctx(c), row)
    }
    // A post or a discussion moved to the Trash: a signed URL handed out before no longer opens it for everyone.
    const state = svc.attachmentState(row)
    if (state === 'gone' || !svc.enabled(pid)) throw missing()
    if (state === 'trashed' && signed) {
      if (anonymous()) throw missing()
      svc.assertCanSeeAttachment(dctx(c), row)
    }
    return sendAttachment(c, app, pid, row, signed, missing)
  })

  // ---------------------------------------------------------------- posts
  r.patch('/posts/:postId', { dryRun: true }, async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "body"?: "The new text", "attachments"?: ["catt_…"] (the files after the edit), "dryRun"?: true }')
    return c.json(await withFiles(c, ctx, b, (attachments) => svc.editPost(ctx, c.req.param('postId'), { body: b.body, attachments: b.attachments === undefined ? undefined : attachments }, { dryRun: dry(c, b) })))
  })
  r.delete('/posts/:postId', (c) => c.json({ post: svc.trashPost(dctx(c), c.req.param('postId')) }))
  r.post('/posts/:postId/reactions', async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "emoji": "👍" }')
    return c.json({ post: svc.react(ctx, c.req.param('postId'), b.emoji, true) })
  })
  r.delete('/posts/:postId/reactions', (c) => c.json({ post: svc.react(dctx(c), c.req.param('postId'), c.req.query('emoji'), false) }))

  // ---------------------------------------------------------------- one discussion
  r.get('/:id', (c) => c.json({ discussion: svc.get(dctx(c), c.req.param('id')) }))
  r.patch('/:id', { dryRun: true }, async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "title"?, "categoryId"?: "dcat_…" | null, "pinned"?: true | false, "locked"?: true | false, "answerId"?: "<post id>" | null, "dryRun"?: true }')
    return c.json(svc.update(ctx, c.req.param('id'), { title: b.title, categoryId: b.categoryId, pinned: b.pinned, locked: b.locked, answerId: b.answerId }, { dryRun: dry(c, b) }))
  })
  r.delete('/:id', (c) => c.json({ discussion: svc.trash(dctx(c), c.req.param('id')) }))
  r.post('/:id/replies', { dryRun: true }, async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "body": "Text, mention with <@user id>", "attachments"?: ["catt_…" | { "assetId" } | { "url" }], "dryRun"?: true }')
    const out = await withFiles(c, ctx, b, (attachments) => svc.reply(ctx, c.req.param('id'), { body: b.body, attachments }, { dryRun: dry(c, b) }))
    return c.json(out, out.dryRun ? 200 : 201)
  })
  r.post('/:id/follow', async (c) => {
    const ctx = dctx(c)
    const b = await object(c, 'Body: { "following"?: true | false } (false unfollows)')
    if (b.following !== undefined && typeof b.following !== 'boolean') throw badRequest('following must be true or false')
    return c.json(svc.setFollowing(ctx, c.req.param('id'), b.following !== false))
  })
  r.post('/:id/read', (c) => c.json(svc.markRead(dctx(c), c.req.param('id'))))
  r.get('/:id/history', (c) => c.json(svc.history(dctx(c), c.req.param('id'))))

}
