// TES-537: sign-in methods and the magic link. The lock-out guard and its recovery, the link's security (single use,
// expiry, the browser binding, forged tokens, enumeration, rate limits kept in the database, 2FA, disabled accounts,
// suspended organizations, invitations), the module switch (instance-only), the account email and the agent paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inProcess } from './cli-helpers.ts'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { EmailSendError, type EmailMessage, type EmailTransport } from '../src/email/mailer.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { PAIR_LIMITS, IP_LIMITS, requestMagicLink, pruneMagicLinks } from '../src/auth/magic-link.ts'
import { SIGN_IN_KEY, passwordSignInEnabled } from '../src/auth/sign-in-methods.ts'
import { moduleEnabled } from '../src/modules.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { toEvent } from '../src/activity/store.ts'

const trustProxy = process.env.SEPARE_TRUSTED_PROXIES
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests count as loopback: X-Forwarded-For names each "network"

const h = await securityHarness()
test.after(() => { h.cleanup(); if (trustProxy === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trustProxy })
const { app, call, pid } = h

/** An SMTP-like transport that delivers (in memory); `fail` makes every send fail. */
class FakeSmtp implements EmailTransport {
  readonly name = 'smtp'
  sent: (EmailMessage & { from: string })[] = []
  fail = false
  async send(m: EmailMessage & { from: string }) {
    if (this.fail) throw new EmailSendError('connection refused', { code: 'email_send_failed' })
    this.sent.push(m); return { id: `fake-${this.sent.length}` }
  }
}
const smtp = new FakeSmtp()
app.identity.mailer.transport = smtp

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))
let ipSeq = 1
const freshIp = () => `10.9.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`

/** A browser: its own cookie jar (session and the sign-in nonce) and IP. */
function browser(ip = freshIp()) {
  const jar = new Map<string, string>()
  let csrf = ''
  async function req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { 'x-forwarded-for': ip, ...extra }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf
    const res = await h.http.request(`http://cms.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1)
      if (!v || /max-age=0/i.test(c)) jar.delete(k); else jar.set(k, v)
    }
    const text = await res.text()
    let json: any; try { json = JSON.parse(text) } catch { json = text }
    if (json?.csrfToken) csrf = json.csrfToken
    return { status: res.status, json, text, headers: res.headers, cookies: res.headers.getSetCookie() }
  }
  return { req, jar, ip, get csrf() { return csrf } }
}

const linkOf = (to: string) => {
  const m = [...smtp.sent].reverse().find((x) => [x.to].flat().includes(to) && x.tag === 'magic-link')
  return m ? /#ticket=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1] ?? null : null
}
const linksTo = (to: string) => smtp.sent.filter((x) => [x.to].flat().includes(to) && x.tag === 'magic-link').length
const events = (action: string) => (app.admin.db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY ts DESC, id DESC').all(action) as Record<string, unknown>[]).map(toEvent) as any[]

/** Earlier requests stop counting towards the rate limits (their links keep their own expiry). */
const forgetLimits = () => app.admin.db.prepare("UPDATE magic_links SET created_at = '2000-01-01T00:00:00.000Z'").run()
async function askLink(b: ReturnType<typeof browser>, email: string, extra: Record<string, unknown> = {}) {
  forgetLimits()
  const r = await b.req('POST', '/v1/auth/magic-link', { email, ...extra })
  assert.equal(r.status, 200, r.text)
  await settle()
  return r
}

let member: Awaited<ReturnType<typeof h.member>>
const MEMBER = 'member@signin.test'
const OWNER = 'owner@sec.test'

test('setup: magic link off by default; status, routes and the module list say so', async () => {
  member = await h.member(MEMBER, 'editor')
  const st = (await call('GET', '/v1/auth/status', { anonymous: true })).json
  assert.deepEqual(st.signIn, { password: true, magicLink: false })
  const r = await browser().req('POST', '/v1/auth/magic-link', { email: MEMBER })
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.match(r.json.error.hint, /Server admin › Sign-in methods/)
  const mods = (await call('GET', '/v1/instance/modules')).json.modules as any[]
  const ml = mods.find((m) => m.name === 'magic_link')
  assert.equal(ml.enabled, false)
  assert.equal(ml.instanceOnly, true)
  assert.deepEqual(ml.manage, { label: 'Sign-in methods', path: '/instance/sign-in' })
  const view = (await call('GET', '/v1/instance/sign-in-methods')).json
  assert.deepEqual(view.methods.map((m: any) => [m.id, m.enabled]), [['password', true], ['magic_link', false]])
})

test('the module is instance-only: an organization or a project cannot decide about it', async () => {
  const oid = app.identity.orgs.ofProject(pid)!
  const org = await call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { magic_link: false } } })
  assert.equal(org.status, 400)
  assert.equal(org.json.error.code, 'instance_only_module')
  const orgSettings = await call('PATCH', `/v1/organizations/${oid}`, { body: { settings: { modules: { magic_link: false } } } })
  assert.equal(orgSettings.status, 400) // TES-677: the organization PATCH takes no switches at all
  const proj = await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { magic_link: false } } })
  assert.equal(proj.status, 400)
  assert.equal(proj.json.error.code, 'instance_only_module')
  // A stored organization value (from before) is ignored: the instance alone decides.
  app.identity.orgs.update(oid, { settings: { ...app.identity.orgs.get(oid)!.settings, modules: { magic_link: false } } })
  app.admin.settings.set('instance.modules', { ...(app.admin.settings.get<Record<string, boolean>>('instance.modules') ?? {}), magic_link: true })
  assert.equal(moduleEnabled(app, 'magic_link', pid), true)
  app.identity.orgs.update(oid, { settings: { ...app.identity.orgs.get(oid)!.settings, modules: {} } })
  app.admin.settings.set('instance.modules', { ...(app.admin.settings.get<Record<string, boolean>>('instance.modules') ?? {}), magic_link: false })
})

test('turn the magic link on in Server admin › Sign-in methods (one switch: the module)', async () => {
  const bad = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { google: true } } })
  assert.equal(bad.status, 400)
  const dry = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true }, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.changed, { magic_link: true })
  assert.equal(moduleEnabled(app, 'magic_link'), false, 'a dry run saves nothing')
  const r = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(moduleEnabled(app, 'magic_link'), true)
  assert.equal((await call('GET', '/v1/instance/modules')).json.modules.find((m: any) => m.name === 'magic_link').enabled, true)
  assert.equal(events('instance.sign_in_methods_updated')[0].details.changes.magic_link, true)
  assert.deepEqual((await call('GET', '/v1/auth/status', { anonymous: true })).json.signIn, { password: true, magicLink: true })
  // Non-admins are refused.
  const ed = await call('GET', '/v1/instance/sign-in-methods', { cookie: member.cookie, csrf: member.csrf })
  assert.equal(ed.status, 403)
  const edw = await call('PATCH', '/v1/instance/sign-in-methods', { cookie: member.cookie, csrf: member.csrf, body: { methods: { magic_link: false } } })
  assert.equal(edw.status, 403)
  assert.equal(moduleEnabled(app, 'magic_link'), true)
})

test('TES-687: the module switch refuses the magic link (one write path: the sign-in methods) and still lists it', async () => {
  const stored = () => JSON.stringify(app.admin.settings.get('instance.modules') ?? null)
  const before = stored()
  const n = events('instance.modules').length
  for (const value of [false, true, null]) {
    // Named with another module: nothing is written, the other module neither.
    const r = await call('PATCH', '/v1/instance/modules', { body: { modules: { magic_link: value, calendar: true } } })
    assert.equal(r.status, 400, String(value))
    assert.equal(r.json.error.code, 'bad_request')
    assert.equal(r.json.error.details.module, 'magic_link')
    assert.match(r.json.error.hint, /PATCH \/v1\/instance\/sign-in-methods/)
    assert.match(r.json.error.hint, /section: "signin"/)
  }
  assert.equal(stored(), before, 'nothing was written')
  assert.equal(events('instance.modules').length, n, 'no activity entry')
  assert.equal(moduleEnabled(app, 'magic_link'), true)
  // Reading the modules still lists it with its state and the page that owns its switch.
  const m = (await call('GET', '/v1/instance/modules')).json.modules.find((x: any) => x.name === 'magic_link')
  assert.deepEqual([m.enabled, m.instanceOnly, m.manage.path], [true, true, '/instance/sign-in'])
  // A non-admin gets the 403 of the route first.
  assert.equal((await call('PATCH', '/v1/instance/modules', { cookie: member.cookie, csrf: member.csrf, body: { modules: { magic_link: false } } })).status, 403)
  // Other modules are still switched here.
  assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: { calendar: null } } })).status, 200)
})

test('no enumeration: the same answer for known and unknown addresses; only a known active account gets mail', async () => {
  const b = browser()
  const before = smtp.sent.length
  const unknown = await askLink(b, 'nobody@signin.test')
  const known = await askLink(b, MEMBER)
  assert.equal(unknown.status, 200)
  assert.deepEqual(unknown.json, known.json)
  assert.equal(smtp.sent.length, before + 1)
  assert.ok(linkOf(MEMBER))
  // The nonce cookie: HttpOnly, SameSite=Strict, only for the magic-link routes; the same nonce for both requests.
  const ck = known.cookies.find((c) => c.startsWith('separe_signin='))!
  assert.match(ck, /HttpOnly/i); assert.match(ck, /SameSite=Strict/i); assert.match(ck, /Path=\/v1\/auth\/magic-link/)
  assert.equal(unknown.cookies.find((c) => c.startsWith('separe_signin='))!.split(';')[0], ck.split(';')[0])
  // Rows for both: the limits count unknown addresses too.
  const rows = app.admin.db.prepare('SELECT user_id, token_hash FROM magic_links').all() as { user_id: string | null; token_hash: string | null }[]
  assert.ok(rows.some((r) => r.user_id === null && r.token_hash === null))
  assert.ok(rows.some((r) => r.user_id === member.user.id && r.token_hash))
  // The activity: auth.magic_link_sent for the account only (never for unknown addresses).
  const sent = events('auth.magic_link_sent')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].target?.id, member.user.id)
  // A bad address is a 400 for everyone; a bad remember flag too.
  assert.equal((await b.req('POST', '/v1/auth/magic-link', { email: 'not-an-address' })).status, 400)
  assert.equal((await b.req('POST', '/v1/auth/magic-link', { email: MEMBER, remember: 'yes' })).status, 400)
})

test('the email: an account email, no unsubscribe, the link only in the message; never kept in the email log', async () => {
  const m = [...smtp.sent].reverse().find((x) => x.tag === 'magic-link')!
  assert.equal(m.subject, 'Sign in to Separe')
  assert.ok(!Object.keys(m.headers ?? {}).some((k) => /^list-unsubscribe/i.test(k)), 'no List-Unsubscribe')
  assert.doesNotMatch(m.text, /unsubscribe/i)
  assert.match(m.text, /http:\/\/cms\.test\/admin\/sign-in\/link#ticket=/)
  const row = app.admin.db.prepare("SELECT source, sensitive, body, status FROM email_messages WHERE tag = 'magic-link' ORDER BY created_at DESC LIMIT 1").get() as any
  assert.equal(row.source, 'account')
  assert.ok(row.sensitive)
  assert.equal(row.status, 'sent')
  assert.equal(row.body, null, 'the body is gone once it was sent')
  // The log over HTTP shows no link either.
  const log = (await call('GET', '/v1/instance/email/messages')).json
  assert.doesNotMatch(JSON.stringify(log), /#ticket=[A-Za-z0-9_-]{10}/)
})

test('a link signs in once, in the browser that asked; a wrong browser does not use it up', async () => {
  const mine = browser()
  await askLink(mine, MEMBER, { remember: true })
  const ticket = linkOf(MEMBER)!
  // Another browser (no nonce) and a browser with another nonce: refused, and the link still works afterwards.
  const other = browser()
  const r1 = await other.req('POST', '/v1/auth/magic-link/verify', { ticket })
  assert.equal(r1.status, 403)
  assert.equal(r1.json.error.code, 'magic_link_other_browser')
  const third = browser()
  await askLink(third, 'nobody2@signin.test') // gets a nonce of its own
  assert.equal((await third.req('POST', '/v1/auth/magic-link/verify', { ticket })).json.error.code, 'magic_link_other_browser')
  const failed = events('auth.login_failed').filter((e) => e.details.method === 'magic_link')
  assert.equal(failed[0].details.reason, 'other_browser')
  // The right browser signs in: a remembered session, auth.login with method magic_link, the address verified.
  const ok = await mine.req('POST', '/v1/auth/magic-link/verify', { ticket })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.user.email, MEMBER)
  const session = ok.cookies.find((c) => c.startsWith('separe_session='))!
  assert.match(session, /Max-Age=\d+/, 'Remember me: a persistent cookie')
  assert.ok(ok.cookies.some((c) => c.startsWith('separe_signin=') && /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)), 'the nonce cookie is dropped')
  const login = events('auth.login')[0]
  assert.equal(login.details.method, 'magic_link')
  assert.equal(login.details.remember, true)
  assert.ok(app.admin.userById(member.user.id)!.emailVerifiedAt)
  const me = await mine.req('GET', '/v1/auth/me')
  assert.equal(me.json.user.email, MEMBER)
  assert.equal(me.json.session.remember, true)
  // Single use.
  const again = await mine.req('POST', '/v1/auth/magic-link/verify', { ticket })
  assert.equal(again.status, 400)
  assert.equal(again.json.error.code, 'magic_link_invalid')
  // The sign-in history shows the method.
  const ins = (await call('GET', `/v1/instance/users/${member.user.id}/sign-ins`)).json
  assert.ok(JSON.stringify(ins).includes('magic_link'))
})

test('without Remember me the session ends with the browser; a sign-in cannot turn Remember me on', async () => {
  const b = browser()
  await askLink(b, MEMBER)
  const ticket = linkOf(MEMBER)!
  const ok = await b.req('POST', '/v1/auth/magic-link/verify', { ticket, remember: true })
  assert.equal(ok.status, 200, ok.text)
  assert.doesNotMatch(ok.cookies.find((c) => c.startsWith('separe_session='))!, /Max-Age/i)
})

test('forged, modified and expired links fail; a new link makes the older ones stop working after a sign-in', async () => {
  const b = browser()
  await askLink(b, MEMBER)
  const t1 = linkOf(MEMBER)!
  await askLink(b, MEMBER)
  const t2 = linkOf(MEMBER)!
  assert.notEqual(t1, t2)
  for (const ticket of ['x'.repeat(43), t2.slice(0, -1) + (t2.endsWith('A') ? 'B' : 'A'), t2.slice(0, 20), '', null, 42, `${t2}=`]) {
    const r = await b.req('POST', '/v1/auth/magic-link/verify', { ticket })
    assert.equal(r.status, 400, String(ticket))
    assert.equal(r.json.error.code, 'magic_link_invalid')
  }
  // Expired: the row's expiry is in the past.
  app.admin.db.prepare("UPDATE magic_links SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash IS NOT NULL AND used_at IS NULL AND expires_at > ?").run(new Date().toISOString())
  const exp = await b.req('POST', '/v1/auth/magic-link/verify', { ticket: t2 })
  assert.equal(exp.json.error.code, 'magic_link_invalid')
  assert.equal(events('auth.login_failed')[0].details.reason, 'link_expired')
  // Two fresh links; signing in with one ends the other.
  await askLink(b, MEMBER); const a1 = linkOf(MEMBER)!
  await askLink(b, MEMBER); const a2 = linkOf(MEMBER)!
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket: a2 })).status, 200)
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket: a1 })).json.error.code, 'magic_link_invalid')
})

test('rate limits per address and per IP are counted in the database, for unknown addresses too', async () => {
  forgetLimits()
  // Per address and network: PAIR_LIMITS[0] requests in 15 minutes, then 429 with Retry-After, the same for an unknown
  // address (+tag and case ignored). Another network is not affected (test/sign-in-review.test.ts).
  const n = PAIR_LIMITS[0].limit
  const one = browser()
  for (let i = 0; i < n; i++) assert.equal((await one.req('POST', '/v1/auth/magic-link', { email: i % 2 ? 'ghost+x@signin.test' : 'GHOST@signin.test' })).status, 200)
  const over = await one.req('POST', '/v1/auth/magic-link', { email: 'ghost@signin.test' })
  assert.equal(over.status, 429)
  assert.equal(over.json.error.code, 'rate_limited')
  assert.ok(Number(over.headers.get('retry-after')) > 0)
  // Per IP: one network, many addresses.
  const net = browser()
  for (let i = 0; i < IP_LIMITS[0].limit; i++) assert.equal((await net.req('POST', '/v1/auth/magic-link', { email: `someone${i}@signin.test` })).status, 200, `request ${i}`)
  const ipOver = await net.req('POST', '/v1/auth/magic-link', { email: 'another@signin.test' })
  assert.equal(ipOver.status, 429)
  // Kept in the database: another process on the same database (a second App) sees the same counts.
  const other = new App(loadConfig({ dataDir: app.config.dataDir, publicUrl: 'http://cms.test' }))
  try {
    assert.throws(() => requestMagicLink(other, { email: 'ghost@signin.test', ip: one.ip, nonce: 'n'.repeat(43), remember: false }), (e: any) => e.code === 'rate_limited')
  } finally { other.admin.db.close() }
  // Rows older than a day are deleted by the cleanup job.
  assert.equal(pruneMagicLinks(app, Date.now() + 2 * 864e5) > 0, true)
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM magic_links').get() as { n: number }).n, 0)
})

test('2FA is still asked after the link; the session records magic_link+totp', async () => {
  const tf = await h.member('twofactor@signin.test', 'editor')
  const setup = await call('POST', '/v1/auth/2fa/setup', { cookie: tf.cookie, csrf: tf.csrf, body: { password: 'member-password-1' } })
  assert.equal(setup.status, 200, setup.text)
  const secret = base32Decode(setup.json.secret)
  assert.equal((await call('POST', '/v1/auth/2fa/enable', { cookie: tf.cookie, csrf: tf.csrf, body: { code: totp(secret) } })).status, 200)
  const b = browser()
  await askLink(b, 'twofactor@signin.test', { remember: true })
  const r = await b.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('twofactor@signin.test') })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.twoFactorRequired, true)
  assert.ok(!r.cookies.some((c) => c.startsWith('separe_session=')), 'no session before the second factor')
  const wrong = await b.req('POST', '/v1/auth/login/2fa', { challenge: r.json.challenge, code: '000000' })
  assert.equal(wrong.status, 401)
  assert.equal(events('auth.login_failed')[0].details.method, 'magic_link+totp')
  const done = await b.req('POST', '/v1/auth/login/2fa', { challenge: r.json.challenge, code: totp(secret, Date.now() + 30_000) })
  assert.equal(done.status, 200, done.text)
  assert.equal(events('auth.login')[0].details.method, 'magic_link+totp')
  assert.equal(events('auth.login')[0].details.remember, true)
})

test('disabled accounts get no link, and a link stops working when the account is disabled', async () => {
  const d = await h.member('disabled@signin.test', 'viewer')
  const b = browser()
  await askLink(b, 'disabled@signin.test')
  const ticket = linkOf('disabled@signin.test')!
  assert.ok(ticket)
  assert.equal((await call('PATCH', `/v1/instance/users/${d.user.id}`, { body: { status: 'disabled' } })).status, 200)
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket })).json.error.code, 'magic_link_invalid')
  const before = linksTo('disabled@signin.test')
  const again = await askLink(b, 'disabled@signin.test')
  assert.equal(again.status, 200, 'the same answer')
  assert.equal(linksTo('disabled@signin.test'), before, 'no mail to a disabled account')
})

test('a link to an address that changed since does not sign in', async () => {
  const u = await h.member('moving@signin.test', 'viewer')
  const b = browser()
  await askLink(b, 'moving@signin.test')
  const ticket = linkOf('moving@signin.test')!
  assert.equal((await call('PATCH', `/v1/instance/users/${u.user.id}`, { body: { email: 'moved@signin.test', currentPassword: 'owner-password-1' } })).status, 200)
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket })).json.error.code, 'magic_link_invalid')
})

test('a member of a suspended organization signs in with a link as with a password (its projects stay read-only)', async () => {
  const oid = app.identity.orgs.ofProject(pid)!
  assert.equal((await call('PATCH', `/v1/organizations/${oid}`, { body: { suspended: true } })).status, 200)
  try {
    const b = browser()
    await askLink(b, MEMBER)
    const r = await b.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf(MEMBER) })
    assert.equal(r.status, 200, r.text)
    const pw = await h.login(MEMBER, 'member-password-1')
    assert.equal(pw.status, 200)
    // Writes in the suspended organization's project: refused alike for both sessions.
    const write = (cookie: string, csrf: string) => call('POST', `/p/${pid}/v1/data/mutate/production`, { cookie, csrf, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
    const viaLink = await write(b.jar.has('separe_session') ? `separe_session=${b.jar.get('separe_session')}` : '', b.csrf)
    const viaPassword = await write(pw.cookie, pw.csrf)
    assert.equal(viaLink.status, viaPassword.status)
    assert.equal(viaLink.json.error?.code, viaPassword.json.error?.code)
  } finally {
    await call('PATCH', `/v1/organizations/${oid}`, { body: { suspended: false } })
  }
})

test('invitations: with the magic link on, a new person joins without a password; an active account must sign in', async () => {
  const inv = await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'joiner@signin.test', role: 'editor' } })
  assert.equal(inv.status, 201, inv.text)
  const invite = [...smtp.sent].reverse().find((m) => [m.to].flat().includes('joiner@signin.test'))!
  const ticket = /ticket=([^&\s"]+)/.exec(invite.text)![1]
  const b = browser()
  const preview = await b.req('POST', '/v1/auth/accept-invite/check', { ticket })
  assert.equal(preview.json.invitation.accountExists, false)
  const acc = await b.req('POST', '/v1/auth/accept-invite', { ticket, name: 'Joiner' })
  assert.equal(acc.status, 200, acc.text)
  const u = app.admin.userByEmail('joiner@signin.test')!
  assert.equal(u.passwordHash, null, 'no password')
  assert.equal(u.status, 'active')
  assert.equal(events('auth.login')[0].details.method, 'invitation')
  // Later sign-ins: by link.
  const later = browser()
  await askLink(later, 'joiner@signin.test')
  assert.equal((await later.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf('joiner@signin.test') })).status, 200)
  // An invitation to another project for this (passwordless, active) account cannot be accepted without signing in.
  const proj = await call('POST', '/v1/projects', { body: { name: 'Invite target' } })
  assert.ok(proj.status < 300, proj.text)
  const pid2 = proj.json.project?.id ?? proj.json.id
  const inv3 = await call('POST', `/v1/projects/${pid2}/invitations`, { body: { email: 'joiner@signin.test', role: 'viewer' } })
  assert.equal(inv3.status, 201, inv3.text)
  const t3 = /ticket=([^&\s"]+)/.exec([...smtp.sent].reverse().find((m) => [m.to].flat().includes('joiner@signin.test') && m.tag !== 'magic-link')!.text)![1]
  const anon = browser()
  assert.equal((await anon.req('POST', '/v1/auth/accept-invite/check', { ticket: t3 })).json.invitation.accountExists, true)
  const noSession = await anon.req('POST', '/v1/auth/accept-invite', { ticket: t3 })
  assert.equal(noSession.status, 409)
  assert.equal(noSession.json.error.code, 'login_required')
  assert.equal((await later.req('POST', '/v1/auth/accept-invite', { ticket: t3 })).status, 200, 'signed in with a link, the invitation is accepted')
})

test('the lock-out guard: password sign-in goes off only with every check met', async () => {
  // TES-537 (part B): a person confirms turning password sign-in off (here with the password).
  const off = () => call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false }, currentPassword: 'owner-password-1' } })
  const checks = (r: { json: any }) => Object.fromEntries((r.json.error?.details?.checks ?? []).map((c: any) => [c.id, c.ok]))
  // Both off at once: never.
  const both = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false, magic_link: false } } })
  assert.equal(both.status, 409)
  assert.equal(both.json.error.code, 'sign_in_lockout')
  // No test email yet, owner not verified (the fake SMTP transport delivers).
  let r = await off()
  assert.equal(r.status, 409)
  assert.match(r.json.error.hint, /separe-server instance on password/)
  assert.deepEqual(checks(r), { magic_link: true, transport: true, test_email: false, verified_address: false })
  // The dev inbox does not count as delivering.
  const real = app.identity.mailer.transport
  app.identity.mailer.transport = { name: 'capture', send: async () => ({ id: 'c' }) }
  assert.equal(checks(await off()).transport, false)
  // TES-820: with no transport (the server log) the magic link is on but cannot be used: its check says so too.
  app.identity.mailer.transport = { name: 'log', send: async () => ({ id: 'l' }) }
  const logOnly = checks(await off())
  assert.equal(logOnly.magic_link, false)
  assert.equal(logOnly.transport, false)
  const noMail = (await call('GET', '/v1/instance/sign-in-methods')).json
  assert.equal(noMail.methods.find((m: any) => m.id === 'magic_link').usable, false)
  assert.equal(noMail.passwordOff.checks.find((c: any) => c.id === 'magic_link').ok, false, 'the chip and the checklist agree')
  app.identity.mailer.transport = real
  // A test email delivered through this transport.
  assert.equal((await call('POST', '/v1/instance/email/test', { body: {} })).status, 200)
  assert.deepEqual(checks(await off()), { magic_link: true, transport: true, test_email: true, verified_address: false })
  // The view lists the same checks for the person looking.
  const view = (await call('GET', '/v1/instance/sign-in-methods')).json
  assert.equal(view.passwordOff.checks.find((c: any) => c.id === 'verified_address').ok, false)
  // The owner verifies their address by signing in once with a link (the page sends one).
  const ob = browser()
  await askLink(ob, OWNER)
  assert.equal((await ob.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf(OWNER) })).status, 200)
  // A dry run checks without saving; then it goes off.
  const dry = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false }, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(passwordSignInEnabled(app), true)
  r = await off()
  assert.equal(r.status, 200, r.text)
  assert.equal(passwordSignInEnabled(app), false)
  assert.deepEqual((await call('GET', '/v1/auth/status', { anonymous: true })).json.signIn, { password: false, magicLink: true })
})

test('password off: password sign-in, resets and new passwords are refused; stored passwords are kept', async () => {
  const hashBefore = app.admin.userByEmail(MEMBER)!.passwordHash
  const login = await h.login(MEMBER, 'member-password-1')
  assert.equal(login.status, 403)
  assert.equal(login.json.error.code, 'password_sign_in_disabled')
  const unknown = await h.login('nobody@signin.test', 'whatever-password')
  assert.equal(unknown.status, 403, 'the same answer for an unknown address')
  assert.equal((await call('POST', '/v1/auth/forgot-password', { anonymous: true, body: { email: MEMBER } })).json.error.code, 'password_sign_in_disabled')
  assert.equal((await call('POST', '/v1/auth/reset-password', { anonymous: true, body: { ticket: 'x', password: 'another-password-1' } })).json.error.code, 'password_sign_in_disabled')
  assert.deepEqual((await call('POST', '/v1/auth/reset-password/check', { anonymous: true, body: { ticket: 'x' } })).json, { valid: false, reason: 'password_sign_in_disabled' })
  assert.equal((await call('POST', `/v1/instance/users/${member.user.id}/reset-link`, { body: {} })).json.error.code, 'password_sign_in_disabled')
  assert.equal((await call('PATCH', `/v1/instance/users/${member.user.id}`, { body: { password: 'another-password-1' } })).json.error.code, 'password_sign_in_disabled')
  assert.equal((await call('POST', '/v1/instance/users', { body: { email: 'new@signin.test', password: 'another-password-1' } })).json.error.code, 'password_sign_in_disabled')
  assert.equal(app.admin.userByEmail(MEMBER)!.passwordHash, hashBefore, 'the stored password is kept')
  // Invitations: no password can be chosen.
  await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'pwless@signin.test', role: 'viewer' } })
  const t = /ticket=([^&\s"]+)/.exec([...smtp.sent].reverse().find((m) => [m.to].flat().includes('pwless@signin.test'))!.text)![1]
  const withPw = await browser().req('POST', '/v1/auth/accept-invite', { ticket: t, password: 'a-password-123' })
  assert.equal(withPw.status, 403)
  assert.equal(withPw.json.error.code, 'password_sign_in_disabled')
  assert.equal((await browser().req('POST', '/v1/auth/accept-invite', { ticket: t })).status, 200)
  // Signing in with a link still works.
  const b = browser()
  await askLink(b, MEMBER)
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf(MEMBER) })).status, 200)
})

test('password off: the magic link cannot be turned off, by the page (dry run too), and the modules switch never takes it', async () => {
  const page = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: false } } })
  assert.equal(page.status, 409)
  assert.equal(page.json.error.code, 'sign_in_lockout')
  const dry = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: false }, dryRun: true } })
  assert.equal(dry.json.error.code, 'sign_in_lockout', 'a dry run runs the same guard')
  // TES-687: the modules switch refuses the magic link whatever the value (no second path around the guard).
  for (const value of [false, null]) {
    const mods = await call('PATCH', '/v1/instance/modules', { body: { modules: { magic_link: value } } })
    assert.equal(mods.status, 400)
    assert.match(mods.json.error.hint, /sign-in-methods/)
  }
  assert.equal(moduleEnabled(app, 'magic_link'), true)
  // Nor can Server admin › Email switch to a transport that delivers nothing.
  for (const kind of ['log', 'capture']) {
    const r = await call('PATCH', '/v1/instance/email', { body: { kind } })
    assert.equal(r.status, 409, kind)
    assert.equal(r.json.error.code, 'sign_in_lockout')
  }
  assert.equal((await call('DELETE', '/v1/instance/email')).json.error.code, 'sign_in_lockout')
})

test('password off and email broken: the sign-in screen tells admins how to recover', async () => {
  smtp.fail = true
  try {
    const b = browser()
    await askLink(b, MEMBER)
    await settle(80)
    const st = (await call('GET', '/v1/auth/status', { anonymous: true })).json.signIn
    assert.equal(st.password, false)
    assert.match(st.recovery.hint, /separe-server instance on password/)
    assert.equal(st.recovery.command, 'separe-server instance on password')
    // No transport at all: no links can be asked for, and the same recovery.
    const real = app.identity.mailer.transport
    app.identity.mailer.transport = { name: 'log', send: async () => ({}) }
    try {
      const st2 = (await call('GET', '/v1/auth/status', { anonymous: true })).json.signIn
      assert.equal(st2.magicLink, false)
      assert.ok(st2.recovery)
      const r = await browser().req('POST', '/v1/auth/magic-link', { email: MEMBER })
      assert.equal(r.status, 503)
      assert.equal(r.json.error.code, 'magic_link_unavailable')
      assert.match(r.json.error.hint, /separe-server instance on password/)
    } finally { app.identity.mailer.transport = real }
  } finally { smtp.fail = false }
})

test('recovery: separe-server instance on password, on the server, turns password sign-in back on', async () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'instance', ...args], {
    encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: app.config.dataDir, SEPARE_PUBLIC_URL: '', SEPARE_ENV_FILE: 'none', SEPARE_TRUSTED_PROXIES: '' }, timeout: 60_000,
  })
  // The refusals before the data directory is opened run in-process (instanceCli); the lockout guard, the way back in
  // and what the running server sees are spawned: another process on this server's data.
  const { instanceCli } = await import('../src/cli/instance.ts')
  assert.equal((await inProcess(() => instanceCli(['on']))).code, 2, 'on needs a method')
  const bad = await inProcess(() => instanceCli(['on', 'google', '--json']))
  assert.equal(bad.code, 1)
  assert.equal(JSON.parse(bad.all).error.code, 'unknown_module')
  // Turning the magic link off while password sign-in is off: refused here too.
  const lock = cli('off', 'magic_link', '--json')
  assert.equal(lock.status, 1)
  assert.equal(JSON.parse(lock.stderr || lock.stdout).error.code, 'sign_in_lockout')
  assert.match(cli().stdout, /off\s+password\s+sign-in/)
  const on = cli('on', 'password', '--json')
  assert.equal(on.status, 0, on.stderr)
  assert.equal(JSON.parse(on.stdout).signIn.find((m: any) => m.id === 'password').enabled, true)
  // The running server sees it (the settings store reads the database again).
  await settle(50)
  const stored = app.admin.db.prepare('SELECT value FROM meta WHERE key = ?').get(SIGN_IN_KEY) as { value: string } | undefined
  assert.equal(JSON.parse(stored!.value).password, undefined)
  assert.equal(events('instance.sign_in_methods_updated').some((e) => e.actor.label === 'separe instance'), true)
  // From the CLI, password off needs an instance admin with a verified address (the owner has one) and the other checks;
  // the CLI's own process has no delivered test email through a delivering transport, so it is refused.
  const offCli = cli('off', 'password', '--json')
  assert.equal(offCli.status, 1)
  assert.equal(JSON.parse(offCli.stderr || offCli.stdout).error.code, 'sign_in_lockout')
})

test('people only: tokens, agents and MCP never ask for or use a link', async () => {
  const tok = await h.token(['content:read', 'admin'])
  const r = await call('POST', '/v1/auth/magic-link', { token: tok, body: { email: MEMBER } })
  assert.ok(r.status === 401 || r.status === 403, String(r.status))
  const v = await call('POST', '/v1/auth/magic-link/verify', { token: tok, body: { ticket: 'x'.repeat(43) } })
  assert.ok(v.status === 401 || v.status === 403)
  // Cross-origin POSTs (login CSRF) are refused.
  const x = await call('POST', '/v1/auth/magic-link', { anonymous: true, headers: { origin: 'https://evil.example' }, body: { email: MEMBER } })
  assert.equal(x.status, 403)
  assert.equal(x.json.error.code, 'cross_origin')
  // MCP: no tool asks for a link; call_api cannot reach the route.
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string
  let rid = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: ++rid, method, params } })).json
  const tools = (await rpc(pat, 'tools/list')).result.tools as { name: string; description: string }[]
  assert.ok(!tools.some((t) => /magic.?link/i.test(t.name)))
  const viaApi = await rpc(pat, 'tools/call', { name: 'call_api', arguments: { method: 'POST', path: '/v1/auth/magic-link', body: { email: MEMBER } } })
  assert.ok(viaApi.result?.isError || viaApi.error, 'call_api refuses the route')
})

test('MCP: an instance admin\'s agent reads and changes the methods under the same guard; others are refused', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'sign-in agent' } })).json.secret as string
  const readOnly = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'reader', permissions: ['content:read'] } })).json.secret as string
  const edPat = (await call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'mine' } })).json.secret as string
  const projectToken = await h.token(['content:read', 'content:write', 'admin'])
  let rid = 100
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } } })).json
    if (r.error) return { ok: false, data: r.error }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const get = await tool(pat, 'get_settings', { scope: 'instance', section: 'signin' })
  assert.ok(get.ok, JSON.stringify(get.data))
  assert.deepEqual(get.data.methods.map((m: any) => m.id), ['password', 'magic_link'])
  const about = await tool(pat, 'get_settings', { scope: 'instance', section: 'signin', about: true })
  assert.match(about.data.sections.signin.about, /sign_in_lockout/)
  const noConfirm = await tool(pat, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: true } } })
  assert.equal(noConfirm.data.code, 'confirmation_required')
  // The guard holds for agents: the magic link cannot go off while... (password is on now, so it can; then back on).
  const off = await tool(pat, 'update_settings', { scope: 'instance', section: 'signin', value: { magic_link: false }, confirm: true })
  assert.ok(off.ok, JSON.stringify(off.data))
  assert.equal(moduleEnabled(app, 'magic_link'), false)
  const both = await tool(pat, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { password: false } }, confirm: true })
  assert.equal(both.ok, false)
  assert.equal(both.data.code, 'sign_in_lockout')
  const dry = await tool(pat, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: true } }, dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.data))
  assert.equal(moduleEnabled(app, 'magic_link'), false)
  const on = await tool(pat, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: true } }, confirm: true })
  assert.ok(on.ok, JSON.stringify(on.data))
  assert.equal(moduleEnabled(app, 'magic_link'), true)
  // A read-only agent credential reads but cannot change.
  const roGet = await tool(readOnly, 'get_settings', { scope: 'instance', section: 'signin' })
  const roSet = await tool(readOnly, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: false } }, confirm: true })
  assert.equal(roSet.ok, false, JSON.stringify(roSet.data))
  void roGet
  // A non-admin's agent and a project token: no instance settings at all.
  assert.equal((await tool(edPat, 'get_settings', { scope: 'instance', section: 'signin' })).ok, false)
  assert.equal((await tool(edPat, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: false } }, confirm: true })).ok, false)
  assert.equal((await tool(projectToken, 'update_settings', { scope: 'instance', section: 'signin', value: { methods: { magic_link: false } }, confirm: true })).ok, false)
  assert.equal(moduleEnabled(app, 'magic_link'), true)
})

test('module off: the routes answer 404 and the sign-in screen offers no link', async () => {
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: false } } })).status, 200)
  assert.equal((await browser().req('POST', '/v1/auth/magic-link', { email: MEMBER })).json.error.code, 'module_disabled')
  assert.equal((await browser().req('POST', '/v1/auth/magic-link/verify', { ticket: 'x'.repeat(43) })).json.error.code, 'module_disabled')
  assert.equal((await call('GET', '/v1/auth/status', { anonymous: true })).json.signIn.magicLink, false)
  // Invitations need a password again.
  await call('POST', `/v1/projects/${pid}/invitations`, { body: { email: 'pwagain@signin.test', role: 'viewer' } })
  const t = /ticket=([^&\s"]+)/.exec([...smtp.sent].reverse().find((m) => [m.to].flat().includes('pwagain@signin.test'))!.text)![1]
  assert.equal((await browser().req('POST', '/v1/auth/accept-invite', { ticket: t })).status, 400)
})

test('an account without a password confirms two-factor setup with a link (a recent sign-in is not enough)', async () => {
  const u = app.admin.userByEmail('joiner@signin.test')!
  assert.equal(u.passwordHash, null)
  const fresh = app.admin.createSession(u.id)
  const r = await call('POST', '/v1/auth/2fa/setup', { cookie: `separe_session=${fresh.cookie}`, csrf: fresh.csrf, body: {} })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.link, true, 'a confirmation link is offered')
  // A password check alone has nothing to check for an account without one.
  assert.equal(await app.identity.reauth(u, '').then(() => 'ok', (e) => e.code), 'no_password')
})
