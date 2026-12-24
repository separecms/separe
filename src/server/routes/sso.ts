// TES-582: single sign-on with OpenID Connect, one connection per organization.
//
//   POST   /v1/auth/sso/lookup { email }        does the domain have single sign-on? (never whether an account exists)
//   GET    /v1/auth/sso/start                   ?connection=<id> or ?organization=<slug>: to the provider
//   GET    /v1/auth/sso/callback/:oid           back from it: a session, a second factor, or a link to confirm
//   POST   /v1/auth/sso/confirm { ticket }      the link in the mail that proves the address of a first sign-in
//   POST   /v1/auth/sso/link/check { ticket }   what waits for a confirmation
//   POST   /v1/auth/sso/link { ticket }         the person, signed in the old way, connects the identity to the account
//   GET    /v1/auth/sso/account                 the connections of the person's own account; DELETE …/:id
//   GET|PATCH|DELETE /v1/organizations/:oid/sso the settings; PUT …/provider, POST …/test|enable|disable, …/domains, …/people
//   GET    /v1/instance/sso                     every connection of the server; PATCH …/:id, POST …/:id/domains/:did/confirm
//
// The rules are in src/auth/sso/: settings.ts (what may be saved), sign-in.ts (whose account), reach.ts (what a session
// opens). Settings are changed by people in the Studio only (src/auth/agent-boundaries.ts); agents read them.
import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { App } from '../context.ts'
import { noStore, objectBody, type Env, type Helpers, type Http } from './shared.ts'
import type { SsoConnection } from '../../auth/sso/store.ts'
import { SepareError } from '../../lib/errors.ts'
import { RateLimiter, networkKey } from '../../lib/rate-limit.ts'
import { clientIp, hostOfRequest, peerAddress } from '../../identity/request.ts'
import { orgCaller } from '../../organizations/access.ts'
import { organizationPrincipal } from './organizations.ts'
import { cookieName } from '../../auth/cookie-name.ts'
import { isToken, newNonce } from '../../auth/magic-link.ts'
import { requireStepUp } from '../../auth/step-up.ts'
import { signInContext, startSession, tooMany } from './auth.ts'
import { domainOf } from '../../auth/sso/domains.ts'
import { assertFullSession, startPath } from '../../auth/sso/reach.ts'
import { reachOf, userReaches } from '../../auth/permissions.ts'
import { settingsUrl } from '../../auth/sso/notices.ts'
import { SsoRefusal, personCode, reasonText, type SsoReason } from '../../auth/sso/reasons.ts'
import { START_LIMITS, asksSecondFactor, confirm, confirmMail, finish, newReference, pendingLink, safeReturn, start } from '../../auth/sso/sign-in.ts'
import * as settings from '../../auth/sso/settings.ts'

/** Binds a sign-in to the browser that started it. Lax: the way back from the provider is a navigation from another site. */
const BROWSER_COOKIE = 'separe_sso'
const COOKIE_PATH = '/v1/auth/sso'
const COOKIE_MAX_AGE_S = 3600
const LOOKUP_LIMITS = [{ limit: 120, windowMs: 15 * 60e3 }]

export function registerSso(http: Http, app: App, h: Helpers) {
  const lookups = new RateLimiter(LOOKUP_LIMITS)
  const starts = new RateLimiter(START_LIMITS)
  /** Refusals that leave the sign-in unused: such an answer can be sent again without end, so a network writes only so many to an activity log. Every other refusal is written, and the person's reference is found. */
  const REPEATABLE: ReadonlySet<SsoReason> = new Set(['other_connection', 'other_browser', 'state_used'])
  const repeats = new RateLimiter(START_LIMITS)
  const https = app.config.publicUrl.startsWith('https')
  const base = app.config.publicUrl.replace(/\/$/, '')

  /** A page of the Studio's sign-in. What it needs travels in the fragment: never in a log or a Referer. */
  const page = (o: Record<string, string>) => `${base}/admin/sign-in/sso#${new URLSearchParams(o)}`
  const go = (c: Context<Env>, url: string) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    return c.redirect(url, 302)
  }
  const browserOf = (c: Context<Env>): string | null => { const v = getCookie(c, cookieName(c, BROWSER_COOKIE)); return isToken(v) ? v : null }
  const markBrowser = (c: Context<Env>): string => {
    const v = browserOf(c) ?? newNonce()
    setCookie(c, cookieName(c, BROWSER_COOKIE), v, { httpOnly: true, sameSite: 'Lax', path: COOKIE_PATH, secure: https, maxAge: COOKIE_MAX_AGE_S })
    return v
  }
  /** People in a browser: never a token, an agent credential or an in-process (MCP) call. */
  const peopleOnly = (c: Context<Env>) => {
    const p = c.get('principal')
    if (c.get('internal') || (p.kind !== 'anonymous' && !c.get('session'))) throw new SepareError(403, 'people_only', 'Single sign-on is for people in a browser', { hint: 'Agents connect with OAuth or a token (MCP); the person who connects them signs in' })
  }
  /** The signed-in person themselves: no agent, no "See as". */
  const person = (c: Context<Env>) => {
    peopleOnly(c)
    const p = c.get('principal'), session = c.get('session')
    if (p.kind !== 'user' || !session) throw new SepareError(401, 'unauthorized', 'Sign in first', { hint: 'With your password or a sign-in link; then confirm' })
    if (p.seeAs) throw new SepareError(403, 'see_as_account_protected', 'This is not possible while you see Separe as another user', { hint: 'Exit "See as" first' })
    return { user: p.user, session }
  }

  // ------------------------------------------------------------------------------------------------ signing in
  http.post('/v1/auth/sso/lookup', async (c) => {
    peopleOnly(c)
    noStore(c)
    const network = networkKey(clientIp(c))
    if (!lookups.take(network).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    const b = await objectBody(h, c)
    const domain = typeof b.email === 'string' ? domainOf(b.email.trim()) : null
    if (!domain) throw new SepareError(400, 'invalid_email', 'Enter your work email address', { hint: 'Single sign-on is found by the part after the @' })
    const d = app.sso.verifiedDomain(domain)
    const conn = d && app.sso.byId(d.connectionId)
    return c.json({ sso: conn?.enabled ? { start: startPath(conn) } : null })
  })

  /** Record a refusal and say to the person only what they can do about it. */
  const refuse = (c: Context<Env>, r: { reason: SsoReason; connection: SsoConnection | null; detail?: string | null; reference: string; email?: string | null; user?: { id: string; email: string } | null; returnTo?: string | null }) => {
    if (r.connection && r.reason !== 'rate_limited' && (!REPEATABLE.has(r.reason) || repeats.take(networkKey(clientIp(c))).ok)) {
      app.activity.record({ action: 'auth.login_failed', organizationId: r.connection.organizationId, projectId: null, actor: { kind: 'anonymous', id: null, label: null },
        target: r.user ? { type: 'user', id: r.user.id } : { type: 'organization', id: r.connection.organizationId },
        details: { ...(r.email ?? r.user?.email ? { email: r.email ?? r.user?.email } : {}), reason: `sso_${r.reason}`, explanation: reasonText(r.reason), method: 'sso', reference: r.reference, ...(r.detail ? { providerError: r.detail } : {}), ...signInContext(c) } })
    } else app.activity.attempt({ action: 'auth.login_failed', result: r.reason === 'rate_limited' ? 'rate_limited' : 'sso_refused', method: 'sso' })
    return go(c, page({ error: personCode(r.reason), ref: r.reference, ...(r.connection ? { again: startPath(r.connection) } : {}), ...(r.returnTo ? { returnTo: r.returnTo } : {}) }))
  }

  http.get('/v1/auth/sso/start', async (c) => {
    peopleOnly(c)
    const q = new URL(c.req.url).searchParams
    // The provider comes back to the public address, and the cookie has to be there: go there first (once).
    if (q.get('at') !== '1' && hostOfRequest(c.req.raw, peerAddress(c), true)?.toLowerCase() !== new URL(base).host.toLowerCase()) { q.set('at', '1'); return go(c, `${base}/v1/auth/sso/start?${q}`) }
    const slug = q.get('organization')
    const org = slug ? app.identity.orgs.bySlug(slug) ?? app.identity.orgs.get(slug) : undefined
    const connection = (org ? app.sso.ofOrganization(org.id) : app.sso.byId(q.get('connection') ?? '')) ?? null
    const reference = newReference()
    if (!starts.take(networkKey(clientIp(c))).ok) return refuse(c, { reason: 'rate_limited', connection, reference })
    if (!connection?.enabled) return refuse(c, { reason: 'connection_off', connection: null, reference })
    const returnTo = safeReturn(app, q.get('returnTo'))
    try {
      return go(c, await start(app, { connection, purpose: 'sign_in', browser: markBrowser(c), ip: clientIp(c), returnTo, remember: q.get('remember') === '1', choose: q.get('choose') === '1' }))
    } catch (e) {
      if (!(e instanceof SsoRefusal)) throw e
      return refuse(c, { reason: e.reason, detail: e.detail, connection, reference, returnTo })
    }
  })

  http.get('/v1/auth/sso/callback/:oid', async (c) => {
    peopleOnly(c)
    const p = c.get('principal'), session = c.get('session')
    const r = await finish(app, { organizationId: c.req.param('oid'), params: new URL(c.req.url).searchParams, browser: browserOf(c), session: p.kind === 'user' && session && !p.seeAs ? { user: p.user, row: session } : null })
    if (r.kind === 'refused') return refuse(c, r)
    if (r.kind === 'test') return go(c, `${settingsUrl(app, r.connection.organizationId)}?tested=1`)
    if (r.kind === 'link') return go(c, page({ link: r.ticket }))
    if (r.kind === 'mail') return go(c, page({ mail: r.email }))
    if (r.kind === 'second_factor') return go(c, page({ challenge: app.identity.createChallenge(r.user.id, { remember: r.remember, via: 'sso', sso: { connectionId: r.connection.id, at: r.at } }), ...(r.returnTo ? { returnTo: r.returnTo } : {}) }))
    startSession(app, h, c, r.user, 'sso', r.remember, { ssoConnectionId: r.connection.id, ssoAt: r.at })
    return go(c, `${base}${r.returnTo ?? '/admin/'}`)
  })

  // ------------------------------------------------------------------------------------------------ connecting an existing account
  const organizationOf = (conn: SsoConnection) => ({ id: conn.organizationId, name: app.identity.orgs.get(conn.organizationId)?.name ?? '' })
  http.post('/v1/auth/sso/link/check', async (c) => {
    peopleOnly(c)
    noStore(c)
    const { link, connection } = pendingLink(app, 'sign_in', (await objectBody(h, c)).ticket, browserOf(c))
    const p = c.get('principal')
    const user = p.kind === 'user' && !p.seeAs ? p.user : null
    const session = c.get('session')
    // Said to the browser that just signed in at the provider with this address: that an account uses it is no news there.
    return c.json({ organization: organizationOf(connection), email: link.email, account: app.admin.userById(link.userId!)?.email ?? link.email, expiresAt: link.expiresAt,
      state: !user || !session || session.sso ? 'sign_in' : user.id !== link.userId ? 'other_account' : session.createdAt >= link.createdAt ? 'confirm' : 'confirm_step_up' })
  })
  http.post('/v1/auth/sso/link', async (c) => {
    noStore(c)
    const { user, session } = person(c)
    const b = await objectBody(h, c)
    const waiting = pendingLink(app, 'sign_in', b.ticket, browserOf(c))
    // Proof that the account is the person's own: their old way in, never the provider itself.
    if (session.sso) assertFullSession(app, user)
    if (session.sso || user.id !== waiting.link.userId) throw new SepareError(403, 'sso_link_other_account', `Sign in as ${app.admin.userById(waiting.link.userId!)?.email ?? waiting.link.email} first`, { hint: 'With the password, a sign-in link or whatever you used until now, not with single sign-on' })
    if (session.createdAt < waiting.link.createdAt) await requireStepUp(c, app, h, user, b, { always: true })
    const connection = confirm(app, waiting.link, user)
    const done = { returnTo: waiting.link.returnTo, organization: organizationOf(connection) }
    const sso = { connectionId: connection.id, at: new Date().toISOString() }
    const old = getCookie(c, cookieName(c, 'separe_session'))
    if (asksSecondFactor(app, connection, user) && !session.secondFactorAt) {
      return c.json({ ...done, twoFactorRequired: true, challenge: app.identity.createChallenge(user.id, { remember: session.remember, via: 'sso', sso }), methods: ['totp', 'recovery'] })
    }
    const s = startSession(app, h, c, app.admin.userById(user.id)!, 'sso', session.remember, { ssoConnectionId: sso.connectionId, ssoAt: sso.at, secondFactor: !!session.secondFactorAt })
    if (old) app.admin.deleteSession(old)
    return c.json({ ...done, csrfToken: s.csrf })
  })

  // The browser that signed in at the provider, and the ticket from the mail: together they are the whole proof.
  http.post('/v1/auth/sso/confirm', async (c) => {
    peopleOnly(c)
    noStore(c)
    const { link } = pendingLink(app, 'mail', (await objectBody(h, c)).ticket, browserOf(c))
    const { connection, user } = confirmMail(app, link)
    const old = getCookie(c, cookieName(c, 'separe_session'))
    const s = startSession(app, h, c, user, 'sso', link.remember, { ssoConnectionId: connection.id, ssoAt: link.createdAt })
    if (old) app.admin.deleteSession(old)
    return c.json({ returnTo: link.returnTo, organization: organizationOf(connection), csrfToken: s.csrf })
  })

  http.get('/v1/auth/sso/account', (c) => {
    noStore(c)
    const { user } = person(c)
    return c.json({ connections: app.sso.identitiesOf(user.id).flatMap((i) => {
      const conn = app.sso.byId(i.connectionId)
      // A session limited to one organization shows its own connection; the others are none of that provider's business.
      return conn && (!reachOf(user)?.only || userReaches(user, conn.organizationId)) ? [{ id: conn.id, organization: organizationOf(conn), provider: conn.live?.provider ?? null, email: i.email, connectedAt: i.createdAt, lastSignInAt: i.lastSignInAt, enabled: conn.enabled, required: conn.required, start: startPath(conn) }] : []
    }), otherWayIn: settings.otherWayIn(app, user.id) })
  })
  http.delete('/v1/auth/sso/account/:id', async (c) => {
    noStore(c)
    const { user } = person(c)
    assertFullSession(app, user)
    const conn = app.sso.byId(c.req.param('id'))
    if (!conn || !app.sso.identityIn(conn.id, user.id)) throw new SepareError(404, 'not_found', 'Connection not found', { hint: 'GET /v1/auth/sso/account lists yours' })
    if (!settings.otherWayIn(app, user.id)) throw new SepareError(409, 'sso_only_way_in', 'This is your only way to sign in', { hint: 'Set a password first (Account › Security)' })
    await requireStepUp(c, app, h, user, await objectBody(h, c), { always: true })
    settings.unlinkPerson(app, conn, user.id, user)
    return c.json({ ok: true })
  })

  // ------------------------------------------------------------------------------------------------ Organization settings › Single sign-on
  const o = http.scope({ base: '/v1/organizations/:oid/sso' })
  const reader = (c: Context<Env>) => { noStore(c); return orgCaller(app, organizationPrincipal(app, c.get('principal')), c.req.param('oid')!, 'administrator') }
  /** An administrator signed in to the Studio (agents: src/auth/agent-boundaries.ts; tokens are refused here). */
  const writer = (c: Context<Env>, write: boolean | 'removes' = true) => {
    noStore(c)
    const caller = orgCaller(app, c.get('principal'), c.req.param('oid')!, 'administrator', { write })
    const { user, session } = person(c)
    return { user, session, org: caller.organization }
  }
  const view = (c: Context<Env>, org: { id: string; slug: string; name: string }, more: Record<string, unknown> = {}) => {
    const p = c.get('principal')
    return c.json({ ...settings.ssoView(app, org, p.kind === 'user' ? p.user.id : null), ...more })
  }

  o.get('/', (c) => view(c, reader(c).organization))
  o.get('/people', (c) => {
    const { organization } = reader(c)
    const conn = app.sso.ofOrganization(organization.id)
    return c.json({ people: conn ? settings.peopleOf(app, conn) : [] })
  })
  o.put('/provider', async (c) => {
    const { user, org } = writer(c)
    const b = await objectBody(h, c)
    await requireStepUp(c, app, h, user, b)
    await settings.saveProvider(app, org.id, b, user)
    return view(c, org)
  })
  o.delete('/provider/draft', (c) => { const { user, org } = writer(c); settings.dropDraft(app, settings.existing(app, org.id), user); return view(c, org) })
  o.post('/test', async (c) => {
    const { user, session, org } = writer(c)
    const connection = settings.existing(app, org.id)
    try {
      return c.json({ url: await start(app, { connection, purpose: 'test', browser: markBrowser(c), ip: clientIp(c), session: { user, row: session } }) })
    } catch (e) {
      if (!(e instanceof SsoRefusal)) throw e
      if (e.reason === 'rate_limited') throw tooMany(c, 900, 'Too many sign-ins were started from this network; try again later')
      if (e.reason === 'connection_off') throw new SepareError(409, 'sso_not_ready', 'Enter the settings of your provider first', { details: { missing: ['provider'] }, hint: 'Organization settings › Single sign-on › Provider' })
      throw new SepareError(502, 'sso_provider_unavailable', reasonText(e.reason), { details: { reason: e.reason, ...(e.detail ? { providerError: e.detail } : {}) }, hint: 'Check the issuer address, and that this server can reach it' })
    }
  })
  o.post('/enable', async (c) => {
    const { user, org } = writer(c)
    const connection = settings.existing(app, org.id)
    await requireStepUp(c, app, h, user, await objectBody(h, c), { always: true })
    return view(c, org, settings.use(app, settings.existing(app, org.id) ?? connection, user))
  })
  // Off, deleted or without a domain, nothing requires single sign-on any more: people reach more than before. So a
  // suspended organization keeps only "disconnect a person" (whileReadOnly below).
  o.post('/disable', async (c) => {
    const { user, org } = writer(c)
    settings.existing(app, org.id)
    await requireStepUp(c, app, h, user, await objectBody(h, c))
    return view(c, org, settings.turnOff(app, settings.existing(app, org.id), user))
  })
  o.patch('/', async (c) => {
    const { user, org } = writer(c)
    const b = await objectBody(h, c)
    const before = settings.connectionFor(app, org.id)
    const patch = settings.readPatch(app, before, b)
    // How long a sign-in counts may be changed at once; who gets in, and how, asks for a confirmation.
    if (patch.changed.some((k) => k !== 'reauthDays')) await requireStepUp(c, app, h, user, b, { always: patch.changed.includes('required') || patch.changed.includes('emergency') })
    const now = settings.existing(app, org.id)
    settings.savePatch(app, now, settings.readPatch(app, now, b), user)
    return view(c, org)
  })
  o.delete('/', async (c) => {
    const { user, org } = writer(c)
    settings.existing(app, org.id)
    await requireStepUp(c, app, h, user, await objectBody(h, c), { always: true })
    settings.deleteConnection(app, settings.existing(app, org.id), user)
    return view(c, org)
  })
  o.post('/domains', async (c) => {
    const { user, org } = writer(c)
    const d = settings.addDomain(app, org.id, (await objectBody(h, c)).domain, user)
    return c.json({ domain: settings.domainView(d) }, 201)
  })
  o.post('/domains/:id/verify', async (c) => {
    const { user, org } = writer(c)
    const conn = settings.existing(app, org.id)
    await settings.verifyDomain(app, conn, settings.domainIn(app, conn, c.req.param('id')!), user)
    return view(c, org)
  })
  o.delete('/domains/:id', async (c) => {
    const { user, org } = writer(c)
    const conn = settings.existing(app, org.id)
    const d = settings.domainIn(app, conn, c.req.param('id')!)
    if (d.verifiedAt) await requireStepUp(c, app, h, user, await objectBody(h, c))
    settings.removeDomain(app, settings.existing(app, org.id), d, user)
    return view(c, org)
  })
  o.delete('/people/:uid', { whileReadOnly: true }, (c) => {
    const { user, org } = writer(c, 'removes')
    if (!settings.unlinkPerson(app, settings.existing(app, org.id), c.req.param('uid')!, user)) throw new SepareError(404, 'not_found', 'This person is not connected', { hint: 'GET /v1/organizations/<id>/sso/people lists who is' })
    return c.json({ ok: true })
  })

  // ------------------------------------------------------------------------------------------------ Server admin › Single sign-on
  const i = http.scope({ base: '/v1/instance/sso' })
  const admin = (c: Context<Env>) => { noStore(c); return h.instanceAdmin(c) }
  const byId = (c: Context<Env>): SsoConnection => {
    const conn = app.sso.byId(c.req.param('id')!)
    if (!conn) throw new SepareError(404, 'not_found', 'Connection not found', { hint: 'GET /v1/instance/sso lists them' })
    return conn
  }
  i.get('/', (c) => { admin(c); return c.json({ connections: settings.instanceView(app) }) })
  i.patch('/:id', async (c) => {
    const me = admin(c)
    const conn = byId(c)
    person(c)
    const b = await objectBody(h, c)
    if (b.reach !== undefined && b.reach !== 'organization' && b.reach !== 'server') throw new SepareError(422, 'invalid_sso_settings', 'reach is "organization" or "server"', { details: { field: 'reach' }, hint: 'server: a sign-in opens everything the person has on this server' })
    if (b.enabled !== undefined && b.enabled !== false) throw new SepareError(422, 'invalid_sso_settings', 'Only an administrator of the organization turns single sign-on on', { details: { field: 'enabled' }, hint: 'enabled: false turns it off from here' })
    if (b.required !== undefined && b.required !== false) throw new SepareError(422, 'invalid_sso_settings', 'Only an administrator of the organization requires single sign-on', { details: { field: 'required' }, hint: 'required: false lets members sign in the old way again' })
    await requireStepUp(c, app, h, me, b, { always: b.reach === 'server' })
    if (b.reach !== undefined) settings.setReach(app, conn, b.reach, me)
    if (b.required === false) settings.stopRequiring(app, conn, me, 'an instance admin changed it')
    if (b.enabled === false && conn.enabled) settings.turnOff(app, app.sso.byId(conn.id)!, me, 'instance')
    return c.json({ connections: settings.instanceView(app) })
  })
  i.post('/:id/domains/:did/confirm', async (c) => {
    const me = admin(c)
    const conn = byId(c)
    person(c)
    const d = settings.domainIn(app, conn, c.req.param('did')!)
    await requireStepUp(c, app, h, me, await objectBody(h, c), { always: true })
    settings.confirmDomain(app, conn, d, me)
    return c.json({ connections: settings.instanceView(app) })
  })
}
