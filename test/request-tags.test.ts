// TES-361 (clients): request tags (Sanity's `?tag=` and `requestTagPrefix`) and `X-Separe-Client` from the SDK, the
// management client, the Next helpers, the site firewall, the CLI and the Studio. The server side (parsing, recording)
// is tested with the analytics engine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createClient } from '../sdk/index.js'
import { createFetchHelpers } from '../sdk/next/fetch.js'
import { SDK_VERSION, NEXT_CLIENT_NAME } from '../sdk/internal/version.js'
import { requestTag, normalizeTagPrefix, needsPreflight, withClientHeader, DEFAULT_CLIENT_NAME } from '../sdk/internal/http.js'
import { createSiteFirewall } from '../sdk/firewall/site.js'
import { remoteJson, CLI_CLIENT, type Remote } from '../sdk/cli/remote.ts'
import { VERSION } from '../src/version.ts'
import { screenTag, requestTagFor } from '../admin/src/lib/requestTags.ts'

type Call = { url: string; init: any }
function fakeFetch(body: unknown = { result: [], ms: 1, cacheTags: [] }) {
  const calls: Call[] = []
  const fn = async (url: string, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...(url.includes('visibility=public') ? { 'separe-visibility': 'public' } : {}) } }) } // TES-601: a current server echoes the public view
  return { fn, calls }
}
const base = { apiHost: 'https://cms.example.com', projectId: 'a1b2c3d4', dataset: 'production' }
const tagOf = (c: Call) => new URL(c.url).searchParams.get('tag')
const clientOf = (c: Call) => c.init.headers?.['X-Separe-Client']

test('SDK_VERSION follows package.json (scripts/release.mjs bumps both)', () => {
  assert.equal(SDK_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  assert.equal(DEFAULT_CLIENT_NAME, `separe-js/${SDK_VERSION}`)
  assert.equal(NEXT_CLIENT_NAME, `separe-next/${SDK_VERSION}`)
})

test('requestTag: Sanity rules (prefix.tag, tag, prefix alone, null for none) and validation', () => {
  assert.equal(requestTag('website', 'blog.post'), 'website.blog.post')
  assert.equal(requestTag(undefined, 'blog.post'), 'blog.post')
  assert.equal(requestTag('website', undefined), 'website')
  assert.equal(requestTag('website', null), undefined)
  assert.equal(requestTag(undefined, undefined), undefined)
  assert.equal(requestTag(undefined, 'A-z_0.9'), 'A-z_0.9')
  for (const bad of ['a b', 'blog/post', 'ä', 'x'.repeat(76), 'a?b']) assert.throws(() => requestTag(undefined, bad), /not a valid request tag.*Sanity/, bad)
  assert.throws(() => requestTag('p'.repeat(70), 'abcdef'), /not a valid request tag/, 'the whole tag counts against 75')
  assert.equal(normalizeTagPrefix('website..'), 'website', 'trailing dots dropped')
  assert.equal(normalizeTagPrefix(''), undefined)
  assert.throws(() => normalizeTagPrefix('my site'), /requestTagPrefix/)
})

test('createClient: requestTagPrefix is checked up front; clientName must be name/version', () => {
  assert.throws(() => createClient({ ...base, requestTagPrefix: 'bad prefix' }), /requestTagPrefix/)
  assert.throws(() => createClient({ ...base, clientName: 'no-version' }), /clientName/)
  assert.equal(createClient(base).config().clientName, `separe-js/${SDK_VERSION}`)
  assert.equal(createClient({ ...base, requestTagPrefix: 'web.' }).config().requestTagPrefix, 'web')
})

test('every read and write sends ?tag= and X-Separe-Client (server side)', async () => {
  const f = fakeFetch({ result: [], documents: [], releases: [], ms: 1, cacheTags: [], transactionId: 't', results: [] })
  const client = createClient({ ...base, token: 'sk', requestTagPrefix: 'website', fetch: f.fn })
  await client.fetch('*[_type == "post"]', {}, { tag: 'blog.list' })
  await client.fetch('*[_type == "post"]')
  await client.fetch('*[_type == "post"]', {}, { tag: null })
  await client.getDocument('post-1', { tag: 'blog.post' })
  await client.mutate([{ create: { _type: 'post' } }], { tag: 'import' })
  await client.create({ _type: 'post' }, { tag: 'import' })
  await client.action([], { tag: 'publish' })
  await client.releases.getAll({ tag: 'releases' })
  await client.routes.resolve('/x', { tag: 'route' })
  await client.dictionary('en', { tag: 'dict' })
  await client.forms.submit('newsletter', { email: 'a@b.c', topics: ['Events'], consent: true }, { tag: 'contact' })
  assert.deepEqual(f.calls.map(tagOf), ['website.blog.list', 'website', null, 'website.blog.post', 'website.import', 'website.import', 'website.publish', 'website.releases', 'website.route', 'website.dict', 'website.contact'])
  for (const c of f.calls) assert.equal(clientOf(c), `separe-js/${SDK_VERSION}`, c.url)
  // The tag never replaces the query's own parameters.
  const q = new URL(f.calls[0].url)
  assert.equal(q.searchParams.get('query'), '*[_type == "post"]')
  assert.equal(q.searchParams.get('perspective'), 'published')
})

test('a long query falls back to POST and keeps its tag in the query string', async () => {
  const f = fakeFetch()
  const client = createClient({ ...base, fetch: f.fn })
  await client.fetch(`*[_type == "post" && title == "${'x'.repeat(9000)}"]`, {}, { tag: 'big' })
  assert.equal(f.calls[0].init.method, 'POST')
  assert.equal(tagOf(f.calls[0]), 'big')
})

test('an invalid per-call tag rejects before anything is sent', async () => {
  const f = fakeFetch()
  const client = createClient({ ...base, requestTagPrefix: 'website', fetch: f.fn })
  await assert.rejects(client.fetch('*', {}, { tag: 'blog post' }), /not a valid request tag/)
  await assert.rejects(client.releases.getAll({ tag: 'a/b' }), /not a valid request tag/)
  assert.throws(() => client.live.events({ tag: 'bad tag' }), /not a valid request tag/)
  assert.equal(f.calls.length, 0)
})

test('withConfig keeps the prefix and the client name; a custom clientName is sent as is', async () => {
  const f = fakeFetch()
  const client = createClient({ ...base, requestTagPrefix: 'website', clientName: 'my-app/2.1.0', fetch: f.fn }).withConfig({ perspective: 'drafts', token: 't' })
  await client.fetch('*', {}, { tag: 'x' })
  assert.equal(tagOf(f.calls[0]), 'website.x')
  assert.equal(clientOf(f.calls[0]), 'my-app/2.1.0')
})

test('browsers: X-Separe-Client only on requests that need a CORS preflight anyway', () => {
  const simple = { method: 'GET', headers: { Accept: 'application/json' } }
  assert.equal(needsPreflight(simple), false)
  assert.equal(withClientHeader(simple, 'separe-js/1.0.0', true), simple, 'an anonymous read stays a simple request')
  const token = { method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer t' } }
  assert.equal(withClientHeader(token, 'separe-js/1.0.0', true).headers['X-Separe-Client'], 'separe-js/1.0.0')
  const json = { method: 'POST', headers: { 'Content-Type': 'application/json' } }
  assert.equal(needsPreflight(json), true)
  assert.equal(needsPreflight({ method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=x' } }), false)
  assert.equal(needsPreflight({ method: 'DELETE', headers: {} }), true)
  assert.equal(withClientHeader(simple, 'separe-js/1.0.0', false).headers['X-Separe-Client'], 'separe-js/1.0.0', 'servers always send it')
})

test('live events: the prefix applies to the stream tag; the client header is sent', async () => {
  const calls: Call[] = []
  const ac = new AbortController()
  const fetchFn = async (url: string, init: any) => {
    calls.push({ url, init })
    ac.abort()
    return new Response('event: welcome\ndata: {"type":"welcome"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const client = createClient({ ...base, token: 't', requestTagPrefix: 'website', fetch: fetchFn })
  const stream = client.live.events({ tag: 'live', signal: ac.signal })
  for await (const _ of stream) break
  assert.equal(tagOf(calls[0]), 'website.live')
  assert.equal(clientOf(calls[0]), `separe-js/${SDK_VERSION}`)
})

test('separe/next: separeFetch sends requestTag after the prefix, named separe-next; published and draft mode', async () => {
  const f = fakeFetch({ result: 1, ms: 1, cacheTags: [] })
  const client = createClient({ ...base, requestTagPrefix: 'website', fetch: f.fn })
  let enabled = false
  const dm = async () => ({ isEnabled: enabled, enable() {}, disable() {} })
  const { separeFetch } = createFetchHelpers({ client, serverToken: 'read', draftMode: dm })
  await separeFetch({ query: '*[_type == "post"]', requestTag: 'blog.list' })
  enabled = true
  await separeFetch({ query: '*[_type == "post"]', requestTag: 'blog.post' })
  await separeFetch({ query: '*[_type == "post"]' })
  assert.deepEqual(f.calls.map(tagOf), ['website.blog.list', 'website.blog.post', 'website'])
  for (const c of f.calls) assert.equal(clientOf(c), NEXT_CLIENT_NAME)
  assert.equal(client.config().clientName, `separe-js/${SDK_VERSION}`, 'the app\'s own client is not changed')
  // A custom name stays.
  const g = fakeFetch({ result: 1, ms: 1, cacheTags: [] })
  const own = createFetchHelpers({ client: createClient({ ...base, clientName: 'shop/3.0.0', fetch: g.fn }), draftMode: async () => ({ isEnabled: false, enable() {}, disable() {} }) })
  await own.separeFetch({ query: '*' })
  assert.equal(clientOf(g.calls[0]), 'shop/3.0.0')
})

test('site firewall: snapshot and report requests name the SDK', async () => {
  const calls: Call[] = []
  const fw = createSiteFirewall({ apiUrl: base.apiHost, projectId: base.projectId, token: 't', report: false, fetch: (async (url: string, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify({ version: 1, rules: [] }), { status: 200 }) }) as typeof fetch })
  await fw.check(new Request('https://site.example/'))
  assert.equal(calls[0].init.headers['x-separe-client'], `separe-js/${SDK_VERSION}`)
})

test('CLI: every remote request sends X-Separe-Client: separe-cli/<version>', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const r: Remote = { url: 'https://cms.example.com', project: 'p1', token: 't', tokenFrom: '--token', fetch: async (url, init) => { calls.push({ url, init }); return new Response('{}', { status: 200 }) } }
  await remoteJson(r, 'GET', '/v1/projects/p1')
  assert.equal(CLI_CLIENT, `separe-cli/${VERSION}`)
  assert.equal((calls[0].init!.headers as Record<string, string>)['x-separe-client'], CLI_CLIENT)
})

test('Studio: the default tag is the screen (never an id); plugin routes and explicit tags', () => {
  const cases: [string, string][] = [
    ['/admin/p/abc123/production/content/post;post-1', 'studio.desk'],
    ['/admin/p/abc123/production/media', 'studio.media'],
    ['/admin/p/abc123/production/media/image-123', 'studio.media'],
    ['/admin/p/abc123/production/settings/webhooks', 'studio.settings.webhooks'],
    ['/admin/p/abc123/production/settings/traffic/queries/q1', 'studio.settings.traffic'],
    ['/admin/p/abc123/production/translations/status', 'studio.translations.status'],
    ['/admin/p/abc123/production/submissions/contact/sub1', 'studio.submissions'],
    ['/admin/p/abc123/production', 'studio.project'],
    ['/admin/instance/users/u1', 'studio.admin.users'],
    ['/admin/instance', 'studio.admin'],
    ['/admin/organizations/o1/settings/members', 'studio.org.members'],
    ['/admin/organizations/o1/settings', 'studio.org.general'],
    ['/admin/projects', 'studio.projects'],
    ['/admin/login', 'studio.auth'],
    ['/admin/', 'studio'],
    ['/admin/p/abc/production/Some%20Thing', 'studio'],
  ]
  for (const [path, tag] of cases) assert.equal(screenTag(path), tag, path)
  for (const [, tag] of cases) assert.match(tag, /^[A-Za-z0-9._-]{1,75}$/)
  assert.equal(requestTagFor('/plugins/seo/abc/context?id=x'), 'studio.plugin.seo')
  assert.equal(requestTagFor('/plugins/seo/abc/context', 'studio.seo.score'), 'studio.seo.score')
})
