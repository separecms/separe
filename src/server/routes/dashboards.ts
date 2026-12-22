// TES-518, TES-640, TES-725: dashboards (src/dashboards/service.ts). Every dashboard is /v1/dashboards/:scope/:id: the
// instance dashboard is /v1/dashboards/instance/server (the server has one), an organization's
// /v1/dashboards/organization/<id>, a project's /v1/dashboards/project/<id>.
//   GET    /v1/dashboards/:scope/:id                       the sections and widgets the caller sees, in order (?tab=: one of its tabs)
//   GET    /v1/dashboards/:scope/:id/catalog               the widgets the caller could place here
//   GET    /v1/dashboards/:scope/:id/widgets/:widget/data  one widget's data (?dataset=, ?settings=<json>)
//   GET    /v1/dashboards/:scope/:id/definition            the stored definition, or the default (project admins; organization administrators)
//   PUT    /v1/dashboards/:scope/:id/definition            replace it { sections | tabs, dryRun? }
//   PATCH  /v1/dashboards/:scope/:id/definition            change widgets by key, or a tab's sections { widgets?, sections?, tab?, dryRun? }
//   DELETE /v1/dashboards/:scope/:id/definition            back to the default dashboard (?dryRun=1)
//   GET    /v1/dashboards/project/:id/definition/code      the definition as defineDashboard code (schema:write)
//   PUT    /v1/dashboards/project/:id/owner                code or live { owner, dryRun? } (project admins)
//   GET    /v1/dashboards/:scope/:id/templates             the templates built for the dashboard, the organization's saved ones too
//   POST   /v1/dashboards/:scope/:id/templates/:template/apply  { mode: replace | append, tab?, dryRun? }
//   POST   /v1/dashboards/:scope/:id/templates             save the dashboard (or a tab) as a template of the organization { title, description?, tab?, dryRun? }
//   DELETE /v1/dashboards/:scope/:id/templates/:template   delete a saved template (?dryRun=1)
//   GET    /v1/dashboards/project/:id/templates/:template/code   the template as defineDashboard code (schema:write)
// TES-725 (0.135): a dashboard deployed from code (`dashboard` in separe.config.ts, POST /v1/projects/:pid/schema/deploy)
// is owned by code: the write routes answer 409 dashboard_managed_in_code until an admin hands it back with …/owner.
// Who: the instance dashboard is the superadmin's; an organization dashboard anyone who can see the organization; a
// project dashboard anyone with access to the project, and only its admins arrange it. TES-817 (K3): an organization's
// administrators (of the whole organization) arrange its dashboard and save and delete its templates; the instance
// dashboard is fixed: it has no definition.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { inDatasetScope, instancePermissions, isSuperadmin, personOf } from '../../auth/permissions.ts'
import { orgCaller } from '../../organizations/access.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { Dashboards, type DashboardPlace } from '../../dashboards/service.ts'
import { isObj } from '../../lib/json.ts'

/** The id of the instance dashboard (the server has one). */
export const INSTANCE_DASHBOARD_ID = 'server'

const notFound = (what: string) => new SepareError(404, 'not_found', `Unknown dashboard "${what.slice(0, 80)}"`, {
  hint: `Dashboards are /v1/dashboards/instance/${INSTANCE_DASHBOARD_ID}, /v1/dashboards/organization/<id> and /v1/dashboards/project/<id>`,
})

export function registerDashboards(http: Http, app: App, h: Helpers) {
  const svc = new Dashboards(app)

  /** The dashboard of a request and the caller there. */
  const placeOf = (c: Context<Env>): DashboardPlace => {
    const scope = c.req.param('scope') ?? ''
    const id = c.req.param('id') ?? ''
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    const superadmin = isSuperadmin(p)
    if (scope === 'instance') {
      if (id !== INSTANCE_DASHBOARD_ID) throw notFound(`instance/${id}`)
      if (!instancePermissions(p).has('instance:admin')) throw new SepareError(403, 'forbidden', 'The instance dashboard is the superadmin\'s', { details: { required: 'instance:admin' }, hint: 'Open an organization or project dashboard instead' })
      return { scope, id: null, principal: p, person: personOf({ principal: p }), superadmin }
    }
    if (scope === 'organization') {
      const caller = orgCaller(app, p, id, 'read', { limited: true }) // TES-714: its widgets read the filtered overview
      return { scope, id: caller.organization.id, principal: p, person: caller.user?.id ?? null, superadmin: caller.superadmin, organization: caller }
    }
    if (scope === 'project') {
      const a = h.accessInside(c, id)
      if (!a.perms.size) h.need(a, 'content:read') // 403: no access to the project at all
      const project = app.project(a.projectId)
      const wanted = c.req.query('dataset') || undefined
      const ds = app.dataset(project, wanted ?? (a.datasets && !inDatasetScope(a, project.settings.defaultDataset ?? 'production') ? a.datasets[0] : undefined))
      if (!inDatasetScope(a, ds.name)) throw new SepareError(403, 'forbidden', `This credential cannot use the dataset "${ds.name}"`, { details: { dataset: ds.name, datasets: a.datasets }, hint: 'Pass a dataset it may use (?dataset=)' })
      return { scope, id: project.id, principal: a.principal, person: personOf(a), superadmin, project, projectAccess: a, dataset: ds }
    }
    throw notFound(`${scope}/${id}`)
  }
  const settingsQuery = (c: Context<Env>): unknown => {
    const raw = c.req.query('settings')
    if (!raw) return undefined
    try { return JSON.parse(raw) } catch { throw badRequest('settings must be a JSON object', { settings: raw.slice(0, 200) }, 'Pass ?settings={"period":"7d"} (URL-encoded)') }
  }

  http.get('/v1/dashboards/:scope/:id', (c) => {
    const place = placeOf(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(svc.view(place, c.req.query('tab') || undefined))
  })
  http.get('/v1/dashboards/:scope/:id/catalog', (c) => {
    const place = placeOf(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(svc.catalog(place))
  })
  /**
   * TES-725: a project dashboard's definition is its admins'; TES-817 (K3) an organization dashboard's its
   * administrators' (not one limited to some projects; agents read only unless their credential may administer). The
   * instance dashboard has none (404 with the hint).
   */
  const adminPlace = (c: Context<Env>, o: { write?: boolean } = {}): DashboardPlace => {
    const place = placeOf(c)
    if (place.scope === 'project') h.need(place.projectAccess!, 'admin')
    if (place.scope === 'organization') return { ...place, organization: orgCaller(app, place.principal, place.id!, 'administrator', { write: o.write }) }
    return place
  }
  const writePlace = (c: Context<Env>) => adminPlace(c, { write: true })
  /** TES-817 (K3): saving and deleting templates writes the organization's settings: its administrators only. */
  const templatesAdmin = (c: Context<Env>): DashboardPlace => {
    const place = writePlace(c)
    const orgId = place.scope === 'organization' ? place.id : place.project ? app.identity.orgs.ofProject(place.project.id) : null
    if (place.scope === 'project' && orgId) orgCaller(app, place.principal, orgId, 'administrator', { write: true })
    return place
  }
  http.get('/v1/dashboards/:scope/:id/definition', (c) => {
    const place = adminPlace(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(svc.readDefinition(place))
  })
  http.put('/v1/dashboards/:scope/:id/definition', { dryRun: true }, async (c) => {
    const place = writePlace(c)
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('The body is the definition: { "sections": [...] }', undefined, 'GET …/definition returns the current one to start from')
    const { dryRun, ...def } = b
    return c.json(svc.saveDefinition(place, def, { dryRun: dryRun === true || h.bool(c.req.query('dryRun')) }))
  })
  http.patch('/v1/dashboards/:scope/:id/definition', { dryRun: true }, async (c) => {
    const place = writePlace(c)
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('The body is { "sections"?: [...], "widgets"?: { "<key>": { width?, title?, settings? } | null } }', undefined, 'GET …/definition shows the keys')
    const { dryRun, ...patch } = b
    return c.json(svc.patchDefinition(place, patch, { dryRun: dryRun === true || h.bool(c.req.query('dryRun')) }))
  })
  http.delete('/v1/dashboards/:scope/:id/definition', { dryRun: true }, (c) => {
    const place = writePlace(c)
    return c.json(svc.resetDefinition(place, { dryRun: h.bool(c.req.query('dryRun')) }))
  })
  // TES-725 (0.135): the definition as `defineDashboard` code for separe.config.ts. schema:write, as the deploy that
  // sends it back (`separe schema pull --format dashboard`, MCP call_api).
  http.get('/v1/dashboards/:scope/:id/definition/code', (c) => {
    const place = placeOf(c)
    if (place.scope === 'project') h.need(place.projectAccess!, 'schema:write')
    c.header('Cache-Control', 'private, no-store')
    return c.text(svc.code(place), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })
  // TES-725 (0.135): who arranges the project dashboard: "code" (separe.config.ts, `separe schema deploy`) or "live"
  // (project admins in the Studio, HTTP and MCP). Admins only, with a dry run; the definition stays as it is.
  http.put('/v1/dashboards/:scope/:id/owner', { dryRun: true }, async (c) => {
    const place = adminPlace(c)
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('The body is { "owner": "code" | "live", "dryRun"?: true }', undefined, 'PUT …/owner { "owner": "live", "dryRun": true }')
    return c.json(svc.setOwner(place, b.owner, { dryRun: b.dryRun === true || h.bool(c.req.query('dryRun')) }))
  })
  // TES-817: starting dashboards by use case (src/dashboards/templates.ts), each built for this project.
  http.get('/v1/dashboards/:scope/:id/templates', (c) => {
    const place = adminPlace(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(svc.templates(place))
  })
  http.post('/v1/dashboards/:scope/:id/templates/:template/apply', { dryRun: true }, async (c) => {
    const place = writePlace(c)
    const b = await h.body(c)
    const body = isObj(b) ? b : {}
    return c.json(svc.applyTemplate(place, c.req.param('template'), { mode: body.mode, tab: body.tab, dryRun: body.dryRun === true || h.bool(c.req.query('dryRun')) }))
  })
  http.post('/v1/dashboards/:scope/:id/templates', { dryRun: true }, async (c) => {
    const place = templatesAdmin(c)
    const b = await h.body(c)
    const body = isObj(b) ? b : {}
    const { dryRun, ...input } = body
    return c.json(svc.saveTemplate(place, input, { dryRun: dryRun === true || h.bool(c.req.query('dryRun')) }))
  })
  http.delete('/v1/dashboards/:scope/:id/templates/:template', { dryRun: true }, (c) => {
    const place = templatesAdmin(c)
    return c.json(svc.deleteTemplate(place, c.req.param('template'), { dryRun: h.bool(c.req.query('dryRun')) }))
  })
  http.get('/v1/dashboards/:scope/:id/templates/:template/code', (c) => {
    const place = placeOf(c)
    if (place.scope === 'project') h.need(place.projectAccess!, 'schema:write')
    c.header('Cache-Control', 'private, no-store')
    return c.text(svc.templateCode(place, c.req.param('template')), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })
  http.get('/v1/dashboards/:scope/:id/widgets/:widget/data', async (c) => {
    const place = placeOf(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await svc.data(place, c.req.param('widget'), settingsQuery(c)))
  })
}
