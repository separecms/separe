// The alert about a spike of failed sign-ins (src/security/alerts.ts): what counts, the thresholds and the window, the
// pause and its end, a restart, the settings and their validation, who is told by email, in the Inbox and in the
// activity log, and that no notice holds what somebody typed or where they came from.
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
import { test, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { securityLog, SecurityLog } from '../src/security/log.ts'
import { ALERTS, type SignInAlert } from '../src/security/alerts.ts'
import { SECURITY_DEFAULTS } from '../src/security/settings.ts'
import './all-modules.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const S = '/v1/instance/security/settings'
const PW = 'member-password-1'
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 40))
const log = () => securityLog(app)
const person = async (email: string) => {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: quickPasswordHash(PW), status: 'active' })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const ORG = app.admin.project(pid)!.organizationId!
const owner = app.admin.userByEmail('owner@sec.test')!
const boss = await person('boss@alpha.test')
const ana = await person('ana@alpha.test')
const stranger = await person('stranger@bravo.test')
const bravo = (await ok(call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } }))).organization.id as string
const join = (oid: string, email: string, role: string) => ok(call('POST', `/v1/organizations/${oid}/members`, { body: { currentPassword: 'owner-password-1', email, role } }))
await join(ORG, 'boss@alpha.test', 'administrator'); await join(ORG, 'ana@alpha.test', 'member'); await join(bravo, 'stranger@bravo.test', 'administrator')

// They joined before the failures of these tests.
app.admin.db.exec("UPDATE organization_members SET created_at = '2026-01-01T00:00:00.000Z'")

const NOW = Date.now()
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
/** Failed sign-ins in the log, without a request. */
function fail(n: number, o: { userId?: string; identifier?: string | null; ip?: string; at?: number; result?: string; fold?: boolean; log?: SecurityLog } = {}) {
  for (let i = 0; i < n; i++) {
    (o.log ?? log()).record({ kind: 'sign_in', action: 'auth.login_failed', result: o.result ?? 'password', method: 'password', userId: o.userId ?? null, identifier: o.identifier === undefined ? 'someone@else.test' : o.identifier,
      ip: o.ip ?? '203.0.113.7', userAgent: 'curl/8', ts: ago((o.at ?? 0) + n - i), fold: o.fold })
  }
}
const check = (now = NOW + 1): SignInAlert[] => { log().flush(); return log().alerts.check(now) }
const scopes = (a: SignInAlert[]) => a.map((x) => x.scope).sort()
const reset = () => { log().flush(); app.admin.db.exec('DELETE FROM security_events'); app.admin.db.exec('DELETE FROM audit_log'); app.admin.settings.delete('security.sign_in_alerts'); app.admin.settings.delete('security.log'); mail.sent.length = 0 }
const sentTo = (addr: string) => mail.sent.filter((m) => [m.to].flat().includes(addr))
const inbox = async (who?: CallOpts, unread = false) => ((await ok(call('GET', `/v1/projects/${pid}/inbox?tab=updates&limit=100`, who))).items as any[]).filter((x) => x.kind.endsWith('.signins') && (!unread || !x.readAt))
beforeEach(reset)

// ---------------------------------------------------------------- counting
test('the server: under the threshold nothing, at the threshold one alert with the counts; older failures and successes do not count', async () => {
  fail(40, { at: 11 * MIN })
  fail(29)
  log().record({ kind: 'sign_in', action: 'auth.login', result: 'success', userId: ana.user.id, identifier: 'ana@alpha.test', ip: '203.0.113.7', ts: ago(5) })
  assert.deepEqual(check(), [])
  fail(1, { identifier: 'other@else.test', ip: '203.0.113.8' })
  const [a, ...rest] = check()
  assert.equal(rest.length, 0)
  assert.deepEqual({ scope: a.scope, failures: a.failures, accounts: a.accounts, addresses: a.addresses, minutes: a.minutes, to: a.to }, { scope: 'server', failures: 30, accounts: 2, addresses: 2, minutes: 10, to: [owner.id] })
})

test('folded rows count with their count, and a row that keeps growing takes one minute at most', () => {
  fail(30, { fold: true, result: 'unknown_account' })
  assert.equal(check()[0]?.failures, 30)
  assert.equal(Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM security_events').get() as any).n), 1)
  reset()
  // One attempt every 30 seconds for 20 minutes: an endless fold would keep all of them in a row older than the window.
  for (let i = 40; i > 0; i--) fail(1, { fold: true, result: 'unknown_account', identifier: 'slow@else.test', at: i * 30_000 })
  log().flush()
  const rows = app.admin.db.prepare("SELECT ts, last_ts, count FROM security_events WHERE identifier = 'slow@else.test' ORDER BY ts").all() as any[]
  assert.ok(rows.length >= 19, `${rows.length} rows`)
  assert.ok(rows.every((r) => Date.parse(r.last_ts) - Date.parse(r.ts) < MIN))
  assert.equal(rows.reduce((n, r) => n + Number(r.count), 0), 40)
})

test('refused attempts name the account they were for: they count against it, an unknown address never does', () => {
  fail(10, { userId: ana.user.id, identifier: 'ana@alpha.test' })
  fail(5, { identifier: 'ana@alpha.test', result: 'rate_limited', fold: true })
  fail(5, { identifier: 'nobody@alpha.test', result: 'rate_limited', fold: true })
  const alerts = check()
  assert.deepEqual(scopes(alerts), ['account', 'organization'])
  assert.equal(alerts[0].failures, 15)
  assert.equal((app.admin.db.prepare("SELECT user_id FROM security_events WHERE identifier = 'nobody@alpha.test'").get() as any).user_id, null)
})

test('a person who locks themselves out and tries again stays below the default; real requests of an attack pass it', async () => {
  const login = (email: string, ip: string) => call('POST', '/v1/auth/login', { anonymous: true, body: { email, password: 'wrong-password-1' }, headers: { 'x-forwarded-for': ip } })
  let last = 0
  for (let i = 0; i < 13; i++) last = (await login('ana@alpha.test', '198.51.100.9')).status
  assert.equal(last, 429, 'locked out')
  assert.deepEqual(check(Date.now() + 1), [])
  for (let i = 0; i < 3; i++) await login('ana@alpha.test', '198.51.100.9')
  const alerts = check(Date.now() + 1)
  assert.deepEqual(scopes(alerts), ['account', 'organization'])
  assert.equal(alerts[0].failures, 16)
})

test('the log starts the check itself after a write, off the request, and nothing runs without failures', async () => {
  const every = ALERTS.checkMs
  ALERTS.checkMs = 0
  const own = new SecurityLog(app)
  try {
    fail(30, { log: own })
    own.flush()
    assert.equal(app.admin.settings.raw('security.sign_in_alerts'), undefined, 'not in the write itself')
    await settle()
    assert.equal(sentTo('owner@sec.test').length, 1)
    const seen: string[] = []
    const real = own.store.failures
    own.store.failures = function (s) { seen.push(s); return real.call(this, s) }
    own.record({ kind: 'sign_in', action: 'auth.login', result: 'success', userId: ana.user.id, identifier: 'ana@alpha.test', ip: '203.0.113.7' })
    own.flush(); await settle()
    fail(50, { log: own }); own.flush(); await settle()
    assert.deepEqual(seen, [], 'no count after a success, and none while the server is paused')
  } finally { ALERTS.checkMs = every; own.close() }
})

// ---------------------------------------------------------------- the pause
test('one notice per scope, then a pause of an hour, and the next one when the attack goes on after it', () => {
  fail(30)
  assert.deepEqual(scopes(check()), ['server'])
  fail(100)
  assert.deepEqual(check(NOW + 10 * MIN), [])
  fail(20, { userId: ana.user.id, identifier: 'ana@alpha.test' })
  assert.deepEqual(scopes(check()), ['account', 'organization'], 'another scope is not paused')
  const later = NOW + 61 * MIN
  for (let i = 0; i < 30; i++) log().record({ kind: 'sign_in', action: 'auth.login_failed', result: 'password', userId: ana.user.id, identifier: 'ana@alpha.test', ip: '203.0.113.7', ts: new Date(later - i).toISOString() })
  assert.deepEqual(scopes(check(later + 1)), ['account', 'organization', 'server'])
})

test('a restart sends nothing twice, and of two processes one sends', () => {
  fail(30)
  log().flush()
  const other = new SecurityLog(app) // another process, or this one after a restart: the state is in the database
  assert.equal(log().alerts.check(NOW + 1).length, 1)
  assert.equal(other.alerts.check(NOW + 2).length, 0)
  fail(5); log().flush()
  assert.equal(new SecurityLog(app).alerts.check(NOW + 3).length, 0)
  other.close()
})

test('an attack on many accounts: one level hears of twenty accounts an hour', () => {
  const users = Array.from({ length: 25 }, (_, i) => app.admin.createUser({ email: `many${i}@alpha.test`, name: '', passwordHash: null, status: 'active' }))
  for (const u of users) fail(15, { userId: u.id, identifier: u.email })
  const alerts = check()
  assert.equal(alerts.filter((a) => a.scope === 'account').length, 20)
  assert.equal(alerts.filter((a) => a.scope === 'server').length, 1)
  for (const u of users) fail(1, { userId: u.id, identifier: u.email })
  assert.deepEqual(check(NOW + MIN), [], 'the accounts over the limit wait for the next hour too')
})

// ---------------------------------------------------------------- the settings
test('settings: on by default, ranges validated, dry runs change nothing, null goes back to the default, off sends nothing', async () => {
  const s = (await ok(call('GET', S))).settings
  assert.deepEqual([s.alerts, s.alertMinutes, s.alertServerFailures, s.alertAccountFailures], [true, 10, 30, 15])
  for (const body of [{ alerts: 'yes' }, { alertMinutes: 4 }, { alertMinutes: 61 }, { alertServerFailures: 4 }, { alertServerFailures: 10_001 }, { alertAccountFailures: 2 }, { alertAccountFailures: 7.5 }, { alertAccountFailures: '15' }]) {
    const r = await call('PATCH', S, { body })
    assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.json.error.code, 'invalid_security_settings'); assert.equal(r.json.error.details.field, Object.keys(body)[0])
    assert.match(r.json.error.hint, /alertAccountFailures: 3–1000/)
  }
  const dry = await ok(call('PATCH', S, { body: { alerts: false, dryRun: true } }))
  assert.deepEqual(dry.changed, ['alerts'])
  assert.equal((await ok(call('GET', S))).settings.alerts, true)
  await ok(call('PATCH', S, { body: { alertServerFailures: 50, alertAccountFailures: 40, alertMinutes: 5 } }))
  fail(49); assert.deepEqual(check(), [])
  fail(1); assert.equal(check()[0].minutes, 5)
  reset()
  await ok(call('PATCH', S, { body: { alerts: false } }))
  fail(200, { userId: ana.user.id, identifier: 'ana@alpha.test' })
  assert.deepEqual(check(), [])
  assert.deepEqual((await ok(call('PATCH', S, { body: { alerts: null } }))).settings, { ...SECURITY_DEFAULTS })
  assert.equal((await call('PATCH', S, { ...boss.opts, body: { alerts: false } })).status, 403)
  assert.equal((await call('PATCH', S, { anonymous: true, body: { alerts: false } })).status, 401)
})

// ---------------------------------------------------------------- who is told, and what
test('a spike on the server is the administrators\' of the server only: email, Inbox, activity; no organization hears of it', async () => {
  fail(35, { identifier: 'victim@else.test', ip: '203.0.113.77' })
  check(); await settle()
  assert.equal(mail.sent.length, 1)
  const [m] = sentTo('owner@sec.test')
  assert.match(m.subject, /^35 failed sign-ins in 10 minutes/)
  assert.match(m.text, /35 failed sign-ins in 10 minutes against 1 account on http:\/\/cms\.test, from 1 address\./)
  assert.match(m.text, /\/admin\/instance\/traffic\/sign-ins\?from=\S+&to=\S+&action=auth\.login_failed/)
  const items = await inbox()
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'server.signins'); assert.equal(items[0].title, '35 failed sign-ins on the server')
  assert.match(items[0].path, /^\/instance\/traffic\/sign-ins\?/)
  assert.deepEqual(await inbox(boss.opts), [])
  const ev = (await ok(call('GET', '/v1/instance/activity?action=security.sign_in_alert'))).events[0]
  assert.equal(ev.category, 'security'); assert.equal(ev.summary, '35 failed sign-ins in 10 minutes against 1 account'); assert.equal(ev.ip, null); assert.equal(ev.via, 'system')
  assert.ok(!(await ok(call('GET', `/v1/organizations/${ORG}/activity`, boss.opts))).events.some((e: any) => /sign_in_alert/.test(e.action)))
  // Neither the address someone typed nor the one they came from is in any of it.
  for (const text of [m.text, m.html!, m.subject, JSON.stringify(items), JSON.stringify(ev), app.admin.settings.raw('security.sign_in_alerts')!]) assert.doesNotMatch(text, /victim@else|203\.0\.113/)
})

test('one member\'s account: the server\'s and the organization\'s administrators, one notice each; not the member, nor another organization', async () => {
  fail(15, { userId: ana.user.id, identifier: 'ana@alpha.test', ip: '203.0.113.77' })
  check(); await settle()
  assert.deepEqual(mail.sent.map((m) => [m.to].flat()[0]).sort(), ['boss@alpha.test', 'owner@sec.test'])
  const [m] = sentTo('boss@alpha.test')
  assert.match(m.text, /against the member ana@alpha\.test of /)
  assert.match(m.text, new RegExp(`/admin/organizations/${ORG}/settings/sign-ins\\?from=\\S+user=${ana.user.id}&result=failed`))
  assert.doesNotMatch(m.text + m.html, /203\.0\.113|\/instance\//)
  const items = await inbox(boss.opts)
  assert.deepEqual(items.map((x) => [x.kind, x.title]), [['organizations.signins', '15 failed sign-ins against ana@alpha.test']])
  assert.equal((await inbox()).length, 1)
  const ev = (await ok(call('GET', `/v1/organizations/${ORG}/activity`, boss.opts))).events.filter((e: any) => e.action === 'organization.sign_in_alert')
  assert.equal(ev.length, 1); assert.equal(ev[0].category, 'security'); assert.equal(ev[0].ip, null)
  assert.ok(!(await ok(call('GET', `/v1/organizations/${bravo}/activity`, stranger.opts))).events.some((e: any) => /sign_in_alert/.test(e.action)))
  // Read in the Inbox: only the person's own notice, and it stays read; unread again on request.
  await ok(call('POST', `/v1/projects/${pid}/inbox/state`, { ...boss.opts, body: { ids: [items[0].id], read: true } }))
  assert.equal((await inbox(boss.opts, true)).length, 0); assert.equal((await inbox(undefined, true)).length, 1)
  await ok(call('POST', `/v1/projects/${pid}/inbox/state`, { ...boss.opts, body: { ids: [items[0].id], read: false } }))
  assert.equal((await inbox(boss.opts, true)).length, 1)
  // Somebody who was not told cannot reach it by its id, and neither can an administrator who is one no more.
  const foreign = (await inbox())[0].id
  await call('POST', `/v1/projects/${pid}/inbox/state`, { ...boss.opts, body: { ids: [foreign], read: true } })
  assert.equal((await inbox(undefined, true)).length, 1)
  await ok(call('POST', `/v1/projects/${pid}/members`, { body: { email: 'boss@alpha.test', role: 'viewer' } }))
  app.identity.orgs.setMember(ORG, boss.user.id, 'developer')
  try { assert.equal((await ok(call('GET', `/v1/projects/${pid}/inbox?tab=updates&limit=100`, boss.opts))).items.filter((x: any) => x.kind.endsWith('.signins')).length, 0) } finally { app.identity.orgs.setMember(ORG, boss.user.id, 'administrator') }
})

test('an organization counts from the day the person joined, and hears nothing while it is suspended or after they left', async () => {
  const carl = await person('carl@alpha.test')
  fail(14, { userId: carl.user.id, identifier: 'carl@alpha.test', at: 5 * MIN })
  await join(ORG, 'carl@alpha.test', 'member')
  app.admin.db.prepare('UPDATE organization_members SET created_at = ? WHERE user_id = ?').run(ago(4 * MIN), carl.user.id)
  fail(2, { userId: carl.user.id, identifier: 'carl@alpha.test' })
  assert.deepEqual(scopes(check()), ['account'], 'only two failures since they joined')
  reset()
  fail(20, { userId: carl.user.id, identifier: 'carl@alpha.test' })
  app.admin.db.prepare('UPDATE organizations SET suspended_at = ? WHERE id = ?').run(ago(0), ORG)
  try { assert.deepEqual(scopes(check()), ['account']) } finally { app.admin.db.prepare('UPDATE organizations SET suspended_at = NULL WHERE id = ?').run(ORG) }
  reset()
  fail(20, { userId: carl.user.id, identifier: 'carl@alpha.test' })
  assert.deepEqual(scopes(check()), ['account', 'organization'])
  assert.equal((await inbox(boss.opts)).length, 1)
  await ok(call('DELETE', `/v1/organizations/${ORG}/members/${carl.user.id}`))
  assert.equal((await inbox(boss.opts)).length, 0)
})

test('each person\'s email switch counts, the Inbox keeps the notice; agents do not see it', async () => {
  const kinds = (await ok(call('GET', '/v1/auth/notifications', boss.opts))).kinds.map((k: any) => k.id)
  assert.ok(kinds.includes('organizations.signins')); assert.ok(!kinds.includes('server.signins'))
  await ok(call('PATCH', '/v1/auth/notifications', { ...boss.opts, body: { email: { 'organizations.signins': false } } }))
  fail(15, { userId: ana.user.id, identifier: 'ana@alpha.test' })
  check(); await settle()
  assert.equal(sentTo('boss@alpha.test').length, 0); assert.equal(sentTo('owner@sec.test').length, 1)
  assert.equal((await inbox(boss.opts)).length, 1)
  const pat = await ok(call('POST', '/v1/auth/agent-tokens', { ...boss.opts, body: { label: 'agent', currentPassword: PW } }))
  const r = await call('POST', '/mcp?toolsets=all', { token: pat.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { path: `/v1/projects/${pid}/inbox?tab=updates` } } } })
  assert.equal(r.status, 200); assert.doesNotMatch(r.text, /failed sign-ins/)
})

test('a rule sends the alert to a chat channel like any activity event', async () => {
  const cat = await ok(call('GET', '/v1/instance/notification-rules/actions'))
  const actions = (c: any) => c.groups.flatMap((g: any) => g.actions.map((a: any) => a.action))
  assert.ok(actions(cat).includes('security.sign_in_alert') && actions(cat).includes('organization.sign_in_alert'))
  const org = await ok(call('GET', `/v1/organizations/${ORG}/notification-rules/actions`))
  assert.ok(actions(org).includes('organization.sign_in_alert') && !actions(org).includes('security.sign_in_alert'))
})
