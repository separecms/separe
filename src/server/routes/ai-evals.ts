// TES-551 (M5): feedback, evals, per-agent usage and the trace export (src/ai/evals/; docs/guides/ai-evals.md).
//
//   POST            /v1/projects/:pid/ai/feedback                 { messageId | runId, rating: up | down | null, comment? } (your answers, runs you may read)
//   GET             /v1/projects/:pid/ai/feedback                 ?rating= &agent= &limit= (admins); ?thread=<id> or ?run=<id>: your own ratings there
//   GET|POST        /v1/projects/:pid/ai/evals/cases              ?agent= (read: content:read; write: admin)
//   GET|PUT|DELETE  /v1/projects/:pid/ai/evals/cases/:id
//   POST            /v1/projects/:pid/ai/evals/cases/from-run     { runId } a draft case from a custom agent's run or your own assistant turn (admin; nothing saved)
//   POST            /v1/projects/:pid/ai/evals/run                { agent?, cases?, judge?, compare?, dryRun?, confirm } (admin; dryRun: the estimate)
//   GET             /v1/projects/:pid/ai/evals/runs               (content:read)
//   GET             /v1/projects/:pid/ai/evals/runs/:id
//   POST            /v1/projects/:pid/ai/evals/runs/:id/cancel    (admin)
//   GET             /v1/projects/:pid/ai/usage/agents             ?days= | ?from=&to= (admin or analytics:read)
//   GET|PUT         /v1/instance/ai/telemetry                     the OTLP trace export (instance admins)
//   POST            /v1/instance/ai/telemetry/test                one test span
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { requireModule } from '../../modules.ts'
import { getAgent } from '../../ai/agents.ts'
import { addFeedback, listFeedback, myFeedback } from '../../ai/evals/feedback.ts'
import { caseFromRun, caseView, deleteCase, getCase, getEvalRun, listCases, listEvalRuns, saveCase } from '../../ai/evals/service.ts'
import { cancelEval, startEval } from '../../ai/evals/runner.ts'
import { usageByAgent } from '../../ai/evals/usage.ts'
import { telemetryView, testTelemetry, updateTelemetry } from '../../ai/evals/otel.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'

export function registerAiEvals(http: Http, app: App, h: Helpers) {
  const body = (c: Context<Env>) => objectBody(h, c)
  const dryOf = dryRunOf
  const nocache = noStore
  const projectAccess = (c: Context<Env>): Access => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    requireModule(app, 'ai', a.projectId)
    return a
  }
  const P = '/v1/projects/:pid/ai'

  // ---------------------------------------------------------------------------------------------- feedback
  http.post(`${P}/feedback`, async (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    return c.json(addFeedback(app, a, await body(c)))
  })
  http.get(`${P}/feedback`, (c) => {
    const a = projectAccess(c)
    nocache(c)
    const thread = c.req.query('thread'), run = c.req.query('run')
    if (thread || run) { h.need(a, 'content:read'); return c.json(myFeedback(app, a, thread ? { threadId: thread } : { runId: run! })) }
    h.need(a, 'admin')
    const rating = c.req.query('rating') || null
    if (rating && rating !== 'up' && rating !== 'down') throw new SepareError(400, 'bad_request', 'rating must be up or down')
    const agent = c.req.query('agent')
    const limit = Number(c.req.query('limit') ?? 100)
    return c.json(listFeedback(app, a.projectId, { rating, agentId: agent ? getAgent(app, a.projectId, agent).id : null, limit: Number.isFinite(limit) ? limit : 100 }))
  })

  // ---------------------------------------------------------------------------------------------- eval cases and runs
  // TES-1028: admins only: a task and an answer of an admin's run can hold what came from private documents.
  const C = `${P}/evals/cases`
  http.get(C, (c) => { const a = projectAccess(c); h.need(a, 'admin'); nocache(c); return c.json(listCases(app, a.projectId, c.req.query('agent') || null)) })
  http.post(C, { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const { dry, rest } = dryOf(c, await body(c))
    const r = saveCase(app, a, rest, null, { dryRun: dry })
    return c.json(r, dry ? 200 : 201)
  })
  http.post(`${C}/from-run`, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const b = await body(c)
    if (typeof b.runId !== 'string' || !b.runId) throw new SepareError(400, 'bad_request', 'runId is required', { hint: 'Send { "runId": "run_…" } of a run of a custom agent or of your own assistant turn (MCP list_ai_runs lists them)' })
    return c.json(caseFromRun(app, a, b.runId))
  })
  http.get(`${C}/:id`, (c) => { const a = projectAccess(c); h.need(a, 'admin'); requireModule(app, 'agents', a.projectId); nocache(c); return c.json({ case: caseView(app, getCase(app, a.projectId, c.req.param('id')!)) }) })
  http.put(`${C}/:id`, { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const { dry, rest } = dryOf(c, await body(c))
    return c.json(saveCase(app, a, rest, c.req.param('id')!, { dryRun: dry }))
  })
  http.delete(`${C}/:id`, { dryRun: true }, (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    return c.json(deleteCase(app, a, c.req.param('id')!, { dryRun: c.req.query('dryRun') === 'true' }))
  })

  // ---------------------------------------------------------------------------------------------- eval runs
  http.post(`${P}/evals/run`, { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const { dry, rest } = dryOf(c, await body(c))
    const { confirm, ...input } = rest
    // It costs money: the estimate first (dryRun), then confirm: true.
    if (!dry && confirm !== true) {
      const est = startEval(app, a, input, { dryRun: true })
      throw new SepareError(400, 'confirmation_required', `Running ${est.estimate.runs} dry run${est.estimate.runs === 1 ? '' : 's'} costs up to ${est.estimate.upToUsd} USD: send confirm: true to run them`, { details: { estimate: est.estimate },
        hint: 'Check the estimate (dryRun: true), then send the same body with confirm: true' })
    }
    const r = startEval(app, a, input, { dryRun: dry })
    return c.json(r, dry ? 200 : 202)
  })
  http.get(`${P}/evals/runs`, (c) => { const a = projectAccess(c); h.need(a, 'admin'); nocache(c); return c.json(listEvalRuns(app, a.projectId, Number(c.req.query('limit') ?? 50) || 50)) })
  http.get(`${P}/evals/runs/:id`, (c) => { const a = projectAccess(c); h.need(a, 'admin'); requireModule(app, 'agents', a.projectId); nocache(c); return c.json({ run: getEvalRun(app, a.projectId, c.req.param('id')!) }) })
  http.post(`${P}/evals/runs/:id/cancel`, (c) => { const a = projectAccess(c); h.need(a, 'admin'); return c.json({ run: cancelEval(app, a, c.req.param('id')!) }) })

  // ---------------------------------------------------------------------------------------------- usage per agent
  http.get(`${P}/usage/agents`, (c) => {
    const a = projectAccess(c)
    if (!can(a, 'admin') && !can(a, 'analytics:read')) h.need(a, 'analytics:read')
    nocache(c)
    return c.json(usageByAgent(app, a.projectId, { days: c.req.query('days'), from: c.req.query('from'), to: c.req.query('to') }))
  })

  // ---------------------------------------------------------------------------------------------- the trace export
  http.get('/v1/instance/ai/telemetry', (c) => { h.instanceAdmin(c); nocache(c); return c.json(telemetryView(app)) })
  http.put('/v1/instance/ai/telemetry', { dryRun: true }, async (c) => {
    h.instanceAdmin(c)
    const { dry, rest } = dryOf(c, await body(c))
    return c.json(await updateTelemetry(app, rest, c.get('principal'), { dryRun: dry }))
  })
  http.post('/v1/instance/ai/telemetry/test', async (c) => {
    h.instanceAdmin(c)
    const r = await testTelemetry(app)
    app.activity.record({ action: 'instance.ai_telemetry_tested', category: 'settings', actor: c.get('principal'), target: { type: 'instance', id: 'ai.telemetry', label: 'AI trace export' }, outcome: r.ok ? 'success' : 'failed', details: { status: r.status } })
    return c.json(r)
  })
}
