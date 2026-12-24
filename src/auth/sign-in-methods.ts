// TES-537: the ways people sign in to this server (Server admin › Sign-in methods; GET|PATCH /v1/instance/sign-in-methods;
// MCP get_settings / update_settings { scope: "instance", section: "signin" }; `separe-server instance on|off <method>` on the server).
//
// A registry like an auth provider list: each method has an id, a title, a description, the settings it takes and a
// "ready?" check. A new provider (Google, GitHub, OIDC) is one more entry in METHODS, with its settings stored under
// `instance.signIn.<id>` (credentials sealed like Server admin › Email's). Only methods that are built are listed.
//
//   password     email and password. Stored as `instance.signIn` = { password: false } while it is off (absent: on).
//                Off keeps every stored password (unusable for signing in, password resets refused); turning it on
//                again makes them work as before. Passwords still confirm sensitive changes (re-authentication).
//   magic_link   a sign-in link by email (src/auth/magic-link.ts). Stored as `instance.signIn` = { magic_link: true }
//                while it is on (absent: off). This registry is its one write path (TES-687, TES-888);
//                `separe-server instance on|off magic_link` comes here.
//
// The lock-out guard (assertSignInChange) runs on every write that could leave nobody able to sign in: this page, its
// MCP section and `separe-server instance on|off <method>` (setSignInMethods); Server admin › Email has its own (src/server/routes/email.ts). Password sign-in can only be turned
// off while the magic link is on, email leaves the server through a transport that delivers, a test email was sent
// successfully after the last change to Server admin › Email, and the instance admin making the change has a verified address
// (`users.email_verified_at`: they used an emailed link). The way back is always on the server:
//   separe-server instance on password
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { deliversVia } from '../email/mailer.ts'
import { META_KEY as EMAIL_KEY } from '../email/instance.ts'

export const SIGN_IN_KEY = 'instance.signIn'
export const METHOD_IDS = ['password', 'magic_link'] as const
export type MethodId = (typeof METHOD_IDS)[number]
export const isMethodId = (v: unknown): v is MethodId => typeof v === 'string' && (METHOD_IDS as readonly string[]).includes(v)

/** The command that turns password sign-in back on, run on the server (docs/guides/sign-in-methods.md#recovery). */
export const RECOVERY_COMMAND = 'separe-server instance on password'

export interface Problem { code: string; message: string; hint: string }

/** One sign-in method of the registry. */
export interface SignInMethodDef {
  id: MethodId
  title: string
  description: string
  /** password, email_link; later oauth and oidc. */
  kind: 'password' | 'email_link'
  /** Settings the method takes (client ids, secrets): none for the built-in methods yet. */
  settings: readonly { key: string; title: string; secret?: boolean }[]
  enabled(app: App): boolean
  /** Why it cannot be used right now (not configured, no email transport), or null when it can. */
  problem(app: App): Problem | null
}

interface Stored { password?: boolean; magic_link?: boolean; updatedAt?: string; updatedBy?: string | null }
const readStored = (app: App): Stored => { const v = app.admin.settings.get(SIGN_IN_KEY); return isObj(v) ? v as Stored : {} }

/** Is email and password sign-in on? (Default on.) */
export const passwordSignInEnabled = (app: App): boolean => readStored(app).password !== false
/** TES-888: is sign-in by email link on? (Default off.) */
export const magicLinkEnabled = (app: App): boolean => readStored(app).magic_link === true

/** 403 magic_link_disabled: requesting or using a sign-in link while the magic link is off. */
export const magicLinkDisabled = (): SepareError => new SepareError(403, 'magic_link_disabled', 'Sign-in links are off on this server', {
  hint: 'Sign in with your email and password. An instance admin turns sign-in links on in Server admin › Sign-in methods (PATCH /v1/instance/sign-in-methods { "methods": { "magic_link": true } }; MCP update_settings { scope: "instance", section: "signin" })',
})

/** The instance email transport as the magic link sees it. */
export function emailStatus(app: App) {
  const mailer = app.identity.mailer
  const t = mailer.transport
  const name = t.name
  const broken = (t as { error?: { message?: string; hint?: string } }).error // a stored setting that cannot be used (src/email/instance.ts)
  const problem: Problem | null = broken
    ? { code: 'email_not_configured', message: `The email transport cannot be used: ${broken.message ?? 'its settings are incomplete'}`, hint: broken.hint ?? 'Check the settings in Server admin › Email' }
    : name === 'log'
      ? { code: 'email_not_configured', message: 'This server has no email transport: emails are only printed to the server log', hint: 'Set up SMTP or an email provider in Server admin › Email, then send a test email' }
      : null
  const last = lastInstanceAttempt(app)
  return { transport: name, delivers: deliversVia(name), problem, failing: !!last && !last.ok, lastAttemptAt: last?.at ?? null }
}

/**
 * The newest attempt of the server's own mail (account emails and server notices; never organization mail or test
 * emails, which may go through other or unsaved transports): did it go out? Null when none was tried.
 */
function lastInstanceAttempt(app: App): { ok: boolean; at: string } | null {
  try {
    const r = app.admin.db.prepare(`SELECT status, error, created_at FROM email_messages WHERE project_id IS NULL AND organization_id IS NULL AND source <> 'test' AND attempts > 0 ORDER BY created_at DESC LIMIT 1`).get() as { status: string; error: string | null; created_at: string } | undefined
    if (!r) return null
    return { ok: (r.status === 'sent' || r.status === 'captured') && !r.error, at: r.created_at }
  } catch { return null } // no email tables
}

// ------------------------------------------------------------------------------------------------ the delivered test
/** TES-537 (review): the last successful test email of the saved instance transport (Server admin › Email). */
export const EMAIL_TEST_KEY = 'instance.email.test'
interface EmailTest { messageId: string | null; provider: string; at: string; settingsVersion: string | null }
const settingsVersion = (app: App): string | null => { const v = app.admin.settings.get<{ updatedAt?: string }>(EMAIL_KEY); return v ? String(v.updatedAt ?? '') : null }
/**
 * Note a test email that went out through the saved instance transport to an instance admin's own address (never a dry
 * run, never an organization's).
 * A later change to Server admin › Email (a new `updatedAt`) or another transport makes it stale.
 */
export function noteInstanceTest(app: App, messageId: string | null, to: unknown) {
  const provider = app.identity.mailer.transport.name
  if (!deliversVia(provider)) return
  // TES-537 (second review): only a test to an instance admin's own address shows the mail reaches the people who need it.
  const address = String(to ?? '').trim().toLowerCase()
  if (!app.admin.listUsers().some((u) => u.isInstanceAdmin && u.status === 'active' && u.email === address)) return
  app.admin.settings.set(EMAIL_TEST_KEY, { messageId, provider, at: nowIso(), settingsVersion: settingsVersion(app) } satisfies EmailTest)
}
function testEmailDelivered(app: App): boolean {
  const t = app.admin.settings.get<EmailTest>(EMAIL_TEST_KEY)
  return !!t && isObj(t) && t.settingsVersion === settingsVersion(app) && t.provider === app.identity.mailer.transport.name && deliversVia(t.provider)
}

export const METHODS: readonly SignInMethodDef[] = [
  {
    id: 'password', kind: 'password', title: 'Email and password', settings: [],
    description: 'People sign in with their email address and a password, with two-factor authentication when they turn it on. Forgot password sends a reset link.',
    enabled: passwordSignInEnabled,
    problem: () => null,
  },
  {
    id: 'magic_link', kind: 'email_link', title: 'Magic link', settings: [],
    description: 'People enter their email address and get a sign-in link: single use, valid for 15 minutes and only in the browser that asked for it. Two-factor authentication is still asked when the account has it, and invitations can be accepted without choosing a password.',
    enabled: magicLinkEnabled,
    problem: (app) => emailStatus(app).problem,
  },
]
export const methodDef = (id: MethodId) => METHODS.find((m) => m.id === id)!

/** Can the sign-in screen offer a sign-in link right now? (It is on and the server can send email.) */
export const magicLinkUsable = (app: App): boolean => magicLinkEnabled(app) && !emailStatus(app).problem

// ------------------------------------------------------------------------------------------------ the lock-out guard

export interface Check { id: 'magic_link' | 'transport' | 'test_email' | 'verified_address'; ok: boolean; title: string; hint: string }

/**
 * What must hold before password sign-in may be off. `actor`: the instance admin making the change (their address must
 * be verified); null on the server's CLI, where at least one active instance admin needs a verified address instead.
 * `magicLinkOn` is the state after the change.
 */
export function passwordOffChecks(app: App, actor: User | null, magicLinkOn = magicLinkEnabled(app)): Check[] {
  const email = emailStatus(app)
  const me = actor ? app.admin.userById(actor.id) : null
  const verifiedAdmin = actor ? !!me?.emailVerifiedAt
    : app.admin.listUsers().some((u) => u.isInstanceAdmin && u.status === 'active' && !!u.emailVerifiedAt)
  return [
    // TES-820: on is not enough while email cannot leave the server: the method's own chip says "Cannot be used" then.
    { id: 'magic_link', ok: magicLinkOn && !email.problem, title: 'Magic link can be used',
      hint: !magicLinkOn ? 'Turn the magic link on first (in the same change, or before)' : 'It is on, but it sends its links by email, which cannot leave the server yet (see the next step)' },
    { id: 'transport', ok: email.delivers && !email.problem, title: 'Email leaves the server',
      hint: email.problem ? `${email.problem.message}. ${email.problem.hint}` : 'The dev inbox keeps mail on this server. Set up SMTP or an email provider in Server admin › Email' },
    { id: 'test_email', ok: testEmailDelivered(app), title: 'A test email was delivered', hint: 'Send a test email to an instance admin\'s own address in Server admin › Email (POST /v1/instance/email/test) after the last change to the email settings, and check that it arrived' },
    { id: 'verified_address', ok: verifiedAdmin, title: actor ? 'Your address is verified' : 'An instance admin has a verified address',
      hint: actor ? `Sign in once with a sign-in link sent to ${me?.email ?? 'your address'} (Send me a sign-in link), so you know it reaches you` : 'An instance admin signs in once with a sign-in link, so their address is known to work' },
  ]
}

/**
 * Refuse a change that could lock everyone out: `next` is the state after it. Turning password sign-in off needs every
 * passwordOffChecks; turning the magic link off needs password sign-in on.
 */
export function assertSignInChange(app: App, next: { password?: boolean; magic_link?: boolean }, actor: User | null) {
  const password = next.password ?? passwordSignInEnabled(app)
  const magic = next.magic_link ?? magicLinkEnabled(app)
  if (!password && !magic) {
    throw new SepareError(409, 'sign_in_lockout', 'At least one sign-in method must stay on', { details: { password, magic_link: magic },
      hint: 'Turn password sign-in on before you turn the magic link off (Server admin › Sign-in methods)' })
  }
  // Only the change towards "password off" is checked: a server that is already password-off keeps working as it is.
  if (!password && passwordSignInEnabled(app)) {
    const checks = passwordOffChecks(app, actor, magic)
    const failed = checks.filter((c) => !c.ok)
    if (failed.length) {
      throw new SepareError(409, 'sign_in_lockout', `Password sign-in cannot be turned off yet: ${failed.map((c) => c.title.toLowerCase()).join(', ')} ${failed.length === 1 ? 'is' : 'are'} missing`, {
        details: { checks }, hint: `${failed.map((c) => c.hint).join('. ')}. The way back is always on the server: ${RECOVERY_COMMAND}` })
    }
  }
}

/** The body of a change: { "<method>": true | false } (400 bad_request otherwise). */
export function checkMethodChanges(v: unknown): Partial<Record<MethodId, boolean>> {
  const hint = `Send { "methods": { "password": true | false, "magic_link": true | false } }. Methods: ${METHOD_IDS.join(', ')}`
  if (!isObj(v)) throw new SepareError(400, 'bad_request', 'methods must be an object like { "magic_link": true }', { details: { allowed: [...METHOD_IDS] }, hint })
  const unknown = Object.keys(v).filter((k) => !isMethodId(k))
  if (unknown.length) throw new SepareError(400, 'bad_request', `Unknown sign-in method: ${unknown.join(', ')}`, { details: { allowed: [...METHOD_IDS] }, hint })
  const bad = Object.entries(v).filter(([, x]) => typeof x !== 'boolean').map(([k]) => k)
  if (bad.length) throw new SepareError(400, 'bad_request', `${bad.join(', ')} must be true or false`, { details: { allowed: [...METHOD_IDS] }, hint })
  if (!Object.keys(v).length) throw new SepareError(400, 'bad_request', 'Name at least one method', { details: { allowed: [...METHOD_IDS] }, hint })
  return v as Partial<Record<MethodId, boolean>>
}

/**
 * Change the sign-in methods (after the guard). `by` names who did it in the stored setting. Returns the methods that
 * changed, as { "<method>": true | false }.
 */
export function setSignInMethods(app: App, changes: Partial<Record<MethodId, boolean>>, o: { actor: User | null; by: string | null; dryRun?: boolean }): Partial<Record<MethodId, boolean>> {
  assertSignInChange(app, changes, o.actor)
  const changed: Partial<Record<MethodId, boolean>> = {}
  for (const id of METHOD_IDS) if (changes[id] !== undefined && changes[id] !== methodDef(id).enabled(app)) changed[id] = changes[id]
  if (o.dryRun) return changed
  if (Object.keys(changed).length) {
    const { password: _p, magic_link: _m, ...rest } = readStored(app)
    const password = changed.password ?? passwordSignInEnabled(app)
    const magic = changed.magic_link ?? magicLinkEnabled(app)
    app.admin.settings.set(SIGN_IN_KEY, { ...rest, ...(password ? {} : { password: false }), ...(magic ? { magic_link: true } : {}), updatedAt: nowIso(), updatedBy: o.by })
  }
  return changed
}

/** GET /v1/instance/sign-in-methods: every method with its state, and what turning password sign-in off needs for `actor`. */
export function signInMethodsView(app: App, actor: User | null) {
  const email = emailStatus(app)
  const stored = readStored(app)
  return {
    methods: METHODS.map((m) => {
      const enabled = m.enabled(app)
      const problem = m.problem(app)
      return { id: m.id, title: m.title, description: m.description, kind: m.kind, enabled, configured: !problem, usable: enabled && !problem, problem, settings: m.settings }
    }),
    email,
    passwordOff: { checks: passwordOffChecks(app, actor), recovery: RECOVERY_COMMAND },
    updatedAt: stored.updatedAt ?? null,
  }
}

/**
 * What the sign-in screen needs (GET /v1/auth/status, public): which methods to offer, and when password sign-in is off
 * and email cannot be sent, how an admin gets back in. Never names the transport's error.
 */
export function signInStatus(app: App) {
  const password = passwordSignInEnabled(app)
  const magicOn = magicLinkEnabled(app)
  const email = emailStatus(app)
  const magicLink = magicOn && !email.problem
  const trouble = !password && (!magicLink || email.failing)
  return {
    password, magicLink, ...(app.sso.connections().some((c) => c.enabled) ? { sso: true } : {}), // TES-582: whether the sign-in page offers it
    ...(trouble ? { recovery: {
      message: magicLink ? 'This server could not send email recently, so sign-in links may not arrive.' : 'Sign-in is by email link only, and this server cannot send email right now.',
      hint: `An administrator turns password sign-in back on with this command on the server: ${RECOVERY_COMMAND} (Docker: docker compose exec separe ${RECOVERY_COMMAND}). Then everyone signs in with their password again.`,
      command: RECOVERY_COMMAND,
    } } : {}),
  }
}

/** 403 password_sign_in_disabled: password sign-in, password resets and new passwords while it is off. */
export function passwordDisabled(what = 'Password sign-in'): SepareError {
  return new SepareError(403, 'password_sign_in_disabled', `${what} is off on this server`, {
    hint: 'Sign in with an email link instead (the sign-in page: Email me a link; POST /v1/auth/magic-link). Stored passwords are kept: an instance admin can turn password sign-in back on in Server admin › Sign-in methods',
  })
}
export function requirePasswordSignIn(app: App, what?: string) { if (!passwordSignInEnabled(app)) throw passwordDisabled(what) }
