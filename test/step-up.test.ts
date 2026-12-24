// TES-537 (part B): one step-up confirmation ("Confirm it's you") for every sensitive change: the password, a two-factor
// code, a confirmation link by email (this browser and this session, once, 10 minutes) or a sign-in of the last 10
// minutes. Never tokens, agents, MCP or a session that sees as someone else.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signInHarness, settle } from './sign-in-helpers.ts'
import { sha256 } from '../src/lib/ids.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { STEP_UP_WINDOW_MS } from '../src/auth/step-up.ts'
import { setSignInMethods, passwordSignInEnabled } from '../src/auth/sign-in-methods.ts'

const h = await signInHarness()
test.after(() => h.cleanup())
const { app, call, smtp, browser, linkOf, forgetLimits } = h
const old = () => new Date(Date.now() - 11 * 60e3).toISOString()
/** Every session signed in more than 10 minutes ago (no "recent sign-in"). */
const ageSessions = () => app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(old())

/** A signed-in browser of `email` (a password account, or a passwordless one through a sign-in link). */
async function signedIn(email: string, password?: string) {
  const b = browser()
  if (password) {
    const r = await b.req('POST', '/v1/auth/login', { email, password })
    assert.equal(r.status, 200, r.text)
  } else {
    forgetLimits()
    await b.req('POST', '/v1/auth/magic-link', { email }); await settle()
    assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket: linkOf(email) })).status, 200)
  }
  return b
}
const setup2fa = (b: ReturnType<typeof browser>, body: Record<string, unknown> = {}) => b.req('POST', '/v1/auth/2fa/setup', body)
async function askLink(b: ReturnType<typeof browser>, action = 'two-factor') {
  const r = await b.req('POST', '/v1/auth/step-up/link', { action })
  assert.equal(r.status, 200, r.text)
  await settle()
}

test('setup: the magic link on, a passwordless person', async () => {
  assert.equal((await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { magic_link: true } } })).status, 200)
  assert.equal((await call('POST', '/v1/instance/users', { body: { email: 'nopw@step.test' } })).status, 201)
  const inv = [...smtp.sent].reverse().find((m) => [m.to].flat().includes('nopw@step.test'))!
  const t = decodeURIComponent(/ticket=([^&\s"]+)/.exec(inv.text)![1])
  assert.equal((await browser().req('POST', '/v1/auth/accept-invite', { ticket: t })).status, 200)
  assert.equal(app.admin.userByEmail('nopw@step.test')!.passwordHash, null)
})

test('a recent sign-in confirms; after 10 minutes the person confirms again, and the methods say how', async () => {
  const b = await signedIn('nopw@step.test')
  assert.equal((await b.req('GET', '/v1/auth/step-up')).json.recent, true)
  // A fresh sign-in confirms an email change of a passwordless person (here: the confirmation passes and the request
  // fails later, because only instance admins change their own address)…
  assert.equal((await b.req('POST', '/v1/auth/email', { email: 'x@step.test' })).json.error.code, 'instance_admin_required')
  // …but not two-factor setup (TES-537, second review: that takes a link).
  assert.equal((await setup2fa(b)).json.error.code, 'reauth_required')
  ageSessions()
  const st = (await b.req('GET', '/v1/auth/step-up')).json
  assert.deepEqual(st, { confirmed: false, until: null, recent: false, methods: { password: false, code: false, link: true }, remembered: null, remember: null, recovery: null }) // TES-693: nothing to start a remembered confirmation with
  const r = await setup2fa(b)
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(r.json.error.details.link, true)
})

test('the password confirms (wrong one refused)', async () => {
  const m = await h.member('pw@step.test', 'editor')
  void m
  const b = await signedIn('pw@step.test', 'member-password-1')
  ageSessions()
  assert.equal((await setup2fa(b, { currentPassword: 'wrong-password-x' })).json.error.code, 'invalid_credentials')
  assert.equal((await setup2fa(b, {})).json.error.code, 'reauth_required')
  assert.equal((await setup2fa(b, { currentPassword: 'member-password-1' })).status, 200)
})

test('a two-factor code confirms (a wrong one, or the password alone, does not)', async () => {
  const b = await signedIn('pw@step.test', 'member-password-1')
  const s = await setup2fa(b, { currentPassword: 'member-password-1' })
  const secret = base32Decode(s.json.secret)
  const en = await b.req('POST', '/v1/auth/2fa/enable', { code: totp(secret) })
  assert.equal(en.status, 200, en.text)
  ageSessions()
  const change = (body: Record<string, unknown>) => b.req('PATCH', '/v1/auth/me', { password: 'another-password-1', ...body })
  assert.equal((await change({ currentPassword: 'member-password-1' })).json.error.code, 'reauth_required', 'with 2FA on, a code is asked')
  assert.equal((await change({ code: '000000' })).json.error.code, 'invalid_code')
  assert.equal((await change({ code: en.json.recoveryCodes[0] })).status, 200, 'a recovery code confirms too')
  // Turning 2FA off and new recovery codes need a code, whatever else confirmed.
  assert.equal((await b.req('POST', '/v1/auth/2fa/recovery-codes', {})).json.error.code, 'invalid_code')
  assert.equal((await b.req('POST', '/v1/auth/2fa/recovery-codes', { code: en.json.recoveryCodes[1] })).json.error.code, 'invalid_code', 'new recovery codes need the authenticator')
  const codes = await b.req('POST', '/v1/auth/2fa/recovery-codes', { code: totp(secret, Date.now() + 30_000) })
  assert.equal(codes.status, 200, codes.text)
  assert.equal((await b.req('POST', '/v1/auth/2fa/disable', { code: codes.json.recoveryCodes[0] })).status, 200)
})

test('a confirmation link confirms the session that asked, in the browser that asked, once, for 5 minutes', async () => {
  const b = await signedIn('nopw@step.test')
  ageSessions()
  await askLink(b)
  const m = [...smtp.sent].reverse().find((x) => x.tag === 'step-up')!
  assert.equal(m.subject, 'Confirm it\'s you on Separe')
  assert.match(m.text, /change two-factor authentication/)
  assert.ok(!Object.keys(m.headers ?? {}).some((k) => /^list-unsubscribe/i.test(k)))
  const ticket = linkOf('nopw@step.test', 'step-up')!
  // The stored copy never holds the link.
  const row = app.admin.db.prepare("SELECT source, sensitive, body FROM email_messages WHERE tag = 'step-up' ORDER BY created_at DESC LIMIT 1").get() as { source: string; sensitive: number; body: string | null }
  assert.equal(row.source, 'account'); assert.ok(row.sensitive)
  assert.doesNotMatch(row.body ?? '', new RegExp(ticket))
  // Another browser (no nonce), and another session in the same browser (the nonce, but not the session): refused.
  const other = browser()
  other.jar.set('separe_session', b.jar.get('separe_session')!); other.csrf = b.csrf
  assert.equal((await other.req('POST', '/v1/auth/step-up/verify', { ticket })).json.error.code, 'step_up_other_session')
  const second = await signedIn('nopw@step.test')
  ageSessions()
  second.jar.set('separe_stepup', b.jar.get('separe_stepup')!)
  assert.equal((await second.req('POST', '/v1/auth/step-up/verify', { ticket })).json.error.code, 'step_up_other_session')
  assert.equal((await second.req('GET', '/v1/auth/step-up')).json.confirmed, false)
  // A sign-in ticket is not a confirmation, nor the other way round.
  assert.equal((await b.req('POST', '/v1/auth/magic-link/verify', { ticket })).json.error.code, 'magic_link_invalid')
  // The browser and session that asked.
  const ok = await b.req('POST', '/v1/auth/step-up/verify', { ticket })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.confirmed, true)
  assert.ok(Date.parse(ok.json.until) - Date.now() <= STEP_UP_WINDOW_MS)
  assert.equal((await setup2fa(b)).status, 200)
  assert.equal((await b.req('POST', '/v1/auth/step-up/verify', { ticket })).json.error.code, 'step_up_link_invalid', 'once')
  // The window ends.
  app.admin.db.prepare("UPDATE magic_links SET confirmed_at = ? WHERE kind = 'step_up' AND confirmed_at IS NOT NULL").run(new Date(Date.now() - STEP_UP_WINDOW_MS - 1000).toISOString())
  assert.equal((await setup2fa(b)).json.error.code, 'reauth_required')
  // An expired link.
  await askLink(b)
  const t2 = linkOf('nopw@step.test', 'step-up')!
  app.admin.db.prepare("UPDATE magic_links SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash = ?").run(sha256(t2))
  assert.equal((await b.req('POST', '/v1/auth/step-up/verify', { ticket: t2 })).json.error.code, 'step_up_link_invalid')
  // Forged.
  assert.equal((await b.req('POST', '/v1/auth/step-up/verify', { ticket: 'x'.repeat(43) })).json.error.code, 'step_up_link_invalid')
  // Rate limited per session: three links in 10 minutes (the expired one counts; signedIn() above reset older rows).
  await askLink(b); await askLink(b)
  assert.equal((await b.req('POST', '/v1/auth/step-up/link', {})).status, 429)
})

test('tokens, agents and MCP never confirm; nor does a session that sees as someone else', async () => {
  const tok = await h.token(['content:read', 'admin'])
  assert.ok([401, 403].includes((await call('POST', '/v1/auth/step-up/link', { token: tok, body: {} })).status))
  assert.ok([401, 403].includes((await call('GET', '/v1/auth/step-up', { token: tok })).status))
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'agent' } })).json.secret as string
  const rpc = async (name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token: pat, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
  const viaApi = await rpc('call_api', { method: 'POST', path: '/v1/auth/step-up/link', body: {} })
  assert.ok(viaApi.result?.isError || viaApi.error)
  // In-process calls of agents on routes that need a person: refused.
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const owner = app.admin.userByEmail('owner@sec.test')!
  await assert.rejects(callApi(app, { kind: 'user', user: owner, csrf: '' } as never, { method: 'POST', path: '/v1/auth/2fa/setup', body: {} }), (e: any) => e.code === 'step_up_people_only' || e.status === 401 || e.status === 403)
  // See as another user: refused.
  const target = app.admin.userByEmail('nopw@step.test')!
  const start = await call('POST', '/v1/see-as', { body: { userId: target.id } })
  assert.ok(start.status < 300, start.text)
  const r = await call('POST', '/v1/auth/step-up/link', { body: {} })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'see_as_account_protected')
  await call('DELETE', '/v1/see-as')
})

test('turning password sign-in off needs a confirmation from a person', async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  app.admin.markEmailVerified(owner.id)
  assert.equal((await call('POST', '/v1/instance/email/test', { body: {} })).status, 200)
  ageSessions()
  const r = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false } } })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'reauth_required')
  assert.equal(passwordSignInEnabled(app), true)
  const ok = await call('PATCH', '/v1/instance/sign-in-methods', { body: { methods: { password: false }, currentPassword: 'owner-password-1' } })
  assert.equal(ok.status, 200, ok.text)
  setSignInMethods(app, { password: true }, { actor: null, by: 'test' })
})
