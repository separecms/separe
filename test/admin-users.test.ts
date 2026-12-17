// TES-377: instance admins manage users fully in Server admin › Users: profile (name, email, password), project roles,
// organization memberships, two-factor reset, self-protection, sign-in history and sessions, and the same over MCP.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { Mailer, MemoryTransport } from '../src/email/mailer.ts'
import { deviceOf } from '../src/identity/device.ts'
import { hotp, totpStep, base32Decode } from '../src/auth/crypto.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-admin-users-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-admin-users'
const mem = new MemoryTransport()
app.identity.mailer = new Mailer(mem, 'Separe <no-reply@cms.test>')
const http = createHttpApp(app)
const trustProxy = process.env.SEPARE_TRUSTED_PROXIES
test.after(() => { rmSync(dir, { recursive: true, force: true }); if (trustProxy === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = trustProxy })

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

class Client {
  cookie = ''
  csrf = ''
  token = ''
  headers: Record<string, string> = {}
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...this.headers, ...headers }
    if (this.token) h.authorization = `Bearer ${this.token}`
    else if (this.cookie) { h.cookie = this.cookie; if (this.csrf) h['x-csrf-token'] = this.csrf }
    if (body !== undefined) h['content-type'] = 'application/json'
    const res = await http.request(`http://cms.test${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined })
    const set = res.headers.get('set-cookie')
    if (set?.startsWith('separe_session=')) this.cookie = set.split(';')[0]
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    if (json?.csrfToken) this.csrf = json.csrfToken
    return { status: res.status, json }
  }
  async login(email: string, password: string) {
    const r = await this.call('POST', '/v1/auth/login', { email, password })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return r
  }
}
const mailTo = (to: string) => [...mem.sent].reverse().find((m) => m.to === to)

const owner = new Client()
let ownerId = ''
let pid = ''
let pid2 = ''
let bobId = ''
let carolId = ''
const PW = 'owner-password-1'

test('setup: an instance admin, two projects and two users', async () => {
  const s = await owner.call('POST', '/v1/auth/setup', { setupToken: 'setup-admin-users', email: 'owner@cms.test', password: PW, projectName: 'Site' })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  ownerId = s.json.user.id
  pid = s.json.project.id
  const p2 = await owner.call('POST', '/v1/projects', { name: 'Shop' })
  assert.equal(p2.status, 201, JSON.stringify(p2.json))
  pid2 = p2.json.project.id
  const bob = await owner.call('POST', '/v1/instance/users', { email: 'bob@cms.test', name: 'Bob', password: 'bob-password-1' })
  const carol = await owner.call('POST', '/v1/instance/users', { email: 'carol@cms.test', name: 'Carol', password: 'carol-password-1' })
  assert.equal(bob.status, 201); assert.equal(carol.status, 201)
  bobId = bob.json.user.id; carolId = carol.json.user.id
})

test('edit user: name and email (normalised, unique, recorded, the old address is told)', async () => {
  // TES-596 (review): another account's address asks "Confirm it's you" (Forgot password would hand the account over).
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bobId}`, { name: 'Robert', email: 'Robert@CMS.test' })).json.error.code, 'reauth_required')
  const r = await owner.call('PATCH', `/v1/instance/users/${bobId}`, { name: 'Robert', email: '  Robert@CMS.test ', currentPassword: PW })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.user.email, 'robert@cms.test')
  assert.equal(r.json.user.name, 'Robert')
  const notice = mailTo('bob@cms.test')
  assert.ok(notice && /email address was changed/i.test(notice.subject), 'the old address gets a security notice')
  assert.match(notice!.text, /robert@cms\.test/)
  const log = await owner.call('GET', `/v1/instance/activity?action=user.email_changed`)
  const e = log.json.events.find((x: any) => x.target.id === bobId)
  assert.deepEqual(e.details, { from: 'bob@cms.test', to: 'robert@cms.test' })
  assert.equal(e.summary, 'Changed the email address of bob@cms.test to robert@cms.test')
  // Sign in with the new address.
  await new Client().login('robert@cms.test', 'bob-password-1')

  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bobId}`, { email: 'not-an-email' })).status, 400)
  const taken = await owner.call('PATCH', `/v1/instance/users/${bobId}`, { email: 'CAROL@cms.test' })
  assert.equal(taken.status, 409)
  assert.equal(taken.json.error.code, 'email_taken')
  assert.ok(taken.json.error.hint)
  // The same address is a no-op (no event, no email).
  const sent = mem.sent.length
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bobId}`, { email: 'robert@cms.test' })).status, 200)
  assert.equal(mem.sent.length, sent)
})

test('set a password: strength rules, sessions signed out, invited users become active, not for yourself', async () => {
  const bob = new Client()
  await bob.login('robert@cms.test', 'bob-password-1')
  assert.equal((await bob.call('GET', '/v1/auth/me')).status, 200)
  const weak = await owner.call('PATCH', `/v1/instance/users/${bobId}`, { password: 'short' })
  assert.equal(weak.status, 400)
  assert.match(weak.json.error.message, /at least 10/)
  // TES-596: anyone's password (not only an instance admin's) asks "Confirm it's you"; nothing changes without it.
  const bare = await owner.call('PATCH', `/v1/instance/users/${bobId}`, { password: 'bob-new-password-2' })
  assert.equal(bare.status, 403)
  assert.equal(bare.json.error.code, 'reauth_required')
  assert.equal((await bob.call('GET', '/v1/auth/me')).status, 200, 'still signed in')
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${bobId}`, { password: 'bob-new-password-2', currentPassword: PW })).status, 200)
  assert.equal((await bob.call('GET', '/v1/auth/me')).status, 401, 'existing sessions are signed out')
  assert.equal((await new Client().call('POST', '/v1/auth/login', { email: 'robert@cms.test', password: 'bob-password-1' })).status, 401)
  await new Client().login('robert@cms.test', 'bob-new-password-2')
  assert.ok(/password was changed/i.test(mailTo('robert@cms.test')!.subject))
  const log = await owner.call('GET', `/v1/instance/activity?action=user.password_set`)
  assert.equal(log.json.events[0].target.id, bobId)
  assert.ok(!JSON.stringify(log.json.events[0]).includes('bob-new-password-2'))

  // An invited user (no password yet) can sign in once an admin sets one.
  app.admin.createUser({ email: 'dave@cms.test', name: 'Dave' }) // an account without a password (status invited)
  const dave = (await owner.call('GET', '/v1/instance/users?q=dave')).json.users[0]
  assert.equal(dave.status, 'invited')
  assert.equal((await owner.call('PATCH', `/v1/instance/users/${dave.id}`, { password: 'dave-password-1', currentPassword: PW })).status, 200)
  assert.equal((await owner.call('GET', `/v1/instance/users/${dave.id}`)).json.user.status, 'active')
  await new Client().login('dave@cms.test', 'dave-password-1')

  const self = await owner.call('PATCH', `/v1/instance/users/${ownerId}`, { password: 'owner-password-2' })
  assert.equal(self.status, 400)
  assert.match(self.json.error.hint, /Account/)
})

test('self-protection: the signed-in admin can edit their profile but not demote, disable or delete themselves', async () => {
  // TES-537 (second review): their own address changes only through Account (POST /v1/auth/email), never here.
  const own = await owner.call('PATCH', `/v1/instance/users/${ownerId}`, { name: 'Olga Owner', email: 'olga@cms.test' })
  assert.equal(own.status, 403, JSON.stringify(own.json))
  assert.equal(own.json.error.code, 'use_account_email')
  const r = await owner.call('PATCH', `/v1/instance/users/${ownerId}`, { name: 'Olga Owner' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.user.name, 'Olga Owner')
  app.identity.store.setUserEmail(ownerId, 'olga@cms.test') // as later tests expect
  for (const body of [{ status: 'disabled' }, { isInstanceAdmin: false }]) {
    const x = await owner.call('PATCH', `/v1/instance/users/${ownerId}`, body)
    assert.equal(x.status, 400)
    assert.ok(x.json.error.hint)
  }
  assert.equal((await owner.call('DELETE', `/v1/instance/users/${ownerId}`)).status, 400)
  assert.equal((await owner.call('GET', `/v1/instance/users/${ownerId}`)).json.user.isInstanceAdmin, true)
})

test('project roles from Server admin: add, change (custom roles too), last owner guard, remove', async () => {
  // The instance admin adds Robert to a project directly (an account with a password: no invitation).
  const add = await owner.call('POST', `/v1/projects/${pid}/members`, { email: 'robert@cms.test', role: 'editor' })
  assert.equal(add.status, 201, JSON.stringify(add.json))
  assert.equal(add.json.member.id, bobId)
  let d = (await owner.call('GET', `/v1/instance/users/${bobId}`)).json
  assert.deepEqual(d.projects.map((p: any) => [p.id, p.role]), [[pid, 'editor']])
  // Built-in and custom roles.
  const role = await owner.call('POST', `/v1/projects/${pid}/roles`, { name: 'Reviewer', permissions: ['content:read'] })
  assert.equal(role.status, 201)
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${bobId}`, { roleId: role.json.role.id })).status, 200)
  d = (await owner.call('GET', `/v1/instance/users/${bobId}`)).json
  assert.equal(d.projects[0].roleName, 'Reviewer')
  assert.equal((await owner.call('PATCH', `/v1/projects/${pid}/members/${bobId}`, { currentPassword: PW, role: 'admin' })).status, 200)
  // Robert (project admin, not an instance admin) cannot make himself owner, nor touch instance users.
  const robert = new Client()
  await robert.login('robert@cms.test', 'bob-new-password-2')
  assert.equal((await robert.call('PATCH', `/v1/projects/${pid}/members/${bobId}`, { role: 'owner' })).status, 403)
  for (const [m, p, b] of [['PATCH', `/v1/instance/users/${carolId}`, { email: 'x@cms.test' }], ['PATCH', `/v1/instance/users/${carolId}`, { password: 'carol-password-9' }], ['GET', `/v1/instance/users/${carolId}`, undefined],
    ['GET', `/v1/instance/users/${carolId}/sign-ins`, undefined], ['GET', `/v1/instance/users/${carolId}/sessions`, undefined], ['DELETE', `/v1/instance/users/${carolId}/sessions/0123456789abcdef01234567`, undefined]] as const) {
    const x = await robert.call(m, p, b)
    assert.equal(x.status, 403, `${m} ${p}`)
  }
  // The last owner of a project stays: the instance admin gets the server's error and hint.
  const shopOwners = (await owner.call('GET', `/v1/projects/${pid2}/members`)).json.members.filter((m: any) => m.role === 'owner')
  assert.equal(shopOwners.length, 1)
  const demote = await owner.call('PATCH', `/v1/projects/${pid2}/members/${shopOwners[0].id}`, { role: 'editor' })
  assert.equal(demote.status, 409)
  assert.match(demote.json.error.message, /no owner left/)
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid2}/members/${shopOwners[0].id}`)).status, 409)
  // Remove.
  assert.equal((await owner.call('DELETE', `/v1/projects/${pid}/members/${bobId}`)).status, 200)
  assert.deepEqual((await owner.call('GET', `/v1/instance/users/${bobId}`)).json.projects, [])
})

test('organizations from Server admin: add, change role, remove', async () => {
  const orgs = (await owner.call('GET', '/v1/organizations')).json.organizations
  const oid = orgs[0].id
  const add = await owner.call('POST', `/v1/organizations/${oid}/members`, { email: 'carol@cms.test', role: 'member' })
  assert.equal(add.status, 201, JSON.stringify(add.json))
  let d = (await owner.call('GET', `/v1/instance/users/${carolId}`)).json
  assert.deepEqual(d.organizations.map((o: any) => [o.id, o.role]), [[oid, 'member']])
  assert.equal((await owner.call('PATCH', `/v1/organizations/${oid}/members/${carolId}`, { role: 'developer' })).status, 200)
  d = (await owner.call('GET', `/v1/instance/users/${carolId}`)).json
  assert.equal(d.organizations[0].role, 'developer')
  assert.equal((await owner.call('DELETE', `/v1/organizations/${oid}/members/${carolId}`)).status, 204)
  assert.deepEqual((await owner.call('GET', `/v1/instance/users/${carolId}`)).json.organizations, [])
})

// TES-505: Server admin › Users filters by project and organization and shows each person's organizations.
let betaOrg = ''
let betaPid = ''
const ids = { dave: '', erin: '', finn: '' }
test('user list: filter by project and organization, organization count and names, sort, limits and denial', async () => {
  for (const n of ['dave', 'erin', 'finn'] as const) {
    const r = await owner.call('POST', '/v1/instance/users', { email: `${n}@filter.test`, name: n[0].toUpperCase() + n.slice(1), password: `${n}-password-1` })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    ids[n] = r.json.user.id
  }
  const o = await owner.call('POST', '/v1/organizations', { name: 'Beta' })
  assert.equal(o.status, 201, JSON.stringify(o.json))
  betaOrg = o.json.organization.id
  const bp = await owner.call('POST', '/v1/projects', { name: 'Beta site', organizationId: betaOrg })
  assert.equal(bp.status, 201, JSON.stringify(bp.json))
  betaPid = bp.json.project.id
  const alpha = app.identity.orgs.forUser(ownerId)[0].organization
  assert.notEqual(alpha.id, betaOrg)
  // Dave: the Site project (so its organization); Erin: the Beta project (so Beta) and the first organization directly; Finn: nothing.
  assert.equal((await owner.call('POST', `/v1/projects/${pid}/members`, { email: 'dave@filter.test', role: 'editor' })).status, 201)
  assert.equal((await owner.call('POST', `/v1/projects/${betaPid}/members`, { email: 'erin@filter.test', role: 'viewer' })).status, 201)
  assert.equal((await owner.call('POST', `/v1/organizations/${alpha.id}/members`, { email: 'erin@filter.test', role: 'member' })).status, 201)

  const list = async (query: string) => {
    const r = await owner.call('GET', `/v1/instance/users?q=filter.test&sort=email&order=asc&page=1&${query}`)
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return { emails: r.json.users.map((u: any) => u.email.split('@')[0]), total: r.json.total, users: r.json.users }
  }
  assert.deepEqual((await list(`projectId=${pid}`)).emails, ['dave'])
  assert.deepEqual((await list(`projectId=${pid},${betaPid}`)).emails, ['dave', 'erin'], 'a comma-separated list matches members of any')
  assert.deepEqual((await list(`projectId=${pid}&projectId=${betaPid}`)).emails, ['dave', 'erin'], 'repeated parameters too')
  assert.deepEqual((await list(`organizationId=${betaOrg}`)).emails, ['erin'])
  assert.deepEqual((await list(`organizationId=${alpha.id}`)).emails, ['dave', 'erin'])
  assert.deepEqual((await list(`organizationId=${alpha.id},${betaOrg}`)).emails, ['dave', 'erin'])
  assert.deepEqual((await list(`projectId=${pid}&organizationId=${betaOrg}`)).emails, [], 'both filters: members of both')
  assert.deepEqual((await list(`projectId=${betaPid}&organizationId=${alpha.id}`)).emails, ['erin'])
  const none = await list('projectId=no-such-project')
  assert.equal(none.total, 0)
  assert.deepEqual(none.emails, [])
  // With the filters, the paging contract's total counts the matches.
  const paged = await owner.call('GET', `/v1/instance/users?organizationId=${alpha.id}&q=filter.test&page=1&pageSize=1`)
  assert.equal(paged.json.total, 2)
  assert.equal(paged.json.pages, 2)
  assert.equal(paged.json.users.length, 1)

  // Each row counts and names the person's organizations (sorted by name).
  const all = await list('')
  const row = (n: string) => all.users.find((u: any) => u.email === `${n}@filter.test`)
  assert.equal(row('dave').organizationCount, 1)
  assert.deepEqual(row('dave').organizations, [{ id: alpha.id, name: alpha.name, role: 'member' }])
  assert.equal(row('erin').organizationCount, 2)
  assert.deepEqual(row('erin').organizations.map((x: any) => x.id).sort(), [alpha.id, betaOrg].sort())
  assert.deepEqual(row('erin').organizations.map((x: any) => x.name), [alpha.name, 'Beta'].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())))
  assert.equal(row('finn').organizationCount, 0)
  assert.deepEqual(row('finn').organizations, [])
  // TES-791: and its project roles, highest first, for the Role column.
  assert.deepEqual(row('dave').projectRoles, [{ role: 'editor', count: 1 }])
  assert.deepEqual(row('erin').projectRoles, [{ role: 'viewer', count: 1 }])
  assert.deepEqual(row('finn').projectRoles, [])
  const third = await owner.call('POST', '/v1/projects', { name: 'Alpha docs', organizationId: alpha.id }) // the same organization: the counts below stay
  assert.equal(third.status, 201, JSON.stringify(third.json))
  assert.equal((await owner.call('POST', `/v1/projects/${third.json.project.id}/members`, { email: 'dave@filter.test', role: 'developer' })).status, 201)
  assert.deepEqual((await list('')).users.find((u: any) => u.email === 'dave@filter.test').projectRoles, [{ role: 'developer', count: 1 }, { role: 'editor', count: 1 }])
  assert.equal((await owner.call('DELETE', `/v1/projects/${third.json.project.id}/members/${ids.dave}`)).status, 200)
  // Sortable by the number of organizations.
  const byOrgs = await owner.call('GET', '/v1/instance/users?q=filter.test&sort=organizations&order=desc&page=1')
  assert.equal(byOrgs.status, 200, JSON.stringify(byOrgs.json))
  assert.deepEqual(byOrgs.json.users.map((u: any) => u.email), ['erin@filter.test', 'dave@filter.test', 'finn@filter.test'])

  // At most 100 ids per filter.
  const many = await owner.call('GET', `/v1/instance/users?projectId=${Array.from({ length: 101 }, (_, i) => `p${i}`).join(',')}`)
  assert.equal(many.status, 400)
  assert.equal(many.json.error.code, 'bad_request')
  assert.ok(many.json.error.hint)

  // Only instance admins list users, with or without the filters (Dave is a project editor).
  const dave = new Client()
  await dave.login('dave@filter.test', 'dave-password-1')
  for (const q of [`projectId=${pid}`, `organizationId=${alpha.id}`, `projectId=${pid}&organizationId=${alpha.id}`, '']) {
    const r = await dave.call('GET', `/v1/instance/users?${q}`)
    assert.equal(r.status, 403, q)
    assert.ok(!JSON.stringify(r.json).includes('erin@filter.test'))
  }
  assert.equal((await new Client().call('GET', `/v1/instance/users?projectId=${pid}`)).status, 401)
})

test('device parsing', () => {
  assert.deepEqual(deviceOf(IPHONE), { browser: 'Safari', os: 'iOS', type: 'mobile' })
  assert.deepEqual(deviceOf(MAC), { browser: 'Chrome', os: 'macOS', type: 'desktop' })
  assert.deepEqual(deviceOf('curl/8.4.0'), { browser: 'Script', os: null, type: 'script' })
  assert.deepEqual(deviceOf(null), { browser: 'Unknown', os: null, type: 'unknown' })
})

let carolPhone: Client
let carolMac: Client

test('sign-in history: method, device, country only behind a trusted proxy, IP in the activity IP mode, failures', async () => {
  // Without SEPARE_TRUSTED_PROXIES a geo header is ignored (anyone could send it).
  delete process.env.SEPARE_TRUSTED_PROXIES
  carolMac = new Client()
  carolMac.headers = { 'user-agent': MAC, 'cf-ipcountry': 'DE' }
  await carolMac.login('carol@cms.test', 'carol-password-1')
  // Behind a trusted proxy: the forwarded address and the CDN's country header.
  process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // in-process requests count as loopback peers
  carolPhone = new Client()
  carolPhone.headers = { 'user-agent': IPHONE, 'x-forwarded-for': '203.0.113.77', 'cf-ipcountry': 'sk' }
  await carolPhone.login('carol@cms.test', 'carol-password-1')
  const wrong = new Client()
  wrong.headers = { 'user-agent': MAC, 'x-forwarded-for': '198.51.100.9', 'x-vercel-ip-country': 'AT' }
  assert.equal((await wrong.call('POST', '/v1/auth/login', { email: 'carol@cms.test', password: 'nope-nope-nope' })).status, 401)

  const h = await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?pageSize=2`)
  assert.equal(h.status, 200, JSON.stringify(h.json))
  assert.equal(h.json.total, 3)
  assert.equal(h.json.pages, 2)
  const [failed, phone] = h.json.signIns
  assert.equal(failed.result, 'failed')
  assert.equal(failed.outcome, 'failed')
  assert.equal(failed.method, 'password')
  assert.equal(failed.country, 'AT')
  assert.equal(failed.ip, '198.51.100.0', 'truncated (the default instance IP mode)')
  assert.equal(phone.result, 'signed_in')
  assert.equal(phone.method, 'password')
  assert.equal(phone.country, 'SK')
  assert.equal(phone.ip, '203.0.113.0')
  assert.deepEqual(phone.device, { browser: 'Safari', os: 'iOS', type: 'mobile' })
  assert.match(phone.session, /^[0-9a-f]{24}$/)
  const mac = (await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?page=2&pageSize=2`)).json.signIns[0]
  assert.equal(mac.country, null, 'no country without a trusted proxy')
  assert.deepEqual(mac.device, { browser: 'Chrome', os: 'macOS', type: 'desktop' })

  // The person's own history.
  const own = await carolPhone.call('GET', '/v1/auth/sign-ins')
  assert.equal(own.status, 200)
  assert.equal(own.json.total, 3)

  // IP policy none (TES-823: the client details policy): new sign-ins have no address, and the admin's session list hides addresses too.
  assert.equal((await owner.call('PATCH', '/v1/instance/modules', { modules: { client_details: true } })).status, 200)
  assert.equal((await owner.call('PATCH', '/v1/instance/client-details', { ip: 'none', forms: false, security: false })).status, 200)
  const again = new Client()
  again.headers = { 'user-agent': MAC, 'x-forwarded-for': '192.0.2.10' }
  await again.login('carol@cms.test', 'carol-password-1')
  const latest = (await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?pageSize=1`)).json.signIns[0]
  assert.equal(latest.ip, null)
  const ss = (await owner.call('GET', `/v1/instance/users/${carolId}/sessions`)).json.sessions
  assert.ok(ss.length >= 3)
  assert.ok(ss.every((s: any) => s.ip === null), 'IP mode none hides session addresses from admins')
  const mine = (await again.call('GET', '/v1/auth/account')).json.sessions
  assert.ok(mine.some((s: any) => s.ip === '192.0.2.10' && s.current), 'the person sees their own full address')
  assert.equal((await owner.call('PATCH', '/v1/instance/client-details', { ip: null, forms: null, security: null })).status, 200)
  assert.equal((await owner.call('PATCH', '/v1/instance/modules', { modules: { client_details: null } })).status, 200)
  assert.equal((await again.call('POST', '/v1/auth/logout')).status, 200)
})

test('locked: the attempt that uses up the allowance is marked', async () => {
  const c = new Client()
  c.headers = { 'x-forwarded-for': '198.51.100.200' }
  let status = 0
  for (let i = 0; i < 10; i++) status = (await c.call('POST', '/v1/auth/login', { email: 'robert@cms.test', password: `wrong-password-${i}` })).status
  assert.equal(status, 401)
  assert.equal((await c.call('POST', '/v1/auth/login', { email: 'robert@cms.test', password: 'wrong-password-x' })).status, 429)
  const h = (await owner.call('GET', `/v1/instance/users/${bobId}/sign-ins?pageSize=100`)).json.signIns
  assert.equal(h.filter((s: any) => s.result === 'locked').length, 1)
  assert.equal(h[0].result, 'locked')
})

test('sessions: listed with device and country; an admin signs out one session', async () => {
  const ss = (await owner.call('GET', `/v1/instance/users/${carolId}/sessions`)).json.sessions
  const phone = ss.find((s: any) => s.device.os === 'iOS')
  assert.equal(phone.country, 'SK')
  assert.equal(phone.method, 'password')
  assert.equal(phone.ip, '203.0.113.0')
  assert.equal(phone.current, false)
  const r = await owner.call('DELETE', `/v1/instance/users/${carolId}/sessions/${phone.id}`)
  assert.equal(r.status, 200)
  assert.equal((await carolPhone.call('GET', '/v1/auth/me')).status, 401)
  assert.equal((await carolMac.call('GET', '/v1/auth/me')).status, 200, 'other sessions stay')
  assert.equal((await owner.call('DELETE', `/v1/instance/users/${carolId}/sessions/${phone.id}`)).status, 404)
  const log = await owner.call('GET', `/v1/instance/activity?action=auth.session.revoked`)
  assert.equal(log.json.events[0].details.session, phone.id)
  // The admin's own sessions carry the current marker.
  const own = (await owner.call('GET', `/v1/instance/users/${ownerId}/sessions`)).json.sessions
  assert.ok(own.some((s: any) => s.current))
})

test('two-factor: a wrong code is a failed sign-in; an instance admin resets it', async () => {
  const r = await owner.call('DELETE', `/v1/instance/users/${carolId}/2fa`, { currentPassword: PW })
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'not_enabled')
  const setup = await carolMac.call('POST', '/v1/auth/2fa/setup', { password: 'carol-password-1' })
  assert.equal(setup.status, 200)
  assert.equal((await carolMac.call('POST', '/v1/auth/2fa/enable', { code: hotp(base32Decode(setup.json.secret), totpStep()) })).status, 200)
  const c = new Client()
  const l = await c.call('POST', '/v1/auth/login', { email: 'carol@cms.test', password: 'carol-password-1' })
  assert.equal(l.json.twoFactorRequired, true)
  assert.equal((await c.call('POST', '/v1/auth/login/2fa', { challenge: l.json.challenge, code: '000000' })).status, 401)
  const last = (await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?pageSize=1`)).json.signIns[0]
  assert.equal(last.result, 'two_factor_failed')
  assert.equal(last.method, 'password+totp')
  assert.equal((await owner.call('GET', `/v1/instance/users/${carolId}`)).json.twoFactor, true)
  assert.equal((await owner.call('DELETE', `/v1/instance/users/${carolId}/2fa`, { currentPassword: PW })).status, 200)
  assert.equal((await owner.call('GET', `/v1/instance/users/${carolId}`)).json.twoFactor, false)
  await carolMac.login('carol@cms.test', 'carol-password-1')
})

// ------------------------------------------------------------------------------------------------ MCP parity
let rpcId = 0
let pat = ''
async function tool(name: string, args: Record<string, unknown> = {}) {
  const r = await owner.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }, { authorization: `Bearer ${pat}` })
  const res = r.json.result
  const parsed = JSON.parse(res.content[0].text)
  return { ok: !res.isError, data: res.isError ? parsed.error : parsed }
}
/** TES-712: the instance routes through call_api (no project: the scoped variant). */
const api = (method: string, path: string, more: Record<string, unknown> = {}) => tool('call_api', { method, path, ...more })

test('MCP: an instance admin agent reads users; their changes, roles and sign-ins are Studio only (TES-856)', async () => {
  const t = await owner.call('POST', '/v1/auth/agent-tokens', { label: 'Admin agent', currentPassword: PW })
  assert.equal(t.status, 201, JSON.stringify(t.json))
  pat = t.json.secret
  const saved = { cookie: owner.cookie }
  owner.cookie = ''
  const rpc = async (name: string, args: Record<string, unknown> = {}) => (await owner.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }, { authorization: `Bearer ${pat}` })).json
  const studioOnly = (r: { ok: boolean; data: any }, url: RegExp) => {
    assert.equal(r.ok, false, JSON.stringify(r.data))
    assert.equal(r.data.code, 'studio_only', JSON.stringify(r.data))
    assert.match(r.data.details.url, url)
  }
  try {
    const list = (await owner.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' }, { authorization: `Bearer ${pat}` })).json.result.tools
    const x = list.find((y: any) => y.name === 'call_api')
    assert.ok(x, 'missing call_api')
    assert.ok(x.title && x.annotations && typeof x.annotations.readOnlyHint === 'boolean' && typeof x.annotations.destructiveHint === 'boolean' && typeof x.annotations.idempotentHint === 'boolean')
    // Roles and sign-ins have no tools: a person changes roles and reads sign-ins in the Studio.
    for (const gone of ['set_user_role', 'list_user_sign_ins']) {
      assert.ok(!list.some((y: any) => y.name === gone), `${gone} is not a tool`)
      assert.equal((await rpc(gone, { id: carolId })).error?.data?.code, 'unknown_tool', gone)
    }

    const u = await api('GET', `/v1/instance/users/${carolId}`)
    assert.ok(u.ok, JSON.stringify(u.data))
    assert.equal(u.data.user.email, 'carol@cms.test')
    // Changing anyone (a name, an address, an instance admin's address) is Studio only.
    studioOnly(await api('PATCH', `/v1/instance/users/${carolId}`, { body: { name: 'Caroline' }, confirm: true }), /\/admin\/instance\/users$/)
    studioOnly(await api('PATCH', `/v1/instance/users/${carolId}`, { body: { email: 'Caroline@cms.test' }, confirm: true }), /\/admin\/instance\/users$/)
    studioOnly(await api('PATCH', `/v1/instance/users/${ownerId}`, { body: { email: 'agent-owned@cms.test' }, confirm: true }), /\/admin\/instance\/users$/)
    assert.notEqual(app.admin.userById(carolId)!.name, 'Caroline')
    assert.equal(app.admin.userById(carolId)!.email, 'carol@cms.test')
    // Project and organization roles through call_api: Studio only.
    studioOnly(await api('POST', `/v1/projects/${pid2}/members`, { project: pid2, body: { email: 'carol@cms.test', role: 'viewer' } }), /\/settings\/members\/members$/)
    const org = app.identity.orgs.forUser(ownerId)[0].organization.id
    studioOnly(await api('POST', `/v1/organizations/${org}/members`, { body: { email: 'carol@cms.test', role: 'member' } }), /\/settings\/members$/)
    assert.equal(app.identity.store.grant(pid2, carolId), undefined)
    // Sign-ins and sessions: agents neither read nor end them.
    studioOnly(await api('GET', `/v1/instance/users/${carolId}/sign-ins`), /\/admin\/instance\/sign-ins$/)
    const sid = (await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?pageSize=1`, undefined, { cookie: saved.cookie })).json.sessions?.[0]?.id ?? 'any-session'
    studioOnly(await api('DELETE', `/v1/instance/users/${carolId}/sessions/${sid}`, { confirm: true }), /\/admin\/instance\/sign-ins$/)
  } finally { owner.cookie = saved.cookie }
  // A person makes the same change in the Studio.
  const e = await owner.call('PATCH', `/v1/instance/users/${carolId}`, { name: 'Caroline' })
  assert.equal(e.status, 200, JSON.stringify(e.json))
  assert.equal(e.json.user.name, 'Caroline')
  assert.equal((await owner.call('GET', `/v1/instance/users/${carolId}/sign-ins?pageSize=1`)).status, 200)
})

test('MCP: call_api GET /v1/instance/users filters by project and organization and returns the organizations', async () => {
  const saved = { cookie: owner.cookie }
  owner.cookie = ''
  try {
    const tools = (await owner.call('POST', '/mcp?toolsets=all', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' }, { authorization: `Bearer ${pat}` })).json.result.tools
    assert.ok(!tools.some((y: any) => y.name === 'list_users'), 'the users are call_api GET /v1/instance/users')
    const emails = (r: any) => r.data.users.map((u: any) => u.email).sort()
    const byProject = await api('GET', '/v1/instance/users', { query: { q: 'filter.test', projectId: `${pid},${betaPid}` } })
    assert.ok(byProject.ok, JSON.stringify(byProject.data))
    assert.deepEqual(emails(byProject), ['dave@filter.test', 'erin@filter.test'])
    const byOrg = await api('GET', '/v1/instance/users', { query: { q: 'filter.test', organizationId: betaOrg, page: 1 } })
    assert.ok(byOrg.ok, JSON.stringify(byOrg.data))
    assert.deepEqual(emails(byOrg), ['erin@filter.test'])
    assert.equal(byOrg.data.total, 1)
    assert.equal(byOrg.data.users[0].organizationCount, 2)
    assert.ok(byOrg.data.users[0].organizations.some((o: any) => o.id === betaOrg && o.name === 'Beta'))
    const both = await api('GET', '/v1/instance/users', { query: { q: 'filter.test', projectId: pid, organizationId: betaOrg } })
    assert.deepEqual(both.data.users, [])
    const sorted = await api('GET', '/v1/instance/users', { query: { q: 'filter.test', sort: 'organizations', order: 'asc' } })
    assert.ok(sorted.ok, JSON.stringify(sorted.data))
    assert.equal(sorted.data.users[0].email, 'finn@filter.test')
  } finally { owner.cookie = saved.cookie }
})
