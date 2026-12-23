// GET /v1/organizations/:oid/sign-ins: the sign-ins of an organization's own members, for its administrators. The
// limits are the server's (src/security/organization.ts): only current members, only since they joined, addresses
// shortened, nothing that names another organization or an account outside, no filter that tests a guess; and who is refused.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { securityLog } from '../src/security/log.ts'
import './all-modules.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const refused = async (p: Promise<{ status: number; text: string; json: any }>, status: number, code: string) => {
  const r = await p
  assert.equal(r.status, status, r.text); assert.equal(r.json.error.code, code, r.text)
  return r.json.error
}
const person = async (email: string, name = email.split('@')[0]) => {
  const user = app.admin.createUser({ email, name, passwordHash: quickPasswordHash(PW), status: 'active' })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const ORG = app.admin.project(pid)!.organizationId!
const boss = await person('boss@alpha.test'), ana = await person('ana@alpha.test', 'Ana'), both = await person('both@alpha.test')
const bravoBoss = await person('boss@bravo.test'), foreign = await person('foreign@bravo.test')
const bravo = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const join = (oid: string, email: string, role: string) => ok(call('POST', `/v1/organizations/${oid}/members`, { body: { currentPassword: OWNER_PW, email, role } }))
await join(ORG, 'boss@alpha.test', 'administrator'); await join(ORG, 'ana@alpha.test', 'member'); await join(ORG, 'both@alpha.test', 'developer')
await join(bravo, 'boss@bravo.test', 'administrator'); await join(bravo, 'foreign@bravo.test', 'member'); await join(bravo, 'both@alpha.test', 'member')
const NOW = Date.now(), H = 3600_000, D = 24 * H
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const joined = (oid: string, uid: string, at: string) => app.admin.db.prepare('UPDATE organization_members SET created_at = ? WHERE organization_id = ? AND user_id = ?').run(at, oid, uid)
for (const o of [ORG, bravo]) for (const p of [boss, ana, bravoBoss, foreign]) joined(o, p.user.id, ago(30 * D))
joined(ORG, both.user.id, ago(30 * D)); joined(bravo, both.user.id, ago(2 * H)) // in Bravo for two hours only

// ---------------------------------------------------------------- the log: only what these tests put there
securityLog(app).flush()
app.admin.db.exec('DELETE FROM security_events')
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const event = (at: number, u: { id: string; email: string } | null, more: Record<string, unknown> = {}) => securityLog(app).record({
  kind: 'sign_in', action: 'auth.login', result: 'success', method: 'password', userId: u?.id ?? null, identifier: u?.email ?? null, ip: '198.51.100.23', userAgent: CHROME, country: 'SK', ts: ago(at),
  sessionId: 'ses_secret', requestId: 'req_secret', auditId: 'aud_secret', ...more,
} as never)
const failed = (at: number, u: { id: string; email: string } | null, more: Record<string, unknown> = {}) => event(at, u, { action: 'auth.login_failed', result: 'password', sessionId: null, ...more })
event(5 * H, ana.user, { factor: 'totp' })
failed(4 * H, ana.user, { details: { reason: 'password', by: { id: 'usr_bravo', label: 'boss@bravo.test' }, note: 'Bravo' } })
failed(3 * H, both.user)              // before Bravo
failed(1 * H, both.user, { result: 'locked' }) // both organizations
event(2 * H, foreign.user, { ip: '203.0.113.99' })
failed(90 * 60_000, null, { result: 'unknown_account', identifier: 'nobody@alpha.test', ip: '203.0.113.98' })
event(6 * H, ana.user, { action: 'auth.logout', result: null })
failed(8 * D, ana.user)               // outside the last seven days
const L = `/v1/organizations/${ORG}/sign-ins`, B = `/v1/organizations/${bravo}/sign-ins`
const list = async (path: string, who: CallOpts) => { const r = await ok(call('GET', path, who)); return r as { signIns: any[]; total: number; pages: number } }

test('an administrator sees the sign-ins and failed attempts of the members, newest first, and nothing else in the answer', async () => {
  const r = await call('GET', L, boss.opts)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(r.json.signIns.map((x: any) => [x.user.email, x.result]), [['both@alpha.test', 'locked'], ['both@alpha.test', 'password'], ['ana@alpha.test', 'password'], ['ana@alpha.test', 'success']])
  assert.equal(r.json.total, 4)
  assert.deepEqual(r.json.signIns[3], { time: ago(5 * H), lastTime: ago(5 * H), count: 1, user: { id: ana.user.id, name: 'Ana', email: 'ana@alpha.test' }, result: 'success', label: r.json.signIns[3].label, method: 'password', factor: 'totp',
    client: { browser: 'Chrome', os: 'macOS' }, address: '198.51.100.0', country: 'SK' })
  // No full address, session, request, audit or event id, user agent, or detail that names someone else.
  assert.doesNotMatch(r.text, /198\.51\.100\.23|203\.0\.113|ses_secret|req_secret|aud_secret|sev_|Mozilla|bravo|Bravo|nobody|hostName|unknown_account/)
})

test('a member of two organizations: each sees them from the day they joined it', async () => {
  assert.deepEqual((await list(B, bravoBoss.opts)).signIns.map((x) => [x.user.email, x.time]), [['both@alpha.test', ago(1 * H)], ['foreign@bravo.test', ago(2 * H)]])
  assert.equal((await list(`${B}?user=${both.user.id}`, bravoBoss.opts)).total, 1)
  assert.equal((await list(`${L}?user=${both.user.id}`, boss.opts)).total, 2)
})

test('filters: the person, failed attempts and the period; paging', async () => {
  assert.equal((await list(`${L}?result=failed`, boss.opts)).total, 3)
  assert.equal((await list(`${L}?result=all`, boss.opts)).total, 4)
  assert.equal((await list(`${L}?user=${ana.user.id}&result=failed`, boss.opts)).total, 1)
  assert.equal((await list(`${L}?range=30d`, boss.opts)).total, 5)
  assert.equal((await list(`${L}?from=${ago(3.5 * H)}&to=${ago(2 * H)}`, boss.opts)).total, 1)
  const p2 = await list(`${L}?page=2&pageSize=3`, boss.opts)
  assert.equal(p2.signIns.length, 1); assert.equal(p2.pages, 2); assert.equal(p2.total, 4)
  assert.equal((await list(`${L}?order=asc`, boss.opts)).signIns[0].user.email, 'ana@alpha.test')
})

test('no filter tests a guess: a foreign, unknown or odd person answers like a member without events; other filters are refused', async () => {
  const quiet = (await call('GET', `${L}?user=${boss.user.id}&from=${ago(D)}&to=${ago(0)}`, boss.opts)).json
  assert.equal(quiet.total, 0)
  for (const id of [foreign.user.id, 'usr_does_not_exist', "x' OR 1=1 --", '*', 'nobody@alpha.test', `${ana.user.id},${foreign.user.id}`]) {
    assert.deepEqual((await call('GET', `${L}?user=${encodeURIComponent(id)}&from=${ago(D)}&to=${ago(0)}`, boss.opts)).json, quiet, id)
  }
  for (const q of ['ip=198.51.100.23', 'address=198.51.100.0', 'account=nobody@alpha.test', 'q=nobody', 'not.user=x', 'country=SK', 'result=unknown_account', 'organization=x', 'sort=ip', 'range=1y']) {
    const e = await refused(call('GET', `${L}?${q}`, boss.opts), 400, 'bad_request')
    assert.ok(e.hint, q)
  }
})

test('the address follows the organization\'s IP policy, and is never the full one', async () => {
  const policy = (ip: string | null) => ok(call('PATCH', `/v1/organizations/${ORG}/client-details`, { ...boss.opts, body: { ip } }))
  const one = async () => (await list(`${L}?user=${ana.user.id}&result=failed`, boss.opts)).signIns[0].address
  for (const [ip, want] of [['none', null], ['hashed', /^h:/], ['truncated', /^198\.51\.100\.0$/]] as const) {
    await policy(ip)
    const got = await one()
    if (want) assert.match(got, want, ip); else assert.equal(got, null, ip)
  }
  await policy(null)
  const mode = app.activity.ipMode
  app.activity.ipMode = () => 'full' // whatever a log may keep
  try { assert.equal(await one(), '198.51.100.0') } finally { app.activity.ipMode = mode }
})

test('someone who left is not listed; back again, only from the new day', async () => {
  await ok(call('DELETE', `/v1/organizations/${bravo}/members/${foreign.user.id}`))
  assert.equal((await list(B, bravoBoss.opts)).total, 1)
  await join(bravo, 'foreign@bravo.test', 'member')
  assert.equal((await list(B, bravoBoss.opts)).total, 1, 'the sign-in from before the new membership stays hidden')
  // A change of role is no new membership.
  await ok(call('PATCH', `/v1/organizations/${ORG}/members/${ana.user.id}`, { body: { role: 'developer' } }))
  assert.equal((await list(`${L}?user=${ana.user.id}`, boss.opts)).total, 2)
})

test('refused: members, developers, project admins, other organizations, anonymous, tokens and agents; a superadmin and a suspended organization read', async () => {
  await refused(call('GET', L, ana.opts), 403, 'forbidden')
  await refused(call('GET', L, both.opts), 403, 'forbidden')
  const projectAdmin = await h.member('padmin@alpha.test', 'admin')
  await refused(call('GET', L, projectAdmin), 403, 'forbidden')
  await refused(call('GET', L, bravoBoss.opts), 404, 'organization_not_found')
  await refused(call('GET', B, boss.opts), 404, 'organization_not_found')
  await refused(call('GET', '/v1/organizations/org_nope/sign-ins', boss.opts), 404, 'organization_not_found')
  await refused(call('GET', L, { anonymous: true }), 401, 'unauthorized')
  const token = await h.token(['content:read', 'admin'])
  assert.ok([401, 403, 404].includes((await call('GET', L, { token })).status))
  const org = await ok(call('POST', `/v1/organizations/${ORG}/tokens`, { body: { label: 'agent', role: 'administrator', currentPassword: OWNER_PW } }))
  assert.match((await refused(call('GET', L, { token: org.secret }), 403, 'studio_only')).details.url, new RegExp(`/admin/organizations/${ORG}/settings/sign-ins$`))
  const pat = await ok(call('POST', '/v1/auth/agent-tokens', { ...boss.opts, body: { label: 'agent', permissions: ['admin'], currentPassword: PW } }))
  const mcp = await call('POST', '/mcp?toolsets=all', { token: pat.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { path: L } } } })
  assert.match(mcp.text, /studio_only/); assert.doesNotMatch(mcp.text, /ana@alpha/)
  assert.equal((await list(`${L}?user=${ana.user.id}`, {})).total, 2, 'the server\'s administrator')
  app.admin.db.prepare('UPDATE organizations SET suspended_at = ? WHERE id = ?').run(ago(0), ORG)
  try { assert.equal((await list(`${L}?user=${ana.user.id}`, boss.opts)).total, 2) } finally { app.admin.db.prepare('UPDATE organizations SET suspended_at = NULL WHERE id = ?').run(ORG) }
})
