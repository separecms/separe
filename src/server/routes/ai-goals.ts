// TES-773: standing goals of custom AI agents (src/ai/goals/): a check writes a report; the fixes run as proposals on a
// person's click, or by the goal's mode (propose or act) after a scheduled or event check. Project admins, the agents module on; never an agent's own credential.
//
//   GET     /v1/projects/:pid/ai/agents/:id/goals                          the agent's goals, each with its newest report
//   POST    /v1/projects/:pid/ai/agents/:id/goals                          create a goal (dryRun) → 201
//   POST    /v1/projects/:pid/ai/agents/:id/goals/try                      { check, dataset? }: what a check would find, nothing stored (TES-935)
//   GET     /v1/projects/:pid/ai/agents/:id/goals/:goal                    one goal and its newest reports
//   PUT     /v1/projects/:pid/ai/agents/:id/goals/:goal                    change it (dryRun)
//   DELETE  /v1/projects/:pid/ai/agents/:id/goals/:goal                    delete it and its reports (?dryRun=true)
//   POST    /v1/projects/:pid/ai/agents/:id/goals/:goal/check              check it now (a dry run: a report, no writes) → 201
//   GET     /v1/projects/:pid/ai/agents/:id/goals/:goal/reports/:report    one report with every document it kept
//   POST    /v1/projects/:pid/ai/agents/:id/goals/:goal/fix                { report?, documents? }: run the fixes as proposals → 202
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { unauthorized } from '../../lib/errors.ts'
import { agentForGoals, checkGoalNow, createGoal, deleteGoal, fixGoal, getGoal, getReport, listGoals, tryCheck, updateGoal } from '../../ai/goals/service.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'

export function registerAiGoals(http: Http, app: App, h: Helpers) {
  const access = (c: Context<Env>): Access => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    h.need(a, 'admin')
    return a
  }
  const agent = (c: Context<Env>, a: Access) => agentForGoals(app, a, c.req.param('id')!)
  const B = '/v1/projects/:pid/ai/agents/:id/goals'

  http.get(B, (c) => { const a = access(c); noStore(c); return c.json(listGoals(app, a, agent(c, a))) })
  http.post(B, { dryRun: true }, async (c) => {
    const a = access(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    const r = createGoal(app, a, agent(c, a), rest, { dryRun: dry })
    return c.json(r, dry ? 200 : 201)
  })
  http.post(`${B}/try`, { whilePaused: true, whileReadOnly: true }, async (c) => { const a = access(c); noStore(c); return c.json(tryCheck(app, a, agent(c, a), await objectBody(h, c))) })
  http.get(`${B}/:goal`, (c) => { const a = access(c); noStore(c); return c.json(getGoal(app, a, agent(c, a), c.req.param('goal')!)) })
  http.put(`${B}/:goal`, { dryRun: true }, async (c) => {
    const a = access(c)
    const { dry, rest } = dryRunOf(c, await objectBody(h, c))
    return c.json(updateGoal(app, a, agent(c, a), c.req.param('goal')!, rest, { dryRun: dry }))
  })
  http.delete(`${B}/:goal`, { dryRun: true }, (c) => {
    const a = access(c)
    return c.json(deleteGoal(app, a, agent(c, a), c.req.param('goal')!, { dryRun: c.req.query('dryRun') === 'true' }))
  })
  http.post(`${B}/:goal/check`, (c) => { const a = access(c); return c.json(checkGoalNow(app, a, agent(c, a), c.req.param('goal')!), 201) })
  http.get(`${B}/:goal/reports/:report`, (c) => { const a = access(c); noStore(c); return c.json(getReport(app, a, agent(c, a), c.req.param('goal')!, c.req.param('report')!)) })
  http.post(`${B}/:goal/fix`, async (c) => {
    const a = access(c)
    return c.json(fixGoal(app, a, agent(c, a), c.req.param('goal')!, await objectBody(h, c)), 202)
  })
}
