// TES-537, the independent security review of feat/sign-in-methods: every finding pinned by a test.
//  F2  an invitation never sets credentials or starts a session for an existing active account
//  F1  nobody can stop another person getting a sign-in link (limits per address and IP; a sending cap that answers
//      the same; a known browser passes the cap; IPv6 /64)
//  F3  the "test email delivered" check counts only a test of the saved instance transport after its last change
//  F4  a two-factor step started by a link does not finish once the magic link is off
//  and the minor ones: the exact address at link use, links never kept in clear text for a retry, organization mail
//  and tests are not the server's email health, a transport saved while sign-in is by link only must be verified, the
//  CLI reset link for the way back in.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { signInHarness, settle } from './sign-in-helpers.ts'
import { passwordOffChecks, passwordSignInEnabled, emailStatus, setSignInMethods } from '../src/auth/sign-in-methods.ts'
import { ipGroup, SEND_LIMITS } from '../src/auth/magic-link.ts'
import { moduleEnabled } from '../src/modules.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'

const h = await signInHarness()
test.after(() => h.cleanup())
const { app, call, pid, smtp, browser, linkOf, mails, forgetLimits } = h
const OWNER = 'owner@sec.test'
const ticketIn = (text: string) => decodeURIComponent(/ticket=([^&\s"]+)/.exec(text)![1])

test('setup: the magic link on', async () => {
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true } } })).status, 200)
})

test('F2: an invitation to an existing active account without a password never signs anyone in as it', async () => {
  // A person joins without a password while the magic link is on.
  assert.equal((await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'nopw@rev.test', role: 'editor' } })).status, 201)
  const first = ticketIn([...smtp.sent].reverse().find((m) => [m.to].flat().includes('nopw@rev.test'))!.text)
  assert.equal((await browser().req('POST', '/v1/auth/accept-invite', { ticket: first, name: 'No PW' })).status, 200)
  const victim = app.admin.userByEmail('nopw@rev.test')!
  assert.equal(victim.passwordHash, null)
  assert.equal(victim.status, 'active')
  // The magic link goes off; another project's admin invites the address while email fails (they get the link).
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: false } } })).status, 200)
  const p2 = (await call('POST', '/v1/projects', { body: { name: 'Second' } })).json
  const pid2 = p2.project?.id ?? p2.id
  smtp.fail = true
  const inv = await call('POST', `/v1/projects/${pid2}/invitations`, { body: { email: 'nopw@rev.test', role: 'viewer' } })
  smtp.fail = false
  assert.equal(inv.status, 201, inv.text)
  const t2 = ticketIn(inv.json.inviteUrl)
  const atk = browser()
  assert.equal((await atk.req('POST', '/v1/auth/accept-invite/check', { ticket: t2 })).json.invitation.accountExists, true)
  for (const body of [{ ticket: t2, password: 'attacker-password-1' }, { ticket: t2 }]) {
    const r = await atk.req('POST', '/v1/auth/accept-invite', body)
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'login_required')
  }
  assert.equal(app.admin.userByEmail('nopw@rev.test')!.passwordHash, null, 'no password was set')
  assert.equal((await atk.req('GET', '/v1/auth/me')).status, 401, 'no session')
  // The same with the magic link on again.
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true } } })).status, 200)
  assert.equal((await atk.req('POST', '/v1/auth/accept-invite', { ticket: t2, password: 'attacker-password-1' })).json.error.code, 'login_required')
  // Adding the account to a project adds it (no invitation for an active account, password or not).
  const add = await call('POST', `/v1/projects/${pid2}/members`, { body: { email: 'nopw@rev.test', role: 'viewer' } })
  assert.equal(add.status, 201, add.text)
  assert.ok(add.json.member, 'added, not invited')
  assert.equal(add.json.inviteUrl, undefined)
})

test('F1: an attacker elsewhere cannot stop the victim getting a link, +tag variants included', async () => {
  forgetLimits()
  const v = await h.member('victim@rev.test', 'editor')
  void v
  // From one network: five requests, then 429 for that network and address only.
  const attacker = browser('10.66.0.1')
  for (let i = 0; i < 5; i++) assert.equal((await attacker.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })).status, 200)
  assert.equal((await attacker.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })).status, 429)
  // +tag variants from more networks: no account has those addresses, so nothing is sent and nothing is used up.
  for (let n = 2; n < 6; n++) for (let i = 0; i < 5; i++) assert.equal((await browser(`10.66.0.${n}`).req('POST', '/v1/auth/magic-link', { email: `victim+${n}x${i}@rev.test` })).status, 200)
  await settle()
  const victim = browser('10.99.0.1')
  const before = mails('victim@rev.test')
  const r = await victim.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })
  assert.equal(r.status, 200)
  await settle()
  assert.equal(mails('victim@rev.test'), before + 1, 'the victim got a link')
  assert.equal((await victim.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('victim@rev.test') })).status, 200)
})

test('F1: past the sending cap the answer stays the same and nothing is sent, except to a browser that signed in here before', async () => {
  forgetLimits()
  const victim = browser('10.98.0.1')
  // The victim signed in on this browser before (the link of the last test was used in another browser; sign in again here).
  await victim.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' }); await settle()
  assert.equal((await victim.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('victim@rev.test') })).status, 200)
  assert.ok(victim.jar.has('separe_device'), 'a known-browser cookie after the sign-in')
  forgetLimits()
  // The attacker uses up the sending cap from several networks.
  let sent = 0
  for (let n = 0; sent < SEND_LIMITS[0].limit; n++) for (let i = 0; i < 5 && sent < SEND_LIMITS[0].limit; i++, sent++) assert.equal((await browser(`10.67.${n}.1`).req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })).status, 200)
  await settle()
  const fresh = browser('10.97.0.1')
  const before = mails('victim@rev.test')
  const unknown = await fresh.req('POST', '/v1/auth/magic-link', { email: 'nobody@rev.test' })
  const capped = await fresh.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })
  assert.equal(capped.status, 200)
  assert.deepEqual(capped.json, unknown.json, 'the same answer as for an address without an account')
  await settle()
  assert.equal(mails('victim@rev.test'), before, 'over the cap: no email')
  // The browser that signed in before passes the cap.
  assert.equal((await victim.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })).status, 200)
  await settle()
  assert.equal(mails('victim@rev.test'), before + 1)
  // A known-browser cookie of another account does not pass this account's cap: use up the owner's cap, then ask
  // for the owner with the victim's cookie.
  forgetLimits()
  let n = 0
  for (let net = 0; n < SEND_LIMITS[0].limit; net++) for (let i = 0; i < 5 && n < SEND_LIMITS[0].limit; i++, n++) await browser(`10.68.${net}.1`).req('POST', '/v1/auth/magic-link', { email: 'owner@sec.test' })
  await settle()
  const ownerBefore = mails('owner@sec.test')
  const other = browser('10.96.0.1')
  other.jar.set('separe_device', victim.jar.get('separe_device')!)
  assert.equal((await other.req('POST', '/v1/auth/magic-link', { email: 'owner@sec.test' })).status, 200)
  await settle()
  assert.equal(mails('owner@sec.test'), ownerBefore, 'the victim\'s known-browser cookie does not count for the owner')
  forgetLimits()
})

test('F1: IPv6 addresses of one /64 share the per-IP limit', async () => {
  forgetLimits()
  assert.equal(ipGroup('2001:db8:1:2::1'), ipGroup('2001:db8:1:2:ffff::9'))
  assert.notEqual(ipGroup('2001:db8:1:2::1'), ipGroup('2001:db8:1:3::1'))
  assert.equal(ipGroup('::ffff:192.0.2.7'), ipGroup('192.0.2.7'))
  for (let i = 0; i < 20; i++) assert.equal((await browser(`2001:db8:1:2::${(i + 1).toString(16)}`).req('POST', '/v1/auth/magic-link', { email: `v6-${i}@rev.test` })).status, 200, `request ${i}`)
  assert.equal((await browser('2001:db8:1:2:abcd::1').req('POST', '/v1/auth/magic-link', { email: 'v6-x@rev.test' })).status, 429)
  assert.equal((await browser('2001:db8:1:3::1').req('POST', '/v1/auth/magic-link', { email: 'v6-y@rev.test' })).status, 200)
  forgetLimits()
})

test('the exact address: a link sent before the address changed to another one of the same mailbox does not sign in', async () => {
  forgetLimits()
  const u = await h.member('ann+work@rev.test', 'viewer')
  const b = browser()
  await b.req('POST', '/v1/auth/magic-link', { email: 'ann+work@rev.test' }); await settle()
  const t = linkOf('ann+work@rev.test')!
  assert.equal((await call('PATCH', `/v1/instance/users/${u.user.id}`, { body: { email: 'ann@rev.test', currentPassword: 'owner-password-1' } })).status, 200)
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket: t })).json.error.code, 'magic_link_invalid')
})

test('a link is never kept in clear text for a retry: a failed send fails for good', async () => {
  forgetLimits()
  smtp.fail = true
  const b = browser()
  await b.req('POST', '/v1/auth/magic-link', { email: 'victim@rev.test' })
  await settle(80)
  smtp.fail = false
  const rows = app.admin.db.prepare("SELECT status, body, next_attempt_at FROM email_messages WHERE tag = 'magic-link' ORDER BY created_at DESC LIMIT 1").all() as { status: string; body: string | null; next_attempt_at: string | null }[]
  assert.equal(rows[0].status, 'failed')
  assert.equal(rows[0].next_attempt_at, null)
  assert.doesNotMatch(rows[0].body ?? '', /#ticket=[A-Za-z0-9_-]{20}/)
  // Nowhere in the table either (invitation and reset links, also in the fragment, are kept: their emails are retried).
  const any = app.admin.db.prepare("SELECT COUNT(*) AS n FROM email_messages WHERE body LIKE '%/admin/sign-in/link#ticket=%' AND body NOT LIKE '%/admin/sign-in/link#ticket=[redacted]%'").get() as { n: number }
  assert.equal(Number(any.n), 0)
})

test('F4: a two-factor step started by a link does not finish once the magic link is off', async () => {
  forgetLimits()
  const tf = await h.member('tf@rev.test', 'editor')
  const s = await call('POST', '/v1/auth/2fa/setup', { cookie: tf.cookie, csrf: tf.csrf, body: { password: 'member-password-1' } })
  const secret = base32Decode(s.json.secret)
  assert.equal((await call('POST', '/v1/auth/2fa/enable', { cookie: tf.cookie, csrf: tf.csrf, body: { code: totp(secret) } })).status, 200)
  const b = browser()
  await b.req('POST', '/v1/auth/magic-link', { email: 'tf@rev.test' }); await settle()
  const r = await b.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('tf@rev.test') })
  assert.equal(r.json.twoFactorRequired, true)
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: false } } })).status, 200)
  const done = await b.req('POST', '/v1/auth/login/2fa', { challenge: r.json.challenge, code: totp(secret, Date.now() + 30_000) })
  assert.equal(done.status, 403, done.text)
  assert.equal(done.json.error.code, 'magic_link_disabled')
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true } } })).status, 200)
})

test('email health: organization mail and test emails are not the server\'s', async () => {
  const oid = app.identity.orgs.ofProject(pid)!
  const now = new Date().toISOString()
  app.admin.db.prepare(`INSERT INTO email_messages (id, project_id, organization_id, transport_level, status, source, tag, sender, recipients, subject, provider, attempts, error, sensitive, created_at, updated_at)
    VALUES ('eml_orgfail', NULL, ?, 'organization', 'failed', 'invite', 'invite', 'a@b.test', '["x@y.test"]', 'x', 'smtp', 1, '{"code":"email_send_failed","message":"down"}', 1, ?, ?)`).run(oid, now, now)
  app.admin.db.prepare(`INSERT INTO email_messages (id, project_id, organization_id, transport_level, status, source, tag, sender, recipients, subject, provider, attempts, error, sensitive, created_at, updated_at)
    VALUES ('eml_testfail', NULL, NULL, 'server', 'failed', 'test', 'test', 'a@b.test', '["x@y.test"]', 'x', 'resend', 1, '{"code":"email_send_failed","message":"down"}', 0, ?, ?)`).run(now, now)
  assert.equal(emailStatus(app).failing, false)
  app.admin.db.prepare("DELETE FROM email_messages WHERE id IN ('eml_orgfail', 'eml_testfail')").run()
})

test('F3: only a test of the saved instance transport after its last change counts (not a dry run, not an organization)', async () => {
  const saved = await call('PATCH', '/v1/instance/email', { body: { kind: 'smtp', fromAddress: 'cms@rev.test', smtp: { host: 'smtp.rev.test', port: 587 }, currentPassword: 'owner-password-1' } })
  assert.equal(saved.status, 200, saved.text)
  app.identity.mailer.transport = smtp // the saved SMTP transport, as the fake that delivers
  const owner = app.admin.userByEmail(OWNER)!
  app.admin.markEmailVerified(owner.id)
  const testOk = () => passwordOffChecks(app, owner).find((c) => c.id === 'test_email')!.ok
  assert.equal(testOk(), false)
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: any, init: any) => String(url).startsWith('https://api.resend.com') ? new Response(JSON.stringify({ id: 'resend-1' }), { status: 200, headers: { 'content-type': 'application/json' } }) : realFetch(url, init)) as typeof fetch
  try {
    // A dry run of another, unsaved transport with a test email.
    const dry = await call('PATCH', '/v1/instance/email', { body: { dryRun: true, kind: 'resend', fromAddress: 'cms@rev.test', secrets: { 'resend.apiKey': 're_x' }, testTo: OWNER } })
    assert.equal(dry.status, 200, dry.text)
    assert.equal(testOk(), false, 'a dry run does not count')
    // An organization's test (dry run of its own transport).
    const oid = app.identity.orgs.ofProject(pid)!
    await call('PATCH', `/v1/organizations/${oid}/email`, { body: { dryRun: true, kind: 'resend', fromAddress: 'org@rev.test', secrets: { 'resend.apiKey': 're_x' }, testTo: 'someone@rev.test' } })
    assert.equal(testOk(), false, 'an organization test does not count')
  } finally { globalThis.fetch = realFetch }
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false } } })).json.error.code, 'sign_in_lockout')
  // A test of the saved transport counts; saving again (another change) needs a new one.
  assert.equal((await call('POST', '/v1/instance/email/test', { body: { to: OWNER } })).status, 200)
  assert.equal(testOk(), true)
  assert.equal((await call('PATCH', '/v1/instance/email', { body: { fromName: 'Renamed', currentPassword: 'owner-password-1' } })).status, 200)
  app.identity.mailer.transport = smtp
  assert.equal(testOk(), false, 'a later change needs a new test')
  assert.equal((await call('POST', '/v1/instance/email/test', { body: { to: OWNER } })).status, 200)
  assert.equal(testOk(), true)
})

test('links only: saving the email transport needs verify: true', async () => {
  setSignInMethods(app, { password: false }, { actor: app.admin.userByEmail(OWNER) ?? null, by: 'test' })
  assert.equal(passwordSignInEnabled(app), false)
  try {
    const r = await call('PATCH', '/v1/instance/email', { body: { fromName: 'Again' } })
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'sign_in_lockout')
    assert.match(r.json.error.hint, /verify/)
  } finally { setSignInMethods(app, { password: true }, { actor: null, by: 'test' }) }
  app.identity.mailer.transport = smtp
})

test('recovery: separe-server users reset-link prints a one-time link (after instance on password)', async () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), ...args], {
    encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: app.config.dataDir, SEPARE_PUBLIC_URL: 'http://cms.test', SEPARE_ENV_FILE: 'none', SEPARE_TRUSTED_PROXIES: '' }, timeout: 60_000,
  })
  setSignInMethods(app, { password: false }, { actor: app.admin.userByEmail(OWNER) ?? null, by: 'test' })
  const refused = cli('users', 'reset-link', 'nopw@rev.test', '--json')
  assert.equal(refused.status, 1)
  assert.equal(JSON.parse(refused.stderr || refused.stdout).error.code, 'password_sign_in_disabled')
  assert.match(JSON.parse(refused.stderr || refused.stdout).error.hint, /instance on password/)
  assert.equal(cli('instance', 'on', 'password').status, 0)
  const ok = cli('users', 'reset-link', 'nopw@rev.test')
  assert.equal(ok.status, 0, ok.stderr)
  const url = /(http:\/\/cms\.test\/admin\/reset#ticket=\S+)/.exec(ok.stdout)?.[1]
  assert.ok(url, ok.stdout)
  // The link sets a password for the passwordless account.
  const r = await browser().req('POST', '/v1/auth/reset-password', { ticket: decodeURIComponent(new URLSearchParams(new URL(url!).hash.slice(1)).get('ticket')!), password: 'a-new-password-1' })
  assert.equal(r.status, 200, r.text)
  assert.ok(app.admin.userByEmail('nopw@rev.test')!.passwordHash)
  assert.equal(cli('users', 'reset-link', 'nobody@rev.test').status, 1)
  void moduleEnabled
})
