// TES-693: a remembered confirmation ("Don't ask again for 1 hour" in the step-up dialog). After a password or code
// confirmation with the box ticked (POST /v1/auth/step-up/remember), later step-up checks of the same session pass
// without a proof until the time is up; changes that always ask still ask; it ends on every path that should end it;
// another session, a see-as session, tokens and agents gain nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signInHarness } from './sign-in-helpers.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { callApi } from '../src/mcp/dispatch.ts'
import { STEP_UP_REMEMBER_MAX } from '../src/auth/sessions.ts'

const h = await signInHarness()
test.after(() => h.cleanup())
const { app, call, browser, pid } = h
type Browser = ReturnType<typeof browser>

/** Every session signed in more than 10 minutes ago (no "recent sign-in"). */
const ageSessions = () => app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - 11 * 60e3).toISOString())
async function signedIn(email: string, password: string): Promise<Browser> {
  const b = browser()
  const r = await b.req('POST', '/v1/auth/login', { email, password })
  assert.equal(r.status, 200, r.text)
  ageSessions()
  return b
}
const state = async (b: Browser, q = '') => (await b.req('GET', `/v1/auth/step-up${q}`)).json
const remember = (b: Browser, proof: Record<string, unknown>) => b.req('POST', '/v1/auth/step-up/remember', proof)
/** A change that may be remembered: a project API token with admin (owner). */
const adminToken = (b: Browser, proof: Record<string, unknown> = {}) => b.req('POST', `/v1/projects/${pid}/tokens`, { label: 'remembered', permissions: ['content:read', 'admin'], ...proof })
/** A change that always asks: an instance token. */
const instanceToken = (b: Browser, proof: Record<string, unknown> = {}) => b.req('POST', '/v1/instance/tokens', { label: 'always', scope: 'read', expiresInDays: 30, ...proof })
/** Activity events of `action`, newest first. */
const events = (action: string) => (app.admin.db.prepare('SELECT details FROM audit_log WHERE action = ? ORDER BY ts DESC, id DESC').all(action) as { details: string | null }[])
  .map((r) => ({ details: (r.details ? JSON.parse(r.details) : null) as Record<string, unknown> | null }))
const OWNER = { email: 'owner@sec.test', password: 'owner-password-1' }

test('the choice is offered with the default length; the password starts it, and it confirms this session only', async () => {
  const a = await signedIn(OWNER.email, OWNER.password)
  const s0 = await state(a)
  assert.equal(s0.confirmed, false)
  assert.equal(s0.remembered, null)
  assert.deepEqual(s0.remember, { minutes: 60 })
  // Nothing, or a wrong password, starts nothing.
  assert.equal((await remember(a, {})).json.error.code, 'reauth_required')
  assert.equal((await remember(a, { currentPassword: 'wrong-password-x' })).json.error.code, 'invalid_credentials')
  assert.equal((await state(a)).remembered, null)
  assert.equal((await adminToken(a)).json.error.code, 'reauth_required')
  // The password: the session is confirmed for an hour.
  const r = await remember(a, { currentPassword: OWNER.password })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.confirmed, true)
  const until = Date.parse(r.json.remembered)
  assert.ok(Math.abs(until - (Date.now() + 60 * 60e3)) < 10_000, r.json.remembered)
  // A change that may be remembered goes through without a proof…
  assert.equal((await adminToken(a)).status, 201)
  assert.equal((await adminToken(a)).status, 201, 'and again')
  // …another session of the same account is still asked (a new sign-in starts without one)…
  const b = await signedIn(OWNER.email, OWNER.password)
  assert.equal((await state(b)).remembered, null)
  assert.equal((await adminToken(b)).json.error.code, 'reauth_required')
  // …and Account › Sessions shows it on this session only.
  const sessions = (await a.req('GET', '/v1/auth/sessions')).json.sessions as { current: boolean; stepUpUntil: string | null }[]
  assert.equal(sessions.find((s) => s.current)!.stepUpUntil, r.json.remembered)
  assert.ok(sessions.filter((s) => !s.current).every((s) => s.stepUpUntil === null))
  // Recorded.
  const ev = events('auth.step_up_remembered').find((e) => e.details?.until === r.json.remembered)
  assert.ok(ev, 'auth.step_up_remembered')
  assert.equal(ev!.details!.method, 'password')
  assert.equal(ev!.details!.minutes, 60)
})

test('changes that always ask still ask, with details.always; a window never extends itself', async () => {
  const a = await signedIn(OWNER.email, OWNER.password)
  assert.equal((await remember(a, { currentPassword: OWNER.password })).status, 200)
  const r = await instanceToken(a)
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.always, true)
  assert.match(r.json.error.hint, /always asks/)
  // The always view: not confirmed, nothing offered.
  const s = await state(a, '?always=1')
  assert.equal(s.confirmed, false); assert.equal(s.remembered, null); assert.equal(s.remember, null)
  // Your own password, the sign-in methods, two-factor setup.
  assert.equal((await a.req('PATCH', '/v1/auth/me', { password: 'another-password-9' })).json.error.code, 'reauth_required')
  assert.equal((await a.req('POST', '/v1/auth/2fa/setup', {})).json.error.code, 'reauth_required')
  const signIn = await a.req('PATCH', '/v1/instance/sign-in-methods', { methods: { password: false } })
  assert.ok(signIn.status === 403 || signIn.status === 409, signIn.text) // its own lock-out guard or the step-up; never passed
  // Another account's address (an instance admin's change).
  const other = app.admin.createUser({ email: 'other@remember.test', name: 'Other', status: 'active' })
  assert.equal((await a.req('PATCH', `/v1/instance/users/${other.id}`, { email: 'other2@remember.test' })).json.error.code, 'reauth_required')
  // A window does not start a window (no proof, while one runs).
  assert.equal((await remember(a, {})).json.error.code, 'reauth_required')
  // With the proof, the always change goes through.
  assert.equal((await instanceToken(a, { currentPassword: OWNER.password })).status, 201)
})

test('it ends: "Ask me again", the time, sign-out, and the setting turned off or shortened', async () => {
  const a = await signedIn(OWNER.email, OWNER.password)
  const ok = async () => assert.equal((await remember(a, { currentPassword: OWNER.password })).status, 200)
  // Ask me again.
  await ok()
  const d = await a.req('DELETE', '/v1/auth/step-up/remember')
  assert.equal(d.status, 200, d.text)
  assert.equal(d.json.remembered, null)
  assert.equal((await adminToken(a)).json.error.code, 'reauth_required')
  assert.ok(events('auth.step_up_remember_ended').some((e) => e.details?.reason === 'asked'))
  // The time is up.
  await ok()
  app.admin.db.prepare('UPDATE sessions SET step_up_until = ? WHERE step_up_until IS NOT NULL').run(new Date(Date.now() - 1000).toISOString())
  assert.equal((await state(a)).remembered, null)
  assert.equal((await adminToken(a)).json.error.code, 'reauth_required')
  // Shortened: the running window is cut to the new length.
  await ok()
  assert.equal((await call('PATCH', '/v1/instance/sessions', { body: { stepUpMinutes: 10 } })).status, 200)
  assert.ok(Date.parse((await state(a)).remembered) <= Date.now() + 10 * 60e3 + 2000)
  // Off: it ends, the choice is not offered, and nothing starts one.
  assert.equal((await call('PATCH', '/v1/instance/sessions', { body: { stepUpMinutes: 0 } })).status, 200)
  const off = await state(a)
  assert.equal(off.remembered, null); assert.equal(off.remember, null)
  assert.equal((await remember(a, { currentPassword: OWNER.password })).json.error.code, 'step_up_remember_off')
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE step_up_until IS NOT NULL').get() as { n: number }).n, 0)
  // Back on (raising it asks the person, always; see the bounds test) and sign-out: a new sign-in has none.
  assert.equal((await call('PATCH', '/v1/instance/sessions', { body: { stepUpMinutes: 60, currentPassword: OWNER.password } })).status, 200)
  await ok()
  assert.equal((await a.req('POST', '/v1/auth/logout', {})).status, 200)
  const again = await signedIn(OWNER.email, OWNER.password)
  assert.equal((await state(again)).remembered, null)
})

test('it ends on a password change, "Sign out everywhere", two-factor changes, and an administrator\'s changes', async () => {
  const m = await h.member('ends@remember.test', 'editor')
  let password = 'member-password-1'
  const a = await signedIn('ends@remember.test', password)
  const start = async (b: Browser, proof: Record<string, unknown> = { currentPassword: password }) => { const r = await remember(b, proof); assert.equal(r.status, 200, r.text); assert.ok(r.json.remembered) }
  const ended = async (b: Browser, why: string) => assert.equal((await state(b)).remembered, null, why)
  // A password change (the session stays signed in, and is asked again).
  await start(a)
  const pw = await a.req('PATCH', '/v1/auth/me', { password: 'member-password-2', currentPassword: password })
  assert.equal(pw.status, 200, pw.text)
  password = 'member-password-2'
  await ended(a, 'password change')
  assert.ok(events('auth.step_up_remember_ended').some((e) => e.details?.reason === 'password_changed'))
  // Sign out everywhere (this session stays).
  await start(a)
  assert.equal((await a.req('POST', '/v1/auth/sessions/revoke-others', {})).status, 200)
  await ended(a, 'sign out everywhere')
  // Two-factor: setup always asks; turning it on ends the window; new recovery codes and turning it off too.
  await start(a)
  const setup = await a.req('POST', '/v1/auth/2fa/setup', { currentPassword: password })
  assert.equal(setup.status, 200, setup.text)
  const secret = base32Decode(setup.json.secret)
  const en = await a.req('POST', '/v1/auth/2fa/enable', { code: totp(secret, Date.now() - 30_000) })
  assert.equal(en.status, 200, en.text)
  await ended(a, '2FA on')
  // With two-factor on, a code starts it (a password alone does not).
  assert.equal((await remember(a, { currentPassword: password })).json.error.code, 'reauth_required')
  await start(a, { code: totp(secret) })
  assert.equal(events('auth.step_up_remembered')[0]?.details?.method, 'code')
  const codes = await a.req('POST', '/v1/auth/2fa/recovery-codes', { code: totp(secret, Date.now() + 30_000) })
  assert.equal(codes.status, 200, codes.text)
  await ended(a, 'new recovery codes')
  await start(a, { code: codes.json.recoveryCodes[0] })
  assert.equal((await a.req('POST', '/v1/auth/2fa/disable', { code: codes.json.recoveryCodes[1] })).status, 200)
  await ended(a, '2FA off')
  // An administrator changes the address, or signs the person out everywhere.
  await start(a)
  const e = await call('PATCH', `/v1/instance/users/${m.user.id}`, { body: { email: 'ends2@remember.test', currentPassword: OWNER.password } })
  assert.equal(e.status, 200, e.text)
  await ended(a, 'address changed by an admin')
  await start(a)
  assert.equal((await call('POST', `/v1/instance/users/${m.user.id}/sessions/revoke`, { body: {} })).status, 200)
  assert.equal((await a.req('GET', '/v1/auth/step-up')).status, 401, 'signed out')
})

test('bounds of the setting, and a longer one asks the person (always); agents may change it', async () => {
  const a = await signedIn(OWNER.email, OWNER.password)
  const patch = (body: Record<string, unknown>) => a.req('PATCH', '/v1/instance/sessions', body)
  for (const bad of [1, 4, STEP_UP_REMEMBER_MAX + 1, -1, 30.5, '60']) {
    const r = await patch({ stepUpMinutes: bad, currentPassword: OWNER.password })
    assert.equal(r.status, 422, `${bad}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_session_settings')
  }
  // Shorter or off asks nothing.
  assert.equal((await patch({ stepUpMinutes: 30 })).status, 200)
  assert.equal((await patch({ stepUpMinutes: 0 })).status, 200)
  // Longer (or on again) always asks, even inside a remembered window.
  assert.equal((await patch({ stepUpMinutes: 5, currentPassword: OWNER.password })).status, 200)
  assert.equal((await remember(a, { currentPassword: OWNER.password })).status, 200)
  const r = await patch({ stepUpMinutes: STEP_UP_REMEMBER_MAX })
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.always, true)
  assert.equal((await patch({ stepUpMinutes: STEP_UP_REMEMBER_MAX, currentPassword: OWNER.password })).status, 200)
  // A dry run asks nothing and saves nothing.
  assert.equal((await patch({ stepUpMinutes: 10, dryRun: true })).status, 200)
  // Back to the defaults from a shorter value is longer: it asks.
  assert.equal((await patch({ stepUpMinutes: 10 })).status, 200)
  assert.equal((await a.req('DELETE', '/v1/instance/sessions', {})).json.error.code, 'reauth_required')
  assert.equal((await a.req('DELETE', '/v1/instance/sessions', { currentPassword: OWNER.password })).json.settings.stepUpMinutes, 60)
  // An agent (an in-process MCP call) may change it: agents never confirm, so it gives them nothing.
  const owner = app.admin.userByEmail(OWNER.email)!
  const viaAgent = await callApi(app, { kind: 'user', user: owner, csrf: '' } as never, { method: 'PATCH', path: '/v1/instance/sessions', body: { stepUpMinutes: 90 } }) as { settings: { stepUpMinutes: number } }
  assert.equal(viaAgent.settings.stepUpMinutes, 90)
  assert.equal((await call('DELETE', '/v1/instance/sessions', { body: {} })).status, 200)
})

test('a person without a password or two-factor authentication cannot start one (a recent sign-in does not)', async () => {
  const u = app.admin.createUser({ email: 'nopw@remember.test', name: 'No password', status: 'active' })
  const { cookie, csrf } = app.admin.createSession(u.id)
  const b = browser()
  b.jar.set('separe_session', cookie); b.csrf = csrf
  const s = await state(b)
  assert.equal(s.recent, true)
  assert.equal(s.remember, null)
  assert.equal((await remember(b, {})).json.error.code, 'step_up_remember_unavailable')
})

test('see as another user, tokens and agents: nothing to remember, and a window does not help them', async () => {
  // The owner's own session remembers a confirmation, then sees as someone else: every step-up is refused.
  assert.equal((await call('POST', '/v1/auth/step-up/remember', { body: { currentPassword: OWNER.password } })).status, 200)
  const target = app.admin.userByEmail('ends2@remember.test') ?? app.admin.createUser({ email: 'seen@remember.test', name: 'Seen', status: 'active' })
  const start = await call('POST', '/v1/see-as', { body: { userId: target.id } })
  assert.ok(start.status < 300, start.text)
  try {
    for (const [method, path] of [['GET', '/v1/auth/step-up'], ['POST', '/v1/auth/step-up/remember'], ['DELETE', '/v1/auth/step-up/remember']] as const) {
      const r = await call(method, path, method === 'GET' ? {} : { body: { currentPassword: OWNER.password } })
      assert.equal(r.status, 403, `${method} ${path}: ${r.text}`)
      assert.equal(r.json.error.code, 'see_as_account_protected')
    }
  } finally { await call('DELETE', '/v1/see-as') }
  assert.equal((await call('DELETE', '/v1/auth/step-up/remember')).status, 200)
  // Tokens.
  const tok = await h.token(['content:read', 'admin'])
  for (const [method, path] of [['GET', '/v1/auth/step-up'], ['POST', '/v1/auth/step-up/remember'], ['DELETE', '/v1/auth/step-up/remember']] as const) {
    assert.ok([401, 403].includes((await call(method, path, { token: tok, body: method === 'GET' ? undefined : {} })).status), `${method} ${path}`)
  }
  // Agents (in-process MCP calls): refused, as for every confirmation.
  const owner = app.admin.userByEmail(OWNER.email)!
  await assert.rejects(callApi(app, { kind: 'user', user: owner, csrf: '' } as never, { method: 'POST', path: '/v1/auth/step-up/remember', body: { currentPassword: OWNER.password } }),
    (e: any) => e.code === 'step_up_people_only' || e.status === 403)
})
