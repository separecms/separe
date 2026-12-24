// TES-582: an address the provider does not vouch for connects to nothing by itself. The first sign-in with one needs a
// proof that the person owns the address: the old sign-in of an account that is in use, a link by email for a new
// account and for an invitation nobody opened. Microsoft's rules for "vouched for" are here, too.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { ssoHarness, PASSWORD } from './sso-helpers.ts'
import { StandIn } from './oidc-stand-in.ts'
import { LogTransport } from '../src/email/mailer.ts'

const h = await ssoHarness()
const { app, idp, oid } = h
after(() => h.cleanup())
const globex = h.organization('Globex')
const conn = h.connect()
const unsure = { email_verified: undefined }
const account = (email: string) => app.admin.userByEmail(email)
const role = (email: string, org = oid) => { const u = account(email); return u ? app.identity.orgs.role(org, u.id) : undefined }
const join = (joining: 'open' | 'invited') => app.sso.update(conn.id, { join: { joining, role: 'member', projects: [], emergency: [] } })
const invite = (email: string, organizationId = oid, orgRole: 'member' | 'administrator' = 'member') => app.identity.inviteToOrganization({ organizationId, email, role: orgRole, inviter: null as never, actor: { kind: 'system', id: null, label: null } as never })
const settle = () => new Promise((ok) => setTimeout(ok, 40))
type Browser = ReturnType<typeof h.browser>
const confirm = (b: Browser, ticket: unknown) => b.req('POST', '/v1/auth/sso/confirm', { ticket })
/** Signs in and expects a link by email: nobody is signed in or connected, and no account was made. Returns the ticket of the mail. */
async function mailed(who: { sub: string; email?: string; name?: string; claims?: Record<string, unknown> }, to = who.email!, o: { connection?: string; provider?: StandIn; query?: string } = {}) {
  const n = app.admin.listUsers().length, c = o.connection ?? conn.id
  const r = await h.sso(c, who, o)
  assert.deepEqual([r.signedIn, r.at.error, r.at.link, r.at.mail], [false, undefined, undefined, to], JSON.stringify(r.at))
  assert.equal(app.admin.listUsers().length, n)
  assert.equal(app.sso.identities(c).some((i) => i.subject === who.sub), false)
  await settle()
  const ticket = h.linkOf(to, 'sso-confirm')
  assert.ok(ticket, 'the mail has the link')
  assert.ok(!r.location!.includes(ticket!), 'the browser is not told it')
  return { browser: r.browser, ticket: ticket! }
}

test('the link is nowhere but in the mail: not in the email log, also when the send fails', async () => {
  const { ticket } = await mailed({ sub: 'log', email: 'log@acme.test', claims: unsure })
  h.smtp.fail = true
  await h.sso(conn.id, { sub: 'log', email: 'log@acme.test', claims: unsure })
  await settle()
  h.smtp.fail = false
  const rows = app.admin.db.prepare("SELECT status, body FROM email_messages WHERE tag = 'sso-confirm'").all() as { status: string; body: string | null }[]
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => /#confirm=[A-Za-z0-9_-]{10}/.test(r.body ?? '')), [false, false])
  const log = await h.call('GET', '/v1/instance/email/messages')
  assert.ok(log.text.includes('log@acme.test') && !log.text.includes(ticket))
})

for (const [say, claims] of [['says nothing about', unsure], ['does not vouch for', { email_verified: false }]] as const) {
  test(`the provider ${say} the address: an account in use is not connected, although it is this organization's alone`, async () => {
    const email = `used-${claims.email_verified}@acme.test`
    const u = h.account(email, { in: { [oid]: 'administrator' } })
    const r = await h.sso(conn.id, { sub: email, email, claims })
    assert.deepEqual([r.signedIn, !!r.at.link], [false, true], JSON.stringify(r.at))
    assert.equal(app.sso.identitiesOf(u.id).length, 0)
    // The old sign-in proves the account; from then on the identity is known and the address decides nothing.
    await r.browser.req('POST', '/v1/auth/login', { email, password: PASSWORD })
    assert.equal((await r.browser.req('POST', '/v1/auth/sso/link', { ticket: r.at.link })).status, 200)
    assert.equal((await h.sso(conn.id, { sub: email, email, claims })).signedIn, true)
  })

  test(`the provider ${say} the address: a new person opens a link sent to it`, async () => {
    const email = `new-${claims.email_verified}@acme.test`
    const { browser, ticket } = await mailed({ sub: email, email, name: 'New Person', claims }, email, { query: '&returnTo=/admin/account' })
    assert.equal((await confirm(h.browser(), ticket)).json.error.code, 'sso_link_invalid', 'another browser: whoever started it is not the owner of the address')
    assert.equal((await browser.req('POST', '/v1/auth/sso/link/check', { ticket })).json.error.code, 'sso_link_invalid', 'it is no link of the other kind')
    const done = await confirm(browser, ticket)
    assert.equal(done.status, 200, done.text)
    assert.deepEqual([done.json.returnTo, done.json.organization.id], ['/admin/account', oid])
    const u = account(email)!
    assert.deepEqual([u.name, u.status, !!u.emailVerifiedAt, role(email), app.sso.identityIn(conn.id, u.id)?.subject], ['New Person', 'active', true, 'member', email])
    assert.equal((await browser.req('GET', '/v1/auth/me')).json.sso.only.id, oid, 'a session of the provider, with its limit')
    assert.equal((await confirm(browser, ticket)).json.error.code, 'sso_link_invalid', 'once')
    assert.equal((await h.sso(conn.id, { sub: email, email, claims })).signedIn, true, 'and never again')
  })
}

test('an invitation nobody opened stays unopened until the link is', async () => {
  join('invited')
  await invite('ivy@acme.test', oid, 'administrator')
  const { browser, ticket } = await mailed({ sub: 'ivy', email: 'ivy@acme.test', claims: unsure })
  assert.equal(app.identity.store.pendingOrganizationInvitation(oid, 'ivy@acme.test')?.status, 'pending')
  assert.notEqual(role('ivy@acme.test') && account('ivy@acme.test')?.status, 'active')
  assert.equal((await confirm(browser, ticket)).status, 200)
  assert.deepEqual([role('ivy@acme.test'), account('ivy@acme.test')?.status], ['administrator', 'active'])
  const n = h.smtp.sent.length
  const r = await h.sso(conn.id, { sub: 'nobody', email: 'nobody@acme.test', claims: unsure })
  assert.deepEqual([r.at.error, h.lastRefusal()?.reason], ['not_allowed', 'sso_not_invited'], 'nobody else gets a link')
  await settle()
  assert.equal(h.smtp.sent.length, n)
  join('open')
})

test('an account that waits for its person in another organization, too: the word of one provider is not enough', async () => {
  const u = app.admin.createUser({ email: 'wait@acme.test', name: 'Wait', passwordHash: null, status: 'invited' })
  app.identity.orgs.setMember(oid, u.id, 'member'); app.identity.orgs.setMember(globex.id, u.id, 'administrator')
  const { browser, ticket } = await mailed({ sub: 'wait', email: 'wait@acme.test' })
  assert.equal(app.admin.userById(u.id)!.status, 'invited')
  assert.equal((await confirm(browser, ticket)).status, 200)
  assert.equal(app.sso.identityIn(conn.id, u.id)?.subject, 'wait')
})

test('the two kinds of a link are not interchangeable', async () => {
  h.account('kim@acme.test', { in: { [oid]: 'member' } })
  const r = await h.sso(conn.id, { sub: 'kim', email: 'kim@acme.test', claims: unsure })
  assert.ok(r.at.link)
  assert.equal((await confirm(r.browser, r.at.link)).json.error.code, 'sso_link_invalid', 'the browser has this one without any proof')
  assert.equal(app.sso.identitiesOf(account('kim@acme.test')!.id).length, 0)
})

test('everything is asked again when the link is opened', async () => {
  const again = async (name: string, change: () => void, undo: () => void, code: string) => {
    const { browser, ticket } = await mailed({ sub: name, email: `${name}@acme.test`, claims: unsure })
    change()
    const r = await confirm(browser, ticket)
    undo()
    assert.deepEqual([r.json.error?.code, app.sso.identities(conn.id).some((i) => i.subject === name)], [code, false], name)
  }
  await again('off', () => app.sso.update(conn.id, { enabled: false }), () => app.sso.update(conn.id, { enabled: true }), 'sso_link_invalid')
  const domain = app.sso.domains(conn.id)[0]
  await again('domain', () => app.sso.removeDomain(domain.id), () => { app.sso.verifyDomain(app.sso.addDomain(conn.id, 'acme.test').id, 'admin') }, 'sso_link_invalid')
  await again('closed', () => join('invited'), () => join('open'), 'sso_not_allowed')
  await again('used', () => { h.account('used@acme.test') }, () => {}, 'sso_link_invalid') // somebody made an account meanwhile: its old sign-in has to prove it
  await again('late', () => app.admin.db.prepare("UPDATE sso_links SET expires_at = '2020-01-01T00:00:00.000Z' WHERE subject = 'late'").run(), () => {}, 'sso_link_invalid')
  await again('full', () => app.identity.orgs.update(oid, { quotas: { members: app.identity.orgs.memberCount(oid) } }), () => app.identity.orgs.update(oid, { quotas: {} }), 'sso_not_allowed')
})

test('another client at the same provider ends what waits for a confirmation, of both kinds', async () => {
  // The same issuer names people differently for another client, so the identity that waits may be somebody else's by now.
  const leo = h.account('leo@acme.test', { in: { [oid]: 'member' } })
  const byMail = await mailed({ sub: 'mia', email: 'mia@acme.test', claims: unsure })
  const bySignIn = await h.sso(conn.id, { sub: 'leo', email: 'leo@acme.test', claims: unsure })
  assert.ok(bySignIn.at.link)
  await bySignIn.browser.req('POST', '/v1/auth/login', { email: 'leo@acme.test', password: PASSWORD })
  const before = app.sso.byId(conn.id)!.live!
  app.sso.update(conn.id, { live: { ...before, clientId: 'another-client' } })
  assert.equal((await confirm(byMail.browser, byMail.ticket)).json.error?.code, 'sso_link_invalid')
  assert.equal((await bySignIn.browser.req('POST', '/v1/auth/sso/link/check', { ticket: bySignIn.at.link })).json.error?.code, 'sso_link_invalid')
  assert.equal((await bySignIn.browser.req('POST', '/v1/auth/sso/link', { ticket: bySignIn.at.link })).json.error?.code, 'sso_link_invalid')
  app.sso.update(conn.id, { live: before })
  assert.equal(account('mia@acme.test'), undefined)
  assert.equal(app.sso.identitiesOf(leo.id).length, 0)
})

test('without email sending: refused, and the administrator reads what to do', async () => {
  const smtp = app.identity.mailer.transport
  app.identity.mailer.transport = new LogTransport()
  const n = app.admin.listUsers().length
  const r = await h.sso(conn.id, { sub: 'mute', email: 'mute@acme.test', claims: unsure })
  app.identity.mailer.transport = smtp
  assert.deepEqual([r.signedIn, r.at.error, h.lastRefusal()?.reason, app.admin.listUsers().length], [false, 'not_allowed', 'sso_address_unproven', n])
  assert.match(h.lastRefusal()!.explanation, /email_verified/)
})

test('links to one address and for one person of the provider are limited', async () => {
  const at = async (sub: string, email: string) => { const r = await h.sso(conn.id, { sub, email, claims: unsure }); return r.at.mail ? 'mail' : r.at.error }
  for (let i = 0; i < 5; i++) assert.equal(await at(`many-${i}`, 'flood@acme.test'), 'mail')
  assert.equal(await at('many-6', 'flood@acme.test'), 'rate_limited', 'one address')
  assert.equal(h.lastRefusal()?.reason, 'sso_mail_limit')
  // One person of the provider, who names a colleague's address, uses up less than the colleague may get.
  for (let i = 0; i < 2; i++) assert.equal(await at('spray', 'colleague@acme.test'), 'mail')
  assert.equal(await at('spray', 'colleague@acme.test'), 'rate_limited', 'one person, in an hour')
  const earlier = (hours: number) => app.admin.db.prepare("UPDATE sso_links SET created_at = ? WHERE subject = 'spray' AND created_at > ?").run(new Date(Date.now() - hours * 3600e3).toISOString(), new Date(Date.now() - 3600e3).toISOString())
  earlier(2)
  for (let i = 0; i < 2; i++) assert.equal(await at('spray', `target-${i}@acme.test`), 'mail')
  earlier(3)
  assert.equal(await at('spray', 'target-3@acme.test'), 'rate_limited', 'one person, in a day')
  assert.equal(await at('colleague', 'colleague@acme.test'), 'mail', 'the colleague still gets a link')
  await settle()
  assert.equal(h.mails('flood@acme.test', 'sso-confirm'), 5)
})

test('Microsoft: the user name of a member counts, a guest\'s does not, the address in the profile only when its domain is', async () => {
  const tenant = '11111111-2222-3333-4444-555555555555'
  const entra = new StandIn(`https://login.microsoftonline.com/${tenant}/v2.0`)
  const org = h.organization('Contoso')
  const c = h.connect(org.id, entra, { domains: ['contoso.test'], preset: 'other' }) // the rules follow the issuer
  const sso = (sub: string, claims: Record<string, unknown>) => h.sso(c.id, { sub, claims }, { provider: entra })
  let n = 0
  const used = () => { const email = `m${++n}@contoso.test`; const u = h.account(email, { in: { [org.id]: 'administrator' } }); return { email, u } }
  for (const [what, more, connects] of [
    ['a member', {}, true],
    ['a member, with the claim acct', { acct: 0 }, true],
    ['a member, with their own tenant as the identity provider', { idp: `https://sts.windows.net/${tenant}/` }, true],
    ['a guest, with the claim acct', { acct: 1 }, false],
    ['a guest of another tenant', { idp: 'https://sts.windows.net/99999999-2222-3333-4444-555555555555/' }, false],
    ['a personal Microsoft account made with the address of the company', { idp: 'live.com' }, false],
  ] as const) {
    const { email, u } = used()
    const r = await sso(`up-${n}`, { preferred_username: email, ...more })
    assert.deepEqual([r.signedIn, !!r.at.link, app.sso.identitiesOf(u.id).length], connects ? [true, false, 1] : [false, true, 0], what)
  }
  for (const [what, more, connects] of [
    ['only an address', {}, false],
    ['an address whose domain Microsoft says is not verified', { xms_edov: false }, false],
    ['an address whose domain Microsoft says is verified', { xms_edov: true }, true],
    ['the same, as Microsoft writes it in some tokens', { xms_edov: '1' }, true],
  ] as const) {
    const { email, u } = used()
    const r = await sso(`em-${n}`, { email, preferred_username: `m${n}@contoso.onmicrosoft.com`, ...more })
    assert.deepEqual([r.signedIn, !!r.at.link, app.sso.identitiesOf(u.id).length], connects ? [true, false, 1] : [false, true, 0], what)
  }
  // The attack: a member writes the address of an administrator into their own profile.
  const victim = used()
  const r = await sso('mallory', { preferred_username: 'mallory@contoso.test', email: victim.email })
  assert.deepEqual([r.signedIn, app.sso.identitiesOf(victim.u.id).length], [false, 0])
  // Somebody whose account here has the address and not the user name: they are found, and prove it.
  const other = used()
  const both = await sso('both', { preferred_username: 'first.last@contoso.test', email: other.email })
  assert.deepEqual([both.signedIn, !!both.at.link], [false, true])
  // Nobody has an account: the user name is the address of the new one.
  assert.equal((await sso('fresh', { preferred_username: 'Fresh@contoso.test', email: 'alias@contoso.test' })).signedIn, true)
  assert.equal(role('fresh@contoso.test', org.id), 'member')
})

test('removed people stay out under each of their addresses', async () => {
  const entra = new StandIn('https://login.microsoftonline.com/22222222-2222-3333-4444-555555555555/v2.0')
  const org = h.organization('Fabrikam')
  const c = h.connect(org.id, entra, { domains: ['fabrikam.test'] })
  const claims = { preferred_username: 'pat@fabrikam.test', email: 'pat.new@fabrikam.test' }
  assert.equal((await h.sso(c.id, { sub: 'pat', claims: { ...claims, email: undefined } }, { provider: entra })).signedIn, true)
  const id = account('pat@fabrikam.test')!.id
  assert.equal((await h.call('DELETE', `/v1/organizations/${org.id}/members/${id}`)).status, 204)
  // A new account at the provider with the old address as its second one.
  const r = await h.sso(c.id, { sub: 'pat-2', claims: { preferred_username: 'pat.new@fabrikam.test', email: 'pat@fabrikam.test' } }, { provider: entra })
  assert.deepEqual([r.signedIn, h.lastRefusal()?.reason], [false, 'sso_removed'])
})

test('the test sign-in says whether the provider vouches for addresses', async () => {
  const admin = h.account('ada@acme.test', { in: { [oid]: 'administrator' } })
  const b = await h.signIn(admin.email)
  const probe = async (claims?: Record<string, unknown>) => {
    const to = (await b.req('POST', `/v1/organizations/${oid}/sso/test`, {})).json.url
    await h.arrive(b, idp.authorize(to, { sub: 'ada', email: admin.email, claims }))
    return (await b.req('GET', `/v1/organizations/${oid}/sso`)).json
  }
  assert.deepEqual([(await probe()).test.ok, (await probe()).test.vouched], [true, true])
  const v = await probe(unsure)
  assert.deepEqual([v.test.ok, v.test.vouched, v.warnings.map((w: { code: string }) => w.code)], [true, false, []])
  const smtp = app.identity.mailer.transport
  app.identity.mailer.transport = new LogTransport()
  const mute = (await b.req('GET', `/v1/organizations/${oid}/sso`)).json
  app.identity.mailer.transport = smtp
  assert.deepEqual(mute.warnings.map((w: { code: string }) => w.code), ['address_unproven'])
})
