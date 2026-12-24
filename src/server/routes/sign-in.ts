// TES-537: sign-in methods and the magic link.
//
//   POST  /v1/auth/magic-link              ask for a sign-in link (public, people only; 403 magic_link_disabled while it is off)
//   POST  /v1/auth/magic-link/verify       use it: a session, or the two-factor step (POST /v1/auth/login/2fa)
//   GET   /v1/instance/sign-in-methods     the methods, their state and what turning password sign-in off needs
//   PATCH /v1/instance/sign-in-methods     { methods: { password?, magic_link? }, dryRun? } under the lock-out guard
//
// The logic is in src/auth/magic-link.ts and src/auth/sign-in-methods.ts. MCP: get_settings / update_settings
// { scope: "instance", section: "signin" } (these routes). Recovery on the server: separe-server instance on password.
import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { SepareError } from '../../lib/errors.ts'
import { clientIp } from '../../identity/request.ts'
import { networkKey } from '../../lib/rate-limit.ts' // TES-598: IPv6 by /64
import { deviceOf } from '../../identity/device.ts'
import { DEVICE_COOKIE, MAGIC_LINK_TTL_MS, NONCE_COOKIE, NONCE_PATH, isToken, newNonce, requestMagicLink, useMagicLink } from '../../auth/magic-link.ts'
import { assertSignInChange, checkMethodChanges, emailStatus, magicLinkDisabled, magicLinkEnabled, passwordSignInEnabled, setSignInMethods, signInMethodsView, signInStatus } from '../../auth/sign-in-methods.ts'
import { rememberOf, signInContext, startSession, tooMany } from './auth.ts'
import { STEP_UP_COOKIE, STEP_UP_COOKIE_PATH, STEP_UP_LINK_TTL_MS, STEP_UP_WINDOW_MS, rememberStepUp, requestStepUpLink, requireStepUp, stepUpState, useStepUpLink } from '../../auth/step-up.ts'
import { endRemembered } from '../../auth/step-up-remember.ts' // TES-693
import { cookieName } from '../../auth/cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts

/** The actions a confirmation email may name (the Studio sends the key; anything else is "a sensitive change"). */
const STEP_UP_ACTIONS: Record<string, string> = {
  restore: 'restore a server backup', download: 'download a server backup with the secret key', 'two-factor': 'change two-factor authentication',
  email: 'change your email address', password: 'set your password', 'site-address': 'change the site address', 'sign-in-methods': 'turn password sign-in off',
  backups: 'change where server backups and the secret key go', 'server-email': 'change the server\'s email settings',
  database: 'run heavy database maintenance (full vacuum, rebuilding indexes)', // TES-460
  'instance-admin': 'give someone instance admin rights or change another person\'s sign-in', 'instance-token': 'create an instance token', 'agent-access': 'give an agent instance-wide access', 'admin-token': 'create a token that can administer', 'admin-role': 'give a role that administers', // TES-596
  sessions: 'make "Don\'t ask again" last longer', // TES-693
  'server-update': 'update this server to a new Separe version', // TES-775
  sso: 'change single sign-on', // TES-582
  'allowed-addresses': 'change which addresses people can use this server from', // TES-993
}

/** "Firefox on macOS" for the email, or null when the user agent says nothing useful. */
function deviceLabel(ua: string | undefined): string | null {
  const d = deviceOf(ua)
  if (d.type === 'unknown' || d.type === 'script') return null
  return d.os ? `${d.browser} on ${d.os}` : d.browser
}

export function registerSignIn(http: Http, app: App, h: Helpers) {
  const id = app.identity
  /** People in a browser only: never an API token, an agent credential or an in-process (MCP) call. */
  const peopleOnly = (c: Context<Env>) => {
    const p = c.get('principal')
    if (c.get('internal') || (p.kind !== 'anonymous' && !c.get('session'))) {
      throw new SepareError(403, 'people_only', 'Sign-in links are for people in a browser', { hint: 'Agents connect with OAuth or a token (MCP); they never ask for or use a sign-in link' })
    }
  }

  http.post('/v1/auth/magic-link', async (c) => {
    peopleOnly(c)
    c.header('Cache-Control', 'private, no-store')
    if (!magicLinkEnabled(app)) throw magicLinkDisabled()
    const b = await h.body(c)
    const remember = rememberOf(b.remember)
    const problem = emailStatus(app).problem
    if (problem) {
      throw new SepareError(503, 'magic_link_unavailable', 'This server cannot send sign-in links right now', { details: { reason: problem.code },
        hint: passwordSignInEnabled(app) ? 'Sign in with your email and password' : signInStatus(app).recovery?.hint ?? 'Ask an administrator' })
    }
    const cookie = getCookie(c, cookieName(c, NONCE_COOKIE))
    const nonce = isToken(cookie) ? cookie : newNonce() // one nonce per browser: every link asked for here works here
    const p = c.get('principal')
    requestMagicLink(app, { email: b.email, ip: clientIp(c), nonce, remember, device: deviceLabel(c.req.header('user-agent')), actor: p.kind === 'user' ? p.user : null, known: getCookie(c, cookieName(c, DEVICE_COOKIE)) })
    setCookie(c, cookieName(c, NONCE_COOKIE), nonce, { httpOnly: true, sameSite: 'Strict', path: NONCE_PATH, secure: app.config.publicUrl.startsWith('https'), maxAge: MAGIC_LINK_TTL_MS / 1000 })
    return c.json({ ok: true, expiresInMinutes: MAGIC_LINK_TTL_MS / 60e3,
      message: 'If an account exists for that address, we sent it a sign-in link. Open it in this browser within 15 minutes.' })
  })

  http.post('/v1/auth/magic-link/verify', async (c) => {
    peopleOnly(c)
    c.header('Cache-Control', 'private, no-store')
    if (!magicLinkEnabled(app)) throw magicLinkDisabled()
    if (!id.limits.ticket.take(`magic|${networkKey(clientIp(c))}`).ok) {
      app.activity.attempt({ action: 'auth.login_failed', result: 'rate_limited', method: 'magic_link' }) // TES-767
      throw tooMany(c, 900, 'Too many attempts; try again later')
    }
    const b = await h.body(c)
    // "Remember me" is chosen when the link is asked for; this step may confirm it again (never turn it on alone).
    const confirm = b.remember === undefined ? undefined : rememberOf(b.remember)
    let named = false
    let r: ReturnType<typeof useMagicLink>
    try {
      r = useMagicLink(app, b.ticket, getCookie(c, cookieName(c, NONCE_COOKIE)), (f) => {
        named = true
        const u = app.admin.userById(f.userId)
        if (u) app.activity.record({ action: 'auth.login_failed', actor: { kind: 'anonymous', id: null, label: null }, target: { type: 'user', id: u.id },
          details: { email: u.email, reason: f.reason, method: 'magic_link', ...signInContext(c) } })
      })
    } catch (e) {
      // TES-767: a link that names nobody (unknown, mistyped) is in the security log only.
      if (!named && e instanceof SepareError && e.code === 'magic_link_invalid') app.activity.attempt({ action: 'auth.login_failed', result: 'link_invalid', method: 'magic_link' })
      throw e
    }
    const remember = r.remember && confirm !== false
    deleteCookie(c, cookieName(c, NONCE_COOKIE), { path: NONCE_PATH })
    const { user } = r
    if (id.twoFactorEnabled(user.id)) {
      return c.json({ twoFactorRequired: true, challenge: id.createChallenge(user.id, { remember, via: 'magic_link' }), methods: ['totp', 'recovery'] })
    }
    const s = startSession(app, h, c, user, 'magic_link', remember)
    return c.json({ user, csrfToken: s.csrf })
  })

  // ---------------------------------------------------------------- step-up confirmation (src/auth/step-up.ts)
  /** A person signed in to the Studio (never a token, an agent or MCP; never while seeing as someone else). */
  const person = (c: Context<Env>) => {
    const p = c.get('principal')
    const session = c.get('session')
    if (p.kind === 'anonymous' && !c.get('internal')) throw new SepareError(401, 'unauthorized', 'Sign in first', { hint: 'Confirming a change is for a person signed in to the Studio' })
    if (c.get('internal') || p.kind !== 'user' || !session || p.agent) {
      throw new SepareError(403, 'step_up_people_only', 'Confirming a change is for a person signed in to the Studio', { hint: 'API tokens, agents and MCP calls never confirm a change' })
    }
    if (p.seeAs) throw new SepareError(403, 'see_as_account_protected', 'Confirming a change is not possible while you see Separe as another user', { hint: 'Exit "See as" first' })
    return { user: p.user, session }
  }
  http.get('/v1/auth/step-up', (c) => {
    const { user, session } = person(c)
    c.header('Cache-Control', 'private, no-store')
    // ?noLink=1 / ?noRecent=1: the methods of a change that takes no link (the server's email) or no recent sign-in (two-factor setup).
    // ?always=1 (TES-693): a change that always asks (a remembered confirmation neither counts nor is offered).
    return c.json(stepUpState(app, user, session, getCookie(c, cookieName(c, STEP_UP_COOKIE)), { noLink: c.req.query('noLink') === '1', noRecent: c.req.query('noRecent') === '1', always: c.req.query('always') === '1' }))
  })
  // TES-693: "Don't ask again for 1 hour on this device": confirm with the password or a code and remember it for this
  // session (src/auth/step-up-remember.ts); "Ask me again" ends it.
  http.post('/v1/auth/step-up/remember', async (c) => {
    const { user, session } = person(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await rememberStepUp(c, app, h, user, session, await h.body(c)))
  })
  http.delete('/v1/auth/step-up/remember', (c) => {
    const { user, session } = person(c)
    c.header('Cache-Control', 'private, no-store')
    endRemembered(app, user, 'asked', { sessionHash: session.idHash })
    return c.json(stepUpState(app, user, session, getCookie(c, cookieName(c, STEP_UP_COOKIE))))
  })
  http.post('/v1/auth/step-up/link', async (c) => {
    const { user, session } = person(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await h.body(c)
    const action = STEP_UP_ACTIONS[String(b.action ?? '')] ?? 'a sensitive change'
    const cookie = getCookie(c, cookieName(c, STEP_UP_COOKIE))
    const nonce = isToken(cookie) ? cookie : newNonce()
    requestStepUpLink(app, user, session, { ip: clientIp(c), nonce, action })
    setCookie(c, cookieName(c, STEP_UP_COOKIE), nonce, { httpOnly: true, sameSite: 'Strict', path: STEP_UP_COOKIE_PATH, secure: app.config.publicUrl.startsWith('https'), maxAge: (STEP_UP_LINK_TTL_MS + STEP_UP_WINDOW_MS) / 1000 }) // the link, then its confirmation
    return c.json({ ok: true, expiresInMinutes: STEP_UP_LINK_TTL_MS / 60e3, message: `We sent a confirmation link to ${user.email}. Open it in this browser.` })
  })
  http.post('/v1/auth/step-up/verify', async (c) => {
    const { user, session } = person(c)
    c.header('Cache-Control', 'private, no-store')
    if (!id.limits.ticket.take(`step-up|${networkKey(clientIp(c))}`).ok) throw tooMany(c, 900, 'Too many attempts; try again later')
    const b = await h.body(c)
    const state = useStepUpLink(app, b.ticket, getCookie(c, cookieName(c, STEP_UP_COOKIE)), session, user)
    app.activity.record({ action: 'auth.step_up', actor: { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { method: 'link' } })
    return c.json(state)
  })

  // ---------------------------------------------------------------- Server admin › Sign-in methods
  http.get('/v1/instance/sign-in-methods', (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(signInMethodsView(app, me))
  })
  http.patch('/v1/instance/sign-in-methods', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await h.body(c)
    const changes = checkMethodChanges(b.methods)
    const dryRun = b.dryRun === true || c.req.query('dryRun') === 'true'
    // TES-537 (part B): a person confirms turning password sign-in off (agents act under the guard and confirm: true).
    if (!dryRun && changes.password === false && passwordSignInEnabled(app)) { assertSignInChange(app, changes, me); await requireStepUp(c, app, h, me, b, { agents: 'allow', always: true }) } // the checks first, then the confirmation (TES-693: always asks)
    const changed = setSignInMethods(app, changes, { actor: me, by: me.id, dryRun })
    if (!dryRun && Object.keys(changed).length) {
      app.activity.record({ action: 'instance.sign_in_methods_updated', actor: c.get('principal'), target: { type: 'instance', id: 'sign-in-methods' }, details: { changes: changed } })
    }
    return c.json({ ...signInMethodsView(app, me), changed, ...(dryRun ? { dryRun: true } : {}) })
  })
}
