// TES-582: what a Studio session opens. This is the one place where a session becomes a principal: every request
// (src/server/http.ts), every live stream that checks again (src/server/sse.ts) and "See as another user" go through
// sessionPrincipal(). It puts the limit on the session's user object (SessionReach in src/auth/permissions.ts), where
// Identity.access, orgCaller and everything a session can make read it.
//
//   a session of single sign-on     opens the connection's organization only, without instance admin rights. When an
//                                    instance admin gave the connection the whole server, it opens everything of the
//                                    person, and Server admin when their own second factor was asked for too.
//   any session                     does not open an organization that requires single sign-on, unless it came from that
//                                    organization's connection, or its person is an emergency administrator who signed
//                                    in with their own second factor.
//
// sessionGate() refuses what such a session asks of routes outside its organization, with a sentence that names the
// way on. It is deny by default: a route that belongs to no organization is closed to a limited session until it is on
// the list below. It explains and it is the second lock; the first is the access rules, which hold without it.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { SessionRow } from '../../store/sqlite/admin-store.ts'
import { inOrganizationScope, reachOf, reachesProject, userReaches, withReach, type Principal, type SessionReach } from '../permissions.ts'
import { seeAsPrincipal } from '../../identity/see-as.ts'
import { SepareError } from '../../lib/errors.ts'
import { safeDecode } from '../../lib/route-path.ts'
import { sessionClock, DAY } from '../sessions.ts'
import type { SsoConnection } from './store.ts'

/** Where a browser starts a sign-in with the organization's provider. */
export const startPath = (c: Pick<SsoConnection, 'id'>) => `/v1/auth/sso/start?connection=${c.id}`

/** May this administrator still sign in the old way while single sign-on is required (their part: a second factor and the role)? */
export function emergencyReady(app: App, organizationId: string, userId: string): boolean {
  const u = app.admin.userById(userId)
  return !!u && u.status === 'active' && app.identity.orgs.role(organizationId, userId) === 'administrator' && app.identity.twoFactorEnabled(userId)
}

const ORG_ONLY = new Map<string, SessionReach>()
/** Is the sign-in at the provider that made the session still good? (The connection on, the person linked, not too long ago.) */
export function ssoSessionValid(app: App, userId: string, sso: { connectionId: string; at: string }): SsoConnection | null {
  const conn = app.sso.byId(sso.connectionId)
  if (!conn || !conn.enabled || !app.identity.orgs.get(conn.organizationId)) return null
  if (!app.sso.identityIn(conn.id, userId)) return null
  return sessionClock.now() - Date.parse(sso.at) < conn.reauthDays * DAY ? conn : null
}

/** The limit of a session, null for none; 'ended' when its sign-in at the provider no longer counts. */
export function sessionReach(app: App, user: Pick<User, 'id'>, session: Pick<SessionRow, 'sso' | 'secondFactorAt'>): SessionReach | null | 'ended' {
  const connections = app.sso.connections()
  if (session.sso) {
    const own = ssoSessionValid(app, user.id, session.sso)
    if (!own) return 'ended'
    if (own.reach === 'organization') {
      let r = ORG_ONLY.get(own.organizationId)
      if (!r) ORG_ONLY.set(own.organizationId, r = Object.freeze({ only: own.organizationId, closed: Object.freeze([]) as readonly string[], noAdmin: true }))
      return r
    }
    return { only: null, closed: connections.filter((c) => c.required && c.enabled && c.id !== own.id).map((c) => c.organizationId), noAdmin: !session.secondFactorAt }
  }
  if (!connections.length) return null
  const closed = connections.filter((c) => c.required && c.enabled
    && !(session.secondFactorAt && c.join.emergency.includes(user.id) && emergencyReady(app, c.organizationId, user.id))).map((c) => c.organizationId)
  return closed.length ? { only: null, closed, noAdmin: false } : null
}

type LoadedSession = { user: User; csrf: string; session: SessionRow }
/** The principal of a session cookie: the person, or who they see Separe as; null when the session ended with its sign-in. */
export function sessionPrincipal(app: App, s: LoadedSession, ip: string | null): Principal | null {
  const reach = sessionReach(app, s.user, s.session)
  if (reach === 'ended') return null
  const user = withReach(s.user, reach)
  return seeAsPrincipal(app, { ...s, user }, ip) ?? { kind: 'user', user, csrf: s.csrf }
}
/** A stream that was opened with `principal` checks its session again: the principal with today's limit, null to close. */
export function recheckSession(app: App, principal: Extract<Principal, { kind: 'user' }>, s: LoadedSession): Extract<Principal, { kind: 'user' }> | null {
  const reach = sessionReach(app, s.user, s.session)
  if (reach === 'ended') return null
  if (principal.seeAs) {
    const target = app.admin.userById(principal.user.id)
    return target ? { ...principal, user: withReach(target, reach) } : null
  }
  return s.user.id === principal.user.id ? { kind: 'user', user: withReach(s.user, reach), csrf: s.csrf } : null
}

/**
 * The organization whose two-factor policies the session's provider meets already: its administrator said that the
 * provider asks for a second factor. Null when Separe's own factor counts, as in every other session.
 */
export function metByProvider(app: App, session: Pick<SessionRow, 'sso'>): string | null {
  const c = session.sso ? app.sso.byId(session.sso.connectionId) : undefined
  return c?.providerMfa ? c.organizationId : null
}

// ------------------------------------------------------------------------------------------------ lists and stored rows
// A route about the person themselves reads rows by user id, and those rows are in every organization of theirs. These
// two keep the session's limit there; test/sso-limits.test.ts asks every such route for what it must not show.
/** Does the caller (a session, or an agent credential) reach the project a row belongs to? `null`: a row outside the projects. */
export function reachesRow(app: App, p: Principal, projectId: string | null): boolean {
  if (p.kind !== 'user') return true
  const project = projectId ? app.admin.project(projectId) : null
  if (project) return reachesProject(p, project)
  // Outside the projects, or in one that is in the trash: it can be about anything of the person.
  return inOrganizationScope(p, null) && !p.organizationExcluded?.length && !closedOf(app, p.user)
}
/** An organization of the person that their session does not open because it requires single sign-on, or null. */
function closedOf(app: App, user: User): string | null {
  const r = reachOf(user)
  if (!r?.closed.length) return null
  const own = app.admin.organizationsWith(user.id)
  return r.closed.find((id) => own.includes(id)) ?? null
}
/**
 * The person's own conversations with the assistant outside projects are about everything of theirs. 403 for a session
 * that does not open all of it: such a conversation is not read, continued or started. Null when it is open.
 */
export function outsideProjectsClosed(app: App, user: User): SepareError | null {
  const only = reachOf(user)?.only
  if (only) return ssoSessionLimited(app, only)
  const oid = closedOf(app, user)
  return oid ? new SepareError(403, 'sso_session_limited', `The assistant outside projects is closed while "${nameOf(app, oid)}" requires single sign-on`, {
    details: { organizationId: oid, organization: nameOf(app, oid) }, hint: 'Open a project and ask the assistant there',
  }) : null
}
/** The account of a session as it is stored now, still with the session's limit: never decide with userById() alone. */
export function readAgain(app: App, user: Pick<User, 'id'>): User | undefined {
  const stored = app.admin.userById(user.id)
  return stored && withReach(stored, reachOf(user))
}

// ------------------------------------------------------------------------------------------------ the answers
const nameOf = (app: App, oid: string) => app.identity.orgs.get(oid)?.name ?? oid
export function ssoRequired(app: App, organizationId: string): SepareError {
  const c = app.sso.ofOrganization(organizationId)
  return new SepareError(403, 'sso_required', `"${nameOf(app, organizationId)}" opens with single sign-on`, {
    details: { organizationId, organization: nameOf(app, organizationId), ...(c ? { start: startPath(c) } : {}) },
    hint: 'Sign in with your organization\'s provider: open the start address in a browser (the Studio has a button for it). An administrator who may still sign in the old way needs their own second factor for it',
  })
}
export function ssoSessionLimited(app: App, organizationId: string): SepareError {
  return new SepareError(403, 'sso_session_limited', `This session opens "${nameOf(app, organizationId)}" only`, {
    details: { organizationId, organization: nameOf(app, organizationId) },
    hint: 'You signed in with this organization\'s single sign-on. For anything else (other organizations, Server admin, your account settings), sign out and sign in with your own password or a link by email',
  })
}
/** 403 for an instance admin whose session does not carry the right (null when it does, or they are none). */
export function adminLeftOut(app: App, p: Principal): SepareError | null {
  if (p.kind !== 'user') return null
  const r = reachOf(p.user)
  if (!r?.noAdmin || !app.admin.userById(p.user.id)?.isInstanceAdmin) return null
  if (r.only) return ssoSessionLimited(app, r.only)
  return new SepareError(403, 'sso_second_factor_required', 'Server admin asks for your own second factor', {
    hint: app.identity.twoFactorEnabled(p.user.id) ? 'Sign out and sign in again: after your organization\'s sign-in, Separe asks for your code' : 'Turn on two-factor authentication in Account › Security, then sign in again',
  })
}

// ------------------------------------------------------------------------------------------------ the gate
/** The organization a path is about, or null. `delivery`: the content API, which also serves the public. */
export function organizationOfPath(app: App, path: string): { organizationId: string | null; delivery: boolean } | null {
  let m = /^\/v1\/organizations\/([^/]+)/.exec(path) ?? /^\/v1\/dashboards\/organization\/([^/]+)/.exec(path)
  if (m) return { organizationId: safeDecode(m[1]), delivery: false }
  m = /^\/v1\/projects\/([^/]+)/.exec(path) ?? /^\/v1\/dashboards\/project\/([^/]+)/.exec(path)
  if (m) return { organizationId: app.identity.orgs.ofProject(safeDecode(m[1])), delivery: false }
  m = /^\/p\/([^/]+)/.exec(path)
  return m ? { organizationId: app.identity.orgs.ofProject(safeDecode(m[1])), delivery: true } : null
}

const API_PATH = /^\/(v1|v\d{4}-\d{2}-\d{2}|mcp|oauth)(\/|$)/
/**
 * The routes outside any organization that a session limited to one may use. Each was read for what it answers or makes:
 * it filters by the session's reach, answers about the person only, or is public. Everything else is refused, above all
 * what outlives the session or speaks for the whole account (password, address, two-factor, sessions, chat accounts).
 */
const LIMITED: readonly [RegExp, RegExp][] = [
  // Who am I, the session itself, sign-in and sign-out.
  [/^GET$/, /^\/v1\/auth\/(me|status|session|account|two-factor|step-up|onboarding|notifications|sso\/account)$/],
  [/^POST$/, /^\/v1\/auth\/(logout|session|step-up\/(link|verify|remember)|two-factor\/remind-later)$/],
  [/^DELETE$/, /^\/v1\/auth\/step-up\/remember$/],
  [/^(PATCH|DELETE)$/, /^\/v1\/auth\/onboarding$/],
  [/^PATCH$/, /^\/v1\/auth\/(me|notifications)$/],
  [/^.*$/, /^\/v1\/auth\/(login|login\/2fa|handoff|magic-link|magic-link\/verify|setup|setup\/check|accept-invite|accept-invite\/check|reset-password|reset-password\/check|forgot-password|confirm-email|sso\/(lookup|start|callback\/[^/]+|confirm|link\/check))$/],
  // Setting up a second factor (the route refuses accounts that reach further than this organization: assertOwnAccount).
  [/^POST$/, /^\/v1\/auth\/2fa\/(setup|enable)$/],
  // What a session may make for agents: limited to the organization by the routes themselves.
  [/^GET$/, /^\/v1\/auth\/agent-access$/],
  [/^(POST|PATCH|DELETE)$/, /^\/v1\/auth\/agent-(tokens|grants)(\/[^/]+)?$/],
  [/^(GET|POST)$/, /^\/v1\/oauth\/requests\/[^/]+(\/(approve|deny))?$/],
  [/^GET$/, /^\/oauth\/authorize$/],
  [/^.*$/, /^\/mcp$/],
  // TES-1008: the link in an email is public and its signed token is the authority (src/server/routes/email.ts): it works
  // for anybody who has it, so for a session with a limit too.
  [/^(GET|POST)$/, /^\/v1\/email\/unsubscribe\/[^/]+$/],
  // Lists that hold what the session reaches.
  [/^(GET|POST)$/, /^\/v1\/(projects|organizations|search)$/],
  // Saved views, pins and filters name their place in `scope` (query or body), not in the path: the route itself refuses
  // the places the session does not open (assertScopeOpen, on the one scope it then uses).
  [/^(GET|POST)$/, /^\/v1\/views\/[^/]+$/],
  [/^(GET|PUT|DELETE)$/, /^\/v1\/views\/[^/]+\/[^/]+$/],
  [/^GET$/, /^\/v1\/inbox\/tasks(\/[^/]+)?$/],
  [/^POST$/, /^\/v1\/inbox\/tasks\/[^/]+\/decide$/],
  [/^GET$/, /^\/v1\/calendar\/feeds$/],
  [/^DELETE$/, /^\/v1\/calendar\/feeds\/[^/]+$/],
  [/^(GET|PATCH|PUT|DELETE)$/, /^\/v1\/profiles\/[^/]+(\/avatar)?$/],
  [/^GET$/, /^\/v1\/profiles\/avatars\/[^/]+$/],
  [/^.*$/, /^\/v1\/see-as$/],
  // The Studio's own material: documentation, field types, skills, plugin pages, brand files, places on a map.
  [/^GET$/, /^\/v1\/(docs|skills|plugins|brand)(\/|$)/],
  [/^GET$/, /^\/v1\/(field-types|geocode|agent\/tool-groups)$/],
  // Which modules exist and are on, as every signed-in person reads it: Modules & plugins of the organization and its projects.
  [/^GET$/, /^\/v1\/instance\/modules$/],
  [/^GET$/, /^\/v1\/ai\/assistant\/status$/],
]

/** Is the person part of the organization (then a refusal may say why; everybody else gets the answer for "unknown")? */
function insider(app: App, userId: string, organizationId: string): boolean {
  return !!app.admin.userById(userId)?.isInstanceAdmin || app.identity.orgs.role(organizationId, userId) !== undefined || app.identity.orgs.memberProjectIds(organizationId, userId).length > 0
}
const refusalFor = (app: App, reach: SessionReach, organizationId: string) => (reach.closed.includes(organizationId) ? ssoRequired(app, organizationId) : ssoSessionLimited(app, reach.only!))

/** Refuse what a session does not open. Throws 403 sso_required or sso_session_limited; does nothing for a full session. */
export function sessionGate(app: App, p: Principal, method: string, path: string): void {
  if (p.kind !== 'user' || p.agent) return
  const reach = reachOf(p.user)
  if (!reach) return
  const at = organizationOfPath(app, path)
  if (at) {
    // The content API serves the public too: what the person may not read there is answered by explainRefusal().
    if (at.delivery || !at.organizationId || userReaches(p.user, at.organizationId)) return
    if (insider(app, p.seeAs?.admin.id ?? p.user.id, at.organizationId)) throw refusalFor(app, reach, at.organizationId)
    return
  }
  if (!reach.only || !API_PATH.test(path)) return
  const m = method === 'HEAD' ? 'GET' : method
  if (m === 'OPTIONS' || LIMITED.some(([verb, re]) => verb.test(m) && re.test(path))) return
  throw ssoSessionLimited(app, reach.only)
}

/**
 * The gate for a route that names its place in `scope` instead of the path: project:<id>, organization:<id> or instance.
 * A limited session gets the answer of a closed address for everything outside its organization, a missing or unknown
 * scope included. Call it with the scope the route goes on with, never with the query or the body alone.
 */
export function assertScopeOpen(app: App, p: Principal, scope: string | undefined): void {
  const only = p.kind === 'user' && !p.agent ? reachOf(p.user)?.only : null
  if (!only) return
  const [, level, id] = /^(project|organization):(.+)$/.exec(scope ?? '') ?? []
  if ((level === 'project' ? app.identity.orgs.ofProject(id) : id) !== only) throw ssoSessionLimited(app, only)
}

/** A refusal of the content API because of the session's limit, said as such to people of the organization; else null. */
export function explainRefusal(app: App, p: Principal | undefined, path: string, err: SepareError): SepareError | null {
  if (!p || p.kind !== 'user' || p.agent || ![401, 403, 404].includes(err.status) || err.code.startsWith('sso_')) return null
  const reach = reachOf(p.user)
  const at = reach && organizationOfPath(app, path)
  if (!reach || !at?.organizationId || userReaches(p.user, at.organizationId)) return null
  return insider(app, p.seeAs?.admin.id ?? p.user.id, at.organizationId) ? refusalFor(app, reach, at.organizationId) : null
}

/**
 * A limited session may change something of the whole account only while the account is this organization's alone: no
 * other organization, no instance admin rights. Otherwise one organization's provider could change how a person signs in elsewhere.
 */
export function assertFullSession(app: App, user: User): void { const only = reachOf(user)?.only; if (only) throw ssoSessionLimited(app, only) }
export function assertOwnAccount(app: App, user: User): void {
  const only = reachOf(user)?.only
  if (only && !belongsOnlyTo(app, user.id, only)) throw ssoSessionLimited(app, only)
}
/** Is this organization the only one an account is in (projects in the trash count too), and is it no instance admin's? */
export function belongsOnlyTo(app: App, userId: string, organizationId: string): boolean {
  if (app.admin.userById(userId)?.isInstanceAdmin) return false
  const orgs = app.admin.organizationsWith(userId)
  return orgs.length === 1 && orgs[0] === organizationId
}

// ------------------------------------------------------------------------------------------------ people's credentials
/**
 * While an organization requires single sign-on, what a person carries outside the Studio (personal agent tokens,
 * connected apps, calendar addresses, chat accounts) works there only while their last sign-in with the provider is
 * younger than the organization's limit. A person who left the company cannot sign in there any more, so these end too.
 * True when the organization does not ask, or the sign-in is recent enough. Emergency administrators are not exempt:
 * theirs is the way back into the Studio, not a standing exception for agents.
 */
export function personalAccessFresh(app: App, userId: string, organizationId: string | null | undefined): boolean {
  const c = organizationId ? app.sso.ofOrganization(organizationId) : undefined
  if (!c?.required || !c.enabled) return true
  const last = app.sso.identityIn(c.id, userId)?.lastSignInAt
  return !!last && sessionClock.now() - Date.parse(last) < c.reauthDays * DAY
}
/** 403 for what a person carries when their sign-in with the organization's provider is too long ago. */
export function staleSignIn(app: App, organizationId: string, where: string, projectId?: string): SepareError {
  const c = app.sso.ofOrganization(organizationId)
  return new SepareError(403, 'sso_required', `"${nameOf(app, organizationId)}" requires single sign-on: this connection cannot act in ${where} until its person signs in there again`, {
    details: { organizationId, organization: nameOf(app, organizationId), ...(projectId ? { projectId } : {}), ...(c ? { start: startPath(c), signInAgainAfterDays: c.reauthDays } : {}) },
    hint: 'The person who made this connection signs in to the Studio with the organization\'s provider; it works again at once. For a robot nobody signs in for, use a project agent token or an organization token',
  })
}

// ------------------------------------------------------------------------------------------------ what a session makes
/**
 * A credential that acts as the person outlives the session, so it never reaches further than the session does. One that
 * left the person's instance admin rights out makes none: a credential reads the rights of the account, not of the session.
 */
export function assertMayMint(app: App, user: User): void {
  const r = reachOf(user)
  if (r?.noAdmin && app.admin.userById(user.id)?.isInstanceAdmin) throw adminLeftOut(app, { kind: 'user', user, csrf: '' })!
}
type CredentialReachInput = { scope: 'all' | 'organizations' | 'instance'; organizations: { organizationId: string }[] }
/** "Everything" as this session may give it away: the organizations it opens, by name where it does not open them all. */
export function everythingFor(app: App, user: User): { scope: CredentialReachInput['scope']; organizations: { organizationId: string; projects: null; permissions: null }[] } {
  const r = reachOf(user)
  if (user.isInstanceAdmin) return { scope: 'instance', organizations: [] } // an instance admin may lift the requirement itself
  if (!r || (!r.only && !r.closed.length)) return { scope: 'all', organizations: [] }
  const open = r.only ? [r.only] : app.identity.orgs.forUser(user.id).map((o) => o.organization.id).filter((id) => userReaches(user, id))
  return { scope: 'organizations', organizations: open.map((organizationId) => ({ organizationId, projects: null, permissions: null })) }
}
/** Is a credential inside what the session opens (an earlier one may reach further)? The first organization that is not, else null. */
export function credentialBeyond(app: App, user: User, t: CredentialReachInput): SepareError | null {
  const r = reachOf(user)
  if (!r) return null
  if (r.only) return t.scope === 'organizations' && t.organizations.every((o) => o.organizationId === r.only) ? null : ssoSessionLimited(app, r.only)
  if (user.isInstanceAdmin || !r.closed.length) return null
  const closed = r.closed.find((oid) => (t.scope === 'organizations' ? t.organizations.some((o) => o.organizationId === oid) : insider(app, user.id, oid)))
  return closed ? ssoRequired(app, closed) : null
}

/** GET /v1/auth/me: what the Studio says about a session's limit: the one organization it opens, and the ones that ask for single sign-on. */
export function ssoOfSession(app: App, p: Extract<Principal, { kind: 'user' }>): { sso?: { only: { id: string; name: string } | null; closed: { id: string; name: string; start: string }[]; adminLeftOut: boolean } } {
  const r = reachOf(p.user)
  if (!r) return {}
  const person = p.seeAs?.admin.id ?? p.user.id
  const closed = r.closed.filter((oid) => insider(app, person, oid)).flatMap((oid) => { const c = app.sso.ofOrganization(oid); return c ? [{ id: oid, name: nameOf(app, oid), start: startPath(c) }] : [] })
  const left = !p.seeAs && r.noAdmin && !!app.admin.userById(p.user.id)?.isInstanceAdmin
  return r.only || closed.length || left ? { sso: { only: r.only ? { id: r.only, name: nameOf(app, r.only) } : null, closed, adminLeftOut: left } } : {}
}
