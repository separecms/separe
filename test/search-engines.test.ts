// TES-765: the administration never enters a search index. X-Robots-Tag per kind of path (the administration always,
// public files noindex, images, thumbs and share cards only with "Hide media from search engines"), a robots.txt
// derived from the route groups that always lets link preview crawlers fetch the media and the share cards, routes
// that keep their own stricter header, the setting over HTTP and MCP, and the denial for everyone but instance admins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { mergeRobotsTag, robotsTagFor, robotsTxt, SEARCH_ENGINES_KEY } from '../src/server/search-engines.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const set = (body: unknown) => h.call('PATCH', '/v1/instance/search-engines', { body })
const reset = async () => assert.equal((await set({ hideMedia: false })).status, 200)

/** May a crawler fetch `path` under this robots.txt? Both readings: the longest rule wins (Allow on a tie), and the first
 *  matching rule wins (older crawlers). They must agree. */
function allowed(txt: string, path: string): boolean {
  const rules = txt.split('\n').map((l) => /^(Allow|Disallow):\s*(.*)$/.exec(l)).filter((m) => m !== null).map((m) => ({ allow: m![1] === 'Allow', p: m![2] }))
    .filter((r) => r.p !== '' && path.startsWith(r.p))
  const first = rules[0]?.allow ?? true
  const longest = rules.sort((a, b) => b.p.length - a.p.length || Number(b.allow) - Number(a.allow))[0]?.allow ?? true
  assert.equal(first, longest, `${path}: the two readings of robots.txt agree`)
  return longest
}
const MEDIA = ['/images/p1/production/a-1600x900.jpg', '/thumbs/p1/production/a.webp', '/plugins/seo/p1/card/production/hello.jpg', '/plugins/og/p1/card/production/hello.jpg']
const FILES = ['/files/p1/production/brochure.pdf']
const OTHER_PUBLIC = ['/plugins/seo/p1/sitemap.xml', '/preview/tok', '/llms.txt']
const ADMINISTRATION = ['/admin/', '/admin/login', '/admin/setup', '/v1/projects/p1', '/v1/auth/login', '/v1/auth/setup', '/oauth/authorize',
  '/.well-known/oauth-authorization-server', '/mcp', '/p/p1/v1/data/query/production', '/files/private/p1/production/a.pdf']

test('robots.txt allows every public path and disallows the administration; never "Disallow: /"', () => {
  const txt = robotsTxt()
  for (const p of [...MEDIA, ...FILES, ...OTHER_PUBLIC]) assert.equal(allowed(txt, p), true, `${p} stays fetchable (link previews)`)
  for (const p of ADMINISTRATION) assert.equal(allowed(txt, p), false, `${p} is disallowed`)
  assert.doesNotMatch(txt, /^Disallow: \/$/m)
  assert.doesNotMatch(txt, /^Disallow: \/v1\/auth\/$/m, 'no prefix that another disallowed prefix covers')
})

test('the header per kind of path, in both modes', () => {
  for (const hideMedia of [false, true]) {
    const s = { hideMedia }
    for (const p of ADMINISTRATION) assert.equal(robotsTagFor(s, p), 'noindex, nofollow', p)
    for (const p of FILES) assert.equal(robotsTagFor(s, p), 'noindex', p)
    for (const p of OTHER_PUBLIC) assert.equal(robotsTagFor(s, p), 'noindex, nofollow', p)
    for (const p of MEDIA) assert.equal(robotsTagFor(s, p), hideMedia ? 'noindex' : null, p)
  }
  assert.equal(robotsTagFor({ hideMedia: false }, '/mcpx'), 'noindex, nofollow', 'not the administration, not media either')
  assert.equal(mergeRobotsTag('noindex', 'noindex, nofollow'), 'noindex, nofollow')
  assert.equal(mergeRobotsTag('noindex, nofollow, noarchive', 'noindex, nofollow'), 'noindex, nofollow, noarchive')
  assert.equal(mergeRobotsTag(null, 'noindex, nofollow'), 'noindex, nofollow')
})

test('over HTTP: every administration route group answers noindex, nofollow; media none; files noindex; robots.txt on every host', async () => {
  const admin: [string, string, { anonymous?: boolean }][] = [
    ['Studio', '/admin/', { anonymous: true }],
    ['API', `/v1/projects/${h.pid}`, {}],
    ['content API', `/p/${h.pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`, { anonymous: true }],
    ['MCP', '/mcp', { anonymous: true }],
    ['OAuth', '/.well-known/oauth-authorization-server', { anonymous: true }],
    ['sign-in', '/v1/auth/me', { anonymous: true }],
    ['private files', `/files/private/${h.pid}/production/x.pdf`, { anonymous: true }],
  ]
  for (const [name, path, o] of admin) {
    const r = await h.call('GET', path, o)
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', `${name} ${path} (${r.status})`)
  }
  for (const path of ['/healthz', '/no/such/page']) assert.equal((await h.call('GET', path, { anonymous: true })).headers.get('x-robots-tag'), 'noindex, nofollow', path)
  assert.equal((await h.call('GET', `/images/${h.pid}/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), null)
  assert.equal((await h.call('GET', `/plugins/seo/${h.pid}/card/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), null)
  assert.equal((await h.call('GET', `/files/${h.pid}/production/x.pdf`, { anonymous: true })).headers.get('x-robots-tag'), 'noindex')
  const robots = await h.call('GET', '/robots.txt', { anonymous: true })
  assert.equal(robots.status, 200)
  assert.match(robots.headers.get('content-type') ?? '', /^text\/plain/)
  assert.equal(robots.text, robotsTxt())
  assert.equal((await h.call('HEAD', '/robots.txt', { anonymous: true })).status, 200)
  // On a media host or a project host too: answered before the host checks.
  assert.equal((await h.call('GET', 'http://media.example.test/robots.txt', { anonymous: true })).text, robots.text)
})

test('Hide media from search engines: images, thumbs and share cards get noindex and stay crawlable; a dry run changes nothing', async () => {
  const dry = await set({ hideMedia: true, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true); assert.equal(dry.json.paths.media.header, 'noindex')
  assert.equal((await h.call('GET', `/images/${h.pid}/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), null, 'a dry run changes nothing')
  const r = await set({ hideMedia: true })
  assert.deepEqual(r.json.settings, { hideMedia: true })
  assert.equal(h.app.admin.settings.get<{ hideMedia: boolean }>(SEARCH_ENGINES_KEY)?.hideMedia, true)
  assert.equal((await h.call('GET', `/images/${h.pid}/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), 'noindex')
  assert.equal((await h.call('GET', `/plugins/seo/${h.pid}/card/production/missing.jpg`, { anonymous: true })).headers.get('x-robots-tag'), 'noindex')
  assert.equal((await h.call('GET', '/robots.txt', { anonymous: true })).text, robotsTxt(), 'robots.txt is the same in both modes')
  // The activity log names the change.
  const act = await h.call('GET', '/v1/instance/activity?action=instance.search_engines_updated')
  assert.ok(JSON.stringify(act.json).includes('instance.search_engines_updated'), act.text.slice(0, 300))
  await reset()
  assert.equal(h.app.admin.settings.get(SEARCH_ENGINES_KEY) ?? null, null, 'the default is not stored')
})

test('validation: unknown fields and non-booleans are 422 invalid_search_engine_settings with a hint', async () => {
  for (const body of [{ noindex: false }, { hideMedia: 'yes' }, [1]]) {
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
  assert.deepEqual(got.settings, { hideMedia: false })
  assert.equal(got.robotsTxt, robotsTxt())
  assert.equal(got.paths.administration.header, 'noindex, nofollow')
  const dry = await tool('update_settings', { scope: 'instance', section: 'searchEngines', value: { hideMedia: true }, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(h.app.admin.settings.get(SEARCH_ENGINES_KEY) ?? null, null)
  await tool('update_settings', { scope: 'instance', section: 'searchEngines', value: { hideMedia: true } })
  assert.equal(h.app.admin.settings.get<{ hideMedia: boolean }>(SEARCH_ENGINES_KEY)?.hideMedia, true)
  await reset()
})

test('only instance admins read or change the setting', async () => {
  const m = await h.member('admin@se.test', 'admin')
  for (const [method, body] of [['GET', undefined], ['PATCH', { hideMedia: true }]] as const) {
    assert.equal((await h.call(method, '/v1/instance/search-engines', { anonymous: true, body })).status, 401, `${method} anonymous`)
    assert.equal((await h.call(method, '/v1/instance/search-engines', { cookie: m.cookie, csrf: m.csrf, body })).status, 403, `${method} project admin`)
    assert.equal((await h.call(method, '/v1/instance/search-engines', { token: await h.token(['admin']), body })).status, 403, `${method} project token`)
  }
  assert.equal(h.app.admin.settings.get(SEARCH_ENGINES_KEY) ?? null, null)
})
