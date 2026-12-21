// TES-597: a person who recovers their account cuts off everything a thief may have minted with a stolen session.
//
// Personal agent tokens (tsu_…) and OAuth connections (tso_ access and tsr_ refresh tokens, MCP clients and
// `separe login`) act as the person and outlive sessions. These actions revoke all of them, next to the sessions, and
// end the account's pending email change and open sign-in links (recoverAccess, one transaction):
//
//   password reset with a link (POST /v1/auth/reset-password)                 always
//   an instance admin sets someone's password (PATCH /v1/instance/users/:id)  always
//   "Sign out everywhere" (POST /v1/auth/sessions/revoke-others)              always
//   an instance admin signs a user out everywhere (…/users/:id/sessions/revoke) by default; a person only
//   a password change from a signed-in session (PATCH /v1/auth/me)            by default; revokeAgentAccess: false keeps them
//
// Not revoked: turning on two-factor authentication and an administrator's 2FA reset (a lost device, not a stolen
// account), disabling an account (its credentials stop working while it is disabled; recovery sets a new password,
// which revokes them), project, organization and instance tokens (they belong to the project, organization or server,
// not to the person: a website's read token would break) and custom AI agents (their own credential, owned by the
// project). Review (M2): the tokens of the first kind the person created are reported instead (createdTokens), so a
// token made with a stolen session does not go unseen.
//
// Each answer carries agentAccessRevoked { tokens, apps } and createdTokens, the security notice names both, and the
// activity record of the action has them in its details.
//
// Review (M1): a request that authenticated before a recovery must not mint a credential after it (a slow body, a
// step-up in between). assertCallerLive() checks the caller again, synchronously, right before the insert.
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { App } from '../server/context.ts'
import type { Env } from '../server/routes/shared.ts'
import { agents } from '../agent/index.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { revokeMagicLinks } from './magic-link.ts'
import { projectUrl, studio } from '../email/notices.ts'
import { NOTHING_REVOKED, type AgentAccessRevoked, type CreatedToken, type Recovery } from './recovery-text.ts'
import { cookieName } from './cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts
export * from './recovery-text.ts'

/** Revoke every personal agent token and OAuth connection of a person (no transaction of its own); returns the counts. */
function revokeAgentCredentials(app: App, userId: string): AgentAccessRevoked {
  const svc = agents(app)
  const apps = svc.oauth.revokeUser(userId) // the grants first: an OAuth-backed personal row goes with its grant
  const left = svc.credentials.personalForUser(userId)
  for (const t of left) { svc.credentials.deletePersonal(userId, t.id); svc.limiter.reset(`pat:${t.id}`) }
  return { tokens: left.filter((t) => t.kind === 'pat').length, apps }
}

/**
 * The recovery itself, in one transaction (review L2: a database error leaves nothing half revoked): every agent
 * credential of the person, their pending email change and open sign-in links. A failure is `500 recovery_incomplete`.
 */
export function revokeAgentAccess(app: App, userId: string): AgentAccessRevoked {
  const db = app.admin.db
  const run = () => {
    const r = revokeAgentCredentials(app, userId)
    // Review (L1): an email change a thief asked for would hand over the account after the recovery (Forgot password).
    app.identity.store.cancelEmailChanges(userId)
    revokeMagicLinks(app.admin, userId)
    return r
  }
  try {
    return db.isTransaction ? run() : tx(db, run)
  } catch (e) {
    console.error('[separe] account recovery', (e as Error).message)
    throw new SepareError(500, 'recovery_incomplete', 'The agent credentials of this account could not be revoked; nothing of them was changed', {
      hint: 'Try again: Account › Sessions › Sign out everywhere (or an instance admin: Server admin › Users › Sign out everywhere) revokes them. Account › Connections lists what is left',
    })
  }
}

/** Revoke (or not) and report: the counts and the person's other active tokens. */
export function recoverAccess(app: App, userId: string, revoke = true): Recovery {
  return { agentAccessRevoked: revoke ? revokeAgentAccess(app, userId) : NOTHING_REVOKED, createdTokens: tokensCreatedBy(app, userId) }
}

/** How many personal agent tokens and OAuth connections a person holds now (what a recovery would revoke). */
export function agentAccessHeld(app: App, userId: string): AgentAccessRevoked {
  const svc = agents(app)
  return { tokens: svc.credentials.personalForUser(userId).filter((t) => t.kind === 'pat').length, apps: svc.oauth.userGrants(userId).length }
}

type Row = Record<string, any>
const MAX_LISTED = 50

/**
 * Review (M2): the active project, organization and instance tokens the person created. Not the credential of an AI
 * agent (no usable secret) nor the token behind an OAuth grant (revoked with the grant). Newest first, at most 50.
 */
export function tokensCreatedBy(app: App, userId: string): CreatedToken[] {
  const db = app.admin.db
  const now = nowIso()
  const live = '(t.expires_at IS NULL OR t.expires_at > ?)'
  const out: CreatedToken[] = []
  const dsOf = (pid: string) => app.admin.datasets(pid)[0]?.name ?? 'production'
  for (const r of stmt(db, `SELECT t.id, t.label, t.token_prefix, t.created_at, t.project_id, p.name FROM api_tokens t JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
      WHERE t.created_by = ? AND t.agent_id IS NULL AND ${live} AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.api_token_id = t.id)`).all(userId, now) as Row[]) {
    out.push({ kind: 'project', id: r.id, label: r.label, prefix: r.token_prefix, where: r.name, createdAt: r.created_at, url: projectUrl(app, r.project_id, dsOf(r.project_id), 'settings/api/tokens') })
  }
  for (const r of stmt(db, `SELECT t.id, t.label, t.token_prefix, t.created_at, t.organization_id, o.name FROM organization_tokens t JOIN organizations o ON o.id = t.organization_id
      WHERE t.created_by = ? AND ${live}`).all(userId, now) as Row[]) {
    out.push({ kind: 'organization', id: r.id, label: r.label, prefix: r.token_prefix, where: r.name, createdAt: r.created_at, url: `${studio(app)}/organizations/${encodeURIComponent(r.organization_id)}/settings/tokens` })
  }
  for (const r of stmt(db, `SELECT t.id, t.label, t.token_prefix, t.created_at FROM instance_tokens t WHERE t.created_by = ? AND t.revoked_at IS NULL AND ${live}`).all(userId, now) as Row[]) {
    out.push({ kind: 'instance', id: r.id, label: r.label, prefix: r.token_prefix, where: 'the whole server', createdAt: r.created_at, url: `${studio(app)}/instance/tokens` })
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_LISTED)
}

// ------------------------------------------------------------------------------------------------ the caller, again

/** Is a credential (by id) still there: a project, personal, organization or (not revoked) instance token? */
function credentialLive(app: App, id: string): boolean {
  const db = app.admin.db
  return !!(stmt(db, 'SELECT 1 FROM api_tokens WHERE id = ?').get(id) || stmt(db, 'SELECT 1 FROM personal_tokens WHERE id = ?').get(id)
    || stmt(db, 'SELECT 1 FROM organization_tokens WHERE id = ?').get(id) || stmt(db, 'SELECT 1 FROM instance_tokens WHERE id = ? AND revoked_at IS NULL').get(id))
}

/**
 * Review (M1): the caller of a credential-minting route, checked again right before the insert (call it with no await
 * between it and the write). The session must still exist (a recovery or sign-out ends it), its person must be active,
 * and an agent credential behind the request must not have been revoked meanwhile. 401 otherwise.
 */
export function assertCallerLive(c: Context<Env>, app: App): void {
  const session = c.get('session')
  if (session) {
    const cookie = getCookie(c, cookieName(c, 'separe_session'))
    const s = cookie ? app.admin.session(cookie, { touch: false }) : undefined
    if (!s || s.session.idHash !== session.idHash) {
      throw new SepareError(401, 'session_revoked', 'Your session ended while this request was running; nothing was created', { hint: 'Sign in again and repeat the request' })
    }
  }
  const p = c.get('principal')
  if ((p.kind === 'user' || p.kind === 'personal') && app.admin.userById(p.user.id)?.status !== 'active') {
    throw new SepareError(401, session ? 'session_revoked' : 'invalid_token', 'This account is no longer active; nothing was created', { hint: 'An instance admin enables the account first' })
  }
  const credential = p.kind === 'token' || p.kind === 'organization' || p.kind === 'instance' ? p.token.id
    : p.kind === 'personal' ? p.credential.id : p.kind === 'user' && p.agent?.kind === 'token' ? p.agent.tokenId ?? null : null
  if (credential && !credentialLive(app, credential)) {
    throw new SepareError(401, 'invalid_token', 'The credential of this request was revoked while it ran; nothing was created', { hint: 'Use a credential that is still valid' })
  }
}
