// SEO insights in a project with several websites, and for callers with different rights: a domain property counts only the
// site's own pages, a path in a page is a path of that page's site, one site's data goes without touching a site whose id
// starts the same, and the link suggestions everybody shares hold no word of a private field. Mock transport, no network.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

process.env.NODE_ENV = 'test'
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
const ROOT = resolve(import.meta.dirname, '..')
const lib = (f: string) => import(join(ROOT, 'plugins/seo-insights/lib', f) as string)
const sync = await lib('sync.js')
const data = await lib('data.js')

test('sync: other sites\' pages under a domain property are left out of the pages, the daily totals and the queries', async () => {
  const asked: any[] = []
  const client = { query: async (property: string, req: any) => { asked.push({ property, ...req }); return [] } }
  await sync.fetchSite(client, ['sc-domain:example.com'], sync.windows(Date.now()), { exclude: ['https://shop.example.com', 'https://other.test'] })
  assert.ok(asked.length > 13)
  for (const q of asked) assert.deepEqual(q.dimensionFilterGroups, [{ groupType: 'and', filters: [{ dimension: 'page', operator: 'excludingRegex', expression: '^https://shop\\.example\\.com/' }] }], JSON.stringify(q.dimensions))
  asked.length = 0
  await sync.fetchSite(client, ['https://www.example.com/'], sync.windows(Date.now()), { exclude: ['https://shop.example.com'] })
  assert.ok(asked.every((q) => q.dimensionFilterGroups === undefined), 'a property that covers no other site is read as it is')
})

test('routeMap: every page of a large site has its document', () => {
  const N = 25_000
  const list = ({ limit, offset }: { limit: number; offset: number }) => {
    const n = Math.min(limit, 10_000) // the core gives at most 10,000 routes a call
    return { items: Array.from({ length: Math.min(n, N - offset) }, (_, i) => ({ id: `p${offset + i}`, type: 'post', lang: 'en', path: `/p${offset + i}`, url: `https://big.test/p${offset + i}`, segments: [`p${offset + i}`], kind: 'document' })), next: offset + n < N ? offset + n : null }
  }
  const map = data.routeMap({ routes: { sites: () => [{ id: 'main', url: 'https://big.test' }], list } })
  assert.equal(map.rows.length, N)
  assert.equal(map.byUrl.get(`https://big.test/p${N - 1}`)?.id, `p${N - 1}`)
})

test('dropData: a site\'s data goes, not that of a site whose id starts the same', () => {
  const m = new Map<string, unknown>([['site:shop', 1], ['pages:shop:a:0', 1], ['site:shop-de', 1], ['pages:shop-de:a:0', 1], ['status', 1]])
  const store = { list: (p: string) => [...m.keys()].filter((k) => k.startsWith(p)).map((key) => ({ key })), delete: (k: string) => m.delete(k) }
  sync.dropData({ store }, 'shop')
  assert.deepEqual([...m.keys()], ['site:shop-de', 'pages:shop-de:a:0', 'status'])
  sync.dropData({ store })
  assert.deepEqual([...m.keys()], ['status'])
})

const dir = mkdtempSync(join(tmpdir(), 'separe-insights-sites-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.register([{ use: join(ROOT, 'plugins/seo-insights/index.js'), enabled: true }])
const http = createHttpApp(app)
after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })
let cookie = '', csrf = '', pid = ''
async function call(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (!token && set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text), text } } catch { return { status: res.status, json: text as any, text } }
}
const P = (path: string) => `/plugins/seo-insights/${pid}${path}`
const block = (key: string, text: string, href?: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: href ? [{ _type: 'link', _key: 'l', href }] : [], children: [{ _type: 'span', _key: 's', text, marks: href ? ['l'] : [] }] })

test('two sites on one domain: each has its own totals, and a link in the second site counts there', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Sites' })
  csrf = s.json.csrfToken; pid = s.json.project.id
  const ok = async (r: ReturnType<typeof call>) => { const x = await r; assert.equal(x.status, 200, x.text) }
  await ok(call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [{ name: 'page', type: 'document', siteScoped: true, fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'notes', type: 'text', visibility: 'private' },
  ] }] } }))
  await ok(call('PATCH', `/v1/projects/${pid}/i18n`, { i18n: { permalinks: { page: { pattern: '/{slug}' } } } }))
  await ok(call('PUT', `/v1/projects/${pid}/sites`, { sites: [{ id: 'main', name: 'Main', url: 'https://example.test' }, { id: 'shop', name: 'Shop', url: 'https://shop.example.test' }] }))
  await ok(call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'seo-insights': true } }))
  const page = (id: string, site: string, title: string, body: unknown[], notes?: string) => [
    { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'page', _sites: [site], title, slug: { current: id }, body, ...(notes ? { notes } : {}) } }, { actionType: 'sanity.action.document.publish', publishedId: id }]
  const secret = 'Zanzibar zanzibar zanzibar margin margin margin'
  await ok(call('POST', `/p/${pid}/v1/data/actions/production`, { actions: [
    ...page('coffee', 'main', 'Coffee beans', [block('a', 'Fresh coffee beans from small farms.')], secret),
    ...page('roasting', 'main', 'Roasting coffee', [block('b', 'How we roast coffee beans every morning.')], secret),
    ...page('mugs', 'shop', 'Coffee mugs', [block('c', 'Mugs for coffee.', '/kettles')]),
    ...page('kettles', 'shop', 'Kettles', [block('d', 'Kettles for coffee and tea.')]),
  ] }))
  await ok(call('PUT', '/v1/instance/plugins/seo-insights/settings/connection', { values: { serviceAccountKey: 'mock' } }))
  await ok(call('POST', P('/sync')))
  const sites = await Promise.all(['main', 'shop'].map(async (id) => (await call('GET', P(`/site?site=${id}`))).json))
  assert.deepEqual(sites.map((x) => x.properties), [['sc-domain:example.test'], ['sc-domain:shop.example.test']])
  for (const x of sites) {
    const own = (await call('GET', P(`/pages?site=${x.site}`))).json.items
    assert.equal(own.length, 2)
    assert.equal(x.current.impressions, own.reduce((n: number, p: any) => n + p.current.impressions, 0), `the totals of ${x.site} are those of its own pages`)
  }
  assert.ok(!sites[0].queries.some((q: any) => /mugs|kettles/.test(q.query)), JSON.stringify(sites[0].queries))
  const orphans = (await call('GET', P('/orphans?site=shop'))).json.items.map((x: any) => x.id)
  assert.deepEqual(orphans, ['mugs'], 'mugs links to /kettles of its own site')
  assert.deepEqual((await call('GET', P('/orphans'))).json.items.map((x: any) => x.id).sort(), ['coffee', 'roasting'], 'without a site: the first one')
  assert.equal((await call('GET', P('/orphans?site=nope'))).status, 404)
})

test('link suggestions are read as a visitor sees the pages: no word of a private field, whoever asks first', async () => {
  const owner = (await call('GET', P('/documents/coffee/links'))).json
  const reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  const r = (await call('GET', P('/documents/coffee/links'), undefined, reader)).json
  assert.ok(r.linkTo.some((x: any) => x.id === 'roasting'), JSON.stringify(r))
  for (const x of [...owner.linkTo, ...owner.linkFrom, ...r.linkTo, ...r.linkFrom]) assert.ok(!x.shared.some((w: string) => /zanzibar|margin/.test(w)), JSON.stringify(x))
})
