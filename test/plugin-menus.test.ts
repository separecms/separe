// TES-727: the Menus plugin. Pure tree helpers, the schema types it merges, validators (locations, depth, labels),
// resolving a location (URLs per language and site, a site's own menu over a shared one, broken items left out and
// reported), weak links that let a page in a menu be unpublished or deleted, the routes and MCP tools with their
// denial paths, and a project with the plugin off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const lib = await import('../plugins/menus/studio/lib/menus.js' as string)

// ---------------------------------------------------------------- pure helpers

const tree = () => [
  { _key: 'a', label: 'A', children: [{ _key: 'a1', label: 'A1' }, { _key: 'a2', label: 'A2', children: [{ _key: 'a2x', label: 'A2x' }] }] },
  { _key: 'b', label: 'B' },
]
const keys = (items: any[]): unknown => items.map((i) => (i.children?.length ? [i._key, keys(i.children)] : i._key))

test('lib: move an item with its children, between levels; refuse a move into itself', () => {
  assert.deepEqual(keys(lib.moveItem(tree(), 'a2', null, 1)), [['a', ['a1']], ['a2', ['a2x']], 'b'])
  assert.deepEqual(keys(lib.moveItem(tree(), 'b', 'a1', 0)), [['a', [['a1', ['b']], ['a2', ['a2x']]]]])
  assert.deepEqual(keys(lib.moveItem(tree(), 'a1', 'a', 5)), [['a', [['a2', ['a2x']], 'a1']], 'b'])
  assert.deepEqual(keys(lib.moveItem(tree(), 'a', 'a2x', 0)), keys(tree()), 'into its own subtree: unchanged')
  assert.deepEqual(keys(lib.moveItem(tree(), 'nope', null, 0)), keys(tree()))
  assert.equal(lib.depthOf(tree()), 3)
  assert.equal(lib.countItems(tree()), 5)
  assert.deepEqual(keys(lib.updateItem(tree(), 'a2', () => null)), [['a', ['a1']], 'b'])
  assert.equal(lib.updateItem(tree(), 'a1', (i: any) => ({ ...i, label: 'X' }))[0].children[0].label, 'X')
})

test('lib: locations per site, and which menu wins a location', () => {
  const options = { locations: [{ name: 'header', title: 'Header' }, { name: 'Bad Name' }, { name: 'header' }], sites: [{ site: 'blog', locations: [{ name: 'sidebar', title: 'Sidebar' }] }, { site: 'shop', locations: [] }] }
  assert.deepEqual(lib.locationsFor(options, null).map((l: any) => l.name), ['header'])
  assert.deepEqual(lib.locationsFor(options, 'blog').map((l: any) => l.name), ['sidebar'])
  assert.deepEqual(lib.locationsFor(options, 'shop').map((l: any) => l.name), ['header'], 'an empty list uses the project\'s')
  const shared = { _id: 'm1', _sites: ['main', 'blog'], _updatedAt: '2026-01-02' }
  const own = { _id: 'm2', _sites: ['blog'], _updatedAt: '2026-01-01' }
  const old = { _id: 'm3', _sites: ['blog'], _updatedAt: '2025-01-01' }
  assert.equal(lib.pickMenu([shared, own], 'blog').menu._id, 'm2', 'a site\'s own menu wins over a shared one')
  assert.equal(lib.pickMenu([shared, own], 'main').menu._id, 'm1')
  assert.deepEqual(lib.pickMenu([shared, own, old], 'blog').others.map((m: any) => m._id), ['m3'], 'the same footing: a conflict')
  assert.equal(lib.pickMenu([], 'blog').menu, null)
  assert.equal(lib.labelText({ en: 'Hi', de: 'Hallo' }, 'de'), 'Hallo')
  assert.equal(lib.labelText({ en: 'Hi', de: '' }, 'de'), 'Hi')
})

test('next: the current page: the item itself or one below it, never a link to a place on the page', async () => {
  const { isActive } = await import('../plugins/menus/next.js' as string)
  const item = { href: '/about', children: [{ href: '/about/team' }] }
  assert.deepEqual([isActive(item, '/about/'), isActive(item, '/about/team'), isActive(item, '/')], [true, true, false])
  assert.equal(isActive({ href: '/' }, '/'), true)
  assert.equal(isActive({ href: '#contact' }, '/'), false)
  assert.equal(isActive({ href: 'https://other.test/about', external: true }, '/about'), false)
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-menus-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
let readToken = ''
let writeOnlyToken = ''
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
const mcp = async (token: string, name: string, args: unknown) => (await (await http.request('http://cms.test/mcp?toolsets=core,menus', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()) as any
const act = (actions: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions } })
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const location = (name: string, q = '', token: string | null = null) => call('GET', `/plugins/menus/${pid}/location/${name}${q}`, { token })
const validate = (id: string) => call('POST', `/p/${pid}/v1/data/validate/production`, { body: { ids: [id] } })
const typesOf = (r: Res): any[] => r.json.resolved?.types ?? r.json.schema?.types ?? []
const page = (ref: string) => ({ _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: ref } })

test('setup: a two-site project with pages in two languages; menus switched on', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Menus' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'page', type: 'document', siteScoped: true, fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug' }] },
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }, { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', enabled: true }],
    defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { page: { pattern: '/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, JSON.stringify(i18n.json))
  const sites = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }, { id: 'blog', name: 'Blog', url: 'https://blog.test' }] } })
  assert.equal(sites.status, 200, JSON.stringify(sites.json))
  // Off by default: no menu type, no routes.
  assert.equal(typesOf(await call('GET', `/v1/projects/${pid}/schema`)).some((t: any) => t.name === 'menu'), false)
  assert.equal((await location('header', '?site=main')).status, 404)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { menus: true } } })).status, 200)
  const r = await act([
    ...create('page', 'about', { title: { en: 'About', de: 'Über uns' }, slug: { current: 'about' }, _sites: ['main', 'blog'] }),
    ...create('page', 'team', { title: { en: 'Team', de: 'Team' }, slug: { current: 'team' }, _sites: ['main'] }),
    ...create('page', 'draft-only', { title: { en: 'Soon' }, slug: { current: 'soon' } }, false),
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 500))
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  writeOnlyToken = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
})

test('schema: the menu types are merged, site scoped, with a weak link', async () => {
  const types = typesOf(await call('GET', `/v1/projects/${pid}/schema`))
  const menu = types.find((t) => t.name === 'menu')
  assert.ok(menu, 'menu type merged')
  assert.equal(menu.siteScoped, true)
  const item = types.find((t) => t.name === 'menuItem')
  assert.equal(item.fields.find((f: any) => f.name === 'link').weak, true)
})

test('resolve: a location\'s menu with URLs per language; nested items; a label from the page', async () => {
  const r = await act(create('menu', 'main-menu', {
    title: 'Main', locations: ['header'], _sites: ['main', 'blog'],
    items: [
      { _key: 'i1', _type: 'menuItem', label: { en: 'Company', de: 'Firma' }, children: [
        { _key: 'i2', _type: 'menuItem', link: page('about') },
        { _key: 'i3', _type: 'menuItem', label: { en: 'Our team' }, link: page('team') },
      ] },
      { _key: 'i4', _type: 'menuItem', label: { en: 'Docs' }, link: { _type: 'link', kind: 'external', href: 'https://docs.test', newTab: true } },
    ],
  }))
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 500))
  const en = await location('header', '?site=main')
  assert.equal(en.status, 200, en.text)
  assert.equal(en.json.menu.id, 'main-menu')
  assert.equal(en.json.items[0].label, 'Company')
  assert.equal(en.json.items[0].href, null, 'a heading without a link')
  assert.deepEqual(en.json.items[0].children.map((c: any) => [c.label, c.href]), [['About', '/about'], ['Our team', '/team']])
  assert.deepEqual([en.json.items[1].href, en.json.items[1].newTab, en.json.items[1].external], ['https://docs.test', true, true])
  assert.equal(en.json.issues, undefined, 'anonymous callers get no issues')
  const de = await location('header', '?site=main&lang=de')
  assert.deepEqual(de.json.items[0].children.map((c: any) => [c.label, c.href]), [['Über uns', '/de/about'], ['Our team', '/de/team']])
  assert.match(String(en.headers.get('cache-tag') ?? en.headers.get('etag') ?? ''), /.+/, 'cacheable')
  // The team page is not on the blog site: its item is left out there, and reported to a reader.
  const blog = await location('header', '?site=blog', readToken)
  assert.deepEqual(blog.json.items[0].children.map((c: any) => c.label), ['About'])
  assert.deepEqual(blog.json.issues.map((i: any) => [i.key, i.problem, i.path]), [['i3', 'no_url', 'items[0].children[1]']])
})

test('resolve: a site\'s own menu wins over a shared one; unknown location, site and language answer with hints', async () => {
  await act(create('menu', 'blog-menu', { title: 'Blog', locations: ['header'], _sites: ['blog'], items: [{ _key: 'b1', _type: 'menuItem', link: page('about') }] }))
  assert.equal((await location('header', '?site=blog')).json.menu.id, 'blog-menu')
  assert.equal((await location('header', '?site=main')).json.menu.id, 'main-menu')
  const unknown = await location('sidebar', '?site=main')
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'menus_unknown_location')
  assert.match(unknown.json.error.hint, /header, footer/)
  const first = await location('header') // TES-960: like URLs, a request that names no site means the first one
  assert.deepEqual([first.status, first.json.site, first.json.menu.id], [200, 'main', 'main-menu'])
  assert.equal((await location('header', '?site=nope')).json.error.code, 'menus_unknown_site')
  assert.equal((await location('header', '?site=main&lang=fr')).json.error.code, 'menus_unknown_language')
  // A declared location without a menu: empty.
  const footer = await location('footer', '?site=main')
  assert.deepEqual([footer.status, footer.json.menu, footer.json.items], [200, null, []])
})

test('weak links: a page in a menu can be unpublished and deleted; the menu reports it and leaves the item out', async () => {
  const before = await call('GET', `/p/${pid}/v1/data/doc/production/about`)
  assert.equal(before.status, 200)
  const unpublish = await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'about' }])
  assert.equal(unpublish.status, 200, `unpublishing a page in a menu is allowed: ${unpublish.text.slice(0, 300)}`)
  const r = await location('header', '?site=main', readToken)
  assert.deepEqual(r.json.items[0].children.map((c: any) => c.label), ['Our team'])
  assert.deepEqual(r.json.issues.map((i: any) => [i.key, i.problem]), [['i2', 'target_unpublished']])
  // The validation of the menu warns about the missing target (a warning: the menu still publishes).
  const v = await validate('main-menu')
  const warning = v.json.results[0].warnings.find((w: any) => w.path === 'items[0].children[0].link.reference')
  assert.equal(warning?.code, 'reference_missing', v.text.slice(0, 800))
  assert.equal(v.json.results[0].valid, true, 'a warning: the menu still publishes')
  const del = await act([{ actionType: 'sanity.action.document.delete', publishedId: 'about' }])
  assert.equal(del.status, 200, `deleting a page in a menu is allowed: ${del.text.slice(0, 300)}`)
  const after = await location('header', '?site=main', readToken)
  assert.deepEqual(after.json.issues.map((i: any) => [i.key, i.problem]), [['i2', 'target_missing']])
  // A heading whose link broke but that has children stays as a heading; one without children goes.
  const blog = await location('header', '?site=blog', readToken)
  assert.deepEqual(blog.json.items, [])
  assert.deepEqual(blog.json.issues.map((i: any) => i.problem), ['target_missing'])
})

test('validators: undeclared locations and too-deep menus are reported', async () => {
  const deep = { _key: 'd1', _type: 'menuItem', label: { en: '1' }, children: [{ _key: 'd2', _type: 'menuItem', label: { en: '2' }, children: [{ _key: 'd3', _type: 'menuItem', label: { en: '3' }, children: [{ _key: 'd4', _type: 'menuItem', label: { en: '4' } }] }] }] }
  const r = await act(create('menu', 'bad-menu', { title: 'Bad', locations: ['sidebar'], _sites: ['main'], items: [deep, { _key: 'e1', _type: 'menuItem' }] }, false))
  assert.equal(r.status, 200, r.text.slice(0, 300))
  const v = await validate('drafts.bad-menu')
  const text = JSON.stringify(v.json)
  assert.match(text, /not a menu location/, text.slice(0, 800))
  assert.match(text, /nest at most 3 levels/)
  assert.match(text, /Give the item a label, or link it to a page/)
  await act([{ actionType: 'sanity.action.document.delete', publishedId: 'bad-menu' }])
})

test('routes: the overview and usage need content:read; drafts need content:read', async () => {
  assert.equal((await call('GET', `/plugins/menus/${pid}/locations`, { token: null })).status, 401)
  const denied = await call('GET', `/plugins/menus/${pid}/locations`, { token: writeOnlyToken })
  assert.equal(denied.status, 403, denied.text)
  assert.equal((await call('GET', `/plugins/menus/${pid}/usage/team`, { token: null })).status, 401)
  assert.equal((await location('header', '?site=main&perspective=drafts')).status, 401)
  const ov = await call('GET', `/plugins/menus/${pid}/locations`, { token: readToken })
  assert.equal(ov.status, 200, ov.text)
  const main = ov.json.sites.find((s: any) => s.site === 'main')
  assert.deepEqual(main.locations.map((l: any) => [l.name, l.menu?.id ?? null]), [['header', 'main-menu'], ['footer', null]])
  assert.equal(ov.json.maxDepth, 3)
  // The page shows each location's items as a tree; an agent's overview stays short.
  const header = main.locations.find((l: any) => l.name === 'header')
  assert.ok(header.items.some((i: any) => i.label && Array.isArray(i.children)), JSON.stringify(header.items))
  assert.deepEqual(main.locations.find((l: any) => l.name === 'footer').items, [])
  assert.ok(ov.json.all.some((m: any) => m.id === 'main-menu' && m.locations.includes('header')))
  const use = await call('GET', `/plugins/menus/${pid}/usage/team`, { token: readToken })
  assert.deepEqual(use.json.menus.map((m: any) => m.id), ['main-menu'])
})

test('MCP: menus_location and menus_overview are annotated read tools; a write-only token is refused', async () => {
  const list = await (await http.request('http://cms.test/mcp?toolsets=core,menus', { method: 'POST', headers: { authorization: `Bearer ${readToken}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json() as any
  const tool = list.result.tools.find((t: any) => t.name === 'menus_location')
  assert.ok(tool, 'menus_location listed')
  assert.equal(tool.annotations.readOnlyHint, true)
  const r = await mcp(readToken, 'menus_location', { location: 'header', site: 'main', lang: 'de' })
  assert.equal(r.result.isError ?? false, false, JSON.stringify(r).slice(0, 500))
  const out = JSON.parse(r.result.content[0].text)
  assert.equal(out.menu.id, 'main-menu')
  const denied = await mcp(writeOnlyToken, 'menus_location', { location: 'header', site: 'main' })
  assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied).slice(0, 300))
  const ov = await mcp(readToken, 'menus_overview', {})
  assert.doesNotMatch(JSON.stringify(ov), /"items"|\\"items\\"/)
  assert.equal(JSON.parse(ov.result.content[0].text).sites.length, 2)
})

test('options: location names are checked when saved', async () => {
  const bad = await call('PUT', `/v1/projects/${pid}/plugins/menus/settings/locations`, { body: { values: { locations: [{ _key: 'x', name: 'Header!', title: 'H' }] } } })
  assert.equal(bad.status, 422, bad.text.slice(0, 300))
  assert.equal(bad.json.error.details[0].path, 'locations[0].name')
  const twice = await call('PUT', `/v1/projects/${pid}/plugins/menus/settings/locations`, { body: { values: { locations: [{ _key: 'a', name: 'header', title: 'A' }, { _key: 'b', name: 'header', title: 'B' }] } } })
  assert.equal(twice.status, 422, twice.text.slice(0, 300))
  assert.match(twice.text, /listed twice/)
  const ok = await call('PUT', `/v1/projects/${pid}/plugins/menus/settings/locations`, { body: { values: { locations: [{ _key: 'h', name: 'header', title: 'Header' }, { _key: 's', name: 'sidebar', title: 'Sidebar' }] } } })
  assert.equal(ok.status, 200, ok.text.slice(0, 300))
  assert.equal((await location('sidebar', '?site=main')).status, 200)
})

test('switched off: the menu type and the routes go away; the menus stay in the dataset', async () => {
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { menus: false } } })).status, 200)
  assert.equal((await location('header', '?site=main')).status, 404)
  const types = typesOf(await call('GET', `/v1/projects/${pid}/schema`))
  assert.equal(types.some((t) => t.name === 'menu'), false)
})
