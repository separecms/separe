// TES-582: signing in with the organization's provider, from the way there (start) to whose account it is (finish).
//
//   start()    a row for this browser: state, nonce and the PKCE verifier; ten minutes, single use
//   finish()   the way back: the row, the browser, the provider's token (protocol.ts), the address (checkAddress), the
//              account (personOf); then a session, a second factor, or an identity that waits for a proof (SsoLink)
//   confirm()  the person signed in the old way: the identity is connected to their account
//   confirmMail()  the person opened the link sent to the address: they join, or their unused account is connected
//
// Nothing here trusts the provider for more than its organization: an identity is found by issuer and subject, never by
// its address, and an address only finds an account that belongs to this organization alone. An address the provider
// does not vouch for connects to nothing by itself.
import type { App } from '../../server/context.ts'
import type { User } from '../../store/types.ts'
import type { SessionRow } from '../../store/sqlite/admin-store.ts'
import type { Claims } from './protocol.ts'
import type { LastTest, LinkKind, ProviderSettings, SsoAttempt, SsoConnection, SsoLink } from './store.ts'
import { randomSecret, sha256, nowIso } from '../../lib/ids.ts'
import { safeEqual } from '../crypto.ts'
import { SepareError } from '../../lib/errors.ts'
import { knownToOrganization } from '../../organizations/access.ts'
import { networkKey } from '../../lib/rate-limit.ts'
import { decryptSecret, encryptSecret } from '../../lib/secrets.ts'
import { requirementFor } from '../two-factor-policy.ts'
import { withReach } from '../permissions.ts'
import { fingerprintOf, MAIL_TTL_MS } from './store.ts'
import { emailStatus } from '../sign-in-methods.ts'
import { authorizationUrl, forgetProvider, redeem } from './protocol.ts'
import { domainOf } from './domains.ts'
import { GOOGLE_ISSUER } from './issuer.ts'
import { belongsOnlyTo } from './reach.ts'
import { sendConfirmation, tellLinked } from './notices.ts'
import { SsoRefusal, reasonText, type SsoReason } from './reasons.ts'
import { forgetIdentity, wasRemoved } from './removed.ts'

/**
 * How many sign-ins one network may start. More than for links by email: nothing is sent to anybody and nothing can be
 * guessed here, and a whole office signs in from one address in the morning.
 */
export const START_LIMITS = [{ limit: 60, windowMs: 15 * 60e3 }, { limit: 1000, windowMs: 24 * 3600e3 }]

/**
 * Links to confirm an address. One person of the provider gets fewer than an address: the provider says which address is
 * theirs, so with the same number they could use up what a colleague's address may get in a day.
 */
export const MAIL_LIMITS = {
  address: [{ limit: 5, windowMs: 3600e3 }, { limit: 10, windowMs: 24 * 3600e3 }],
  person: [{ limit: 2, windowMs: 3600e3 }, { limit: 4, windowMs: 24 * 3600e3 }],
}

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
  | { kind: 'mail'; connection: SsoConnection; email: string }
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
    const found = personOf(app, now, claims, who)
    if (found.kind !== 'person') {
      const waiting = { connectionId: now.id, fingerprint: attempt.fingerprint, browser: o.browser, issuer: claims.issuer, subject: claims.subject, email: who.email, name: claims.name, remember: attempt.remember, returnTo: attempt.returnTo }
      if (found.kind === 'link') return { kind: 'link', connection: now, ticket: app.sso.addLink({ ...waiting, kind: 'sign_in', userId: found.user.id }) }
      if (emailStatus(app).problem) throw new SsoRefusal('address_unproven')
      if (app.sso.mailsSpent(waiting, MAIL_LIMITS)) throw new SsoRefusal('mail_limit')
      // The ticket goes to the address and nowhere else: opening it is the proof.
      sendConfirmation(app, now.organizationId, who.email, app.sso.addLink({ ...waiting, kind: 'mail', userId: null }), MAIL_TTL_MS)
      return { kind: 'mail', connection: now, email: who.email }
    }
    return { kind: asksSecondFactor(app, now, found.user) ? 'second_factor' : 'session', connection: now, user: found.user, at: nowIso(), remember: attempt.remember, returnTo: attempt.returnTo }
  } catch (e) {
    if (!(e instanceof SsoRefusal)) throw e
    if (attempt.purpose === 'test') return test(app, connection.id, settings, claims, o.session!.user, e, reference)
    const account = claims && app.sso.identity(connection.id, claims.issuer, claims.subject)
    return refused(e.reason, { ...at, detail: e.detail, email: claims?.email ?? null, user: account ? app.admin.userById(account.userId) ?? null : null })
  }
}

interface Address { email: string; domain: string; vouched: boolean }
/** The address of a sign-in: at a verified domain, the one the provider vouches for before any other. Asked every time. */
export function checkAddress(app: App, c: SsoConnection, claims: Claims): Address {
  const verified = new Set(app.sso.domains(c.id).filter((d) => d.verifiedAt).map((d) => d.domain))
  const all = claims.addresses.flatMap((a): Address[] => { const email = a.email.trim().toLowerCase(), domain = domainOf(email); return email && domain ? [{ email, domain, vouched: a.vouched }] : [] })
  if (claims.issuer === GOOGLE_ISSUER) {
    // Google signs in everybody; `hd` is what says "an account of this company's Workspace".
    if (!claims.hostedDomain) throw new SsoRefusal('google_no_workspace')
    if (!verified.has(claims.hostedDomain.toLowerCase())) throw new SsoRefusal('google_other_workspace')
    if (all.some((a) => !a.vouched)) throw new SsoRefusal('email_not_verified')
  }
  if (!all.length) throw new SsoRefusal('email_missing')
  const here = all.filter((a) => verified.has(a.domain))
  const first = here.find((a) => a.vouched) ?? here[0]
  if (!first) throw new SsoRefusal('domain_not_verified')
  // A person may be known here by their other address; then that one counts, with what the provider says about it.
  const known = (a: Address) => !!app.admin.userByEmail(a.email) || !!app.identity.openInvitations(c.organizationId, a.email).length
  return known(first) ? first : here.find(known) ?? first
}

/** Whose account the identity is. Runs without waiting for anything, so two sign-ins cannot cross. */
function personOf(app: App, c: SsoConnection, claims: Claims, { email, vouched }: Address): { kind: 'person' | 'link'; user: User } | { kind: 'mail' } {
  const oid = c.organizationId
  const known = app.sso.identity(c.id, claims.issuer, claims.subject)
  if (known) {
    const user = app.admin.userById(known.userId)
    if (!user || user.status !== 'active') throw new SsoRefusal('account_disabled')
    // Back in the organization: an invitation to an address nobody vouches for is not theirs.
    const own = vouched ? email : user.email
    if (!knownToOrganization(app, oid, user.id)) { mayJoin(app, c, claims, own); join(app, c, claims, own, user) }
    app.sso.addressOf(known.id, email)
    return { kind: 'person', user: app.admin.userById(user.id)! }
  }
  const account = app.admin.userByEmail(email)
  const member = !!account && knownToOrganization(app, oid, account.id)
  // Asked first, so a refusal is the same whether or not there is an account.
  if (!member) mayJoin(app, c, claims, email)
  if (!account) {
    if (!vouched) return { kind: 'mail' }
    const user = join(app, c, claims, email, null)
    connect(app, c, claims, email, user)
    return { kind: 'person', user }
  }
  if (account.status === 'disabled') throw new SsoRefusal('account_disabled')
  if (app.sso.identityIn(c.id, account.id)) throw new SsoRefusal('address_taken')
  const { passwordHash: _ph, ...user } = account
  // Is the provider's word enough? Only when it vouches for the address, and the account is this organization's alone (or
  // one nobody has used yet and in no organization). Otherwise the person proves it: with the old sign-in, or, when
  // nobody ever used the account, with a link sent to the address.
  const unused = isUnused(user)
  const alone = belongsOnlyTo(app, user.id, oid) || (unused && !app.admin.organizationsWith(user.id).length)
  if (!vouched || !alone || app.identity.twoFactorEnabled(user.id)) return unused ? { kind: 'mail' } : { kind: 'link', user }
  if (!member || user.status === 'invited') join(app, c, claims, email, user)
  connect(app, c, claims, email, user)
  tellLinked(app, user, oid)
  return { kind: 'person', user: app.admin.userById(user.id)! }
}

/** An account nobody has signed in to yet (an invitation was never opened). An instance admin's is never one. */
const isUnused = (u: User): boolean => u.status === 'invited' && !u.isInstanceAdmin
const addressesOf = (claims: Claims, email: string): string[] => [email, ...claims.addresses.map((a) => a.email)]

/** May somebody who is not in the organization join it by signing in? */
function mayJoin(app: App, c: SsoConnection, claims: Claims, email: string): void {
  if (app.identity.openInvitations(c.organizationId, email).length) return
  if (wasRemoved(app.admin.db, c.organizationId, { emails: addressesOf(claims, email), issuer: claims.issuer, subject: claims.subject })) throw new SsoRefusal('removed')
  if (c.join.joining !== 'open') throw new SsoRefusal('not_invited')
}
function join(app: App, c: SsoConnection, claims: Claims, email: string, user: User | null): User {
  try {
    const u = app.identity.joinWithSso(c.organizationId, user ? { userId: user.id } : { email, name: claims.name ?? '' }, { invitations: app.identity.openInvitations(c.organizationId, email), role: c.join.role, projects: c.join.projects })
    forgetIdentity(app.admin.db, c.organizationId, { emails: addressesOf(claims, email), issuer: claims.issuer, subject: claims.subject })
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
  let address: Address | null = null
  if (claims && !refusal) { try { address = checkAddress(app, connection, claims) } catch (e) { if (!(e instanceof SsoRefusal)) throw e; refusal = e } }
  const email = address?.email ?? claims?.email ?? null
  const domain = address?.domain ?? (email ? domainOf(email.toLowerCase()) : null)
  const linked = claims ? app.sso.identity(connectionId, claims.issuer, claims.subject) : undefined
  const result: LastTest = {
    fingerprint: fingerprintOf(s), ok: !refusal, at: nowIso(), by: by.id, reason: refusal?.reason ?? null, detail: refusal?.detail ?? null, reference: refusal ? reference ?? newReference() : null,
    email, name: claims?.name ?? null, vouched: address?.vouched ?? null, domain, verifiedDomain: !!domain && app.sso.domains(connectionId).some((d) => d.verifiedAt && d.domain === domain),
    sameAccount: !!claims && (linked ? linked.userId === by.id : email?.toLowerCase() === by.email.toLowerCase()),
  }
  app.sso.update(connectionId, { lastTest: result })
  app.activity.record({ action: 'organization.sso_tested', organizationId: connection.organizationId, projectId: null, actor: { kind: 'user', id: by.id, label: by.email }, target: { type: 'organization', id: connection.organizationId },
    details: { ok: result.ok, ...(refusal ? { reason: refusal.reason, explanation: reasonText(refusal.reason), ...(refusal.detail ? { providerError: refusal.detail } : {}), reference: result.reference } : {}) } })
  return { kind: 'test', connection: app.sso.byId(connectionId)!, test: result, user: by }
}

// ------------------------------------------------------------------------------------------------ an identity that waits for a proof
const linkGone = () => new SepareError(400, 'sso_link_invalid', 'This confirmation is over: it was used, took too long, or belongs to another browser', { hint: 'Start again with "Continue with single sign-on"' })
/** Is the connection on, with the settings the identity came from? Another client of the same provider can name another person like that. */
const sameSettings = (c: SsoConnection | null | undefined, link: SsoLink): c is SsoConnection => !!c?.enabled && !!c.live && fingerprintOf(c.live) === link.fingerprint
/** A link that still waits, in the browser that signed in at the provider. One kind never does for the other: the browser holds a `sign_in` ticket without any proof. */
export function pendingLink(app: App, kind: LinkKind, ticket: unknown, browser: string | null): { link: SsoLink; connection: SsoConnection } {
  const link = typeof ticket === 'string' && ticket.length <= 200 ? app.sso.linkByTicket(ticket) : undefined
  if (!link || link.kind !== kind || !browser || !safeEqual(sha256(browser), link.browserHash) || link.usedAt || link.expiresAt < nowIso()) throw linkGone()
  const connection = app.sso.byId(link.connectionId)
  if (!sameSettings(connection, link)) throw linkGone()
  return { link, connection }
}
/** Uses the link up and asks again what decided about it: the connection, the domain, and that the identity is still free. */
function take(app: App, link: SsoLink): { c: SsoConnection; claims: Claims } {
  if (!app.sso.useLink(link.id)) throw linkGone()
  const c = app.sso.byId(link.connectionId)
  if (!sameSettings(c, link) || !app.sso.domains(c.id).some((d) => d.verifiedAt && d.domain === domainOf(link.email)) || app.sso.identity(c.id, link.issuer, link.subject)) throw linkGone()
  return { c, claims: { issuer: link.issuer, subject: link.subject, email: link.email, addresses: [], hostedDomain: null, name: link.name } }
}
/** Refusals of a confirmation are answers to a request, not a page with a reference. */
const answering = <T>(fn: () => T): T => {
  try { return fn() } catch (e) {
    if (e instanceof SsoRefusal) throw new SepareError(403, 'sso_not_allowed', 'You cannot join this organization with single sign-on', { hint: 'Ask one of its administrators for an invitation' })
    throw e
  }
}
/** The person of the account signed in the old way and confirmed it: connect the identity. */
export function confirm(app: App, link: SsoLink, user: User): SsoConnection {
  const { c, claims } = take(app, link)
  if (app.sso.identityIn(c.id, user.id)) throw linkGone()
  if (!knownToOrganization(app, c.organizationId, user.id)) answering(() => { mayJoin(app, c, claims, link.email); join(app, c, claims, link.email, user) })
  connect(app, c, link, link.email, user)
  tellLinked(app, user, c.organizationId)
  return c
}
/** The person opened the link in the mail: the address is theirs. An account that somebody uses by now is proved by its old sign-in only. */
export function confirmMail(app: App, link: SsoLink): { connection: SsoConnection; user: User } {
  const { c, claims } = take(app, link)
  const account = app.admin.userByEmail(link.email)
  if (account && (!isUnused(account) || app.sso.identityIn(c.id, account.id))) throw linkGone()
  const user = answering(() => {
    if (!account || !knownToOrganization(app, c.organizationId, account.id)) mayJoin(app, c, claims, link.email)
    return join(app, c, claims, link.email, account ?? null)
  })
  app.admin.markEmailVerified(user.id)
  connect(app, c, link, link.email, user)
  return { connection: c, user: app.admin.userById(user.id)! }
}
