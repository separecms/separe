// TES-582: signing in with the organization's provider, from the way there (start) to whose account it is (finish).
//
//   start()    a row for this browser: state, nonce and the PKCE verifier; ten minutes, single use
//   finish()   the way back: the row, the browser, the provider's token (protocol.ts), the address (checkAddress), the
//              account (personOf); then a session, a second factor, or a link that waits for the person's own sign-in
//   confirm()  the person proved the account is theirs: the identity is connected
//
// Nothing here trusts the provider for more than its organization: an identity is found by issuer and subject, never by
// its address, and an address only finds an account that belongs to this organization alone.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { SessionRow } from '../../store/sqlite/admin-store.ts'
import type { Claims } from './protocol.ts'
import type { LastTest, ProviderSettings, SsoAttempt, SsoConnection, SsoLink } from './store.ts'
import { randomSecret, sha256, nowIso } from '../../lib/ids.ts'
import { safeEqual } from '../crypto.ts'
import { SepareError } from '../../lib/errors.ts'
import { knownToOrganization } from '../../organizations/access.ts'
import { networkKey } from '../../lib/rate-limit.ts'
import { decryptSecret, encryptSecret } from '../../lib/secrets.ts'
import { requirementFor } from '../two-factor-policy.ts'
import { withReach } from '../permissions.ts'
import { fingerprintOf } from './store.ts'
import { authorizationUrl, forgetProvider, redeem } from './protocol.ts'
import { domainOf } from './domains.ts'
import { GOOGLE_ISSUER } from './issuer.ts'
import { belongsOnlyTo } from './reach.ts'
import { tellLinked } from './notices.ts'
import { SsoRefusal, reasonText, type SsoReason } from './reasons.ts'
import { forgetIdentity, wasRemoved } from './removed.ts'

/**
 * How many sign-ins one network may start. More than for links by email: nothing is sent to anybody and nothing can be
 * guessed here, and a whole office signs in from one address in the morning.
 */
export const START_LIMITS = [{ limit: 60, windowMs: 15 * 60e3 }, { limit: 1000, windowMs: 24 * 3600e3 }]

/** "SSO-7Q2M9XKD": what the person passes on, and what the administrator finds in the activity log. */
export const newReference = (): string => `SSO-${randomSecret(12).replace(/[^A-Za-z0-9]/g, '').toUpperCase().padEnd(8, '0').slice(0, 8)}`

/** Where the person goes afterwards: a page of this Studio, or null. Never another address. */
export function safeReturn(app: App, v: unknown): string | null {
  // eslint-disable-next-line no-control-regex
  if (typeof v !== 'string' || v.length > 1000 || !/^\/admin(\/|$|\?)/.test(v) || /[\\\u0000-\u0020\u007f]/.test(v) || v.startsWith('//')) return null
  try {
    const base = new URL(app.config.publicUrl)
    const u = new URL(v, base)
    if (u.origin !== base.origin || !/^\/admin(\/|$)/.test(u.pathname) || /^\/admin\/(login|sign-in|setup|accept|forgot|reset|confirm-email)(\/|$)/.test(u.pathname)) return null
    return u.pathname + u.search + u.hash
  } catch { return null }
}

/** The settings a sign-in uses: the live ones; a test uses the draft when there is one. */
const settingsFor = (c: SsoConnection, purpose: SsoAttempt['purpose']): ProviderSettings | null => (purpose === 'test' ? c.draft ?? c.live : c.enabled ? c.live : null)

// ------------------------------------------------------------------------------------------------ the way there
export interface StartInput { connection: SsoConnection; purpose: 'sign_in' | 'test'; browser: string; ip: string; returnTo?: string | null; remember?: boolean; choose?: boolean; session?: { user: User; row: SessionRow } | null }
/** The address at the provider. Throws SsoRefusal. */
export async function start(app: App, o: StartInput): Promise<string> {
  const s = settingsFor(o.connection, o.purpose)
  if (!s) throw new SsoRefusal('connection_off')
  const ipHash = sha256(`sso|${networkKey(o.ip)}`)
  if (app.sso.attemptWait(ipHash, START_LIMITS)) throw new SsoRefusal('rate_limited')
  if (o.purpose === 'test') forgetProvider(app, s.issuer)
  const domains = app.sso.domains(o.connection.id).filter((d) => d.verifiedAt).map((d) => d.domain)
  const go = await authorizationUrl(app, s, { organizationId: o.connection.organizationId, domains, choose: !!o.choose || o.purpose === 'test' })
  app.sso.addAttempt({ purpose: o.purpose, connectionId: o.connection.id, state: go.state, browser: o.browser, nonce: go.nonce, verifier: encryptSecret(go.verifier), fingerprint: fingerprintOf(s),
    returnTo: o.returnTo ?? null, remember: !!o.remember, userId: o.session?.user.id ?? null, sessionHash: o.session?.row.idHash ?? null, ipHash })
  return go.url
}

// ------------------------------------------------------------------------------------------------ the way back
export interface FinishInput { /** the organization in the address the answer came to */ organizationId: string; params: URLSearchParams; browser: string | null; session: { user: User; row: SessionRow } | null }
export type Finished =
  | { kind: 'session'; connection: SsoConnection; user: User; at: string; remember: boolean; returnTo: string | null }
  | { kind: 'second_factor'; connection: SsoConnection; user: User; at: string; remember: boolean; returnTo: string | null }
  | { kind: 'link'; connection: SsoConnection; ticket: string }
  | { kind: 'test'; connection: SsoConnection; test: LastTest; user: User | null }
  | { kind: 'refused'; connection: SsoConnection | null; reason: SsoReason; detail: string | null; reference: string; email: string | null; user: User | null; returnTo: string | null }

export async function finish(app: App, o: FinishInput): Promise<Finished> {
  const state = o.params.get('state')
  const reference = newReference()
  const refused = (reason: SsoReason, at: Partial<Extract<Finished, { kind: 'refused' }>> = {}): Finished => ({ kind: 'refused', connection: null, reason, detail: null, reference, email: null, user: null, returnTo: null, ...at })
  const attempt = state && state.length <= 200 && o.params.getAll('state').length === 1 ? app.sso.attempt(state) : undefined
  if (!attempt) return refused('state_unknown')
  const connection = app.sso.byId(attempt.connectionId) ?? null
  // The answer came to the address of another organization: its provider made it, and nobody else may see it (redirectUri).
  if (connection && connection.organizationId !== o.organizationId) return refused('other_connection', { connection: app.sso.ofOrganization(o.organizationId) ?? null })
  const at = { connection, returnTo: attempt.returnTo }
  // Another browser learns nothing and spends nothing: the person's own way back still works.
  if (!o.browser || !safeEqual(sha256(o.browser), attempt.browserHash)) return refused('other_browser', at)
  if (attempt.usedAt || !app.sso.useAttempt(attempt.id)) return refused('state_used', at)
  if (attempt.expiresAt < nowIso()) return refused('state_expired', at)
  const settings = connection && settingsFor(connection, attempt.purpose)
  if (!connection || !settings) return refused('connection_off', at)
  if (fingerprintOf(settings) !== attempt.fingerprint) return refused('settings_changed', at)
  if (attempt.purpose === 'test' && (!o.session || o.session.user.id !== attempt.userId || o.session.row.idHash !== attempt.sessionHash)) return refused('other_session', at)

  let claims: Claims | null = null
  try {
    const verifier = decryptSecret(attempt.verifier)
    claims = await redeem(app, settings, o.params, { organizationId: connection.organizationId, state: state!, nonce: attempt.nonce, verifier })
    if (attempt.purpose === 'test') return test(app, connection.id, settings, claims, o.session!.user, null, null)
    // The settings may have changed while the provider answered; from here on nothing waits.
    const now = app.sso.byId(connection.id)
    if (!now || !now.enabled || !now.live || fingerprintOf(now.live) !== attempt.fingerprint) throw new SsoRefusal('settings_changed')
    const who = checkAddress(app, now, claims)
    const found = personOf(app, now, claims, who.email)
    if (found.kind === 'link') return { kind: 'link', connection: now, ticket: app.sso.addLink({ connectionId: now.id, browser: o.browser, issuer: claims.issuer, subject: claims.subject, email: who.email, userId: found.user.id, returnTo: attempt.returnTo }) }
    return { kind: asksSecondFactor(app, now, found.user) ? 'second_factor' : 'session', connection: now, user: found.user, at: nowIso(), remember: attempt.remember, returnTo: attempt.returnTo }
  } catch (e) {
    if (!(e instanceof SsoRefusal)) throw e
    if (attempt.purpose === 'test') return test(app, connection.id, settings, claims, o.session!.user, e, reference)
    const account = claims && app.sso.identity(connection.id, claims.issuer, claims.subject)
    return refused(e.reason, { ...at, detail: e.detail, email: claims?.email ?? null, user: account ? app.admin.userById(account.userId) ?? null : null })
  }
}

/** The address of a sign-in: it exists, the provider stands behind it, and it is at a verified domain. Asked every time. */
export function checkAddress(app: App, c: SsoConnection, claims: Claims): { email: string; domain: string } {
  const verified = new Set(app.sso.domains(c.id).filter((d) => d.verifiedAt).map((d) => d.domain))
  const email = claims.email?.trim().toLowerCase() ?? ''
  const domain = domainOf(email)
  if (claims.issuer === GOOGLE_ISSUER) {
    // Google signs in everybody; `hd` is what says "an account of this company's Workspace".
    if (!claims.hostedDomain) throw new SsoRefusal('google_no_workspace')
    if (!verified.has(claims.hostedDomain.toLowerCase())) throw new SsoRefusal('google_other_workspace')
    if (claims.emailVerified !== true) throw new SsoRefusal('email_not_verified')
  }
  if (!email || !domain) throw new SsoRefusal('email_missing')
  if (claims.emailVerified === false) throw new SsoRefusal('email_not_verified')
  if (!verified.has(domain)) throw new SsoRefusal('domain_not_verified')
  return { email, domain }
}

/** Whose account the identity is. Runs without waiting for anything, so two sign-ins cannot cross. */
function personOf(app: App, c: SsoConnection, claims: Claims, email: string): { kind: 'person' | 'link'; user: User } {
  const oid = c.organizationId
  const known = app.sso.identity(c.id, claims.issuer, claims.subject)
  if (known) {
    const user = app.admin.userById(known.userId)
    if (!user || user.status !== 'active') throw new SsoRefusal('account_disabled')
    if (!knownToOrganization(app, oid, user.id)) { mayJoin(app, c, claims, email); join(app, c, claims, email, user) }
    app.sso.addressOf(known.id, email)
    return { kind: 'person', user: app.admin.userById(user.id)! }
  }
  const account = app.admin.userByEmail(email)
  const member = !!account && knownToOrganization(app, oid, account.id)
  // Asked first, so a refusal is the same whether or not there is an account.
  if (!member) mayJoin(app, c, claims, email)
  if (!account) {
    const user = join(app, c, claims, email, null)
    connect(app, c, claims, email, user)
    return { kind: 'person', user }
  }
  if (account.status === 'disabled') throw new SsoRefusal('account_disabled')
  if (app.sso.identityIn(c.id, account.id)) throw new SsoRefusal('address_taken')
  const { passwordHash: _ph, ...user } = account
  // An account nobody has used yet (an invitation was never opened), with nothing outside this organization, or a member
  // whose account is this organization's alone and has no second factor: the provider's word is enough.
  const alone = belongsOnlyTo(app, user.id, oid) || (user.status === 'invited' && !user.isInstanceAdmin && !app.admin.organizationsWith(user.id).length)
  if (!alone || app.identity.twoFactorEnabled(user.id)) return { kind: 'link', user }
  if (!member || user.status === 'invited') join(app, c, claims, email, user)
  connect(app, c, claims, email, user)
  tellLinked(app, user, oid)
  return { kind: 'person', user: app.admin.userById(user.id)! }
}

/** May somebody who is not in the organization join it by signing in? */
function mayJoin(app: App, c: SsoConnection, claims: Claims, email: string): void {
  if (app.identity.openInvitations(c.organizationId, email).length) return
  if (wasRemoved(app.admin.db, c.organizationId, { email, issuer: claims.issuer, subject: claims.subject })) throw new SsoRefusal('removed')
  if (c.join.joining !== 'open') throw new SsoRefusal('not_invited')
}
function join(app: App, c: SsoConnection, claims: Claims, email: string, user: User | null): User {
  try {
    const u = app.identity.joinWithSso(c.organizationId, user ? { userId: user.id } : { email, name: claims.name ?? '' }, { invitations: app.identity.openInvitations(c.organizationId, email), role: c.join.role, projects: c.join.projects })
    forgetIdentity(app.admin.db, c.organizationId, { email, issuer: claims.issuer, subject: claims.subject })
    return u
  } catch (e) {
    if (e instanceof SepareError && e.code === 'quota_exceeded') throw new SsoRefusal('no_seat')
    throw e
  }
}
function connect(app: App, c: SsoConnection, id: { issuer: string; subject: string }, email: string, user: User): void {
  app.sso.link({ connectionId: c.id, issuer: id.issuer, subject: id.subject, userId: user.id, email })
  app.activity.record({ action: 'organization.sso_linked', organizationId: c.organizationId, projectId: null, actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: user.email } })
}

/**
 * Does Separe ask for its own second factor after the provider? For the whole server always, when the account has one:
 * the session opens more than the organization. For the organization only when a policy asks for it that the provider
 * does not meet; a person without one is then led to set it up, as after every other sign-in.
 */
export function asksSecondFactor(app: App, c: SsoConnection, user: User): boolean {
  if (!app.identity.twoFactorEnabled(user.id)) return false
  if (c.reach === 'server') return true
  const limited = withReach(app.admin.userById(user.id) ?? user, { only: c.organizationId, closed: [], noAdmin: true })
  return requirementFor(app, limited, c.providerMfa ? c.organizationId : null).required
}

// ------------------------------------------------------------------------------------------------ the test
/** Keep what a test sign-in answered. It signs nobody in and connects nobody. */
function test(app: App, connectionId: string, s: ProviderSettings, claims: Claims | null, by: User, failure: SsoRefusal | null, reference: string | null): Finished {
  const connection = app.sso.byId(connectionId)!
  let refusal = failure
  let domain = claims?.email ? domainOf(claims.email.toLowerCase()) : null
  if (claims && !refusal) { try { domain = checkAddress(app, connection, claims).domain } catch (e) { if (!(e instanceof SsoRefusal)) throw e; refusal = e } }
  const linked = claims ? app.sso.identity(connectionId, claims.issuer, claims.subject) : undefined
  const result: LastTest = {
    fingerprint: fingerprintOf(s), ok: !refusal, at: nowIso(), by: by.id, reason: refusal?.reason ?? null, detail: refusal?.detail ?? null, reference: refusal ? reference ?? newReference() : null,
    email: claims?.email ?? null, name: claims?.name ?? null, domain, verifiedDomain: !!domain && app.sso.domains(connectionId).some((d) => d.verifiedAt && d.domain === domain),
    sameAccount: !!claims && (linked ? linked.userId === by.id : claims.email?.toLowerCase() === by.email.toLowerCase()),
  }
  app.sso.update(connectionId, { lastTest: result })
  app.activity.record({ action: 'organization.sso_tested', organizationId: connection.organizationId, projectId: null, actor: { kind: 'user', id: by.id, label: by.email }, target: { type: 'organization', id: connection.organizationId },
    details: { ok: result.ok, ...(refusal ? { reason: refusal.reason, explanation: reasonText(refusal.reason), ...(refusal.detail ? { providerError: refusal.detail } : {}), reference: result.reference } : {}) } })
  return { kind: 'test', connection: app.sso.byId(connectionId)!, test: result, user: by }
}

// ------------------------------------------------------------------------------------------------ the link
const linkGone = () => new SepareError(400, 'sso_link_invalid', 'This confirmation is over: it was used, took longer than 10 minutes, or belongs to another browser', { hint: 'Start again with "Continue with single sign-on"' })
/** A link that still waits, in the browser that signed in at the provider. */
export function pendingLink(app: App, ticket: unknown, browser: string | null): { link: SsoLink; connection: SsoConnection } {
  const link = typeof ticket === 'string' && ticket.length <= 200 ? app.sso.linkByTicket(ticket) : undefined
  if (!link || !browser || !safeEqual(sha256(browser), link.browserHash) || link.usedAt || link.expiresAt < nowIso()) throw linkGone()
  const connection = app.sso.byId(link.connectionId)
  if (!connection?.enabled || !connection.live) throw linkGone()
  return { link, connection }
}
/** The person of the account confirmed it: connect the identity. Everything that decided about the link is asked again. */
export function confirm(app: App, l: { link: SsoLink; connection: SsoConnection }, user: User): SsoConnection {
  const { link } = l
  if (!app.sso.useLink(link.id)) throw linkGone()
  const c = app.sso.byId(link.connectionId)
  const domain = domainOf(link.email)
  if (!c?.enabled || !app.sso.domains(c.id).some((d) => d.verifiedAt && d.domain === domain) || app.sso.identity(c.id, link.issuer, link.subject) || app.sso.identityIn(c.id, user.id)) throw linkGone()
  const claims: Claims = { issuer: link.issuer, subject: link.subject, email: link.email, emailVerified: null, hostedDomain: null, name: null }
  try {
    if (!knownToOrganization(app, c.organizationId, user.id)) { mayJoin(app, c, claims, link.email); join(app, c, claims, link.email, user) }
  } catch (e) {
    if (e instanceof SsoRefusal) throw new SepareError(403, 'sso_not_allowed', 'You cannot join this organization with single sign-on', { hint: 'Ask one of its administrators for an invitation' })
    throw e
  }
  connect(app, c, link, link.email, user)
  tellLinked(app, user, c.organizationId)
  return c
}
