// TES-771, TES-890: the one approval policy: "this action needs N approvals from X". Every place that makes something wait
// or says who may let it through uses the rule type and the evaluator of this module:
//
//   - approval rules, set by people at three levels: the server, the organization, the project. The rules of every level
//     hold together (rulesAt), so a lower level only adds to what the level above asks. The one exception (TES-584): a
//     review rule the level above only recommends may be replaced or switched off below;
//   - an agent's own policy (`requireApproval`, src/mcp/policy.ts) and the approval tier of the agent boundaries
//     (src/auth/agent-boundaries.ts) are rules too: "this agent's call waits for one person" (holdingRules). The
//     boundaries are a constant of the code: no stored rule switches them off.
//
// Two questions, two functions:
//
//   holdingRules    does this call of this actor wait at all? An agent's call waits when its policy, a boundary or a rule
//                   with `hold` covers it. The actor is an input: what a person does is not held. What a person publishes
//                   under a rule with `review` needs a review of the document instead (src/inbox/document-reviews.ts).
//   approvalGate    may this person let the waiting task through, and is their approval the last one it needs?
//     - a person outside a matching rule's approvers is refused (403 approval_rule_forbids);
//     - while the rules ask for more people than have approved, an approval is recorded and the task stays open ("1 of 2
//       approvals"); the last approval decides it; the same person counts once (409 already_approved);
//     - an approval counts for what its giver saw: a draft or a proposed instruction that changes forgets its approvals
//       (clearApprovals), a held call keeps its arguments. It counts while its giver may still approve;
//     - a rejection by anyone who may decide closes the task at once and forgets the approvals;
//     - agents and API tokens never count as approvers: a task a rule covers needs people.
//
// Changing the rules never lets a waiting task through by itself: a person still decides it.
// Stored in the project's settings (`settings.approvals`), the organization's (`settings.approvals`) and the server's
// (instance setting `approvals`). Routes: src/server/routes/approvals.ts. Docs: docs/guides/approvals.md.
import type { App } from '../server/context.ts'
import { ROLE_PERMISSIONS, type Access, type Principal } from '../auth/permissions.ts'
import type { AgentPolicy, User } from '../store/types.ts'
import { readAgain } from '../auth/sso/reach.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { decide } from '../mcp/policy.ts'
import { callTargets, type CallTargets } from './call-targets.ts'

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
  /** Agents' calls the rule covers wait for a person, whatever the agent's own policy says. Without it the rule says who approves what waits anyway. */
  hold?: boolean
  /** TES-584: what the rule covers goes live only with a review: its approvers approve the draft, whoever publishes it. */
  review?: boolean
  /** TES-973: a review rule also holds unpublishing and deleting a published document (default false). */
  takedown?: boolean
  /** false: not even an administrator of the project publishes without the approval (a review rule; default true). */
  exception?: boolean
  /** A review rule of the server or an organization: `recommended` rules may be replaced or switched off below (default `required`). */
  enforcement?: Enforcement
  /** The recommended rule of a level above that this rule stands in for ("instance:<id>", "organization:<id>"). */
  replaces?: string
}
export type Enforcement = 'required' | 'recommended'
export type RuleLevel = 'instance' | 'organization' | 'project'
export interface LevelRule extends ApprovalRule { level: RuleLevel }
/** Where something waits: in a project, or outside every project at an organization or at the server. */
export type RulePlace = { scope: 'project'; projectId: string } | { scope: 'organization'; organizationId: string } | { scope: 'instance' }
export interface ApprovalSettings {
  rules: ApprovalRule[]
  /** Remind the people a Needs you item waits for after this many hours (0: never; default 24). */
  remindAfterHours?: number
  /** TES-584: recommended review rules of the levels above that this level switched off ("instance:<id>", "organization:<id>"). */
  off?: string[]
}
/** A rule from a level above, as the level below sees it: still holding, switched off, or replaced by a rule of its own. */
export interface InheritedRule extends LevelRule { state: 'on' | 'off' | 'replaced' }
export const DEFAULT_REMIND_AFTER_HOURS = 24
export const MAX_RULES = 50

/**
 * What a rule looks at in a task or a call. A call has every action it counts as (run_document_actions that publishes is
 * a call and publishing). `anyType`: a call that changes content of a type nobody can tell from it: a rule for any type covers it (and, when it does not say its dataset either, one for any dataset).
 */
export interface TaskFacts { kind: string; actions: RuleAction[]; risks: Risk[]; types: string[]; dataset: string | null; anyType?: boolean; /** The schema, which every dataset shares. */ anyDataset?: boolean; /** TES-973: a published document is unpublished or deleted: a review rule covers it only with `takedown`. */ takedown?: boolean }
/** The rule state of an open task for one viewer. */
export interface TaskApproval {
  /** Approvals needed in all. */
  need: number
  /** People who approved so far (oldest first). */
  by: { id: string; name: string; at: string }[]
  /** The ids of the rules that cover the task (a rule of the organization or the server: "organization:<id>", "instance:<id>"). */
  rules: string[]
  /** Who may approve, in words ("Owner, Legal or ana@example.com"); null: whoever may decide the task. */
  approvers: string | null
  /** May the viewer give one of the approvals still needed (a person, an approver of every rule, not yet approved)? */
  mayApprove: boolean
  /** Why not, when not. */
  reason?: 'not_a_person' | 'not_an_approver' | 'already_approved' | 'author'
}

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/

const INSTANCE_KEY = 'approvals'
const settingsOf = (s: ApprovalSettings | null | undefined): ApprovalSettings => ({ rules: Array.isArray(s?.rules) ? s!.rules : [], ...(typeof s?.remindAfterHours === 'number' ? { remindAfterHours: s.remindAfterHours } : {}), ...(Array.isArray(s?.off) && s!.off.length ? { off: s!.off } : {}) })
/** The approval settings one level sets itself (no rules when unset). */
export function approvalSettings(app: App, home: RulePlace): ApprovalSettings {
  return settingsOf(home.scope === 'project' ? app.admin.project(home.projectId)?.settings.approvals
    : home.scope === 'organization' ? app.identity.orgs.get(home.organizationId)?.settings.approvals
    : app.admin.settings.get<ApprovalSettings>(INSTANCE_KEY))
}
export const projectPlace = (projectId: string): RulePlace => ({ scope: 'project', projectId })
const organizationOf = (app: App, place: RulePlace): string | null => (place.scope === 'project' ? app.admin.project(place.projectId)?.organizationId ?? null : place.scope === 'organization' ? place.organizationId : null)
/** The levels that hold at a place, the server first. */
const levelsOf = (app: App, place: RulePlace): RulePlace[] => {
  const oid = organizationOf(app, place)
  return [{ scope: 'instance' }, ...(oid ? [{ scope: 'organization' as const, organizationId: oid }] : []), ...(place.scope === 'project' ? [place] : [])]
}
const stands = (r: LevelRule, s: ApprovalSettings) => (r.enforcement !== 'recommended' ? 'on' : s.rules.some((x) => x.replaces === ruleKey(r)) ? 'replaced' : s.off?.includes(ruleKey(r)) ? 'off' : 'on')
/**
 * Every rule that holds at a place, each with the level that set it: the server's, the organization's and (in a project)
 * the project's. The one place where the levels are combined. A rule is required: a level below never changes or drops
 * it. A recommended review rule holds until a level below replaces it or switches it off.
 */
export function rulesAt(app: App, place: RulePlace): LevelRule[] {
  let out: LevelRule[] = []
  for (const home of levelsOf(app, place)) {
    const own = approvalSettings(app, home)
    out = [...out.filter((r) => stands(r, own) === 'on'), ...own.rules.map((r) => ({ ...r, level: home.scope }))]
  }
  return out
}
/** The rules a level takes over from the levels above it, with what the level did with each. */
export function inheritedRules(app: App, home: RulePlace): InheritedRule[] {
  const own = approvalSettings(app, home)
  return rulesAbove(app, home).map((r) => ({ ...r, state: stands(r, own) }))
}
function rulesAbove(app: App, home: RulePlace): LevelRule[] {
  if (home.scope === 'instance') return []
  const oid = home.scope === 'project' ? organizationOf(app, home) : null
  return rulesAt(app, oid ? { scope: 'organization', organizationId: oid } : { scope: 'instance' })
}
export const ruleKey = (r: LevelRule) => (r.level === 'project' ? r.id : `${r.level}:${r.id}`)
export const remindAfterHours = (app: App, projectId: string): number => approvalSettings(app, projectPlace(projectId)).remindAfterHours ?? DEFAULT_REMIND_AFTER_HOURS

const strList = (v: unknown, field: string, max = 50): string[] | undefined => {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim() || x.length > 200) || v.length > max) throw invalid(`${field} must be a list of up to ${max} names`, field)
  // "*" would be a name that nothing has: a rule that covers nothing while its author thinks it covers everything.
  if (v.some((x) => String(x).trim() === '*')) throw invalid(`${field} takes names, not "*": leave ${field.split('.').pop()} out to cover every one`, field)
  return v.length ? [...new Set(v.map((x) => String(x).trim()))] : undefined
}
const invalid = (message: string, field: string) => new SepareError(400, 'invalid_approval_rules', message, { details: { field },
  hint: 'Send { "rules": [{ "id": "two-for-publish", "actions": ["publish", "schema"], "count": 2 }, { "id": "legal", "types": ["post"], "datasets": ["production"], "approvers": { "roles": ["legal"] } }], "remindAfterHours": 24 }' })

/** The roles outside projects a rule may name: they exist at every level and no project admin can create or assign them. */
export const INSTANCE_ADMIN = 'instance:admin'
export const ORGANIZATION_ADMINISTRATOR = 'organization:administrator'
const LEVEL_ROLES = [INSTANCE_ADMIN, ORGANIZATION_ADMINISTRATOR]

/**
 * Checks and normalizes the settings of a level (throws 400 invalid_approval_rules). Above the project a rule names
 * people, the two administrator roles, the built-in project roles, or an organization's custom roles by id: never a name
 * a project could give to a role of its own.
 */
export function checkApprovalSettings(app: App, home: RulePlace, body: unknown): ApprovalSettings {
  if (!isObj(body)) throw invalid('The body must be an object with rules', 'rules')
  if (home.scope !== 'project' && body.remindAfterHours !== undefined && body.remindAfterHours !== null) throw invalid('remindAfterHours is a setting of a project', 'remindAfterHours')
  for (const k of Object.keys(body)) if (!['rules', 'remindAfterHours', 'off', 'dryRun'].includes(k)) throw invalid(`Unknown field "${k}"`, k)
  const raw = body.rules ?? []
  if (!Array.isArray(raw) || raw.length > MAX_RULES) throw invalid(`rules must be a list of up to ${MAX_RULES} rules`, 'rules')
  const above = new Map(rulesAbove(app, home).map((r) => [ruleKey(r), r]))
  const seen = new Set<string>()
  const rules = raw.map((r, i): ApprovalRule => {
    const at = `rules[${i}]`
    if (!isObj(r)) throw invalid(`${at} must be an object`, at)
    for (const k of Object.keys(r)) if (!['id', 'title', 'kinds', 'actions', 'types', 'datasets', 'risk', 'approvers', 'count', 'hold', 'review', 'takedown', 'exception', 'enforcement', 'replaces'].includes(k)) throw invalid(`${at}: unknown field "${k}"`, `${at}.${k}`)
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
      if (home.scope !== 'project') for (const x of roles ?? []) if (!rolesNamed(app, home).has(x)) throw invalid(`${at}.approvers.roles: "${x}" is not a role this level can name (${[...rolesNamed(app, home)].join(', ')})`, `${at}.approvers.roles`)
      if (roles || users) approvers = { ...(roles ? { roles } : {}), ...(users ? { users } : {}) }
    }
    const count = r.count === undefined || r.count === null ? 1 : r.count
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 5) throw invalid(`${at}.count must be a whole number from 1 to 5`, `${at}.count`)
    if (r.hold !== undefined && typeof r.hold !== 'boolean') throw invalid(`${at}.hold must be true or false`, `${at}.hold`)
    for (const k of ['review', 'takedown', 'exception'] as const) if (r[k] !== undefined && typeof r[k] !== 'boolean') throw invalid(`${at}.${k} must be true or false`, `${at}.${k}`)
    const review = r.review === true
    if (review && (kinds || (actions && !actions.includes('publish')) || (risk && !risk.includes('high')))) throw invalid(`${at}: a rule with review covers publishing: leave out kinds, and include "publish" in actions (and "high" in risk) when it lists any`, `${at}.review`)
    if (r.takedown === true && !review) throw invalid(`${at}.takedown belongs to a rule with review: true`, `${at}.takedown`)
    if (r.exception !== undefined && !review) throw invalid(`${at}.exception belongs to a rule with review: true`, `${at}.exception`)
    if (r.enforcement !== undefined && r.enforcement !== 'required' && r.enforcement !== 'recommended') throw invalid(`${at}.enforcement must be "required" or "recommended"`, `${at}.enforcement`)
    if (r.enforcement === 'recommended' && (home.scope === 'project' || !review || r.hold === true)) {
      throw invalid(`${at}: only a review rule of the server or an organization is recommended; a rule that makes agents' calls wait (hold) is always required`, `${at}.enforcement`)
    }
    const replaces = r.replaces === undefined || r.replaces === null ? undefined : r.replaces
    if (replaces !== undefined) {
      if (typeof replaces !== 'string' || !review) throw invalid(`${at}.replaces names the recommended review rule this review rule stands in for`, `${at}.replaces`)
      assertRecommended(above, replaces, `${at}.replaces`)
    }
    if (count === 1 && !approvers && r.hold !== true && !review) throw invalid(`${at} changes nothing: ask for more than one approval (count), name the approvers, make agents' calls wait (hold), or ask for a review of what people publish (review)`, `${at}.count`)
    return { id: r.id, ...(r.title ? { title: String(r.title) } : {}), ...(kinds ? { kinds } : {}), ...(actions ? { actions } : {}), ...(strList(r.types, `${at}.types`) ? { types: strList(r.types, `${at}.types`) } : {}),
      ...(strList(r.datasets, `${at}.datasets`) ? { datasets: strList(r.datasets, `${at}.datasets`) } : {}), ...(risk ? { risk } : {}), ...(approvers ? { approvers } : {}), count, ...(r.hold === true ? { hold: true } : {}),
      ...(review ? { review: true } : {}), ...(r.takedown === true ? { takedown: true } : {}), ...(r.exception === false ? { exception: false } : {}), ...(r.enforcement === 'recommended' ? { enforcement: 'recommended' } : {}), ...(replaces && above.has(replaces as string) ? { replaces: replaces as string } : {}) }
  })
  const remind = body.remindAfterHours
  if (remind !== undefined && remind !== null && (typeof remind !== 'number' || !Number.isInteger(remind) || remind < 0 || remind > 24 * 30)) throw invalid('remindAfterHours must be a whole number of hours from 0 (never) to 720', 'remindAfterHours')
  const off = (strList(body.off, 'off') ?? []).filter((k) => { assertRecommended(above, k, 'off'); return above.has(k) })
  return { rules, ...(typeof remind === 'number' ? { remindAfterHours: remind } : {}), ...(off.length ? { off } : {}) }
}

/** A level below changes only what is recommended. A rule that is gone meanwhile is left out of what is saved. */
function assertRecommended(above: Map<string, LevelRule>, key: string, field: string) {
  const r = above.get(key)
  if (r && r.enforcement !== 'recommended') throw invalid(`${field}: the rule "${key}" is required: it cannot be replaced or switched off here`, field)
}

const rolesNamed = (app: App, home: RulePlace): Set<string> => new Set([...LEVEL_ROLES, ...Object.keys(ROLE_PERMISSIONS),
  ...(home.scope === 'organization' ? app.identity.store.orgRoles(home.organizationId).map((r) => r.id) : [])])

/**
 * Saves a level's settings (or, dryRun, checks them and says which open tasks they would cover). Returns the settings
 * and `affected`: the open tasks the rules cover now, by rule.
 */
export function saveApprovalSettings(app: App, actor: Access | Principal, home: RulePlace, body: unknown, o: { dryRun: boolean; openTasks: () => { id: string; title: string; facts: TaskFacts[] }[] }) {
  const next = checkApprovalSettings(app, home, body)
  const open = o.openTasks()
  const affected = next.rules.map((r) => ({ rule: r.id, tasks: open.filter((t) => t.facts.some((f) => matches(r, f))).slice(0, 20).map((t) => ({ id: t.id, title: t.title })) }))
  if (o.dryRun) return { dryRun: true, approvals: next, affected }
  const value = next.rules.length || next.remindAfterHours !== undefined || next.off ? next : null
  const details = { rules: next.rules.map((r) => r.id), count: next.rules.length, ...(next.off ? { off: next.off } : {}) }
  if (home.scope === 'project') {
    const project = app.project(home.projectId)
    app.admin.updateProject(project.id, { settings: { approvals: value as ApprovalSettings } })
    app.activity.record({ action: 'project.approval_rules_updated', projectId: project.id, actor, target: { type: 'project', id: project.id }, details: { ...details, remindAfterHours: next.remindAfterHours ?? null } })
  } else if (home.scope === 'organization') {
    const { approvals: _old, ...settings } = app.identity.orgs.get(home.organizationId)!.settings
    app.identity.orgs.update(home.organizationId, { settings: { ...settings, ...(value ? { approvals: value } : {}) } })
    app.activity.record({ action: 'organization.approval_rules_updated', projectId: null, organizationId: home.organizationId, actor, target: { type: 'organization', id: home.organizationId }, details })
  } else {
    app.admin.settings.set(INSTANCE_KEY, next)
    app.activity.record({ action: 'instance.approval_rules_updated', projectId: null, actor, target: { type: 'instance' }, details })
  }
  return { dryRun: false, approvals: approvalSettings(app, home), affected }
}

const PUBLISH_TOOL = /publish|release/i
const SCHEMA_TOOL = /schema|upsert_type|delete_type|field_member|rename_type|rename_field/i
const DESTROY_TOOL = /delete|purge|unpublish|discard|remove|revoke/i

/** TES-931: a draft review is approved (the change stays in the draft) or published, and each counts its own approvals. */
export type GatedDecision = 'approve' | 'publish'
const approvalKey = (taskId: string, decision: GatedDecision) => (decision === 'publish' ? `${taskId}#publish` : taskId)

/** The facts of an agent's call: from its tool's name, the policy groups its arguments put it in, and what it acts on. */
export function callFactsOf(kind: 'tool_call' | 'ai_call', tool: string, groups: readonly string[], on: CallTargets): TaskFacts {
  const named: RuleAction = SCHEMA_TOOL.test(tool) ? 'schema' : PUBLISH_TOOL.test(tool) ? 'publish' : 'call'
  const actions = new Set<RuleAction>([named, ...(groups.includes('schema') ? ['schema' as const] : []), ...(groups.includes('content.publish') ? ['publish' as const] : [])])
  const risks = new Set<Risk>([named !== 'call' || DESTROY_TOOL.test(tool) ? 'high' : 'medium', ...(actions.has('publish') || actions.has('schema') ? ['high' as const] : [])])
  return { kind, actions: [...actions], risks: [...risks], ...on }
}

/** What the rules look at in a held call, kept in its task's details: the policy groups and what it acts on. */
export interface CallRuleFacts extends CallTargets { groups: string[] }
export const callRuleFacts = (app: App, projectId: string | null, tool: string, groups: string[], args: Record<string, unknown>): CallRuleFacts => ({ groups, ...callTargets(app, projectId, tool, groups, args) })

/** TES-584: the task kind of a document review (src/agent/publish-review.ts). */
export const PUBLISH_REVIEW = 'publish_review'
/** What a rule looks at when a document goes live. */
export const publishFacts = (type: string, dataset: string): TaskFacts => ({ kind: PUBLISH_REVIEW, actions: ['publish'], risks: ['high'], types: [type], dataset })
/** TES-973: and when a published document is unpublished or deleted: the same rules, the review rules only with `takedown`. */
export const takedownFacts = (type: string, dataset: string): TaskFacts => ({ ...publishFacts(type, dataset), takedown: true })

/** What a rule looks at: the task's kind, actions, document type, dataset and risk, for one decision on it. */
export function taskFacts(t: { kind: string; document?: { type?: string; dataset?: string }; details: Record<string, unknown> }, decision: GatedDecision = 'approve'): TaskFacts {
  const d = t.details
  const view = isObj(d.view) ? d.view as { kind?: string; type?: string } : null
  const type = t.document?.type || (typeof view?.type === 'string' ? view.type : null) || null
  const dataset = t.document?.dataset || (typeof d.dataset === 'string' ? d.dataset : null) || null
  // A held call's task carries what the rules look at (`rules`: callRuleFacts); a reader who may not see it gets the strict reading.
  if (t.kind === 'ai_call' || t.kind === 'tool_call') {
    const known = isObj(d.rules) ? d.rules as unknown as CallRuleFacts : null
    return callFactsOf(t.kind, typeof d.tool === 'string' ? d.tool : '', known?.groups ?? [], known ?? { types: [], anyType: true, dataset })
  }
  const action: RuleAction | null = t.kind === 'draft_review' ? (decision === 'publish' ? 'publish' : 'content')
    : t.kind === PUBLISH_REVIEW ? 'publish'
    : t.kind === 'ai_proposal' ? (view?.kind === 'schema' ? 'schema' : 'content')
    : t.kind === 'ai_instruction' ? 'instruction' : t.kind === 'automation_step' ? 'automation' : null
  return { kind: t.kind, actions: action ? [action] : [], risks: [action === 'publish' || action === 'schema' ? 'high' : action === 'instruction' ? 'low' : 'medium'], types: type ? [type] : [], dataset,
    ...(t.kind === PUBLISH_REVIEW && (d.action === 'unpublish' || d.action === 'delete') ? { takedown: true } : {}) }
}

/** The facts of every decision a rule can gate on a task. */
export const allFacts = (t: Parameters<typeof taskFacts>[0]): TaskFacts[] => (t.kind === 'draft_review' ? [taskFacts(t), taskFacts(t, 'publish')] : [taskFacts(t)])

/** Does the rule cover a task or a call with these facts? */
export function matches(r: ApprovalRule, f: TaskFacts): boolean {
  if (!f.actions.length) return false
  if (f.takedown && r.review && !r.takedown) return false
  if (r.kinds?.length && !r.kinds.includes(f.kind)) return false
  if (r.actions?.length && !f.actions.some((a) => r.actions!.includes(a))) return false
  if (r.types?.length && !f.anyType && !f.types.some((x) => r.types!.includes(x))) return false
  if (r.datasets?.length && !f.anyDataset && !(f.dataset ? r.datasets.includes(f.dataset) : f.anyType)) return false
  if (r.risk?.length && !f.risks.some((x) => r.risk!.includes(x))) return false
  return true
}

// ------------------------------------------------------------------------------------------------ does it wait?

/** Who acts. Only agents' calls are held; what people publish needs a review (src/inbox/document-reviews.ts). */
export type Actor = 'agent' | 'person'
/** Why a call waits: its boundary, the agent's own policy, or a stored rule. */
export type HoldReason = { by: 'boundary' } | { by: 'policy' } | { by: 'rule'; rule: string }
/** An agent's call as the evaluator sees it: the policy facts of its tool with these arguments (policyTool). */
export interface HeldCall { name: string; group: string; readOnly: boolean; also?: string[]; args?: Record<string, unknown> }

/**
 * Why this call of this actor waits for a person; empty: it runs. A boundary, the agent's policy and the rules of every
 * level each add a reason, and none removes another's. Reading and orientation tools are held by a policy only.
 */
export function holdingRules(app: App | undefined, place: RulePlace | null, actor: Actor, call: HeldCall, o: { boundary: boolean; policy?: AgentPolicy | null; kind?: 'tool_call' | 'ai_call' }): HoldReason[] {
  if (actor === 'person') return []
  const out: HoldReason[] = []
  if (o.boundary) out.push({ by: 'boundary' })
  if (decide(o.policy, call).approval) out.push({ by: 'policy' })
  if (app && place && !call.readOnly && call.group !== 'context') {
    const rules = rulesAt(app, place).filter((r) => r.hold)
    const groups = [call.group, ...(call.also ?? [])]
    const facts = rules.length ? callFactsOf(o.kind ?? 'tool_call', call.name, groups, callTargets(app, place.scope === 'project' ? place.projectId : null, call.name, groups, call.args ?? {})) : null
    if (facts) for (const r of rules) if (matches(r, facts)) out.push({ by: 'rule', rule: ruleKey(r) })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ who lets it through?

/**
 * Do these assignees name the person in this project: their built-in role, their custom role (name or id), their user
 * id or their email? Shared with the approval step's emails (src/email/notices.ts approvers).
 */
export function namesPerson(app: App, projectId: string, user: Pick<User, 'id' | 'email'> & { role?: string }, assignees: { roles?: string[]; users?: string[] }): boolean {
  const users = new Set((assignees.users ?? []).map((x) => x.toLowerCase()))
  if (users.has(user.id.toLowerCase()) || users.has(user.email.toLowerCase())) return true
  const roles = new Set(assignees.roles ?? [])
  if (!roles.size) return false
  const full = readAgain(app, user) // TES-582: with the limit of the session that asks
  const access = full ? app.identity.userAccess(projectId, full) : null
  const role = user.role ?? access?.role
  if (role && roles.has(role)) return true
  const custom = access?.customRole
  return !!custom && (roles.has(custom.name) || roles.has(custom.id))
}

/**
 * Does a rule's approver list name this person at the place? A project's rule names roles as namesPerson does. A rule of
 * the organization or the server knows the administrator roles, the built-in role the person has in the project, and an
 * organization's custom role by its id only (a project's own role never counts).
 */
function approves(app: App, place: RulePlace, r: LevelRule, user: User): boolean {
  const named = r.approvers
  if (!named) return true
  if (r.level === 'project') return place.scope === 'project' && namesPerson(app, place.projectId, user, named)
  const users = new Set((named.users ?? []).map((x) => x.toLowerCase()))
  if (users.has(user.id.toLowerCase()) || users.has(user.email.toLowerCase())) return true
  const roles = new Set(named.roles ?? [])
  if (roles.has(INSTANCE_ADMIN) && user.isInstanceAdmin) return true
  const oid = organizationOf(app, place)
  if (oid && roles.has(ORGANIZATION_ADMINISTRATOR) && app.identity.orgs.role(oid, user.id) === 'administrator') return true
  if (place.scope !== 'project') return false
  const access = app.identity.userAccess(place.projectId, user)
  if (!access) return false
  return access.customRole ? access.customRole.source === 'organization' && roles.has(access.customRole.id) : !!access.role && roles.has(access.role)
}

/** The people among `users` whom every rule covering the task names, and how many approvals it needs. */
export function approversAmong(app: App, place: RulePlace, facts: TaskFacts, users: User[]): { people: User[]; need: number; rules: string[] } {
  const hit = rulesAt(app, place).filter((r) => matches(r, facts))
  return { people: users.filter((u) => hit.every((r) => approves(app, place, r, u))), need: Math.max(1, ...hit.map((r) => r.count ?? 1)), rules: hit.map(ruleKey) }
}

/** The person behind a principal when they decide themselves: not an agent of theirs, not a "see as" session. */
export const decider = (p: Principal): User | null => (p.kind === 'user' && !p.agent && !p.seeAs ? p.user : null)

type RuledTask = { id: string; kind: string; status: string; document?: { type?: string; dataset?: string }; details: Record<string, unknown> }
interface Vote { userId: string; at: string }
/** Held calls outside projects keep their approvals with the request; a project's tasks in task_approvals. */
const requestId = (taskId: string) => taskId.replace(/^call:/, '')
function votesOf(app: App, place: RulePlace, taskId: string, decision: GatedDecision): Vote[] {
  const rows = place.scope === 'project'
    ? stmt(app.admin.db, 'SELECT user_id, created_at FROM task_approvals WHERE project_id = ? AND task_id = ? ORDER BY created_at, user_id').all(place.projectId, approvalKey(taskId, decision))
    : stmt(app.admin.db, 'SELECT user_id, created_at FROM agent_call_approvals WHERE approval_id = ? ORDER BY created_at, user_id').all(requestId(taskId))
  return (rows as { user_id: string; created_at: string }[]).map((r) => ({ userId: r.user_id, at: r.created_at }))
}
function vote(app: App, place: RulePlace, task: RuledTask, decision: GatedDecision, userId: string, rule: string, comment: string | null): void {
  const row = [userId, rule, comment ? comment.slice(0, 500) : null, nowIso()]
  if (place.scope === 'project') stmt(app.admin.db, 'INSERT INTO task_approvals (project_id, task_id, user_id, rule_id, comment, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING').run(place.projectId, approvalKey(task.id, decision), ...row)
  else stmt(app.admin.db, 'INSERT INTO agent_call_approvals (approval_id, user_id, rule_id, comment, created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING').run(requestId(task.id), ...row)
}

const orgRoleNames = (app: App, place: RulePlace) => { const oid = organizationOf(app, place); return new Map(oid ? app.identity.store.orgRoles(oid).map((r) => [r.id, r.name] as const) : []) }
const words = (a: NonNullable<ApprovalRule['approvers']>, app: App, orgRoles: Map<string, string>) => [
  ...(a.roles ?? []).map((r) => (r === INSTANCE_ADMIN ? 'instance admins' : r === ORGANIZATION_ADMINISTRATOR ? 'organization administrators' : orgRoles.get(r) ?? r)),
  ...(a.users ?? []).map((u) => app.admin.userById(u)?.name || u)].join(', ')

export interface ApprovalOptions {
  /** One read of the rules for many tasks of a list. */
  rules?: LevelRule[]
  decision?: GatedDecision
  /** May this person still decide the task themselves? An approval of someone who may not any more does not count. */
  mayStill?: (user: User) => boolean
  /** TES-584: the people who made the change: they do not approve it. */
  authors?: ReadonlySet<string>
}

/** The rule state of a waiting task for a viewer (`me`: null for agents and tokens), or null when no rule covers it. */
export function approvalOf(app: App, place: RulePlace, me: User | null, task: RuledTask, o: ApprovalOptions = {}): TaskApproval | null {
  if (task.status !== 'open') return null
  const facts = taskFacts(task, o.decision)
  const hit = (o.rules ?? rulesAt(app, place)).filter((r) => matches(r, facts))
  if (!hit.length) return null
  const need = Math.max(...hit.map((r) => r.count ?? 1))
  const named = hit.filter((r) => r.approvers)
  const allowed = (u: User) => named.every((r) => approves(app, place, r, u))
  const by = votesOf(app, place, task.id, o.decision ?? 'approve').flatMap((v) => {
    const u = app.admin.userById(v.userId)
    return u && u.status === 'active' && allowed(u) && !o.authors?.has(u.id) && (o.mayStill?.(u) ?? true) ? [{ id: u.id, name: u.name || 'A member', at: v.at }] : []
  })
  // With enough approvals already (the rules ask for fewer now, or two people approved at once) anyone allowed completes it.
  const reason: TaskApproval['reason'] = !me ? 'not_a_person' : !allowed(me) ? 'not_an_approver' : o.authors?.has(me.id) ? 'author' : by.length < need && by.some((x) => x.id === me.id) ? 'already_approved' : undefined
  return { need, by, rules: hit.map(ruleKey), approvers: approversInWords(app, place, hit), mayApprove: !reason, ...(reason ? { reason } : {}) }
}

/**
 * The gate of an approval (before the decision runs). Returns 'decide' when this approval completes what the rules ask
 * (or no rule covers the task), 'recorded' when it was stored and more are needed. Throws when the caller may not
 * approve. `dryRun` checks without storing.
 */
export function approvalGate(app: App, place: RulePlace, me: User | null, task: RuledTask, comment: string | null, o: ApprovalOptions & { dryRun?: boolean } = {}): { outcome: 'decide' | 'recorded'; approval: TaskApproval | null } {
  const a = approvalOf(app, place, me, task, o)
  if (!a) return { outcome: 'decide', approval: null }
  if (!me || a.reason === 'not_a_person') throw new SepareError(403, 'human_required', 'An approval rule covers this task: only people signed in to the Studio approve it', { details: { rules: a.rules }, hint: 'Ask a person to approve it in the Studio (Inbox › Needs you); agents and API tokens never count as approvers' })
  if (a.reason === 'already_approved') throw new SepareError(409, 'already_approved', `You approved this task already: it needs ${a.need - a.by.length} more approval${a.need - a.by.length === 1 ? '' : 's'} from other people`, { details: { need: a.need, have: a.by.length, rules: a.rules }, hint: 'Ask another approver; the Inbox shows who approved' })
  if (a.reason === 'not_an_approver') throw new SepareError(403, 'approval_rule_forbids', `An approval rule asks for ${a.approvers ?? 'other people'} to approve this task`, { details: { rules: a.rules, approvers: a.approvers }, hint: 'Ask one of the approvers the rule names. An admin changes the rules in Approvals, in the settings of the project, the organization or the server' })
  if (a.reason === 'author') throw reviewOwnChange(a.rules)
  const have = new Set([...a.by.map((x) => x.id), me.id]).size
  if (have >= a.need) return { outcome: 'decide', approval: a }
  if (o.dryRun) return { outcome: 'recorded', approval: a }
  vote(app, place, task, o.decision ?? 'approve', me.id, a.rules[0], comment)
  const now = approvalOf(app, place, me, task, o) ?? a
  return { outcome: now.by.length >= now.need ? 'decide' : 'recorded', approval: now }
}

export const reviewOwnChange = (rules: string[]) => new SepareError(403, 'review_own_change', 'You changed this draft, so somebody else approves it', { details: { rules }, hint: 'Ask another approver: everyone who changed the draft since it was last published counts as an author' })

/** The people who approved a waiting task of a project so far (user ids). */
export const votersOf = (app: App, projectId: string, taskId: string, decision: GatedDecision = 'approve'): string[] => votesOf(app, projectPlace(projectId), taskId, decision).map((v) => v.userId)

/** TES-584: how many of these people count as approvers of what the rules cover, and what the rules ask for. */
export function countApprovers(app: App, place: RulePlace, hit: LevelRule[], userIds: Iterable<string>, may: (u: User) => boolean): { need: number; have: string[] } {
  const have = [...new Set(userIds)].filter((id) => { const u = app.admin.userById(id); return !!u && u.status === 'active' && hit.every((r) => approves(app, place, r, u)) && may(u) })
  return { need: Math.max(1, ...hit.map((r) => r.count ?? 1)), have }
}
/** Who may approve what these rules cover, in words; null: whoever may publish it. */
export const approversInWords = (app: App, place: RulePlace, hit: LevelRule[]): string | null => {
  const named = hit.filter((r) => r.approvers)
  return named.length ? named.map((r) => words(r.approvers!, app, orgRoleNames(app, place))).join('; ') : null
}

/** Forget a project task's approvals (it was decided, rejected or closed). */
export function clearApprovals(app: App, projectId: string, taskId: string): void {
  stmt(app.admin.db, 'DELETE FROM task_approvals WHERE project_id = ? AND task_id IN (?, ?)').run(projectId, taskId, approvalKey(taskId, 'publish'))
}
