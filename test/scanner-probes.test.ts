// TES-764: scanner traffic. One list of probe paths (sdk/firewall-presets.js PROBE_PATHS) drives the "Secret-file
// probes" firewall preset (block, then ban after a few hits; monitor mode only logs) and the analytics source
// `scanner` (hidden by default in the Studio like the Studio's own traffic).
process.env.SEPARE_TRUSTED_PROXIES = 'loopback' // requests carry their address in X-Forwarded-For
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { PRESETS, PROBE_PATHS, validateRule, compileFirewall, evaluateFirewall } from '../sdk/firewall.js'
import { isProbePath, isStrayPath } from '../src/firewall/classify.ts'
import { sourceOf } from '../src/analytics/dims.ts'
import { firewall } from '../src/firewall/index.ts'
import { analytics } from '../src/analytics/index.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => { analytics(h.app).close(); h.cleanup() })
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const from = (ip: string, ua = BROWSER) => ({ 'x-forwarded-for': ip, 'user-agent': ua })
const setInstance = (body: unknown) => h.call('PATCH', '/v1/instance/firewall', { body, headers: from('198.51.100.1') })
const fw = firewall(h.app)
const reset = async () => {
  assert.equal((await setInstance({ mode: 'off', presets: [], rules: [] })).status, 200)
  for (const b of fw.bans('*')) fw.unban('*', b.ip)
}

test('probe paths: secret files and scripts match; API, media, Studio paths and ordinary pages do not', () => {
  for (const p of ['/.env', '/app/.env', '/.env.production', '/.git/config', '/.git', '/repo/.git/HEAD', '/.aws/credentials', '/.ssh/id_rsa', '/.DS_Store', '/static/.DS_Store',
    '/wp-login.php', '/xmlrpc.php', '/index.php', '/phpinfo', '/phpinfo.php', '/admin/phpinfo', '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', '/lib/vendor/phpunit/x',
    '/cgi-bin/luci', '/wp-admin/setup-config.php', '/blog/wp-admin/', '/wp-content/plugins/x/readme.txt', '/wp-includes/wlwmanifest.xml', '/.htaccess', '/shell.aspx', '/test.jsp']) {
    assert.ok(isProbePath(p), p)
  }
  for (const p of ['/', '/healthz', '/admin/', '/admin/p/x/content', '/v1/projects/p1/documents', `/p/${h.pid}/v1/data/doc/production/.env`, '/images/p1/production/photo.php.jpg',
    '/files/p1/production/report.php', '/v1/auth/login', '/mcp', '/robots.txt', '/favicon.ico', '/environment', '/gitlab', '/php-guide']) {
    assert.ok(!isProbePath(p), p)
  }
  assert.ok(isStrayPath('/random/page') && !isStrayPath('/v1/projects') && !isStrayPath('/images/a/b/c') && !isStrayPath('/admin/x'))
})

test('the preset: valid rules, instance scope only; a rule ban is validated', () => {
  const p = PRESETS['secret-file-probes']
  assert.deepEqual(p.scopes, ['instance'])
  for (const r of p.rules) assert.deepEqual(validateRule(r, 'r'), [])
  assert.deepEqual(p.rules[0].match.path, PROBE_PATHS) // one list
  const bad = (ban: unknown, extra: Record<string, unknown> = {}) => validateRule({ id: 'x', action: 'block', match: { path: ['/x'] }, ban, ...extra }, 'r').map((e) => e.path)
  assert.deepEqual(bad({ hits: 3, windowSeconds: 60, banSeconds: 600 }), [])
  assert.deepEqual(bad({ hits: 0, windowSeconds: 60, banSeconds: 600 }), ['r.ban.hits'])
  assert.deepEqual(bad({ hits: 3, windowSeconds: 1, banSeconds: 10 }), ['r.ban.windowSeconds', 'r.ban.banSeconds'])
  assert.deepEqual(bad({ hits: 3, windowSeconds: 60, banSeconds: 600, x: 1 }), ['r.ban.x'])
  assert.ok(bad({ hits: 3, windowSeconds: 60, banSeconds: 600 }, { action: 'log' }).includes('r.ban'))
  assert.ok(bad({ hits: 3, windowSeconds: 60, banSeconds: 600 }, { layer: 'site' }).includes('r.ban'))
  // The engine reports the ban with the block decision; the caller counts.
  const prog = compileFirewall({ mode: 'enforce', presets: ['secret-file-probes'] }, { scope: 'instance' })
  const d = evaluateFirewall(prog, { method: 'GET', path: '/.env', group: 'other', principal: 'anonymous', ip: '203.0.113.5', ua: 'x' })
  assert.equal(d?.action, 'block'); assert.equal(d?.ruleId, 'secret-file-probes/probes'); assert.deepEqual(d?.ban, { hits: 3, windowSeconds: 300, banSeconds: 3600 })
  assert.equal(evaluateFirewall(prog, { method: 'GET', path: '/v1/projects', group: 'management', principal: 'anonymous', ip: '203.0.113.5', ua: 'x' }), null)
})

test('a project may not turn on the instance preset', async () => {
  const r = await h.call('PATCH', `/v1/projects/${h.pid}/firewall`, { body: { presets: ['secret-file-probes'] }, headers: from('198.51.100.1') })
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'invalid_firewall_settings')
  assert.match(r.json.error.message, /instance level/)
})

test('enforce: probes are blocked, the third bans the address for every anonymous request; signed-in people are never banned', async () => {
  await reset()
  assert.equal((await setInstance({ mode: 'enforce', presets: ['secret-file-probes'] })).status, 200)
  const ip = '203.0.113.40'
  for (const p of ['/.env', '/.git/config']) {
    const r = await h.call('GET', p, { anonymous: true, headers: from(ip) })
    assert.equal(r.status, 403, p); assert.equal(r.json.error.code, 'firewall_blocked')
  }
  assert.equal(fw.bans('*').length, 0, 'two hits do not ban')
  assert.equal((await h.call('GET', '/wp-login.php', { anonymous: true, headers: from(ip) })).status, 403)
  const bans = fw.bans('*')
  assert.equal(bans.length, 1); assert.equal(bans[0].ip, ip); assert.equal(bans[0].auto, true)
  assert.ok(bans[0].until - Date.now() > 3500_000)
  const banned = await h.call('GET', '/healthz', { anonymous: true, headers: from(ip) })
  assert.equal(banned.status, 403); assert.equal(banned.json.error.code, 'firewall_banned')
  assert.equal((await h.call('GET', '/healthz', { anonymous: true, headers: from('203.0.113.41') })).status, 200, 'another address is untouched')
  const ev = fw.events('*', { action: 'ban' })
  assert.ok(ev.some((e) => e.ruleId === 'secret-file-probes/probes' && !e.monitor))
  // A signed-in person probing (an admin trying a URL) is not a scanner: no counting, no ban.
  for (let i = 0; i < 4; i++) await h.call('GET', '/.env', { headers: from('203.0.113.42') })
  assert.ok(!fw.bans('*').some((b) => b.ip === '203.0.113.42'))
  await reset()
})

test('monitor: probes are only logged, and the would-be ban is an event, not a ban', async () => {
  await reset()
  assert.equal((await setInstance({ mode: 'monitor', presets: ['secret-file-probes'] })).status, 200)
  const ip = '203.0.113.50'
  for (let i = 0; i < 3; i++) assert.equal((await h.call('GET', '/.aws/credentials', { anonymous: true, headers: from(ip) })).status, 404)
  assert.equal(fw.bans('*').length, 0)
  const ev = fw.events('*', { action: 'ban' }).filter((e) => e.ip === ip)
  assert.equal(ev.length, 1); assert.equal(ev[0].monitor, true); assert.match(ev[0].reason ?? '', /^monitor: would ban/)
  assert.equal((await h.call('GET', '/healthz', { anonymous: true, headers: from(ip) })).status, 200)
  await reset()
})

test('analytics: probes and stray anonymous 404s are source scanner; API 404s and Separe clients are not', async () => {
  const s = (o: Partial<Parameters<typeof sourceOf>[0]>) => sourceOf({ path: '/x', client: null, origin: null, selfOrigin: false, internal: false, ua: 'x', ...o })
  assert.equal(s({ probe: true, client: 'chrome/131' }), 'scanner')
  assert.equal(s({ anonymous: true, stray: true, client: 'go-http-client/1' }), 'scanner')
  assert.equal(s({ anonymous: true, stray: true, client: 'separe-js/0.145' }), 'server', 'a Separe client is never a scanner')
  assert.equal(s({ anonymous: true, stray: true, origin: 'https://www.example.com', client: 'chrome/131' }), 'website', 'a browser on a website names its origin')
  assert.equal(s({ anonymous: false, stray: true, client: 'curl/8' }), 'server', 'signed-in callers are not scanners')
  assert.equal(s({ anonymous: true, client: 'curl/8' }), 'server', 'an API path that does not exist stays a server error')
  assert.equal(s({ internal: true, probe: true }), 'plugin')

  const col = analytics(h.app)
  col.flush()
  await h.call('GET', '/.env', { anonymous: true, headers: from('203.0.113.60', 'zgrab/0.x') })
  await h.call('GET', '/some/old-page', { anonymous: true, headers: from('203.0.113.60', 'Go-http-client/1.1') })
  await h.call('GET', '/v1/projects/nope/whatever', { anonymous: true, headers: from('203.0.113.60', 'curl/8.7.1') })
  col.flush()
  const rows = (await h.call('GET', '/v1/instance/analytics/requests?range=1h&pageSize=50')).json.items as { path: string; source: string; status: number }[]
  const src = (p: string) => rows.find((r) => r.path === p)?.source
  assert.equal(src('/.env'), 'scanner')
  assert.equal(src('/some/old-page'), 'scanner')
  assert.equal(src('/v1/projects/nope/whatever'), 'server')
  // Hidden like the Studio: not.source=scanner leaves them out of the errors.
  const errs = (await h.call('GET', '/v1/instance/analytics/requests?range=1h&pageSize=50&status=4xx&not.source=studio,scanner')).json.items as { path: string }[]
  assert.ok(!errs.some((r) => r.path === '/.env' || r.path === '/some/old-page'))
  assert.ok(errs.some((r) => r.path === '/v1/projects/nope/whatever'))
  // The label agents and exports read.
  const ex = (await h.call('GET', '/v1/instance/analytics/explore?range=1h&groupBy=source&metrics=requests')).json
  assert.ok(JSON.stringify(ex).includes('Scanners and probes'))
})

test('non-admins cannot read or change the instance firewall (the preset is instance-only)', async () => {
  const m = await h.member('editor@scan.test', 'editor')
  const r = await h.call('PATCH', '/v1/instance/firewall', { body: { presets: ['secret-file-probes'] }, cookie: m.cookie, csrf: m.csrf, headers: from('198.51.100.9') })
  assert.equal(r.status, 403)
  assert.equal((await h.call('GET', '/v1/instance/firewall', { anonymous: true })).status, 401)
})
