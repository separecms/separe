// feat/org-roles: organization roles, bulk role changes and bulk invitations (docs/guides/access-control.md).
//
//  - /v1/organizations/:oid/roles: custom roles an organization defines once; they are offered in every project of the
//    organization next to the built-in roles and the project's own roles (organization administrators manage them).
//  - PATCH /v1/projects/:pid/members and PATCH /v1/organizations/:oid/members: one role (or removal) for many people,
//    with dryRun. All-or-nothing per project (src/identity/bulk-members.ts plans and applies).
//  - Bulk invitations: POST /v1/projects/:pid/invitations and POST /v1/organizations/:oid/members with `emails` (the
//    existing routes call bulkProjectInvite / bulkOrganizationInvite below).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { CUSTOM_ROLE_PERMISSIONS } from '../../auth/permissions.ts'
import type { Role } from '../../store/types.ts'
import { SepareError, badRequest, notFound, unauthorized } from '../../lib/errors.ts'
import { orgCaller, knownToOrganization, type OrgCaller } from '../../organizations/access.ts'
import { isEmail } from '../../email/mailer.ts'
import { checkQuota } from '../../organizations/usage.ts'
import { isOrganizationRole, ORGANIZATION_ROLES, type OrganizationRole } from '../../organizations/store.ts'
import { BUILTIN_ROLES, isOwnerRef, mustSignIn, type RoleRef } from '../../identity/service.ts'
import type { Invitation, ProjectGrant } from '../../store/sqlite/identity-store.ts'
import { applyPlan, inviteSummary, planError, planMembers, planProjectInvites, readEmails, readMemberOp, readUserIds, type InviteLine, type MemberOp, type ProjectPlan } from '../../identity/bulk-members.ts'
import { handOver, handOverView, readHandOver, readPeople } from '../../identity/handover.ts' // TES-985
import { organizationPrincipal } from './organizations.ts'
import { noStore, type Env, type Http, type Helpers } from './shared.ts'
import { confirmAdminRole, noticeAdminRole, orgRoleAdministers, roleAdministers } from '../../auth/credential-power.ts' // TES-596 (third review)

/** 409 role_in_use: an organization role is still assigned (the details say where). */
const roleInUse = (name: string, assignments: { projectId: string; projectName: string; userId: string; email: string }[], invitations: number) => {
  const projects = new Map<string, { id: string; name: string; members: { userId: string; email: string }[] }>()
  for (const x of assignments) {
    const p = projects.get(x.projectId) ?? { id: x.projectId, name: x.projectName, members: [] }
    p.members.push({ userId: x.userId, email: x.email })
    projects.set(x.projectId, p)
  }
  return new SepareError(409, 'role_in_use', `The role "${name}" is assigned to ${assignments.length} member(s) in ${projects.size} project(s)${invitations ? ` and ${invitations} pending invitation(s)` : ''}`, {
    details: { members: assignments.length, invitations, projects: [...projects.values()] },
    hint: 'Pass a replacement role: DELETE …/roles/<id>?reassign=<built-in role or another organization role id>. Its members and invitations move to it first',
  })
}

export function registerMembersBulk(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const id = app.identity
  const store = id.store
  const orgs = id.orgs
  const P = (c: Context<Env>) => organizationPrincipal(app, c.get('principal'))
  const dry = (c: Context<Env>, b: Record<string, unknown>) => bool(c.req.query('dryRun')) || b.dryRun === true

  // ---------------------------------------------------------------- organization roles
  /** The role as the API shows it (with how often it is used). */
  const roleOut = (oid: string, roleId: string) => store.orgRoles(oid).find((r) => r.id === roleId)
  /**
   * TES-714: the roles as a caller limited to some projects sees them: how often each is used counts those projects
   * only (members, projects, pending invitations into them).
   */
  const rolesFor = (caller: OrgCaller) => {
    const oid = caller.organization.id
    const rows = store.orgRoles(oid)
    const mine = caller.projects
    if (!mine) return rows
    return rows.map((r) => {
      const used = store.orgRoleAssignments(oid, r.id).filter((x) => mine.includes(x.projectId))
      const invitations = store.orgRoleInvitations(r.id).filter((i) => (i.projectId && mine.includes(i.projectId)) || i.projectGrants.some((g) => g.orgRoleId === r.id && mine.includes(g.projectId))).length
      return { ...r, members: used.length, projects: new Set(used.map((x) => x.projectId)).size, invitations }
    })
  }
  const findRole = (oid: string, rid: string) => { const r = store.orgRole(oid, rid); if (!r) throw notFound('Organization role', 'list_roles { scope: "organization" } lists the organization\'s roles with their ids'); return r }

  http.get('/v1/organizations/:oid/roles', (c) => {
    // Everyone in the organization may read the roles (project admins pick them); assignments are for administrators.
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true }) // TES-714: counts of its projects (rolesFor)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ roles: rolesFor(caller), builtin: id.builtinRoles(), permissions: CUSTOM_ROLE_PERMISSIONS })
  })
  http.get('/v1/organizations/:oid/roles/:id', (c) => {
    const caller = orgCaller(app, P(c), c.req.param('oid'), 'read', { limited: true }) // TES-714: its projects' assignments only
    const r = findRole(caller.organization.id, c.req.param('id'))
    c.header('Cache-Control', 'private, no-store')
    const admin = caller.role === 'administrator'
    const mine = caller.projects
    const role = mine ? rolesFor(caller).find((x) => x.id === r.id) : roleOut(caller.organization.id, r.id)
    return c.json({ role, ...(admin ? { assignments: store.orgRoleAssignments(caller.organization.id, r.id).filter((x) => !mine || mine.includes(x.projectId)) } : {}) })
  })
  http.post('/v1/organizations/:oid/roles', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const oid = caller.organization.id
    const v = id.validateOrgRole(oid, await body(c))
    const role = store.createOrgRole(oid, v)
    app.activity.record({ action: 'organization.role.created', organizationId: oid, actor: p, target: { type: 'organization_role', id: role.id }, details: { name: role.name, permissions: role.permissions, types: role.types, writeScope: role.writeScope } })
    return c.json({ role: roleOut(oid, role.id) }, 201)
  })
  http.patch('/v1/organizations/:oid/roles/:id', async (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const oid = caller.organization.id
    const cur = findRole(oid, c.req.param('id'))
    const v = id.validateOrgRole(oid, await body(c), cur)
    store.updateOrgRole(oid, cur.id, v)
    const role = store.orgRole(oid, cur.id)!
    const changed = (['name', 'description', 'permissions', 'types', 'writeScope'] as const).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(role[k]))
    if (changed.length) app.activity.record({ action: 'organization.role.updated', organizationId: oid, actor: p, target: { type: 'organization_role', id: role.id }, details: { name: role.name, changed, ...Object.fromEntries(changed.map((k) => [k, role[k]])) } })
    return c.json({ role: roleOut(oid, role.id) })
  })
  http.delete('/v1/organizations/:oid/roles/:id', (c) => {
    const p = P(c)
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true })
    const oid = caller.organization.id
    const cur = findRole(oid, c.req.param('id'))
    const assignments = store.orgRoleAssignments(oid, cur.id)
    const invitations = store.orgRoleInvitations(cur.id).length
    const to = c.req.query('reassign')
    let reassign: { role: Role; orgRoleId: string | null; label: string } | undefined
    if (to) {
      if ((BUILTIN_ROLES as string[]).includes(to)) {
        if (to === 'owner') throw badRequest('Members cannot be moved to owner in bulk', undefined, 'Pick another role; make owners one by one in each project')
        // As for a project role (DELETE /v1/projects/:pid/roles/:id?reassign=admin needs an owner): moving people to the
        // built-in admin role in every project needs an owner of them all, the superadmin.
        if (to === 'admin' && !caller.superadmin) throw new SepareError(403, 'forbidden', 'Only an owner can move members to the admin role', { details: { required: 'owner' }, hint: 'Pick another replacement (editor, developer, another organization role), then make people admin one by one in each project as its owner' })
        reassign = { role: to as Role, orgRoleId: null, label: to }
      } else {
        const other = to.startsWith('orl_') ? store.orgRole(oid, to) : store.orgRoleByName(oid, to)
        if (!other) throw new SepareError(400, 'unknown_role', `Unknown replacement role "${to}"`, { details: { allowed: [...BUILTIN_ROLES.filter((r) => r !== 'owner'), ...store.orgRoles(oid).map((r) => r.id)] }, hint: 'A built-in role (not owner) or another organization role of this organization' })
        if (other.id === cur.id) throw badRequest('Cannot move members to the role being deleted')
        reassign = { role: 'viewer', orgRoleId: other.id, label: other.name }
      }
    } else if (assignments.length || invitations) throw roleInUse(cur.name, assignments, invitations)
    store.deleteOrgRole(oid, cur.id, reassign)
    // Archived projects are read-only: there the members are not moved, they fall back to viewer.
    const archived = (pid: string) => !!app.admin.project(pid)?.archivedAt
    const moved = assignments.filter((x) => !archived(x.projectId))
    app.activity.record({ action: 'organization.role.deleted', organizationId: oid, actor: p, target: { type: 'organization_role', id: cur.id },
      details: { name: cur.name, members: assignments.length, invitations, ...(reassign ? { reassignedTo: reassign.label, moved: moved.length } : {}) } })
    // Every membership that changed is a role change in its project.
    for (const x of assignments) {
      const to = reassign && !archived(x.projectId) ? reassign.label : 'viewer'
      app.activity.record({ action: 'member.role_changed', projectId: x.projectId, actor: p, target: { type: 'user', id: x.userId }, details: { email: x.email, from: cur.name, to, via: 'organization_role_deleted' } })
    }
    return c.json({ ok: true, moved: reassign ? moved.length : 0, toViewer: assignments.length - (reassign ? moved.length : 0), invitations })
  })

  // ---------------------------------------------------------------- bulk role changes
  /** The answer of a plan (the same shape in a dry run and after applying). */
  const planOut = (plan: ProjectPlan) => ({ project: plan.project, ok: plan.ok, role: plan.role, changes: plan.changes, problems: plan.problems,
    counts: Object.fromEntries((['change', 'add', 'remove', 'unchanged', 'skip'] as const).map((k) => [k, plan.changes.filter((x) => x.action === k).length])) })

  http.patch('/v1/projects/:pid/members', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const userIds = readUserIds(b.userIds)
    const op = readMemberOp(b)
    const over = readHandOver(b.handOver) // TES-985: a removal may hand over first
    if (over && op.kind !== 'remove') throw badRequest('handOver goes with remove: true', undefined, 'To hand over without a removal: POST /v1/projects/<id>/hand-over')
    let plan = planMembers(app, a, a.projectId, userIds, op, { adding: true })
    if (dry(c, b)) return c.json({ dryRun: true, changed: false, ...planOut(plan), ...(over && plan.ok ? { handedOver: await handOver(app, a, userIds, over, { dryRun: true }) } : {}) })
    if (!plan.ok) throw planError(plan)
    const handed = over ? { handedOver: await handOver(app, a, userIds, over) } : {}
    if (over && !(plan = planMembers(app, a, a.projectId, userIds, op, { adding: true })).ok) throw planError(plan) // the members may have changed while it handed over
    const powerful = grantsAdmin(plan) // TES-596 (third review): owner or admin, from the plan that is applied
    if (powerful) await confirmAdminRole(c, app, h, b, `Giving the ${plan.role?.label} role`)
    applyPlan(app, a, plan, op)
    if (powerful) noticeAdminRole(app, a.principal.kind === 'user' ? a.principal.user : null, `${grantees(plan)} the ${plan.role?.label} role in ${plan.project.name}`, { projects: [a.projectId] })
    return c.json({ dryRun: false, changed: plan.changes.some((x) => x.action !== 'unchanged' && x.action !== 'skip'), ...planOut(plan), ...handed, members: store.members(a.projectId) })
  })

  // ---------------------------------------------------------------- what somebody leaves (TES-985, src/identity/handover.ts)
  http.get('/v1/projects/:pid/hand-over', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    // Never an anonymous reader of a public dataset: the list says who works on what.
    if (a.principal.kind === 'anonymous') throw unauthorized('Sign in to the Studio or send a token')
    noStore(c)
    return c.json(handOverView(app, [a], readPeople(c.req.query('users'))))
  })
  http.post('/v1/projects/:pid/hand-over', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const from = readPeople(Array.isArray(b.from) ? b.from : typeof b.from === 'string' ? [b.from] : [])
    const over = readHandOver({ to: b.to, documents: b.documents })!
    const dryRun = dry(c, b)
    return c.json({ dryRun, people: await handOver(app, a, from, over, { dryRun }) })
  })

  http.patch('/v1/organizations/:oid/members', { dryRun: true }, async (c) => {
    const p = P(c)
    // TES-714: a credential limited to some projects changes roles in those projects only (readProjectIds).
    const caller = orgCaller(app, p, c.req.param('oid'), 'administrator', { write: true, limited: true })
    const oid = caller.organization.id
    const b = await body(c)
    const userIds = readUserIds(b.userIds)
    const op = organizationOp(app, caller, readMemberOp(b))
    const projectIds = readProjectIds(app, caller, b.projectIds)
    // Each project is judged with the caller's own access there (an organization token as itself, never as the
    // per-project view of another project).
    const principal = p
    const plans = projectIds.map((pid) => {
      if (!app.admin.project(pid) || orgs.ofProject(pid) !== oid || (caller.projects && !caller.projects.includes(pid))) return null
      return planMembers(app, id.access(principal, pid), pid, userIds, op, { adding: true })
    })
    const missing = projectIds.filter((_, i) => !plans[i])
    if (missing.length) throw new SepareError(404, 'not_found', `Project(s) not found in this organization: ${missing.join(', ')}`, { details: { projects: missing }, hint: `GET /v1/organizations/${oid}/projects lists its projects` })
    const results = (plans as ProjectPlan[])
    const dryRun = dry(c, b)
    const powerful = results.filter((plan) => plan.ok && grantsAdmin(plan)) // TES-596 (third review)
    if (!dryRun && powerful.length) await confirmAdminRole(c, app, h, b, `Giving the ${powerful[0].role?.label} role`)
    if (!dryRun) for (const plan of results) if (plan.ok) applyPlan(app, id.access(principal, plan.project.id), plan, op)
    if (!dryRun) for (const plan of powerful) noticeAdminRole(app, caller.user, `${grantees(plan)} the ${plan.role?.label} role in ${plan.project.name}`, { projects: [plan.project.id], organizations: [oid] })
    return c.json({
      dryRun, changed: !dryRun && results.some((r) => r.ok && r.changes.some((x) => x.action !== 'unchanged' && x.action !== 'skip')),
      results: results.map(planOut),
      summary: { projects: results.length, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length },
    })
  })
}

/** TES-596 (third review): does an applied plan give owner or admin to anyone who did not have it? */
function grantsAdmin(plan: ProjectPlan): boolean {
  return plan.role?.source === 'builtin' && (plan.role.label === 'owner' || plan.role.label === 'admin') && plan.changes.some((x) => x.action === 'add' || x.action === 'change')
}
const grantees = (plan: ProjectPlan) => plan.changes.filter((x) => x.action === 'add' || x.action === 'change').map((x) => x.email ?? x.userId).join(', ')

/** An organization-wide operation names a built-in role or an organization role (by id, so a project role of the same name never wins). */
function organizationOp(app: App, caller: OrgCaller, op: MemberOp): MemberOp {
  const store = app.identity.store
  if (op.kind === 'remove' || (BUILTIN_ROLES as string[]).includes(op.input)) return op
  if (op.input.startsWith('rol_')) throw badRequest('A project role applies in its own project only', undefined, 'Use PATCH /v1/projects/<id>/members for a project role, or pick a built-in or organization role')
  const r = op.input.startsWith('orl_') ? store.orgRole(caller.organization.id, op.input) : store.orgRoleByName(caller.organization.id, op.input)
  if (!r) throw new SepareError(400, 'unknown_role', `Unknown role "${op.input}" in this organization`, { details: { allowed: [...BUILTIN_ROLES, ...store.orgRoles(caller.organization.id).map((x) => x.id)] }, hint: 'A built-in role or a role of this organization (GET /v1/organizations/<id>/roles)' })
  return { kind: 'set', input: r.id }
}

/**
 * `projectIds`: a list of the organization's project ids, or "all" (every project that is not archived; TES-714: every
 * project of a caller's limit).
 */
function readProjectIds(app: App, caller: OrgCaller, v: unknown): string[] {
  if (v === 'all') return app.identity.orgs.projectIds(caller.organization.id).filter((pid) => !app.admin.project(pid)?.archivedAt && (!caller.projects || caller.projects.includes(pid)))
  if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x)) throw badRequest('projectIds must be a non-empty list of project ids, or "all"', undefined, `GET /v1/organizations/${caller.organization.id}/projects lists them`)
  const ids = [...new Set(v as string[])]
  if (ids.length > 200) throw badRequest(`At most 200 projects per request (got ${ids.length})`)
  return ids
}

// ---------------------------------------------------------------- bulk invitations (called by the existing routes)
type LinkFor = (r: { inviteUrl: string; emailSent: boolean }) => string | undefined
const dryOf = (h: Helpers, c: Context<Env>, b: Record<string, unknown>) => h.bool(c.req.query('dryRun')) || b.dryRun === true

/** POST /v1/projects/:pid/invitations with `emails`: one invitation per new address, with one role (the caller has admin). */
export async function bulkProjectInvite(app: App, h: Helpers, c: Context<Env>, a: Access, b: Record<string, any>, inviteOut: (i: Invitation) => unknown, linkFor: LinkFor) {
  const id = app.identity
  const orgs = id.orgs
  const emails = readEmails(b.emails)
  const ref: RoleRef = id.roleRef(a.projectId, b.roleId ?? b.role ?? 'editor')
  id.assertCanAssign(a, ref)
  const lines = planProjectInvites(app, a.projectId, emails)
  const project = app.project(a.projectId)
  const fresh = lines.filter((l) => l.status === 'invite')
  if (fresh.length) checkQuota(app, project.organizationId, 'members', fresh.filter((l) => { const u = app.admin.userByEmail(l.email); return !u || !orgs.role(project.organizationId, u.id) }).length)
  const role = { label: ref.label, source: ref.source, id: ref.roleId ?? ref.orgRoleId }
  if (dryOf(h, c, b)) return c.json({ dryRun: true, role, results: lines, summary: inviteSummary(lines) })
  const powerful = roleAdministers(ref) && lines.some((l) => l.status === 'invite') // TES-596 (third review)
  if (powerful) await confirmAdminRole(c, app, h, b, `Invitations with the ${ref.label} role`)
  const inviter = a.principal.kind === 'user' ? a.principal.user : null
  const results: (InviteLine & { invitation?: unknown; emailSent?: boolean; inviteUrl?: string; error?: { code: string; message: string } })[] = []
  for (const l of lines) {
    if (l.status !== 'invite') { results.push(l); continue }
    try {
      const r = await id.invite({ project, email: l.email, ref, inviter, access: a })
      results.push({ ...l, invitation: inviteOut(r.invitation), emailSent: r.emailSent, ...(linkFor(r) ? { inviteUrl: linkFor(r) } : {}) })
    } catch (e) {
      const err = e as SepareError
      results.push({ ...l, status: err.code === 'rate_limited' ? 'rate_limited' : l.status, error: { code: err.code ?? 'error', message: err.message } })
    }
  }
  const sent = results.filter((r) => r.invitation).length
  if (powerful && sent) noticeAdminRole(app, inviter, `${results.filter((r) => r.invitation).map((r) => r.email).join(', ')} invitations with the ${ref.label} role in ${project.name}`, { projects: [a.projectId] })
  return c.json({ dryRun: false, role, results, summary: { ...inviteSummary(results), sent } }, sent ? 201 : 200)
}

/**
 * POST /v1/organizations/:oid/members with `emails` (the caller is an organization administrator): known accounts are
 * added, new addresses invited; optionally with `projectRole` in `projectIds` (applied at once, or on acceptance).
 */
export async function bulkOrganizationInvite(app: App, h: Helpers, c: Context<Env>, caller: OrgCaller, b: Record<string, any>, human: (what: string) => void, inviteOut: (i: Invitation) => unknown, linkFor: LinkFor) {
  const id = app.identity
  const store = id.store
  const orgs = id.orgs
  const oid = caller.organization.id
  const emails = readEmails(b.emails)
  const role: OrganizationRole = b.role === undefined ? 'member' : b.role
  if (!isOrganizationRole(role)) throw badRequest(`role must be one of ${ORGANIZATION_ROLES.join(', ')}`)
  if (role === 'administrator') human('Making someone an organization administrator')
  // Optional roles in some of the organization's projects (one role for all of them).
  const grants: { projectId: string; ref: RoleRef }[] = []
  if (b.projectIds !== undefined && b.projectIds !== null && !(Array.isArray(b.projectIds) && !b.projectIds.length)) {
    const ids = readProjectIds(app, caller, b.projectIds)
    const op = organizationOp(app, caller, readMemberOp({ role: b.projectRole ?? 'editor' }))
    if (op.kind !== 'set') throw badRequest('projectRole must be a role')
    for (const pid of ids) {
      const project = app.admin.project(pid)
      if (!project || project.organizationId !== oid) throw new SepareError(404, 'not_found', `Project ${pid} not found in this organization`, { hint: `GET /v1/organizations/${oid}/projects lists its projects` })
      if (project.archivedAt) throw new SepareError(409, 'project_archived', `"${project.name}" is archived (read-only)`, { hint: 'Leave it out, or unarchive it first' })
      const ref = id.roleRef(pid, op.input)
      if (isOwnerRef(ref)) throw new SepareError(403, 'forbidden', 'Invitations to an organization cannot make project owners', { hint: 'Invite owners from the project (Settings › Members), as an owner of it' })
      grants.push({ projectId: pid, ref })
    }
  }
  const projectGrants: ProjectGrant[] = grants.map((g) => ({ projectId: g.projectId, role: g.ref.role, roleId: g.ref.roleId, orgRoleId: g.ref.orgRoleId }))
  const lines: InviteLine[] = emails.map((email): InviteLine => {
    if (!isEmail(email)) return { email, status: 'invalid' }
    const u = app.admin.userByEmail(email)
    if (u && mustSignIn(u) && (caller.superadmin || knownToOrganization(app, oid, u.id))) {
      if (orgs.role(oid, u.id)) return { email, status: 'member' }
      return { email, status: u.status === 'disabled' ? 'disabled' : 'add' }
    }
    if (id.store.pendingOrganizationInvitation(oid, email)) return { email, status: 'invited' }
    const wait = id.inviteRetryAfter({ projectId: null, organizationId: oid }, email)
    return wait ? { email, status: 'rate_limited', retryAfter: wait } : { email, status: 'invite' }
  })
  const joining = lines.filter((l) => l.status === 'invite' || l.status === 'add').length
  if (joining) checkQuota(app, oid, 'members', joining)
  const projectsOut = grants.map((g) => ({ projectId: g.projectId, name: app.admin.project(g.projectId)?.name ?? g.projectId, role: g.ref.label }))
  if (dryOf(h, c, b)) return c.json({ dryRun: true, role, projects: projectsOut, results: lines, summary: inviteSummary(lines) })
  // TES-596 (third review): administrator, or owner or admin in projects, is given by a person who confirms it.
  const powerful = (orgRoleAdministers(role) || grants.some((g) => roleAdministers(g.ref))) && lines.some((l) => l.status === 'invite' || l.status === 'add')
  if (powerful) await confirmAdminRole(c, app, h, b, orgRoleAdministers(role) ? 'Giving the administrator role' : 'Giving the admin role in projects')
  const p = organizationPrincipal(app, c.get('principal'))
  const results: (InviteLine & { invitation?: unknown; member?: unknown; emailSent?: boolean; inviteUrl?: string; error?: { code: string; message: string } })[] = []
  for (const l of lines) {
    if (l.status === 'add') {
      const u = app.admin.userByEmail(l.email)!
      orgs.setMember(oid, u.id, role)
      app.activity.record({ action: 'organization.member.added', organizationId: oid, actor: p, target: { type: 'user', id: u.id }, details: { email: u.email, role, bulk: true } })
      for (const g of grants) {
        const cur = store.grant(g.projectId, u.id)
        if (cur?.role === 'owner' && !cur.custom) continue
        store.setMember(g.projectId, u.id, g.ref.role, g.ref.roleId, g.ref.orgRoleId)
        app.activity.record({ action: cur ? 'member.role_changed' : 'member.added', projectId: g.projectId, actor: p, target: { type: 'user', id: u.id }, details: { email: u.email, ...(cur ? { from: cur.custom?.name ?? cur.role, to: g.ref.label } : { role: g.ref.label }), bulk: true } })
      }
      results.push({ ...l, member: { userId: u.id, email: u.email, name: u.name, role } })
      continue
    }
    if (l.status !== 'invite') { results.push(l); continue }
    try {
      const r = await id.inviteToOrganization({ organizationId: oid, email: l.email, role, inviter: caller.user, actor: p, projectGrants })
      const url = linkFor(r)
      results.push({ ...l, invitation: inviteOut(r.invitation), emailSent: r.emailSent, ...(url ? { inviteUrl: url } : {}) })
    } catch (e) {
      const err = e as SepareError
      results.push({ ...l, status: err.code === 'rate_limited' ? 'rate_limited' : l.status, error: { code: err.code ?? 'error', message: err.message } })
    }
  }
  const sent = results.filter((r) => r.invitation).length
  const added = results.filter((r) => r.member).length
  if (powerful && (sent || added)) noticeAdminRole(app, caller.user, `${results.filter((r) => r.invitation || r.member).map((r) => r.email).join(', ')} the ${orgRoleAdministers(role) ? 'administrator role' : `${grants.find((g) => roleAdministers(g.ref))!.ref.label} role in projects`} of ${caller.organization.name}`, { organizations: [oid], projects: grants.map((g) => g.projectId) })
  return c.json({ dryRun: false, role, projects: projectsOut, results, summary: { ...inviteSummary(results), sent, added } }, sent || added ? 201 : 200)
}
