// 0.99 (TES-557): the feeds module. RSS 2.0, Atom 1.0 and JSON Feed 1.1 of the site, of a type (under its archive
// path), of a taxonomy term and of an author, per site and language; opt-in per type (settings or options.feed);
// options.feed: false locks a type off and private types never get a feed; the memo, ETag, Last-Modified and 304;
// private datasets need a token; the website path lookup; autodiscovery; served from Separe; WebSub pings.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { setInstanceModules } from '../src/modules.ts'
import { renderRss, renderAtom, renderJson, rfc822, stripInvalidXml, type FeedModel } from '../src/feeds/render.ts'
import { normalizeFeedSettings } from '../src/feeds/config.ts'
import { feeds } from '../src/feeds/service.ts'
import { websub } from '../src/feeds/websub.ts'

// ---------------------------------------------------------------- pure

const model = (over: Partial<FeedModel> = {}): FeedModel => ({
  id: 'urn:separe:p:feed:main:en:site', title: 'Tom & Jerry <News>', description: 'All "the" news', homeUrl: 'https://e.test/',
  self: { rss: 'https://e.test/feed.xml', atom: 'https://e.test/feed.atom', json: 'https://e.test/feed.json' }, language: 'en-US',
  updated: '2026-11-02T10:00:00.000Z', hub: 'https://hub.test/', ttl: 1, generator: { name: 'Separe', version: '0.98.0', uri: 'https://separe.dev' },
  items: [{ id: 'urn:separe:p:a', url: 'https://e.test/blog/a?x=1&y=2', title: 'A \u0001bad￾ title ]]>', summary: 'One < two', contentHtml: '<p>Hi &amp; bye</p>',
    published: '2026-11-01T09:00:00.000Z', modified: '2026-11-02T10:00:00.000Z', authors: [{ name: 'Ann', url: 'https://e.test/authors/ann' }], categories: [{ label: 'Next.js', url: 'https://e.test/topics/next' }],
    image: { url: 'https://cms.test/images/x.jpg', type: 'image/jpeg', length: 1234, width: 800, height: 600, alt: 'A cat' } }],
  ...over,
})

test('RSS 2.0: escaped text, invalid XML characters removed, RFC 822 dates, self and hub links, content:encoded, media:content', () => {
  const xml = renderRss(model())
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rss version="2.0"/)
  assert.match(xml, /<title>Tom &amp; Jerry &lt;News&gt;<\/title>/)
  assert.match(xml, /<atom:link href="https:\/\/e.test\/feed.xml" rel="self" type="application\/rss\+xml"\/>/)
  assert.match(xml, /<atom:link href="https:\/\/hub.test\/" rel="hub"\/>/)
  assert.match(xml, /<lastBuildDate>Mon, 02 Nov 2026 10:00:00 GMT<\/lastBuildDate>/)
  assert.match(xml, /<language>en-US<\/language>/)
  assert.match(xml, /<ttl>1<\/ttl>/)
  assert.match(xml, /<link>https:\/\/e.test\/blog\/a\?x=1&amp;y=2<\/link>/)
  assert.match(xml, /<guid isPermaLink="false">urn:separe:p:a<\/guid>/)
  assert.match(xml, /<title>A bad title ]]&gt;<\/title>/, 'control characters and U+FFFE are gone, ]]> is harmless as text')
  assert.match(xml, /<content:encoded>&lt;p&gt;Hi &amp;amp; bye&lt;\/p&gt;<\/content:encoded>/)
  assert.match(xml, /<dc:creator>Ann<\/dc:creator>/)
  assert.match(xml, /<category domain="https:\/\/e.test\/topics\/next">Next.js<\/category>/)
  assert.match(xml, /<media:content url="https:\/\/cms.test\/images\/x.jpg" medium="image" type="image\/jpeg" fileSize="1234" width="800" height="600"><media:description type="plain">A cat<\/media:description><\/media:content>/)
  assert.match(xml, /xmlns:media="http:\/\/search.yahoo.com\/mrss\/"/)
  assert.doesNotMatch(xml, /^\s+$/m, 'no blank lines')
  assert.equal(rfc822('2026-01-05T03:04:05Z'), 'Mon, 05 Jan 2026 03:04:05 GMT')
  assert.equal(stripInvalidXml('a\uD800b😀c'), 'ab😀c', 'lone surrogates go, pairs stay')
})

test('Atom 1.0 and JSON Feed 1.1: ids, links, dates, authors, categories; a summary feed has content_text', () => {
  const atom = renderAtom(model())
  assert.match(atom, /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom" xml:lang="en-US">/)
  assert.match(atom, /<id>urn:separe:p:feed:main:en:site<\/id>/)
  assert.match(atom, /<link rel="self" type="application\/atom\+xml" href="https:\/\/e.test\/feed.atom"\/>/)
  assert.match(atom, /<link rel="hub" href="https:\/\/hub.test\/"\/>/)
  assert.match(atom, /<updated>2026-11-02T10:00:00Z<\/updated>/)
  assert.match(atom, /<author><name>Tom &amp; Jerry &lt;News&gt;<\/name>/, 'the feed has an author (entries without one inherit it)')
  assert.match(atom, /<published>2026-11-01T09:00:00Z<\/published>/)
  assert.match(atom, /<summary type="html">One &amp;lt; two<\/summary>/)
  assert.match(atom, /<content type="html">&lt;p&gt;Hi &amp;amp; bye&lt;\/p&gt;<\/content>/)
  assert.match(atom, /<category term="Next.js" scheme="https:\/\/e.test\/topics\/next"\/>/)
  const json = JSON.parse(renderJson(model()))
  assert.equal(json.version, 'https://jsonfeed.org/version/1.1')
  assert.equal(json.feed_url, 'https://e.test/feed.json')
  assert.deepEqual(json.hubs, [{ type: 'WebSub', url: 'https://hub.test/' }])
  assert.equal(json.items[0].content_html, '<p>Hi &amp; bye</p>')
  assert.equal(json.items[0].date_published, '2026-11-01T09:00:00Z')
  assert.deepEqual(json.items[0].tags, ['Next.js'])
  assert.equal(json.items[0].title, 'A bad title ]]>')
  const summary = JSON.parse(renderJson(model({ hub: null, items: [{ ...model().items[0], contentHtml: undefined }] })))
  assert.equal(summary.items[0].content_text, 'One < two')
  assert.equal(summary.hubs, undefined)
})

test('settings: the stored shape is checked (400 invalid_feed_settings)', () => {
  assert.equal(normalizeFeedSettings({}), null)
  assert.deepEqual(normalizeFeedSettings({ types: { post: { enabled: true, limit: 50 } }, formats: ['json', 'rss'], hub: 'https://hub.test' }), { formats: ['rss', 'json'], hub: 'https://hub.test/', types: { post: { enabled: true, limit: 50 } } })
  for (const bad of [{ limit: 0 }, { limit: 101 }, { formats: [] }, { formats: ['xml'] }, { hub: 'ftp://x' }, { hub: 'https://u:p@hub.test' }, { servedFrom: 'cdn' }, { types: { post: { colour: 1 } } }, { sites: [{ enabled: true }] }, { nope: 1 }]) {
    assert.throws(() => normalizeFeedSettings(bad), (e: any) => e.code === 'invalid_feed_settings' && !!e.hint, JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-feeds-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
let readToken = ''
let editorToken = ''
type Res = { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, opts: { body?: unknown; raw?: Uint8Array; token?: string | null; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: (opts.raw as BodyInit | undefined) ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text, headers: res.headers }
}
const F = (ds = 'production') => `/p/${pid}/v1/feeds/${ds}`
const anon = (path: string, headers?: Record<string, string>) => call('GET', path, { token: null, headers })
const act = (actions: unknown[], ds = 'production') => call('POST', `/p/${pid}/v1/data/actions/${ds}`, { body: { actions } })
const publish = (id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
const settings = (body: unknown, token?: string) => call('PATCH', `/v1/projects/${pid}/feeds`, { body, ...(token ? { token } : {}) })
const items = (xml: string) => [...xml.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0])
const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'g'))].map((m) => m[1].replace(/&amp;/g, '&'))
let assetId = ''

const SCHEMA = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'website', type: 'url' }] },
  { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [] },
  { name: 'post', type: 'document', perDocumentVisibility: true, featuredImage: 'mainImage', options: { dates: { published: 'publishedAt', updated: 'updatedAt' } }, fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' }, { name: 'updatedAt', type: 'datetime' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] }, { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }] }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'excerpt', type: 'text', localized: true }, { name: 'mainImage', type: 'image', fields: [{ name: 'alt', type: 'string' }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', name: 'figure' }] },
  ] },
  { name: 'memo', type: 'document', options: { feed: false }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'loose', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
] }

test('setup: English and German (prefix) on main.test, 30 posts, authors and a topic tree', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Feeds' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(deploy.status, 200, deploy.text)
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }, { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', enabled: true }],
    defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}', archive: true }, author: { pattern: '/authors/{slug}' }, topic: { pattern: '/topics/{slug}' }, memo: { pattern: '/memos/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, i18n.text)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }] } })).status, 200)
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#3366ff' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=blue.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  assetId = up.json.document._id
  const docs = [
    ...publish('ann', { _type: 'author', name: 'Ann Writer', slug: { current: 'ann' }, website: 'https://ann.example' }),
    ...publish('bob', { _type: 'author', name: 'Bob', slug: { current: 'bob' } }),
    ...publish('tech', { _type: 'topic', title: 'Technology', slug: { current: 'tech' } }),
    ...publish('web', { _type: 'topic', title: 'Web', slug: { current: 'web' }, parent: { _type: 'reference', _ref: 'tech' } }),
    ...publish('memo1', { _type: 'memo', title: 'Memo', slug: { current: 'memo' } }),
    ...Array.from({ length: 30 }, (_, i) => publish(`p${i}`, {
      _type: 'post', title: i % 2 ? { en: `Post ${i}` } : { en: `Post ${i}`, de: `Beitrag ${i}` }, slug: { current: `post-${i}` },
      publishedAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), author: { _type: 'reference', _ref: i % 3 ? 'ann' : 'bob' },
      topics: i < 5 ? [{ _type: 'reference', _key: 't', _ref: 'web' }] : [], tags: ['news'], excerpt: { en: `Excerpt ${i}`, de: `Auszug ${i}` },
      ...(i === 29 ? { mainImage: { _type: 'image', asset: { _type: 'reference', _ref: assetId }, alt: 'Blue' } } : {}),
      body: [
        { _type: 'block', _key: 'b1', style: 'normal', markDefs: [{ _key: 'l1', _type: 'link', href: '/about' }, { _key: 'l2', _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'p0', _weak: true } }, { _key: 'l3', _type: 'link', href: 'javascript:alert(1)' }],
          children: [{ _type: 'span', _key: 's1', text: 'Read ', marks: [] }, { _type: 'span', _key: 's2', text: 'about', marks: ['l1'] }, { _type: 'span', _key: 's3', text: ' and the first post', marks: ['l2'] }, { _type: 'span', _key: 's4', text: ' x', marks: ['l3'] }, { _type: 'span', _key: 's5', text: ' <b>', marks: [] }] },
        { _type: 'figure', _key: 'f1', asset: { _type: 'reference', _ref: assetId } },
      ],
    })).flat(),
    // A private post (per-document visibility) never appears.
    ...publish('hidden', { _type: 'post', title: { en: 'Hidden' }, slug: { current: 'hidden' }, publishedAt: '2027-01-01T00:00:00Z', _visibility: 'private' }),
  ]
  const r = await act(docs)
  assert.equal(r.status, 200, r.text)
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write'] }).secret
})

test('module off: every feed route answers 404 module_disabled', async () => {
  for (const path of [`${F()}`, `${F()}/feed.xml`, `${F()}/feed?path=/feed.xml`]) {
    const r = await anon(path)
    assert.equal(r.status, 404, path)
    assert.equal(r.json.error.code, 'module_disabled')
    assert.ok(r.json.error.hint)
  }
  assert.equal((await call('GET', `/v1/projects/${pid}/feeds`)).json.error.code, 'module_disabled')
  setInstanceModules(app, { feeds: true })
})

test('opt-in: no type has a feed until it is switched on; locked, private and unrouted types are refused', async () => {
  const v = (await call('GET', `/v1/projects/${pid}/feeds`)).json
  const t = Object.fromEntries(v.types.map((x: any) => [x.type, x]))
  assert.equal(t.post.enabled, false)
  assert.equal(t.post.source, 'default')
  assert.equal(t.memo.unavailable, 'locked')
  assert.equal(t.secret.unavailable, 'private')
  assert.equal(t.loose.unavailable, 'no_urls')
  assert.ok(t.memo.reason && t.secret.reason)
  assert.equal(t.post.fields.content, 'body')
  assert.deepEqual(t.post.fields.authors, ['author'])
  assert.deepEqual(t.post.fields.categories, ['topics', 'tags'])
  assert.equal(t.post.fields.image, 'mainImage')
  assert.equal(t.post.fields.published, 'publishedAt')
  const none = await anon(`${F()}/feed.xml?site=main`)
  assert.equal(none.status, 404)
  assert.equal(none.json.error.code, 'feed_not_found')
  assert.match(none.json.error.hint, /Settings › Feeds/)
  for (const [type, code] of [['memo', 'feed_locked'], ['secret', 'feed_private_type'], ['loose', 'feed_no_urls']]) {
    const r = await settings({ types: { [type]: { enabled: true } } })
    assert.equal(r.status, 409, type)
    assert.equal(r.json.error.code, code)
    assert.ok(r.json.error.hint)
  }
  assert.equal((await settings({ types: { nope: { enabled: true } } })).json.error.code, 'invalid_feed_settings')
  assert.equal((await settings({ types: { post: { limit: 500 } } })).status, 400)
  assert.equal((await settings({ types: { post: { enabled: true } } }, editorToken)).status, 403, 'admins only')
  assert.equal((await call('GET', `/v1/projects/${pid}/feeds`, { token: null })).status, 401)
  const dry = await settings({ types: { post: { enabled: true } }, dryRun: true })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.types.find((x: any) => x.type === 'post').enabled, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/feeds`)).json.types.find((x: any) => x.type === 'post').enabled, false, 'a dry run saves nothing')
  const on = await settings({ types: { post: { enabled: true } } })
  assert.equal(on.status, 200, on.text)
  assert.equal(on.json.types.find((x: any) => x.type === 'post').source, 'settings')
  assert.deepEqual(on.json.sites[0].feeds.map((f: any) => f.urls.rss.url), ['https://main.test/feed.xml', 'https://main.test/blog/feed.xml', 'https://main.test/de/feed.xml', 'https://main.test/de/blog/feed.xml'])
})

test('the site feed: 20 newest published items in the language, never private documents or other languages\' rows', async () => {
  const r = await anon(`${F()}/feed.xml?site=main`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('content-type'), 'application/rss+xml; charset=utf-8')
  const list = items(r.text)
  assert.equal(list.length, 20)
  assert.deepEqual(tag(r.text, 'link').slice(1, 4), ['https://main.test/blog/post-29', 'https://main.test/blog/post-28', 'https://main.test/blog/post-27'], 'newest published first')
  assert.doesNotMatch(r.text, /Hidden/)
  assert.match(r.text, /<atom:link href="https:\/\/main.test\/feed.xml" rel="self"/)
  assert.match(r.text, /<guid isPermaLink="false">urn:separe:[^:]+:p29:en<\/guid>/)
  assert.match(list[0], /<pubDate>Fri, 30 Jan 2026 00:00:00 GMT<\/pubDate>/)
  assert.match(list[0], /<description>Excerpt 29<\/description>/)
  assert.match(list[0], /<dc:creator>Ann Writer<\/dc:creator>/)
  assert.match(list[0], /<category>news<\/category>/)
  assert.match(list[0], new RegExp(`<media:content url="http://cms.test/[^"]+" medium="image" type="image/png" fileSize="\\d+" width="2000" height="1000"><media:description type="plain">Blue`))
  assert.doesNotMatch(r.text, /content:encoded>/, 'summary only by default')
  // German: only the posts that exist in German (even numbers), no fallback rows.
  const de = await anon(`${F()}/feed.xml?site=main&lang=de`)
  assert.equal(items(de.text).length, 15)
  assert.match(de.text, /<language>de-DE<\/language>/)
  assert.ok(tag(de.text, 'title').slice(1).every((x) => x.startsWith('Beitrag')))
  assert.match(de.text, /<atom:link href="https:\/\/main.test\/de\/feed.xml" rel="self"/)
})

test('cached: ETag and If-None-Match, Last-Modified and If-Modified-Since, public Cache-Control and tags; one render per change', async () => {
  const before = feeds(app).memo.stats()
  const r = await anon(`${F()}/feed.atom?site=main`)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/atom+xml; charset=utf-8')
  assert.equal(r.headers.get('cache-control')?.startsWith('public'), true)
  assert.match(r.headers.get('cache-tag') ?? '', new RegExp(`separe:${pid}:feeds`))
  assert.match(r.headers.get('link') ?? '', /rel="self"/)
  const etag = r.headers.get('etag')!
  const lm = r.headers.get('last-modified')!
  assert.ok(etag && lm)
  assert.equal((await anon(`${F()}/feed.atom?site=main`, { 'if-none-match': etag })).status, 304)
  assert.equal((await anon(`${F()}/feed.atom?site=main`, { 'if-modified-since': lm })).status, 304)
  assert.equal((await anon(`${F()}/feed.atom?site=main`, { 'if-modified-since': 'Thu, 01 Jan 2026 00:00:00 GMT' })).status, 200)
  const again = await anon(`${F()}/feed.atom?site=main`)
  assert.equal(again.text, r.text)
  const after = feeds(app).memo.stats()
  assert.equal(after.misses - before.misses, 1, 'the Atom file of the site feed was rendered once (catalog and selection were already kept)')
  // A publish changes the content version: a new ETag and a fresh feed.
  assert.equal((await act(publish('p30', { _type: 'post', title: { en: 'Post 30' }, slug: { current: 'post-30' }, publishedAt: '2026-03-01T00:00:00Z' }))).status, 200)
  const changed = await anon(`${F()}/feed.atom?site=main`, { 'if-none-match': etag })
  assert.equal(changed.status, 200)
  assert.match(changed.text, /<title type="text">Post 30<\/title>/)
  assert.notEqual(changed.headers.get('etag'), etag)
})

test('JSON Feed, type feeds under the archive path, website paths, term and author feeds', async () => {
  const j = await anon(`${F()}/feed.json?site=main&type=post`)
  assert.equal(j.headers.get('content-type'), 'application/feed+json; charset=utf-8')
  assert.equal(j.json.feed_url, 'https://main.test/blog/feed.json')
  assert.equal(j.json.home_page_url, 'https://main.test/blog')
  assert.equal(j.json.items.length, 20)
  assert.equal(j.json.items[0].url, 'https://main.test/blog/post-30')
  assert.equal(j.json.items[0].content_text, 'Post 30', 'neither an excerpt nor text: the title')
  assert.equal(j.json.items[1].summary, 'Excerpt 29')
  // The website path decides the feed and the format (the website's one rewrite).
  const byPath = await anon(`${F()}/feed?path=${encodeURIComponent('/de/blog/feed.json')}&site=main`)
  assert.equal(byPath.status, 200)
  assert.equal(byPath.json.feed_url, 'https://main.test/de/blog/feed.json')
  assert.equal((await anon(`${F()}/feed?path=/nothing/feed.xml`)).json.error.code, 'feed_not_found')
  assert.equal((await anon(`${F()}/feed`)).status, 400)
  // The same with the path in the URL (rewrites that cannot put a path into a query string).
  const at = await anon(`${F()}/at/de/blog/feed.json?site=main`)
  assert.equal(at.status, 200, at.text)
  assert.equal(at.json.feed_url, 'https://main.test/de/blog/feed.json')
  assert.match((await anon(`${F()}/at/feed.xml?site=main`)).text, /<atom:link href="https:\/\/main.test\/feed.xml" rel="self"/)
  assert.equal((await anon(`${F()}/at/nothing/feed.xml`)).json.error.code, 'feed_not_found')
  // Terms and authors: off until switched on.
  assert.equal((await anon(`${F()}/feed?path=/topics/tech/feed.xml`)).status, 404)
  assert.equal((await settings({ terms: true, authors: true })).status, 200)
  const tech = await anon(`${F()}/feed?path=/topics/tech/feed.xml`)
  assert.equal(tech.status, 200, tech.text)
  assert.equal(items(tech.text).length, 5, 'a parent term holds its child terms\' items')
  assert.match(tech.text, /<title>Technology – Main<\/title>/)
  assert.match(tech.text, /<category domain="https:\/\/main.test\/topics\/web">Web<\/category>/)
  const bob = await anon(`${F()}/feed.xml?site=main&author=bob`)
  assert.equal(items(bob.text).length, 10)
  assert.ok(items(bob.text).every((i) => i.includes('<dc:creator>Bob</dc:creator>')))
  assert.equal((await anon(`${F()}/feed.xml?type=memo`)).json.error.code, 'feed_not_found')
})

test('full text: sanitized HTML with absolute links and images; internal links resolve to the website URL', async () => {
  assert.equal((await settings({ types: { post: { fullContent: true, limit: 2, title: 'The blog' } } })).status, 200)
  const r = await anon(`${F()}/feed.xml?site=main&type=post`)
  assert.equal(items(r.text).length, 2)
  assert.match(r.text, /<title>The blog<\/title>/)
  const raw = /<content:encoded>([^<]*)<\/content:encoded>/.exec(items(r.text)[1])![1]
  const html = raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  assert.match(html, /<a href="https:\/\/main.test\/about">about<\/a>/)
  assert.match(html, /<a href="https:\/\/main.test\/blog\/post-0"> and the first post<\/a>/)
  assert.match(html, /<a href="#"> x<\/a>/, 'unsafe schemes are dropped')
  assert.match(html, / &lt;b&gt;/, 'text is escaped')
  assert.match(html, /<figure><img src="http:\/\/cms.test\/[^"]+w=1200[^"]*" alt="" width="1200" height="600"\/><\/figure>/)
  const site = await anon(`${F()}/feed.xml?site=main`)
  assert.doesNotMatch(site.text, /content:encoded>/, 'the site feed keeps its own switch')
  assert.equal(items(site.text).length, 20)
})

test('autodiscovery: the feeds of a page; served from Separe moves the self links', async () => {
  const blog = await anon(`${F()}?site=main&path=/blog/post-3`)
  assert.equal(blog.status, 200)
  assert.deepEqual(blog.json.feeds.map((f: any) => f.key), ['site:en', 'type:post:en'])
  assert.equal(blog.json.feeds[1].urls.atom.type, 'application/atom+xml')
  const term = await anon(`${F()}?site=main&path=/topics/web`)
  assert.deepEqual(term.json.feeds.map((f: any) => f.key), ['site:en', 'term:web:en'])
  const de = await anon(`${F()}?site=main&path=/de/blog/post-2`)
  assert.deepEqual(de.json.feeds.map((f: any) => f.key), ['site:de', 'type:post:de'])
  const all = await anon(`${F()}?site=main`)
  assert.equal(all.json.total, all.json.feeds.length)
  assert.ok(all.json.feeds.some((f: any) => f.scope === 'author'))
  assert.equal((await settings({ sites: [{ site: 'main', servedFrom: 'separe' }] })).status, 200)
  const r = await anon(`${F()}/feed.xml?site=main`)
  assert.match(r.text, new RegExp(`<atom:link href="http://cms.test/p/${pid}/v1/feeds/production/feed.xml\\?site=main&amp;lang=en" rel="self"`))
  assert.match(r.text, /<link>https:\/\/main.test\/blog\//, 'item links stay on the website')
  assert.equal((await settings({ sites: null })).status, 200)
  assert.equal((await settings({ sites: [{ site: 'other' }] })).json.error.code, 'invalid_feed_settings')
})

test('a private dataset needs a token with content:read; the answer is private', async () => {
  const ds = await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } })
  assert.equal(ds.status < 300, true, ds.text)
  assert.equal((await act(publish('i1', { _type: 'post', title: { en: 'Internal' }, slug: { current: 'internal' }, publishedAt: '2026-05-01T00:00:00Z' }), 'internal')).status, 200)
  const a = await anon(`${F('internal')}/feed.xml?site=main`)
  assert.equal(a.status, 404) // TES-743: a private dataset answers like a missing one
  assert.ok(a.json.error.hint)
  const r = await call('GET', `${F('internal')}/feed.xml?site=main`, { token: readToken })
  assert.equal(r.status, 200, r.text)
  assert.match(r.text, /Internal/)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
})

test('the schema: options.feed true switches a type on, false locks it; bad options are refused', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: SCHEMA.types.map((t) => (t.name === 'memo' ? { ...t, options: { feed: { limit: 'many' } } } : t)) } } })
  assert.equal(bad.status, 422)
  assert.match(bad.text, /options\.feed\.limit/)
  const next = { types: SCHEMA.types.map((t) => (t.name === 'memo' ? { ...t, options: { feed: { title: 'Memos' } } } : t)) }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: next } })).status, 200)
  const v = (await call('GET', `/v1/projects/${pid}/feeds`)).json
  const memo = v.types.find((x: any) => x.type === 'memo')
  assert.equal(memo.enabled, true)
  assert.equal(memo.source, 'schema')
  const m = await anon(`${F()}/feed?path=/memos/feed.xml`)
  assert.match(m.text, /<title>Memos<\/title>/)
  assert.equal((await settings({ types: { memo: { enabled: false } } })).status, 200, 'the settings may turn a schema default off')
  assert.equal((await anon(`${F()}/feed?path=/memos/feed.xml`)).status, 404)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.equal((await settings({ types: { memo: null } })).status, 200)
})

test('WebSub: rel="hub" in every format; a publish pings the hub once per affected feed and format, failures are logged', async () => {
  const sent: { hub: string; topic: string }[] = []
  const pinger = websub(app)
  pinger.send = async (hub, topic) => { sent.push({ hub, topic }); return { status: topic.endsWith('.json') ? 500 : 202 } }
  const blocked = await settings({ hub: 'http://127.0.0.1:9/hub' })
  assert.equal(blocked.status, 400)
  assert.equal(blocked.json.error.code, 'private_address', 'the hub must be a public address')
  assert.equal((await settings({ hub: 'https://93.184.215.14/hub', terms: false, authors: false })).status, 200)
  const r = await anon(`${F()}/feed.xml?site=main`)
  assert.match(r.text, /<atom:link href="https:\/\/93.184.215.14\/hub" rel="hub"\/>/)
  assert.deepEqual((await anon(`${F()}/feed.json?site=main`)).json.hubs, [{ type: 'WebSub', url: 'https://93.184.215.14/hub' }])
  assert.equal((await act(publish('p31', { _type: 'post', title: { en: 'Post 31' }, slug: { current: 'post-31' }, publishedAt: '2026-04-01T00:00:00Z' }))).status, 200)
  await new Promise((res) => setImmediate(res))
  await new Promise((res) => setTimeout(res, 20))
  await pinger.drain()
  assert.deepEqual(sent.map((s) => s.topic).sort(), ['https://main.test/blog/feed.atom', 'https://main.test/blog/feed.json', 'https://main.test/blog/feed.xml', 'https://main.test/feed.atom', 'https://main.test/feed.json', 'https://main.test/feed.xml'])
  const stats = (await call('GET', `/v1/projects/${pid}/feeds`)).json.websub
  assert.equal(stats.sent, 4)
  assert.equal(stats.failed, 2)
  assert.match(stats.lastError, /500/)
  const events = await call('GET', `/v1/projects/${pid}/activity?action=feeds.websub_failed`)
  assert.equal(events.status, 200, events.text)
  assert.equal(events.json.total, 1, 'one event per burst')
  assert.equal(events.json.events[0].outcome, 'failed')
  // No hub: nothing is sent.
  sent.length = 0
  assert.equal((await settings({ hub: null })).status, 200)
  assert.equal((await act(publish('p32', { _type: 'post', title: { en: 'Post 32' }, slug: { current: 'post-32' } }))).status, 200)
  await new Promise((res) => setTimeout(res, 20))
  await pinger.drain()
  assert.equal(sent.length, 0)
})

test('MCP: get_settings and update_settings section "feeds" (dry run, refusals with hints); hidden while the module is off for the project', async () => {
  const adminToken = app.admin.createToken({ projectId: pid, label: 'mcp-admin', permissions: ['admin'] }).secret
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
  const tool = async (name: string, args: unknown = {}) => {
    const r = await rpc('tools/call', { name, arguments: args })
    return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
  }
  const about = await tool('get_settings', { section: 'feeds', about: true })
  assert.equal(about.isError, false)
  assert.match(JSON.stringify(about.out), /feed_locked/)
  const read = await tool('get_settings', { section: 'feeds' })
  assert.equal(read.out.types.find((t: any) => t.type === 'memo').unavailable, 'locked')
  const dry = await tool('update_settings', { section: 'feeds', value: { authors: true }, dryRun: true })
  assert.equal(dry.out.dryRun, true)
  const locked = await tool('update_settings', { section: 'feeds', value: { types: { memo: { enabled: true } } } })
  assert.equal(locked.isError, true)
  assert.equal(locked.out.error.code, 'feed_locked')
  assert.ok(locked.out.error.hint)
  // The project turns the module off: routes 404, the section is gone, nothing pings.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { feeds: false } } })).status, 200)
  assert.equal((await anon(`${F()}/feed.xml?site=main`)).json.error.code, 'module_disabled')
  assert.equal((await tool('get_settings', { section: 'feeds' })).out.error.code, 'unknown_section')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { feeds: null } } })).status, 200)
  assert.equal((await anon(`${F()}/feed.xml?site=main`)).status, 200)
})

test('SDK: feeds.list, feeds.fetch and get; the Next helpers answer a route handler and give autodiscovery alternates', async () => {
  const { createClient } = await import('../sdk/index.js')
  const { createRouteHelpers } = await import('../sdk/next/index.js')
  const fetch = (async (url: string, init?: RequestInit) => http.request(String(url), { method: init?.method, headers: init?.headers as Record<string, string> })) as typeof globalThis.fetch
  const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch } as any)
  const list = await client.feeds.list({ site: 'main', lang: 'en', scope: 'type' })
  assert.deepEqual(list.feeds.map((f) => f.key), ['type:post:en'])
  assert.equal(list.feeds[0].urls.json?.type, 'application/feed+json')
  const r = await client.feeds.fetch({ site: 'main', format: 'atom', type: 'post' })
  assert.equal(r.status, 200)
  assert.equal(r.contentType, 'application/atom+xml; charset=utf-8')
  assert.equal((await client.feeds.fetch({ site: 'main', format: 'atom', type: 'post', ifNoneMatch: r.etag! })).status, 304)
  assert.match(await client.feeds.get({ path: '/feed.xml', site: 'main' }), /<rss version="2.0"/)
  await assert.rejects(client.feeds.get({ path: '/nope/feed.xml' }), (e: any) => e.status === 404 && e.code === 'feed_not_found')
  const h = createRouteHelpers({ client } as any)
  const res = await h.separeFeed({ path: '/blog/feed.json', site: 'main' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/feed+json; charset=utf-8')
  assert.equal((await res.json()).feed_url, 'https://main.test/blog/feed.json')
  assert.equal((await h.separeFeed({ path: '/nope/feed.xml' })).status, 404)
  const alt = await h.separeFeedAlternates({ path: '/blog/post-1', site: 'main' })
  assert.deepEqual(Object.keys(alt.types ?? {}), ['application/rss+xml', 'application/atom+xml', 'application/feed+json'])
  assert.deepEqual(alt.types!['application/rss+xml'].map((x) => x.url), ['https://main.test/feed.xml', 'https://main.test/blog/feed.xml'])
})

test('an author without a page of their own links to the first url field of their document; a page wins over it', async () => {
  const docs = [
    ...publish('guest', { _type: 'author', name: 'Guest Writer', website: 'https://guest.example/me' }),
    ...publish('nolink', { _type: 'author', name: 'No Link', website: 'mailto:no@link.example' }),
    ...publish('g1', { _type: 'post', title: { en: 'Guest post' }, slug: { current: 'guest-post' }, publishedAt: '2026-05-01T00:00:00Z', author: { _type: 'reference', _ref: 'guest' } }),
    ...publish('g2', { _type: 'post', title: { en: 'Unlinked post' }, slug: { current: 'unlinked-post' }, publishedAt: '2026-05-02T00:00:00Z', author: { _type: 'reference', _ref: 'nolink' } }),
  ]
  const r = await act(docs)
  assert.equal(r.status, 200, r.text)
  assert.equal((await settings({ types: { post: { limit: 20 } } })).status, 200)
  const j = await anon(`${F()}/feed.json?site=main&type=post`)
  const by = (url: string) => j.json.items.find((i: any) => i.url === url)
  assert.deepEqual(by('https://main.test/blog/guest-post').authors, [{ name: 'Guest Writer', url: 'https://guest.example/me' }])
  assert.deepEqual(by('https://main.test/blog/unlinked-post').authors, [{ name: 'No Link' }], 'only http(s) URLs')
  const ann = j.json.items.find((i: any) => i.authors?.[0]?.name === 'Ann Writer')
  assert.equal(ann.authors[0].url, 'https://main.test/authors/ann', 'the author page wins over the website')
  const atom = (await anon(`${F()}/feed.atom?site=main&type=post`)).text
  assert.match(atom, /<author><name>Guest Writer<\/name><uri>https:\/\/guest\.example\/me<\/uri><\/author>/)
})

test('TES-982: a feed does not carry an image that is private in the media library', async () => {
  const name = assetId.split('-')[1]
  const xml = async () => (await anon(`${F()}/feed.xml?site=main`)).text
  const before = await xml()
  const set = async (visibility: string) => { const r = await call('POST', `/p/${pid}/v1/assets/production/bulk`, { body: { action: 'update', ids: [assetId], visibility } }); assert.equal(r.status, 200, r.text) }
  assert.ok(before.includes(name), before.slice(0, 400))
  await set('private')
  const hidden = await xml()
  assert.ok(items(hidden).length > 0)
  assert.equal(hidden.includes(name), false)
  await set('public')
  assert.ok((await xml()).includes(name))
})

test('TES-1004: author and term feeds are named by the type\'s title field, not by the document id', async () => {
  const types = SCHEMA.types.map((t) => (t.name === 'author' ? { ...t, preview: { select: { title: 'headline' } }, fields: [...t.fields.filter((f) => f.name !== 'name'), { name: 'headline', type: 'string' }] } : t))
  const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types }, force: true } })
  assert.equal(deploy.status, 200, deploy.text)
  assert.equal((await act(publish('cyd', { _type: 'author', headline: 'Cyd the Editor', slug: { current: 'cyd' } }))).status, 200)
  assert.equal((await act(publish('p-cyd', { _type: 'post', title: { en: 'By Cyd' }, slug: { current: 'by-cyd' }, publishedAt: '2026-06-01T00:00:00Z', author: { _type: 'reference', _ref: 'cyd' } }))).status, 200)
  assert.equal((await settings({ types: { post: { enabled: true } }, authors: true })).status, 200)
  const feed = await anon(`${F()}/feed?path=/authors/cyd/feed.json`)
  assert.equal(feed.status, 200, feed.text)
  assert.match(feed.json.title, /^Cyd the Editor – /)
  assert.deepEqual(feed.json.items[0].authors.map((a: any) => a.name), ['Cyd the Editor'])
})
