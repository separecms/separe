// TES-558: structured data per vertical in the SEO plugin (pure parts): NewsArticle and LiveBlogPosting, the
// paywalled-content markup, ProductGroup with variants, ratings and reviews, the Google News sitemap and the
// analysis checks of each. The server side (routes, robots.txt, MCP, private types) is in test/plugin-seo.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const lib = (f: string) => import(`../plugins/seo/studio/lib/${f}` as string)
const { analyze } = await lib('analyze.js')
const { resolvePage, accessJsonLd, liveUpdatesOf, variantsOf, ratingsJsonLd } = await lib('meta.js')
const { resolveSettings, checkOptions, newsOf, paywallSelectorsOf } = await lib('settings.js')
const { siteDefaults } = await lib('site.js')
const { newsEntries, newsLanguage, newsSitemapXml, newsSitemapUrlsFor, publishedOf, NEWS_LIMIT } = await lib('sitemap.js')

let k = 0
const block = (text: string) => ({ _type: 'block', _key: `b${k++}`, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `s${k++}`, text, marks: [] }] })
const REF = 'image-aaaabbbbccccddddeeeeffff0000111122223333-1200x630-png'
const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
const assets = { [REF]: { url: 'https://cms.test/images/x.png', width: 1200, height: 630 } }
const site = siteDefaults({ _id: 's', seo: { siteName: 'Coffee Times', logo: img(REF) } }, { langs: ['en'] })
const DATES = { published: 'publishedAt', updated: 'updatedAt' }

const STORY = {
  _id: 'story1', _type: 'story', _updatedAt: '2026-12-02T10:00:00Z', title: 'Roasters agree on a fair price', excerpt: 'Twelve roasters signed the pledge.',
  publishedAt: '2026-12-02T08:00:00Z', updatedAt: '2026-12-02T09:30:00Z', mainImage: img(REF), isAccessibleForFree: false,
  body: [block('Twelve roasters signed a pledge to pay farmers more.')],
  seo: { jsonLd: [{ _key: 'n', _type: 'seoJsonLd', preset: 'NewsArticle' }] },
}
const LIVE = {
  _id: 'live1', _type: 'story', _updatedAt: '2026-12-02T12:00:00Z', title: 'Live: the coffee summit', publishedAt: '2026-12-02T07:00:00Z', mainImage: img(REF),
  liveUpdates: [
    { _key: 'u1', time: '2026-12-02T08:00:00Z', headline: 'Doors open', text: 'The hall is full.' },
    { _key: 'u2', time: '2026-12-02T09:00:00Z', headline: 'First talk', text: [block('Ada on direct trade.')] },
    { _key: 'u3', headline: '' , text: '' },
  ],
  seo: { jsonLd: [{ _key: 'l', _type: 'seoJsonLd', preset: 'LiveBlogPosting', coverageStartTime: '2026-12-02T07:30:00Z' }] },
}
const TEE = {
  _id: 'tee', _type: 'page', title: 'Field T-shirt', brand: 'Coffee Times', productGroupID: 'TEE-1', currency: 'EUR',
  variants: [
    { _key: 'a', name: 'Field T-shirt, navy, M', sku: 'TEE-1-NAVY-M', color: 'navy', size: 'M', price: 25, availability: 'InStock' },
    { _key: 'b', name: 'Field T-shirt, sand, L', sku: 'TEE-1-SAND-L', color: 'sand', size: 'L', price: 25, availability: 'OutOfStock' },
  ],
  aggregateRating: { ratingValue: 4.6, reviewCount: 2 },
  reviews: [{ _key: 'r1', author: 'Mira', rating: 5, text: 'Soft and warm.', date: '2026-11-20' }, { _key: 'r2', author: { name: 'Jan' }, rating: 4, text: 'Runs small.' }],
  seo: { jsonLd: [{ _key: 'p', _type: 'seoJsonLd', preset: 'ProductGroup' }] },
}

const page = (doc: any, extra: Record<string, unknown> = {}, options: Record<string, unknown> = {}) => resolvePage({
  doc, site, settings: resolveSettings(options), locale: 'en', tag: 'en-GB', url: 'https://news.test/x', canonical: 'https://news.test/x', assets, dates: DATES, ...extra,
}).jsonLd

test('TES-558 NewsArticle: headline, dates from options.dates, every author, the publisher and the paywalled section', () => {
  const [n] = page(STORY, { authors: [{ name: 'Mira Novak', url: 'https://news.test/authors/mira' }, { name: 'Ada' }] }, { paywallSelector: '.paywall' })
  assert.equal(n['@type'], 'NewsArticle')
  assert.deepEqual([n.headline, n.description, n.url, n.mainEntityOfPage, n.inLanguage], ['Roasters agree on a fair price', 'Twelve roasters signed the pledge.', 'https://news.test/x', 'https://news.test/x', 'en-GB'])
  assert.deepEqual([n.datePublished, n.dateModified], ['2026-12-02T08:00:00Z', '2026-12-02T09:30:00Z'], 'the updated field, not the last save')
  assert.deepEqual(n.author, [{ '@type': 'Person', name: 'Mira Novak', url: 'https://news.test/authors/mira' }, { '@type': 'Person', name: 'Ada' }], 'each author in its own entry')
  assert.deepEqual(n.image, ['https://cms.test/images/x.png'])
  assert.equal(n.publisher.name, 'Coffee Times')
  assert.equal(n.isAccessibleForFree, false)
  assert.deepEqual(n.hasPart, { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.paywall' })
  // One author is an object; without an updated field the last save is dateModified; a free page says so; no word: nothing.
  const [one] = page({ ...STORY, updatedAt: undefined, isAccessibleForFree: true }, { authors: [{ name: 'Ada' }] })
  assert.deepEqual([one.author, one.dateModified, one.isAccessibleForFree, one.hasPart], [{ '@type': 'Person', name: 'Ada' }, '2026-12-02T10:00:00Z', true, undefined])
  const [silent] = page({ ...STORY, isAccessibleForFree: undefined })
  assert.ok(!('isAccessibleForFree' in silent) && !('author' in silent), 'nothing the document does not say')
  // Paywalled without a class: only the flag. Several classes: one part each.
  assert.deepEqual(accessJsonLd({ isAccessibleForFree: false }, []), { isAccessibleForFree: false })
  assert.deepEqual(accessJsonLd({ isAccessibleForFree: false }, paywallSelectorsOf('.paywall, .members')).hasPart.map((p: any) => p.cssSelector), ['.paywall', '.members'])
  assert.deepEqual(accessJsonLd({ isAccessibleForFree: 'no' }, ['.paywall']), {}, 'only a boolean counts')
})

test('TES-558 LiveBlogPosting: coverage and the updates as BlogPosting, newest first, empty ones left out', () => {
  const [n] = page(LIVE)
  assert.equal(n['@type'], 'LiveBlogPosting')
  assert.equal(n.coverageStartTime, '2026-12-02T07:30:00Z')
  assert.equal(n.coverageEndTime, undefined)
  assert.deepEqual(n.liveBlogUpdate, [
    { '@type': 'BlogPosting', headline: 'First talk', articleBody: 'Ada on direct trade.', datePublished: '2026-12-02T09:00:00Z' },
    { '@type': 'BlogPosting', headline: 'Doors open', articleBody: 'The hall is full.', datePublished: '2026-12-02T08:00:00Z' },
  ])
  // Another field by name; at most 100 updates.
  const many = Array.from({ length: 120 }, (_, i) => ({ title: `U${i}`, publishedAt: new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString() }))
  const list = liveUpdatesOf({ updatesField: 'entries' }, { entries: many })
  assert.equal(list.length, 100)
  assert.equal(list[0].headline, 'U119')
})

test('TES-558 ProductGroup: variants with their own IDs and offers, variesBy from what they set, ratings and reviews', () => {
  const [g] = page(TEE)
  assert.equal(g['@type'], 'ProductGroup')
  assert.deepEqual([g.name, g.productGroupID, g.brand], ['Field T-shirt', 'TEE-1', { '@type': 'Brand', name: 'Coffee Times' }])
  assert.deepEqual(g.variesBy, ['https://schema.org/color', 'https://schema.org/size'])
  assert.deepEqual(g.hasVariant[0], { '@type': 'Product', name: 'Field T-shirt, navy, M', sku: 'TEE-1-NAVY-M', color: 'navy', size: 'M',
    offers: { '@type': 'Offer', price: '25', priceCurrency: 'EUR', availability: 'https://schema.org/InStock' } })
  assert.deepEqual(g.aggregateRating, { '@type': 'AggregateRating', ratingValue: 4.6, reviewCount: 2 })
  assert.deepEqual(g.review, [
    { '@type': 'Review', author: { '@type': 'Person', name: 'Mira' }, reviewRating: { '@type': 'Rating', ratingValue: 5 }, reviewBody: 'Soft and warm.', datePublished: '2026-11-20' },
    { '@type': 'Review', author: { '@type': 'Person', name: 'Jan' }, reviewRating: { '@type': 'Rating', ratingValue: 4 }, reviewBody: 'Runs small.' },
  ])
  // The item's own variants and rating win over the document's; variesBy as given.
  const [own] = page({ ...TEE, seo: { jsonLd: [{ preset: 'ProductGroup', productGroupID: 'X', variesBy: ['size'], variants: [{ sku: 'X-S', size: 'S', price: 9, priceCurrency: 'CZK' }], ratingValue: 4.2, ratingCount: 31, bestRating: 5 }] } })
  assert.deepEqual([own.productGroupID, own.variesBy, own.hasVariant.length, own.hasVariant[0].offers.priceCurrency], ['X', ['https://schema.org/size'], 1, 'CZK'])
  assert.deepEqual(own.aggregateRating, { '@type': 'AggregateRating', ratingValue: 4.2, ratingCount: 31, bestRating: 5 })
  // Product gets the same ratings; nothing is computed from reviews alone.
  const [p] = page({ _id: 'b', _type: 'page', title: 'Beans', reviews: TEE.reviews, seo: { jsonLd: [{ preset: 'Product', price: 12, priceCurrency: 'EUR' }] } })
  assert.equal(p.aggregateRating, undefined)
  assert.equal(p.review.length, 2)
  assert.deepEqual(ratingsJsonLd({}, { ratingValue: 3, ratingCount: 9 }), { aggregateRating: { '@type': 'AggregateRating', ratingValue: 3, ratingCount: 9 } }, 'top-level rating fields')
  assert.deepEqual(variantsOf({}, { variants: [{ title: 'One', gtin13: '4006381333931', url: 'not a url' }] }), [{ name: 'One', gtin: '4006381333931' }])
})

test('TES-558 analysis: recommended article properties, live updates, product requirements, invalid ratings, paywall and news sitemap', () => {
  const settings = resolveSettings({ news: { types: ['story'] } })
  const checks = (doc: any, extra: Record<string, unknown> = {}) => analyze(doc, { settings, site, url: 'https://news.test/x', dates: DATES, ...extra }).checks
  const jsonld = (doc: any, extra?: Record<string, unknown>) => checks(doc, extra).filter((c: any) => c.id === 'jsonld')
  // A complete live blog: nothing to report. A bare one: the recommended properties, as improvements.
  assert.deepEqual(jsonld(LIVE, { authorship: { field: 'credits', authors: 1 } }), [])
  const bare = jsonld({ _id: 'n', _type: 'story', seo: { jsonLd: [{ preset: 'LiveBlogPosting' }] } })
  assert.deepEqual(bare.map((c: any) => [c.status, c.missing]), [['improve', ['headline', 'image', 'datePublished', 'author', 'coverageStartTime', 'liveBlogUpdate']]])
  assert.match(bare[0].fix, /liveUpdates field/)
  // A type with a byline leaves missing authors to the author check; an update without a time is an improvement.
  const undated = jsonld({ ...LIVE, liveUpdates: [{ headline: 'Doors open' }] }, { authorship: { field: 'credits', authors: 0 } })
  assert.deepEqual(undated.map((c: any) => [c.status, c.path]), [['improve', 'seo.jsonLd[0].updatesField']])
  // Product: a name and an offer, a rating or a review are required.
  const product = jsonld({ _id: 'p', _type: 'page', title: 'Beans', seo: { jsonLd: [{ preset: 'Product' }] } })
  assert.deepEqual(product.map((c: any) => [c.status, c.missing]), [['problem', ['offers']]])
  // ProductGroup: the ID and variants are required; complete data passes.
  assert.deepEqual(jsonld(TEE), [])
  const group = jsonld({ _id: 'g', _type: 'page', title: 'Tee', seo: { jsonLd: [{ preset: 'ProductGroup' }] } })
  assert.deepEqual(group.find((c: any) => c.status === 'problem').missing, ['productGroupID', 'hasVariant'])
  // Values that are there but wrong: variants without or with the same ID, a rating without a count or off its scale, reviews without an author or rating.
  const wrong = jsonld({ ...TEE, aggregateRating: { ratingValue: 7 }, reviews: [{ text: 'Nice' }],
    variants: [{ sku: 'A', price: 1 }, { sku: 'A', price: 1 }, { color: 'red' }] })
  const msgs = wrong.map((c: any) => `${c.status}: ${c.message}`)
  for (const m of [/problem: .*variant 3 has no SKU or GTIN/, /problem: .*share the ID "A"/, /improve: .*1 variant has no price/, /problem: .*no number of ratings or reviews/,
    /problem: .*rating 7 is outside its scale \(1 to 5\)/, /problem: .*1 review has no author/, /problem: .*1 review has no rating/]) assert.ok(msgs.some((x: string) => m.test(x)), `${m} in ${msgs.join(' | ')}`)

  // Paywalled without a class in the settings: an improvement that names the setting; with one: nothing.
  const paywall = checks(STORY).find((c: any) => c.id === 'paywall')
  assert.equal(paywall?.status, 'improve')
  assert.match(paywall.fix, /paywallSelector/)
  assert.equal(analyze(STORY, { settings: resolveSettings({ paywallSelector: '.paywall' }), site, dates: DATES }).checks.find((c: any) => c.id === 'paywall'), undefined)
  // A news type's page without a publication date: left out of the news sitemap.
  const news = checks({ ...STORY, publishedAt: undefined }).find((c: any) => c.id === 'news-sitemap')
  assert.deepEqual([news?.status, news?.path], ['improve', 'publishedAt'])
  assert.equal(checks(STORY).find((c: any) => c.id === 'news-sitemap'), undefined)
})

test('TES-558 settings: news per site, paywall classes, and the option checks', () => {
  assert.deepEqual(resolveSettings({}).news, { types: [], publicationName: '' })
  const o = { news: { types: ['story'], publicationName: 'Coffee Times' }, sites: [{ site: 'de', news: { publicationName: 'Kaffeezeit' } }] }
  assert.deepEqual(resolveSettings(o, 'de').news, { types: ['story'], publicationName: 'Kaffeezeit' })
  assert.deepEqual(newsOf({ types: ['a'] }, { types: ['b', 'b'] }), { types: ['b'], publicationName: '' })
  assert.deepEqual(resolveSettings({ paywallSelector: '.paywall, #nope' }).paywallSelectors, ['.paywall'])
  const issues = checkOptions({ paywallSelector: '#paywall', news: { types: 'story' } })
  assert.deepEqual(issues.map((i: any) => i.path), ['paywallSelector', 'news.types'])
})

test('TES-558 news sitemap: two days, newest first, at most 1000, the language code and safe XML', () => {
  const now = Date.parse('2026-12-03T12:00:00Z')
  const hours = (h: number) => new Date(now - h * 3_600_000).toISOString()
  const docs = new Map<string, any>()
  const rows: any[] = []
  const add = (id: string, type: string, published: string | undefined, lang = 'en') => {
    docs.set(id, { _id: id, _type: type, title: `T ${id}`, publishedAt: published })
    rows.push({ url: `https://news.test/${id}`, id, type, lang })
  }
  add('fresh', 'story', hours(1)); add('day', 'story', hours(30)); add('old', 'story', hours(49)); add('future', 'story', hours(-2)); add('undated', 'story', undefined)
  add('page', 'page', hours(1)); add('zh', 'story', hours(3), 'zh-Hant')
  const info = (_r: any, d: any) => ({ title: d.title, published: publishedOf(d, 'publishedAt') })
  const out = newsEntries(rows, { types: ['story'], docs, info, now })
  assert.deepEqual(out.map((e: any) => e.id), ['fresh', 'zh', 'day'], 'the last two days, none in the future, newest first, news types only')
  assert.deepEqual([out[1].language, newsLanguage('zh-CN'), newsLanguage('de-AT'), newsLanguage('fil'), newsLanguage('')], ['zh-tw', 'zh-cn', 'de', 'fil', ''])
  // At most 1,000 entries.
  for (let i = 0; i < 1010; i++) add(`n${i}`, 'story', new Date(now - i * 60_000).toISOString())
  assert.equal(newsEntries(rows, { types: ['story'], docs, info, now }).length, NEWS_LIMIT)
  // The XML: the news namespace, one news:news per URL, escaped text.
  const xml = newsSitemapXml([{ url: 'https://news.test/a?x=1&y=2', language: 'en', publicationDate: hours(1), title: 'Tom & Jerry <live>' }], () => 'Coffee & Co')
  assert.match(xml, /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/)
  assert.match(xml, /<loc>https:\/\/news\.test\/a\?x=1&amp;y=2<\/loc>/)
  assert.match(xml, /<news:name>Coffee &amp; Co<\/news:name>\s*<news:language>en<\/news:language>/)
  assert.match(xml, /<news:title>Tom &amp; Jerry &lt;live&gt;<\/news:title>/)
  assert.equal(newsSitemapXml([], () => ''), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">\n</urlset>\n')
  // robots.txt: only with news types, on the website or Separe's route, never over an explicit list.
  const s = (o: Record<string, unknown>) => resolveSettings(o)
  assert.deepEqual(newsSitemapUrlsFor(s({}), ['https://news.test']), [])
  assert.deepEqual(newsSitemapUrlsFor(s({ news: { types: ['story'] } }), ['https://news.test/']), ['https://news.test/news-sitemap.xml'])
  assert.deepEqual(newsSitemapUrlsFor(s({ news: { types: ['story'] }, sitemap: { servedFrom: 'separe' } }), ['https://news.test'], { cmsUrl: 'https://cms.test/n.xml' }), ['https://cms.test/n.xml'])
  assert.deepEqual(newsSitemapUrlsFor(s({ news: { types: ['story'] }, robots: { sitemapUrls: ['https://news.test/s.xml'] } }), ['https://news.test']), [])
})
