// WS-K 0.5 (TES-247, TES-248): per-field translate options, translation sync, copy between locales, the UI
// dictionary, the redirect manager, permalink date tokens, `?lang=` URLs and pathnames for app-defined routes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { buildRouteIndex, routingConfigs, publicConfig, documentPaths, routingConfig, type I18nSettings, type RouteDoc, type TypeLike } from '../src/i18n/permalinks.ts'
import { checkI18n } from '../src/i18n/settings.ts'
import { createClient } from '../sdk/index.js'
import { resolve } from '../src/i18n/resolver.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { applySync } from '../src/i18n/sync.ts'
import { formatMessage, createTranslator, compileRedirects, matchRedirect, redirectLoops, checkRedirect, placeholdersOf } from '../sdk/i18n.js'
import { routeRequest, localePath } from '../sdk/next/index.js'
import { createFetchHelpers } from '../sdk/next/fetch.js' // defineLive() minus <SepareLive/> (react)
import { createRevalidateHandler } from '../sdk/next/revalidate.js'
import { signBody } from '../src/channels/transport.ts'

// ---------------------------------------------------------------- engine: date tokens, ?lang=, pathnames

const lang = (id: string, tag: string) => ({ id, tag, title: id, nativeName: id, enabled: true })
const I18N = (over: Partial<I18nSettings> = {}): I18nSettings => ({
  languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en',
  routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
  permalinks: { post: { pattern: '/news/{yyyy}/{mm}/{slug}', localized: { sk: '/spravy/{yyyy}/{slug}' }, archive: true }, page: { pattern: '/{slug}' } },
  ...over,
})
const TYPES: TypeLike[] = [
  { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
]
const slug = (current: string) => ({ _type: 'slug', current })
const DOCS: RouteDoc[] = [
  { _id: 'hello', _type: 'post', _createdAt: '2026-01-04', _lang: 'en', slug: slug('hello'), publishedAt: '2026-03-09T23:30:00Z' },
  { _id: 'hello--sk', _type: 'post', _createdAt: '2026-01-05', _lang: 'sk', _translationOf: 'hello', slug: slug('ahoj'), publishedAt: '2026-03-09T23:30:00Z' },
  { _id: 'undated', _type: 'post', _createdAt: '2025-12-24T10:00:00Z', _lang: 'en', slug: slug('undated') },
  { _id: 'about', _type: 'page', _createdAt: '2026-01-01', title: 'About', slug: slug('about') },
]
const idx = (over: Partial<I18nSettings> = {}) => buildRouteIndex({ configs: routingConfigs({ i18n: I18N(over), preview: { url: 'https://example.com/x' } }), types: TYPES, docs: DOCS })
const pathsOf = (i: ReturnType<typeof idx>, id: string) => Object.fromEntries(i.rows.filter((r) => r.docId === id).map((r) => [r.lang, r.path]))

test('engine: {yyyy}/{mm}/{dd} from publishedAt (UTC), else _createdAt; archive base stops at the first token', () => {
  const i = idx()
  assert.deepEqual(pathsOf(i, 'hello'), { en: '/news/2026/03/hello' })
  assert.deepEqual(pathsOf(i, 'hello--sk'), { sk: '/sk/spravy/2026/ahoj' })
  assert.deepEqual(pathsOf(i, 'undated'), { en: '/news/2025/12/undated' })
  assert.ok(i.rows.some((r) => r.kind === 'archive' && r.path === '/news'))
  // An explicit dateField must be a date/datetime field.
  const issues = checkI18n({ ...I18N(), permalinks: { post: { pattern: '/n/{dd}/{slug}', dateField: 'title' } } }, { types: TYPES })
  assert.ok(issues.some((x) => x.path === 'i18n.permalinks.post.dateField'))
  assert.deepEqual(checkI18n(I18N(), { types: TYPES }), [])
  assert.ok(checkI18n({ ...I18N(), permalinks: { post: { pattern: '/n/{year}/{slug}' } } }, { types: TYPES }).some((x) => x.path === 'i18n.permalinks.post.pattern'))
  // The Studio preview (documentPaths) without any date reports date_missing.
  const cfg = routingConfig({ i18n: I18N() })
  const out = documentPaths(cfg, TYPES[0], { _id: 'new', _type: 'post', _lang: 'en', slug: slug('x') }, { doc: () => undefined })
  assert.equal(out[0].problemCode, 'date_missing')
})

test('engine: strategy "query" keeps one path per document and adds ?lang= for other languages', () => {
  const i = idx({ routing: { strategy: 'query', trailingSlash: 'never' }, permalinks: { page: { pattern: '/{slug}' } } })
  const pages = DOCS.map((d) => d._type === 'page' ? d : null).filter(Boolean)
  assert.equal(pages.length, 1)
  const docs = [...DOCS, { _id: 'about-sk', _type: 'page', _createdAt: '2026-01-02', title: 'O nás', slug: slug('o-nas') }]
  const q = buildRouteIndex({ configs: routingConfigs({ i18n: I18N({ routing: { strategy: 'query', trailingSlash: 'never' } }) }), types: TYPES, docs })
  assert.deepEqual(pathsOf(q, 'hello--sk'), { sk: '/spravy/2026/ahoj?lang=sk' })
  assert.deepEqual(pathsOf(q, 'hello'), { en: '/news/2026/03/hello' })
  const r = resolve(q, { path: '/spravy/2026/ahoj?lang=sk' })
  assert.equal(r.status, 200)
  assert.equal((r as any).id, 'hello--sk')
  assert.deepEqual((r as any).segments, ['spravy', '2026', 'ahoj'])
  assert.equal((r as any).switcher.find((s: any) => s.lang === 'en').url, '/news/2026/03/hello')
  // Language-relative resolve (what a [lang]/[[...path]] page sends) and the default language without a parameter.
  assert.equal((resolve(q, { path: '/spravy/2026/ahoj', lang: 'sk' }) as any).id, 'hello--sk')
  assert.deepEqual(resolve(q, { path: '/news/2026/03/hello?lang=en' }), { status: 308, redirect: '/news/2026/03/hello', site: '', lang: 'en', reason: 'canonical' })
  assert.equal((resolve(q, { path: '/news/2026/03/hello?lang=xx' }) as any).redirect, '/news/2026/03/hello')
  assert.equal(resolve(q, { path: '/?lang=sk' }).status, 200)
  assert.equal(publicConfig(q.config()!).queryParam, 'lang')
  assert.deepEqual(checkI18n(I18N({ routing: { strategy: 'query', trailingSlash: 'never', queryParam: 'locale' } }), { types: TYPES }), [])
  assert.ok(checkI18n(I18N({ routing: { strategy: 'query', trailingSlash: 'never', queryParam: 'Bad Param' } }), { types: TYPES }).some((x) => x.path === 'i18n.routing.queryParam'))
  void i
})

test('engine: pathnames route app-defined pages per language, with params, alternates and 308s', () => {
  const pathnames = { '/contact': { sk: '/kontakt' }, '/shop/{category}': { sk: '/obchod/{category}' }, '/search': '/search' }
  const i = idx({ pathnames })
  const contact = resolve(i, { path: '/sk/kontakt' }) as any
  assert.equal(contact.status, 200)
  assert.equal(contact.kind, 'app')
  assert.equal(contact.route, '/contact')
  assert.deepEqual(contact.alternates.map((a: any) => a.url), ['https://example.com/contact', 'https://example.com/sk/kontakt'])
  assert.deepEqual(resolve(i, { path: '/sk/contact' }), { status: 308, redirect: '/sk/kontakt', site: '', lang: 'sk', reason: 'canonical' })
  const shop = resolve(i, { path: '/sk/obchod/topanky' }) as any
  assert.equal(shop.kind, 'app')
  assert.deepEqual(shop.params, { category: 'topanky' })
  assert.equal(shop.switcher.find((s: any) => s.lang === 'en').url, '/shop/topanky')
  assert.equal((resolve(i, { path: '/sk/shop/topanky' }) as any).redirect, '/sk/obchod/topanky')
  // A document keeps a path it shares with an app route; app routes are not static params of the catch-all.
  const clash = idx({ pathnames: { '/about': { sk: '/o-nas' } } })
  assert.equal((resolve(clash, { path: '/about' }) as any).kind, 'document')
  assert.equal(i.rows.filter((r) => r.kind === 'app').length, 4) // /contact + /search in en and sk
  const pc = publicConfig(i.config()!)
  assert.deepEqual(pc.pathnames!['/contact'], { en: '/contact', sk: '/kontakt' })
  // Validation: same params in every language, known languages, valid segments, no duplicates.
  const bad = checkI18n(I18N({ pathnames: { '/shop/{category}': { sk: '/obchod/{id}' }, '/x': { de: '/y' }, 'nope': '/z', '/a': { sk: '/kontakt' }, '/contact': { sk: '/kontakt' } } as any }), { types: TYPES })
  for (const p of ['i18n.pathnames./shop/{category}.sk', 'i18n.pathnames./x.de', 'i18n.pathnames.nope']) assert.ok(bad.some((x) => x.path === p), p)
  assert.ok(bad.some((x) => /also the path of/.test(x.message)))
})

// ---------------------------------------------------------------- sdk/i18n.js: messages and redirects

test('sdk: formatMessage with placeholders, plural forms per language and number formatting', () => {
  const items = { one: '{count} položka', few: '{count} položky', other: '{count} položiek' }
  assert.equal(formatMessage(items, { count: 1 }, 'sk-SK'), '1 položka')
  assert.equal(formatMessage(items, { count: 3 }, 'sk-SK'), '3 položky')
  assert.equal(formatMessage(items, { count: 12 }, 'sk-SK'), '12 položiek')
  assert.equal(formatMessage({ zero: 'Nothing', one: '{count} item', other: '{count} items' }, { count: 0 }, 'en'), 'Nothing')
  assert.equal(formatMessage('{count} items', { count: 1234 }, 'en-US'), '1,234 items')
  assert.equal(formatMessage('Hi {name}, {unknown}', { name: 'Ada' }), 'Hi Ada, {unknown}')
  const missing: string[] = []
  const t = createTranslator({ 'nav.contact': 'Kontakt' }, { locale: 'sk', onMissing: (k) => missing.push(k) })
  assert.equal(t('nav.contact'), 'Kontakt')
  assert.equal(t('nav.blog'), 'nav.blog')
  assert.equal(t('nav.blog', {}, 'Blog'), 'Blog')
  assert.deepEqual(missing, ['nav.blog', 'nav.blog'])
  assert.deepEqual(placeholdersOf(items), ['count'])
})

test('sdk: redirect matching (exact, regex captures, scope, query) and loop detection', () => {
  const c = compileRedirects([
    { id: 'a', from: '/Old-Page/', to: '/new-page', status: 301 },
    { id: 'b', from: '^/blog/(\\d{4})/(?<slug>[a-z-]+)$', to: '/news/$1/$<slug>', match: 'regex' },
    { id: 'c', from: '/promo', to: 'https://shop.example.com/sale', status: 302, site: 'shop' },
    { id: 'd', from: '/sk/stare', to: '/sk/nove', lang: 'sk' },
    { id: 'e', from: '/off', to: '/x', enabled: false },
  ])
  assert.deepEqual(matchRedirect(c, { path: '/old-page?utm=1' }), { to: '/new-page?utm=1', status: 301, id: 'a' })
  assert.deepEqual(matchRedirect(c, { path: '/blog/2024/hello-world' }), { to: '/news/2024/hello-world', status: 308, id: 'b' })
  assert.equal(matchRedirect(c, { path: '/promo' }), null)
  assert.equal(matchRedirect(c, { path: '/promo', site: 'shop' })!.status, 302)
  assert.equal(matchRedirect(c, { path: '/sk/stare', lang: 'en' }), null)
  assert.equal(matchRedirect(c, { path: '/sk/stare', lang: 'sk' })!.to, '/sk/nove')
  assert.equal(matchRedirect(c, { path: '/off' }), null)
  const { loops, chains } = redirectLoops([{ id: '1', from: '/a', to: '/b' }, { id: '2', from: '/b', to: '/c' }, { id: '3', from: '/c', to: '/a' }, { id: '4', from: '/x', to: '/y' }, { id: '5', from: '/y', to: '/z' }])
  assert.equal(loops.length, 1)
  assert.deepEqual(loops[0].ids.sort(), ['1', '2', '3'])
  assert.deepEqual(chains.map((x) => x.id), ['4'])
  assert.ok(checkRedirect({ from: 'old', to: '/x' }).some((p) => p.field === 'from'))
  assert.ok(checkRedirect({ from: '/a', to: '//evil.com' }).some((p) => p.field === 'to'))
  assert.ok(checkRedirect({ from: '/a', to: '/A/' }).some((p) => /itself/.test(p.message)))
  assert.ok(checkRedirect({ from: '^/(', to: '/x', match: 'regex' }).some((p) => p.field === 'from'))
})

// ---------------------------------------------------------------- schema: options.translate, translationSync

test('TES-347: translation sync copies images without their own alt (the translation inherits the asset\'s)', () => {
  const asset = { _type: 'reference', _ref: 'image-abc-640x480-png' }
  const source: any = { _id: 'mug', _type: 'product',
    mainImage: { _type: 'image', asset, alt: 'An English override', hotspot: { x: 0.3, y: 0.4, width: 0.5, height: 0.5 }, crop: { top: 0.1, bottom: 0, left: 0, right: 0 } },
    gallery: [{ _key: 'g1', _type: 'image', asset, alt: 'Also English' }],
    manual: { _type: 'file', asset: { _type: 'reference', _ref: 'file-def-pdf' }, title: 'Kept' } }
  const target: any = { _id: 'mug--sk', _type: 'product', _translationOf: 'mug', mainImage: { _type: 'image', asset, alt: 'Stale copy' } }
  assert.equal(applySync(target, source, ['mainImage', 'gallery', 'manual']), true)
  assert.deepEqual(target.mainImage, { _type: 'image', asset, hotspot: source.mainImage.hotspot, crop: source.mainImage.crop })
  assert.deepEqual(target.gallery, [{ _key: 'g1', _type: 'image', asset }])
  assert.deepEqual(target.manual, source.manual)
  assert.equal(source.mainImage.alt, 'An English override') // the source keeps its override
  assert.equal(applySync(target, source, ['mainImage', 'gallery', 'manual']), false) // no rewrite on every save
})

test('schema: options.translate and translationSync are meta-validated', () => {
  const base = { name: 'post', type: 'document' as const, i18n: 'document' as const, fields: [{ name: 'title', type: 'string', options: { translate: 'translate' } }] }
  assert.deepEqual(checkSchema({ types: [{ ...base, translationSync: true }] }), [])
  const bad = checkSchema({ types: [
    { ...base, fields: [{ name: 'title', type: 'string', options: { translate: 'never' } }] },
    { name: 'page', type: 'document', translationSync: true, fields: [] },
  ] })
  assert.ok(bad.some((x) => x.path === 'types[0].fields[0].options.translate'), JSON.stringify(bad))
  assert.ok(bad.some((x) => x.path === 'types[1].translationSync'))
})

// ---------------------------------------------------------------- over HTTP

const dir = mkdtempSync(join(tmpdir(), 'separe-k05-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-k05'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const actions = (list: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: list } })
const doc = async (id: string) => app.content.store.load(app.dataset(app.project(pid), 'production')).get(id) as any
const route = async (path: string) => (await call('GET', `/p/${pid}/v1/routes/production/resolve?path=${encodeURIComponent(path)}`, { noAuth: true })).json
const token = (permissions: string[]) => app.admin.createToken({ projectId: pid, label: permissions.join('+'), permissions: permissions as any }).secret

const SCHEMA = { types: [
  { name: 'product', type: 'document', i18n: 'document', translationSync: true, fields: [
    { name: 'title', type: 'string' },
    { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'price', type: 'number' },
    { name: 'sku', type: 'string', options: { translate: 'copy' } },
    { name: 'internalNote', type: 'text', options: { translate: 'ignore' } },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
  ] },
  { name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true }, { name: 'intro', type: 'text', localized: true },
  ] },
] }

test('http: setup project with en/sk, products and pages routed', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-k05', email: 'owner@k05.dev', password: 'password1234', projectName: 'K05' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  const i18n = { languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { product: { pattern: '/products/{slug}', localized: { sk: '/produkty/{slug}' } }, page: { pattern: '/{slug}' } }, pathnames: { '/contact': { sk: '/kontakt' } } }
  const r = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const schema = await call('GET', `/v1/projects/${pid}/schema`)
  assert.deepEqual(schema.json.translateModes.product, { title: 'translate', slug: 'translate', price: 'copy', sku: 'copy', internalNote: 'ignore', tags: 'translate' })
})

test('translate action: copy fields are copied, ignore fields never (even with copyTranslatable)', async () => {
  let r = await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'mug', attributes: { _type: 'product', title: 'Mug', slug: slug('mug'), price: 10, sku: 'M-1', internalNote: 'supplier X', tags: ['kitchen'] } },
    { actionType: 'sanity.action.document.publish', publishedId: 'mug' },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  r = await actions([{ actionType: 'separe.action.document.translate', publishedId: 'mug', lang: 'sk', copyTranslatable: true, attributes: { title: 'Hrnček', slug: slug('hrncek') } }, { actionType: 'sanity.action.document.publish', publishedId: 'mug--sk' }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const sk = await doc('mug--sk')
  assert.equal(sk.price, 10)
  assert.equal(sk.sku, 'M-1')
  assert.equal(sk.internalNote, undefined)
  assert.deepEqual(sk.tags, ['kitchen'])
})

test('translation sync: source edits flow to translations (drafts and published); unlink keeps a value; writes cannot drift', async () => {
  // Source draft → existing translation drafts only (no new drafts).
  let r = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug', patch: { set: { price: 12 } } }])
  assert.equal(r.status, 200)
  assert.equal(await doc('drafts.mug--sk'), undefined)
  // Publish the source → published translation follows; history records it as "sync", not as an edit.
  r = await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'mug' }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await doc('mug--sk')).price, 12)
  assert.ok(r.json.results.some((x: any) => x.id === 'mug--sk' && x.operation === 'update'))
  const status = await call('GET', `/p/${pid}/v1/data/translations/production/mug`)
  assert.equal(status.json.translations?.sk?.state ?? status.json.group?.translations?.sk?.state ?? 'up-to-date', 'up-to-date')
  // A translation that sets a linked field gets the source value back.
  r = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug--sk', patch: { set: { price: 99, title: 'Šálka' } } }])
  assert.equal(r.status, 200)
  assert.equal((await doc('drafts.mug--sk')).price, 12)
  assert.equal((await doc('drafts.mug--sk')).title, 'Šálka')
  // Unlink price on the translation: its own value sticks, and source changes no longer touch it.
  r = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug--sk', patch: { set: { _syncUnlinked: ['price', 'nope'], price: 15 } } }, { actionType: 'sanity.action.document.publish', publishedId: 'mug--sk' }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual((await doc('mug--sk'))._syncUnlinked, ['price'])
  assert.equal((await doc('mug--sk')).price, 15)
  r = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug', patch: { set: { price: 20, sku: 'M-2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'mug' }])
  assert.equal(r.status, 200)
  assert.equal((await doc('mug--sk')).price, 15)
  assert.equal((await doc('mug--sk')).sku, 'M-2')
  // _syncUnlinked is stripped from sources and from types without sync.
  r = await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug', patch: { set: { _syncUnlinked: ['sku'] } } }])
  assert.equal(r.json.results[0].operation, 'none', 'only a stripped key: nothing changes')
  assert.equal((await doc('drafts.mug'))?._syncUnlinked, undefined)
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'mug' }])
})

test('denial: a contributor token (content:write only) cannot publish a source whose sync would touch published translations', async () => {
  const t = token(['content:read', 'content:write'])
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { token: t, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'mug' }] } })
  assert.equal(r.status, 403)
})

test('MCP: set_translation_sync and copy_locale_values (with denial and errors)', async () => {
  const agent = token(['content:read', 'content:write'])
  const rpc = async (name: string, args: unknown, t = agent) => (await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  let r = await rpc('set_translation_sync', { id: 'mug--sk', link: ['price'] })
  assert.equal(r.isError, false, JSON.stringify(r))
  assert.deepEqual(r.structuredContent.unlinked, [])
  assert.equal((await doc('drafts.mug--sk')).price, 20) // relinked: the source value comes back on save
  // TES-769: edit_document on a linked field of a translation says the source's value replaced it (not a silent success).
  r = await rpc('edit_document', { id: 'mug--sk', set: { price: 50, title: 'Hrnček' } })
  assert.equal(r.isError, false, JSON.stringify(r))
  assert.match(r.structuredContent.note, /^Not kept: price follows the source document mug \(translation sync\)/)
  assert.equal((await doc('drafts.mug--sk')).price, 20)
  r = await rpc('edit_document', { id: 'mug--sk', set: { title: 'Hrnček' } })
  assert.equal(r.structuredContent.note, undefined, 'a translated field: no note')
  r = await rpc('edit_document', { id: 'mug', set: { price: 21 } })
  assert.equal(r.structuredContent.note, undefined, 'the source itself: no note')
  await actions([{ actionType: 'sanity.action.document.discard', draftId: 'mug' }])
  const err = (x: any) => JSON.parse(x.content[0].text).error.code
  r = await rpc('set_translation_sync', { id: 'mug', unlink: ['price'] })
  assert.equal(err(r), 'not_a_translation')
  r = await rpc('set_translation_sync', { id: 'mug--sk', unlink: ['title'] })
  assert.equal(err(r), 'unknown_field')
  // Field-level: copy en → sk for empty values; slugs only when listed.
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'about', attributes: { _type: 'page', title: { en: 'About' }, intro: { en: 'Hello', sk: 'Ahoj' }, slug: { en: slug('about') } } }])
  r = await rpc('copy_locale_values', { id: 'about', fromLang: 'en', toLang: 'sk', dryRun: true })
  assert.deepEqual(r.structuredContent.copied, ['title'])
  assert.ok(r.structuredContent.skipped.some((s: any) => s.field === 'intro'))
  assert.equal((await doc('drafts.about')).title.sk, undefined)
  r = await rpc('copy_locale_values', { id: 'about', fromLang: 'en', toLang: 'sk', overwrite: true, fields: ['intro', 'title'] })
  assert.deepEqual(r.structuredContent.copied.sort(), ['intro', 'title'])
  assert.equal((await doc('drafts.about')).intro.sk, 'Hello')
  const reader = token(['content:read'])
  const tools = (await call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })).json.result.tools.map((t: any) => t.name)
  assert.ok(tools.includes('get_dictionary') && tools.includes('list_redirects'))
  assert.ok(!tools.includes('copy_locale_values') && !tools.includes('update_redirects') && !tools.includes('set_dictionary_entries'))
})

// ---------------------------------------------------------------- dictionary

test('dictionary: management API, validation, issues, typegen and denial', async () => {
  const entries = {
    'nav.contact': { messages: { en: 'Contact', sk: 'Kontakt' }, description: 'Main menu' },
    'cart.items': { messages: { en: { one: '{count} item', other: '{count} items' }, sk: { one: '{count} položka', few: '{count} položky', other: '{count} položiek' } } },
    'hello': { messages: { en: 'Hello {name}', sk: 'Ahoj' } },
    'only.en': { messages: { en: 'English only' } },
  }
  const dry = await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries, dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.deepEqual(dry.json.created.sort(), ['cart.items', 'hello', 'nav.contact', 'only.en'])
  assert.equal((await call('GET', `/v1/projects/${pid}/i18n/dictionary`)).json.entries.length, 0)
  const saved = await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries } })
  assert.equal(saved.status, 200)
  assert.ok(saved.json.issues.some((i: any) => i.key === 'hello' && i.code === 'placeholder_mismatch'))
  assert.ok(saved.json.issues.some((i: any) => i.key === 'only.en' && i.code === 'missing_translation' && i.lang === 'sk'))
  const bad = await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'bad key': { messages: { en: 'x' } }, ok: { messages: { de: 'x', en: { one: 'x' } } } } } })
  assert.equal(bad.status, 422)
  for (const p of ['entries.bad key', 'entries.ok.messages.de', 'entries.ok.messages.en.other']) assert.ok(bad.json.error.details.some((d: any) => d.path === p), p)
  // Merge per language; null removes one language.
  await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { hello: { messages: { sk: 'Ahoj {name}' } } } } })
  const list = await call('GET', `/v1/projects/${pid}/i18n/dictionary?prefix=hello`)
  assert.deepEqual(list.json.entries[0].messages, { en: 'Hello {name}', sk: 'Ahoj {name}' })
  const types = await call('GET', `/v1/projects/${pid}/i18n/dictionary/types`)
  assert.match(types.text, /export type DictionaryKey =[\s\S]*"cart.items"/)
  assert.match(types.text, /"cart.items": \{ "count": number \}/)
  // Writing needs content:publish; reading content:read.
  const writer = token(['content:read', 'content:write'])
  assert.equal((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { token: writer, body: { entries: { x: { messages: { en: 'x' } } } } })).status, 403)
  const del = { entries: { 'only.en': null } }
  assert.equal((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { token: writer, body: del })).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/i18n/dictionary`, { noAuth: true })).status, 401)
  // 0.121: PUT with null is the one delete (the DELETE …/dictionary/:key route is gone); a key that is not there is listed in missing.
  assert.deepEqual((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: del })).json.deleted, ['only.en'])
  assert.deepEqual((await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: del })).json.missing, ['only.en'])
  assert.equal((await call('DELETE', `/v1/projects/${pid}/i18n/dictionary/only.en`)).status, 404)
})

test('dictionary: delivery resolves fallbacks, is cached with an ETag that changes on edit, and private projects need a token', async () => {
  const url = `/p/${pid}/v1/i18n/dictionary?locale=sk`
  const ds = app.dataset(app.project(pid), 'production')
  app.admin.updateDataset(ds.id, 'private')
  assert.equal((await call('GET', url, { noAuth: true })).status, 404) // TES-743: a project without a public dataset is invisible without a token
  assert.equal((await call('GET', url, { token: token(['content:read']) })).status, 200)
  app.admin.updateDataset(ds.id, 'public')
  const r = await call('GET', url, { noAuth: true })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.tag, 'sk-SK')
  assert.equal(r.json.messages['nav.contact'], 'Kontakt')
  assert.match(r.headers.get('cache-control')!, /public/)
  assert.equal(r.headers.get('cache-tag'), `separe:${pid},separe:${pid}:dictionary`)
  const etag = r.headers.get('etag')!
  assert.equal((await call('GET', url, { noAuth: true, headers: { 'if-none-match': etag } })).status, 304)
  await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'nav.blog': { messages: { en: 'Blog' } } } } })
  const after = await call('GET', url, { noAuth: true, headers: { 'if-none-match': etag } })
  assert.equal(after.status, 200)
  assert.equal(after.json.messages['nav.blog'], 'Blog')
  assert.equal(after.json.fallbacks['nav.blog'], 'en')
  const all = await call('GET', `/p/${pid}/v1/i18n/dictionary`, { noAuth: true })
  assert.deepEqual(all.json.entries['nav.contact'], { en: 'Contact', sk: 'Kontakt' })
  assert.equal((await call('GET', `/p/${pid}/v1/i18n/dictionary?locale=de`, { noAuth: true })).status, 422)
  // The Next helper: getDictionary(locale) → t() with plural rules of the language's tag.
  const fakeClient = { config: () => ({ projectId: pid }), dictionary: async (l: string, o: any) => { assert.deepEqual(o.next.tags, [`separe:${pid}`, `separe:${pid}:dictionary`]); return (await call('GET', `/p/${pid}/v1/i18n/dictionary?locale=${l}`, { noAuth: true })).json } }
  const { getDictionary } = createFetchHelpers({ client: fakeClient as any, draftMode: async () => ({ isEnabled: false, enable() {}, disable() {} }) })
  const { t, tag } = await getDictionary('sk')
  assert.equal(tag, 'sk-SK')
  assert.equal(t('cart.items', { count: 3 }), '3 položky')
  assert.equal(t('missing.key'), 'missing.key')
})

// ---------------------------------------------------------------- redirects

test('redirects: CRUD, loops, validation, resolver, snapshot and denial', async () => {
  const base = `/v1/projects/${pid}/redirects/production`
  let r = await call('POST', base, { body: { from: '/old-contact', to: '/contact', status: 301 } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  const a = r.json.redirect
  assert.equal(a.status, 301)
  r = await call('POST', base, { body: { from: '/old-contact/', to: '/elsewhere' } })
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'redirect_exists')
  r = await call('POST', base, { body: { from: '/contact', to: '/old-contact' } })
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'redirect_loop')
  r = await call('POST', base, { body: { from: 'nope', to: '/x', status: 303, lang: 'de' } })
  assert.equal(r.status, 422)
  for (const f of ['from', 'status', 'lang']) assert.ok(r.json.error.details.some((d: any) => d.field === f), f)
  r = await call('POST', base, { body: { from: '^/legacy/(\\d+)$', to: '/products/item-$1', match: 'regex', status: 302 } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  // The resolver applies managed redirects first (also over the default-prefix rules).
  assert.deepEqual(await route('/old-contact?ref=x'), { status: 301, redirect: '/contact?ref=x', site: '', lang: 'en', reason: 'redirect', redirectId: a.id })
  assert.equal((await route('/legacy/42')).redirect, '/products/item-42')
  assert.equal((await route('/legacy/42')).status, 302)
  // The routing snapshot carries them for the proxy, and so does the redirects endpoint.
  const cfg = (await call('GET', `/p/${pid}/v1/routes/production/config`, { noAuth: true })).json
  assert.equal(cfg.sites[0].redirects.length, 2)
  assert.deepEqual(cfg.sites[0].pathnames['/contact'], { en: '/contact', sk: '/kontakt' })
  const etag = (await call('GET', `/p/${pid}/v1/routes/production/config`, { noAuth: true })).headers.get('etag')
  r = await call('PATCH', `${base}/${a.id}`, { body: { enabled: false } })
  assert.equal(r.status, 200)
  const cfg2 = await call('GET', `/p/${pid}/v1/routes/production/config`, { noAuth: true, headers: { 'if-none-match': etag! } })
  assert.equal(cfg2.status, 200)
  assert.equal(cfg2.json.sites[0].redirects.length, 1)
  assert.equal((await route('/old-contact')).status, 404)
  // 0.121: one route for a site's redirects, its routing snapshot (the SDK's routes.redirects() reads it too).
  assert.equal((await call('GET', `/p/${pid}/v1/routes/production/redirects`, { noAuth: true })).status, 404)
  const sdk = createClient({ projectId: pid, dataset: 'production', apiHost: 'http://cms.test', useCdn: false, maxRetries: 0, fetch: (url: string, init: RequestInit) => http.request(url, init) } as never)
  assert.equal((await sdk.routes.redirects()).length, 1)
  // Denial: reading needs content:read, changing needs content:publish.
  const writer = token(['content:read', 'content:write'])
  assert.equal((await call('GET', base, { token: writer })).status, 200)
  assert.equal((await call('POST', base, { token: writer, body: { from: '/a', to: '/b' } })).status, 403)
  assert.equal((await call('PATCH', `${base}/${a.id}`, { token: writer, body: { enabled: true } })).status, 403)
  assert.equal((await call('POST', `${base}/delete`, { token: writer, body: { ids: [a.id] } })).status, 403)
  assert.equal((await call('GET', base, { noAuth: true })).status, 401)
  assert.deepEqual((await call('POST', `${base}/delete`, { body: { ids: [a.id] } })).json.deleted, [a.id])
  assert.deepEqual((await call('POST', `${base}/delete`, { body: { ids: [a.id] } })).json.deleted, [], 'already gone')
  assert.equal((await call('DELETE', `${base}/${a.id}`)).status, 404, 'TES-517: the single-id DELETE route is gone')
})

test('redirects: CSV import (merge, replace, dry run, all or nothing), export and import from a document type', async () => {
  const base = `/v1/projects/${pid}/redirects/production`
  const csv = 'from,to,status,note\n/a,/b,301,first\n"/c, with comma",/d,,second\n'
  let r = await call('POST', `${base}/import`, { body: { csv, dryRun: true } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.created, 2)
  const before = (await call('GET', base)).json.redirects.length
  r = await call('POST', `${base}/import`, { body: { csv } })
  assert.equal((await call('GET', base)).json.redirects.length, before + 2)
  assert.equal(r.json.created, 2)
  r = await call('POST', `${base}/import`, { body: { csv: 'from,to\n/a,/b2\n/zz,nope\n' } })
  assert.equal(r.status, 422)
  assert.equal(r.json.error.details[0].line, 3)
  r = await call('POST', `${base}/import`, { body: { csv: 'from,to\n/a,/b2\n' } })
  assert.equal(r.json.updated, 1)
  r = await call('POST', `${base}/import`, { body: { csv: 'from,to\n/a,/b3\n', mode: 'replace' } })
  assert.equal(r.json.deleted, before + 1) // "/c, with comma" and what was there before
  assert.equal((await call('GET', base)).json.redirects.length, 1)
  const exported = await call('GET', `${base}/export.csv`)
  assert.match(exported.text, /^from,to,status,match,site,lang,enabled,note\r\n\/a,\/b3,308,exact/) // TES-316: the shared CSV writer (CRLF)
  r = await call('POST', `${base}/import`, { body: { csv: 'from,to\n/loop1,/loop2\n/loop2,/loop1\n' } })
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'redirect_loop')
  // Import from documents of a type (migration from a `redirect` document type).
  await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...SCHEMA.types, { name: 'redirect', type: 'document', fields: [{ name: 'source', type: 'string' }, { name: 'destination', type: 'string' }, { name: 'permanent', type: 'boolean' }] }] } } })
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'r1', attributes: { _type: 'redirect', source: '/news', destination: '/blog', permanent: false } }, { actionType: 'sanity.action.document.publish', publishedId: 'r1' }])
  r = await call('POST', `${base}/import`, { body: { fromType: 'redirect' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.created, 1)
  assert.equal((await route('/news')).status, 302)
})

test('redirects: automatic redirects when a published URL changes (opt-in), re-pointed instead of chained', async () => {
  const base = `/v1/projects/${pid}/redirects/production`
  assert.equal((await call('PATCH', `/v1/projects/${pid}/redirect-settings`, { token: token(['content:read', 'content:publish']), body: { auto: true } })).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/redirect-settings`, { body: { auto: 'yes' } })).status, 422)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/redirect-settings`, { body: { auto: true, autoStatus: 301 } })).status, 200)
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug', patch: { set: { slug: slug('cup') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'mug' }])
  let list = (await call('GET', `${base}?auto=true`)).json.redirects
  assert.deepEqual(list.map((x: any) => [x.from, x.to, x.status]), [['/products/mug', '/products/cup', 301]])
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'mug', patch: { set: { slug: slug('beaker') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'mug' }])
  list = (await call('GET', `${base}?auto=true`)).json.redirects
  assert.deepEqual(list.map((x: any) => [x.from, x.to]).sort(), [['/products/cup', '/products/beaker'], ['/products/mug', '/products/beaker']])
  assert.equal((await route('/products/mug')).redirect, '/products/beaker')
  // Publishing a document at an auto-redirected path removes that redirect.
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'cup', attributes: { _type: 'product', title: 'Cup', slug: slug('cup') } }, { actionType: 'sanity.action.document.publish', publishedId: 'cup' }])
  list = (await call('GET', `${base}?auto=true`)).json.redirects
  assert.deepEqual(list.map((x: any) => x.from), ['/products/mug'])
  assert.equal((await route('/products/cup')).id, 'cup')
})

test('MCP: redirect and dictionary tools are annotated and run like the API', async () => {
  const agent = token(['content:read', 'content:write', 'content:publish'])
  const rpc = async (method: string, params: unknown) => (await call('POST', '/mcp?toolsets=all', { token: agent, body: { jsonrpc: '2.0', id: 1, method, params } })).json.result
  const names = ['get_dictionary', 'set_dictionary_entries', 'copy_locale_values', 'set_translation_sync', 'list_redirects', 'update_redirects']
  const tools = (await rpc('tools/list', {})).tools.filter((t: any) => names.includes(t.name))
  assert.equal(tools.length, names.length)
  for (const t of tools) assert.ok(t.title && typeof t.annotations.readOnlyHint === 'boolean' && typeof t.annotations.destructiveHint === 'boolean', t.name)
  let r = await rpc('tools/call', { name: 'update_redirects', arguments: { upsert: [{ from: '/mcp-old', to: '/mcp-new' }], dryRun: true } })
  assert.equal(r.isError, false, JSON.stringify(r))
  assert.equal(r.structuredContent.dryRun, true)
  r = await rpc('tools/call', { name: 'update_redirects', arguments: { upsert: [{ from: '/mcp-old', to: '/mcp-new' }] } })
  const id = r.structuredContent.upsert[0].redirect.id
  r = await rpc('tools/call', { name: 'update_redirects', arguments: { delete: [id] } })
  assert.equal(r.isError, true) // confirm required
  r = await rpc('tools/call', { name: 'update_redirects', arguments: { delete: [id], confirm: true } })
  assert.deepEqual(r.structuredContent.delete.deleted, [id])
  r = await rpc('tools/call', { name: 'get_dictionary', arguments: { lang: 'sk' } })
  assert.equal(r.structuredContent.messages['nav.contact'], 'Kontakt')
  r = await rpc('tools/call', { name: 'set_dictionary_entries', arguments: { entries: { 'mcp.key': { messages: { en: 'From MCP' } } } } })
  assert.deepEqual(r.structuredContent.created, ['mcp.key'])
  // 0.121: deleting a key is set_dictionary_entries with null and needs confirm: true (delete_dictionary_entries is gone).
  r = await rpc('tools/call', { name: 'set_dictionary_entries', arguments: { entries: { 'mcp.key': null } } })
  const code = (x: any) => JSON.parse(x.content[0].text).error.code
  assert.equal(code(r), 'confirmation_required')
  r = await rpc('tools/call', { name: 'set_dictionary_entries', arguments: { entries: { 'mcp.key': null }, dryRun: true } })
  assert.deepEqual(r.structuredContent.deleted, ['mcp.key'])
  r = await rpc('tools/call', { name: 'set_dictionary_entries', arguments: { entries: { 'mcp.key': null }, confirm: true } })
  assert.deepEqual(r.structuredContent.deleted, ['mcp.key'])
  // 0.121: the redirect tools call the routes: a frozen dataset refuses them too, and a source that is a published page is a warning.
  const ds = app.dataset(app.project(pid), 'production')
  app.admin.setDatasetFrozen(ds.id, { at: new Date().toISOString(), reason: 'manual' } as never)
  try {
    r = await rpc('tools/call', { name: 'update_redirects', arguments: { upsert: [{ from: '/frozen', to: '/new' }] } })
    assert.equal(code(r), 'dataset_frozen')
    r = await rpc('tools/call', { name: 'update_redirects', arguments: { import: { redirects: [{ from: '/frozen', to: '/new' }] } } })
    assert.equal(code(r), 'dataset_frozen')
  } finally { app.admin.setDatasetFrozen(ds.id, null) }
  assert.equal((await route('/products/cup')).id, 'cup') // published in the test above
  r = await rpc('tools/call', { name: 'update_redirects', arguments: { upsert: [{ from: '/products/cup', to: '/elsewhere' }], dryRun: true } })
  assert.ok(r.structuredContent.upsert[0].warnings.some((w: any) => w.code === 'redirect_shadows_page'), JSON.stringify(r.structuredContent))
  // 0.121 (FAM-5): every part is checked before any is written: a failing part leaves the others unwritten.
  r = await rpc('tools/call', { name: 'update_redirects', arguments: { upsert: [{ from: '/all-or-nothing', to: '/b' }, { from: '/loop', to: '/loop' }] } })
  assert.equal(r.isError, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/redirects/production?q=all-or-nothing`)).json.redirects.length, 0)
  r = await rpc('tools/call', { name: 'update_redirects', arguments: {} })
  assert.equal(code(r), 'bad_request')
})

// ---------------------------------------------------------------- Next proxy and revalidation

const SNAP = {
  version: 1, defaultSite: 'main', sites: [{
    site: 'main', strategy: 'prefix-except-default', trailingSlash: 'never', detectLanguage: false, defaultLanguage: 'en', primaryOrigin: 'https://example.com', xDefault: 'default-language',
    languages: [
      { id: 'en', tag: 'en-US', nativeName: 'English', title: 'English', prefix: 'en', dir: 'ltr', origin: '', isDefault: true, root: '/' },
      { id: 'sk', tag: 'sk-SK', nativeName: 'Slovenčina', title: 'Slovak', prefix: 'sk', dir: 'ltr', origin: '', isDefault: false, root: '/sk' },
    ],
    archives: {}, patterns: {},
    pathnames: { '/contact': { en: '/contact', sk: '/kontakt' }, '/shop/{category}': { en: '/shop/{category}', sk: '/obchod/{category}' } },
    redirects: [{ id: 'r1', from: '/old', to: '/contact', status: 301, match: 'exact' }, { id: 'r2', from: '/sk/stare', to: '/sk/kontakt', status: 302, match: 'exact', lang: 'sk' }],
  }],
} as any
const req = (url: string) => new Request(url)

test('next: the proxy applies managed redirects first, rewrites localized pathnames and localePath follows them', () => {
  const opt = { config: SNAP, rewriteTo: '/[lang]' }
  assert.deepEqual(routeRequest(req('https://example.com/old?x=1'), opt), { action: 'redirect', url: 'https://example.com/contact?x=1', status: 301, redirectId: 'r1', site: 'main' })
  assert.equal(routeRequest(req('https://example.com/sk/stare'), opt).status, 302)
  // 0.12: a malformed cookie value does not crash the proxy.
  assert.equal(routeRequest(new Request('https://example.com/old', { headers: { cookie: 'NEXT_LOCALE=%E0%A4%A; x=1' } }), opt).action, 'redirect')
  const live = routeRequest(req('https://example.com/old'), { ...opt, redirects: () => [] })
  assert.equal(live.action, 'rewrite')
  const k = routeRequest(req('https://example.com/sk/kontakt'), opt)
  assert.equal(k.url, 'https://example.com/sk/contact')
  assert.equal(k.route, '/contact')
  assert.equal(routeRequest(req('https://example.com/sk/obchod/topanky?page=2'), opt).url, 'https://example.com/sk/shop/topanky?page=2')
  assert.deepEqual(routeRequest(req('https://example.com/sk/contact'), opt), { action: 'redirect', url: 'https://example.com/sk/kontakt', status: 308, lang: 'sk', site: 'main' })
  assert.equal(routeRequest(req('https://example.com/contact'), opt).url, 'https://example.com/en/contact')
  assert.equal(localePath(SNAP, 'sk', '/contact'), '/sk/kontakt')
  assert.equal(localePath(SNAP, 'sk', '/shop/boty'), '/sk/obchod/boty')
  assert.equal(localePath(SNAP, 'en', '/contact'), '/contact')
  assert.equal(localePath(SNAP, 'sk', '/blog'), '/sk/blog') // not an app route: only the prefix
})

test('next: strategy "query" in the proxy and localePath', () => {
  const snap = { ...SNAP, sites: [{ ...SNAP.sites[0], strategy: 'query', queryParam: 'lang', redirects: [] }] }
  const opt = { config: snap, rewriteTo: '/[lang]' }
  const r = routeRequest(req('https://example.com/blog/ahoj?lang=sk&page=2'), opt)
  assert.equal(r.action, 'rewrite')
  assert.equal(r.url, 'https://example.com/sk/blog/ahoj?page=2')
  assert.equal(r.lang, 'sk')
  assert.equal(routeRequest(req('https://example.com/blog/hello'), opt).url, 'https://example.com/en/blog/hello')
  assert.deepEqual(routeRequest(req('https://example.com/blog/hello?lang=en'), opt), { action: 'redirect', url: 'https://example.com/blog/hello', status: 308, lang: 'en', site: 'main' })
  assert.equal(routeRequest(req('https://example.com/kontakt?lang=sk'), opt).url, 'https://example.com/sk/contact')
  assert.equal(localePath(snap, 'sk', '/blog/ahoj'), '/blog/ahoj?lang=sk')
  assert.equal(localePath(snap, 'sk', '/contact'), '/kontakt?lang=sk')
  assert.equal(localePath(snap, 'en', '/blog'), '/blog')
})

test('next: the revalidate handler maps dictionary and redirect webhooks to their tags', async () => {
  const seen: string[] = []
  const POST = createRevalidateHandler({ secret: 's3cret', revalidateTag: (t: string) => { seen.push(t) } })
  for (const type of ['separe.dictionary', 'separe.redirects']) {
    const body = JSON.stringify({ _id: type, _type: type, _operation: 'published' })
    const res = await POST(new Request('https://site/api/revalidate', { method: 'POST', body, headers: { 'separe-signature': signBody('s3cret', body), 'separe-project-id': 'p1' } }))
    assert.equal(res.status, 200)
  }
  for (const t of ['separe:p1:dictionary', 'separe:p1:redirects', 'separe:p1:routes']) assert.ok(seen.includes(t), t)
})
