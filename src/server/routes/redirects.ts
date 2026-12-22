// WS-K 0.5 (TES-248): the redirect manager (docs/guides/urls-and-routing.md#4-unique-urls-and-redirects).
//   GET    /v1/projects/:pid/redirects/:dataset              ?site=&q=&auto=   list + settings + loops/chains/shadowed pages
//   POST   /v1/projects/:pid/redirects/:dataset              { from, to, status?, match?, site?, lang?, enabled?, note?, dryRun? }
//   PATCH  /v1/projects/:pid/redirects/:dataset/:id          partial update (dryRun)
//   POST   /v1/projects/:pid/redirects/:dataset/delete       { ids: [...], dryRun? }
//   POST   /v1/projects/:pid/redirects/:dataset/import       { csv | redirects | fromType, mode?: merge | replace, dryRun? }
//   GET    /v1/projects/:pid/redirects/:dataset/export.csv
//   GET    /v1/projects/:pid/redirect-settings              settings.redirects ({ auto, autoStatus })
//   PATCH  /v1/projects/:pid/redirect-settings              admin (the keys sent; null clears one)
// Reading needs content:read on the dataset; changes go live at once (like publishing), so they need content:publish.
// The public side is the routing snapshot, GET /p/:pid/:ver/routes/:dataset/config (src/server/routes/routes.ts).
import type { App } from '../context.ts'
import { assertDatasetWritable } from '../../content/freeze.ts' // TES-536
import type { Access } from '../../auth/permissions.ts'
import type { Dataset, Project } from '../../store/types.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { checkRedirectSettings, redirectsFromCsv, redirectsToCsv, type RedirectInput, type RedirectRow } from '../../i18n/redirects.ts'
import { redirectLoops } from '../../../sdk/i18n.js'
import { announceChange } from '../../i18n/notify.ts'
import type { Http, Helpers } from './shared.ts'

const MAX_IMPORT = 10_000

/** Loops, chains and redirects whose source is a published page, for the list view. */
export function redirectReport(app: App, project: Project, ds: Dataset, rows: RedirectRow[]) {
  const { loops, chains } = redirectLoops(rows.filter((r) => r.enabled))
  app.routes.ensureSynced(project, ds)
  const index = app.routes.index(project, ds)
  const shadowed = app.redirects.shadowed(rows, (site, path) => [...index.configs.keys()].some((s) => (!site || s === site) && !!index.get(s, '', path)))
  return { loops, chains, shadowed }
}

function listRedirects(app: App, project: Project, ds: Dataset, q: { site?: string; q?: string; auto?: string }) {
  const rows = app.redirects.list(project.id, ds.id, { site: q.site || undefined, q: q.q || undefined, auto: q.auto === undefined ? undefined : q.auto === 'true' })
  return { redirects: rows, settings: project.settings.redirects ?? {}, ...redirectReport(app, project, ds, rows) }
}

function importRedirects(app: App, project: Project, ds: Dataset, b: { csv?: unknown; redirects?: unknown; fromType?: unknown; fields?: unknown; mode?: unknown; dryRun?: boolean }, actor: Access) {
  let rows: RedirectInput[]
  if (typeof b.csv === 'string') rows = redirectsFromCsv(b.csv)
  else if (Array.isArray(b.redirects)) rows = b.redirects as RedirectInput[]
  else if (typeof b.fromType === 'string') {
    // Migration path from a redirect document type (e.g. the pre-0.5 demo `redirect` type: source, destination, permanent).
    const f = { from: 'source', to: 'destination', permanent: 'permanent', ...(b.fields && typeof b.fields === 'object' ? b.fields as Record<string, string> : {}) }
    // TES-450: as the caller reads them (type scope, private types and documents), never the raw dataset.
    const docs = app.content.viewFor({ project, ds, access: actor }, 'published').byType(b.fromType)
    if (!docs.length) throw new SepareError(404, 'not_found', `No published "${b.fromType}" documents in ${ds.name}`, { hint: 'fromType is a document type with source/destination fields; map other names with "fields": { "from": "oldPath", "to": "newPath", "permanent": "isPermanent" }' })
    rows = docs.map((d) => ({ from: d[f.from], to: d[f.to], status: d[f.permanent] === false ? 302 : 301, note: `Imported from ${b.fromType} ${d._id}` }))
  } else throw badRequest('Body must be { "csv": "from,to,status\\n/old,/new,301" }, { "redirects": [{ "from", "to", "status"? }] } or { "fromType": "redirect" }')
  if (rows.length > MAX_IMPORT) throw new SepareError(413, 'too_large', `At most ${MAX_IMPORT} redirects per import`)
  const r = app.redirects.import(project, ds, rows, { mode: b.mode === 'replace' ? 'replace' : 'merge', dryRun: !!b.dryRun, lineOffset: typeof b.csv === 'string' ? 1 : 0, actor })
  if (!r.dryRun && (r.created || r.updated || r.deleted)) announceChange(app, project, 'redirects', [ds])
  return r
}

export function registerRedirects(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const scope = (c: Parameters<Helpers['access']>[0], perm: 'content:read' | 'content:publish') => {
    const a = access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized() // before the dataset: its name may be private
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.param('dataset'))
    need(a, perm, ds.name)
    if (perm !== 'content:read') assertDatasetWritable(app.admin, project.id, ds.name) // TES-536: redirects of a frozen dataset are read-only too
    return { a, project, ds }
  }
  const changed = (project: Project, ds: Dataset, dryRun: boolean) => { if (!dryRun) announceChange(app, project, 'redirects', [ds]) }

  const settingsUpdated = (a: Access, sent: unknown) => app.activity.record({ action: 'redirect.settings_updated', projectId: a.projectId, actor: a, target: { type: 'redirects', id: 'settings' }, details: { ...(sent && typeof sent === 'object' ? sent : {}) } })

  http.get('/v1/projects/:pid/redirect-settings', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json({ settings: app.project(a.projectId).settings.redirects ?? {} })
  })
  // TES-715 (HTTP-1): PATCH changes the keys it sends (the settings have two keys; there is no PUT).
  http.patch('/v1/projects/:pid/redirect-settings', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const settings = checkRedirectSettings(Object.fromEntries(Object.entries({ ...(app.project(a.projectId).settings.redirects ?? {}), ...(b.settings ?? b) }).filter(([, v]) => v !== null))) // null clears a key
    app.admin.updateProject(a.projectId, { settings: { redirects: settings } })
    settingsUpdated(a, b.settings ?? b)
    return c.json({ settings: app.project(a.projectId).settings.redirects ?? {} })
  })

  http.get('/v1/projects/:pid/redirects/:dataset', (c) => {
    const { project, ds } = scope(c, 'content:read')
    return c.json(listRedirects(app, project, ds, c.req.query()))
  })
  http.get('/v1/projects/:pid/redirects/:dataset/export.csv', (c) => {
    const { project, ds } = scope(c, 'content:read')
    return c.body(redirectsToCsv(app.redirects.list(project.id, ds.id)), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="redirects-${ds.name}.csv"` })
  })
  http.post('/v1/projects/:pid/redirects/:dataset', { dryRun: true }, async (c) => {
    const { a, project, ds } = scope(c, 'content:publish')
    const b = await body(c)
    const dryRun = !!b.dryRun || bool(c.req.query('dryRun'))
    const r = app.redirects.create(project, ds, b, { dryRun, actor: a })
    changed(project, ds, dryRun)
    return c.json(r, dryRun ? 200 : 201)
  })
  http.post('/v1/projects/:pid/redirects/:dataset/import', { dryRun: true }, async (c) => {
    const { a, project, ds } = scope(c, 'content:publish')
    const b = await body(c)
    return c.json(importRedirects(app, project, ds, { ...b, dryRun: !!b.dryRun || bool(c.req.query('dryRun')) }, a))
  })
  http.post('/v1/projects/:pid/redirects/:dataset/delete', { dryRun: true }, async (c) => {
    const { a, project, ds } = scope(c, 'content:publish')
    const b = await body(c)
    if (!Array.isArray(b.ids) || b.ids.some((x: unknown) => typeof x !== 'string')) throw badRequest('Body must be { "ids": ["rdr_…"] }')
    const r = app.redirects.delete(project, ds, b.ids, { dryRun: !!b.dryRun, actor: a })
    changed(project, ds, r.dryRun || !r.deleted.length)
    return c.json(r)
  })
  http.patch('/v1/projects/:pid/redirects/:dataset/:id', { dryRun: true }, async (c) => {
    const { a, project, ds } = scope(c, 'content:publish')
    const b = await body(c)
    const dryRun = !!b.dryRun || bool(c.req.query('dryRun'))
    const r = app.redirects.update(project, ds, c.req.param('id'), b, { dryRun, actor: a })
    changed(project, ds, dryRun)
    return c.json(r)
  })
}
