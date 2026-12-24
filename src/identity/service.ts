// Identity service (WS-B): roles, invitations, password reset, email change, TOTP 2FA, audit wiring.
// Routes live in src/server/routes/identity.ts and src/server/routes/auth.ts; persistence in identity-store.ts.
import { randomSecret, sha256 } from '../lib/ids.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { hashPassword, verifyPassword } from '../auth/password.ts'
import { SeeAsStore } from './see-as.ts' // TES-493
import { CUSTOM_ROLE_PERMISSIONS, ROLE_PERMISSIONS, UNRESTRICTED, parseTypeScope, resolveAccess, inOrganizationScope, inProjectScope, projectLimitIn, type Access, type AiAccessContext, type CustomRole, type Grant, type Principal, type TypeScope } from '../auth/permissions.ts'
import { assertWriteScopeAvailable, NO_WRITE_SCOPES, parseWriteScope, type WriteScope } from '../auth/write-scope.ts' // TES-583
import { OrganizationStore, type OrganizationRole } from '../organizations/store.ts' // 0.18 (WS-O1)
import { orgTokenView, quotaExceeded } from '../organizations/access.ts' // 0.18 (WS-O1); quotaExceeded: WS-O3
import { InstanceTokenStore, instanceTokenStatus, instanceTokenView } from './instance-tokens.ts' // TES-475
import { newTotpSecret, otpauthUrl, base32Decode, verifyTotp, newRecoveryCodes, hashRecoveryCode } from '../auth/crypto.ts'
import { seal, unseal } from '../lib/secrets.ts'
import { RateLimiter, networkKey } from '../lib/rate-limit.ts'
import type { ApiToken } from '../store/types.ts'
import { IdentityStore, type Invitation, type ProjectGrant } from '../store/sqlite/identity-store.ts'
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import { tx } from '../store/sqlite/db.ts'
import type { Permission, Project, Role, User } from '../store/types.ts'
import { PERMISSIONS } from '../store/types.ts'
import { Mailer, defaultMailer, isEmail } from '../email/mailer.ts'
import { inviteEmail, resetEmail, emailChangeEmail, emailChangeNoticeEmail, securityNoticeEmail } from '../email/templates.ts'
import { accountDetails, principalText, type AccountDetailsInput } from '../email/details.ts' // 2026-12-01: the Details block of account emails
import { ActivityLog, type ActivityInput } from '../activity/log.ts'
import { forgetDevices, linkUrl, revokeMagicLinks } from '../auth/magic-link.ts' // TES-537
import { NOTHING_REVOKED, createdTokensNotice, recoveryDetails, recoverySentence, type Recovery } from '../auth/recovery-text.ts' // TES-597

/** TES-835: the Studio warns and an email goes out when this many recovery codes or fewer are left. */
export const RECOVERY_LOW = 3
export const BUILTIN_ROLES: Role[] = ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer']
/** An invitation is valid for seven days. */
const INVITE_TTL_MS = 7 * 864e5
const RESET_TTL_MS = 60 * 60e3
const ADMIN_RESET_TTL_MS = 24 * 60 * 60e3
const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60e3
/** TES-530: invitation emails per address and place an hour, and resends per invitation (counted in the email log). */
const INVITE_WINDOW_MS = 60 * 60e3
const INVITES_PER_HOUR = 5
const INVITE_RESENDS_PER_HOUR = 3
/** An address as a mailbox: lower case, without a `+tag` (ann+1@x.test and Ann@X.test are one inbox). */
const normalizedAddress = (a: string) => { const s = a.trim().toLowerCase(); const at = s.lastIndexOf('@'); return at > 0 ? s.slice(0, at).replace(/\+.*$/, '') + s.slice(at) : s }
const CHALLENGE_TTL_MS = 5 * 60e3
/** TES-537: how recent a sign-in confirms a sensitive change for an account without a password (Identity.reauth). */
export const RECENT_SIGN_IN_MS = 10 * 60e3

/** TES-602: failed sign-ins (passwords and second factors) per network, across accounts: 50 in 15 minutes, 200 a day. */
export const LOGIN_NETWORK_LIMITS = [{ limit: 50, windowMs: 15 * 60e3 }, { limit: 200, windowMs: 24 * 3600e3 }]
/** TES-602: 429 for a network over LOGIN_NETWORK_LIMITS (Retry-After in seconds). */
export const loginNetworkLimited = (retryAfter: number) => new SepareError(429, 'rate_limited', 'Too many failed sign-ins from your network; try again later', {
  details: { retryAfter, scope: 'network' }, headers: { 'Retry-After': String(retryAfter) },
  hint: 'Many sign-ins from this network (one IPv4 address, or one IPv6 /64) failed recently, across accounts. Wait for Retry-After seconds, or sign in from a browser that signed in to your account here before; a forgotten password is reset with Forgot password' })

const MIN_PASSWORD = 10
const emailChangeAdminOnly = () => new SepareError(403, 'instance_admin_required', 'Only an instance admin can change an account\'s email address',
  { hint: 'Ask an instance admin to change it in Server admin › Users (PATCH /v1/instance/users/:id)' })

/**
 * A role reference from the API: a built-in role name, a project role, or (feat/org-roles) an organization role of the
 * project's organization. With a custom role, `role` is the fallback ("viewer") should the role be deleted.
 */
export interface RoleRef { role: Role; roleId: string | null; orgRoleId: string | null; label: string; source: 'builtin' | CustomRole['source'] }
/** The built-in owner role (only owners give or take it). */
export const isOwnerRef = (r: Pick<RoleRef, 'role' | 'roleId' | 'orgRoleId'>) => r.role === 'owner' && !r.roleId && !r.orgRoleId

interface RoleInput { name?: string; description?: string; permissions?: Permission[]; datasets?: string[] | null; types?: unknown; /** TES-583 */ writeScope?: unknown }

/** TES-537: the sign-in methods an invitation is accepted under (src/auth/sign-in-methods.ts decides them for the server). */
export interface SignInChoice { password: boolean; magicLink: boolean }
const PASSWORD_ONLY: SignInChoice = { password: true, magicLink: false }
/**
 * Must the person sign in to accept an invitation to `existing`? Every account that exists and is not a pending
 * invitation (status `invited`): an invitation never sets credentials for, or starts a session as, an existing active
 * account, whatever the sign-in methods are (TES-537 review: an invitation link may have been shown to an admin, and
 * a passwordless account would otherwise be claimed with it). Such an account signs in first; one that cannot (no
 * password, links off) gets back in through its own address: Forgot password, or a sign-in link.
 */
export const mustSignIn = (existing: (User & { passwordHash: string | null }) | undefined) =>
  !!existing && (!!existing.passwordHash || existing.status !== 'invited')

export function checkPassword(p: unknown): string {
  const s = String(p ?? '')
  if (s.length < MIN_PASSWORD) throw badRequest(`Password must be at least ${MIN_PASSWORD} characters`)
  if (s.length > 1024) throw badRequest('Password is too long')
  return s
}

/** 2026-12-01: who made an administrator's change ("ann@x.test (administrator)"), for the Details block. */
function adminText(by: ActivityInput['actor'] | undefined): string {
  if (by && 'user' in by) return principalText(by as Principal, 'administrator') ?? 'An administrator'
  if (by && 'token' in by) return principalText(by as Principal) ?? 'An administrator'
  return by && 'label' in by && by.label ? String(by.label) : 'An administrator'
}

/** What a sign-in began with, before a second factor. */
export type FirstFactor = 'password' | 'magic_link' | 'sso'
/** TES-582: a finished sign-in at an organization's provider that waits for the second factor. */
export interface SsoSignIn { connectionId: string; at: string }

export class Identity {
  store: IdentityStore
  /** 0.18 (WS-O1): organizations, members, organization tokens and usage. */
  orgs: OrganizationStore
  /** TES-475: instance tokens (tsi_…). */
  instanceTokens: InstanceTokenStore
  /** TES-493: "See as another user" (src/identity/see-as.ts). */
  seeAs: SeeAsStore
  admin: AdminStore
  mailer: Mailer
  /** The activity log (src/activity/); every module records through `app.activity.record()`. */
  activity: ActivityLog
  publicUrl: string
  /** Throttles (in memory, per process). */
  limits = {
    login: new RateLimiter([{ limit: 10, windowMs: 15 * 60e3 }]),
    loginEmail: new RateLimiter([{ limit: 30, windowMs: 15 * 60e3 }]),
    /**
     * TES-602: failed sign-ins of one network (networkKey: an IPv4 address, an IPv6 /64) across every account: a host
     * that tries a few passwords against many addresses. Checked before the password hash, so a refused attempt costs no scrypt.
     */
    loginNetwork: new RateLimiter(LOGIN_NETWORK_LIMITS),
    forgotIp: new RateLimiter([{ limit: 5, windowMs: 15 * 60e3 }]),
    forgotEmail: new RateLimiter([{ limit: 3, windowMs: 60 * 60e3 }]),
    ticket: new RateLimiter([{ limit: 30, windowMs: 15 * 60e3 }]),
    twoFactor: new RateLimiter([{ limit: 5, windowMs: 15 * 60e3 }]),
    /** TES-537: wrong codes of a step-up confirmation (its own allowance: a stolen session cannot lock the person out of signing in). */
    stepUpCode: new RateLimiter([{ limit: 5, windowMs: 15 * 60e3 }]),
    reauth: new RateLimiter([{ limit: 10, windowMs: 15 * 60e3 }]),
  }
  #challenges = new Map<string, { userId: string; expires: number; attempts: number; remember: boolean; via: FirstFactor; sso: SsoSignIn | null }>()

  constructor(admin: AdminStore, opts: { publicUrl: string; mailer?: Mailer; /** WS-N: default to the dev inbox */ devEmail?: boolean }) {
    this.admin = admin
    this.store = new IdentityStore(admin.db)
    this.orgs = new OrganizationStore(admin.db)
    this.instanceTokens = new InstanceTokenStore(admin.db)
    this.seeAs = new SeeAsStore(admin.db) // TES-493
    this.publicUrl = opts.publicUrl
    this.mailer = opts.mailer ?? defaultMailer({ dev: opts.devEmail })
    this.activity = new ActivityLog(admin.db) // 0.34 (TES-365): the activity log (src/activity/)
    this.activity.organizationOf = (pid) => this.orgs.ofProject(pid) // 0.18 (WS-O1)
    try { this.store.expireInvitations(); this.store.pruneSessions(admin.sessionLimits()) } catch { /* fresh db */ }
  }

  /** The Details block of an account email sent now (src/email/details.ts). */
  details(o: Omit<AccountDetailsInput, 'server'>) { return accountDetails(this.admin, { server: this.publicUrl, ...o }) }

  /** 0.37 (TES-372): the project's AI context for ai:use (set by the App: src/ai/access.ts aiAccessContext). */
  aiContext?: (projectId: string) => AiAccessContext | null
  /** TES-551 (M3): a token linked to a custom agent acts as it (src/ai/agent-link.ts linkedAccess; throws when it cannot). */
  agentLink?: (access: Access) => Access
  /** TES-551 (M3): the agent a linked token acts as, and why it cannot act now (src/ai/agent-link.ts). */
  agentOfToken?: (token: ApiToken) => { id: string; slug: string; name: string; requireApproval: string[]; tools: { toolsets: string[]; allow?: string[]; deny?: string[] } } | null
  agentLinkProblem?: (token: ApiToken) => SepareError | null
  /** TES-597: revoke a person's personal agent tokens and OAuth connections (src/auth/credential-recovery.ts). */
  revokeAgentAccess?: (userId: string) => Recovery


  /** A user's effective access to a project (built-in or custom role, incl. dataset/type scope); null when not a member. */
  userAccess(projectId: string, user: User): Access | null {
    const a = this.access({ kind: 'user', user }, projectId)
    return a.role ? a : null
  }

  /**
   * 0.18 (WS-O1): a user's grant in a project, including what their organization role gives: administrators of the
   * project's organization are admin of every project in it (a project owner stays owner). The access check uses this;
   * membership lists and owner checks use store.grant (the project membership alone).
   */
  grantFor(projectId: string, userId: string, organizationId = this.orgs.ofProject(projectId)): Grant | undefined {
    const g = this.store.grant(projectId, userId)
    if (organizationId && this.orgs.role(organizationId, userId) === 'administrator' && !(g?.role === 'owner' && !g.custom)) return { role: 'admin', custom: null }
    return g
  }

  /**
   * 0.18 (WS-O1): the one access resolver for project routes (h.access, the data plane, MCP). Every lookup checks the
   * project's organization: organization tokens act only in their organization, principals scoped to an organization
   * (personal agent tokens) see nothing elsewhere, and organization administrators get admin access.
   */
  access(principal: Principal, projectId: string): Access {
    const organizationId = this.orgs.ofProject(projectId)
    const ai = this.aiContext?.(projectId) ?? null // 0.37 (TES-372): ai:use per project
    const none = (): Access => ({ principal, projectId, perms: new Set(), datasets: [], types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: principal.kind === 'organization' || principal.kind === 'instance' ? principal.token.id : 'anonymous', organizationId })
    // TES-475: an instance token reads a project as its per-project read view (scope read, inside its narrowing), else nothing.
    if (principal.kind === 'instance') {
      const view = instanceTokenStatus(principal.token) === 'active' ? instanceTokenView(principal.token, projectId, organizationId) : null
      if (!view) return none()
      return { ...resolveAccess({ kind: 'token', token: view, via: principal.via ?? 'api' }, projectId, () => undefined, ai), organizationId }
    }
    if (principal.kind === 'token' && principal.token.credential === 'instance') {
      // The view was made for one project; it is checked again (the project may have moved to another organization).
      const t = this.instanceTokens.cached(principal.token.id)
      if (!t || instanceTokenStatus(t) !== 'active' || !instanceTokenView(t, projectId, organizationId)) return none()
    }
    if (principal.kind === 'organization') {
      if (!organizationId || principal.token.organizationId !== organizationId) return none()
      // TES-819: a digest's audience reads the project's public datasets only.
      const token = orgTokenView(principal.token, projectId, principal.token.audience ? this.admin.datasets(projectId).filter((d) => d.visibility !== 'private').map((d) => d.name) : [])
      return { ...resolveAccess({ kind: 'token', token, via: principal.via ?? 'api' }, projectId, () => undefined, ai), organizationId, organizationRole: principal.token.role }
    }
    if (principal.kind === 'token' && principal.token.organizationId && principal.token.organizationId !== organizationId) return none()
    if (principal.kind === 'user') {
      if (!inOrganizationScope(principal, organizationId)) return { ...none(), author: principal.user.id } // TES-446: a list of organizations
      if (!inProjectScope(principal, projectId)) return { ...none(), author: principal.user.id } // TES-493: a see-as session limited to one project
      if (projectLimitIn(principal, organizationId)?.includes(projectId) === false) return { ...none(), author: principal.user.id } // TES-714: a credential limited to some projects
      const a = resolveAccess(principal, projectId, (uid) => this.grantFor(projectId, uid, organizationId), ai)
      const direct = principal.user.isInstanceAdmin || a.role !== 'admin' ? undefined : this.store.grant(projectId, principal.user.id)
      const viaOrg = !principal.user.isInstanceAdmin && a.role === 'admin' && (!direct || direct.custom || (direct.role !== 'admin' && direct.role !== 'owner'))
      return { ...a, organizationId, ...(viaOrg ? { organizationRole: 'administrator' as const } : {}) }
    }
    const a: Access = { ...resolveAccess(principal, projectId, (uid) => this.grantFor(projectId, uid, organizationId), ai), organizationId }
    return principal.kind === 'token' && principal.token.actsAsAgentId && this.agentLink ? this.agentLink(a) : a
  }
  /**
   * The Studio page an invitation, reset or email-change link opens (accept, reset, confirm-email). TES-680: the ticket
   * travels in the fragment, like sign-in links, so it is never in a request line, an access log or a Referer.
   */
  link(path: string, ticket: string) { return linkUrl(this.publicUrl, ticket, path) }

  // ------------------------------------------------------------------ roles
  /**
   * A role of the project: a built-in name, a project role (id or name) or an organization role of the project's
   * organization (id or name; a project role of the same name wins). A role of another organization is unknown here.
   */
  roleRef(projectId: string, input: unknown): RoleRef {
    const v = String(input ?? '')
    if ((BUILTIN_ROLES as string[]).includes(v)) return { role: v as Role, roleId: null, orgRoleId: null, label: v, source: 'builtin' }
    const oid = this.orgs.ofProject(projectId)
    const custom = v.startsWith('rol_') ? this.store.role(projectId, v)
      : v.startsWith('orl_') ? (oid ? this.store.orgRole(oid, v) : undefined)
      : this.store.roleByName(projectId, v) ?? (oid ? this.store.orgRoleByName(oid, v) : undefined)
    if (!custom) {
      throw new SepareError(400, 'unknown_role', `Unknown role "${v}" in this project`, {
        details: { allowed: [...BUILTIN_ROLES, ...this.store.roles(projectId).map((r) => r.id), ...(oid ? this.store.orgRoles(oid).map((r) => r.id) : [])] },
        hint: 'Use a built-in role, a role of this project, or a role of the project\'s organization (GET /v1/projects/<id>/roles lists them). Roles of other organizations do not apply here',
      })
    }
    // The base role is the fallback if the custom role is deleted later: least privilege.
    return custom.source === 'organization'
      ? { role: 'viewer', roleId: null, orgRoleId: custom.id, label: custom.name, source: 'organization' }
      : { role: 'viewer', roleId: custom.id, orgRoleId: null, label: custom.name, source: 'project' }
  }
  /** Owners manage owners; only admins/owners manage anything. */
  assertCanAssign(a: Access, ref: RoleRef) {
    if (isOwnerRef(ref) && a.role !== 'owner') throw forbidden('owner')
  }

  validateRole(projectId: string, input: RoleInput, existing?: CustomRole): { name: string; description: string; permissions: Permission[]; datasets: string[] | null; types: TypeScope; writeScope: WriteScope | null } {
    const name = String(input.name ?? existing?.name ?? '').trim()
    if (!name || name.length > 64) throw badRequest('name is required (max 64 characters)')
    if ((BUILTIN_ROLES as string[]).includes(name.toLowerCase())) throw badRequest(`"${name}" is a built-in role name`)
    const clash = this.store.roleByName(projectId, name)
    if (clash && clash.id !== existing?.id) throw new SepareError(409, 'role_exists', `A role named "${name}" exists`)
    // feat/org-roles: a project role cannot take the name of one of its organization's roles (names pick roles).
    const oid = this.orgs.ofProject(projectId)
    if (oid && this.store.orgRoleByName(oid, name)) throw new SepareError(409, 'role_exists', `The organization has a role named "${name}"`, { hint: 'Pick another name, or use the organization role (it is offered in every project of the organization)' })
    const permissions = [...new Set((input.permissions ?? existing?.permissions ?? []) as Permission[])]
    if (!permissions.length) throw badRequest('permissions must not be empty', { allowed: CUSTOM_ROLE_PERMISSIONS })
    for (const p of permissions) {
      if (p === 'admin') throw badRequest('Custom roles cannot grant "admin": use the built-in admin role', { allowed: CUSTOM_ROLE_PERMISSIONS })
      if (!PERMISSIONS.includes(p)) throw badRequest(`Unknown permission ${p}`, { allowed: CUSTOM_ROLE_PERMISSIONS })
    }
    const names = (v: unknown, what: string): string[] | null => {
      if (v === null || v === undefined) return null
      if (!Array.isArray(v)) throw badRequest(`${what} must be an array of names or null`)
      for (const x of v) if (typeof x !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(x)) throw badRequest(`${what}: invalid name ${JSON.stringify(x)}`)
      return v.length ? [...new Set(v as string[])] : null
    }
    const datasets = names(input.datasets !== undefined ? input.datasets : existing?.datasets, 'datasets')
    if (datasets) {
      const known = new Set(this.admin.datasets(projectId).map((d) => d.name))
      const unknown = datasets.filter((d) => !known.has(d))
      if (unknown.length) throw badRequest(`Unknown dataset(s): ${unknown.join(', ')}`)
    }
    // C15: one type scope (write within read); a key left out keeps the role's current list.
    const types = parseTypeScope(input.types, existing?.types ?? UNRESTRICTED)
    const writeScope = this.#writeScope(input, existing, permissions)
    return { name, description: String(input.description ?? existing?.description ?? '').slice(0, 500), permissions, datasets, types, writeScope }
  }

  /**
   * feat/org-roles: an organization role's input, like validateRole but without datasets (they differ per project).
   * Type names are not checked against a schema: a project without the type simply has nothing of it.
   */
  validateOrgRole(organizationId: string, input: RoleInput, existing?: CustomRole): { name: string; description: string; permissions: Permission[]; types: TypeScope; writeScope: WriteScope | null } {
    const name = String(input.name ?? existing?.name ?? '').trim()
    if (!name || name.length > 64) throw badRequest('name is required (max 64 characters)')
    const reserved = [...BUILTIN_ROLES, 'administrator', 'member']
    if (reserved.includes(name.toLowerCase())) throw badRequest(`"${name}" is a built-in role name`, undefined, 'Pick a name that is not a built-in project or organization role')
    const clash = this.store.orgRoleByName(organizationId, name)
    if (clash && clash.id !== existing?.id) throw new SepareError(409, 'role_exists', `The organization has a role named "${name}"`, { hint: 'Pick another name, or change the existing role (PATCH /v1/organizations/<id>/roles/<roleId>)' })
    if (input.datasets !== undefined && input.datasets !== null) {
      throw new SepareError(400, 'bad_request', 'Organization roles have no dataset scope', { hint: 'Datasets differ from project to project: leave datasets out, or create a role in the project (Settings › Members › Roles)' })
    }
    const permissions = [...new Set((input.permissions ?? existing?.permissions ?? []) as Permission[])]
    if (!permissions.length) throw badRequest('permissions must not be empty', { allowed: CUSTOM_ROLE_PERMISSIONS })
    for (const p of permissions) {
      if (p === 'admin') throw badRequest('Custom roles cannot grant "admin": use the built-in admin role', { allowed: CUSTOM_ROLE_PERMISSIONS })
      if (!PERMISSIONS.includes(p)) throw badRequest(`Unknown permission ${p}`, { allowed: CUSTOM_ROLE_PERMISSIONS })
    }
    const types = parseTypeScope(input.types, existing?.types ?? UNRESTRICTED)
    return { name, description: String(input.description ?? existing?.description ?? '').slice(0, 500), permissions, types, writeScope: this.#writeScope(input, existing, permissions) }
  }

  /** TES-583: a role's write scope: left out, it stays; null removes it. Refused beside a permission that would get around it. */
  #writeScope(input: RoleInput, existing: CustomRole | undefined, permissions: Permission[]): WriteScope | null {
    const scope = input.writeScope === undefined ? existing?.writeScope ?? null : parseWriteScope(input.writeScope)
    assertWriteScopeAvailable(scope, permissions)
    return scope
  }

  /** Built-in roles in the same shape as custom ones (for the Studio's matrix). */
  builtinRoles() {
    return BUILTIN_ROLES.map((r) => ({ id: r, name: r, builtin: true, permissions: ROLE_PERMISSIONS[r], datasets: null, types: { ...UNRESTRICTED } }))
  }

  // ------------------------------------------------------------------ invitations
  roleLabel(inv: Pick<Invitation, 'role' | 'roleName' | 'roleId' | 'instanceAdmin' | 'projectId'> & Partial<Pick<Invitation, 'organizationRole'>>) {
    if (!inv.projectId && inv.organizationRole) return `organization ${inv.organizationRole}` // 0.18 (WS-O1)
    if (!inv.projectId) return inv.instanceAdmin ? 'instance admin' : 'user'
    return inv.roleId || (inv as Partial<Invitation>).orgRoleId ? inv.roleName ?? 'custom role' : inv.role
  }

  /**
   * TES-530: invitation emails an address may get in an hour from one project (organization, or the server): 5 new
   * invitations, and 3 resends of each invitation. Counted in the email log (every server process sees the same rows),
   * by the address without case and `+tag`. Checked before anything changes; 429 with Retry-After.
   */
  #inviteBudget(scope: { projectId: string | null; organizationId: string | null }, email: string, resendOf?: string) {
    const left = this.#inviteWait(scope, email, resendOf)
    if (!left) return
    const { limit, retryAfter } = left
    throw new SepareError(429, 'rate_limited', resendOf ? `This invitation was sent again ${limit} times in the last hour` : `${email} got ${limit} invitation emails in the last hour`,
      { details: { email, limit, retryAfter }, headers: { 'Retry-After': String(retryAfter) }, hint: `Wait ${Math.ceil(retryAfter / 60)} minutes before sending another one. The last invitation still works until it expires` })
  }
  /** feat/org-roles: the seconds until `email` may get another invitation from this place (null: it may now); bulk invitations ask per address. */
  inviteRetryAfter(scope: { projectId: string | null; organizationId: string | null }, email: string): number | null {
    return this.#inviteWait(scope, email)?.retryAfter ?? null
  }
  #inviteWait(scope: { projectId: string | null; organizationId: string | null }, email: string, resendOf?: string): { limit: number; retryAfter: number } | null {
    const now = Date.now()
    const where = scope.projectId ? 'project_id = ?' : scope.organizationId ? 'project_id IS NULL AND organization_id = ?' : 'project_id IS NULL AND organization_id IS NULL'
    const args = scope.projectId ? [scope.projectId] : scope.organizationId ? [scope.organizationId] : []
    let rows: { recipients: string; ref: string | null; created_at: string }[]
    try {
      rows = this.admin.db.prepare(`SELECT recipients, ref, created_at FROM email_messages WHERE source = 'invite' AND created_at > ? AND ${where} ORDER BY created_at`)
        .all(new Date(now - INVITE_WINDOW_MS).toISOString(), ...args) as typeof rows
    } catch { return null } // no email tables: nothing to count
    const target = normalizedAddress(email)
    const counted = rows.filter((r) => {
      let ref: { invitationId?: string; resend?: boolean } = {}
      try { ref = r.ref ? JSON.parse(r.ref) : {} } catch { /* none */ }
      if (resendOf) return ref.resend === true && ref.invitationId === resendOf
      if (ref.resend) return false
      let to: string[] = []
      try { to = JSON.parse(r.recipients) } catch { /* none */ }
      return to.some((x) => normalizedAddress(String(x)) === target)
    })
    const limit = resendOf ? INVITE_RESENDS_PER_HOUR : INVITES_PER_HOUR
    if (counted.length < limit) return null
    return { limit, retryAfter: Math.max(1, Math.ceil((Date.parse(counted[counted.length - limit].created_at) + INVITE_WINDOW_MS - now) / 1000)) }
  }

  async sendInvite(inv: Invitation, ticket: string, project: Project | null, inviter: User | null, resend = false) {
    const url = this.link('accept', ticket)
    const organizationName = !project && inv.organizationId ? this.orgs.get(inv.organizationId)?.name ?? null : null // 0.18 (WS-O1)
    const r = await this.mailer.send(inviteEmail({ to: inv.email, url, inviterName: inviter?.name || inviter?.email, projectName: project?.name, organizationName, roleName: this.roleLabel(inv), expiresInMs: Date.parse(inv.expiresAt) - Date.now(),
      details: this.details({ to: inv.email, account: null, by: inviter ? inviter.name ? `${inviter.name} (${inviter.email})` : inviter.email : null }) }), { projectId: inv.projectId ?? null, source: 'invite', ref: { invitationId: inv.id, ...(resend ? { resend: true } : {}) }, ...(!inv.projectId && inv.organizationId ? { organizationId: inv.organizationId } : {}) }) // WS-N: logged under the project; 0.22: organization invitations use the organization's transport
    return { url, emailSent: r.ok, emailError: r.ok ? undefined : r.error }
  }

  async invite(input: { project: Project | null; email: string; ref?: RoleRef; instanceAdmin?: boolean; inviter: User | null; access?: Access }) {
    const email = String(input.email ?? '').trim().toLowerCase()
    if (!isEmail(email)) throw badRequest('A valid email is required')
    const pid = input.project?.id ?? null
    if (pid) {
      const u = this.admin.userByEmail(email)
      if (u && this.store.grant(pid, u.id)) throw new SepareError(409, 'already_member', `${email} is already a member of this project`)
    } else if (this.admin.userByEmail(email)) throw new SepareError(409, 'user_exists', 'A user with that email exists')
    this.#inviteBudget({ projectId: pid, organizationId: null }, email)
    // Re-inviting replaces a pending invitation (old link stops working).
    const pending = this.store.pendingInvitation(pid, email)
    if (pending) this.store.revokeInvitation(pending.id)
    const ref: RoleRef = input.ref ?? { role: 'viewer', roleId: null, orgRoleId: null, label: 'viewer', source: 'builtin' }
    const { invitation, ticket } = this.store.createInvitation({ projectId: pid, email, role: ref.role, roleId: ref.roleId, orgRoleId: ref.orgRoleId, instanceAdmin: !!input.instanceAdmin, invitedBy: input.inviter?.id ?? null, ttlMs: INVITE_TTL_MS })
    const sent = await this.sendInvite(invitation, ticket, input.project, input.inviter)
    this.activity.record({ action: 'invite.created', projectId: pid, actor: input.access ?? (input.inviter ? { kind: 'user', id: input.inviter.id, label: input.inviter.email } : undefined),
      target: { type: 'invitation', id: invitation.id }, details: { email, role: ref.label, instanceAdmin: !!input.instanceAdmin || undefined, emailSent: sent.emailSent } })
    return { invitation, inviteUrl: sent.url, emailSent: sent.emailSent, emailError: sent.emailError }
  }

  async resend(inv: Invitation, project: Project | null, inviter: User | null, actor?: ActivityInput['actor']) {
    if (inv.status === 'accepted' || inv.status === 'revoked') throw new SepareError(409, 'invitation_closed', `Invitation is ${inv.status}`)
    this.#inviteBudget({ projectId: inv.projectId ?? null, organizationId: inv.projectId ? null : inv.organizationId ?? null }, inv.email, inv.id)
    const ticket = this.store.rotateInvitation(inv.id, INVITE_TTL_MS)
    const fresh = this.store.invitation(inv.id)!
    const sent = await this.sendInvite(fresh, ticket, project, inviter, true)
    // An invitation to an organization (no project) is the organization's event.
    const org = !inv.projectId && inv.organizationId ? inv.organizationId : null
    this.activity.record({ action: org ? 'organization.invite.resent' : 'invite.resent', projectId: inv.projectId, ...(org ? { organizationId: org } : {}), actor, target: { type: 'invitation', id: inv.id }, details: { email: inv.email, emailSent: sent.emailSent } })
    return { invitation: fresh, inviteUrl: sent.url, emailSent: sent.emailSent, emailError: sent.emailError }
  }

  /**
   * 0.18 (WS-O1): invite a person to an organization with an organization role (re-inviting replaces a pending
   * invitation). Existing accounts are added directly by the route; this is for new addresses (and resends).
   */
  async inviteToOrganization(input: { organizationId: string; email: string; role: OrganizationRole; inviter: User | null; actor?: ActivityInput['actor']; projectGrants?: ProjectGrant[] }) {
    const email = String(input.email ?? '').trim().toLowerCase()
    if (!isEmail(email)) throw badRequest('A valid email is required')
    this.#inviteBudget({ projectId: null, organizationId: input.organizationId }, email)
    const pending = this.store.pendingOrganizationInvitation(input.organizationId, email)
    if (pending) this.store.revokeInvitation(pending.id)
    const { invitation, ticket } = this.store.createInvitation({ projectId: null, email, role: 'viewer', invitedBy: input.inviter?.id ?? null, ttlMs: INVITE_TTL_MS, organizationId: input.organizationId, organizationRole: input.role, projectGrants: input.projectGrants })
    const sent = await this.sendInvite(invitation, ticket, null, input.inviter)
    this.activity.record({ action: 'organization.invite.created', organizationId: input.organizationId, actor: input.actor ?? (input.inviter ? { kind: 'user', id: input.inviter.id, label: input.inviter.email } : undefined),
      target: { type: 'invitation', id: invitation.id }, details: { email, role: input.role, emailSent: sent.emailSent, ...(input.projectGrants?.length ? { projects: input.projectGrants.map((g) => g.projectId) } : {}) } })
    return { invitation, inviteUrl: sent.url, emailSent: sent.emailSent, emailError: sent.emailError }
  }

  /** Public preview for the accept screen (the ticket holder learns only what the email already told them). */
  previewInvite(ticket: string) {
    const inv = this.store.invitationByTicket(ticket)
    if (!inv) return null
    const project = inv.projectId ? this.admin.project(inv.projectId) : null
    const existing = this.admin.userByEmail(inv.email)
    const org = inv.organizationId ? this.orgs.get(inv.organizationId) : null // 0.18 (WS-O1)
    return {
      status: inv.status, email: inv.email, expiresAt: inv.expiresAt, role: this.roleLabel(inv),
      project: project ? { id: project.id, name: project.name } : null, invitedBy: inv.invitedByName,
      organization: org ? { id: org.id, name: org.name } : null,
      accountExists: mustSignIn(existing),
    }
  }

  /**
   * Accept an invitation. New emails create an account (password required). An existing account with the same
   * email must be signed in (session) to accept, so a leaked link cannot bypass that account's password or 2FA.
   * TES-537 (`signIn`, the server's sign-in methods): with the magic link on, a new account may be created without a
   * password (it signs in with links), and an active account without a password must sign in too; with password
   * sign-in off, no password is set.
   */
  async acceptInvitation(ticket: string, opts: { sessionUser?: User | null; /** TES-582: the only organization the session opens */ within?: string | null; password?: string; name?: string; signIn?: SignInChoice }): Promise<{ user: User; projectId: string | null; organizationId?: string | null; newSession: boolean } | null> {
    const inv = this.store.invitationByTicket(ticket)
    if (!inv) return null
    if (inv.status !== 'pending') throw new SepareError(400, 'invalid_ticket', inv.status === 'expired' ? 'This invitation has expired; ask for a new one' : `This invitation was ${inv.status}`)
    const existing = this.admin.userByEmail(inv.email)
    if (existing?.status === 'disabled') throw new SepareError(403, 'account_disabled', 'This account is disabled')
    let passwordHash: string | undefined
    const signIn = opts.signIn ?? PASSWORD_ONLY
    const signedIn = mustSignIn(existing)
    if (signedIn) {
      if (!opts.sessionUser) throw new SepareError(409, 'login_required', `An account for ${inv.email} exists: sign in to accept the invitation`, { details: { email: inv.email } })
      if (opts.sessionUser.id !== existing!.id) throw new SepareError(403, 'email_mismatch', `This invitation is for ${inv.email}; you are signed in as ${opts.sessionUser.email}`)
    } else {
      const given = opts.password !== undefined && opts.password !== null && opts.password !== ''
      if (given && !signIn.password) throw new SepareError(403, 'password_sign_in_disabled', 'Password sign-in is off on this server: accept without a password', { hint: 'Leave the password out; you sign in with a link sent to your email address' })
      if (given || !signIn.magicLink) passwordHash = await hashPassword(checkPassword(opts.password))
    }
    const project = inv.projectId ? this.admin.project(inv.projectId) : null
    if (inv.projectId && !project) throw new SepareError(400, 'invalid_ticket', 'The project no longer exists')
    // TES-582: a session limited to one organization takes no invitation that leads out of it.
    if (opts.within && (inv.instanceAdmin || (project?.organizationId ?? inv.organizationId) !== opts.within)) {
      throw new SepareError(403, 'sso_session_limited', 'This invitation is for another organization than the one your session opens', { details: { organizationId: opts.within }, hint: 'Sign out, sign in with your own password or a link by email, then open the invitation again' })
    }
    let user: User | undefined
    const granted: { projectId: string; role: string }[] = []
    this.admin.db.exec('BEGIN IMMEDIATE')
    try {
      if (!this.store.acceptInvitation(inv.id, existing?.id ?? null)) throw new SepareError(400, 'invalid_ticket', 'Invitation is invalid or expired')
      if (existing) {
        if (!signedIn) this.admin.updateUser(existing.id, { ...(passwordHash ? { passwordHash } : {}), status: 'active', name: opts.name || existing.name })
        if (inv.instanceAdmin) this.admin.updateUser(existing.id, { isInstanceAdmin: true })
        user = this.admin.userById(existing.id)!
      } else {
        user = this.admin.createUser({ email: inv.email, name: String(opts.name ?? '').slice(0, 200), passwordHash: passwordHash ?? null, isInstanceAdmin: inv.instanceAdmin, status: 'active' })
      }
      this.admin.db.prepare('UPDATE invitations SET accepted_by = ? WHERE id = ?').run(user.id, inv.id)
      // WS-O3 (O3-05): the members quota is checked again on acceptance (inside this transaction): several invitations
      // can be pending for the last seat, and the quota may have been lowered since they were sent.
      if (inv.organizationId && inv.organizationRole) this.#joinQuota(inv.organizationId, user.id, false)
      if (project) this.#joinQuota(project.organizationId, user.id, true)
      if (inv.organizationId && inv.organizationRole && this.orgs.get(inv.organizationId)) {
        // 0.18 (WS-O1): an organization invitation never lowers the role of an existing administrator.
        const cur = this.orgs.role(inv.organizationId, user.id)
        if (cur !== 'administrator') this.orgs.setMember(inv.organizationId, user.id, cur === 'developer' && inv.organizationRole === 'member' ? 'developer' : inv.organizationRole)
      }
      if (project) this.#joinWith(project.id, user.id, inv)
      // feat/org-roles: an organization invitation may give roles in some of its projects. Only projects still in the
      // organization count (a project transferred out since the invitation was sent is skipped).
      if (!inv.projectId && inv.organizationId) {
        for (const g of inv.projectGrants) {
          if (this.orgs.ofProject(g.projectId) !== inv.organizationId) continue
          granted.push({ projectId: g.projectId, role: this.#joinWith(g.projectId, user.id, g) })
        }
      }
      this.admin.db.exec('COMMIT')
    } catch (e) {
      this.admin.db.exec('ROLLBACK')
      throw e
    }
    this.activity.record({ action: 'invite.accepted', projectId: inv.projectId, organizationId: inv.organizationId ?? undefined, actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'invitation', id: inv.id },
      details: { email: inv.email, role: this.roleLabel(inv), newAccount: !existing } })
    if (project) this.activity.record({ action: 'member.added', projectId: project.id, actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: user.email, role: this.roleLabel(inv), via: 'invitation' } })
    for (const g of granted) this.activity.record({ action: 'member.added', projectId: g.projectId, actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: user.email, role: g.role, via: 'organization_invitation' } })
    return { user, projectId: inv.projectId, organizationId: inv.organizationId, newSession: !signedIn }
  }

  /** TES-582: the open invitations of an address to the organization and to its projects (never one that makes an instance admin). */
  openInvitations(organizationId: string, email: string): Invitation[] {
    const to = (inv: Invitation | undefined) => (inv && !inv.instanceAdmin && inv.status === 'pending' ? [inv] : [])
    return [...to(this.store.pendingOrganizationInvitation(organizationId, email)), ...this.orgs.projectIds(organizationId).flatMap((pid) => to(this.store.pendingInvitation(pid, email)))]
  }

  /**
   * TES-582: a person signed in with the organization's provider and joins it: with their open invitations, or with
   * `role` and `projects` when everybody of its domains may join. Without `userId` the account is made (no password).
   * The caller decided who may; this keeps the members quota and never lowers a role.
   */
  joinWithSso(organizationId: string, who: { userId: string } | { email: string; name: string }, o: { invitations: Invitation[]; role: OrganizationRole; projects: { projectId: string; role: string }[] }): User {
    const joined: { projectId: string; role: string }[] = []
    const known = 'userId' in who ? this.admin.userById(who.userId)! : null
    const user = tx(this.admin.db, () => {
      const u = known ?? this.admin.createUser({ email: (who as { email: string }).email, name: (who as { name: string }).name.slice(0, 200), passwordHash: null, status: 'active' })
      if (known?.status === 'invited') this.admin.updateUser(known.id, { status: 'active' })
      this.#joinQuota(organizationId, u.id, false)
      const invited = o.invitations.filter((inv) => this.store.acceptInvitation(inv.id, u.id))
      const role = invited.find((inv) => inv.organizationRole)?.organizationRole ?? (o.invitations.length ? 'member' : o.role)
      if (!this.orgs.role(organizationId, u.id)) this.orgs.setMember(organizationId, u.id, role)
      const join = (projectId: string, g: { role: Role; roleId: string | null; orgRoleId: string | null }) => {
        if (this.orgs.ofProject(projectId) === organizationId && this.admin.project(projectId)) joined.push({ projectId, role: this.#joinWith(projectId, u.id, g) })
      }
      for (const inv of invited) {
        if (inv.projectId) join(inv.projectId, inv)
        else for (const g of inv.projectGrants) join(g.projectId, g)
      }
      if (!o.invitations.length) for (const p of o.projects) { try { join(p.projectId, this.roleRef(p.projectId, p.role)) } catch { /* the role is gone: they join without the project */ } }
      return this.admin.userById(u.id)!
    })
    const actor = { kind: 'user' as const, id: user.id, label: user.email }
    if (!known) this.activity.record({ action: 'user.created', organizationId, actor, target: { type: 'user', id: user.id }, details: { email: user.email, via: 'sso' } })
    for (const inv of o.invitations) this.activity.record({ action: 'invite.accepted', projectId: inv.projectId, organizationId, actor, target: { type: 'invitation', id: inv.id }, details: { email: inv.email, role: this.roleLabel(inv), newAccount: !known, via: 'sso' } })
    this.activity.record({ action: 'organization.member.added', organizationId, actor, target: { type: 'user', id: user.id }, details: { email: user.email, role: this.orgs.role(organizationId, user.id), via: 'sso' } })
    for (const g of joined) this.activity.record({ action: 'member.added', projectId: g.projectId, actor, target: { type: 'user', id: user.id }, details: { email: user.email, role: g.role, via: 'sso' } })
    return user
  }

  /**
   * An invitation's (or a project grant's) role becomes a membership. A custom role that no longer exists, or an
   * organization role of another organization, falls back to the stored base role. Never downgrades an owner.
   * Returns the label of the role that applies.
   */
  #joinWith(projectId: string, userId: string, g: { role: Role; roleId: string | null; orgRoleId: string | null }): string {
    const cur = this.store.grant(projectId, userId)
    if (cur?.role === 'owner' && !cur.custom) return 'owner'
    const oid = this.orgs.ofProject(projectId)
    const project = g.roleId ? this.store.role(projectId, g.roleId) : undefined
    const org = !project && g.orgRoleId && oid ? this.store.orgRole(oid, g.orgRoleId) : undefined
    this.store.setMember(projectId, userId, project || org ? 'viewer' : g.role, project?.id ?? null, org?.id ?? null)
    return project?.name ?? org?.name ?? (g.roleId || g.orgRoleId ? 'viewer' : g.role)
  }

  /** WS-O3 (O3-05): would `userId` joining the organization pass its members quota? (project joins: unless the default role is none) */
  #joinQuota(organizationId: string | null | undefined, userId: string, viaProject: boolean) {
    const org = organizationId ? this.orgs.get(organizationId) : undefined
    const limit = org?.quotas.members
    if (!org || limit === undefined || limit === null) return
    if (viaProject && (org.settings.defaultRole ?? 'member') === 'none') return
    if (this.orgs.role(org.id, userId)) return
    const usage = this.orgs.memberCount(org.id)
    if (usage + 1 > limit) throw quotaExceeded('members', limit, usage)
  }

  // ------------------------------------------------------------------ password reset
  /** Always resolves the same way; whether the account exists is never revealed. */
  requestReset(emailInput: string, ip: string): void {
    const email = String(emailInput ?? '').trim().toLowerCase()
    // TES-767: what the activity log cannot hold (no account, refused) goes to the security log only.
    const attempt = (result: 'unknown_account' | 'account_disabled' | 'rate_limited') => this.activity.attempt({ action: 'auth.password.reset_requested', result, method: 'password_reset', identifier: email })
    if (!this.limits.forgotIp.take(networkKey(ip)).ok) { attempt('rate_limited'); throw new SepareError(429, 'rate_limited', 'Too many reset requests; try again later') }
    if (!isEmail(email)) return
    // Per-address throttle also counts unknown addresses, so the response is identical either way.
    if (!this.limits.forgotEmail.take(email).ok) { attempt('rate_limited'); return }
    const u = this.admin.userByEmail(email)
    if (!u || u.status === 'disabled') { attempt(u ? 'account_disabled' : 'unknown_account'); return }
    const ticket = this.store.createTicket(u.id, 'reset', RESET_TTL_MS)
    this.activity.record({ action: 'auth.password.reset_requested', actor: { kind: 'anonymous', id: null, label: null }, target: { type: 'user', id: u.id }, details: { email: u.email } })
    // Fire and forget: response timing must not depend on the mail transport.
    void this.mailer.send(resetEmail({ to: u.email, url: this.link('reset', ticket), expiresInMs: RESET_TTL_MS, details: this.details({ to: u.email, request: true }) }))
  }

  async adminResetLink(target: User, by: ActivityInput['actor'], send: boolean) {
    const ticket = this.store.createTicket(target.id, 'reset', ADMIN_RESET_TTL_MS)
    const url = this.link('reset', ticket)
    let emailSent = false
    if (send) emailSent = (await this.mailer.send(resetEmail({ to: target.email, url, expiresInMs: ADMIN_RESET_TTL_MS, byAdmin: true, details: this.details({ to: target.email, by: adminText(by) }) }))).ok
    this.activity.record({ action: 'user.reset_link', actor: by, target: { type: 'user', id: target.id }, details: { email: target.email, emailed: send && emailSent } })
    return { url, expiresAt: new Date(Date.now() + ADMIN_RESET_TTL_MS).toISOString(), emailSent }
  }

  async resetPassword(ticket: string, password: string, ip: string): Promise<{ user: User; recovery: Recovery }> {
    if (!this.limits.ticket.take(networkKey(ip)).ok) throw new SepareError(429, 'rate_limited', 'Too many attempts; try again later')
    const pw = checkPassword(password)
    const peek = this.store.peekTicket(String(ticket ?? ''), 'reset')
    if (!peek) throw new SepareError(400, 'invalid_ticket', 'This reset link is invalid or expired')
    const hash = await hashPassword(pw)
    const t = this.store.consumeTicket(String(ticket), 'reset')
    if (!t) throw new SepareError(400, 'invalid_ticket', 'This reset link is invalid or expired')
    const u = this.admin.userById(t.userId)
    if (!u || u.status === 'disabled') throw new SepareError(400, 'invalid_ticket', 'This reset link is invalid or expired')
    this.admin.updateUser(u.id, { passwordHash: hash, status: 'active' })
    this.store.invalidateTickets(u.id, 'reset')
    const revoked = this.store.revokeSessions(u.id)
    revokeMagicLinks(this.admin, u.id) // TES-537: a reset says the account may be at risk: open sign-in links stop working too
    forgetDevices(this.admin, u.id) // TES-537: and no browser passes the sign-in link cap on an old sign-in
    // TES-597: and every agent credential that acts as the person (a thief's personal token or OAuth connection).
    const rec = this.revokeAgentAccess?.(u.id) ?? { agentAccessRevoked: NOTHING_REVOKED, createdTokens: [] }
    this.activity.record({ action: 'auth.password.reset', actor: { kind: 'user', id: u.id, label: u.email }, target: { type: 'user', id: u.id }, details: { sessionsRevoked: revoked, ...recoveryDetails(rec) } })
    void this.mailer.send(securityNoticeEmail({ to: u.email, event: 'Your password was reset', detail: `The password of your Separe account was reset with a reset link, and all sessions were signed out.${recoverySentence(rec)}`, more: createdTokensNotice(rec.createdTokens), url: `${this.publicUrl}/admin/account/sessions`,
      details: this.details({ to: u.email, by: 'The password reset link sent to this address', request: true }) }))
    return { user: this.admin.userById(u.id)!, recovery: rec }
  }

  // ------------------------------------------------------------------ re-authentication
  /**
   * Check the person's password (throttled). TES-537: sensitive changes confirm through src/auth/step-up.ts
   * (requireStepUp), which uses this for its password method.
   */
  async reauth(user: User, password: unknown, net?: { key: string; trusted: boolean }) {
    if (!this.limits.reauth.allowed(user.id)) throw new SepareError(429, 'rate_limited', 'Too many attempts; try again in 15 minutes')
    // TES-602: wrong passwords count against the network; a known browser of the person is not refused.
    if (net && !net.trusted && !this.limits.loginNetwork.allowed(net.key)) throw loginNetworkLimited(this.limits.loginNetwork.retryAfter(net.key))
    const full = this.admin.userByEmail(user.email)
    if (!full?.passwordHash) throw new SepareError(400, 'no_password', 'Your account has no password', { hint: 'Confirm with a two-factor code, a confirmation link by email, or a sign-in of the last 10 minutes' })
    if (!(await verifyPassword(String(password ?? ''), full.passwordHash))) {
      this.limits.reauth.hit(user.id)
      if (net) this.limits.loginNetwork.hit(net.key)
      throw new SepareError(403, 'invalid_credentials', 'Password is wrong')
    }
  }

  // ------------------------------------------------------------------ email change
  // Only instance admins change their own address. Everyone else asks an instance admin (Server admin › Users), so an
  // account cannot be moved to another mailbox by whoever holds a session and its password.
  /** TES-537: the route confirms the person first (requireStepUp). */
  async requestEmailChange(user: User, newEmail: string) {
    if (!user.isInstanceAdmin) throw emailChangeAdminOnly()
    const email = String(newEmail ?? '').trim().toLowerCase()
    if (!isEmail(email)) throw badRequest('A valid email is required')
    if (email === user.email) throw badRequest('That is already your email address')
    // Do not reveal whether another account uses the address: the confirmation simply fails later.
    const ticket = this.store.createEmailChange(user.id, email, EMAIL_CHANGE_TTL_MS)
    const r = await this.mailer.send(emailChangeEmail({ to: email, url: this.link('confirm-email', ticket), oldEmail: user.email, expiresInMs: EMAIL_CHANGE_TTL_MS, details: this.details({ to: email, account: user.email, by: user.email, request: true }) }))
    void this.mailer.send(emailChangeNoticeEmail({ to: user.email, newEmail: email, url: `${this.publicUrl}/admin/account/sessions`, details: this.details({ to: user.email, by: user.email, request: true }) }))
    this.activity.record({ action: 'auth.email.change_requested', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { newEmail: email } })
    return { emailSent: r.ok }
  }
  confirmEmailChange(ticket: string, ip: string): User {
    if (!this.limits.ticket.take(networkKey(ip)).ok) throw new SepareError(429, 'rate_limited', 'Too many attempts; try again later')
    const t = this.store.consumeEmailChange(String(ticket ?? ''))
    if (!t) throw new SepareError(400, 'invalid_ticket', 'This confirmation link is invalid or expired')
    const u = this.admin.userById(t.userId)
    if (!u) throw new SepareError(400, 'invalid_ticket', 'This confirmation link is invalid or expired')
    if (!u.isInstanceAdmin) throw emailChangeAdminOnly() // a link requested before the rule, or before a demotion
    const other = this.admin.userByEmail(t.newEmail)
    if (other && other.id !== u.id) throw new SepareError(409, 'email_taken', 'That email address is already used by another account')
    const old = u.email
    this.store.setUserEmail(u.id, t.newEmail, { verified: true }) // TES-537: the link went to the new address
    this.activity.record({ action: 'auth.email.changed', actor: { kind: 'user', id: u.id, label: t.newEmail }, target: { type: 'user', id: u.id }, details: { from: old, to: t.newEmail } })
    return this.admin.userById(u.id)!
  }

  // ------------------------------------------------------------------ TOTP 2FA
  twoFactorEnabled(userId: string) { return !!this.store.totp(userId)?.enabledAt }

  /** TES-537: the route confirms the person first (requireStepUp). */
  async startTwoFactor(user: User) {
    if (this.twoFactorEnabled(user.id)) throw new SepareError(409, 'already_enabled', 'Two-factor authentication is already on')
    const secret = newTotpSecret()
    this.store.startTotp(user.id, seal(secret))
    return { secret, otpauthUrl: otpauthUrl(secret, user.email, totpIssuer(this.publicUrl)) }
  }

  async enableTwoFactor(user: User, code: unknown) {
    const t = this.store.totp(user.id)
    if (!t) throw new SepareError(400, 'not_started', 'Start two-factor setup first')
    if (t.enabledAt) throw new SepareError(409, 'already_enabled', 'Two-factor authentication is already on')
    if (!this.limits.twoFactor.allowed(`enable|${user.id}`)) throw new SepareError(429, 'rate_limited', 'Too many wrong codes; try again in 15 minutes')
    const secret = unseal(t.secret)
    const step = secret ? verifyTotp(base32Decode(secret), String(code ?? ''), { lastStep: t.lastStep }) : null
    if (step === null) { this.limits.twoFactor.hit(`enable|${user.id}`); throw new SepareError(400, 'invalid_code', 'That code is not valid; check the time on your device') }
    const codes = newRecoveryCodes()
    this.store.enableTotp(user.id, step, codes.map((c) => hashRecoveryCode(user.id, c)))
    this.activity.record({ action: 'auth.2fa.enabled', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id } })
    void this.mailer.send(securityNoticeEmail({ to: user.email, event: 'Two-factor authentication turned on', url: `${this.publicUrl}/admin/account/sessions`, details: this.details({ to: user.email, by: user.email, request: true }) }))
    return { recoveryCodes: codes }
  }

  /** Verify a second factor (TOTP code or recovery code) with replay protection and throttling. */
  verifySecondFactor(userId: string, input: { code?: unknown; recoveryCode?: unknown }, o: { limiter?: 'sign_in' | 'step_up'; /** TES-835: no "codes run low" notice (turning two-factor authentication off) */ quiet?: boolean } = {}): 'totp' | 'recovery' | null {
    const limiter = o.limiter === 'step_up' ? this.limits.stepUpCode : this.limits.twoFactor
    const key = `${o.limiter === 'step_up' ? 'step-up' : '2fa'}|${userId}`
    if (!limiter.allowed(key)) throw new SepareError(429, 'rate_limited', 'Too many wrong codes; try again in 15 minutes')
    const t = this.store.totp(userId)
    if (!t?.enabledAt) return null
    let ok: 'totp' | 'recovery' | null = null
    if (input.code !== undefined && input.code !== null && input.code !== '') {
      const secret = unseal(t.secret)
      if (!secret) console.error('[separe] cannot decrypt a TOTP secret: is SEPARE_SECRET_KEY set to the key used at enrolment?')
      const step = secret ? verifyTotp(base32Decode(secret), String(input.code), { lastStep: t.lastStep }) : null
      if (step !== null && this.store.claimTotpStep(userId, step)) ok = 'totp'
    } else if (input.recoveryCode) {
      if (this.store.useRecoveryCode(userId, hashRecoveryCode(userId, String(input.recoveryCode)))) ok = 'recovery'
    }
    if (!ok) limiter.hit(key)
    else limiter.reset(key)
    if (ok === 'recovery' && !o.quiet) this.noticeRecoveryCodesLow(userId)
    return ok
  }

  /** TES-835 (5): a security notice when a recovery code was used and 3 or fewer are left. */
  noticeRecoveryCodesLow(userId: string) {
    const left = this.store.recoveryCodesLeft(userId)
    const u = this.admin.userById(userId)
    if (!u || left > RECOVERY_LOW) return
    void this.mailer.send(securityNoticeEmail({ to: u.email, event: left ? `Only ${left} recovery code${left === 1 ? '' : 's'} left` : 'No recovery codes left',
      detail: `A recovery code was just used for your Separe account. ${left ? `Only ${left} of 10 ${left === 1 ? 'is' : 'are'} left` : 'None are left'}: make new codes in Account › Security (it needs a code from your authenticator app) and keep them somewhere safe.`,
      url: `${this.publicUrl}/admin/account/security`, buttonLabel: 'Make new codes', details: this.details({ to: u.email, by: u.email, request: true }) }))
  }

  /** TES-537: the route checked a two-factor code (requireStepUp with codeOnly). */
  async disableTwoFactor(user: User) {
    if (!this.twoFactorEnabled(user.id)) throw new SepareError(409, 'not_enabled', 'Two-factor authentication is off')
    this.store.disableTotp(user.id)
    this.activity.record({ action: 'auth.2fa.disabled', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id } })
    void this.mailer.send(securityNoticeEmail({ to: user.email, event: 'Two-factor authentication turned off', url: `${this.publicUrl}/admin/account/sessions`, details: this.details({ to: user.email, by: user.email, request: true }) }))
  }

  /** TES-537: the route checked an authenticator code (requireStepUp with codeOnly). */
  async regenerateRecoveryCodes(user: User) {
    if (!this.twoFactorEnabled(user.id)) throw new SepareError(409, 'not_enabled', 'Two-factor authentication is off')
    const codes = newRecoveryCodes()
    this.store.replaceRecoveryCodes(user.id, codes.map((c) => hashRecoveryCode(user.id, c)))
    this.activity.record({ action: 'auth.2fa.recovery_regenerated', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id } })
    return { recoveryCodes: codes }
  }

  // Login challenges: password OK, waiting for the second factor. Only a hash of the challenge is kept.
  /**
   * TES-429: `remember` (the "Remember me" choice made with the password) is carried to the session. TES-537: `via` is
   * the first factor (a password or a sign-in link), for the sign-in method the session records.
   */
  createChallenge(userId: string, opts: { remember?: boolean; via?: FirstFactor; /** TES-582 */ sso?: SsoSignIn } = {}): string {
    const now = Date.now()
    for (const [k, v] of this.#challenges) if (v.expires < now) this.#challenges.delete(k)
    const challenge = randomSecret(32)
    this.#challenges.set(sha256(challenge), { userId, expires: now + CHALLENGE_TTL_MS, attempts: 0, remember: !!opts.remember, via: opts.via ?? 'password', sso: opts.sso ?? null })
    return challenge
  }
  /** TES-377: the user a pending login challenge belongs to (to record a failed second factor), without consuming it. */
  challengeUser(challenge: string): string | null {
    const c = this.#challenges.get(sha256(String(challenge ?? '')))
    return c && c.expires >= Date.now() ? c.userId : null
  }
  /** TES-537: the first factor of a pending challenge (null when unknown or expired). */
  challengeVia(challenge: string): FirstFactor | null {
    const c = this.#challenges.get(sha256(String(challenge ?? '')))
    return c && c.expires >= Date.now() ? c.via : null
  }
  /** TES-582: the single sign-on a pending challenge continues (null for the other first factors). */
  challengeSso(challenge: string): SsoSignIn | null {
    const c = this.#challenges.get(sha256(String(challenge ?? '')))
    return c && c.expires >= Date.now() ? c.sso : null
  }
  /** Returns the user id when the second factor is valid; consumes the challenge on success or after 5 failures. */
  completeChallenge(challenge: string, factor: { code?: unknown; recoveryCode?: unknown }): { userId: string; method: 'totp' | 'recovery'; remember: boolean; via: FirstFactor; sso: SsoSignIn | null } {
    const key = sha256(String(challenge ?? ''))
    const c = this.#challenges.get(key)
    if (!c || c.expires < Date.now()) { this.#challenges.delete(key); throw new SepareError(401, 'invalid_challenge', 'Sign-in expired; enter your password again') }
    const method = this.verifySecondFactor(c.userId, factor)
    if (!method) {
      if (++c.attempts >= 5) this.#challenges.delete(key)
      throw new SepareError(401, 'invalid_code', 'That code is not valid')
    }
    this.#challenges.delete(key)
    return { userId: c.userId, method, remember: c.remember, via: c.via, sso: c.sso }
  }
}

/** 0.17: the authenticator app label is "Separe (host)", from the public URL. */
function totpIssuer(publicUrl: string): string {
  try { const host = new URL(publicUrl).hostname; return host && host !== 'localhost' ? `Separe (${host})` : 'Separe' } catch { return 'Separe' }
}
