// TES-765: the server stays out of search engines. X-Robots-Tag on every route group, /robots.txt in each mode, the
// media exception, routes that keep their own stricter header, the setting over HTTP and MCP, the Health check, and
// the denial for everyone but instance admins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { mergeRobotsTag, robotsTagFor, robotsTxt, SEARCH_ENGINES_KEY } from '../src/server/search-engines.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { describeCheck } from '../src/setup/doctor-checks.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const set = (body: unknown) => h.call('PATCH', '/v1/instance/search-engines', { body })
const reset = async () => assert.equal((await set({ noindex: true, indexMedia: false })).status, 200)

test('robots.txt and the header for each setting', () => {
  assert.equal(robotsTxt({ noindex: true, indexMedia: false }), 'User-agent: *\nDisallow: /\n')
  assert.equal(robotsTxt({ noindex: true, indexMedia: true }), 'User-agent: *\nAllow: /images/\nAllow: /thumbs/\nAllow: /files/\nDisallow: /files/private/\nDisallow: /\n')
  assert.equal(robotsTxt({ noindex: false, indexMedia: false }), 'User-agent: *\nDisallow:\n')
  assert.equal(robotsTagFor({ noindex: true, indexMedia: true }, '/images/p1/production/a.jpg'), null)
  assert.equal(robotsTagFor({ noindex: true, indexMedia: true }, '/files/private/p1/production/a.pdf'), 'noindex, nofollow')
  assert.equal(robotsTagFor({ noindex: true, indexMedia: true }, '/admin/'), 'noindex, nofollow')
  assert.equal(robotsTagFor({ noindex: false, indexMedia: false }, '/admin/'), null)
  assert.equal(mergeRobotsTag('noindex', 'noindex, nofollow'), 'noindex, nofollow')
  assert.equal(mergeRobotsTag('noindex, nofollow, noarchive', 'noindex, nofollow'), 'noindex, nofollow, noarchive')
  assert.equal(mergeRobotsTag(null, 'noindex, nofollow'), 'noindex, nofollow')
})

test('by default every route group answers X-Robots-Tag: noindex, nofollow, and robots.txt disallows everything', async () => {
  const paths: [string, string, { anonymous?: boolean }][] = [
    ['Studio', '/admin/', { anonymous: true }],
    ['API', `/v1/projects/${h.pid}`, {}],
    ['content API', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`, { anonymous: true }],
    ['MCP', '/mcp', { anonymous: true }],
    ['OAuth', '/.well-known/oauth-authorization-server', { anonymous: true }],
    ['sign-in', '/v1/auth/me', { anonymous: true }],
    ['assets', `/images/${h.pid}/production/missing.jpg`, { anonymous: true }],
    ['health', '/healthz', { anonymous: true }],
    ['unknown path (404)', '/no/such/page', { anonymous: true }],
  ]
  for (const [name, path, o] of paths) {
    const r = await h.call('GET', path, o)
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', `${name} ${path} (${r.status})`)
  }
  const robots = await h.call('GET', '/robots.txt', { anonymous: true })
  assert.equal(robots.status, 200)
  assert.match(robots.headers.get('content-type') ?? '', /^text\/plain/)
  assert.equal(robots.text, 'User-agent: *\nDisallow: /\n')
  assert.equal((await h.call('HEAD', '/robots.txt', { anonymous: true })).status, 200)
  // On a media host or a project host too: answered before the host checks.
  assert.equal((await h.call('GET', 'http://media.example.test/robots.txt', { anonymous: true })).text, 'User-agent: *\nDisallow: /\n')
})

test('the media exception: robots.txt allows the public asset paths, which lose the header; everything else keeps it', async () => {
  const r = await set({ indexMedia: true })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.settings, { noindex: true, indexMedia: true })
  assert.match((await h.call('GET', '/robots.txt', { anonymous: true })).text, /Allow: \/images\/\n.*Disallow: \/files\/private\/\nDisallow: \/\n$/s)
  assert.equal((await h.call('GET', `/images/${h.pid}/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), null)
  assert.equal((await h.call('GET', `/files/private/${h.pid}/production/x.pdf`, { anonymous: true })).headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal((await h.call('GET', '/admin/', { anonymous: true })).headers.get('x-robots-tag'), 'noindex, nofollow')
  await reset()
})

test('indexing allowed: no header, robots.txt allows everything, the Health check warns; routes keep their own noindex', async () => {
  const dry = await set({ noindex: false, dryRun: true })
  assert.equal(dry.json.dryRun, true); assert.equal(dry.json.robotsTxt, 'User-agent: *\nDisallow:\n')
  assert.equal((await h.call('GET', '/admin/', { anonymous: true })).headers.get('x-robots-tag'), 'noindex, nofollow', 'a dry run changes nothing')
  assert.equal((await set({ noindex: false })).status, 200)
  assert.equal(h.app.admin.settings.get<{ noindex: boolean }>(SEARCH_ENGINES_KEY)?.noindex, false)
  assert.equal((await h.call('GET', '/admin/', { anonymous: true })).headers.get('x-robots-tag'), null)
  assert.equal((await h.call('GET', '/robots.txt', { anonymous: true })).text, 'User-agent: *\nDisallow:\n')
  const report = await runDoctor({ app: h.app, where: 'server', offline: true, only: ['search_engines'] })
  const c = report.checks.find((x: { id: string }) => x.id === 'search_engines')!
  assert.equal(c.status, 'warn')
  const d = describeCheck(c)
  assert.equal(d.area, 'security'); assert.ok(d.why); assert.equal(d.docs, 'docs/self-hosting/security.md#search-engines')
  assert.equal((d as { screen?: { path: string } }).screen?.path, '/instance/search-engines')
  // The activity log names the change.
  const act = await h.call('GET', '/v1/instance/activity?action=instance.search_engines_updated')
  assert.ok(JSON.stringify(act.json).includes('instance.search_engines_updated'), act.text.slice(0, 300))
  await reset()
  const ok = (await runDoctor({ app: h.app, where: 'server', offline: true, only: ['search_engines'] })).checks.find((x: { id: string }) => x.id === 'search_engines')!
  assert.equal(ok.status, 'ok')
})

test('validation: unknown fields and non-booleans are 422 invalid_search_engine_settings with a hint', async () => {
  for (const body of [{ index: true }, { noindex: 'yes' }, [1]]) {
    const r = await set(body)
    assert.equal(r.status, 422, r.text)
    assert.equal(r.json.error.code, 'invalid_search_engine_settings'); assert.ok(r.json.error.hint)
  }
})

test('MCP: get_settings / update_settings { scope: instance, section: searchEngines }', async () => {
  // The instance admin's personal agent token reaches the instance settings.
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'se agent' } })).json.secret as string
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
    assert.ok(r.result && !r.result.isError, JSON.stringify(r).slice(0, 400))
    return JSON.parse(r.result.content[0].text)
  }
  const got = await tool('get_settings', { scope: 'instance', section: 'searchEngines' })
  assert.deepEqual(got.settings, { noindex: true, indexMedia: false })
  assert.equal(got.robotsTxt, 'User-agent: *\nDisallow: /\n')
  const dry = await tool('update_settings', { scope: 'instance', section: 'searchEngines', value: { indexMedia: true }, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.notEqual(h.app.admin.settings.get<{ indexMedia: boolean }>(SEARCH_ENGINES_KEY)?.indexMedia, true)
  await tool('update_settings', { scope: 'instance', section: 'searchEngines', value: { indexMedia: true } })
  assert.equal(h.app.admin.settings.get<{ indexMedia: boolean }>(SEARCH_ENGINES_KEY)?.indexMedia, true)
  await reset()
})

test('only instance admins read or change the setting', async () => {
  const m = await h.member('admin@se.test', 'admin')
  for (const [method, body] of [['GET', undefined], ['PATCH', { noindex: false }]] as const) {
    assert.equal((await h.call(method, '/v1/instance/search-engines', { anonymous: true, body })).status, 401, `${method} anonymous`)
    assert.equal((await h.call(method, '/v1/instance/search-engines', { cookie: m.cookie, csrf: m.csrf, body })).status, 403, `${method} project admin`)
    assert.equal((await h.call(method, '/v1/instance/search-engines', { token: await h.token(['admin']), body })).status, 403, `${method} project token`)
  }
  assert.notEqual(h.app.admin.settings.get<{ noindex: boolean }>(SEARCH_ENGINES_KEY)?.noindex, false)
})
