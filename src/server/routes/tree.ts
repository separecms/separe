// 0.37 (K1, TES-375): page tree API for document types with the `tree` option (knowledge bases, docs, handbooks).
// Pages are ordinary documents, so query/mutate/actions work on them too; these routes add the tree view in display
// order and the operations that span several pages (move a page with its subtree, delete with children re-parented).
// TES-411: large trees load one level at a time (parent, offset), search on the server (q, ids) and switch with fullUpTo.
// TES-410: filter + $params mark the pages a reference field may point at. TES-412: lang picks the tree of one language
// of a translatable tree type; sync-structure copies parents and order from one language onto the translations.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { SepareError } from '../../lib/errors.ts'
import { treeService } from '../../tree/service.ts'
import { exceptionOf } from '../../inbox/document-reviews.ts'
import { type Env, type Http, type Helpers, checkApiVersion, queryInt } from './shared.ts'

export function registerTree(http: Http, app: App, h: Helpers) {
  const t = http.scope({ base: '/p/:pid/:ver' })
  const svc = treeService(app)

  const ctxFor = (c: Context<Env>, perm: 'content:read' | 'content:write'): Ctx => {
    checkApiVersion(c.req.param('ver'))
    const access = h.access(c, c.req.param('pid')!)
    const project = app.project(access.projectId)
    const ds = app.dataset(project, c.req.param('dataset'))
    h.need(access, perm, ds.name)
    return { project, ds, access }
  }

  t.get('/tree/:dataset/:type', (c) => {
    const ctx = ctxFor(c, 'content:read')
    const perspective = c.req.query('perspective') ?? 'drafts'
    if (perspective !== 'drafts' && perspective !== 'published') throw new SepareError(400, 'bad_request', 'perspective must be drafts or published')
    const depthRaw = c.req.query('depth')
    const depth = depthRaw === undefined || depthRaw === '' ? undefined : Number(depthRaw)
    if (depth !== undefined && (!Number.isInteger(depth) || depth < 1 || depth > 20)) throw new SepareError(400, 'bad_request', 'depth must be an integer from 1 to 20', { hint: 'Leave depth out for the whole tree; depth=1 returns one level' })
    const hint = 'GET …/tree/:dataset/:type?parent= returns the top level; ?parent=<id> one level; ?q=<text> a search; ?fullUpTo=1000 the whole tree up to that size'
    const int = (k: string, max: number) => {
      const v = c.req.query(k)
      if (v === undefined || v === '') return undefined
      const n = Number(v)
      if (!Number.isInteger(n) || n < 0 || n > max) throw new SepareError(400, 'bad_request', `${k} must be an integer from 0 to ${max}`, { hint })
      return n
    }
    const q = c.req.query('q')
    if (q !== undefined && q.length > 200) throw new SepareError(400, 'bad_request', 'q must be at most 200 characters', { hint })
    const ids = c.req.query('ids')?.split(',').map((s) => s.trim()).filter(Boolean)
    if (ids && ids.length > 200) throw new SepareError(400, 'bad_request', 'ids takes at most 200 page ids', { hint })
    const filter = c.req.query('filter') || undefined
    if (filter && filter.length > 2000) throw new SepareError(400, 'bad_request', 'filter must be at most 2000 characters', { hint: 'filter is the GROQ filter of a reference field (options.filter)' })
    // Filter parameters as in GET /data/query: $name=<JSON value> (a plain string when it is not JSON).
    const params: Record<string, unknown> = {}
    for (const [k, v] of new URL(c.req.url).searchParams) if (k.startsWith('$')) { try { params[k.slice(1)] = JSON.parse(v) } catch { params[k.slice(1)] = v } }
    const parent = c.req.query('parent')
    c.header('Cache-Control', 'private, no-store')
    return c.json(svc.tree(ctx, c.req.param('type'), {
      perspective, root: c.req.query('root') || null, depth, lang: c.req.query('lang') || undefined, site: c.req.query('site') || null,
      parent: parent === undefined ? undefined : parent || null, q, ids, fullUpTo: int('fullUpTo', 100_000), offset: int('offset', 10_000_000),
      limit: c.req.query('limit') === undefined ? undefined : queryInt(c.req.query('limit'), { def: 100, max: 5000 }), filter, params,
      templates: c.req.query('templates') === 'true', // TES-482 (N1): the templates' own tree (content:write)
    }))
  })
  t.post('/tree/:dataset/:type/move', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'content:write')
    const b = await h.body(c)
    svc.treeType(ctx, c.req.param('type'))
    if (typeof b.id !== 'string' || !b.id) throw new SepareError(400, 'bad_request', 'id is required', { hint: 'Body: {"id", "parent": "<page id>" | null, "before" | "after" | "index", "dryRun"?}' })
    return c.json(svc.move(ctx, { id: b.id, parent: b.parent, index: b.index, before: b.before, after: b.after, dryRun: !!b.dryRun, type: c.req.param('type') }))
  })
  t.post('/tree/:dataset/:type/delete', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'content:write')
    const b = await h.body(c)
    svc.treeType(ctx, c.req.param('type'))
    if (typeof b.id !== 'string' || !b.id) throw new SepareError(400, 'bad_request', 'id is required', { hint: 'Body: {"id", "children"?: "reparent", "dryRun"?, "reviewException"?: {"reason"}}' })
    return c.json(svc.remove(ctx, { id: b.id, children: b.children, dryRun: !!b.dryRun, review: exceptionOf(b) }))
  })

  t.post('/tree/:dataset/:type/sync-structure', { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'content:write')
    const b = await h.body(c)
    const list = (v: unknown, name: string) => {
      if (v === undefined || v === null) return undefined
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new SepareError(400, 'bad_request', `${name} must be an array of strings`, { hint: 'Body: {"from": "en", "to"?: ["de"], "ids"?: ["<page id>"], "dryRun"?: true}' })
      return v as string[]
    }
    if (b.from !== undefined && typeof b.from !== 'string') throw new SepareError(400, 'bad_request', 'from must be a locale id', { hint: 'Body: {"from": "en", "to"?: ["de"], "dryRun"?: true}' })
    return c.json(svc.syncStructure(ctx, c.req.param('type'), { from: b.from, to: list(b.to, 'to'), ids: list(b.ids, 'ids'), dryRun: !!b.dryRun }))
  })

}
