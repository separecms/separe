// TES-694, TES-890: agent calls that wait outside every project. A held call that acts in a project waits in its Tasks
// (src/agent/tool-call-tasks.ts). One that acts outside (create_project, organization and server tools) waits in the
// same table (agent_approvals, `scope`): at the organization it belongs to, decided by that organization's
// administrators, or at the server, decided by instance admins. People find both in one place: Needs you of the Inbox
// (in every project they open, and on the Studio's own Inbox page, /inbox). The approval rules of the organization and
// the server (src/inbox/rules.ts) add conditions on top; they never let anybody decide who may not already.
//
// Approving runs the call as the agent, re-checked now (runApprovedCall in src/mcp/server.ts); requests expire after 7 days.
//   - people see and decide the requests of the levels they administer;
//   - an agent sees only its own requests and may withdraw them; it never approves or rejects (403 human_required).
// Routes: src/server/routes/approvals.ts. MCP: list_tasks { scope }, decide_task (src/mcp/tools/tasks.ts).
import type { App } from '../server/context.ts'
import { userReaches, type Principal } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import type { McpCredential } from '../mcp/credential.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { redact, redactWhole } from '../lib/redact.ts'
import { agents } from './index.ts'
import type { ApprovalRequest } from './credentials.ts'
import { organizationSuspended, organizationsOf } from '../organizations/access.ts'
import { callPreview, type CallPreview } from './call-preview.ts'
import { approvalGroups, groupsOf, runApprovedCall } from '../mcp/server.ts'
import type { GlobalTool, Tool } from '../mcp/registry.ts'
import { approvalGate, approvalOf, approversAmong, callFactsOf, callRuleFacts, type RulePlace } from '../inbox/rules.ts'
import type { ActivityAction } from '../activity/actions.ts'
import { outsideChanged } from '../inbox/live.ts'
import { callSummary, callTitle, TASK_VIEWS, type Task, type TaskStatus, type TaskView } from './task-types.ts'

/** Where a held call without a project waits. */
export type ApprovalHome = { scope: 'organization'; organizationId: string } | { scope: 'instance' }
export const homeOf = (r: Pick<ApprovalRequest, 'scope' | 'organizationId'>): ApprovalHome =>
  r.scope === 'organization' && r.organizationId ? { scope: 'organization', organizationId: r.organizationId } : { scope: 'instance' }

/** The Studio page of one request outside projects. */
export const outsideInboxPath = (id: string) => `/inbox?task=${encodeURIComponent(`call:${plainId(id)}`)}`
export const outsideInboxUrl = (app: App, id: string) => `${app.config.publicUrl.replace(/\/$/, '')}/admin${outsideInboxPath(id)}`
/** Where people find it, in words. */
export const INBOX_LABEL = 'Inbox › Needs you'
/** Accepts the plain id and the Tasks form (call:apr_…). */
const plainId = (id: string) => String(id ?? '').replace(/^call:/, '')

/**
 * The level a held call without a project waits at: the instance when the call says scope "instance", or when it acts
 * at the instance (an instance admin's credential and no organization named); else the organization it names (the
 * organization of `projectId`, then `organizationId`), the credential's own one, or the only one it can see. A call
 * that asks for an organization but names none while the credential sees several gets organization_required, as the
 * tool itself would answer.
 */
export function approvalHome(app: App, cred: McpCredential, args: Record<string, unknown>): ApprovalHome {
  if (args.scope === 'instance') return { scope: 'instance' }
  const orgs = app.identity.orgs
  const ofProject = typeof args.projectId === 'string' && args.projectId ? app.admin.project(args.projectId)?.organizationId ?? null : null
  const named = ofProject ?? (typeof args.organizationId === 'string' && args.organizationId && orgs.get(args.organizationId) ? args.organizationId : null)
  const wantsOrganization = args.scope === 'organization' || !!named
  if (!wantsOrganization && cred.instancePrincipal()) return { scope: 'instance' }
  const p = cred.organizationPrincipal() ?? cred.instancePrincipal()
  const visible = p ? organizationsOf(app, p) : []
  const oid = named ?? cred.organizationId ?? (visible.length === 1 ? visible[0].organization.id : null)
  if (oid && orgs.get(oid)) return { scope: 'organization', organizationId: oid }
  if (wantsOrganization || visible.length > 1) {
    throw new SepareError(400, 'organization_required', 'Name the organization: this credential can see several', {
      details: { organizations: visible.map((o) => ({ id: o.organization.id, name: o.organization.name })) }, hint: 'Pass "organizationId" (list_organizations lists them)',
    })
  }
  return { scope: 'instance' }
}

/**
 * The place whose approval rules a call outside projects answers to (`outside`: the tool named it itself). A call that
 * does not say which of several organizations it means is refused later; until then the server's rules hold.
 */
export function outsideRulePlace(app: App, cred: McpCredential, args: Record<string, unknown>, outside: ApprovalHome | null): RulePlace {
  if (outside) return outside
  try { return approvalHome(app, cred, args) } catch { return { scope: 'instance' } }
}

const activeInstanceAdmins = (app: App): User[] => app.admin.listUsers().filter((u) => u.isInstanceAdmin && u.status === 'active')
/** The active administrators of an organization (its role administrator). */
export function organizationAdministrators(app: App, organizationId: string): User[] {
  return app.identity.orgs.members(organizationId).filter((m) => m.role === 'administrator' && m.status === 'active')
    .map((m) => app.admin.userById(m.userId)).filter((u): u is User => !!u && u.status === 'active')
}
/**
 * The people who may decide a request at this level: instance admins, and for an organization its administrators too.
 * Empty: nobody could ever decide it, so the call is refused at once (approval_unavailable) instead of waiting for nothing.
 */
export function approvalDeciders(app: App, home: ApprovalHome): User[] {
  const admins = activeInstanceAdmins(app)
  if (home.scope === 'instance') return admins
  const seen = new Set<string>()
  return [...organizationAdministrators(app, home.organizationId), ...admins].filter((u) => !seen.has(u.id) && !!seen.add(u.id))
}
/** May this person decide requests at this level? */
export function mayDecide(app: App, user: User, home: ApprovalHome): boolean {
  if (user.status !== 'active') return false
  if (home.scope === 'organization' && !userReaches(user, home.organizationId)) return false // TES-582: what the person's session does not open
  if (user.isInstanceAdmin) return true
  return home.scope === 'organization' && app.identity.orgs.role(home.organizationId, user.id) === 'administrator'
}

/** The approvers a call needs, and the people who may give them: they administer the level and every rule names them. */
function deciding(app: App, home: ApprovalHome, call: { tool: string; groups: string[]; args: Record<string, unknown> }) {
  return approversAmong(app, home, callFactsOf('tool_call', call.tool, call.groups, callRuleFacts(app, null, call.tool, call.groups, call.args)), approvalDeciders(app, home))
}
/** The people to tell about a request: an organization's administrators first; the instance admins when none of them may decide it (or not enough). */
export function outsideApprovers(app: App, r: ApprovalRequest): User[] {
  const home = homeOf(r)
  const { people, need } = deciding(app, home, { tool: r.tool, groups: approvalGroups(app, r), args: r.args })
  if (home.scope === 'instance') return people
  const own = people.filter((u) => app.identity.orgs.role(home.organizationId, u.id) === 'administrator')
  return own.length >= need ? own : people
}
/** A call that nobody (or too few people) could ever approve is refused at once instead of waiting for nothing. */
export function approvalUnavailable(app: App, home: ApprovalHome, tool: Tool | GlobalTool, args: Record<string, unknown>): SepareError | null {
  const { people, need, rules } = deciding(app, home, { tool: tool.name, groups: groupsOf(tool, args), args })
  if (people.length >= need) return null
  const where = home.scope === 'instance' ? 'the server' : 'the organization'
  return new SepareError(400, 'approval_unavailable', `${tool.name} needs approval, but ${people.length ? `only ${people.length} of the ${need} people it needs` : 'nobody'} at ${where} can give it`, {
    details: { scope: home.scope, ...(home.scope === 'organization' ? { organizationId: home.organizationId } : {}), need, have: people.length, ...(rules.length ? { rules } : {}) },
    hint: rules.length ? 'An approval rule asks for people who are not there: an administrator changes it in Approvals (Studio), or adds the people' : home.scope === 'instance' ? 'The server has no active instance admin' : 'Ask an instance admin to add an administrator to the organization',
  })
}

// ------------------------------------------------------------------------------------------------ who is asking

/** Who reads the requests: a person (those of the levels they administer), or an agent credential (its own only). */
export type ApprovalViewer = { kind: 'person'; user: User; organizationScope?: string[] | null } | { kind: 'agent'; credentialId: string }

/**
 * The viewer of an HTTP request, or 403. Agent credentials see their own requests, except a connection limited to some
 * projects: over HTTP it reaches nothing outside them. Project tokens, instance tokens and see-as sessions are refused.
 */
export function viewerOf(app: App, p: Principal): ApprovalViewer {
  if (p.kind === 'user' && !p.agent && !p.seeAs) return { kind: 'person', user: p.user, organizationScope: p.organizationScope ?? null }
  if (p.kind === 'organization') return { kind: 'agent', credentialId: p.token.id }
  if (p.kind === 'user' && p.agent && !p.seeAs && p.agent.tokenId) {
    const pat = agents(app).credentials.personal(p.agent.tokenId)
    if (pat?.organizations.some((x) => !x.revokedAt && !!x.projects)) {
      throw new SepareError(403, 'forbidden', 'This connection is limited to some projects: it does not reach the calls that wait at the organization or the server', {
        details: { required: 'organization:administrator' }, hint: `Its own held calls are listed by the MCP tool list_tasks { scope: "organization" }. People decide them in the Studio (${INBOX_LABEL})` })
    }
    return { kind: 'agent', credentialId: p.agent.tokenId }
  }
  throw forbidden('organization:administrator')
}
const mayView = (app: App, v: ApprovalViewer, r: ApprovalRequest): boolean => {
  if (v.kind === 'agent') return r.credential.id === v.credentialId
  const home = homeOf(r)
  return mayDecide(app, v.user, home) && (!v.organizationScope || (home.scope === 'organization' && v.organizationScope.includes(home.organizationId)))
}

// ------------------------------------------------------------------------------------------------ list, get, decide

const STATUS: Record<ApprovalRequest['status'], TaskStatus> = { pending: 'open', approved: 'approved', rejected: 'rejected', failed: 'failed', cancelled: 'cancelled', expired: 'expired' }
const CLOSED: ApprovalRequest['status'][] = ['approved', 'rejected', 'failed', 'cancelled', 'expired']

/** A call that waits outside projects: a task like any other (kind tool_call), with the level it waits at. */
export interface OutsideTask extends Task {
  level: { scope: 'instance' } | { scope: 'organization'; organization: { id: string; name: string } }
  /** The Studio page where people decide it. */
  url: string
}

const suspendedFor = (app: App, home: ApprovalHome, viewer: ApprovalViewer) => {
  const org = home.scope === 'organization' ? app.identity.orgs.get(home.organizationId) : undefined
  return org?.suspendedAt && !(viewer.kind === 'person' && viewer.user.isInstanceAdmin) ? org : null
}

function outsideTask(app: App, r: ApprovalRequest, viewer: ApprovalViewer): OutsideTask {
  const home = homeOf(r)
  let preview: CallPreview | null = null
  try { preview = callPreview(app, r, r.args, null) } catch { /* a preview never breaks the queue */ }
  const level: OutsideTask['level'] = home.scope === 'instance' ? { scope: 'instance' } : { scope: 'organization', organization: { id: home.organizationId, name: app.identity.orgs.get(home.organizationId)?.name ?? home.organizationId } }
  const task: OutsideTask = {
    id: `call:${r.id}`, kind: 'tool_call', status: STATUS[r.status], title: callTitle(preview, r.tool), summary: callSummary(preview, r.summary), createdAt: r.createdAt,
    requestedBy: { kind: r.credential.kind, id: r.credential.id, label: r.credential.label },
    canDecide: r.status === 'pending' && viewer.kind === 'person' && mayDecide(app, viewer.user, home) && !suspendedFor(app, home, viewer),
    level, url: outsideInboxUrl(app, r.id),
    details: { ...r, rules: callRuleFacts(app, null, r.tool, approvalGroups(app, r), r.args), args: redactWhole(r.args), result: r.result === null ? null : redact(r.result), ...(preview ? { preview } : {}) },
  }
  const approval = approvalOf(app, home, viewer.kind === 'person' ? viewer.user : null, task, { mayStill: (u) => mayDecide(app, u, home) })
  return approval ? { ...task, approval } : task
}

/** The requests outside projects the viewer may see, newest first; `scope` and `organizationId` narrow them. */
export function outsideTasks(app: App, viewer: ApprovalViewer, o: { status?: TaskView; limit?: number; scope?: 'organization' | 'instance'; organizationId?: string } = {}): { tasks: OutsideTask[]; open: number } {
  const view = o.status ?? 'open'
  if (!TASK_VIEWS.includes(view)) throw badRequest(`status must be one of ${TASK_VIEWS.join(', ')}`, { status: view }, 'Pass status=open (default), closed or all')
  const store = agents(app).credentials
  const credentialId = viewer.kind === 'agent' ? viewer.credentialId : undefined
  // Each level is read for itself, so a busy level never pushes the requests of another one out of the list.
  const levels: (string | null | undefined)[] = o.organizationId ? [o.organizationId] : viewer.kind === 'agent' || viewer.user.isInstanceAdmin ? [undefined]
    : app.identity.orgs.list().filter((org) => mayDecide(app, viewer.user, { scope: 'organization', organizationId: org.id })).map((org) => org.id)
  const read = (statuses: ApprovalRequest['status'][] | undefined) => levels.flatMap((organizationId) => store.approvalsOutside({ organizationId, credentialId, statuses, limit: 200 }))
    .filter((r) => mayView(app, viewer, r) && (!o.scope || homeOf(r).scope === o.scope)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const rows = read(view === 'open' ? ['pending'] : view === 'closed' ? CLOSED : undefined)
  return { tasks: rows.slice(0, o.limit ?? 200).map((r) => outsideTask(app, r, viewer)), open: view === 'open' ? rows.length : read(['pending']).length }
}

/** One request outside projects the viewer may see, or 404. */
function requestOf(app: App, id: string, viewer: ApprovalViewer): ApprovalRequest {
  const r = agents(app).credentials.approval(plainId(id))
  if (!r || r.projectId || !mayView(app, viewer, r)) {
    throw new SepareError(404, 'not_found', `Task ${id} not found outside projects`, { hint: 'list_tasks { scope: "organization" } or { scope: "instance" } (GET /v1/inbox/tasks) lists the requests you may see; ids look like call:apr_…' })
  }
  return r
}
export const getOutsideTask = (app: App, id: string, viewer: ApprovalViewer) => outsideTask(app, requestOf(app, id, viewer), viewer)
/** The level a call outside projects waits at, or null when the id is not one (the MCP task tools route by it). */
export function outsideHomeOf(app: App, id: string): ApprovalHome | null {
  const r = /^(call:)?apr_/.test(id) ? agents(app).credentials.approval(plainId(id)) : null
  return r && !r.projectId ? homeOf(r) : null
}

const closed = (r: ApprovalRequest) => new SepareError(409, 'task_closed', `This request is ${r.status}`, { hint: 'Nothing to do; the closed requests show the outcome' })

/**
 * Decide one request. People who administer its level approve (when the rules have all their approvals the call runs
 * now, as the agent, re-checked) or reject it; the agent that asked may only withdraw it (cancel).
 */
export async function decideOutside(app: App, id: string, viewer: ApprovalViewer, d: { decision: string; comment?: string }, actor: Principal | null): Promise<OutsideTask> {
  if (!d || !['approve', 'reject', 'cancel'].includes(d.decision)) throw badRequest('decision must be "approve", "reject" or "cancel"', undefined, 'Body: { "decision": "approve" | "reject" | "cancel", "comment"?: string }')
  const store = agents(app).credentials
  const r = requestOf(app, id, viewer)
  const home = homeOf(r)
  const organizationId = home.scope === 'organization' ? home.organizationId : null
  // TES-894: a suspended organization refuses this write too, except by the instance admin.
  const suspended = suspendedFor(app, home, viewer)
  if (suspended) throw organizationSuspended(suspended)
  const now = (outcome: string): OutsideTask => { outsideChanged(app); return { ...outsideTask(app, store.approval(r.id)!, viewer), outcome } }
  if (d.decision === 'cancel') {
    if (viewer.kind !== 'agent') throw new SepareError(403, 'forbidden', 'Only the agent that asked can withdraw its request', { hint: 'People reject it instead (decision "reject")' })
    if (r.status !== 'pending') throw closed(r)
    if (!store.decide(r.id, 'cancelled', null)) throw closed(store.approval(r.id)!)
    return now('Your request is withdrawn')
  }
  if (viewer.kind !== 'person') {
    const url = outsideInboxUrl(app, r.id)
    throw new SepareError(403, 'human_required', 'Approving or rejecting an agent\'s call needs a person signed in to the Studio', {
      details: { approval: r.id, url }, hint: `Agents cannot decide held calls, not even their own. Tell the user to decide it in the Studio (${INBOX_LABEL}): ${url}` })
  }
  if (r.status !== 'pending') throw closed(r)
  const by = viewer.user.id
  const details = { tool: r.tool, agent: r.credential.label, scope: r.scope }
  const record = (action: ActivityAction, more: Record<string, unknown> = {}) => app.activity.record({ action, projectId: null, organizationId, actor: actor ?? undefined, target: { type: 'approval', id: r.id }, details: { ...details, ...more } })
  if (d.decision === 'reject') {
    if (!store.decide(r.id, 'rejected', by, d.comment ? { reason: d.comment.slice(0, 500) } : undefined)) throw closed(store.approval(r.id)!)
    record('agent_approval.rejected')
    return now('The tool call is refused')
  }
  const gate = approvalGate(app, home, viewer.user, outsideTask(app, r, viewer), d.comment ?? null, { mayStill: (u) => mayDecide(app, u, home) })
  if (gate.outcome === 'recorded') {
    const { need, by: have, rules } = gate.approval!
    record('task.approval_recorded', { kind: 'tool_call', have: have.length, need, rules, ...(d.comment ? { comment: d.comment.slice(0, 500) } : {}) })
    return now(`Your approval is recorded: ${have.length} of ${need}`)
  }
  if (!store.decide(r.id, 'approved', by)) throw closed(store.approval(r.id)!)
  const res = await runApprovedCall(app, r, null)
  const error = res.error ?? (res.unknownTool ? { code: 'unknown_tool', message: `${r.tool} is no longer available` } : null)
  store.setResult(r.id, error ? 'failed' : 'approved', error ? { error } : res.result)
  record(error ? 'agent_approval.failed' : 'agent_approval.approved', error ? { error: error.code } : {})
  return now(error ? 'The tool call was approved and failed' : 'The tool call ran, as the agent')
}
