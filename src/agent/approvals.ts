// TES-694 (0.122): approvals without a project. An agent call that a policy holds ("Ask me before admin changes",
// requireApproval) waits in a project's Tasks when it acts in a project (src/agent/tasks.ts, kind tool_call). A call
// that acts outside every project (create_project, organization and instance tools) waits here instead, in the same
// table (agent_approvals, `scope`): at the organization it belongs to, decided by that organization's administrators
// (Organization settings › Approvals), or at the instance, decided by instance admins (Server admin › Approvals).
// Approving runs the call as the agent, re-checked now (runApprovedCall in src/mcp/server.ts), exactly like a project
// request; requests expire after 7 days.
//
// Who sees what:
//   - people who administer the level (organization administrators and instance admins for an organization, instance
//     admins for the instance) see the whole queue and decide it;
//   - an agent (an organization token, a person's agent credential) sees only its own requests and may withdraw them;
//     it never approves or rejects (403 human_required), also not its own;
//   - over HTTP, a connection limited to some projects of the organization reaches neither queue (403).
// Routes: src/server/routes/approvals.ts. MCP: list_approvals, decide_approval (src/mcp/tools/approvals.ts).
// Studio: Server admin › Approvals, Organization settings › Approvals. Email: notifyAgentCallWaiting (src/email/notices.ts).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import type { McpCredential } from '../mcp/credential.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { redact, redactWhole } from '../lib/redact.ts'
import { agents } from './index.ts'
import type { ApprovalRequest } from './credentials.ts'
import { activePart } from './reach.ts'
import { organizationSuspended, organizationsOf } from '../organizations/access.ts'
import { callPreview, type CallPreview } from './call-preview.ts'
import { runApprovedCall } from '../mcp/server.ts'

/** Where a held call without a project waits. */
export type ApprovalHome = { scope: 'organization'; organizationId: string } | { scope: 'instance' }
export const homeOf = (r: Pick<ApprovalRequest, 'scope' | 'organizationId'>): ApprovalHome =>
  r.scope === 'organization' && r.organizationId ? { scope: 'organization', organizationId: r.organizationId } : { scope: 'instance' }
const sameHome = (a: ApprovalHome, b: ApprovalHome) => a.scope === b.scope && (a.scope === 'instance' || a.organizationId === (b as { organizationId: string }).organizationId)

const STUDIO = (app: App) => `${app.config.publicUrl.replace(/\/$/, '')}/admin`
/** The Studio page of a level's queue. */
export function approvalsUrl(app: App, home: ApprovalHome): string {
  return home.scope === 'instance' ? `${STUDIO(app)}/instance/approvals` : `${STUDIO(app)}/organizations/${encodeURIComponent(home.organizationId)}/settings/approvals`
}
/** Where it waits, in words (the agent's answer, the email). */
export function homeLabel(app: App, home: ApprovalHome): string {
  return home.scope === 'instance' ? 'Server admin › Approvals' : `Organization settings › Approvals of "${app.identity.orgs.get(home.organizationId)?.name ?? home.organizationId}"`
}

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
  if (user.isInstanceAdmin) return true
  return home.scope === 'organization' && app.identity.orgs.role(home.organizationId, user.id) === 'administrator'
}

// ------------------------------------------------------------------------------------------------ who is asking

/** Who reads a queue: a person who administers the level (everything), or an agent credential (its own requests only). */
export type ApprovalViewer = { kind: 'person'; user: User } | { kind: 'agent'; credentialId: string }

const limitedConnection = () => new SepareError(403, 'forbidden', 'This connection is limited to some projects: it does not reach the approvals of the organization or the server', {
  details: { required: 'organization:administrator' }, hint: 'Its own held calls are listed by the MCP tool list_approvals. People decide approvals in the Studio (Organization settings › Approvals, Server admin › Approvals)',
})
const notAdministrator = (home: ApprovalHome) => forbidden(home.scope === 'instance' ? 'instance:admin' : 'organization:administrator')

/**
 * The viewer of an HTTP request at a level (the routes resolve the principal and the organization first). People must
 * administer the level; agent credentials see their own requests, except a connection limited to some projects of
 * the organization, which is refused. Project tokens, instance tokens and see-as sessions are refused.
 */
export function viewerOf(app: App, p: Principal, home: ApprovalHome): ApprovalViewer {
  if (p.kind === 'user' && !p.agent && !p.seeAs) {
    if (!mayDecide(app, p.user, home) || (home.scope === 'instance' && p.organizationScope)) throw notAdministrator(home)
    return { kind: 'person', user: p.user }
  }
  if (p.kind === 'organization' && home.scope === 'organization' && p.token.organizationId === home.organizationId) return { kind: 'agent', credentialId: p.token.id }
  if (p.kind === 'user' && p.agent && !p.seeAs && p.agent.tokenId) {
    // A person's agent credential (personal token or OAuth connection): refused when its part of the organization (any
    // part, at the instance) is limited to some projects.
    const pat = agents(app).credentials.personal(p.agent.tokenId)
    if (pat) {
      const limited = home.scope === 'organization' ? !!activePart(app, pat, home.organizationId)?.projects : pat.organizations.some((x) => !x.revokedAt && !!x.projects)
      if (limited) throw limitedConnection()
    }
    if (home.scope === 'instance' && (!p.user.isInstanceAdmin || p.organizationScope)) throw notAdministrator(home)
    return { kind: 'agent', credentialId: p.agent.tokenId }
  }
  throw notAdministrator(home)
}

// ------------------------------------------------------------------------------------------------ list, get, decide

export type ApprovalView = 'open' | 'closed' | 'all'
export const APPROVAL_VIEWS: ApprovalView[] = ['open', 'closed', 'all']
const CLOSED: ApprovalRequest['status'][] = ['approved', 'rejected', 'failed', 'cancelled', 'expired']

/** A request as the queue shows it: the record (arguments and result redacted), where it waits and what it would do. */
export interface OutsideApproval extends Omit<ApprovalRequest, 'args' | 'result'> {
  args: Record<string, unknown>
  result: unknown
  organization: { id: string; name: string } | null
  /** The Studio page where people decide it. */
  url: string
  /** What the call would do (TES-699): the tool, its strength, the arguments as labelled values. */
  preview?: CallPreview
  /** Whether this viewer may approve or reject it now. */
  canDecide: boolean
}

function shown(app: App, r: ApprovalRequest, viewer: ApprovalViewer): OutsideApproval {
  const home = homeOf(r)
  const args = redactWhole(r.args)
  const org = home.scope === 'organization' ? app.identity.orgs.get(home.organizationId) : undefined
  let preview: CallPreview | null = null
  try { preview = callPreview(app, r, r.args, null) } catch { /* a preview never breaks the queue */ }
  return {
    ...r, args, result: r.result === null ? null : redact(r.result), organization: org ? { id: org.id, name: org.name } : home.scope === 'organization' ? { id: home.organizationId, name: home.organizationId } : null,
    url: approvalsUrl(app, home), ...(preview ? { preview } : {}), canDecide: r.status === 'pending' && viewer.kind === 'person' && mayDecide(app, viewer.user, home),
  }
}

/** One level's queue (`home`), or every request of an agent outside projects (`home` undefined, agents only). */
export function listApprovalsOutside(app: App, home: ApprovalHome | undefined, viewer: ApprovalViewer, o: { view?: ApprovalView; limit?: number } = {}): { approvals: OutsideApproval[]; open: number } {
  const view = o.view ?? 'open'
  if (!APPROVAL_VIEWS.includes(view)) throw badRequest(`status must be one of ${APPROVAL_VIEWS.join(', ')}`)
  if (!home && viewer.kind !== 'agent') throw badRequest('A level is required')
  const store = agents(app).credentials
  const credentialId = viewer.kind === 'agent' ? viewer.credentialId : undefined
  const organizationId = home ? (home.scope === 'organization' ? home.organizationId : null) : undefined
  const rows = store.approvalsOutside({ organizationId, credentialId, statuses: view === 'open' ? ['pending'] : view === 'closed' ? CLOSED : undefined, limit: o.limit ?? 200 })
  const open = view === 'open' ? rows.length : store.approvalsOutside({ organizationId, credentialId, statuses: ['pending'], limit: 200 }).length
  return { approvals: rows.map((r) => shown(app, r, viewer)), open }
}

const approvalNotFound = (id: string) => new SepareError(404, 'not_found', `Approval request ${id} not found`, {
  hint: 'list_approvals (GET /v1/instance/approvals or /v1/organizations/<id>/approvals) lists the requests you may see; ids look like apr_…',
})
/** Accepts the plain id and the Tasks form (call:apr_…). */
const plainId = (id: string) => String(id ?? '').replace(/^call:/, '')

/** One request outside projects the viewer may see (at `home` when given), or 404. */
export function approvalOutside(app: App, id: string, viewer: ApprovalViewer, home?: ApprovalHome): ApprovalRequest {
  const r = agents(app).credentials.approval(plainId(id))
  if (!r || r.projectId || (home && !sameHome(homeOf(r), home))) throw approvalNotFound(id)
  if (viewer.kind === 'agent' ? r.credential.id !== viewer.credentialId : !mayDecide(app, viewer.user, homeOf(r))) throw approvalNotFound(id)
  return r
}
export const getApprovalOutside = (app: App, id: string, viewer: ApprovalViewer, home?: ApprovalHome) => shown(app, approvalOutside(app, id, viewer, home), viewer)

const closed = (r: ApprovalRequest) => new SepareError(409, 'task_closed', `This request is ${r.status}`, { hint: 'Nothing to do; list_approvals with status "closed" shows the outcome' })

function refuseSuspended(app: App, organizationId: string | null, viewer: ApprovalViewer) {
  const org = organizationId ? app.identity.orgs.get(organizationId) : undefined
  if (org?.suspendedAt && !(viewer.kind === 'person' && viewer.user.isInstanceAdmin)) throw organizationSuspended(org)
}

/**
 * Decide one request. People who administer its level approve (the call runs now, as the agent, re-checked) or reject
 * it; the agent that asked may only withdraw it (cancel). An agent never approves or rejects, also not its own call.
 */
export async function decideApprovalOutside(app: App, id: string, viewer: ApprovalViewer, d: { decision: 'approve' | 'reject' | 'cancel'; comment?: string }, actor: Principal | null, home?: ApprovalHome): Promise<OutsideApproval> {
  if (!d || !['approve', 'reject', 'cancel'].includes(d.decision)) throw badRequest('decision must be "approve", "reject" or "cancel"')
  // TES-894: a suspended organization refuses this write too, except by the instance admin.
  const asked = home?.scope === 'organization' ? home.organizationId : null
  refuseSuspended(app, asked, viewer)
  const store = agents(app).credentials
  const r = approvalOutside(app, id, viewer, home)
  const where = homeOf(r)
  const organizationId = where.scope === 'organization' ? where.organizationId : null
  if (organizationId !== asked) refuseSuspended(app, organizationId, viewer)
  if (d.decision === 'cancel') {
    if (viewer.kind !== 'agent' || viewer.credentialId !== r.credential.id) throw new SepareError(403, 'forbidden', 'Only the agent that asked can withdraw its request', { hint: 'People reject it instead (decision "reject")' })
    if (r.status !== 'pending') throw closed(r)
    if (!store.decide(r.id, 'cancelled', null)) throw closed(store.approval(r.id)!)
    return shown(app, store.approval(r.id)!, viewer)
  }
  if (viewer.kind !== 'person') {
    throw new SepareError(403, 'human_required', 'Approving or rejecting an agent\'s call needs a person signed in to the Studio', {
      details: { approval: r.id, url: approvalsUrl(app, where) }, hint: `Agents cannot decide held calls, not even their own. Tell the user to decide it in the Studio (${homeLabel(app, where)}): ${approvalsUrl(app, where)}`,
    })
  }
  if (!mayDecide(app, viewer.user, where)) throw notAdministrator(where)
  if (r.status !== 'pending') throw closed(r)
  const by = viewer.user.id
  const details = { tool: r.tool, agent: r.credential.label, scope: r.scope }
  if (d.decision === 'reject') {
    if (!store.decide(r.id, 'rejected', by, d.comment ? { reason: String(d.comment).slice(0, 500) } : undefined)) throw closed(store.approval(r.id)!)
    app.activity.record({ action: 'agent_approval.rejected', projectId: null, organizationId, actor: actor ?? undefined, target: { type: 'approval', id: r.id }, details })
    return shown(app, store.approval(r.id)!, viewer)
  }
  if (!store.decide(r.id, 'approved', by)) throw closed(store.approval(r.id)!)
  const res = await runApprovedCall(app, r, null)
  store.setResult(r.id, res.error || res.unknownTool ? 'failed' : 'approved', res.error ? { error: res.error } : res.unknownTool ? { error: { code: 'unknown_tool', message: `${r.tool} is no longer available` } } : res.result)
  app.activity.record({ action: res.error || res.unknownTool ? 'agent_approval.failed' : 'agent_approval.approved', projectId: null, organizationId, actor: actor ?? undefined, target: { type: 'approval', id: r.id },
    details: { ...details, ...(res.error ? { error: res.error.code } : res.unknownTool ? { error: 'unknown_tool' } : {}) } })
  return shown(app, store.approval(r.id)!, viewer)
}
