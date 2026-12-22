// 0.40 (T, TES-387): the Trash of a dataset (src/content/trash.ts). Data-plane routes, like history:
//   GET  /p/:pid/:ver/trash/:dataset              list: kind?, q, type, deletedBy, from, to, page, pageSize, sort, order   (content:read)
//   GET  /p/:pid/:ver/trash/:dataset/:id          one item with its last versions (read-only preview)            (content:read)
//   GET  /p/:pid/:ver/trash/:dataset/:id/preview  a deleted media file's preview image                            (content:read)
//   POST /p/:pid/:ver/trash/:dataset/restore      { kind?, id | ids, as?: "auto" | "draft", dryRun? }            (content:write or assets:write)
//   POST /p/:pid/:ver/trash/:dataset/purge        { kind?, id | ids, dryRun? }: delete permanently                (admin; team kinds: see below)
// One `id` answers with that item or its error; `ids` (at most 100) answers 200 with one result per id.
// TES-649: the same routes hold the team's deleted things (src/content/team-trash.ts): `kind` comments, notes or
// discussions on the list (?kind=), the restore ({ kind, id | ids }) and the purge ({ kind, id | ids }). Each kind follows
// its own service's rules: its module, who may restore (the author; project admins any comment, shared note or
// discussion), and discussions need discussions:read instead of content:read. Deleting for good (TES-660): comments by
// project admins; notes, discussions and replies by the people who may restore them.
import { readFileSync } from 'node:fs'
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { type Env, type Http, type Helpers, checkApiVersion } from './shared.ts'
import { SepareError, badRequest, forbidden } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { parsePaging, pageOut } from '../../analytics/filters.ts'
import { listTrash, trashItem, trashAssetPreview, restoreFromTrash, restoreOne, purgeFromTrash, TRASH_BATCH } from '../../content/trash.ts'
import { eachTeamItem, listTeamTrash, purgeTeamItem, restoreTeamItem } from '../../content/team-trash.ts'
import { MIME_BY_EXT, assetSecurityHeaders, parseTransform, transformImage, isTransformBusy } from '../../media/media.ts'
import { isAnimated } from '../../media/optimize.ts'

export function registerTrash(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const t = http.scope({ base: '/p/:pid/:ver' })
  const tctx = (c: Context<Env>): Ctx => {
    checkApiVersion(c.req.param('ver'))
    const a = access(c, c.req.param('pid')!)
    const project = app.project(a.projectId)
    return { project, ds: app.dataset(project, c.req.param('dataset')), access: a }
  }
  /** `id` or `ids` from a body: a list of document ids (drafts. prefixes are dropped). */
  const idsOf = (b: Record<string, unknown>): { ids: string[]; single: boolean } => {
    if (typeof b.id === 'string' && b.id) return { ids: [b.id], single: true }
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.some((x) => typeof x !== 'string' || !x)) throw badRequest('Pass id (a document id) or ids (a list of document ids)', undefined, 'e.g. {"ids": ["post-1", "post-2"]}')
    if (b.ids.length > TRASH_BATCH) throw new SepareError(413, 'too_large', `At most ${TRASH_BATCH} ids per request`, { hint: 'Split the list into several requests' })
    return { ids: b.ids as string[], single: false }
  }
  const time = (v: string | undefined, name: string): string | undefined => {
    if (!v) return undefined
    const ms = /^\d+$/.test(v) ? Number(v) : Date.parse(v)
    if (!Number.isFinite(ms)) throw badRequest(`${name} must be an ISO date or epoch milliseconds`, { [name]: v })
    return new Date(ms).toISOString()
  }

  /** `kind` of a list, a restore or a purge: documents (the default: documents and media) or a team kind. */
  const kindOf = (v: unknown): string | null => {
    if (v === undefined || v === null || v === '' || v === 'documents') return null
    const kinds = app.content.lifecycle.trashKinds.map((k) => k.kind)
    if (typeof v === 'string' && kinds.includes(v)) return v
    throw badRequest(`kind must be documents, ${kinds.join(', ')}`, { kind: v }, 'documents (the default) lists deleted documents and media; comments, notes and discussions the team\'s deleted things')
  }
  /** A team kind checks its own access in its service; documents need content:read here. */
  const needFor = (ctx: Ctx, kind: string | null) => { if (!kind) need(ctx.access, 'content:read', ctx.ds.name) }

  t.get('/trash/:dataset', (c) => {
    const q = c.req.query()
    const kind = kindOf(q.kind)
    const ctx = tctx(c); needFor(ctx, kind)
    if (kind) return c.json(listTeamTrash(app, ctx, kind, { q: q.q, page: q.page, pageSize: q.pageSize, order: q.order }))
    const paging = parsePaging(q, { sorts: ['deletedAt', 'title', 'type'], sort: 'deletedAt' })
    const types = q.type ? q.type.split(',').map((s) => s.trim()).filter(Boolean) : undefined
    const r = listTrash(app, ctx, { q: q.q, types, deletedBy: q.deletedBy || undefined, from: time(q.from, 'from'), to: time(q.to, 'to'),
      sort: paging.sort as 'deletedAt' | 'title' | 'type', order: paging.order, limit: paging.pageSize, offset: paging.offset })
    return c.json({ ...r, ...pageOut(paging, r.total) })
  })

  t.get('/trash/:dataset/:id', (c) => {
    const ctx = tctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    return c.json(trashItem(app, ctx, c.req.param('id')))
  })

  // A deleted media file's preview (its public URLs stop working in the Trash): an image at most 1200 px wide, or the
  // stored thumbnail of a PDF or video. Never cached outside the browser; SVGs keep the sandboxing CSP.
  t.get('/trash/:dataset/:id/preview', async (c) => {
    const ctx = tctx(c); need(ctx.access, 'content:read', ctx.ds.name)
    const id = c.req.param('id')
    const p = await trashAssetPreview(app, ctx, id)
    if (!p) throw new SepareError(404, 'not_found', `${id} has no preview in the Trash`, { hint: 'Previews exist for deleted images, and for PDFs and videos with a stored thumbnail; GET /trash/<dataset>/<id> has the file facts' })
    let path = p.path
    let type = MIME_BY_EXT[p.ext] ?? 'application/octet-stream'
    if (p.ext !== 'svg' && !await isAnimated(p.path, p.ext)) { // animated images are shown as uploaded
      const params = parseTransform(new URLSearchParams({ w: '1200', fit: 'max', auto: 'format' }), c.req.header('accept') ?? '')
      try {
        const out = await transformImage(p.path, p.ext, params!, app.cacheDir, { maxCacheBytes: app.config.imageCacheMb * 1024 * 1024 })
        path = out.path; type = out.contentType
      } catch (e) { if (!isTransformBusy(e)) throw e } // busy: the stored file (never cached here)
    }
    return new Response(readFileSync(path), { status: 200, headers: { 'content-type': type, 'cache-control': 'private, no-store', vary: 'Accept', ...assetSecurityHeaders(type) } })
  })

  t.post('/trash/:dataset/restore', { dryRun: true }, async (c) => {
    const ctx = tctx(c)
    const b = (await body(c, { nullable: true })) ?? {}
    const kind = kindOf(b.kind)
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    if (kind) {
      // Never ignored: a call that says dryRun skips an agent's confirmation and approval (src/mcp/server.ts).
      if (dryRun) throw new SepareError(400, 'dry_run_unsupported', `Restoring ${kind} has no dry run`, { hint: 'Send the request without dryRun; GET /trash/<dataset>?kind=… lists what you may restore' })
      const { ids, single } = idsOf(b)
      return c.json(single ? restoreTeamItem(app, ctx, kind, ids[0]) : eachTeamItem(ids, (id) => restoreTeamItem(app, ctx, kind, id)))
    }
    need(ctx.access, 'content:read', ctx.ds.name)
    if (!can(ctx.access, 'content:write', ctx.ds.name) && !can(ctx.access, 'assets:write', ctx.ds.name)) throw forbidden('content:write')
    if (b.as !== undefined && b.as !== 'auto' && b.as !== 'draft') throw badRequest('as must be "auto" (as it was: published again if it was published) or "draft"')
    const { ids, single } = idsOf(b)
    if (single) return c.json(restoreOne(app, ctx, ids[0], { as: b.as, dryRun }))
    return c.json(restoreFromTrash(app, ctx, ids, { as: b.as, dryRun }))
  })

  t.post('/trash/:dataset/purge', { dryRun: true }, async (c) => {
    const ctx = tctx(c)
    const b = (await body(c, { nullable: true })) ?? {}
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    const kind = kindOf(b.kind)
    if (kind) {
      const { ids, single } = idsOf(b)
      if (single) return c.json({ ...purgeTeamItem(app, ctx, kind, ids[0], { dryRun }), id: ids[0], ok: true, ...(dryRun ? { dryRun } : {}) })
      return c.json({ ...eachTeamItem(ids, (id) => purgeTeamItem(app, ctx, kind, id, { dryRun })), ...(dryRun ? { dryRun } : {}) })
    }
    need(ctx.access, 'admin', ctx.ds.name)
    const { ids, single } = idsOf(b)
    const r = purgeFromTrash(app, ctx, ids, { dryRun })
    if (single && !r.results[0].ok) {
      const e = r.results[0].error!
      throw new SepareError(e.status, e.code, e.message, { hint: e.hint, details: e.details })
    }
    return c.json(single ? { ...r.results[0], dryRun } : r)
  })

}
