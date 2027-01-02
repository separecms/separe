// Sitemap and robots rules of the SEO settings (pure). The server applies applySitemap() in the plugin's `sitemap`
// hook, so the core sitemap endpoints (`/p/:pid/v1/routes/:dataset/sitemap(.xml)`) and the SEO check agree.
import { extract } from './extract.js'
import { typeRule } from './settings.js'

const stripSlash = (u) => String(u).replace(/[?#].*$/, '').replace(/\/+$/, '')

/**
 * extract() once per document and options (0.98): the sitemap hook reads the same document for its images, its
 * robots and its canonical. Pass one memo to every call that should share the results.
 */
export function extractMemo() {
  const seen = new WeakMap()
  return (doc, opts) => {
    if (!doc || typeof doc !== 'object') return extract(doc, opts)
    let byOpts = seen.get(doc)
    if (!byOpts) seen.set(doc, (byOpts = new Map()))
    const key = JSON.stringify(opts)
    if (!byOpts.has(key)) byOpts.set(key, extract(doc, opts))
    return byOpts.get(key)
  }
}

const ROBOTS = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => Object.freeze({ noIndex: !!(n & 1), excludeFromSitemap: !!(n & 2), noImageIndex: !!(n & 4) }))

/**
 * What the sitemap rules read of a document (`robots`, `canonical`, `images`), kept between two sitemaps: `kept` is a Map
 * the caller holds, for one set of options (the SEO field, the default language and the fallbacks). A document is read
 * again when its `_rev` is another one. One with an item that shows or hides at a time is read again for every sitemap.
 */
export function keptExtract(kept) {
  const now = new Map() // the documents whose result depends on the time
  return (doc, opts) => {
    const lang = opts.locale ?? ''
    let e = now.get(doc._id) ?? kept.get(doc._id)
    if (e?.rev !== doc._rev) { e = { rev: doc._rev, by: {} }; kept.set(doc._id, e) }
    if (!e.by[lang]) {
      const x = extract(doc, { ...opts, text: false })
      e.by[lang] = { robots: ROBOTS[(x.robots.noIndex ? 1 : 0) + (x.robots.excludeFromSitemap ? 2 : 0) + (x.robots.noImageIndex ? 4 : 0)], canonical: x.canonical, images: x.images.map((i) => ({ ref: i.ref })) }
      if (x.timed) { kept.delete(doc._id); now.set(doc._id, e) }
    }
    return e.by[lang]
  }
}

/**
 * Why a sitemap entry is left out, or null when it stays. Reasons: `seo_off` (SEO does not apply to the type: the
 * applies-to list), `type_excluded` (sitemap.types[].exclude, or options.seo.sitemap: false in the schema), `noindex`,
 * `excluded` (excludeFromSitemap), `canonical_elsewhere`. `applies(type)` is the applies-to answer (absent: every
 * type); `codeRules` the schema's per-type sitemap rules (codeRulesOf()).
 */
export function exclusionReason(entry, doc, settings, i18n = {}, { applies, codeRules, extractOf = extract } = {}) {
  if (entry.type && applies && !applies(entry.type)) return 'seo_off'
  if (typeRule(settings, entry.type, codeRules)?.exclude === true) return 'type_excluded'
  if (!doc) return null
  // The canonical URL is per language (0.44, TES-421): `i18n` is `{ defaultLocale, fallbacks }` (extract()).
  const x = extractOf(doc, { seoField: settings.seoField, locale: entry.lang, defaultLocale: i18n.defaultLocale, fallbacks: i18n.fallbacks })
  if (x.robots.noIndex) return 'noindex'
  if (x.robots.excludeFromSitemap) return 'excluded'
  if (x.canonical && /^https?:\/\//.test(x.canonical) && stripSlash(x.canonical) !== stripSlash(entry.url)) return 'canonical_elsewhere'
  return null
}

/**
 * Apply the settings to core sitemap rows (`{ url, id, type, lang, alternates, lastModified, … }`).
 * `docs`: published documents by id; `assetUrls`: image asset id → URL; `noIndexUrls`: URLs of pages without a
 * document that are noindex (app routes in `seoSite.pages[]`, TES-359); `applies` and `codeRules` as in
 * exclusionReason(); `typeNoIndexUrls`: URLs whose content type the site defaults hide (reason `type_noindex`, not
 * `noindex`: links to a tag page are no mistake to warn about); `extractOf` an extractMemo() shared with the caller. Returns kept entries and the excluded ones.
 */
export function applySitemap(rows, { settings, docs = new Map(), assetUrls = new Map(), noIndexUrls = new Set(), typeNoIndexUrls = new Set(), i18n = {}, applies, codeRules, extractOf = extractMemo() }) {
  const excluded = []
  const kept = []
  for (const e of rows) {
    const doc = e.id ? docs.get(e.id) : null
    const reason = !e.id && noIndexUrls.has(e.url) ? 'noindex' : exclusionReason(e, doc, settings, i18n, { applies, codeRules, extractOf }) ?? (typeNoIndexUrls.has(e.url) ? 'type_noindex' : null)
    if (reason) { excluded.push({ url: e.url, id: e.id, type: e.type, lang: e.lang, reason }); continue }
    const rule = typeRule(settings, e.type, codeRules)
    const next = { ...e }
    if (doc?._updatedAt) next.lastModified = doc._updatedAt
    if (rule?.priority !== undefined) next.priority = rule.priority
    if (rule?.changefreq) next.changeFrequency = rule.changefreq
    if (settings.sitemap.images && doc && !extractOf(doc, { seoField: settings.seoField }).robots.noImageIndex) {
      const urls = [...new Set(extractOf(doc, { seoField: settings.seoField, locale: e.lang }).images.map((i) => assetUrls.get(i.ref)).filter(Boolean))]
      if (urls.length) next.images = urls.slice(0, 1000)
    }
    kept.push(next)
  }
  // hreflang alternates must not point at pages that are not in the sitemap.
  const gone = new Set(excluded.map((x) => x.url))
  if (gone.size) {
    for (const e of kept) {
      const langs = Object.fromEntries(Object.entries(e.alternates?.languages ?? {}).filter(([, u]) => !gone.has(u)))
      if (langs['x-default'] && Object.keys(langs).length === 1) delete langs['x-default']
      e.alternates = { languages: langs }
    }
  }
  return { entries: kept, excluded, pageSize: settings.sitemap.pageSize, servedFrom: settings.sitemap.servedFrom ?? 'website' }
}

/**
 * The public URL of a site's sitemap (0.98): `<site URL>/sitemap.xml` when the website serves it, Separe's route
 * (`cmsUrl`) when Separe serves it (sitemaps.org cross-submit) or the site has no URL. The core resolves it the same way.
 */
export function sitemapUrlOf(settings, { siteUrl, cmsUrl }) {
  return (settings.sitemap.servedFrom ?? 'website') === 'website' && siteUrl ? `${stripSlash(siteUrl)}/sitemap.xml` : cmsUrl
}

/**
 * Sitemap URL(s) for robots.txt: the settings' explicit URLs, else each site origin's sitemap (sitemapUrlOf(): on the
 * website, or Separe's `cmsUrl` when Separe serves it).
 */
export function sitemapUrlsFor(settings, origins, { cmsUrl } = {}) {
  if (settings.robots.sitemapUrls.length) return settings.robots.sitemapUrls
  if ((settings.sitemap.servedFrom ?? 'website') === 'separe' && cmsUrl) return [cmsUrl]
  return [...new Set(origins.filter(Boolean).map((o) => `${stripSlash(o)}/sitemap.xml`))]
}

// ------------------------------------------------------------------ the Google News sitemap (TES-558)

/** Google's limits: articles of the last two days, at most 1,000 per news sitemap. */
export const NEWS_WINDOW_MS = 2 * 86_400_000
export const NEWS_LIMIT = 1000
export const NEWS_NS = 'http://www.google.com/schemas/sitemap-news/0.9'

/**
 * A language tag as `<news:language>`: the ISO 639 code (two or three letters), except Chinese, which Google wants as
 * `zh-cn` (Simplified) or `zh-tw` (Traditional). '' when the tag has no language.
 */
export function newsLanguage(tag) {
  const parts = String(tag ?? '').toLowerCase().split(/[-_]/).filter(Boolean)
  const lang = parts[0] ?? ''
  if (!/^[a-z]{2,3}$/.test(lang)) return ''
  if (lang === 'zh') return parts.some((p) => ['hant', 'tw', 'hk', 'mo'].includes(p)) ? 'zh-tw' : 'zh-cn'
  return lang
}

/** The published date of a document: its `options.dates.published` field (`field`), else `publishedAt`. */
export function publishedOf(doc, field, locale) {
  const raw = (v) => (v && typeof v === 'object' && !Array.isArray(v) && locale ? v[locale] : v)
  const v = [raw(field ? doc?.[field] : undefined), raw(doc?.publishedAt)].find((x) => typeof x === 'string' && Number.isFinite(Date.parse(x)))
  return v ?? null
}

/**
 * The entries of a news sitemap: rows of the news types (`types`) whose publication date lies in the last two days
 * (none in the future), newest first, at most 1,000. `rows` are the sitemap rows after the SEO rules (noindex,
 * excluded and canonical-elsewhere pages are already out); `docs` the published documents by id; `info(row, doc)`
 * gives `{ title, published }` or null. Each entry is `{ url, id, type, lang, language, title, publicationDate }`.
 */
export function newsEntries(rows, { types, docs, info, now = Date.now() }) {
  const from = now - NEWS_WINDOW_MS
  const out = []
  for (const r of rows) {
    if (!r.id || !types.includes(r.type)) continue
    const doc = docs.get(r.id)
    const i = doc ? info(r, doc) : null
    const at = i?.published ? Date.parse(i.published) : NaN
    if (!i?.title || !Number.isFinite(at) || at < from || at > now) continue
    out.push({ url: r.url, id: r.id, type: r.type, lang: r.lang ?? null, language: newsLanguage(r.tag ?? r.lang), title: i.title, publicationDate: i.published })
  }
  return out.sort((a, b) => Date.parse(b.publicationDate) - Date.parse(a.publicationDate)).slice(0, NEWS_LIMIT)
}

/**
 * The news sitemap URLs for robots.txt (TES-558): none without news types or when the settings list the sitemap URLs
 * themselves; else `<site URL>/news-sitemap.xml` per origin, or Separe's route (`cmsUrl`) when Separe serves the sitemap.
 */
export function newsSitemapUrlsFor(settings, origins, { cmsUrl } = {}) {
  if (!settings.news?.types?.length || settings.robots.sitemapUrls.length) return []
  if ((settings.sitemap.servedFrom ?? 'website') === 'separe' && cmsUrl) return [cmsUrl]
  return [...new Set(origins.filter(Boolean).map((o) => `${stripSlash(o)}/news-sitemap.xml`))]
}

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** The news sitemap XML: one `<url>` with one `<news:news>` per entry (`publication`: the name per entry's language). */
export function newsSitemapXml(entries, publication) {
  const urls = entries.map((e) => [
    '  <url>', `    <loc>${xmlEscape(e.url)}</loc>`, '    <news:news>', '      <news:publication>',
    `        <news:name>${xmlEscape(publication(e))}</news:name>`, `        <news:language>${xmlEscape(e.language)}</news:language>`, '      </news:publication>',
    `      <news:publication_date>${xmlEscape(e.publicationDate)}</news:publication_date>`, `      <news:title>${xmlEscape(e.title)}</news:title>`,
    '    </news:news>', '  </url>',
  ].join('\n'))
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="${NEWS_NS}">\n${urls.join('\n')}${urls.length ? '\n' : ''}</urlset>\n`
}

/** robots rules in Next's `MetadataRoute.Robots` shape. `blockAll` (staging sites) disallows everything. */
export function robotsFor(settings, { sitemapUrls = [], host } = {}) {
  const rb = settings.robots
  const base = rb.blockAll ? { userAgent: '*', disallow: '/' } : { userAgent: '*', allow: '/', ...(rb.disallow.length ? { disallow: rb.disallow } : {}) }
  const extra = rb.blockAll ? [] : rb.rules.map((r) => ({
    userAgent: r.userAgent || '*',
    ...(Array.isArray(r.allow) && r.allow.length ? { allow: r.allow } : {}),
    ...(Array.isArray(r.disallow) && r.disallow.length ? { disallow: r.disallow } : {}),
    ...(typeof r.crawlDelay === 'number' ? { crawlDelay: r.crawlDelay } : {}),
  }))
  return { rules: [base, ...extra], ...(sitemapUrls.length && !rb.blockAll ? { sitemap: sitemapUrls } : {}), ...(host ? { host } : {}) }
}

/**
 * Merge more robots rules into the site's own: the AI crawler groups (training vs search bots) come after the `*` group;
 * a group for the same user agents is kept once (the site's own wins); the sitemap and host stay the site's. Crawlers pick the most specific group, so the order does not change what each bot may fetch.
 */
export function composeRobots(base, ...others) {
  const key = (r) => [].concat(r.userAgent ?? '*').map((u) => String(u).toLowerCase()).sort().join(',')
  const seen = new Set(base.rules.map(key))
  const rules = [...base.rules]
  for (const o of others) for (const r of o?.rules ?? []) { if (!seen.has(key(r))) { seen.add(key(r)); rules.push(r) } }
  return { ...base, rules }
}

/** robots.txt text from robotsFor() output. */
export function robotsTxt(robots) {
  const lines = []
  const many = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v])
  for (const r of robots.rules) {
    for (const ua of many(r.userAgent)) lines.push(`User-agent: ${ua}`)
    for (const a of many(r.allow)) lines.push(`Allow: ${a}`)
    for (const d of many(r.disallow)) lines.push(`Disallow: ${d}`)
    if (r.crawlDelay !== undefined) lines.push(`Crawl-delay: ${r.crawlDelay}`)
    lines.push('')
  }
  for (const s of many(robots.sitemap)) lines.push(`Sitemap: ${s}`)
  if (robots.host) lines.push(`Host: ${robots.host}`)
  return lines.join('\n').trimEnd() + '\n'
}
