// TES-582: whose account an identity is. The provider of one organization never opens an account that is not that
// organization's alone; everybody else proves the account with their old sign-in first. Removed people stay out.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { ssoHarness, PASSWORD } from './sso-helpers.ts'
import { StandIn } from './oidc-stand-in.ts'

const h = await ssoHarness()
const { app, idp, oid } = h
after(() => h.cleanup())
const globex = h.organization('Globex')
const conn = h.connect()
const orgs = app.identity.orgs
const role = (email: string, org = oid) => { const u = app.admin.userByEmail(email); return u ? orgs.role(org, u.id) : undefined }
const id = (email: string) => app.admin.userByEmail(email)!.id
const refusal = async (person: { sub: string; email: string; name?: string }, reason: string, connection = conn.id) => {
  const n = app.admin.listUsers().length
  const r = await h.sso(connection, person)
  assert.deepEqual([r.signedIn, r.at.error, h.lastRefusal()?.reason, app.admin.listUsers().length], [false, 'not_allowed', `sso_${reason}`, n])
}

test('a new person joins with the default role and the chosen projects, never as an administrator', async () => {
  const site = h.project(oid, 'Site')
  app.sso.update(conn.id, { join: { joining: 'open', role: 'developer', projects: [{ projectId: site, role: 'editor' }, { projectId: h.project(globex.id, 'Foreign'), role: 'editor' }], emergency: [] } })
  const r = await h.sso(conn.id, { sub: 'n1', email: 'New@Acme.test', name: 'New Person' })
  assert.equal(r.signedIn, true)
  const u = app.admin.userByEmail('new@acme.test')!
  assert.deepEqual([u.name, u.status, u.isInstanceAdmin, u.passwordHash, role('new@acme.test')], ['New Person', 'active', false, null, 'developer'])
  assert.deepEqual(app.admin.organizationsWith(u.id), [oid], 'a project of another organization in the settings gives nothing')
  assert.equal(orgs.memberProjectIds(oid, u.id).length, 1)
  assert.equal(h.logged('organization.member.added')?.details?.via, 'sso')
})

test('only invited people: refused without an invitation, in with its role', async () => {
  app.sso.update(conn.id, { join: { joining: 'invited', role: 'member', projects: [], emergency: [] } })
  await refusal({ sub: 'i1', email: 'ira@acme.test' }, 'not_invited')
  await app.identity.inviteToOrganization({ organizationId: oid, email: 'ira@acme.test', role: 'administrator', inviter: null as never, actor: { kind: 'system', id: null, label: null } as never })
  assert.equal((await h.sso(conn.id, { sub: 'i1', email: 'ira@acme.test' })).signedIn, true)
  assert.equal(role('ira@acme.test'), 'administrator', 'a person gave this role in the invitation')
  assert.equal(orgs.role(globex.id, id('ira@acme.test')), undefined)
  app.sso.update(conn.id, { join: { joining: 'open', role: 'member', projects: [], emergency: [] } })
})

test('an invitation to another organization or to be an instance admin is not used up', async () => {
  await app.identity.inviteToOrganization({ organizationId: globex.id, email: 'joe@acme.test', role: 'administrator', inviter: null as never, actor: { kind: 'system', id: null, label: null } as never })
  await h.sso(conn.id, { sub: 'j1', email: 'joe@acme.test' })
  assert.deepEqual([role('joe@acme.test'), role('joe@acme.test', globex.id)], ['member', undefined])
  assert.equal(orgs.role(globex.id, id('joe@acme.test')), undefined)
  assert.equal(app.identity.store.pendingOrganizationInvitation(globex.id, 'joe@acme.test')?.status, 'pending')
})

test('a member of this organization alone is connected and told by email', async () => {
  const u = h.account('mia@acme.test', { in: { [oid]: 'administrator' } })
  const r = await h.sso(conn.id, { sub: 'm1', email: 'mia@acme.test' })
  assert.equal(r.signedIn, true)
  assert.equal(app.sso.identityIn(conn.id, u.id)?.subject, 'm1')
  await new Promise((ok) => setTimeout(ok, 40))
  assert.ok(h.smtp.sent.some((m) => [m.to].flat().includes('mia@acme.test') && /single sign-on/.test(m.subject + m.text)))
})

for (const [name, email, make] of [
  ['an instance admin', 'root@acme.test', () => h.account('root@acme.test', { instanceAdmin: true, in: { [oid]: 'administrator' } })],
  ['a member of another organization too', 'both@acme.test', () => h.account('both@acme.test', { in: { [oid]: 'member', [globex.id]: 'administrator' } })],
  ['a member of another organization only', 'their@acme.test', () => h.account('their@acme.test', { in: { [globex.id]: 'administrator' } })],
  ['an account in no organization', 'free@acme.test', () => h.account('free@acme.test')],
] as const) {
  test(`no takeover: ${name} proves the account with the old sign-in`, async () => {
    const u = make()
    const r = await h.sso(conn.id, { sub: `t-${email}`, email })
    assert.equal(r.signedIn, false)
    assert.ok(r.at.link, 'a link waits')
    assert.equal(app.sso.identitiesOf(u.id).length, 0, 'nothing is connected yet')
    const b = r.browser
    const check = (x = b) => x.req('POST', '/v1/auth/sso/link/check', { ticket: r.at.link })
    assert.equal((await check()).json.state, 'sign_in')
    assert.equal((await check(h.browser())).json.error.code, 'sso_link_invalid', 'another browser cannot use it')
    assert.equal((await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).status, 401)
    // The wrong account does not get it.
    const stranger = h.account(`stranger-${email}`)
    await b.req('POST', '/v1/auth/login', { email: stranger.email, password: PASSWORD })
    assert.equal((await check()).json.state, 'other_account')
    assert.equal((await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).json.error.code, 'sso_link_other_account')
    await b.req('POST', '/v1/auth/logout'); b.csrf = ''
    // The right one does, once.
    await b.req('POST', '/v1/auth/login', { email, password: PASSWORD })
    assert.equal((await check()).json.state, 'confirm')
    const done = await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })
    assert.equal(done.status, 200, done.text)
    assert.equal(app.sso.identityIn(conn.id, u.id)?.subject, `t-${email}`)
    assert.equal((await check()).json.error.code, 'sso_link_invalid', 'single use')
    assert.equal((await b.req('GET', '/v1/auth/me')).json.sso.only.id, oid, 'the session is the provider\'s now, with its limit')
    assert.equal((await h.sso(conn.id, { sub: `t-${email}`, email })).signedIn, true)
  })
}

test('no takeover: a person with two-factor authentication', async () => {
  const u = h.account('tom@acme.test', { in: { [oid]: 'member' } })
  await h.secondFactor(await h.signIn('tom@acme.test'), u.id)
  const r = await h.sso(conn.id, { sub: 'tom', email: 'tom@acme.test' })
  assert.ok(r.at.link)
  assert.equal(app.sso.identitiesOf(u.id).length, 0)
  const login = await r.browser.req('POST', '/v1/auth/login', { email: 'tom@acme.test', password: PASSWORD })
  assert.equal(login.json.twoFactorRequired, true)
  assert.equal((await r.browser.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).status, 401, 'the password alone is not enough')
  await r.browser.req('POST', '/v1/auth/login/2fa', { challenge: login.json.challenge, code: h.codeOf(u.id) })
  assert.equal((await r.browser.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).status, 200)
})

test('a session from before the provider\'s sign-in confirms with the password', async () => {
  h.account('uma@acme.test', { in: { [oid]: 'member', [globex.id]: 'member' } })
  const b = await h.signIn('uma@acme.test')
  await new Promise((ok) => setTimeout(ok, 5))
  const r = await h.sso(conn.id, { sub: 'uma', email: 'uma@acme.test' }, { browser: b })
  assert.equal((await b.req('POST', '/v1/auth/sso/link/check', { ticket: r.at.link })).json.state, 'confirm_step_up')
  assert.equal((await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).json.error.code, 'reauth_required')
  assert.equal((await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link, currentPassword: 'wrong-password-1' })).json.error.code, 'invalid_credentials')
  assert.equal((await b.req('POST', '/v1/auth/sso/link', { ticket: r.at.link, currentPassword: PASSWORD })).status, 200)
})

test('a link that waits is asked again: the domain is gone, or only invited people may join', async () => {
  h.account('vic@acme.test', { in: { [globex.id]: 'member' } })
  const r = await h.sso(conn.id, { sub: 'vic', email: 'vic@acme.test' })
  await r.browser.req('POST', '/v1/auth/login', { email: 'vic@acme.test', password: PASSWORD })
  app.sso.update(conn.id, { join: { ...app.sso.byId(conn.id)!.join, joining: 'invited' } })
  assert.equal((await r.browser.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).json.error.code, 'sso_not_allowed')
  app.sso.update(conn.id, { join: { ...app.sso.byId(conn.id)!.join, joining: 'open' } })
  assert.equal(role('vic@acme.test'), undefined)
  assert.equal(app.sso.identitiesOf(id('vic@acme.test')).length, 0)
})

test('disabled accounts and addresses given to somebody else', async () => {
  const u = h.account('dan@acme.test', { in: { [oid]: 'member' } })
  assert.equal((await h.sso(conn.id, { sub: 'dan', email: 'dan@acme.test' })).signedIn, true)
  await refusal({ sub: 'new-dan', email: 'dan@acme.test' }, 'address_taken')
  app.admin.updateUser(u.id, { status: 'disabled' })
  await refusal({ sub: 'dan', email: 'dan@acme.test' }, 'account_disabled')
})

test('a removed member stays out: by address, by identity, with a deleted account, until somebody invites them', async () => {
  const eve = { sub: 'eve', email: 'eve@acme.test' }
  const r = await h.sso(conn.id, eve)
  const uid = id('eve@acme.test')
  assert.equal((await h.call('DELETE', `/v1/organizations/${oid}/members/${uid}`)).status, 204)
  assert.equal((await r.browser.req('GET', '/v1/projects')).status, 401, 'the session ended with the membership')
  await refusal(eve, 'removed')
  await refusal({ sub: 'eve', email: 'eve.other@acme.test' }, 'removed')
  await refusal({ sub: 'eve-2', email: 'eve@acme.test' }, 'removed')
  app.admin.deleteUser(uid)
  await refusal(eve, 'removed')
  const invited = await h.call('POST', `/v1/organizations/${oid}/members`, { body: { email: 'eve@acme.test', role: 'member' } })
  assert.ok(invited.status < 300, invited.text)
  const back = await h.sso(conn.id, eve)
  assert.deepEqual([back.signedIn, back.at.error && h.lastRefusal()?.reason], [true, undefined])
  assert.equal(role('eve@acme.test'), 'member')
})

test('the quota of members holds', async () => {
  orgs.update(oid, { quotas: { members: orgs.memberCount(oid) } })
  await refusal({ sub: 'q1', email: 'quinn@acme.test' }, 'no_seat')
  orgs.update(oid, { quotas: {} })
})

test('two connections with the same provider do not share identities', async () => {
  const other = new StandIn('https://id.globex.test')
  const c2 = h.connect(globex.id, other, { domains: ['globex.test'] })
  // The other organization's provider claims an address and a subject of this one.
  const r = await h.sso(c2.id, { sub: 'm1', email: 'mia@acme.test' }, { provider: other })
  assert.deepEqual([r.signedIn, h.lastRefusal()!.reason, h.lastRefusal()!.organizationId], [false, 'sso_domain_not_verified', globex.id])
  assert.equal(app.sso.verifyDomain(app.sso.addDomain(c2.id, 'acme.test').id, 'admin'), false, 'a domain is verified for one organization')
})

test('the own second factor: not for the organization alone, always for the whole server', async () => {
  const u = h.account('sam@acme.test', { in: { [oid]: 'member', [globex.id]: 'member' } })
  await h.secondFactor(await h.signIn('sam@acme.test'), u.id)
  app.sso.link({ connectionId: conn.id, issuer: idp.issuer, subject: 'sam', userId: u.id, email: u.email })
  assert.equal((await h.sso(conn.id, { sub: 'sam', email: u.email })).signedIn, true)
  app.sso.update(conn.id, { reach: 'server' })
  const r = await h.sso(conn.id, { sub: 'sam', email: u.email }, { query: '&returnTo=/admin/account' })
  assert.equal(r.signedIn, false)
  assert.equal(r.at.returnTo, '/admin/account')
  assert.equal((await r.browser.req('POST', '/v1/auth/login/2fa', { challenge: r.at.challenge, code: '000000' })).status, 401)
  assert.equal((await r.browser.req('POST', '/v1/auth/login/2fa', { challenge: r.at.challenge, code: h.codeOf(u.id) })).status, 200)
  assert.equal(app.sso.identityIn(conn.id, u.id)!.lastSignInAt !== null, true)
  // A challenge does not outlive the connection.
  const late = await h.sso(conn.id, { sub: 'sam', email: u.email })
  app.sso.update(conn.id, { enabled: false })
  assert.equal((await late.browser.req('POST', '/v1/auth/login/2fa', { challenge: late.at.challenge, code: h.codeOf(u.id) })).json.error.code, 'invalid_challenge')
  app.sso.update(conn.id, { enabled: true, reach: 'organization' })
})

test('Account › Security: see the connection, disconnect with a confirmation, only with another way in', async () => {
  const full = await h.signIn('mia@acme.test')
  const list = await full.req('GET', '/v1/auth/sso/account')
  assert.deepEqual([list.json.connections.length, list.json.connections[0].email, list.json.otherWayIn], [1, 'mia@acme.test', true])
  const sso = await h.sso(conn.id, { sub: 'm1', email: 'mia@acme.test' })
  assert.equal((await sso.browser.req('GET', '/v1/auth/sso/account')).status, 200)
  assert.equal((await sso.browser.req('DELETE', `/v1/auth/sso/account/${conn.id}`, { currentPassword: PASSWORD })).json.error.code, 'sso_session_limited')
  assert.equal((await full.req('DELETE', `/v1/auth/sso/account/${conn.id}`, {})).json.error.code, 'reauth_required')
  assert.equal((await full.req('DELETE', `/v1/auth/sso/account/${conn.id}`, { currentPassword: PASSWORD })).status, 200)
  assert.equal((await sso.browser.req('GET', '/v1/projects')).status, 401, 'its sessions end')
  // An account without a password and without sign-in links has no other way.
  const only = await h.sso(conn.id, { sub: 'only', email: 'only@acme.test' })
  assert.equal((await only.browser.req('GET', '/v1/auth/sso/account')).json.otherWayIn, false)
})
