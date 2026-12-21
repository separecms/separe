// TES-771: approval rules. Who must approve what, per task kind, action, document type, dataset and risk, and how many
// people: "two approvers for schema changes and publishing", "only the Legal role approves posts in production". Stored
// in the project's settings (`settings.approvals`), changed through PUT /v1/projects/:pid/approval-rules (dry run,
// admins, an activity entry; MCP update_settings { section: "approvals" }). Enforced in decideTask (src/agent/tasks.ts),
// so the HTTP route, decide_task over MCP and the Studio share one gate:
//
//   - a person outside a matching rule's approvers is refused (403 approval_rule_forbids);
//   - while a rule asks for more people than have approved, an approval is recorded (task_approvals) and the task stays
//     open ("1 of 2 approvals"); the last approval decides it; the same person cannot approve twice (409 already_approved);
//   - a rejection by anyone who may decide closes the task at once and forgets the approvals;
//   - agents and API tokens never count as approvers: a task a rule covers needs people.
//
// Every task carries `approval` while a rule covers it (src/agent/tasks.ts withApproval), so the Inbox shows who approved
// and how many are still needed. Docs: docs/guides/inbox.md#approval-rules.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'

export const RULE_ACTIONS = ['publish', 'schema', 'content', 'call', 'instruction', 'automation'] as const
export type RuleAction = (typeof RULE_ACTIONS)[number]
export const RISKS = ['low', 'medium', 'high'] as const
export type Risk = (typeof RISKS)[number]
const RULE_KINDS = ['draft_review', 'tool_call', 'automation_step', 'ai_call', 'ai_proposal', 'ai_instruction'] as const

export interface ApprovalRule {
  /** A short stable id (lower case, digits, dashes). */
  id: string
  title?: string
  /** What the rule covers; each list left out matches everything. */
  kinds?: string[]
  actions?: RuleAction[]
  types?: string[]
  datasets?: string[]
  /** The task's risk is one of these. */
  risk?: Risk[]
  /** Who may approve: members with one of these roles (built-in or custom, by name or id) or these people (id or email). Empty: whoever may decide the task. */
  approvers?: { roles?: string[]; users?: string[] }
  /** How many different people must approve (1–5, default 1). */
  count?: number
}
export interface ApprovalSettings {
  rules: ApprovalRule[]
  /** Remind the people a Needs you item waits for after this many hours (0: never; default 24). */
  remindAfterHours?: number
}
export const DEFAULT_REMIND_AFTER_HOURS = 24
export const MAX_RULES = 50

/** What a rule looks at in a task. */
export interface TaskFacts { kind: string; action: RuleAction | null; type: string | null; dataset: string | null; risk: Risk }
/** The rule state of an open task for one viewer. */
export interface TaskApproval {
  /** Approvals needed in all. */
  need: number
  /** People who approved so far (oldest first). */
  by: { id: string; name: string; at: string }[]
  /** The ids of the rules that cover the task. */
  rules: string[]
  /** Who may approve, in words ("Owner, Legal or ana@example.com"); null: whoever may decide the task. */
  approvers: string | null
  /** May the viewer give one of the approvals still needed (a person, an approver of every rule, not yet approved)? */
  mayApprove: boolean
  /** Why not, when not. */
  reason?: 'not_a_person' | 'not_an_approver' | 'already_approved'
}

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/

/** The project's approval settings (no rules when unset). */
export function approvalSettings(app: App, projectId: string): ApprovalSettings {
  const s = app.admin.project(projectId)?.settings.approvals
  return { rules: Array.isArray(s?.rules) ? s!.rules : [], ...(typeof s?.remindAfterHours === 'number' ? { remindAfterHours: s.remindAfterHours } : {}) }
}
export const remindAfterHours = (app: App, projectId: string): number => approvalSettings(app, projectId).remindAfterHours ?? DEFAULT_REMIND_AFTER_HOURS

const strList = (v: unknown, field: string, max = 50): string[] | undefined => {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim() || x.length > 200) || v.length > max) throw invalid(`${field} must be a list of up to ${max} names`, field)
  return v.length ? [...new Set(v.map((x) => String(x).trim()))] : undefined
}
const invalid = (message: string, field: string) => new SepareError(400, 'invalid_approval_rules', message, { details: { field },
  hint: 'Send { "rules": [{ "id": "two-for-publish", "actions": ["publish", "schema"], "count": 2 }, { "id": "legal", "types": ["post"], "datasets": ["production"], "approvers": { "roles": ["legal"] } }], "remindAfterHours": 24 }' })

/** Checks and normalizes the settings (throws 400 invalid_approval_rules). */
export function checkApprovalSettings(body: unknown): ApprovalSettings {
  if (!isObj(body)) throw invalid('The body must be an object with rules', 'rules')
  for (const k of Object.keys(body)) if (!['rules', 'remindAfterHours', 'dryRun'].includes(k)) throw invalid(`Unknown field "${k}"`, k)
  const raw = body.rules ?? []
  if (!Array.isArray(raw) || raw.length > MAX_RULES) throw invalid(`rules must be a list of up to ${MAX_RULES} rules`, 'rules')
  const seen = new Set<string>()
  const rules = raw.map((r, i): ApprovalRule => {
    const at = `rules[${i}]`
    if (!isObj(r)) throw invalid(`${at} must be an object`, at)
    for (const k of Object.keys(r)) if (!['id', 'title', 'kinds', 'actions', 'types', 'datasets', 'risk', 'approvers', 'count'].includes(k)) throw invalid(`${at}: unknown field "${k}"`, `${at}.${k}`)
    if (typeof r.id !== 'string' || !ID.test(r.id)) throw invalid(`${at}.id must be lower-case letters, digits and dashes (up to 48)`, `${at}.id`)
    if (seen.has(r.id)) throw invalid(`Two rules have the id "${r.id}"`, `${at}.id`)
    seen.add(r.id)
    if (r.title !== undefined && (typeof r.title !== 'string' || r.title.length > 120)) throw invalid(`${at}.title must be text up to 120 characters`, `${at}.title`)
    const kinds = strList(r.kinds, `${at}.kinds`)
    for (const k of kinds ?? []) if (!(RULE_KINDS as readonly string[]).includes(k)) throw invalid(`${at}.kinds: "${k}" is not a task kind that is approved (${RULE_KINDS.join(', ')})`, `${at}.kinds`)
    const actions = strList(r.actions, `${at}.actions`) as RuleAction[] | undefined
    for (const k of actions ?? []) if (!(RULE_ACTIONS as readonly string[]).includes(k)) throw invalid(`${at}.actions: "${k}" is not one of ${RULE_ACTIONS.join(', ')}`, `${at}.actions`)
    const risk = strList(r.risk, `${at}.risk`) as Risk[] | undefined
    for (const k of risk ?? []) if (!(RISKS as readonly string[]).includes(k)) throw invalid(`${at}.risk: "${k}" is not one of ${RISKS.join(', ')}`, `${at}.risk`)
    let approvers: ApprovalRule['approvers']
    if (r.approvers !== undefined && r.approvers !== null) {
      if (!isObj(r.approvers)) throw invalid(`${at}.approvers must be { roles?, users? }`, `${at}.approvers`)
      for (const k of Object.keys(r.approvers)) if (!['roles', 'users'].includes(k)) throw invalid(`${at}.approvers: unknown field "${k}"`, `${at}.approvers.${k}`)
      const roles = strList(r.approvers.roles, `${at}.approvers.roles`), users = strList(r.approvers.users, `${at}.approvers.users`)
      if (roles || users) approvers = { ...(roles ? { roles } : {}), ...(users ? { users } : {}) }
    }
    const count = r.count === undefined || r.count === null ? 1 : r.count
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 5) throw invalid(`${at}.count must be a whole number from 1 to 5`, `${at}.count`)
    if (count === 1 && !approvers) throw invalid(`${at} changes nothing: ask for more than one approval (count) or name the approvers`, `${at}.count`)
    return { id: r.id, ...(r.title ? { title: String(r.title) } : {}), ...(kinds ? { kinds } : {}), ...(actions ? { actions } : {}), ...(strList(r.types, `${at}.types`) ? { types: strList(r.types, `${at}.types`) } : {}),
      ...(strList(r.datasets, `${at}.datasets`) ? { datasets: strList(r.datasets, `${at}.datasets`) } : {}), ...(risk ? { risk } : {}), ...(approvers ? { approvers } : {}), count }
  })
  const remind = body.remindAfterHours
  if (remind !== undefined && remind !== null && (typeof remind !== 'number' || !Number.isInteger(remind) || remind < 0 || remind > 24 * 30)) throw invalid('remindAfterHours must be a whole number of hours from 0 (never) to 720', 'remindAfterHours')
  return { rules, ...(typeof remind === 'number' ? { remindAfterHours: remind } : {}) }
}

/**
 * Saves the settings (or, dryRun, checks them and says which open tasks they would cover). Returns the settings and, for
 * a dry run, `affected`: the open tasks the rules cover now, by rule.
 */
export function saveApprovalSettings(app: App, access: Access, body: unknown, o: { dryRun: boolean; openTasks: () => { id: string; title: string; facts: TaskFacts[] }[] }) {
  const next = checkApprovalSettings(body)
  const affected = next.rules.map((r) => ({ rule: r.id, tasks: o.openTasks().filter((t) => t.facts.some((f) => matches(r, f))).slice(0, 20).map((t) => ({ id: t.id, title: t.title })) }))
  if (o.dryRun) return { dryRun: true, approvals: next, affected }
  const project = app.project(access.projectId)
  app.admin.updateProject(project.id, { settings: { approvals: (next.rules.length || next.remindAfterHours !== undefined ? next : null) as ApprovalSettings } })
  app.activity.record({ action: 'project.approval_rules_updated', projectId: project.id, actor: access, target: { type: 'project', id: project.id }, details: { rules: next.rules.map((r) => r.id), count: next.rules.length, remindAfterHours: next.remindAfterHours ?? null } })
  return { dryRun: false, approvals: approvalSettings(app, project.id), affected }
}

const PUBLISH_TOOL = /publish|release/i
const SCHEMA_TOOL = /schema|upsert_type|delete_type|field_member|rename_type|rename_field/i
const DESTROY_TOOL = /delete|purge|unpublish|discard|remove|revoke/i

/** TES-931: a draft review is approved (the change stays in the draft) or published, and each counts its own approvals. */
export type GatedDecision = 'approve' | 'publish'
const approvalKey = (taskId: string, decision: GatedDecision) => (decision === 'publish' ? `${taskId}#publish` : taskId)

/** What a rule looks at: the task's kind, action, document type, dataset and risk, for one decision on it. */
export function taskFacts(t: { kind: string; document?: { type?: string; dataset?: string }; details: Record<string, unknown> }, decision: GatedDecision = 'approve'): TaskFacts {
  const d = t.details
  const view = isObj(d.view) ? d.view as { kind?: string; type?: string } : null
  const args = isObj(d.args) ? d.args as Record<string, unknown> : null
  const tool = typeof d.tool === 'string' ? d.tool : ''
  const type = t.document?.type || (typeof view?.type === 'string' ? view.type : null) || (typeof args?.type === 'string' ? args.type : null) || null
  const dataset = t.document?.dataset || (typeof d.dataset === 'string' ? d.dataset : null) || (typeof args?.dataset === 'string' ? args.dataset : null) || null
  let action: RuleAction | null = null
  switch (t.kind) {
    case 'draft_review': action = decision === 'publish' ? 'publish' : 'content'; break
    case 'ai_proposal': action = view?.kind === 'schema' ? 'schema' : 'content'; break
    case 'ai_instruction': action = 'instruction'; break
    case 'automation_step': action = 'automation'; break
    case 'ai_call': case 'tool_call': action = SCHEMA_TOOL.test(tool) ? 'schema' : PUBLISH_TOOL.test(tool) ? 'publish' : 'call'; break
  }
  const risk: Risk = action === 'publish' || action === 'schema' || DESTROY_TOOL.test(tool) ? 'high' : action === 'instruction' ? 'low' : 'medium'
  return { kind: t.kind, action, type: type || null, dataset: dataset || null, risk }
}

/** The facts of every decision a rule can gate on a task. */
export const allFacts = (t: Parameters<typeof taskFacts>[0]): TaskFacts[] => (t.kind === 'draft_review' ? [taskFacts(t), taskFacts(t, 'publish')] : [taskFacts(t)])

/** Does the rule cover a task with these facts? */
export function matches(r: ApprovalRule, f: TaskFacts): boolean {
  if (!f.action) return false
  if (r.kinds?.length && !r.kinds.includes(f.kind)) return false
  if (r.actions?.length && !r.actions.includes(f.action)) return false
  if (r.types?.length && (!f.type || !r.types.includes(f.type))) return false
  if (r.datasets?.length && (!f.dataset || !r.datasets.includes(f.dataset))) return false
  if (r.risk?.length && !r.risk.includes(f.risk)) return false
  return true
}

/**
 * Do these assignees name the person in this project: their built-in role, their custom role (name or id), their user
 * id or their email? Shared with the approval step's emails (src/email/notices.ts approvers).
 */
export function namesPerson(app: App, projectId: string, user: Pick<User, 'id' | 'email'> & { role?: string }, assignees: { roles?: string[]; users?: string[] }): boolean {
  const users = new Set((assignees.users ?? []).map((x) => x.toLowerCase()))
  if (users.has(user.id.toLowerCase()) || users.has(user.email.toLowerCase())) return true
  const roles = new Set(assignees.roles ?? [])
  if (!roles.size) return false
  const full = app.admin.userById(user.id)
  const access = full ? app.identity.userAccess(projectId, full) : null
  const role = user.role ?? access?.role
  if (role && roles.has(role)) return true
  const custom = access?.customRole
  return !!custom && (roles.has(custom.name) || roles.has(custom.id))
}

const isPerson = (a: Access) => a.principal.kind === 'user' && !a.principal.agent && !a.principal.seeAs
const personId = (a: Access) => (a.principal.kind === 'user' ? a.principal.user.id : null)

/** The approvals a task collected so far. */
export function approvalsOf(app: App, projectId: string, taskId: string): { userId: string; at: string; comment: string | null }[] {
  return (stmt(app.admin.db, 'SELECT user_id, created_at, comment FROM task_approvals WHERE project_id = ? AND task_id = ? ORDER BY created_at, user_id').all(projectId, taskId) as { user_id: string; created_at: string; comment: string | null }[])
    .map((r) => ({ userId: r.user_id, at: r.created_at, comment: r.comment }))
}

const words = (a: NonNullable<ApprovalRule['approvers']>, app: App) => [...(a.roles ?? []), ...(a.users ?? []).map((u) => app.admin.userById(u)?.name || u)].join(', ')

/**
 * The rule state of a task for a viewer, or null when no rule covers it. `rules` lets a list reuse one read of the
 * settings for many tasks.
 */
export function approvalOf(app: App, access: Access, task: { id: string; kind: string; status: string; document?: { type?: string; dataset?: string }; details: Record<string, unknown> }, rules = approvalSettings(app, access.projectId).rules, decision: GatedDecision = 'approve'): TaskApproval | null {
  if (!rules.length || task.status !== 'open') return null
  const facts = taskFacts(task, decision)
  const hit = rules.filter((r) => matches(r, facts))
  if (!hit.length) return null
  const need = Math.max(...hit.map((r) => r.count ?? 1))
  const by = approvalsOf(app, access.projectId, approvalKey(task.id, decision)).map((x) => ({ id: x.userId, name: app.admin.userById(x.userId)?.name || 'A member', at: x.at }))
  const named = hit.filter((r) => r.approvers)
  const me = personId(access)
  let reason: TaskApproval['reason']
  if (!isPerson(access) || !me) reason = 'not_a_person'
  else if (by.some((x) => x.id === me)) reason = 'already_approved'
  else {
    const user = app.admin.userById(me)
    if (!user || !named.every((r) => namesPerson(app, access.projectId, { id: user.id, email: user.email, ...(access.role ? { role: access.role } : {}) }, r.approvers!))) reason = 'not_an_approver'
  }
  return { need, by, rules: hit.map((r) => r.id), approvers: named.length ? named.map((r) => words(r.approvers!, app)).join('; ') : null, mayApprove: !reason, ...(reason ? { reason } : {}) }
}

/**
 * The gate of an approval (decideTask, before the decision runs). Returns 'decide' when this approval completes what the
 * rules ask (or no rule covers the task), 'recorded' when it was stored and more are needed. Throws when the caller may
 * not approve. `dryRun` checks without storing.
 */
export function approvalGate(app: App, access: Access, task: Parameters<typeof approvalOf>[2], comment: string | null, dryRun = false, decision: GatedDecision = 'approve'): { outcome: 'decide' | 'recorded'; approval: TaskApproval | null } {
  const a = approvalOf(app, access, task, undefined, decision)
  if (!a) return { outcome: 'decide', approval: null }
  if (a.reason === 'not_a_person') throw new SepareError(403, 'human_required', 'An approval rule covers this task: only people signed in to the Studio approve it', { details: { rules: a.rules }, hint: 'Ask a person to approve it in the Studio (Inbox › Needs you); agents and API tokens never count as approvers' })
  if (a.reason === 'already_approved') throw new SepareError(409, 'already_approved', `You approved this task already: it needs ${a.need - a.by.length} more approval${a.need - a.by.length === 1 ? '' : 's'} from other people`, { details: { need: a.need, have: a.by.length, rules: a.rules }, hint: 'Ask another approver; the Inbox shows who approved' })
  if (a.reason === 'not_an_approver') throw new SepareError(403, 'approval_rule_forbids', `An approval rule asks for ${a.approvers ?? 'other people'} to approve this task`, { details: { rules: a.rules, approvers: a.approvers }, hint: 'Ask one of the approvers the rule names; a project admin changes the rules in Settings › Approval rules (update_settings { section: "approvals" })' })
  if (a.by.length + 1 >= a.need) return { outcome: 'decide', approval: a }
  if (!dryRun) {
    const me = personId(access)!
    const inserted = stmt(app.admin.db, 'INSERT INTO task_approvals (project_id, task_id, user_id, rule_id, comment, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(access.projectId, approvalKey(task.id, decision), me, a.rules[0], comment ? comment.slice(0, 500) : null, nowIso())
    if (!Number(inserted.changes)) throw new SepareError(409, 'already_approved', 'You approved this task already', { hint: 'Ask another approver' })
  }
  return { outcome: 'recorded', approval: approvalOf(app, access, task, undefined, decision) ?? a }
}

/** Forget a task's approvals (it was decided, rejected or closed). */
export function clearApprovals(app: App, projectId: string, taskId: string): void {
  stmt(app.admin.db, 'DELETE FROM task_approvals WHERE project_id = ? AND task_id IN (?, ?)').run(projectId, taskId, approvalKey(taskId, 'publish'))
}
