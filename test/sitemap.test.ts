// 0.98 (WS-A): the sitemap on the website's host. Index <loc>s on the site (or `?base=`), the public page list
// (`…/sitemap/pages`), one computation per input for every file (the memo), files split by URLs and 50 MB, `?host=`
// for domain-per-language sites, lastmod of archives and index entries, the JSON form one file at a time, and
// "Served from" Separe (sitemaps.org cross-submit) with its robots.txt lines.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { sitemapFiles, sitemapEntryBytes, parseSitemapBase, pageUrlOf, withArchiveLastmod, onOrigin, servedUrl } from '../src/i18n/sitemap.ts'
import type { SitemapRow } from '../src/i18n/resolver.ts'

// ---------------------------------------------------------------- pure

const entry = (i: number, extra: Record<string, unknown> = {}) => ({ url: `https://e.test/p/${i}`, alternates: { languages: {} }, ...extra })

test('files: split at the page size and before a URL that would pass the byte limit; lastmod per file', () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry(i, { lastModified: `2026-01-${String(10 + i).padStart(2, '0')}T00:00:00Z` }))
  assert.deepEqual(sitemapFiles(entries, { pageSize: 4 }).map((f) => [f.page, f.start, f.end, f.lastModified]),
    [[1, 0, 4, '2026-01-13T00:00:00Z'], [2, 4, 8, '2026-01-17T00:00:00Z'], [3, 8, 10, '2026-01-19T00:00:00Z']])
  // Bytes: room for three entries per file under this limit (the frame is counted once per file).
  const one = sitemapEntryBytes(entries[0])
  const frame = sitemapFiles([], {})[0].bytes
  const files = sitemapFiles(entries, { pageSize: 50_000, maxBytes: frame + one * 3 + 2 })
  assert.deepEqual(files.map((f) => f.end - f.start), [3, 3, 3, 1])
  assert.ok(files.every((f) => f.bytes <= frame + one * 3 + 2))
  // One entry larger than the limit still gets its own file; an empty sitemap is one file.
  assert.deepEqual(sitemapFiles([entry(1, { images: Array.from({ length: 50 }, (_, i) => `https://e.test/i/${i}.jpg`) }), entry(2)], { maxBytes: 600 }).map((f) => f.end - f.start), [1, 1])
  assert.deepEqual(sitemapFiles([]).map((f) => [f.start, f.end]), [[0, 0]])
})

test('archives get the newest lastmod of their type and language; roots, app routes and set values stay', () => {
  const rows: SitemapRow[] = [
    { url: 'https://e.test/blog/a', id: 'a', type: 'post', lang: 'en', lastModified: '2026-02-01T00:00:00Z', alternates: { languages: {} } },
    { url: 'https://e.test/blog/b', id: 'b', type: 'post', lang: 'en', lastModified: '2026-03-01T00:00:00Z', alternates: { languages: {} } },
    { url: 'https://e.test/de/blog/a', id: 'a', type: 'post', lang: 'de', lastModified: '2026-01-01T00:00:00Z', alternates: { languages: {} } },
    { url: 'https://e.test/blog', id: null, type: 'post', lang: 'en', alternates: { languages: {} } },
    { url: 'https://e.test/de/blog', id: null, type: 'post', lang: 'de', alternates: { languages: {} } },
    { url: 'https://e.test/tags', id: null, type: 'tag', lang: 'en', alternates: { languages: {} } },
    { url: 'https://e.test/contact', id: null, type: '', lang: 'en', alternates: { languages: {} } },
    { url: 'https://e.test/news', id: null, type: 'post', lang: 'en', lastModified: '2020-01-01T00:00:00Z', alternates: { languages: {} } },
  ]
  assert.deepEqual(withArchiveLastmod(rows).map((r) => r.lastModified),
    ['2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z', '2026-01-01T00:00:00Z', undefined, undefined, '2020-01-01T00:00:00Z'])
})

test('?base= is a plain path or an absolute URL on the site; page URLs on the website or on Separe', () => {
  const site = ['https://main.test']
  for (const bad of ['//evil.test/x', 'https://evil.test/sitemap', 'javascript:alert(1)', '/a/../b', '/x?y=1', '/x y', 'https://main.test/s?x', 'https://u:p@main.test/s', '/{page}/{page}.xml', '/{x}.xml', 'sitemap']) {
    assert.equal(typeof parseSitemapBase(bad, site), 'string', bad)
  }
  assert.equal(typeof parseSitemapBase('https://main.test/sitemap', []), 'string', 'a site without a URL takes paths only')
  const separe = 'https://cms.test/p/x/v1/routes/production/sitemap.xml?site=main'
  const at = (base: string | undefined, servedFrom: 'website' | 'separe' = 'website', origin = 'https://main.test') => {
    const b = base === undefined ? undefined : parseSitemapBase(base, site)
    assert.notEqual(typeof b, 'string', String(base))
    return pageUrlOf(2, { servedFrom, origin, base: b as any, separe })
  }
  assert.equal(at(undefined), 'https://main.test/sitemap.xml?page=2')
  assert.equal(at('/sitemap'), 'https://main.test/sitemap/2.xml') // Next generateSitemaps
  assert.equal(at('/sitemaps/{page}.xml'), 'https://main.test/sitemaps/2.xml')
  assert.equal(at('https://main.test/maps/'), 'https://main.test/maps/2.xml')
  assert.equal(at('/sitemap', 'separe'), `${separe}&page=2`, 'Separe serves it: the CMS route, base unused')
  assert.equal(at(undefined, 'website', ''), `${separe}&page=2`, 'no site URL: the CMS route')
  assert.equal(servedUrl('website', { website: null, separe: 's' }), 's')
  assert.deepEqual(onOrigin([entry(1), { url: 'https://de.e.test/x', alternates: { languages: {} } }, { url: 'https://e.test.evil/x', alternates: { languages: {} } }], 'https://e.test'), [0])
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-sitemap-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
let readToken = ''
let adminToken = ''
type Res = { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text, headers: res.headers }
}
const R = (ds = 'production') => `/p/${pid}/v1/routes/${ds}`
const anon = (path: string) => call('GET', path, { token: null })
const act = (actions: unknown[], ds = 'production') => call('POST', `/p/${pid}/v1/data/actions/${ds}`, { body: { actions } })
const create = (id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
/** 0.121 (DUP-9): the SEO crawling settings page (sitemap and robots); `site` writes that site's entry. */
const crawling = ({ site, settings }: { site?: string; settings: Record<string, unknown> }) =>
  call('PUT', `/v1/projects/${pid}/plugins/seo/settings/crawling`, { body: { values: site ? { sites: [{ site, ...settings }] } : settings }, token: adminToken })
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'))

/** Count the computations: every miss of the memo runs the plugins' sitemap hooks once. */
let computations = 0
const hooks = app.plugins.sitemap.bind(app.plugins)
app.plugins.sitemap = async (...args: Parameters<typeof hooks>) => { computations++; return hooks(...args) }

test('setup: one site, English on main.test and German on its own domain, 120 posts', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Sitemaps' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
  ] } } })).status, 200)
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }, { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', enabled: true }],
    defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never', domains: { de: 'https://example.de' } },
    permalinks: { post: { pattern: '/blog/{slug}', archive: true } },
  } } })
  assert.equal(i18n.status, 200, i18n.text)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }] } })).status, 200)
  const posts = Array.from({ length: 120 }, (_, i) => create(`p${i}`, { title: { en: `Post ${i}`, de: `Beitrag ${i}` }, slug: { current: `post-${i}` } })).flat()
  assert.equal((await act(posts)).status, 200)
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  adminToken = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] }).secret
  assert.equal((await crawling({ settings: { sitemap: { pageSize: 100 } } })).status, 200)
})

test('the index points at the website: <site URL>/sitemap.xml?page=n with each file\'s lastmod; ?base= for other paths', async () => {
  const index = await anon(`${R()}/sitemap.xml?site=main`)
  assert.equal(index.status, 200)
  assert.match(index.text, /<sitemapindex/)
  assert.deepEqual(locs(index.text), ['https://main.test/sitemap.xml?page=1', 'https://main.test/sitemap.xml?page=2', 'https://main.test/sitemap.xml?page=3'])
  assert.equal((index.text.match(/<lastmod>/g) ?? []).length, 3, 'every file has its newest lastmod')
  const next = await anon(`${R()}/sitemap.xml?site=main&base=${encodeURIComponent('/sitemap')}`)
  assert.deepEqual(locs(next.text).slice(0, 2), ['https://main.test/sitemap/1.xml', 'https://main.test/sitemap/2.xml'])
  const pattern = await anon(`${R()}/sitemap.xml?base=${encodeURIComponent('https://main.test/maps/{page}.xml')}`)
  assert.equal(locs(pattern.text)[2], 'https://main.test/maps/3.xml')
  for (const bad of ['https://evil.test/sitemap', '//evil.test', '/../x']) {
    const r = await anon(`${R()}/sitemap.xml?base=${encodeURIComponent(bad)}`)
    assert.equal(r.status, 400, bad)
    assert.equal(r.json.error.code, 'invalid_sitemap_base')
    assert.ok(r.json.error.hint)
  }
  // A page file is a <urlset> of website URLs with hreflang across both domains.
  const p1 = await anon(`${R()}/sitemap.xml?page=1`)
  assert.match(p1.text, /<urlset/)
  assert.match(p1.text, /hreflang="de-DE" href="https:\/\/example.de\/blog\/post-0"/)
})

test('the page list is public, cached like the sitemap, and its files match the index', async () => {
  const r = await anon(`${R()}/sitemap/pages?site=main&base=/sitemap`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control')?.startsWith('public'), true)
  assert.ok(r.headers.get('etag'))
  assert.equal((await call('GET', `${R()}/sitemap/pages?site=main&base=/sitemap`, { token: null, headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
  const { files, ...rest } = r.json
  assert.deepEqual(rest, { site: 'main', host: null, servedFrom: 'website', url: 'https://main.test/sitemap.xml', total: 244, pageSize: 100, pages: 3, index: true }, 'the two language roots (main.test/, example.de/) are listed too')
  assert.deepEqual(files.map((f: any) => [f.page, f.url, f.urls]), [[1, 'https://main.test/sitemap/1.xml', 100], [2, 'https://main.test/sitemap/2.xml', 100], [3, 'https://main.test/sitemap/3.xml', 44]])
  assert.ok(files.every((f: any) => typeof f.lastModified === 'string'))
})

test('the JSON form is one file: the first without ?page=, with Separe-Sitemap-Pages', async () => {
  const first = await anon(`${R()}/sitemap?site=main`)
  assert.equal(first.json.length, 100)
  assert.equal(first.headers.get('separe-sitemap-pages'), '3')
  const all = [first.json, (await anon(`${R()}/sitemap?site=main&page=2`)).json, (await anon(`${R()}/sitemap?site=main&page=3`)).json].flat()
  assert.equal(new Set(all.map((e: any) => e.url)).size, 244)
  assert.equal((await anon(`${R()}/sitemap?site=main&page=4`)).status, 404)
})

test('archives carry the newest lastmod of their posts; index entries the newest of their file', async () => {
  const all = [1, 2, 3].map(async (n) => (await anon(`${R()}/sitemap?page=${n}`)).json)
  const entries = (await Promise.all(all)).flat()
  const posts = entries.filter((e: any) => /\/blog\/post-/.test(e.url) && e.url.startsWith('https://main.test'))
  const archive = entries.find((e: any) => e.url === 'https://main.test/blog')
  assert.ok(archive, 'the archive is listed')
  assert.equal(archive.lastModified, posts.map((e: any) => e.lastModified).sort().at(-1))
})

test('?host=: only the URLs of that domain, hreflang still across domains; an unknown host is the whole site', async () => {
  const de = await anon(`${R()}/sitemap/pages?host=example.de`)
  assert.deepEqual([de.json.host, de.json.total, de.json.pages, de.json.url], ['example.de', 122, 2, 'https://example.de/sitemap.xml'])
  const deIndex = await anon(`${R()}/sitemap.xml?host=example.de`)
  assert.deepEqual(locs(deIndex.text), ['https://example.de/sitemap.xml?page=1', 'https://example.de/sitemap.xml?page=2'])
  const dePage = await anon(`${R()}/sitemap.xml?host=example.de&page=1`)
  const urls = locs(dePage.text)
  assert.ok(urls.every((u) => u.startsWith('https://example.de/')), String(urls.find((u) => !u.startsWith('https://example.de/'))))
  assert.match(dePage.text, /hreflang="en-US" href="https:\/\/main.test\/blog\//)
  assert.equal((await anon(`${R()}/sitemap/pages?host=MAIN.test`)).json.total, 122)
  const unknown = await anon(`${R()}/sitemap/pages?host=evil.test`)
  assert.deepEqual([unknown.json.host, unknown.json.total], [null, 244])
})

test('memo: one computation serves the index, every file, the JSON and the page list; a publish computes again', async () => {
  // A content change gives new keys (the content version).
  assert.equal((await act(create('fresh', { title: { en: 'Fresh' }, slug: { current: 'fresh' } }))).status, 200)
  computations = 0
  const paths = ['sitemap.xml?site=main', 'sitemap.xml?site=main&page=1', 'sitemap.xml?site=main&page=2', 'sitemap.xml?site=main&page=3', 'sitemap?site=main', 'sitemap/pages?site=main', 'sitemap.xml?site=main&host=example.de']
  // Concurrent misses share one computation (single-flight).
  const res = await Promise.all([...paths, ...paths].map((p) => anon(`${R()}/${p}`)))
  assert.ok(res.every((r) => r.status === 200))
  assert.equal(computations, 1)
  // TES-739: a file is kept as its bytes: the memo's answer is the rendered XML, the same on every request.
  const again = await anon(`${R()}/sitemap.xml?site=main&page=1`)
  assert.equal(again.text, res[1].text)
  assert.match(again.text, /^<\?xml[\s\S]*<loc>https:\/\/main\.test\/blog\/post-[\s\S]*<\/urlset>\s*$/)
  await act(create('fresher', { title: { en: 'Fresher' }, slug: { current: 'fresher' } }))
  await anon(`${R()}/sitemap.xml?site=main&page=3`)
  await anon(`${R()}/sitemap.xml?site=main`)
  assert.equal(computations, 2)
  // A change of the SEO settings is an input too.
  assert.equal((await crawling({ settings: { sitemap: { pageSize: 200 } } })).status, 200)
  assert.equal((await anon(`${R()}/sitemap/pages`)).json.pages, 2)
  assert.equal(computations, 3)
  assert.equal((await crawling({ settings: { sitemap: { pageSize: 100 } } })).status, 200)
})

test('private datasets: the page list needs a token like the sitemap; drafts need content:read', async () => {
  assert.ok((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } })).status < 300)
  assert.equal((await act(create('secret', { title: { en: 'Secret' }, slug: { current: 'secret' } }), 'internal')).status, 200)
  for (const path of ['sitemap/pages', 'sitemap', 'sitemap.xml']) {
    const denied = await anon(`${R('internal')}/${path}`)
    assert.equal(denied.status, 404, path) // TES-743: a private dataset answers like a missing one
    assert.equal(denied.json.error.code, 'not_found')
  }
  const ok = await call('GET', `${R('internal')}/sitemap/pages`, { token: readToken })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.headers.get('cache-control'), 'private, no-store')
  assert.equal((await anon(`${R()}/sitemap/pages?perspective=drafts`)).status, 401)
  assert.equal((await call('GET', `${R()}/sitemap/pages?perspective=drafts`, { token: readToken })).status, 200)
})

test('Served from Separe: index on the CMS host, robots.txt cross-submits the CMS URL, the check says what to submit', async () => {
  const website = await call('GET', `/plugins/seo/${pid}/robots.txt?site=main`, { token: null })
  assert.match(website.text, /^Sitemap: https:\/\/main.test\/sitemap.xml$/m)
  assert.equal((await crawling({ settings: { sitemap: { pageSize: 100, servedFrom: 'separe' } } })).status, 200)
  const index = await anon(`${R()}/sitemap.xml?site=main&base=/sitemap`)
  assert.deepEqual(locs(index.text)[0], `http://cms.test${R()}/sitemap.xml?site=main&page=1`)
  const de = await anon(`${R()}/sitemap.xml?host=example.de`)
  assert.equal(locs(de.text)[1], `http://cms.test${R()}/sitemap.xml?site=main&host=example.de&page=2`)
  // The URLs inside stay the website's.
  assert.ok(locs((await anon(`${R()}/sitemap.xml?site=main&page=1`)).text).every((u) => /^https:\/\/(main\.test|example\.de)\//.test(u)))
  const pages = (await anon(`${R()}/sitemap/pages?site=main`)).json
  assert.deepEqual([pages.servedFrom, pages.url], ['separe', `http://cms.test${R()}/sitemap.xml?site=main`])
  const robots = await call('GET', `/plugins/seo/${pid}/robots.txt?site=main`, { token: null })
  assert.match(robots.text, new RegExp(`^Sitemap: http://cms.test${R()}/sitemap.xml\\?site=main$`, 'm'))
  const hosted = await call('GET', `/plugins/seo/${pid}/robots?site=main&host=example.de`, { token: null })
  assert.deepEqual(hosted.json.sitemap, [`http://cms.test${R()}/sitemap.xml?site=main&host=example.de`])
  const check = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=main&limit=0`, { token: readToken })
  assert.deepEqual([check.json.servedFrom, check.json.submitUrl, check.json.settings.servedFrom], ['separe', `http://cms.test${R()}/sitemap.xml?site=main`, 'separe'])
  assert.equal(check.json.files[0].pageUrls[0], `http://cms.test${R()}/sitemap.xml?site=main&page=1`)
  // Explicit robots sitemap URLs win; an invalid value is refused.
  assert.equal((await crawling({ settings: { robots: { sitemapUrls: ['https://main.test/custom.xml'] } } })).status, 200)
  assert.deepEqual((await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null })).json.sitemap, ['https://main.test/custom.xml'])
  const bad = await crawling({ settings: { sitemap: { servedFrom: 'cdn' } } })
  assert.equal(bad.status, 422, bad.text)
  // A site can set it for itself (per-site values), and back to the website.
  assert.equal((await crawling({ settings: { robots: null, sitemap: { pageSize: 100, servedFrom: 'separe' } } })).status, 200)
  assert.equal((await crawling({ site: 'main', settings: { sitemap: { servedFrom: 'website' } } })).status, 200)
  assert.equal(locs((await anon(`${R()}/sitemap.xml?site=main`)).text)[0], 'https://main.test/sitemap.xml?page=1')
  const own = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=main&limit=0`, { token: readToken })
  assert.deepEqual(own.json.settings.overridden, ['servedFrom'])
})

test('SDK: routes.sitemapPages and sitemapXml; the Next helpers give one file per id, [] past the last, ids for every site', async () => {
  const { createClient } = await import('../sdk/index.js')
  const { createRouteHelpers } = await import('../sdk/next/index.js')
  const fetch = (async (url: string, init?: RequestInit) => http.request(String(url), { method: init?.method, headers: init?.headers as Record<string, string> })) as typeof globalThis.fetch
  const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch } as any)
  const de = await client.routes.sitemapPages({ site: 'main', host: 'example.de', base: '/sitemap' })
  assert.deepEqual([de.host, de.pages, de.files[1].url], ['example.de', 2, 'https://example.de/sitemap/2.xml'])
  assert.match(await client.routes.sitemapXml({ site: 'main', base: '/sitemap' }), /<loc>https:\/\/main.test\/sitemap\/1.xml<\/loc>/)
  const all = await client.routes.sitemapPages({ site: 'main' })
  const h = createRouteHelpers({ client } as any)
  assert.deepEqual(await h.separeSitemapPages({ sites: ['main'] }), all.files.map((f) => ({ id: f.page })))
  assert.equal((await h.separeSitemap({ site: 'main', id: String(all.pages) })).length, all.files.at(-1)!.urls)
  assert.ok((await h.separeSitemap({ site: 'main', host: 'example.de', id: '1' })).every((e) => e.url.startsWith('https://example.de/')))
  assert.deepEqual(await h.separeSitemap({ site: 'main', host: 'example.de', id: '3' }), [], 'past this host\'s last file')
  assert.match(await h.separeSitemapXml({ site: 'main', host: 'main.test', base: '/sitemap' }), /<sitemapindex/)
})

// TES-702: a site without a front page document still lists its homepage (each language root), once; the SEO plugin
// adds the plain paths of seoSite.pages[] and dates the roots with the settings document.
test('language roots without a front page are listed once with hreflang; pages[] plain paths join them; lastmod from the site settings', async () => {
  const entries = async () => {
    const n = (await anon(`${R()}/sitemap/pages?site=main`)).json.pages
    return (await Promise.all(Array.from({ length: n }, async (_, i) => (await anon(`${R()}/sitemap?site=main&page=${i + 1}`)).json))).flat()
  }
  const at = (list: any[], url: string) => list.filter((e) => e.url === url)
  // Core alone (no site defaults yet): both roots, hreflang across the domains, no lastmod.
  let all = await entries()
  const [root] = at(all, 'https://main.test/')
  assert.ok(root, 'the homepage is listed')
  assert.deepEqual(root.alternates.languages, { 'en-US': 'https://main.test/', 'de-DE': 'https://example.de/', 'x-default': 'https://main.test/' })
  assert.equal(root.lastModified, undefined, 'no source of a lastmod: none')
  assert.equal(at(all, 'https://example.de/').length, 1)
  // Site defaults with app routes: a plain path, a noindex one, one with a parameter and one that is a document's path.
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (schema.schema ?? schema).types.filter((t: any) => !t.plugin)
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...own,
    { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }, { name: 'seo', type: 'seoSite' }] }] } } })
  assert.equal(deployed.status, 200, deployed.text)
  const pages = [
    { _key: 's', _type: 'seoSitePage', route: '/search' },
    { _key: 't', _type: 'seoSitePage', route: '/thanks', noIndex: true },
    { _key: 'p', _type: 'seoSitePage', route: '/shop/{id}' },
    { _key: 'b', _type: 'seoSitePage', route: '/blog/post-1' },
  ]
  const saved = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings--main', attributes: { _type: 'siteSettings', siteName: 'Main', seo: { siteName: 'Main', pages } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'siteSettings--main' },
  ])
  assert.equal(saved.status, 200, saved.text)
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id == "siteSettings--main"][0]._updatedAt')}`)
  const updated = q.json.result
  assert.ok(updated, q.text)
  all = await entries()
  assert.equal(at(all, 'https://main.test/')[0].lastModified, updated, 'the root is dated by the settings document')
  assert.equal(at(all, 'https://example.de/')[0].lastModified, updated)
  const search = at(all, 'https://main.test/search')
  assert.equal(search.length, 1)
  assert.deepEqual(search[0].alternates.languages, { 'en-US': 'https://main.test/search', 'de-DE': 'https://example.de/search', 'x-default': 'https://main.test/search' })
  assert.equal(at(all, 'https://example.de/search').length, 1)
  assert.ok(!all.some((e: any) => /\/thanks$|\/shop\//.test(e.url)), 'noindex entries and routes with parameters are not listed')
  assert.equal(at(all, 'https://main.test/blog/post-1').length, 1, 'a document keeps its own entry')
  // The check lists what sitemap.xml lists.
  const check = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=main&limit=0`, { token: readToken })
  assert.equal(check.json.total, all.length)
  // A front page document provides the root: listed once, dated by the document.
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test', i18n: { frontPage: 'p0' } }] } })).status, 200)
  all = await entries()
  const front = at(all, 'https://main.test/')
  assert.equal(front.length, 1)
  assert.notEqual(front[0].lastModified, updated)
  assert.equal(at(all, 'https://main.test/blog/post-0').length, 0)
})
