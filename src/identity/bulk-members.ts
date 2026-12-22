// feat/org-roles: bulk role changes and bulk invitations (docs/guides/access-control/members.md#bulk-changes).
//
// One plan per project, built with the same rules as a single change (src/server/routes/identity.ts):
//  - the caller needs `admin` in the project (scoped credentials never hold it, so they cannot invite or change roles);
//  - only an owner gives or takes the built-in owner role, and a project always keeps at least one owner;
//  - an organization role applies only in projects of its organization (Identity.roleRef resolves it per project);
//  - people outside the project are added only when the caller could add them one by one (they are part of the
//    project's organization, or the caller is the superadmin); others are reported, never revealed.
// A plan with a problem changes nothing in its project (all-or-nothing per project). Applying it writes every change in
// one transaction and records one activity event per change.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, isSuperadmin } from '../auth/permissions.ts'
import type { Role, User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { tx } from '../store/sqlite/db.ts'
import { isEmail } from '../email/mailer.ts'
import { isOwnerRef, mustSignIn, type RoleRef } from './service.ts'
import { checkProjectJoin } from '../organizations/usage.ts'
import { knownToOrganization } from '../organizations/access.ts'

/** At most this many people per bulk role change (per request). */
export const MAX_BULK_MEMBERS = 500
/** At most this many addresses per bulk invitation request. */
export const MAX_BULK_INVITES = 100

/** What happens to everyone in the list: one role, or removal. */
export type MemberOp = { kind: 'set'; input: string } | { kind: 'remove' }

export interface MemberChange {
  userId: string
  email: string | null
  name: string | null
  /** change: another role; add: joins the project; remove; unchanged: already has the role; skip: cannot be added this way (see reason). */
  action: 'change' | 'add' | 'remove' | 'unchanged' | 'skip'
  /** Role labels: a built-in name or a custom role's name (null: not a member). */
  from: string | null
  to: string | null
  reason?: 'not_activated'
}
export interface PlanProblem { status: number; code: string; message: string; hint?: string; userId?: string }
export interface ProjectPlan {
  project: { id: string; name: string; organizationId: string }
  /** The role everyone gets (null for a removal). */
  role: { label: string; source: RoleRef['source']; id: string | null } | null
  changes: MemberChange[]
  /** Anything here blocks the whole project: nothing in it changes. */
  problems: PlanProblem[]
  ok: boolean
}

const labelOf = (g: { role: Role; custom?: { name: string } | null } | undefined) => (g ? g.custom?.name ?? g.role : null)
const isOwnerGrant = (g: { role: Role; custom?: unknown } | undefined) => g?.role === 'owner' && !g.custom

/** The list of user ids of a bulk request (deduplicated, at most MAX_BULK_MEMBERS). */
export function readUserIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x)) {
    throw new SepareError(400, 'bad_request', 'userIds must be a non-empty list of user ids', { hint: 'Send { "userIds": ["usr_…"], "role": "editor" } (or "remove": true); GET …/members lists the ids' })
  }
  const ids = [...new Set(v as string[])]
  if (ids.length > MAX_BULK_MEMBERS) throw new SepareError(400, 'too_many_members', `At most ${MAX_BULK_MEMBERS} people per request (got ${ids.length})`, { details: { max: MAX_BULK_MEMBERS }, hint: 'Split the list into several requests' })
  return ids
}

/** The operation of a bulk request: `role` (a role name or id), `roleId`, or `remove: true`. */
export function readMemberOp(b: Record<string, unknown>): MemberOp {
  const role = b.roleId ?? b.role
  if (b.remove === true) {
    if (role !== undefined && role !== null) throw new SepareError(400, 'bad_request', 'Pass either a role or remove: true, not both')
    return { kind: 'remove' }
  }
  if (typeof role !== 'string' || !role) throw new SepareError(400, 'bad_request', 'role (a built-in role, a custom role id or name) or remove: true is required', { hint: 'Built-in roles: owner, admin, developer, editor, contributor, viewer; GET /v1/projects/<id>/roles lists the custom ones' })
  return { kind: 'set', input: role }
}

/**
 * The plan of one project: who gets what, and the problems that block it. `adding`: people who are not members may be
 * added (with a role, not a removal) when the caller could add them one by one.
 */
export function planMembers(app: App, a: Access, projectId: string, userIds: string[], op: MemberOp, opts: { adding?: boolean } = {}): ProjectPlan {
  const id = app.identity
  const store = id.store
  const project = app.admin.project(projectId)!
  const problems: PlanProblem[] = []
  const plan: ProjectPlan = { project: { id: project.id, name: project.name, organizationId: project.organizationId }, role: null, changes: [], problems, ok: false }
  if (!can(a, 'admin')) {
    problems.push({ status: 403, code: 'forbidden', message: `You need admin in "${project.name}" to change its members`, hint: 'Only project admins and owners change roles (a credential limited to datasets or document types never can)' })
    return plan
  }
  if (project.archivedAt && op.kind !== 'remove') { // taking access away works in an archived project too
    problems.push({ status: 409, code: 'project_archived', message: `"${project.name}" is archived (read-only)`, hint: 'Unarchive it first (Settings › General), or leave it out' })
    return plan
  }
  let ref: RoleRef | null = null
  if (op.kind === 'set') {
    try { ref = id.roleRef(projectId, op.input) } catch (e) {
      const err = e as SepareError
      problems.push({ status: err.status ?? 400, code: err.code ?? 'unknown_role', message: err.message, hint: err.hint })
      return plan
    }
    plan.role = { label: ref.label, source: ref.source, id: ref.roleId ?? ref.orgRoleId }
    if (isOwnerRef(ref) && a.role !== 'owner') problems.push({ status: 403, code: 'forbidden', message: 'Only an owner can make someone an owner', hint: 'Ask an owner of the project' })
  }
  const owners = store.ownerCount(projectId)
  let ownersAfter = owners
  for (const uid of userIds) {
    const user = app.admin.userById(uid)
    const cur = user ? store.grant(projectId, uid) : undefined
    const base = { userId: uid, email: user?.email ?? null, name: user?.name ?? null, from: labelOf(cur) }
    if (!user || (!cur && (op.kind === 'remove' || !opts.adding || !canAdd(app, a, project.organizationId, user)))) {
      // Not a member, and not someone the caller could add: reported without saying whether the account exists.
      problems.push({ status: 404, code: 'not_member', message: `User ${uid} is not a member of "${project.name}"`, userId: uid,
        hint: op.kind === 'remove' || !opts.adding ? 'Leave them out (GET …/members lists the members)' : 'Invite them instead (POST /v1/projects/<id>/invitations)' })
      continue
    }
    if (op.kind === 'remove') {
      if (isOwnerGrant(cur) && a.role !== 'owner') problems.push({ status: 403, code: 'forbidden', message: `Only an owner can remove an owner (${user.email})`, userId: uid, hint: 'Ask an owner of the project' })
      if (isOwnerGrant(cur)) ownersAfter--
      plan.changes.push({ ...base, action: 'remove', to: null })
      continue
    }
    const r = ref!
    if (!cur) {
      if (user.status === 'disabled') { problems.push({ status: 409, code: 'account_disabled', message: `${user.email} is disabled`, userId: uid, hint: 'An instance admin enables the account first (Admin › Users)' }); continue }
      if (!mustSignIn(app.admin.userByEmail(user.email))) { plan.changes.push({ ...base, action: 'skip', to: r.label, reason: 'not_activated' }); continue }
      try { checkProjectJoin(app, projectId, uid) } catch (e) {
        const err = e as SepareError
        problems.push({ status: err.status, code: err.code, message: err.message, hint: err.hint, userId: uid })
        continue
      }
      if (isOwnerRef(r)) ownersAfter++
      plan.changes.push({ ...base, action: 'add', to: r.label })
      continue
    }
    const same = cur.custom ? cur.custom.id === (r.roleId ?? r.orgRoleId) : !r.roleId && !r.orgRoleId && cur.role === r.role
    if (same) { plan.changes.push({ ...base, action: 'unchanged', to: r.label }); continue }
    if (isOwnerGrant(cur) && a.role !== 'owner') problems.push({ status: 403, code: 'forbidden', message: `Only an owner can change an owner's role (${user.email})`, userId: uid, hint: 'Ask an owner of the project' })
    if (isOwnerGrant(cur)) ownersAfter--
    if (isOwnerRef(r)) ownersAfter++
    plan.changes.push({ ...base, action: 'change', to: r.label })
  }
  if (owners > 0 && ownersAfter < 1) {
    problems.push({ status: 409, code: 'last_owner', message: `"${project.name}" would have no owner left`, hint: 'A project always keeps at least one owner: leave one owner out of the change, or make someone else owner first' })
  }
  plan.ok = !problems.length
  return plan
}

/** Can the caller add `user` to a project of `organizationId` directly (as POST …/members does), rather than invite them? */
function canAdd(app: App, a: Access, organizationId: string, user: User): boolean {
  return isSuperadmin(a.principal) || knownToOrganization(app, organizationId, user.id)
}

/** Apply a plan that has no problems: every change in one transaction, then one activity event per change. */
export function applyPlan(app: App, a: Access, plan: ProjectPlan, op: MemberOp, opts: { /** TES-676: the routes of one member apply the same plan */ single?: boolean } = {}): void {
  if (!plan.ok) throw new SepareError(500, 'internal', 'A plan with problems is never applied')
  const id = app.identity
  const pid = plan.project.id
  const ref = op.kind === 'set' ? id.roleRef(pid, op.input) : null
  const todo = plan.changes.filter((c) => c.action === 'change' || c.action === 'add' || c.action === 'remove')
  tx(app.admin.db, () => {
    for (const c of todo) {
      if (c.action === 'remove') app.admin.removeMember(pid, c.userId)
      else id.store.setMember(pid, c.userId, ref!.role, ref!.roleId, ref!.orgRoleId)
    }
  })
  const bulk = opts.single ? {} : { bulk: true }
  for (const c of todo) {
    const action = c.action === 'remove' ? 'member.removed' : c.action === 'add' ? 'member.added' : 'member.role_changed'
    const details = c.action === 'remove' ? { email: c.email, role: c.from, ...bulk } : c.action === 'add' ? { email: c.email, role: c.to, ...bulk } : { email: c.email, from: c.from, to: c.to, ...bulk }
    app.activity.record({ action, projectId: pid, actor: a, target: { type: 'user', id: c.userId }, details })
  }
}

/** The first problem of a plan as the error a request answers with (its details list them all). */
export function planError(plan: ProjectPlan): SepareError {
  const first = plan.problems[0]
  return new SepareError(first.status, first.code, plan.problems.length > 1 ? `${first.message} (and ${plan.problems.length - 1} more problem(s))` : first.message, {
    details: { project: plan.project, problems: plan.problems, changes: plan.changes }, ...(first.hint ? { hint: first.hint } : {}),
  })
}

// ---------------------------------------------------------------- bulk invitations

/** What a bulk invitation does with one address. */
export interface InviteLine {
  email: string
  /**
   * invite: a new invitation; add: an account the organization knows is added at once (organization invitations);
   * member: already a member; invited: already invited (pending); invalid: not an email address; disabled: the account
   * is disabled; rate_limited: the address got too many invitation emails in the last hour (`retryAfter` seconds).
   */
  status: 'invite' | 'add' | 'member' | 'invited' | 'invalid' | 'disabled' | 'rate_limited'
  retryAfter?: number
}

/**
 * The addresses of a bulk invitation: a list, or one string with addresses separated by commas, semicolons, spaces or
 * new lines (a pasted list). Lower case, without duplicates, in the order given; at most MAX_BULK_INVITES.
 */
export function readEmails(v: unknown): string[] {
  const raw = typeof v === 'string' ? v.split(/[\s,;]+/) : Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' ? x.split(/[\s,;]+/) : [String(x)])) : null
  if (!raw) throw new SepareError(400, 'bad_request', 'emails must be a list of addresses (or one string with addresses separated by commas or new lines)', { hint: 'Send { "emails": ["ann@example.com", "ben@example.com"], "role": "editor", "dryRun": true }' })
  const list = [...new Set(raw.map((x) => x.trim().replace(/^<|>$/g, '').toLowerCase()).filter(Boolean))]
  if (!list.length) throw new SepareError(400, 'bad_request', 'emails is empty', { hint: 'Name at least one address' })
  if (list.length > MAX_BULK_INVITES) throw new SepareError(400, 'too_many_addresses', `At most ${MAX_BULK_INVITES} addresses per request (got ${list.length})`, { details: { max: MAX_BULK_INVITES }, hint: 'Split the list into several requests' })
  return list
}

/** The plan of a bulk project invitation: one line per address. */
export function planProjectInvites(app: App, projectId: string, emails: string[]): InviteLine[] {
  const id = app.identity
  return emails.map((email): InviteLine => {
    if (!isEmail(email)) return { email, status: 'invalid' }
    const u = app.admin.userByEmail(email)
    if (u && id.store.grant(projectId, u.id)) return { email, status: 'member' }
    if (id.store.pendingInvitation(projectId, email)) return { email, status: 'invited' }
    const wait = id.inviteRetryAfter({ projectId, organizationId: null }, email)
    return wait ? { email, status: 'rate_limited', retryAfter: wait } : { email, status: 'invite' }
  })
}

/** Counts of a bulk invitation plan, by status. */
export const inviteSummary = (lines: InviteLine[]) => {
  const out: Record<InviteLine['status'], number> = { invite: 0, add: 0, member: 0, invited: 0, invalid: 0, disabled: 0, rate_limited: 0 }
  for (const l of lines) out[l.status]++
  return out
}
