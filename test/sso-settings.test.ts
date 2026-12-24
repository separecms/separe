// TES-582: Organization settings › Single sign-on: the order of the setup, what is never shown, who may change it, and
// every way somebody could lock an organization out.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { ssoHarness, PASSWORD } from './sso-helpers.ts'
import { StandIn } from './oidc-stand-in.ts'
import { setProviderFetch } from '../src/auth/sso/protocol.ts'
import { network } from './oidc-stand-in.ts'

const h = await ssoHarness()
const { app, idp } = h
after(() => h.cleanup())
const org = h.organization('Acme'), oid = org.id
const S = `/v1/organizations/${oid}/sso`
const amy = h.account('amy@acme.test', { in: { [oid]: 'administrator' } })
const max = h.account('max@acme.test', { in: { [oid]: 'member' } })
let a = await h.signIn(amy.email)
const pw = { currentPassword: PASSWORD }
const provider = (o: object = {}) => ({ provider: 'other', issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, ...pw, ...o })
/** The whole test sign-in as the person in browser `b`, at the provider as `who`. */
async function testSignIn(b = a, who: { sub: string; email: string } = { sub: 'amy', email: 'amy@acme.test' }, at = idp) {
  const t = await b.req('POST', `${S}/test`, {})
  assert.equal(t.status, 200, t.text)
  return h.arrive(b, at.authorize(t.json.url, who))
}
const conn = () => app.sso.ofOrganization(oid)!

test('nothing is set up: the first step is the provider, and nobody signs in', async () => {
  const v = await a.req('GET', S)
  assert.deepEqual([v.json.configured, v.json.enabled, v.json.next, v.json.redirectUri], [false, false, 'provider', `http://cms.test/v1/auth/sso/callback/${oid}`])
  assert.equal(app.sso.connections().length, 0, 'reading creates nothing')
  assert.equal((await a.req('POST', `${S}/test`, {})).json.error.code, 'sso_not_set_up')
  assert.equal((await a.req('GET', '/v1/auth/status')).json.signIn?.sso ?? false, false)
})

test('who may: administrators in the Studio; members, agents, tokens and other organizations not', async () => {
  const m = await h.signIn(max.email)
  const stranger = await h.signIn(h.account('zed@globex.test', { in: { [h.organization('Globex').id]: 'administrator' } }).email)
  const token = app.identity.orgs.createToken({ organizationId: oid, label: 't', role: 'administrator', createdBy: amy.id })
  for (const [method, path] of [['GET', ''], ['PUT', '/provider'], ['POST', '/test'], ['POST', '/enable'], ['POST', '/disable'], ['PATCH', ''], ['DELETE', ''], ['POST', '/domains'], ['POST', '/domains/x/verify'], ['DELETE', '/domains/x'], ['GET', '/people'], ['DELETE', '/people/x'], ['DELETE', '/provider/draft']] as const) {
    const body = method === 'GET' ? undefined : {}
    assert.equal((await m.req(method, S + path, body)).status, 403, `member ${method} ${path}`)
    assert.equal((await stranger.req(method, S + path, body)).status, 404, `stranger ${method} ${path}`)
    const t = await h.call(method, S + path, { token: token.secret, body })
    if (method === 'GET') assert.equal(t.status, 200, `a token of an administrator reads ${path}`)
    else assert.equal(t.status, 403, `a token changes nothing: ${method} ${path} ${t.text}`)
    assert.equal((await h.call(method, S + path, { anonymous: true, body })).status, 401)
  }
  assert.equal((await a.req('GET', '/v1/instance/sso')).status, 403)
  assert.equal((await a.req('PATCH', '/v1/instance/sso/x', { reach: 'server' })).status, 403)
})

test('the provider: a confirmation, an address that answers, a secret that is never shown', async () => {
  assert.equal((await a.req('PUT', `${S}/provider`, provider({ currentPassword: undefined }))).json.error.code, 'reauth_required')
  assert.deepEqual(((e) => [e.code, e.details.field])((await a.req('PUT', `${S}/provider`, provider({ issuer: 'https://nobody.test' }))).json.error), ['invalid_sso_settings', 'issuer'])
  assert.equal((await a.req('PUT', `${S}/provider`, provider({ clientSecret: 'env:SEPARE_SECRET_KEY' }))).json.error.details.field, 'clientSecret')
  assert.equal((await a.req('PUT', `${S}/provider`, provider({ clientSecret: '' }))).json.error.details.field, 'clientSecret')
  const v = await a.req('PUT', `${S}/provider`, provider())
  assert.equal(v.status, 200, v.text)
  assert.deepEqual([v.json.live, v.json.draft.clientSecret, v.json.next], [null, { set: true }, 'domain'])
  const stored = JSON.stringify(app.admin.db.prepare('SELECT * FROM sso_connections').all())
  for (const text of [v.text, stored, JSON.stringify(h.events), (await h.call('GET', '/v1/instance/sso')).text]) assert.ok(!text.includes(idp.clientSecret) && (text === stored || !text.includes('enc:v1:')))
  // The stored secret goes to no other address.
  const other = new StandIn('https://id.other.test')
  setProviderFetch(network(idp, other))
  assert.equal((await a.req('PUT', `${S}/provider`, provider({ issuer: other.issuer, clientSecret: undefined }))).json.error.details.field, 'clientSecret')
  assert.equal(other.requests.length, 0)
})

test('domains: a TXT record proves them; another organization\'s domain and mail services do not count', async () => {
  assert.equal((await a.req('POST', `${S}/domains`, { domain: 'gmail.com' })).json.error.code, 'invalid_sso_settings')
  const d = (await a.req('POST', `${S}/domains`, { domain: '@ACME.test' })).json.domain
  assert.deepEqual([d.domain, d.verified, d.record.type, d.record.name], ['acme.test', false, 'TXT', '_separe-sso.acme.test'])
  const verify = () => a.req('POST', `${S}/domains/${d.id}/verify`, {})
  assert.equal((await verify()).json.error.code, 'sso_domain_not_verified')
  h.dns.set(d.record.name, [['separe-sso=somebody-else']])
  assert.equal((await verify()).json.error.details.found, 1)
  h.dns.set(d.record.name, [['v=spf1 -all'], [d.record.value.slice(0, 20), d.record.value.slice(20)]]) // a long record comes in parts
  assert.equal((await verify()).status, 200)
  // The same domain in another organization, with its own record: taken.
  const g = app.identity.orgs.bySlug('globex')!
  const c2 = app.sso.create(g.id)
  const taken = app.sso.addDomain(c2.id, 'acme.test')
  h.dns.set('_separe-sso.acme.test', [[`separe-sso=${taken.token}`]])
  const zed = await h.signIn('zed@globex.test')
  assert.equal((await zed.req('POST', `/v1/organizations/${g.id}/sso/domains/${taken.id}/verify`, {})).json.error.code, 'sso_domain_taken')
  // An instance admin confirms one without DNS, with a confirmation and a trace; the organization cannot do it itself.
  const x = app.sso.addDomain(c2.id, 'intranet.globex.test')
  const path = `/v1/instance/sso/${c2.id}/domains/${x.id}/confirm`
  assert.equal((await zed.req('POST', path, pw)).status, 403)
  assert.equal((await h.call('POST', path, { body: {} })).json.error.code, 'reauth_required')
  assert.equal((await h.call('POST', path, { body: { currentPassword: 'owner-password-1' } })).status, 200)
  assert.equal(h.logged('organization.sso_domain_verified')?.details?.by, 'admin')
  assert.equal((await zed.req('POST', `/v1/organizations/${g.id}/sso/domains/${conn().id}/verify`, {})).status, 404, 'ids of others are unknown')
})

test('it cannot be turned on before a test; a failed test says what is wrong and connects nobody', async () => {
  const on = await a.req('POST', `${S}/enable`, pw)
  assert.deepEqual([on.json.error.code, on.json.error.details.missing], ['sso_not_ready', ['test']])
  const r = await testSignIn(a, { sub: 'amy', email: 'amy@elsewhere.test' })
  assert.equal(r.location, `http://cms.test/admin/organizations/${oid}/settings/single-sign-on?tested=1`)
  const t = (await a.req('GET', S)).json.test
  assert.deepEqual([t.ok, t.reason, t.email, t.current], [false, 'domain_not_verified', 'amy@elsewhere.test', true])
  assert.match(t.explanation, /verified domains/)
  assert.equal((await a.req('POST', `${S}/enable`, pw)).json.error.code, 'sso_not_ready')
  assert.equal(app.sso.identities(conn().id).length, 0)
  assert.equal(app.admin.userByEmail('amy@elsewhere.test'), undefined)
  // The way back works only in the session that started the test.
  const url = (await a.req('POST', `${S}/test`, {})).json.url
  const jar = new Map(a.jar)
  const m = await h.signIn(max.email)
  m.jar.set('separe_sso', jar.get('separe_sso')!)
  assert.equal((await h.arrive(m, idp.authorize(url, { sub: 'x', email: 'max@acme.test' }))).at.error, 'expired')
  assert.equal((await a.req('GET', S)).json.test.email, 'amy@elsewhere.test', 'nothing was recorded')
})

test('a test counts for the person who made it, with exactly these settings, for a day', async () => {
  await testSignIn()
  const second = h.account('ann@acme.test', { in: { [oid]: 'administrator' } })
  const b = await h.signIn(second.email)
  assert.equal((await b.req('POST', `${S}/enable`, pw)).json.error.code, 'sso_not_ready', 'another administrator tests, too')
  await a.req('PUT', `${S}/provider`, provider({ clientSecret: 'a-new-secret' }))
  assert.equal((await a.req('POST', `${S}/enable`, pw)).json.error.code, 'sso_not_ready', 'the secret is another one now')
  await testSignIn()
  assert.equal((await a.req('GET', S)).json.test.reason, 'client_refused')
  await a.req('PUT', `${S}/provider`, provider())
  await testSignIn()
  const c = conn()
  app.sso.update(c.id, { lastTest: { ...c.lastTest!, at: new Date(Date.now() - 25 * 3600e3).toISOString() } })
  assert.equal((await a.req('POST', `${S}/enable`, pw)).json.error.code, 'sso_not_ready')
  app.sso.update(c.id, { lastTest: c.lastTest })
  assert.equal((await a.req('POST', `${S}/enable`, {})).json.error.code, 'reauth_required')
  const on = await a.req('POST', `${S}/enable`, pw)
  assert.deepEqual([on.status, on.json.enabled, on.json.next, on.json.draft], [200, true, null, null])
})

test('new settings are a draft: people keep signing in with the old ones until they are tested', async () => {
  assert.equal((await a.req('PATCH', S, { joining: 'open', ...pw })).status, 200)
  assert.equal((await h.sso(conn().id, { sub: 'max', email: 'max@acme.test' })).signedIn, true)
  const other = new StandIn('https://id.other.test')
  setProviderFetch(network(idp, other))
  const v = await a.req('PUT', `${S}/provider`, provider({ issuer: other.issuer }))
  assert.deepEqual([v.json.live.issuer, v.json.draft.issuer, v.json.next], [idp.issuer, other.issuer, 'test'])
  assert.equal((await h.sso(conn().id, { sub: 'max', email: 'max@acme.test' })).signedIn, true)
  assert.equal((await a.req('DELETE', `${S}/provider/draft`)).json.draft, null)
  await a.req('PUT', `${S}/provider`, provider({ issuer: other.issuer }))
  await testSignIn(a, undefined, other)
  const s = await h.sso(conn().id, { sub: 'max', email: 'max@acme.test' })
  const used = await a.req('POST', `${S}/enable`, pw)
  assert.deepEqual([used.json.live.issuer, used.json.peopleDisconnected], [other.issuer, 1])
  assert.equal((await s.browser.req('GET', '/v1/projects')).status, 401, 'sessions of the old provider end')
  // Back to the first one, for the rest of the file.
  await a.req('PUT', `${S}/provider`, provider())
  await testSignIn()
  assert.equal((await a.req('POST', `${S}/enable`, pw)).status, 200)
})

test('Require single sign-on needs a test of the own account and an administrator with another way in', async () => {
  const need = async (missing: string[]) => { const r = await a.req('PATCH', S, { required: true, ...pw }); assert.deepEqual([r.json.error?.code, r.json.error?.details?.missing], ['sso_not_ready', missing], r.text) }
  await need(['emergency'])
  assert.deepEqual((await a.req('PATCH', S, { emergency: [max.id], ...pw })).json.error.details.field, 'emergency', 'a member is no emergency administrator')
  assert.match((await a.req('PATCH', S, { emergency: [amy.id], ...pw })).json.error.message, /two-factor/)
  const second = app.admin.userByEmail('ann@acme.test')!
  const b = await h.signIn(second.email)
  await h.secondFactor(b, second.id)
  assert.equal((await a.req('PATCH', S, { emergency: [second.id] })).json.error.code, 'reauth_required')
  assert.equal((await a.req('PATCH', S, { emergency: [second.id], ...pw })).status, 200)
  await testSignIn(a, { sub: 'somebody', email: 'other@acme.test' })
  await need(['test'])
  await testSignIn()
  assert.equal((await a.req('PATCH', S, { required: true })).json.error.code, 'reauth_required')
  const v = await a.req('PATCH', S, { required: true, ...pw })
  assert.deepEqual([v.status, v.json.required], [200, true], v.text)
})

test('while it is required: the organization opens with the provider or for the emergency administrator', async () => {
  const closed = await a.req('GET', `/v1/organizations/${oid}`)
  assert.deepEqual([closed.status, closed.json.error.code], [403, 'sso_required'])
  assert.equal(closed.json.error.details.start, `/v1/auth/sso/start?connection=${conn().id}`)
  assert.equal((await a.req('PATCH', S, { required: false, ...pw })).json.error.code, 'sso_required', 'not even its settings')
  const me = (await a.req('GET', '/v1/auth/me')).json
  assert.equal(me.sso.closed[0].id, oid)
  a = (await h.sso(conn().id, { sub: 'amy', email: 'amy@acme.test' }, { browser: a })).browser
  assert.equal((await a.req('GET', `/v1/organizations/${oid}`)).status, 200)
  const ann = app.admin.userByEmail('ann@acme.test')!
  const before = h.events.length
  const e = await h.signIn(ann.email, () => h.codeOf(ann.id))
  assert.equal((await e.req('GET', `/v1/organizations/${oid}`)).status, 200)
  assert.ok(h.events.slice(before).some((x) => x.action === 'organization.sso_emergency_sign_in'))
  await new Promise((ok) => setTimeout(ok, 40))
  assert.ok(h.smtp.sent.some((m) => [m.to].flat().includes('amy@acme.test') && /without single sign-on/.test(m.subject + m.text)))
})

test('the last emergency administrator stays', async () => {
  const ann = app.admin.userByEmail('ann@acme.test')!
  const e = await h.signIn(ann.email, () => h.codeOf(ann.id))
  const last = async (r: { json: any; status: number }) => assert.deepEqual([r.status, r.json.error?.code], [409, 'sso_last_emergency'])
  await last(await e.req('PATCH', S, { emergency: [], code: h.codeOf(ann.id) }))
  await last(await e.req('POST', '/v1/auth/2fa/disable', { code: h.codeOf(ann.id), ...pw }))
  await last(await e.req('PATCH', `/v1/organizations/${oid}/members/${ann.id}`, { role: 'member', code: h.codeOf(ann.id) }))
  await last(await e.req('DELETE', `/v1/organizations/${oid}/members/${ann.id}`))
  // An instance admin may stop an account at once; the settings say that nobody is left.
  app.admin.updateUser(ann.id, { status: 'disabled' })
  assert.ok((await a.req('GET', S)).json.warnings.some((w: { code: string }) => w.code === 'no_emergency'))
  app.admin.updateUser(ann.id, { status: 'active' })
})

test('new settings while it is required are tested with the own account', async () => {
  // A session of the provider confirms with the password of the account.
  assert.equal((await a.req('PUT', `${S}/provider`, provider({ clientId: 'separe-app' }))).status, 200)
  await testSignIn(a, { sub: 'somebody', email: 'other@acme.test' })
  const r = await a.req('POST', `${S}/enable`, pw)
  assert.equal(r.json.error?.code, 'sso_not_ready', r.text)
  assert.equal(conn().required, true)
  await testSignIn()
  assert.equal((await a.req('POST', `${S}/enable`, pw)).status, 200, 'another secret, the same provider: nobody is signed out')
  assert.equal((await a.req('GET', S)).status, 200)
})

test('removing the last verified domain takes the requirement away first', async () => {
  const d = app.sso.domains(conn().id)[0]
  assert.equal((await a.req('DELETE', `${S}/domains/${d.id}`, {})).json.error.code, 'reauth_required')
  const r = await a.req('DELETE', `${S}/domains/${d.id}`, pw)
  assert.equal(r.status, 200, r.text)
  assert.equal(conn().required, false)
  assert.deepEqual([h.logged('organization.sso_required')?.details?.required, h.logged('organization.sso_domain_removed')?.details?.domain], [false, 'acme.test'])
  assert.equal((await a.req('GET', S)).status, 401, 'sign-ins of that domain end')
  a = await h.signIn(amy.email)
  assert.equal((await a.req('GET', S)).json.warnings[0].code, 'no_domain')
  app.sso.verifyDomain(app.sso.addDomain(conn().id, 'acme.test').id, 'admin')
})

test('turning it off and deleting it end the sessions and the requirement', async () => {
  app.sso.update(conn().id, { required: true })
  const s = await h.sso(conn().id, { sub: 'amy', email: 'amy@acme.test' })
  assert.equal((await s.browser.req('POST', `${S}/disable`, pw)).status, 200)
  assert.deepEqual([conn().enabled, conn().required], [false, false])
  assert.equal((await s.browser.req('GET', '/v1/projects')).status, 401)
  a = await h.signIn(amy.email)
  assert.equal((await a.req('GET', `/v1/organizations/${oid}`)).status, 200)
  app.sso.update(conn().id, { enabled: true, required: true })
  const t = await h.sso(conn().id, { sub: 'amy', email: 'amy@acme.test' })
  assert.equal((await t.browser.req('DELETE', S, pw)).status, 200)
  assert.equal(conn(), undefined)
  assert.equal((await t.browser.req('GET', '/v1/projects')).status, 401, 'a session whose connection is gone does not turn into a full one')
  assert.equal((await a.req('GET', `/v1/organizations/${oid}`)).status, 200)
})

test('Server admin: the reach of a connection and the way out, with a confirmation', async () => {
  const c = h.connect(oid, idp, { required: true })
  const P = `/v1/instance/sso/${c.id}`
  const s = await h.sso(c.id, { sub: 'max', email: 'max@acme.test' })
  assert.equal((await h.call('PATCH', P, { body: { reach: 'server' } })).json.error.code, 'reauth_required')
  assert.equal((await h.call('PATCH', P, { body: { required: true, currentPassword: 'owner-password-1' } })).status, 422)
  assert.equal((await h.call('PATCH', P, { body: { reach: 'server', required: false, currentPassword: 'owner-password-1' } })).status, 200)
  assert.deepEqual([app.sso.byId(c.id)!.reach, app.sso.byId(c.id)!.required], ['server', false])
  assert.equal((await s.browser.req('GET', '/v1/projects')).status, 401, 'a session does not grow; the person signs in again')
  assert.equal((await h.call('GET', '/v1/instance/sso')).json.connections.find((x: { id: string }) => x.id === c.id).reach, 'server')
})

test('the way out on the server: separe-server organizations sso off', async () => {
  const { inProcess, withEnv } = await import('./cli-helpers.ts')
  const { organizationsCli } = await import('../src/cli/organizations.ts')
  const cli = (...argv: string[]) => withEnv({ SEPARE_DATA_DIR: app.config.dataDir, NO_COLOR: '1' }, () => inProcess(() => organizationsCli(argv)))
  const c = h.connect(oid, idp, { required: true, domains: [] })
  const s = await h.sso(c.id, { sub: 'max', email: 'max@acme.test' })
  assert.equal(s.signedIn, true)
  const list = await cli('sso', '--json')
  assert.deepEqual(JSON.parse(list.out).connections.map((x: { organization: { slug: string }; enabled: boolean; required: boolean }) => [x.organization.slug, x.enabled, x.required]).at(-1), [org.slug, true, true], list.all)
  assert.ok(!list.all.includes(idp.clientSecret))
  assert.equal((await cli('sso', 'off')).code, 1)
  const wrong = await cli('sso', 'off', 'nobody', '--json')
  assert.equal(wrong.code, 1)
  assert.match(wrong.all, new RegExp(org.slug), 'and says which there are')
  assert.equal(conn().enabled, true)
  const off = await cli('sso', 'off', org.slug)
  assert.equal(off.code, 0, off.all)
  assert.match(off.all, /Turned single sign-on of Acme off/)
  await new Promise((r) => setImmediate(r)) // the read cache looks for other processes once per turn
  assert.deepEqual([conn().enabled, conn().required, !!conn().live], [false, false, true], 'the running server sees it, and the setup is kept')
  assert.equal((await s.browser.req('GET', '/v1/projects')).status, 401)
  assert.equal((await (await h.signIn(max.email)).req('GET', `/v1/organizations/${oid}`)).status, 200)
  assert.match((await cli('sso', 'off', oid)).all, /was off already/)
})

test('agents read the state and change nothing', async () => {
  h.connect(oid, idp, { domains: [] })
  const t = await a.req('POST', '/v1/auth/agent-tokens', { label: 'ops', permissions: ['content:read', 'admin'], ...pw })
  assert.equal(t.status, 201, t.text)
  const tool = async (name: string, args: object) => (await h.call('POST', '/mcp?toolsets=all', { token: t.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).text
  const read = await tool('get_settings', { scope: 'organization', organizationId: oid, section: 'sso' })
  assert.match(read, /enabled/)
  assert.ok(read.includes(idp.issuer) && !read.includes(idp.clientSecret), read.slice(0, 400))
  assert.match(await tool('update_settings', { scope: 'organization', organizationId: oid, section: 'sso', value: { required: true } }), /studio_only/)
  for (const [method, path] of [['POST', `${S}/disable`], ['PATCH', S], ['DELETE', S], ['PUT', `${S}/provider`]]) assert.match(await tool('call_api', { method, path, body: {} }), /studio_only/, `${method} ${path}`)
  assert.equal(conn().enabled, true)
})

test('separe doctor names the organization whose provider or secret is broken', async () => {
  const { runDoctor } = await import('../src/setup/doctor.ts')
  h.connect(oid, idp, { domains: [], required: true })
  const check = async (answer: number | Error, o: object = {}) => (await runDoctor({ app, only: ['single_sign_on'], fetch: (async () => { if (typeof answer !== 'number') throw answer; return new Response('{}', { status: answer }) }) as typeof fetch, ...o })).checks[0]
  assert.equal((await check(200)).status, 'ok')
  const down = await check(new Error('ECONNREFUSED'))
  assert.equal(down.status, 'fail')
  assert.match(down.message, /^Acme: .*does not answer, and it requires single sign-on/)
  assert.match(down.hint ?? '', /organizations sso off acme/)
  app.sso.update(conn().id, { required: false })
  assert.equal((await check(503)).status, 'warn')
  assert.equal((await check(503, { offline: true })).status, 'ok')
  // On a server that may use private addresses, too, the metadata address of a cloud is asked by nobody.
  const live = conn().live!, publicUrl = app.config.publicUrl
  app.sso.update(conn().id, { live: { ...live, issuer: 'http://169.254.169.254' } })
  app.config.publicUrl = 'http://localhost:4400'
  assert.match((await check(200, { fetch: undefined })).message, /has an address that Separe never connects to/)
  app.config.publicUrl = publicUrl
  app.sso.update(conn().id, { live: { ...live, clientSecret: 'enc:v1:broken' } })
  assert.match((await check(200)).message, /secret cannot be opened/)
})
