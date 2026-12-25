// 0.54 (N, TES-448): the rows of a database view of a document type (src/views/service.ts). Saving, listing and
// deleting views is src/server/routes/saved-views.ts (/v1/views/documents).
//   POST   /v1/projects/:pid/datasets/:dataset/views/:id/rows        { cursor?, limit?, perspective?, group?, lang?, view?, expand?, collapse?, where?, params?, search?, meta?, range? }  (content:read)
//          TES-522: range (calendar and timeline views) reads the documents on a range of days; calendar, timeline and
//          map views take up to 1000 rows; chart views answer `chart` (the grouped numbers), the others `missing`.
//          C14: where (an extra GROQ-lite filter), params ($names for where and meta) and meta (extra values per row) are
//          the desk list's search and filters; they run as the caller like any query.
//          TES-522: page (the id of the page a linked view sits in; "@page" in the filters is that page, which the caller
//          must be able to read: 404 otherwise; a view with "@page" read without it is 400 view_needs_page), linked
//          (a linked view's own { filter?, sort?, filterMode? }) or block (with page: the _key of the page's databaseView
//          block whose own filters and sort apply).
//   POST   /v1/projects/:pid/datasets/:dataset/views/:id/export      TES-489: the view's rows as CSV { view?, perspective?, lang?, allFields?, page?, linked?, block? }  (content:read)
//   GET    /v1/projects/:pid/datasets/:dataset/types/:type/header    TES-522 (0.77): the database header of a type  (content:read)
//   PATCH  /v1/projects/:pid/datasets/:dataset/types/:type/header    { cover?, description?, dryRun? }: null removes a part (content:write on the type)
// Types outside the caller's read scope (C15 type scopes, private types not named in types.read) answer 404 like missing ones.
// Rows run as GROQ-lite through the normal query path with the caller's permissions; inline edits and board moves
// use the ordinary document actions (no write path here).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { ViewService } from '../../views/service.ts'
import { exportView } from '../../dataops/csv.ts' // TES-489
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerViews(http: Http, app: App, h: Helpers) {
  const { access, need, body } = h
  const svc = new ViewService(app)
  const P = '/v1/projects/:pid/datasets/:dataset/views'
  const ctxFor = (c: Context<Env>, perm: 'content:read' | 'content:write'): Ctx => {
    const a = access(c, c.req.param('pid')!)
    need(a, perm, c.req.param('dataset'))
    const project = app.project(a.projectId)
    return { project, ds: app.dataset(project, c.req.param('dataset')!), access: a }
  }
  const nostore = (c: Context<Env>) => c.header('Cache-Control', 'private, no-store')

  // TES-489: what the view shows, as CSV (the caller's access applies as to the rows; at most 50,000 rows).
  http.post(`${P}/:id/export`, { reads: true }, async (c) => {
    const ctx = ctxFor(c, 'content:read')
    const raw = await body(c).catch(() => ({}))
    const b = isObj(raw) ? raw : {}
    const hint = 'Body: { "view"?: { unsaved definition }, "perspective"?: "drafts" | "published", "lang"?: "<locale>", "allFields"?: true, "page"?: "<document id>", "linked"?: { filter?, sort?, filterMode? }, "block"?: "<_key>" }'
    if (b.view !== undefined && !isObj(b.view)) throw new SepareError(400, 'bad_request', 'view must be a view object', { hint })
    if (b.lang !== undefined && typeof b.lang !== 'string') throw new SepareError(400, 'bad_request', 'lang must be a locale id', { hint })
    if (b.perspective !== undefined && b.perspective !== 'drafts' && b.perspective !== 'published') throw new SepareError(400, 'bad_request', 'perspective must be drafts or published', { hint })
    const r = exportView(app, ctx, c.req.param('id'), { view: b.view as never, lang: b.lang as string | undefined, perspective: b.perspective as 'drafts' | undefined, allFields: b.allFields === true, page: b.page, linked: b.linked, block: b.block })
    app.activity.record({ action: 'view.exported', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
      target: { type: 'view', id: c.req.param('id') }, details: { rows: r.rows, truncated: r.truncated, format: 'csv' } })
    nostore(c)
    c.header('Content-Disposition', `attachment; filename="${r.filename}"`)
    c.header('X-Separe-Rows', String(r.rows))
    if (r.truncated) c.header('X-Separe-Truncated', 'true')
    return c.body(r.csv, 200, { 'content-type': 'text/csv; charset=utf-8' })
  })
  // TES-522 (0.77): the database header of a type (src/views/header.ts): the same in every view of the type.
  const H = '/v1/projects/:pid/datasets/:dataset/types/:type/header'
  http.get(H, (c) => {
    const ctx = ctxFor(c, 'content:read')
    nostore(c)
    return c.json(svc.headers.get(ctx, c.req.param('type')))
  })
  http.patch(H, { dryRun: true }, async (c) => {
    const ctx = ctxFor(c, 'content:read') // content:write on the type is checked by the header service
    const raw = await body(c)
    const b = isObj(raw) ? raw : {}
    const dryRun = h.bool(c.req.query('dryRun')) || b.dryRun === true
    const r = svc.headers.set(ctx, c.req.param('type'), raw, { dryRun })
    if (!dryRun && r.changed) app.activity.record({ action: 'view.header_saved', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'type', id: r.type, label: r.type } })
    return c.json(r)
  })
  http.post(`${P}/:id/rows`, { reads: true }, async (c) => {
    const ctx = ctxFor(c, 'content:read')
    const raw = await body(c).catch(() => ({}))
    const b = isObj(raw) ? raw : {}
    const hint = 'Body: { "cursor"?: "<next of the previous page>", "limit"?: 1–200, "perspective"?: "drafts" | "published", "group"?: <board column value>, "lang"?: "<locale>", "view"?: { unsaved definition }, "expand"?: [ids] | "all", "collapse"?: [ids], "where"?: "<GROQ-lite filter>", "params"?: { name: value }, "search"?: "<words>", "meta"?: { key: "<GROQ-lite expression>" }, "range"?: { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "tz"? }, "page"?: "<document id>", "linked"?: { "filter"?, "sort"?, "filterMode"? }, "block"?: "<_key>" }'
    const ids = (v: unknown) => Array.isArray(v) && v.length <= 5000 && v.every((x) => typeof x === 'string')
    if (b.expand !== undefined && b.expand !== 'all' && !ids(b.expand)) throw new SepareError(400, 'bad_request', 'expand must be a list of page ids or "all"', { hint })
    if (b.collapse !== undefined && !ids(b.collapse)) throw new SepareError(400, 'bad_request', 'collapse must be a list of page ids', { hint })
    if (b.cursor !== undefined && b.cursor !== null && typeof b.cursor !== 'string') throw new SepareError(400, 'bad_request', 'cursor must be a string', { hint })
    if (b.limit !== undefined && typeof b.limit !== 'number') throw new SepareError(400, 'bad_request', 'limit must be a number', { hint })
    if (b.lang !== undefined && typeof b.lang !== 'string') throw new SepareError(400, 'bad_request', 'lang must be a locale id', { hint })
    if (b.view !== undefined && !isObj(b.view)) throw new SepareError(400, 'bad_request', 'view must be a view object', { hint })
    if (b.search !== undefined && (typeof b.search !== 'string' || b.search.length > 200)) throw new SepareError(400, 'bad_request', 'search must be the words to search for (at most 200 characters)', { hint })
    nostore(c)
    return c.json(svc.rows(ctx, c.req.param('id'), {
      cursor: b.cursor as string | undefined, limit: b.limit as number | undefined, perspective: b.perspective as 'drafts' | 'published' | undefined,
      lang: b.lang as string | undefined, view: b.view as never, ...('group' in b ? { group: b.group } : {}),
      expand: b.expand as string[] | 'all' | undefined, collapse: b.collapse as string[] | undefined,
      where: b.where as string | undefined, params: b.params as Record<string, unknown> | undefined, meta: b.meta as Record<string, string> | undefined, range: b.range as never,
      search: b.search as string | undefined, // TES-432
      page: b.page, linked: b.linked, block: b.block, // TES-522
    }))
  })
}
