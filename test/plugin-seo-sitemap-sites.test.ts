// Different sitemap settings per site in one multisite project. The project's SEO › Sitemap
// settings are the default; a site's own values (`sites[].sitemap`) win key by key and per-type rules merge by type;
// the schema's options.seo.sitemap wins over both. XML, JSON, paging, the check route, the ETag per site,
// the crawling settings page (the one write path for plugin options) with its permission, and the settings file round trip.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const lib = (f: string) => import(`../plugins/seo/studio/lib/${f}` as string)
const { checkOptions, codeRulesOf, mergeSitemap, resolveSettings, sitemapOverrides, typeRule } = await lib('settings.js')

// ---------------------------------------------------------------- pure: the merge rule

test('merge: the project default, then the site key by key, per-type rules by type; the schema wins over both', () => {
  const options = {
    sitemap: { images: false, pageSize: 500, types: [{ type: 'post', priority: 0.5, changefreq: 'weekly' }, { type: 'tag', exclude: true }] },
    sites: [
      { site: 'blog', sitemap: { pageSize: 200, types: [{ type: 'post', priority: 0.9 }, { type: 'tag', exclude: false }, { type: 'page', exclude: true }] } },
      { site: 'shop', robots: { disallow: ['/cart'] } },
    ],
  }
  const def = resolveSettings(options).sitemap
  assert.deepEqual(def, { images: false, pageSize: 500, types: [{ type: 'post', priority: 0.5, changefreq: 'weekly' }, { type: 'tag', exclude: true }], servedFrom: 'website' })
  const blog = resolveSettings(options, 'blog').sitemap
  assert.equal(blog.images, false, 'images: the default (the site does not set it)')
  assert.equal(blog.pageSize, 200, 'pageSize: the site wins')
  assert.deepEqual(blog.types, [
    { type: 'post', priority: 0.9, changefreq: 'weekly' }, // priority from the site, changefreq inherited
    { type: 'tag', exclude: false }, // the site lists a type the project leaves out
    { type: 'page', exclude: true }, // a rule only the site has
  ])
  // A site without sitemap values, and an unknown site, use the project's settings.
  assert.deepEqual(resolveSettings(options, 'shop').sitemap, def)
  assert.deepEqual(resolveSettings(options, 'nope').sitemap, def)
  // The schema's options.seo.sitemap wins over the project and the site, key by key, and shows as code.
  const code = codeRulesOf([{ name: 'post', type: 'document', options: { seo: { sitemap: { changefreq: 'daily' } } } }, { name: 'page', type: 'document', options: { seo: { sitemap: false } } }])
  assert.deepEqual(typeRule(resolveSettings(options, 'blog'), 'post', code), { type: 'post', priority: 0.9, changefreq: 'daily', source: 'code' })
  assert.equal(typeRule(resolveSettings(options, 'blog'), 'page', code).exclude, true)
  assert.equal(typeRule(resolveSettings(options, 'blog'), 'tag', code).source, 'settings')
  // What the site sets itself.
  assert.deepEqual(sitemapOverrides(options, 'blog'), ['pageSize', 'types.post.priority', 'types.tag.exclude', 'types.page.exclude'])
  assert.deepEqual(sitemapOverrides(options, 'shop'), [])
  // mergeSitemap on raw values: empty values in the site keep the project's.
  assert.deepEqual(mergeSitemap({ images: false }, { images: null, pageSize: undefined }), { images: false })
  assert.deepEqual(mergeSitemap(undefined, { images: true }), { images: true })
})

test('merge: a site\'s sitemap values are checked like the project\'s', () => {
  const issues = checkOptions({ sites: [{ site: 'blog', sitemap: { pageSize: 5, types: [{ type: 'post', priority: 2 }, { type: 'post', changefreq: 'often' }] } }] })
  assert.deepEqual(issues.map((i: any) => i.path), ['sites[0].sitemap.pageSize', 'sites[0].sitemap.types[0].priority', 'sites[0].sitemap.types[1].type', 'sites[0].sitemap.types[1].changefreq'])
  assert.deepEqual(checkOptions({ sites: [{ site: 'blog', sitemap: { images: true, types: [{ type: 'post', exclude: false }] } }] }), [])
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-seo-sitemap-sites-'))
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
const mcp = async (token: string, name: string, args: unknown) => (await (await http.request('http://cms.test/mcp?toolsets=core,seo', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()) as any
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } })
const create = (type: string, id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
const sitemapJson = (site: string, extra = '') => call('GET', `/p/${pid}/v1/routes/production/sitemap?site=${site}${extra}`, { token: null })
const sitemapXml = (site: string, extra = '', headers?: Record<string, string>) => call('GET', `/p/${pid}/v1/routes/production/sitemap.xml?site=${site}${extra}`, { token: null, headers })
/** 0.121 (DUP-9): the crawling settings page, the one write path for the sitemap and robots options. The owner in the
 * Studio saves it by default (an admin token's plugin settings wait for a person's approval, TES-856). */
const crawling = (values: Record<string, unknown>, o: { token?: string; dryRun?: boolean } = {}) =>
  call('PUT', `/v1/projects/${pid}/plugins/seo/settings/crawling`, { token: o.token, body: { values, ...(o.dryRun ? { dryRun: true } : {}) } })
const blogSitemap = (sitemap: unknown, extra: Record<string, unknown> = {}) => crawling({ sites: [{ site: 'blog', sitemap, ...extra }] })

test('setup: two sites sharing posts and pages', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Two sites' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'landing', type: 'document', options: { seo: { sitemap: { priority: 0.3 } } }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' }, page: { pattern: '/{slug}' }, landing: { pattern: '/go/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, JSON.stringify(i18n.json))
  const sites = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }, { id: 'blog', name: 'Blog', url: 'https://blog.test' }] } })
  assert.equal(sites.status, 200, JSON.stringify(sites.json))
  const posts = Array.from({ length: 150 }, (_, i) => create('post', `p${i}`, { title: `Post ${i}`, slug: { current: `post-${i}` } })).flat()
  const r = await act([...posts, ...create('page', 'about', { title: 'About', slug: { current: 'about' } }), ...create('landing', 'promo', { title: 'Promo', slug: { current: 'promo' } })])
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 500))
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write', 'content:publish'] }).secret
  adminToken = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] }).secret
  const main = await sitemapJson('main')
  assert.equal(main.status, 200, main.text)
  assert.ok(main.json.some((e: any) => e.url === 'https://main.test/about'))
  assert.ok((await sitemapJson('blog')).json.some((e: any) => e.url === 'https://blog.test/about'))
})

test('permissions: only admins change a site\'s sitemap settings (route and MCP); the reader and the editor are refused', async () => {
  for (const token of [readToken, editorToken]) {
    const r = await crawling({ sites: [{ site: 'blog', sitemap: { types: [{ type: 'page', exclude: true }] } }] }, { token })
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'forbidden')
  }
  const denied = await mcp(editorToken, 'update_plugin_settings', { plugin: 'seo', section: 'crawling', values: { sites: [{ site: 'blog', sitemap: { images: false } }] }, confirm: true })
  assert.ok(denied.result?.isError || denied.error, JSON.stringify(denied))
  const patch = await call('PATCH', `/v1/projects/${pid}`, { token: editorToken, body: { settings: { plugins: { seo: { options: { sites: [{ site: 'blog', sitemap: { images: false } }] } } } } } })
  assert.equal(patch.status, 403, patch.text)
  assert.equal(app.plugins.projectSettings(app.project(pid), 'seo').options?.sites, undefined, 'nothing saved')
})

test('the crawling page per site: unknown sites and invalid values are refused; a dry run saves nothing', async () => {
  const unknown = await crawling({ sites: [{ site: 'nope', sitemap: { images: false } }] })
  assert.equal(unknown.status, 422, unknown.text)
  assert.match(JSON.stringify(unknown.json.error.details), /main, blog/)
  const invalid = await blogSitemap({ pageSize: 5 })
  assert.equal(invalid.status, 422, invalid.text)
  const dry = await crawling({ sites: [{ site: 'blog', sitemap: { images: false } }] }, { dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(app.plugins.projectSettings(app.project(pid), 'seo').options?.sites, undefined)
})

let etagMain = ''
let etagBlog = ''
test('XML and JSON per site; the ETag changes only for the site whose settings changed', async () => {
  // The project default: posts weekly at 0.5.
  const def = await crawling({ sitemap: { types: [{ type: 'post', priority: 0.5, changefreq: 'weekly' }] } })
  assert.equal(def.status, 200, def.text)
  const m0 = await sitemapXml('main')
  const b0 = await sitemapXml('blog')
  etagMain = m0.headers.get('etag')!
  etagBlog = b0.headers.get('etag')!
  assert.ok(etagMain && etagBlog && etagMain !== etagBlog)
  assert.match(b0.text, /<loc>https:\/\/blog.test\/blog\/post-1<\/loc>[\s\S]*?<changefreq>weekly<\/changefreq>\s*<priority>0.5<\/priority>/)

  // The blog: posts at 0.9 (weekly inherited), pages left out, landing pages at 0.8 (the schema's 0.3 wins).
  const r = await blogSitemap({ types: [{ type: 'post', priority: 0.9 }, { type: 'page', exclude: true }, { type: 'landing', priority: 0.8 }] })
  assert.equal(r.status, 200, r.text)

  // The main site's sitemap is unchanged: 304 with its old ETag.
  assert.equal((await sitemapXml('main', '', { 'if-none-match': etagMain })).status, 304)
  assert.equal((await call('GET', `/p/${pid}/v1/routes/production/sitemap?site=main`, { token: null, headers: { 'if-none-match': (await sitemapJson('main')).headers.get('etag')! } })).status, 304)
  // The blog's is new.
  const b1 = await sitemapXml('blog', '', { 'if-none-match': etagBlog })
  assert.equal(b1.status, 200)
  assert.notEqual(b1.headers.get('etag'), etagBlog)
  etagBlog = b1.headers.get('etag')!

  const main = (await sitemapJson('main')).json
  const blog = (await sitemapJson('blog')).json
  const at = (list: any[], url: string) => list.find((e) => e.url === url)
  assert.equal(at(main, 'https://main.test/blog/post-1').priority, 0.5)
  assert.equal(at(blog, 'https://blog.test/blog/post-1').priority, 0.9)
  assert.equal(at(blog, 'https://blog.test/blog/post-1').changeFrequency, 'weekly', 'inherited from the project')
  assert.ok(at(main, 'https://main.test/about'))
  assert.equal(at(blog, 'https://blog.test/about'), undefined, 'pages are left out of the blog only')
  assert.equal(at(blog, 'https://blog.test/go/promo').priority, 0.3, 'the schema wins over the site')
  assert.match(b1.text, /<loc>https:\/\/blog.test\/blog\/post-1<\/loc>[\s\S]*?<priority>0.9<\/priority>/)
  assert.ok(!b1.text.includes('https://blog.test/about'))

  // A change of another plugin option that is not per site still reaches both.
  assert.equal((await call('PUT', `/v1/projects/${pid}/plugins/seo/settings/analysis`, { body: { values: { titleWidthPx: 600 } } })).status, 200)
  assert.equal((await sitemapXml('main', '', { 'if-none-match': etagMain })).status, 200)
})

test('paging per site: the blog has its own page size', async () => {
  assert.equal((await blogSitemap({ pageSize: 100, types: [{ type: 'post', priority: 0.9 }, { type: 'page', exclude: true }] })).status, 200)
  const main = await sitemapXml('main')
  assert.match(main.text, /<urlset/, 'main: 153 URLs fit the default 10,000')
  const index = await sitemapXml('blog')
  assert.match(index.text, /<sitemapindex/)
  assert.equal((index.text.match(/<sitemap>/g) ?? []).length, 2)
  const p1 = await sitemapXml('blog', '&page=1')
  const p2 = await sitemapXml('blog', '&page=2')
  assert.equal((p1.text.match(/<url>/g) ?? []).length, 100)
  assert.equal((p2.text.match(/<url>/g) ?? []).length, 52) // the root, 150 posts and the landing page; no page
  assert.equal((await sitemapJson('blog', '&page=2')).json.length, 52)
  assert.equal((await sitemapXml('blog', '&page=3')).status, 404)
  assert.equal((await sitemapJson('main', '&page=2')).status, 404)
})

test('seo_sitemap_check and the check route work per site: the settings in effect and what the site sets', async () => {
  const blog = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=blog&limit=5`, { token: readToken })
  assert.equal(blog.status, 200, blog.text)
  assert.equal(blog.json.pageSize, 100)
  assert.equal(blog.json.pages, 2)
  assert.deepEqual(blog.json.settings.overridden, ['pageSize', 'types.post.priority', 'types.page.exclude'])
  assert.deepEqual(blog.json.settings.types.find((t: any) => t.type === 'post'), { type: 'post', priority: 0.9, changefreq: 'weekly' })
  assert.ok(blog.json.excluded.some((x: any) => x.url === 'https://blog.test/about' && x.reason === 'type_excluded'))
  assert.deepEqual(blog.json.files.map((f: any) => [f.site, f.urls, f.pages]), [['main', 153, 1], ['blog', 152, 2]])
  const main = await mcp(readToken, 'seo_sitemap_check', { site: 'main', pageSize: 1 })
  const m = JSON.parse(main.result.content[0].text)
  assert.deepEqual(m.settings.overridden, [])
  assert.equal(m.settings.pageSize, 10_000)
  assert.equal(m.excluded.length, 0)
  assert.deepEqual([m.urls.length, m.pageSize, m.total, m.pages], [1, 1, 153, 153], 'one page of URLs; the file size is settings.pageSize')
  // Without a site: the first site's sitemap, like sitemap.xml without ?site=.
  const first = await call('GET', `/plugins/seo/${pid}/sitemap/check?limit=0`, { token: readToken })
  assert.equal(first.json.settings.site, 'main')
})

test('reset: a site entry holds the page\'s per-site keys; the entry goes when it is empty', async () => {
  const r = await crawling({ sites: [{ site: 'blog' }] })
  assert.equal(r.status, 200, r.text)
  assert.equal(app.plugins.projectSettings(app.project(pid), 'seo').options?.sites, undefined)
  assert.equal((await sitemapJson('blog')).json.find((e: any) => e.url === 'https://blog.test/blog/post-1').priority, 0.5)
  // A site entry with robots only: its sitemap goes back to the project's, its robots rules stay.
  assert.equal((await blogSitemap({ images: false }, { robots: { disallow: ['/drafts'] } })).status, 200)
  assert.equal((await crawling({ sites: [{ site: 'blog', robots: { disallow: ['/drafts'] } }] })).status, 200)
  assert.deepEqual(app.plugins.projectSettings(app.project(pid), 'seo').options?.sites, [{ site: 'blog', robots: { disallow: ['/drafts'] } }])
})

test('the settings page and the settings file round-trip a site\'s sitemap values', async () => {
  const sites = [{ site: 'blog', robots: { disallow: ['/drafts'] }, sitemap: { images: false, types: [{ type: 'post', changefreq: 'daily' }, { type: 'page', exclude: true }] } }]
  const put = await call('PUT', `/v1/projects/${pid}/plugins/seo/settings/crawling`, { body: { values: { sites } } })
  assert.equal(put.status, 200, put.text)
  assert.deepEqual(put.json.values.sites, sites)
  const file = await call('GET', `/v1/projects/${pid}/settings-file`, { token: adminToken })
  assert.equal(file.status, 200, file.text)
  assert.deepEqual(file.json.plugins.seo.options.sites, sites)
  // Clear it, push the file back (the owner; a token's push waits for approval), and the values return.
  assert.equal((await crawling({ sites: [{ site: 'blog' }] })).status, 200)
  assert.equal((await sitemapJson('blog')).json.find((e: any) => e.url === 'https://blog.test/blog/post-1').changeFrequency, 'weekly')
  const push = await call('PUT', `/v1/projects/${pid}/settings-file`, { body: file.json })
  assert.equal(push.status, 200, push.text)
  assert.deepEqual(app.plugins.projectSettings(app.project(pid), 'seo').options?.sites, sites)
  const blog = (await sitemapJson('blog')).json
  assert.equal(blog.find((e: any) => e.url === 'https://blog.test/blog/post-1').changeFrequency, 'daily')
  assert.equal(blog.find((e: any) => e.url === 'https://blog.test/blog/post-1').images, undefined)
})

// TES-982: a private file of the media library is in no sitemap, page metadata or structured data, whoever asked before.
test('a private image: not in the sitemap, the metadata or the JSON-LD, for visitors and website tokens', async () => {
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { force: true, schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }, { name: 'mainImage', type: 'image' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'landing', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  ] } } })
  assert.equal(deployed.status, 200, deployed.text)
  const upload = async (color: string, query = '') => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630"><rect width="1200" height="630" fill="${color}"/></svg>`
    const res = await http.request(`http://cms.test/p/${pid}/v1/assets/images/production?filename=x.svg${query}`, { method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'image/svg+xml' }, body: svg })
    assert.equal(res.status, 201)
    return ((await res.json()) as { document: { _id: string } }).document._id
  }
  const open = await upload('#123456'), secret = await upload('#654321', '&visibility=private')
  const image = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
  const r = await act([...create('post', 'with-open', { title: 'Open', slug: { current: 'with-open' }, mainImage: image(open) }), ...create('post', 'with-secret', { title: 'Secret', slug: { current: 'with-secret' }, mainImage: image(secret) })])
  assert.equal(r.status, 200, r.text)
  const hash = (id: string) => /[a-f0-9]{40}/.exec(id)![0]
  for (const token of [undefined, null, readToken]) { // the owner first: their answer must not be kept for the visitor
    const xml = [1, 2, 3].map((p) => call('GET', `/p/${pid}/v1/routes/production/sitemap.xml?site=main&page=${p}`, { token }))
    const text = (await Promise.all(xml)).map((x) => x.text).join('') + (await call('GET', `/p/${pid}/v1/routes/production/sitemap?site=main`, { token })).text
    if (token !== undefined) assert.ok(!text.includes(hash(secret)), 'the private image is not in the sitemap')
    assert.ok(text.includes(hash(open)), 'the public image is')
    const meta = await call('GET', `/plugins/seo/${pid}/meta?path=/blog/with-secret&site=main`, { token })
    assert.equal(meta.status, 200, meta.text)
    if (token !== undefined) assert.ok(!meta.text.includes(hash(secret)), 'nor in the metadata and the JSON-LD')
    assert.ok((await call('GET', `/plugins/seo/${pid}/meta?path=/blog/with-open&site=main`, { token })).text.includes(hash(open)))
  }
})
