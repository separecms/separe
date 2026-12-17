// 0.94.2 identity guards (review 2026-11-25):
//  TES-596  a new instance admin, a promotion, anyone's password, an instance admin's 2FA reset and a new instance token
//           need the step-up confirmation ("Confirm it's you"); agents and tokens never pass it; instance admins get a notice
//  TES-602  failed sign-ins per network (an IPv4 address, an IPv6 /64) across accounts, refused before the password hash
//  review   instance-wide agent credentials and taking over any account need step-up; known browsers pass the network limit
//  TES-603  removing someone from an organization keeps every project's owner, and only an owner removes an owner
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signInHarness, settle } from './sign-in-helpers.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { hashPassword } from '../src/auth/password.ts'
import { LOGIN_NETWORK_LIMITS } from '../src/identity/service.ts'
import { RateLimiter } from '../src/lib/rate-limit.ts'
import type { CallOpts } from './security-helpers.ts'

const h = await signInHarness()
test.after(() => h.cleanup())
const { app, call, smtp, browser } = h
const PW = 'owner-password-1'
const MPW = 'member-password-1'
const mpwHash = await hashPassword(MPW)
const ageSessions = () => app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - 11 * 60e3).toISOString())
const owner = () => app.admin.userByEmail('owner@sec.test')!
/** The owner in a browser whose sign-in is older than 10 minutes (a stolen session: no recent sign-in, no confirmation). */
async function ownerBrowser() {
  const b = browser()
  const r = await b.req('POST', '/v1/auth/login', { email: 'owner@sec.test', password: PW })
  assert.equal(r.status, 200, r.text)
  ageSessions()
  return b
}
const code = (r: { json: any }) => r.json?.error?.code

test('TES-596: a new instance admin (account, invitation, its new link) and a promotion need step-up; every instance admin hears of it', async () => {
  const b = await ownerBrowser()
  let r = await b.req('POST', '/v1/instance/users', { email: 'evil@guards.test', password: 'attacker-pass-123', isInstanceAdmin: true })
  assert.equal(r.status, 403, r.text)
  assert.equal(code(r), 'reauth_required')
  assert.ok(r.json.error.hint)
  assert.equal(app.admin.userByEmail('evil@guards.test'), undefined)
  assert.equal(code(await b.req('POST', '/v1/instance/users', { email: 'evil@guards.test', password: 'attacker-pass-123', isInstanceAdmin: true, currentPassword: 'wrong-password-1' })), 'invalid_credentials')
  r = await b.req('POST', '/v1/instance/users', { email: 'admin2@guards.test', password: 'admin2-password-1', isInstanceAdmin: true, currentPassword: PW })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.user.isInstanceAdmin, true)
  await settle()
  const notice = smtp.sent.find((m) => [m.to].flat().includes('owner@sec.test') && /admin2@guards\.test was made an instance admin/.test(m.subject))
  assert.ok(notice, 'the instance admins get a security notice')
  // A plain account and a plain invitation need nothing more.
  assert.equal((await b.req('POST', '/v1/instance/users', { email: 'plain@guards.test', password: 'plain-password-1' })).status, 201)
  assert.equal((await b.req('POST', '/v1/instance/invitations', { email: 'invited@guards.test' })).status, 201)
  // Instance admin invitations (both routes) and a new link of one.
  assert.equal(code(await b.req('POST', '/v1/instance/users', { email: 'inv-admin@guards.test', isInstanceAdmin: true })), 'reauth_required')
  assert.equal(code(await b.req('POST', '/v1/instance/invitations', { email: 'inv-admin@guards.test', isInstanceAdmin: true })), 'reauth_required')
  r = await b.req('POST', '/v1/instance/invitations', { email: 'inv-admin@guards.test', isInstanceAdmin: true, currentPassword: PW })
  assert.equal(r.status, 201, r.text)
  const inv = r.json.invitation.id as string
  assert.equal(code(await b.req('POST', `/v1/instance/invitations/${inv}/resend`, {})), 'reauth_required')
  assert.equal((await b.req('POST', `/v1/instance/invitations/${inv}/resend`, { currentPassword: PW })).status, 200)
  // Promotion: refused without a confirmation (also together with a password), then done; a demotion needs none.
  const plain = app.admin.userByEmail('plain@guards.test')!
  for (const body of [{ isInstanceAdmin: true }, { isInstanceAdmin: true, password: 'other-password-12' }, { password: 'other-password-12' }]) {
    const x = await b.req('PATCH', `/v1/instance/users/${plain.id}`, body)
    assert.equal(x.status, 403, x.text)
    assert.equal(code(x), 'reauth_required')
  }
  assert.equal(app.admin.userById(plain.id)!.isInstanceAdmin, false)
  assert.equal((await b.req('PATCH', `/v1/instance/users/${plain.id}`, { isInstanceAdmin: true, currentPassword: PW })).json.user.isInstanceAdmin, true)
  assert.equal((await b.req('PATCH', `/v1/instance/users/${plain.id}`, { isInstanceAdmin: false })).json.user.isInstanceAdmin, false)
  // A rename still needs nothing.
  assert.equal((await b.req('PATCH', `/v1/instance/users/${plain.id}`, { name: 'Plain' })).status, 200)
})

test('TES-596: resetting another instance admin\'s two-factor authentication needs step-up', async () => {
  const a2 = browser()
  assert.equal((await a2.req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })).status, 200)
  const s = await a2.req('POST', '/v1/auth/2fa/setup', { currentPassword: 'admin2-password-1' })
  assert.equal(s.status, 200, s.text)
  assert.equal((await a2.req('POST', '/v1/auth/2fa/enable', { code: totp(base32Decode(s.json.secret)) })).status, 200)
  const id2 = app.admin.userByEmail('admin2@guards.test')!.id
  const b = await ownerBrowser()
  const r = await b.req('DELETE', `/v1/instance/users/${id2}/2fa`)
  assert.equal(r.status, 403, r.text)
  assert.equal(code(r), 'reauth_required')
  assert.equal(app.identity.twoFactorEnabled(id2), true)
  assert.equal((await b.req('DELETE', `/v1/instance/users/${id2}/2fa`, { currentPassword: PW })).status, 200)
  assert.equal(app.identity.twoFactorEnabled(id2), false)
})

test('TES-596: agents, tokens and MCP never create or promote instance admins or mint instance tokens (TES-856: people and invitations of the server are Studio only)', async () => {
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { label: 'admin agent', currentPassword: PW } })
  assert.equal(pat.status, 201, pat.text)
  const secret = pat.json.secret as string
  const body = { email: 'agent-admin@guards.test', password: 'agent-password-1', isInstanceAdmin: true, currentPassword: PW }
  const direct = await call('POST', '/v1/instance/users', { token: secret, body })
  assert.ok([401, 403].includes(direct.status), direct.text) // agent credentials work on /mcp only
  assert.equal(app.admin.userByEmail('agent-admin@guards.test'), undefined)
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const agent = { kind: 'user', user: owner(), agent: { kind: 'personal', id: 'cred', label: 'agent' } } as never
  // TES-856: the server's users, invitations and tokens are Studio only for agents (403 studio_only with the screen).
  const peopleOnly = (e: any) => e.code === 'studio_only' && typeof e.details?.url === 'string' && /\/admin\/instance\//.test(e.details.url)
  await assert.rejects(callApi(app, agent, { method: 'POST', path: '/v1/instance/users', body }), peopleOnly)
  await assert.rejects(callApi(app, agent, { method: 'POST', path: '/v1/instance/invitations', body: { email: 'agent-inv@guards.test', isInstanceAdmin: true, currentPassword: PW } }), peopleOnly)
  const plain = app.admin.userByEmail('plain@guards.test')!
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/instance/users/${plain.id}`, body: { isInstanceAdmin: true, currentPassword: PW } }), peopleOnly)
  await assert.rejects(callApi(app, agent, { method: 'POST', path: '/v1/instance/tokens', body: { scope: 'ops', expiresInDays: 7, currentPassword: PW } }), peopleOnly)
  assert.equal(app.admin.userById(plain.id)!.isInstanceAdmin, false)
  // TES-856: an agent invites nobody to the server through call_api, a plain account neither (studio_only, no link);
  // a person invites in the Studio (the first test).
  const invite = (body: Record<string, unknown>) => call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: '/v1/instance/invitations', body } } } })
  const rpc = await invite({ email: 'agent-invited@guards.test' })
  assert.equal(rpc.json.result?.isError, true, rpc.text)
  assert.match(rpc.text, /studio_only/)
  assert.ok(!rpc.text.includes('inviteUrl') && !/\/invite\//.test(rpc.text), 'no invite link for agents')
  const asAdmin = await invite({ email: 'agent-admin@guards.test', isInstanceAdmin: true })
  assert.equal(asAdmin.json.result?.isError, true, asAdmin.text)
  assert.ok(!app.identity.store.invitations(null).some((i) => i.email === 'agent-invited@guards.test' || i.email === 'agent-admin@guards.test'))
})

test('TES-602: failed sign-ins per network across accounts, refused before the password hash; known browsers and networks still sign in', async () => {
  assert.deepEqual(LOGIN_NETWORK_LIMITS, [{ limit: 50, windowMs: 15 * 60e3 }, { limit: 200, windowMs: 24 * 3600e3 }])
  const saved = app.identity.limits.loginNetwork
  app.identity.limits.loginNetwork = new RateLimiter([{ limit: 3, windowMs: 15 * 60e3 }]) // the same rule, smaller
  try {
    // plain signed in from this /64 before (in another browser); admin2 has a known browser (signed in from another network).
    assert.equal((await browser('2001:db8:1:2::50').req('POST', '/v1/auth/login', { email: 'plain@guards.test', password: 'plain-password-1' })).status, 200)
    const known = browser('2001:db8:1:3::1')
    assert.equal((await known.req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })).status, 200)
    const device = known.jar.get('separe_device')!
    assert.ok(device, 'a known-browser cookie after the sign-in')
    // Three addresses of one IPv6 /64, three accounts: each a first failure for its account and address.
    for (const [i, email] of ['nobody1@guards.test', 'nobody2@guards.test', 'plain@guards.test'].entries()) {
      const r = await browser(`2001:db8:1:2::${i + 1}`).req('POST', '/v1/auth/login', { email, password: 'guessed-password-1' })
      assert.equal(r.status, 401, r.text)
    }
    // An unknown browser is refused from that /64, even with the right password, before the account is looked up.
    const lookup = app.admin.userByEmail.bind(app.admin)
    let lookups = 0
    app.admin.userByEmail = ((e: string) => { if (e === 'admin2@guards.test') lookups++; return lookup(e) }) as typeof app.admin.userByEmail
    const r = await browser('2001:db8:1:2:ffff::9').req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })
    app.admin.userByEmail = lookup
    assert.equal(r.status, 429, r.text)
    assert.equal(code(r), 'rate_limited')
    assert.equal(r.json.error.details.scope, 'network')
    assert.ok(r.json.error.hint)
    assert.ok(Number(r.headers.get('retry-after')) > 0)
    assert.equal(lookups, 0, 'no account lookup and no password hash')
    // The account's known browser signs in from there; another account's cookie or a forged one does not.
    const withCookie = (ip: string, cookie: string) => { const x = browser(ip); x.jar.set('separe_device', cookie); return x }
    const other = browser('2001:db8:1:4::1')
    assert.equal((await other.req('POST', '/v1/auth/login', { email: 'plain@guards.test', password: 'plain-password-1' })).status, 200)
    for (const cookie of [other.jar.get('separe_device')!, `v1.${Date.now()}.${'a'.repeat(22)}.${'b'.repeat(43)}`]) {
      assert.equal((await withCookie('2001:db8:1:2::61', cookie).req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })).status, 429)
    }
    assert.equal((await withCookie('2001:db8:1:2::60', device).req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })).status, 200)
    // A sign-in from this network earlier does not count for a new browser (second review: no record that tells who signs in where).
    assert.equal((await browser('2001:db8:1:2::51').req('POST', '/v1/auth/login', { email: 'plain@guards.test', password: 'plain-password-1' })).status, 429)
    // The second step and the step-up password from that network are refused too, except for a known browser.
    assert.equal(code(await browser('2001:db8:1:2::77').req('POST', '/v1/auth/login/2fa', { challenge: 'nope', code: '123456' })), 'rate_limited')
    const b = await ownerBrowser()
    const ownerDevice = b.jar.get('separe_device')!
    b.jar.delete('separe_device')
    const t = await b.req('POST', '/v1/instance/tokens', { scope: 'ops', expiresInDays: 1, currentPassword: PW }, { 'x-forwarded-for': '2001:db8:1:2::78' })
    assert.equal(t.status, 429, t.text)
    b.jar.set('separe_device', ownerDevice)
    assert.equal((await b.req('POST', '/v1/instance/tokens', { scope: 'ops', expiresInDays: 1, currentPassword: PW }, { 'x-forwarded-for': '2001:db8:1:2::78' })).status, 201)
    // Another network signs in as usual.
    assert.equal((await browser('198.51.100.9').req('POST', '/v1/auth/login', { email: 'admin2@guards.test', password: 'admin2-password-1' })).status, 200)
  } finally { app.identity.limits.loginNetwork = saved }
})

test('TES-596 (review): an instance-wide agent credential (personal token, OAuth grant) needs step-up; a capped one does not', async () => {
  const b = await ownerBrowser()
  const before = smtp.sent.length
  let r = await b.req('POST', '/v1/auth/agent-tokens', { label: 'backdoor', expiresInDays: null })
  assert.equal(r.status, 403, r.text)
  assert.equal(code(r), 'reauth_required')
  r = await b.req('POST', '/v1/auth/agent-tokens', { label: 'Mine', expiresInDays: 30, permissions: ['content:read'], policy: { requireApproval: ['writes'] }, currentPassword: PW })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.token.scope, 'instance')
  const tok = r.json.token.id as string
  await settle()
  assert.ok(smtp.sent.slice(before).some((m) => [m.to].flat().includes('owner@sec.test') && /"Mine" that can administer/.test(m.subject)), 'the instance admins hear of it')
  // One project, capped below admin: nothing to confirm.
  r = await b.req('POST', '/v1/auth/agent-tokens', { label: 'One site', projects: [h.pid], permissions: ['content:read'] })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.token.scope, 'organizations')
  const narrow = r.json.token.id as string
  // A label and a shorter life are free; no expiry, a longer one or other permissions ask again.
  assert.equal((await b.req('PATCH', `/v1/auth/agent-tokens/${tok}`, { label: 'Renamed' })).status, 200)
  for (const body of [{ expiresInDays: null }, { expiresInDays: 365 }, { permissions: ['content:read', 'admin'] }, { permissions: null }, { policy: { requireApproval: [] } }]) {
    assert.equal(code(await b.req('PATCH', `/v1/auth/agent-tokens/${tok}`, body)), 'reauth_required', JSON.stringify(body))
  }
  // Narrowing asks nothing: a shorter life, the same permissions, more approvals.
  assert.equal((await b.req('PATCH', `/v1/auth/agent-tokens/${tok}`, { expiresInDays: 1, permissions: ['content:read'], policy: { requireApproval: ['writes', 'admin.tokens'] } })).status, 200, 'narrowing asks nothing')
  assert.equal((await b.req('PATCH', `/v1/auth/agent-tokens/${tok}`, { expiresInDays: null, currentPassword: PW })).json.token.expiresAt, null)
  // Widening the one-project token to the instance scope asks too.
  assert.equal(code(await b.req('PATCH', `/v1/auth/agent-tokens/${narrow}`, { organizations: '*' })), 'reauth_required')
  // OAuth: "*" from an instance admin is the instance scope.
  const { createHash, randomBytes } = await import('node:crypto')
  const redirect = 'https://claude.ai/api/mcp/auth_callback'
  const reg = await b.req('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
  assert.equal(reg.status, 201, reg.text)
  const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 's', scope: 'content:read', resource: 'http://cms.test/mcp' })
  const a = await h.http.request(`http://cms.test/oauth/authorize?${q}`)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const approve = (body: Record<string, unknown>) => b.req('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, body)
  assert.equal(code(await approve({ organizations: '*', permissions: ['content:read'] })), 'reauth_required')
  const ok = await approve({ organizations: '*', permissions: ['content:read'], currentPassword: PW })
  assert.equal(ok.status, 200, ok.text)
  assert.ok(ok.json.redirectTo)
})

test('TES-596 (second review): every lasting credential that can administer needs step-up and a person; narrower ones do not', async () => {
  const b = await ownerBrowser()
  const A = app.admin.project(h.pid)!.organizationId
  const other = app.identity.orgs.create({ name: 'Other', slug: 'other-guards' })
  const before = smtp.sent.length
  // Personal agent tokens of an instance admin: listing every organization, or projects, is as strong as the instance scope.
  const access = (await b.req('GET', '/v1/auth/agent-access')).json
  const every = access.organizations.map((o: { id: string }) => ({ id: o.id }))
  assert.ok(every.length >= 2)
  for (const body of [{ organizations: every }, { projects: [h.pid] }, { organizations: [{ id: A, permissions: ['content:read', 'admin'] }] }]) {
    const r = await b.req('POST', '/v1/auth/agent-tokens', { label: 'orgs', expiresInDays: null, ...body })
    assert.equal(r.status, 403, `${JSON.stringify(body)} ${r.text}`)
    assert.equal(code(r), 'reauth_required')
  }
  // With a cap without admin, nothing to confirm.
  const reader = await b.req('POST', '/v1/auth/agent-tokens', { label: 'reader', organizations: every, permissions: ['content:read'] })
  assert.equal(reader.status, 201, reader.text)
  // …until a PATCH drops the cap (it gains the power to administer).
  assert.equal(code(await b.req('PATCH', `/v1/auth/agent-tokens/${reader.json.token.id}`, { permissions: null })), 'reauth_required')
  const made = await b.req('POST', '/v1/auth/agent-tokens', { label: 'orgs', organizations: every, currentPassword: PW })
  assert.equal(made.status, 201, made.text)
  assert.equal(made.json.token.scope, 'organizations')
  // A wider reach, or no expiry, asks again; a narrower one does not.
  assert.equal((await b.req('PATCH', `/v1/auth/agent-tokens/${made.json.token.id}`, { organizations: [{ id: A }] })).status, 200)
  assert.equal(code(await b.req('PATCH', `/v1/auth/agent-tokens/${made.json.token.id}`, { organizations: every })), 'reauth_required')
  await settle()
  assert.ok(smtp.sent.slice(before).some((m) => [m.to].flat().includes('owner@sec.test') && /can administer/.test(m.subject)), 'the instance admins hear of it')

  // People who are not instance admins: an editor's token administers nothing; a project admin's does (unless capped).
  const editor = await h.member('editor@guards.test', 'editor')
  const padmin = await h.member('padmin@guards.test', 'admin')
  const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'editor agent' } })).status, 201)
  ageSessions()
  assert.equal(code(await call('POST', '/v1/auth/agent-tokens', { ...as(padmin), body: { label: 'admin agent' } })), 'reauth_required')
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { ...as(padmin), body: { label: 'admin agent', currentPassword: MPW } })).status, 201)
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { ...as(padmin), body: { label: 'capped', permissions: ['content:read', 'content:write'] } })).status, 201)

  // Organization tokens: the administrator role (and fewer approvals for one); a developer token is created as before.
  const orgTok = (body: Record<string, unknown>) => b.req('POST', `/v1/organizations/${A}/tokens`, { label: 'robot', ...body })
  assert.equal(code(await orgTok({ role: 'administrator' })), 'reauth_required')
  assert.equal((await orgTok({ role: 'developer' })).status, 201)
  const adminTok = await orgTok({ role: 'administrator', policy: { requireApproval: ['writes'] }, currentPassword: PW })
  assert.equal(adminTok.status, 201, adminTok.text)
  assert.equal(code(await b.req('PATCH', `/v1/organizations/${A}/tokens/${adminTok.json.token.id}`, { policy: null })), 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/organizations/${A}/tokens/${adminTok.json.token.id}`, { policy: { requireApproval: ['writes', 'admin.tokens'] } })).status, 200, 'more approvals ask nothing')
  assert.equal((await b.req('PATCH', `/v1/organizations/${A}/tokens/${adminTok.json.token.id}`, { policy: null, currentPassword: PW })).status, 200)

  // Project API tokens with admin: a person who confirms; agents and tokens never (TES-856: tokens are Studio only for agents).
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'admin token', role: 'admin' })), 'reauth_required')
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'admin token', permissions: ['content:read', 'admin'] })), 'reauth_required')
  assert.equal((await b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'reader', role: 'viewer' })).status, 201)
  const pt = await b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'admin token', role: 'admin', currentPassword: PW })
  assert.equal(pt.status, 201, pt.text)
  for (const role of ['admin', 'viewer']) {
    const viaToken = await call('POST', `/v1/projects/${h.pid}/tokens`, { token: pt.json.secret, body: { label: 'minted', role } })
    assert.equal(viaToken.status, 403, viaToken.text)
    assert.equal(code(viaToken), 'studio_only')
    assert.match(viaToken.json.error.details.url, /\/settings\/api\/tokens$/)
  }
  assert.ok(!app.admin.tokens(h.pid).some((t) => t.label === 'minted'), 'no token minted by a token')
  const rpc = await call('POST', '/mcp?toolsets=all', { token: pt.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_token', arguments: { project: h.pid, label: 'x', role: 'admin' } } } })
  assert.equal(rpc.json.error?.data?.code, 'unknown_tool', rpc.text)
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${pt.json.token.id}`, { policy: { requireApproval: [] } })), undefined, 'no approvals before: none taken away')
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${pt.json.token.id}`, { policy: { requireApproval: ['writes'] } })).status, 200)
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${pt.json.token.id}`, { policy: null })), 'reauth_required')
  await settle()
  // TES-597 (review): the owner made it from their session, so they get the creator's notice (one email, not both).
  assert.ok(smtp.sent.some((m) => [m.to].flat().includes('owner@sec.test') && /project token "admin token" was created[\s\S]*It has admin/.test(m.subject + '\n' + m.text)), 'the project owners hear of it')

  // OAuth: an explicit organization list with admin is confirmed too; without admin it is not.
  const { createHash, randomBytes } = await import('node:crypto')
  const request = async () => {
    const redirect = 'https://claude.ai/api/mcp/auth_callback'
    const reg = await b.req('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: redirect, code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', state: 's', scope: 'content:read admin', resource: 'http://cms.test/mcp' })
    const a = await h.http.request(`http://cms.test/oauth/authorize?${q}`)
    return new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  }
  const r1 = await request()
  assert.equal(code(await b.req('POST', `/v1/oauth/requests/${encodeURIComponent(r1)}/approve`, { organizations: [{ id: A }, { id: other.id }], permissions: ['content:read', 'admin'] })), 'reauth_required')
  assert.equal((await b.req('POST', `/v1/oauth/requests/${encodeURIComponent(r1)}/approve`, { organizations: [{ id: A }], permissions: ['content:read'] })).status, 200)
  const r2 = await request()
  assert.equal(code(await b.req('POST', `/v1/oauth/requests/${encodeURIComponent(r2)}/approve`, { projectId: h.pid, permissions: ['content:read', 'admin'] })), 'reauth_required')
})

test('TES-596 (review): taking over any account (reset link, address, 2FA reset) and re-enabling an instance admin need step-up; agents never', async () => {
  const b = await ownerBrowser()
  const victim = app.admin.createUser({ email: 'victim@guards.test', name: 'Victim', passwordHash: mpwHash, status: 'active' })
  // Reset link of a plain account.
  assert.equal(code(await b.req('POST', `/v1/instance/users/${victim.id}/reset-link`, {})), 'reauth_required')
  assert.ok((await b.req('POST', `/v1/instance/users/${victim.id}/reset-link`, { currentPassword: PW })).json.url)
  // Its address.
  assert.equal(code(await b.req('PATCH', `/v1/instance/users/${victim.id}`, { email: 'attacker@evil.test' })), 'reauth_required')
  assert.equal(app.admin.userById(victim.id)!.email, 'victim@guards.test')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${victim.id}`, { email: 'victim2@guards.test', currentPassword: PW })).json.user.email, 'victim2@guards.test')
  // Its two-factor authentication.
  const v = browser()
  assert.equal((await v.req('POST', '/v1/auth/login', { email: 'victim2@guards.test', password: MPW })).status, 200)
  const s = await v.req('POST', '/v1/auth/2fa/setup', { currentPassword: MPW })
  assert.equal((await v.req('POST', '/v1/auth/2fa/enable', { code: totp(base32Decode(s.json.secret)) })).status, 200)
  assert.equal(code(await b.req('DELETE', `/v1/instance/users/${victim.id}/2fa`)), 'reauth_required')
  assert.equal(app.identity.twoFactorEnabled(victim.id), true)
  // Agents never: the server's users are Studio only (TES-856: MCP call_api gets studio_only with the screen).
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const agent = { kind: 'user', user: owner(), agent: { kind: 'personal', id: 'cred', label: 'agent' } } as never
  const studioOnly = (e: any) => e.code === 'studio_only' && /\/admin\/instance\/users$/.test(e.details?.url ?? '')
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/instance/users/${victim.id}`, body: { email: 'agent@evil.test' } }), studioOnly)
  await assert.rejects(callApi(app, agent, { method: 'POST', path: `/v1/instance/users/${victim.id}/reset-link`, body: {} }), studioOnly)
  await assert.rejects(callApi(app, agent, { method: 'DELETE', path: `/v1/instance/users/${victim.id}/2fa` }), studioOnly)
  // A plain rename or disabling is Studio only for agents too; a person does it without a confirmation.
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/instance/users/${victim.id}`, body: { name: 'Renamed', status: 'disabled' } }), studioOnly)
  assert.equal(app.admin.userById(victim.id)!.status, 'active')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${victim.id}`, { name: 'Renamed', status: 'disabled' })).json.user.status, 'disabled')
  assert.equal((await b.req('PATCH', `/v1/instance/users/${victim.id}`, { status: 'active' })).json.user.status, 'active')
  // A disabled instance admin comes back only with a confirmation.
  const admin2 = app.admin.userByEmail('admin2@guards.test')!
  assert.equal((await b.req('PATCH', `/v1/instance/users/${admin2.id}`, { status: 'disabled' })).status, 200)
  assert.equal(code(await b.req('PATCH', `/v1/instance/users/${admin2.id}`, { status: 'active' })), 'reauth_required')
  assert.equal(app.admin.userById(admin2.id)!.status, 'disabled')
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/instance/users/${admin2.id}`, body: { status: 'active' } }), studioOnly)
  assert.equal((await b.req('PATCH', `/v1/instance/users/${admin2.id}`, { status: 'active', currentPassword: PW })).json.user.status, 'active')
})

test('TES-596 (third review): OAuth approve is checked on what it issues; a projectId of the wrong type is 400', async () => {
  const b = await ownerBrowser()
  const { createHash, randomBytes } = await import('node:crypto')
  const redirect = 'https://claude.ai/api/mcp/auth_callback'
  const reg = await b.req('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
  const request = async () => {
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: redirect, code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', state: 's', scope: 'content:read admin', resource: 'http://cms.test/mcp' })
    const a = await h.http.request(`http://cms.test/oauth/authorize?${q}`)
    return new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  }
  const rid = await request()
  const approve = (body: Record<string, unknown>) => b.req('POST', `/v1/oauth/requests/${encodeURIComponent(rid)}/approve`, body)
  for (const projectId of [[h.pid], { id: h.pid }, 42]) {
    const r = await approve({ projectId, permissions: ['content:read', 'admin'] })
    assert.equal(r.status, 400, `${JSON.stringify(projectId)} ${r.text}`)
    assert.equal(code(r), 'invalid_request')
  }
  for (const body of [{ projects: h.pid }, { permissions: 'admin', projectId: h.pid }, { organizations: [{ id: 7 }] }, { requireApproval: 'yes', projectId: h.pid }]) assert.equal((await approve(body)).status, 400, JSON.stringify(body))
  // The single-project shortcut through `projects` is checked as what it issues: one project, with admin.
  assert.equal(code(await approve({ projects: [h.pid], permissions: ['content:read', 'admin'] })), 'reauth_required')
  assert.equal(code(await approve({ projectId: h.pid, permissions: ['content:read', 'admin'] })), 'reauth_required')
  const ok = await approve({ projectId: h.pid, permissions: ['content:read'] })
  assert.equal(ok.status, 200, ok.text)
})

test('TES-596 (third review): owner, admin and administrator roles (members, invitations, bulk, a new organization) need a person who confirms', async () => {
  const b = await ownerBrowser()
  const A = app.admin.project(h.pid)!.organizationId
  const before = smtp.sent.length
  const sleeper = app.admin.createUser({ email: 'sleeper@guards.test', name: 'Sleeper', passwordHash: mpwHash, status: 'active' })
  // Project members.
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/members`, { email: 'sleeper@guards.test', role: 'admin' })), 'reauth_required')
  assert.equal(app.identity.store.grant(h.pid, sleeper.id), undefined)
  assert.equal((await b.req('POST', `/v1/projects/${h.pid}/members`, { email: 'sleeper@guards.test', role: 'editor' })).status, 201, 'an editor needs nothing more')
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/members/${sleeper.id}`, { role: 'admin' })), 'reauth_required')
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/members/${sleeper.id}`, { role: 'owner' })), 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/members/${sleeper.id}`, { role: 'viewer' })).status, 200)
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/members/${sleeper.id}`, { role: 'admin', currentPassword: PW })).status, 200)
  await settle()
  assert.ok(smtp.sent.slice(before).some((m) => [m.to].flat().includes('owner@sec.test') && /sleeper@guards\.test the admin role/.test(m.subject)), 'the owners hear of it')
  // Invitations, single and bulk, and a new link of one.
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/invitations`, { email: 'new-admin@guards.test', role: 'admin' })), 'reauth_required')
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/invitations`, { emails: ['new-a@guards.test', 'new-b@guards.test'], role: 'owner' })), 'reauth_required')
  assert.equal((await b.req('POST', `/v1/projects/${h.pid}/invitations`, { emails: ['new-a@guards.test'], role: 'owner', dryRun: true })).status, 200, 'a dry run asks nothing')
  assert.equal((await b.req('POST', `/v1/projects/${h.pid}/invitations`, { email: 'new-ed@guards.test', role: 'editor' })).status, 201)
  const inv = await b.req('POST', `/v1/projects/${h.pid}/invitations`, { email: 'new-admin@guards.test', role: 'admin', currentPassword: PW })
  assert.equal(inv.status, 201, inv.text)
  assert.equal(code(await b.req('POST', `/v1/projects/${h.pid}/invitations/${inv.json.invitation.id}/resend`, {})), 'reauth_required')
  // Bulk role changes.
  const plain = app.admin.userByEmail('plain@guards.test')!
  assert.equal((await b.req('POST', `/v1/projects/${h.pid}/members`, { email: 'plain@guards.test', role: 'viewer' })).status, 201)
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/members`, { userIds: [plain.id], role: 'admin', dryRun: true })).status, 200)
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/members`, { userIds: [plain.id], role: 'admin' })), 'reauth_required')
  assert.equal(code(await b.req('PATCH', `/v1/organizations/${A}/members`, { userIds: [plain.id], role: 'owner', projectIds: [h.pid] })), 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/members`, { userIds: [plain.id], role: 'editor' })).status, 200)
  // Organizations: administrator by adding, inviting, changing the role, in bulk and when creating one.
  assert.equal(code(await b.req('POST', `/v1/organizations/${A}/members`, { email: 'sleeper@guards.test', role: 'administrator' })), 'reauth_required')
  assert.equal(code(await b.req('POST', `/v1/organizations/${A}/members`, { email: 'org-new@guards.test', role: 'administrator' })), 'reauth_required')
  assert.equal(code(await b.req('POST', `/v1/organizations/${A}/members`, { emails: ['org-new@guards.test'], role: 'member', projectIds: [h.pid], projectRole: 'admin' })), 'reauth_required')
  if (!app.identity.orgs.role(A, sleeper.id)) assert.equal((await b.req('POST', `/v1/organizations/${A}/members`, { email: 'sleeper@guards.test', role: 'member' })).status, 201)
  assert.equal(code(await b.req('PATCH', `/v1/organizations/${A}/members/${sleeper.id}`, { role: 'administrator' })), 'reauth_required')
  assert.equal((await b.req('PATCH', `/v1/organizations/${A}/members/${sleeper.id}`, { role: 'developer' })).status, 200)
  assert.equal(code(await b.req('POST', '/v1/organizations', { name: 'Sleeper Org', administratorEmail: 'sleeper@guards.test' })), 'reauth_required')
  assert.equal(app.identity.orgs.bySlug('sleeper-org'), undefined, 'nothing created')
  assert.equal((await b.req('POST', '/v1/organizations', { name: 'Sleeper Org', administratorEmail: 'sleeper@guards.test', currentPassword: PW })).status, 201)
  // Agents give no roles at all (TES-856: members are Studio only); a person gives the plain ones without a confirmation.
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const agent = { kind: 'user', user: owner(), agent: { kind: 'personal', id: 'cred', label: 'agent' } } as never
  const studioOnly = (e: any) => e.code === 'studio_only' && /\/settings\/members\/members$/.test(e.details?.url ?? '')
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/projects/${h.pid}/members/${plain.id}`, body: { role: 'admin' } }), studioOnly)
  await assert.rejects(callApi(app, agent, { method: 'POST', path: `/v1/projects/${h.pid}/invitations`, body: { email: 'agent-inv@guards.test', role: 'owner' } }), studioOnly)
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/projects/${h.pid}/members/${plain.id}`, body: { role: 'contributor' } }), studioOnly)
  assert.equal(app.identity.store.grant(h.pid, plain.id)?.role, 'editor')
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/members/${plain.id}`, { role: 'contributor' })).status, 200)
})

test('TES-596 (third review): unlinking an admin token from its agent gives it admin again: a person confirms', async () => {
  const b = await ownerBrowser()
  const t = await b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'linked admin', role: 'admin', currentPassword: PW })
  assert.equal(t.status, 201, t.text)
  app.admin.db.prepare('UPDATE api_tokens SET acts_as_agent_id = ? WHERE id = ?').run('agt_test', t.json.token.id) // linked (as setTokenAgent stores it)
  assert.equal(code(await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${t.json.token.id}`, { agentId: null })), 'reauth_required')
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const agent = { kind: 'user', user: owner(), agent: { kind: 'personal', id: 'cred', label: 'agent' } } as never
  await assert.rejects(callApi(app, agent, { method: 'PATCH', path: `/v1/projects/${h.pid}/tokens/${t.json.token.id}`, body: { agentId: null } }), (e: any) => e.code === 'studio_only' && !!e.details?.url) // TES-856: tokens are Studio only for agents
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${t.json.token.id}`, { agentId: null, currentPassword: PW })).status, 200)
  // A rate limit asks nothing.
  assert.equal((await b.req('PATCH', `/v1/projects/${h.pid}/tokens/${t.json.token.id}`, { rateLimit: 60 })).status, 200)
})

test('TES-603: removing a member from an organization keeps every project\'s owner; only an owner removes an owner', async () => {
  const A = app.admin.project(h.pid)!.organizationId
  const person = async (email: string, role: string) => {
    const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: mpwHash, status: 'active' })
    assert.equal((await call('POST', `/v1/organizations/${A}/members`, { body: { email, role, currentPassword: PW } })).status, 201)
    const s = await h.login(email, MPW)
    return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
  }
  const project = async (name: string) => (await call('POST', `/v1/organizations/${A}/projects`, { body: { name } })).json.project.id as string
  const addOwner = async (pid: string, email: string) => assert.equal((await call('POST', `/v1/projects/${pid}/members`, { body: { email, role: 'owner', currentPassword: PW } })).status, 201)
  const orgAdmin = await person('oadmin@guards.test', 'administrator')
  const solo = await person('solo@guards.test', 'member')
  const co = await person('co@guards.test', 'member')
  const loose = await person('loose@guards.test', 'member')
  const P1 = await project('Solo site')
  await addOwner(P1, 'solo@guards.test')
  assert.equal((await call('DELETE', `/v1/projects/${P1}/members/${owner().id}`)).status, 200) // solo is now its only owner
  const P2 = await project('Shared site')
  await addOwner(P2, 'co@guards.test')
  const robot = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { label: 'robot', role: 'administrator', currentPassword: PW } })).json.secret as string
  const del = (uid: string, opts: CallOpts = {}) => call('DELETE', `/v1/organizations/${A}/members/${uid}`, opts)

  // TES-856: the organization token (an agent) changes no members at all: studio_only with the screen.
  const robotSolo = await del(solo.user.id, { token: robot })
  assert.equal(robotSolo.status, 403, robotSolo.text)
  assert.equal(code(robotSolo), 'studio_only')
  assert.match(robotSolo.json.error.details.url, new RegExp(`/admin/organizations/${A}/settings/members$`))
  // The only owner of a project: refused for an administrator and the person themselves.
  for (const opts of [orgAdmin.opts, solo.opts, {}] as CallOpts[]) {
    const r = await del(solo.user.id, opts)
    assert.equal(r.status, 409, r.text)
    assert.equal(code(r), 'sole_owner')
    assert.deepEqual(r.json.error.details.projects.map((x: { id: string }) => x.id), [P1])
    assert.ok(r.json.error.hint)
  }
  assert.equal(app.identity.store.grant(P1, solo.user.id)?.role, 'owner')
  // Another owner: an agent never, an administrator who does not own the project neither.
  const robotTry = await del(co.user.id, { token: robot })
  assert.equal(robotTry.status, 403, robotTry.text)
  assert.equal(code(robotTry), 'studio_only')
  const adminTry = await del(co.user.id, orgAdmin.opts)
  assert.equal(adminTry.status, 403, adminTry.text)
  assert.equal(code(adminTry), 'forbidden')
  assert.ok(adminTry.json.error.hint)
  assert.equal(app.identity.store.grant(P2, co.user.id)?.role, 'owner')
  // Bulk removal from projects keeps its own rule (last_owner); the token gets studio_only.
  assert.equal(code(await call('PATCH', `/v1/organizations/${A}/members`, { token: robot, body: { userIds: [solo.user.id], remove: true, projectIds: [P1] } })), 'studio_only')
  const bulk = await call('PATCH', `/v1/organizations/${A}/members`, { ...orgAdmin.opts, body: { userIds: [solo.user.id], remove: true, projectIds: [P1] } })
  assert.equal(bulk.json.results?.[0]?.ok, false, bulk.text)
  assert.ok(JSON.stringify(bulk.json).includes('last_owner') || JSON.stringify(bulk.json).includes('forbidden'), bulk.text)
  // A member without owner roles goes as before; the superadmin (an owner everywhere) removes a co-owner.
  assert.equal(code(await del(loose.user.id, { token: robot })), 'studio_only')
  assert.equal((await del(loose.user.id, orgAdmin.opts)).status, 204)
  assert.equal((await del(co.user.id)).status, 204)
  assert.equal(app.identity.store.grant(P2, co.user.id), undefined)
  assert.equal(app.identity.store.ownerCount(P2), 1)
})
