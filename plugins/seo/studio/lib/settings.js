// SEO plugin options: defaults, per-site overrides and the checks the options schema cannot express. The options
// schema itself is the manifest's `options` (validated by the server on every save); this module adds cross-field
// rules. Options are technical and admin-only (TES-354): editorial site defaults (site name, title template,
// description, share image, X handle) live in the `seoSite` object of the project's site settings (./site.js).

export const DEFAULTS = Object.freeze({
  seoField: 'seo',
  titleWidthPx: 580,
  descriptionMin: 120,
  descriptionMax: 156,
  readability: 'auto',
  keyphrase: true,
  externalNofollow: false,
  externalLinks: false,
  scoreThreshold: 50,
  minWords: 300,
})

import { CHANGEFREQ, appliesOption, codeSitemap } from './applies.js'

export { CHANGEFREQ }
export const SITEMAP_DEFAULTS = Object.freeze({ images: true, pageSize: 10_000, types: [], servedFrom: 'website' })
/**
 * 0.98: who serves a site's sitemap. `website` (default): the website at `<site URL>/sitemap.xml`
 * (rendered with the SDK, or a rewrite to Separe); `separe`: Separe's own route (sitemaps.org cross-submit).
 */
export const SERVED_FROM = ['website', 'separe']
/**
 * JSON-LD presets of the `seoJsonLd` type. Article (with author Person and publisher Organization), FAQPage and HowTo
 * belong to the AI visibility part (geoEntity, geoFaq, geoHowTo; GET /plugins/seo/:pid/jsonld), so they are not repeated here.
 * JobPosting, RealEstateListing and RealEstateAgent (TES-589) are the vertical presets of the Careers and Real estate guides;
 * NewsArticle, LiveBlogPosting and ProductGroup (TES-558) those of news sites and shops (they replace the AI visibility part's Article).
 */
export const JSONLD_PRESETS = ['WebPage', 'Product', 'ProductGroup', 'LocalBusiness', 'Event', 'BreadcrumbList', 'NewsArticle', 'LiveBlogPosting', 'JobPosting', 'RealEstateListing', 'RealEstateAgent', 'Custom']
/** TES-558: a CSS class selector of a paywalled section (Google reads class selectors only). */
export const CLASS_SELECTOR = /^\.[A-Za-z_-][A-Za-z0-9_-]*$/
/** TES-558: the paywalled-section classes of the `paywallSelector` setting (comma-separated), the valid ones. */
export const paywallSelectorsOf = (v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter((x) => CLASS_SELECTOR.test(x)) : [])
/** Options removed in 0.31 (TES-354): their values belong in `seoSite` on the site settings singleton. */
export const REMOVED_OPTIONS = { siteName: 'siteName', titleTemplate: 'titleTemplate', defaultDescription: 'description', defaultOgImage: 'image', twitterSite: 'xHandle' }
/**
 * Removed options: the type lists of each feature became one "Applies to" list (`appliesTo: { on, off }`, ./applies.js)
 * that every SEO feature reads; which types the sitemap lists is `permalinks.<type>.sitemap.include` in the project's `i18n`.
 */
export const REMOVED_TYPE_LISTS = {
  types: 'appliesTo.on lists the types without a URL that get SEO; types with a URL get it by default',
  excludeTypes: 'appliesTo.off lists the types that get no SEO (the panel, the audit and the sitemap alike)',
  'sitemap.includeTypes': 'the sitemap lists the types SEO applies to (appliesTo)',
  'sitemap.excludeTypes': 'appliesTo.off (no SEO at all) or the project setting i18n.permalinks.<type>.sitemap.include: false (SEO, but not in the sitemap)',
  panelTypes: 'the AI readiness panel shows on the types SEO applies to (appliesTo)', // TES-958
}
/** Search engine verification codes (admin-only, per site): option key → meta tag name. */
export const VERIFICATION = { google: 'google-site-verification', bing: 'msvalidate.01', yandex: 'yandex-verification', pinterest: 'p:domain_verify', facebook: 'facebook-domain-verification' }

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [])

/**
 * Effective settings for one site: defaults ← project options ← the site's per-site values (the core `sites` option
 * of the perSite fields `robots`, `verification` and `sitemap`; TES-327). A site's sitemap settings merge key by key
 * (mergeSitemap()); its robots add to the project's.
 */
export function resolveSettings(options = {}, site) {
  const o = isObj(options) ? options : {}
  const override = site ? (Array.isArray(o.sites) ? o.sites : []).find((s) => isObj(s) && s.site === site) : undefined
  const sm = isObj(o.sitemap) ? o.sitemap : {}
  const rb = isObj(o.robots) ? o.robots : {}
  const srb = isObj(override?.robots) ? override.robots : {} // a site's robots add to the project's (blockAll and sitemap URLs replace)
  const vf = { ...(isObj(o.verification) ? o.verification : {}), ...Object.fromEntries(Object.entries(isObj(override?.verification) ? override.verification : {}).filter(([, v]) => typeof v === 'string' && v.trim())) }
  const st = isObj(o.settingsType) && typeof o.settingsType.type === 'string' && o.settingsType.type ? { type: o.settingsType.type, field: typeof o.settingsType.field === 'string' && o.settingsType.field ? o.settingsType.field : null } : null
  return {
    ...DEFAULTS,
    ...Object.fromEntries(Object.entries(o).filter(([k, v]) => k in DEFAULTS && v !== undefined && v !== null && v !== '')),
    verification: Object.fromEntries(Object.keys(VERIFICATION).filter((k) => typeof vf[k] === 'string' && vf[k].trim()).map((k) => [k, vf[k].trim()])),
    settingsType: st,
    appliesTo: appliesOption(o),
    sitemap: sitemapOf(mergeSitemap(sm, override?.sitemap)),
    news: newsOf(o.news, override?.news), // TES-558: the Google News sitemap
    paywallSelectors: paywallSelectorsOf(o.paywallSelector), // TES-558: paywalled-content markup
    robots: {
      blockAll: !!(srb.blockAll ?? rb.blockAll),
      disallow: [...list(rb.disallow), ...list(srb.disallow)],
      rules: [...(Array.isArray(rb.rules) ? rb.rules : []), ...(Array.isArray(srb.rules) ? srb.rules : [])].filter(isObj),
      sitemapUrls: list(srb.sitemapUrls).length ? list(srb.sitemapUrls) : list(rb.sitemapUrls),
    },
  }
}

/**
 * TES-558: the Google News sitemap settings in effect: `types` (the document types it lists; none: no news sitemap)
 * and `publicationName` (empty: the site name). A site's own values win key by key.
 */
export function newsOf(base, override) {
  const b = isObj(base) ? base : {}
  const o = isObj(override) ? override : {}
  const types = list(o.types).length ? list(o.types) : list(b.types)
  const name = [o.publicationName, b.publicationName].find((v) => typeof v === 'string' && v.trim())
  return { types: [...new Set(types)], publicationName: name ? name.trim() : '' }
}

const typeRules = (v) => (Array.isArray(v) ? v : []).filter((t) => isObj(t) && typeof t.type === 'string' && t.type)
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''))

/**
 * A site's sitemap settings over the project's: the site's `images` and `pageSize` win when set,
 * and the per-type rules merge by type, key by key (a site's `exclude: false` lists a type the project leaves out).
 * Both arguments are raw option values (`{ types?, images?, pageSize? }`); the result is a raw value too.
 */
export function mergeSitemap(base, override) {
  const b = isObj(base) ? base : {}
  if (!isObj(override)) return { ...b }
  const o = defined(override)
  const types = typeRules(b.types).map((t) => ({ ...t }))
  for (const t of typeRules(o.types)) {
    const i = types.findIndex((x) => x.type === t.type)
    if (i >= 0) types[i] = { ...types[i], ...defined(t) }
    else types.push(defined(t))
  }
  const { types: _t, ...rest } = o
  return { ...b, ...rest, ...(types.length ? { types } : {}) }
}

/** The sitemap settings in effect from a raw value: images on unless false, the page size, the per-type rules, who serves it. */
export function sitemapOf(sm = {}) {
  const v = isObj(sm) ? sm : {}
  return {
    images: v.images !== false,
    pageSize: Number.isInteger(v.pageSize) ? v.pageSize : SITEMAP_DEFAULTS.pageSize,
    types: typeRules(v.types),
    servedFrom: v.servedFrom === 'separe' ? 'separe' : 'website',
  }
}

/**
 * What a site changes in the sitemap settings (`sites[].sitemap`), key by key: `images`, `pageSize` and, per type,
 * `exclude`, `priority` and `changefreq`. Empty when the site uses the project's settings.
 */
export function sitemapOverrides(options = {}, site) {
  const o = isObj(options) ? options : {}
  const entry = site ? (Array.isArray(o.sites) ? o.sites : []).find((s) => isObj(s) && s.site === site) : undefined
  const sm = isObj(entry?.sitemap) ? entry.sitemap : {}
  const out = []
  for (const k of ['images', 'pageSize', 'servedFrom']) if (sm[k] !== undefined && sm[k] !== null && sm[k] !== '') out.push(k)
  for (const t of typeRules(sm.types)) for (const k of ['exclude', 'priority', 'changefreq']) if (t[k] !== undefined && t[k] !== null && t[k] !== '') out.push(`types.${t.type}.${k}`)
  return out
}

/**
 * Rules the options schema cannot express. Returns `[{ path, message }]` (empty when fine). The server logs them for
 * instance options and the SEO tool page and `seo_settings_check` show them for project options.
 */
export function checkOptions(options = {}) {
  const issues = []
  const o = isObj(options) ? options : {}
  const add = (path, message, code = 'invalid_option') => issues.push({ path, message, code })
  for (const [k, to] of Object.entries(REMOVED_OPTIONS)) {
    if (o[k] !== undefined && o[k] !== null && o[k] !== '') add(k, `"${k}" is no longer a plugin option: set "${to}" in the seoSite field of the site settings (removed in 0.31)`, 'removed_option')
    ;(Array.isArray(o.sites) ? o.sites : []).forEach((x, i) => { if (isObj(x) && x[k] !== undefined && x[k] !== null && x[k] !== '') add(`sites[${i}].${k}`, `"${k}" is no longer a per-site option: set "${to}" in that site's settings document`, 'removed_option') })
  }
  if (isObj(o.settingsType) && (typeof o.settingsType.type !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.settingsType.type))) add('settingsType.type', 'The settings type is a document type name such as "siteSettings"')
  if (isObj(o.settingsType) && o.settingsType.field !== undefined && o.settingsType.field !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(o.settingsType.field))) add('settingsType.field', 'The field is a top-level field name such as "seo"')
  if (o.seoField !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(o.seoField))) add('seoField', 'The SEO field is a field name such as "seo"')
  const sm = isObj(o.sitemap) ? o.sitemap : {}
  for (const [k, to] of Object.entries(REMOVED_TYPE_LISTS)) {
    const v = k.startsWith('sitemap.') ? sm[k.slice(8)] : o[k]
    if (list(v).length) add(k, `"${k}" is not read any more: ${to}`, 'removed_option')
  }
  const a = appliesOption(o)
  const both = a.on.filter((t) => a.off.includes(t))
  if (both.length) add('appliesTo.off', `Types both turned on and off: ${both.join(', ')}`)
  const checkSitemap = (v, at) => {
    if (v.pageSize !== undefined && v.pageSize !== null && (!Number.isInteger(v.pageSize) || v.pageSize < 100 || v.pageSize > 50_000)) add(`${at}.pageSize`, 'Page size is a whole number from 100 to 50000 (the sitemaps.org limit)')
    if (v.servedFrom !== undefined && v.servedFrom !== null && v.servedFrom !== '' && !SERVED_FROM.includes(v.servedFrom)) add(`${at}.servedFrom`, 'servedFrom is "website" (the website serves /sitemap.xml) or "separe" (Separe serves it: cross-submit)')
    const seen = new Set()
    ;(Array.isArray(v.types) ? v.types : []).forEach((t, i) => {
      if (!isObj(t) || typeof t.type !== 'string' || !t.type) return add(`${at}.types[${i}].type`, 'Each rule names a document type')
      if (seen.has(t.type)) add(`${at}.types[${i}].type`, `"${t.type}" has two rules; keep one`)
      seen.add(t.type)
      if (t.priority !== undefined && t.priority !== null && (typeof t.priority !== 'number' || t.priority < 0 || t.priority > 1)) add(`${at}.types[${i}].priority`, 'Priority is a number from 0 to 1')
      if (t.changefreq !== undefined && t.changefreq !== null && !CHANGEFREQ.includes(t.changefreq)) add(`${at}.types[${i}].changefreq`, `changefreq is one of ${CHANGEFREQ.join(', ')}`)
    })
  }
  checkSitemap(sm, 'sitemap')
  if (o.paywallSelector !== undefined && o.paywallSelector !== null && o.paywallSelector !== '') {
    const bad = String(o.paywallSelector).split(',').map((x) => x.trim()).filter((x) => !CLASS_SELECTOR.test(x))
    if (bad.length) add('paywallSelector', `Use class selectors such as ".paywall", separated by commas (Google reads class selectors only): ${bad.map((x) => `"${x}"`).join(', ')}`)
  }
  const checkNews = (v, at) => {
    if (!isObj(v)) return
    if (v.types !== undefined && v.types !== null && !Array.isArray(v.types)) add(`${at}.types`, 'types is a list of document type names, e.g. ["post"]')
    if (v.publicationName !== undefined && v.publicationName !== null && typeof v.publicationName !== 'string') add(`${at}.publicationName`, 'The publication name is a text')
  }
  checkNews(o.news, 'news')
  ;(Array.isArray(o.sites) ? o.sites : []).forEach((s, i) => checkNews(s?.news, `sites[${i}].news`))
  const rb = isObj(o.robots) ? o.robots : {}
  list(rb.disallow).forEach((p, i) => { if (!p.startsWith('/')) add(`robots.disallow[${i}]`, 'A robots path starts with "/", e.g. "/search"') })
  list(rb.sitemapUrls).forEach((u, i) => { if (!/^https?:\/\//.test(u)) add(`robots.sitemapUrls[${i}]`, 'Use an absolute URL') })
  // Site ids and duplicates of the per-site values are checked by the server (core `sites` option, TES-327).
  ;(Array.isArray(o.sites) ? o.sites : []).forEach((s, i) => {
    if (isObj(s?.robots)) list(s.robots.disallow).forEach((p, j) => { if (!p.startsWith('/')) add(`sites[${i}].robots.disallow[${j}]`, 'A robots path starts with "/", e.g. "/search"') })
    if (isObj(s?.sitemap)) checkSitemap(s.sitemap, `sites[${i}].sitemap`)
  })
  return issues
}

/**
 * TES-558: what a write of the structured-data settings refuses (the plugin's checkOptions hook, on every write path):
 * a paywalled-section value that is not class selectors, and news types that are private (never public, so never in
 * a news sitemap). `types`: the schema's types. Unknown types are only reported by seo_settings_check.
 */
export function structuredDataIssues({ options, types } = {}) {
  const o = isObj(options) ? options : {}
  const out = checkOptions({ paywallSelector: o.paywallSelector, news: o.news, sites: (Array.isArray(o.sites) ? o.sites : []).map((s) => ({ news: s?.news })) })
    .map(({ path, message }) => ({ path, message, hint: path === 'paywallSelector' ? 'e.g. ".paywall" or ".paywall, .members-only"' : undefined }))
  const priv = new Set((Array.isArray(types) ? types : []).filter((t) => isObj(t) && t.visibility === 'private').map((t) => t.name))
  const check = (news, at) => (isObj(news) && Array.isArray(news.types) ? news.types : []).forEach((t, i) => {
    if (priv.has(t)) out.push({ path: `${at}.types[${i}]`, message: `"${t}" is a private type: its documents are never public, so never in a news sitemap`, hint: 'Remove it from the news types' })
  })
  check(o.news, 'news')
  ;(Array.isArray(o.sites) ? o.sites : []).forEach((s, i) => check(s?.news, `sites[${i}].news`))
  return out
}

/**
 * Per-type sitemap rule (`exclude`, `priority`, `changefreq`), or null. The type's `options.seo.sitemap` in the schema
 * (`codeRules`: type name → codeSitemap()) wins over the setting, key by key; `source` says which one set it.
 */
export function typeRule(settings, type, codeRules) {
  const own = settings.sitemap.types.find((t) => t.type === type) ?? null
  const code = codeRules?.get?.(type)
  if (code === false) return { ...(own ?? {}), type, exclude: true, source: 'code' }
  if (code && Object.keys(code).length) return { ...(own ?? {}), ...code, type, source: 'code' }
  return own ? { ...own, source: 'settings' } : null
}

/** The `options.seo.sitemap` rules of a schema's types: type name → false or `{ priority, changefreq }`. */
export function codeRulesOf(types) {
  const out = new Map()
  for (const t of Array.isArray(types) ? types : []) { const r = codeSitemap(t); if (r !== null) out.set(t.name, r) }
  return out
}
