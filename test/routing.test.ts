// WS-K: languages & URL settings, permalinks, path uniqueness, previous-path redirects, the resolver, sitemaps,
// separe::url and the Next helpers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import {
  buildRouteIndex, documentPaths, normalizeI18n, routingConfig, routingConfigs, publicConfig, type I18nSettings, type RouteDoc, type TypeLike,
} from '../src/i18n/permalinks.ts'
import { checkI18n, mergeSettings, withI18n, fallbackCycle } from '../src/i18n/settings.ts'
import { resolve, sitemapEntries, sitemapXml, SITEMAP_LIMIT } from '../src/i18n/resolver.ts'
import { routeRequest, buildAlternates, htmlLang, localePath, createRouteHelpers } from '../sdk/next/index.js'

// ---------------------------------------------------------------- fixtures

const lang = (id: string, tag: string, extra: Record<string, unknown> = {}) => ({ id, tag, title: id, nativeName: id, enabled: true, ...extra })
const I18N = (over: Partial<I18nSettings> = {}): I18nSettings => ({
  languages: [lang('en', 'en-US'), lang('sk', 'sk-SK'), lang('cs', 'cs-CZ', { enabled: false })],
  defaultLanguage: 'en',
  routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
  permalinks: {
    post: { pattern: '/blog/{slug}', localized: { sk: '/clanky/{slug}' }, archive: true },
    page: { pattern: '/{path}', parentField: 'parent' },
    author: { pattern: '/authors/{slug}' },
  },
  frontPage: 'home',
  ...over,
})

const TYPES: TypeLike[] = [
  { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true }, { name: 'parent', type: 'reference', to: [{ type: 'page' }] }] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
]
const SCHEMA = { types: [
  { name: 'post', type: 'document', i18n: 'document', fields: [
    { name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
  ] },
  { name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true },
    { name: 'parent', type: 'reference', to: [{ type: 'page' }], weak: true },
  ] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] }

const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const DOCS: RouteDoc[] = [
  { _id: 'home', _type: 'page', _createdAt: '2026-01-01', title: { en: 'Home', sk: 'Domov' }, slug: { en: slug('home'), sk: slug('domov') } },
  { _id: 'about', _type: 'page', _createdAt: '2026-01-02', title: { en: 'About', sk: 'O nás' }, slug: { en: slug('about'), sk: slug('o-nas') } },
  { _id: 'team', _type: 'page', _createdAt: '2026-01-03', title: { en: 'Team', sk: 'Tím' }, slug: { en: slug('team'), sk: slug('tim') }, parent: ref('about') },
  { _id: 'hello', _type: 'post', _createdAt: '2026-01-04', _lang: 'en', title: 'Hello', slug: slug('hello') },
  { _id: 'hello--sk', _type: 'post', _createdAt: '2026-01-05', _lang: 'sk', _translationOf: 'hello', title: 'Ahoj', slug: slug('ahoj') },
  { _id: 'ada', _type: 'author', _createdAt: '2026-01-06', name: 'Ada', slug: slug('ada') },
  { _id: 'classified', _type: 'secret', _createdAt: '2026-01-07', title: 'x', slug: slug('classified') },
]
const settings = (over: Partial<I18nSettings> = {}, extra: Record<string, unknown> = {}) => ({ i18n: I18N(over), preview: { url: 'https://example.com/api/preview' }, ...extra })
const indexOf = (over: Partial<I18nSettings> = {}, docs = DOCS, extra: Record<string, unknown> = {}) => buildRouteIndex({ configs: routingConfigs(settings(over, extra)), types: TYPES, docs })
const paths = (idx: ReturnType<typeof indexOf>, id: string) => Object.fromEntries(idx.rows.filter((r) => r.docId === id).map((r) => [r.lang, (r.origin || '') + r.path]))

// ---------------------------------------------------------------- settings model

test('settings: i18n is normalized on read; the keys it replaced are dropped on write', () => {
  assert.deepEqual(withI18n({}).i18n.languages.map((l) => [l.id, l.tag, l.title, l.enabled]), [['en', 'en', 'English', true]], 'no languages: English')
  const s = withI18n<Partial<import('../src/store/types.ts').ProjectSettings>>({ i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en', fallbacks: { sk: ['en'] } } as never })
  assert.equal(s.i18n.defaultLanguage, 'en')
  assert.deepEqual(s.i18n.languages.map((l) => [l.id, l.tag, l.nativeName, l.enabled]), [['en', 'en', 'English', true], ['sk', 'sk', 'Slovenčina', true]])
  assert.equal(s.i18n.routing.strategy, 'prefix-except-default')
  assert.deepEqual(s.i18n.permalinks, {})
  assert.deepEqual(s.i18n.fallbacks, { sk: ['en'] })
  // A whole i18n (with languages) replaces the stored one; a partial one merges into it.
  const withTag = mergeSettings(s, { i18n: { ...s.i18n, languages: s.i18n.languages.map((l) => (l.id === 'sk' ? { ...l, tag: 'sk-SK', prefix: 'slovensky' } : l)) } })
  assert.equal(withTag.i18n!.languages[1].prefix, 'slovensky')
  const partial = mergeSettings(withTag, { i18n: { defaultLanguage: 'sk' } as never })
  assert.deepEqual([partial.i18n!.defaultLanguage, partial.i18n!.languages[1].tag, partial.i18n!.fallbacks], ['sk', 'sk-SK', { sk: ['en'] }])
  // The keys settings.i18n replaced are not stored: stored ones go with the next write, written ones are ignored.
  const old = { locales: [{ id: 'de', title: 'Deutsch' }], defaultLocale: 'de', fallbacks: { de: ['en'] } }
  const next = mergeSettings({ ...withTag, ...old } as never, { ...old, timeZone: 'Europe/Vienna' } as never) as Record<string, unknown>
  assert.deepEqual([next.locales, next.defaultLocale, next.fallbacks], [undefined, undefined, undefined])
  assert.deepEqual((next.i18n as typeof s.i18n).languages.map((l) => l.id), ['en', 'sk'])
})

test('settings: meta-validation errors carry exact paths', () => {
  const bad = {
    languages: [lang('en', 'en-US'), lang('sk', 'sk-SK', { prefix: 'en' }), lang('cs', 'not a tag', { enabled: false }), lang('EN', 'en')],
    defaultLanguage: 'cs',
    fallbacks: { sk: ['cs'], cs: ['sk'] },
    routing: { strategy: 'subdomain', trailingSlash: 'never', domains: { sk: 'https://example.sk/path', xx: 'https://x.dev' } },
    permalinks: {
      post: { pattern: 'blog/{slug}' }, author: { pattern: '/Authors/{slug}', localized: { sk: '/autori' } },
      page: { pattern: '/{path}', parentField: 'title' }, nope: { pattern: '/x/{slug}' }, secret: { pattern: '/s/{slug}' },
    },
  }
  const issues = checkI18n(bad, { types: TYPES })
  const at = (p: string) => issues.filter((i) => i.path === p).map((i) => i.message)
  assert.match(at('i18n.languages[1].prefix')[0], /already used by "en"/)
  assert.match(at('i18n.languages[2].tag')[0], /BCP-47/)
  assert.match(at('i18n.languages[3].id')[0], /Language ids/)
  assert.match(at('i18n.defaultLanguage')[0], /cannot be disabled/)
  assert.match(at('i18n.fallbacks.sk')[0], /cycle: sk → cs → sk/)
  assert.ok(at('i18n.routing.strategy').length)
  assert.match(at('i18n.routing.domains.sk')[0], /without a path/)
  assert.match(at('i18n.routing.domains.xx')[0], /Unknown language/)
  assert.match(at('i18n.permalinks.post.pattern')[0], /starts with "\/"/)
  assert.match(at('i18n.permalinks.author.pattern')[0], /lowercase/)
  assert.match(at('i18n.permalinks.author.localized.sk')[0], /needs \{slug\} or \{path\}/)
  assert.match(at('i18n.permalinks.page.parentField')[0], /reference to page/)
  assert.match(at('i18n.permalinks.nope')[0], /Unknown document type/)
  assert.match(at('i18n.permalinks.secret')[0], /private type/)
  assert.deepEqual(fallbackCycle({ a: ['b'], b: ['c'] }), null)
  assert.deepEqual(checkI18n(I18N(), { types: TYPES }), [])
})

// ---------------------------------------------------------------- permalink engine

test('engine: every strategy × domain × trailing slash, field- and document-level, front page', () => {
  const cases: [Partial<I18nSettings>['routing'], Record<string, Record<string, string>>][] = [
    [{ strategy: 'prefix-except-default', trailingSlash: 'never' }, { home: { en: '/', sk: '/sk' }, hello: { en: '/blog/hello' }, 'hello--sk': { sk: '/sk/clanky/ahoj' }, team: { en: '/about/team', sk: '/sk/o-nas/tim' }, ada: { en: '/authors/ada', sk: '/sk/authors/ada' } }],
    [{ strategy: 'prefix', trailingSlash: 'never' }, { home: { en: '/en', sk: '/sk' }, hello: { en: '/en/blog/hello' }, 'hello--sk': { sk: '/sk/clanky/ahoj' }, team: { en: '/en/about/team', sk: '/sk/o-nas/tim' } }],
    [{ strategy: 'none', trailingSlash: 'never' }, { home: { en: '/' }, hello: { en: '/blog/hello' }, 'hello--sk': { sk: '/clanky/ahoj' }, team: { en: '/about/team', sk: '/o-nas/tim' }, ada: { en: '/authors/ada' } }],
    [{ strategy: 'prefix-except-default', trailingSlash: 'always' }, { home: { en: '/', sk: '/sk/' }, 'hello--sk': { sk: '/sk/clanky/ahoj/' }, team: { en: '/about/team/' } }],
    [{ strategy: 'prefix', trailingSlash: 'never', domains: { sk: 'https://example.sk' } }, { home: { en: '/en', sk: 'https://example.sk/' }, 'hello--sk': { sk: 'https://example.sk/clanky/ahoj' }, team: { en: '/en/about/team', sk: 'https://example.sk/o-nas/tim' } }],
  ]
  for (const [routing, want] of cases) {
    const idx = indexOf({ routing: routing as I18nSettings['routing'] })
    for (const [id, langs] of Object.entries(want)) {
      const got = paths(idx, id)
      for (const [l, p] of Object.entries(langs)) assert.equal(got[l], p, `${JSON.stringify(routing)} ${id} ${l}`)
    }
    assert.deepEqual(idx.conflicts, [], JSON.stringify(routing))
    assert.ok(!idx.rows.some((r) => r.lang === 'cs'), 'disabled languages are never routed')
    assert.ok(!idx.rows.some((r) => r.type === 'secret'), 'private types are never routed')
  }
  // The same document under "none" in two languages keeps one path (the first language), without a conflict.
  assert.equal(indexOf({ routing: { strategy: 'none', trailingSlash: 'never' } }).rows.filter((r) => r.docId === 'ada').length, 1)
  // Archives: the literal base of the post pattern in each language.
  const arch = indexOf().rows.filter((r) => r.kind === 'archive').map((r) => r.path).sort()
  assert.deepEqual(arch, ['/blog', '/sk/clanky'])
  // A per-site override: the blog site serves only sk on its own default.
  const multi = routingConfig({ ...settings(), sites: [{ id: 'main', url: 'https://example.com' }, { id: 'blog', url: 'https://blog.example.com', i18n: { languages: ['sk'], routing: { strategy: 'none' } } }] }, 'blog')
  assert.deepEqual([multi.defaultLanguage, multi.routing.strategy, multi.primaryOrigin, multi.languages.map((l) => l.id).join()], ['sk', 'none', 'https://blog.example.com', 'sk'])
})

test('engine: {path} chains — depth limit, cycles, missing parents, front page as root', () => {
  const chain = Array.from({ length: 10 }, (_, i) => ({ _id: `p${i}`, _type: 'page', _createdAt: `2026-02-${String(i + 1).padStart(2, '0')}`, title: { en: `P${i}` }, slug: { en: slug(`p${i}`) }, ...(i ? { parent: ref(`p${i - 1}`) } : {}) }))
  const cyc = [
    { _id: 'a', _type: 'page', title: { en: 'A' }, slug: { en: slug('a') }, parent: ref('b') },
    { _id: 'b', _type: 'page', title: { en: 'B' }, slug: { en: slug('b') }, parent: ref('a') },
    { _id: 'orphan', _type: 'page', title: { en: 'O' }, slug: { en: slug('orphan') }, parent: ref('gone') },
    { _id: 'kid', _type: 'page', title: { en: 'K' }, slug: { en: slug('kid') }, parent: ref('home') },
  ]
  const idx = indexOf({}, [...DOCS, ...chain, ...cyc])
  assert.equal(paths(idx, 'p7').en, '/p0/p1/p2/p3/p4/p5/p6/p7')
  assert.equal(paths(idx, 'p8').en, undefined)
  assert.ok(idx.problems.some((p) => p.id === 'p8' && p.code === 'path_depth'))
  assert.ok(idx.problems.some((p) => p.id === 'a' && p.code === 'path_cycle'))
  assert.ok(idx.problems.some((p) => p.id === 'orphan' && p.code === 'parent_missing'))
  assert.equal(paths(idx, 'kid').en, '/kid', 'the front page is the language root, its slug never appears')
})

test('engine: conflicts keep the older document; fallback rows canonicalize to the source', () => {
  const clash = { _id: 'blog-hello', _type: 'page', _createdAt: '2026-03-01', title: { en: 'X' }, slug: { en: slug('blog/hello') } }
  const idx = indexOf({}, [...DOCS, clash])
  assert.equal(idx.conflicts.length, 1)
  assert.deepEqual([idx.conflicts[0].id, idx.conflicts[0].conflictsWith.id, idx.conflicts[0].path], ['blog-hello', 'hello', '/blog/hello'])
  // "none": different posts in different languages with the same path are a conflict too.
  const twin = { _id: 'novinky-sk', _type: 'post', _createdAt: '2026-03-02', _lang: 'sk', title: 'N', slug: slug('hello') }
  const none = indexOf({ routing: { strategy: 'none', trailingSlash: 'never' }, permalinks: { post: { pattern: '/blog/{slug}' } } }, [...DOCS, twin])
  assert.deepEqual(none.conflicts.map((c) => [c.id, c.conflictsWith.id]), [['novinky-sk', 'hello']])
  // untranslated: fallback → the sk URL exists (base translated), serves en content, canonical = en URL.
  const only = { _id: 'only', _type: 'post', _createdAt: '2026-03-03', _lang: 'en', title: 'Only', slug: slug('only-en') }
  const fb = indexOf({ permalinks: { ...I18N().permalinks, post: { ...I18N().permalinks.post, untranslated: 'fallback' } } }, [...DOCS, only])
  const r = resolve(fb, { path: '/sk/clanky/only-en' })
  assert.equal(r.status, 200)
  if (r.status !== 200) return
  assert.equal(r.fallback, true)
  assert.equal(r.sourceLang, 'en')
  assert.equal(r.canonical, 'https://example.com/blog/only-en')
  assert.deepEqual(r.alternates.map((a) => a.lang), ['en'])
  assert.ok(!sitemapEntries(fb).some((e) => e.url.includes('only-en') && e.url.includes('/sk/')))
})

test('engine: documentPaths (drafts / Studio preview) matches the index', () => {
  const cfg = routingConfig(settings())
  const byId = new Map(DOCS.map((d) => [d._id, d]))
  const out = documentPaths(cfg, TYPES[1], byId.get('team')!, { doc: (id) => byId.get(id) })
  assert.deepEqual(out.map((e) => [e.lang, e.path]), [['en', '/about/team'], ['sk', '/sk/o-nas/tim']])
  const post = documentPaths(cfg, TYPES[0], byId.get('hello')!, { doc: (id) => byId.get(id), translation: (g, l) => DOCS.find((d) => (d._translationOf ?? d._id) === g && d._lang === l) })
  assert.deepEqual(post.map((e) => [e.lang, e.url]), [['en', 'https://example.com/blog/hello'], ['sk', 'https://example.com/sk/clanky/ahoj']])
})

test('resolver: canonical forms, language detection, domains, previous paths (pure)', () => {
  const idx = indexOf()
  const ok = resolve(idx, { path: '/sk/clanky/ahoj' })
  assert.equal(ok.status, 200)
  if (ok.status === 200) {
    assert.deepEqual([ok.lang, ok.tag, ok.id, ok.groupId, ok.kind], ['sk', 'sk-SK', 'hello--sk', 'hello', 'document'])
    assert.deepEqual(ok.alternates, [{ lang: 'en', tag: 'en-US', url: 'https://example.com/blog/hello' }, { lang: 'sk', tag: 'sk-SK', url: 'https://example.com/sk/clanky/ahoj' }])
    assert.equal(ok.xDefault, 'https://example.com/blog/hello')
    assert.deepEqual(ok.switcher.map((s) => [s.lang, s.url, s.current, s.available]), [['en', '/blog/hello', false, true], ['sk', '/sk/clanky/ahoj', true, true]])
    assert.deepEqual(ok.segments, ['clanky', 'ahoj'])
  }
  const redirect = (path: string, host?: string) => { const r = resolve(idx, { path, host }); return r.status === 308 ? r.redirect : `${r.status}` }
  assert.equal(redirect('/en/blog/hello'), '/blog/hello')
  assert.equal(redirect('/en'), '/')
  assert.equal(redirect('/blog/hello/'), '/blog/hello')
  assert.equal(redirect('/Blog/Hello'), '/blog/hello')
  assert.equal(redirect('//blog//hello'), '/blog/hello')
  assert.equal(redirect('/SK/clanky/ahoj'), '/sk/clanky/ahoj')
  // Language-relative resolution (what a /[lang]/[[...path]] page sends).
  const rel = resolve(idx, { lang: 'sk', path: '/o-nas/tim' })
  assert.equal(rel.status === 200 && rel.id, 'team')
  // 404 keeps the detected language and a switcher to each language root.
  const miss = resolve(idx, { path: '/sk/nic-tu-nie-je' })
  assert.equal(miss.status, 404)
  assert.equal(miss.status === 404 && miss.lang, 'sk')
  assert.deepEqual(miss.status === 404 && miss.switcher.map((s) => s.url), ['/', '/sk'])
  // Previous paths: a 308 to the document's current URL in the same language.
  const prev = (site: string, origin: string, path: string) => (path === '/sk/clanky/stary' ? { site, origin, path, lang: 'sk', docId: 'hello--sk', groupId: 'hello', type: 'post' } : undefined)
  const p = resolve(idx, { path: '/sk/clanky/stary' }, prev)
  assert.deepEqual(p.status === 308 && [p.redirect, p.reason], ['/sk/clanky/ahoj', 'previous'])
  // Disabled languages are not even a prefix.
  assert.equal(resolve(idx, { path: '/cs/authors/ada' }).status, 404)
  // prefix strategy: "/" → default root; unprefixed paths → the prefixed page.
  const pre = indexOf({ routing: { strategy: 'prefix', trailingSlash: 'never', domains: { sk: 'https://example.sk' } } })
  assert.deepEqual(resolve(pre, { path: '/' }), { status: 308, redirect: '/en', site: '', lang: 'en', reason: 'language-root' })
  const onDomain = resolve(pre, { path: '/clanky/ahoj', host: 'example.sk' })
  assert.equal(onDomain.status === 200 && onDomain.lang, 'sk')
  const crossed = resolve(pre, { path: '/sk/clanky/ahoj', host: 'example.com' })
  assert.deepEqual(crossed.status === 308 && crossed.redirect, 'https://example.sk/clanky/ahoj')
  const fromEn = resolve(pre, { path: '/en/blog/hello', host: 'example.com' })
  assert.deepEqual(fromEn.status === 200 && fromEn.switcher.find((s) => s.lang === 'sk')?.url, 'https://example.sk/clanky/ahoj')
})

test('engine: taxonomy terms (WS-H) are routable; a merged term\'s old URL redirects to the surviving term', () => {
  const types: TypeLike[] = [...TYPES, { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug' }] }]
  const docs: RouteDoc[] = [
    { _id: 'topic-b', _type: 'topic', title: { en: 'B', sk: 'Bé' }, slug: slug('b') },
    { _id: 'topic-a', _type: 'topic', title: { en: 'A' }, slug: slug('a'), mergedInto: { _type: 'reference', _ref: 'topic-b', _weak: true } },
  ]
  const idx = buildRouteIndex({ configs: routingConfigs(settings({ permalinks: { topic: { pattern: '/topics/{slug}', localized: { sk: '/temy/{slug}' }, archive: true } } })), types, docs })
  assert.deepEqual(paths(idx, 'topic-b'), { en: '/topics/b', sk: '/sk/temy/b' })
  assert.deepEqual(paths(idx, 'topic-a'), {})
  const prev = (site: string, origin: string, path: string) => (path === '/topics/a' ? { site, origin, path, lang: 'en', docId: 'topic-a', groupId: 'topic-a', type: 'topic' } : undefined)
  const r = resolve(idx, { path: '/topics/a' }, prev)
  assert.deepEqual(r.status === 308 && r.redirect, '/topics/b')
})

test('sitemap: hreflang alternates + x-default, valid XML, split over 10,000 URLs', () => {
  const xml = sitemapXml(sitemapEntries(indexOf()))
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9" xmlns:xhtml="http:\/\/www.w3.org\/1999\/xhtml">/)
  assert.equal((xml.match(/<url>/g) ?? []).length, (xml.match(/<\/url>/g) ?? []).length)
  assert.match(xml, /<loc>https:\/\/example.com\/sk\/clanky\/ahoj<\/loc>[\s\S]*?hreflang="en-US" href="https:\/\/example.com\/blog\/hello"[\s\S]*?hreflang="x-default" href="https:\/\/example.com\/blog\/hello"/)
  assert.doesNotMatch(xml, /classified|\/cs\//)
  const many = Array.from({ length: SITEMAP_LIMIT + 1 }, (_, i) => ({ url: `https://e.com/${i}?a=1&b=2`, alternates: { languages: {} } }))
  const index = sitemapXml(many, { selfUrl: 'https://cms/sitemap.xml?site=main' })
  assert.match(index, /<sitemapindex/)
  assert.deepEqual(index.match(/<loc>[^<]+<\/loc>/g), ['<loc>https://cms/sitemap.xml?site=main&amp;page=1</loc>', '<loc>https://cms/sitemap.xml?site=main&amp;page=2</loc>'])
  const page2 = sitemapXml(many, { page: 2 })
  assert.equal((page2.match(/<url>/g) ?? []).length, 1)
  assert.match(page2, /e.com\/10000\?a=1&amp;b=2/)
})

// ---------------------------------------------------------------- over HTTP

const dir = mkdtempSync(join(tmpdir(), 'separe-routing-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-routing'
const http = createHttpApp(app)
let cookie = ''
let csrf = ''
let pid = ''
test.after(() => rmSync(dir, { recursive: true, force: true }))

async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean; cookie?: string } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.cookie) headers.cookie = opts.cookie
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
const route = async (path: string, extra = '') => (await call('GET', `/p/${pid}/v1/routes/production/resolve?path=${encodeURIComponent(path)}${extra}`, { noAuth: true })).json
const putI18n = (i18n: unknown, extra: Record<string, unknown> = {}) => call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n, ...extra } })
const publish = (...ids: string[]) => actions(ids.map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })))
const loc = (en: string, sk?: string) => ({ en: slug(en), ...(sk ? { sk: slug(sk) } : {}) })

test('http: setup, i18n settings API (422 with paths, dryRun URL impact, save)', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-routing', email: 'owner@routing.dev', password: 'password1234', projectName: 'Routing' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { preview: { url: 'https://example.com/api/draft?path={path}' } } } })).status, 200)
  // Read normalization: v0.1 settings come back with i18n.
  const g = await call('GET', `/v1/projects/${pid}/i18n`)
  assert.equal(g.json.i18n.defaultLanguage, 'en')
  assert.ok(g.json.types.some((t: any) => t.name === 'page' && t.parentFields.includes('parent')))
  const bad = await putI18n({ ...I18N(), permalinks: { post: { pattern: '/blog' } } })
  assert.equal(bad.status, 422)
  assert.ok(bad.json.error.details.some((d: any) => d.path === 'i18n.permalinks.post.pattern'))
  const dry = await putI18n(I18N(), { dryRun: true })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.urlImpact.conflicts, [])
  assert.ok(dry.json.changes.some((c: string) => c.startsWith('i18n.permalinks')))
  const saved = await putI18n(I18N())
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  // Languages are stored in settings.i18n only (disabled languages included).
  const project = (await call('GET', `/v1/projects/${pid}`)).json.project
  assert.deepEqual(project.settings.i18n.languages.map((l: any) => l.id), ['en', 'sk', 'cs'])
  assert.deepEqual([project.settings.locales, project.settings.defaultLocale, project.settings.fallbacks], [undefined, undefined, undefined])
  assert.equal(project.settings.i18n.permalinks.post.localized.sk, '/clanky/{slug}')
  // TES-517: languages are only settings.i18n: PUT …/locales is gone, and PATCH /v1/projects names the place for the old keys.
  assert.equal((await call('PUT', `/v1/projects/${pid}/locales`, { body: { locales: [{ id: 'en', title: 'English' }], defaultLocale: 'en' } })).status, 404)
  for (const settings of [{ locales: [{ id: 'en', title: 'English' }] }, { defaultLocale: 'en' }, { fallbacks: { sk: ['en'] } }]) {
    const r = await call('PATCH', `/v1/projects/${pid}`, { body: { settings } })
    assert.equal(r.status, 422, JSON.stringify(settings))
    assert.equal(r.json.error.code, 'invalid_settings')
    assert.match(r.json.error.hint, /PATCH \/v1\/projects\/<project>\/i18n/)
  }
  const after = (await call('GET', `/v1/projects/${pid}/i18n`)).json.i18n
  assert.equal(after.languages[1].tag, 'sk-SK')
  assert.equal(after.languages[2].enabled, false)
  assert.equal(after.permalinks.post.pattern, '/blog/{slug}')
})

test('http: publish → resolve 200 with alternates, x-default and switcher; 308s; localized 404', async () => {
  const r = await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'home', attributes: { _type: 'page', title: { en: 'Home', sk: 'Domov' }, slug: loc('home', 'domov') } },
    { actionType: 'sanity.action.document.create', publishedId: 'about', attributes: { _type: 'page', title: { en: 'About', sk: 'O nás' }, slug: loc('about', 'o-nas') } },
    { actionType: 'sanity.action.document.create', publishedId: 'team', attributes: { _type: 'page', title: { en: 'Team', sk: 'Tím' }, slug: loc('team', 'tim'), parent: ref('about') } },
    { actionType: 'sanity.action.document.create', publishedId: 'hello-world', attributes: { _type: 'post', title: 'Hello world', slug: slug('hello-world') } },
    { actionType: 'separe.action.document.translate', publishedId: 'hello-world', lang: 'sk', attributes: { title: 'Ahoj svet', slug: slug('ahoj-svet') } },
    { actionType: 'sanity.action.document.create', publishedId: 'ada', attributes: { _type: 'author', name: 'Ada', slug: slug('ada') } },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal((await publish('home', 'about', 'team', 'hello-world', 'hello-world--sk', 'ada')).status, 200)
  const en = await route('/blog/hello-world')
  assert.deepEqual([en.status, en.lang, en.id, en.type, en.url], [200, 'en', 'hello-world', 'post', 'https://example.com/blog/hello-world'])
  assert.deepEqual(en.alternates.map((a: any) => a.url), ['https://example.com/blog/hello-world', 'https://example.com/sk/clanky/ahoj-svet'])
  assert.equal(en.xDefault, 'https://example.com/blog/hello-world')
  assert.deepEqual(en.switcher.map((s: any) => [s.lang, s.url, s.available]), [['en', '/blog/hello-world', true], ['sk', '/sk/clanky/ahoj-svet', true]])
  const sk = await route('/sk/clanky/ahoj-svet')
  assert.deepEqual([sk.lang, sk.tag, sk.id, sk.groupId], ['sk', 'sk-SK', 'hello-world--sk', 'hello-world'])
  assert.deepEqual([(await route('/')).id, (await route('/sk')).id, (await route('/sk/o-nas/tim')).id], ['home', 'home', 'team'])
  assert.deepEqual(await route('/en/blog/hello-world'), { status: 308, redirect: '/blog/hello-world', site: '', lang: 'en', reason: 'default-prefix' })
  assert.equal((await route('/blog/hello-world/')).redirect, '/blog/hello-world')
  assert.equal((await route('/Blog/Hello-World')).redirect, '/blog/hello-world')
  const miss = await route('/sk/neexistuje')
  assert.deepEqual([miss.status, miss.lang], [404, 'sk'])
  // Archive of the translated base.
  const arch = await route('/sk/clanky')
  assert.deepEqual([arch.status, arch.kind, arch.type, arch.alternates.length], [200, 'archive', 'post', 2])
  // Public + cacheable: ETag and 304.
  const res = await call('GET', `/p/${pid}/v1/routes/production/resolve?path=/blog/hello-world`, { noAuth: true })
  const etag = res.headers.get('etag')!
  assert.match(res.headers.get('cache-control')!, /public/)
  const again = await http.request(`http://cms.test/p/${pid}/v1/routes/production/resolve?path=/blog/hello-world`, { headers: { 'if-none-match': etag } })
  assert.equal(again.status, 304)
  // Drafts need a token.
  assert.equal((await call('GET', `/p/${pid}/v1/routes/production/resolve?path=/&perspective=drafts`, { noAuth: true })).status, 401)
})

test('http: slug and parent changes keep old URLs as 308s; children are re-indexed', async () => {
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'hello-world', patch: { set: { slug: slug('hello-separe') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'hello-world' }])
  assert.equal((await route('/blog/hello-separe')).id, 'hello-world')
  assert.deepEqual(await route('/blog/hello-world'), { status: 308, redirect: '/blog/hello-separe', site: '', lang: 'en', reason: 'previous' })
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'about', patch: { set: { 'slug.en': slug('about-us') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'about' }])
  assert.equal((await route('/about-us/team')).id, 'team')
  assert.equal((await route('/about/team')).redirect, '/about-us/team')
  assert.equal((await route('/about')).redirect, '/about-us')
  assert.equal((await route('/sk/o-nas/tim')).id, 'team', 'unchanged languages keep their URL')
  // A new document claiming an old path replaces the previous row.
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'new-about', attributes: { _type: 'page', title: { en: 'Old about' }, slug: loc('about') } }, { actionType: 'sanity.action.document.publish', publishedId: 'new-about' }])
  assert.equal((await route('/about')).id, 'new-about')
})

test('http: path uniqueness — 409 path_conflict at publish, conflict issue in the editor', async () => {
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'clash', attributes: { _type: 'page', title: { en: 'Clash' }, slug: loc('blog/hello-separe') } }])
  const info = await call('GET', `/p/${pid}/v1/data/info/production/clash`)
  const issue = info.json.validation.errors.find((e: any) => e.code === 'path_conflict')
  assert.ok(issue, JSON.stringify(info.json.validation))
  assert.equal(issue.path, 'slug.en')
  assert.match(issue.message, /already used by post "hello-world"/)
  const pub = await publish('clash')
  assert.equal(pub.status, 409)
  assert.equal(pub.json.error.code, 'path_conflict')
  assert.deepEqual([pub.json.error.details.conflicts[0].id, pub.json.error.details.conflicts[0].conflictsWith.id, pub.json.error.details.conflicts[0].path], ['clash', 'hello-world', '/blog/hello-separe'])
  // Routed types are unique by URL, not by slug: two pages with the slug "team" under different parents are fine.
  const ok = await actions([{ actionType: 'sanity.action.document.create', publishedId: 'team2', attributes: { _type: 'page', title: { en: 'Team' }, slug: loc('team'), parent: ref('new-about') } }, { actionType: 'sanity.action.document.publish', publishedId: 'team2' }])
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal((await route('/about/team')).id, 'team2')
  // Strategy "none": cross-language collisions are caught by the settings dry run and refused on save.
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'noviny', attributes: { _type: 'post', _lang: 'sk', title: 'Noviny', slug: slug('hello-separe') } }, { actionType: 'sanity.action.document.publish', publishedId: 'noviny' }])
  const none = { ...I18N(), routing: { strategy: 'none', trailingSlash: 'never' }, permalinks: { ...I18N().permalinks, post: { pattern: '/blog/{slug}' } } }
  const dry = await putI18n(none, { dryRun: true })
  assert.ok(dry.json.urlImpact.conflicts.some((c: any) => c.id === 'noviny' && c.conflictsWith.id === 'hello-world'), JSON.stringify(dry.json.urlImpact))
  assert.ok(dry.json.urlImpact.changed > 0)
  const refused = await putI18n(none)
  assert.equal(refused.status, 409)
  assert.equal(refused.json.error.code, 'path_conflict')
})

test('http: TES-677 a site\'s URL overrides are written by PUT …/sites (URL impact, path_conflict, 308s); PATCH …/i18n refuses sites', async () => {
  const V = `/v1/projects/${pid}`
  const viaI18n = await call('PATCH', `${V}/i18n`, { body: { i18n: {}, sites: [{ id: 'main', i18n: { routing: { strategy: 'none' } } }] } })
  assert.deepEqual([viaI18n.status, viaI18n.json.error.code], [400, 'bad_request'])
  assert.match(viaI18n.json.error.hint, /PUT \/v1\/projects\/<project>\/sites/)
  assert.equal((await call('GET', `${V}/i18n`)).json.sites, undefined, 'the sites are read from GET …/sites')
  assert.equal((await call('PUT', `${V}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://example.com' }] } })).status, 200)
  // An English page at /clanky/ahoj-svet: strategy "none" on the site gives the Slovak post the same URL.
  assert.equal((await actions([
    { actionType: 'sanity.action.document.create', publishedId: 'clanky', attributes: { _type: 'page', title: { en: 'Clanky' }, slug: loc('clanky') } },
    { actionType: 'sanity.action.document.create', publishedId: 'ahoj', attributes: { _type: 'page', title: { en: 'Ahoj' }, slug: loc('ahoj-svet'), parent: ref('clanky') } },
  ])).status, 200)
  assert.equal((await publish('clanky', 'ahoj')).status, 200)
  const before = JSON.stringify((await call('GET', V)).json.project.settings)
  const none = [{ id: 'main', name: 'Main', url: 'https://example.com', i18n: { routing: { strategy: 'none' } } }]
  const dry = await call('PUT', `${V}/sites?dryRun=true`, { body: { sites: none } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.urlImpact.conflicts.some((c: any) => [c.id, c.conflictsWith.id].includes('hello-world--sk') && [c.id, c.conflictsWith.id].includes('ahoj')), JSON.stringify(dry.json.urlImpact))
  assert.ok(dry.json.urlImpact.changed > 0)
  const refused = await call('PUT', `${V}/sites`, { body: { sites: none } })
  assert.deepEqual([refused.status, refused.json.error.code], [409, 'path_conflict'])
  assert.match(refused.json.error.hint, /force: true/)
  assert.equal(JSON.stringify((await call('GET', V)).json.project.settings), before, 'nothing was saved')
  // A change without conflicts: the old URL answers 308 after the save (the route index is synced around it).
  const prefixed = [{ id: 'main', name: 'Main', url: 'https://example.com', i18n: { routing: { strategy: 'prefix' } } }]
  const saved = await call('PUT', `${V}/sites`, { body: { sites: prefixed } })
  assert.equal(saved.status, 200, saved.text)
  assert.ok(saved.json.urlImpact.changed > 0, JSON.stringify(saved.json.urlImpact))
  assert.equal((await route('/en/blog/hello-separe')).id, 'hello-world')
  const old = await route('/blog/hello-separe')
  assert.deepEqual([old.status, old.redirect], [308, '/en/blog/hello-separe'])
  // A change of a site's name only touches no URL.
  const renamed = await call('PUT', `${V}/sites`, { body: { sites: [{ ...prefixed[0], name: 'Main site' }] } })
  assert.equal(renamed.json.urlImpact, undefined)
  assert.equal((await call('PUT', `${V}/sites`, { body: { sites: [] } })).status, 200)
  assert.equal((await route('/blog/hello-separe')).id, 'hello-world')
  assert.equal((await actions(['ahoj', 'clanky'].map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })))).status, 200)
})

test('http: separe::url, reverse lookup, batch urls, list, config, sitemap, webhooks, rebuild', async () => {
  const q = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '*[_id == "team"][0]{ "en": separe::url(_id, "en"), "sk": separe::url(_id, "sk"), "post": separe::url(*[_id == "hello-world--sk"][0], "en"), "none": separe::url("ada", "cs") }' } })
  assert.deepEqual(q.json.result, { en: '/about-us/team', sk: '/sk/o-nas/tim', post: '/blog/hello-separe', none: '/authors/ada' })
  const urls = (await call('GET', `/p/${pid}/v1/routes/production/doc/hello-world--sk`, { noAuth: true })).json
  assert.deepEqual(urls.urls, { en: { url: 'https://example.com/blog/hello-separe', path: '/blog/hello-separe' }, sk: { url: 'https://example.com/sk/clanky/ahoj-svet', path: '/sk/clanky/ahoj-svet' } })
  const batch = (await call('POST', `/p/${pid}/v1/routes/production/urls`, { body: { ids: ['hello-world', 'about', 'missing'], lang: 'sk' }, noAuth: true })).json.urls
  assert.deepEqual([batch['hello-world'].path, batch.about.path, batch.missing], ['/sk/clanky/ahoj-svet', '/sk/o-nas', null])
  const list = (await call('GET', `/p/${pid}/v1/routes/production/list?lang=sk&type=page`, { noAuth: true })).json
  assert.ok(list.items.some((i: any) => i.path === '/sk/o-nas/tim' && i.segments.join('/') === 'o-nas/tim'))
  const cfg = (await call('GET', `/p/${pid}/v1/routes/production/config`, { noAuth: true })).json
  assert.equal(cfg.sites[0].strategy, 'prefix-except-default')
  assert.deepEqual(cfg.sites[0].archives.post, { en: '/blog', sk: '/sk/clanky' })
  assert.deepEqual(cfg.sites[0].languages.map((l: any) => l.root), ['/', '/sk'])
  const xml = await call('GET', `/p/${pid}/v1/routes/production/sitemap.xml`, { noAuth: true })
  assert.match(xml.headers.get('content-type')!, /application\/xml/)
  assert.match(xml.text, /<xhtml:link rel="alternate" hreflang="x-default" href="https:\/\/example.com\/blog\/hello-separe"\/>/)
  const json = (await call('GET', `/p/${pid}/v1/routes/production/sitemap`, { noAuth: true })).json
  assert.deepEqual(json.find((e: any) => e.url === 'https://example.com/sk/o-nas/tim').alternates.languages, { 'en-US': 'https://example.com/about-us/team', 'sk-SK': 'https://example.com/sk/o-nas/tim', 'x-default': 'https://example.com/about-us/team' })
  // Webhook payloads of routed documents carry urls and previousUrls.
  const project = app.project(pid)
  const ds = app.dataset(project)
  const hook = app.admin.createHook({ projectId: pid, datasetId: ds.id, name: 'site', url: 'http://127.0.0.1:9/hook', events: ['published'], filter: null, projection: null, headers: {} })
  await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'ada', patch: { set: { slug: slug('ada-lovelace') } } }, { actionType: 'sanity.action.document.publish', publishedId: 'ada' }])
  const row = app.admin.db.prepare('SELECT body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 1').get(hook.id) as { body: string }
  const body = JSON.parse(row.body)
  assert.deepEqual(body.urls, { en: '/authors/ada-lovelace', sk: '/sk/authors/ada-lovelace' })
  assert.deepEqual(body.previousUrls, { en: '/authors/ada', sk: '/sk/authors/ada' })
  const rebuilt = await call('POST', `/v1/projects/${pid}/routes/rebuild`)
  assert.equal(rebuilt.status, 200)
  assert.ok(rebuilt.json.datasets.production)
  // llms.txt documents the URL rules.
  const llms = await call('GET', `/p/${pid}/v1/llms.txt`)
  assert.match(llms.text, /## URLs[\s\S]*post \/blog\/\{slug\} \(sk: \/clanky\/\{slug\}\)[\s\S]*separe::url/)
})

test('http: fallback policy, disabled languages and read scopes never leak URLs', async () => {
  await actions([{ actionType: 'sanity.action.document.create', publishedId: 'only-en', attributes: { _type: 'post', title: 'Only English', slug: slug('only-en') } }, { actionType: 'sanity.action.document.publish', publishedId: 'only-en' }])
  assert.equal((await route('/sk/clanky/only-en')).status, 404, 'hide is the default')
  const fb = { ...I18N(), permalinks: { ...I18N().permalinks, post: { ...I18N().permalinks.post, untranslated: 'fallback' } } }
  assert.equal((await putI18n(fb)).status, 200)
  const r = await route('/sk/clanky/only-en')
  assert.deepEqual([r.status, r.fallback, r.canonical, r.alternates.length], [200, true, 'https://example.com/blog/only-en', 1])
  const map = (await call('GET', `/p/${pid}/v1/routes/production/sitemap`, { noAuth: true })).json
  assert.ok(!map.some((e: any) => e.url.endsWith('/sk/clanky/only-en')))
  // Enable cs → routed; disable → gone from resolve and sitemap.
  const withCs = { ...fb, languages: fb.languages.map((l) => (l.id === 'cs' ? { ...l, enabled: true } : l)) }
  assert.equal((await putI18n(withCs)).status, 200)
  assert.equal((await route('/cs/authors/ada-lovelace')).lang, 'cs')
  assert.equal((await putI18n(fb)).status, 200)
  assert.equal((await route('/cs/authors/ada-lovelace')).status, 404)
  assert.equal((await route('/cs/authors/ada')).status, 404, 'no previous-path redirect into a disabled language')
  assert.ok(!(await call('GET', `/p/${pid}/v1/routes/production/sitemap.xml`, { noAuth: true })).text.includes('/cs/'))
  // A custom role (WS-B) that may only read posts. TES-532: published routes of a public dataset are public, so it gets
  // every URL an anonymous visitor gets (resolve, sitemap, separe::url); its type scope still applies to drafts.
  const role = app.identity.store.createRole(pid, { name: 'Blog reader', permissions: ['content:read'], types: { read: ['post'], write: ['post'] } })
  const user = app.admin.createUser({ email: 'reader@routing.dev', name: 'Reader', passwordHash: 'x', status: 'active' })
  app.admin.setMember(pid, user.id, 'viewer')
  app.admin.db.prepare('UPDATE memberships SET role_id = ? WHERE project_id = ? AND user_id = ?').run(role.id, pid, user.id)
  const session = `separe_session=${app.admin.createSession(user.id).cookie}`
  const asReader = async (path: string, drafts = false) => (await call('GET', `/p/${pid}/v1/routes/production/resolve?path=${encodeURIComponent(path)}${drafts ? '&perspective=drafts' : ''}`, { cookie: session })).json
  assert.equal((await asReader('/blog/hello-separe')).status, 200)
  assert.equal((await asReader('/about-us/team')).status, 200, 'a published URL of a public dataset is public')
  assert.equal((await asReader('/about-us/team', true)).status, 404, 'the type scope still applies to drafts')
  const readerMap = (await call('GET', `/p/${pid}/v1/routes/production/sitemap`, { cookie: session })).json
  const anonMap = (await call('GET', `/p/${pid}/v1/routes/production/sitemap`, { noAuth: true })).json
  assert.deepEqual(readerMap.map((e: any) => e.url).sort(), anonMap.map((e: any) => e.url).sort(), 'the same sitemap as an anonymous visitor')
  const pub = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '{"team": separe::url("team", "en"), "post": separe::url("hello-world", "en")}' }, cookie: session })
  assert.deepEqual(pub.json.result, { team: '/about-us/team', post: '/blog/hello-separe' })
  const q = await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: '{"team": separe::url("team", "en"), "post": separe::url("hello-world", "en")}', perspective: 'drafts' }, cookie: session })
  assert.deepEqual(q.json.result, { team: null, post: '/blog/hello-separe' })
  // A private dataset: no anonymous reader, so the type scope applies to published routes too.
  const prod = app.admin.dataset(pid, 'production')!
  app.admin.updateDataset(prod.id, 'private')
  try {
    assert.equal((await asReader('/about-us/team')).status, 404, 'private dataset: the type scope applies')
    assert.equal((await asReader('/blog/hello-separe')).status, 200)
  } finally { app.admin.updateDataset(prod.id, 'public') }
})

test('mcp: routing tools have titles + annotations and answer like the API', async () => {
  const { secret } = app.admin.createToken({ projectId: pid, label: 'agent', permissions: ['content:read', 'admin'] })
  const rpc = async (method: string, params: unknown) => (await call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: 1, method, params } })).json.result
  const tools = (await rpc('tools/list', {})).tools.filter((t: any) => ['get_settings', 'update_settings', 'resolve_route', 'get_document_urls'].includes(t.name))
  assert.equal(tools.length, 4)
  for (const t of tools) assert.ok(t.title && t.annotations && typeof t.annotations.readOnlyHint === 'boolean', t.name)
  assert.equal(tools.find((t: any) => t.name === 'update_settings').annotations.readOnlyHint, false)
  // Languages and URLs are the i18n section of the one settings model (dry run first: URL impact).
  const i18n = (await rpc('tools/call', { name: 'get_settings', arguments: { section: 'i18n' } })).structuredContent
  assert.ok(i18n.i18n.languages.length)
  const dryI18n = (await rpc('tools/call', { name: 'update_settings', arguments: { section: 'i18n', value: { i18n: { routing: i18n.i18n.routing } }, dryRun: true } })).structuredContent
  assert.equal(dryI18n.dryRun, true)
  const r = await rpc('tools/call', { name: 'resolve_route', arguments: { path: '/sk/clanky/ahoj-svet' } })
  assert.equal(r.structuredContent.id, 'hello-world--sk')
  const u = await rpc('tools/call', { name: 'get_document_urls', arguments: { id: 'hello-world' } })
  assert.equal(u.structuredContent.urls.sk.path, '/sk/clanky/ahoj-svet')
  assert.equal(u.structuredContent.patterns.sk, '/clanky/{slug}')
  const dry = await rpc('tools/call', { name: 'update_settings', arguments: { section: 'i18n', value: { i18n: { ...I18N(), routing: { strategy: 'prefix', trailingSlash: 'never' } } }, dryRun: true } })
  assert.equal(dry.isError, false)
  assert.ok(dry.structuredContent.urlImpact.changed > 0)
})

test('dataops (WS-E): an export/import round-trips settings.i18n and the imported project resolves', async () => {
  const { exportSourceFromApp, streamExport, readArchive } = await import('../src/dataops/archive.ts')
  const { importArchive } = await import('../src/dataops/import.ts')
  const { systemCtx } = await import('../src/dataops/core.ts')
  const { stream } = streamExport(exportSourceFromApp(app, pid, { datasets: ['production'], kind: 'dataset' }))
  const archive = await readArchive(stream)
  const target = app.admin.createProject({ name: 'Copy' })
  const copy = app.project(target.id)
  // TES-622: a dataset export carries the project's settings too; the import applies them with the schema.
  await importArchive(app, systemCtx(app, copy, app.dataset(copy), 'test'), archive, { schema: true, settings: true, as: 'archive' })
  const copied = app.project(target.id).settings.i18n!
  assert.deepEqual(copied.permalinks, app.project(pid).settings.i18n!.permalinks)
  assert.deepEqual(copied.languages.map((l) => [l.id, l.tag, l.enabled]), app.project(pid).settings.i18n!.languages.map((l) => [l.id, l.tag, l.enabled]))
  const r = (await call('GET', `/p/${target.id}/v1/routes/production/resolve?path=/sk/clanky/ahoj-svet`, { noAuth: true })).json
  assert.deepEqual([r.status, r.id], [200, 'hello-world--sk'])
})

// ---------------------------------------------------------------- Next helpers

const bundle = (over: Partial<I18nSettings> = {}) => ({ version: 1 as const, defaultSite: '', sites: routingConfigs(settings(over)).map(publicConfig) })
const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers })

test('next: the proxy rewrites, redirects non-canonical forms and detects the language only on "/"', () => {
  const config = bundle()
  const d = (url: string, headers?: Record<string, string>, extra: Record<string, unknown> = {}) => routeRequest(req(url, headers), { config, ...extra })
  assert.deepEqual([d('https://example.com/blog/hello').action, d('https://example.com/blog/hello').url], ['rewrite', 'https://example.com/en/blog/hello'])
  assert.equal(d('https://example.com/sk/clanky/ahoj?x=1').url, 'https://example.com/sk/clanky/ahoj?x=1')
  assert.equal(d('https://example.com/').url, 'https://example.com/en')
  assert.deepEqual([d('https://example.com/en/blog/hello').status, d('https://example.com/en/blog/hello').url], [308, 'https://example.com/blog/hello'])
  assert.equal(d('https://example.com/sk/clanky/ahoj/').url, 'https://example.com/sk/clanky/ahoj')
  assert.equal(d('https://example.com/SK/clanky').url, 'https://example.com/sk/clanky')
  assert.equal(d('https://example.com/_next/static/x.js').action, 'next')
  assert.equal(d('https://example.com/blog/x', {}, { rewriteTo: '/[site]/[lang]' }).url, 'https://example.com/en/blog/x', 'an empty site segment collapses')
  // prefix + detectLanguage: only "/" is detected (cookie, then Accept-Language); other unprefixed paths 308 to the default.
  const pre = bundle({ routing: { strategy: 'prefix', trailingSlash: 'never', detectLanguage: true, domains: { sk: 'https://example.sk' } } })
  const p = (url: string, headers?: Record<string, string>) => routeRequest(req(url, headers), { config: pre })
  assert.deepEqual([p('https://example.com/', { 'accept-language': 'sk-SK,sk;q=0.9,en;q=0.5' }).status, p('https://example.com/', { 'accept-language': 'sk-SK,sk;q=0.9' }).url], [307, 'https://example.sk/'])
  assert.equal(p('https://example.com/', { cookie: 'NEXT_LOCALE=en', 'accept-language': 'sk' }).url, 'https://example.com/en')
  assert.deepEqual([p('https://example.com/blog/x', { 'accept-language': 'sk' }).status, p('https://example.com/blog/x').url], [308, 'https://example.com/en/blog/x'])
  assert.deepEqual([p('https://example.sk/clanky/x', { host: 'example.sk' }).action, p('https://example.sk/clanky/x', { host: 'example.sk' }).url], ['rewrite', 'https://example.sk/sk/clanky/x'])
  assert.equal(p('https://example.com/sk/clanky/x').url, 'https://example.sk/clanky/x')
  // The proxy agrees with the server resolver on canonical redirects.
  const idx = indexOf()
  for (const path of ['/en/blog/hello', '/blog/hello/', '/SK/clanky/ahoj']) {
    const server = resolve(idx, { path })
    assert.equal(new URL(d(`https://example.com${path}`).url!).pathname, server.status === 308 ? server.redirect : '', path)
  }
  assert.equal(localePath(config, 'sk', '/clanky/ahoj'), '/sk/clanky/ahoj')
  assert.equal(localePath(config, 'en'), '/')
})

test('next: TES-494 the proxy picks the site by Host; X-Forwarded-Host only with trustForwardedHost', () => {
  const config = { version: 1 as const, defaultSite: '', sites: routingConfigs(settings({}, { sites: [{ id: 'main', url: 'https://example.com' }, { id: 'blog', url: 'https://blog.example.com' }] })).map(publicConfig) }
  const site = (headers: Record<string, string>, extra: Record<string, unknown> = {}) => routeRequest(req('https://example.com/', headers), { config, ...extra }).site
  assert.equal(site({ host: 'blog.example.com' }), 'blog')
  assert.equal(site({ host: 'example.com' }), 'main')
  // A visitor's own X-Forwarded-Host does not choose the site.
  assert.equal(site({ host: 'example.com', 'x-forwarded-host': 'blog.example.com' }), 'main', 'a spoofed X-Forwarded-Host is ignored')
  assert.equal(site({ 'x-forwarded-host': 'blog.example.com' }), 'main', 'no Host header: the request URL, not the forwarded host')
  // Behind a proxy you run: the last entry is the one the nearest proxy added.
  assert.equal(site({ host: 'internal:3000', 'x-forwarded-host': 'blog.example.com' }, { trustForwardedHost: true }), 'blog')
  assert.equal(site({ host: 'internal:3000', 'x-forwarded-host': 'blog.example.com, example.com' }, { trustForwardedHost: true }), 'main', 'an appended chain: the proxy\'s entry wins over the visitor\'s')
  assert.equal(site({ host: 'blog.example.com' }, { trustForwardedHost: true }), 'blog', 'no header: Host')
})

test('next: buildAlternates, htmlLang, resolveRoute and separeStaticParams', async () => {
  const idx = indexOf()
  const r = resolve(idx, { path: '/sk/clanky/ahoj' })
  assert.deepEqual(buildAlternates(r), { canonical: 'https://example.com/sk/clanky/ahoj', languages: { 'en-US': 'https://example.com/blog/hello', 'sk-SK': 'https://example.com/sk/clanky/ahoj', 'x-default': 'https://example.com/blog/hello' } })
  assert.deepEqual(htmlLang(r as any), { lang: 'sk-SK', dir: 'ltr' })
  const fake = {
    config: () => ({ projectId: 'p1' }),
    routes: {
      resolve: async (path: string, o: any) => resolve(idx, { path, lang: o.lang, site: o.site }),
      list: async () => [...idx.rows].map((row) => ({ lang: row.lang, type: row.type, segments: resolve(idx, { path: row.path }).status === 200 ? (resolve(idx, { path: row.path }) as any).segments : [] })),
    },
    fetch: async (_q: string, params: any) => ({ _id: params.id, lang: params.lang, contentLang: params.contentLang }),
  }
  const helpers = createRouteHelpers({ client: fake as any })
  const navigation = { notFound: () => { throw new Error('404') }, permanentRedirect: (u: string) => { throw new Error(`308 ${u}`) } }
  const { route: rr, doc } = await helpers.resolveRoute({ lang: 'sk', path: ['clanky', 'ahoj'] }, { queries: { post: 'q' }, navigation: navigation as any })
  assert.deepEqual([rr.id, doc], ['hello--sk', { _id: 'hello--sk', lang: 'sk', contentLang: 'sk' }])
  await assert.rejects(helpers.resolveRoute({ lang: 'sk', path: ['nope'] }, { navigation: navigation as any }), /404/)
  // A malformed %-escape in a segment is an unknown page (404), not a URIError (a 500).
  await assert.rejects(helpers.resolveRoute({ lang: 'sk', path: ['%E0%A4%A'] }, { navigation: navigation as any }), /404/)
  const params = await helpers.separeStaticParams({ types: ['post'] })
  assert.deepEqual((params as { lang: string; path: string[] }[]).filter((p) => p.path.length === 2).sort((a, b) => a.lang.localeCompare(b.lang)), [{ lang: 'en', path: ['blog', 'hello'] }, { lang: 'sk', path: ['clanky', 'ahoj'] }])
})

test('engine: normalizeI18n defaults (tags, native names, rtl)', () => {
  const n = normalizeI18n({ i18n: { languages: [{ id: 'ar' } as never, { id: 'pt_BR' } as never], defaultLanguage: 'ar' } })
  assert.equal(n.languages[1].tag, 'pt-BR')
  const cfg = routingConfig({ i18n: n })
  assert.deepEqual(cfg.languages.map((l) => [l.prefix, l.dir]), [['ar', 'rtl'], ['pt-br', 'ltr']])
  assert.ok(n.languages[0].nativeName.length > 0)
})
