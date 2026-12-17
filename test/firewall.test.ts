// WS-W (TES-260..268): firewall engine, settings validation, enforcement, permissions, lockout protection, auto-ban,
// test console, website snapshot/report, GeoIP, and the agent boundary (Studio only, no MCP tools).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import {
  parseIp, parseCidr, formatIp, ipKey, compileIpSet, compileFirewall, evaluateFirewall, explainFirewall, validateRule, TokenBuckets, checkTextPattern, compilePaths,
} from '../sdk/firewall.js'
import { withSepareFirewall } from '../sdk/next/firewall.js'
import { firewallDecision, compileSnapshot } from '../sdk/firewall/site.js'
import { MmdbReader, resetGeoip } from '../src/firewall/geoip.ts'
import { buildMmdb } from './mmdb-helpers.ts'
import { classifyPath } from '../src/firewall/classify.ts'
import { firewall } from '../src/firewall/index.ts'
import { setInstanceModules } from '../src/modules.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // requests carry their address in X-Forwarded-For

const h = await securityHarness()
test.after(() => h.cleanup())
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const from = (ip: string, ua = BROWSER, extra: Record<string, string> = {}) => ({ 'x-forwarded-for': ip, 'user-agent': ua, ...extra })
const query = `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post"][0...1]')}`
const setFw = (body: unknown) => h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { body, headers: from('198.51.100.1') })
const reset = async () => { const r = await setFw({ mode: 'off', presets: [], rules: [], autoBan: { enabled: false } }); assert.equal(r.status, 200, r.text); for (const b of firewall(h.app).bans(h.pid)) firewall(h.app).unban(h.pid, b.ip); firewall(h.app).buckets.clear() }

// ---------------------------------------------------------------- engine
test('IP parsing: IPv4, IPv6, mapped and malformed addresses', () => {
  assert.deepEqual(parseIp('192.0.2.1'), { v: 4, n: 3221225985 })
  assert.deepEqual(parseIp('::ffff:192.0.2.1'), { v: 4, n: 3221225985 }) // IPv4-mapped IPv6 is IPv4
  assert.deepEqual(parseIp('::ffff:c000:201'), { v: 4, n: 3221225985 })
  assert.equal(formatIp(parseIp('2001:0db8:0000:0000:0000:0000:0000:0001')!), '2001:db8::1')
  assert.equal(formatIp(parseIp('fe80::1%eth0')!), 'fe80::1')
  assert.equal(formatIp(parseIp('[2001:db8::7]')!), '2001:db8::7')
  assert.equal(formatIp(parseIp('::')!), '::')
  for (const bad of ['', '1.2.3', '1.2.3.4.5', '256.1.1.1', '01.2.3.4', '1.2.3.-1', '2001:db8::1::2', '2001:db8:::1', '12345::1', 'g::1', '1:2:3:4:5:6:7:8:9', 'localhost', 'local', ' 1.2.3.4']) {
    assert.equal(parseIp(bad), null, bad)
  }
  assert.equal(ipKey(parseIp('203.0.113.9')), '203.0.113.9')
  assert.equal(ipKey(parseIp('2001:db8:aa:bb:1:2:3:4')), '2001:db8:aa:bb::/64') // bans and buckets group IPv6 by /64
})

test('CIDR edge cases and range sets', () => {
  assert.deepEqual(parseCidr('10.0.0.0/8'), { v: 4, start: 167772160, end: 184549375 })
  assert.deepEqual(parseCidr('10.1.2.3/8'), { v: 4, start: 167772160, end: 184549375 }) // host bits are ignored
  assert.deepEqual(parseCidr('0.0.0.0/0'), { v: 4, start: 0, end: 4294967295 })
  assert.deepEqual(parseCidr('192.0.2.7/32'), { v: 4, start: 3221225991, end: 3221225991 })
  assert.deepEqual(parseCidr('::ffff:10.0.0.0/104'), { v: 4, start: 167772160, end: 184549375 })
  const all6 = parseCidr('::/0') as { start: bigint; end: bigint }
  assert.equal(all6.end, (1n << 128n) - 1n)
  for (const bad of ['10.0.0.0/33', '10.0.0.0/-1', '10.0.0.0/', '2001:db8::/129', 'x/8', '10.0.0.0/8/8', '::ffff:10.0.0.0/90']) assert.equal(typeof parseCidr(bad), 'string', bad)
  const set = compileIpSet(['10.0.0.0/8', '10.128.0.0/9', '192.0.2.5', '2001:db8::/32', 'garbage', '2001:db9::1'])
  assert.equal(set.size, 4) // overlapping ranges merge, invalid entries are skipped
  for (const ip of ['10.0.0.0', '10.255.255.255', '192.0.2.5', '2001:db8:ffff::1', '::ffff:10.9.9.9', '2001:db9::1']) assert.ok(set.has(parseIp(ip)), ip)
  for (const ip of ['11.0.0.0', '9.255.255.255', '192.0.2.6', '2001:db9::2', '::1']) assert.ok(!set.has(parseIp(ip)), ip)
  assert.ok(!set.has(null))
})

test('patterns: user agents (substring or /regex/, case-insensitive), paths (prefix, *, $), unsafe regexes', () => {
  assert.equal(checkTextPattern('/(a+)+$/') !== null, true)
  assert.equal(checkTextPattern('/(\\w+)\\1/') !== null, true)
  assert.equal(checkTextPattern('/[/'), 'is not a valid regular expression (Invalid regular expression: /[/i: Unterminated character class)')
  assert.equal(checkTextPattern('x'.repeat(201)), 'is longer than 200 characters')
  assert.equal(checkTextPattern('/^node$/'), null)
  const p = compilePaths(['/p/*/v1/data/query/', '/exact$'])!
  assert.ok(p.test('/p/abc/v1/data/query/production'))
  assert.ok(!p.test('/x/p/abc/v1/data/query/production'))
  assert.ok(p.test('/exact') && !p.test('/exact/more'))
  const prog = compileFirewall({ rules: [{ id: 'ua', action: 'block', match: { userAgent: ['gptbot', '/^node$/'] } }] })
  const ev = (ua: string) => evaluateFirewall(prog, { ip: '1.1.1.1', ua, path: '/', method: 'GET' })
  assert.equal(ev('Mozilla/5.0 (compatible; GPTBot/1.2)')?.action, 'block')
  assert.equal(ev('node')?.action, 'block')
  assert.equal(ev('node-fetch/3'), null)
  assert.equal(ev(BROWSER), null)
})

test('evaluation order: allow first (bypasses bans), then bans, then rules in order; log continues; not() and missingHeaders', () => {
  const prog = compileFirewall({ mode: 'enforce', presets: ['ai-training'], rules: [
    { id: 'audit', action: 'log', match: { path: ['/'] } },
    { id: 'no-lang', action: 'block', match: { missingHeaders: ['accept-language'], not: { ip: ['10.0.0.0/8'] } } },
    { id: 'office', action: 'allow', match: { ip: ['192.0.2.0/24'] } },
  ] }, { withBans: true })
  assert.deepEqual(prog.steps.map((s: any) => s.id), ['office', 'auto-ban', 'audit', 'no-lang', 'ai-training/ai-training', 'ai-training/scrapers'])
  const banned = () => ({ until: Date.now() + 60_000, reason: 'test ban' })
  const req = (o: Record<string, unknown>) => ({ ip: '203.0.113.1', ua: BROWSER, path: '/x', method: 'GET', principal: 'anonymous' as const, header: (n: string) => (n === 'accept-language' ? 'en' : undefined), ...o })
  assert.equal(evaluateFirewall(prog, req({ ip: '192.0.2.9', ua: 'GPTBot' }), { banned })?.action, 'allow')
  assert.equal(evaluateFirewall(prog, req({}), { banned })?.ruleId, 'auto-ban')
  const d = evaluateFirewall(prog, req({ header: () => undefined }))!
  assert.equal(d.action, 'block'); assert.equal(d.ruleId, 'no-lang'); assert.deepEqual(d.logs, ['audit'])
  assert.equal(evaluateFirewall(prog, req({ ip: '10.1.1.1', header: () => undefined }))?.action, 'log') // not() excludes 10/8
  assert.equal(evaluateFirewall(prog, req({ ua: 'GPTBot/1.0' }))?.ruleId, 'ai-training/ai-training')
  assert.equal(evaluateFirewall(prog, req({ ua: 'GPTBot/1.0', principal: 'token' }))?.action, 'log') // the preset only targets anonymous traffic
  const ex = explainFirewall(prog, req({ ua: 'GPTBot/1.0' }))
  assert.equal(ex.decision?.ruleId, 'ai-training/ai-training')
  assert.equal(ex.trace.find((t) => t.ruleId === 'office')?.detail, 'ip did not match')
})

test('token buckets: capacity, refill and Retry-After', () => {
  const b = new TokenBuckets(10)
  const t0 = 1_000_000
  for (let i = 0; i < 3; i++) assert.equal(b.take('k', 3, 60_000, t0).ok, true)
  const no = b.take('k', 3, 60_000, t0)
  assert.equal(no.ok, false); assert.equal(no.retryAfter, 20)
  assert.equal(b.take('k', 3, 60_000, t0 + 20_000).ok, true) // one token back after window/capacity
  for (let i = 0; i < 30; i++) b.take(`x${i}`, 1, 1000, t0)
  assert.ok(b.size <= 10) // bounded
})

test('rule validation: paths of failing fields, layers, lists', () => {
  const errs = (r: unknown, o = {}) => validateRule(r, 'r', o).map((e) => `${e.path}: ${e.message}`)
  assert.deepEqual(errs({ id: 'ok', action: 'block', match: { ip: ['10.0.0.0/8'] } }), [])
  assert.ok(errs({ id: 'Bad Id', action: 'nope', match: {} }).length >= 3)
  assert.ok(errs({ id: 'x', action: 'rate_limit', match: { path: ['/'] } })[0].includes('r.rateLimit'))
  assert.ok(errs({ id: 'x', action: 'block', layer: 'site', match: { routeGroup: ['query'] } })[0].includes('only exists on the CMS layer'))
  assert.ok(errs({ id: 'x', action: 'block', match: { country: ['CZ'] } }, { country: false })[0].includes('needs GeoIP'))
  assert.deepEqual(errs({ id: 'x', action: 'block', layer: 'site', match: { country: ['CZ'] } }, { country: false }), []) // the website reads platform headers
  assert.ok(errs({ id: 'x', action: 'block', match: { userAgentList: ['nope'] } })[0].includes('is not a list'))
  assert.ok(errs({ id: 'x', action: 'block', match: { not: { not: { ip: ['1.1.1.1'] } } } })[0].includes('cannot be nested'))
  assert.ok(errs({ id: 'x', action: 'block', match: { ip: Array.from({ length: 1001 }, (_, i) => `10.0.${i >> 8}.${i & 255}`) } })[0].includes('CDN or WAF'))
})

test('route classification', () => {
  assert.deepEqual(classifyPath('/p/abc/v1/data/query/production', 'GET'), { pid: 'abc', group: 'query' })
  assert.deepEqual(classifyPath('/p/abc/v2025-01-01/data/mutate/production', 'POST'), { pid: 'abc', group: 'mutate' })
  assert.deepEqual(classifyPath('/p/abc/v1/forms/production/contact', 'POST'), { pid: 'abc', group: 'forms' })
  assert.deepEqual(classifyPath('/p/abc/v1/forms/production/contact/submissions', 'GET'), { pid: 'abc', group: 'delivery' })
  assert.deepEqual(classifyPath('/v1/projects/abc/firewall', 'GET'), { pid: 'abc', group: 'management' })
  assert.deepEqual(classifyPath('/images/abc/production/x.png', 'GET'), { pid: 'abc', group: 'assets' })
  assert.deepEqual(classifyPath('/files/private/abc/x.pdf', 'GET'), { pid: 'abc', group: 'assets' })
  assert.equal(classifyPath('/mcp', 'POST').group, 'mcp')
  assert.equal(classifyPath('/v1/auth/login', 'POST').group, 'auth')
  assert.equal(classifyPath('/admin/p/x', 'GET').group, 'studio')
  assert.equal(classifyPath('/healthz', 'GET').group, 'other')
})

// ---------------------------------------------------------------- HTTP: settings and permissions
test('settings: defaults, validation errors with hints, presets per scope, GeoIP availability', async () => {
  const g = await h.call('GET', `/v1/projects/${h.pid}/firewall`)
  assert.equal(g.status, 200)
  assert.equal(g.json.firewall.mode, 'off')
  assert.equal(g.json.catalog.geoip, false)
  assert.ok(g.json.catalog.presets.some((p: any) => p.id === 'ai-training'))
  assert.ok(!g.json.catalog.presets.some((p: any) => p.id === 'protect-sign-in')) // instance only
  let r = await setFw({ mode: 'loud' })
  assert.equal(r.status, 400); assert.equal(r.json.error.code, 'invalid_firewall_settings'); assert.ok(r.json.error.hint)
  r = await setFw({ rules: [{ id: 'a', action: 'block', match: { userAgent: ['/(a+)+b/'] } }] })
  assert.equal(r.json.error.details.errors[0].path, 'rules[0].match.userAgent[0]')
  r = await setFw({ rules: [{ id: 'a', action: 'block', match: { ip: ['1.1.1.1'] } }, { id: 'a', action: 'log', match: { ip: ['1.1.1.2'] } }] })
  assert.match(r.json.error.message, /used twice/)
  r = await setFw({ presets: ['protect-sign-in'] })
  assert.match(r.json.error.message, /instance level/)
  r = await setFw({ rules: [{ id: 'cz', action: 'block', match: { country: ['CZ'] } }] })
  assert.equal(r.json.error.code, 'firewall_geoip_unavailable')
  r = await setFw({ autoBan: { threshold: 1 } })
  assert.equal(r.json.error.details.errors[0].path, 'autoBan.threshold')
  r = await setFw({ mode: 'monitor', presets: ['ai-training'], dryRun: true })
  assert.equal(r.status, 200); assert.equal(r.json.dryRun, true)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`)).json.firewall.mode, 'off') // dry run saved nothing
})

test('permissions: anonymous 401, editors 403, tokens studio_only (reads too), people with firewall:write may change it, scoped ones may not', async () => {
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`, { anonymous: true })).status, 401)
  const editor = await h.member('fw-editor@sec.test', 'editor')
  const e = await h.call('GET', `/v1/projects/${h.pid}/firewall`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(e.status, 403)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { cookie: editor.cookie, csrf: editor.csrf, body: { mode: 'enforce' } })).status, 403)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall/events`, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { cookie: editor.cookie, csrf: editor.csrf, body: {} })).status, 403)
  // Editors do not see firewall settings in the project either.
  await setFw({ mode: 'monitor' })
  const proj = await h.call('GET', `/v1/projects/${h.pid}`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(proj.json.project.settings.firewall, undefined)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.firewall.mode, 'monitor')
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { token: reader, body: { mode: 'enforce' } })).status, 403)
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/firewall/bans?ip=1.2.3.4`, { token: reader })).status, 403)
  // Tokens are agents: the firewall is Studio only for them, its reads too (TES-856), even with firewall:write.
  const fwTok = await h.token(['content:read', 'firewall:write'])
  const agent = await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { token: fwTok, body: { presets: ['protect-forms'] }, headers: from('198.51.100.7') })
  assert.equal(agent.status, 403, agent.text)
  assert.equal(agent.json.error.code, 'studio_only')
  assert.match(agent.json.error.details.url, new RegExp(`/admin/p/${h.pid}/production/settings/firewall$`))
  for (const path of ['firewall', 'firewall/events']) {
    const r = await h.call('GET', `/v1/projects/${h.pid}/${path}`, { token: fwTok })
    assert.equal(r.status, 403, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'studio_only')
    assert.match(r.json.error.message, /cannot read/)
  }
  // People with firewall:write change it; a role limited to datasets may not.
  const keeperRole = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Firewall keepers', permissions: ['content:read', 'firewall:write'] } })
  assert.equal(keeperRole.status, 201, keeperRole.text)
  const keeper = await h.member('fw-keeper@sec.test', keeperRole.json.role.id)
  const ok = await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { cookie: keeper.cookie, csrf: keeper.csrf, body: { presets: ['protect-forms'] }, headers: from('198.51.100.7') })
  assert.equal(ok.status, 200, ok.text)
  const scopedRole = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Production firewall', permissions: ['content:read', 'firewall:write'], datasets: ['production'] } })
  assert.equal(scopedRole.status, 201, scopedRole.text)
  const scoped = await h.member('fw-scoped@sec.test', scopedRole.json.role.id)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { cookie: scoped.cookie, csrf: scoped.csrf, body: { mode: 'off' } })).status, 403)
  // TES-532 (owner): reading the events (visitors' IPs, paths and tokens across the project) needs unscoped access too.
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall/events`, { cookie: keeper.cookie, csrf: keeper.csrf })).status, 200)
  let n = 0
  for (const extra of [{ datasets: ['production'] }, { types: { read: ['*'], write: [] } }]) {
    for (const perms of [['content:read', 'firewall:write'], ['content:read', 'analytics:read']]) {
      const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: `Scoped ${++n}`, permissions: perms, ...extra } })
      assert.equal(role.status, 201, role.text)
      const m = await h.member(`fw-scoped-${n}@sec.test`, role.json.role.id)
      const ev = await h.call('GET', `/v1/projects/${h.pid}/firewall/events`, { cookie: m.cookie, csrf: m.csrf })
      assert.equal(ev.status, 403, `${perms} ${JSON.stringify(extra)}: ${ev.text}`)
      assert.match(ev.json.error.hint, /dataset or type limits/)
      assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`, { cookie: m.cookie, csrf: m.csrf })).status, 200, 'the settings stay readable')
    }
  }
  // The firewall's MCP tools do not exist.
  const scopedMcp = await h.token(['content:read', 'analytics:read'], { datasets: ['production'] })
  const viaMcp = await h.call('POST', '/mcp?toolsets=all', { token: scopedMcp, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_firewall', arguments: { events: true } } } })
  assert.equal(viaMcp.json.error?.data?.code, 'unknown_tool', JSON.stringify(viaMcp.json))
  // TES-677: the project PATCH refuses settings.firewall and names the firewall route.
  const bad = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { firewall: { mode: 'monitor' } } } })
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'])
  assert.match(bad.json.error.hint, /PATCH \/v1\/projects\/<project>\/firewall/)
  await reset()
})

// ---------------------------------------------------------------- HTTP: enforcement
test('enforce: AI crawlers are blocked with 403 firewall_blocked; browsers and tokens pass; monitor only logs', async () => {
  await setFw({ mode: 'enforce', presets: ['ai-training'] })
  const bot = await h.call('GET', query, { anonymous: true, headers: from('203.0.113.20', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)') })
  assert.equal(bot.status, 403)
  assert.equal(bot.json.error.code, 'firewall_blocked')
  assert.equal(bot.json.error.details.ruleId, 'ai-training/ai-training')
  assert.ok(bot.json.error.hint)
  assert.equal(bot.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.20') })).status, 200)
  const tok = await h.token(['content:read'])
  assert.equal((await h.call('GET', query, { token: tok, headers: from('203.0.113.20', 'GPTBot/1.2') })).status, 200) // anonymous-only preset
  // Other projects and instance routes are not affected by project rules.
  assert.equal((await h.call('GET', '/healthz', { anonymous: true, headers: from('203.0.113.20', 'GPTBot/1.2') })).status, 200)
  await setFw({ mode: 'monitor' })
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.20', 'GPTBot/1.2') })).status, 200)
  const ev = await h.call('GET', `/v1/projects/${h.pid}/firewall/events`)
  const last = ev.json.events[0]
  assert.equal(last.action, 'block'); assert.equal(last.monitor, true); assert.equal(last.ip, '203.0.113.20')
  assert.ok(ev.json.counters['ai-training/ai-training'].block >= 1)
  assert.ok(ev.json.counters['ai-training/ai-training']['monitor:block'] >= 1)
  await reset()
})

test('rate limits answer 429 with Retry-After and X-RateLimit headers; buckets are per client', async () => {
  await setFw({ mode: 'enforce', rules: [{ id: 'q', action: 'rate_limit', match: { routeGroup: ['query'], principal: ['anonymous'] }, rateLimit: { requests: 3, windowSeconds: 60 } }] })
  for (let i = 0; i < 3; i++) assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.30') })).status, 200)
  const r = await h.call('GET', query, { anonymous: true, headers: from('203.0.113.30') })
  assert.equal(r.status, 429)
  assert.equal(r.json.error.code, 'firewall_rate_limited')
  assert.equal(r.headers.get('retry-after'), '20')
  assert.equal(r.headers.get('x-ratelimit-limit'), '3')
  assert.equal(r.headers.get('x-ratelimit-remaining'), '0')
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.31') })).status, 200) // another client
  // IPv6 clients share a bucket per /64.
  for (let i = 0; i < 3; i++) await h.call('GET', query, { anonymous: true, headers: from(`2001:db8:5:6::${i + 1}`) })
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('2001:db8:5:6::99') })).status, 429)
  await reset()
})

test('instance admins are never blocked; in-process MCP dispatch is never evaluated', async () => {
  // Instance rule blocking everything from the owner's address, set directly (the API refuses it as a lockout).
  firewall(h.app).saveInstanceSettings({ ...firewall(h.app).instanceSettings(), mode: 'enforce', rules: [{ id: 'all', action: 'block', match: { ip: ['198.51.100.0/24'] } }] })
  try {
    assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`, { headers: from('198.51.100.1') })).status, 200) // owner = instance admin
    assert.equal((await h.call('GET', query, { anonymous: true, headers: from('198.51.100.1') })).status, 403)
    const tok = await h.token(['admin'])
    // MCP over HTTP from a blocked address is blocked …
    const mcp = (headers: Record<string, string>) => h.call('POST', '/mcp?toolsets=all', { token: tok, headers, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'GET', path: `/p/${h.pid}/v1/data/query/production`, query: { query: '*[_type == "post"][0...1]' } } } } })
    assert.equal((await mcp(from('198.51.100.9'))).status, 403)
    // … but from an allowed address its tools dispatch in-process (no socket, no evaluation).
    const ok = await mcp(from('192.0.2.50'))
    assert.equal(ok.status, 200, ok.text)
    assert.ok(!ok.json.result.isError, ok.text)
  } finally {
    firewall(h.app).saveInstanceSettings({ ...firewall(h.app).instanceSettings(), mode: 'off', rules: [] })
  }
})

test('self-lockout: a rule that blocks the acting admin or an owner session is refused with a hint', async () => {
  const admin = await h.member('fw-admin@sec.test', 'admin')
  // Sign the project admin in from a known address so the session records it.
  const res = await h.http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from('198.51.100.77') }, body: JSON.stringify({ email: 'fw-admin@sec.test', password: 'member-password-1' }) })
  const sess = { cookie: res.headers.get('set-cookie')!.split(';')[0], csrf: ((await res.json()) as any).csrfToken }
  const self = await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { ...sess, headers: from('198.51.100.77'), body: { mode: 'enforce', rules: [{ id: 'me', action: 'block', match: { ip: ['198.51.100.0/24'] } }] } })
  assert.equal(self.status, 400, self.text)
  assert.equal(self.json.error.code, 'firewall_self_lockout')
  assert.ok(self.json.error.hint.includes('allow rule'))
  // The owner (instance admin) changing it from elsewhere is refused too: it would lock out the admin's session.
  const other = await setFw({ mode: 'enforce', rules: [{ id: 'me', action: 'block', match: { ip: ['198.51.100.77'] } }] })
  assert.equal(other.json.error.code, 'firewall_self_lockout')
  assert.match(other.json.error.message, /fw-admin@sec\.test/)
  // Monitor mode is fine, and so is an allow rule for the admin first.
  assert.equal((await setFw({ mode: 'monitor', rules: [{ id: 'me', action: 'block', match: { ip: ['198.51.100.77'] } }] })).status, 200)
  assert.equal((await setFw({ mode: 'enforce', rules: [{ id: 'admins', action: 'allow', match: { ip: ['198.51.100.77'] } }, { id: 'me', action: 'block', match: { ip: ['198.51.100.0/24'] } }] })).status, 200)
  // Instance: blocking sign-in from the instance admin's own address is refused.
  const inst = await h.call('PATCH', '/v1/instance/firewall', { headers: from('198.51.100.1'), body: { mode: 'enforce', rules: [{ id: 'x', action: 'block', match: { ip: ['198.51.100.1'], path: ['/v1/auth/'] } }] } })
  assert.equal(inst.json.error.code, 'firewall_self_lockout')
  void admin
  await reset()
})

test('auto-ban: repeated anonymous 401s ban the address (403 firewall_banned + Retry-After); signed-in users are unaffected; unban lifts it', async () => {
  await setFw({ mode: 'enforce', autoBan: { enabled: true, threshold: 5, windowSeconds: 60, banSeconds: 120, statuses: [401], persist: true } })
  for (let i = 0; i < 5; i++) assert.equal((await h.call('GET', `/v1/projects/${h.pid}/tokens`, { anonymous: true, headers: from('203.0.113.66') })).status, 401)
  const banned = await h.call('GET', query, { anonymous: true, headers: from('203.0.113.66') })
  assert.equal(banned.status, 403)
  assert.equal(banned.json.error.code, 'firewall_banned')
  assert.ok(Number(banned.headers.get('retry-after')) > 100)
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.67') })).status, 200)
  const tok = await h.token(['content:read'])
  assert.equal((await h.call('GET', query, { token: tok, headers: from('203.0.113.66') })).status, 200)
  const bans = await h.call('GET', `/v1/projects/${h.pid}/firewall/bans`)
  assert.equal(bans.json.bans[0].ip, '203.0.113.66'); assert.equal(bans.json.bans[0].auto, true)
  // Persisted asynchronously (never on the request path).
  await new Promise((r) => setImmediate(r))
  const row = h.app.admin.db.prepare('SELECT * FROM firewall_bans WHERE scope = ? AND ip = ?').get(h.pid, '203.0.113.66')
  assert.ok(row)
  assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/firewall/bans?ip=203.0.113.66`)).json.removed, true)
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.66') })).status, 200)
  // Manual bans of an IPv6 address cover its /64.
  const m = await h.call('POST', `/v1/projects/${h.pid}/firewall/bans`, { body: { ip: '2001:db8:9:9::1', seconds: 60 } })
  assert.equal(m.json.ban.ip, '2001:db8:9:9::/64')
  assert.equal((await h.call('GET', query, { anonymous: true, headers: from('2001:db8:9:9::abcd') })).status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/bans`, { body: { ip: 'not-an-ip' } })).json.error.code, 'invalid_firewall_ban')
  await reset()
})

test('test console explains the deciding rule, failing conditions and unsaved settings', async () => {
  await setFw({ mode: 'monitor', presets: ['ai-training'], rules: [{ id: 'office', action: 'allow', match: { ip: ['192.0.2.0/24'] } }] })
  let r = await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { body: { userAgent: 'ClaudeBot/1.0', ip: '203.0.113.5' } })
  assert.equal(r.status, 200, r.text)
  const proj = r.json.scopes.find((s: any) => s.scope === 'project')
  assert.equal(proj.decision.ruleId, 'ai-training/ai-training')
  assert.equal(proj.trace.find((t: any) => t.ruleId === 'office').detail, 'ip did not match')
  assert.match(r.json.outcome, /monitor/)
  assert.equal(r.json.request.group, 'query')
  r = await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { body: { userAgent: 'ClaudeBot/1.0', settings: { mode: 'enforce' } } })
  assert.match(r.json.outcome, /^blocked/)
  r = await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { body: { userAgent: 'curl/8', layer: 'site', settings: { presets: ['empty-ua'], mode: 'enforce' } } })
  assert.equal(r.json.scopes.length, 1)
  assert.equal(r.json.scopes[0].decision.ruleId, 'empty-ua/tool-ua-site')
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { body: { ip: 'nope' } })).json.error.code, 'invalid_firewall_test')
  await reset()
})

test('website snapshot (read token, ETag/304, website rules only) and aggregated reports', async () => {
  await setFw({ mode: 'enforce', presets: ['ai-training', 'empty-ua'], rules: [{ id: 'cms-only', action: 'block', match: { ip: ['192.0.2.1'] } }, { id: 'site-geo', action: 'block', layer: 'site', match: { country: ['KP'] } }] })
  const snapUrl = `/v1/projects/${h.pid}/firewall/snapshot`
  assert.equal((await h.call('GET', snapUrl, { anonymous: true })).status, 401)
  const editor = await h.member('fw-editor2@sec.test', 'editor')
  assert.equal((await h.call('GET', snapUrl, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  const tok = await h.token(['content:read'])
  const s = await h.call('GET', snapUrl, { token: tok })
  assert.equal(s.status, 200)
  const ids = s.json.rules.map((r: any) => r.id)
  assert.deepEqual(ids, ['site-geo', 'ai-training/ai-training', 'ai-training/scrapers', 'empty-ua/empty-ua-site', 'empty-ua/tool-ua-site'])
  assert.ok(s.json.rules[1].match.userAgent.includes('GPTBot')) // lists are inlined
  assert.equal(s.json.rules[1].match.userAgentList, undefined)
  const etag = s.headers.get('etag')!
  assert.equal((await h.call('GET', snapUrl, { token: tok, headers: { 'if-none-match': etag } })).status, 304)
  // Reports: write-only and anonymous callers are refused; counters land in events and counters.
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: [] } }).catch(() => null)
  if (writeOnly) assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/report`, { token: writeOnly, body: { counters: [] } })).status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/report`, { anonymous: true, body: { counters: [] } })).status, 401)
  const rep = await h.call('POST', `/v1/projects/${h.pid}/firewall/report`, { token: tok, body: { counters: [{ ruleId: 'ai-training/ai-training', action: 'block', count: 42 }, { ruleId: 'x', action: 'evil', count: 1 }] } })
  assert.equal(rep.json.accepted, 1)
  const ev = await h.call('GET', `/v1/projects/${h.pid}/firewall/events`)
  assert.equal(ev.json.events[0].layer, 'site'); assert.equal(ev.json.events[0].count, 42)
  assert.equal(ev.json.counters['ai-training/ai-training']['site:block'], 42)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/firewall/report`, { token: tok, body: { counters: 'x' } })).json.error.code, 'invalid_firewall_report')
  await reset()
})

// ---------------------------------------------------------------- website helper
test('withSepareFirewall: blocks and rate limits locally, monitor passes, fails open, reports counters', async () => {
  const snapshot = { mode: 'enforce' as const, rules: [
    { id: 'bots', action: 'block' as const, layer: 'site' as const, match: { userAgent: ['GPTBot'] } },
    { id: 'kp', action: 'block' as const, layer: 'site' as const, match: { country: ['KP'] } },
    { id: 'posts', action: 'rate_limit' as const, layer: 'site' as const, match: { method: ['POST'] }, rateLimit: { requests: 2, windowSeconds: 60 } },
  ] }
  const sent: any[] = []
  const fetchMock = (async (url: string, init: any) => { sent.push({ url, body: init?.body && JSON.parse(init.body) }); return new Response('{}') }) as typeof fetch
  const next = async () => new Response('page')
  const proxy = withSepareFirewall(next, { snapshot, apiUrl: 'https://cms.test', projectId: 'p1', token: 't', reportInterval: 0, fetch: fetchMock })
  const req = (ua: string, init: RequestInit & { headers?: Record<string, string> } = {}) => new Request('https://site.test/blog', { ...init, headers: { 'user-agent': ua, 'x-forwarded-for': '203.0.113.9', ...(init.headers ?? {}) } })
  assert.equal((await proxy(req(BROWSER))).status, 200)
  const blocked = await proxy(req('Mozilla/5.0 (compatible; GPTBot/1.2)'))
  assert.equal(blocked.status, 403); assert.equal(blocked.headers.get('x-separe-firewall'), 'bots')
  assert.equal((await proxy(req(BROWSER, { headers: { 'x-vercel-ip-country': 'kp' } }))).status, 403)
  assert.equal((await proxy(req(BROWSER, { method: 'POST' }))).status, 200)
  assert.equal((await proxy(req(BROWSER, { method: 'POST' }))).status, 200)
  const limited = await proxy(req(BROWSER, { method: 'POST' }))
  assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) >= 1)
  assert.ok(sent.some((s) => s.url === 'https://cms.test/v1/projects/p1/firewall/report' && s.body.counters.some((c: any) => c.ruleId === 'bots' && c.action === 'block')))
  // Monitor mode: nothing is blocked, decisions are still counted.
  const mon = compileSnapshot({ ...snapshot, mode: 'monitor' })
  const d = firewallDecision(req('GPTBot'), mon, {})
  assert.equal(d?.action, 'block'); assert.equal(d?.monitor, true)
  const monitorProxy = withSepareFirewall(next, { snapshot: { ...snapshot, mode: 'monitor' } })
  assert.equal((await monitorProxy(req('GPTBot'))).status, 200)
  // Fetching the snapshot from the CMS: an unreachable CMS fails open (requests pass).
  const down = withSepareFirewall(next, { apiUrl: 'https://cms.test', projectId: 'p1', token: 't', timeoutMs: 50, report: false, fetch: (async () => { throw new Error('offline') }) as typeof fetch })
  const warn = console.warn; console.warn = () => {}
  try { assert.equal((await down(req('GPTBot'))).status, 200) } finally { console.warn = warn }
  assert.throws(() => withSepareFirewall(next, {}), /snapshot/)
})

test('withSepareFirewall pulls the snapshot from the CMS with the read token (ETag revalidation)', async () => {
  await setFw({ mode: 'enforce', presets: ['ai-training'] })
  const tok = await h.token(['content:read'])
  const calls: string[] = []
  const viaCms = (async (url: string, init: any) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname} ${init?.headers?.['if-none-match'] ?? ''}`)
    return h.http.request(url.replace('https://cms.test', 'http://cms.test'), init)
  }) as typeof fetch
  const proxy = withSepareFirewall(async () => new Response('ok'), { apiUrl: 'https://cms.test', projectId: h.pid, token: tok, revalidate: 0, report: false, fetch: viaCms })
  assert.equal((await proxy(new Request('https://site.test/', { headers: { 'user-agent': 'ClaudeBot/1.0' } }))).status, 403)
  await new Promise((r) => setTimeout(r, 5))
  await proxy(new Request('https://site.test/', { headers: { 'user-agent': BROWSER } }))
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(calls.length >= 2 && calls[1].includes('"'), calls.join('\n')) // the second fetch revalidates with If-None-Match
  await reset()
})

// ---------------------------------------------------------------- GeoIP
test('GeoIP: the mmdb reader resolves countries; country rules need SEPARE_GEOIP_DB', async () => {
  const db = buildMmdb([['203.0.113.0', 24, 'KP'], ['198.51.100.0', 25, 'CZ']])
  const r = new MmdbReader(db)
  assert.equal(r.metadata.database_type, 'Test-Country')
  assert.equal(r.country('203.0.113.200'), 'KP')
  assert.equal(r.country('198.51.100.5'), 'CZ')
  assert.equal(r.country('198.51.100.200'), '') // outside the /25
  assert.equal(r.country('2001:db8::1'), '') // IPv4-only database
  assert.deepEqual(r.lookup('203.0.113.1')?.country, { iso_code: 'KP', names: { en: 'KP' } })
  assert.throws(() => new MmdbReader(Buffer.from('nope')), /not a MaxMind DB/)
  const file = join(h.dir, 'test.mmdb')
  writeFileSync(file, db)
  process.env.SEPARE_GEOIP_DB = file
  resetGeoip()
  try {
    assert.equal((await h.call('GET', `/v1/projects/${h.pid}/firewall`)).json.catalog.geoip, true)
    assert.equal((await setFw({ mode: 'enforce', rules: [{ id: 'kp', action: 'block', match: { country: ['kp'] } }] })).status, 200)
    assert.equal((await h.call('GET', query, { anonymous: true, headers: from('203.0.113.9') })).status, 403)
    assert.equal((await h.call('GET', query, { anonymous: true, headers: from('198.51.100.9') })).status, 200)
    const t = await h.call('POST', `/v1/projects/${h.pid}/firewall/test`, { body: { ip: '203.0.113.9' } })
    assert.equal(t.json.request.country, 'KP')
    await reset()
  } finally { delete process.env.SEPARE_GEOIP_DB; resetGeoip() }
})

// ---------------------------------------------------------------- MCP
test('MCP: the firewall has no tools; agents get studio_only for its routes (reads too), except the website helper\'s; an agent cannot lock out the owner', async () => {
  const tok = await h.token(['admin'])
  const rpc = async (method: string, params: Record<string, unknown>) => (await h.call('POST', '/mcp?toolsets=all', { token: tok, headers: from('192.0.2.200', 'claude-code/2.0'), body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc('tools/call', { name, arguments: args })
    const res = r.result
    return { raw: r, error: res?.isError ? JSON.parse(res.content[0].text).error ?? JSON.parse(res.content[0].text) : null, data: res && !res.isError ? res.structuredContent ?? JSON.parse(res.content[0].text) : null }
  }
  const names = (await rpc('tools/list', {})).result.tools.map((t: any) => t.name) as string[]
  for (const gone of ['get_firewall', 'update_firewall', 'test_firewall', 'update_firewall_lists']) {
    assert.ok(!names.includes(gone), `${gone} is not a tool`)
    assert.equal((await call(gone, {})).raw.error?.data?.code, 'unknown_tool', gone)
  }
  // call_api: reads and changes of the firewall are Studio only; nothing changes.
  const P = `/v1/projects/${h.pid}`
  const calls: { method: string; path: string; body?: unknown; query?: Record<string, string> }[] = [
    { method: 'GET', path: `${P}/firewall` }, { method: 'GET', path: `${P}/firewall/events` }, { method: 'POST', path: `${P}/firewall/test`, body: { userAgent: 'GPTBot' } },
    { method: 'PATCH', path: `${P}/firewall`, body: { mode: 'enforce', rules: [{ id: 'x', action: 'block', match: { ip: ['198.51.100.0/24'] } }] } },
    { method: 'DELETE', path: `${P}/firewall/bans`, query: { ip: '203.0.113.250' } },
  ]
  for (const { method, path, ...more } of calls) {
    const r = await call('call_api', { method, path, ...more, confirm: true })
    assert.equal(r.error?.code, 'studio_only', `${method} ${path}: ${JSON.stringify(r.raw)}`)
    assert.match(r.error.details.url, new RegExp(`/admin/p/${h.pid}/production/settings/firewall$`))
  }
  assert.equal((await h.call('GET', `${P}/firewall`)).json.firewall.mode, 'off', 'the agent changed nothing')
  // The website's firewall helper keeps its token routes (the snapshot and the report).
  const site = await h.token(['content:read'])
  const snap = await h.call('GET', `${P}/firewall/snapshot`, { token: site })
  assert.notEqual(snap.json?.error?.code, 'studio_only', snap.text)
  // A person in the Studio changes it.
  const person = await setFw({ mode: 'monitor', presets: ['ai-training'] })
  assert.equal(person.status, 200, person.text)
  assert.equal(person.json.firewall.mode, 'monitor')
  // Editors' agents do not get the tools either.
  const ed = await h.token(['content:read', 'content:write'])
  const l2 = await h.call('POST', '/mcp?toolsets=all', { token: ed, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!l2.json.result.tools.some((t: any) => ['get_firewall', 'update_firewall', 'test_firewall'].includes(t.name)))
  await reset()
})

test('TES-450: expired bans (IP addresses) are deleted while the firewall module is off', async () => {
  const db = h.app.admin.db
  const past = new Date(Date.now() - 3600_000).toISOString(), future = new Date(Date.now() + 3600_000).toISOString()
  db.prepare("INSERT INTO firewall_bans (scope, ip, reason, auto, created_at, expires_at) VALUES ('*', ?, 'test', 1, ?, ?)").run('198.51.100.7', past, past)
  db.prepare("INSERT INTO firewall_bans (scope, ip, reason, auto, created_at, expires_at) VALUES ('*', ?, 'test', 1, ?, ?)").run('198.51.100.8', past, future)
  setInstanceModules(h.app, { firewall: false })
  const stop = firewall(h.app).start()
  try {
    await h.app.jobs.runNow('firewall-ban-retention')
    const ips = (db.prepare("SELECT ip FROM firewall_bans WHERE scope = '*'").all() as { ip: string }[]).map((r) => r.ip)
    assert.ok(!ips.includes('198.51.100.7'), 'the expired ban is gone')
    assert.ok(ips.includes('198.51.100.8'), 'a ban that has not expired stays')
  } finally {
    stop()
    setInstanceModules(h.app, { firewall: null })
    db.prepare("DELETE FROM firewall_bans WHERE ip LIKE '198.51.100.%'").run()
  }
})
