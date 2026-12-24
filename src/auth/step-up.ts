// TES-537 (part B): one step-up confirmation ("Confirm it's you") for every sensitive change made
// in the Studio: a server backup restore and the download of an archive with the secret key, the backup settings and
// targets that decide where the secret key goes, two-factor setup, removal and new recovery codes, an email change,
// setting or changing a password (also anyone's in Server admin › Users, and an instance admin's reset links), a new instance
// admin (an account, an invitation or its new link, a promotion, re-enabling one), another account's address, reset link
// and two-factor reset, a new instance token and an instance-wide agent credential (TES-596), the server's email
// transport, the site address and the base domain, and turning password sign-in off. Routes call requireStepUp(); the
// Studio shows one dialog (StepUpDialog).
//
// A person confirms with one of:
//   1. the current password, when the account has one and password sign-in is on (with two-factor authentication on,
//      a code is asked too);
//   2. a current two-factor code (authenticator or recovery code), when the account has two-factor authentication.
//      Wrong codes count against their own allowance (limits.stepUpCode), never the sign-in one;
//   3. a confirmation link by email (POST /v1/auth/step-up/link): single use, 10 minutes, bound to this browser (the
//      nonce cookie STEP_UP_COOKIE, path /) and to this session. Opening it in the same browser (POST
//      /v1/auth/step-up/verify) confirms that session in that browser (the same nonce cookie) for STEP_UP_WINDOW_MS.
//      It needs an email transport that can send, and is unavailable for a day after the server's email transport
//      changed (src/email/instance.ts transportChangedWithin) and for changes of that transport itself (`noLink`);
//   4. a sign-in of the last RECENT_SIGN_IN_MS, for an account that has neither a usable password nor two-factor
//      authentication (`noRecent` routes, such as two-factor setup, take a link instead). TES-582: not an instance admin's
//      sign-in with an organization's provider. That provider speaks for its organization; what they could do with one
//      unconfirmed change (a password, a second factor, a token) is more than their session opens, so they get a link;
//   5. TES-693: a remembered confirmation ("Don't ask again for 1 hour on this device", src/auth/step-up-remember.ts):
//      after a password or two-factor code confirmation with the box ticked, the session itself stays confirmed for
//      Server admin › Sign-in methods › Sessions › stepUpMinutes. Routes that pass `always` never count it (StateOptions.always).
//
// Never: an API token, an agent credential or an MCP call (they hold no session), and never a session that sees
// Separe as another user. Routes that agents may use for their own reasons (the site address and the server's email
// with confirm: true, the sign-in methods under the lock-out guard) pass `agents: 'allow'`; the others refuse them.
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { App } from '../server/context.ts'
import type { Env, Helpers } from '../server/routes/shared.ts'
import type { User } from '../store/types.ts'
import type { SessionRow } from '../store/sqlite/admin-store.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { RECENT_SIGN_IN_MS } from '../identity/service.ts'
import { wizardStartedWithin } from '../setup/wizard.ts'
import { DEVICE_COOKIE, emailHash, hostOf, ipGroup, isToken, linkUrl, windowWait, consumeLink, passesNetworkLimit } from './magic-link.ts'
import { emailStatus, passwordSignInEnabled } from './sign-in-methods.ts'
import { stepUpEmail } from '../email/templates.ts'
import { mailbox } from '../email/mailer.ts'
import { transportChangedWithin } from '../email/instance.ts'
import { safeEqual } from './crypto.ts'
import { rememberMinutes, rememberedUntil, startRemembered } from './step-up-remember.ts' // TES-693
import { networkKey } from '../lib/rate-limit.ts' // TES-602
import { clientIp } from '../identity/request.ts'
import { cookieName } from './cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts

export const STEP_UP_LINK_TTL_MS = 10 * 60e3
/** How long a confirmation link keeps the session confirmed. */
export const STEP_UP_WINDOW_MS = 5 * 60e3
export const STEP_UP_COOKIE = 'separe_stepup'
/** The nonce cookie goes with every request of the Studio: a confirmation counts only in the browser that holds it. */
export const STEP_UP_COOKIE_PATH = '/'
/** Confirmation links per session (and per person a day). */
const SESSION_LIMITS = [{ limit: 3, windowMs: 10 * 60e3 }]
const USER_LIMITS = [{ limit: 10, windowMs: 24 * 3600e3 }]
/** The site address guard: the first-run wizard's site step needs no confirmation while the first admin is this young. */
export const WIZARD_REAUTH_GRACE_MS = 24 * 3600e3

/**
 * What the person can confirm with right now (GET /v1/auth/step-up). TES-693: `remembered` is the end of this session's
 * remembered confirmation when it counts for this change (null otherwise); `remember` is the choice the dialog offers
 * ({ minutes }), null when the instance admin turned it off, the change always asks, or the person has neither a
 * password nor two-factor authentication to start one with.
 */
export interface StepUpState {
  confirmed: boolean; until: string | null; recent: boolean; methods: { password: boolean; code: boolean; link: boolean }
  remembered: string | null; remember: { minutes: number } | null
  /** TES-582: the account has nothing to confirm with and gets nothing in the Studio: what to run on the server, in this order. Null otherwise. */
  recovery: string[] | null
}

/** A confirmation link used in this session and this browser (`nonce`, the cookie), if it still counts. */
function confirmedUntil(app: App, sessionHash: string, nonce: string | undefined, now = Date.now()): number | null {
  if (!isToken(nonce)) return null
  try {
    const r = app.admin.db.prepare("SELECT confirmed_at, nonce_hash FROM magic_links WHERE kind = 'step_up' AND session_hash = ? AND confirmed_at IS NOT NULL ORDER BY confirmed_at DESC LIMIT 1").get(sessionHash) as { confirmed_at: string; nonce_hash: string } | undefined
    if (!r || !safeEqual(r.nonce_hash, sha256(nonce))) return null
    const until = Date.parse(r.confirmed_at) + STEP_UP_WINDOW_MS
    return until > now ? until : null
  } catch { return null }
}

/** Can a confirmation link be sent right now? (An email transport that sends, and no change of it in the last day.) */
export const stepUpLinkAvailable = (app: App) => !emailStatus(app).problem && !transportChangedWithin(app)

export interface StateOptions {
  noLink?: boolean; noRecent?: boolean
  /**
   * TES-693: a change that always asks: a remembered confirmation does not count, and none is offered. These hand over
   * the account or the whole server for longer than the session lasts: your own password, two-factor authentication and
   * address, the sign-in methods, another account's address, password, reset link or two-factor reset, instance admin
   * rights, an instance token or an instance-wide agent credential or OAuth app, the server's secret key leaving the
   * server, and raising the remembered confirmation's own length. A stolen session with a running window must not turn
   * into lasting access. (Turning two-factor authentication off and new recovery codes take a code anyway: codeOnly.)
   */
  always?: boolean
}

/** What a confirmation needs to know of the session: who made it counts (TES-582), so every caller hands it over. */
export type ConfirmSession = Pick<SessionRow, 'idHash' | 'createdAt' | 'sso'>
/** May a recent sign-in confirm for this account and session (nothing else to confirm with, and not by a provider for an instance admin)? */
const recentCounts = (app: App, user: User, session: ConfirmSession | undefined, methods: { password: boolean; code: boolean }, o: StateOptions) =>
  !o.noRecent && !!session && !methods.password && !methods.code && !(session.sso && app.admin.userById(user.id)?.isInstanceAdmin)

/**
 * The way out for an account without a password and a second factor, on a server that cannot send a link, whose sign-in
 * does not confirm either (an instance admin of single sign-on). Setting a password asks for the same confirmation, so
 * the Studio has none.
 */
const recoveryOf = (app: App, user: User): string[] => [...(passwordSignInEnabled(app) ? [] : ['separe-server instance on password']), `separe-server users reset-link ${user.email}`]

export function stepUpState(app: App, user: User, session: ConfirmSession | undefined, nonce?: string, o: StateOptions = {}): StepUpState {
  // TES-537 (second review): a stored password does not confirm while password sign-in is off.
  const methods = { password: !!app.admin.userByEmail(user.email)?.passwordHash && passwordSignInEnabled(app), code: app.identity.twoFactorEnabled(user.id), link: !o.noLink && !!session && stepUpLinkAvailable(app) }
  const linked = session && !o.noLink ? confirmedUntil(app, session.idHash, nonce) : null
  // A recent sign-in confirms an account that has nothing else to confirm with (no usable password, no two-factor code).
  const recentUntil = recentCounts(app, user, session, methods, o) ? Date.parse(session!.createdAt) + RECENT_SIGN_IN_MS : 0
  const recent = recentUntil > Date.now()
  // TES-693: a remembered confirmation of this session, unless the change always asks. Only a password or a code starts one.
  const remembered = session && !o.always ? rememberedUntil(app, session.idHash) : null
  const minutes = session && !o.always && (methods.password || methods.code) ? rememberMinutes(app) : 0
  // `until` names what confirms it: a link first, then a recent sign-in, then the remembered window.
  const until = linked ?? (recent ? recentUntil : null) ?? remembered ?? 0
  return {
    confirmed: until > 0, until: until ? new Date(until).toISOString() : null, recent, methods,
    remembered: remembered ? new Date(remembered).toISOString() : null, remember: minutes ? { minutes } : null,
    recovery: until || methods.password || methods.code || recentCounts(app, user, session, methods, { ...o, noRecent: false }) || stepUpLinkAvailable(app) ? null : recoveryOf(app, user),
  }
}

/** 403 for a caller that never passes step-up. */
const peopleOnly = () => new SepareError(403, 'step_up_people_only', 'This change needs a person signed in to the Studio who confirms it', {
  hint: 'Make the change in the Studio. API tokens, agents and MCP calls cannot confirm a change (the CLI on the server needs no confirmation)' })

export interface StepUpOptions extends StateOptions {
  /** In-process calls of agents (MCP) skip the confirmation on this route (they hold no session to confirm). Default: refuse. */
  agents?: 'allow' | 'refuse'
  /** The first-run wizard's site step (no confirmation for a day after the first admin was created). */
  wizard?: boolean
  /** A hint for when the person has nothing to confirm with. */
  hint?: string
  /**
   * Only a two-factor code confirms (turning two-factor authentication off: any code; new recovery codes: an
   * authenticator code). A confirmed or recent session does not, nor does a password.
   */
  codeOnly?: 'any' | 'totp'
}

/**
 * Require a step-up confirmation for a sensitive change. `b` is the request body: { currentPassword?, code?,
 * recoveryCode? }. Throws 403 reauth_required (details: the methods that apply), invalid_credentials or invalid_code.
 */
export async function requireStepUp(c: Context<Env>, app: App, h: Helpers, me: User, b: Record<string, unknown>, o: StepUpOptions = {}): Promise<void> {
  const p = c.get('principal')
  if (c.get('internal')) { if (o.agents === 'allow') return; throw peopleOnly() }
  // TES-493: never the password, codes or links of the person an admin sees as.
  if (p.kind === 'user' && p.seeAs) throw new SepareError(403, 'see_as_account_protected', 'This change needs a confirmation, which is not possible while you see Separe as another user', { hint: 'Exit "See as" and make the change as yourself' })
  const session = c.get('session')
  if (p.kind !== 'user' || !session || p.agent) throw peopleOnly()
  if (o.wizard && wizardStartedWithin(app, WIZARD_REAUTH_GRACE_MS)) return
  const id = app.identity
  const state = stepUpState(app, me, session, getCookie(c, cookieName(c, STEP_UP_COOKIE)), o)
  const code = typeof b.code === 'string' ? b.code.replace(/\s/g, '') : ''
  const recovery = typeof b.recoveryCode === 'string' ? b.recoveryCode.trim() : ''
  const factorOf = () => (/^\d{6}$/.test(code) ? { code } : { recoveryCode: recovery || code })
  const checkCode = () => { const ok = id.verifySecondFactor(me.id, factorOf(), { limiter: 'step_up' }); if (!ok) throw badCode(); return ok }
  if (o.codeOnly) {
    if (!code && !recovery) throw new SepareError(400, 'invalid_code', o.codeOnly === 'totp' ? 'Enter the current code from your authenticator app' : 'Enter a code from your authenticator app or a recovery code', { hint: 'Send code (six digits) or recoveryCode' })
    if (o.codeOnly === 'totp' && !/^\d{6}$/.test(code)) throw new SepareError(400, 'invalid_code', 'Enter the current code from your authenticator app', { hint: 'New recovery codes need an authenticator code, not a recovery code' })
    if (!id.verifySecondFactor(me.id, factorOf(), { limiter: 'step_up', quiet: o.codeOnly === 'any' })) throw new SepareError(400, 'invalid_code', 'That code is not valid', { hint: 'Enter the current code from your authenticator app (each code works once)' })
    return
  }
  const password = typeof b.currentPassword === 'string' ? b.currentPassword : ''
  // A confirmed or recent session needs nothing more; a password or code that is sent is still checked (a wrong one fails).
  if (state.confirmed) {
    if (password && state.methods.password) await checkPassword(app, me, password, c)
    if ((code || recovery) && state.methods.code) checkCode()
    return
  }
  // A code: an authenticator code, or (not six digits) a recovery code. With two-factor authentication on it is enough.
  if (state.methods.code && (code || recovery)) {
    if (password && state.methods.password) await checkPassword(app, me, password, c)
    checkCode()
    return
  }
  if (password && state.methods.password && !state.methods.code) { await checkPassword(app, me, password, c); return }
  const again = recentCounts(app, me, session, state.methods, o)
  const ways = [state.methods.code && 'send code (an authenticator or recovery code)', state.methods.password && !state.methods.code && 'send currentPassword',
    state.methods.link && 'or confirm by email (POST /v1/auth/step-up/link, then open the link in this browser)'].filter(Boolean)
  throw new SepareError(403, 'reauth_required', state.methods.code ? 'Confirm this change with a two-factor code' : state.methods.password ? 'Confirm this change with your password' : state.methods.link ? 'Confirm this change with a link sent to your email address' : again ? 'Confirm this change: sign in again first' : 'This change needs a confirmation that is not possible right now', {
    details: { ...state.methods, recentSignIn: again, password: state.methods.password, twoFactor: state.methods.code, always: !!o.always },
    hint: state.recovery ? `Nothing in the Studio can confirm it for this account. On the server, run ${state.recovery.join(', then ')}. Open the link it prints, choose a password, sign in with it and make the change again`
      : o.hint ?? `${ways.length ? `${ways.join(', ')}. ` : again ? '' : 'Set a password or two-factor authentication first (Account › Security), then confirm with it. '}${again ? 'Or sign in again: a sign-in of the last 10 minutes also confirms. ' : ''}${o.noLink ? 'A confirmation link does not confirm this change. ' : ''}${o.always ? 'This change always asks, also while "Don\'t ask again" is on for this session. ' : ''}Agents and the CLI on the server do not confirm` })
}

/**
 * TES-693: POST /v1/auth/step-up/remember. Confirm with the password or a two-factor code (never a link, a recent
 * sign-in or a running window, so a window never extends itself) and remember it for this session. Returns the state.
 */
export async function rememberStepUp(c: Context<Env>, app: App, h: Helpers, me: User, session: ConfirmSession, b: Record<string, unknown>): Promise<StepUpState> {
  const minutes = rememberMinutes(app)
  if (!minutes) throw new SepareError(409, 'step_up_remember_off', 'This server does not remember confirmations', { hint: 'Confirm each change. An instance admin turns the choice on in Server admin › Sign-in methods › Sessions (stepUpMinutes)' })
  const before = stepUpState(app, me, session, undefined, { always: true, noLink: true, noRecent: true })
  if (!before.methods.password && !before.methods.code) {
    throw new SepareError(409, 'step_up_remember_unavailable', 'Only a password or a two-factor code starts a remembered confirmation', { hint: 'Set a password or two-factor authentication in Account › Security, or confirm each change with a link' })
  }
  const sent = (typeof b.code === 'string' && b.code.trim()) || (typeof b.recoveryCode === 'string' && b.recoveryCode.trim()) ? 'code' : 'password'
  await requireStepUp(c, app, h, me, b, { always: true, noLink: true, noRecent: true })
  startRemembered(app, me, session.idHash, sent)
  return stepUpState(app, me, session, getCookie(c, cookieName(c, STEP_UP_COOKIE)))
}

const badCode = () => new SepareError(403, 'invalid_code', 'That two-factor code is not valid; nothing changed', { hint: 'Enter the current code from your authenticator app (each code works once), or a recovery code' })

async function checkPassword(app: App, me: User, password: string, c: Context<Env>) {
  const key = networkKey(clientIp(c))
  const trusted = passesNetworkLimit(app, key, me.email, getCookie(c, cookieName(c, DEVICE_COOKIE)), me.id) // TES-602 (review)
  try { await app.identity.reauth(me, password, { key, trusted }) } catch (e) {
    if ((e as SepareError).code === 'invalid_credentials') throw new SepareError(403, 'invalid_credentials', 'The password is wrong; nothing changed', { hint: 'Enter the password you sign in with. After 10 wrong attempts, wait 15 minutes' })
    throw e
  }
}

// ------------------------------------------------------------------------------------------------ confirmation links
export const invalidStepUp = () => new SepareError(400, 'step_up_link_invalid', 'This confirmation link is invalid, has expired or was used already', { hint: 'Ask for a new link in the dialog (POST /v1/auth/step-up/link). A link works once, for 10 minutes' })
export const otherSession = () => new SepareError(403, 'step_up_other_session', 'This confirmation link was asked for in another browser or session', { hint: 'Open it in the browser and session where you asked for it, or ask for a new link here' })

/** Send a confirmation link for `session` (rate limited per session and per person). */
export function requestStepUpLink(app: App, me: User, session: { idHash: string }, r: { ip: string; nonce: string; action: string }): void {
  const problem = emailStatus(app).problem
  if (problem) throw new SepareError(503, 'step_up_link_unavailable', 'This server cannot send email right now', { details: { reason: problem.code }, hint: 'Confirm with your password or a two-factor code instead' })
  if (transportChangedWithin(app)) throw new SepareError(503, 'step_up_link_unavailable', 'Confirmation links are paused for a day after the server\'s email settings changed', { details: { reason: 'transport_changed' },
    hint: 'Confirm with your password or a two-factor code. A link sent through a transport that changed minutes ago could reach whoever changed it' })
  const now = Date.now()
  const wait = Math.max(windowWait(app, "kind = 'step_up' AND session_hash = ?", [session.idHash], SESSION_LIMITS, now), windowWait(app, "kind = 'step_up' AND user_id = ?", [me.id], USER_LIMITS, now))
  if (wait) throw new SepareError(429, 'rate_limited', 'Too many confirmation links; try again later', { details: { retryAfter: wait }, headers: { 'Retry-After': String(wait) }, hint: 'Use the last link you got: it works for 10 minutes' })
  const ticket = randomSecret(32)
  app.admin.db.prepare('INSERT INTO magic_links (id, kind, address_hash, email_hash, ip_hash, user_id, session_hash, token_hash, nonce_hash, remember, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(newId('mgl'), 'step_up', sha256(`address|${mailbox(me.email)}`), emailHash(me.email), sha256(`ip|${ipGroup(r.ip)}`), me.id, session.idHash, sha256(ticket), sha256(r.nonce), 0, new Date(now).toISOString(), new Date(now + STEP_UP_LINK_TTL_MS).toISOString())
  app.activity.record({ action: 'auth.step_up_link_sent', actor: { kind: 'user', id: me.id, label: me.email }, target: { type: 'user', id: me.id }, details: { action: r.action } })
  void app.identity.mailer.send(stepUpEmail({ to: me.email, url: linkUrl(app.config.publicUrl, ticket, 'step-up'), expiresInMs: STEP_UP_LINK_TTL_MS, host: hostOf(app), action: r.action, details: app.identity.details({ to: me.email, by: me.email, request: true }) }), { source: 'account', sensitive: true })
    .catch((e) => console.error('[separe] step-up link: send', (e as Error).message))
}

/** Use a confirmation link in this browser and session: the session is confirmed (in this browser) for STEP_UP_WINDOW_MS. */
export function useStepUpLink(app: App, ticket: unknown, nonce: string | undefined, session: ConfirmSession, me: User): StepUpState {
  const { row, user } = consumeLink(app, 'step_up', ticket, nonce, { sessionHash: session.idHash, invalid: invalidStepUp, other: otherSession })
  if (user.id !== me.id) throw otherSession()
  app.admin.db.prepare('UPDATE magic_links SET confirmed_at = ? WHERE id = ?').run(nowIso(), row.id)
  return stepUpState(app, me, session, nonce)
}
