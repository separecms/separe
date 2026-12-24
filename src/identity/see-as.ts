// TES-493: "See as another user". An admin switches to a chosen user in the Studio and uses it exactly as that person
// sees it, then exits. Guide: docs/guides/access-control/members.md#see-as-another-user. Table: 000_baseline.sql.
//
// How it works, in one place each (no route knows about the mode):
// - The mode belongs to the admin's own session (the row is keyed by the hash of the session cookie). No credential of
//   the target is read, made or shown: not the password, two-factor secrets, sessions or tokens.
// - The auth middleware (src/server/http.ts) asks seeAsPrincipal() for every cookie request. With an active row the
//   request's principal is the *target* user, tagged with `seeAs`; every route, GROQ filter, module gate, dataset and
//   type scope and private type check then resolves the target's access through Identity.access as for any user.
// - An organization or project administrator sees the target inside that organization or project only: the principal
//   carries `organizationScope` or `projectScope`, which the same resolver applies (never above the admin's own reach).
// - seeAsGuard() (same middleware) refuses writes while the mode is read-only, and the account and credential routes
//   always. requireReauth() refuses password confirmations.
// - The activity log (src/activity/log.ts) rewrites the actor of every event in the mode to "<admin> as <user>".
// - People only: a session cookie starts it. Tokens, OAuth grants and agents cannot (see_as_people_only); they read the
//   state with GET /v1/see-as and the MCP tool whoami.
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { SepareError, badRequest, forbidden, notFound } from '../lib/errors.ts'
import { can, reachOf, userReaches, withReach, type Principal, type SeeAsTag } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import type { App } from '../server/context.ts'
import type { ActivityAction } from '../activity/actions.ts'
import { insideProject, recordDenied } from '../activity/outsiders.ts' // TES-743 (F1)

type Row = Record<string, any>

export type SeeAsScope = SeeAsTag['scope']
export type SeeAsEnd = 'exit' | 'expired' | 'signed_out' | 'revoked'
export interface SeeAsSession {
  id: string; sessionHash: string; adminId: string; targetId: string; scope: SeeAsScope; scopeId: string | null
  readOnly: boolean; startedAt: string; expiresAt: string; endedAt: string | null; endReason: SeeAsEnd | null; requests: number
}

/** The time limit of the mode, in minutes: the default, and the range a start may ask for. */
export const SEE_AS_MINUTES = { default: 30, min: 5, max: 120 } as const
export const seeAsClock = { now: () => Date.now() }

const toSession = (r: Row): SeeAsSession => ({
  id: r.id, sessionHash: r.session_hash, adminId: r.admin_id, targetId: r.target_id, scope: r.scope, scopeId: r.scope_id ?? null,
  readOnly: !!r.read_only, startedAt: r.started_at, expiresAt: r.expires_at, endedAt: r.ended_at ?? null, endReason: r.end_reason ?? null, requests: Number(r.requests ?? 0),
})

/**
 * The rows. Active rows are kept in memory by session hash (loaded once), so a request of a session that is not in the
 * mode costs one Map lookup. One Node process serves an instance; the CLI never starts or ends the mode.
 */
export class SeeAsStore {
  db: DatabaseSync
  #active: Map<string, SeeAsSession> | null = null
  constructor(db: DatabaseSync) { this.db = db }

  #map(): Map<string, SeeAsSession> {
    if (!this.#active) {
      this.#active = new Map()
      for (const r of stmt(this.db, 'SELECT * FROM see_as_sessions WHERE ended_at IS NULL').all() as Row[]) this.#active.set(r.session_hash, toSession(r))
    }
    return this.#active
  }
  /** The open row of a session (it may be past its time limit: the caller ends it). */
  active(sessionHash: string): SeeAsSession | undefined { return this.#map().get(sessionHash) }
  /** Every open row, oldest first. */
  listActive(): SeeAsSession[] { return [...this.#map().values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)) }
  start(input: { sessionHash: string; adminId: string; targetId: string; scope: SeeAsScope; scopeId: string | null; readOnly: boolean; minutes: number }): SeeAsSession {
    const now = seeAsClock.now()
    const s: SeeAsSession = { id: newId('sas'), sessionHash: input.sessionHash, adminId: input.adminId, targetId: input.targetId, scope: input.scope, scopeId: input.scopeId,
      readOnly: input.readOnly, startedAt: new Date(now).toISOString(), expiresAt: new Date(now + input.minutes * 60e3).toISOString(), endedAt: null, endReason: null, requests: 0 }
    stmt(this.db, 'INSERT INTO see_as_sessions (id,session_hash,admin_id,target_id,scope,scope_id,read_only,started_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(s.id, s.sessionHash, s.adminId, s.targetId, s.scope, s.scopeId, s.readOnly ? 1 : 0, s.startedAt, s.expiresAt)
    this.#map().set(s.sessionHash, s)
    return s
  }
  setReadOnly(s: SeeAsSession, readOnly: boolean) {
    stmt(this.db, 'UPDATE see_as_sessions SET read_only = ? WHERE id = ?').run(readOnly ? 1 : 0, s.id)
    s.readOnly = readOnly
  }
  /** Count a request made in the mode (kept in memory, written when the row ends). */
  count(s: SeeAsSession) { s.requests++ }
  end(s: SeeAsSession, reason: SeeAsEnd): SeeAsSession {
    const map = this.#map()
    if (map.get(s.sessionHash)?.id === s.id) map.delete(s.sessionHash)
    s.endedAt = nowIso(); s.endReason = reason
    // The row is gone when one of the two users was deleted (ON DELETE CASCADE): nothing to update then.
    stmt(this.db, 'UPDATE see_as_sessions SET ended_at = ?, end_reason = ?, requests = ? WHERE id = ? AND ended_at IS NULL').run(s.endedAt, reason, s.requests, s.id)
    return s
  }
  /**
   * Rows that are on right now: open and within their time limit. A row past its limit stays open until its session's
   * next request (which is refused once, see seeAsPrincipal) or sign-out; the lists people and agents read leave it out.
   */
  listCurrent(): SeeAsSession[] { const now = seeAsClock.now(); return this.listActive().filter((s) => Date.parse(s.expiresAt) > now) }
  /** Rows a user started that are on right now (the MCP tool whoami). */
  activeOf(userId: string): SeeAsSession[] { return this.listCurrent().filter((s) => s.adminId === userId) }
}

const personOf = (u: User) => ({ id: u.id, name: u.name, email: u.email })
const labelOf = (u: { name: string; email: string }) => u.name || u.email

/** What the HTTP API, the Studio's bar and whoami show of a row (never a secret: there is none). */
export function seeAsView(app: App, s: SeeAsSession) {
  const admin = app.admin.userById(s.adminId), user = app.admin.userById(s.targetId)
  const project = s.scope === 'project' && s.scopeId ? app.admin.project(s.scopeId) : undefined
  const org = s.scope === 'organization' && s.scopeId ? app.identity.orgs.get(s.scopeId) : undefined
  return {
    id: s.id,
    admin: admin ? personOf(admin) : { id: s.adminId, name: '', email: '' },
    user: user ? personOf(user) : { id: s.targetId, name: '', email: '' },
    scope: s.scope,
    ...(s.scope === 'project' ? { project: { id: s.scopeId, name: project?.name ?? null } } : {}),
    ...(s.scope === 'organization' ? { organization: { id: s.scopeId, name: org?.name ?? null } } : {}),
    readOnly: s.readOnly, startedAt: s.startedAt, expiresAt: s.expiresAt,
    secondsLeft: Math.max(0, Math.round((Date.parse(s.expiresAt) - seeAsClock.now()) / 1000)),
  }
}

const HIGHER_HINT = 'You can see as people whose role you could grant yourself. Ask an instance admin (or, in a project, its owner) to check what this person sees'

/**
 * May `admin` see Separe as `target`, and how far? Throws when not.
 * - An instance admin: anyone, everywhere (scope instance).
 * - An administrator of an organization (`organizationId`): people of that organization, inside it. Not instance
 *   admins and not owners of one of its projects (an administrator cannot grant either).
 * - An admin or owner of a project (`projectId`): members of that project, inside it. Not instance admins, and not its
 *   owners unless the admin is an owner too.
 * People the caller cannot see at all are "not found", so the route does not reveal accounts.
 */
export function authorizeSeeAs(app: App, admin: User, target: User | undefined, where: { projectId?: string | null; organizationId?: string | null }): { scope: SeeAsScope; scopeId: string | null } {
  const orgs = app.identity.orgs
  const stored = app.admin.userById(admin.id)
  if (!stored || stored.status !== 'active') throw forbidden('admin')
  const fresh = withReach(stored, reachOf(admin)) // TES-582: with the limit of the session that asks
  if (fresh.isInstanceAdmin) {
    if (!target) throw notFound('User')
    checkTarget(fresh, target)
    return { scope: 'instance', scopeId: null }
  }
  if (where.projectId) {
    const project = app.admin.project(where.projectId)
    const mine = project ? app.identity.access({ kind: 'user', user: fresh }, project.id) : null
    if (!project || !mine || !can(mine, 'admin')) throw forbidden('admin')
    // A member of the project (or an administrator of its organization); an instance admin who is neither is not listed
    // in the project, so not found either.
    const theirs = target && app.identity.grantFor(project.id, target.id) ? app.identity.userAccess(project.id, target) : null
    if (!target || !theirs) throw notFound('User')
    checkTarget(fresh, target)
    if (target.isInstanceAdmin) throw higher('an instance admin')
    if (theirs.role === 'owner' && !theirs.customRole && mine.role !== 'owner') throw higher('an owner of this project')
    return { scope: 'project', scopeId: project.id }
  }
  if (where.organizationId) {
    const org = orgs.get(where.organizationId)
    // Outsiders get the same answer as for an unknown organization.
    if (!org || !userReaches(fresh, org.id) || orgs.role(org.id, fresh.id) !== 'administrator') throw forbidden('organization:administrator')
    if (!target || (orgs.role(org.id, target.id) == null && orgs.memberProjectIds(org.id, target.id).length === 0)) throw notFound('User')
    checkTarget(fresh, target)
    if (target.isInstanceAdmin) throw higher('an instance admin')
    for (const pid of orgs.memberProjectIds(org.id, target.id)) {
      const g = app.identity.store.grant(pid, target.id)
      if (g?.role === 'owner' && !g.custom && !(app.identity.store.grant(pid, fresh.id)?.role === 'owner')) throw higher(`the owner of the project "${app.admin.project(pid)?.name ?? pid}"`)
    }
    return { scope: 'organization', scopeId: org.id }
  }
  throw forbidden('instance:admin')
}
const higher = (what: string) => new SepareError(403, 'see_as_higher_role', `This person is ${what}: a higher role than you may grant`, { hint: HIGHER_HINT })
function checkTarget(admin: User, target: User) {
  if (target.id === admin.id) throw badRequest('You already see Separe as yourself', undefined, 'Choose another user')
  if (target.status !== 'active') throw badRequest(`This account is ${target.status === 'invited' ? 'not active yet (the invitation is not accepted)' : 'disabled'}: there is nothing to see as this person`, { status: target.status })
}

const expired = () => new SepareError(403, 'see_as_expired', 'The time limit of "See as another user" is over: you are yourself again', {
  hint: 'Reload the Studio. Start it again from the user\'s page (Server admin › Users, a project\'s Members, an organization\'s members)' })

function record(app: App, s: SeeAsSession, action: ActivityAction, opts: { ip?: string | null; details?: Record<string, unknown> } = {}) {
  const v = seeAsView(app, s)
  app.activity.record({
    action, category: 'security', projectId: s.scope === 'project' ? s.scopeId : null, organizationId: s.scope === 'organization' ? s.scopeId : null,
    actor: { kind: 'user', id: v.admin.id, label: labelOf(v.admin) }, target: { type: 'user', id: v.user.id, label: labelOf(v.user) },
    ...(opts.ip !== undefined ? { ip: opts.ip } : {}),
    details: { seeAsSession: s.id, scope: s.scope, readOnly: s.readOnly, ...opts.details },
  })
}

/** End the mode of a row and record it ("<admin> stopped seeing as <user>"). */
export function endSeeAs(app: App, s: SeeAsSession, reason: SeeAsEnd, ip?: string | null) {
  app.identity.seeAs.end(s, reason)
  record(app, s, 'see_as.ended', { ip, details: { reason, requests: s.requests } })
}

/**
 * The principal of a cookie request whose session is in the mode, or null when it is not. Past the time limit the mode
 * ends and this one request is refused (see_as_expired), so nothing made for the target's view runs with the admin's
 * rights; the next request is the admin again. The admin's right to see as the target is checked again on every
 * request (a demoted admin, a removed member or a promoted target ends the mode).
 */
export function seeAsPrincipal(app: App, s: { user: User; csrf: string; session: { idHash: string } }, ip: string | null): Principal | null {
  const store = app.identity.seeAs
  const row = store.active(s.session.idHash)
  if (!row) return null
  if (row.adminId !== s.user.id) { store.end(row, 'revoked'); return null } // the cookie hash now belongs to someone else: never
  if (Date.parse(row.expiresAt) <= seeAsClock.now()) { endSeeAs(app, row, 'expired', ip); throw expired() }
  const target = app.admin.userById(row.targetId)
  try {
    const where = row.scope === 'project' ? { projectId: row.scopeId } : row.scope === 'organization' ? { organizationId: row.scopeId } : {}
    const now = authorizeSeeAs(app, s.user, target, where)
    if (now.scope !== row.scope) throw forbidden('admin') // e.g. the admin became an instance admin meanwhile: start again
  } catch (e) {
    endSeeAs(app, row, 'revoked', ip)
    throw new SepareError(403, 'see_as_expired', '"See as another user" ended: you may no longer see as this person. You are yourself again', {
      details: { reason: (e as SepareError).code ?? 'forbidden' }, hint: 'Reload the Studio' })
  }
  store.count(row)
  const tag: SeeAsTag = { id: row.id, admin: personOf(s.user), scope: row.scope, scopeId: row.scopeId, readOnly: row.readOnly, startedAt: row.startedAt, expiresAt: row.expiresAt }
  // TES-582: what the admin's session does not open stays closed in the mode too.
  return { kind: 'user', user: withReach(target!, reachOf(s.user)), csrf: s.csrf, seeAs: tag,
    ...(row.scope === 'organization' ? { organizationScope: [row.scopeId!] } : {}),
    ...(row.scope === 'project' ? { projectScope: [row.scopeId!] } : {}) }
}

/**
 * Long-lived streams (live content, live analytics) check their credential on every heartbeat. A stream opened in the
 * mode goes on only while the same row is on and in time; a stream opened as the admin ends when the session enters
 * the mode. Returns the principal to go on with, null to close the stream, undefined when the mode is not involved.
 */
export function recheckSeeAs(app: App, principal: Principal, sessionHash: string): Principal | null | undefined {
  const row = app.identity.seeAs.active(sessionHash)
  const tag = principal.kind === 'user' ? principal.seeAs : undefined
  if (!row && !tag) return undefined
  return row && tag && row.id === tag.id && Date.parse(row.expiresAt) > seeAsClock.now() ? principal : null
}

/** Start the mode for a session. `allowChanges` starts it writable (recorded); the default is read-only. */
export function startSeeAs(app: App, admin: User, sessionHash: string, input: { userId: unknown; projectId?: unknown; organizationId?: unknown; minutes?: unknown; allowChanges?: unknown }): SeeAsSession {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  const userId = str(input.userId)
  if (!userId) throw badRequest('userId is required', undefined, 'Send { "userId": "<id of the user to see as>" }; project and organization admins add projectId or organizationId')
  let minutes: number = SEE_AS_MINUTES.default
  if (input.minutes !== undefined && input.minutes !== null) {
    minutes = Number(input.minutes)
    if (!Number.isInteger(minutes) || minutes < SEE_AS_MINUTES.min || minutes > SEE_AS_MINUTES.max) {
      throw badRequest(`minutes must be an integer from ${SEE_AS_MINUTES.min} to ${SEE_AS_MINUTES.max}`, { minutes: input.minutes, min: SEE_AS_MINUTES.min, max: SEE_AS_MINUTES.max }, `Leave it out for ${SEE_AS_MINUTES.default} minutes`)
    }
  }
  const { scope, scopeId } = authorizeSeeAs(app, admin, app.admin.userById(userId), { projectId: str(input.projectId), organizationId: str(input.organizationId) })
  const s = app.identity.seeAs.start({ sessionHash, adminId: admin.id, targetId: userId, scope, scopeId, readOnly: input.allowChanges !== true, minutes })
  record(app, s, 'see_as.started', { details: { minutes, expiresAt: s.expiresAt } })
  return s
}

/** The explicit "allow changes as this user" switch (and back to read-only), recorded. */
export function setSeeAsChanges(app: App, s: SeeAsSession, allow: boolean) {
  if (s.readOnly === !allow) return
  app.identity.seeAs.setReadOnly(s, !allow)
  record(app, s, allow ? 'see_as.changes_allowed' : 'see_as.changes_disallowed')
}

// ------------------------------------------------------------------------------------------------ the request guard
/** Routes that work in the mode whatever it allows: its own, the sign-out, and what the Studio reads to draw itself. */
const ALWAYS = /^\/v1\/(see-as|auth\/logout|auth\/session)$/
const ACCOUNT_READ = /^\/v1\/auth\/(me|status)$/
/** The account of the person and everything that makes or shows a credential: never in the mode, not even to read. */
const ACCOUNT = /^\/(v1\/auth\/|v1\/oauth\/|oauth\/authorize)/
const CREDENTIALS = /^\/v1\/(projects\/[^/]+|organizations\/[^/]+|instance)\/tokens(\/|$)/
/** POSTs that only read (long GROQ queries, validation): the same routes the CSRF check exempts. */
const READ_ONLY_POST = /^\/p\/[^/]+\/[^/]+\/data\/(query|graphql|validate)\//

/**
 * The limits of a request in the mode, checked once in the auth middleware for every route:
 * - the target's account (password, email, two-factor, sessions, sign-in history, personal agent tokens, OAuth
 *   consent) is out of reach, and no API token is created or changed (see_as_account_protected);
 * - while read-only, every write is refused (see_as_read_only).
 */
export function seeAsGuard(app: App, p: Principal, method: string, path: string, ip: string | null): void {
  if (p.kind !== 'user' || !p.seeAs) return
  try { check(p, method, path) } catch (e) {
    // A refused write is a denied attempt in the activity log, like any other (this runs before the routes' recorder).
    if (!/^(GET|HEAD|OPTIONS)$/.test(method)) {
      const pid = /^\/(?:v1\/projects|p)\/([^/]+)/.exec(path)?.[1] ?? null
      const project = pid ? app.admin.project(pid) : undefined
      const who = { session: p.seeAs.id, admin: { id: p.seeAs.admin.id, label: labelOf(p.seeAs.admin) }, user: { id: p.user.id, label: labelOf(p.user) } }
      // TES-743 (F1): an administrator from outside the project's organization is named in the instance log only.
      if (project && !insideProject(app, p, project.id)) {
        recordDenied(app, { action: 'request.denied', category: 'security', outcome: 'denied', projectId: project.id, ip, via: 'studio', actor: p, target: { type: 'route', id: path.slice(0, 300) },
          details: { method, route: path.slice(0, 300), error: (e as SepareError).code } })
      } else app.activity.record({
        action: 'request.denied', category: 'security', outcome: 'denied', projectId: project?.id ?? null, ip, via: 'studio',
        actor: { kind: 'user', id: who.admin.id, label: `${who.admin.label} as ${who.user.label}`, as: who.user }, target: { type: 'route', id: path.slice(0, 300) },
        details: { method, route: path.slice(0, 300), error: (e as SepareError).code, seeAs: who },
      })
    }
    throw e
  }
}
function check(p: Extract<Principal, { kind: 'user' }>, method: string, path: string): void {
  if (!p.seeAs) return
  if (ALWAYS.test(path)) return
  const read = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
  if (ACCOUNT_READ.test(path) && read) return
  if (ACCOUNT.test(path) || (CREDENTIALS.test(path) && !read)) {
    throw new SepareError(403, 'see_as_account_protected', 'Not while you see Separe as another user: their account, sign-ins, sessions and tokens stay theirs', {
      details: { seeAs: p.seeAs.id }, hint: 'Exit "See as" first (DELETE /v1/see-as, or Exit in the bar at the top of the Studio). To help with an account, use Server admin › Users as yourself' })
  }
  if (!read && p.seeAs.readOnly && !READ_ONLY_POST.test(path)) {
    throw new SepareError(403, 'see_as_read_only', `You see Separe as ${labelOf(p.user)} without changing anything: this request would write`, {
      details: { seeAs: p.seeAs.id, readOnly: true }, hint: 'Turn on "Allow changes as this user" in the bar at the top of the Studio (PATCH /v1/see-as { "allowChanges": true }); it is recorded in the activity log. Or exit and make the change as yourself' })
  }
}
