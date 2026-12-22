// WS-D routes: per-token rate limits (middleware), agent actions, review queue, activity feed, token governance,
// plus the OAuth 2.1 endpoints (routes/oauth.ts). Registered first in http.ts so the rate limiter runs before every route.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { agents } from '../../agent/index.ts'
import { AGENT_ACTIONS } from '../../agent/actions.ts'
import { builtinAgent } from '../../ai/agents.ts' // TES-551
import { aiStatus, projectAiSettings } from '../../ai/access.ts' // 0.37 (TES-372)
import { transcribeStatus } from '../../media/transcribe.ts' // TES-457
import { inDatasetScope } from '../../auth/permissions.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { registerOauth } from './oauth.ts'
export function registerAgents(http: Http, app: App, h: Helpers) {
  const svc = agents(app)
  const { access, need, body } = h

  // ---------------------------------------------------------------- per-token rate limit (all routes)
  http.use('*', async (c, next) => {
    const p = c.get('principal')
    if (c.get('internal')) return next() // WS-O: an MCP tool's in-process dispatch was already counted as its /mcp request
    const r = svc.takeRequest(p) // project, instance and organization tokens and user-level agent credentials (WS-O)
    if (r) {
      const d = r.decision
      if (d.limit && (p.kind === 'token' || p.kind === 'instance' || p.kind === 'organization')) {
        c.header('X-RateLimit-Limit', String(d.limit))
        c.header('X-RateLimit-Remaining', String(d.remaining))
        c.header('X-RateLimit-Reset', String(d.resetSeconds))
      }
      if (!d.ok) throw r.refuse()
    }
    await next()
  })

  registerOauth(http, app, h, svc)

  // ---------------------------------------------------------------- project API: /p/:pid/:ver/agent/*
  const pctx = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized()
    if (!inDatasetScope(ctx.access, ctx.ds.name)) throw new SepareError(403, 'forbidden', `Missing permission: dataset:${ctx.ds.name}`)
    return ctx
  }

  http.get('/p/:pid/:ver/agent/status', (c) => {
    const project = app.project(c.req.param('pid'))
    const a = access(c, project.id); need(a, 'content:read')
    // 0.37 (TES-372): whether *this caller* may use AI here (ai:use, the project's AI switch, its budget); the Studio
    // shows ✨ only when `enabled`. `available` says whether the project has an LLM at all.
    const st = aiStatus(app, a)
    const ai = projectAiSettings(app, project.id)
    const helper = builtinAgent(app, project.id, 'assistant') // TES-551: the assistant agent
    const actionsAgent = builtinAgent(app, project.id, 'actions')
    return c.json({
      enabled: st.canUse, available: st.available, canUse: st.canUse, reason: st.reason, message: st.message, hint: st.hint,
      provider: st.provider, model: st.model, actions: AGENT_ACTIONS, limits: { actionsPerMinute: svc.actionLimit },
      assistant: { enabled: st.canUse && helper.enabled, name: helper.name },
      // TES-551 (W-G2): the built-in actions agent: while it is off, AI actions, saved actions, bulk runAction and
      // ai.saved_action answer 403 ai_agent_disabled, so the Studio hides their entry points.
      actionsAgent: { enabled: actionsAgent.enabled, name: actionsAgent.name },
      // TES-457: transcription (the Transcription chain of Server admin › AI): whether this caller can transcribe here now.
      transcribe: transcribeStatus(app, a),
      // TES-457, TES-549: the datasets whose media is not sent to the AI provider (private, while privateMedia is off).
      // Every AI feature that sends a file (alt text, focal points, edits, tags, transcripts) is off there in the Studio.
      mediaBlockedDatasets: ai.privateMedia ? [] : app.admin.datasets(project.id).filter((d) => d.visibility === 'private' && inDatasetScope(a, d.name)).map((d) => d.name),
    })
  })

  /** Body: an AgentActionRequest, or { apply: proposalId, paths? } / { discard: proposalId } for previewed suggestions. */
  http.post('/p/:pid/:ver/agent/action/:dataset', { module: 'ai', dryRun: true }, async (c) => {
    const ctx = pctx(c)
    need(ctx.access, 'content:write', ctx.ds.name)
    const b = await body(c)
    if (typeof b.apply === 'string') return c.json(svc.actions.apply(ctx, b.apply, b.paths)) // TES-815: paths applies some of the fields
    if (typeof b.discard === 'string') { svc.actions.discard(ctx, b.discard); return c.json({ ok: true }) }
    svc.takeActionSlot(ctx.access)
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    return c.json(await svc.actions.run(ctx, { ...b, dryRun }, { via: ctx.access.principal.kind === 'token' ? 'api' : 'studio' }))
  })


  // 0.17: token governance moved to PATCH /v1/projects/:pid/tokens/:id (./agent-access.ts).
}
