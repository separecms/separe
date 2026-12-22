// Taxonomy API (WS-H): term tree with usage counts, merge, move/reorder, CSV/JSON import and export.
// Terms are ordinary documents, so plain query/mutate/actions work on them too; these routes add the
// operations that span many documents.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, unauthorized, forbidden } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { taxonomyService } from '../../taxonomy/service.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

export function registerTaxonomy(http: Http, app: App, h: Helpers) {
  const { body, bool } = h
  const t = http.scope({ base: '/p/:pid/:ver' })
  const svc = taxonomyService(app)

  const { pctx } = h
  /** Readers need content:read, except published trees of public datasets (public navigation menus). */
  const reader = (c: Context<Env>, perspective: string) => {
    const ctx = pctx(c)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    if (perspective === 'published' && ctx.ds.visibility === 'public' && (anonymous || !can(ctx.access, 'content:read', ctx.ds.name))) return ctx
    if (anonymous) throw unauthorized()
    if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    return ctx
  }
  const writer = (c: Context<Env>) => {
    const ctx = pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized()
    if (!can(ctx.access, 'content:write', ctx.ds.name)) throw forbidden('content:write')
    return ctx
  }
  const perspectiveOf = (c: Context<Env>) => {
    const p = c.req.query('perspective') ?? 'drafts'
    if (p !== 'drafts' && p !== 'published') throw new SepareError(400, 'bad_request', 'perspective must be drafts or published')
    return p
  }

  t.get('/taxonomies/:dataset', (c) => {
    const ctx = reader(c, perspectiveOf(c))
    const schema = app.schemas.get(ctx.project.id)
    const view = app.content.view(ctx.ds, perspectiveOf(c))
    c.header('Cache-Control', 'private, no-store')
    return c.json({ taxonomies: schema.taxonomies().map((x) => ({ name: x.name, title: x.title ?? x.name, hierarchical: !!x.taxonomy?.hierarchical, maxDepth: x.taxonomy?.maxDepth ?? null, terms: view.byType(x.name).length })) })
  })
  t.get('/taxonomies/:dataset/:type', (c) => {
    const perspective = perspectiveOf(c)
    const ctx = reader(c, perspective)
    c.header('Cache-Control', 'private, no-store')
    // Studio performance: one level (parent), a search (q, ids) or the whole tree up to a size (fullUpTo).
    const qp = (k: string) => c.req.query(k)
    const int = (k: string, max: number) => {
      const v = qp(k)
      if (v === undefined || v === '') return undefined
      const n = Number(v)
      if (!Number.isInteger(n) || n < 0 || n > max) throw new SepareError(400, 'bad_request', `${k} must be an integer between 0 and ${max}`, { hint: 'GET …/taxonomies/:dataset/:type?parent= returns the roots; ?parent=<id> one level; ?q=<text> a search' })
      return n
    }
    const q = qp('q')
    if (q !== undefined && q.length > 200) throw new SepareError(400, 'bad_request', 'q must be at most 200 characters')
    const ids = qp('ids')?.split(',').map((s) => s.trim()).filter(Boolean)
    if (ids && ids.length > 200) throw new SepareError(400, 'bad_request', 'ids takes at most 200 term ids')
    const parent = qp('parent')
    return c.json(svc.tree(ctx, c.req.param('type'), { perspective, parent: parent === undefined ? undefined : parent || null, q, ids, fullUpTo: int('fullUpTo', 100_000), limit: queryInt(qp('limit'), { def: 100, max: 500 }) }))
  })
  t.get('/taxonomies/:dataset/:type/usage/:id', (c) => {
    const ctx = reader(c, 'drafts')
    const r = svc.usage(ctx, c.req.param('id'))
    return c.json(r)
  })
  t.get('/taxonomies/:dataset/:type/export', (c) => {
    const perspective = perspectiveOf(c)
    const ctx = reader(c, perspective)
    const format = c.req.query('format') === 'json' ? 'json' : 'csv'
    const r = svc.export(ctx, c.req.param('type'), { format, perspective })
    return c.body(r.body, 200, { 'content-type': r.contentType, 'content-disposition': `attachment; filename="${r.filename}"`, 'cache-control': 'private, no-store' })
  })
  t.post('/taxonomies/:dataset/:type/import', { dryRun: true }, async (c) => {
    const ctx = writer(c)
    // Body: { csv | rows, dryRun?, publish?, skipErrors? } as JSON, or raw text/csv with options in the query string.
    const rawCsv = (c.req.header('content-type') ?? '').startsWith('text/csv')
    const b = rawCsv ? { csv: await c.req.text() } : await body(c)
    const q = c.req.query()
    return c.json(svc.import(ctx, c.req.param('type'), {
      csv: typeof b.csv === 'string' ? b.csv : undefined, rows: b.rows ?? (Array.isArray(b) ? b : undefined),
      dryRun: !!b.dryRun || bool(q.dryRun), publish: b.publish ?? (q.publish !== undefined ? bool(q.publish) : undefined), skipErrors: !!b.skipErrors || bool(q.skipErrors),
    }))
  })
  t.post('/taxonomies/:dataset/:type/merge', { dryRun: true }, async (c) => {
    const ctx = writer(c)
    const b = await body(c)
    svc.taxonomy(ctx, c.req.param('type'))
    return c.json(svc.merge(ctx, { source: b.source, target: b.target, mode: b.mode, dryRun: !!b.dryRun || bool(c.req.query('dryRun')), ...(b.reviewException !== undefined ? { reviewException: b.reviewException } : {}) }))
  })
  t.post('/taxonomies/:dataset/:type/move', { dryRun: true }, async (c) => {
    const ctx = writer(c)
    const b = await body(c)
    svc.taxonomy(ctx, c.req.param('type'))
    return c.json(svc.move(ctx, { id: b.id, parent: b.parent, index: b.index, before: b.before, after: b.after, dryRun: !!b.dryRun }))
  })

}
