// TES-767: the security log (src/security/) and the routes of Security › Sign-ins and Live traffic: what is recorded
// (sign-in events with the full address, attempts without an account, probes, firewall decisions, bans), the privacy
// rule, identical answers for known and unknown accounts, the filter grammar (the ip dimension shared with analytics),
// blocking with a preview, retention, and the denials (anonymous, members, tokens; Live traffic with the firewall
// module off).
process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { securityLog } from '../src/security/log.ts'
import { attemptedIdentifier } from '../src/security/events.ts'
import { parseSecurityDims, securityDimSql, securityRowMatches } from '../src/security/filters.ts'
import { checkIpValue, cidrHexRange, ipHex, ipMatches, ipSqlTerm, networkCidr } from '../src/lib/ip-filter.ts'
import { parseDims } from '../src/analytics/filters.ts'
import { isProbePath as isProbe } from '../src/firewall/classify.ts'
import { readUserAgent } from '../src/security/ua.ts'
import { rdapFetcher, rdapLookup, rdnsResolver } from '../src/security/client.ts'
import { firewall, banKey } from '../src/firewall/index.ts'
import { stepOf } from '../src/security/report.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
rdnsResolver.reverse = async (ip) => (ip === '198.51.100.7' ? ['scanner.example.net'] : [])

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const from = (ip: string, ua = CHROME) => ({ 'x-forwarded-for': ip, 'user-agent': ua })
const log = () => securityLog(h.app)
const rows = (where = '1=1', ...args: unknown[]) => { log().flush(); return h.app.admin.db.prepare(`SELECT * FROM security_events WHERE ${where} ORDER BY ts`).all(...(args as never[])) as any[] }
const login = (email: string, password: string, ip: string) => h.call('POST', '/v1/auth/login', { anonymous: true, body: { email, password }, headers: from(ip) })

// ---------------------------------------------------------------- the grammar
test('ip dimension: addresses, CIDR ranges and prefixes, as SQL with and without ip_hex, and as a predicate', () => {
  assert.equal(checkIpValue('203.0.113.7'), '203.0.113.7')
  assert.equal(checkIpValue('2001:DB8::1'), '2001:db8::1')
  assert.equal(checkIpValue('203.0.113.0/24'), '203.0.113.0/24')
  assert.equal(checkIpValue('203.0.113.*'), '203.0.113.*')
  assert.throws(() => checkIpValue('not-an-ip'), (e: any) => e.status === 400 && /ip/.test(e.message))
  assert.throws(() => checkIpValue('203.0.113.0/40'), (e: any) => e.status === 400)
  assert.equal(ipHex('203.0.113.7'), '00000000000000000000ffffcb007107')
  const [lo, hi] = cidrHexRange('203.0.113.0/24')!
  assert.ok(ipHex('203.0.113.200')! >= lo && ipHex('203.0.113.200')! <= hi)
  assert.ok(!(ipHex('203.0.114.1')! <= hi))
  assert.deepEqual(ipSqlTerm('ip', 'ip_hex', '203.0.113.0/24'), { sql: '(ip_hex >= ? AND ip_hex <= ?)', args: [lo, hi] })
  // Without ip_hex (the analytics request log): a /24 is one text prefix, a /16 one prefix, a /22 four.
  assert.equal(ipSqlTerm('ip', null, '203.0.113.0/24')!.args![0], '203.0.113.%')
  assert.equal(ipSqlTerm('ip', null, '203.0.112.0/22')!.args!.length, 4)
  assert.equal(ipSqlTerm('ip', null, '2001:db8::/32')!.args![0], '2001:db8:%')
  assert.ok(ipMatches('203.0.113.9', '203.0.113.0/24'))
  assert.ok(!ipMatches('203.0.114.9', '203.0.113.0/24'))
  assert.ok(ipMatches('2001:db8::5', '2001:db8::/64'))
  assert.ok(ipMatches('203.0.113.0', '203.0.113.*'))
  assert.equal(networkCidr('203.0.113.77'), '203.0.113.0/24')
  assert.equal(networkCidr('2001:db8:1:2:3::9'), '2001:db8:1:2::/64')
})

test('the analytics grammar has the ip dimension; the security grammar shares it and the status test', () => {
  const d = parseDims({ ip: '203.0.113.0/24', 'not.ip': '203.0.113.7' }, { instance: true, scope: null })
  assert.deepEqual(d.ip, { in: ['203.0.113.0/24'], not: ['203.0.113.7'] })
  const s = parseSecurityDims({ result: 'unknown_account,password', 'not.country': 'DE', ip: '198.51.100.0/24', status: '4xx', action: 'auth.*' })
  const sql = securityDimSql(s)
  assert.ok(sql.w.some((w) => w.includes('ip_hex >=')))
  assert.ok(sql.w.some((w) => w.includes('status >=')))
  const row = { kind: 'sign_in', hit: 'warning', result: 'password', method: 'password', factor: null, action: 'auth.login_failed', userId: null, account: 'a@x.test', ip: '198.51.100.9', country: 'FR',
    uaClass: 'browser', userAgent: CHROME, status: 401, httpMethod: 'POST', path: '/v1/auth/login', rule: null, scope: null }
  assert.ok(securityRowMatches(row, s))
  assert.ok(!securityRowMatches({ ...row, country: 'DE' }, s))
  assert.throws(() => parseSecurityDims({ result: 'nope' }), (e: any) => e.status === 400 && e.code === 'bad_request')
  assert.throws(() => parseSecurityDims({ country: 'Germany' }), (e: any) => e.status === 400)
})

test('the privacy rule: only a valid email address is kept as the attempted account', () => {
  assert.equal(attemptedIdentifier(' Ana@Example.TEST '), 'ana@example.test')
  assert.equal(attemptedIdentifier('correct horse battery staple'), null)
  assert.equal(attemptedIdentifier('hunter2'), null)
  assert.equal(attemptedIdentifier(`${'a'.repeat(250)}@x.test`), null)
  assert.equal(attemptedIdentifier(42), null)
})

test('probes, user agents and ban keys', () => {
  for (const p of ['/.env', '/.env.local', '/.git/config', '/.aws/credentials', '/phpinfo.php', '/backup.sql', '/.npmrc', '/actuator/env', '/phpmyadmin/']) assert.ok(isProbe(p), p)
  for (const p of ['/v1/auth/login', '/environment', '/p/x/v1/data/query/production', '/admin/', '/actuators', '/docs/sql-guide']) assert.ok(!isProbe(p), p)
  const chrome = readUserAgent(CHROME)
  assert.equal(chrome.browser, 'Chrome'); assert.equal(chrome.version, '131'); assert.equal(chrome.class, 'browser'); assert.equal(chrome.bot, null)
  const gpt = readUserAgent('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)')
  assert.equal(gpt.class, 'ai'); assert.equal(gpt.bot?.list, 'ai-training')
  assert.equal(readUserAgent('curl/8.4.0').class, 'tool')
  assert.equal(readUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').bot?.category, 'search')
  assert.equal(readUserAgent('').class, 'unknown')
  assert.equal(banKey('203.0.113.7'), '203.0.113.7')
  assert.equal(banKey('203.0.113.7/32'), '203.0.113.7')
  assert.equal(banKey('203.0.113.9/24'), '203.0.113.0/24')
  assert.equal(banKey('2001:db8::1'), '2001:db8::/64')
  assert.equal(banKey('2001:db8::/64'), '2001:db8::/64')
  assert.equal(banKey('2001:db8::/48'), '2001:db8::/48')
  assert.equal(banKey('nope'), null)
  assert.equal(stepOf(3600_000), 60); assert.equal(stepOf(24 * 3600_000), 3600); assert.equal(stepOf(30 * 86_400_000), 86_400)
})

// ---------------------------------------------------------------- sign-ins
test('sign-ins: known and unknown accounts answer the same; both are in the log with the full address', async () => {
  await h.member('ana@sec.test', 'editor')
  const known = await login('ana@sec.test', 'wrong-password-1', '198.51.100.7')
  const unknown = await login('nobody@sec.test', 'wrong-password-1', '198.51.100.7')
  assert.equal(known.status, 401); assert.equal(unknown.status, 401)
  assert.deepEqual(known.json, unknown.json)
  const typo = await login('not an address', 'hunter2-secret', '198.51.100.7')
  assert.equal(typo.status, 401)
  const ev = rows("kind = 'sign_in' AND ip = ?", '198.51.100.7')
  const k = ev.find((r) => r.identifier === 'ana@sec.test' && r.action === 'auth.login_failed')
  assert.ok(k, 'the known account is mirrored from the activity log')
  assert.equal(k.result, 'password'); assert.equal(k.method, 'password'); assert.ok(k.user_id); assert.ok(k.audit_id)
  const u = ev.find((r) => r.identifier === 'nobody@sec.test')
  assert.ok(u); assert.equal(u.result, 'unknown_account'); assert.equal(u.user_id, null)
  const t = ev.find((r) => r.result === 'unknown_account' && r.identifier === null)
  assert.ok(t, 'a typed value that is not an email address is not kept')
  assert.ok(!JSON.stringify(rows()).includes('hunter2-secret') && !JSON.stringify(rows()).includes('wrong-password-1'), 'passwords are never stored')
  // The activity log keeps the truncated address; the security log the full one.
  assert.equal(k.ip, '198.51.100.7')
})

test('sign-ins: a success is mirrored with its session, method and device; unknown magic-link and reset requests are kept', async () => {
  const ok = await login('ana@sec.test', 'member-password-1', '192.0.2.44')
  assert.equal(ok.status, 200)
  const s = rows("action = 'auth.login' AND ip = ?", '192.0.2.44')[0]
  assert.equal(s.result, 'success'); assert.equal(s.method, 'password'); assert.ok(s.session_id); assert.equal(s.user_agent, CHROME)
  await h.call('POST', '/v1/auth/forgot-password', { anonymous: true, body: { email: 'ghost@sec.test' }, headers: from('192.0.2.45') })
  assert.ok(rows("action = 'auth.password.reset_requested' AND identifier = 'ghost@sec.test'").length)
  await h.call('POST', '/v1/auth/magic-link/verify', { anonymous: true, body: { ticket: 'x'.repeat(43) }, headers: from('192.0.2.46') })
  assert.ok(rows("result = 'link_invalid' AND ip = '192.0.2.46'").length)
})

test('repeated attempts from one client fold into one row with a count', async () => {
  for (let i = 0; i < 4; i++) await login('fold@sec.test', 'wrong-password-1', '198.51.100.20')
  const r = rows("identifier = 'fold@sec.test'")
  assert.equal(r.length, 1); assert.equal(Number(r[0].count), 4)
})

test('GET sign-ins: a page, the merged stream, filters, the summary, a client, an export', async () => {
  const list = await h.call('GET', '/v1/instance/security/sign-ins?range=24h&pageSize=100')
  assert.equal(list.status, 200, list.text)
  const accounts = list.json.events.map((e: any) => e.account)
  assert.ok(accounts.includes('ana@sec.test') && accounts.includes('nobody@sec.test'), 'known and unknown accounts in one stream')
  const e = list.json.events.find((x: any) => x.account === 'nobody@sec.test')
  assert.match(e.sentence, /has no account/)
  assert.equal(e.network, '198.51.100.0/24'); assert.equal(e.hostName, 'scanner.example.net'); assert.equal(e.ua.label, 'Chrome 131 on macOS')
  const only = await h.call('GET', '/v1/instance/security/sign-ins?result=unknown_account&ip=198.51.100.0/24')
  assert.ok(only.json.events.length >= 1 && only.json.events.every((x: any) => x.result === 'unknown_account' && x.ip.startsWith('198.51.100.')))
  assert.deepEqual(only.json.filters.result, ['unknown_account'])
  const sum = await h.call('GET', '/v1/instance/security/sign-ins/summary?range=24h')
  assert.equal(sum.status, 200)
  assert.ok(sum.json.totals.signIns >= 1 && sum.json.totals.unknownAccounts >= 6 && sum.json.totals.failures >= 1)
  assert.ok(sum.json.timeline.length >= 24 && sum.json.timeline.length <= 25)
  assert.equal(sum.json.top.ips[0].value, '198.51.100.20')
  const fa = await h.call('GET', '/v1/instance/security/sign-ins/facets?dim=result&result=success')
  assert.ok(fa.json.values.some((v: any) => v.value === 'unknown_account' && v.count >= 6)) // its own filter is left out
  assert.equal((await h.call('GET', '/v1/instance/security/sign-ins/facets?dim=colour')).json.error.code, 'bad_request')
  // An event three hours ago counts in 24 hours, not in the last hour.
  const earlier = new Date(Date.now() - 3 * 3_600_000).toISOString()
  log().store.write([{ id: 'sev_earlier', ts: earlier, lastTs: earlier, count: 5, kind: 'probe', action: 'probe', hit: 'warning', ip: '198.51.100.7', ipHex: ipHex('198.51.100.7') } as never], [])
  const cl = await h.call('GET', '/v1/instance/security/clients/198.51.100.7?account=ana@sec.test')
  assert.equal(cl.status, 200)
  assert.equal(cl.json.client.counts.last24h - cl.json.client.counts.lastHour, 5, JSON.stringify(cl.json.client.counts))
  assert.equal(cl.json.client.hostName, 'scanner.example.net')
  assert.ok(cl.json.client.counts.last24h >= 3 && cl.json.client.accountsTotal >= 2)
  assert.ok(cl.json.client.account.ips.some((x: any) => x.ip === '198.51.100.7'))
  assert.equal((await h.call('GET', '/v1/instance/security/clients/nope')).json.error.code, 'invalid_client_address')
  const csv = await h.call('GET', '/v1/instance/security/sign-ins/export?format=csv')
  assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type')!, /text\/csv/)
  assert.match(csv.text.split('\n')[0], /^id,time,lastTime,count,kind/)
  const json = await h.call('GET', '/v1/instance/security/sign-ins/export?format=json')
  assert.ok(Array.isArray(json.json.items) && json.json.items.length >= 3 && json.json.view === 'sign_ins')
})

// ---------------------------------------------------------------- traffic, blocking
test('Live traffic: probes, refused requests and bans with the firewall module on', async () => {
  await h.call('GET', '/.env', { anonymous: true, headers: from('203.0.113.66', 'python-requests/2.31') })
  await h.call('GET', '/.git/config', { anonymous: true, headers: from('203.0.113.66', 'python-requests/2.31') })
  await h.call('GET', '/v1/instance/security/settings', { anonymous: true, headers: from('203.0.113.67') })
  const t = await h.call('GET', '/v1/instance/firewall/traffic?range=1h')
  assert.equal(t.status, 200, t.text)
  const probes = t.json.events.filter((e: any) => e.kind === 'probe')
  assert.equal(probes.length, 2); assert.equal(probes[0].hit, 'warning'); assert.equal(probes[0].ua.class, 'tool')
  assert.ok(t.json.events.some((e: any) => e.kind === 'denied' && e.status === 401 && e.ip === '203.0.113.67'))
  assert.ok(t.json.events.some((e: any) => e.kind === 'sign_in'), 'sign-ins are part of Live traffic')
})

test('block: a preview, a dry run, a ban that refuses the client, a range, unblock; the scope off says so', async () => {
  const dry = await h.call('POST', '/v1/instance/firewall/block', { body: { target: '203.0.113.66', duration: '1h', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true); assert.ok(dry.json.preview.securityEvents >= 2)
  assert.equal(dry.json.effective, false); assert.match(dry.json.warning, /off/)
  assert.equal(firewall(h.app).bans('*').length, 0, 'a dry run changes nothing')
  const done = await h.call('POST', '/v1/instance/firewall/block', { body: { target: '203.0.113.0/24', duration: '24h', reason: 'scanner', mode: 'enforce' } })
  assert.equal(done.status, 201, done.text)
  assert.equal(done.json.ban.ip, '203.0.113.0/24'); assert.equal(done.json.effective, true)
  const refused = await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`, { anonymous: true, headers: from('203.0.113.99') })
  assert.equal(refused.status, 403); assert.equal(refused.json.error.code, 'firewall_banned')
  const bans = await h.call('GET', '/v1/instance/firewall/bans/all')
  assert.equal(bans.json.bans[0].target, '203.0.113.0/24'); assert.ok(bans.json.bans[0].hits >= 1)
  const cl = await h.call('GET', '/v1/instance/security/clients/203.0.113.99')
  assert.equal(cl.json.client.firewall.bans[0].target, '203.0.113.0/24')
  assert.ok(rows("kind = 'ban' AND action = 'firewall.ban'").length, 'the ban is in the log')
  assert.equal((await h.call('POST', '/v1/instance/firewall/block', { body: { target: '300.1.1.1' } })).json.error.code, 'invalid_block_target')
  const un = await h.call('POST', '/v1/instance/firewall/unblock', { body: { target: '203.0.113.0/24' } })
  assert.equal(un.status, 200); assert.equal(un.json.plan.ban, true)
  assert.equal((await h.call('POST', '/v1/instance/firewall/unblock', { body: { target: '203.0.113.0/24' } })).json.error.code, 'block_not_found')
  const ok = await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`, { anonymous: true, headers: from('203.0.113.99') })
  assert.notEqual(ok.status, 403)
})

test('block permanent and allow: the rules of the scope, checked for lockouts', async () => {
  const p = await h.call('POST', '/v1/instance/firewall/block', { body: { target: '198.51.100.0/24', duration: 'permanent' } })
  assert.equal(p.status, 201, p.text)
  assert.deepEqual(firewall(h.app).instanceSettings().rules.find((r) => r.id === 'blocked-clients')?.match.ip, ['198.51.100.0/24'])
  const a = await h.call('POST', '/v1/instance/firewall/allow', { body: { target: '192.0.2.10' } })
  assert.equal(a.status, 200, a.text)
  assert.equal(firewall(h.app).instanceSettings().rules[0].id, 'allowed-clients')
  await h.call('POST', '/v1/instance/firewall/unblock', { body: { target: '198.51.100.0/24' } })
  assert.equal(firewall(h.app).instanceSettings().rules.find((r) => r.id === 'blocked-clients'), undefined)
})

// ---------------------------------------------------------------- denials, the module, settings, retention
test('denials: anonymous 401, members and tokens 403, on every route', async () => {
  const m = await h.member('ed@sec.test', 'admin')
  const tok = await h.token(['content:read', 'firewall:write'])
  const routes: [string, string, unknown?][] = [
    ['GET', '/v1/instance/security/settings'], ['PATCH', '/v1/instance/security/settings', { retentionDays: 3 }], ['GET', '/v1/instance/security/sign-ins'],
    ['GET', '/v1/instance/security/sign-ins/summary'], ['GET', '/v1/instance/security/sign-ins/facets?dim=ip'], ['GET', '/v1/instance/firewall/traffic/facets?dim=ip'], ['GET', '/v1/instance/security/sign-ins/export'], ['GET', '/v1/instance/security/sign-ins/live'],
    ['GET', '/v1/instance/security/clients/198.51.100.7'], ['GET', '/v1/instance/security/clients/198.51.100.7/rdap'], ['GET', '/v1/instance/security/events/sev_x'],
    ['GET', '/v1/instance/firewall/traffic'], ['GET', '/v1/instance/firewall/traffic/summary'], ['GET', '/v1/instance/firewall/traffic/live'], ['GET', '/v1/instance/firewall/bans/all'],
    ['POST', '/v1/instance/firewall/block', { target: '203.0.113.5' }], ['POST', '/v1/instance/firewall/unblock', { target: '203.0.113.5' }], ['POST', '/v1/instance/firewall/allow', { target: '203.0.113.5' }],
  ]
  for (const [method, path, body] of routes) {
    assert.equal((await h.call(method, path, { anonymous: true, body })).status, 401, `anonymous ${method} ${path}`)
    assert.equal((await h.call(method, path, { cookie: m.cookie, csrf: m.csrf, body })).status, 403, `project admin ${method} ${path}`)
    assert.equal((await h.call(method, path, { token: tok, body })).status, 403, `token ${method} ${path}`)
  }
})

test('settings: validated, dry run, recorded; reverse DNS off never looks up', async () => {
  assert.equal((await h.call('PATCH', '/v1/instance/security/settings', { body: { retentionDays: 0 } })).json.error.code, 'invalid_security_settings')
  assert.equal((await h.call('PATCH', '/v1/instance/security/settings', { body: { colour: 'red' } })).json.error.code, 'invalid_security_settings')
  const dry = await h.call('PATCH', '/v1/instance/security/settings', { body: { retentionDays: 3, dryRun: true } })
  assert.equal(dry.json.settings.retentionDays, 3)
  assert.equal((await h.call('GET', '/v1/instance/security/settings')).json.settings.retentionDays, 7)
  const r = await h.call('PATCH', '/v1/instance/security/settings', { body: { reverseDns: false } })
  assert.deepEqual(r.json.changed, ['reverseDns'])
  const cl = await h.call('GET', '/v1/instance/security/clients/198.51.100.7')
  assert.equal(cl.json.client.hostName, null); assert.equal(cl.json.client.reverseDns, 'off')
  await h.call('PATCH', '/v1/instance/security/settings', { body: { reverseDns: null } })
})

test('RDAP: on request only, parsed, cached; a registry that is down is a 502 with a hint', async () => {
  let calls = 0
  rdapFetcher.fetch = async () => { calls++; return new Response(JSON.stringify({ handle: 'NET-198-51-100', name: 'EXAMPLE-NET', country: 'us', startAddress: '198.51.100.0', endAddress: '198.51.100.255',
    cidr0_cidrs: [{ v4prefix: '198.51.100.0', length: 24 }], entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Networks']]], entities: [{ roles: ['abuse'], vcardArray: ['vcard', [['email', {}, 'text', 'abuse@example.net']]] }] }] }), { status: 200 }) }
  const r = await h.call('GET', '/v1/instance/security/clients/198.51.100.7/rdap')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.rdap.owner, r.json.rdap.abuse, r.json.rdap.network, r.json.rdap.country], ['Example Networks', 'abuse@example.net', '198.51.100.0/24', 'US'])
  assert.equal((await rdapLookup('198.51.100.8')).cached, true); assert.equal(calls, 1)
  rdapFetcher.fetch = async () => { throw new Error('down') }
  const down = await h.call('GET', '/v1/instance/security/clients/192.0.2.1/rdap')
  assert.equal(down.status, 502); assert.equal(down.json.error.code, 'rdap_unavailable'); assert.ok(down.json.error.hint)
})

test('retention: events older than retentionDays are deleted by the job', () => {
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString()
  log().store.write([{ id: 'sev_old', ts: old, lastTs: old, count: 1, kind: 'probe', action: 'probe', hit: 'warning', ip: '192.0.2.200' }], [])
  assert.equal(rows("id = 'sev_old'").length, 1)
  assert.ok(log().retain() >= 1)
  assert.equal(rows("id = 'sev_old'").length, 0)
})

test('with the firewall module off: Live traffic and blocking answer module_disabled, traffic is not recorded, sign-ins still are', async () => {
  assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { firewall: false } } })).status, 200)
  const before = rows("kind = 'probe'").length
  await h.call('GET', '/.env', { anonymous: true, headers: from('203.0.113.70') })
  assert.equal(rows("kind = 'probe'").length, before)
  for (const [m, p] of [['GET', '/v1/instance/firewall/traffic'], ['POST', '/v1/instance/firewall/block'], ['GET', '/v1/instance/firewall/bans/all']]) {
    const r = await h.call(m, p, { body: m === 'POST' ? { target: '203.0.113.5' } : undefined })
    assert.equal(r.status, 404, `${m} ${p}`); assert.equal(r.json.error.code, 'module_disabled')
  }
  await login('off@sec.test', 'wrong-password-1', '203.0.113.71')
  assert.equal(rows("identifier = 'off@sec.test'").length, 1)
  assert.equal((await h.call('GET', '/v1/instance/security/sign-ins')).status, 200)
  await h.call('PATCH', '/v1/instance/modules', { body: { modules: { firewall: true } } })
})

// ---------------------------------------------------------------- MCP
test('MCP: list_sign_ins, list_traffic, block_client and unblock_client for instance admins; denied to everyone else; hidden with the module off', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'security agent' } })).json.secret as string
  assert.ok(pat)
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, headers: from('192.0.2.210', 'claude-code/2.0'), body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    if (r.error) return { error: { code: `jsonrpc_${r.error.code}` }, data: null }
    const parsed = JSON.parse(r.result.content[0].text)
    return r.result.isError ? { error: parsed.error ?? parsed, data: null } : { error: null, data: parsed }
  }
  const NAMES = ['list_sign_ins', 'list_traffic', 'block_client', 'unblock_client']
  const listed = (await rpc(pat, 'tools/list')).result.tools.filter((t: any) => NAMES.includes(t.name))
  assert.deepEqual(listed.map((t: any) => t.name).sort(), [...NAMES].sort())
  const ann = Object.fromEntries(listed.map((t: any) => [t.name, t.annotations]))
  assert.equal(ann.list_sign_ins.readOnlyHint, true); assert.equal(ann.list_traffic.readOnlyHint, true)
  assert.equal(ann.block_client.destructiveHint, true); assert.equal(ann.unblock_client.idempotentHint, true)
  for (const t of listed) assert.ok(t.title && t.description.length > 120, t.name)

  const s = await call(pat, 'list_sign_ins', { filters: { result: ['unknown_account'] }, pageSize: 5 })
  assert.equal(s.error, null, JSON.stringify(s.error))
  assert.ok(s.data.events.length && s.data.events.every((e: any) => e.result === 'unknown_account' && e.sentence))
  const sum = await call(pat, 'list_sign_ins', { summary: true, exclude: { country: ['DE'] } })
  assert.ok(sum.data.totals.unknownAccounts >= 1)
  assert.equal((await call(pat, 'list_sign_ins', { filters: { colour: 'red' } })).error.code, 'bad_request')
  const tr = await call(pat, 'list_traffic', { filters: { kind: 'probe' } })
  assert.ok(tr.data.events.length && tr.data.events.every((e: any) => e.kind === 'probe'))
  const cl = await call(pat, 'list_traffic', { client: '198.51.100.7' })
  assert.ok(cl.data.client.counts.last24h >= 1)
  assert.equal((await call(pat, 'block_client', { target: '192.0.2.99' })).error.code, 'confirmation_required')
  const dry = await call(pat, 'block_client', { target: '192.0.2.99', duration: '1h', dryRun: true })
  assert.equal(dry.error, null, JSON.stringify(dry.error)); assert.equal(dry.data.dryRun, true); assert.equal(typeof dry.data.preview.securityEvents, 'number')
  const b = await call(pat, 'block_client', { target: '192.0.2.99', duration: '1h', reason: 'agent test', confirm: true })
  assert.equal(b.error, null, JSON.stringify(b.error)); assert.equal(b.data.ban.ip, '192.0.2.99')
  const u = await call(pat, 'unblock_client', { target: '192.0.2.99', confirm: true })
  assert.equal(u.error, null, JSON.stringify(u.error)); assert.equal(u.data.plan.ban, true)

  // Denied: project tokens, a project admin's personal token.
  const projectAdmin = await h.token(['admin'])
  assert.ok(!(await rpc(projectAdmin, 'tools/list')).result.tools.some((x: any) => NAMES.includes(x.name)))
  const member = await h.member('sec-mcp@sec.test', 'admin')
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { currentPassword: 'member-password-1', label: 'member agent' } })).json.secret as string
  assert.ok(!(await rpc(memberPat, 'tools/list')).result.tools.some((x: any) => NAMES.includes(x.name)))
  assert.notEqual((await call(memberPat, 'list_sign_ins', {})).error, null)

  // The module off: the firewall tools are gone, list_sign_ins stays.
  await h.call('PATCH', '/v1/instance/modules', { body: { modules: { firewall: false } } })
  const off = (await rpc(pat, 'tools/list')).result.tools.map((t: any) => t.name)
  assert.ok(off.includes('list_sign_ins') && !off.includes('list_traffic') && !off.includes('block_client'))
  await h.call('PATCH', '/v1/instance/modules', { body: { modules: { firewall: true } } })
})

// ---------------------------------------------------------------- CLI
test('separe firewall block | bans | unblock on the data directory, with a dry run', async () => {
  await import('../src/cli/local-server.ts')
  const { firewallCli } = await import('../sdk/cli/firewall.ts')
  const prev = process.env.SEPARE_DATA_DIR
  process.env.SEPARE_DATA_DIR = h.dir
  const out: string[] = []
  const log = console.log, err = console.error
  console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
  console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
  try {
    assert.equal(await firewallCli(['block', '192.0.2.88', '--duration', '7d', '--reason', 'cli test', '--dry-run']), 0)
    assert.match(out.join('\n'), /Dry run: would block 192\.0\.2\.88/)
    assert.equal(await firewallCli(['block', '192.0.2.88', '--duration', '7d', '--reason', 'cli test']), 0)
    out.length = 0
    assert.equal(await firewallCli(['bans']), 0)
    assert.match(out.join('\n'), /192\.0\.2\.88 .*cli test/)
    assert.equal(await firewallCli(['unblock', '192.0.2.88']), 0)
    assert.match(out.join('\n'), /Lifted the ban of 192\.0\.2\.88/)
    assert.equal(await firewallCli(['block']), 1) // no target
    assert.equal(await firewallCli(['block', 'nonsense']), 1)
  } finally { console.log = log; console.error = err; if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev }
})
