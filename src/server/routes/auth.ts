// Meta, first-run setup, login (with TOTP second step), logout, current user, invitation acceptance.
// Account management, users admin, roles, invitations and audit live in ./identity.ts.
import { nameUpdate } from '../../identity/names.ts'
import type { Context } from 'hono'
import { skillsLlms } from '../../skills/index.ts' // TES-270
import { instanceLlmsTxt, instanceLlmsFull, agentQuickstart } from './docs.ts'
import { getCookie, deleteCookie, setCookie } from 'hono/cookie'
import type { App } from '../context.ts'
import { SepareError, badRequest, unauthorized } from '../../lib/errors.ts'
import { hashPassword, verifyPassword } from '../../auth/password.ts'
import { safeEqual } from '../../auth/crypto.ts'
import { randomSecret } from '../../lib/ids.ts'
import type { Project, Role, User } from '../../store/types.ts'
import { brandSummary } from '../../branding/brand.ts' // TES-830
import { checkPassword, loginNetworkLimited } from '../../identity/service.ts' // TES-602
import { clientIp, geoCountry, requestHost } from '../../identity/request.ts'
import { captureClient } from '../../client-details/record.ts' // TES-700
import { networkKey } from '../../lib/rate-limit.ts' // TES-598: IPv6 by /64
import { redeemHandoff } from '../../setup/site-address.ts' // TES-398
import { deviceOf } from '../../identity/device.ts' // TES-377
import { sha256 } from '../../lib/ids.ts'
import { sessionPublicId } from '../../store/sqlite/identity-store.ts'
import { isEmail } from '../../email/mailer.ts'
import { securityNoticeEmail } from '../../email/templates.ts'
import { sessionsUrl } from '../../email/notices.ts' // TES-530
import { welcomeOnInvite } from '../../setup/welcome.ts' // TES-778
import { notificationSettings, updateNotificationSettings } from '../../email/notifications.ts' // TES-530
import { type Env, type Http, type Helpers } from './shared.ts'
import { VERSION } from '../../version.ts'
import { organizationRef, organizationsOf } from './organizations.ts' // 0.18 (WS-O1)
import { endSeeAs, seeAsView } from '../../identity/see-as.ts' // TES-493
import { projectsForUser, projectsForPrincipal } from '../../organizations/access.ts' // 0.18 (WS-O1)
import { normalizeNewProject, createNewProject } from '../../setup/project.ts'
import { setupTokenWhere, startWizard, wizardActive } from '../../setup/wizard.ts' // TES-396, TES-758
import { sessionView } from '../../auth/sessions.ts' // TES-429
import type { SessionOrigin, SessionRow } from '../../store/sqlite/admin-store.ts'
import { magicLinkDisabled, magicLinkEnabled, magicLinkUsable, passwordSignInEnabled, requirePasswordSignIn, signInStatus } from '../../auth/sign-in-methods.ts' // TES-537
import { DEVICE_COOKIE, DEVICE_MAX_AGE_S, DEVICE_PATH, NONCE_PATH, deviceCookieFor, knownDevice, passesNetworkLimit } from '../../auth/magic-link.ts' // TES-537
import { checkSignIn, isNewCountry, sendNewSignInNotice, type SignInCheck } from '../../auth/new-sign-in.ts' // 2026-12-01
import { requestFacts } from '../../email/details.ts'
import { requireStepUp } from '../../auth/step-up.ts' // TES-537
import { requirementView } from '../../auth/two-factor-policy.ts' // TES-835
import { endRemembered } from '../../auth/step-up-remember.ts' // TES-693
import { agentAccessHeld, createdTokensNotice, recoverAccess, recoveryAnswer, recoveryDetails, recoverySentence, type Recovery } from '../../auth/credential-recovery.ts' // TES-597
import { assertFullSession, metByProvider, ssoOfSession, ssoSessionValid } from '../../auth/sso/reach.ts' // TES-582
import { noteEmergencySignIn } from '../../auth/sso/notices.ts' // TES-582
import { reachOf, userReaches } from '../../auth/permissions.ts'
import type { FirstFactor, SsoSignIn } from '../../identity/service.ts'
import { cookieName } from '../../auth/cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts

// Verifying against a dummy hash for unknown emails keeps login timing independent of account existence.
let dummyHash: Promise<string> | null = null
const dummy = () => (dummyHash ??= hashPassword(randomSecret(16)))

/**
 * TES-377: what a sign-in event records besides the method: the device parsed from the user agent and the country
 * from a trusted proxy's geo header (null without one). The IP is recorded by the activity log in its privacy mode.
 */
export function signInContext(c: Context<Env>) {
  return { device: deviceOf(c.req.header('user-agent')), country: geoCountry(c) }
}

/**
 * Create a session cookie for a fully authenticated user and record the login. TES-429: `remember` ("Remember me")
 * gives a persistent cookie and the long idle window; without it the cookie ends with the browser session and the
 * session after the idle timeout (src/auth/sessions.ts).
 */
export function startSession(app: App, h: Helpers, c: Context<Env>, user: User, method: string, remember: boolean, /** TES-582: single sign-on and an own second factor, when the sign-in had them */ origin: SessionOrigin = {}) {
  // 2026-12-01: a device or network new for the account sends a security notice (src/auth/new-sign-in.ts), checked
  // before the session exists. A failure here never fails or slows the sign-in.
  const ua = c.req.header('user-agent') ?? null
  let check: SignInCheck | null = null
  let newCountry = false // TES-767: Security › Sign-ins flags a country the account never signed in from
  try { newCountry = isNewCountry(app, user.id, geoCountry(c)) } catch { newCountry = false }
  try { check = checkSignIn(app, user, { ip: clientIp(c), userAgent: ua, method, knownBrowser: knownDevice(app, getCookie(c, cookieName(c, DEVICE_COOKIE)), user.id) }) } catch (e) { console.error('[separe] new sign-in check', (e as Error).message) }
  const s = app.admin.createSession(user.id, { remember, ...origin })
  app.identity.store.tagSession(s.cookie, clientIp(c), c.req.header('user-agent') ?? null)
  if (origin.ssoConnectionId && method.startsWith('sso')) app.sso.signedIn(origin.ssoConnectionId, user.id) // TES-582
  app.admin.touchLogin(user.id)
  h.setSessionCookie(c, s.cookie, s.session)
  // TES-537 (review): this browser signed in to this account here: it passes the sign-in link sending cap later.
  // TES-602 (review): at /v1 now, so sign-in and step-up see it too; the cookie of the old path is dropped (one per browser).
  setCookie(c, cookieName(c, DEVICE_COOKIE), '', { path: NONCE_PATH, maxAge: 0 })
  setCookie(c, cookieName(c, DEVICE_COOKIE), deviceCookieFor(app, user.id), { httpOnly: true, sameSite: 'Strict', path: DEVICE_PATH, secure: app.config.publicUrl.startsWith('https'), maxAge: DEVICE_MAX_AGE_S })
  // TES-377: the session's public id links the sign-in to the session (its location and method in the sessions list).
  app.activity.record({ action: 'auth.login', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id },
    details: { method, session: sessionPublicId(sha256(s.cookie)), remember, ...signInContext(c),
      ...(check?.newDevice ? { newDevice: true } : {}), ...(check?.newNetwork ? { newNetwork: true } : {}), ...(newCountry ? { newCountry: true } : {}), ...(check?.notify ? { notice: true } : {}) } })
  if (check?.notify) { try { sendNewSignInNotice(app, user, check, { method, userAgent: ua, country: requestFacts().country }) } catch (e) { console.error('[separe] new sign-in notice', (e as Error).message) } }
  if (origin.secondFactor && !origin.ssoConnectionId) noteEmergencySignIn(app, user) // TES-582
  // TES-700: the session's country, kept as long as client details says (the sessions list shows it).
  captureClient(app, { kind: 'session', ref: sessionPublicId(sha256(s.cookie)), area: 'security', userId: user.id, countryOnly: true })
  return s
}

/** TES-429: the `remember` flag of a sign-in request: absent or false (default), or true. */
export function rememberOf(v: unknown): boolean {
  if (v === undefined || v === null || v === false) return false
  if (v === true) return true
  throw new SepareError(400, 'bad_request', '"remember" must be true or false', { details: { remember: v }, hint: 'Send "remember": true for a persistent session ("Remember me"), or leave it out' })
}

/** TES-429: the session of this request as GET /v1/auth/session and GET /v1/auth/me show it. */
function sessionOf(app: App, row: SessionRow, now?: number) {
  return sessionView({ ...row, id: sessionPublicId(row.idHash) }, app.admin.sessionLimits(), now)
}

export const tooMany = (c: Context<Env>, seconds: number, message: string) => {
  c.header('Retry-After', String(seconds))
  return new SepareError(429, 'rate_limited', message)
}

export function registerAuth(http: Http, app: App, h: Helpers) {
  const { userOf, body } = h
  const id = app.identity
  // ---------------------------------------------------------------- meta
  http.get('/', { fromAnywhere: true }, (c) => c.redirect('/admin/'))
  http.get('/healthz', { fromAnywhere: true }, (c) => {
    // P (TES-013): on Postgres the database is a network service; an unreachable database makes the instance unhealthy.
    if (app.database === 'postgres') { try { app.admin.userCount() } catch { return c.json({ ok: false, database: app.database, version: VERSION }, 503) } }
    // TES-441: during a Studio restore the process is healthy (200, so container health checks do not kill it half way)
    // but in maintenance: `maintenance` says so; it is null otherwise.
    const m = app.maintenance
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true, database: app.database, version: VERSION, maintenance: m ? { reason: m.reason, since: m.since, message: m.message } : null })
  })
  // 0.17 (WS-E): a docs index like Sanity's llms.txt (src/server/routes/docs.ts), then the agent skills. TES-875: slim
  // (http links to the public pages, /llms/<path>.md in routes/docs.ts), and /llms-full.txt with the pages in full.
  const ecosystem = `${app.config.publicUrl}/llms/getting-started/ecosystem.md`
  const text = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' } })
  http.get('/llms.txt', { fromAnywhere: true }, () => text(`${instanceLlmsTxt(app.config.publicUrl)}\n${skillsLlms(app.config.publicUrl, { compact: true, ecosystem })}`))
  http.get('/llms-full.txt', { fromAnywhere: true }, () => text(`${instanceLlmsFull(app.config.publicUrl)}\n${skillsLlms(app.config.publicUrl, { ecosystem })}`))
  // TES-344: the quickstart written for AI coding agents, public like /llms.txt (it is in every image and on GitHub),
  // so an agent can follow it before it has signed in or connected MCP.
  http.get('/llms/ai-coding-agents.md', { fromAnywhere: true }, (c) => new Response(agentQuickstart(app.config.publicUrl), { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=300' } }))

  // ---------------------------------------------------------------- auth
  // TES-758: the hint says where this server's token is (the .env file, the environment or the log), as the wizard does.
  const wrongSetupToken = () => new SepareError(403, 'invalid_setup_token', 'Wrong setup token', { hint: setupTokenWhere().hint })
  http.get('/v1/auth/status', (c) => {
    const needsSetup = app.admin.userCount() === 0
    // WS-O, TES-758: where the setup wizard tells people to find the token (never the token itself).
    const setup = needsSetup ? setupTokenWhere() : undefined
    // TES-429: the session limits, for the sign-in form ("Remember me for 30 days").
    const l = app.admin.sessionLimits()
    const sessions = { idleMinutes: Math.round(l.idleMs / 60e3), rememberDays: Math.round(l.rememberMs / 864e5) }
    // TES-537: the sign-in methods the screen offers (password, a link by email) and, when no way works, how to recover.
    return c.json({ needsSetup, email: { transport: id.mailer.transport.name, delivers: id.mailer.delivers }, sessions, signIn: signInStatus(app), ...(setup ? { setup } : {}) })
  })
  // TES-396 (0.42): the wizard's first step checks the token alone, before the account form (same rate limit as setup).
  http.post('/v1/auth/setup/check', async (c) => {
    const b = await body(c)
    if (app.admin.userCount() > 0) throw new SepareError(409, 'already_setup', 'Setup already completed', { hint: 'Sign in instead' })
    if (!id.limits.ticket.take(`setup|${networkKey(clientIp(c))}`).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    if (!app.setupToken || !safeEqual(String(b.setupToken ?? ''), app.setupToken)) throw wrongSetupToken()
    return c.json({ ok: true })
  })
  http.post('/v1/auth/setup', async (c) => {
    const b = await body(c)
    if (app.admin.userCount() > 0) throw new SepareError(409, 'already_setup', 'Setup already completed')
    if (!id.limits.ticket.take(`setup|${networkKey(clientIp(c))}`).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    if (!app.setupToken || !safeEqual(String(b.setupToken ?? ''), app.setupToken)) throw wrongSetupToken()
    if (!isEmail(b.email)) throw badRequest('A valid email and a password of at least 10 characters are required')
    const remember = rememberOf(b.remember) // TES-429
    // The optional first project (a name and its first dataset, as POST /v1/projects), validated before the account
    // exists so a bad name does not burn the token.
    const projectInput = b.projectName ? normalizeNewProject({ name: String(b.projectName), ...(b.dataset ? { dataset: b.dataset } : {}) }) : null
    const user = app.admin.createUser({ email: b.email, name: b.name ?? '', passwordHash: await hashPassword(checkPassword(b.password)), isInstanceAdmin: true })
    app.setupToken = undefined
    app.identity.orgs.setMember(app.admin.defaultOrganizationId(), user.id, 'administrator') // 0.18 (WS-O1): the first organization's owner
    let project: Project | undefined
    if (projectInput) project = createNewProject(app, projectInput, user)
    app.activity.record({ action: 'user.created', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: user.email, instanceAdmin: true, via: 'setup' } })
    if (b.wizard === true) startWizard(app) // TES-396: the Studio's wizard continues with the site address (TES-517 B15: the rest is the Getting started checklist)
    const s = startSession(app, h, c, user, 'setup', remember)
    return c.json({ user, csrfToken: s.csrf, project }, 201)
  })

  http.post('/v1/auth/login', async (c) => {
    const b = await body(c)
    const remember = rememberOf(b.remember) // TES-429: before the password check, so a bad flag costs no attempt
    requirePasswordSignIn(app) // TES-537: refused before the account is looked up (the answer is the same for every address)
    const email = String(b.email ?? '').trim().toLowerCase()
    const ip = clientIp(c)
    const network = networkKey(ip)
    const key = `${network}|${email}`
    if (!id.limits.login.allowed(key) || !id.limits.loginEmail.allowed(email)) {
      app.activity.attempt({ action: 'auth.login_failed', result: 'rate_limited', method: 'password', identifier: email }) // TES-767: the security log only
      throw tooMany(c, Math.max(id.limits.login.retryAfter(key), id.limits.loginEmail.retryAfter(email)), 'Too many failed logins; try again in 15 minutes')
    }
    // TES-602: failed sign-ins of this network across every account, before the password hash (a refusal costs no scrypt).
    // A known browser of the account (signed in here before) still signs in.
    if (!id.limits.loginNetwork.allowed(network) && !passesNetworkLimit(app, network, email, getCookie(c, cookieName(c, DEVICE_COOKIE)))) {
      app.activity.attempt({ action: 'auth.login_failed', result: 'rate_limited', method: 'password', identifier: email }) // TES-767
      throw loginNetworkLimited(id.limits.loginNetwork.retryAfter(network))
    }
    const u = app.admin.userByEmail(email)
    const pw = String(b.password ?? '')
    const ok = u?.passwordHash ? await verifyPassword(pw, u.passwordHash) : (await verifyPassword(pw, await dummy()), false)
    if (!u || !ok || u.status !== 'active') {
      id.limits.login.hit(key); id.limits.loginEmail.hit(email); id.limits.loginNetwork.hit(network)
      // TES-377: `locked` marks the attempt that used up the allowance (later attempts are refused before this point).
      const locked = !id.limits.login.allowed(key) || !id.limits.loginEmail.allowed(email)
      if (u) app.activity.record({ action: 'auth.login_failed', actor: { kind: 'anonymous', id: null, label: null }, target: { type: 'user', id: u.id },
        details: { email: u.email, reason: ok ? `account ${u.status}` : 'password', method: 'password', ...(locked ? { locked: true } : {}), ...signInContext(c) } })
      // TES-767: an address without an account is in the security log only (the same work, the same answer).
      else app.activity.attempt({ action: 'auth.login_failed', result: 'unknown_account', method: 'password', identifier: email, locked })
      throw new SepareError(401, 'invalid_credentials', 'Wrong email or password')
    }
    id.limits.login.reset(key)
    const { passwordHash: _ph, ...user } = u
    if (id.twoFactorEnabled(u.id)) {
      return c.json({ twoFactorRequired: true, challenge: id.createChallenge(u.id, { remember }), methods: ['totp', 'recovery'] })
    }
    const s = startSession(app, h, c, user, 'password', remember)
    return c.json({ user, csrfToken: s.csrf })
  })
  http.post('/v1/auth/login/2fa', async (c) => {
    const b = await body(c)
    const pending = id.challengeUser(String(b.challenge ?? ''))
    // TES-537: a password challenge from before password sign-in was turned off does not finish.
    const firstFactor = id.challengeVia(String(b.challenge ?? ''))
    if (firstFactor === 'password') requirePasswordSignIn(app)
    if (firstFactor === 'magic_link' && !magicLinkEnabled(app)) throw magicLinkDisabled() // TES-537 (review): links went off meanwhile
    const sso = id.challengeSso(String(b.challenge ?? '')) // TES-582: the connection may be gone meanwhile
    if (sso && !(pending && ssoSessionValid(app, pending, sso))) throw new SepareError(401, 'invalid_challenge', 'Sign-in expired; start again with your organization\'s sign-in')
    const network = networkKey(clientIp(c)) // TES-602: wrong second factors count against the network too
    if (!id.limits.loginNetwork.allowed(network)) {
      const who = pending ? app.admin.userById(pending) : undefined
      if (!who || !passesNetworkLimit(app, network, who.email, getCookie(c, cookieName(c, DEVICE_COOKIE)), who.id)) throw loginNetworkLimited(id.limits.loginNetwork.retryAfter(network))
    }
    let done: { userId: string; method: 'totp' | 'recovery'; remember: boolean; via: FirstFactor; sso: SsoSignIn | null }
    try { done = id.completeChallenge(String(b.challenge ?? ''), { code: b.code, recoveryCode: b.recoveryCode }) } catch (e) {
      // TES-377: a wrong second factor is a failed sign-in of that user (with `locked` once the code allowance is used up).
      if (pending && e instanceof SepareError && e.code === 'invalid_code') {
        id.limits.loginNetwork.hit(network)
        const u = app.admin.userById(pending)
        const locked = !id.limits.twoFactor.allowed(`2fa|${pending}`)
        if (u) app.activity.record({ action: 'auth.login_failed', actor: { kind: 'anonymous', id: null, label: null }, target: { type: 'user', id: u.id },
          details: { email: u.email, reason: 'two_factor', method: `${firstFactor ?? 'password'}${b.recoveryCode ? '+recovery_code' : '+totp'}`, ...(locked ? { locked: true } : {}), ...signInContext(c) } })
      }
      throw e
    }
    const { userId, method, via } = done
    // TES-429: Remember me is chosen with the password; the second step may confirm it again (never turn it on alone).
    const remember = done.remember && (b.remember === undefined || rememberOf(b.remember))
    const user = app.admin.userById(userId)
    if (!user || user.status !== 'active') throw new SepareError(401, 'invalid_credentials', 'Wrong email or password')
    const s = startSession(app, h, c, user, `${via}${method === 'totp' ? '+totp' : '+recovery_code'}`, remember, { secondFactor: true, ...(done.sso ? { ssoConnectionId: done.sso.connectionId, ssoAt: done.sso.at } : {}) }) // TES-537: magic_link+totp after a link
    let recoveryCodesLeft: number | undefined
    if (method === 'recovery') {
      recoveryCodesLeft = id.store.recoveryCodesLeft(user.id)
      app.activity.record({ action: 'auth.2fa.recovery_used', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { remaining: recoveryCodesLeft } })
    }
    return c.json({ user, csrfToken: s.csrf, recoveryCodesLeft })
  })

  // TES-398: the sign-in handoff after a site address change (src/setup/site-address.ts, createHandoff). The ticket is
  // single use, for one user, 10 minutes, and only on the new address's host; the session it starts keeps the
  // "Remember me" choice of the session that made the change. Login CSRF: a cross-origin POST is refused (AUTH_FORMS).
  http.post('/v1/auth/handoff', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const b = await body(c)
    const r = redeemHandoff(app, b.ticket, requestHost(c))
    const user = r ? app.admin.userById(r.userId) : null
    if (!r || !user || user.status !== 'active') {
      throw new SepareError(401, 'handoff_invalid', 'This sign-in link is expired, was used already, or belongs to another address', { hint: 'Sign in with your email and password (POST /v1/auth/login)' })
    }
    const s = startSession(app, h, c, user, 'site_address_handoff', r.remember, r.origin)
    return c.json({ user, csrfToken: s.csrf })
  })

  http.post('/v1/auth/logout', (c) => {
    const cookie = getCookie(c, cookieName(c, 'separe_session'))
    const p = c.get('principal')
    // TES-493: signing out ends "See as another user" with the session (the sign-out is the admin's).
    const seen = c.get('session') ? app.identity.seeAs.active(c.get('session')!.idHash) : undefined
    if (seen) endSeeAs(app, seen, 'signed_out')
    if (cookie) app.admin.deleteSession(cookie)
    deleteCookie(c, cookieName(c, 'separe_session'), { path: '/' })
    const out = p.kind === 'user' && p.seeAs ? app.admin.userById(p.seeAs.admin.id) : p.kind === 'user' ? p.user : undefined
    if (out && cookie) app.activity.record({ action: 'auth.logout', actor: { kind: 'user', id: out.id, label: out.name || out.email }, target: { type: 'user', id: out.id } })
    return c.json({ ok: true })
  })
  // TES-429: the current session: when it ends without activity, and why (idle timeout or maximum). GET never counts as
  // activity; POST does ("Stay signed in"), and slides a remembered cookie. Ended sessions answer 401 session_expired
  // or session_revoked.
  const currentSession = (c: Context<Env>): SessionRow => {
    const s = c.get('session')
    if (s) return s
    if (c.get('principal').kind === 'anonymous') throw unauthorized('Sign in first: no session cookie was sent')
    throw new SepareError(400, 'not_a_session', 'This request is not signed in with a session cookie', { hint: 'API tokens, OAuth grants and personal agent tokens do not expire with inactivity; GET /v1/auth/me describes the credential' })
  }
  http.get('/v1/auth/session', (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json({ session: sessionOf(app, currentSession(c)) })
  })
  http.post('/v1/auth/session', { whilePaused: true }, (c) => {
    c.header('Cache-Control', 'private, no-store')
    currentSession(c)
    const cookie = getCookie(c, cookieName(c, 'separe_session'))!
    const s = app.admin.session(cookie, { force: true })
    if (!s) throw unauthorized()
    if (s.session.remember) h.setSessionCookie(c, cookie, s.session)
    return c.json({ session: sessionOf(app, s.session, Date.parse(s.session.lastSeenAt)) }) // the time of this touch
  })
  http.get('/v1/auth/me', (c) => {
    const p = c.get('principal')
    if (p.kind === 'token') {
      return c.json({ token: { id: p.token.id, label: p.token.label, projectId: p.token.projectId, permissions: p.token.permissions, datasets: p.token.datasets } })
    }
    // 0.18 (WS-O1): an organization token describes itself and its organization.
    if (p.kind === 'organization') {
      const o = app.identity.orgs.get(p.token.organizationId)
      return c.json({ organizationToken: { id: p.token.id, label: p.token.label, role: p.token.role, organizationId: p.token.organizationId },
        organizations: o ? [{ id: o.id, name: o.name, slug: o.slug, role: p.token.role, suspended: !!o.suspendedAt }] : [] })
    }
    // TES-475: an instance token describes itself (never its secret).
    if (p.kind === 'instance') {
      const t = p.token
      return c.json({ instanceToken: { id: t.id, label: t.label, scope: t.scope, prefix: t.prefix, expiresAt: t.expiresAt, organizations: t.organizations, types: t.types, allowedIps: t.allowedIps } })
    }
    const user = userOf(c)
    const session = c.get('session') // TES-429: cookie sign-ins only
    // TES-835: what the two-factor policies ask of the person signed in (never of the user an admin sees as). Past the
    // deadline the session opens nothing but the setup: the answer names no project or organization.
    const twoFactorPolicy = session && p.kind === 'user' && !p.seeAs ? requirementView(app, user, metByProvider(app, session)) : undefined
    if (twoFactorPolicy?.state === 'overdue') {
      return c.json({ user, csrfToken: p.kind === 'user' ? p.csrf : undefined, projects: [], organizations: [], singleOrganization: app.identity.orgs.count() === 1, twoFactor: false, twoFactorPolicy, session: sessionOf(app, session!) })
    }
    const ref = (oid: string) => organizationRef(app, oid)
    const brand = (pr: Project) => brandSummary(app, { scope: 'project', project: pr }) // TES-830: the switchers and menus show the mark
    const projects = user.isInstanceAdmin ? app.admin.listProjects().filter((pr) => userReaches(user, pr.organizationId)).map((pr) => ({ ...pr, role: 'owner' as Role, organization: ref(pr.organizationId), brand: brand(pr) }))
      : (p.kind === 'user' ? projectsForPrincipal(app, p) : projectsForUser(app, user)).map((pr) => {
        // 0.18 (WS-O1): memberships plus the projects of the organizations the user administers (admin there).
        const g = id.grantFor(pr.id, user.id, pr.organizationId)
        return { ...pr, role: g?.role as Role, organization: ref(pr.organizationId), brand: brand(pr), ...(g?.custom ? { customRole: { id: g.custom.id, name: g.custom.name } } : {}) }
      })
    // 0.18 (WS-O1): the organizations the user belongs to, for the Studio's organization switcher.
    const organizations = organizationsOf(app, p).map(({ organization: o, role, member }) => ({ id: o.id, name: o.name, slug: o.slug, role, member, suspended: !!o.suspendedAt, brand: brandSummary(app, { scope: 'organization', organization: o }) }))
    // TES-624: single-organization mode follows the live count: while the server has one organization, the Studio hides the
    // switcher and All organizations, and instance admins find the organization's sections in Server admin.
    return c.json({ user, csrfToken: p.kind === 'user' ? p.csrf : undefined, projects, organizations, singleOrganization: app.identity.orgs.count() === 1, twoFactor: id.twoFactorEnabled(user.id), ...(twoFactorPolicy?.required ? { twoFactorPolicy } : {}),
      ...(session ? { session: sessionOf(app, session) } : {}),
      ...(session && p.kind === 'user' ? ssoOfSession(app, p) : {}), // TES-582
      // TES-493: the session sees Separe as this user on behalf of seeAs.admin (the Studio's bar reads it).
      ...(p.kind === 'user' && p.seeAs && session ? { seeAs: seeAsView(app, app.identity.seeAs.active(session.idHash)!) } : {}),
      ...(user.isInstanceAdmin && wizardActive(app) ? { setupWizard: true } : {}) }) // TES-396: the first-run wizard resumes after sign-in
  })
  http.patch('/v1/auth/me', async (c) => {
    const user = userOf(c)
    const b = await body(c)
    let passwordHash: string | undefined
    let rec: Recovery | undefined
    let hadPassword = false
    // TES-597: a changed password revokes the person's agent credentials too, unless they keep them (revokeAgentAccess: false).
    if (b.revokeAgentAccess !== undefined && typeof b.revokeAgentAccess !== 'boolean') throw badRequest('revokeAgentAccess must be true or false', undefined, 'Leave it out (or true) to revoke your personal agent tokens and connected apps with the password change; false keeps them')
    if (b.password !== undefined) {
      assertFullSession(app, user) // TES-582: not from a session limited to one organization
      requirePasswordSignIn(app, 'Setting a password') // TES-537: stored passwords stay as they are while password sign-in is off
      // TES-537: a new or first password needs a step-up confirmation (the current password, a code, a link or a recent sign-in).
      await requireStepUp(c, app, h, user, b, { always: true }) // TES-693: always asks
      hadPassword = !!app.admin.userByEmail(user.email)?.passwordHash
      passwordHash = await hashPassword(checkPassword(b.password))
    }
    const named = nameUpdate(user, b) // 2026-12-04: a name, or the name in parts (src/identity/names.ts)
    const name = named.name
    app.admin.updateUser(user.id, { ...named, passwordHash })
    if (passwordHash) {
      endRemembered(app, user, 'password_changed') // TES-693: this session is asked again too
      const revoked = id.store.revokeSessions(user.id, getCookie(c, cookieName(c, 'separe_session')))
      id.store.invalidateTickets(user.id, 'reset') // a reset link requested before the change must not set another password after it
      // TES-597: a first password (an account that signed in with links) is no recovery: it keeps them unless asked.
      const revoke = b.revokeAgentAccess ?? hadPassword
      rec = recoverAccess(app, user.id, revoke)
      app.activity.record({ action: 'auth.password.changed', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { otherSessionsRevoked: revoked, ...recoveryDetails(rec), ...(revoke ? {} : { agentAccessKept: true }) } })
      const held = revoke ? null : agentAccessHeld(app, user.id)
      const kept = held && held.tokens + held.apps ? ' Your personal agent tokens and connected apps were kept: review them in Account › Connections.' : recoverySentence(rec)
      void id.mailer.send(securityNoticeEmail({ to: user.email, event: 'Your password was changed', detail: `The password of your Separe account was changed and your other sessions were signed out.${kept}`, more: createdTokensNotice(rec.createdTokens), url: sessionsUrl(app),
        details: id.details({ to: user.email, by: user.email, request: true }) }))
    }
    if ((name !== undefined && name !== user.name) || named.names !== undefined) app.activity.record({ action: 'user.updated', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { name: name ?? user.name, ...(named.names !== undefined ? { nameParts: named.names ? Object.keys(named.names).filter((k) => k !== 'display') : null } : {}) } })
    return c.json({ user: app.admin.userById(user.id), ...(rec ? recoveryAnswer(rec) : {}) })
  })

  // TES-530: the person's email notifications (Account › Notifications; agents: call_api, TES-645).
  http.get('/v1/auth/notifications', (c) => c.json(notificationSettings(app, userOf(c))))
  http.patch('/v1/auth/notifications', async (c) => {
    const user = userOf(c)
    const r = updateNotificationSettings(app, user, await body(c))
    app.activity.record({ action: 'user.notifications_updated', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { email: r.email, digest: r.digest, digestHour: r.digestHour, timeZone: r.timeZone } })
    return c.json(r)
  })

  // ---------------------------------------------------------------- invitations (accept)
  // TES-680: the ticket travels in the body, never in a URL (proxy and CDN access logs keep request lines). Read-only.
  http.post('/v1/auth/accept-invite/check', async (c) => {
    const b = await body(c)
    if (!id.limits.ticket.take(`peek|${networkKey(clientIp(c))}`).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    const preview = id.previewInvite(String(b.ticket ?? ''))
    if (!preview) throw new SepareError(404, 'invalid_ticket', 'This invitation link is invalid')
    // TES-830: the inviting project's brand (its organization's where it has none), else the organization's; the ticket allows it.
    const project = preview.project ? app.admin.project(preview.project.id) : undefined
    const org = !project && preview.organization ? app.identity.orgs.get(preview.organization.id) : undefined
    const brand = project ? brandSummary(app, { scope: 'project', project }) : org ? brandSummary(app, { scope: 'organization', organization: org }) : null
    return c.json({ invitation: { ...preview, brand } })
  })
  http.post('/v1/auth/accept-invite', async (c) => {
    const b = await body(c)
    if (!id.limits.ticket.take(`accept|${networkKey(clientIp(c))}`).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    const p = c.get('principal')
    const sessionUser = p.kind === 'user' ? p.user : null
    const ticket = String(b.ticket ?? '')
    const remember = rememberOf(b.remember) // TES-429
    const r = await id.acceptInvitation(ticket, { sessionUser, within: reachOf(sessionUser)?.only ?? null, password: b.password, name: b.name, signIn: { password: passwordSignInEnabled(app), magicLink: magicLinkUsable(app) } }) // TES-537
    if (r) {
      welcomeOnInvite(app, r.user.id) // TES-778: a newly invited member gets the welcome (unless they have seen it)
      const s = r.newSession ? startSession(app, h, c, r.user, 'invitation', remember) : null
      return c.json({ user: r.user, csrfToken: s?.csrf ?? (p.kind === 'user' ? p.csrf : undefined), projectId: r.projectId, organizationId: r.organizationId ?? null })
    }
    throw new SepareError(400, 'invalid_ticket', 'Invite link is invalid or expired')
  })
}
