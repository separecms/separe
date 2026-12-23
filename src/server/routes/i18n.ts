// WS-C: sites, translation status and locale coverage.
//   GET  /v1/projects/:pid/sites                     sites + locales + fallbacks (the languages of settings.i18n): the members' read
//   PUT  /v1/projects/:pid/sites                     replace sites ({ sites, assign?, force?, dryRun? }; 409 site_in_use). TES-528: with force,
//                                                    the per-site singletons of a removed site go to the Trash; adding
//                                                    the site again restores them. TES-677: the one write of sites,
//                                                    their i18n overrides included (URL impact, 409 path_conflict, 308s).
//                                                    TES-960: `assign` gives the documents on no website to one first
//                                                    (src/content/site-assign.ts); `unassigned` counts them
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
import { assertAssignable, assignDocuments, assignedView, documentsElsewhere, parseAssignment, unassignedDocuments } from '../../content/site-assign.ts' // TES-960
import { invalidateProject } from '../../cache/index.ts'
import { Mutex } from '../../lib/mutex.ts'
import { tx } from '../../store/sqlite/db.ts'
import { pathConflictError } from '../../i18n/routeIndex.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerI18n(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h

  /** The sites with the project's languages (read-only here: they are saved with PATCH …/i18n). */
  const languages = (s: ProjectSettings) => ({ locales: localeList(s), defaultLocale: s.i18n.defaultLanguage, fallbacks: s.i18n.fallbacks ?? {} })
  const view = (s: ProjectSettings) => ({ sites: s.sites ?? [], ...languages(s) })
  /** What of the sites decides URLs: their ids, origins and i18n overrides (languages, routing, front page). */
  const urlShape = (s: ProjectSettings) => JSON.stringify((s.sites ?? []).map((x) => [x.id, x.url, x.i18n ?? null]))
  const first = (s: ProjectSettings) => s.sites?.[0]?.id ?? ''
  const save = (pid: string, next: ProjectSettings, urls: boolean) => {
    const before = app.project(pid).settings
    if (urls) app.routes.syncProject(app.project(pid)) // snapshot under the old sites, so changed URLs become previous paths (308)
    // TES-960: the one website of a project without sites is the first site from now on (and back).
    tx(app.admin.db, () => {
      if (!first(before) !== !first(next)) app.routes.carrySite(pid, first(before), first(next))
      app.admin.updateProject(pid, { settings: { sites: next.sites ?? null } as never })
    })
    if (urls) app.routes.syncProject(app.project(pid))
    setImmediate(() => app.content.revalidateProject(pid))
    return view(app.project(pid).settings)
  }
  /** One change of a project's sites at a time: giving documents to a website takes several commits. */
  const running = new Map<string, Mutex>()
  const oneAtATime = <T>(pid: string, fn: () => Promise<T> | T): Promise<T> => {
    let m = running.get(pid)
    if (!m) running.set(pid, (m = new Mutex()))
    return m.run(fn)
  }

  http.get('/v1/projects/:pid/sites', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(view(app.project(a.projectId).settings))
  })

  http.put('/v1/projects/:pid/sites', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (!Array.isArray(b.sites)) throw badRequest('Body must be { "sites": [{ "id", "name", "url", "previewUrl"?, "i18n"?: { "languages"?, "defaultLanguage"? } }], "assign"?: { "sites": ["main"] } }')
    const pid = a.projectId
    const force = !!(b.force || bool(c.req.query('force')))
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    /** The change against the settings as they are now; throws what refuses it. */
    const check = () => {
      const project = app.project(pid)
      const next = prepareSites({ ...project.settings, sites: b.sites as never })
      const assign = parseAssignment(app, pid, b.assign, next)
      // TES-528: the site_in_use check, the Trash and the restore of per-site singletons (src/content/site-changes.ts).
      const plan = planSiteChange(app, a, project.id, next, { force })
      if (assign) assertAssignable(app, a, pid, next)
      // TES-677: a site's origin and its i18n overrides decide URLs, as the languages do (PATCH …/i18n): the change
      // reports its URL impact, a path conflict needs force, and changed URLs answer 308 after the save.
      const urls = urlShape(project.settings) !== urlShape(next)
      const urlImpact = urls ? app.routes.impact(project, next, (ds) => assignedView(app, ds, next, assign)) : undefined
      if (urlImpact?.conflicts.length && !force && !dryRun) {
        const e = pathConflictError(urlImpact.conflicts)
        e.details = { conflicts: urlImpact.conflicts, urlImpact }
        e.hint = `${e.hint} Or resend with force: true to save the sites anyway (dryRun: true shows urlImpact).`
        throw e
      }
      return { next, assign, plan, urls, urlImpact }
    }
    if (dryRun) {
      const { next, plan, urlImpact } = check()
      const unassigned = unassignedDocuments(app, pid, next), elsewhere = documentsElsewhere(app, pid, next)
      return c.json({ ...view(next), dryRun: true, ...(urlImpact ? { urlImpact } : {}), ...(plan.removed.length ? { trashed: plan.trashed } : {}), ...(unassigned ? { unassigned } : {}), ...(elsewhere ? { elsewhere } : {}) })
    }
    return oneAtATime(pid, async () => {
      const apply = (x: ReturnType<typeof check>) => ({ ...x, r: applySiteChange(app, a, pid, x.plan, () => save(pid, x.next, x.urls)) })
      const now = check()
      // The documents first, the sites last and in the same step as the last documents: checked again there, because
      // other requests ran in between.
      const done = now.assign ? await assignDocuments(app, a, pid, now.next, now.assign, () => apply(check())) : { assigned: 0, saved: apply(now) }
      const { next, urlImpact, r } = done.saved
      app.activity.record({ action: 'project.sites_updated', projectId: pid, actor: a, target: { type: 'project', id: pid }, details: { sites: siteIds(next).slice(0, 50), force: force || undefined, ...(done.assigned ? { assigned: done.assigned } : {}), ...siteChangeDetails(r) } })
      // The documents were written without an event of their own: caches in front of the server are told once.
      if (done.assigned) void invalidateProject(app, app.project(pid), { purgeCdn: true }).catch((e) => console.error('[separe] CDN purge after giving documents to a website failed', e))
      const unassigned = unassignedDocuments(app, pid, next)
      return c.json({ ...r.saved, ...(urlImpact ? { urlImpact } : {}), ...(r.trashed.length ? { trashed: r.trashed } : {}), ...(r.restored.length ? { restored: r.restored } : {}),
        ...(now.assign ? { assigned: done.assigned } : {}), ...(unassigned ? { unassigned } : {}) })
    })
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
