// TES-763 (M2): knowledge bases (the knowledge module; src/knowledge/). While the module is off in a project these
// routes answer 404 module_disabled (src/modules.ts ROUTE_RULES).
//
//   GET /v1/projects/:pid/knowledge                          the bases (content:read in some dataset), with their entry counts
//   PUT /v1/projects/:pid/knowledge                          { bases, dryRun? } replaces the list (admin)
//   GET /v1/projects/:pid/knowledge/:base/outline            ?limit= every entry's path, title, tag, summary and stale flag
//   GET /v1/projects/:pid/knowledge/:base/entries/:entry     an entry by id or outline path (…/entries/support/returns)
//   GET /v1/projects/:pid/knowledge/:base/search             ?q=&limit=&sources=true the entries (and sources) that match
//   POST /v1/projects/:pid/knowledge/:base/builds            { dryRun?, full?, budgetUsd?, wait? } start a build (M3; 202), a dry run answers its report
//   GET /v1/projects/:pid/knowledge/:base/builds             ?limit= the base's builds, newest first
//   GET /v1/projects/:pid/knowledge/:base/builds/:id         one build with its report
//   POST /v1/projects/:pid/knowledge/:base/builds/:id/cancel stop a running build before its next step
//
// A build writes entries into a release (content:write in the base's dataset; src/knowledge/build.ts); the conflicts
// and gaps it finds are tasks (kind knowledge_issue).
//
// Reading needs content:read in the base's dataset; entries are a private type, so a token needs it in types.read.
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { dryRunOf } from './shared.ts'
import { KNOWLEDGE_LIMITS, ENTRY_TYPE } from '../../knowledge/model.ts'
import { checkKnowledgeSettings, knowledgeBase, projectKnowledgeSettings, setProjectKnowledgeSettings, type KnowledgeSettings } from '../../knowledge/bases.ts'
import { knowledgeEntry, knowledgeOutline, searchKnowledgeBase } from '../../knowledge/service.ts'
import { knowledgeBuilder, readBuildOptions, waitForBuild } from '../../knowledge/build.ts'

export function registerKnowledge(http: Http, app: App, h: Helpers) {
  const base = '/v1/projects/:pid/knowledge'
  /** The bases with how many entries each holds for this caller (null: it may not read the dataset). */
  const view = (pid: string, a: ReturnType<Helpers['access']>, s: KnowledgeSettings) => ({
    bases: s.bases.map((b) => {
      let entries: number | null = null
      if (can(a, 'content:read', b.dataset)) { try { entries = knowledgeOutline(app, a, b, { limit: 1 }).total } catch { entries = null } }
      return { ...b, entries }
    }),
    entryType: ENTRY_TYPE, limits: KNOWLEDGE_LIMITS, datasets: app.admin.datasets(pid).map((d) => d.name),
  })

  http.get(base, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    if (!app.admin.datasets(a.projectId).some((d) => can(a, 'content:read', d.name))) h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return c.json(view(a.projectId, a, projectKnowledgeSettings(app, a.projectId)))
  })

  http.put(base, async (c) => {
    const a = h.access(c, c.req.param('pid')!)
    h.need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    const b = await h.body(c)
    if (!isObj(b)) throw new SepareError(400, 'invalid_knowledge_settings', 'Knowledge settings must be an object', { hint: 'Send { "bases": [{ "name": "…", "dataset": "production", "sources": [] }] }' })
    const { dry, rest } = dryRunOf(c, b)
    const next = checkKnowledgeSettings(rest, app.admin.datasets(a.projectId).map((d) => d.name))
    if (dry) return c.json({ ...view(a.projectId, a, next), dryRun: true })
    const before = projectKnowledgeSettings(app, a.projectId)
    setProjectKnowledgeSettings(app, a.projectId, next)
    app.activity.record({ action: 'knowledge.settings_updated', category: 'settings', projectId: a.projectId, actor: a, target: { type: 'settings', id: 'knowledge' },
      details: { bases: next.bases.map((x) => x.id), added: next.bases.filter((x) => !before.bases.some((y) => y.id === x.id)).map((x) => x.id), removed: before.bases.filter((x) => !next.bases.some((y) => y.id === x.id)).map((x) => x.id) } })
    return c.json(view(a.projectId, a, projectKnowledgeSettings(app, a.projectId)))
  })

  http.get(`${base}/:base/outline`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:read', kb.dataset)
    const limit = c.req.query('limit')
    const n = limit === undefined || limit === '' ? undefined : Number(limit)
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > KNOWLEDGE_LIMITS.outlineEntries)) throw badRequest(`limit must be a whole number from 1 to ${KNOWLEDGE_LIMITS.outlineEntries}`, { limit })
    c.header('Cache-Control', 'private, no-store')
    return c.json(knowledgeOutline(app, a, kb, { limit: n }))
  })

  http.get(`${base}/:base/entries/*`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:read', kb.dataset)
    const path = new URL(c.req.url).pathname
    const ref = decodeURIComponent(path.slice(path.indexOf('/entries/') + '/entries/'.length))
    if (!ref) throw badRequest('Name an entry: …/entries/<id or outline path>')
    c.header('Cache-Control', 'private, no-store')
    return c.json(knowledgeEntry(app, a, kb, ref))
  })

  http.get(`${base}/:base/search`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:read', kb.dataset)
    const q = (c.req.query('q') ?? '').trim()
    if (!q) throw badRequest('q is required: the words to search for', undefined, 'GET …/search?q=returns')
    if (q.length > 200) throw badRequest('q is at most 200 characters', { length: q.length })
    const limit = c.req.query('limit')
    const n = limit === undefined || limit === '' ? undefined : Number(limit)
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 25)) throw badRequest('limit must be a whole number from 1 to 25', { limit })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ query: q, ...searchKnowledgeBase(app, a, kb, q, { limit: n, sources: h.bool(c.req.query('sources')) }) })
  })

  // TES-763 (M3): builds.
  http.post(`${base}/:base/builds`, async (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:write', kb.dataset)
    c.header('Cache-Control', 'private, no-store')
    const b = await h.body(c)
    if (b !== undefined && b !== null && !isObj(b)) throw badRequest('The body is { dryRun?, full?, budgetUsd?, wait? }')
    const { dry, rest } = dryRunOf(c, isObj(b) ? b : {})
    const o = readBuildOptions(rest)
    const r = await knowledgeBuilder(app).start(a, kb.id, { ...o, dryRun: dry, trigger: a.agent?.via === 'studio' || (a.principal.kind === 'user' && !a.principal.agent) ? 'studio' : 'api' })
    if (r.dryRun) return c.json({ dryRun: true, report: r.report })
    if (o.wait) return c.json(await waitForBuild(app, a.projectId, kb.id, r.build.id), 200)
    return c.json(r.build, 202)
  })

  http.get(`${base}/:base/builds`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:read', kb.dataset)
    const limit = c.req.query('limit')
    const n = limit === undefined || limit === '' ? 20 : Number(limit)
    if (!Number.isInteger(n) || n < 1 || n > 100) throw badRequest('limit must be a whole number from 1 to 100', { limit })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ builds: knowledgeBuilder(app).list(a.projectId, kb.id, n) })
  })

  http.get(`${base}/:base/builds/:id`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:read', kb.dataset)
    c.header('Cache-Control', 'private, no-store')
    return c.json(knowledgeBuilder(app).get(a.projectId, kb.id, c.req.param('id')!))
  })

  http.post(`${base}/:base/builds/:id/cancel`, (c) => {
    const a = h.access(c, c.req.param('pid')!)
    const kb = knowledgeBase(app, a.projectId, c.req.param('base')!)
    h.need(a, 'content:write', kb.dataset)
    c.header('Cache-Control', 'private, no-store')
    const b = knowledgeBuilder(app).cancel(a.projectId, kb.id, c.req.param('id')!)
    app.activity.record({ action: 'knowledge.build_cancelled', projectId: a.projectId, dataset: kb.dataset, actor: a, target: { type: 'knowledge_build', id: b.id, label: kb.name }, details: { base: kb.id } })
    return c.json({ ...b, cancelling: true }, 202)
  })
}
