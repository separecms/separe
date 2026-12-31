// WS-O (TES-201): what an MCP caller is. A project token acts in one project; a user-level credential (personal access
// token, multi-project OAuth grant) acts as its user in the user's projects, each time intersected with its own scopes.
// Everything downstream sees ordinary per-project Access objects with a token principal, so the existing permission,
// dataset, type-scope, review-queue and activity code applies unchanged.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { expand, intersectScope, isScopedAccess, isSuperadmin, resolveAccess } from '../auth/permissions.ts'
import type { AgentPolicy, AgentTag, ApiToken, Project, User } from '../store/types.ts'
import { datasetScope, orphanedInstanceScope, type CredentialScope, type PersonalToken } from '../agent/credentials.ts'
import { activePart, credentialReach, partDenial, partUnavailable, personalAgentAccessAllowed, type OrganizationReach } from '../agent/reach.ts' // TES-446
import type { SepareError } from '../lib/errors.ts'
import { agents } from '../agent/index.ts'
import { EMPTY_POLICY, storedPolicy, unionAsks } from './policy.ts'
import { projectsForPrincipal, projectsForUser } from '../organizations/access.ts' // 0.18 (WS-O1)
import { personalAccessFresh } from '../auth/sso/reach.ts' // TES-582
import type { OrganizationToken } from '../organizations/store.ts'
import { serverCredential, serverCredentialById } from '../mcp-servers/access.ts' // TES-1012
import { instanceTokenReaches, instanceTokenStatus, type InstanceToken } from '../identity/instance-tokens.ts' // TES-475

export interface McpCredential {
  /** token = project token (API or one-project OAuth grant); personal = user-level; local = an in-process call with the caller's resolved access; organization = organization token (0.18); instance = instance token (TES-475) */
  kind: 'token' | 'personal' | 'local' | 'organization' | 'instance'
  id: string
  label: string
  /** The user a personal credential acts for (or who approved an OAuth grant); null for plain project tokens. */
  user: User | null
  /** OAuth client name when the credential comes from a grant. */
  client: string | null
  policy: AgentPolicy
  /** True when the credential can reach more than one project (tools then need a `project` argument). */
  multi: boolean
  /** Projects the credential can act in, in a stable order. */
  projects(): Project[]
  /** Per-project access (null when the credential cannot act there). */
  access(projectId: string): Access | null
  /** The project used when a call names none (single-project credentials, the connection's ?project=, or the first of several). */
  defaultProjectId(): string | null
  /** TES-446: true when the connection named its default project (/mcp?project=…): project tools may leave `project` out. */
  pinned?: boolean
  /**
   * TES-446: why the credential cannot act in a project it could otherwise reach (its organization revoked the
   * connection or turned off personal agent access), as the error to return; null when there is no such reason.
   */
  denial?(projectId: string): SepareError | null
  /** TES-446: the organizations a user-level credential reaches, with the status of each part (null for other credentials). */
  organizations?(): OrganizationReach[]
  /** TES-446: a user-level credential's scope (all organizations, chosen ones, or the instance). */
  scope?: CredentialScope
  /**
   * TES-551 (M3): the custom agent a linked project token acts as: only the agent's tools are listed and callable (its
   * toolsets, allow and deny), and its requireApproval is part of `policy`.
   */
  agent?: { id: string; slug: string; name: string; tools: { toolsets: string[]; allow?: string[]; deny?: string[] } }
  /**
   * TES-1012: the custom MCP server the credential opens (src/mcp-servers/): its tools are the only ones, and there are
   * no resources, prompts, tasks or subscriptions.
   */
  server?: { id: string; title: string; description: string; instructions: string; summary: string; definition: import('../mcp-servers/model.ts').ServerDefinition; tools: readonly string[] }
  /** Instance-level principal (users, modules, organizations), when the credential may act at instance level (the superadmin). */
  instancePrincipal(): Principal | null
  /**
   * TES-475: the principal for read-only instance operations (get_instance_status,
   * backup status): an `ops` instance token. Credentials without it fall back to instancePrincipal() (opsPrincipalOf).
   */
  opsPrincipal?(): Principal | null
  /**
   * 0.18 (WS-O1): the principal for organization routes (create projects, invite members, transfer, usage): the user of
   * a personal credential (scoped to its organization), or the organization token itself. null for project tokens.
   * TES-714: a personal credential's principal carries the projects each organization part is limited to
   * (organizationProjects), so organization routes filter their answers to them (OrgCaller.projects).
   */
  organizationPrincipal(): Principal | null
  /** 0.18 (WS-O1): the one organization the credential acts in (null = several, none, or the instance scope). */
  organizationId: string | null
  /** For approval requests: how to find this credential again. */
  ref: { kind: 'token' | 'personal'; id: string }
}

const tag = (id: string, label: string, extra: Partial<AgentTag> = {}): AgentTag => ({ kind: 'token', tokenId: id, label, via: 'mcp', ...extra })

/** The credential behind a /mcp principal, or null (anonymous, cookie sessions). */
export function mcpCredential(app: App, p: Principal): McpCredential | null {
  if (p.kind === 'token' && p.token.mcpServer) return serverCredential(app, p.token) // TES-1012
  if (p.kind === 'token') return fromToken(app, p.token)
  if (p.kind === 'personal') return fromPersonal(app, p.user, p.credential, p.client ?? agents(app).oauth.clientNameForPersonal(p.credential.id) ?? null)
  if (p.kind === 'organization') return fromOrganization(app, p.token)
  if (p.kind === 'instance') return fromInstance(app, p.token)
  return null
}

/** A project token (API token or one-project OAuth grant, already intersected with the approving user). */
export function fromToken(app: App, token: ApiToken): McpCredential {
  if (token.mcpServer) { const s = serverCredential(app, token); if (s) return s } // TES-1012; without its server the token has no access (resolveAccess)
  const svc = agents(app)
  const client = svc.oauth.clientNameForToken(token.id) ?? null
  const user = token.createdBy && client ? app.admin.userById(token.createdBy) ?? null : null
  // TES-446: a one-project OAuth grant is personal agent access: its organization can turn it off.
  const oid = app.admin.project(token.projectId)?.organizationId ?? null
  const off = (): 'disabled' | 'sso' | null => (!client ? null : !personalAgentAccessAllowed(app, oid) ? 'disabled' : token.createdBy && !personalAccessFresh(app, token.createdBy, oid) ? 'sso' : null) // TES-582
  // TES-551 (M3): a token linked to a custom agent acts as it: the agent's access, kill switches, tools and approvals.
  const agent = token.actsAsAgentId ? app.identity.agentOfToken?.(token) ?? null : null
  const linkProblem = () => (token.actsAsAgentId ? app.identity.agentLinkProblem?.(token) ?? null : null)
  const policy = storedPolicy(token.agentPolicy ?? null)
  return {
    kind: 'token', id: token.id, label: token.label, user, client, multi: false,
    policy: agent ? { ...policy, requireApproval: token.agentPolicy ? unionAsks(policy.requireApproval, agent.requireApproval) : [...agent.requireApproval] } : policy,
    ...(agent ? { agent: { id: agent.id, slug: agent.slug, name: agent.name, tools: agent.tools } } : {}),
    projects: () => [app.project(token.projectId)],
    access: (pid) => {
      if (pid !== token.projectId || off() || linkProblem()) return null
      const a = { ...resolveAccess({ kind: 'token', token, via: 'mcp' }, pid, () => undefined, app.identity.aiContext?.(pid)), agent: svc.tagFor(token, 'mcp') }
      return token.actsAsAgentId && app.identity.agentLink ? app.identity.agentLink(a) : a
    },
    denial: (pid) => { const why = off(); return pid !== token.projectId ? null : why && oid ? partUnavailable(app, oid, why, pid) : linkProblem() },
    defaultProjectId: () => token.projectId,
    instancePrincipal: () => null,
    organizationPrincipal: () => null,
    organizationId: app.admin.project(token.projectId)?.organizationId ?? null,
    ref: { kind: 'token', id: token.id },
  }
}

/**
 * 0.18 (WS-O1): an organization token: every project of its organization (admin or developer in each), and the
 * organization's own routes (create projects, members, usage). Approval requests refer to it as a token.
 */
function fromOrganization(app: App, token: OrganizationToken): McpCredential {
  const orgs = app.identity.orgs
  const principal: Principal = { kind: 'organization', token, via: 'mcp' }
  const projects = () => orgs.projectIds(token.organizationId).map((pid) => app.project(pid)).sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt))
  return {
    kind: 'organization', id: token.id, label: token.label, user: null, client: null, policy: storedPolicy(token.agentPolicy ?? null), // 0.20 (WS-V, R-05)
    get multi() { return projects().length !== 1 },
    projects,
    access: (pid) => {
      const a = app.identity.access(principal, pid)
      return a.perms.size ? { ...a, agent: tag(token.id, token.label) } : null
    },
    defaultProjectId: () => projects()[0]?.id ?? null,
    instancePrincipal: () => null,
    organizationPrincipal: () => principal,
    organizationId: token.organizationId,
    ref: { kind: 'token', id: token.id },
  }
}

/** TES-475: who may run the read-only instance operations tools: an `ops` instance token, or the instance admin. */
export const opsPrincipalOf = (cred: McpCredential): Principal | null => cred.opsPrincipal?.() ?? cred.instancePrincipal()

/**
 * TES-475: an instance token. `read`: every project in its reach, each as a read token (Identity.access); `ops`: no
 * project, only the read-only instance operations tools (opsPrincipal). It never acts at instance level otherwise and
 * never in organizations. Approval requests refer to it as a token (its tools are read-only).
 */
function fromInstance(app: App, token: InstanceToken): McpCredential {
  const principal: Principal = { kind: 'instance', token, via: 'mcp' }
  const projects = () => token.scope !== 'read' ? [] : app.admin.listProjects().filter((p) => instanceTokenReaches(token, p.organizationId))
    .map((p) => app.project(p.id)).sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt))
  return {
    kind: 'instance', id: token.id, label: token.label, user: null, client: null, policy: { ...EMPTY_POLICY },
    get multi() { return projects().length !== 1 },
    projects,
    access: (pid) => {
      const a = app.identity.access(principal, pid)
      return a.perms.size ? { ...a, agent: tag(token.id, token.label) } : null
    },
    defaultProjectId: () => projects()[0]?.id ?? null,
    instancePrincipal: () => null,
    opsPrincipal: () => (token.scope === 'ops' ? principal : null),
    organizationPrincipal: () => null,
    organizationId: token.organizations?.length === 1 ? token.organizations[0] : null,
    ref: { kind: 'token', id: token.id },
  }
}

/**
 * The per-project token view of a user-level credential: the user's access there ∩ the credential's own scopes ∩ the
 * part of the project's organization (TES-446: its project list and permission cap; none when the organization revoked
 * the connection or turned off personal agent access).
 */
export function personalTokenFor(app: App, user: User, pat: PersonalToken, projectId: string): ApiToken | null {
  const project = app.admin.project(projectId)
  if (!project) return null
  if (orphanedInstanceScope(pat, user)) return null // WS-O3 (O3-02): instance scope without an instance admin
  const part = activePart(app, pat, project.organizationId)
  if (!part || (part.projects && !part.projects.includes(projectId))) return null
  const ua = app.identity.userAccess(projectId, user)
  if (!ua) return null
  const patPerms = pat.permissions ? expand(pat.permissions) : null
  const partPerms = part.permissions ? expand(part.permissions) : null
  const permissions = [...ua.perms].filter((p) => (!patPerms || patPerms.has(p)) && (!partPerms || partPerms.has(p)))
  return {
    id: pat.id, projectId, label: pat.label, prefix: pat.prefix, permissions, datasets: intersectScope(datasetScope(pat, projectId), ua.datasets), // WS-G (TES-206): per-project scopes
    createdBy: user.id, createdAt: pat.createdAt, lastUsedAt: pat.lastUsedAt, rateLimit: pat.rateLimit,
    // C15: the credential's own type scope (private content only when granted; WS-S, TES-217 R-01: admin users'
    // credentials with admin keep all) and the user's, both apply.
    types: pat.types, userTypes: ua.types,
    writeScope: pat.writeScope, userWriteScopes: ua.writeScopes, // TES-583: its own limit and the person's, both apply
    agentPolicy: pat.policy, userId: user.id, credential: 'personal',
  }
}

/**
 * TES-718: the access of a principal in one project for reads above the project (the organization overview, the
 * organization's activity log). A person's agent connection (personal agent token or OAuth) reads there what it reads
 * in the project: with its own permission cap and its dataset and type scopes, not with the person's whole access.
 * Every other principal: its own access. `narrowed` says the connection has a dataset or type scope in this project.
 */
export function connectionAccess(app: App, p: Principal, projectId: string): { access: Access; narrowed: boolean } {
  if (p.kind === 'user' && p.agent?.tokenId && !p.seeAs) {
    const pat = agents(app).credentials.personal(p.agent.tokenId)
    const token = pat ? personalTokenFor(app, p.user, pat, projectId) : null
    if (token) {
      const access = resolveAccess({ kind: 'token', token, via: 'mcp' }, projectId, () => undefined, app.identity.aiContext?.(projectId))
      return { access, narrowed: isScopedAccess(access) }
    }
  }
  return { access: app.identity.access(p, projectId), narrowed: false }
}

export function fromPersonal(app: App, user: User, pat: PersonalToken, client: string | null): McpCredential {
  const orphaned = orphanedInstanceScope(pat, user) // WS-O3 (O3-02): reaches no project and no organization
  const projects = () => {
    if (orphaned) return []
    // 0.18 (WS-O1): the user's projects (organization administrators: every project of the organization); TES-446: in
    // every organization the credential reaches, each limited by its part.
    const all = projectsForUser(app, user).filter((p) => { const part = activePart(app, pat, p.organizationId); return !!part && (!part.projects || part.projects.includes(p.id)) })
    // WS-G (TES-209): archived projects stay reachable (read, unarchive) but come last, so they are never the default.
    return all.map((p) => app.project(p.id)).sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt))
  }
  const reach = () => (orphaned ? [] : credentialReach(app, user, pat))
  const access = (pid: string): Access | null => {
    const token = personalTokenFor(app, user, pat, pid)
    if (!token) return null
    return { ...resolveAccess({ kind: 'token', token, via: 'mcp' }, pid, () => undefined, app.identity.aiContext?.(pid)), agent: tag(pat.id, pat.label, { userId: user.id, ...(client ? { client } : {}) }) }
  }
  // 0.18 (WS-O1): an instance admin's credential keeps the instance scope only when it is not limited to organizations.
  const adminPerms = !pat.permissions || pat.permissions.includes('admin')
  const instance = user.isInstanceAdmin && pat.scope === 'instance' && adminPerms
  const agentTag = () => tag(pat.id, pat.label, { userId: user.id, ...(client ? { client } : {}) })
  /** TES-446: the organization principal: scoped to the organizations reached (instance scope: unscoped minus the ones that revoked it). */
  const organizationPrincipal = (): Principal | null => {
    if (orphaned) return null
    const r = reach()
    const active = r.filter((o) => o.status === 'active')
    const readOnly = adminPerms ? active.filter((o) => o.permissions && !o.permissions.includes('admin')).map((o) => o.id) : true
    // TES-714: the parts limited to some projects; organization reads there return only those projects' data.
    const limited = active.filter((o) => o.projects)
    const limit = limited.length ? { organizationProjects: Object.fromEntries(limited.map((o) => [o.id, o.projects!])) } : {}
    if (pat.scope === 'instance') return { kind: 'user', user, agent: agentTag(), organizationExcluded: r.filter((o) => o.status !== 'active').map((o) => o.id), organizationReadOnly: readOnly, ...limit }
    return { kind: 'user', user, agent: agentTag(), organizationScope: active.map((o) => o.id), organizationReadOnly: readOnly, ...limit }
  }
  const projectPart = (pid: string) => app.admin.project(pid)?.organizationId
  return {
    kind: 'personal', id: pat.id, label: pat.label, user, client, policy: pat.policy,
    get multi() { return projects().length !== 1 },
    projects, access,
    defaultProjectId: () => projects()[0]?.id ?? null,
    denial: (pid) => {
      const oid = projectPart(pid)
      if (!oid || orphaned || !app.identity.userAccess(pid, user)) return null
      const why = partDenial(app, pat, oid)
      return why && why !== 'not_granted' ? partUnavailable(app, oid, why, pid) : null
    },
    organizations: reach, scope: pat.scope,
    // TES-717: a connection limited to some projects of any organization is not the instance admin: the instance
    // routes and tools cover every organization and cannot filter to those projects.
    instancePrincipal: () => (instance && !reach().some((o) => o.status === 'active' && o.projects) ? { kind: 'user', user, agent: agentTag() } : null),
    organizationPrincipal,
    get organizationId() { if (pat.scope === 'instance') return null; const a = reach().filter((o) => o.status === 'active'); return a.length === 1 ? a[0].id : null },
    ref: { kind: 'personal', id: pat.id },
  }
}

/**
 * TES-781: the person signed in to the Studio, as the instance-scope assistant acts for them (an in-process call,
 * kind "local"): `p` is their session principal with the assistant's tag. Their projects with their access in each,
 * the organization routes as themselves (each route checks their role there), and the instance routes only for the
 * instance admin. Nothing reaches further than the person's own session.
 */
export function fromStudioPerson(app: App, p: Extract<Principal, { kind: 'user' }>): McpCredential {
  const projects = () => projectsForPrincipal(app, p).map((pr) => app.project(pr.id)).sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt))
  const admin = isSuperadmin(p)
  return {
    kind: 'local', id: `user:${p.user.id}`, label: p.user.name || p.user.email, user: p.user, client: null, policy: { ...EMPTY_POLICY },
    get multi() { return projects().length !== 1 },
    projects,
    access: (pid) => { const a = app.identity.access(p, pid); return a.perms.size ? a : null },
    defaultProjectId: () => null,
    instancePrincipal: () => (admin ? p : null),
    opsPrincipal: () => (admin ? p : null),
    organizationPrincipal: () => p,
    organizationId: null,
    ref: { kind: 'personal', id: `user:${p.user.id}` },
  }
}

/**
 * TES-446: a credential with a default project (/mcp?project=<id>): project tools default to it, the server
 * instructions and get_project_context describe it, other projects stay reachable with `project`.
 */
export function withDefaultProject(cred: McpCredential, projectId: string): McpCredential {
  return Object.create(cred, {
    defaultProjectId: { value: () => projectId },
    pinned: { value: true },
  }) as McpCredential
}

/**
 * Rebuild a credential from an approval request's reference (the token must still exist and its user be active).
 * TES-694: a request outside projects has no project; an organization token is then found in `organizationId`.
 */
export function credentialFromRef(app: App, ref: { kind: 'token' | 'personal'; id: string }, projectId: string | null, organizationId?: string | null): McpCredential | null {
  const svc = agents(app)
  if (ref.kind === 'personal') {
    const pat = svc.credentials.personal(ref.id)
    const user = pat && app.admin.userById(pat.userId)
    if (!pat || !user || user.status !== 'active' || (pat.expiresAt && pat.expiresAt < new Date().toISOString())) return null
    return fromPersonal(app, user, pat, svc.oauth.clientNameForPersonal(pat.id) ?? null)
  }
  // TES-1012: a call held for a custom MCP server runs with the server's limits as they are now.
  if (ref.id.startsWith('mst_')) return serverCredentialById(app, ref.id)
  const grant = svc.oauth.serverGrant(ref.id)
  if (grant) return serverCredentialById(app, ref.id, grant)
  // TES-475: an instance token (its approval requests are filed as token requests).
  if (ref.id.startsWith('itk_')) {
    const it = app.identity.instanceTokens.get(ref.id)
    return it && instanceTokenStatus(it) === 'active' ? fromInstance(app, it) : null
  }
  const token = projectId ? app.admin.tokens(projectId).find((t) => t.id === ref.id) : undefined
  if (!token) {
    // 0.18 (WS-O1): an organization token (its approval requests are filed as token requests).
    const oid = projectId ? app.identity.orgs.ofProject(projectId) : organizationId ?? null
    const ot = oid ? app.identity.orgs.token(oid, ref.id) : undefined
    return ot && (!ot.expiresAt || ot.expiresAt > new Date().toISOString()) ? fromOrganization(app, ot) : null
  }
  const effective = svc.oauth.effectiveToken(token)
  return effective ? fromToken(app, effective) : null
}

/**
 * 0.20 (WS-V, R-08): the access an MCP call's credential has in `projectId` now, for calls that run a long time
 * (wait_for_changes). `revoked`: the credential was revoked or has expired, or its user was disabled. `lost`: the
 * credential is valid but can no longer act in the project (a transfer to another organization, a removed membership,
 * a narrowed scope).
 */
export function recheckAccess(app: App, access: Access, projectId: string): { access: Access } | { lost: 'revoked' | 'project' } {
  const p = access.principal
  if (p.kind !== 'token') return { access }
  const t = p.token
  const now = new Date().toISOString()
  let cred: McpCredential | null
  if (t.credential === 'instance') {
    // TES-475: still active (not revoked or expired), and the project still in its reach.
    const it = app.identity.instanceTokens.get(t.id)
    if (!it || instanceTokenStatus(it) !== 'active') return { lost: 'revoked' }
    cred = fromInstance(app, it)
  } else if (t.credential === 'organization') {
    // Looked up in the token's own organization: after a transfer the token still exists, the project is elsewhere.
    const ot = t.organizationId ? app.identity.orgs.token(t.organizationId, t.id) : undefined
    if (!ot || (ot.expiresAt && ot.expiresAt <= now)) return { lost: 'revoked' }
    cred = fromOrganization(app, ot)
  } else if (t.credential === 'personal') {
    cred = credentialFromRef(app, { kind: 'personal', id: t.id }, projectId)
    if (!cred) return { lost: 'revoked' }
  } else {
    const row = app.admin.db.prepare('SELECT expires_at FROM api_tokens WHERE id = ? AND project_id = ?').get(t.id, projectId) as { expires_at: string | null } | undefined
    if (!row || (row.expires_at && row.expires_at <= now)) return { lost: 'revoked' }
    cred = credentialFromRef(app, { kind: 'token', id: t.id }, projectId)
    if (!cred) return { lost: 'revoked' } // an OAuth grant whose user was disabled or left
  }
  const next = cred.access(projectId)
  if (!next || !next.perms.size) return { lost: 'project' }
  return { access: next }
}
