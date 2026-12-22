// 0.37 (TES-372): AI governance per project and the AI log (internal/PLAN-0.37.md decisions 2–5, 4b).
//
//   GET  /v1/projects/:pid/ai              settings + what is in effect for the caller + the budget period's spend
//                                          (content:read; instance models and connections only for admins)
//   PATCH /v1/projects/:pid/ai             change settings (dryRun); enabled, models, budget and logRetentionDays:
//                                          instance admins; connection, roles, knowledge, privateMedia: project admins
//   POST /v1/projects/:pid/ai/test         0.38: one tiny call per model of the project's set or a draft (instance admin)
//   GET  /v1/projects/:pid/ai/actions[?dataset&type&path]  TES-517 (C5), TES-551: saved AI actions (content:read)
//   POST /v1/projects/:pid/ai/actions, PUT|DELETE …/actions/:id  create, change, delete (content:write; shared ones
//                                          content:publish)
//   POST /v1/projects/:pid/ai/actions/:id/run  run on a document (content:write; dryRun returns a proposalId)
//   POST /v1/projects/:pid/ai/actions/draft  TES-770: draft one from your assistant conversation or a transcript (content:write, ai:use; not saved)
// Instructions, agents and the prompt preview: src/server/routes/ai-instructions.ts.
//   GET  /v1/projects/:pid/ai/usage        totals by day (and hour), model, feature, user, conversation (admin or analytics:read);
//                                          ?compare=previous adds the previous period's totals
//   GET  /v1/projects/:pid/ai/calls        the AI log (admin or activity:read): the filter grammar of src/lib/filters.ts, sort, paging
//   GET  /v1/projects/:pid/ai/calls/facets the values of each dimension with their calls (admin or activity:read)
//   GET  /v1/projects/:pid/ai/calls/:id    one call with its request and response (project or instance admins; activity ai.log_viewed)
//   GET  /v1/instance/ai/projects          every project's AI state and its budget period's spend (instance admin)
//   GET  /v1/instance/ai/calls[/:id]       the AI log of every project (instance admin); …/calls/facets its values
//   GET  /v1/instance/ai/usage             totals of every project (instance admin)
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError, forbidden } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { agents } from '../../agent/index.ts'
import { describeProjectModels, detectProjectVision, instanceConnections, instanceModelKeys, llmStatus, testCurrentLlm, testProjectModels } from '../../ai/instance.ts'
import { organizationConnection, projectConnection } from '../../ai/connection.ts' // TES-864
import { aiStatus, isInstanceAdmin, projectAiSettings } from '../../ai/access.ts'
import { applyAiPatch, validateProjectModels, type ProjectAiSettings } from '../../ai/settings.ts'
import { budgetState, budgetStates, overOrganizationBudget } from '../../ai/budget.ts'
import { AI_CALL_DIMS, AI_CALL_GRAMMAR, AI_CALL_SORTS, AI_FACET_DIMS, aiCallFacets, aiUsage, getAiCall, getAiCallBody, listAiCalls, withoutCause, type AiCallFilter, type AiCallSort, type AiFacetDim } from '../../ai/log.ts'
import { parseCompare, parseFilters } from '../../lib/filters.ts'
import { parseRange } from '../../analytics/filters.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'
import type { Ctx } from '../../content/service.ts'
import { inDatasetScope } from '../../auth/permissions.ts'
import { unauthorized } from '../../lib/errors.ts'
import { guardRetention } from './retention.ts' // TES-517 (B14)
import { deleteAction, listActions, runAction, saveAction } from '../../ai/saved-actions.ts' // TES-517 (C5), TES-551
import { draftAction } from '../../ai/action-draft.ts' // TES-770: Save as action
import { builtinAgent } from '../../ai/agents.ts' // TES-551

const DAY = 86_400_000

/**
 * The period and filters of the log, facet and usage routes: ?from, ?to (ISO dates or times), ?range (+ ?tz) or ?days; the dimensions of
 * the one filter grammar (src/lib/filters.ts; AI_CALL_DIMS: feature, model, provider, user, agent, status, cost and
 * latency ranges, q, and project on the instance routes), each also as not.<dim>; conversation and run.
 */
function filterOf(c: Context<Env>, projectId: string | null, defDays: number): AiCallFilter & { days: number | null } {
  const q = c.req.query()
  const iso = (v: string | undefined, name: string) => {
    if (!v) return null
    const t = Date.parse(v)
    if (!Number.isFinite(t)) throw new SepareError(400, 'bad_request', `${name} must be an ISO date or time`, { hint: `For example ${name}=2026-11-01 or ${name}=2026-11-14T08:00:00Z` })
    return new Date(t).toISOString()
  }
  // ?range= (the presets of Analytics and Security: 24h, 7d, 30d, 90d, 1y, today, yesterday, thisMonth, lastMonth; calendar ones in ?tz).
  const preset = !q.from && !q.to && q.range ? parseRange({ range: q.range, tz: q.tz }) : null
  const days = q.from || q.to || preset ? null : queryInt(q.days, { def: defDays, max: 3650, name: 'days' })
  const from = iso(q.from, 'from') ?? (preset ? new Date(preset.from).toISOString() : days ? new Date(Date.now() - days * DAY).toISOString() : null)
  let to = iso(q.to, 'to') ?? (preset && (preset.label === 'yesterday' || preset.label === 'lastMonth') ? new Date(preset.to - 1).toISOString() : null)
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? '')) to = new Date(Date.parse(to) + DAY - 1).toISOString() // a date includes the whole day
  if (from && to && from > to) throw new SepareError(400, 'bad_request', 'from must be before to', { hint: 'For example from=2026-11-01&to=2026-11-30' })
  // A project's routes are that project: no project dimension there (not.project is an unknown dimension, project= is ignored).
  const grammar = projectId ? { ...AI_CALL_GRAMMAR, dims: AI_CALL_DIMS.filter((d) => d !== 'project') } : AI_CALL_GRAMMAR
  return { projectId, from, to, days, dims: parseFilters(q, grammar), conversationId: q.conversation || null, runId: q.run || null }
}

const pageOf = (c: Context<Env>) => {
  const q = c.req.query()
  if (q.sort && !(AI_CALL_SORTS as readonly string[]).includes(q.sort)) throw new SepareError(400, 'bad_request', `sort must be one of ${AI_CALL_SORTS.join(', ')}`, { details: { sort: q.sort.slice(0, 40) }, hint: 'sort=time (default, newest first), cost, latency or tokens, with order=asc or desc' })
  if (q.order && q.order !== 'asc' && q.order !== 'desc') throw new SepareError(400, 'bad_request', 'order must be asc or desc', { details: { order: q.order.slice(0, 40) }, hint: 'order=desc (default) or order=asc' })
  return { page: queryInt(q.page, { def: 1, max: 100_000, name: 'page' }), pageSize: queryInt(q.pageSize, { def: 50, max: 500, name: 'pageSize' }),
    sort: (q.sort || 'time') as AiCallSort, order: (q.order || 'desc') as 'asc' | 'desc' }
}

/** ?compare=previous: the period of the same length before (or compareFrom and compareTo); null without it. */
function compareOf(c: Context<Env>, f: AiCallFilter): { from: string; to: string; label: string } | null {
  const q = c.req.query()
  if (!q.compare && !q.compareFrom && !q.compareTo) return null
  const from = f.from ? Date.parse(f.from) : null
  const r = parseCompare(q, from, f.to ? Date.parse(f.to) : Date.now())
  return r ? { from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), label: r.label } : null
}

/** ?dim=a,b: the facet dimensions to count (default all of them). */
function facetDims(c: Context<Env>, instance: boolean): AiFacetDim[] {
  const own = AI_FACET_DIMS.filter((d) => instance || d !== 'project')
  const asked = (c.req.query('dim') ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const bad = asked.find((d) => !(own as string[]).includes(d))
  if (bad) throw new SepareError(400, 'bad_request', `Unknown facet "${bad.slice(0, 40)}"`, { details: { dim: bad.slice(0, 40) }, hint: `Facets: ${own.join(', ')}` })
  return asked.length ? asked as AiFacetDim[] : own
}
const facetLimit = (c: Context<Env>) => queryInt(c.req.query('limit'), { def: 50, max: 100, name: 'limit' })

export function registerProjectAi(http: Http, app: App, h: Helpers) {
  const json = async (c: Context<Env>): Promise<Record<string, unknown>> => { const b = await h.body(c).catch(() => ({})); return isObj(b) ? b : {} }
  const projectAdmin = (a: Access) => can(a, 'admin')

  /** The settings as GET returns them (instance models and connections only for admins). */
  const view = (a: Access) => {
    const pid = a.projectId
    const s = projectAiSettings(app, pid)
    const admin = projectAdmin(a) || isInstanceAdmin(a)
    const st = aiStatus(app, a)
    const instance = instanceModelKeys(app)
    const conn = projectConnection(app, pid, s) // TES-864: whose connection answers
    const override = agents(app).hasOverride // a provider set in code (tests, an embedding host): every project uses it
    const models = override ? (st.available ? [{ key: null, providerId: null, provider: st.provider, model: st.model, vision: st.canSeeImages, role: 'main', missing: false }] : [])
      : conn.source === 'project' ? describeProjectModels(app, s.models!)
        : (conn.organizationId ? instanceModelKeys(app, conn.organizationId) : instance).map((m) => ({ ...m, missing: false }))
    const settings: ProjectAiSettings = s
    return {
      settings,
      effective: {
        available: st.available, canUse: st.canUse, reason: st.reason, message: st.message, hint: st.hint,
        canConfigure: admin, canConfigureInstance: isInstanceAdmin(a), isInstanceAdmin: isInstanceAdmin(a),
        source: conn.source, models,
        ...(admin ? { organization: organizationView(pid), instanceModels: instance, connections: instanceConnections(app) } : {}),
      },
      /** The budget's current period: spend, limit (null = unlimited), when it resets. */
      usage: budgetState(app, pid, s.budget),
    }
  }

  /** TES-864: the organization of the project and its AI connection, for the choice in Settings › AI: the model it would use, never a key, an address or an error of the provider. */
  const organizationView = (pid: string) => {
    const org = app.identity.orgs.get(app.identity.orgs.ofProject(pid) ?? '')
    if (!org) return null
    const available = !!organizationConnection(app, org.id)
    const st = available ? llmStatus(app, org.id) : null
    return { id: org.id, name: org.name, available, model: st?.model ?? null, provider: st?.provider ?? null, working: !!st?.available && !org.suspendedAt }
  }

  http.get('/v1/projects/:pid/ai', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return c.json(view(a))
  })

  // TES-517: PATCH (keys left out keep their value), like every merging settings route.
  http.patch('/v1/projects/:pid/ai', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!projectAdmin(a) && !isInstanceAdmin(a)) throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin' }, hint: 'A project admin changes connection, roles, knowledge and privateMedia; an instance admin also enabled, models, budget and logRetentionDays' })
    const { dryRun, ...patch } = await json(c)
    if (dryRun !== undefined && typeof dryRun !== 'boolean') throw new SepareError(400, 'bad_request', 'dryRun must be true or false')
    const dry = dryRun === true || c.req.query('dryRun') === 'true'
    const current = projectAiSettings(app, a.projectId)
    const { settings, changed } = applyAiPatch(app, a.projectId, current, patch, { instanceAdmin: isInstanceAdmin(a), projectAdmin: projectAdmin(a) })
    guardRetention(c, a.projectId, 'ai', 'logRetentionDays', patch.logRetentionDays, current.logRetentionDays) // TES-517 (B14), after the field authority and validation
    if (!dry && changed.includes('models') && settings.models) await detectProjectVision(app, settings.models) // OpenRouter: image input from its catalog
    if (!dry && changed.length) {
      app.admin.updateProject(a.projectId, { settings: { ai: settings } })
      app.activity.record({
        action: 'ai.settings_updated', category: 'settings', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId },
        details: { fields: changed, enabled: settings.enabled, connection: settings.connection, models: settings.models?.map((m) => `${m.provider}/${m.model}`) ?? null, budget: settings.budget, logRetentionDays: settings.logRetentionDays, roles: settings.roles,
          knowledge: settings.knowledge.sources.map((x) => x.dataset), privateMedia: settings.privateMedia },
      })
    }
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...view(app.identity.access(a.principal, a.projectId)), changed, ...(dry ? { dryRun: true, preview: settings } : {}) })
  })

  /**
   * 0.38 (TES-383): test the project's models (instance admins): one tiny call per model of the saved set, or of a draft
   * `{ models }` (validated like PUT; null = the instance default). Nothing is saved or logged.
   */
  http.post('/v1/projects/:pid/ai/test', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!isInstanceAdmin(a)) throw new SepareError(403, 'forbidden', 'Only an instance admin may test a project\'s models', { details: { required: 'instance admin' }, hint: 'Ask an instance admin (Server admin › AI › Projects › the project › Test models; MCP test_ai)' })
    const body = await json(c)
    const extra = Object.keys(body).filter((k) => k !== 'models')
    if (extra.length) throw new SepareError(400, 'bad_request', `${extra[0]} is not a test option`, { hint: 'Send {} to test the saved models, or { "models": [...] } to test a draft (null: the instance default)' })
    const current = projectAiSettings(app, a.projectId)
    const models = 'models' in body ? validateProjectModels(app, body.models, current.models) : current.models
    c.header('Cache-Control', 'private, no-store')
    const conn = projectConnection(app, a.projectId, current)
    const spent = 'models' in body ? null : overOrganizationBudget(app, conn.organizationId)
    if (spent) throw spent
    if (!('models' in body) && conn.organizationId) return c.json({ ...(await testCurrentLlm(app, conn.organizationId)), source: 'organization' }) // TES-864
    return c.json({ ...(await testProjectModels(app, models)), source: models ? 'project' : 'instance' })
  })

  // ---------------------------------------------------------------- TES-517 (C5), TES-551: saved AI actions (src/ai/saved-actions.ts)
  /** The content context of a saved-action route: the dataset (?dataset or body.dataset, default the project's) and the caller's access there. */
  const ictx = (c: Context<Env>, perm: 'content:read' | 'content:write', dataset?: unknown): Ctx => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    const project = app.project(a.projectId)
    const ds = app.dataset(project, typeof dataset === 'string' && dataset ? dataset : c.req.query('dataset') || undefined)
    if (!inDatasetScope(a, ds.name)) throw new SepareError(403, 'forbidden', `Missing permission: dataset:${ds.name}`, { details: { required: `dataset:${ds.name}` } })
    h.need(a, perm, ds.name)
    return { project, ds, access: a }
  }
  http.get('/v1/projects/:pid/ai/actions', (c) => {
    const ctx = ictx(c, 'content:read')
    const path = c.req.query('path')
    c.header('Cache-Control', 'private, no-store')
    return c.json(listActions(app, ctx, { type: c.req.query('type') || undefined, path: path === undefined ? undefined : path }))
  })
  http.post('/v1/projects/:pid/ai/actions', async (c) => {
    const b = await json(c)
    return c.json(saveAction(app, ictx(c, 'content:write', b.dataset), b, null), 201)
  })
  // TES-770: "Save as action": a draft from a conversation (src/ai/action-draft.ts); saving is POST …/ai/actions.
  http.post('/v1/projects/:pid/ai/actions/draft', async (c) => {
    const b = await json(c)
    return c.json(await draftAction(app, ictx(c, 'content:write', b.dataset), b))
  })
  http.put('/v1/projects/:pid/ai/actions/:id', async (c) => {
    const b = await json(c)
    return c.json(saveAction(app, ictx(c, 'content:write', b.dataset), b, c.req.param('id')))
  })
  http.delete('/v1/projects/:pid/ai/actions/:id', (c) => c.json(deleteAction(app, ictx(c, 'content:write'), c.req.param('id'))))
  http.post('/v1/projects/:pid/ai/actions/:id/run', { dryRun: true }, async (c) => {
    const b = await json(c)
    if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') throw new SepareError(400, 'bad_request', 'dryRun must be true or false')
    const ctx = ictx(c, 'content:write', b.dataset)
    return c.json(await runAction(app, ctx, { ...b, actionId: c.req.param('id'), dryRun: b.dryRun === true || c.req.query('dryRun') === 'true' }))
  })

  /** Usage totals: project admins, analytics readers and instance admins. */
  http.get('/v1/projects/:pid/ai/usage', (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!projectAdmin(a) && !can(a, 'analytics:read') && !isInstanceAdmin(a)) throw forbidden('admin or analytics:read')
    const f = filterOf(c, a.projectId, 30)
    const s = projectAiSettings(app, a.projectId)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ projectId: a.projectId, from: f.from, to: f.to, days: f.days, budget: budgetState(app, a.projectId, s.budget), ...aiUsage(app, f, { compare: compareOf(c, f) }) })
  })

  /** The AI log: project admins, activity readers and instance admins. Bodies are on the detail route only. */
  http.get('/v1/projects/:pid/ai/calls', (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!projectAdmin(a) && !can(a, 'activity:read') && !isInstanceAdmin(a)) throw forbidden('admin or activity:read')
    c.header('Cache-Control', 'private, no-store')
    if (isInstanceAdmin(a)) return c.json(listAiCalls(app, filterOf(c, a.projectId, 30), pageOf(c)))
    const r = listAiCalls(app, { ...filterOf(c, a.projectId, 30), causes: false }, pageOf(c)) // TES-934
    return c.json({ ...r, calls: r.calls.map(withoutCause) })
  })

  /** The values of the log's dimensions with their calls under the other filters (the Studio's filter suggestions). Before /calls/:id. */
  http.get('/v1/projects/:pid/ai/calls/facets', (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!projectAdmin(a) && !can(a, 'activity:read') && !isInstanceAdmin(a)) throw forbidden('admin or activity:read')
    c.header('Cache-Control', 'private, no-store')
    return c.json(aiCallFacets(app, { ...filterOf(c, a.projectId, 30), causes: isInstanceAdmin(a) }, facetDims(c, false), facetLimit(c)))
  })

  http.get('/v1/projects/:pid/ai/calls/:id', (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (!projectAdmin(a) && !isInstanceAdmin(a)) throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin' }, hint: 'Prompts and responses of AI calls are readable by project admins and instance admins only; GET …/ai/calls lists the calls without them' })
    const call = getAiCall(app, c.req.param('id'))
    if (!call || call.projectId !== a.projectId) throw new SepareError(404, 'not_found', `AI call ${c.req.param('id')} not found`, { hint: 'GET …/ai/calls (MCP list_ai_calls) lists the calls of this project; calls older than logRetentionDays are deleted' })
    app.activity.record({ action: 'ai.log_viewed', projectId: a.projectId, actor: a, target: { type: 'ai_call', id: call.id, label: call.feature }, details: { callId: call.id, feature: call.feature, principal: call.principal.label } })
    c.header('Cache-Control', 'private, no-store')
    const causes = isInstanceAdmin(a)
    return c.json({ call: causes ? call : withoutCause(call), body: getAiCallBody(app, call.id, { causes }) })
  })

  // ---------------------------------------------------------------- instance
  http.get('/v1/instance/ai/projects', (c) => {
    h.instanceAdmin(c)
    const all = app.admin.listProjects()
    const settings = new Map(all.map((p) => [p.id, projectAiSettings(app, p.id)]))
    const spend = budgetStates(app, new Map(all.map((p) => [p.id, settings.get(p.id)!.budget])))
    const projects = all.map((p) => {
      const s = settings.get(p.id)!
      return {
        id: p.id, name: p.name, organizationId: p.organizationId, archived: !!p.archivedAt,
        enabled: s.enabled, models: s.models, connection: s.connection, source: projectConnection(app, p.id, s).source, budget: s.budget, logRetentionDays: s.logRetentionDays, roles: s.roles,
        assistant: (({ enabled, name }) => ({ enabled, name }))(builtinAgent(app, p.id, 'assistant')),
        knowledge: s.knowledge.sources.length, spend: spend.get(p.id)!,
      }
    })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ models: instanceModelKeys(app), connections: instanceConnections(app), projects })
  })

  http.get('/v1/instance/ai/calls', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(listAiCalls(app, filterOf(c, null, 30), pageOf(c)))
  })

  http.get('/v1/instance/ai/calls/facets', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(aiCallFacets(app, filterOf(c, null, 30), facetDims(c, true), facetLimit(c)))
  })

  http.get('/v1/instance/ai/calls/:id', (c) => {
    h.instanceAdmin(c)
    const call = getAiCall(app, c.req.param('id'))
    if (!call) throw new SepareError(404, 'not_found', `AI call ${c.req.param('id')} not found`, { hint: 'GET /v1/instance/ai/calls lists the calls; calls older than logRetentionDays are deleted' })
    app.activity.record({ action: 'ai.log_viewed', projectId: call.projectId, actor: c.get('principal'), target: { type: 'ai_call', id: call.id, label: call.feature }, details: { callId: call.id, feature: call.feature, principal: call.principal.label } })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ call, body: getAiCallBody(app, call.id) })
  })

  http.get('/v1/instance/ai/usage', (c) => {
    h.instanceAdmin(c)
    const f = filterOf(c, null, 30)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ from: f.from, to: f.to, days: f.days, ...aiUsage(app, f, { compare: compareOf(c, f) }) })
  })
}
