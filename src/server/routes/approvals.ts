// TES-890: the approval rules of every level (src/inbox/rules.ts), and the agent calls that wait outside projects
// (src/agent/approvals.ts). A project's own tasks have their routes in src/server/routes/tasks.ts.
//   GET  /v1/inbox/tasks?status=open|closed|all&limit=     the calls that wait at the organizations and the server
//   GET  /v1/inbox/tasks/:id
//   POST /v1/inbox/tasks/:id/decide { decision: approve|reject|cancel, comment? }
//   GET|PUT /v1/projects/:pid/approval-rules               members read them, admins write them
//   GET|PUT /v1/organizations/:oid/approval-rules          the organization's administrators
//   GET|PUT /v1/instance/approval-rules                    instance admins
// PUT takes { rules, off?, dryRun? } (a project's also remindAfterHours): the whole list of the level. The answers carry
// `inherited`: the rules of the levels above with their state here (on, off, replaced). Guide: docs/guides/approvals.md.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { badRequest, unauthorized } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { assertWritable } from '../../content/archive.ts'
import { organizationPrincipal } from './organizations.ts'
import { decideOutside, getOutsideTask, outsideTasks, viewerOf } from '../../agent/approvals.ts'
import { listTasks } from '../../agent/tasks.ts'
import type { TaskView } from '../../agent/task-types.ts'
import { allFacts, approvalSettings, DEFAULT_REMIND_AFTER_HOURS, inheritedRules, projectPlace, RISKS, RULE_ACTIONS, saveApprovalSettings, type RulePlace } from '../../inbox/rules.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'

export function registerApprovals(http: Http, app: App, h: Helpers) {
  const viewer = (c: Context<Env>) => {
    c.header('Cache-Control', 'private, no-store')
    const p = organizationPrincipal(app, c.get('principal'))
    if (p.kind === 'anonymous') throw unauthorized('Authentication required', 'Sign in to the Studio as an administrator of the organization or the server')
    return { p, v: viewerOf(app, p) }
  }
  http.get('/v1/inbox/tasks', (c) => c.json(outsideTasks(app, viewer(c).v, { status: (c.req.query('status') || 'open') as TaskView, limit: queryInt(c.req.query('limit'), { def: 100, max: 200 }) })))
  http.get('/v1/inbox/tasks/:id', (c) => c.json({ task: getOutsideTask(app, c.req.param('id'), viewer(c).v) }))
  http.post('/v1/inbox/tasks/:id/decide', async (c) => {
    const { p, v } = viewer(c)
    const b = await h.body(c)
    if (!isObj(b) || typeof b.decision !== 'string') throw badRequest('decision must be "approve", "reject" or "cancel"', undefined, 'Body: { "decision": "approve" | "reject" | "cancel", "comment"?: string }')
    if (b.comment !== undefined && b.comment !== null && typeof b.comment !== 'string') throw badRequest('comment must be a string')
    return c.json({ task: await decideOutside(app, c.req.param('id'), v, { decision: b.decision, ...(b.comment ? { comment: b.comment as string } : {}) }, p) })
  })

  // ---------------------------------------------------------------- the rules of a level
  const about = { actions: RULE_ACTIONS, risks: RISKS, defaultRemindAfterHours: DEFAULT_REMIND_AFTER_HOURS }
  const read = (home: RulePlace) => {
    const s = approvalSettings(app, home)
    return { approvals: { ...s, ...(home.scope === 'project' ? { remindAfterHours: s.remindAfterHours ?? DEFAULT_REMIND_AFTER_HOURS } : {}) }, inherited: inheritedRules(app, home), ...about }
  }
  const save = async (c: Context<Env>, home: RulePlace, actor: Access | Principal, openTasks: () => { id: string; title: string; facts: ReturnType<typeof allFacts> }[]) => {
    const b = await h.body(c)
    const dryRun = h.bool(c.req.query('dryRun')) || (isObj(b) && b.dryRun === true)
    if (!dryRun && home.scope === 'project') assertWritable(app.admin, home.projectId)
    return c.json({ ...saveApprovalSettings(app, actor, home, b, { dryRun, openTasks }), inherited: inheritedRules(app, home), ...about })
  }
  const facts = (tasks: { id: string; title: string; kind: string; details: Record<string, unknown> }[]) => tasks.map((t) => ({ id: t.id, title: t.title, facts: allFacts(t) }))

  // Members read a project's rules (the Inbox shows them); everything else is for the administrators of the level.
  const LEVELS = { project: '/v1/projects/:pid', organization: '/v1/organizations/:oid', instance: '/v1/instance' } as const
  for (const level of Object.keys(LEVELS) as (keyof typeof LEVELS)[]) {
    const at = (c: Context<Env>, write: boolean): { home: RulePlace; actor: Access | Principal; openTasks: () => Parameters<typeof facts>[0] } => {
      c.header('Cache-Control', 'private, no-store')
      const l = h.levelCaller(c, level, { write, limited: false, project: write ? 'admin' : 'content:read' })
      if (l.access) return { home: projectPlace(l.projectId!), actor: l.access, openTasks: () => listTasks(app, l.access!, { status: 'open', limit: 500 }).tasks }
      const home: RulePlace = level === 'organization' ? { scope: 'organization', organizationId: l.organizationId! } : { scope: 'instance' }
      return { home, actor: l.principal, openTasks: () => outsideTasks(app, viewerOf(app, l.principal), l.organizationId ? { organizationId: l.organizationId } : {}).tasks }
    }
    http.get(`${LEVELS[level]}/approval-rules`, (c) => c.json(read(at(c, false).home)))
    http.put(`${LEVELS[level]}/approval-rules`, { dryRun: true }, (c) => {
      const { home, actor, openTasks } = at(c, true)
      return save(c, home, actor, () => facts(openTasks()))
    })
  }
}
