// TES-596 (second review): one rule for lasting credentials that can administer something. Creating one, or widening
// one, is a person's act confirmed with the step-up ("Confirm it's you"), and the administrators of what it reaches
// hear about it. Otherwise a stolen Studio session could mint a never-expiring admin credential (an instance-scope
// personal agent token, or one that lists every organization, an OAuth grant with admin, an organization token with the
// administrator role, a project admin token) that outlives a password change and "sign out everywhere".
//
//   adminCapable…()            is this credential able to administer (the admin permission, an administrator role)?
//   confirmAdminCredential()   people only (403 human_required for agents and tokens), then requireStepUp
//   noticeAdminCredential()    a security notice to the administrators of what the credential reaches
//
// Used by POST/PATCH /v1/auth/agent-tokens, POST /v1/oauth/requests/:id/approve, POST/PATCH
// /v1/organizations/:oid/tokens and POST/PATCH /v1/projects/:pid/tokens.
import type { Context } from 'hono'
import type { App } from '../server/context.ts'
import type { Env, Helpers } from '../server/routes/shared.ts'
import type { User } from '../store/types.ts'
import type { CredentialScope, PartInput } from '../agent/credentials.ts'
import { SepareError } from '../lib/errors.ts'
import { requireStepUp } from './step-up.ts'
import { projectsForUser } from '../organizations/access.ts'
import { securityNoticeEmail } from '../email/templates.ts'
import { agentAccessUrl, sessionsUrl } from '../email/notices.ts'
import type { EmailDetail } from '../email/details.ts'

/** The fields a step-up confirmation sends with a change (routes that refuse unknown fields accept these). */
export const STEP_UP_FIELDS: readonly string[] = ['currentPassword', 'code', 'recoveryCode']

/** A permission cap that leaves admin in: null (no cap: whatever the holder has) or a list with "admin". */
export const capKeepsAdmin = (perms: readonly string[] | null | undefined) => perms == null || perms.includes('admin')

/** Does `user` administer something in this part of their reach (the organization, or one of these projects)? */
function administers(app: App, user: User, organizationId: string | null, projects?: readonly string[] | null): boolean {
  if (user.isInstanceAdmin) return true
  if (organizationId && !projects && app.identity.orgs.role(organizationId, user.id) === 'administrator') return true
  const pids = projects ?? projectsForUser(app, user, organizationId).map((p) => p.id)
  return pids.some((pid) => !!app.identity.userAccess(pid, user)?.perms.has('admin'))
}

/** The reach of a personal credential (a personal agent token, or an OAuth grant): its scope, parts and permission cap. */
export interface PersonalReach { scope: CredentialScope; organizations: PartInput[]; permissions: readonly string[] | null }

/** 2026-12-01: a personal credential's reach in words, for the Details block of its notice. */
export function reachText(app: App, r: PersonalReach): string {
  const where = r.scope === 'instance' ? 'The whole server (instance scope)' : r.scope === 'all' ? 'All your organizations and projects'
    : r.organizations.map((p) => {
      const name = app.identity.orgs.get(p.organizationId)?.name ?? p.organizationId
      return p.projects ? `${name} (${p.projects.length} project${p.projects.length === 1 ? '' : 's'})` : name
    }).join(', ') || 'No organization'
  return `${where}; ${r.permissions ? `permissions ${r.permissions.join(', ') || 'none'}` : 'your own permissions'}`
}

/** Can this personal credential administer anything (instance scope, or admin within its cap where the person has it)? */
export function adminCapablePersonal(app: App, user: User, r: PersonalReach): boolean {
  if (r.scope === 'instance') return true
  if (!capKeepsAdmin(r.permissions)) return false
  if (r.scope === 'all') return administers(app, user, null)
  return r.organizations.some((part) => capKeepsAdmin(part.permissions) && administers(app, user, part.organizationId, part.projects ?? null))
}

/** null = everything: a list reaches more when it becomes null or names something new (undefined: unchanged). */
export const listWidens = (next: readonly string[] | null | undefined, now: readonly string[] | null | undefined) =>
  next !== undefined && (next === null ? now != null : now != null && next.some((x) => !now.includes(x)))

const SCOPE_RANK: Record<CredentialScope, number> = { organizations: 0, all: 1, instance: 2 }
const partWidens = (was: PartInput, now: PartInput) => (!!was.projects && (!now.projects || now.projects.some((x) => !was.projects!.includes(x)))) || listWidens(now.permissions ?? null, was.permissions ?? null)

/** Does a personal credential's new reach go further than before (a wider scope, a new or looser organization part, a looser cap)? */
export function reachWidens(before: PersonalReach, after: PersonalReach): boolean {
  if (SCOPE_RANK[after.scope] !== SCOPE_RANK[before.scope]) return SCOPE_RANK[after.scope] > SCOPE_RANK[before.scope]
  if (listWidens(after.permissions, before.permissions)) return true
  if (after.scope === 'organizations') return after.organizations.some((p) => { const was = before.organizations.find((x) => x.organizationId === p.organizationId); return !was || partWidens(was, p) })
  // all / instance: parts only narrow; a part removed or loosened widens.
  return before.organizations.some((was) => { const now = after.organizations.find((x) => x.organizationId === was.organizationId); return !now || partWidens(was, now) })
}


/** A project token administers with the admin permission. */
export const adminCapableProjectToken = (perms: readonly string[]) => perms.includes('admin')

/** Does a policy change take approvals away (an agent waits for a person less often)? */
export function fewerApprovals(before: { requireApproval?: readonly string[] } | null | undefined, after: { requireApproval?: readonly string[] } | null | undefined): boolean {
  const next = after?.requireApproval ?? []
  // TES-982: `!media.public` works the other way: it takes an approval away.
  const runs = (x: string) => x.startsWith('!')
  return (before?.requireApproval ?? []).some((x) => !runs(x) && !next.includes(x)) || next.some((x) => runs(x) && !before?.requireApproval?.includes(x))
}

/** People only, confirmed: 403 human_required for agents, API tokens and in-process calls, then the step-up. */
export async function confirmAdminCredential(c: Context<Env>, app: App, h: Helpers, b: Record<string, unknown>, what: string,
  hint = 'A credential that can administer is created by a person in the Studio. Ask for a credential without admin, or ask a person to create it', o: { always?: boolean } = {}): Promise<void> {
  const p = c.get('principal')
  if (c.get('internal') || p.kind !== 'user' || p.agent) {
    throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio, who confirms it; agents and tokens cannot do this`, { hint })
  }
  await requireStepUp(c, app, h, p.user, b, { always: o.always }) // TES-693: an instance-wide one always asks
}

/** Who is told: the instance, organizations (their administrators) and projects (their owners and admins) reached. */
export interface NoticeReach { instance?: boolean; organizations?: string[]; projects?: string[] }

/** The people in charge of a reach: active accounts, each once (the instance admins when nobody else is). */
function recipients(app: App, reach: NoticeReach): Set<string> {
  const to = new Set<string>()
  const active = (u: { status: string; email: string }) => { if (u.status === 'active') to.add(u.email) }
  if (reach.instance) for (const u of app.admin.listUsers()) if (u.isInstanceAdmin) active(u)
  for (const oid of reach.organizations ?? []) for (const m of app.identity.orgs.members(oid)) if (m.role === 'administrator') active(m)
  for (const pid of reach.projects ?? []) for (const m of app.identity.store.members(pid)) if ((m.role === 'owner' || m.role === 'admin') && !m.roleId) active(m)
  if (!to.size) for (const u of app.admin.listUsers()) if (u.isInstanceAdmin) active(u)
  return to
}
export function noticeAdministrators(app: App, reach: NoticeReach, event: string, detail: string, except?: string, by?: User | null, page?: { url: string; label: string }): Promise<void> {
  const to = recipients(app, reach)
  if (except) to.delete(except)
  // TES-673: the promise settles when every notice was handed to the transport (the CLI waits for it before it exits).
  // 2026-12-01: the details name who and through what; not where from (the notice goes to other people).
  return Promise.all([...to].map((email) => app.identity.mailer.send(securityNoticeEmail({ to: email, event, detail, url: page?.url ?? sessionsUrl(app), ...(page ? { buttonLabel: page.label } : {}), details: app.identity.details({ to: email, account: null, by: by?.email ?? null }) }))
    .catch((e) => console.error('[separe] security notice', (e as Error).message)))).then(() => undefined)
}

/**
 * A security notice to the administrators of what an admin-capable credential reaches (the instance admins for the
 * instance). TES-597: a personal credential's own person is left out (they get noticePersonalCredential instead).
 */
export function noticeAdminCredential(app: App, by: User | null, what: string, reach: NoticeReach, except?: string): Promise<void> {
  const who = by?.email ?? 'Someone'
  return noticeAdministrators(app, reach, `${who} created ${what}`, `${who} created ${what}. It can administer what it reaches until it expires or is revoked. If you do not know about this, revoke it and review the server's sessions.`, except, by)
}

/**
 * TES-597: every new personal agent token and OAuth connection, admin-capable or not, sends its person a security
 * notice: it lasts after a stolen session ends, and the email may be the only sign of one. (Creating one that cannot
 * administer asks for no step-up: connecting Claude or the CLI stays one click; recovery revokes them all.)
 */
export function noticePersonalCredential(app: App, user: User, event: string, detail: string, /** 2026-12-01: rows for the Details block (the app, the token) */ more?: EmailDetail[]) {
  void app.identity.mailer.send(securityNoticeEmail({ to: user.email, event, url: agentAccessUrl(app), buttonLabel: 'Review your connections', details: app.identity.details({ to: user.email, by: user.email, more, request: true }),
    detail: `${detail} It acts as you until it expires or is revoked.`, ifNotYou: 'If this was not you, change your password: that signs out every session and revokes your agent tokens and connected apps.' }))
    .catch((e) => console.error('[separe] security notice', (e as Error).message))
}

/**
 * TES-597 (review M2): a project, organization or instance token made from a person's session sends that person a
 * notice. It is not revoked with their agent access (it belongs to the project, organization or server), so the email
 * may be the only sign that a stolen session made one. Agents and tokens creating tokens send none (no session).
 * Returns the address told, to leave out of the administrators' notice (one email each).
 */
export function noticeTokenCreator(c: Context<Env>, app: App, event: string, detail: string, url: string): string | undefined {
  const p = c.get('principal')
  if (c.get('internal') || p.kind !== 'user' || p.agent || p.seeAs || !c.get('session')) return
  void app.identity.mailer.send(securityNoticeEmail({ to: p.user.email, event, url, buttonLabel: 'Review tokens', details: app.identity.details({ to: p.user.email, by: p.user.email, request: true }),
    detail: `${detail} It works until it expires or is revoked, also after a password change: tokens of a project, an organization or the server are not revoked with your agent access.`, ifNotYou: 'If this was not you, revoke it and change your password.' }))
    .catch((e) => console.error('[separe] security notice', (e as Error).message))
  return p.user.email
}

// ------------------------------------------------------------------------------------------------ roles that administer
// TES-596 (third review, owner decision): a role that administers is as lasting as a credential: its holder signs in and
// creates credentials. Giving owner, admin (project) or administrator (organization), also by invitation or in bulk, is a
// person's act with the step-up, and the people in charge hear about it. The other roles are given as before.

/** A project role that administers: the built-in owner or admin (custom roles never carry admin). */
export const roleAdministers = (r: { role: string; roleId?: string | null; orgRoleId?: string | null } | null | undefined) =>
  !!r && !r.roleId && !r.orgRoleId && (r.role === 'owner' || r.role === 'admin')

/** An organization role that administers. */
export const orgRoleAdministers = (role: string | null | undefined) => role === 'administrator'

/** People only, confirmed, for giving a role that administers. */
export const confirmAdminRole = (c: Context<Env>, app: App, h: Helpers, b: Record<string, unknown>, what: string) => confirmAdminCredential(c, app, h, b, what,
  'Owner, admin and organization administrator are given by a person in the Studio, who confirms it. Agents give the other roles (editor, viewer, member, developer)')

/** A security notice to the people in charge: someone was given (or invited with) a role that administers. */
export function noticeAdminRole(app: App, by: User | null, what: string, reach: NoticeReach) {
  const who = by?.email ?? 'Someone'
  noticeAdministrators(app, reach, `${who} gave ${what}`, `${who} gave ${what}. Whoever holds it administers what it covers and can create lasting credentials. If you do not know about this, change the role and review the server's sessions.`, undefined, by)
}

/** The notice reach of a personal credential: the instance, or its organizations (all of the person's for scope "all"). */
export function personalNoticeReach(app: App, user: User, r: PersonalReach): NoticeReach {
  if (r.scope === 'instance') return { instance: true }
  // An instance admin's credential: the instance admins hear about it too (it reaches what the person reaches as one).
  const instance = user.isInstanceAdmin
  if (r.scope === 'all') return { instance, organizations: app.identity.orgs.forUser(user.id).map((x) => x.organization.id) }
  return {
    instance,
    organizations: r.organizations.filter((p) => !p.projects).map((p) => p.organizationId),
    projects: r.organizations.flatMap((p) => p.projects ?? []),
  }
}
