// TES-597: a person who recovers their account cuts off every agent credential a thief may have minted with a stolen
// session: password reset, an administrator's new password, "sign out everywhere" (own and by an administrator) and a
// password change (by default) revoke the person's personal agent tokens and OAuth connections (access and refresh
// tokens, codes not yet exchanged). The answer and the security notice say what was revoked, the activity log records
// it, and every new personal token or OAuth connection sends its person a notice.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { signInHarness, settle } from './sign-in-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { agents } from '../src/agent/index.ts'

const h = await signInHarness()
test.after(() => h.cleanup())
const { app, smtp, browser } = h
const PW = 'owner-password-1'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const code = (r: { json: any }) => r.json?.error?.code
type Browser = ReturnType<typeof browser>

let seq = 0
/** A new editor of the project, signed in in their own browser. */
async function person(role = 'editor') {
  const email = `p${++seq}@recovery.test`
  const password = `person-password-${seq}`
  const u = app.admin.createUser({ email, name: email, passwordHash: await hashPassword(password), status: 'active' })
  const owner = browser()
  assert.equal((await owner.req('POST', '/v1/auth/login', { email: 'owner@sec.test', password: PW })).status, 200)
  const m = await owner.req('POST', `/v1/projects/${h.pid}/members`, { email, role, currentPassword: PW })
  assert.ok(m.status < 300, m.text)
  const b = browser()
  assert.equal((await b.req('POST', '/v1/auth/login', { email, password })).status, 200)
  return { b, user: u, email, password, owner }
}

async function form(path: string, f: Record<string, string>) {
  const r = await h.http.request(`http://cms.test${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f).toString() })
  return { status: r.status, json: await r.json().catch(() => null) as any }
}
const mcp = async (secret: string) => (await h.http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).status

let clientId = ''
/**
 * One OAuth connection approved in `b`: { access, refresh } after the code exchange, or { code, verifier } when not exchanged.
 * `app` names another app (its own client): TES-899, a new connection of the same app replaces the person's earlier one.
 */
async function connect(b: Browser, body: Record<string, unknown>, exchange = true, app?: string) {
  const register = async (name: string) => {
    const reg = await b.req('POST', '/oauth/register', { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' })
    assert.equal(reg.status, 201, reg.text)
    return reg.json.client_id as string
  }
  if (!clientId) clientId = await register('Claude')
  const clientId_ = app ? await register(app) : clientId
  return connectWith(b, clientId_, body, exchange)
}
async function connectWith(b: Browser, clientId: string, body: Record<string, unknown>, exchange: boolean) {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', scope: 'content:read', resource: 'http://cms.test/mcp' })
  const a = await h.http.request(`http://cms.test/oauth/authorize?${q}`)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const ok = await b.req('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { permissions: ['content:read'], ...body })
  assert.equal(ok.status, 200, ok.text)
  const c = new URL(ok.json.redirectTo).searchParams.get('code')!
  if (!exchange) return { code: c, verifier, access: '', refresh: '', clientId }
  const t = await form('/oauth/token', { grant_type: 'authorization_code', code: c, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' })
  assert.equal(t.status, 200, JSON.stringify(t.json))
  return { code: c, verifier, access: t.json.access_token as string, refresh: t.json.refresh_token as string, clientId }
}

/** A thief's kit in `b`: a personal agent token, a one-project and an all-projects OAuth connection, a code not yet exchanged. */
async function arm(b: Browser) {
  const t = await b.req('POST', '/v1/auth/agent-tokens', { label: 'backdoor', projects: [h.pid], permissions: ['content:read'] })
  assert.equal(t.status, 201, t.text)
  const one = await connect(b, { projectId: h.pid })
  const all = await connect(b, { organizations: '*' }, true, 'Claude Desktop')
  const pending = await connect(b, { projectId: h.pid }, false)
  for (const s of [t.json.secret, one.access, all.access]) assert.equal(await mcp(s), 200, 'works before the recovery')
  return { pat: t.json.secret as string, one, all, pending }
}

/** Everything in the kit is dead: 401 on /mcp, refresh tokens and the pending code refused, nothing left in Connections. */
async function assertDead(kit: Awaited<ReturnType<typeof arm>>, userId: string) {
  for (const s of [kit.pat, kit.one.access, kit.all.access]) assert.equal(await mcp(s), 401, 'an old credential answers 401')
  for (const k of [kit.one, kit.all]) assert.equal((await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: k.refresh, client_id: k.clientId })).json.error, 'invalid_grant')
  const x = await form('/oauth/token', { grant_type: 'authorization_code', code: kit.pending.code, code_verifier: kit.pending.verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' })
  assert.equal(x.json.error, 'invalid_grant', 'a code issued before the recovery is not exchanged after it')
  assert.equal(agents(app).credentials.personalForUser(userId).length, 0)
  assert.equal(agents(app).oauth.userGrants(userId).length, 0)
}
const noticeTo = (email: string, re: RegExp, from = 0) => smtp.sent.slice(from).find((m) => [m.to].flat().includes(email) && m.tag === 'security-notice' && re.test(m.subject + '\n' + m.text))
const lastActivity = (action: string, userId: string) => {
  const r = app.admin.db.prepare('SELECT details FROM audit_log WHERE action = ? AND target_id = ? ORDER BY ts DESC, id DESC LIMIT 1').get(action, userId) as { details: string } | undefined
  return { details: JSON.parse(r?.details ?? '{}') }
}

test('TES-597: a password reset revokes personal agent tokens and OAuth connections; the notice and the activity say so', async () => {
  const p = await person()
  const kit = await arm(p.b)
  const before = smtp.sent.length
  const ticket = app.identity.store.createTicket(p.user.id, 'reset', 3600e3)
  const r = await browser().req('POST', '/v1/auth/reset-password', { ticket, password: 'brand-new-password-1' })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
  await settle()
  assert.ok(noticeTo(p.email, /Your password was reset[\s\S]*1 personal agent token and 2 connected apps were revoked/, before), 'the notice names what was revoked')
  const e = lastActivity('auth.password.reset', p.user.id)
  assert.equal(e.details.agentTokensRevoked, 1)
  assert.equal(e.details.appsRevoked, 2)
})

test('TES-597: "sign out everywhere" revokes them too; the person keeps the current session', async () => {
  const p = await person()
  const kit = await arm(p.b)
  const before = smtp.sent.length
  const r = await p.b.req('POST', '/v1/auth/sessions/revoke-others', {})
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
  assert.equal((await p.b.req('GET', '/v1/auth/agent-access')).status, 200, 'the current session stays signed in')
  await settle()
  assert.ok(noticeTo(p.email, /You signed out everywhere[\s\S]*were revoked/, before))
  const e = lastActivity('auth.session.revoked', p.user.id)
  assert.equal(e.details.agentTokensRevoked, 1)
  assert.equal(e.details.appsRevoked, 2)
})

test('TES-597: a password change revokes them by default; revokeAgentAccess: false keeps them and the notice says so', async () => {
  const p = await person()
  const kit = await arm(p.b)
  assert.equal(code(await p.b.req('PATCH', '/v1/auth/me', { password: 'changed-password-12', currentPassword: p.password, revokeAgentAccess: 'no' })), 'bad_request')
  let r = await p.b.req('PATCH', '/v1/auth/me', { password: 'changed-password-12', currentPassword: p.password })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
  const e = lastActivity('auth.password.changed', p.user.id)
  assert.equal(e.details.agentTokensRevoked, 1)
  assert.equal(e.details.appsRevoked, 2)

  // Kept on request: the credentials go on working, and the notice points at them.
  const kept = await arm(p.b)
  const before = smtp.sent.length
  r = await p.b.req('PATCH', '/v1/auth/me', { password: 'changed-password-34', currentPassword: 'changed-password-12', revokeAgentAccess: false })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 0, apps: 0 })
  assert.equal(await mcp(kept.pat), 200)
  assert.equal(await mcp(kept.all.access), 200)
  await settle()
  assert.ok(noticeTo(p.email, /Your password was changed[\s\S]*were kept/, before))
  // A name change alone touches nothing.
  r = await p.b.req('PATCH', '/v1/auth/me', { name: 'Renamed' })
  assert.equal(r.json.agentAccessRevoked, undefined)
  assert.equal(await mcp(kept.pat), 200)
})

test('TES-597: an instance admin\'s new password and "sign out everywhere" for a user revoke them; agents never revoke them for others', async () => {
  const p = await person()
  let kit = await arm(p.b)
  const admin = p.owner
  // Signing the user out: the person's default, or sessions only on request.
  let r = await admin.req('POST', `/v1/instance/users/${p.user.id}/sessions/revoke`, { revokeAgentAccess: false })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 0, apps: 0 })
  assert.equal(await mcp(kit.pat), 200)
  assert.equal(code(await admin.req('POST', `/v1/instance/users/${p.user.id}/sessions/revoke`, { revokeAgentAccess: 'yes' })), 'bad_request')
  const before = smtp.sent.length
  r = await admin.req('POST', `/v1/instance/users/${p.user.id}/sessions/revoke`, {})
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
  await settle()
  assert.ok(noticeTo(p.email, /An administrator signed you out everywhere[\s\S]*were revoked/, before))
  assert.equal(lastActivity('auth.session.revoked', p.user.id).details.byAdmin, true)

  // A new password set by an administrator (step-up) is a recovery as well.
  const b = browser()
  assert.equal((await b.req('POST', '/v1/auth/login', { email: p.email, password: p.password })).status, 200)
  kit = await arm(b)
  r = await admin.req('PATCH', `/v1/instance/users/${p.user.id}`, { password: 'admin-set-password-1', currentPassword: PW })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
  assert.equal(lastActivity('user.password_set', p.user.id).details.appsRevoked, 2)

  // An agent (internal dispatch, as MCP tools and call_api run) signs nobody out: sessions are Studio only, not even
  // readable (TES-856: 403 studio_only with the screen).
  const b2 = browser()
  assert.equal((await b2.req('POST', '/v1/auth/login', { email: p.email, password: 'admin-set-password-1' })).status, 200)
  kit = await arm(b2)
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const ownerUser = app.admin.userByEmail('owner@sec.test')!
  const asAgent = { kind: 'user' as const, user: ownerUser, csrf: '', agent: { via: 'mcp' } } as any
  const studioOnly = (e: any) => e.code === 'studio_only' && /\/admin\/instance\/traffic\/sign-ins$/.test(e.details?.url ?? '')
  await assert.rejects(callApi(app, asAgent, { method: 'POST', path: `/v1/instance/users/${p.user.id}/sessions/revoke`, body: { revokeAgentAccess: true } }), studioOnly)
  await assert.rejects(callApi(app, asAgent, { method: 'POST', path: `/v1/instance/users/${p.user.id}/sessions/revoke`, body: {} }), studioOnly)
  assert.equal(await mcp(kit.pat), 200, 'an agent never ends another person\'s agent credentials')
  assert.equal((await b2.req('GET', '/v1/auth/me')).status, 200, 'nor their sessions')
  // Disabling stops them while it lasts and keeps them (recovery sets a new password, which revokes them).
  assert.equal((await admin.req('PATCH', `/v1/instance/users/${p.user.id}`, { status: 'disabled' })).status, 200)
  assert.equal(await mcp(kit.pat), 401)
  assert.equal(agents(app).credentials.personalForUser(p.user.id).length > 0, true)
})

test('TES-597: nobody else\'s credentials are touched, and a personal token cannot sign its person out', async () => {
  const a = await person()
  const other = await person()
  const kitA = await arm(a.b)
  const kitB = await arm(other.b)
  assert.equal((await a.b.req('POST', '/v1/auth/sessions/revoke-others', {})).status, 200)
  await assertDead(kitA, a.user.id)
  for (const s of [kitB.pat, kitB.one.access, kitB.all.access]) assert.equal(await mcp(s), 200, 'another person\'s credentials keep working')
  // The account routes need the person's session: a personal token or an OAuth token never reaches them.
  for (const s of [kitB.pat, kitB.all.access]) {
    const r = await h.http.request('http://cms.test/v1/auth/sessions/revoke-others', { method: 'POST', headers: { authorization: `Bearer ${s}` } })
    assert.equal(r.status, 401)
  }
  assert.equal(await mcp(kitB.pat), 200)
})

test('TES-597: every new personal agent token and OAuth connection sends its person a notice (no step-up when it cannot administer)', async () => {
  const p = await person()
  const before = smtp.sent.length
  const t = await p.b.req('POST', '/v1/auth/agent-tokens', { label: 'Laptop agent', projects: [h.pid] })
  assert.equal(t.status, 201, t.text)
  await connect(p.b, { projectId: h.pid })
  await settle()
  const tokenNotice = noticeTo(p.email, /A personal agent token "Laptop agent" was created/, before)
  assert.ok(tokenNotice, 'a token notice')
  assert.match(tokenNotice!.text, /account\/connections/)
  assert.ok(noticeTo(p.email, /Claude was connected to your account/, before), 'a connection notice')
  // Nobody else hears of a credential that administers nothing.
  assert.equal(smtp.sent.slice(before).filter((m) => ![m.to].flat().includes(p.email) && m.tag === 'security-notice').length, 0)
})

// ------------------------------------------------------------------------------------------------ review (r597)

/** A request with the session of `b` whose JSON body arrives in two parts: the returned function sends the rest. */
function slowRequest(b: Browser, path: string, first: string) {
  let push!: (s: string) => void, close!: () => void
  const body = new ReadableStream<Uint8Array>({ start(ctl) { push = (s) => ctl.enqueue(new TextEncoder().encode(s)); close = () => ctl.close() } })
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': b.ip, cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': b.csrf }
  const pending = Promise.resolve(h.http.request(`http://cms.test${path}`, { method: 'POST', headers, body, duplex: 'half' } as RequestInit))
  push(first)
  return async (rest: string) => { push(rest); close(); const r = await pending; return { status: r.status, json: await r.json().catch(() => null) as any } }
}

test('TES-597 (review M1): a request that started before a recovery mints nothing after it (slow body)', async () => {
  const p = await person('admin')
  if (!clientId) await connect(p.b, { projectId: h.pid }) // registers the client
  // An OAuth request waiting for consent, and three slow requests opened with the session before the reset.
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 's', scope: 'content:read', resource: 'http://cms.test/mcp' })
  const requestId = new URL((await h.http.request(`http://cms.test/oauth/authorize?${q}`)).headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const pat = slowRequest(p.b, '/v1/auth/agent-tokens', '{"label":"after-recovery",')
  const grant = slowRequest(p.b, `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, '{"permissions":["content:read"],')
  const project = slowRequest(p.b, `/v1/projects/${h.pid}/tokens`, '{"label":"after-recovery",')
  await settle(30)
  const ticket = app.identity.store.createTicket(p.user.id, 'reset', 3600e3)
  assert.equal((await browser().req('POST', '/v1/auth/reset-password', { ticket, password: 'brand-new-password-7' })).status, 200)
  const projectTokens = app.admin.tokens(h.pid).length
  const parts: [typeof pat, string][] = [[pat, `"projects":["${h.pid}"],"permissions":["content:read"]}`], [grant, `"projectId":"${h.pid}"}`], [project, '"permissions":["content:read"]}']]
  for (const [finish, rest] of parts) {
    const r = await finish(rest)
    assert.equal(r.status, 401, JSON.stringify(r.json))
    assert.equal(r.json.error.code, 'session_revoked')
    assert.ok(r.json.error.hint)
  }
  assert.equal(agents(app).credentials.personalForUser(p.user.id).length, 0, 'no personal token')
  assert.equal(agents(app).oauth.userGrants(p.user.id).length, 0, 'no grant')
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = ? AND used_at IS NULL').get(p.user.id) as { n: number }).n, 0, 'no code')
  assert.equal(app.admin.tokens(h.pid).length, projectTokens, 'no project token')
})

test('TES-597 (review M2): recovery lists the project tokens the person created (kept), and their creation sent a notice', async () => {
  const p = await person('admin')
  let before = smtp.sent.length
  const t = await p.b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'Stolen-session read token', permissions: ['content:read'] })
  assert.equal(t.status, 201, t.text)
  await settle()
  const created = noticeTo(p.email, /A project token "Stolen-session read token" was created/, before)
  assert.ok(created, 'the creator hears about a token their session made')
  assert.match(created!.text, /settings\/api\/tokens/)
  // An admin token: the creator gets one notice (theirs), not the administrators' one as well.
  before = smtp.sent.length
  const adminTok = await p.b.req('POST', `/v1/projects/${h.pid}/tokens`, { label: 'Admin one', permissions: ['admin'], currentPassword: p.password })
  assert.equal(adminTok.status, 201, adminTok.text)
  await settle()
  assert.equal(smtp.sent.slice(before).filter((m) => [m.to].flat().includes(p.email)).length, 1, 'one email for the creator')
  assert.ok(noticeTo('owner@sec.test', /admin API token "Admin one"/, before), 'the owners hear about an admin token')

  before = smtp.sent.length
  const r = await p.b.req('POST', '/v1/auth/sessions/revoke-others', {})
  assert.equal(r.status, 200, r.text)
  const labels = r.json.createdTokens.map((x: { label: string }) => x.label)
  assert.ok(labels.includes('Stolen-session read token') && labels.includes('Admin one'), JSON.stringify(r.json.createdTokens))
  const one = r.json.createdTokens.find((x: { label: string }) => x.label === 'Admin one')
  assert.equal(one.kind, 'project')
  assert.match(one.url, new RegExp(`/admin/p/${h.pid}/[^/]+/settings/api/tokens$`))
  assert.ok(app.admin.tokens(h.pid).some((x) => x.id === t.json.token.id), 'kept, not revoked')
  await settle()
  const notice = noticeTo(p.email, /You signed out everywhere/, before)
  assert.match(notice!.text, /tokens you created still work[\s\S]*Project token "Stolen-session read token"/)
  assert.deepEqual(lastActivity('auth.session.revoked', p.user.id).details.createdTokens.map((x: { label: string }) => x.label).sort(), ['Admin one', 'Stolen-session read token'])
  // Tokens never create tokens (TES-856: Studio only for agents), so nothing is created and no notice is sent.
  const tok = await h.token(['admin'])
  before = smtp.sent.length
  const byToken = await h.http.request(`http://cms.test/v1/projects/${h.pid}/tokens`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'by token', permissions: ['content:read'] }) })
  assert.equal(byToken.status, 403)
  assert.equal(((await byToken.json()) as any).error.code, 'studio_only')
  assert.ok(!app.admin.tokens(h.pid).some((x) => x.label === 'by token'))
  await settle()
  assert.equal(smtp.sent.slice(before).filter((m) => /was created/.test(m.subject)).length, 0)
})

test('TES-597 (review L1): a recovery ends a pending email change and open sign-in links', async () => {
  const password = 'second-admin-password-1'
  const admin2 = app.admin.createUser({ email: 'admin2@recovery.test', name: 'A2', passwordHash: await hashPassword(password), status: 'active', isInstanceAdmin: true })
  const b = browser()
  assert.equal((await b.req('POST', '/v1/auth/login', { email: admin2.email, password })).status, 200)
  const change = app.identity.store.createEmailChange(admin2.id, 'thief@elsewhere.test', 3600e3)
  const now = new Date().toISOString()
  app.admin.db.prepare("INSERT INTO magic_links (id,kind,address_hash,ip_hash,user_id,nonce_hash,created_at,expires_at) VALUES (?, 'sign_in', 'a', 'i', ?, 'n', ?, ?)").run(`ml-${admin2.id}`, admin2.id, now, new Date(Date.now() + 600e3).toISOString())
  assert.equal((await b.req('POST', '/v1/auth/sessions/revoke-others', {})).status, 200)
  assert.throws(() => app.identity.confirmEmailChange(change, '10.9.9.9'), (e: any) => e.code === 'invalid_ticket')
  assert.equal(app.admin.userById(admin2.id)!.email, 'admin2@recovery.test')
  assert.ok((app.admin.db.prepare('SELECT used_at FROM magic_links WHERE user_id = ?').get(admin2.id) as { used_at: string | null }).used_at, 'the open sign-in link is used up')
})

test('TES-597 (review L2): the revocation is one transaction: a failure part-way revokes nothing and answers 500 recovery_incomplete', async () => {
  const p = await person()
  const kit = await arm(p.b)
  const store = app.identity.store
  const original = store.cancelEmailChanges
  store.cancelEmailChanges = () => { throw new Error('database went away') }
  try {
    const r = await p.b.req('POST', '/v1/auth/sessions/revoke-others', {})
    assert.equal(r.status, 500, r.text)
    assert.equal(r.json.error.code, 'recovery_incomplete')
    assert.ok(r.json.error.hint)
  } finally { store.cancelEmailChanges = original }
  // Rolled back: every credential is still there (and still works), so a retry revokes them all.
  assert.equal(await mcp(kit.pat), 200)
  assert.equal(agents(app).oauth.userGrants(p.user.id).length, 2)
  assert.deepEqual((await p.b.req('POST', '/v1/auth/sessions/revoke-others', {})).json.agentAccessRevoked, { tokens: 1, apps: 2 })
  await assertDead(kit, p.user.id)
})
