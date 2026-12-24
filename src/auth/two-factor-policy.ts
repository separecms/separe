// TES-835: two-factor authentication required by policy.
//
// Three levels, each a setting (never an environment variable):
//   instance      `app.admin.settings` key `instance.twoFactor`     Server admin › Sign-in methods
//   organization  `organization.settings.twoFactor`               Organization settings › Two-factor
//   project       `project.settings.twoFactor`                    Project settings › Members
// One stored shape: { roles: string[] | null, graceDays, since, updatedAt, updatedBy } (absent: no policy). roles null is
// everyone at that level; otherwise the roles it covers: instance "admin" (instance admins), an organization role
// (administrator, developer, member), a project role (a built-in name, or a custom role's id).
//
// The strictest wins: a person is required to use two-factor authentication when any policy covers them, and their
// deadline is the earliest one. A policy's grace period starts when it first applies to the person: when it is turned
// on or its roles change (`since`), or when the person joined that level, whichever is later; for a policy of some
// roles (TES-846), when the person's role there last changed if that is later still (made an instance admin, given an
// organization or project role the policy covers). The demo seed's policy (`demo: true`, never written by the API)
// starts its grace period again every third of it, so the demo's people are always in it. Before the deadline the Studio prompts ("Remind me tomorrow"
// snoozes the prompt for a day, never past the deadline) and shows a banner; after it, a session of that person opens
// nothing but the setup and signing out (twoFactorGate, in src/server/http.ts). A person who must have it and does
// not cannot create personal agent tokens or connect apps (assertAgentCredentialsAllowed); existing ones keep working.
import type { App } from '../server/context.ts'
import type { Organization } from '../organizations/store.ts'
import { ORGANIZATION_ROLES } from '../organizations/store.ts'
import type { Project, User } from '../store/types.ts'
import type { TwoFactorPerson } from '../store/sqlite/identity-store.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { readCache } from '../store/read-cache.ts'
import { reachOf, userReaches } from './permissions.ts' // TES-582

export const INSTANCE_KEY = 'instance.twoFactor'
export const GRACE_DEFAULT_DAYS = 7
export const GRACE_MAX_DAYS = 90
const DAY_MS = 86_400_000
/**
 * How long one answer is reused at most. A change to what it reads (a policy, a membership, a role, an instance admin:
 * the read cache's tracked tables, on this server or another process) and a person's 2FA change clear it at once.
 */
const CACHE_MS = 30_000

export type PolicyLevel = 'instance' | 'organization' | 'project'
export interface StoredPolicy {
  roles: string[] | null; graceDays: number; since: string; updatedAt: string; updatedBy: string | null
  /** TES-846: the demo seed's policy (only the seed writes it; any change through the API drops it). */
  demo?: true
}
/** A policy that covers a person, with that person's deadline under it. */
export interface PolicySource { level: PolicyLevel; id: string | null; name: string; roles: string[] | null; graceDays: number; deadline: string }
export type RequirementState = 'not_required' | 'on' | 'grace' | 'overdue'
export interface Requirement {
  /** Some policy covers the person. */
  required: boolean
  /** The person has two-factor authentication on. */
  enabled: boolean
  state: RequirementState
  /** The earliest deadline of the policies that cover the person (null when none does). */
  deadline: string | null
  /** Days left before the deadline, a started day counting as one (1 on its last day); null outside the grace period. */
  daysLeft: number | null
  sources: PolicySource[]
}

// ---------------------------------------------------------------------------------------------------- reading

/** A stored value as a policy, or null (no policy, or an unreadable value). */
export function readPolicy(v: unknown): StoredPolicy | null {
  if (!isObj(v)) return null
  const roles = v.roles === null || v.roles === undefined ? null : Array.isArray(v.roles) ? v.roles.filter((r): r is string => typeof r === 'string') : null
  const graceDays = typeof v.graceDays === 'number' && Number.isFinite(v.graceDays) ? Math.max(0, Math.min(GRACE_MAX_DAYS, Math.floor(v.graceDays))) : GRACE_DEFAULT_DAYS
  if (typeof v.since !== 'string') return null
  const demo = v.demo === true
  return { roles: roles && roles.length ? roles : null, graceDays, since: demo ? demoSince(v.since, graceDays) : v.since, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : v.since,
    updatedBy: typeof v.updatedBy === 'string' ? v.updatedBy : null, ...(demo ? { demo: true as const } : {}) }
}
/**
 * TES-846: the demo policy's start: the stored one moved on by whole thirds of the grace period, so its deadline stays
 * two to three thirds of the grace period away however long the demo runs (90 days: 60 to 90 days left).
 */
export function demoSince(since: string, graceDays: number, now = Date.now()): string {
  const start = Date.parse(since), step = Math.max(1, Math.floor(graceDays / 3)) * DAY_MS
  return !Number.isFinite(start) || now <= start ? since : new Date(start + Math.floor((now - start) / step) * step).toISOString()
}
const parse = (s: string): Record<string, unknown> => { try { const v = JSON.parse(s); return isObj(v) ? v : {} } catch { return {} } }

export const instancePolicy = (app: App) => readPolicy(app.admin.settings.get(INSTANCE_KEY))
export const organizationPolicy = (o: Organization | undefined | null) => readPolicy((o?.settings as Record<string, unknown> | undefined)?.twoFactor)
export const projectPolicy = (p: Project | undefined | null) => readPolicy((p?.settings as unknown as Record<string, unknown> | undefined)?.twoFactor)

// ---------------------------------------------------------------------------------------------------- the cache

interface Memo { gen: number; dbVersion: number; any: { at: number; value: boolean } | null; users: Map<string, { at: number; sources: PolicySource[]; enabled: boolean }> }
const memos = new WeakMap<App, Memo>()
/**
 * The cached answers, dropped first when a tracked table changed since they were read (TES-853: a role change, like
 * making someone an instance admin or giving them an organization or project role a policy covers, applies at once).
 */
const memoOf = (app: App): Memo => {
  let m = memos.get(app)
  if (!m) { m = { gen: 0, dbVersion: -1, any: null, users: new Map() }; memos.set(app, m) }
  const v = readCache(app.admin.db).changeVersion()
  if (v !== m.dbVersion) { m.dbVersion = v; m.any = null; m.users.clear() }
  return m
}
/** Forget every cached answer: a policy, a membership or a person's two-factor authentication changed. */
export function twoFactorChanged(app: App) { const m = memoOf(app); m.gen++; m.any = null; m.users.clear() }

/** Does any level hold a policy? (Cheap: most servers have none, and then nothing else is read.) */
function anyPolicy(app: App): boolean {
  const m = memoOf(app)
  const now = Date.now()
  if (m.any && now - m.any.at < CACHE_MS) return m.any.value
  let value = !!instancePolicy(app)
  if (!value) {
    const db = app.admin.db
    value = !!db.prepare(`SELECT 1 AS x FROM organizations WHERE settings LIKE '%"twoFactor"%' LIMIT 1`).get()
      || !!db.prepare(`SELECT 1 AS x FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL AND settings LIKE '%"twoFactor"%' LIMIT 1`).get()
  }
  m.any = { at: now, value }
  return value
}

// ---------------------------------------------------------------------------------------------------- resolution

const later = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b)
const deadlineOf = (p: StoredPolicy, joinedAt: string) => new Date(Date.parse(later(p.since, joinedAt)) + p.graceDays * DAY_MS).toISOString()
/**
 * TES-846: when a policy starts to apply to a person, apart from its own start: when they joined the level, or for a
 * policy of some roles, when their role there started (a later role change can bring them under it).
 */
const coveredFrom = (p: StoredPolicy, joinedAt: string, roleSince: string | null | undefined) => (p.roles && roleSince ? later(roleSince, joinedAt) : joinedAt)
/** Days left before a deadline `left` ms away: a started day counts (day one of 90 shows 90, the last day 1). */
export const daysLeftOf = (left: number) => Math.max(0, Math.ceil(left / DAY_MS))

/** Does a policy of `level` cover a person with this role there? */
export function covers(level: PolicyLevel, p: StoredPolicy, who: { isInstanceAdmin?: boolean; role?: string | null; roleId?: string | null }): boolean {
  if (!p.roles) return true
  if (level === 'instance') return p.roles.includes('admin') && !!who.isInstanceAdmin
  // A project member with a custom role is matched by the role's id, one with a built-in role by its name.
  if (level === 'project' && who.roleId) return p.roles.includes(who.roleId)
  return !!who.role && p.roles.includes(who.role)
}

/** The policies that cover a person, each with the person's deadline. */
function sourcesFor(app: App, user: Pick<User, 'id' | 'isInstanceAdmin' | 'createdAt'>): PolicySource[] {
  const out: PolicySource[] = []
  const inst = instancePolicy(app)
  const store = app.identity.store
  if (inst && covers('instance', inst, user)) {
    const start = coveredFrom(inst, user.createdAt, inst.roles ? store.twoFactorAdminSince(user.id) : null)
    out.push({ level: 'instance', id: null, name: 'This server', roles: inst.roles, graceDays: inst.graceDays, deadline: deadlineOf(inst, start) })
  }
  for (const o of store.twoFactorOrgMemberships(user.id)) {
    const p = readPolicy(parse(o.settings).twoFactor)
    if (p && covers('organization', p, { role: o.role })) out.push({ level: 'organization', id: o.id, name: o.name, roles: p.roles, graceDays: p.graceDays, deadline: deadlineOf(p, coveredFrom(p, o.joinedAt, o.roleSince)) })
  }
  for (const pr of store.twoFactorProjectMemberships(user.id)) {
    const p = readPolicy(parse(pr.settings).twoFactor)
    if (p && covers('project', p, { role: pr.role, roleId: pr.roleId })) out.push({ level: 'project', id: pr.id, name: pr.name, roles: p.roles, graceDays: p.graceDays, deadline: deadlineOf(p, coveredFrom(p, pr.joinedAt, pr.roleSince)) })
  }
  return out.sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline))
}

/**
 * What the policies ask of a person right now. TES-582: in a session of single sign-on, only the policies of what the
 * session reaches count, and `metIn` names the organization whose provider asks for a second factor itself (its policy
 * and its projects' are met by that; the server's own policy is not).
 */
export function requirementFor(app: App, user: Pick<User, 'id' | 'isInstanceAdmin' | 'createdAt'>, metIn: string | null = null): Requirement {
  if (!anyPolicy(app)) { const enabled = app.identity.twoFactorEnabled(user.id); return { required: false, enabled, state: enabled ? 'on' : 'not_required', deadline: null, daysLeft: null, sources: [] } }
  const m = memoOf(app)
  const now = Date.now()
  let hit = m.users.get(user.id)
  if (!hit || now - hit.at >= CACHE_MS) {
    hit = { at: now, sources: sourcesFor(app, app.admin.userById(user.id) ?? user), enabled: app.identity.twoFactorEnabled(user.id) }
    m.users.set(user.id, hit)
  }
  const { enabled } = hit
  const orgOf = (s: PolicySource) => (s.level === 'organization' ? s.id : s.level === 'project' ? app.identity.orgs.ofProject(s.id!) : null)
  const limited = metIn !== null || reachOf(user) !== null
  const sources = !limited ? hit.sources : hit.sources.filter((s) => (s.level === 'instance' ? !s.roles || user.isInstanceAdmin : orgOf(s) !== metIn && userReaches(user, orgOf(s))))
  if (!sources.length) return { required: false, enabled, state: enabled ? 'on' : 'not_required', deadline: null, daysLeft: null, sources }
  const deadline = sources[0].deadline
  const left = Date.parse(deadline) - now
  const state: RequirementState = enabled ? 'on' : left <= 0 ? 'overdue' : 'grace'
  return { required: true, enabled, state, deadline, daysLeft: state === 'grace' ? daysLeftOf(left) : null, sources }
}

/** The answer of GET /v1/auth/me and GET /v1/auth/two-factor: the requirement and whether to show the prompt now. */
export function requirementView(app: App, user: Pick<User, 'id' | 'isInstanceAdmin' | 'createdAt'>, metIn: string | null = null) {
  const r = requirementFor(app, user, metIn)
  const prompt = r.state === 'grace' ? app.identity.store.twoFactorPrompt(user.id) : undefined
  const snoozedUntil = prompt?.snoozedUntil && Date.parse(prompt.snoozedUntil) > Date.now() ? prompt.snoozedUntil : null
  return { ...r, snoozedUntil, prompt: r.state === 'grace' && !snoozedUntil }
}

/**
 * TES-835: for a members list (administrators): `{ twoFactorRequired: { state, deadline } }` for a member without
 * two-factor authentication whom a policy requires to set it up, else nothing.
 */
export function twoFactorDue(app: App, m: { userId?: string; id?: string; twoFactor: boolean }): { twoFactorRequired?: { state: RequirementState; deadline: string | null } } {
  if (m.twoFactor || !anyPolicy(app)) return {}
  const u = app.admin.userById((m.userId ?? m.id)!)
  if (!u) return {}
  const r = requirementFor(app, u)
  return r.required && !r.enabled ? { twoFactorRequired: { state: r.state, deadline: r.deadline } } : {}
}

// ---------------------------------------------------------------------------------------------------- enforcement

/**
 * What a session of a person past their deadline may still do: read who they are, set up two-factor authentication
 * (with the step-up confirmation it needs, by password or an emailed link), and sign out. Sign-in forms work as always.
 */
const OPEN: readonly [string, RegExp][] = [
  ['GET', /^\/v1\/auth\/(me|status|session|account|two-factor|step-up)$/],
  ['POST', /^\/v1\/auth\/(logout|session|2fa\/setup|2fa\/enable|step-up\/link|step-up\/verify)$/],
  ['POST', /^\/v1\/auth\/(login|login\/2fa|handoff|magic-link|magic-link\/verify|setup|setup\/check|accept-invite|accept-invite\/check|reset-password|reset-password\/check|forgot-password|confirm-email|sso\/(lookup|confirm|link|link\/check))$/],
  ['GET', /^\/v1\/auth\/sso\/(start|callback\/[^/]+)$/], // TES-582
]
/** API paths (everything else, like the Studio's files, public media and /healthz, is not a session's business here). */
const API_PATH = /^\/(v1|v\d{4}-\d{2}-\d{2}|p|mcp|oauth)(\/|$)/

export function setupRequiredError(r: Requirement): SepareError {
  return new SepareError(403, 'two_factor_setup_required', 'Set up two-factor authentication to continue', {
    details: { deadline: r.deadline, sources: r.sources.map(({ level, id, name }) => ({ level, id, name })) },
    hint: 'Two-factor authentication is required for your account and its grace period has ended. Set it up in the Studio (it opens by itself after sign-in): POST /v1/auth/2fa/setup, then POST /v1/auth/2fa/enable { code }. Signing out works as always',
  })
}

/**
 * TES-835: refuse every API request of a session whose person is past their deadline, except the setup and signing out.
 * `user` is the person signed in (never the user an admin sees as). Tokens and agent credentials are not sessions.
 */
export function twoFactorGate(app: App, user: User, method: string, path: string, metIn: string | null = null) {
  if (!API_PATH.test(path)) return
  if (OPEN.some(([m, re]) => (m === method || (m === 'GET' && method === 'HEAD')) && re.test(path))) return
  if (!anyPolicy(app)) return // no SQL on a server without policies (cached delivery reads stay free)
  const r = requirementFor(app, user, metIn)
  if (r.state === 'overdue') throw setupRequiredError(r)
}

/** TES-835 (6): no new personal agent tokens or app connections for a person who must have two-factor authentication and has not. */
export function assertAgentCredentialsAllowed(app: App, user: User, what: string, metIn: string | null = null) {
  const r = requirementFor(app, user, metIn)
  if (!r.required || r.enabled) return
  throw new SepareError(403, 'two_factor_required', `${what} needs two-factor authentication on your account`, {
    details: { deadline: r.deadline, sources: r.sources.map(({ level, id, name }) => ({ level, id, name })) },
    hint: 'Two-factor authentication is required for your account. Set it up in Account › Security, then try again. Agent tokens and connected apps you already have keep working',
  })
}

// ---------------------------------------------------------------------------------------------------- the people of a level

export interface PersonView {
  id: string; email: string; name: string; role: string | null; roleId: string | null
  twoFactor: boolean; covered: boolean
  /** The person's deadline under this level's policy (null when it does not cover them). */
  deadline: string | null
  state: RequirementState
  snoozedUntil: string | null; remindedAt: string | null
}

/** Everyone of a level as `policy` sees them (the stored policy, or the one a dry run would store). */
export function peopleOf(app: App, level: PolicyLevel, id: string | null, policy: StoredPolicy | null): { people: PersonView[]; counts: Counts } {
  const rows: TwoFactorPerson[] = app.identity.store.twoFactorPeople(level, id ?? undefined)
  const now = Date.now()
  const people = rows.map((r): PersonView => {
    const covered = !!policy && covers(level, policy, r)
    const deadline = covered ? deadlineOf(policy!, coveredFrom(policy!, level === 'instance' ? r.createdAt : r.joinedAt, r.roleSince)) : null
    const state: RequirementState = r.twoFactor ? 'on' : !covered ? 'not_required' : Date.parse(deadline!) <= now ? 'overdue' : 'grace'
    return { id: r.id, email: r.email, name: r.name, role: level === 'instance' ? (r.isInstanceAdmin ? 'admin' : null) : r.role, roleId: r.roleId, twoFactor: r.twoFactor, covered, deadline, state,
      snoozedUntil: r.snoozedUntil, remindedAt: r.remindedAt }
  })
  return { people, counts: countsOf(people) }
}
export interface Counts { people: number; twoFactorOn: number; twoFactorOff: number; covered: number; coveredOff: number; overdue: number }
const countsOf = (people: PersonView[]): Counts => ({
  people: people.length, twoFactorOn: people.filter((p) => p.twoFactor).length, twoFactorOff: people.filter((p) => !p.twoFactor).length,
  covered: people.filter((p) => p.covered).length, coveredOff: people.filter((p) => p.covered && !p.twoFactor).length, overdue: people.filter((p) => p.state === 'overdue').length,
})

// ---------------------------------------------------------------------------------------------------- writing

/** The roles a level's policy may name (a project also takes its custom roles, checked by roleRef). */
export const LEVEL_ROLES: Record<PolicyLevel, readonly string[] | null> = { instance: ['admin'], organization: ORGANIZATION_ROLES, project: null }

const invalid = (message: string, hint: string, details?: unknown) => new SepareError(400, 'invalid_two_factor_policy', message, { hint, ...(details ? { details } : {}) })
const SHAPE = 'Send { "required": true, "roles": null | ["<role>", …], "graceDays": 0-90 } (roles null: everyone at this level), or { "required": false } to remove the policy'

/**
 * The policy after a change. `body`: { required?, roles?, graceDays? }; keys left out keep their value. `checkRole`
 * turns a project role reference into the stored id (a built-in name or a custom role's id). The grace period starts
 * again when the policy is turned on or the roles it covers change.
 */
export function nextPolicy(level: PolicyLevel, current: StoredPolicy | null, body: Record<string, unknown>, by: string | null, checkRole?: (r: string) => string): StoredPolicy | null {
  const { required, roles, graceDays } = body
  if (required !== undefined && typeof required !== 'boolean') throw invalid('required must be true or false', SHAPE)
  const on = required ?? !!current
  if (!on) {
    if (roles !== undefined || graceDays !== undefined) { if (required === false) return null; throw invalid('There is no policy to change here', SHAPE) }
    return null
  }
  let nextRoles: string[] | null = current?.roles ?? null
  if (roles !== undefined) {
    if (roles === null || roles === '*') nextRoles = null
    else if (!Array.isArray(roles) || !roles.length || roles.some((r) => typeof r !== 'string' || !r)) throw invalid('roles must be null (everyone) or a list of role names', SHAPE)
    else {
      const allowed = LEVEL_ROLES[level]
      const list = [...new Set((roles as string[]).map((r) => {
        if (allowed) { if (!allowed.includes(r)) throw invalid(`Unknown role "${r}" for a policy of the ${level === 'instance' ? 'server' : level}`, SHAPE, { allowed }); return r }
        return checkRole ? checkRole(r) : r
      }))]
      nextRoles = list.sort()
    }
  }
  let days = current?.graceDays ?? GRACE_DEFAULT_DAYS
  if (graceDays !== undefined) {
    if (typeof graceDays !== 'number' || !Number.isInteger(graceDays) || graceDays < 0 || graceDays > GRACE_MAX_DAYS) throw invalid(`graceDays must be a whole number from 0 to ${GRACE_MAX_DAYS}`, SHAPE)
    days = graceDays
  }
  const sameRoles = !!current && JSON.stringify(current.roles) === JSON.stringify(nextRoles)
  const now = nowIso()
  return { roles: nextRoles, graceDays: days, since: current && sameRoles ? current.since : now, updatedAt: now, updatedBy: by }
}

/** Store a level's policy (null removes it) and forget the cached answers. */
export function storePolicy(app: App, level: PolicyLevel, id: string | null, policy: StoredPolicy | null) {
  if (level === 'instance') {
    if (policy) app.admin.settings.set(INSTANCE_KEY, policy)
    else app.admin.settings.delete(INSTANCE_KEY)
  } else if (level === 'organization') {
    const o = app.identity.orgs.get(id!)
    if (!o) return
    const { twoFactor: _old, ...rest } = o.settings as Record<string, unknown>
    app.identity.orgs.update(o.id, { settings: (policy ? { ...rest, twoFactor: policy } : rest) as Organization['settings'] })
  } else {
    app.admin.updateProject(id!, { settings: { twoFactor: policy } as never }) // null removes the key (mergeSettings)
  }
  twoFactorChanged(app)
}

/** A policy as the API shows it. */
export const policyOut = (p: StoredPolicy | null) => (p ? { required: true, roles: p.roles, graceDays: p.graceDays, since: p.since, updatedAt: p.updatedAt, updatedBy: p.updatedBy, ...(p.demo ? { demo: true } : {}) } : { required: false, roles: null, graceDays: GRACE_DEFAULT_DAYS, since: null, updatedAt: null, updatedBy: null })
