// TES-537, the second independent review: five ways around the step-up confirmation (each pinned here), and the minor
// findings. Every session below signed in more than 10 minutes ago, so a recent sign-in confirms nothing.
//  1  Server admin › Users: your own email only through Account; another instance admin's email or password needs step-up
//  2  reset links: never for yourself; step-up for an instance admin's
//  3  the server's email: step-up without the link method, a notice through the old transport, links paused a day
//  4  the first-run wizard's grace: only setup starts it, and it runs from the first admin's creation
//  5  backups: encryption and the secret key, targets, and a run that sends the key away need step-up
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { signInHarness, settle } from './sign-in-helpers.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { setSignInMethods, passwordOffChecks } from '../src/auth/sign-in-methods.ts'
import { DEVICE_MAX_AGE_S, deviceCookieFor, knownDevice, forgetDevices } from '../src/auth/magic-link.ts'
import { TRANSPORT_CHANGED_KEY } from '../src/email/instance.ts'
import { WIZARD_KEY } from '../src/setup/wizard.ts'

const secretKey = process.env.SEPARE_SECRET_KEY
process.env.SEPARE_SECRET_KEY = Buffer.alloc(32, 9).toString('base64') // backups seal the passphrase and may carry the key
const h = await signInHarness()
test.after(() => { h.cleanup(); if (secretKey === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = secretKey })
const { app, smtp, browser, linkOf, forgetLimits } = h
const PW = 'owner-password-1'
const old = () => new Date(Date.now() - 11 * 60e3).toISOString()
const ageSessions = () => app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(old())
async function ownerBrowser() {
  const b = browser()
  const r = await b.req('POST', '/v1/auth/login', { email: 'owner@sec.test', password: PW })
  assert.equal(r.status, 200, r.text)
  ageSessions()
  return b
}
const owner = () => app.admin.userByEmail('owner@sec.test')!

test('1. your own address only through Account; another instance admin\'s address or password needs step-up', async () => {
  const b = await ownerBrowser()
  const me = owner()
  const self = await b.req('PATCH', `/v1/instance/users/${me.id}`, { email: 'attacker@evil.test' })
  assert.equal(self.status, 403, self.text)
  assert.equal(self.json.error.code, 'use_account_email')
  assert.match(self.json.error.hint, /\/v1\/auth\/email/)
  assert.equal(owner().email, 'owner@sec.test')
  // Another instance admin.
  const { hashPassword } = await import('../src/auth/password.ts')
  const other = app.admin.createUser({ email: 'admin2@sec.test', name: 'Admin 2', passwordHash: await hashPassword('admin2-password-1'), isInstanceAdmin: true, status: 'active' })
  for (const body of [{ email: 'evil2@evil.test' }, { password: 'attacker-pass-123' }]) {
    const r = await b.req('PATCH', `/v1/instance/users/${other.id}`, body)
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'reauth_required')
  }
  assert.equal(app.admin.userById(other.id)!.email, 'admin2@sec.test')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${other.id}`, { email: 'admin2b@sec.test', currentPassword: PW })).status, 200)
  // TES-596 (review): people who are not instance admins too (with the address, Forgot password takes the account).
  const m = await h.member('plain@sec.test', 'viewer')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${m.user.id}`, { email: 'plain2@sec.test' })).json.error.code, 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${m.user.id}`, { email: 'plain2@sec.test', currentPassword: PW })).status, 200)
})

test('2. no reset link for yourself; an instance admin\'s needs step-up', async () => {
  const b = await ownerBrowser()
  const r = await b.req('POST', `/v1/instance/users/${owner().id}/reset-link`, {})
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'use_account_password')
  const other = app.admin.userByEmail('admin2b@sec.test')!
  assert.equal((await b.req('POST', `/v1/instance/users/${other.id}/reset-link`, {})).json.error.code, 'reauth_required')
  const ok = await b.req('POST', `/v1/instance/users/${other.id}/reset-link`, { currentPassword: PW })
  assert.equal(ok.status, 200, ok.text)
  assert.ok(ok.json.url)
})

test('3. the server\'s email: password or code only (never a link), a notice through the old transport, links paused a day', async () => {
  const b = await ownerBrowser()
  const change = { kind: 'smtp', fromAddress: 'cms@sec.test', smtp: { host: '127.0.0.1', port: 2525, security: 'none' } }
  const r = await b.req('PATCH', '/v1/instance/email', change)
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.link, false, 'no link method for this change')
  assert.equal((await b.req('DELETE', '/v1/instance/email')).json.error.code, 'reauth_required')
  // A session confirmed with a link does not count here either.
  forgetLimits()
  await b.req('POST', '/v1/auth/step-up/link', {}); await settle()
  assert.equal((await b.req('POST', '/v1/auth/step-up/verify', { ticket: linkOf('owner@sec.test', 'step-up') })).json.confirmed, true)
  assert.equal((await b.req('PATCH', '/v1/instance/email', change)).json.error.code, 'reauth_required')
  // With the password: the old transport (the fake SMTP) tells every instance admin first, then the change is saved.
  const before = smtp.sent.length
  const ok = await b.req('PATCH', '/v1/instance/email', { ...change, currentPassword: PW })
  assert.equal(ok.status, 200, ok.text)
  const notices = smtp.sent.slice(before).filter((m) => /email settings changed/.test(m.subject))
  assert.ok(notices.some((m) => [m.to].flat().includes('owner@sec.test')), 'the owner heard through the old transport')
  assert.ok(notices.some((m) => [m.to].flat().includes('admin2b@sec.test')))
  // A first setting is not a change; this second one is: confirmation links are paused for a day.
  const again = await b.req('PATCH', '/v1/instance/email', { fromName: 'Changed', currentPassword: PW })
  assert.equal(again.status, 200, again.text)
  assert.ok(app.admin.settings.get(TRANSPORT_CHANGED_KEY))
  app.identity.mailer.transport = smtp // the saved transport, as the fake that delivers
  const st = (await b.req('GET', '/v1/auth/step-up')).json
  assert.equal(st.methods.link, false)
  const link = await b.req('POST', '/v1/auth/step-up/link', {})
  assert.equal(link.status, 503)
  assert.equal(link.json.error.details.reason, 'transport_changed')
  // Sign-in links keep working.
  forgetLimits()
  setSignInMethods(app, { magic_link: true }, { actor: null, by: 'test' })
  const signIn = browser()
  assert.equal((await signIn.req('POST', '/v1/auth/magic-link', { email: 'owner@sec.test' })).status, 200)
  await settle()
  assert.equal((await signIn.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('owner@sec.test') })).status, 200)
  // The links-only check: a delivered test counts only to an instance admin's own address.
  const ownerUser = owner()
  app.admin.markEmailVerified(ownerUser.id)
  assert.equal((await b.req('POST', '/v1/instance/email/test', { to: 'someone@else.test' })).status, 200)
  assert.equal(passwordOffChecks(app, ownerUser).find((c) => c.id === 'test_email')!.ok, false)
  assert.equal((await b.req('POST', '/v1/instance/email/test', {})).status, 200)
  assert.equal(passwordOffChecks(app, ownerUser).find((c) => c.id === 'test_email')!.ok, true)
  app.admin.settings.set(TRANSPORT_CHANGED_KEY, null)
})

test('3b. an instance admin\'s agent never changes the server\'s email transport or sender (TES-856: Studio only)', async () => {
  const b = await ownerBrowser()
  const pat = (await b.req('POST', '/v1/auth/agent-tokens', { label: 'email agent', currentPassword: PW })).json.secret as string
  const tool = async (args: Record<string, unknown>) => (await h.call('POST', '/mcp?toolsets=all', { token: pat, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: args } } })).json
  app.admin.settings.set(TRANSPORT_CHANGED_KEY, null)
  const count = () => Number((app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'instance.email_updated'").get() as { n: number }).n)
  const before = count()
  for (const extra of [{}, { confirm: true }]) {
    const r = await tool({ scope: 'instance', section: 'email', value: { fromName: 'By agent' }, ...extra })
    assert.ok(r.result.isError, JSON.stringify(r))
    const err = JSON.parse(r.result.content[0].text).error
    assert.equal(err.code, 'studio_only')
    assert.match(err.details.url, /\/admin\/instance\/email$/)
  }
  assert.equal(count(), before, 'nothing changed, nothing recorded')
  assert.equal(app.admin.settings.get(TRANSPORT_CHANGED_KEY) ?? null, null, 'no change, no pause of the confirmation links')
  app.identity.mailer.transport = smtp
})

test('4. the wizard\'s grace: only setup starts the wizard, and it runs from the first admin\'s creation', async () => {
  const b = await ownerBrowser()
  const body = { url: 'https://moved.example.test', skipChecks: true, skipCertificate: true }
  assert.equal((await b.req('PUT', '/v1/instance/site-address', body)).json.error.code, 'reauth_required')
  const w = await b.req('PATCH', '/v1/instance/setup', { completed: false })
  assert.equal(w.status, 409, w.text)
  assert.equal(w.json.error.code, 'wizard_not_started')
  assert.equal(app.admin.settings.get(WIZARD_KEY), undefined)
  assert.equal((await b.req('PUT', '/v1/instance/site-address', body)).json.error.code, 'reauth_required')
  // A wizard row (from an old setup) on a server whose first admin is older than a day: no grace either.
  app.admin.settings.set(WIZARD_KEY, { startedAt: new Date().toISOString(), steps: {}, completedAt: null })
  app.admin.db.prepare('UPDATE users SET created_at = ? WHERE email = ?').run(new Date(Date.now() - 2 * 864e5).toISOString(), 'owner@sec.test')
  assert.equal((await b.req('PUT', '/v1/instance/site-address', body)).json.error.code, 'reauth_required')
  app.admin.settings.set(WIZARD_KEY, null)
})

test('5. backups: the secret key goes nowhere without step-up', async () => {
  const b = await ownerBrowser()
  for (const s of [{ encrypt: true }, { includeSecretKey: true }, { encryption: { generate: true } }]) {
    const r = await b.req('PATCH', '/v1/instance/backups/settings', s)
    assert.equal(r.status, 403, `${JSON.stringify(s)}: ${r.text}`)
    assert.equal(r.json.error.code, 'reauth_required')
  }
  const enc = await b.req('PATCH', '/v1/instance/backups/settings', { encryption: { generate: true }, encrypt: true, includeSecretKey: true, currentPassword: PW })
  assert.equal(enc.status, 200, enc.text)
  assert.equal((await b.req('PATCH', '/v1/instance/backups/settings', { notify: false })).status, 200, 'other settings need no confirmation')
  // A target: create and update.
  const target = { kind: 'local', name: 'Attacker disk', config: { path: mkdtempSync(join(tmpdir(), 'separe-stepup-target-')) } }
  assert.equal((await b.req('POST', '/v1/instance/backups/targets', target)).json.error.code, 'reauth_required')
  const made = await b.req('POST', '/v1/instance/backups/targets', { ...target, currentPassword: PW })
  assert.equal(made.status, 201, made.text)
  const tid = made.json.target.id
  assert.equal((await b.req('PATCH', `/v1/instance/backups/targets/${tid}`, { name: 'Renamed' })).json.error.code, 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/instance/backups/targets/${tid}`, { name: 'Renamed', currentPassword: PW })).status, 200)
  // A run whose archive carries the key to an enabled remote target.
  const svc = (await import('../src/backups/service.ts')).serverBackups(app)
  assert.ok(svc.settings().targets.some((t) => t.enabled), 'the new target is on')
  assert.ok(svc.settings().encrypt && svc.settings().includeSecretKey)
  assert.equal((await b.req('POST', '/v1/instance/backups/run', {})).json.error.code, 'reauth_required')
  // Agents: no changes of the key settings; targets while archives carry the key: refused too.
  const pat = (await b.req('POST', '/v1/auth/agent-tokens', { label: 'backup agent', currentPassword: PW })).json.secret as string
  const call = (path: string, body: unknown, method = 'POST') => h.call('POST', '/mcp?toolsets=all', { token: pat, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method, path, body, confirm: true } } } })
  const r = (await call('/v1/instance/backups/targets', target)).json
  assert.ok(r.result.isError, 'an agent cannot add a target while the archives carry the key')
  await b.req('PATCH', '/v1/instance/backups/settings', { encrypt: false, includeSecretKey: false, currentPassword: PW })
})

test('minor: sign-in link limits count sign-in links only', async () => {
  forgetLimits()
  const b = await ownerBrowser()
  for (let i = 0; i < 3; i++) await b.req('POST', '/v1/auth/step-up/link', {})
  await settle()
  // The step-up rows (same network, same address) take nothing from the sign-in allowance.
  const n = app.admin.db.prepare("SELECT COUNT(*) AS n FROM magic_links WHERE kind = 'step_up' AND created_at > ?").get(new Date(Date.now() - 60e3).toISOString()) as { n: number }
  assert.ok(Number(n.n) >= 1)
  const { windowWait, IP_LIMITS } = await import('../src/auth/magic-link.ts')
  void windowWait; void IP_LIMITS
  const { requestMagicLink } = await import('../src/auth/magic-link.ts')
  app.admin.db.prepare("UPDATE magic_links SET ip_hash = 'x' WHERE kind = 'step_up'").run()
  for (let i = 0; i < 25; i++) app.admin.db.prepare("INSERT INTO magic_links (id, kind, address_hash, ip_hash, nonce_hash, created_at, expires_at) VALUES (?, 'step_up', 'a', 'samenet', 'n', ?, ?)").run(`mgl_x${i}`, new Date().toISOString(), new Date().toISOString())
  // requestMagicLink hashes the IP itself: insert the step-up rows under the hash of a known IP.
  const { sha256 } = await import('../src/lib/ids.ts')
  app.admin.db.prepare("UPDATE magic_links SET ip_hash = ? WHERE ip_hash = 'samenet'").run(sha256('ip|10.250.0.1'))
  assert.doesNotThrow(() => requestMagicLink(app, { email: 'someone@sec.test', ip: '10.250.0.1', nonce: 'n'.repeat(43), remember: false }), 'step-up rows do not use up the sign-in limits')
})

test('minor: a confirmation counts only in the browser that holds the nonce; nothing after sign-out', async () => {
  forgetLimits()
  const b = await ownerBrowser()
  // Make the password unusable for step-up (password sign-in off), so the link is the way to confirm.
  setSignInMethods(app, { magic_link: true }, { actor: null, by: 'test' })
  app.admin.settings.set('instance.signIn', { password: false })
  try {
    await b.req('POST', '/v1/auth/step-up/link', {}); await settle()
    assert.equal((await b.req('POST', '/v1/auth/step-up/verify', { ticket: linkOf('owner@sec.test', 'step-up') })).json.confirmed, true)
    // The stored password no longer confirms while password sign-in is off.
    const st = (await b.req('GET', '/v1/auth/step-up')).json
    assert.equal(st.methods.password, false)
    assert.equal(st.confirmed, true)
    // The session cookie alone, copied to another browser: not confirmed there.
    const thief = browser()
    thief.jar.set('separe_session', b.jar.get('separe_session')!)
    thief.csrf = b.csrf
    assert.equal((await thief.req('GET', '/v1/auth/step-up')).json.confirmed, false)
    assert.equal((await thief.req('PATCH', '/v1/auth/me', { password: 'attacker-pass-123' })).json.error.code, 'password_sign_in_disabled')
    assert.equal((await thief.req('POST', '/v1/auth/2fa/setup', {})).json.error.code, 'reauth_required')
    // After sign-out: the session (and its confirmation) is gone for both.
    assert.equal((await b.req('POST', '/v1/auth/logout')).status, 200)
    assert.equal((await thief.req('GET', '/v1/auth/step-up')).status, 401)
    assert.equal((await b.req('GET', '/v1/auth/step-up')).status, 401)
  } finally { app.admin.settings.set('instance.signIn', null) }
})

test('minor: wrong step-up codes have their own allowance; sign-in with 2FA still works', async () => {
  const m = await h.member('tfa@sec.test', 'viewer')
  const s = await h.call('POST', '/v1/auth/2fa/setup', { cookie: m.cookie, csrf: m.csrf, body: { currentPassword: 'member-password-1' } })
  const secret = base32Decode(s.json.secret)
  assert.equal((await h.call('POST', '/v1/auth/2fa/enable', { cookie: m.cookie, csrf: m.csrf, body: { code: totp(secret) } })).status, 200)
  const b = browser()
  const l = await b.req('POST', '/v1/auth/login', { email: 'tfa@sec.test', password: 'member-password-1' })
  const done = await b.req('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: totp(secret, Date.now() + 30_000) })
  assert.equal(done.status, 200, done.text)
  ageSessions()
  for (let i = 0; i < 5; i++) assert.equal((await b.req('PATCH', '/v1/auth/me', { password: 'another-pass-123', code: '000000' })).json.error.code, 'invalid_code')
  assert.equal((await b.req('PATCH', '/v1/auth/me', { password: 'another-pass-123', code: '000000' })).status, 429)
  // Signing in elsewhere: the sign-in allowance is untouched.
  const c2 = browser()
  const l2 = await c2.req('POST', '/v1/auth/login', { email: 'tfa@sec.test', password: 'member-password-1' })
  assert.equal(l2.json.twoFactorRequired, true)
  const r2 = await c2.req('POST', '/v1/auth/login/2fa', { challenge: l2.json.challenge, recoveryCode: 'wrong-code' })
  assert.equal(r2.status, 401, 'a wrong code, not 429')
})

test('minor: two-factor setup without a password takes a link, not a recent sign-in', async () => {
  assert.equal((await h.call('POST', '/v1/instance/users', { body: { email: 'nopw2@sec.test' } })).status, 201)
  setSignInMethods(app, { magic_link: true }, { actor: null, by: 'test' })
  const t = decodeURIComponent(/ticket=([^&\s"]+)/.exec([...smtp.sent].reverse().find((m) => [m.to].flat().includes('nopw2@sec.test'))!.text)![1])
  const b = browser()
  assert.equal((await b.req('POST', '/v1/auth/accept-invite', { ticket: t })).status, 200)
  const r = await b.req('POST', '/v1/auth/2fa/setup', {})
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.details.link, true)
})

test('minor: disabled accounts are not added to projects or organizations', async () => {
  const d = await h.member('gone@sec.test', 'viewer')
  assert.equal((await h.call('PATCH', `/v1/instance/users/${d.user.id}`, { body: { status: 'disabled' } })).status, 200)
  const p2 = (await h.call('POST', '/v1/projects', { body: { name: 'Third' } })).json
  const r = await h.call('POST', `/v1/projects/${p2.project?.id ?? p2.id}/members`, { body: { email: 'gone@sec.test', role: 'viewer' } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'account_disabled')
  const org = await h.call('POST', '/v1/organizations', { body: { name: 'Gone org', administratorEmail: 'gone@sec.test' } })
  assert.equal(org.json.error.code, 'account_disabled')
})

test('minor: the known-browser cookie: one account, an issue time, a version, a maximum age, forgotten on reset', async () => {
  const u = owner()
  const other = app.admin.userByEmail('plain2@sec.test')!
  const c = deviceCookieFor(app, u.id)
  assert.match(c, /^v1\.\d+\./)
  assert.equal(knownDevice(app, c, u.id), true)
  assert.equal(knownDevice(app, c, other.id), false, 'another account')
  const [, , r, mac] = c.split('.')
  const stale = `v1.${Date.now() - (DEVICE_MAX_AGE_S + 60) * 1000}.${r}.${mac}`
  assert.equal(knownDevice(app, stale, u.id), false, 'a changed issue time breaks the signature')
  assert.equal(knownDevice(app, c.replace(/^v1/, 'v2'), u.id), false)
  forgetDevices(app.admin, u.id)
  assert.equal(knownDevice(app, c, u.id), false, 'forgotten (a reset, sign out everywhere)')
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(knownDevice(app, deviceCookieFor(app, u.id), u.id), true, 'a new sign-in is known again')
})

test('minor: the modules switch in replace mode keeps the magic link while password sign-in is off', async () => {
  const b = await ownerBrowser()
  const pat = (await b.req('POST', '/v1/auth/agent-tokens', { label: 'modules agent', currentPassword: PW })).json.secret as string // before password sign-in goes off (TES-596: step-up)
  setSignInMethods(app, { magic_link: true }, { actor: null, by: 'test' })
  app.admin.settings.set('instance.signIn', { password: false })
  try {
    // Modules are approval tier (TES-856): the call waits at the instance and runs once an instance admin approves it.
    const heldCall = async (id: number, args: Record<string, unknown>) => {
      const r = (await h.call('POST', '/mcp?toolsets=all', { token: pat, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'update_settings', arguments: args } } })).json
      assert.ok(!r.result.isError, r.result.content[0].text)
      const held = JSON.parse(r.result.content[0].text)
      assert.equal(held.status, 'approval_required', r.result.content[0].text)
      const done = await b.req('POST', `/v1/instance/approvals/${held.approval.id}/decide`, { decision: 'approve' })
      assert.equal(done.status, 200, done.text)
      return done.json.approval
    }
    const replaced = await heldCall(1, { scope: 'instance', section: 'modules', mode: 'replace', value: { ai: true } })
    assert.equal(replaced.status, 'approved', JSON.stringify(replaced))
    assert.equal((app.admin.settings.get<Record<string, boolean>>('instance.modules') ?? {}).magic_link, true)
    // The magic link has one switch: section signin (the approved call fails with that hint).
    const m = await heldCall(2, { scope: 'instance', section: 'modules', value: { magic_link: false } })
    assert.equal(m.status, 'failed', JSON.stringify(m))
    assert.match(m.result.error.hint, /section: "signin"/)
    assert.equal((app.admin.settings.get<Record<string, boolean>>('instance.modules') ?? {}).magic_link, true)
  } finally { app.admin.settings.set('instance.signIn', null) }
})
