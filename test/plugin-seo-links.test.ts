// TES-563: the link check of the SEO plugin. Links between the project's pages are resolved when somebody asks; links to
// other websites are asked by a background job, only where the project turned that on, and only links of public pages.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { allowedHosts } from '../src/plugins/manifest.ts'

const lib = await import('../plugins/seo/studio/lib/links.js' as string)
const links = await import('../plugins/seo/server/links.js' as string)

// A website that answers for the outside world (private addresses are allowed on a server with a loopback address).
const asked: string[] = []
let flaky = 500
const web: Server = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`)
  const path = req.url!
  if (path === '/gone') { res.statusCode = 404 } else if (path === '/moved') { res.statusCode = 301; res.setHeader('location', '/new') } else if (path === '/flaky') { res.statusCode = flaky }
  else if (path === '/no-head') { res.statusCode = req.method === 'HEAD' ? 405 : 200 } else if (path === '/login') { res.statusCode = 403 }
  res.end()
})
await new Promise<void>((r) => web.listen(0, '127.0.0.1', r))
const WEB = `http://127.0.0.1:${(web.address() as { port: number }).port}`

const dir = mkdtempSync(join(tmpdir(), 'separe-seo-links-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://localhost:4499' }))
app.setupToken = 'setup-1'
await app.plugins.register(['builtin:seo'])
const http = createHttpApp(app)
after(async () => { web.close(); await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = ''
async function call(method: string, path: string, o: { body?: unknown; token?: string | null } = {}) {
  const headers: Record<string, string> = { ...(o.token === undefined ? { cookie, 'x-csrf-token': csrf } : o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}) }
  const res = await http.request(`http://localhost:4499${path}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (o.token === undefined && set?.startsWith('separe_session')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text }
}
const ok = async (...a: Parameters<typeof call>) => { const r = await call(...a); assert.ok(r.status < 300, `${a[0]} ${a[1]}: ${r.status} ${r.text.slice(0, 300)}`); return r.json }

const s = await ok('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Links' } })
csrf = s.csrfToken
const pid = s.project.id as string
const secret = (permissions: string[]) => app.admin.createToken({ projectId: pid, label: permissions.join(), permissions: permissions as never }).secret
const reader = secret(['content:read']), writer = secret(['content:read', 'content:write']), intake = secret(['content:create'])
await ok('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' },
  { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'buttons', type: 'array', of: [{ type: 'object', name: 'linkButton', fields: [{ name: 'label', type: 'string' }, { name: 'url', type: 'string' }] }] }] },
{ name: 'note', type: 'document', private: true, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }] } } })
await ok('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { post: { pattern: '/blog/{slug}' } } } } })
await ok('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Links', url: 'https://links.test' }] } })

const text = (...list: [string, Record<string, unknown>][]) => [{ _type: 'block', _key: 'b', style: 'normal', children: list.map(([t], i) => ({ _type: 'span', _key: `s${i}`, text: t, marks: [`m${i}`] })), markDefs: list.map(([, d], i) => ({ _key: `m${i}`, _type: 'link', ...d })) }]
const post = (id: string, slug: string, more: Record<string, unknown> = {}) => ({ createOrReplace: { _id: id, _type: 'post', title: `Post ${id}`, slug: { _type: 'slug', current: slug }, ...more } })
const mutate = (...mutations: unknown[]) => ok('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations } })
await mutate(post('target', 'coffee'), post('a', 'a', {
  body: text(['the old guide', { href: '/old-blog/coffee' }], ['gone', { href: 'https://links.test/nothing-here' }], ['fine', { href: '/blog/coffee#top' }], ['mail', { href: 'mailto:a@b.test' }], ['draft', { _type: 'internalLink', reference: { _type: 'reference', _ref: 'hidden', _weak: true } }], ['ok', { href: `${WEB}/ok` }], ['dead', { href: `${WEB}/gone` }]),
  buttons: [{ _type: 'linkButton', _key: 'x', label: 'Moved', url: `${WEB}/moved` }, { _type: 'linkButton', _key: 'y', label: 'File', url: '/files/menu.pdf' }, { _type: 'linkButton', _key: 'z', label: 'Flaky', url: `${WEB}/flaky` }],
}), post('b', 'b', { body: text(['again', { href: '/old-blog/coffee' }], ['no head', { href: `${WEB}/no-head` }], ['login', { href: `${WEB}/login` }]) }),
{ create: { _id: 'secret', _type: 'note', title: 'Internal', body: text(['private', { href: `${WEB}/only-in-a-private-note` }]) } },
{ create: { _id: 'drafts.wip', _type: 'post', title: 'Draft', slug: { _type: 'slug', current: 'wip' }, body: text(['draft', { href: `${WEB}/only-in-a-draft` }]) } })
await ok('POST', `/v1/projects/${pid}/redirects/production`, { body: { from: '/promo', to: '/blog/coffee' } })
await mutate(post('c', 'c', { body: text(['promo', { href: '/promo' }]) }))
const P = `/plugins/seo/${pid}`
const byCode = (r: any) => Object.fromEntries(Object.entries(r.counts).filter(([, n]) => n))

test('the links of a document: rich text, mentions and link fields, without hidden sections and the SEO field', () => {
  const doc = { _id: 'x', seo: { canonical: 'https://x.test', href: '/no' }, hero: { _type: 'hero', image: { _type: 'image', url: 'https://cdn.test/a.png' }, cta: { url: '/go', label: 'Go' } },
    sections: [{ _hidden: true, href: '/hidden' }, { href: ' /shown ', text: 'Shown' }], body: text(['two', { href: '/a' }], ['', { href: '' }]) }
  assert.deepEqual(lib.linksIn(doc), [
    { href: '/go', ref: null, text: 'Go', path: 'hero.cta' }, { href: '/shown', ref: null, text: 'Shown', path: 'sections[1]' }, { href: '/a', ref: null, text: 'two', path: 'body[0]' }])
  const hosts = new Map([['x.test', 'main']])
  assert.deepEqual(['/a?b=1#c', 'https://X.test/a', '/f/menu.pdf', '/page.html', '//cdn.test/a', 'https://y.test/#x', '#top', 'mailto:a@b.c', 'tel:1', 'javascript:alert(1)', 'example.com', 'https://u:p@y.test/'].map((h) => lib.readLink(h, hosts)).map((r: any) => (r ? `${r.kind} ${r.url ?? r.host + r.path}` : null)), [
    'page /a?b=1', 'page x.test/a', 'file /f/menu.pdf', 'page /page.html', 'web https://cdn.test/a', 'web https://y.test/', null, null, null, null, null, null])
})

test('links between the pages are resolved without a request: missing, not published, redirected, and the page that moved', async () => {
  const r = await ok('GET', `${P}/links?site=main`, { token: reader })
  assert.deepEqual(byCode(r), { missing_page: 2, unpublished: 1, redirected: 1 })
  assert.deepEqual([r.external.enabled, r.external.links, asked.length], [false, null, 0], 'no website was asked')
  const old = r.items[0]
  assert.deepEqual([old.code, old.href, old.count, old.pages.map((p: any) => p.id).sort(), old.pages[0].text !== ''], ['missing_page', '/old-blog/coffee', 2, ['a', 'b'], true])
  assert.deepEqual(old.suggestion, { id: 'target', url: 'https://links.test/blog/coffee', redirect: { from: '/old-blog/coffee', to: '/blog/coffee', site: 'main' } })
  assert.deepEqual(r.redirects, [old.suggestion.redirect])
  assert.equal(r.items.find((i: any) => i.code === 'redirected').to, '/blog/coffee')
  assert.equal(r.items.find((i: any) => i.code === 'unpublished').ref, 'hidden')
  assert.ok(!JSON.stringify(r).includes('private') && !JSON.stringify(r).includes('only-in'), 'private documents and drafts are not read')
  const one = await ok('GET', `${P}/links?site=main&code=missing_page&pageSize=1&page=2`, { token: reader })
  assert.deepEqual([one.total, one.pages, one.items.length], [2, 2, 1])
  assert.equal((await call('GET', `${P}/links?code=nope`, { token: reader })).status, 400)
  // The redirect it proposes fixes the link.
  await ok('POST', `/v1/projects/${pid}/redirects/production`, { body: old.suggestion.redirect })
  assert.deepEqual(byCode(await ok('GET', `${P}/links`, { token: reader })), { missing_page: 1, unpublished: 1, redirected: 2 })
})

test('who may read the list and start a check', async () => {
  assert.equal((await call('GET', `${P}/links`, { token: null })).status, 401)
  assert.equal((await call('GET', `${P}/links`, { token: intake })).status, 403)
  assert.equal((await call('POST', `${P}/links/check`, { token: null, body: {} })).status, 401)
  assert.equal((await call('POST', `${P}/links/check`, { token: reader, body: {} })).status, 403)
  const off = await call('POST', `${P}/links/check`, { token: writer, body: {} })
  assert.deepEqual([off.status, off.json.error.code], [409, 'seo_external_links_off'])
})

test('links to other websites: only when turned on, only of public pages, and a failure counts when it happens twice', async () => {
  await ok('PUT', `/v1/projects/${pid}/plugins/seo/settings/analysis`, { body: { values: { externalLinks: true } } })
  const first = await ok('GET', `${P}/links`, { token: reader })
  assert.deepEqual([first.external.enabled, first.external.checkedAt, asked.length], [true, null, 0], 'looking at the list asks nobody')
  const lp = app.plugins.plugins.get('seo')!
  const user = { kind: 'user', user: app.admin.userByEmail('o@test.dev')! } as never
  const run = (payload?: unknown) => links.runLinkJob({ ctx: app.plugins.context(lp, app.project(pid), app.dataset(app.project(pid)), app.identity.access(user, pid)), payload })
  await run()
  assert.ok(!asked.some((a) => a.includes('only-in')), asked.join())
  assert.deepEqual(asked.filter((a) => a.endsWith('/no-head')), ['HEAD /no-head', 'GET /no-head'])
  const r = await ok('GET', `${P}/links`, { token: reader })
  assert.deepEqual(byCode(r), { missing_page: 1, unpublished: 1, broken: 1, redirected: 2, moved: 1 }, 'a refusal is no broken link, one failure is none yet')
  assert.deepEqual([r.items.find((i: any) => i.code === 'broken').status, r.items.find((i: any) => i.code === 'moved').to], [404, `${WEB}/new`])
  assert.ok(r.external.checkedAt)
  // The next run asks only what failed.
  asked.length = 0
  await run()
  assert.deepEqual([...new Set(asked.map((a) => a.split(' ')[1]))], ['/flaky'])
  // The file on the project's own website (links.test does not exist) is asked like any other address.
  const down = async () => (await ok('GET', `${P}/links?code=unreachable`, { token: reader })).items.map((i: any) => i.href.replace(WEB, '')).sort()
  assert.deepEqual(await down(), ['/files/menu.pdf', '/flaky'])
  flaky = 200
  await run()
  assert.deepEqual(await down(), ['/files/menu.pdf'])
  assert.equal((await call('POST', `${P}/links/check`, { token: writer, body: {} })).status, 202)

  // The analysis, the editor's context and the site audit name them too.
  const a = await ok('GET', `${P}/analyze?id=a`, { token: reader })
  const broken = a.checks.find((c: any) => c.id === 'links-broken')
  assert.deepEqual([broken.status, broken.path, /4 links lead nowhere/.test(broken.message)], ['problem', 'body[0]', true], broken.message)
  assert.ok(a.checks.some((c: any) => c.id === 'links-redirected'))
  assert.equal((await ok('GET', `${P}/context?id=a&locale=en`, { token: reader })).linkIssues.length, 6)
  assert.deepEqual((await ok('GET', `${P}/context?id=target&locale=en`, { token: reader })).linkIssues, [])
  assert.deepEqual((await ok('GET', `${P}/audit`, { token: reader })).issues.find((i: any) => i.code === 'broken_links').documents, ['a'])

  // Agents: the same list from seo_audit, and only while the option is on may the plugin call any host.
  const viaMcp = await call('POST', '/mcp?toolsets=seo', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'seo_audit', arguments: { project: pid, links: true, code: 'broken' } } } })
  assert.deepEqual(viaMcp.json.result.structuredContent.items.map((i: any) => [i.code, i.href]), [['broken', `${WEB}/gone`]], viaMcp.text.slice(0, 300))
  assert.deepEqual([allowedHosts(lp.manifest, { externalLinks: true }).includes('*'), allowedHosts(lp.manifest, {}).includes('*')], [true, false])

  // Turned off again, the next run forgets what the web answered.
  await ok('PUT', `/v1/projects/${pid}/plugins/seo/settings/analysis`, { body: { values: { externalLinks: false } } })
  asked.length = 0
  await run()
  assert.equal(asked.length, 0)
  assert.equal(app.plugins.context(lp, app.project(pid), null, null as never).store.list('link').length, 0)
  assert.deepEqual(app.plugins.plugins.get('seo')!.health.errors, [])
})
