// TES-582: what Separe refuses on the way to an organization's provider and back. Every refusal signs nobody in, tells
// the person a plain code with a reference, and tells the administrators the reason in the activity log.
import { test, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { ssoHarness } from './sso-helpers.ts'
import { StandIn } from './oidc-stand-in.ts'
import { issuerFrom } from '../src/auth/sso/issuer.ts'
import { domainFrom, domainOf, normalizeDomain } from '../src/auth/sso/domains.ts'
import { discover, forgetProvider } from '../src/auth/sso/protocol.ts'
import { safeReturn } from '../src/auth/sso/sign-in.ts'

const h = await ssoHarness()
const { app, idp } = h
after(() => h.cleanup())
const conn = h.connect()
const ana = { sub: 'ana-1', email: 'ana@acme.test', name: 'Ana' }
afterEach(() => { idp.lies = {}; idp.down = false; idp.metadata = {}; forgetProvider(app, idp.issuer) })

const users = () => app.admin.listUsers().length
/** The sign-in was refused: no session, no account, the person's code, the administrator's reason. */
function refused(r: { location: string | null; at: Record<string, string>; signedIn: boolean; cookies: string[] }, code: string, reason: string, before: number) {
  assert.equal(r.signedIn, false)
  assert.ok(!r.cookies.some((c) => c.startsWith('separe_session=')), 'no session cookie')
  assert.match(r.location ?? '', /^http:\/\/cms\.test\/admin\/sign-in\/sso#/)
  assert.equal(r.at.error, code)
  assert.match(r.at.ref, /^SSO-[A-Z0-9]{8}$/)
  assert.equal(users(), before, 'no account was made')
  assert.ok(code === reason || !JSON.stringify(r.at).includes(reason), 'the person is not told which check failed')
  const log = h.lastRefusal()!
  assert.deepEqual([log.reason, log.reference, log.organizationId], [`sso_${reason}`, r.at.ref, h.oid])
}

test('the request: code flow with PKCE, state and nonce, bound to the browser', async () => {
  const b = h.browser()
  const r = await b.req('GET', `/v1/auth/sso/start?connection=${conn.id}`)
  assert.equal(r.status, 302)
  const u = new URL(r.headers.get('location')!)
  assert.equal(u.origin + u.pathname, 'https://id.acme.test/authorize')
  const q = Object.fromEntries(u.searchParams)
  assert.deepEqual([q.response_type, q.code_challenge_method, q.scope, q.redirect_uri], ['code', 'S256', 'openid email profile', `http://cms.test/v1/auth/sso/callback/${h.oid}`])
  assert.ok(q.state.length >= 40 && q.nonce.length >= 40 && q.code_challenge.length === 43)
  const cookie = r.cookies.find((c) => c.startsWith('separe_sso='))!
  assert.match(cookie, /HttpOnly/i); assert.match(cookie, /SameSite=Lax/i); assert.match(cookie, /Path=\/v1\/auth\/sso/i)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const row = app.admin.db.prepare('SELECT * FROM sso_sign_ins ORDER BY created_at DESC LIMIT 1').get() as Record<string, string>
  assert.ok(!JSON.stringify(row).includes(q.state), 'the state is kept as a hash')
  assert.match(row.verifier, /^enc:v1:/, 'the verifier is sealed')
})

test('a person of a verified domain signs in, and again to the same account', async () => {
  const r = await h.sso(conn.id, ana)
  assert.equal(r.location, 'http://cms.test/admin/')
  const me = await r.browser.req('GET', '/v1/auth/me')
  assert.equal(me.json.user.email, 'ana@acme.test')
  const again = await h.sso(conn.id, { ...ana, email: 'ana.new@acme.test' })
  assert.equal((await again.browser.req('GET', '/v1/auth/me')).json.user.id, me.json.user.id, 'found by issuer and subject, not by the address')
})

test('the way back: wrong state, no state, a second use, another browser, an old sign-in', async () => {
  const n = users()
  const bob = { sub: 'bob-1', email: 'bob@acme.test' }
  const b = h.browser()
  const back = idp.authorize(await h.depart(b, conn.id), bob)
  const wrong = new URL(back); wrong.searchParams.set('state', 'x'.repeat(43))
  assert.deepEqual([(await h.arrive(b, wrong.href)).at.error, users()], ['expired', n])
  wrong.searchParams.delete('state')
  assert.equal((await h.arrive(b, wrong.href)).at.error, 'expired')
  const other = h.browser()
  await h.depart(other, conn.id) // a browser with a cookie of its own
  refused(await h.arrive(other, back), 'other_browser', 'other_browser', n)
  refused(await h.arrive(h.browser(), back), 'other_browser', 'other_browser', n)
  assert.equal((await h.arrive(b, back)).signedIn, true, 'the right browser still may')
  refused(await h.arrive(b, back), 'expired', 'state_used', n + 1)
  const late = idp.authorize(await h.depart(b, conn.id), bob)
  app.admin.db.prepare("UPDATE sso_sign_ins SET expires_at = '2020-01-01T00:00:00.000Z' WHERE used_at IS NULL").run()
  refused(await h.arrive(b, late), 'expired', 'state_expired', n + 1)
})

test('the row is used up before the code is sent: a failed exchange cannot be repeated', async () => {
  const n = users()
  const b = h.browser()
  const back = idp.authorize(await h.depart(b, conn.id), { sub: 'c-1', email: 'c@acme.test' })
  idp.lies = { token: () => new Response('{"error":"server_error"}', { status: 500, headers: { 'content-type': 'application/json' } }) }
  refused(await h.arrive(b, back), 'failed', 'provider_error', n)
  idp.lies = {}
  refused(await h.arrive(b, back), 'expired', 'state_used', n)
})

const token = (name: string, lies: StandIn['lies'], reason: string, code = 'failed') => test(`the ID token: ${name}`, async () => {
  const n = users()
  const b = h.browser()
  const back = idp.authorize(await h.depart(b, conn.id), { sub: 'mallory', email: 'mallory@acme.test' })
  idp.lies = lies
  refused(await h.arrive(b, back), code, reason, n)
})
const now = () => Math.floor(Date.now() / 1000)
token('a wrong nonce', { claims: (c) => ({ ...c, nonce: 'something-else' }) }, 'nonce')
token('no nonce', { claims: ({ nonce: _n, ...c }) => c }, 'id_token')
token('another audience', { claims: (c) => ({ ...c, aud: 'another-app' }) }, 'audience')
token('several audiences, issued to another app', { claims: (c) => ({ ...c, aud: ['separe-app', 'another-app'], azp: 'another-app' }) }, 'audience')
token('the issuer of another connection', { claims: (c) => ({ ...c, iss: 'https://id.globex.test' }) }, 'issuer')
token('expired', { claims: (c) => ({ ...c, iat: now() - 900, exp: now() - 600 }) }, 'token_expired')
token('alg none', { sign: 'none' }, 'algorithm')
token('HS256 with the client secret', { sign: 'HS256' }, 'algorithm')
token('a key that is not in the key set', { sign: 'unknown-key' }, 'signature')
token('a signature of another key under a known name', { sign: 'broken' }, 'signature')
token('missing', { noIdToken: true }, 'id_token')

test('a provider that offers only symmetric signatures is refused', async () => {
  idp.metadata = { id_token_signing_alg_values_supported: ['HS256', 'none'] }
  forgetProvider(app, idp.issuer)
  await assert.rejects(discover(app, idp.issuer), { reason: 'algorithm' })
})

test('the iss parameter of the answer names the provider that was asked (mix-up)', async () => {
  idp.metadata = { authorization_response_iss_parameter_supported: true }
  forgetProvider(app, idp.issuer)
  const n = users(), b = h.browser()
  const back = new URL(idp.authorize(await h.depart(b, conn.id), { sub: 'm', email: 'm@acme.test' }))
  refused(await h.arrive(b, back.href), 'failed', 'provider_error', n) // announced, but missing
  const again = new URL(idp.authorize(await h.depart(b, conn.id), { sub: 'm', email: 'm@acme.test' }))
  again.searchParams.set('iss', 'https://id.globex.test')
  refused(await h.arrive(b, again.href), 'failed', 'provider_error', n)
  assert.ok(!idp.requests.slice(-1)[0].url.endsWith('/token'), 'the code is not sent')
})

test('mix-up: an answer of one organization\'s provider that comes with the sign-in of another goes to nobody', async () => {
  // Globex has a hostile administrator and provider. Neither provider sends `iss`, so only the address of the way back tells them apart.
  const globex = h.organization('Globex')
  const evil = new StandIn('https://id.globex.test')
  const theirs = h.connect(globex.id, evil, { domains: ['globex.test'] })
  const before = users()
  // The attacker starts a sign-in with Acme in their own browser and keeps the address: its nonce and PKCE challenge are theirs.
  const attacker = h.browser(), victim = h.browser()
  const kept = new URL(await h.depart(attacker, conn.id))
  // The victim, an administrator of Acme, is led to the sign-in of Globex; its provider sends them on to Acme's with the victim's own state.
  const theirState = new URL(await h.depart(victim, theirs.id)).searchParams.get('state')!
  kept.searchParams.set('state', theirState)
  const back = idp.authorize(kept.href, { sub: 'admin-1', email: 'admin@acme.test' })
  const code = new URL(back).searchParams.get('code')!
  const sent = () => [...evil.requests, ...idp.requests].filter((r) => `${r.url} ${r.body}`.includes(code))
  const r = await h.arrive(victim, back)
  assert.deepEqual(sent().map((x) => x.url), [], 'the code goes to no provider, least of all to the attacker\'s')
  refused(r, 'expired', 'other_connection', before)
  assert.equal((app.admin.db.prepare('SELECT COUNT(*) AS n FROM sso_sign_ins WHERE connection_id = ? AND used_at IS NOT NULL').get(theirs.id) as { n: number }).n, 0, 'the sign-in is not used up')
  // Unknown or missing organization in the address.
  const again = idp.authorize(await h.depart(victim, conn.id), ana)
  const lost = new URL(again); lost.pathname = '/v1/auth/sso/callback/org_nobody'
  assert.equal((await h.arrive(victim, lost.href)).at.error, 'expired')
  lost.pathname = '/v1/auth/sso/callback'
  assert.equal((await h.arrive(victim, lost.href)).status, 404)
  assert.equal((await h.arrive(victim, again)).signedIn, true, 'the right address still works')
})

test('the address of the way back tells nobody which organizations exist or have single sign-on', async () => {
  const plain = h.organization('Plain'), before = h.lastRefusal()?.reference
  const answers = []
  for (const oid of [h.oid, plain.id, 'org_nobody']) for (const query of ['', '?state=nobody&code=x', '?query=*']) {
    const r = await h.browser().req('GET', `/v1/auth/sso/callback/${oid}${query}`)
    assert.equal(r.cookies.some((c) => c.startsWith('separe_session=')), false)
    answers.push(`${r.status} ${r.headers.get('location')!.replace(/SSO-[A-Z0-9]{8}/, 'SSO')}`)
  }
  assert.deepEqual([...new Set(answers)], ['302 http://cms.test/admin/sign-in/sso#error=expired&ref=SSO'])
  assert.equal(h.lastRefusal()?.reference, before, 'and nobody\'s activity log gets an entry')
})

test('an answer that is refused again and again does not fill the activity log', async () => {
  const back = `/v1/auth/sso/callback/${h.oid}?code=x&state=${new URL(await h.depart(h.browser(), conn.id)).searchParams.get('state')}`
  const other = h.browser(), log = new Set<string>()
  let last
  for (let i = 0; i < 400; i++) { last = await other.req('GET', back, undefined, { 'x-forwarded-for': '203.0.113.77' }); log.add(h.lastRefusal()!.reference) }
  assert.equal(last!.status, 302, last!.text)
  assert.ok(log.size > 5 && log.size < 200, `${log.size} entries`)
  // A real refusal from the same network is still written: the person has its reference.
  const b = h.browser(), from = { 'x-forwarded-for': '203.0.113.77' }
  const go = await b.req('GET', `/v1/auth/sso/start?connection=${conn.id}`, undefined, from)
  const url = new URL(idp.authorize(go.headers.get('location')!, { sub: 'x', email: 'x@elsewhere.test' }))
  const at = new URLSearchParams((await b.req('GET', url.pathname + url.search, undefined, from)).headers.get('location')!.split('#')[1])
  assert.deepEqual([h.lastRefusal()!.reference, h.lastRefusal()!.reason], [at.get('ref'), 'sso_domain_not_verified'])
})

test('the person cancels, the secret is refused, the provider is down: each with its reason', async () => {
  const n = users(), b = h.browser()
  const state = new URL(await h.depart(b, conn.id)).searchParams.get('state')!
  refused(await h.arrive(b, `http://cms.test/v1/auth/sso/callback/${h.oid}?error=access_denied&state=${state}`), 'cancelled', 'provider_denied', n)
  const back = idp.authorize(await h.depart(b, conn.id), ana)
  idp.clientSecret = 'rotated'
  refused(await h.arrive(b, back), 'failed', 'client_refused', n)
  idp.clientSecret = 'stand-in-secret'
  assert.equal(h.lastRefusal()!.providerError, 'invalid_client')
  idp.down = true
  forgetProvider(app, idp.issuer)
  const r = await b.req('GET', `/v1/auth/sso/start?connection=${conn.id}`)
  assert.match(r.headers.get('location')!, /#error=unavailable/)
  const asked = idp.requests.length
  await b.req('GET', `/v1/auth/sso/start?connection=${conn.id}`)
  assert.equal(idp.requests.length, asked, 'a provider that is down is not asked for every click')
})

test('settings that changed while the person was at the provider', async () => {
  const n = users(), b = h.browser()
  const back = idp.authorize(await h.depart(b, conn.id), { sub: 'd', email: 'd@acme.test' })
  const live = app.sso.byId(conn.id)!.live!
  app.sso.update(conn.id, { live: { ...live, clientId: 'new-app' } })
  refused(await h.arrive(b, back), 'expired', 'settings_changed', n)
  app.sso.update(conn.id, { live })
  const off = idp.authorize(await h.depart(b, conn.id), { sub: 'd', email: 'd@acme.test' })
  app.sso.update(conn.id, { enabled: false })
  refused(await h.arrive(b, off), 'unavailable', 'connection_off', n)
  app.sso.update(conn.id, { enabled: true })
})

test('the address: missing, another domain, a subdomain, a look-alike', async () => {
  const n = users()
  for (const [person, code, reason] of [
    [{ sub: 'e1' }, 'not_allowed', 'email_missing'],
    [{ sub: 'e4', email: 'eve@evil.test' }, 'not_allowed', 'domain_not_verified'],
    [{ sub: 'e5', email: 'eve@sub.acme.test' }, 'not_allowed', 'domain_not_verified'],
    [{ sub: 'e6', email: 'eve@acme.test.evil.test' }, 'not_allowed', 'domain_not_verified'],
    [{ sub: 'e7', email: 'eve@evil.test@acme.test' }, 'not_allowed', 'email_missing'],
    [{ sub: 'e8', email: '"eve@evil.test"@acme.test' }, 'not_allowed', 'email_missing'],
    [{ sub: 'e9', email: 'eve@аcme.test' }, 'not_allowed', 'domain_not_verified'], // a Cyrillic a
  ] as const) refused(await h.sso(conn.id, person as never), code, reason, n)
  // A domain that was only claimed, not verified, lets nobody in.
  app.sso.addDomain(conn.id, 'claimed.test')
  refused(await h.sso(conn.id, { sub: 'e10', email: 'eve@claimed.test' }), 'not_allowed', 'domain_not_verified', n)
  // The address may come from the user information, for the same subject only, with what that says about it.
  idp.lies = { userinfo: { email: 'fred@acme.test', email_verified: true } }
  assert.equal((await h.sso(conn.id, { sub: 'f1' })).signedIn, true)
  idp.lies = { userinfo: { email: 'gus@acme.test' }, claims: (c) => ({ ...c, email_verified: true }) }
  assert.equal((await h.sso(conn.id, { sub: 'g1' })).at.mail, 'gus@acme.test', 'a claim of the ID token is not about the address next to another one')
  idp.lies = { userinfo: { email: 'fred@acme.test', sub: 'somebody-else' } }
  refused(await h.sso(conn.id, { sub: 'f2' }), 'failed', 'provider_error', n + 1)
})

test('Google: only accounts of a verified Workspace', async () => {
  const google = new StandIn('https://accounts.google.com')
  const org = h.organization('Workspace')
  const c = h.connect(org.id, google, { domains: ['work.test'], preset: 'other' }) // the rules follow the issuer, not the preset
  const n = users()
  const at = async (person: object, code: string, reason: string) => {
    const r = await h.sso(c.id, person as never, { provider: google })
    assert.deepEqual([r.signedIn, r.at.error, h.lastRefusal()!.reason, users()], [false, code, `sso_${reason}`, n])
  }
  await at({ sub: 'g1', email: 'ann@work.test' }, 'not_allowed', 'google_no_workspace')
  await at({ sub: 'g2', email: 'ann@work.test', claims: { hd: 'evil.test' } }, 'not_allowed', 'google_other_workspace')
  await at({ sub: 'g3', email: 'ann@work.test', claims: { hd: 'work.test', email_verified: undefined } }, 'not_allowed', 'email_not_verified')
  await at({ sub: 'g4', email: 'ann@gmail.com', claims: { hd: 'work.test' } }, 'not_allowed', 'domain_not_verified')
  assert.equal((await h.sso(c.id, { sub: 'g5', email: 'ann@work.test', claims: { hd: 'work.test' } }, { provider: google })).signedIn, true)
})

test('issuers: one Microsoft tenant, no shared addresses, no private networks', async () => {
  const guid = '11111111-2222-3333-4444-555555555555'
  assert.equal(issuerFrom('entra', guid.toUpperCase(), false), `https://login.microsoftonline.com/${guid}/v2.0`)
  assert.equal(issuerFrom('okta', 'acme.okta.com/.well-known/openid-configuration', false), 'https://acme.okta.com')
  assert.equal(issuerFrom('google', 'https://evil.test', false), 'https://accounts.google.com')
  for (const [preset, v] of [['entra', 'common'], ['entra', 'organizations'], ['entra', 'consumers'], ['entra', '9188040d-6c67-4c5b-b112-36a304b66dad'], ['entra', 'https://id.acme.test'],
    ['other', 'https://login.microsoftonline.com/common/v2.0'], ['other', 'https://login.microsoftonline.com/organizations/v2.0'], ['other', `https://sts.windows.net/${guid}/`], ['other', `https://login.microsoftonline.com/${guid}`],
    ['other', 'http://id.acme.test'], ['other', 'https://id.acme.test/?x=1'], ['other', 'https://user:pw@id.acme.test'], ['other', 'https://accounts.google.com/x'], ['other', ''], ['other', 'javascript:alert(1)'], ['okta', 7]] as const) {
    assert.throws(() => issuerFrom(preset, v, false), { status: 422, code: 'invalid_sso_settings' }, String(v))
  }
  // Without the stand-in, an address on a private network is not asked at all.
  const { setProviderFetch } = await import('../src/auth/sso/protocol.ts')
  const local = new StandIn()
  const server = await local.listen()
  try {
    setProviderFetch(null)
    const https = local.issuer.replace('http:', 'https:')
    await assert.rejects(discover(app, https), (e: { reason: string; detail: string }) => e.reason === 'provider_unreachable' && /private|blocked|forbidden|url/i.test(e.detail ?? ''))
    await assert.rejects(discover(app, local.issuer), { reason: 'provider_settings' })
    assert.equal(local.requests.length, 0)
    process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
    forgetProvider(app, local.issuer)
    assert.equal((await discover(app, local.issuer)).issuer, local.issuer, 'a server that allows private networks may')
  } finally { delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK; server.close(); setProviderFetch(async (u, i) => idp.fetch(u, i)) }
})

test('published settings that name another issuer or plain http are not used', async () => {
  for (const m of [{ issuer: 'https://evil.test' }, { token_endpoint: 'http://id.acme.test/token' }, { jwks_uri: 'file:///etc/passwd' }, { authorization_endpoint: undefined }]) {
    idp.metadata = m
    forgetProvider(app, idp.issuer)
    await assert.rejects(discover(app, idp.issuer), { reason: 'provider_settings' })
  }
})

test('domains: one spelling, no mail services, nothing that is no domain', () => {
  assert.deepEqual([normalizeDomain(' @Acme.TEST. '), normalizeDomain('bücher.example'), domainOf('a@B.example')], ['acme.test', 'xn--bcher-kva.example', 'b.example'])
  for (const v of ['gmail.com', 'outlook.com', 'localhost', '127.0.0.1', 'a b.test', '', '*.acme.test', 'acme..test', null]) assert.throws(() => domainFrom(v), { code: 'invalid_sso_settings' }, String(v))
})

test('afterwards: only pages of this Studio', async () => {
  for (const v of ['//evil.test', 'https://evil.test/admin/', '/admin\\@evil.test', '/\\evil.test', '/admin/../v1/auth/logout', '/v1/projects', '/admin/login', '/adminevil', '/admin/\n', 'javascript:alert(1)', '/admin/sign-in/sso#link=x', undefined]) assert.equal(safeReturn(app, v), null, String(v))
  assert.equal(safeReturn(app, '/admin/p/x/production?a=1#b'), '/admin/p/x/production?a=1#b')
  const r = await h.sso(conn.id, ana, { query: `&returnTo=${encodeURIComponent('/admin/account')}` })
  assert.equal(r.location, 'http://cms.test/admin/account')
  assert.equal((await h.sso(conn.id, ana, { query: `&returnTo=${encodeURIComponent('//evil.test/admin/')}` })).location, 'http://cms.test/admin/')
})

test('lookup answers by the domain only, never whether an account exists', async () => {
  const b = h.browser()
  const known = await b.req('POST', '/v1/auth/sso/lookup', { email: 'ana@acme.test' })
  const nobody = await b.req('POST', '/v1/auth/sso/lookup', { email: 'nobody-at-all@acme.test' })
  assert.deepEqual([known.json, known.status], [nobody.json, nobody.status])
  assert.equal(known.json.sso.start, `/v1/auth/sso/start?connection=${conn.id}`)
  assert.deepEqual((await b.req('POST', '/v1/auth/sso/lookup', { email: 'owner@sec.test' })).json, { sso: null })
  assert.deepEqual((await b.req('POST', '/v1/auth/sso/lookup', { email: 'x@claimed.test' })).json, { sso: null })
  assert.equal((await b.req('POST', '/v1/auth/sso/lookup', { email: 'x' })).status, 400)
  assert.equal((await b.req('POST', '/v1/auth/sso/lookup', { email: 'a@acme.test' }, { origin: 'https://evil.test' })).status, 403)
})

test('limits: one network starts so many sign-ins; agents never start one', async () => {
  const b = h.browser()
  let last = ''
  for (let i = 0; i < 61; i++) last = (await b.req('GET', `/v1/auth/sso/start?connection=${conn.id}`)).headers.get('location')!
  assert.match(last, /#error=rate_limited/)
  assert.ok((await h.depart(h.browser(), conn.id)).startsWith('https://id.acme.test/'), 'another network still may')
  const t = await h.token(['content:read'])
  for (const p of ['start?connection=x', `callback/${h.oid}?state=x`]) assert.equal((await h.call('GET', `/v1/auth/sso/${p}`, { token: t })).json.error.code, 'people_only')
})

test('the public address: a sign-in started on another host moves there first, once', async () => {
  const res = await h.http.request(`http://127.0.0.1:4400/v1/auth/sso/start?connection=${conn.id}`, { headers: { host: '127.0.0.1:4400' } })
  assert.equal(res.headers.get('location'), `http://cms.test/v1/auth/sso/start?connection=${conn.id}&at=1`)
  const once = await h.http.request(`http://127.0.0.1:4400/v1/auth/sso/start?connection=${conn.id}&at=1`, { headers: { host: '127.0.0.1:4400' } })
  assert.match(once.headers.get('location')!, /^https:\/\/id\.acme\.test\/authorize/)
})
