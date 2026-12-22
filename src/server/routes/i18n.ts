// WS-C: sites, translation status and locale coverage (internal/ARCHITECTURE.md §18.1).
//   GET  /v1/projects/:pid/sites                     sites + locales + fallbacks (the languages of settings.i18n): the members' read
//   PUT  /v1/projects/:pid/sites                     replace sites ({ sites, force?, dryRun? }; 409 site_in_use). TES-528: with force,
//                                                    the per-site singletons of a removed site go to the Trash; adding
//                                                    the site again restores them. TES-677: the one write of sites,
//                                                    their i18n overrides included (URL impact, 409 path_conflict, 308s)
//   GET  /p/:pid/v1/sites                            public site list (when the default dataset is public): the websites' read
//   GET  /p/:pid/v1/data/translations/:dataset       ?type=<i18n type> translation matrix
//   GET  /p/:pid/v1/data/translations/:dataset/:id   one document's translation group
//   GET  /p/:pid/v1/i18n/coverage/:dataset           per-locale coverage report
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { badRequest } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import type { ProjectSettings } from '../../store/types.ts'
import { localeList, prepareSites, translationsReport, translationGroupReport, coverageReport, siteIds, getLocaleConfig } from '../../content/i18n.ts'
import { planSiteChange, applySiteChange, siteChangeDetails } from '../../content/site-changes.ts'
import { pathConflictError } from '../../i18n/routeIndex.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerI18n(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h

  /** The sites with the project's languages (read-only here: they are saved with PATCH …/i18n). */
  const languages = (s: ProjectSettings) => ({ locales: localeList(s), defaultLocale: s.i18n.defaultLanguage, fallbacks: s.i18n.fallbacks ?? {} })
  const view = (s: ProjectSettings) => ({ sites: s.sites ?? [], ...languages(s) })
  /** What of the sites decides URLs: their ids, origins and i18n overrides (languages, routing, front page). */
  const urlShape = (s: ProjectSettings) => JSON.stringify((s.sites ?? []).map((x) => [x.id, x.url, x.i18n ?? null]))
  const save = (pid: string, next: ProjectSettings, urls: boolean) => {
    if (urls) app.routes.syncProject(app.project(pid)) // snapshot under the old sites, so changed URLs become previous paths (308)
    app.admin.updateProject(pid, { settings: { sites: next.sites ?? null } as never })
    if (urls) app.routes.syncProject(app.project(pid))
    setImmediate(() => app.content.revalidateProject(pid))
    return view(app.project(pid).settings)
  }

  http.get('/v1/projects/:pid/sites', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(view(app.project(a.projectId).settings))
  })

  http.put('/v1/projects/:pid/sites', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (!Array.isArray(b.sites)) throw badRequest('Body must be { "sites": [{ "id", "name", "url", "previewUrl"?, "i18n"?: { "languages"?, "defaultLanguage"? } }] }')
    const project = app.project(a.projectId)
    const next = prepareSites({ ...project.settings, sites: b.sites })
    const force = !!(b.force || bool(c.req.query('force')))
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    // TES-528: the site_in_use check, the Trash and the restore of per-site singletons (src/content/site-changes.ts).
    const plan = planSiteChange(app, a, project.id, next, { force })
    // TES-677: a site's origin and its i18n overrides decide URLs, as the languages do (PATCH …/i18n): the change
    // reports its URL impact, a path conflict needs force, and changed URLs answer 308 after the save.
    const urls = urlShape(project.settings) !== urlShape(next)
    const urlImpact = urls ? app.routes.impact(project, next) : undefined
    if (urlImpact?.conflicts.length && !force && !dryRun) {
      const e = pathConflictError(urlImpact.conflicts)
      e.details = { conflicts: urlImpact.conflicts, urlImpact }
      e.hint = `${e.hint} Or resend with force: true to save the sites anyway (dryRun: true shows urlImpact).`
      throw e
    }
    if (dryRun) return c.json({ ...view(next), dryRun: true, ...(urlImpact ? { urlImpact } : {}), ...(plan.removed.length ? { trashed: plan.trashed } : {}) })
    const r = applySiteChange(app, a, project.id, plan, () => save(project.id, next, urls))
    app.activity.record({ action: 'project.sites_updated', projectId: project.id, actor: a, target: { type: 'project', id: project.id }, details: { sites: siteIds(next).slice(0, 50), force: force || undefined, ...siteChangeDetails(r) } })
    return c.json({ ...r.saved, ...(urlImpact ? { urlImpact } : {}), ...(r.trashed.length ? { trashed: r.trashed } : {}), ...(r.restored.length ? { restored: r.restored } : {}) })
  })

  // ---------------------------------------------------------------- project data API
  const p = http.scope({ base: '/p/:pid/:ver' })
  const { pctx } = h
  const reader = (c: Context<Env>) => {
    const ctx = pctx(c)
    need(ctx.access, 'content:read', ctx.ds.name)
    c.header('Cache-Control', 'private, no-store')
    return ctx
  }

  p.get('/sites', (c) => {
    const project = app.project(c.req.param('pid')!)
    const a = app.identity.access(c.get('principal'), project.id)
    const ds = app.admin.dataset(project.id, project.settings.defaultDataset)
    if (!can(a, 'content:read') && ds?.visibility !== 'public' && !project.settings.exposeSchema) need(a, 'content:read')
    const s = project.settings
    return c.json({
      sites: (s.sites ?? []).map(({ id, name, url }) => { const lc = getLocaleConfig(s, id); return { id, name, url, locales: lc.locales, defaultLocale: lc.defaultLocale } }),
      ...languages(s),
    })
  })
  p.get('/data/translations/:dataset', (c) => c.json(translationsReport(app.content, reader(c), c.req.query('type') || undefined)))
  p.get('/data/translations/:dataset/:id', (c) => c.json(translationGroupReport(app.content, reader(c), c.req.param('id'))))
  p.get('/i18n/coverage/:dataset', (c) => c.json(coverageReport(app.content, reader(c))))

}
