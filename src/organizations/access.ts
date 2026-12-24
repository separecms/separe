// 0.18 (WS-O1): who a caller is in an organization, and the errors of the organizations contract
// (docs/guides/organizations.md). Project access (organization administrators are admin of every
// project, organization tokens act only in their organization) is Identity.access (src/identity/service.ts).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import type { ApiToken, User } from '../store/types.ts'
import { TOKEN_TYPES, tokenRolePermissions, inOrganizationScope, organizationReadOnlyIn, projectLimitIn, reachesProject, userReaches } from '../auth/permissions.ts'
import { SepareError, unauthorized } from '../lib/errors.ts'
import type { Organization, OrganizationRole, OrganizationToken } from './store.ts'

/**
 * The per-project view of an organization token: admin (administrator) or developer in every project of its organization.
 * TES-819: a digest's audience (`t.audience`, never a stored token) is that role, read only, in `publicDatasets` (the
 * project's datasets that are not private; none when the caller does not say) and without private types.
 */
export function orgTokenView(t: OrganizationToken, projectId: string, publicDatasets: string[] = []): ApiToken {
  if (t.audience) {
    return { id: t.id, projectId, label: t.label, prefix: t.prefix, role: t.audience, permissions: tokenRolePermissions(t.audience), datasets: publicDatasets, types: { read: TOKEN_TYPES.read, write: [] },
      createdBy: t.createdBy, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, credential: 'organization', organizationId: t.organizationId, agentPolicy: null }
  }
  const role = t.role === 'administrator' ? 'admin' as const : 'developer' as const
  return {
    id: t.id, projectId, label: t.label, prefix: t.prefix, role, permissions: tokenRolePermissions(role), datasets: null,
    createdBy: t.createdBy, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt, credential: 'organization', organizationId: t.organizationId,
    agentPolicy: t.agentPolicy ?? null, // 0.20 (WS-V, R-05): tokens it creates keep its approvals (withCreator)
  }
}

// ---------------------------------------------------------------- errors (documented in docs/reference/errors.md)
export const organizationNotFound = (id?: string) => new SepareError(404, 'organization_not_found', `Organization ${id ? `"${id}" ` : ''}not found`, {
  hint: 'GET /v1/organizations (MCP list_organizations) lists the organizations you belong to',
})
export const organizationSuspended = (org: Pick<Organization, 'id' | 'name'>) => new SepareError(423, 'organization_suspended', `Organization "${org.name}" is suspended: its projects are read-only`, {
  details: { organizationId: org.id }, hint: 'Reads and the delivery API keep working, and administrators can still take access away (revoke tokens, connections, invitations and preview links, remove members). Ask the instance admin (superadmin) to lift the suspension: PATCH /v1/organizations/<id> { "suspended": false }',
})
/**
 * 400 organization_required: a new project without `organizationId` and more than one organization to put it in.
 * `superadmin`: the instance admin, who is a member of none of them (TES-749: "you belong to several" was wrong there).
 */
export const organizationRequired = (organizations: { id: string; name: string }[], superadmin = false) => new SepareError(400, 'organization_required',
  superadmin ? 'Name the organization: the server has several and you are a member of none' : 'Name the organization: you belong to several', {
    details: { organizations }, hint: 'Pass "organizationId" (GET /v1/organizations or MCP list_organizations lists them)',
  })

/** TES-749 (F11): what frees each quota, for the hint. */
const QUOTA_HELP: Record<string, string> = {
  projects: 'Archive or transfer a project of the organization',
  members: 'Remove a member of the organization, or revoke a pending invitation',
  storageBytes: 'Delete files the organization no longer needs, or upload a smaller one',
  apiRequestsPerMonth: 'Wait for the next month (the count starts again on the 1st, UTC)',
}
const QUOTA_NAME: Record<string, string> = { projects: 'project', members: 'member', storageBytes: 'storage', apiRequestsPerMonth: 'monthly API request' }

/**
 * 409 (or 429) quota_exceeded. `adding`: what the refused request would have added; the message says that it would
 * pass the quota, not that the quota is used up, unless it is.
 */
export const quotaExceeded = (quota: string, limit: number, usage: number, status = 409, adding = 1) => {
  const name = QUOTA_NAME[quota] ?? quota
  const full = usage >= limit
  const unit = quota === 'storageBytes' ? ' bytes' : ''
  const message = full ? `The organization's ${name} quota is used up (${usage} of ${limit}${unit})`
    : `This would pass the organization's ${name} quota: ${usage} of ${limit}${unit} used, and this adds ${adding}${unit}`
  return new SepareError(status, 'quota_exceeded', message, {
    details: { quota, limit, usage, ...(full ? {} : { adding }) },
    hint: `${QUOTA_HELP[quota] ?? 'Free something up'}, or ask the instance admin (superadmin) for a higher quota: PATCH /v1/organizations/<id> { "quotas": { "${quota}": … } }`,
  })
}
export const lastAdministrator = () => new SepareError(409, 'last_administrator', 'An organization needs at least one administrator', {
  hint: 'Make another member administrator first (PATCH /v1/organizations/<id>/members/<userId> { "role": "administrator" })',
})
export const transferNotAllowed = (why: string) => new SepareError(403, 'transfer_not_allowed', why, {
  hint: 'A transfer needs the administrator role in the project\'s organization and the administrator or developer role in the target one (or the superadmin)',
})

/** What the caller is in one organization. */
export interface OrgCaller {
  organization: Organization
  /** Effective organization role (the superadmin counts as administrator). null = only through project memberships. */
  role: OrganizationRole | null
  superadmin: boolean
  /** The signed-in user (or the user an agent credential acts for); null for organization tokens. */
  user: User | null
  token: OrganizationToken | null
  /** True for agent credentials whose permissions exclude admin: organization writes are refused. */
  readOnly: boolean
  /** True when the caller is an agent (organization token, or a user principal tagged with an agent credential). */
  agent: boolean
  /**
   * TES-714: the projects of this organization the caller is limited to (an agent credential whose part here names
   * projects; ids of projects that left the organization are dropped), or null when it reaches the whole organization.
   * Routes that accept such a caller (orgCaller's `limited`) return only these projects' data.
   */
  projects: string[] | null
}

export type OrgNeed = 'read' | 'developer' | 'administrator' | 'superadmin'

/**
 * TES-714: the answer to a caller limited to some projects on a route that covers the whole organization (its settings,
 * tokens, connections, email, members and roles changes).
 */
export const limitedToProjects = (org: Pick<Organization, 'id' | 'name'>, projects: string[]) => new SepareError(403, 'limited_to_projects',
  `This connection is limited to some projects of "${org.name}": this covers the whole organization`, {
    details: { organizationId: org.id, projects },
    hint: 'Organization reads (overview, projects, members, activity, usage) answer with your projects\' data only. For organization-wide settings and changes, connect without a project limit for this organization (Account › Connections) or use an organization token',
  })

/**
 * Resolve the caller in an organization and check what they need. Callers who cannot see the organization get
 * 404 organization_not_found (whether it exists or not), so outsiders cannot probe ids. `write` also refuses
 * suspended organizations (423, except for the superadmin) and read-only agent credentials. `write: 'removes'`: the
 * route only takes access away (a token, a connection, an invitation, a membership), so a suspended organization's
 * administrators keep it (TES-894); such a route says so in its facts too (whileReadOnly, src/server/route-facts.ts).
 * TES-714: `limited` says the route serves a caller limited to some projects (caller.projects): it filters its answer to
 * them (callerProjectIds, limitedMemberIds) or acts in them only. Without it such a caller gets 403 limited_to_projects.
 */
export function orgCaller(app: App, p: Principal, organizationId: string, need: OrgNeed = 'read', opts: { write?: boolean | 'removes'; limited?: boolean } = {}): OrgCaller {
  if (p.kind === 'anonymous') throw unauthorized()
  const orgs = app.identity.orgs
  const org = orgs.get(organizationId)
  let caller: OrgCaller | null = null
  // TES-493: a see-as session limited to a project reaches no organization screen (the project admin has no rights there).
  if (org && p.kind === 'user' && p.projectScope) { /* not found below */ }
  else if (org && p.kind === 'user' && inOrganizationScope(p, org.id)) {
    // An instance admin's credential scoped to organizations is administrator there, but not the superadmin
    // (no quotas, suspension or new organizations through it).
    const instance = p.user.isInstanceAdmin
    const superadmin = instance && !p.organizationScope
    const role = instance ? 'administrator' : orgs.role(org.id, p.user.id) ?? null
    const visible = instance || role !== null || orgs.memberProjectIds(org.id, p.user.id).length > 0
    const limit = projectLimitIn(p, org.id)
    const projects = limit ? (() => { const ids = new Set(orgs.projectIds(org.id)); return limit.filter((pid) => ids.has(pid)) })() : null
    if (visible) caller = { organization: org, role, superadmin, user: p.user, token: null, readOnly: organizationReadOnlyIn(p, org.id), agent: !!p.agent, projects }
  } else if (org && p.kind === 'organization' && p.token.organizationId === org.id) {
    caller = { organization: org, role: p.token.role, superadmin: false, user: null, token: p.token, readOnly: false, agent: true, projects: null }
  }
  if (!caller) throw organizationNotFound(organizationId)
  const ok = need === 'read' ? true : need === 'superadmin' ? caller.superadmin
    : need === 'administrator' ? caller.role === 'administrator' : caller.role === 'administrator' || caller.role === 'developer'
  if (!ok) {
    const what = need === 'superadmin' ? 'the instance admin (superadmin)' : need === 'administrator' ? 'an organization administrator' : 'an organization administrator or developer'
    throw new SepareError(403, 'forbidden', `This needs ${what}`, { details: { required: need === 'superadmin' ? 'instance:admin' : `organization:${need}`, role: caller.role },
      hint: need === 'superadmin' ? 'Only the instance admin creates organizations, sets quotas and suspends organizations' : 'Ask an administrator of the organization' })
  }
  // TES-714: a caller limited to some projects reaches only the routes that filter their answer to those projects (or
  // act in them only); every other organization route refuses it, so a new route cannot forget the limit.
  if (caller.projects && !opts.limited) throw limitedToProjects(caller.organization, caller.projects)
  if (opts.write) {
    if (caller.readOnly) throw new SepareError(403, 'forbidden', 'This agent credential cannot change organizations (its permissions do not include admin)', { details: { required: 'admin' }, hint: 'Create a personal agent token with admin, or an organization token' })
    if (opts.write !== 'removes' && org!.suspendedAt && !caller.superadmin) throw organizationSuspended(org!)
  }
  return caller
}

/**
 * The projects a user can open: their memberships plus every project of the organizations they administer (the
 * superadmin: every project). `organizationId` narrows it to one organization (scoped agent credentials).
 */
/**
 * projectsForUser for a principal: narrowed by what the principal reaches (TES-446 organization scope, TES-493 the
 * project scope of a see-as session).
 */
export function projectsForPrincipal(app: App, p: Extract<Principal, { kind: 'user' }>): import('../store/types.ts').Project[] {
  return projectsForUser(app, p.user).filter((pr) => reachesProject(p, pr)) // TES-714: and a credential's project limit
}

/**
 * TES-714: the projects of the organization the caller sees: every project for administrators (the superadmin counts)
 * and organization tokens, the projects they are a member of otherwise; within a credential's project limit.
 */
export function callerProjectIds(app: App, caller: OrgCaller): string[] {
  const orgs = app.identity.orgs
  const oid = caller.organization.id
  const ids = caller.role === 'administrator' || caller.token ? orgs.projectIds(oid) : caller.user ? orgs.memberProjectIds(oid, caller.user.id) : []
  return caller.projects ? ids.filter((pid) => caller.projects!.includes(pid)) : ids
}

/**
 * TES-714: the organization members a caller limited to some projects may see: members of those projects (and the
 * caller). null for callers without a limit (the members route's own rules apply).
 */
export function limitedMemberIds(app: App, caller: OrgCaller): Set<string> | null {
  if (!caller.projects) return null
  const ids = new Set<string>(caller.user ? [caller.user.id] : [])
  for (const pid of caller.projects) for (const m of app.admin.members(pid)) ids.add(m.id)
  return ids
}

/** TES-714: how many members of the organization the caller may see (limitedMemberIds), or all of them without a limit. */
export function memberCountFor(app: App, caller: OrgCaller): number {
  const ids = limitedMemberIds(app, caller)
  if (!ids) return app.identity.orgs.memberCount(caller.organization.id)
  return app.identity.orgs.members(caller.organization.id).filter((m) => ids.has(m.userId)).length
}

/**
 * TES-714: the project and member counts of an organization as a principal may see them (GET /v1/organizations, MCP
 * list_organizations): a credential limited to some projects counts those projects and the members it may see.
 */
export function organizationCounts(app: App, p: Principal, organizationId: string): { projectCount: number; memberCount: number } {
  const orgs = app.identity.orgs
  const limit = projectLimitIn(p, organizationId)
  if (!limit) return { projectCount: orgs.projectCount(organizationId), memberCount: orgs.memberCount(organizationId) }
  const projects = orgs.projectIds(organizationId).filter((pid) => limit.includes(pid))
  const people = new Set(orgs.members(organizationId).map((m) => m.userId))
  const seen = new Set<string>()
  for (const pid of projects) for (const m of app.admin.members(pid)) if (people.has(m.id)) seen.add(m.id)
  if (p.kind === 'user' && people.has(p.user.id)) seen.add(p.user.id)
  return { projectCount: projects.length, memberCount: seen.size }
}
export function projectsForUser(app: App, user: User, organizationId?: string | null): import('../store/types.ts').Project[] {
  const orgs = app.identity.orgs
  const list = user.isInstanceAdmin ? app.admin.listProjects() : (() => {
    const ids = new Set(app.admin.projectsForUser(user.id).map((p) => p.id))
    for (const { organization, role } of orgs.forUser(user.id)) if (role === 'administrator') for (const pid of orgs.projectIds(organization.id)) ids.add(pid)
    return app.admin.listProjects().filter((p) => ids.has(p.id))
  })()
  // TES-582: a user object from a session holds what the session does not open (src/auth/sso/reach.ts).
  return list.filter((p) => (!organizationId || p.organizationId === organizationId) && userReaches(user, p.organizationId))
}

/**
 * WS-O3 (O3-03): is the user already part of the organization (an organization role, or a membership in one of its
 * projects)? People outside it are invited (they accept) rather than added, so adding someone reveals nothing about
 * accounts elsewhere on the instance.
 */
export function knownToOrganization(app: App, organizationId: string | null | undefined, userId: string): boolean {
  if (!organizationId) return false
  const orgs = app.identity.orgs
  return orgs.role(organizationId, userId) != null || orgs.memberProjectIds(organizationId, userId).length > 0
}

/** The organization of a principal that can only act in one (organization tokens, agent credentials that reach one). */
export function principalOrganization(p: Principal): string | null {
  if (p.kind === 'organization') return p.token.organizationId
  if (p.kind === 'user' && p.organizationScope?.length === 1) return p.organizationScope[0]
  return null
}


/** The organizations a principal can see, with its role in each (GET /v1/organizations, MCP list_organizations, /v1/auth/me). */
export function organizationsOf(app: App, p: Principal): { organization: Organization; role: OrganizationRole | null; member: boolean }[] {
  const orgs = app.identity.orgs
  if (p.kind === 'organization') { const o = orgs.get(p.token.organizationId); return o ? [{ organization: o, role: p.token.role, member: false }] : [] }
  if (p.kind === 'token') {
    const oid = p.token.organizationId ?? orgs.ofProject(p.token.projectId)
    const o = oid ? orgs.get(oid) : undefined
    return o ? [{ organization: o, role: p.token.credential === 'organization' ? (p.token.role === 'admin' ? 'administrator' : 'developer') : null, member: false }] : []
  }
  if (p.kind !== 'user') return []
  if (p.projectScope) {
    // TES-493: only the organizations of the projects in scope, by name (no role: organization screens are out of reach).
    const ids = new Set(p.projectScope.map((pid) => orgs.ofProject(pid)))
    return orgs.list().filter((o) => ids.has(o.id)).map((o) => ({ organization: o, role: null, member: false }))
  }
  if (p.user.isInstanceAdmin) {
    const mine = new Map(orgs.forUser(p.user.id).map((x) => [x.organization.id, x.role]))
    return orgs.list().filter((o) => inOrganizationScope(p, o.id)).map((o) => ({ organization: o, role: 'administrator' as const, member: mine.get(o.id) != null }))
  }
  return orgs.forUser(p.user.id).filter((x) => inOrganizationScope(p, x.organization.id)).map((x) => ({ ...x, member: x.role !== null }))
}

/** Short reference of a project's organization (GET /v1/projects/:pid, project lists). */
export function organizationRef(app: App, organizationId: string) {
  const o = app.identity.orgs.get(organizationId)
  return o ? { id: o.id, name: o.name, slug: o.slug, ...(o.suspendedAt ? { suspended: true } : {}) } : null
}

