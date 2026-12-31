// The plugins name a document by the field its type names it by (ctx.schema.titleField, the core's one rule,
// src/schema/title.ts), not only by `title` and `name`: the page title and the news of llms.txt, the label of a menu item,
// the lists of SEO insights. A page that has a title of its own keeps it: an upgrade changes no title a visitor sees.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-titles-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.register(['builtin:seo', 'builtin:menus', { use: resolve(import.meta.dirname, '../plugins/seo-insights/index.js'), enabled: true }])
const http = createHttpApp(app)
after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = '', pid = '', reader = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null } = {}) {
  const headers: Record<string, string> = opts.token ? { authorization: `Bearer ${opts.token}` } : opts.token === null ? {} : { cookie, 'x-csrf-token': csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text }
}
const publish = (id: string, type: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, slug: { current: id }, ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
const span = (text: string) => ({ _type: 'span', _key: text.slice(0, 4), text, marks: [] })

test('setup: a type named by its own field, and one whose label for editors is not its title', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Titles' } })
  csrf = s.json.csrfToken; pid = s.json.project.id
  const slug = { name: 'slug', type: 'slug' }
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'recipe', type: 'document', preview: { select: { title: 'dish' } }, fields: [{ name: 'dish', type: 'string', localized: true }, slug, { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'story' }] }] }] }] },
    { name: 'page', type: 'document', preview: { select: { title: 'internalName' } }, fields: [{ name: 'internalName', type: 'string' }, { name: 'title', type: 'string' }, slug] },
    { name: 'event', type: 'document', preview: { select: { title: 'code' } }, fields: [{ name: 'code', type: 'string', visibility: 'private' }, { name: 'title', type: 'string' }, slug] },
    { name: 'story', type: 'document', fields: [{ name: 'headline', type: 'string' }, slug] },
  ] } } })
  assert.equal(schema.status, 200, schema.text)
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }, { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', enabled: true }], defaultLanguage: 'en',
    routing: { strategy: 'prefix-except-default', trailingSlash: 'never' }, permalinks: { recipe: { pattern: '/recipes/{slug}' }, page: { pattern: '/{slug}' }, story: { pattern: '/news/{slug}' }, event: { pattern: '/events/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, i18n.text)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Kitchen', url: 'https://kitchen.test' }] } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { menus: true, 'seo-insights': true } } })).status, 200)
  const link = (ref: string) => ({ _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: ref } })
  const w = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [
    ...publish('award', 'story', { headline: 'We won an award' }),
    ...publish('goulash', 'recipe', { dish: { en: 'Beef goulash', de: 'Rindergulasch' }, body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [span('A stew. See '), { _type: 'mention', _key: 'm', _ref: 'award' }] }] }),
    ...publish('about', 'page', { internalName: 'About (2026 relaunch)', title: 'About our kitchen' }),
    ...publish('tasting', 'event', { code: 'EV-2026-07 (VIP)', title: 'Summer tasting' }),
    ...publish('unnamed', 'page', { title: 'Opening hours' }),
    ...publish('header-menu', 'menu', { title: 'Main', locations: ['header'], items: ['goulash', 'about', 'award'].map((ref) => ({ _key: ref, _type: 'menuItem', link: link(ref) })) }),
  ] } })
  assert.equal(w.status, 200, w.text)
  reader = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
})

test('SEO: the page title comes from the type\'s title field, else the usual ones; never from a private field', async () => {
  const title = async (path: string) => (await call('GET', `/plugins/seo/${pid}/meta?path=${path}`, { token: null })).json.title
  assert.equal(await title('/recipes/goulash'), 'Beef goulash')
  assert.equal(await title('/de/recipes/goulash'), 'Rindergulasch')
  assert.equal(await title('/about'), 'About (2026 relaunch)')
  assert.equal(await title('/unnamed'), 'Opening hours', 'the type\'s title field is empty')
  assert.equal(await title('/events/tasting'), 'Summer tasting', 'a private field never titles a public page')
  const strong = app.admin.createToken({ projectId: pid, label: 'website', permissions: ['content:read', 'content:read-drafts', 'content:private-fields'] as never }).secret
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?path=/events/tasting`, { token: strong })).json.title, 'Summer tasting', 'whoever asks')
  assert.equal(await title('/news/award'), 'We won an award')
  const a = (await call('GET', `/plugins/seo/${pid}/analyze?id=goulash`, { token: reader })).json
  assert.equal(a.title.text, 'Beef goulash')
  assert.equal((await call('GET', `/plugins/seo/${pid}/context?id=goulash&locale=en`, { token: reader })).json.i18n.titleField, 'dish')
  const llms = (await call('GET', `/plugins/seo/${pid}/llms.txt`, { token: null })).text
  const md = (await call('GET', `/plugins/seo/${pid}/md?path=/recipes/goulash`, { token: null })).text
  assert.match(md, /^# Beef goulash$/m)
  assert.match(md, /See \[We won an award\]\(https:\/\/kitchen\.test\/news\/award\)/, md)
  for (const t of ['[Beef goulash]', '[About (2026 relaunch)]', '[Opening hours]', '[Summer tasting]', '[We won an award]']) assert.ok(llms.includes(t), llms)
  assert.ok(!llms.includes('EV-2026-07'), llms)
})

test('Menus: an item without a label takes the title of its page, whatever field holds it', async () => {
  const labels = async (q = '') => (await call('GET', `/plugins/menus/${pid}/location/header${q}`, { token: null })).json.items.map((i: any) => i.label)
  assert.deepEqual(await labels(), ['Beef goulash', 'About our kitchen', 'We won an award'])
  assert.deepEqual((await labels('?lang=de'))[0], 'Rindergulasch')
  const draft = (await call('GET', `/plugins/menus/${pid}/location/header?perspective=drafts`, { token: reader })).json
  assert.deepEqual([draft.items[0].label, draft.issues], ['Beef goulash', []])
})

test('SEO insights: the lists and the title the checks read', async () => {
  const rows = (await call('GET', `/plugins/seo-insights/${pid}/orphans`, { token: reader })).json.items
  const links = (await call('GET', `/plugins/seo-insights/${pid}/documents/about/links`, { token: reader })).json
  const titles = Object.fromEntries(rows.map((r: any) => [r.id, r.title]))
  // The pages of the header menu are not unlinked, the two outside it are. Without the menu (unpublished) two are; award has a mention in goulash.
  assert.deepEqual(titles, { unnamed: 'Opening hours', tasting: 'Summer tasting' })
  assert.deepEqual([links.inMenu, links.inbound], [true, 0])
  await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.unpublish', publishedId: 'header-menu' }] } })
  const after = (await call('GET', `/plugins/seo-insights/${pid}/orphans`, { token: reader })).json.items
  // In lists for editors a document is called what the Studio calls it: by the field its type names.
  assert.deepEqual(Object.fromEntries(after.map((r: any) => [r.id, r.title])), { goulash: 'Beef goulash', about: 'About (2026 relaunch)', unnamed: 'Opening hours', tasting: 'Summer tasting' })
  const { seoTitleIn } = await import('../plugins/seo-insights/lib/data.js' as string)
  const ctx = { project: { defaultLocale: 'en', settings: {} }, schema: { titleField: (t: string) => ({ recipe: 'dish', page: 'internalName' })[t] ?? null } }
  assert.equal(seoTitleIn(ctx, { _type: 'recipe', dish: { en: 'Beef goulash', de: 'Rindergulasch' } }, 'de'), 'Rindergulasch')
  assert.equal(seoTitleIn(ctx, { _type: 'page', internalName: 'About (2026 relaunch)', title: 'About our kitchen' }, 'en'), 'About (2026 relaunch)', 'the title visitors see, by the SEO plugin\'s rule')
})
