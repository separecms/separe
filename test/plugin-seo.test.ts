// 0.18: the built-in SEO plugin (plugins/seo): analysis rules, metadata, sitemap settings on the core sitemap, robots,
// option validation, routes and MCP tools (including permission denial), and the built-in plugin registry.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { joinParts } from '../src/plugins/parts.ts'
import { BUILTIN_PLUGINS, builtinEntries, expandBuiltin } from '../src/plugins/builtin.ts'
import { validateOptions } from '../src/plugins/options.ts'
import { sitemapXml } from '../src/i18n/resolver.ts'
import { agents } from '../src/agent/index.ts'

// The plugin is plain JS (its .d.ts covers only next.js); import it untyped.
const lib = (f: string) => import(`../plugins/seo/studio/lib/${f}` as string)
const { analyze, suggest: _suggest } = await lib('analyze.js')
const { extract } = await lib('extract.js')
const textLib = await lib('text.js')
const { pixelWidth, truncatePx, fleschReadingEase, countPhrase, containsPhrase, clampWords } = textLib
const { checkOptions, codeRulesOf, resolveSettings } = await lib('settings.js')
const { appliesTo, appliesRows, checkSeoTypeOption, withTypes } = await lib('applies.js')
const { applySitemap, composeRobots, robotsFor, robotsTxt } = await lib('sitemap.js')
const { resolvePage, jsonLdString, ogLocale } = await lib('meta.js')
const { applyTemplate, checkSite, siteDefaults, unknownVariables, DEFAULT_TEMPLATE, pageOf, normalizeRoute, pageRouteProblem, sourceLabel } = await lib('site.js')
const { settingsDocId, settingsTypeOf } = await import('../plugins/seo/server/site.js' as string)
const { toNextMetadata, jsonLd, createSeo } = await import('../plugins/seo/next.js' as string)

const ROOT = resolve(import.meta.dirname, '..')

// ---------------------------------------------------------------- fixtures

let k = 0
const span = (text: string, marks: string[] = []) => ({ _type: 'span', _key: `s${k++}`, text, marks })
const block = (text: string, style = 'normal', extra: Record<string, unknown> = {}) => ({ _type: 'block', _key: `b${k++}`, style, markDefs: [], children: [span(text)], ...extra })
const linked = (text: string, def: Record<string, unknown>) => ({ _type: 'block', _key: `b${k++}`, style: 'normal', markDefs: [{ _key: 'l1', ...def }], children: [span(text, ['l1'])] })
const img = (ref: string, alt?: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref }, ...(alt !== undefined ? { alt } : {}) })
const REF = 'image-aaaabbbbccccddddeeeeffff0000111122223333-1200x630-png'

const EN_BODY = [
  block('Coffee brewing at home is easier than it looks. However, a few habits make a big difference to the taste of every cup you make.'),
  block('Choose your beans', 'h2'),
  block('Fresh beans matter most. Because coffee loses aroma within weeks, buy small bags often. For example, a 250 g bag lasts one person about two weeks.'),
  linked('Read our grinder guide for the details.', { _type: 'link', href: '/guides/grinders' }),
  linked('The Specialty Coffee Association publishes brewing ratios.', { _type: 'link', href: 'https://sca.coffee/research' }),
  block('Coffee brewing temperature', 'h2'),
  block('Water just off the boil works well. Then pour slowly in circles. Finally, let the coffee rest for a minute before you drink it, so the flavours settle.'),
  { _type: 'image', _key: 'i1', asset: { _type: 'reference', _ref: REF }, alt: 'A pour-over coffee setup on a wooden table' },
]

const goodPost = {
  _id: 'post-good', _type: 'post', _updatedAt: '2026-11-01T10:00:00Z', title: 'Coffee brewing at home', slug: { _type: 'slug', current: 'coffee-brewing-at-home' },
  body: EN_BODY,
  seo: { metaTitle: 'Coffee brewing at home: a simple guide for better cups', metaDescription: 'Coffee brewing at home made simple: pick fresh beans, get the water temperature right and pour slowly. A short guide for better coffee every morning.', focusKeyphrase: 'coffee brewing' },
}

// ---------------------------------------------------------------- pure: text and analysis

test('text helpers: Arial pixel widths, truncation, phrases, Flesch', () => {
  assert.ok(pixelWidth('iiii', 20) < pixelWidth('WWWW', 20))
  assert.equal(pixelWidth('', 20), 0)
  const long = 'A very long search result title that keeps going far beyond what any search engine shows'
  const cut = truncatePx(long, 580, 20)
  assert.ok(cut.endsWith('…') && pixelWidth(cut, 20) <= 580, cut)
  assert.equal(countPhrase('Coffee brewing is fun. I like coffee-brewing and Coffee Brewing!', 'coffee brewing'), 3)
  assert.ok(containsPhrase('Brewing great coffee', 'coffee brewing'))      // any order, like Yoast
  assert.ok(containsPhrase('Žltý kôň skáče', 'zlty kon'))                    // accent-insensitive
  assert.ok(fleschReadingEase('The cat sat on the mat. It was a good cat.')! > 80)
  assert.equal(clampWords('One two three four five', 13), 'One two three.')
})

test('analysis: a well-written English post scores well; checks carry paths and fixes', () => {
  const a = analyze(goodPost, { options: {}, locale: 'en', url: 'https://example.com/blog/coffee-brewing-at-home', otherKeyphrases: [] })
  const by = Object.fromEntries(a.checks.map((c: any) => [c.id, c]))
  for (const id of ['title-length', 'description-length', 'keyphrase-title', 'keyphrase-description', 'keyphrase-slug', 'keyphrase-intro', 'keyphrase-subheading', 'links-internal', 'links-external', 'image-alt', 'keyphrase-unique', 'single-h1']) {
    assert.equal(by[id]?.status, 'good', `${id}: ${by[id]?.message}`)
  }
  assert.equal(by['text-length'].status, 'problem') // a short fixture: under 300 words
  assert.ok(a.score >= 70, String(a.score))
  assert.equal(a.rating, 'good')
  assert.equal(a.languageChecks, true)
  assert.ok(a.checks.some((c: any) => c.id === 'transition-words'))
  assert.ok(a.checks.some((c: any) => c.id === 'flesch'))
  assert.deepEqual(a.suggestions, []) // nothing empty to fill
})

test('TES-688 analysis: the author check runs only for types with authors; credits other than author do not count', async () => {
  const { authorFacts } = await lib('analyze.js')
  const opts = { options: {}, locale: 'en' }
  const author = (authorship: unknown) => analyze(goodPost, { ...opts, authorship }).checks.find((c: any) => c.id === 'author')
  assert.equal(author(null), undefined, 'no authorship field: no check')
  assert.equal(authorFacts(null, [{ ref: 'a', role: 'author' }]), null)
  const none = author(authorFacts({ field: 'byline', title: 'Byline' }, [{ ref: 'sam', role: 'photos', roleTitle: 'Photos' }]))
  assert.deepEqual([none.status, none.group, none.path], ['improve', 'seo', 'byline'], 'a warning, not a problem')
  assert.match(none.fix, /Byline \("byline"\)/)
  assert.equal(author(authorFacts({ field: 'author' }, [{ ref: 'ada', role: 'author' }, { ref: 'bo', role: 'author' }])).message, '2 authors are named.')
})

test('analysis: problems, keyphrase reuse, heading order, alt text and suggested patches', () => {
  const doc = {
    _id: 'drafts.post-bad', _type: 'post', title: 'Hello', excerpt: 'A short look at why we started this blog and what you can expect to read here every week, from guides to news.',
    mainImage: img(REF), body: [block('Intro', 'h1'), block('Text without the phrase.'), block('Deep', 'h4'), { _type: 'image', _key: 'x', asset: { _type: 'reference', _ref: REF } }],
    seo: { focusKeyphrase: 'coffee brewing guide for beginners at home', canonical: '/relative' },
  }
  const site = siteDefaults({ _id: 'siteSettings', seo: { siteName: 'Acme', separator: '·' } }, { langs: ['en'] })
  const a = analyze(doc, { options: {}, site, locale: 'en', otherKeyphrases: [{ id: 'other', title: 'Other post', keyphrase: 'Coffee brewing guide for beginners at home' }] })
  const by = Object.fromEntries(a.checks.map((c: any) => [c.id, c]))
  assert.equal(by['keyphrase-length'].status, 'improve')
  assert.equal(by['keyphrase-unique'].status, 'problem')
  assert.deepEqual(by['keyphrase-unique'].documents, ['other'])
  assert.equal(by['single-h1'].status, 'problem')
  assert.equal(by['heading-order'].status, 'improve')
  assert.equal(by['image-alt'].status, 'problem')
  assert.deepEqual(by['image-alt'].paths, ['mainImage', 'body[3]'])
  assert.equal(by['canonical'].status, 'problem')
  assert.equal(by['canonical'].path, 'seo.canonical')
  assert.equal(by['title-length'].status, 'improve') // "Hello · Acme" is short
  assert.equal(a.title.text, 'Hello · Acme')
  assert.ok(a.score < 50)
  // Suggestions fill only empty fields: title from the template, description from the excerpt, share image from mainImage.
  const ops = Object.fromEntries(a.suggestions.map((o: any) => [o.path, o.value]))
  assert.equal(ops['seo.metaTitle'], 'Hello · Acme')
  assert.match(ops['seo.metaDescription'], /^A short look at why we started this blog/)
  assert.ok(ops['seo.metaDescription'].length <= 156)
  assert.equal(ops['seo.ogImage'].asset._ref, REF)
  // Asset alt texts (from the media library) count as alt text.
  const withAlts = analyze(doc, { options: {}, assetAlts: { [REF]: 'Beans' } })
  assert.equal(withAlts.checks.find((c: any) => c.id === 'image-alt').status, 'good')
})

test('analysis: Slovak text gets language-neutral readability only; localized fields and noIndex spellings are read', () => {
  const sk = {
    _id: 'sk1', _type: 'post', title: { en: 'Coffee', sk: 'Káva doma' }, slug: { _type: 'slug', current: 'priprava-kavy-doma' },
    body: [block('Príprava kávy doma je jednoduchá. Stačí čerstvá káva a horúca voda. Potom pomaly lejte vodu.'), block('Čerstvá káva', 'h2'), block('Kupujte malé balenia kávy často.')],
    seo: { metaTitle: { sk: 'Príprava kávy doma: jednoduchý návod pre každého' }, focusKeyphrase: { sk: 'príprava kávy' }, noIndex: true },
  }
  const a = analyze(sk, { options: {}, locale: 'sk' })
  assert.equal(a.languageChecks, false)
  assert.ok(!a.checks.some((c: any) => ['transition-words', 'passive-voice', 'flesch'].includes(c.id)))
  assert.ok(a.checks.some((c: any) => c.id === 'paragraph-length'))
  assert.equal(a.title.text, 'Príprava kávy doma: jednoduchý návod pre každého')
  assert.equal(a.checks.find((c: any) => c.id === 'keyphrase-title').status, 'good')
  assert.equal(a.checks.find((c: any) => c.id === 'keyphrase-slug').status, 'good') // accents folded: "kavy"
  assert.equal(a.robots.noIndex, true)
  assert.equal(extract({ seo: { noindex: true } }).robots.noIndex, true)
  assert.equal(analyze(sk, { options: { readability: 'off' }, locale: 'sk' }).readabilityScore, null)
})

test('TES-421 per-language SEO texts: own language, configured fallbacks, a one-value text is the default language\'s', () => {
  const { seoText } = textLib
  const map = { en: 'Coffee at home', sk: 'Káva doma' }
  assert.equal(seoText(map, { langs: ['sk'], defaultLocale: 'en' }), 'Káva doma')
  assert.equal(seoText({ en: 'Coffee' }, { langs: ['sk'], defaultLocale: 'en' }), undefined, 'no other language by default')
  assert.equal(seoText({ en: 'Coffee', sk: 'Káva' }, { langs: ['cs', 'sk'], defaultLocale: 'en' }), 'Káva', 'a configured fallback')
  assert.equal(seoText('Coffee', { langs: ['en'], defaultLocale: 'en' }), 'Coffee', 'one value: the default language')
  assert.equal(seoText('Coffee', { langs: ['sk'], defaultLocale: 'en' }), undefined)
  assert.equal(seoText('Coffee', { langs: ['sk'], defaultLocale: 'en', oneLanguage: true }), 'Coffee', 'a one-language document')
  assert.equal(seoText('Coffee', { langs: ['sk'] }), 'Coffee', 'no default known: as before')

  const page = {
    _id: 'p1', _type: 'page', title: { en: 'Brewing', sk: 'Príprava' }, slug: { _type: 'slug', current: 'brewing' },
    seo: { _type: 'seo', metaTitle: { en: 'Brew better coffee at home' }, metaDescription: { en: 'How to brew.', sk: 'Ako pripraviť kávu.' },
      focusKeyphrase: { en: 'brew coffee', sk: 'príprava kávy' }, synonyms: { sk: ['káva doma'] }, canonical: { en: 'https://coffee.test/brewing' }, noIndex: false },
  }
  const i18n = { defaultLocale: 'en', perLanguage: true }
  const en = extract(page, { locale: 'en', ...i18n })
  const sk = extract(page, { locale: 'sk', ...i18n })
  assert.equal(en.metaTitle, 'Brew better coffee at home')
  assert.equal(sk.metaTitle, '')
  assert.equal(sk.metaDescription, 'Ako pripraviť kávu.')
  assert.equal(sk.keyphrase, 'príprava kávy')
  assert.deepEqual(sk.synonyms, ['káva doma'])
  assert.equal(sk.canonical, '')
  assert.equal(sk.seoLocale, 'sk')
  assert.equal(extract(page, { locale: 'sk' }).seoLocale, 'sk', 'per language, guessed from the stored maps')
  // A document-level translation (it has _lang) holds one value: no locale in the paths, the value is its own.
  const post = { _id: 'x', _type: 'post', _lang: 'sk', title: 'Káva', seo: { metaTitle: 'Káva doma' } }
  const x = extract(post, { locale: 'sk', defaultLocale: 'en', perLanguage: false })
  assert.equal(x.metaTitle, 'Káva doma')
  assert.equal(x.seoLocale, null)

  // Metadata: Slovak gets its own description and no English meta title: the Slovak title through the template.
  const site = siteDefaults({ siteName: { en: 'Coffee', sk: 'Káva' }, seo: { separator: '·' } }, { langs: ['sk', 'en'] })
  const m = resolvePage({ doc: page, locale: 'sk', site, ...i18n, url: 'https://coffee.test/sk/brewing' })
  assert.equal(m.title, 'Príprava · Káva')
  assert.equal(m.description, 'Ako pripraviť kávu.')
  assert.equal(m.sources.description.field, 'seo.metaDescription.sk')
  assert.equal(m.canonical, 'https://coffee.test/sk/brewing', 'the English canonical is not the Slovak page\'s')
  assert.equal(sourceLabel(m.sources.description), 'This page › SEO › Meta description (SK)')
  const me = resolvePage({ doc: page, locale: 'en', site: siteDefaults({ siteName: { en: 'Coffee' } }, { langs: ['en'] }), ...i18n })
  assert.equal(me.title, 'Brew better coffee at home')
  assert.equal(me.canonical, 'https://coffee.test/brewing')

  // Analysis in Slovak: per-language paths, suggestions write the Slovak text only, keyphrases compete per language.
  const a = analyze(page, { options: {}, locale: 'sk', ...i18n, otherKeyphrases: [{ id: 'o1', keyphrase: 'príprava kávy', lang: 'en' }, { id: 'o2', keyphrase: 'príprava kávy', lang: 'sk' }] })
  assert.equal(a.checks.find((c: any) => c.id === 'description-length').path, 'seo.metaDescription.sk')
  assert.deepEqual(a.checks.find((c: any) => c.id === 'keyphrase-unique').documents, ['o2'])
  assert.deepEqual(a.suggestions.filter((o: any) => /metaTitle/.test(o.path)).map((o: any) => o.path), ['seo.metaTitle.sk'])
  assert.equal(a.title.from, 'template')
  assert.equal(analyze(page, { options: {}, locale: 'en', ...i18n }).title.from, 'seo')
})

test('TES-497 the analysis reads what the page renders: one language of field-level text, no hidden sections', () => {
  const page = {
    _id: 'home', _type: 'page', title: { en: 'Home', de: 'Startseite' },
    sections: [
      { _type: 'textSection', _key: 's1', body: { en: [block('Structured content for every website.')], de: [block('Strukturierte Inhalte für jede Website.')] } },
      { _type: 'textSection', _key: 's2', _hidden: true, body: { en: [block('Launch notes nobody sees.')] } },
      { _type: 'textSection', _key: 's3', _visibleFrom: '2999-01-01T00:00:00Z', body: { en: [block('A scheduled section.')] } },
      { _type: 'textSection', _key: 's4', _visibleUntil: '2001-01-01T00:00:00Z', body: { en: [block('An expired section.')] } },
      { _type: 'textSection', _key: 's5', body: { en: [block('Only in English.')] } },
      { _type: 'gallery', _key: 's6', _hidden: true, images: [img(REF, 'Hidden')] },
    ],
  }
  const i18n = { defaultLocale: 'en', fallbacks: { cs: ['de'] } }
  const de = extract(page, { locale: 'de', ...i18n })
  // German: the German text, and English where German has none (the default language, as separe::locale renders it).
  assert.deepEqual(de.paragraphs.map((p: any) => p.text), ['Strukturierte Inhalte für jede Website.', 'Only in English.'])
  assert.equal(de.paragraphs[0].path, 'sections[0].body.de[0]')
  assert.equal(de.images.length, 0, 'an image in a hidden section is not on the page')
  const en = extract(page, { locale: 'en', ...i18n })
  assert.deepEqual(en.paragraphs.map((p: any) => p.text), ['Structured content for every website.', 'Only in English.'])
  // A configured fallback comes before the default language.
  assert.deepEqual(extract(page, { locale: 'cs', ...i18n }).paragraphs.map((p: any) => p.text), ['Strukturierte Inhalte für jede Website.', 'Only in English.'])
  // The schedule follows `now`: inside the window the section counts.
  assert.ok(extract(page, { locale: 'en', ...i18n, now: Date.parse('3000-01-01T00:00:00Z') }).paragraphs.some((p: any) => p.text === 'A scheduled section.'))
  // The analysis counts the German words only (it used to read the English intro on the German page).
  const a = analyze(page, { options: {}, locale: 'de', ...i18n })
  assert.ok(!JSON.stringify(a).includes('Launch notes'))
  assert.match(a.checks.find((c: any) => c.id === 'text-length').message, /^The text has 8 words/)
  // Without a locale every language is read (indexes of images and links across languages), hidden sections still not.
  assert.equal(extract(page).paragraphs.length, 3)
  // An object whose keys only look like locale ids is not a language map.
  assert.equal(extract({ _id: 'x', _type: 'page', cta: { url: '/x', alt: [block('Kept')] } }, { locale: 'de' }).paragraphs.length, 1)
})

// ---------------------------------------------------------------- pure: settings, metadata, sitemap, robots

test('options: cross-field checks the schema cannot express; removed editorial options are reported', () => {
  assert.deepEqual(checkOptions({ sitemap: { pageSize: 500 }, verification: { google: 'abc' } }), [])
  const issues = checkOptions({
    sitemap: { pageSize: 10, includeTypes: ['post'], excludeTypes: ['post'], types: [{ type: 'post', priority: 2 }, { type: 'post', changefreq: 'sometimes' }] },
    robots: { disallow: ['search'], sitemapUrls: ['/sitemap.xml'] }, sites: [{ site: 'a' }, { site: 'b', robots: { disallow: ['drafts'] } }], settingsType: { type: 'site settings' },
  }).map((i: any) => i.path)
  for (const p of ['sitemap.pageSize', 'sitemap.excludeTypes', 'sitemap.types[0].priority', 'sitemap.types[1].type', 'sitemap.types[1].changefreq', 'robots.disallow[0]', 'robots.sitemapUrls[0]', 'sites[1].robots.disallow[0]', 'settingsType.type']) {
    assert.ok(issues.includes(p), `missing ${p} in ${issues.join(', ')}`)
  }
  // TES-354: site name, title template, description, share image and X handle moved to seoSite; leftovers are listed.
  const removed = checkOptions({ siteName: 'Acme', titleTemplate: '%s · Acme', twitterSite: '@acme', sites: [{ site: 'blog', defaultDescription: 'x' }] })
  assert.deepEqual(removed.map((i: any) => [i.code, i.path]), [['removed_option', 'siteName'], ['removed_option', 'titleTemplate'], ['removed_option', 'sites[0].defaultDescription'], ['removed_option', 'twitterSite']])
  // Per-site values (the core `sites` option of the perSite fields) win over project values; robots add up.
  const s = resolveSettings({ robots: { disallow: ['/search'] }, verification: { google: 'g-all', bing: 'b-all' }, sites: [{ site: 'blog', robots: { blockAll: true, disallow: ['/drafts'] }, verification: { google: 'g-blog', bing: '' } }] }, 'blog')
  assert.equal(s.robots.blockAll, true)
  assert.deepEqual(s.robots.disallow, ['/search', '/drafts'])
  assert.deepEqual(s.verification, { google: 'g-blog', bing: 'b-all' }, 'an empty per-site code falls back to the project one')
  assert.equal('siteName' in s || 'titleTemplate' in s, false)
})

test('title templates: variables, the %s alias, and no dangling separators', () => {
  const v = { title: 'Post', siteName: 'Acme', sep: '·', tagline: 'Good coffee' }
  assert.equal(applyTemplate('{title} {sep} {siteName}', v), 'Post · Acme')
  assert.equal(applyTemplate('%s | Acme', v), 'Post | Acme')
  assert.equal(applyTemplate('{title} {sep} {siteName}', { ...v, siteName: '' }), 'Post', 'an empty site name leaves no "Post · "')
  assert.equal(applyTemplate('{siteName} {sep} {tagline}', { ...v, tagline: '' }), 'Acme')
  assert.equal(applyTemplate('{title} {sep} {tagline} {sep} {siteName}', { ...v, tagline: '' }), 'Post · Acme', 'separators collapse around an empty variable')
  assert.equal(applyTemplate('{title} - {page}', v), 'Post', 'unknown variables render as nothing')
  assert.equal(applyTemplate('{title} {sep} {siteName}', { ...v, title: 'Q&A: why -' }), 'Q&A: why - · Acme', 'values keep their own punctuation')
  assert.equal(applyTemplate(DEFAULT_TEMPLATE, { title: '%s', siteName: 'Acme', sep: '–' }), '%s – Acme', 'the Next.js form of a template')
  // A colon (or comma) separator attaches to the word before it, in every caller (server meta, Next's template, previews).
  const colon = { ...v, sep: ':', tagline: 'the headless CMS' }
  assert.equal(applyTemplate('{siteName} {sep} {tagline}', colon), 'Acme: the headless CMS')
  assert.equal(applyTemplate(DEFAULT_TEMPLATE, colon), 'Post: Acme')
  assert.equal(applyTemplate(DEFAULT_TEMPLATE, { ...colon, title: '%s' }), '%s: Acme', 'the Next.js title.template')
  assert.equal(applyTemplate('{title} {tagline} {sep} {siteName}', { ...colon, tagline: '' }), 'Post: Acme', 'no space before a colon left by an empty variable')
  assert.equal(applyTemplate(DEFAULT_TEMPLATE, { ...colon, sep: ',' }), 'Post, Acme')
  assert.equal(applyTemplate(DEFAULT_TEMPLATE, { ...colon, title: 'Q : A' }), 'Q : A: Acme', 'values keep their own spacing')
  assert.deepEqual(unknownVariables('{title} {page} {field:x}'), ['page', 'field:x'])
})

test('site defaults: localized values with fallbacks, the settings document\'s own name, per-type defaults and checks', () => {
  const doc = { _id: 'siteSettings--main', siteName: { en: 'Acme Inc', sk: 'Acme s.r.o.' }, seo: {
    tagline: { en: 'Good coffee' }, description: { en: 'Coffee guides.', sk: 'Návody.' }, separator: '|', xHandle: 'https://x.com/acme', titleTemplate: '{title} {sep} {siteName} {page}',
    logo: img('image-aaaa-64x64-png'), image: img('image-bbbb-1200x630-jpg'),
    types: [{ type: 'post', titleTemplate: '{title} {sep} Blog', archiveTitle: { en: 'Blog', sk: 'Články' }, image: img('image-cccc-600x300-png'), noIndex: false }, { type: 'tag', noIndex: true }, { type: 'tag', noIndex: false }],
  } }
  const en = siteDefaults(doc, { field: 'seo', langs: ['en'] })
  assert.equal(en.found, true)
  assert.equal(en.siteName, 'Acme Inc')
  assert.equal(en.siteNameFrom, 'settings', 'the document\'s own siteName when seoSite has none')
  assert.equal(en.xHandle, '@acme')
  assert.equal(en.separator, '|')
  assert.equal(en.types.post.archiveTitle, 'Blog')
  assert.equal(en.types.tag.noIndex, true, 'the first entry of a type wins')
  const sk = siteDefaults(doc, { field: 'seo', langs: ['sk', 'en'] })
  assert.equal(sk.siteName, 'Acme s.r.o.')
  assert.equal(sk.tagline, 'Good coffee', 'a missing translation falls back to the default language')
  assert.equal(sk.types.post.archiveTitle, 'Články')
  const codes = checkSite(en, { raw: doc.seo }).map((i: any) => `${i.code}@${i.path}`)
  for (const c of ['unknown_template_variable@seo.titleTemplate', 'logo_too_small@seo.logo', 'image_too_small@seo.types[0].image', 'description_too_short@seo.description']) assert.ok(codes.includes(c), `${c} in ${codes.join(', ')}`)
  assert.ok(!codes.some((c: string) => c.startsWith('image_too_small@seo.image')))
  const empty = siteDefaults(null, { langs: ['en'] })
  assert.equal(empty.found, false)
  assert.equal(empty.titleTemplate, DEFAULT_TEMPLATE)
  assert.deepEqual(checkSite(empty).map((i: any) => i.code).filter((c: string) => c.startsWith('missing_')), ['missing_site_name', 'missing_tagline', 'missing_description', 'missing_image', 'missing_logo'])
})

test('settings lookup: the singleton with a seoSite field, the settingsType option, and the problems', () => {
  const ctxOf = (types: any[]) => ({ schema: { types: () => types, type: (n: string) => types.find((t) => t.name === n) ?? null } })
  const settings = (t: any = null) => ({ settingsType: t })
  const site = { name: 'siteSettings', type: 'document', singleton: 'perSite', fields: [{ name: 'siteName', type: 'string' }, { name: 'seo', type: 'seoSite' }] }
  const brand = { name: 'brand', type: 'document', singleton: true, visibility: 'private', fields: [{ name: 'defaults', type: 'seoSite' }] }
  const post = { name: 'post', type: 'document', fields: [{ name: 'seo', type: 'seoSite' }] } // not a singleton: ignored
  assert.equal(settingsTypeOf(ctxOf([post]), settings()).problem.code, 'no_site_settings')
  const one = settingsTypeOf(ctxOf([site, post]), settings())
  assert.deepEqual([one.type, one.field, one.singleton], ['siteSettings', 'seo', 'perSite'])
  assert.equal(settingsDocId(one, 'main'), 'siteSettings--main')
  assert.equal(settingsTypeOf(ctxOf([site, brand]), settings()).problem.code, 'ambiguous_site_settings')
  const pinned = settingsTypeOf(ctxOf([site, brand]), settings({ type: 'brand', field: null }))
  assert.deepEqual([pinned.type, pinned.field, pinned.private], ['brand', 'defaults', true])
  assert.equal(settingsDocId(pinned, 'main'), 'brand')
  assert.equal(settingsTypeOf(ctxOf([site]), settings({ type: 'brand' })).problem.code, 'settings_type_not_found')
  assert.equal(settingsTypeOf(ctxOf([site, post]), settings({ type: 'post' })).problem.code, 'settings_type_not_singleton')
  assert.equal(settingsTypeOf(ctxOf([site]), settings({ type: 'siteSettings', field: 'siteName' })).problem.code, 'settings_field_not_seo_site')
})

test('metadata: fallbacks, robots, social cards, hreflang and escaped JSON-LD', () => {
  const settings = resolveSettings({})
  const site = siteDefaults({ _id: 's', seo: { siteName: 'Acme', separator: '·', xHandle: '@acme' } }, { langs: ['en'] })
  const doc = { _id: 'p', _type: 'post', _updatedAt: '2026-11-02T00:00:00Z', publishedAt: '2026-11-01T00:00:00Z', title: 'Hello </script><script>alert(1)</script>', excerpt: 'Short.', mainImage: img(REF, 'Cover'),
    seo: { noFollow: true, robots: { maxSnippet: 120 }, jsonLd: [{ preset: 'WebPage' }, { preset: 'BreadcrumbList' }, { preset: 'Custom', json: '{"@type":"Thing","name":"x"}' }, { preset: 'Custom', json: 'nope' }, { preset: 'Product', price: 9, priceCurrency: 'EUR' }] } }
  const m = resolvePage({ doc, site, settings, locale: 'en', tag: 'en-US', url: 'https://acme.test/blog/hello', canonical: 'https://acme.test/blog/hello', alternates: { 'en-US': 'https://acme.test/blog/hello', 'sk-SK': 'https://acme.test/sk/blog/ahoj', 'x-default': 'https://acme.test/blog/hello' }, assets: { [REF]: { url: 'https://cms.test/images/p/production/x.png', width: 1200, height: 630 } } })
  assert.equal(m.title, 'Hello </script><script>alert(1)</script> · Acme')
  assert.equal(m.description, 'Short.')
  assert.equal(m.canonical, 'https://acme.test/blog/hello')
  assert.deepEqual(m.robots, { index: true, follow: false, 'max-snippet': 120, 'max-image-preview': 'large' })
  assert.equal(m.openGraph.type, 'article')
  assert.equal(m.openGraph.locale, 'en_US', 'og:locale from the language tag')
  assert.deepEqual(m.openGraph.alternateLocale, ['sk_SK'])
  // og:locale is language_TERRITORY: a bare language gets its common territory, an unknown one is left out (2026-12-02).
  assert.deepEqual(['en', 'en-GB', 'sk', 'de-AT', 'zh-Hant-TW', 'pt', 'pt-BR', 'zh', 'x-klingon', ''].map(ogLocale), ['en_US', 'en_GB', 'sk_SK', 'de_AT', 'zh_TW', '', 'pt_BR', '', '', ''])
  const bare = resolvePage({ doc, site, settings, locale: 'en', tag: 'en', url: 'https://acme.test/x', alternates: { en: 'https://acme.test/x', sk: 'https://acme.test/sk/x', pt: 'https://acme.test/pt/x', 'x-default': 'https://acme.test/x' } })
  assert.equal(bare.openGraph.locale, 'en_US', 'a project language without a region')
  assert.deepEqual(bare.openGraph.alternateLocale, ['sk_SK'], 'pt has no territory to guess: left out')
  assert.ok(!('locale' in resolvePage({ doc, site, settings, locale: 'pt', tag: 'pt', url: 'https://acme.test/pt/x' }).openGraph), 'no og:locale rather than a wrong one')
  assert.deepEqual(m.openGraph.images[0], { url: 'https://cms.test/images/p/production/x.png', width: 1200, height: 630, alt: 'Cover' })
  assert.equal(m.twitter.card, 'summary_large_image')
  assert.equal(m.twitter.site, '@acme')
  assert.equal(m.alternates.languages['sk-SK'], 'https://acme.test/sk/blog/ahoj')
  assert.deepEqual(m.jsonLd.map((j: any) => j['@type']), ['WebPage', 'BreadcrumbList', 'Thing', 'Product']) // invalid custom JSON is skipped
  assert.equal(m.jsonLd[0].isPartOf['@id'], 'https://acme.test/#website')
  assert.equal(m.jsonLd[3].offers.price, '9')
  assert.equal(m.jsonLd[1].itemListElement.at(-1).item, 'https://acme.test/blog/hello')
  assert.deepEqual([m.sources.title.level, m.sources.title.field, m.sources.title.from.field], ['builtin', 'titleTemplate', 'title'])
  assert.deepEqual(m.sources.ogImage, { level: 'document', field: 'mainImage' })
  const s = jsonLdString(m.jsonLd)
  assert.ok(!s.includes('</script>') && s.includes('\\u003c/script\\u003e'))
  assert.deepEqual(JSON.parse(s), m.jsonLd) // still the same data
  // Next.js shape
  const next = toNextMetadata({ ...m, url: m.canonical })
  assert.deepEqual(next.title, { absolute: m.title })
  assert.equal(next.alternates.canonical, 'https://acme.test/blog/hello')
  assert.deepEqual(next.robots, { index: true, follow: false, googleBot: { 'max-snippet': 120, 'max-image-preview': 'large' } })
  assert.deepEqual(next.openGraph.alternateLocale, ['sk_SK'])
  assert.ok(!jsonLd(m).includes('</'))
  assert.equal(JSON.parse(jsonLd(m)).length, 4)
})

// TES-589: the vertical presets read the fields of the Careers and Real estate guides.
const JOB = {
  _id: 'job1', _type: 'jobPosting', title: 'Head barista', slug: { _type: 'slug', current: 'head-barista' },
  description: [block('Run the bar of our flagship café.'), block('Train a team of four.')],
  employmentType: ['FULL_TIME', 'PART_TIME'], datePosted: '2026-11-01', validThrough: '2026-12-31', locality: 'Bratislava', country: 'SK',
  salaryMin: 1600, salaryMax: 2000, salaryCurrency: 'EUR', salaryUnit: 'MONTH', externalId: 'ats-42',
  seo: { jsonLd: [{ preset: 'JobPosting', directApply: true }] },
}
const LISTING = {
  _id: 'flat1', _type: 'listing', title: 'Bright three-room flat', reference: 'BA-1042', offer: 'rent', propertyType: 'apartment', status: 'underOffer',
  price: 1250, currency: 'EUR', areaM2: 74, rooms: 3, publishedAt: '2026-11-10T08:00:00Z', location: { _type: 'geopoint', lat: 48.1486, lng: 17.1077 },
  address: { street: 'Obchodná 12', city: 'Bratislava', postalCode: '811 06', country: 'SK' }, mainImage: img(REF, 'Living room'),
  seo: { metaDescription: 'A bright three-room flat in the old town.', jsonLd: [{ preset: 'RealEstateListing', numberOfBedrooms: 2 }] },
}
const OFFICE = {
  _id: 'office1', _type: 'office', name: 'Old Town office', address: 'Obchodná 12\n811 06 Bratislava', phone: '+421 2 1234 5678', email: 'oldtown@acme.test',
  seo: { jsonLd: [{ preset: 'RealEstateAgent', country: 'SK', areaServed: 'Bratislava', priceRange: '€€' }] },
}

test('TES-589 vertical presets: JobPosting, RealEstateListing and RealEstateAgent JSON-LD from the document', () => {
  const settings = resolveSettings({})
  const site = siteDefaults({ _id: 's', seo: { siteName: 'Acme', logo: img(REF) } }, { langs: ['en'] })
  const assets = { [REF]: { url: 'https://cms.test/images/p/production/x.png', width: 1200, height: 630 } }
  const page = (doc: any, path: string) => resolvePage({ doc, site, settings, locale: 'en', url: `https://acme.test${path}`, canonical: `https://acme.test${path}`, assets })

  const job = page(JOB, '/careers/head-barista').jsonLd[0]
  assert.equal(job['@type'], 'JobPosting')
  assert.equal(job.title, 'Head barista')
  assert.equal(job.description, 'Run the bar of our flagship café.\nTrain a team of four.', 'the full body, not the meta description')
  assert.deepEqual([job.datePosted, job.validThrough], ['2026-11-01', '2026-12-31'])
  assert.deepEqual(job.employmentType, ['FULL_TIME', 'PART_TIME'])
  assert.deepEqual(job.hiringOrganization, { '@type': 'Organization', '@id': 'https://acme.test/#organization', name: 'Acme', url: 'https://acme.test/', logo: { '@type': 'ImageObject', url: 'https://cms.test/images/p/production/x.png', width: 1200, height: 630 } }, 'the site identity')
  assert.deepEqual(job.jobLocation, { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Bratislava', addressCountry: 'SK' } })
  assert.equal(job.jobLocationType, undefined)
  assert.deepEqual(job.baseSalary, { '@type': 'MonetaryAmount', currency: 'EUR', value: { '@type': 'QuantitativeValue', minValue: 1600, maxValue: 2000, unitText: 'MONTH' } })
  assert.deepEqual(job.identifier, { '@type': 'PropertyValue', name: 'Acme', value: 'ats-42' })
  assert.equal(job.directApply, true)
  // The item's own fields win; remote: TELECOMMUTE and the country applicants must live in, no job location.
  const remote = page({ ...JOB, seo: { jsonLd: [{ preset: 'JobPosting', remote: true, organization: 'Acme Coffee s.r.o.', salaryMin: 30, salaryMax: 30, salaryUnit: 'HOUR', priceCurrency: 'CZK', employmentType: ['CONTRACTOR'] }] } }, '/careers/remote').jsonLd[0]
  assert.equal(remote.jobLocationType, 'TELECOMMUTE')
  assert.deepEqual(remote.applicantLocationRequirements, { '@type': 'Country', name: 'SK' })
  assert.equal(remote.jobLocation, undefined)
  assert.deepEqual(remote.hiringOrganization, { '@type': 'Organization', name: 'Acme Coffee s.r.o.' })
  assert.deepEqual(remote.baseSalary, { '@type': 'MonetaryAmount', currency: 'CZK', value: { '@type': 'QuantitativeValue', value: 30, unitText: 'HOUR' } })
  assert.equal(remote.employmentType, 'CONTRACTOR')

  const listing = page(LISTING, '/listings/bright-flat').jsonLd[0]
  assert.equal(listing['@type'], 'RealEstateListing')
  assert.deepEqual([listing.name, listing.description, listing.url, listing.datePosted, listing.identifier], ['Bright three-room flat', 'A bright three-room flat in the old town.', 'https://acme.test/listings/bright-flat', '2026-11-10T08:00:00Z', 'BA-1042'])
  assert.deepEqual(listing.image, ['https://cms.test/images/p/production/x.png'])
  assert.deepEqual(listing.offers, { '@type': 'Offer', price: '1250', priceCurrency: 'EUR', availability: 'https://schema.org/LimitedAvailability', businessFunction: 'http://purl.org/goodrelations/v1#LeaseOut', url: 'https://acme.test/listings/bright-flat' })
  assert.deepEqual(listing.about, {
    '@type': 'Apartment', name: 'Bright three-room flat',
    address: { '@type': 'PostalAddress', streetAddress: 'Obchodná 12', addressLocality: 'Bratislava', postalCode: '811 06', addressCountry: 'SK' },
    geo: { '@type': 'GeoCoordinates', latitude: 48.1486, longitude: 17.1077 },
    floorSize: { '@type': 'QuantitativeValue', value: 74, unitCode: 'MTK' }, numberOfRooms: 3, numberOfBedrooms: 2,
  })
  // Price on request: no price in the offer; land is a Place without floor size or rooms.
  const land = page({ ...LISTING, propertyType: 'land', priceOnRequest: true, status: 'sold' }, '/listings/plot').jsonLd[0]
  assert.deepEqual(land.offers, { '@type': 'Offer', priceCurrency: 'EUR', availability: 'https://schema.org/SoldOut', businessFunction: 'http://purl.org/goodrelations/v1#LeaseOut', url: 'https://acme.test/listings/plot' })
  assert.equal(land.about['@type'], 'Place')
  assert.ok(!('floorSize' in land.about) && !('numberOfRooms' in land.about))

  const agent = page(OFFICE, '/offices/old-town').jsonLd[0]
  assert.deepEqual(agent, {
    '@context': 'https://schema.org', '@type': 'RealEstateAgent', name: 'Old Town office', url: 'https://acme.test/offices/old-town',
    telephone: '+421 2 1234 5678', email: 'oldtown@acme.test',
    address: { '@type': 'PostalAddress', streetAddress: 'Obchodná 12, 811 06 Bratislava', addressCountry: 'SK' },
    areaServed: 'Bratislava', priceRange: '€€',
  })
  // LocalBusiness reads the item only, now with the city, postal code and country fields.
  const shop = page({ _id: 'shop', _type: 'page', title: 'Shop', address: 'Ignored', seo: { jsonLd: [{ preset: 'LocalBusiness', address: 'Main St 1', locality: 'Vienna', country: 'AT' }] } }, '/shop').jsonLd[0]
  assert.deepEqual(shop.address, { '@type': 'PostalAddress', streetAddress: 'Main St 1', addressLocality: 'Vienna', addressCountry: 'AT' })
})

test('TES-589 the analysis reports what the vertical presets lack and expired job postings', () => {
  const site = siteDefaults({ _id: 's', seo: { siteName: 'Acme' } }, { langs: ['en'] })
  const jsonld = (doc: any, extra: Record<string, unknown> = {}) => analyze(doc, { site, url: 'https://acme.test/x', now: '2026-11-25T12:00:00Z', ...extra }).checks.filter((c: any) => c.id === 'jsonld')
  // Complete: no jsonld check at all (only gaps are reported, like the Custom preset's JSON check).
  assert.deepEqual(jsonld(JOB), [])
  assert.deepEqual(jsonld(LISTING), [])
  assert.deepEqual(jsonld(OFFICE), [])

  // A job without a date, a place and an organization (no site name), and nothing recommended.
  const bare = jsonld({ _id: 'j2', _type: 'jobPosting', title: 'Barista', description: [block('Make coffee.')], seo: { jsonLd: [{ preset: 'JobPosting' }] } }, { site: siteDefaults(null, { langs: ['en'] }) })
  const required = bare.find((c: any) => c.status === 'problem')
  assert.deepEqual(required.missing, ['datePosted', 'hiringOrganization', 'jobLocation'])
  assert.equal(required.path, 'seo.jsonLd[0].datePosted')
  assert.match(required.message, /^Structured data 1 \(JobPosting\) is missing datePosted, hiringOrganization and jobLocation\./)
  assert.match(required.fix, /site name in the site settings/)
  const recommended = bare.find((c: any) => c.status === 'improve')
  assert.deepEqual(recommended.missing, ['validThrough', 'employmentType', 'baseSalary', 'identifier'])
  // Remote without a country: applicantLocationRequirements is required instead of jobLocation.
  const remote = jsonld({ ...JOB, country: undefined, seo: { jsonLd: [{ preset: 'JobPosting', remote: true }] } })
  assert.deepEqual(remote.map((c: any) => [c.status, c.missing]), [['problem', ['applicantLocationRequirements']]])
  assert.equal(remote[0].path, 'seo.jsonLd[0].country')
  // Expired: a date lasts the whole day.
  assert.deepEqual(jsonld({ ...JOB, validThrough: '2026-11-25' }), [])
  const expired = jsonld({ ...JOB, validThrough: '2026-11-24' })
  assert.deepEqual(expired.map((c: any) => [c.status, c.path]), [['problem', 'seo.jsonLd[0].validThrough']])
  assert.match(expired[0].message, /has expired \(validThrough 2026-11-24\)/)

  // A listing without price, currency and address; price on request needs neither price nor currency.
  const listing = jsonld({ _id: 'l2', _type: 'listing', title: 'Flat', seo: { jsonLd: [{ preset: 'RealEstateListing' }] } })
  assert.deepEqual(listing.map((c: any) => [c.status, c.missing]), [['problem', ['price', 'priceCurrency', 'address']], ['improve', ['datePosted']]])
  const onRequest = jsonld({ _id: 'l3', _type: 'listing', title: 'Villa', priceOnRequest: true, price: 1, city: 'Bratislava', publishedAt: '2026-11-01', seo: { jsonLd: [{ preset: 'RealEstateListing' }] } })
  assert.deepEqual(onRequest, [])
  // The Real estate guide's listing has a map point and no address: the point places it.
  assert.deepEqual(jsonld({ _id: 'l4', _type: 'listing', title: 'Flat', price: 900, currency: 'EUR', publishedAt: '2026-11-01', location: { lat: 48.1, lng: 17.1 }, seo: { jsonLd: [{ preset: 'RealEstateListing' }] } }), [])

  // An agent without an address and a phone; the Custom check still runs next to them.
  const agent = jsonld({ _id: 'a2', _type: 'agent', name: 'Jana', seo: { jsonLd: [{ preset: 'Custom', json: '{' }, { preset: 'RealEstateAgent' }] } })
  assert.deepEqual(agent.map((c: any) => [c.status, c.missing ?? null, c.path]), [['problem', null, 'seo.jsonLd[0].json'], ['problem', ['address', 'telephone'], 'seo.jsonLd[1].address']])
  // Problems lower the score like any other check.
  const ok = analyze(OFFICE, { site, url: 'https://acme.test/x' }).score
  const bad = analyze({ ...OFFICE, phone: undefined }, { site, url: 'https://acme.test/x' }).score
  assert.ok(bad < ok, `${bad} < ${ok}`)
})

test('the cascade per route kind: homepage, root, archive, app route; site description only on the homepage', () => {
  const settings = resolveSettings({})
  const raw = { _id: 'siteSettings--main', seo: {
    siteName: 'Acme', tagline: 'Good coffee', description: 'Coffee guides for home baristas.', separator: '–', kind: 'organization', legalName: 'Acme Ltd', sameAs: ['https://github.com/acme', 'not a url'],
    founder: { name: 'Jana Nováková', url: 'https://acme.test/about/jana' },
    logo: img('image-logo-256x256-png'), image: img('image-share-1200x630-jpg'),
    types: [{ type: 'post', titleTemplate: '{title} {sep} Blog {sep} {siteName}', archiveTitle: 'Blog', archiveDescription: 'All posts.', image: img('image-post-1200x630-jpg'), ogType: 'article' }, { type: 'tag', noIndex: true, noIndexArchive: true }],
  } }
  const site = siteDefaults(raw, { langs: ['en'] })
  const assets = { 'image-logo-256x256-png': { url: 'https://cms.test/logo.png', width: 256, height: 256 }, 'image-share-1200x630-jpg': { url: 'https://cms.test/share.jpg', width: 1200, height: 630, alt: 'Beans' }, 'image-post-1200x630-jpg': { url: 'https://cms.test/post.jpg', width: 1200, height: 630 } }
  const base = { site, settings, locale: 'en', assets }
  // The front page document: no type template, "{siteName} – {tagline}", WebSite + Organization with @ids on the origin.
  const homeDoc = { _id: 'home', _type: 'page', title: 'Home', body: [block('Welcome to our long introduction about coffee at home.')] }
  const home = resolvePage({ ...base, kind: 'document', isHome: true, doc: homeDoc, tag: 'sk-SK', url: 'https://acme.test/sk', canonical: 'https://acme.test/sk' })
  assert.equal(home.title, 'Acme – Good coffee')
  assert.deepEqual(home.sources.title, { level: 'site', field: 'siteName+tagline' })
  assert.equal(home.description, 'Coffee guides for home baristas.', 'the homepage falls back to the site description')
  assert.equal(home.openGraph.type, 'website')
  const [website, org] = home.jsonLd
  assert.deepEqual([website['@type'], website['@id'], website.url, website.inLanguage, website.publisher['@id']], ['WebSite', 'https://acme.test/#website', 'https://acme.test/', 'sk-SK', 'https://acme.test/#organization'])
  assert.deepEqual([org['@type'], org['@id'], org.legalName, org.logo.width, org.sameAs], ['Organization', 'https://acme.test/#organization', 'Acme Ltd', 256, ['https://github.com/acme']])
  assert.equal(website.description, 'Coffee guides for home baristas.', 'WebSite description: the site description')
  assert.deepEqual(org.founder, { '@type': 'Person', name: 'Jana Nováková', url: 'https://acme.test/about/jana' })
  const noFounder = resolvePage({ ...base, site: siteDefaults({ ...raw, seo: { ...raw.seo, founder: { name: ' ', url: 'https://x.test' } } }, { langs: ['en'] }), kind: 'root', isHome: true, url: 'https://acme.test/' })
  assert.ok(!('founder' in noFounder.jsonLd[1]), 'a founder without a name is left out')
  const nameOnly = siteDefaults({ ...raw, seo: { ...raw.seo, founder: { name: 'Jana', url: 'not a url' } } }, { langs: ['en'] })
  assert.deepEqual(nameOnly.founder, { name: 'Jana' }, 'the URL is optional and must be http(s)')
  const person = resolvePage({ ...base, site: siteDefaults({ ...raw, seo: { ...raw.seo, kind: 'person' } }, { langs: ['en'] }), kind: 'root', isHome: true, url: 'https://acme.test/' })
  assert.ok(!('founder' in person.jsonLd[1]), 'a person has no founder')
  assert.ok(!home.jsonLd.some((j: any) => j.potentialAction), 'no SearchAction (retired by Google)')
  // The front page's own meta title is absolute.
  assert.equal(resolvePage({ ...base, isHome: true, doc: { ...homeDoc, seo: { metaTitle: 'Acme coffee guides' } }, url: 'https://acme.test/' }).title, 'Acme coffee guides')
  // A language root without a front page document.
  const root = resolvePage({ ...base, kind: 'root', isHome: true, url: 'https://acme.test/' })
  assert.deepEqual([root.title, root.description, root.openGraph.images[0].url, root.jsonLd.length], ['Acme – Good coffee', 'Coffee guides for home baristas.', 'https://cms.test/share.jpg', 2])
  // An ordinary page: the site template; no site description as its meta description (social cards may use it).
  const page = resolvePage({ ...base, doc: { _id: 'about', _type: 'page', title: 'About' }, url: 'https://acme.test/about' })
  assert.equal(page.title, 'About – Acme')
  assert.equal(page.description, '')
  assert.equal(page.openGraph.description, 'Coffee guides for home baristas.')
  assert.deepEqual(page.sources.ogDescription, { level: 'site', field: 'description' })
  assert.equal(page.jsonLd.length, 0, 'WebSite and Organization only on the homepage')
  // A post: the type template, the type image, the type's og:type.
  const post = resolvePage({ ...base, doc: { _id: 'p', _type: 'post', title: 'Hello', excerpt: 'Hi.' }, url: 'https://acme.test/blog/hello' })
  assert.equal(post.title, 'Hello – Blog – Acme')
  assert.deepEqual([post.sources.title.level, post.sources.title.type], ['type', 'post'])
  assert.equal(post.openGraph.images[0].url, 'https://cms.test/post.jpg')
  assert.equal(post.openGraph.type, 'article')
  // A tag page is noindex by its type; its own flag still wins over nothing.
  const tag = resolvePage({ ...base, doc: { _id: 't', _type: 'tag', title: 'Espresso' } })
  assert.equal(tag.robots.index, false)
  assert.deepEqual(tag.sources.robots, { level: 'type', field: 'noIndex', type: 'tag' })
  // Archives: the archive title through the site template, the archive description.
  const blog = resolvePage({ ...base, kind: 'archive', type: 'post', typeTitle: 'Blog post', url: 'https://acme.test/blog' })
  assert.deepEqual([blog.title, blog.description, blog.openGraph.type], ['Blog – Acme', 'All posts.', 'website'])
  assert.equal(resolvePage({ ...base, kind: 'archive', type: 'tag', typeTitle: 'Tag' }).title, 'Tag – Acme', 'no archive title: the type title')
  assert.equal(resolvePage({ ...base, kind: 'archive', type: 'tag', typeTitle: 'Tag' }).robots.index, false)
  // App routes: the route name through the template, the site description.
  const app = resolvePage({ ...base, kind: 'app', route: '/contact-us', url: 'https://acme.test/contact-us' })
  assert.deepEqual([app.title, app.description], ['Contact us – Acme', 'Coffee guides for home baristas.'])
  // No site settings at all: titles are the page titles, nothing dangles.
  const bare = resolvePage({ doc: { _id: 'a', _type: 'page', title: 'About' }, settings, locale: 'en' })
  assert.deepEqual([bare.title, bare.openGraph.siteName, bare.twitter.site], ['About', undefined, undefined])
  assert.equal(resolvePage({ kind: 'root', isHome: true, settings, locale: 'en' }).title, '')
})

test('TES-359 app routes: seoSite.pages[] by pathnames key or path, before the route name through the template', () => {
  const settings = resolveSettings({})
  const raw = { _id: 'siteSettings--main', seo: {
    siteName: 'Acme', description: 'Coffee guides for home baristas.', separator: '–', image: img('image-share-1200x630-jpg'),
    pages: [
      { _key: 'c', route: ' /contact-us/ ', title: { en: 'Talk to us – Acme', sk: 'Napíšte nám' }, description: { en: 'Write, call or visit the roastery.' }, image: img('image-contact-1200x630-jpg') },
      { _key: 's', route: '/search', noIndex: true },
      { _key: 'd', route: '/contact-us', title: { en: 'Ignored: the first entry wins' } },
      { _key: 'x', route: 'not a route' },
    ],
  } }
  const site = siteDefaults(raw, { langs: ['en'] })
  assert.deepEqual(site.pages.map((p: any) => [p.route, p.key]), [['/contact-us', 'c'], ['/search', 's']], 'normalized, first wins, invalid left out')
  const assets = { 'image-share-1200x630-jpg': { url: 'https://cms.test/share.jpg', width: 1200, height: 630 }, 'image-contact-1200x630-jpg': { url: 'https://cms.test/contact.jpg', width: 1200, height: 630 } }
  const base = { site, settings, locale: 'en', assets }
  // By the pathnames key: the entry's title as written, its description and image, and sources that name it.
  const contact = resolvePage({ ...base, kind: 'app', route: '/contact-us', url: 'https://acme.test/contact-us' })
  assert.deepEqual([contact.title, contact.description, contact.openGraph.images[0].url, contact.robots.index], ['Talk to us – Acme', 'Write, call or visit the roastery.', 'https://cms.test/contact.jpg', true])
  assert.deepEqual(contact.sources.title, { level: 'page', field: 'title', route: '/contact-us' })
  assert.deepEqual(contact.sources.ogImage, { level: 'page', field: 'image', route: '/contact-us' })
  assert.deepEqual(contact.page, { route: '/contact-us', index: 0 })
  assert.equal(sourceLabel(contact.sources.title), 'Site settings › SEO › App routes › /contact-us › Meta title')
  // A localized key (/sk/kontakt) finds the entry through the key; the Slovak title, the site description without one.
  const sk = resolvePage({ ...base, site: siteDefaults(raw, { langs: ['sk', 'en'] }), kind: 'app', route: '/contact-us', path: '/kontakt', paths: ['/sk/kontakt'] })
  assert.equal(sk.title, 'Napíšte nám')
  // By path (an app page the route index does not know): no title, so the route name through the template; noindex.
  const search = resolvePage({ ...base, kind: 'app', path: '/search' })
  assert.deepEqual([search.title, search.description, search.robots.index, search.openGraph.images[0].url], ['Search – Acme', 'Coffee guides for home baristas.', false, 'https://cms.test/share.jpg'])
  assert.deepEqual(search.sources.robots, { level: 'page', field: 'noIndex', route: '/search' })
  assert.deepEqual(search.sources.title.from, { level: 'route', field: 'route', route: '/search' })
  // Other kinds never read pages[]; an app route without an entry keeps the template.
  assert.equal(resolvePage({ ...base, doc: { _id: 'c', _type: 'page', title: 'Contact us' }, url: 'https://acme.test/contact-us' }).title, 'Contact us – Acme')
  assert.equal(resolvePage({ ...base, kind: 'app', route: '/team' }).title, 'Team – Acme')
  assert.equal(pageOf(site, { path: 'https://acme.test/search?q=1' })?.route, '/search')
  // The check: invalid routes, duplicates, small images.
  const codes = checkSite(site, { raw: { ...raw.seo, pages: [...raw.seo.pages, { route: '/x', image: img('image-small-600x315-jpg') }] } }).map((i: any) => `${i.code}:${i.path}`)
  for (const c of ['page_route_duplicate:seo.pages[2].route', 'page_route_invalid:seo.pages[3].route', 'image_too_small:seo.pages[4].image']) assert.ok(codes.includes(c), codes.join(', '))
  assert.equal(normalizeRoute('https://acme.test/a/b/?x#y'), '/a/b')
  assert.equal(pageRouteProblem('contact'), 'Start the route with "/", e.g. /contact')
})

// One "Applies to" list that every SEO feature reads.
test('applies to: private never, the schema\'s options.seo wins, then the settings, then types with a URL', () => {
  const doc = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'document', title: name.toUpperCase(), fields: [{ name: 'title', type: 'string' }], ...extra })
  const types = [
    doc('post'), doc('page'), doc('author'), doc('thanks'),
    doc('siteSettings', { singleton: 'perSite' }),
    doc('handbook', { visibility: 'private', options: { seo: true } }), // private wins over code
    doc('jobApplication', { visibility: 'private', form: { enabled: true } }),
    doc('legal', { options: { seo: false } }), doc('landing', { options: { seo: { sitemap: false } } }),
    { name: 'cta', type: 'object', fields: [] }, { name: 'seo', type: 'object', plugin: 'seo', fields: [] },
  ]
  const settings = { i18n: { permalinks: { post: { pattern: '/blog/{slug}' }, legal: { pattern: '/legal/{slug}' } } }, sites: [{ id: 'shop', i18n: { permalinks: { page: { pattern: '/{slug}' }, thanks: { pattern: '/thanks' } } } }] }
  const at = (options: Record<string, unknown>) => Object.fromEntries(appliesRows(types, { options, settings }).map((r: any) => [r.type, `${r.on ? 'on' : 'off'}:${r.reason}`]))
  // Defaults: a URL (project or site permalink) is on; the singleton and types without pages are off; objects and plugin types are not listed.
  assert.deepEqual(at({}), { post: 'on:has_url', page: 'on:has_url', author: 'off:no_url', thanks: 'on:has_url', siteSettings: 'off:no_url', handbook: 'off:private_type', jobApplication: 'off:private_type', legal: 'off:off_in_code', landing: 'on:on_in_code' })
  // The admin's list overrides the default, never private types or the code.
  const custom = at({ appliesTo: { on: ['author', 'handbook', 'legal'], off: ['thanks', 'landing', 'jobApplication'] } })
  assert.deepEqual([custom.author, custom.thanks, custom.handbook, custom.jobApplication, custom.legal, custom.landing], ['on:turned_on', 'off:turned_off', 'off:private_type', 'off:private_type', 'off:off_in_code', 'on:on_in_code'])
  const row = appliesTo(types[5], { options: { appliesTo: { on: ['handbook'] } }, settings })
  assert.deepEqual([row.on, row.source, row.locked], [false, 'private', true])
  assert.equal(appliesTo(types[9], { settings }), null) // an object type
  // Switching: only the differences from the default are stored; null goes back to the default.
  const opt = { appliesTo: withTypes({}, types, { thanks: false, author: true, post: true }, { settings }) }
  assert.deepEqual(opt.appliesTo, { on: ['author'], off: ['thanks'] })
  assert.deepEqual(withTypes(opt, types, { thanks: null, author: false }, { settings }), { on: [], off: [] })
  const err = (changes: Record<string, unknown>) => { try { withTypes({}, types, changes, { settings }); return null } catch (e: any) { return e.code } }
  assert.equal(err({ handbook: true }), 'private_type')
  assert.equal(err({ handbook: false }), null) // already off: nothing to do
  assert.equal(err({ legal: true }), 'type_locked')
  assert.equal(err({ nope: true }), 'unknown_type')
  // options.seo in the schema: checked at deploy; never on a private type.
  assert.deepEqual(checkSeoTypeOption(true, { type: doc('x') }), [])
  assert.deepEqual(checkSeoTypeOption({ sitemap: { priority: 0.5, changefreq: 'weekly' } }, { type: doc('x') }), [])
  assert.deepEqual(checkSeoTypeOption({ sitemap: { priority: 2, changefreq: 'often', x: 1 }, other: 1 }, { type: doc('x') }).map((i: any) => i.path), ['other', 'sitemap.x', 'sitemap.priority', 'sitemap.changefreq'])
  assert.match(checkSeoTypeOption(true, { type: types[5] })[0].message, /Private types never get SEO/)
  assert.deepEqual(checkSeoTypeOption(false, { type: types[5] }), [])
  assert.match(checkSeoTypeOption('yes', { type: doc('x') })[0].message, /true, false or \{ sitemap \}/)
  assert.deepEqual([...codeRulesOf(types)], [['landing', false]])
  // The old per-feature lists are reported, with where their values go now.
  assert.deepEqual(checkOptions({ panelTypes: ['post'] }).map((i: any) => [i.path, i.code]), [['panelTypes', 'removed_option']]) // TES-958
  const removed = checkOptions({ types: ['post'], excludeTypes: ['tag'], sitemap: { includeTypes: ['post'], excludeTypes: ['tag'] }, appliesTo: { on: ['a'], off: ['a'] } })
  assert.deepEqual(removed.map((i: any) => [i.path, i.code]), [['types', 'removed_option'], ['excludeTypes', 'removed_option'], ['sitemap.includeTypes', 'removed_option'], ['sitemap.excludeTypes', 'removed_option'], ['appliesTo.off', 'invalid_option']])
})

test('sitemap rules: type and document exclusion, noindex, canonical, per-type priority, images, hreflang clean-up', () => {
  const settings = resolveSettings({ sitemap: { types: [{ type: 'post', priority: 0.8, changefreq: 'weekly' }, { type: 'legal', exclude: true }] } })
  const applies = (t: string) => t !== 'tag' // the applies-to list: SEO is off for tags
  const row = (id: string | null, type: string, url: string, lang = 'en', languages: Record<string, string> = {}) => ({ id, type, lang, url, lastModified: '2020-01-01', alternates: { languages } })
  const rows = [
    row('a', 'post', 'https://x.test/a', 'en', { en: 'https://x.test/a', sk: 'https://x.test/sk/a', 'x-default': 'https://x.test/a' }),
    row('a--sk', 'post', 'https://x.test/sk/a', 'sk', { en: 'https://x.test/a', sk: 'https://x.test/sk/a', 'x-default': 'https://x.test/a' }),
    row('b', 'post', 'https://x.test/b'), row('c', 'post', 'https://x.test/c'), row('d', 'post', 'https://x.test/d'),
    row('t', 'tag', 'https://x.test/tag/t'), row('l', 'legal', 'https://x.test/legal'), row(null, 'post', 'https://x.test/blog'),
  ]
  const docs = new Map<string, any>([
    ['a', { _id: 'a', _updatedAt: '2026-11-05T00:00:00Z', mainImage: img(REF), body: [{ _type: 'image', _key: 'q', asset: { _ref: 'image-ff-10x10-jpg' } }] }],
    ['a--sk', { _id: 'a--sk', seo: { noIndex: true } }],
    ['b', { _id: 'b', seo: { excludeFromSitemap: true } }],
    ['c', { _id: 'c', seo: { canonical: 'https://x.test/a' } }],
    ['d', { _id: 'd', seo: { canonical: 'https://x.test/d/' } }],
  ])
  const r = applySitemap(rows, { settings, docs, applies, assetUrls: new Map([[REF, 'https://cms.test/1.png'], ['image-ff-10x10-jpg', 'https://cms.test/2.jpg']]) })
  assert.deepEqual(r.entries.map((e: any) => e.url), ['https://x.test/a', 'https://x.test/d', 'https://x.test/blog'])
  assert.deepEqual(Object.fromEntries(r.excluded.map((x: any) => [x.id ?? x.url, x.reason])), { 'a--sk': 'noindex', b: 'excluded', c: 'canonical_elsewhere', t: 'seo_off', l: 'type_excluded' })
  const a = r.entries[0]
  assert.equal(a.lastModified, '2026-11-05T00:00:00Z')
  assert.equal(a.priority, 0.8)
  assert.equal(a.changeFrequency, 'weekly')
  assert.deepEqual(a.images, ['https://cms.test/1.png', 'https://cms.test/2.jpg'])
  assert.deepEqual(a.alternates.languages, { en: 'https://x.test/a', 'x-default': 'https://x.test/a' }) // the noindex sk URL is gone
  // Only the types SEO applies to; the schema's options.seo.sitemap wins over the settings; images can be turned off.
  const only = applySitemap(rows, { settings: resolveSettings({ sitemap: { images: false } }), docs, applies: (t: string) => t === 'tag' })
  assert.deepEqual(only.entries.map((e: any) => e.type), ['tag'])
  assert.ok(only.entries.every((e: any) => !e.images))
  const code = applySitemap(rows, { settings, docs, applies, codeRules: new Map<string, any>([['post', { priority: 0.3 }], ['legal', { changefreq: 'yearly' }]]) })
  assert.equal(code.entries.find((e: any) => e.url === 'https://x.test/a').priority, 0.3)
  assert.equal(code.entries.find((e: any) => e.url === 'https://x.test/a').changeFrequency, 'weekly') // the setting where the code says nothing
  assert.equal(code.excluded.find((x: any) => x.id === 'l').reason, 'type_excluded') // the setting's exclude stays
  assert.equal(applySitemap(rows, { settings, docs, applies, codeRules: new Map([['post', false]]) }).excluded.filter((x: any) => x.type === 'post' && x.reason === 'type_excluded').length, 6)
  // The XML has the image namespace and entries; pageSize turns it into an index.
  const xml = sitemapXml(r.entries, { pageSize: 1, page: 1 })
  assert.match(xml, /xmlns:image="http:\/\/www.google.com\/schemas\/sitemap-image\/1.1"/)
  assert.match(xml, /<image:image><image:loc>https:\/\/cms.test\/1.png<\/image:loc><\/image:image>/)
  assert.match(sitemapXml(r.entries, { pageSize: 1, selfUrl: 'https://cms/s.xml' }), /<sitemapindex[\s\S]*s.xml\?page=3/)
})

test('robots: rules, blockAll, sitemap URLs and the text format', () => {
  const s = resolveSettings({ robots: { disallow: ['/search'], rules: [{ userAgent: 'GPTBot', disallow: ['/'] }] } })
  const r = robotsFor(s, { sitemapUrls: ['https://x.test/sitemap.xml'] })
  assert.deepEqual(r, { rules: [{ userAgent: '*', allow: '/', disallow: ['/search'] }, { userAgent: 'GPTBot', disallow: ['/'] }], sitemap: ['https://x.test/sitemap.xml'] })
  assert.equal(robotsTxt(r), 'User-agent: *\nAllow: /\nDisallow: /search\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: https://x.test/sitemap.xml\n')
  // The AI crawler groups are appended; a group for the same agents is kept once (SEO's wins).
  const geo = { rules: [{ userAgent: ['GPTBot', 'ClaudeBot'], disallow: '/' }, { userAgent: 'GPTBot', allow: '/' }, { userAgent: ['OAI-SearchBot'], allow: '/' }] }
  const both = composeRobots(r, geo)
  assert.deepEqual(both.rules.map((x: any) => x.userAgent), ['*', 'GPTBot', ['GPTBot', 'ClaudeBot'], ['OAI-SearchBot']])
  assert.deepEqual(both.sitemap, r.sitemap)
  const blocked = robotsFor(resolveSettings({ robots: { blockAll: true } }), { sitemapUrls: ['https://x.test/sitemap.xml'] })
  assert.deepEqual(blocked, { rules: [{ userAgent: '*', disallow: '/' }] })
})

// ---------------------------------------------------------------- built-in registry

test('built-in registry: SEO is listed; builtin: entries', () => {
  assert.ok(BUILTIN_PLUGINS.some((b) => b.name === 'seo' && b.module === join(ROOT, 'plugins/seo/index.js')))
  assert.ok(builtinEntries(new Set()).includes('builtin:seo'))
  assert.ok(!builtinEntries(new Set(['seo'])).includes('builtin:seo')) // a config entry named seo wins
  assert.deepEqual(expandBuiltin({ use: 'builtin:seo', enabled: false }), { use: join(ROOT, 'plugins/seo/index.js'), enabled: false })
})

test('manifest: the marketplace listing matches the plugin and its package', async () => {
  const mod = await import('../plugins/seo/index.js' as string)
  const m = mod.manifest
  const plugin = mod.default
  const pkg = JSON.parse(readFileSync(join(ROOT, 'plugins/seo/package.json'), 'utf8'))
  for (const k of ['manifestVersion', 'name', 'title', 'description', 'version', 'author', 'license', 'keywords', 'icon', 'category', 'builtin', 'defaultEnabled', 'compatibility', 'extensionPoints', 'provides', 'options']) assert.ok(m[k] !== undefined, `manifest.${k}`)
  assert.equal(pkg.version, m.version)
  assert.equal(pkg.license, m.license)
  assert.deepEqual(pkg.keywords, m.keywords)
  assert.equal(pkg.separe.manifest, './manifest.json')
  assert.equal(plugin.name, m.name)
  assert.equal(plugin.version, m.version)
  assert.equal(plugin.options, m.options)
  // What the parts add together is what the manifest lists (TES-892).
  const joined = joinParts(plugin, m.parts)
  assert.ok(!('error' in joined), JSON.stringify(joined))
  if ('error' in joined) return
  const def = joined.def as any
  assert.deepEqual(joined.parts.map((p) => p.name), ['search', 'ai', 'images'])
  for (const key of m.extensionPoints.filter((k: string) => !k.startsWith('studio.'))) assert.ok(key.split('.').reduce((o: any, k: string) => o?.[k], def) !== undefined, `extension point ${key}`)
  assert.deepEqual(def.schemaTypes.map((t: any) => t.name), m.provides.schemaTypes)
  assert.deepEqual(Object.keys(def.validators).map((v) => `seo.${v}`), m.provides.validators)
  const tc = { project: { id: 'x', name: 'x' }, options: {}, permissions: [], digest: '' }
  assert.deepEqual(joined.parts.flatMap((p) => (p.mcpTools?.(tc) ?? []) as { name: string }[]).map((t) => t.name), m.provides.mcpTools)
  const routes: string[] = []
  const router = Object.fromEntries(['get', 'post', 'put', 'delete'].map((k) => [k, (p: string) => routes.push(`${k.toUpperCase()} /plugins/seo${p}`)]))
  for (const register of [plugin.routes, ...joined.parts.map((p) => p.routes)]) register?.(router as never, {} as never)
  assert.deepEqual(routes, m.provides.routes)
  for (const f of pkg.files) assert.ok(statSync(join(ROOT, 'plugins/seo', f)), f)
  // The options schema validates its own defaults and refuses bad values with paths.
  assert.deepEqual(validateOptions(m.options, { verification: { google: 'abc' }, settingsType: { type: 'siteSettings', field: 'seo' }, sitemap: { pageSize: 500, types: [{ type: 'post', priority: 0.5, changefreq: 'weekly' }] } }).errors, [])
  const bad = validateOptions(m.options, { titleWidthPx: 50, readability: 'sometimes', sitemap: { pageSize: 10, types: [{ type: 'post', priority: 3 }] } }).errors.map((e) => e.path)
  for (const p of ['titleWidthPx', 'readability', 'sitemap.pageSize', 'sitemap.types[0].priority']) assert.ok(bad.some((x) => x.startsWith(p)), `${p} in ${bad.join(', ')}`)
})

test('Studio module: only the shared modules or relative files, and only names the Studio exports', () => {
  const shim = readFileSync(join(ROOT, 'admin/public/plugin-shims/studio.js'), 'utf8')
  const exported = new Set(shim.slice(shim.indexOf('export const {') + 14, shim.indexOf('} = M')).split(',').map((s) => s.trim()).filter(Boolean))
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : f.endsWith('.js') ? [join(dir, f)] : []))
  for (const file of walk(join(ROOT, 'plugins/seo/studio'))) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/^import\s+(?:\{([^}]*)\}|[\w*\s,{}]+)\s+from\s+'([^']+)'/gm)) {
      const spec = m[2]
      assert.ok(['react', '@separecms/studio'].includes(spec) || spec.startsWith('./') || spec.startsWith('../'), `${file} imports ${spec}`)
      if (spec === '@separecms/studio') for (const n of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) assert.ok(exported.has(n), `@separecms/studio has no export "${n}"`)
    }
  }
})

// ---------------------------------------------------------------- server: built in, routes, sitemap, MCP

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-plugin-seo-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromEnv() // no config file: the built-ins alone
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
/** 0.121 (DUP-9): plugin options in-process; over HTTP the settings pages are the one write path (test/plugin-settings.test.ts). */
const putOptions = (name: string, options: Record<string, unknown>): { status: number; json: any; text: string } => {
  let r: { status: number; json: any }
  try { r = { status: 200, json: { plugin: app.plugins.configure(pid, name, { options }) } } } catch (e: any) { r = { status: e.status ?? 500, json: e.toJSON?.() ?? { error: { message: String(e) } } } }
  return { ...r, text: JSON.stringify(r.json) }
}
type Res = { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, opts: { body?: unknown; token?: string | null; raw?: BodyInit; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if ((set && /^separe_session(_\d+)?=/.test(set))) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text, headers: res.headers }
}
/** Short action shapes (create/publish/edit/delete/translate) → the Sanity action names of the Actions API. */
const sanityAction = (a: any) => {
  switch (a.actionType) {
    case 'create': return { actionType: 'sanity.action.document.create', publishedId: a.id, attributes: { _type: a.type, ...a.attributes } }
    case 'publish': return { actionType: 'sanity.action.document.publish', publishedId: a.id }
    case 'edit': return { actionType: 'sanity.action.document.edit', publishedId: a.id, patch: a.patch }
    case 'delete': return { actionType: 'sanity.action.document.delete', publishedId: a.id }
    case 'translate': return { actionType: 'separe.action.document.translate', publishedId: a.id, lang: a.lang, attributes: a.attributes }
    default: return a
  }
}
const act = (actions: unknown[], dataset = 'production') => call('POST', `/p/${pid}/v1/data/actions/${dataset}`, { body: { actions: actions.map(sanityAction) } })
const mcp = async (token: string, method: string, params: unknown, toolsets?: string) => (await (await http.request(`http://cms.test/mcp${toolsets ? `?toolsets=${toolsets}` : ''}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as any
const lang = (id: string, tag: string) => ({ id, tag, title: id, nativeName: id, enabled: true })
let readToken = ''
let writeOnly = ''

test('server: the SEO plugin is built in and on by default; its types merge into the schema', async () => {
  assert.deepEqual(app.plugins.loadErrors, [])
  assert.deepEqual([...app.plugins.plugins.keys()], ['seo', 'menus'])
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Coffee' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const p = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin
  assert.equal(p.enabled, true)
  assert.equal(p.enabledByDefault, true)
  assert.equal(p.provides.sitemap, true)
  assert.deepEqual(p.provides.schemaTypes, ['seo', 'seoJsonLd', 'seoSite', 'seoSiteType', 'seoSitePage', 'geoFaq', 'geoHowTo', 'geoEntity', 'geoSettings'])
  const mod = await http.request(`http://cms.test${p.studio.entry}`)
  assert.equal(mod.status, 200)
  assert.equal((await http.request(`http://cms.test/admin/plugins/seo/lib/analyze.js`)).status, 200) // shared code is served to the Studio
  assert.equal((await http.request(`http://cms.test/admin/plugins/seo/seo.css`)).headers.get('content-type'), 'text/css; charset=utf-8')

  // 0.17: the schema is owned by code (separe schema deploy → POST …/schema/deploy). The site's types use the plugin's
  // `seo` type without defining it; the deploy must keep the plugin types and never report them as removed.
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'mainImage', type: 'image' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }, { name: 'seo', type: 'seo' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'seo', type: 'seo' }] },
    { name: 'tag', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
    // TES-354: the project's own site settings singleton holds the site defaults in a seoSite field.
    { name: 'siteSettings', type: 'document', singleton: 'perSite', title: 'Site settings', fields: [{ name: 'siteName', type: 'string', localized: true }, { name: 'seo', type: 'seoSite' }] },
  ] } } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
  const types = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const seoType = (types.schema ?? types).types.find((t: any) => t.name === 'seo')
  assert.equal(seoType.plugin, 'seo')
  assert.equal((types.schema ?? types).types.find((t: any) => t.name === 'seoJsonLd').plugin, 'seo')
})

test('schema from code: deploying again keeps the plugin types; the plan never lists them as removed', async () => {
  const current = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (current.schema ?? current).types.filter((t: any) => !t.plugin) // what `separe schema pull` writes
  assert.ok(!own.some((t: any) => t.name === 'seo' || t.name === 'seoJsonLd'))
  const plan = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own }, dryRun: true } })
  assert.equal(plan.status, 200, JSON.stringify(plan.json))
  const mentions = JSON.stringify(plan.json.changes ?? [])
  assert.ok(!/"(seo|seoJsonLd)"/.test(mentions) || !/remove/i.test(mentions), mentions)
  assert.ok(!(plan.json.changes ?? []).some((c: any) => /seo/.test(JSON.stringify(c)) && /remov|delet/i.test(JSON.stringify(c))), mentions)
  const again = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own } } })
  assert.equal(again.status, 200, JSON.stringify(again.json))
  const after = (await call('GET', `/v1/projects/${pid}/schema`)).json
  assert.deepEqual((after.schema ?? after).types.filter((t: any) => t.plugin === 'seo').map((t: any) => t.name).sort(), ['geoEntity', 'geoFaq', 'geoHowTo', 'geoSettings', 'seo', 'seoJsonLd', 'seoSite', 'seoSitePage', 'seoSiteType'])
  // A deploy that also sends the plugin types (a config that inlined them) is accepted without breaking anything.
  const inlined = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: (after.schema ?? after).types }, dryRun: true } })
  assert.equal(inlined.status, 200, JSON.stringify(inlined.json))
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}', localized: { sk: '/clanky/{slug}' }, archive: true }, page: { pattern: '/{slug}' }, tag: { pattern: '/tags/{slug}' }, lead: { pattern: '/leads/{slug}' } },
    pathnames: { '/contact-us': { sk: '/kontakt' } },
  } } })
  if (i18n.status !== 200) { // a private type may not take a permalink: keep the public ones
    const retry = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [lang('en', 'en-US'), lang('sk', 'sk-SK')], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: { post: { pattern: '/blog/{slug}', localized: { sk: '/clanky/{slug}' }, archive: true }, page: { pattern: '/{slug}' }, tag: { pattern: '/tags/{slug}' } }, pathnames: { '/contact-us': { sk: '/kontakt' } } } } })
    assert.equal(retry.status, 200, JSON.stringify(retry.json))
  }
  // The main site has a front page document; the shop's language roots have none (route kind "root").
  const sites = await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Coffee', url: 'https://coffee.test', i18n: { frontPage: 'home' } }, { id: 'shop', name: 'Shop', url: 'https://shop.coffee.test' }] } })
  assert.equal(sites.status, 200, JSON.stringify(sites.json))
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  writeOnly = app.admin.createToken({ projectId: pid, label: 'forms', permissions: ['content:create'] }).secret
})

test('server: validators warn on the seo field (pixel width, canonical, score) without blocking', async () => {
  const r = await act([{ actionType: 'create', type: 'page', id: 'v1', attributes: { title: 'V', slug: { current: 'v' }, seo: { metaTitle: 'W'.repeat(40), canonical: '/x', metaDescription: 'Too short.' } } }])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const w = r.json.validation[0].warnings
  // 0.44 (TES-421): the texts are per language: a one-value text is the default language's, and the other languages
  // get missing_translation like any localized field.
  assert.ok(w.some((i: any) => i.path === 'seo.metaTitle.en' && /px wide/.test(i.message)), JSON.stringify(w))
  assert.ok(w.some((i: any) => i.path === 'seo.metaDescription.en' && /aim for 120–156/.test(i.message)))
  assert.ok(w.some((i: any) => i.path === 'seo.metaTitle.sk' && i.code === 'missing_translation'))
  assert.ok(w.some((i: any) => i.path === 'seo' && /^SEO score \d+\/100 \(below 50\)/.test(i.message))) // type-level seo.score
  assert.ok(r.json.validation[0].errors.some((i: any) => i.path === 'seo.canonical.en' && i.code === 'invalid_url')) // core url rule
  const ok = await act([{ actionType: 'create', type: 'page', id: 'v2', attributes: { title: 'V', slug: { current: 'v2' }, seo: { metaTitle: 'W'.repeat(40), canonical: 'mailto:x@example.com' } } }])
  assert.equal(ok.json.validation[0].valid, true) // warnings never block
  assert.ok(ok.json.validation[0].warnings.some((i: any) => i.path === 'seo.canonical.en' && /absolute URL/.test(i.message)))
  await act([{ actionType: 'delete', id: 'v1' }, { actionType: 'delete', id: 'v2' }])
})

let assetId = ''
test('server: content for the sitemap (translations, noindex, canonical, images, private type)', async () => {
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#7a4a2a' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=beans.png`, { raw: new Uint8Array(png) as unknown as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, JSON.stringify(up.json))
  assetId = up.json.document._id
  const r = await act([
    { actionType: 'create', type: 'post', id: 'brew', attributes: { title: 'Coffee brewing at home', slug: { current: 'coffee-brewing' }, mainImage: assetId, body: [...EN_BODY.slice(0, 7), linked('Our old page.', { _type: 'link', href: '/hidden' })], seo: { focusKeyphrase: 'coffee brewing' } } },
    { actionType: 'publish', id: 'brew' },
    { actionType: 'translate', id: 'brew', lang: 'sk', attributes: { title: 'Príprava kávy', slug: { current: 'priprava-kavy' } } },
    { actionType: 'publish', id: 'brew--sk' },
    { actionType: 'create', type: 'page', id: 'hidden', attributes: { title: 'Hidden', slug: { current: 'hidden' }, seo: { noIndex: true } } }, { actionType: 'publish', id: 'hidden' },
    { actionType: 'create', type: 'page', id: 'quiet', attributes: { title: 'Quiet', slug: { current: 'quiet' }, seo: { excludeFromSitemap: true } } }, { actionType: 'publish', id: 'quiet' },
    { actionType: 'create', type: 'page', id: 'dupe', attributes: { title: 'Dupe', slug: { current: 'dupe' }, seo: { canonical: 'https://coffee.test/gone' } } }, { actionType: 'publish', id: 'dupe' },
    { actionType: 'create', type: 'page', id: 'about', attributes: { title: 'About', slug: { current: 'about' } } }, { actionType: 'publish', id: 'about' },
    { actionType: 'create', type: 'tag', id: 'espresso', attributes: { title: 'Espresso', slug: { current: 'espresso' } } }, { actionType: 'publish', id: 'espresso' },
    { actionType: 'create', type: 'lead', id: 'lead1', attributes: { title: 'Secret lead', slug: { current: 'secret-lead' } } }, { actionType: 'publish', id: 'lead1' },
    { actionType: 'create', type: 'page', id: 'home', attributes: { title: 'Home', slug: { current: 'home' } } }, { actionType: 'publish', id: 'home' },
    // TES-354: site defaults. Main: the site name from the document's own field, a tagline, a separator, per-type defaults.
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings--main', attributes: { _type: 'siteSettings', siteName: { en: 'Coffee', sk: 'Káva' }, seo: {
      tagline: { en: 'Fresh beans daily', sk: 'Čerstvá káva' }, separator: '·', description: { en: 'Guides to brewing coffee at home: beans, grinders, water and the pour, for people who want a better cup every morning.' },
      xHandle: '@coffee', logo: { _type: 'image', asset: { _type: 'reference', _ref: assetId } },
      types: [{ _key: 't1', _type: 'seoSiteType', type: 'post', archiveTitle: { en: 'Blog', sk: 'Články' }, archiveDescription: { en: 'Every brewing guide.' } }, { _key: 't2', _type: 'seoSiteType', type: 'tag', noIndex: true }],
    } } },
    { actionType: 'publish', id: 'siteSettings--main' },
    { actionType: 'sanity.action.document.create', publishedId: 'siteSettings--shop', attributes: { _type: 'siteSettings', seo: { siteName: 'Coffee Shop', titleTemplate: '{title} | Shop' } } },
    { actionType: 'publish', id: 'siteSettings--shop' },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

/** The JSON sitemap; without `page=` every file of it (0.98: the JSON form is one file, Separe-Sitemap-Pages says how many). */
const sitemapJson = async (q = '', token?: string | null) => {
  const get = (qq: string) => call('GET', `/p/${pid}/v1/routes/production/sitemap${qq}`, { token: token === undefined ? null : token })
  const first = await get(q)
  const pages = Number(first.headers.get('separe-sitemap-pages') ?? 1)
  if (q.includes('page=') || first.status !== 200 || pages <= 1) return first
  const json = [...first.json]
  for (let n = 2; n <= pages; n++) json.push(...(await get(`${q}${q ? '&' : '?'}page=${n}`)).json)
  return { ...first, json }
}

test('sitemap: the core endpoints apply noindex, excludeFromSitemap, canonical, lastmod, images and hreflang; private types never appear', async () => {
  const r = await sitemapJson('?site=main')
  assert.equal(r.status, 200, r.text)
  const urls = r.json.map((e: any) => e.url)
  assert.ok(urls.includes('https://coffee.test/blog/coffee-brewing'), urls.join(' '))
  assert.ok(urls.includes('https://coffee.test/sk/clanky/priprava-kavy'))
  assert.ok(urls.includes('https://coffee.test/about'))
  // A content type the site defaults hide (types[].noIndex) is noindex on its pages, so its URLs are not listed.
  assert.ok(!urls.includes('https://coffee.test/tags/espresso'), urls.join(' '))
  for (const gone of ['/hidden', '/quiet', 'https://coffee.test/dupe', 'secret-lead']) assert.ok(!urls.some((u: string) => u.includes(gone)), `${gone} must not be listed`)
  // 0.44 (TES-421): the canonical URL is per language: the English one points elsewhere, the Slovak page has none.
  assert.ok(urls.includes('https://coffee.test/sk/dupe'), urls.join(' '))
  const brew = r.json.find((e: any) => e.url.endsWith('/blog/coffee-brewing'))
  assert.equal(brew.alternates.languages['sk-SK'], 'https://coffee.test/sk/clanky/priprava-kavy')
  assert.equal(brew.alternates.languages['x-default'], 'https://coffee.test/blog/coffee-brewing')
  assert.equal(brew.images.length, 1)
  assert.match(brew.images[0], /beans|\.png/)
  const published = (await call('GET', `/p/${pid}/v1/data/doc/production/brew`)).json
  const updatedAt = published.documents?.[0]?._updatedAt ?? published._updatedAt
  if (updatedAt) assert.equal(brew.lastModified, updatedAt)
  assert.ok(!('id' in brew) && !('type' in brew) && !('lang' in brew)) // the SDK shape is unchanged
  const xml = await call('GET', `/p/${pid}/v1/routes/production/sitemap.xml?site=main`, { token: null })
  assert.equal(xml.status, 200)
  assert.match(xml.text, /<image:image><image:loc>/)
  assert.match(xml.text, /hreflang="sk-SK"/)
  assert.ok(!xml.text.includes('secret-lead') && !xml.text.includes('/hidden'))
  // Even a token that may read private documents never sees private types in the sitemap.
  const withToken = await sitemapJson('?site=main', readToken)
  assert.ok(!withToken.json.some((e: any) => e.url.includes('secret-lead')))
})

test('sitemap settings: per-project types, priority and changefreq, paging; invalid options are refused', async () => {
  const bad = await putOptions('seo', { sitemap: { pageSize: 5 } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_options')
  // TES-677: the project PATCH is not a way to plugin options.
  const viaSettings = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { plugins: { seo: { options: { readability: 'sometimes' } } } } } })
  assert.deepEqual([viaSettings.status, viaSettings.json.error.code], [400, 'bad_request'], JSON.stringify(viaSettings.json))
  const ok = await putOptions('seo', { appliesTo: { off: ['tag'] }, sitemap: { types: [{ type: 'post', priority: 0.9, changefreq: 'weekly' }], pageSize: 100 } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const r = await sitemapJson('?site=main')
  assert.ok(!r.json.some((e: any) => e.url.includes('/tags/')))
  const brew = r.json.find((e: any) => e.url.endsWith('/blog/coffee-brewing'))
  assert.equal(brew.priority, 0.9)
  assert.equal(brew.changeFrequency, 'weekly')
  // Paging: 120 pages with pageSize 100 → a sitemap index of two files.
  const many = Array.from({ length: 120 }, (_, i) => [{ actionType: 'create', type: 'page', id: `pg${i}`, attributes: { title: `Page ${i}`, slug: { current: `page-${i}` } } }, { actionType: 'publish', id: `pg${i}` }]).flat()
  assert.equal((await act(many)).status, 200)
  const index = await call('GET', `/p/${pid}/v1/routes/production/sitemap.xml?site=main`, { token: null })
  assert.match(index.text, /<sitemapindex/)
  assert.match(index.text, /<loc>https:\/\/coffee.test\/sitemap.xml\?page=2<\/loc><lastmod>/) // 0.98: on the website, with the newest lastmod of the file
  // Pages are field-level translated, so each has an en and an sk URL: 240 page URLs plus the rest.
  const total = (await sitemapJson('?site=main')).json.length
  const pages = Math.ceil(total / 100)
  assert.ok(pages >= 3, String(total))
  assert.equal((index.text.match(/<sitemap>/g) ?? []).length, pages)
  const count = (s: string) => (s.match(/<url>/g) ?? []).length
  let sum = 0
  for (let n = 1; n <= pages; n++) {
    const page = await call('GET', `/p/${pid}/v1/routes/production/sitemap.xml?site=main&page=${n}`, { token: null })
    assert.match(page.text, /<urlset/)
    assert.equal(count(page.text), n < pages ? 100 : total - 100 * (pages - 1))
    assert.equal((await sitemapJson(`?site=main&page=${n}`)).json.length, count(page.text))
    sum += count(page.text)
  }
  assert.equal(sum, total)
  // TES-532: a page past the last is 404 in both formats (it repeated the last page in XML and was [] in JSON).
  for (const path of [`sitemap.xml?site=main&page=${pages + 1}`, `sitemap?site=main&page=${pages + 1}`]) {
    const past = await call('GET', `/p/${pid}/v1/routes/production/${path}`, { token: null })
    assert.equal(past.status, 404, `${path}: ${past.text.slice(0, 200)}`)
    assert.equal(past.json.error.code, 'not_found')
    assert.match(past.json.error.hint, new RegExp(`${pages} page`))
  }
})

test('robots: routes point at each site\'s sitemap; per-site blockAll; robots.txt text', async () => {
  const opts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  assert.equal((await putOptions('seo', { ...opts, robots: { disallow: ['/search'] }, sites: [{ site: 'shop', robots: { blockAll: true } }] })).status, 200)
  const main = await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null })
  assert.equal(main.status, 200, main.text)
  assert.deepEqual(main.json.sitemap, ['https://coffee.test/sitemap.xml'])
  assert.deepEqual(main.json.rules[0].disallow, ['/search'])
  assert.match(main.headers.get('cache-control') ?? '', /public/)
  const shop = await call('GET', `/plugins/seo/${pid}/robots.txt?site=shop`, { token: null })
  assert.equal(shop.text, 'User-agent: *\nDisallow: /\n', 'a site that blocks every crawler gets no AI groups')
  assert.match(shop.headers.get('content-type') ?? '', /text\/plain/)
  // The rules for AI crawlers are part of the one robots.txt while AI visibility is on.
  const gpt = (r: any) => r.json.rules.find((x: any) => ([] as string[]).concat(x.userAgent).includes('GPTBot'))
  assert.equal(gpt(main).allow, '/')
  // The ETag covers the settings: a policy change is a new answer, not a 304.
  const geoOpts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  assert.equal((await putOptions('seo', { ...geoOpts, aiTraining: 'disallow' })).status, 200)
  const again = await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null, headers: { 'if-none-match': main.headers.get('etag')! } })
  assert.equal(again.status, 200)
  assert.equal(gpt(again).disallow, '/')
  assert.equal((await putOptions('seo', geoOpts)).status, 200)
  // AI visibility off: the SEO rules only.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.ai': false } } })).status, 200)
  assert.equal(gpt(await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null })), undefined)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo.ai': true } } })).status, 200)
})

test('meta route: public for published content; drafts and private datasets need a token', async () => {
  const m = await call('GET', `/plugins/seo/${pid}/meta?path=/blog/coffee-brewing&site=main`, { token: null })
  assert.equal(m.status, 200, m.text)
  assert.equal(m.json.id, 'brew')
  assert.equal(m.json.title, 'Coffee brewing at home · Coffee')
  assert.equal(m.json.canonical, 'https://coffee.test/blog/coffee-brewing')
  assert.equal(m.json.alternates.languages['sk-SK'], 'https://coffee.test/sk/clanky/priprava-kavy')
  assert.match(m.json.openGraph.images[0].url, /\/images\//)
  const hidden = await call('GET', `/plugins/seo/${pid}/meta?id=hidden`, { token: null })
  assert.equal(hidden.json.robots.index, false)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?path=/nope`, { token: null })).status, 404)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=brew&perspective=drafts`, { token: null })).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=brew&perspective=drafts`, { token: readToken })).status, 200)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=lead1`, { token: null })).status, 404) // private type: not readable anonymously
  // A private dataset: anonymous callers get 401 even for robots.
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300, true)
  assert.equal((await call('GET', `/plugins/seo/${pid}/robots?dataset=staging`, { token: null })).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?id=brew&dataset=staging`, { token: null })).status, 401)
})

test('TES-354 per-site options: verification codes, robots and the sitemap', async () => {
  const opts = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin
  const sitesField = opts.optionsSchema.find((f: any) => f.name === 'sites')
  assert.deepEqual(sitesField.of[0].fields.slice(1).map((f: any) => f.name).slice(0, 4), ['sitemap', 'robots', 'news', 'verification']) // TES-558: the Google News sitemap per site
  const put = (options: Record<string, unknown>) => putOptions('seo', { ...opts.options, ...options })
  const ok = await put({ verification: { google: 'g-all', bing: 'b-all' }, sites: [{ site: 'shop', verification: { google: 'g-shop' } }] })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const main = (await call('GET', `/plugins/seo/${pid}/site?site=main`, { token: null })).json
  const shop = (await call('GET', `/plugins/seo/${pid}/site?site=shop`, { token: null })).json
  assert.deepEqual(main.verification, { google: 'g-all', bing: 'b-all' })
  assert.deepEqual(shop.verification, { google: 'g-shop', bing: 'b-all' })
  assert.equal((await put({ verification: undefined, sites: [] })).status, 200)
})

test('TES-354 site defaults: the homepage, archives, app routes and language roots resolve from the site settings', async () => {
  const meta = async (q: string, token: string | null = null) => {
    const r = await call('GET', `/plugins/seo/${pid}/meta?${q}`, { token })
    assert.equal(r.status, 200, `${q}: ${r.text}`)
    return r.json
  }
  // The front page document: "{siteName} · {tagline}", the site description, WebSite + Organization on the origin.
  const home = await meta('path=/&site=main')
  assert.deepEqual([home.kind, home.isHome, home.id, home.title], ['document', true, 'home', 'Coffee · Fresh beans daily'])
  assert.match(home.description, /^Guides to brewing coffee at home/)
  assert.equal(home.openGraph.locale, 'en_US')
  assert.deepEqual(home.openGraph.alternateLocale, ['sk_SK'])
  const website = home.jsonLd.find((j: any) => j['@type'] === 'WebSite')
  const org = home.jsonLd.find((j: any) => j['@type'] === 'Organization')
  assert.deepEqual([website['@id'], website.url, website.publisher['@id']], ['https://coffee.test/#website', 'https://coffee.test/', 'https://coffee.test/#organization'])
  assert.equal(org.logo.width, 64)
  // The Slovak root: localized defaults, but WebSite.url stays the origin (Google reads site names per domain).
  const sk = await meta('path=/sk&site=main')
  assert.deepEqual([sk.isHome, sk.locale, sk.title], [true, 'sk', 'Káva · Čerstvá káva'])
  assert.equal(sk.jsonLd.find((j: any) => j['@type'] === 'WebSite').url, 'https://coffee.test/')
  assert.equal(sk.jsonLd.find((j: any) => j['@type'] === 'WebSite').inLanguage, 'sk-SK')
  // Multisite: the shop has no front page (route kind "root") and its own origin and template.
  const shop = await meta('path=/&site=shop')
  assert.deepEqual([shop.kind, shop.isHome, shop.id, shop.title], ['root', true, null, 'Coffee Shop'])
  assert.equal(shop.jsonLd.find((j: any) => j['@type'] === 'WebSite').url, 'https://shop.coffee.test/')
  assert.equal((await meta('id=quiet&site=shop')).title, 'Quiet | Shop')
  assert.equal((await meta('id=quiet&site=main')).title, 'Quiet · Coffee')
  // Archives (/blog) and app routes (/contact-us) have metadata too.
  const blog = await meta('path=/blog&site=main')
  assert.deepEqual([blog.kind, blog.type, blog.title, blog.description, blog.canonical], ['archive', 'post', 'Blog · Coffee', 'Every brewing guide.', 'https://coffee.test/blog'])
  assert.equal((await meta('path=/sk/clanky&site=main')).title, 'Články · Káva')
  const contact = await meta('path=/contact-us&site=main')
  assert.deepEqual([contact.kind, contact.title, contact.alternates.languages['sk-SK']], ['app', 'Contact us · Coffee', 'https://coffee.test/sk/kontakt'])
  assert.match(contact.description, /^Guides to brewing/)
  // An ordinary page does not repeat the site description; its social card does. A tag is noindex by its type.
  const about = await meta('path=/about&site=main')
  assert.deepEqual([about.description, about.openGraph.description.slice(0, 6), about.twitter.site], ['', 'Guides', '@coffee'])
  assert.equal((await meta('path=/tags/espresso&site=main')).robots.index, false)
  // The Article points at the SEO identity as its publisher.
  const post = await meta('path=/blog/coffee-brewing&site=main')
  const article = post.jsonLd.find((j: any) => j['@type'] === 'Article')
  assert.equal(article?.publisher?.['@id'], 'https://coffee.test/#organization', JSON.stringify(post.jsonLd))
  assert.equal(article.publisher.name, 'Coffee')
  const geo = await call('GET', `/plugins/seo/${pid}/jsonld?id=brew&site=main`, { token: null })
  assert.equal(geo.json.jsonLd[0].publisher['@id'], 'https://coffee.test/#organization', 'the Article names the site identity')
  // The layout route.
  const site = (await call('GET', `/plugins/seo/${pid}/site?site=main&lang=sk`, { token: null })).json
  assert.deepEqual([site.lang, site.tag, site.title.default, site.title.template, site.metadataBase], ['sk', 'sk-SK', 'Káva · Čerstvá káva', '%s · Káva', 'https://coffee.test'])
  assert.deepEqual(site.jsonLd.map((j: any) => j['@type']), ['WebSite', 'Organization'])
  assert.equal((await call('GET', `/plugins/seo/${pid}/site?site=nope`, { token: null })).json.error.code, 'seo_unknown_site')
})

test('TES-354 cache: editing the settings document gives every page a new ETag and the new defaults', async () => {
  const first = await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`, { token: null })
  const etag = first.headers.get('etag')!
  assert.ok(etag)
  assert.equal((await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`, { token: null, headers: { 'if-none-match': etag } })).status, 304)
  const edit = await act([{ actionType: 'edit', id: 'siteSettings--main', patch: { set: { 'seo.separator': '|' } } }, { actionType: 'publish', id: 'siteSettings--main' }])
  assert.equal(edit.status, 200, JSON.stringify(edit.json))
  const again = await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`, { token: null, headers: { 'if-none-match': etag } })
  assert.equal(again.status, 200)
  assert.equal(again.json.title, 'About | Coffee')
  const site = await call('GET', `/plugins/seo/${pid}/site?site=main`, { token: null })
  assert.equal(site.json.title.template, '%s | Coffee')
  assert.equal((await act([{ actionType: 'edit', id: 'siteSettings--main', patch: { set: { 'seo.separator': '·' } } }, { actionType: 'publish', id: 'siteSettings--main' }])).status, 200)
})

test('TES-354 a private settings type: anonymous website calls get the built-in defaults; the owner and the check see it', async () => {
  const current = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (current.schema ?? current).types.filter((t: any) => !t.plugin)
  const deploy = (types: any[]) => call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal((await deploy(own.map((t: any) => (t.name === 'siteSettings' ? { ...t, visibility: 'private' } : t)))).status, 200)
  try {
    const anon = await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`, { token: null })
    assert.equal(anon.json.title, 'About', 'no site name: the private type is invisible to anonymous callers')
    assert.equal(anon.json.openGraph.siteName, undefined)
    const site = await call('GET', `/plugins/seo/${pid}/site?site=main`, { token: null })
    assert.deepEqual([site.json.siteName, site.json.jsonLd], ['', []])
    // A token reads private types only when granted (TES-217); the owner's session reads them.
    assert.equal((await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`, { token: readToken })).json.title, 'About')
    const owner = await call('GET', `/plugins/seo/${pid}/meta?path=/about&site=main`)
    assert.equal(owner.json.title, 'About · Coffee')
    const check = await call('GET', `/plugins/seo/${pid}/settings/check?site=main`)
    assert.ok(check.json.issues.some((i: any) => i.code === 'settings_type_private'), JSON.stringify(check.json.issues))
  } finally {
    assert.equal((await deploy(own)).status, 200)
  }
})

test('TES-354 settings check: an unknown site is a 404 with the site ids', async () => {
  // Removed options (siteName, titleTemplate, …) can only linger in separe.config instance options: the options form
  // drops unknown keys. checkOptions() reports them (unit test above), and setup() logs them at start.
  const bad = await call('GET', `/plugins/seo/${pid}/settings/check?site=nope`, { token: readToken })
  assert.equal(bad.status, 404)
  assert.equal(bad.json.error.code, 'seo_unknown_site')
  assert.match(bad.json.error.hint, /main, shop/)
  assert.equal((await call('GET', `/plugins/seo/${pid}/settings/check?site=main`, { token: writeOnly })).status, 403)
})

test('TES-359 app routes: seoSite.pages[] gives /contact-us and /search their metadata, the check resolves each entry, noindex leaves the sitemap', async () => {
  const pages = [
    { _key: 'c', _type: 'seoSitePage', route: '/contact-us', title: { en: 'Talk to us · Coffee', sk: 'Napíšte nám · Káva' }, description: { en: 'Visit the roastery, call us or write: we answer every message within a day.' } },
    { _key: 's', _type: 'seoSitePage', route: '/search', noIndex: true },
    { _key: 'a', _type: 'seoSitePage', route: '/about', title: { en: 'Never used' } },
    { _key: 'd', _type: 'seoSitePage', route: '/contact-us/', title: { en: 'Duplicate' } },
  ]
  const publish = async (value: unknown) => {
    const r = await act([{ actionType: 'edit', id: 'siteSettings--main', patch: value === null ? { unset: ['seo.pages'] } : { set: { 'seo.pages': value } } }, { actionType: 'publish', id: 'siteSettings--main' }])
    assert.equal(r.status, 200, JSON.stringify(r.json))
  }
  const meta = async (q: string, status = 200) => {
    const r = await call('GET', `/plugins/seo/${pid}/meta?${q}`, { token: null })
    assert.equal(r.status, status, `${q}: ${r.text}`)
    return r.json
  }
  await publish(pages)
  try {
    // A pathnames route: its entry, in English and Slovak (by the key, also on the localized path).
    const contact = await meta('path=/contact-us&site=main&explain=1')
    assert.deepEqual([contact.kind, contact.title, contact.description.slice(0, 18), contact.page.route], ['app', 'Talk to us · Coffee', 'Visit the roastery', '/contact-us'])
    assert.equal(contact.sources.title.label, 'Site settings › SEO › App routes › /contact-us › Meta title')
    assert.equal((await meta('path=/sk/kontakt&site=main')).title, 'Napíšte nám · Káva')
    // A path the route index does not know, listed in pages[]: an app page with the route name, noindex, its own URL.
    const search = await meta('path=/search&site=main&explain=1')
    assert.deepEqual([search.kind, search.title, search.robots.index, search.canonical, search.id], ['app', 'Search · Coffee', false, 'https://coffee.test/search', null])
    assert.match(search.description, /^Guides to brewing/)
    assert.equal(search.sources.robots.level, 'page')
    const skSearch = await meta('path=/sk/search&site=main')
    assert.deepEqual([skSearch.locale, skSearch.title, skSearch.canonical], ['sk', 'Search · Káva', 'https://coffee.test/sk/search'])
    // Paths nobody lists stay 404; a document's own metadata wins over an entry for its path.
    assert.equal((await meta('path=/nothing-here&site=main', 404)).error.code, 'not_found')
    assert.equal((await meta('path=/about&site=main')).title, 'About · Coffee')
    assert.equal((await meta('path=/search&site=shop', 404)).error.code, 'not_found', 'pages[] is per site')
    // The check: the app routes, each entry resolved, and what is wrong.
    const check = (await call('GET', `/plugins/seo/${pid}/settings/check?site=main`, { token: readToken })).json
    assert.deepEqual(check.appRoutes.map((r: any) => r.route), ['/contact-us'])
    assert.deepEqual(check.pages.map((p: any) => [p.route, p.kind, p.key]), [['/contact-us', 'app', 'c'], ['/search', 'path', 's'], ['/about', 'document', 'a']])
    assert.equal(check.pages[0].url, 'https://coffee.test/contact-us')
    assert.deepEqual([check.pages[1].meta.title, check.pages[1].meta.robots.index], ['Search · Coffee', false])
    assert.equal(check.pages[2].meta, null)
    const codes = check.issues.map((i: any) => `${i.code}:${i.path}`)
    for (const c of ['page_route_not_app:seo.pages[2].route', 'page_route_duplicate:seo.pages[3].route']) assert.ok(codes.includes(c), codes.join(', '))
    // MCP and the Next.js helper read the same.
    const tool = await mcp(readToken, 'tools/call', { name: 'seo_meta', arguments: { path: '/search', site: 'main' } }, 'core,seo')
    assert.equal(JSON.parse(tool.result.content[0].text).title, 'Search · Coffee')
    const fetch = (url: string, init: any) => http.request(url, { headers: init?.headers })
    const seo = createSeo({ config: () => ({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch }) }, { site: 'main' })
    const md = await seo.metadata({ path: '/search' })
    assert.deepEqual([md.title, md.robots.index], [{ absolute: 'Search · Coffee' }, false])
    // noindex app routes leave the sitemap.
    const inMap = async () => (await sitemapJson('?site=main')).json.some((e: any) => e.url === 'https://coffee.test/contact-us')
    assert.equal(await inMap(), true)
    await publish(pages.map((p) => (p._key === 'c' ? { ...p, noIndex: true } : p)))
    assert.equal(await inMap(), false)
    assert.equal((await meta('path=/contact-us&site=main')).robots.index, false)
  } finally {
    await publish(null)
  }
  assert.equal((await meta('path=/search&site=main', 404)).error.code, 'not_found')
})

test('2026-12-02: createSeo takes a cache mode for static exports instead of the 300 s revalidation', async () => {
  const inits: any[] = []
  const fetch = async (_url: string, init: any) => { inits.push(init); return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }) }
  const cfg = { config: () => ({ apiHost: 'http://cms.test', projectId: 'p1', dataset: 'production', fetch, maxRetries: 0 }) }
  const tags = ['separe:p1', 'separe:p1:seo']
  await createSeo(cfg).meta({ path: '/' })
  assert.deepEqual([inits[0].cache, inits[0].next], [undefined, { revalidate: 300, tags }], 'the default: revalidated every 300 s')
  const exported = createSeo(cfg, { cache: 'force-cache' })
  await exported.meta({ path: '/' }); await exported.site()
  for (const i of inits.slice(1)) assert.deepEqual([i.cache, i.next], ['force-cache', { tags }], 'no revalidation interval')
  await exported.meta({ path: '/', cache: 'no-store' })
  assert.equal(inits.at(-1).cache, 'no-store', 'a call overrides the default')
  await exported.meta({ path: '/', next: { revalidate: 60 } })
  assert.deepEqual([inits.at(-1).cache, inits.at(-1).next], ['force-cache', { revalidate: 60 }], 'next as given')
})

test('TES-421 SEO per language: field-level types store the texts per language, document-level ones one value; the website and agents read each language', async () => {
  // A page (field-level): a one-value text is the default language's; the Slovak texts are their own.
  const r = await act([
    { actionType: 'create', type: 'page', id: 'beans', attributes: { title: 'Beans', slug: { current: 'beans' }, seo: { metaTitle: 'Coffee beans guide for home brewers', noIndex: false } } },
    { actionType: 'edit', id: 'beans', patch: { set: { 'seo.metaTitle.sk': 'Sprievodca kávovými zrnami', 'seo.metaDescription.sk': 'Ako vybrať zrná na prípravu kávy doma.' } } },
    { actionType: 'publish', id: 'beans' },
  ])
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const stored = (await call('GET', `/p/${pid}/v1/data/doc/production/beans`)).json.documents[0]
  assert.deepEqual(stored.seo.metaTitle, { en: 'Coffee beans guide for home brewers', sk: 'Sprievodca kávovými zrnami' })
  assert.equal(stored.seo.noIndex, false, 'flags stay shared')
  const meta = async (q: string) => (await call('GET', `/plugins/seo/${pid}/meta?${q}`, { token: null })).json
  const en = await meta('path=/beans&site=main')
  const sk = await meta('path=/sk/beans&site=main')
  assert.equal(en.title, 'Coffee beans guide for home brewers')
  assert.equal(sk.title, 'Sprievodca kávovými zrnami')
  assert.equal(sk.description, 'Ako vybrať zrná na prípravu kávy doma.')
  assert.equal(sk.openGraph.title, 'Sprievodca kávovými zrnami')
  assert.equal(en.locale, 'en')
  assert.equal(sk.locale, 'sk')
  // Missing in a language: that language's cascade (the title through the template), never another language's text.
  await act([{ actionType: 'edit', id: 'beans', patch: { unset: ['seo.metaTitle.sk'] } }, { actionType: 'publish', id: 'beans' }])
  assert.equal((await meta('path=/sk/beans&site=main')).title, 'Beans · Káva')

  // The analysis follows the language: per-language paths, a suggestion for the Slovak text only, missing translations warn.
  const a = await call('GET', `/plugins/seo/${pid}/analyze?id=beans&locale=sk&site=main`, { token: readToken })
  assert.equal(a.status, 200, a.text)
  assert.equal(a.json.checks.find((c: any) => c.id === 'title-length').path ?? 'seo.metaTitle.sk', 'seo.metaTitle.sk')
  assert.ok(a.json.suggestions.every((o: any) => !/^seo\.(metaTitle|metaDescription)$/.test(o.path)), JSON.stringify(a.json.suggestions))
  const sug = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'beans', lang: 'sk', site: 'main' } })).result.structuredContent
  assert.equal(sug.apply.set['seo.metaTitle.sk'], 'Beans · Káva')
  const v = (await act([{ actionType: 'edit', id: 'beans', patch: { set: sug.apply.set } }])).json.validation[0]
  assert.ok(!v.warnings.some((i: any) => i.code === 'missing_translation' && i.path === 'seo.metaTitle.sk'))
  assert.ok(v.warnings.some((i: any) => i.code === 'plugin' && i.path === 'seo.metaTitle.sk'), 'the validators check each language')
  const kept = (await call('GET', `/p/${pid}/v1/data/doc/production/drafts.beans`)).json.documents[0]
  assert.equal(kept.seo.metaTitle.en, 'Coffee beans guide for home brewers', 'the suggestion leaves the other language alone')

  // copy_locale_values copies the SEO texts too (listing the object copies all of them).
  const writer = app.admin.createToken({ projectId: pid, label: 'writer', permissions: ['content:read', 'content:write'] }).secret
  const copied = (await mcp(writer, 'tools/call', { name: 'copy_locale_values', arguments: { id: 'beans', fromLang: 'sk', toLang: 'en', fields: ['seo'] } })).result
  assert.ok(!copied.isError, JSON.stringify(copied))
  assert.deepEqual(copied.structuredContent.copied, ['seo.metaDescription'])
  assert.ok(copied.structuredContent.skipped.some((x: any) => x.field === 'seo.metaTitle' && /already set/.test(x.reason)))

  // A post (document-level): one value per document, no locale in the paths and no missing translations.
  const p = await act([{ actionType: 'create', type: 'post', id: 'roast', attributes: { title: 'Roasting', slug: { current: 'roasting' }, seo: { metaTitle: 'Roasting coffee at home', focusKeyphrase: 'roasting' } } }])
  assert.equal(p.status, 200, JSON.stringify(p.json))
  assert.ok(!p.json.validation[0].warnings.some((i: any) => /^seo\./.test(i.path) && i.code === 'missing_translation'), JSON.stringify(p.json.validation[0].warnings))
  const post = (await call('GET', `/p/${pid}/v1/data/doc/production/drafts.roast`)).json.documents[0]
  assert.equal(post.seo.metaTitle, 'Roasting coffee at home')
  const pa = await call('GET', `/plugins/seo/${pid}/analyze?id=roast&site=main`, { token: readToken })
  assert.equal(pa.json.keyphrase, 'roasting')
  assert.ok(pa.json.suggestions.every((o: any) => !/\.(en|sk)$/.test(o.path)), JSON.stringify(pa.json.suggestions))
  await act([{ actionType: 'delete', id: 'roast' }])
})

test('TES-589 server: a JobPosting item saves with the preset\'s fields, renders on /meta and an expired one is a structured_data issue of the site audit', async () => {
  const types = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const jl = (types.schema ?? types).types.find((t: any) => t.name === 'seoJsonLd')
  assert.ok(['JobPosting', 'RealEstateListing', 'RealEstateAgent'].every((p) => jl.fields.find((f: any) => f.name === 'preset').options.list.includes(p)))
  assert.deepEqual(jl.fields.find((f: any) => f.name === 'salaryMin').hidden, { field: 'preset', op: 'notIn', value: ['JobPosting'] })
  const r = await act([
    { actionType: 'create', type: 'page', id: 'job589', attributes: { title: 'Head barista', slug: { current: 'head-barista' }, body: [block('Run the bar of our flagship café.')],
      seo: { jsonLd: [{ _key: 'j', _type: 'seoJsonLd', preset: 'JobPosting', datePosted: '2026-01-05', validThrough: '2026-02-01', locality: 'Bratislava', country: 'SK', employmentType: ['FULL_TIME'], salaryMin: 1600, priceCurrency: 'EUR', salaryUnit: 'MONTH', identifier: 'J-7' }] } } },
    { actionType: 'publish', id: 'job589' },
  ])
  assert.equal(r.status, 200, r.text)
  assert.ok(!r.json.validation?.some((v: any) => v.errors?.length), JSON.stringify(r.json.validation))
  const meta = await call('GET', `/plugins/seo/${pid}/meta?path=/head-barista&site=main`, { token: null })
  assert.equal(meta.status, 200, meta.text)
  const job = meta.json.jsonLd.find((j: any) => j['@type'] === 'JobPosting')
  assert.deepEqual([job.title, job.datePosted, job.jobLocation.address.addressLocality, job.baseSalary.value.value], ['Head barista', '2026-01-05', 'Bratislava', 1600])
  const a = await call('GET', `/plugins/seo/${pid}/analyze?id=job589&site=main`, { token: readToken })
  assert.ok(a.json.checks.some((c: any) => c.id === 'jsonld' && c.status === 'problem' && c.path === 'seo.jsonLd[0].validThrough'), JSON.stringify(a.json.checks.filter((c: any) => c.id === 'jsonld')))
  const audit = await call('GET', `/plugins/seo/${pid}/audit?site=main&type=page`, { token: readToken })
  const issue = audit.json.issues.find((i: any) => i.code === 'structured_data')
  assert.ok(issue?.documents.includes('job589'), JSON.stringify(audit.json.issues))
  assert.equal(issue.severity, 'error')
  await act([{ actionType: 'delete', id: 'job589' }])
})

test('TES-688 the author check: a story with a byline but no author is a warning in the analysis, seo_audit and the site audit; citation readiness leaves it to SEO', async () => {
  const current = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (current.schema ?? current).types.filter((t: any) => !t.plugin)
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...own,
    { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'essay', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'array', of: [{ type: 'block' }] },
      { name: 'credits', type: 'byline', title: 'Credits', to: [{ type: 'person' }] }, { name: 'seo', type: 'seo' }] },
  ] } } })
  assert.equal(dep.status, 200, dep.text)
  const i18n = (await call('GET', `/v1/projects/${pid}/i18n`)).json.i18n
  const perm = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { ...i18n.permalinks, essay: { pattern: '/essays/{slug}' } } } } })
  assert.equal(perm.status, 200, perm.text)
  const essay = (id: string, credits: unknown[]) => [{ actionType: 'create', type: 'essay', id, attributes: { title: `Essay ${id}`, slug: { current: id }, body: [block('A short essay about coffee.')], credits } }, { actionType: 'publish', id }]
  const r = await act([
    { actionType: 'create', type: 'person', id: 'ada688', attributes: { name: 'Ada' } }, { actionType: 'publish', id: 'ada688' },
    ...essay('none688', []), ...essay('photos688', [{ person: 'ada688', role: 'photos' }]), ...essay('by688', ['ada688']),
  ])
  assert.equal(r.status, 200, r.text)
  const check = async (id: string) => (await call('GET', `/plugins/seo/${pid}/analyze?id=${id}&site=main`, { token: readToken })).json.checks.find((c: any) => c.id === 'author')
  // No author, or only a photographer: a warning (not a problem) that names the byline field.
  for (const id of ['none688', 'photos688']) {
    const c = await check(id)
    assert.equal(c?.status, 'improve', `${id}: ${JSON.stringify(c)}`)
    assert.equal(c.path, 'credits')
    assert.match(c.fix, /Add a person with the role Author to Credits \("credits"\)/)
  }
  assert.equal((await check('by688')).status, 'good')
  assert.equal(await check('about'), undefined, 'a page type without an authorship field gets no author check')
  // The site audit lists them; agents get the same from seo_audit (with and without id).
  const audit = (await call('GET', `/plugins/seo/${pid}/audit?site=main&type=essay`, { token: readToken })).json
  const issue = audit.issues.find((i: any) => i.code === 'missing_author')
  assert.deepEqual([issue?.severity, [...issue.documents].sort()], ['warning', ['none688', 'photos688']], JSON.stringify(audit.issues))
  const tool = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'none688', site: 'main' } })).result
  assert.ok(tool.structuredContent.checks.some((c: any) => c.id === 'author' && c.status === 'improve' && c.path === 'credits'), JSON.stringify(tool))
  const site = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { site: 'main', type: 'essay' } })).result.structuredContent
  assert.ok(site.issues.some((i: any) => i.code === 'missing_author'))
  // 0.121 (CON-3): one page of rows, worst first, without the per-document suggestions.
  assert.deepEqual([site.page, site.pageSize, site.total, site.pages], [1, 20, site.documents, Math.max(1, Math.ceil(site.documents / 20))])
  assert.ok(site.results.length <= 20 && site.results.every((r: any) => !('suggestions' in r)))
  // Citation readiness reads the people the same way and, with Search on, leaves the missing author to the SEO analysis (reported once).
  const geo = (await call('GET', `/plugins/seo/${pid}/ai/audit?id=none688`, { token: readToken })).json
  assert.deepEqual([geo.facts.authorRef, geo.facts.authorBySeo, geo.checks.find((c: any) => c.id === 'author')?.status], [false, true, 'skip'], JSON.stringify(geo.facts))
  assert.equal((await call('GET', `/plugins/seo/${pid}/ai/audit?id=photos688`, { token: readToken })).json.facts.authorRef, false, 'a photographer alone names no author')
  assert.equal((await call('GET', `/plugins/seo/${pid}/ai/audit?id=by688`, { token: readToken })).json.facts.authorRef, true)
  await act(['none688', 'photos688', 'by688', 'ada688'].map((id) => ({ actionType: 'delete', id })))
})

test('TES-558 server: NewsArticle replaces the Article with its authors and paywall, the Google News sitemap is public, listed in robots.txt and checked', async () => {
  const current = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (current.schema ?? current).types.filter((t: any) => !t.plugin && t.name !== 'story')
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...own,
    ...(own.some((t: any) => t.name === 'person') ? [] : [{ name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }] }]),
    { name: 'story', type: 'document', options: { dates: { published: 'publishedAt' } }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' },
      { name: 'isAccessibleForFree', type: 'boolean' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'credits', type: 'byline', to: [{ type: 'person' }] }, { name: 'seo', type: 'seo' }] },
  ] } } })
  assert.equal(dep.status, 200, dep.text)
  const i18n = (await call('GET', `/v1/projects/${pid}/i18n`)).json.i18n
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { ...i18n.permalinks, story: { pattern: '/news/{slug}' } } } } })).status, 200)
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const story = (id: string, attrs: Record<string, unknown>) => [{ actionType: 'create', type: 'story', id, attributes: { title: `Story ${id}`, slug: { current: id }, body: [block('Twelve roasters signed a pledge.')], ...attrs } }, { actionType: 'publish', id }]
  const r = await act([
    { actionType: 'create', type: 'person', id: 'mira558', attributes: { name: 'Mira' } }, { actionType: 'publish', id: 'mira558' },
    { actionType: 'create', type: 'person', id: 'ada558', attributes: { name: 'Ada' } }, { actionType: 'publish', id: 'ada558' },
    ...story('fresh558', { publishedAt: ago(2), isAccessibleForFree: false, credits: ['mira558', 'ada558'], seo: { jsonLd: [{ _key: 'n', _type: 'seoJsonLd', preset: 'NewsArticle' }] } }),
    ...story('old558', { publishedAt: ago(60) }),
    ...story('hidden558', { publishedAt: ago(1), seo: { noindex: true } }),
    { actionType: 'create', type: 'story', id: 'draft558', attributes: { title: 'Draft', slug: { current: 'draft558' }, publishedAt: ago(1) } },
  ])
  assert.equal(r.status, 200, r.text)
  const before = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  try {
    // Off until a site lists news types: 404 with the setting to change.
    const off = await call('GET', `/plugins/seo/${pid}/news-sitemap.xml?site=main`, { token: null })
    assert.deepEqual([off.status, off.json.error.code], [404, 'seo_news_sitemap_off'])
    assert.match(off.json.error.hint, /update_plugin_settings/)
    assert.ok(!(await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null })).json.sitemap?.some((u: string) => u.includes('news-sitemap')))
    // A private type or a paywall value that is not a class selector is refused on write; a type SEO skips is a warning of the check.
    const refused = putOptions('seo', { ...before, news: { types: ['story', 'lead'] }, paywallSelector: '#paywall' })
    assert.deepEqual([refused.status, refused.json.error.code], [422, 'invalid_options'], refused.text)
    assert.match(refused.text, /private type/)
    assert.match(refused.text, /paywallSelector/)
    assert.equal(putOptions('seo', { ...before, news: { types: ['story', 'siteSettings'], publicationName: 'Coffee Times' }, paywallSelector: '.paywall' }).status, 200)

    // The page: one NewsArticle (the generated Article folded in, with both authors), dated from options.dates, paywalled.
    const meta = (await call('GET', `/plugins/seo/${pid}/meta?path=/news/fresh558&site=main`, { token: null })).json
    const types = meta.jsonLd.map((j: any) => j['@type'])
    assert.ok(types.includes('NewsArticle') && !types.includes('Article'), JSON.stringify(types))
    const news = meta.jsonLd.find((j: any) => j['@type'] === 'NewsArticle')
    assert.deepEqual(news.author?.map?.((a: any) => a.name), ['Mira', 'Ada'], JSON.stringify(news))
    assert.equal(news.datePublished, (await call('GET', `/p/${pid}/v1/data/doc/production/fresh558`)).json.documents[0].publishedAt)
    assert.deepEqual([news.isAccessibleForFree, news.hasPart], [false, { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.paywall' }])
    // A page without a preset keeps the generated Article, dated by the type's field; it says nothing about access it does not state.
    const plain = (await call('GET', `/plugins/seo/${pid}/meta?path=/news/old558&site=main`, { token: null })).json.jsonLd.find((j: any) => /Article/.test(j['@type']))
    assert.equal(plain?.['@type'], 'Article', 'the generated Article')
    assert.ok(!('isAccessibleForFree' in plain) && plain.datePublished === (await call('GET', `/p/${pid}/v1/data/doc/production/old558`)).json.documents[0].publishedAt, JSON.stringify(plain))

    // The news sitemap: public, published pages of the last two days that the sitemap lists; never drafts or noindex pages.
    const xml = await call('GET', `/plugins/seo/${pid}/news-sitemap.xml?site=main`, { token: null })
    assert.equal(xml.status, 200, xml.text)
    assert.match(xml.headers.get('content-type') ?? '', /application\/xml/)
    assert.match(xml.headers.get('cache-control') ?? '', /public/)
    assert.match(xml.text, /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/)
    assert.match(xml.text, /<loc>https:\/\/coffee\.test\/news\/fresh558<\/loc>/)
    assert.match(xml.text, /<news:name>Coffee Times<\/news:name>\s*<news:language>en<\/news:language>/)
    assert.match(xml.text, /<news:title>Story fresh558<\/news:title>/)
    for (const gone of ['old558', 'hidden558', 'draft558']) assert.ok(!xml.text.includes(gone), gone)
    const json = (await call('GET', `/plugins/seo/${pid}/news-sitemap?site=main`, { token: null })).json
    // Every language URL the sitemap lists (the site's languages: en, and sk under /sk); siteSettings has no pages.
    assert.deepEqual([json.total, json.limit, json.types, json.urls.map((u: any) => [u.id, u.language])], [2, 1000, ['story'], [['fresh558', 'en'], ['fresh558', 'sk']]], JSON.stringify(json.urls))
    const sk = (await call('GET', `/plugins/seo/${pid}/news-sitemap?site=main&lang=sk`, { token: null })).json
    assert.deepEqual(sk.urls.map((u: any) => u.url), ['https://coffee.test/sk/news/fresh558'])
    // robots.txt lists it next to the sitemap; the checks report it to agents.
    assert.ok((await call('GET', `/plugins/seo/${pid}/robots?site=main`, { token: null })).json.sitemap.includes('https://coffee.test/news-sitemap.xml'))
    const check = (await mcp(readToken, 'tools/call', { name: 'seo_sitemap_check', arguments: { site: 'main' } })).result.structuredContent
    assert.deepEqual([check.news.submitUrl, check.news.total, check.news.urls[0].id], ['https://coffee.test/news-sitemap.xml', 2, 'fresh558'], JSON.stringify(check.news))
    const settings = (await call('GET', `/plugins/seo/${pid}/settings/check?site=main`, { token: readToken })).json
    assert.ok(settings.issues.some((i: any) => i.code === 'news_type_not_applicable' && /siteSettings/.test(i.message)), JSON.stringify(settings.issues))
    // Without a token for a write-only principal: the same public answer, never the draft.
    assert.ok(!(await call('GET', `/plugins/seo/${pid}/news-sitemap.xml?site=main`, { token: writeOnly })).text.includes('draft558'))
  } finally {
    putOptions('seo', before)
    await act(['fresh558', 'old558', 'hidden558', 'draft558', 'mira558', 'ada558'].map((id) => ({ actionType: 'delete', id })))
  }
})

test('editor routes: analysis, panel context and audit need content:read', async () => {
  assert.equal((await call('GET', `/plugins/seo/${pid}/analyze?id=brew`, { token: null })).status, 401)
  assert.equal((await call('GET', `/plugins/seo/${pid}/analyze?id=brew`, { token: writeOnly })).status, 403)
  const a = await call('GET', `/plugins/seo/${pid}/analyze?id=brew&site=main`, { token: readToken })
  assert.equal(a.status, 200, a.text)
  assert.equal(a.json.url, 'https://coffee.test/blog/coffee-brewing')
  assert.equal(a.json.keyphrase, 'coffee brewing')
  assert.ok(a.json.checks.some((c: any) => c.id === 'keyphrase-intro' && c.status === 'good'))
  const ctx = await call('GET', `/plugins/seo/${pid}/context?id=brew&locale=en&site=main`, { token: readToken })
  assert.equal(ctx.json.url, 'https://coffee.test/blog/coffee-brewing')
  assert.ok(ctx.json.assets[assetId].url)
  const audit = await call('GET', `/plugins/seo/${pid}/audit?site=main`, { token: readToken })
  assert.equal(audit.status, 200, audit.text)
  assert.ok(audit.json.documents > 100)
  assert.ok(audit.json.issues.some((i: any) => i.code === 'missing_meta_description'))
  assert.ok(audit.json.issues.some((i: any) => i.code === 'duplicate_description' || i.code === 'missing_meta_title'))
  // One applies-to list. A type turned off leaves the audit and the sitemap at once, and its
  // analysis, panel context and audit answer seo_not_applicable; its pages still get their head from /meta, without
  // their own seo fields.
  const before = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json
  const options = before.options ?? before.plugin?.options ?? {}
  assert.ok(audit.json.results.some((r: any) => r.type === 'post'))
  const off = await putOptions('seo', { ...options, appliesTo: { off: ['post'] } })
  assert.equal(off.status, 200, off.text)
  const without = await call('GET', `/plugins/seo/${pid}/audit?site=main`, { token: readToken })
  assert.ok(without.json.documents > 0)
  assert.ok(!without.json.results.some((r: any) => r.type === 'post'))
  const sm = await call('GET', `/plugins/seo/${pid}/sitemap/check?site=main&limit=0`, { token: readToken })
  assert.ok(!(await sitemapJson('?site=main')).json.some((e: any) => e.url.includes('/blog/')))
  assert.ok(sm.json.excluded.some((x: any) => x.id === 'brew' && x.reason === 'seo_off'))
  assert.ok(sm.json.excluded.some((x: any) => !x.id && x.type === 'post' && x.reason === 'seo_off'), 'the post archive leaves too')
  for (const path of [`/analyze?id=brew&site=main`, `/context?id=brew&locale=en`, `/audit?type=post`]) {
    const r = await call('GET', `/plugins/seo/${pid}${path}`, { token: readToken })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'seo_not_applicable')
    assert.match(r.json.error.hint, /seo_configure/)
  }
  const meta = await call('GET', `/plugins/seo/${pid}/meta?path=/blog/coffee-brewing&site=main`, { token: null })
  assert.equal(meta.status, 200, meta.text)
  assert.equal(meta.json.applies, false)
  assert.equal(meta.json.title, 'Coffee brewing at home · Coffee') // the document title through the template
  const types = (await call('GET', `/plugins/seo/${pid}/types`, { token: readToken })).json.types
  assert.deepEqual(types.find((t: any) => t.type === 'post'), { type: 'post', title: 'post', on: false, source: 'settings', reason: 'turned_off', locked: false, hasUrl: true })
  // The score validator follows the list too: no "SEO score below" warning on a type SEO is off for.
  const draft = await act([{ actionType: 'create', type: 'post', id: 'offpost', attributes: { title: 'Off', slug: { current: 'off' }, seo: { metaTitle: 'Off' } } }])
  assert.equal(draft.status, 200, draft.text)
  assert.ok(!draft.json.validation[0].warnings.some((i: any) => i.path === 'seo' && /^SEO score/.test(i.message)), JSON.stringify(draft.json.validation[0].warnings))
  await act([{ actionType: 'delete', id: 'offpost' }])
  assert.equal(putOptions('seo', options).status, 200)
  assert.ok((await sitemapJson('?site=main')).json.some((e: any) => e.url.endsWith('/blog/coffee-brewing')))
})

// Private types never get SEO: no analysis, no audit, no sitemap, no metadata, not even for a token
// that may read them; the settings check lists them as private and the score never warns on them.
test('private types: never analysed, audited, listed or given metadata, whoever asks', async () => {
  const types = (await call('GET', `/plugins/seo/${pid}/types`, { token: readToken })).json.types
  assert.deepEqual(types.find((t: any) => t.type === 'lead'), { type: 'lead', title: 'lead', on: false, source: 'private', reason: 'private_type', locked: true, hasUrl: false })
  assert.deepEqual(types.find((t: any) => t.type === 'siteSettings'), { type: 'siteSettings', title: 'Site settings', on: false, source: 'default', reason: 'no_url', locked: false, hasUrl: false })
  // The owner may read private documents (a content:read token may not, unless granted): SEO still does not apply.
  for (const path of ['/analyze?id=lead1', '/context?id=lead1&locale=en', '/audit?type=lead']) {
    const r = await call('GET', `/plugins/seo/${pid}${path}`)
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'seo_not_applicable')
    assert.match(r.json.error.message, /private types never get SEO/)
  }
  for (const token of [null, readToken, undefined]) {
    const meta = await call('GET', `/plugins/seo/${pid}/meta?id=lead1`, token === undefined ? {} : { token })
    assert.equal(meta.status, 404, meta.text)
    assert.ok(!meta.text.includes('Secret lead'))
  }
  const audit = (await call('GET', `/plugins/seo/${pid}/audit?site=main`, { token: readToken })).json
  assert.ok(!audit.results.some((r: any) => r.type === 'lead'))
  const kp = (await call('GET', `/plugins/seo/${pid}/keyphrases`, { token: readToken })).json.keyphrases
  assert.ok(!kp.some((k: any) => k.id === 'lead1'))
  // 0.121: a write that lists a private type is refused (the plugin's checkOptions, on every write path).
  const before = (await call('GET', `/v1/projects/${pid}/plugins/seo`)).json.plugin.options
  const refused = await call('PUT', `/v1/projects/${pid}/plugins/seo/settings/content`, { body: { values: { appliesTo: { on: ['lead'] } } } })
  assert.deepEqual([refused.status, refused.json.error.code], [422, 'invalid_options'])
  assert.match(JSON.stringify(refused.json.error.details), /private/)
  // Stored anyway (an older value), a private type stays off, and the check says why.
  const all = app.project(pid).settings.plugins ?? {}
  app.admin.updateProject(pid, { settings: { plugins: { ...all, seo: { ...(all.seo ?? {}), options: { ...before, appliesTo: { on: ['lead'] } } } } as never } })
  app.plugins.optionsChanged()
  assert.equal((await call('GET', `/plugins/seo/${pid}/analyze?id=lead1`)).status, 422)
  const check = (await call('GET', `/plugins/seo/${pid}/settings/check?site=main`, { token: readToken })).json
  assert.ok(check.issues.some((i: any) => i.code === 'applies_to_private_type'), JSON.stringify(check.issues))
  assert.equal(check.types.find((t: any) => t.type === 'lead').on, false)
  assert.equal((await putOptions('seo', before)).status, 200)
  // A private type cannot turn SEO on in the schema either (options.seo is checked at deploy).
  const schema = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const own = (schema.schema ?? schema).types.filter((t: any) => !t.plugin)
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: own.map((t: any) => (t.name === 'lead' ? { ...t, options: { seo: true } } : t)) }, dryRun: true } })
  assert.equal(bad.status, 422, bad.text)
  assert.ok(bad.json.error.details.some((d: any) => /options\.seo/.test(d.path) && /Private types never get SEO/.test(d.message)), JSON.stringify(bad.json.error.details))
})

test('MCP: SEO tools are listed with read-only annotations, run with the caller\'s rights, and are denied without content:read', async () => {
  // 0.17 lean MCP: plugin tools are not in the core set; the toolset named after the plugin lists them.
  assert.ok(!(await mcp(readToken, 'tools/list', {})).result.tools.some((t: any) => t.name.startsWith('seo_')))
  // TES-747: a policy group is not a toolset: refused, never an empty list.
  assert.equal((await mcp(readToken, 'tools/list', {}, 'core,plugins.tools')).error.data.code, 'unknown_toolset')
  const list = await mcp(readToken, 'tools/list', {}, 'core,seo')
  assert.ok(list.result.tools.some((t: any) => t.name === 'query')) // core stays
  const tools = list.result.tools.filter((t: any) => t.name.startsWith('seo_'))
  assert.deepEqual(tools.map((t: any) => t.name).sort(), ['seo_ai_audit', 'seo_ai_page', 'seo_audit', 'seo_crawler_hits', 'seo_links', 'seo_llms_txt', 'seo_llms_txt_check', 'seo_meta', 'seo_robots', 'seo_settings_check', 'seo_sitemap_check'])
  for (const t of tools) { assert.equal(t.annotations.readOnlyHint, true, t.name); assert.equal(t.annotations.destructiveHint, false); assert.ok(t.title) }
  const audit = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'about', site: 'main' } })).result
  assert.ok(!audit.isError, JSON.stringify(audit))
  assert.equal(typeof audit.structuredContent.score, 'number')
  const sug = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'about' } })).result.structuredContent
  assert.equal(sug.apply.tool, 'edit_document')
  assert.equal(sug.apply.set['seo.metaTitle.en'], 'About · Coffee') // 0.44 (TES-421): per language
  // The suggested patch applies cleanly with the core edit action.
  const applied = await act([{ actionType: 'edit', id: 'about', patch: { set: sug.apply.set } }])
  assert.equal(applied.status, 200, JSON.stringify(applied.json))
  // 0.121 (CON-3): one page of URLs with the paging fields; the sitemap's own files are in files[].
  const check = (await mcp(readToken, 'tools/call', { name: 'seo_sitemap_check', arguments: { site: 'main', pageSize: 5 } })).result.structuredContent
  assert.deepEqual([check.urls.length, check.page, check.pageSize, check.pages], [5, 1, 5, Math.ceil(check.total / 5)])
  const second = (await mcp(readToken, 'tools/call', { name: 'seo_sitemap_check', arguments: { site: 'main', page: 2, pageSize: 5 } })).result.structuredContent
  assert.notEqual(second.urls[0].url, check.urls[0].url)
  // The sitemap file of the site: its public URL, the CMS route and one link per page of the index.
  const mainFile = check.files.find((f: any) => f.site === 'main')
  assert.ok(mainFile && (check.files.length === 1 || mainFile.current))
  assert.equal(mainFile.urls, check.total)
  assert.ok(mainFile.pages >= 2)
  assert.equal(mainFile.pageUrls.length, mainFile.pages)
  assert.match(mainFile.cmsUrl, /\/v1\/routes\/[^/]+\/sitemap\.xml\?site=main$/)
  assert.equal(mainFile.pageUrls[1], 'https://coffee.test/sitemap.xml?page=2') // 0.98: the index's <loc>, on the website
  assert.deepEqual([check.servedFrom, check.submitUrl, mainFile.servedFrom], ['website', 'https://coffee.test/sitemap.xml', 'website'])
  // Without a site: one file per site, each counted on its own.
  const all = (await mcp(readToken, 'tools/call', { name: 'seo_sitemap_check', arguments: { pageSize: 1 } })).result.structuredContent
  assert.ok(all.files.length >= 1)
  assert.ok(all.files.every((f: any) => typeof f.urls === 'number' && f.cmsUrl.includes('sitemap.xml')))
  const reasons = Object.fromEntries(check.excluded.map((x: any) => [x.id, x.reason]))
  assert.equal(reasons.hidden, 'noindex')
  assert.equal(reasons.quiet, 'excluded')
  assert.equal(reasons.dupe, 'canonical_elsewhere')
  assert.ok(!check.excluded.some((x: any) => x.id === 'lead1'))
  const noindexLinked = check.warnings.find((w: any) => w.code === 'noindex_linked')
  assert.deepEqual(noindexLinked?.linkedFrom, ['brew'])
  assert.ok(check.warnings.some((w: any) => w.code === 'canonical_mismatch' && w.id === 'dupe'))
  const meta = (await mcp(readToken, 'tools/call', { name: 'seo_meta', arguments: { path: '/about', site: 'main' } })).result.structuredContent
  assert.equal(meta.title, 'About · Coffee')
  const settings = (await mcp(readToken, 'tools/call', { name: 'seo_settings_check', arguments: { site: 'main' } })).result.structuredContent
  assert.equal(settings.valid, true, JSON.stringify(settings.issues))
  assert.deepEqual([settings.siteSettings.type, settings.siteSettings.field, settings.siteSettings.document, settings.siteSettings.exists], ['siteSettings', 'seo', 'siteSettings--main', true])
  assert.equal(settings.siteDefaults.siteName, 'Coffee')
  assert.ok(settings.issues.some((i: any) => i.code === 'logo_too_small' && i.path === 'seo.logo'), JSON.stringify(settings.issues))
  assert.ok(settings.issues.some((i: any) => i.code === 'missing_image'))
  assert.equal(settings.homepage.title, 'Coffee · Fresh beans daily')
  // explain: every value names its source, with a label an agent can show
  const why = (await mcp(readToken, 'tools/call', { name: 'seo_meta', arguments: { path: '/blog/coffee-brewing', site: 'main', explain: true } })).result.structuredContent
  assert.deepEqual([why.sources.title.level, why.sources.title.field, why.sources.title.from.field], ['builtin', 'titleTemplate', 'title'])
  assert.equal(why.sources.siteName.label, 'Site settings › Site name')
  assert.equal(why.siteSettings.document, 'siteSettings--main')
  // Denied: a write-only token cannot call the check or the metadata tool either.
  for (const name of ['seo_settings_check', 'seo_meta']) {
    const denied = await mcp(writeOnly, 'tools/call', { name, arguments: { path: '/' } })
    assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied))
  }
  // A write-only token sees none of the tools and cannot call them.
  const denied = await mcp(writeOnly, 'tools/list', {}, 'core,seo')
  assert.ok(!(denied.result?.tools ?? []).some((t: any) => t.name.startsWith('seo_')))
  const call2 = await mcp(writeOnly, 'tools/call', { name: 'seo_audit', arguments: { id: 'brew' } })
  assert.ok(call2.error || call2.result?.isError, JSON.stringify(call2))
})

// Agents read the applies-to list (seo_settings_check types[]) and change it with seo_configure.
test('MCP: seo_configure switches types for every SEO feature once a person approves; private and code-decided types are refused; admin only', async () => {
  const admin = app.admin.createToken({ projectId: pid, label: 'seo admin', permissions: ['admin'] }).secret
  const listed = (await mcp(admin, 'tools/list', {}, 'core,seo')).result.tools.find((t: any) => t.name === 'seo_configure')
  assert.ok(listed, 'admins see seo_configure')
  assert.deepEqual([listed.annotations.readOnlyHint, listed.annotations.destructiveHint, listed.annotations.idempotentHint], [false, false, true])
  assert.ok(!(await mcp(readToken, 'tools/list', {}, 'core,seo')).result.tools.some((t: any) => t.name === 'seo_configure'), 'a reader does not')
  const denied = await mcp(readToken, 'tools/call', { name: 'seo_configure', arguments: { types: { tag: false } } })
  assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied))
  // TES-856: seo_configure is approval tier. A dry run answers at once; any other call waits for a person, and the
  // owner approves it in Tasks; `run` answers with what the approved call returned (or its error).
  const run = async (args: Record<string, unknown>) => {
    const r = (await mcp(admin, 'tools/call', { name: 'seo_configure', arguments: args })).result
    if (args.dryRun === true || r.isError) return r
    assert.equal(r.structuredContent?.status, 'approval_required', JSON.stringify(r))
    const id = r.structuredContent.approval.id as string
    const d = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${id}`], decision: 'approve' } })
    assert.equal(d.json.ok, 1, d.text)
    const res = agents(app).credentials.approval(id)!.result as any // the store: Tasks redacts error codes
    return res?.error ? { isError: true, content: [{ type: 'text', text: JSON.stringify(res) }] } : { isError: false, structuredContent: res }
  }
  // The sitemap settings test above turned tags off: back to the default (on: tags have a URL).
  const reset = (await run({ types: { tag: null } })).structuredContent
  assert.deepEqual(reset.appliesTo, { on: [], off: [] })
  // A dry run shows the list without saving.
  const dry = (await run({ types: { tag: false }, dryRun: true })).structuredContent
  assert.deepEqual([dry.dryRun, dry.changed, dry.appliesTo], [true, ['appliesTo'], { on: [], off: ['tag'] }])
  assert.equal(dry.types.find((t: any) => t.type === 'tag').on, false)
  // Tags are out of the sitemap either way (the site defaults hide the type); the reason says whether SEO applies.
  const tagReason = async () => {
    const r = (await mcp(readToken, 'tools/call', { name: 'seo_sitemap_check', arguments: { site: 'main' } })).result.structuredContent
    assert.ok(!r.warnings.some((w: any) => w.code === 'noindex_linked' && w.url.includes('/tags/')), 'a link to a page of a hidden type is no mistake')
    return r.excluded.find((x: any) => x.type === 'tag')?.reason
  }
  assert.equal(await tagReason(), 'type_noindex', 'nothing saved yet')
  // Saved: the tag pages leave the sitemap and the audit; the settings check lists the type as turned off.
  const saved = (await run({ types: { tag: false } })).structuredContent
  assert.deepEqual([saved.dryRun, saved.appliesTo], [false, { on: [], off: ['tag'] }])
  assert.equal(await tagReason(), 'seo_off')
  const check = (await mcp(readToken, 'tools/call', { name: 'seo_settings_check', arguments: { site: 'main' } })).result.structuredContent
  assert.deepEqual(check.types.find((t: any) => t.type === 'tag'), { type: 'tag', title: 'tag', on: false, source: 'settings', reason: 'turned_off', locked: false, hasUrl: true })
  const audit = (await mcp(readToken, 'tools/call', { name: 'seo_audit', arguments: { id: 'espresso' } })).result
  assert.ok(audit.isError, JSON.stringify(audit))
  assert.match(JSON.stringify(audit.content), /seo_not_applicable/)
  // Private types and unknown types are refused with a code and a hint; null goes back to the default.
  for (const [types, code] of [[{ lead: true }, 'seo_private_type'], [{ nope: false }, 'seo_unknown_type']] as const) {
    const r = await run({ types })
    assert.ok(r.isError, JSON.stringify(r))
    assert.match(JSON.stringify(r.content), new RegExp(code))
  }
  assert.match(JSON.stringify((await run({ types: { tag: 'yes' } })).content), /bad_request/)
  // 0.121: only types; every other option is a settings page (update_plugin_settings).
  assert.deepEqual(Object.keys(listed.inputSchema.properties).sort(), ['dryRun', 'types'])
  const back = (await run({ types: { tag: null } })).structuredContent
  assert.deepEqual(back.appliesTo, { on: [], off: [] })
  assert.equal(await tagReason(), 'type_noindex')
})

test('Next.js helper: metadata, robots and sitemap over HTTP with a client config', async () => {
  const fetch = (url: string, init: any) => http.request(url.replace('http://cms.test', 'http://cms.test'), { headers: init?.headers })
  const seo = createSeo({ config: () => ({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch }) }, { site: 'main' })
  const md = await seo.metadata({ path: '/blog/coffee-brewing' })
  assert.deepEqual(md.title, { absolute: 'Coffee brewing at home · Coffee' })
  // TES-354: the layout helper and archives.
  const layout = await seo.siteMetadata()
  assert.deepEqual(layout.title, { default: 'Coffee · Fresh beans daily', template: '%s · Coffee' })
  assert.equal(String(layout.metadataBase), 'https://coffee.test/')
  assert.equal(layout.twitter.site, '@coffee')
  assert.deepEqual((await seo.metadata({ path: '/blog' })).title, { absolute: 'Blog · Coffee' })
  assert.equal(await seo.site({ site: 'nope' }), null)
  assert.equal(md.alternates.canonical, 'https://coffee.test/blog/coffee-brewing')
  assert.equal(await seo.meta({ path: '/does-not-exist' }), null)
  assert.deepEqual((await seo.robots()).sitemap, ['https://coffee.test/sitemap.xml'])
  // 0.98: one file per call (page size 100 here): the first without `page`, the others by Next's `id`.
  const entries = await seo.sitemap()
  assert.equal(entries.length, 100)
  assert.ok(!entries.some((e: any) => e.url.includes('/hidden')))
  const total = (await sitemapJson('?site=main')).json.length
  const ids = await seo.sitemapPages() // public: no token
  assert.deepEqual(ids, Array.from({ length: Math.ceil(total / 100) }, (_, i) => ({ id: i + 1 })))
  const last = await seo.sitemap({ id: String(ids.length) })
  assert.equal(last.length, total - 100 * (ids.length - 1))
})

test('disabled per project: routes answer plugin_disabled and the sitemap is the plain route index again', async () => {
  const off = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { seo: false } } })
  assert.equal(off.status, 409) // the schema uses the seo type
  assert.equal(off.json.error.code, 'plugin_types_in_use')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { seo: false }, force: true } })).status, 200)
  assert.equal((await call('GET', `/plugins/seo/${pid}/robots`, { token: null })).json.error.code, 'plugin_disabled')
  const urls = (await sitemapJson('?site=main')).json.map((e: any) => e.url)
  assert.ok(urls.includes('https://coffee.test/hidden')) // noindex is a plugin rule
  assert.ok(!urls.some((u: string) => u.includes('secret-lead'))) // private types: core rule
  const list = await mcp(readToken, 'tools/list', {}, 'core,seo')
  assert.ok(!list.result.tools.some((t: any) => t.name.startsWith('seo_')))
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { seo: true } } })).status, 200)
})

test('instance switch: a built-in turned off for the server is off in every project (no variable decides what loads)', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'separe-plugin-seo-off-'))
  process.env.SEPARE_BUILTIN_PLUGINS = 'none'
  try {
    const off = new App(loadConfig({ dataDir: d2, publicUrl: 'http://cms.test' }))
    await off.plugins.loadFromEnv()
    assert.ok(off.plugins.plugins.has('seo'), 'the variable is gone: built-ins always load')
    assert.equal(off.plugins.instanceEnabled('seo'), true)
    const { setInstancePlugins } = await import('../src/plugins/enablement.ts')
    setInstancePlugins(off, { seo: false })
    assert.equal(off.plugins.instanceEnabled('seo'), false)
    await off.plugins.dispose()
  } finally {
    delete process.env.SEPARE_BUILTIN_PLUGINS
    rmSync(d2, { recursive: true, force: true })
  }
})
