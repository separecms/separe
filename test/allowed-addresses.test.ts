// TES-993: Server admin › Security › Allowed addresses. The entries, the lock-out guard, every way in from an address
// that is not on the list (a walk over all registered routes included), tokens, the proxy in front, live streams and the
// command that opens the door again.
import './all-modules.ts'
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { ALLOWED_ADDRESSES_KEY, ALLOWED_ADDRESSES_RECOVERY, allowedAddresses, isLocalHost, normalizeAddress, recheckStreams, setAllowedAddresses, suggestedAddress } from '../src/auth/allowed-addresses.ts'
import { factsOf } from '../src/server/route-facts.ts'
import { MODULES, onlyModules, setInstanceModules } from '../src/modules.ts'
import { toEvent } from '../src/activity/store.ts'
import { securityLog } from '../src/security/log.ts'

const HOME = '198.51.100.20', OFFICE = '203.0.113.7'
const URL_ = '/v1/instance/allowed-addresses'
const PROOF = { currentPassword: 'owner-password-1' }
const prevProxies = process.env.SEPARE_TRUSTED_PROXIES
delete process.env.SEPARE_TRUSTED_PROXIES

const h = await securityHarness({ publicUrl: 'https://cms.example.org' }, { rich: true })
const { app, http, pid, owner } = h
after(() => { h.cleanup(); if (prevProxies === undefined) delete process.env.SEPARE_TRUSTED_PROXIES; else process.env.SEPARE_TRUSTED_PROXIES = prevProxies })
setInstanceModules(app, onlyModules(MODULES), { replace: true })
const token = await h.token(['content:read', 'content:write'])
const editor = await h.member('editor@sec.test', 'editor')

/** A request from an address: the socket peer, as a server without a proxy sees it. */
async function from(ip: string, method: string, path: string, o: CallOpts = {}): Promise<Res> {
  const headers: Record<string, string> = { ...o.headers }
  if (o.token) headers.authorization = `Bearer ${o.token}`
  else if (!o.anonymous) { headers.cookie = o.cookie ?? owner.cookie; headers['x-csrf-token'] = o.csrf ?? owner.csrf }
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  if (write && !headers['content-type']) headers['content-type'] = 'application/json'
  const res = await http.request(`https://cms.example.org${path}`, { method, headers, ...(write ? { body: o.raw ?? JSON.stringify(o.body ?? {}) } : {}) }, { incoming: { socket: { remoteAddress: ip } } } as never)
  const text = (res.headers.get('content-type') ?? '').startsWith('text/event-stream') ? (await res.body?.cancel(), '') : await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const actor = { kind: 'system' as const, id: 'test', label: 'test' }
const entry = (address: string, note = '') => ({ address, note, addedAt: null, addedBy: null })
const on = (addresses: string[], credentials = false) => { setAllowedAddresses(app, { enabled: true, credentials, entries: addresses.map((a) => entry(a)) }, { by: null, actor }) }
beforeEach(() => { app.admin.settings.delete(ALLOWED_ADDRESSES_KEY); delete process.env.SEPARE_TRUSTED_PROXIES })
const refused = (r: Res, ip: string, what = '') => {
  assert.equal(r.status, 403, `${what} ${r.status} ${r.text.slice(0, 200)}`)
  assert.equal(r.json.error.code, 'address_not_allowed', what)
  assert.deepEqual(r.json.error.details, { address: ip })
}

// ------------------------------------------------------------------------------------------------ entries
test('one spelling for every form of an entry', () => {
  const same: Record<string, string> = {
    '203.0.113.7': '203.0.113.7', ' 203.0.113.7 ': '203.0.113.7', '203.0.113.7/32': '203.0.113.7', '203.0.113.7/24': '203.0.113.0/24', '10.0.0.0/8': '10.0.0.0/8',
    '2001:DB8:0:0::7': '2001:db8::7', '2001:db8::7/128': '2001:db8::7', '2001:db8:1:2:3::/64': '2001:db8:1:2::/64', '2001:db8::/32': '2001:db8::/32', 'fd00::/8': 'fd00::/8', 'fc00::/7': 'fc00::/7',
    '::ffff:203.0.113.7': '203.0.113.7', '::ffff:203.0.113.0/120': '203.0.113.0/24', '::1': '::1',
  }
  for (const [input, address] of Object.entries(same)) assert.deepEqual(normalizeAddress(input), { address }, input)
  for (const wide of ['0.0.0.0/0', '::/0', '0.0.0.0/1', '128.0.0.0/1', '::/1', '8000::/1', '2000::/3', '1.2.3.4/7', '2001::/15', '::ffff:0:0/96', '::ffff:0.0.0.0/97']) {
    const r = normalizeAddress(wide) as { message: string }
    assert.match(r.message ?? '', /is too wide/, wide)
  }
  for (const no of ['', '  ', 'office', '203.0.113', '203.0.113.256', '203.0.113.*', '203.0.113.0/33', '203.0.113.0/x', '2001:db8::/129', '203.0.113.1-203.0.113.9', null, 7]) assert.ok('message' in normalizeAddress(no), String(no))
})

test('a list is checked as a whole: every entry with a problem is named, with the fix', async () => {
  const r = await from(OFFICE, 'PATCH', URL_, { body: { entries: [{ address: '203.0.113.0/24', note: ' The  office ' }, { address: 'office' }, '203.0.113.9/24', { address: '0.0.0.0/0' }, { address: '198.51.100.1', note: 'x'.repeat(201) }] } })
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'invalid_allowed_address')
  assert.deepEqual(r.json.error.details.problems.map((p: any) => [p.index, p.field]), [[1, 'address'], [2, 'address'], [3, 'address'], [4, 'note']])
  assert.ok(r.json.error.details.problems.every((p: any) => p.message && p.hint))
  assert.match(r.json.error.details.problems[1].message, /203\.0\.113\.0\/24 is on the list already/)
  assert.equal((await from(OFFICE, 'PATCH', URL_, { body: { entries: Array.from({ length: 201 }, (_, i) => `10.0.${i}.1`) } })).json.error.details.max, 200)
  assert.equal(allowedAddresses(app).entries.length, 0, 'nothing was stored')
})

// ------------------------------------------------------------------------------------------------ the settings routes
test('the list is edited while it is off, then turned on; the page says who changed what', async () => {
  const empty = (await from(OFFICE, 'GET', URL_)).json
  assert.deepEqual([empty.enabled, empty.credentials, empty.entries, empty.you.address, empty.you.suggestion, empty.you.problem], [false, false, [], OFFICE, OFFICE, null])
  assert.equal(empty.recovery, ALLOWED_ADDRESSES_RECOVERY)
  // While it is off nothing is guarded: no confirmation.
  const saved = await from(OFFICE, 'PATCH', URL_, { body: { entries: [{ address: '203.0.113.7/24', note: ' The  office ' }] } })
  assert.equal(saved.status, 200, saved.text)
  assert.deepEqual([saved.json.entries[0].address, saved.json.entries[0].note], ['203.0.113.0/24', 'The office'])
  assert.ok(saved.json.entries[0].addedAt && saved.json.entries[0].addedBy.name)
  assert.equal((await from(HOME, 'GET', '/v1/auth/me')).status, 200, 'off: everybody is let in')
  // Turning it on asks for the confirmation.
  const ask = await from(OFFICE, 'PATCH', URL_, { body: { enabled: true } })
  assert.equal(ask.json.error.code, 'reauth_required')
  const turned = await from(OFFICE, 'PATCH', URL_, { body: { enabled: true, ...PROOF } })
  assert.equal(turned.status, 200, turned.text)
  assert.deepEqual(turned.json.changed, { enabled: true })
  assert.equal(turned.headers.get('cache-control'), 'private, no-store')
  // A second admin with an old page does not overwrite the list.
  const stale = await from(OFFICE, 'PATCH', URL_, { body: { entries: [], revision: 0, ...PROOF } })
  assert.equal(stale.json.error.code, 'allowed_addresses_changed')
  // The same list again changes nothing, and asks for nothing.
  const same = await from(OFFICE, 'PATCH', URL_, { body: { entries: [{ address: '203.0.113.0/24', note: 'The office' }] } })
  assert.deepEqual([same.status, same.json.changed], [200, {}])
  const off = await from(OFFICE, 'PATCH', URL_, { body: { enabled: false } })
  assert.equal(off.json.error.code, 'reauth_required', 'turning it off is confirmed too')
  assert.equal((await from(OFFICE, 'PATCH', URL_, { body: { enabled: false, ...PROOF } })).json.enabled, false)
  const events = (app.admin.db.prepare("SELECT * FROM audit_log WHERE action = 'instance.allowed_addresses_updated' ORDER BY ts DESC, id DESC").all() as Record<string, unknown>[]).map(toEvent) as any[]
  assert.match(events[0].summary, /^Changed the allowed addresses: turned the limit off \(1 entry on the list\)/)
  assert.ok(events.some((e) => /added 1 entry/.test(e.summary) && e.category === 'security' && e.actor.id))
  assert.ok(!JSON.stringify(events).includes('203.0.113.0/24'), 'agents read the activity log: it never holds the addresses')
})

test('nobody locks themselves out, and an unknown client address turns nothing on', async () => {
  const add = (ip: string, list: string[], extra = {}) => from(ip, 'PATCH', URL_, { body: { enabled: true, entries: list, ...PROOF, ...extra } })
  assert.equal((await add(OFFICE, [])).json.error.code, 'allowed_addresses_empty')
  const self = await add(HOME, ['203.0.113.0/24'])
  assert.equal(self.status, 409)
  assert.deepEqual([self.json.error.code, self.json.error.details], ['address_self_lockout', { address: HOME, suggestion: HOME }])
  assert.equal((await add('2001:db8:1:2:aaaa::1', ['203.0.113.0/24'])).json.error.details.suggestion, '2001:db8:1:2::/64')
  assert.equal((await add(HOME, ['203.0.113.0/24'], { dryRun: true })).json.error.code, 'address_self_lockout', 'a dry run says it too')
  // On: a list without the caller is refused, and the old one stays.
  assert.equal((await add(OFFICE, ['203.0.113.0/24'])).status, 200)
  assert.equal((await from(OFFICE, 'PATCH', URL_, { body: { entries: [HOME], ...PROOF } })).json.error.code, 'address_self_lockout')
  assert.equal(allowedAddresses(app).entries[0].address, '203.0.113.0/24')
  app.admin.settings.delete(ALLOWED_ADDRESSES_KEY)

  // A proxy that SEPARE_TRUSTED_PROXIES does not name: forwarded headers from anywhere, or a private peer on a public server.
  for (const [peer, headers] of [['172.18.0.2', { 'x-forwarded-for': OFFICE }], ['172.18.0.2', {}], ['127.0.0.1', {}], ['203.0.113.99', { forwarded: 'for=1.2.3.4' }], ['203.0.113.99', { 'cf-connecting-ip': '1.2.3.4' }]] as const) {
    const view = (await from(peer, 'GET', URL_, { headers })).json
    assert.equal(view.you.problem?.code, 'client_address_unknown', peer)
    assert.match(view.you.problem.hint, /SEPARE_TRUSTED_PROXIES/)
    const r = await from(peer, 'PATCH', URL_, { headers, body: { enabled: true, entries: [peer, '203.0.113.0/24'], ...PROOF } })
    assert.deepEqual([r.status, r.json.error?.code], [409, 'client_address_unknown'], peer)
  }
  // The same proxy, trusted: the client's address counts. Without a forwarded address, or with a CDN in front, it does not.
  process.env.SEPARE_TRUSTED_PROXIES = 'private'
  const via = (headers: Record<string, string>) => from('172.18.0.2', 'GET', URL_, { headers }).then((r) => r.json.you)
  assert.deepEqual(await via({ 'x-forwarded-for': OFFICE }), { address: OFFICE, entry: null, suggestion: OFFICE, problem: null })
  assert.deepEqual([(await via({ 'x-forwarded-for': '10.8.0.4' })).address, (await via({ 'x-forwarded-for': '10.8.0.4' })).problem], ['10.8.0.4', null], 'a VPN address behind the proxy is an address like any other')
  assert.equal((await via({})).problem?.code, 'client_address_unknown')
  assert.match((await via({ 'x-forwarded-for': '162.158.1.1', 'cf-connecting-ip': OFFICE })).problem.message, /CDN/)
})

test('a server on localhost or a private name needs no proxy setting', () => {
  for (const url of ['http://localhost:4400', 'http://127.0.0.1', 'http://192.168.1.4:4400', 'http://[::1]:4400', 'https://cms.company.internal', 'http://nas', 'http://cms.test', 'https://[fd00::4]']) assert.equal(isLocalHost(url), true, url)
  for (const url of ['https://cms.example.org', 'https://203.0.113.4', 'https://[2001:db8::4]', 'nonsense']) assert.equal(isLocalHost(url), false, url)
  assert.deepEqual([suggestedAddress('::1'), suggestedAddress('::ffff:203.0.113.7'), suggestedAddress('local')], ['::1', '203.0.113.7', null])
})

test('a dry run names the administrators whose recent sessions would be refused', async () => {
  const ana = app.admin.createUser({ email: 'ana@sec.test', name: 'Ana', status: 'active', isInstanceAdmin: true } as never)
  for (const ip of ['198.51.100.77', '203.0.113.50']) app.admin.db.prepare('UPDATE sessions SET ip = ? WHERE id_hash = ?').run(ip, app.admin.createSession(ana.id).session.idHash)
  const r = await from(OFFICE, 'PATCH', URL_, { body: { enabled: true, entries: ['203.0.113.0/24'], dryRun: true } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.shutOut.filter((x: any) => x.email === 'ana@sec.test').map((x: any) => x.address), ['198.51.100.77'])
  assert.equal(allowedAddresses(app).enabled, false)
  // While it is on, only who gets in now and would not any more: ana's old session was shut out before.
  on(['203.0.113.0/24'])
  const narrower = await from(OFFICE, 'PATCH', URL_, { body: { entries: [OFFICE], dryRun: true } })
  assert.deepEqual(narrower.json.shutOut.map((x: any) => x.address), ['203.0.113.50'])
})

test('the test field: an address against the list', async () => {
  const t = (body: unknown) => from(OFFICE, 'POST', `${URL_}/test`, { body })
  await from(OFFICE, 'PATCH', URL_, { body: { entries: [{ address: '203.0.113.0/24', note: 'Office' }, { address: '203.0.113.7', note: 'Desk' }] } })
  assert.deepEqual((await t({ address: OFFICE })).json, { address: OFFICE, allowed: true, entry: { address: '203.0.113.7', note: 'Desk' } })
  assert.deepEqual((await t({ address: HOME })).json, { address: HOME, allowed: false, entry: null })
  assert.equal((await t({ address: '203.0.113.0/24' })).json.error.code, 'invalid_allowed_address')
})

test('only a person who administers the server reads or changes it: not members, tokens or agents', async () => {
  const instance = await from(OFFICE, 'POST', '/v1/instance/tokens', { body: { label: 'ops', scope: 'ops', expiresInDays: 30, ...PROOF } })
  assert.equal(instance.status, 201, instance.text)
  for (const [method, path] of [['GET', URL_], ['PATCH', URL_], ['POST', `${URL_}/test`]] as const) {
    assert.equal((await from(OFFICE, method, path, { anonymous: true })).status, 401)
    assert.equal((await from(OFFICE, method, path, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
    const t = await from(OFFICE, method, path, { token })
    assert.deepEqual([t.status, t.json.error.code], [403, 'studio_only'], `${method} ${path}`)
    assert.equal((await from(OFFICE, method, path, { token: instance.json.secret })).status, 403)
  }
})

// ------------------------------------------------------------------------------------------------ the gate
test('a person outside the list: refused, neither signed out nor extended, and back in without signing in', async () => {
  on(['203.0.113.0/24'])
  const seen = () => (app.admin.db.prepare('SELECT ip, last_seen_at, expires_at FROM sessions ORDER BY id_hash').all() as unknown[])
  const before = JSON.stringify(seen())
  const r = await from(HOME, 'GET', '/v1/auth/me')
  refused(r, HOME)
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.match(r.json.error.message, /198\.51\.100\.20/)
  assert.ok(!r.text.includes('203.0.113'), 'the list stays secret')
  refused(await from(HOME, 'GET', `/v1/projects/${pid}`), HOME)
  refused(await from(HOME, 'POST', '/v1/auth/session'), HOME)
  // A cookie that never was a session gets the same answer: nothing is learned from it.
  const fake = await from(HOME, 'GET', '/v1/auth/me', { cookie: `${owner.cookie.split('=')[0]}=nothing` })
  assert.equal(fake.text, r.text)
  assert.equal(JSON.stringify(seen()), before, 'the session was neither touched nor ended')
  assert.equal((await from(OFFICE, 'GET', '/v1/auth/me')).status, 200, 'back at the office')
  assert.equal((await from('::ffff:203.0.113.9', 'GET', '/v1/auth/me')).status, 200, 'an IPv4 address in IPv6 dress is the same address')
  refused(await from('::ffff:198.51.100.20', 'GET', '/v1/auth/me'), HOME)
  refused(await from('2001:db8::1', 'GET', '/v1/auth/me'), '2001:db8::1')
  assert.equal((await from(OFFICE, 'GET', '/v1/auth/me', { headers: { 'x-forwarded-for': HOME } })).status, 200)
})

test('every way to sign in is refused before anything is checked, with one answer for every account', async () => {
  on(['203.0.113.0/24'])
  const login = (ip: string, email: string, password: string) => from(ip, 'POST', '/v1/auth/login', { anonymous: true, body: { email, password } })
  const answers = await Promise.all([login(HOME, 'owner@sec.test', 'owner-password-1'), login(HOME, 'owner@sec.test', 'wrong'), login(HOME, 'nobody@sec.test', 'wrong'), from(HOME, 'POST', '/v1/auth/login', { anonymous: true, raw: 'not json' })])
  for (const a of answers) { refused(a, HOME); assert.equal(a.text, answers[0].text); assert.equal(a.headers.get('set-cookie'), null) }
  // Refused attempts lock nobody out: the owner signs in at the office after any number of them.
  for (let i = 0; i < 30; i++) await login(HOME, 'owner@sec.test', 'wrong')
  assert.equal((await login(OFFICE, 'owner@sec.test', 'owner-password-1')).status, 200)
  // Every route under /v1/auth (links, codes, setup, recovery, step-up, sign-out), without any cookie.
  const auth = http.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/v1/auth/'))
  assert.ok(auth.length > 50)
  for (const r of auth) refused(await from(HOME, r.method, r.path.replace(/:\w+/g, 'x'), { anonymous: true, body: { ticket: 'x', code: '000000' } }), HOME, `${r.method} ${r.path}`)
  // A single-use link opened outside is refused unread: it still works at the office.
  const link = await from(OFFICE, 'POST', `/v1/instance/users/${editor.user.id}/reset-link`, { body: PROOF })
  const ticket = /[?&#](?:ticket|reset)=([^&"]+)/.exec(link.text)?.[1]
  assert.ok(ticket, link.text)
  const reset = (ip: string) => from(ip, 'POST', '/v1/auth/reset-password', { anonymous: true, body: { ticket, password: 'a-new-member-password-1' } })
  refused(await reset(HOME), HOME)
  assert.equal((await reset(OFFICE)).status, 200)
  // A valid token does not open the sign-in routes: with it, passwords could be tried from outside.
  refused(await from(HOME, 'POST', '/v1/auth/login', { token, body: { email: 'owner@sec.test', password: 'owner-password-1' } }), HOME)
})

test('no route answers a session from outside, and what is open there serves an anonymous visitor', async () => {
  const PARAMS: Record<string, string> = { pid, projectId: pid, oid: app.admin.project(pid)!.organizationId as string, ver: 'v1', dataset: 'production' }
  const concrete = (path: string) => path.replace(/:([a-zA-Z]+)(\{[^}]*\})?\??/g, (_, k: string) => PARAMS[k] ?? 'x').replace(/\*$/, 'x')
  const table = [...new Map(http.routes.filter((r) => r.method !== 'ALL').map((r) => [`${r.method} ${r.path}`, r])).values()]
  assert.ok(table.length > 1000)
  on(['203.0.113.0/24'])
  const open: string[] = []
  for (const r of table) {
    const a = await from(HOME, r.method, concrete(r.path))
    if (a.status === 403 && (r.method === 'HEAD' ? a.headers.get('cache-control') === 'no-store' : (a.json?.error?.code ?? a.json?.errors?.[0]?.extensions?.code) === 'address_not_allowed')) continue // the GraphQL route has GraphQL's error format
    open.push(`${r.method} ${r.path}`)
    assert.equal(factsOf(r)?.fromAnywhere, true, `${r.method} ${r.path} answered ${a.status} to a session from a refused address`)
    const anonymous = await from(HOME, r.method, concrete(r.path), { anonymous: true })
    const plain = (x: Res) => x.text.replace(/"(uptime\w*|now|time|at|nonce)":\s*("[^"]*"|[\d.]+)/g, '').replace(/request=[\w-]+|nonce="[^"]*"/g, '')
    assert.deepEqual([a.status, plain(a)], [anonymous.status, plain(anonymous)], `${r.method} ${r.path}: the session changed the answer`)
  }
  // The whole list, so a new open route is a decision somebody reads.
  const families = [...new Set(open.map((x) => x.split(' ')[1].replace(/^\/p\/:pid\/:ver/, '').split('/').slice(0, 3).join('/')))].sort()
  assert.deepEqual(families, ['/', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/admin', '/admin/*', '/admin/plugins', '/assets/:dataset', '/automations/:id', '/calendar-feed/:token', '/chat/:id',
    '/comments/:dataset', '/email/events', '/feeds/:dataset', '/files/:pid', '/files/private', '/forms/:dataset', '/healthz', '/images/:pid', '/llms-full.txt', '/llms.txt', '/llms/*', '/llms/ai-coding-agents.md', '/n/:code',
    '/oauth/authorize', '/oauth/register', '/oauth/revoke', '/oauth/token', '/preview/:token', '/routes/:dataset', '/thumbs/:pid', '/transcripts/:dataset', '/v1/brand', '/v1/email', '/v1/profiles', '/v1/projects', '/v1/reach-probe', '/v1/skills'])
})

test('the public side goes on: content, forms, share links, media and health from any address', async () => {
  const deployed = await from(OFFICE, 'POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'hello', _type: 'post', title: 'Hello' } }] } })
  assert.equal(deployed.status, 200, deployed.text)
  on(['203.0.113.0/24'], true) // tokens and agents too: anonymous readers are neither
  const q = await from(HOME, 'GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type=="post"]{title}')}`, { anonymous: true })
  assert.deepEqual([q.status, q.json.result], [200, [{ title: 'Hello' }]])
  assert.equal((await from(HOME, 'GET', '/healthz', { anonymous: true })).status, 200)
  assert.equal((await from(HOME, 'GET', '/robots.txt', { anonymous: true })).status, 200)
  // A website of another origin that sends the visitor's cookies along: they never count there, so the read is anonymous.
  await from(OFFICE, 'POST', `/v1/projects/${pid}/cors`, { body: { origin: 'https://www.example.org', allowCredentials: true } })
  const cross = await from(HOME, 'GET', `/p/${pid}/v1/data/query/production?query=1`, { headers: { origin: 'https://www.example.org' } })
  assert.notEqual(cross.json?.error?.code, 'address_not_allowed')
  // From the Studio's own origin the cookie counts: refused, never answered as if nobody were signed in.
  refused(await from(HOME, 'GET', `/p/${pid}/v1/data/query/production?query=1`), HOME)
})

test('tokens and agents: untouched until the second switch is on', async () => {
  const call = (ip: string, method = 'GET', path = `/p/${pid}/v1/data/doc/production/hello`, body?: unknown) => from(ip, method, path, { token, body })
  on(['203.0.113.0/24'])
  assert.equal((await call(HOME)).status, 200)
  assert.notEqual((await call(HOME, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 403)
  on(['203.0.113.0/24'], true)
  for (const [m, p] of [['GET', `/p/${pid}/v1/data/doc/production/hello`], ['POST', '/mcp'], ['GET', `/v1/projects/${pid}`], ['GET', '/v1/auth/me']] as const) refused(await call(HOME, m, p), HOME, `${m} ${p}`)
  const wrong = await from(HOME, 'GET', `/v1/projects/${pid}`, { token: 'tsk_wrong' })
  assert.equal(wrong.text, (await call(HOME, 'GET', `/v1/projects/${pid}`)).text, 'a wrong token hears the same as a valid one')
  assert.match(wrong.json.error.message, /tokens and agents/)
  assert.equal((await call(OFFICE)).status, 200)
  const oauth = await from(HOME, 'POST', '/oauth/token', { anonymous: true, headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'grant_type=refresh_token&refresh_token=x' })
  assert.deepEqual([oauth.status, oauth.json.error], [403, 'access_denied'], 'the OAuth error shape')
  // An instance token's own list still applies inside the allowed addresses.
  const t = await from(OFFICE, 'POST', '/v1/instance/tokens', { body: { label: 'ops', scope: 'ops', expiresInDays: 30, allowedIps: ['203.0.113.200'], ...PROOF } })
  assert.equal(t.status, 201, t.text)
  const narrow = await from('203.0.113.8', 'GET', '/v1/instance/health', { token: t.json.secret })
  assert.equal(narrow.status, 403)
  assert.notEqual(narrow.json.error.code, 'address_not_allowed', 'refused by its own list')
  refused(await from(HOME, 'GET', '/v1/instance/health', { token: t.json.secret }), HOME)
})

test('forwarded headers count only from a trusted proxy', async () => {
  on(['203.0.113.0/24'])
  for (const headers of [{ 'x-forwarded-for': OFFICE }, { 'x-real-ip': OFFICE }, { forwarded: `for=${OFFICE}` }, { 'cf-connecting-ip': OFFICE }, { 'fly-client-ip': OFFICE }, { 'x-forwarded-for': `${OFFICE}, 127.0.0.1` }]) {
    refused(await from(HOME, 'GET', '/v1/auth/me', { headers: headers as never }), HOME, JSON.stringify(headers))
  }
  process.env.SEPARE_TRUSTED_PROXIES = '172.18.0.2'
  assert.equal((await from('172.18.0.2', 'GET', '/v1/auth/me', { headers: { 'x-forwarded-for': OFFICE } })).status, 200)
  // What the client wrote itself stands to the left of what the proxy added.
  refused(await from('172.18.0.2', 'GET', '/v1/auth/me', { headers: { 'x-forwarded-for': `${OFFICE}, ${HOME}` } }), HOME)
  refused(await from('172.18.0.2', 'GET', '/v1/auth/me', { headers: { 'x-forwarded-for': HOME, 'x-real-ip': OFFICE } }), HOME)
  refused(await from(HOME, 'GET', '/v1/auth/me', { headers: { 'x-forwarded-for': OFFICE } }), HOME)
})

test('a refusal is in the security log once, folded, and never as a failed sign-in', async () => {
  const ip = '198.51.100.201'
  on(['203.0.113.0/24'], true)
  for (let i = 0; i < 5; i++) await from(ip, 'GET', `/v1/projects/${pid}`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' } })
  for (let i = 0; i < 3; i++) await from(ip, 'POST', '/v1/auth/login', { anonymous: true, body: { email: 'owner@sec.test', password: 'x' } })
  await from(ip, 'GET', `/p/${pid}/v1/data/doc/production/hello`, { token })
  securityLog(app).flush()
  const rows = (await from(OFFICE, 'GET', `/v1/instance/security/sign-ins?ip=${ip}`)).json.events as any[]
  assert.deepEqual(rows.map((e) => [e.action, e.count, e.account, e.details.via]).sort(), [['auth.address_refused', 3, null, 'sign_in'], ['auth.address_refused', 5, 'owner@sec.test', 'session'], ['auth.token_address_refused', 1, null, 'token']])
  assert.match(JSON.stringify(rows.find((e) => e.details.via === 'session')), /Chrome/, 'the browser that was refused')
  assert.ok(rows.every((e) => e.label === 'Refused: address not allowed' && e.result === 'address_not_allowed'))
  assert.match(rows.find((e) => e.details.via === 'token').sentence, /the token sec was refused from 198\.51\.100\.201/)
  const summary = (await from(OFFICE, 'GET', `/v1/instance/security/sign-ins/summary?ip=${ip}`)).json
  assert.ok(!summary.totals.failures, JSON.stringify(summary.totals))
  const traffic = (await from(OFFICE, 'GET', `/v1/instance/firewall/traffic?ip=${ip}`)).json.events as any[]
  assert.ok(!traffic.some((e) => e.kind === 'denied'), 'not a second time as a refused request')
})

test('a database that cannot be read never opens the door', () => {
  on(['203.0.113.0/24'])
  assert.equal(allowedAddresses(app).enabled, true)
  const settings = app.admin.settings as unknown as { get: unknown }
  const get = settings.get
  try {
    settings.get = () => undefined // what the settings reader answers when a read fails
    assert.equal(allowedAddresses(app).enabled, true)
    assert.equal(allowedAddresses(app).has(HOME), false)
  } finally { settings.get = get }
})

// ------------------------------------------------------------------------------------------------ a running server
test('live streams close when their address leaves the list, also when the command line changed it', { timeout: 60_000 }, async () => {
  process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
  const server = serve({ fetch: http.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise<void>((ok) => { if ((server as any).listening) ok(); else server.once('listening', () => ok()) })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const cookieOf = (c: string) => c.replace(/^[^=]+/, `separe_session_${new URL(base).port}`)
  const live = `/p/${pid}/v1/data/live/production`
  const open = async (path: string, ip: string, auth: Record<string, string>) => {
    const abort = new AbortController()
    const res = await fetch(base + path, { headers: { accept: 'text/event-stream', 'x-forwarded-for': ip, ...auth }, signal: abort.signal })
    assert.equal(res.status, 200, `${path} ${ip}: ${res.status}`)
    const reader = res.body!.getReader()
    const s = { ended: false, done: Promise.resolve(), stop: () => abort.abort() }
    s.done = (async () => { try { while (!(await reader.read()).done) { /* frames */ } } catch { /* the connection closed */ } s.ended = true })()
    return s
  }
  const within = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<false>((ok) => setTimeout(() => ok(false), ms))])
  const person = { cookie: cookieOf(owner.cookie) }, bearer = { authorization: `Bearer ${token}` }
  const cli = (...args: string[]) => new Promise<{ code: number | null; out: string }>((ok) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'instance', ...args], { env: { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_PUBLIC_URL: 'https://cms.example.org' } })
    let out = ''
    p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
    p.on('close', (code) => ok({ code, out }))
  })
  try {
    on(['203.0.113.0/24', '198.51.100.0/24'])
    const inside = await open('/v1/instance/security/sign-ins/live', OFFICE, person)
    const outside = await open('/v1/instance/security/sign-ins/live', HOME, person)
    const content = await open(live, HOME, person)
    const machine = await open(live, HOME, bearer)
    const visitor = await open(live, HOME, {})
    on(['203.0.113.0/24'])
    assert.ok(await within(Promise.all([outside.done, content.done]), 3000), 'the streams of the refused address close at once')
    assert.deepEqual([inside.ended, machine.ended, visitor.ended], [false, false, false], 'the others go on')
    assert.equal((await fetch(`${base}/v1/instance/security/sign-ins/live`, { headers: { accept: 'text/event-stream', 'x-forwarded-for': HOME, ...person } })).status, 403)
    on(['203.0.113.0/24'], true)
    assert.ok(await within(machine.done, 3000), 'and a token\'s with the second switch')
    assert.equal(visitor.ended, false, 'public readers are nobody\'s session')

    // Another process: off lets everybody in, on shuts them out again, on a running server.
    const me = () => fetch(`${base}/v1/auth/me`, { headers: { 'x-forwarded-for': HOME, ...person } }).then((r) => r.status)
    assert.equal(await me(), 403)
    const off = await cli('off', 'allowed_addresses')
    assert.equal(off.code, 0, off.out)
    assert.match(off.out, /off\s+allowed_addresses\s+access\s+Allowed addresses\s+1 entry on the list/)
    assert.equal(await me(), 200, 'the way back in works on a running server')
    const again = await open('/v1/instance/security/sign-ins/live', HOME, person)
    const back = await cli('on', 'allowed_addresses', '--json')
    assert.equal(back.code, 0, back.out)
    assert.deepEqual(JSON.parse(back.out).access, [{ id: 'allowed_addresses', enabled: true, entries: 1, credentials: true }])
    assert.equal(await me(), 403)
    assert.ok(await within(again.done, 5000), 'a stream sees a change by another process within seconds')
    recheckStreams(app)
    assert.equal(inside.ended, false)
    inside.stop(); visitor.stop()
    setAllowedAddresses(app, { enabled: false, entries: [] }, { by: null, actor })
    const none = await cli('on', 'allowed_addresses')
    assert.equal(none.code, 1)
    assert.match(none.out, /The list is empty/)
  } finally { (server as any).closeAllConnections?.(); server.close() }
})
