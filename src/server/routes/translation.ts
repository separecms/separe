// WS-T (TES-246): translation workflow API. Every route is under /v1/projects/:pid/translation; dataset-bound routes
// take `?dataset=` (or `dataset` in the body), default the project's default dataset.
//   GET    /translation                         overview: providers, translatable types, glossary, open jobs           content:read
//   GET    /translation/settings                provider settings (keys are never returned)                           content:read
//   PATCH  /translation/settings                { defaultProvider?, dryRun? }                                            admin
//   GET    /translation/jobs[/:id]              bulk jobs (with items)                                                  content:read
//   POST   /translation/jobs                    { type?, ids?, sourceLocale?, targetLocales?, scope?, provider?, dryRun? }   content:write
//   POST   /translation/jobs/:id/cancel|resume                                                                          content:write
//   GET    /translation/work                    agent provider: segments waiting for a translation                     content:write
//   POST   /translation/jobs/:id/submit         { documentId, locale, translations, dryRun? }                          content:write
//   GET    /translation/review                  translated drafts waiting for a decision                               content:read
//   POST   /translation/review                  { decision: accept | publish | reject, items: [{ jobId, documentId?, locale? }], dryRun? }  content:write (publish: content:publish)
//   GET    /translation/glossary                                                                                         content:read
//   POST   /translation/glossary · PUT|DELETE /translation/glossary/:id                                                 content:write
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Permission } from '../../store/types.ts'
import { SepareError, badRequest, notFound } from '../../lib/errors.ts'
import type { Access } from '../../auth/permissions.ts'
import { isObj } from '../../lib/json.ts'
import { translation } from '../../i18n/translation/index.ts'
import { REVIEW_DECISIONS, SCOPES, type ReviewDecision, type Scope } from '../../i18n/translation/service.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'

export function registerTranslation(http: Http, app: App, h: Helpers) {
  const svc = () => translation(app)
  svc() // commit listener (review bookkeeping) from the start
  const base = '/v1/projects/:pid/translation'

  const ctxOf = (c: Context<Env>, perm: Permission, dataset?: unknown): Ctx => {
    const a = h.access(c, c.req.param('pid')!)
    const project = app.project(a.projectId)
    const ds = app.dataset(project, typeof dataset === 'string' && dataset ? dataset : c.req.query('dataset') || undefined)
    h.need(a, perm, ds.name)
    return { project, ds, access: a }
  }
  const projectAccess = (c: Context<Env>, perm: Permission): Access => { const a = h.access(c, c.req.param('pid')!); h.need(a, perm); return a }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined)
  const scopeOf = (v: unknown): Scope | undefined => {
    if (v === undefined || v === null || v === '') return undefined
    if (!SCOPES.includes(v as Scope)) throw badRequest(`scope must be one of ${SCOPES.join(', ')}`)
    return v as Scope
  }
  const selection = (b: Record<string, unknown>) => ({ type: str(b.type), ids: list(b.ids), sourceLocale: str(b.sourceLocale), targetLocales: list(b.targetLocales), scope: scopeOf(b.scope) })
  const json = async (c: Context<Env>) => { const b = await h.body(c); if (!isObj(b)) throw badRequest('Body must be a JSON object'); return b as Record<string, unknown> }

  http.get(base, (c) => {
    return c.json(svc().overview(ctxOf(c, 'content:read')))
  })

  http.get(`${base}/settings`, (c) => { const a = projectAccess(c, 'content:read'); return c.json(svc().settingsView(app.project(a.projectId))) })
  http.patch(`${base}/settings`, { dryRun: true }, async (c) => {
    const a = projectAccess(c, 'admin')
    const b = await json(c)
    const extra = Object.keys(b).filter((k) => k !== 'defaultProvider' && k !== 'dryRun')
    if (extra.length) throw new SepareError(400, 'bad_request', `${extra[0]} is not a translation setting`, { hint: 'Settings: defaultProvider ("llm", "agent" or null for the automatic choice). The model of the AI provider is set in Server admin › AI › Use for' })
    if (b.defaultProvider !== undefined && b.defaultProvider !== null && typeof b.defaultProvider !== 'string') throw badRequest('defaultProvider must be a provider name or null')
    return c.json(svc().saveSettings(app.project(a.projectId), { defaultProvider: b.defaultProvider as string | null | undefined }, !!b.dryRun, a))
  })

  // ------------------------------------------------------------------------------------------------ jobs
  http.get(`${base}/jobs`, (c) => {
    const ctx = ctxOf(c, 'content:read')
    return c.json({ jobs: svc().jobs(ctx, { status: c.req.query('status') || undefined, limit: queryInt(c.req.query('limit'), { def: 50, max: 200 }) }) })
  })
  http.post(`${base}/jobs`, { dryRun: true }, async (c) => {
    const b = await json(c)
    const ctx = ctxOf(c, 'content:write', b.dataset)
    const r = svc().startJob(ctx, { ...selection(b), provider: str(b.provider) }, { dryRun: !!b.dryRun })
    return c.json(r, b.dryRun ? 200 : 201)
  })
  http.get(`${base}/jobs/:id`, (c) => c.json(svc().job(ctxOf(c, 'content:read'), c.req.param('id'))))
  http.post(`${base}/jobs/:id/cancel`, (c) => c.json(svc().cancel(ctxOf(c, 'content:write'), c.req.param('id'))))
  http.post(`${base}/jobs/:id/resume`, (c) => c.json(svc().resume(ctxOf(c, 'content:write'), c.req.param('id'))))

  http.get(`${base}/work`, (c) => {
    const ctx = ctxOf(c, 'content:write')
    h.need(ctx.access, 'content:read', ctx.ds.name)
    return c.json(svc().pendingWork(ctx, { jobId: c.req.query('job') || undefined, limit: queryInt(c.req.query('limit'), { def: 5, max: 50 }) }))
  })
  http.post(`${base}/jobs/:id/submit`, { dryRun: true }, async (c) => {
    const b = await json(c)
    const ctx = ctxOf(c, 'content:write', b.dataset)
    if (!str(b.documentId) || !str(b.locale) || (!isObj(b.translations) && !Array.isArray(b.translations))) throw badRequest('Body must be { "documentId", "locale", "translations": { "<segment id>": "text" } }')
    return c.json(svc().submit(ctx, { jobId: c.req.param('id'), documentId: String(b.documentId), locale: String(b.locale), translations: b.translations as Record<string, string> }, { dryRun: !!b.dryRun }))
  })

  // ------------------------------------------------------------------------------------------------ review
  http.get(`${base}/review`, (c) => c.json({ items: svc().review(ctxOf(c, 'content:read'), { jobId: c.req.query('job') || undefined }) }))
  // 0.121 (HTTP-2): one route with the decision (it was …/review/accept and …/review/reject).
  http.post(`${base}/review`, { dryRun: true }, async (c) => {
    const b = await json(c)
    const example = '{ "decision": "accept", "items": [{ "jobId": "tj_…" }], "dryRun": true } (documentId and locale narrow an item to one translation)'
    if (!REVIEW_DECISIONS.includes(b.decision as ReviewDecision)) throw new SepareError(400, 'bad_request', 'decision must be "accept", "publish" or "reject"', { hint: example })
    if (!Array.isArray(b.items) || !b.items.length) throw new SepareError(400, 'bad_request', 'items must list the jobs (or job items) to decide', { hint: `${example}; GET …/translation/review lists what waits` })
    const ctx = ctxOf(c, b.decision === 'publish' ? 'content:publish' : 'content:write', b.dataset)
    return c.json(svc().decide(ctx, b.decision as ReviewDecision, b.items as { jobId: string; documentId?: string; locale?: string }[], { dryRun: !!b.dryRun }))
  })

  // ------------------------------------------------------------------------------------------------ glossary
  http.get(`${base}/glossary`, (c) => {
    const a = projectAccess(c, 'content:read')
    return c.json({ entries: svc().store.glossary(a.projectId, c.req.query('source') || undefined) })
  })
  http.post(`${base}/glossary`, { dryRun: true }, async (c) => {
    const a = projectAccess(c, 'content:write')
    const b = await json(c)
    return c.json({ entry: svc().glossaryUpsert(app.project(a.projectId), b, undefined, !!b.dryRun, a), ...(b.dryRun ? { dryRun: true } : {}) }, b.dryRun ? 200 : 201)
  })
  http.put(`${base}/glossary/:id`, { dryRun: true }, async (c) => {
    const a = projectAccess(c, 'content:write')
    const b = await json(c)
    return c.json({ entry: svc().glossaryUpsert(app.project(a.projectId), b, c.req.param('id'), !!b.dryRun, a), ...(b.dryRun ? { dryRun: true } : {}) })
  })
  http.delete(`${base}/glossary/:id`, (c) => {
    const a = projectAccess(c, 'content:write')
    if (!svc().glossaryDelete(app.project(a.projectId), c.req.param('id'), a)) throw notFound(`Glossary entry ${c.req.param('id')}`)
    return c.json({ deleted: 1 })
  })
}
