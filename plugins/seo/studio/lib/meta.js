// Resolved page metadata: what a website puts in <head>. One resolver for every route kind (TES-354), shared by the
// HTTP route, the MCP tools, the analysis, the Studio previews and the Next.js helper (../../next.js turns the result
// into Next's Metadata). Every value comes with its source: the level of the cascade it was taken from.
//
//   resolvePage({ kind, isHome, doc, type, site, settings, locale, tag, url, canonical, alternates, xDefault, assets, featuredImage, … })
//     → { title, description, canonical, robots, openGraph, twitter, alternates, jsonLd, sources }
//
// The cascade: the document's `seo` field and own fields → the per-type
// defaults of `seoSite.types[]` → the site defaults (`seoSite` in the project's site settings) → built-in defaults.
// App routes (TES-359) take their own entry of `seoSite.pages[]` first, then the route name through the template.
// An editor's meta title is absolute. The homepage never gets a type template: `{siteName} – {tagline}`. The site
// description is a fallback on the homepage, `root` and app pages and in social cards only.
import { extract, isImage, textPath } from './extract.js'
import { blockText, clampWords, isBlock, isPortableText, localized } from './text.js'
import { EMPTY_SITE, HOME_TEMPLATE, applyTemplate, pageOf } from './site.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const MAIN_IMAGES = ['mainImage', 'image', 'cover', 'heroImage', 'featuredImage']
const ARTICLE = /post|article|news|blog/i

/**
 * 0.43 (TES-413): the featured image field of a document type (`featuredImage` on the type; the expanded schema carries
 * `{ field }`), or null. Self-contained: the plugin reads the schema the core hands it (ctx.schema, the Studio's typeDef).
 */
export function featuredImageField(typeDef) {
  const o = typeDef?.featuredImage
  if (!o || typeDef?.type !== 'document') return null
  const name = o === true ? 'featuredImage' : typeof o === 'string' ? o : isObj(o) ? (o.field || 'featuredImage') : null
  return (typeDef.fields ?? []).some((f) => f?.name === name && f.type === 'image' && !f.localized) ? name : null
}

/**
 * TES-567: the corrections log field of a document type (`options.corrections`; the expanded schema carries
 * `{ field }`), or null.
 */
export function correctionsField(typeDef) {
  const o = typeDef?.type === 'document' && isObj(typeDef.options) ? typeDef.options.corrections : undefined
  const name = o === true ? 'corrections' : isObj(o) ? (o.field || 'corrections') : null
  return name && (typeDef.fields ?? []).some((f) => f?.name === name && f.type === 'array') ? name : null
}

/**
 * TES-567: the Article's corrections log. Each item of kind "correction" becomes a schema.org CorrectionComment
 * (`text`, `datePublished`) in `correction`, newest first. When the type keeps no updated date of its own
 * (`options.dates.updated`), `dateModified` is the latest correction or update. Other nodes, and articles of types
 * without a log, are left as they are.
 */
export function withCorrections(nodes, typeDef, doc, articleTypes) {
  const field = correctionsField(typeDef)
  const log = field && Array.isArray(doc?.[field]) ? doc[field].filter((c) => isObj(c) && typeof c.date === 'string' && Number.isFinite(Date.parse(c.date)) && typeof c.text === 'string' && c.text.trim()) : []
  if (!log.length) return nodes
  const newest = [...log].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  const correction = newest.filter((c) => c.kind === 'correction').map((c) => ({ '@type': 'CorrectionComment', text: c.text.trim(), datePublished: c.date }))
  const latest = newest.find((c) => c.kind === 'correction' || c.kind === 'update')?.date
  const ownUpdated = isObj(typeDef.options?.dates) && typeof typeDef.options.dates.updated === 'string'
  return nodes.map((n) => (isObj(n) && articleTypes.has(n['@type']) ? {
    ...n, ...(correction.length && n.correction === undefined ? { correction } : {}), ...(latest && !ownUpdated ? { dateModified: latest } : {}),
  } : n))
}

/**
 * 0.44 (TES-424): the primary item field of a document type: the built-in reference field an array with
 * `options.primary` adds (the expanded schema carries `options.primary: { field }`), e.g. `primaryCategory`. The first
 * such array wins. Null without one.
 */
export function primaryField(typeDef) {
  if (typeDef?.type !== 'document') return null
  for (const f of typeDef.fields ?? []) {
    const o = f?.type === 'array' ? f.options?.primary : undefined
    if (isObj(o) && typeof o.field === 'string' && o.field) return o.field
  }
  return null
}

/** Image refs a document's metadata needs (share images and JSON-LD images), for one asset lookup. */
export function imageRefs(doc, seoField = 'seo', featured = null) {
  const x = extract(doc, { seoField })
  return [...new Set(x.images.filter((i) => i.inSeo || i.path === featured || MAIN_IMAGES.includes(i.path)).map((i) => i.ref))]
}

/** `{ url, width, height, alt }` of an image value from the resolved assets, or null. */
export function imageOf(value, assets, locale) {
  if (!isImage(value)) return null
  const a = assets?.[value.asset._ref ?? value.asset._id]
  if (!a?.url) return null
  const alt = localized(value.alt, locale)
  const own = typeof alt === 'string' && alt.trim() ? alt.trim() : ''
  return { url: a.url, ...(a.width ? { width: a.width, height: a.height } : {}), ...(own || a.alt ? { alt: own || a.alt } : {}) }
}

/**
 * The territory of a bare language tag ("en") in og:locale: where the language is mainly at home. Languages spoken in
 * several countries without a clear first one (pt, zh, ar, sr…) are left out on purpose: a wrong territory is worse
 * than none. Set the region in the project's language tag (Settings › Languages & URLs, e.g. "pt-BR") for those.
 */
const OG_TERRITORY = {
  en: 'US', de: 'DE', fr: 'FR', es: 'ES', it: 'IT', nl: 'NL', pl: 'PL', cs: 'CZ', sk: 'SK', hu: 'HU', sv: 'SE', da: 'DK', nb: 'NO', nn: 'NO',
  fi: 'FI', et: 'EE', lv: 'LV', lt: 'LT', sl: 'SI', hr: 'HR', bg: 'BG', ro: 'RO', el: 'GR', tr: 'TR', uk: 'UA', ru: 'RU', ja: 'JP', ko: 'KR',
  he: 'IL', th: 'TH', vi: 'VN', id: 'ID', ca: 'ES', is: 'IS', ga: 'IE',
}

/**
 * A BCP 47 tag in Open Graph's language_TERRITORY form: "en-GB" → "en_GB", "zh-Hant-TW" → "zh_TW", a bare "en" →
 * "en_US" (OG_TERRITORY). '' when the territory is unknown: og:locale is then left out rather than guessed.
 */
export function ogLocale(tag) {
  const parts = String(tag ?? '').split(/[-_]/).filter(Boolean)
  const lang = parts[0]?.toLowerCase() ?? ''
  if (!/^[a-z]{2,3}$/.test(lang)) return ''
  const region = parts.slice(1).find((p) => /^[a-z]{2}$/i.test(p))
  if (region) return `${lang}_${region.toUpperCase()}`
  return OG_TERRITORY[lang] ? `${lang}_${OG_TERRITORY[lang]}` : ''
}
/** og:locale:alternate of the other language tags (those with a known territory). */
export const ogLocales = (tags) => tags.map(ogLocale).filter(Boolean)

const src = (level, field, extra = {}) => ({ level, field, ...extra })

/**
 * The title of a page, with its source. `x` is extract(doc) (null without a document). Shared by the analysis, so the
 * score and the website cannot disagree.
 */
export function titleFor({ kind = 'document', isHome = false, x = null, type = null, site = EMPTY_SITE, typeTitle = '', routeName = '', page = null }) {
  const vars = { siteName: site.siteName, sep: site.separator, tagline: site.tagline }
  const siteSrc = site.siteNameFrom === 'settings' ? src('settings', 'siteName') : src('site', 'siteName')
  if (x?.metaTitle) return { text: x.metaTitle, source: src('document', textPath(x, 'metaTitle')) }
  if (isHome || kind === 'root') {
    if (site.siteName) {
      const level = site.siteNameFrom === 'site' || (site.tagline && site.taglineFrom === 'site') ? 'site' : 'settings'
      return { text: applyTemplate(HOME_TEMPLATE, vars), source: site.tagline ? src(level, 'siteName+tagline') : siteSrc }
    }
    if (x?.title.value) return { text: x.title.value, source: src('document', x.title.path) }
    return { text: '', source: null }
  }
  const t = site.types?.[type ?? x?.type]
  const viaSite = site.titleTemplateFrom === 'site' ? src('site', 'titleTemplate') : src('builtin', 'titleTemplate')
  if (kind === 'archive') {
    const name = t?.archiveTitle || typeTitle
    if (!name) return { text: site.siteName, source: site.siteName ? siteSrc : null }
    return { text: applyTemplate(site.titleTemplate, { ...vars, title: name }), source: { ...viaSite, from: t?.archiveTitle ? src('type', 'archiveTitle', { type }) : src('schema', 'title', { type }) } }
  }
  if (kind === 'app') {
    if (page?.title) return { text: page.title, source: src('page', 'title', { route: page.route }) }
    if (!routeName) return { text: site.siteName, source: site.siteName ? siteSrc : null }
    return { text: applyTemplate(site.titleTemplate, { ...vars, title: routeName }), source: { ...viaSite, from: src('route', 'route', page ? { route: page.route } : {}) } }
  }
  if (!x?.title.value) return { text: '', source: null }
  if (t?.titleTemplate) return { text: applyTemplate(t.titleTemplate, { ...vars, title: x.title.value }), source: src('type', 'titleTemplate', { type: x.type, from: src('document', x.title.path) }) }
  return { text: applyTemplate(site.titleTemplate, { ...vars, title: x.title.value }), source: { ...viaSite, from: src('document', x.title.path) } }
}

/** The meta description of a page, with its source (the site description only on the homepage, `root` and app pages). */
export function descriptionFor({ kind = 'document', isHome = false, x = null, type = null, site = EMPTY_SITE, max = 156, page = null }) {
  if (kind === 'app' && page?.description) return { text: page.description, source: src('page', 'description', { route: page.route }) }
  if (x?.metaDescription) return { text: x.metaDescription, source: src('document', textPath(x, 'metaDescription')) }
  if (kind === 'archive') {
    const d = site.types?.[type]?.archiveDescription
    return d ? { text: d, source: src('type', 'archiveDescription', { type }) } : { text: '', source: null }
  }
  if (x?.summary.value) return { text: x.summary.value, source: src('document', x.summary.path) }
  const home = isHome || kind === 'root' || kind === 'app'
  if (home && site.description) return { text: site.description, source: src('site', 'description') }
  if (x?.paragraphs[0]) return { text: clampWords(x.paragraphs[0].text, max), source: src('document', x.paragraphs[0].path) }
  return { text: '', source: null }
}

/** A human name for an app route key (`/contact-us` → "Contact us"). */
export function routeTitle(route) {
  const last = String(route ?? '').split('/').filter((p) => p && !/^[{[:]/.test(p)).pop() ?? ''
  const s = decodeURIComponent(last).replace(/[-_]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : ''
}

/**
 * Everything a page's <head> needs, with sources. Arguments:
 * - `kind` (`document` | `archive` | `root` | `app`), `isHome` (the route is a language root), `doc` (documents only),
 *   `type` (the document or archive type), `typeTitle`, `route` (the app route key), `path` and `paths` (an app
 *   page's language-relative and public paths: they find its `seoSite.pages[]` entry when no key matches);
 * - `site` (siteDefaults()), `settings` (resolveSettings(): `seoField`, `descriptionMax`);
 * - `locale` (language id for localized fields), `tag` (BCP 47, for og:locale), `url`, `canonical`, `alternates`
 *   (`{ [tag]: url }`, `x-default` included), `origin` (the site's origin, for `@id`s and WebSite.url);
 * - `assets` (image asset id → `{ url, width, height, alt }`);
 * - `sharePicture` (`(value, image, asset) => image`): an image the way networks get it (server/picture.js);
 * - `featuredImage` (0.43, TES-413): the document type's featured image field (featuredImageField(typeDef));
 * - `defaultLocale`, `fallbacks` (`{ cs: ['sk'] }`) and `perLanguage` (0.44, TES-421): how the per-language SEO texts
 *   are read (extract()).
 */
export function resolvePage(o = {}) {
  const { kind = 'document', isHome = false, doc = null, settings = {}, site = EMPTY_SITE, locale = 'en', assets = {}, alternates = {} } = o
  const seoField = settings.seoField ?? 'seo'
  // 0.44 (TES-421): the SEO texts in `locale` (and its `fallbacks`); a one-value text is the `defaultLocale`'s.
  const x = doc ? extract(doc, { seoField, locale, defaultLocale: o.defaultLocale, fallbacks: o.fallbacks, perLanguage: o.perLanguage, titleField: o.titleField }) : null
  const type = o.type ?? x?.type ?? null
  const typeDefaults = !isHome && type ? site.types?.[type] : undefined
  const sources = {}
  // TES-359: an app route's own entry in seoSite.pages[] (by its pathnames key, else by its path).
  const page = kind === 'app' ? pageOf(site, { route: o.route, path: o.path, paths: o.paths }) : null
  const t = titleFor({ kind, isHome, x, type, site, typeTitle: o.typeTitle, routeName: o.routeName ?? routeTitle(o.route ?? page?.route ?? o.path), page })
  sources.title = t.source
  const d = descriptionFor({ kind, isHome, x, type, site, max: settings.descriptionMax ?? 156, page })
  sources.description = d.source
  const seo = x?.seo ?? {}

  // canonical: the editor's (absolute; a relative one resolves against the site URL), else the resolver's.
  const base = o.origin || (o.url ? safeOrigin(o.url) : '')
  let canonical = o.canonical ?? o.url ?? null
  sources.canonical = canonical ? src('route', 'canonical') : null
  if (x?.canonical) {
    const abs = /^https?:\/\//i.test(x.canonical) ? x.canonical : base ? `${base}${x.canonical.startsWith('/') ? '' : '/'}${x.canonical}` : null
    if (abs) { canonical = abs; sources.canonical = src('document', textPath(x, 'canonical')) }
  }

  // robots: the document's flags → per-type noindex → the site's defaults.
  const r = x?.robots ?? {}
  const typeNoIndex = kind === 'archive' ? site.types?.[type]?.noIndexArchive === true : kind === 'document' && typeDefaults?.noIndex === true
  const pageNoIndex = page?.noIndex === true
  const preview = r.maxImagePreview ?? site.robots?.maxImagePreview
  const snippet = r.maxSnippet ?? site.robots?.maxSnippet
  const robots = {
    index: !(r.noIndex || typeNoIndex || pageNoIndex), follow: !r.noFollow,
    ...(r.noArchive ? { noarchive: true } : {}), ...(r.noImageIndex ? { noimageindex: true } : {}),
    ...(snippet !== undefined ? { 'max-snippet': snippet } : {}), ...(preview ? { 'max-image-preview': preview } : {}),
  }
  sources.robots = r.noIndex || r.noFollow || r.maxImagePreview || r.maxSnippet !== undefined ? src('document', `${x.seoPath}.robots`)
    : typeNoIndex ? src('type', kind === 'archive' ? 'noIndexArchive' : 'noIndex', { type })
      : pageNoIndex ? src('page', 'noIndex', { route: page.route }) : src(site.found ? 'site' : 'builtin', 'robots')

  // Share images: the page's social image → its featured image (0.43, TES-413: `featuredImage`, the type's field name)
  // → a main image by name → the type's image → the site's image.
  let og = null, shared = null
  // `sharePicture` (the server's): the size and shape networks get; structured data names the image itself.
  const forNetworks = (value, i) => (i && o.sharePicture ? o.sharePicture(value, i, assets[value.asset._ref ?? value.asset._id]) : i)
  const pick = (value, source) => { if (og) return; const i = imageOf(value, assets, locale); if (i) { og = i; shared = forNetworks(value, i); sources.ogImage = source } }
  const featured = typeof o.featuredImage === 'string' && o.featuredImage ? o.featuredImage : null
  if (x) pick(seo.ogImage, src('document', `${x.seoPath}.ogImage`))
  if (doc && featured) pick(doc[featured], src('document', featured, { featured: true }))
  if (doc) for (const k of MAIN_IMAGES) if (k !== featured) pick(doc[k], src('document', k))
  if (kind === 'archive' || kind === 'document') pick(site.types?.[type]?.image && !isHome ? site.types[type].image : null, src('type', 'image', { type }))
  if (page) pick(page.image, src('page', 'image', { route: page.route }))
  pick(site.image, src('site', 'image'))
  sources.ogImage ??= null
  const twOwn = forNetworks(seo.twitterImage, imageOf(seo.twitterImage, assets, locale))
  const tw = twOwn ?? shared
  sources.twitterImage = twOwn ? src('document', `${x.seoPath}.twitterImage`) : sources.ogImage

  const ogTitleOwn = x?.ogTitle ?? ''
  const ogTitle = ogTitleOwn || t.text
  sources.ogTitle = ogTitleOwn ? src('document', textPath(x, 'ogTitle')) : t.source
  const ogDescOwn = x?.ogDescription ?? ''
  const ogDescription = ogDescOwn || d.text || site.description
  sources.ogDescription = ogDescOwn ? src('document', textPath(x, 'ogDescription')) : d.text ? d.source : site.description ? src('site', 'description') : null

  const home = isHome || kind === 'root'
  const ogType = home || kind !== 'document' ? 'website' : typeDefaults?.ogType || (ARTICLE.test(type ?? '') ? 'article' : 'website')
  sources.ogType = kind === 'document' && !home && typeDefaults?.ogType ? src('type', 'ogType', { type }) : src('builtin', 'ogType')
  const article = ogType === 'article'
  const tags = Object.keys(alternates).filter((k) => k !== 'x-default')
  const ownTag = o.tag || locale
  const card = seo.twitterCard === 'summary' || seo.twitterCard === 'summary_large_image' ? seo.twitterCard : tw ? 'summary_large_image' : 'summary'
  sources.twitterCard = seo.twitterCard ? src('document', `${x.seoPath}.twitterCard`) : src('builtin', 'twitterCard')
  sources.twitterSite = site.xHandle ? src('site', 'xHandle') : null
  sources.siteName = site.siteName ? (site.siteNameFrom === 'settings' ? src('settings', 'siteName') : src('site', 'siteName')) : null
  sources.locale = o.tag ? src('route', 'tag') : src('builtin', 'locale')

  const meta = {
    title: t.text, description: d.text, canonical,
    robots,
    alternates: { canonical, languages: alternates },
    openGraph: {
      title: ogTitle, description: ogDescription, ...(canonical ? { url: canonical } : {}), ...(site.siteName ? { siteName: site.siteName } : {}),
      type: ogType, ...(ogLocale(ownTag) ? { locale: ogLocale(ownTag) } : {}), ...(ogLocales(tags.filter((x2) => x2 !== ownTag)).length ? { alternateLocale: ogLocales(tags.filter((x2) => x2 !== ownTag)) } : {}),
      images: shared ? [shared] : [],
      ...(article && doc?.publishedAt ? { publishedTime: doc.publishedAt } : {}), ...(article && doc?._updatedAt ? { modifiedTime: doc._updatedAt } : {}),
      ...(article && o.section?.title ? { section: o.section.title } : {}), // 0.44 (TES-424): the primary category
    },
    twitter: {
      card, title: ogTitle, description: ogDescription, images: tw ? [tw.url] : [], ...(site.xHandle ? { site: site.xHandle } : {}),
    },
    jsonLd: [],
    sources,
    ...(page ? { page: { route: page.route, index: page.index } } : {}),
  }
  const origin = o.origin || (canonical ? safeOrigin(canonical) : '')
  meta.jsonLd = [
    ...(home ? siteJsonLd(site, { origin, assets, tag: ownTag, locale }) : []),
    ...(x ? jsonLdFor(doc, { site, meta, x, image: og, locale, origin, section: o.section, assets, tag: ownTag, authors: o.authors, dates: o.dates, paywallSelectors: settings.paywallSelectors }) : []),
  ]
  return meta
}

/**
 * 0.44 (TES-414): put a generated share card (Share images) into resolved metadata. Order: the document's
 * own seo.ogImage → the card → the featured image and the rest. With `prefer: "image"` on the type, any image of the
 * document itself (its featured image first) wins and only documents without one get the card. JSON-LD keeps the
 * real images. A page of the app keeps the image of its own entry in the site settings. `ogSource`, `twitterOwn` and `twitterCardOwn` come from resolvePage's sources (the source of og:image; whether
 * seo.twitterImage and seo.twitterCard are set).
 */
export function applyCard(meta, card, { ogSource = null, twitterOwn = false, twitterCardOwn = false } = {}) {
  if (!card?.url) return meta
  if (ogSource?.level === 'document' && /(^|\.)ogImage$/.test(String(ogSource.field))) return meta
  if (card.prefer === 'image' && ogSource?.level === 'document') return meta
  if (ogSource?.level === 'page') return meta // the picture somebody chose for this page of the app
  const image = { url: card.url, ...(card.width ? { width: card.width, height: card.height } : {}), ...(card.mimeType ? { type: card.mimeType } : {}), ...(card.alt ? { alt: card.alt } : {}) }
  const source = { level: 'plugin', field: 'og', plugin: 'seo', template: card.template, label: `Share images › ${card.template} template` }
  const out = { ...meta, openGraph: { ...meta.openGraph, images: [image] } }
  if (!twitterOwn) out.twitter = { ...meta.twitter, images: [card.url], ...(meta.twitter?.card === 'summary' && !twitterCardOwn ? { card: 'summary_large_image' } : {}) }
  if (meta.sources) out.sources = { ...meta.sources, ogImage: source, ...(twitterOwn ? {} : { twitterImage: source }) }
  return out
}

/** `@id`s of the site nodes: Google reads one WebSite per domain, so they hang off the origin, not the language root. */
export const siteIds = (origin) => ({ website: `${origin}/#website`, organization: `${origin}/#organization` })

/** The Organization or Person node of the site identity (with `@id`), or null without a site name. */
export function identityJsonLd(site, { origin = '', assets = {}, locale = 'en' } = {}) {
  if (!site?.siteName) return null
  const logo = imageOf(site.logo, assets, locale)
  const person = site.kind === 'person'
  return clean({
    '@type': person ? 'Person' : 'Organization', ...(origin ? { '@id': siteIds(origin).organization } : {}),
    name: site.siteName, alternateName: site.alternateName || undefined, ...(person ? {} : { legalName: site.legalName || undefined }),
    url: origin ? `${origin}/` : undefined, description: site.description || undefined,
    ...(logo ? (person ? { image: logo.url } : { logo: clean({ '@type': 'ImageObject', url: logo.url, width: logo.width, height: logo.height, caption: logo.alt }) }) : {}),
    sameAs: site.sameAs?.length ? site.sameAs : undefined, email: site.email || undefined, telephone: site.telephone || undefined,
    ...(person || !site.founder?.name ? {} : { founder: clean({ '@type': 'Person', name: site.founder.name, url: site.founder.url || undefined }) }),
  })
}

/** WebSite (site name for Google) and the identity, for the homepage of each language root. */
export function siteJsonLd(site, { origin = '', assets = {}, tag = 'en', locale = 'en' } = {}) {
  const who = identityJsonLd(site, { origin, assets, locale })
  if (!who) return []
  const ids = siteIds(origin)
  const website = clean({
    '@context': 'https://schema.org', '@type': 'WebSite', ...(origin ? { '@id': ids.website } : {}), name: site.siteName,
    alternateName: site.alternateName || undefined, url: origin ? `${origin}/` : undefined, description: site.description || undefined, inLanguage: tag,
    publisher: who['@id'] ? { '@id': who['@id'] } : undefined,
  })
  return [website, { '@context': 'https://schema.org', ...who }]
}

/**
 * schema.org objects for the document's `jsonLd` presets (most values come from the document by convention). Article,
 * FAQPage and HowTo come from the AI visibility part; WebSite and the Organization come with the homepage (siteJsonLd).
 */
export function jsonLdFor(doc, o) {
  const { x } = o
  const out = []
  for (const item of Array.isArray(x.seo.jsonLd) ? x.seo.jsonLd : []) {
    if (!isObj(item)) continue
    const node = presetJsonLd(item, { ...o, doc })
    if (node) out.push(node)
  }
  return withAiSource(out, doc?._ai)
}

/**
 * TES-560: schema.org's `digitalSourceType` (IPTC digital source types) on the page's CreativeWork nodes when an AI agent
 * wrote the document (`_ai.generated: "generated"`: TrainedAlgorithmicMediaDigitalSource) or changed it ("assisted":
 * CompositeWithTrainedAlgorithmicMediaDigitalSource), reviewed by a person or not: it says where the text came from,
 * the visible label is the website's (separe/ai-disclosure). Nodes that are not creative works (Product, Event,
 * BreadcrumbList, the publisher) and Custom JSON that sets its own value are left as they are.
 */
export const AI_SOURCE_TYPES = { generated: 'https://schema.org/TrainedAlgorithmicMediaDigitalSource', assisted: 'https://schema.org/CompositeWithTrainedAlgorithmicMediaDigitalSource' }
const CREATIVE_WORKS = new Set(['WebPage', 'Article', 'BlogPosting', 'NewsArticle', 'LiveBlogPosting', 'TechArticle', 'Report', 'ScholarlyArticle', 'FAQPage', 'HowTo', 'Recipe', 'CreativeWork'])
export function withAiSource(nodes, ai) {
  const type = isObj(ai) && typeof ai.writtenAt === 'string' ? AI_SOURCE_TYPES[ai.generated] : undefined
  if (!type) return nodes
  return nodes.map((n) => (isObj(n) && CREATIVE_WORKS.has(n['@type']) && n.digitalSourceType === undefined ? { ...n, digitalSourceType: type } : n))
}

/**
 * The schema.org object of one `seoJsonLd` item, or null (invalid Custom JSON, a BreadcrumbList without a canonical
 * URL). The item's own fields win; empty ones fall back to the document by convention: the title, the meta
 * description, the share image and, for the vertical presets (TES-589), the fields of the Careers and Real estate
 * guides (`datePosted`, `validThrough`, `employmentType`, `remote`, `salaryMin`, `salaryMax`, `salaryCurrency`,
 * `salaryUnit`, `externalId`; `price`, `currency`, `priceOnRequest`, `offer`, `status`, `propertyType`, `areaM2`,
 * `rooms`, `location`, `reference`; `address`, `city`, `country`, `phone`, `email`). The analysis builds the same
 * object to find what is missing (analyze.js), so the audit and the website cannot disagree. TES-558: NewsArticle and
 * LiveBlogPosting (dates through `o.dates`, authors from `o.authors`, `isAccessibleForFree` with the paywalled
 * sections of `o.paywallSelectors`, the updates of a live blog), ProductGroup (variants, `variesBy`) and the ratings
 * of Product and ProductGroup.
 */
export function presetJsonLd(item, o) {
  const { doc = null, site = EMPTY_SITE, meta, x, image = null, locale = 'en', origin, section = null, assets = {} } = o
  const preset = item.preset ?? 'WebPage'
  const name = str(localized(item.name, locale)) || x.title.value || meta.title
  const desc = str(localized(item.description, locale)) || meta.description
  const host = origin || (meta.canonical ? safeOrigin(meta.canonical) : undefined)
  const base = { '@context': 'https://schema.org' }
  const d = isObj(doc) ? doc : {}
  if (preset === 'Custom') {
    try { const j = JSON.parse(item.json ?? ''); if (isObj(j) || Array.isArray(j)) return j } catch { /* reported by the analysis */ }
    return null
  }
  if (preset === 'WebPage') {
    return clean({ ...base, '@type': 'WebPage', name, description: desc, url: meta.canonical ?? undefined, inLanguage: locale, dateModified: doc?._updatedAt,
      isPartOf: host && site.siteName ? { '@id': siteIds(host).website } : undefined })
  }
  if (preset === 'Product') {
    return clean({ ...base, '@type': 'Product', name, description: desc, image: image ? [image.url] : undefined, sku: item.sku, brand: item.brand ? { '@type': 'Brand', name: item.brand } : undefined,
      offers: item.price !== undefined ? clean({ '@type': 'Offer', price: String(item.price), priceCurrency: item.priceCurrency, availability: item.availability ? `https://schema.org/${item.availability}` : undefined, url: meta.canonical ?? undefined }) : undefined,
      ...ratingsJsonLd(item, d, locale) })
  }
  if (preset === 'ProductGroup') {
    // TES-558: Google's product variants markup: the group, what its variants differ in, and one Product per variant.
    const variants = variantsOf(item, d, locale)
    const varies = Array.isArray(item.variesBy) && item.variesBy.length ? item.variesBy.filter((v) => VARIES_BY.includes(v)) : VARIES_BY.filter((p) => variants.some((v) => v[p] !== undefined))
    const currency = text(first(item.priceCurrency, d.currency, d.priceCurrency), locale)
    return clean({
      ...base, '@type': 'ProductGroup', name, description: desc, url: meta.canonical ?? undefined, image: image ? [image.url] : undefined,
      brand: text(first(item.brand, d.brand), locale) ? { '@type': 'Brand', name: text(first(item.brand, d.brand), locale) } : undefined,
      productGroupID: text(first(item.productGroupID, d.productGroupID), locale),
      variesBy: varies.map((v) => `https://schema.org/${v}`),
      hasVariant: variants.map((v) => clean({
        '@type': 'Product', name: v.name, sku: v.sku, gtin: v.gtin, color: v.color, size: v.size, material: v.material, pattern: v.pattern, suggestedGender: v.suggestedGender,
        offers: v.price !== undefined ? clean({ '@type': 'Offer', price: String(v.price), priceCurrency: v.priceCurrency || currency, availability: v.availability ? `https://schema.org/${v.availability}` : undefined, url: v.url }) : undefined,
      })),
      ...ratingsJsonLd(item, d, locale),
    })
  }
  if (ARTICLE_PRESETS.includes(preset)) {
    // TES-558: NewsArticle and LiveBlogPosting from the document: the same properties as the AI visibility part's Article
    // (pageMeta merges the two, so a page carries one article node), plus a live blog's coverage and updates.
    const dates = isObj(o.dates) ? o.dates : {}
    const published = text(first(dates.published ? d[dates.published] : undefined, d.publishedAt), locale)
    const modified = text(dates.updated ? d[dates.updated] : undefined, locale) || (typeof d._updatedAt === 'string' ? d._updatedAt : '')
    const people = (Array.isArray(o.authors) ? o.authors : []).filter((a) => isObj(a) && typeof a.name === 'string' && a.name.trim())
      .map((a) => clean({ '@type': 'Person', name: a.name.trim(), url: typeof a.url === 'string' ? a.url : undefined }))
    const who = identityJsonLd(site, { origin: host, assets, locale })
    return clean({
      ...base, '@type': preset, headline: name, description: desc, url: meta.canonical ?? undefined, mainEntityOfPage: meta.canonical ?? undefined,
      image: image ? [image.url] : undefined, datePublished: published, dateModified: modified, inLanguage: o.tag || locale,
      author: people.length > 1 ? people : people[0],
      publisher: who ? clean({ '@type': who['@type'], '@id': who['@id'], name: who.name, url: who.url, logo: who.logo }) : undefined,
      articleSection: section?.title,
      ...accessJsonLd(d, o.paywallSelectors),
      ...(preset === 'LiveBlogPosting' ? {
        coverageStartTime: text(first(item.coverageStartTime, d.coverageStartTime), locale), coverageEndTime: text(first(item.coverageEndTime, d.coverageEndTime), locale),
        liveBlogUpdate: liveUpdatesOf(item, d, locale),
      } : {}),
    })
  }
  if (preset === 'LocalBusiness') {
    return clean({ ...base, '@type': 'LocalBusiness', name: str(localized(item.name, locale)) || site.siteName || name, url: item.url || host, image: image?.url,
      telephone: item.telephone, address: postalAddress(item, null, locale) })
  }
  if (preset === 'Event') {
    return clean({ ...base, '@type': 'Event', name, description: desc, startDate: item.startDate ?? doc?.startDate ?? doc?.date, endDate: item.endDate ?? doc?.endDate,
      location: item.location ? { '@type': 'Place', name: item.location } : undefined, image: image ? [image.url] : undefined })
  }
  if (preset === 'BreadcrumbList') return meta.canonical ? breadcrumbs(meta.canonical, { home: site.siteName, name, section }) : null
  if (preset === 'JobPosting') {
    const remote = first(item.remote, d.remote) === true
    const address = postalAddress(item, d, locale)
    const org = text(first(item.organization, d.hiringOrganization, d.company), locale)
    const who = org ? null : identityJsonLd(site, { origin: host, assets, locale })
    const hiringOrganization = org ? { '@type': 'Organization', name: org } : who ? (who['@type'] === 'Organization' ? who : clean({ '@type': 'Organization', name: who.name, sameAs: who.url })) : undefined
    const min = num(first(item.salaryMin, d.salaryMin))
    const max = num(first(item.salaryMax, d.salaryMax))
    const currency = text(first(item.priceCurrency, d.salaryCurrency, d.currency), locale)
    const id = text(first(item.identifier, d.externalId, d.reference), locale)
    const types = [first(item.employmentType, d.employmentType)].flat().filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
    const direct = first(item.directApply, d.directApply)
    return clean({
      ...base, '@type': 'JobPosting', title: name,
      description: str(localized(item.description, locale)) || bodyText(x) || text(d.atsContent, locale) || x.summary.value || meta.description,
      datePosted: text(first(item.datePosted, d.datePosted, d.publishedAt), locale), validThrough: text(first(item.validThrough, d.validThrough), locale),
      employmentType: types.length > 1 ? types : types[0], hiringOrganization,
      jobLocation: !remote && address ? { '@type': 'Place', address } : undefined,
      jobLocationType: remote ? 'TELECOMMUTE' : undefined,
      applicantLocationRequirements: remote && address?.addressCountry ? { '@type': 'Country', name: address.addressCountry } : undefined,
      baseSalary: (min !== undefined || max !== undefined) && currency ? { '@type': 'MonetaryAmount', currency, value: clean({ '@type': 'QuantitativeValue',
        ...(min !== undefined && max !== undefined && max !== min ? { minValue: min, maxValue: max } : { value: min ?? max }), unitText: text(first(item.salaryUnit, d.salaryUnit), locale) }) } : undefined,
      identifier: id ? clean({ '@type': 'PropertyValue', name: hiringOrganization?.name, value: id }) : undefined,
      directApply: typeof direct === 'boolean' ? direct : undefined,
      url: meta.canonical ?? undefined, image: image ? [image.url] : undefined,
    })
  }
  if (preset === 'RealEstateListing') {
    const kind = propertyTypeOf(item, d)
    const onRequest = item.price === undefined && d.priceOnRequest === true
    const price = num(first(item.price, onRequest ? undefined : d.price))
    const currency = text(first(item.priceCurrency, d.currency, d.priceCurrency), locale)
    const availability = AVAILABILITY.includes(item.availability) ? item.availability : availabilityOf(d.status)
    const area = num(first(item.floorSize, d.areaM2, d.floorSize))
    return clean({
      ...base, '@type': 'RealEstateListing', name, description: desc, url: meta.canonical ?? undefined, image: image ? [image.url] : undefined,
      datePosted: text(first(item.datePosted, d.datePosted, d.publishedAt), locale), identifier: text(first(item.identifier, d.reference, d.externalId), locale),
      offers: price !== undefined || currency || availability ? clean({ '@type': 'Offer', price: price !== undefined ? String(price) : undefined, priceCurrency: currency,
        availability: availability ? `https://schema.org/${availability}` : undefined, businessFunction: BUSINESS_FUNCTION[first(item.offerType, d.offer)], url: meta.canonical ?? undefined }) : undefined,
      about: clean({
        '@type': kind, name, address: postalAddress(item, d, locale), geo: geoOf(d.location),
        ...(kind !== 'Place' ? {
          floorSize: area !== undefined ? { '@type': 'QuantitativeValue', value: area, unitCode: 'MTK' } : undefined,
          numberOfRooms: num(first(item.numberOfRooms, d.rooms, d.numberOfRooms)),
          numberOfBedrooms: num(first(item.numberOfBedrooms, d.bedrooms, d.numberOfBedrooms)),
          numberOfBathroomsTotal: num(first(item.numberOfBathrooms, d.bathrooms, d.numberOfBathroomsTotal)),
        } : {}),
      }),
    })
  }
  if (preset === 'RealEstateAgent') {
    return clean({
      ...base, '@type': 'RealEstateAgent', name: str(localized(item.name, locale)) || x.title.value || site.siteName || name, description: desc,
      url: item.url || meta.canonical || host, image: image?.url, telephone: text(first(item.telephone, d.telephone, d.phone), locale), email: text(first(item.email, d.email), locale),
      address: postalAddress(item, d, locale), geo: geoOf(d.location), areaServed: text(item.areaServed, locale), priceRange: text(item.priceRange, locale),
    })
  }
  return null
}

/**
 * The presets the analysis checks against the properties Google requires and recommends: the vertical presets of
 * TES-589, and TES-558's news, live blog and product presets (Product's ratings included).
 */
export const VERTICAL_PRESETS = ['JobPosting', 'RealEstateListing', 'RealEstateAgent', 'NewsArticle', 'LiveBlogPosting', 'Product', 'ProductGroup']
/** TES-558: the article presets; pageMeta merges the AI visibility part's Article into them (one article node per page). */
export const ARTICLE_PRESETS = ['NewsArticle', 'LiveBlogPosting']
/** TES-558: the variant properties Google reads in `variesBy` (schema.org property names; emitted as full URLs). */
export const VARIES_BY = ['color', 'size', 'material', 'pattern', 'suggestedGender']
const MAX_UPDATES = 100
const MAX_REVIEWS = 50

/**
 * TES-558: Google's paywalled-content markup from the document's own `isAccessibleForFree` (a boolean field). Nothing
 * when the document does not say. `false` adds one `hasPart` WebPageElement per CSS class of the paywalled sections
 * (`selectors`, the plugin's paywallSelector setting) when there are any.
 */
export function accessJsonLd(doc, selectors = []) {
  const v = isObj(doc) ? doc.isAccessibleForFree : undefined
  if (typeof v !== 'boolean') return {}
  if (v) return { isAccessibleForFree: true }
  const parts = (Array.isArray(selectors) ? selectors : []).map((s) => ({ '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: s }))
  return { isAccessibleForFree: false, ...(parts.length ? { hasPart: parts.length === 1 ? parts[0] : parts } : {}) }
}

/** accessJsonLd() on the article nodes of a list (the AI visibility part's Article) that do not say it already. */
export function withAccess(nodes, doc, selectors, articleTypes) {
  const add = accessJsonLd(doc, selectors)
  if (!Object.keys(add).length) return nodes
  return nodes.map((n) => (isObj(n) && articleTypes.has(n['@type']) && n.isAccessibleForFree === undefined ? { ...n, ...add } : n))
}

/** Plain text of a string or Portable Text value. */
const plain = (v) => (isPortableText(v) ? v.filter(isBlock).map(blockText).join('\n').trim() : typeof v === 'string' ? v.trim() : '')

/**
 * TES-558: a live blog's updates as BlogPosting nodes, newest first (at most 100): the array field the item names
 * (`updatesField`), else `liveUpdates`. Each entry reads `headline` (or `title`), `text` (or `body`, Portable Text
 * too) and `time` (or `datePublished`, `publishedAt`, `date`); entries without a headline and text are left out.
 */
export function liveUpdatesOf(item, doc, locale = 'en') {
  const field = typeof item?.updatesField === 'string' && item.updatesField.trim() ? item.updatesField.trim() : 'liveUpdates'
  const list = Array.isArray(doc?.[field]) ? doc[field] : []
  return list.filter(isObj).map((e) => clean({
    '@type': 'BlogPosting', headline: text(first(e.headline, e.title), locale), articleBody: plain(localized(first(e.text, e.body), locale)),
    datePublished: text(first(e.time, e.datePublished, e.publishedAt, e.date), locale),
  })).filter((e) => e.headline || e.articleBody)
    .sort((a, b) => (Date.parse(b.datePublished ?? '') || 0) - (Date.parse(a.datePublished ?? '') || 0)).slice(0, MAX_UPDATES)
}

/**
 * TES-558: a product group's variants: the item's own `variants` (typed in the SEO fields), else the document's
 * `variants` array. Each is `{ name, sku, gtin, color, size, material, pattern, suggestedGender, price, priceCurrency,
 * availability, url }` with only the values that are set (`title`, `currency` and `gtin13`… are read too).
 */
export function variantsOf(item, doc, locale = 'en') {
  const own = Array.isArray(item?.variants) && item.variants.some(isObj) ? item.variants : Array.isArray(doc?.variants) ? doc.variants : []
  return own.filter(isObj).map((v) => clean({
    name: text(first(v.name, v.title), locale), sku: text(v.sku, locale), gtin: text(first(v.gtin, v.gtin13, v.gtin12, v.gtin14, v.gtin8), locale),
    color: text(v.color, locale), size: text(v.size, locale), material: text(v.material, locale), pattern: text(v.pattern, locale), suggestedGender: text(v.suggestedGender, locale),
    price: num(v.price), priceCurrency: text(first(v.priceCurrency, v.currency), locale), availability: AVAILABILITY.includes(v.availability) ? v.availability : undefined,
    url: typeof v.url === 'string' && /^https?:\/\//.test(v.url) ? v.url : undefined,
  }))
}

/**
 * TES-558: `aggregateRating` and `review` of a Product or ProductGroup. The rating: the item's `ratingValue`,
 * `ratingCount`, `reviewCount` and `bestRating`, else the document's `aggregateRating` object (or the same names at its
 * top level). Reviews: the document's `reviews` array (`author` a name or `{ name }`, `rating` or `ratingValue`, `text`
 * or `body`, `date`, `title`), at most 50. Nothing is computed: a rating only when a value is given.
 */
export function ratingsJsonLd(item, doc, locale = 'en') {
  // The rating comes whole from one place: the item when it sets a rating value, else the document (never a mix).
  const agg = num(item?.ratingValue) !== undefined ? item : isObj(doc?.aggregateRating) ? doc.aggregateRating : doc ?? {}
  const value = num(agg.ratingValue)
  const best = num(agg.bestRating)
  const aggregateRating = value !== undefined ? clean({
    '@type': 'AggregateRating', ratingValue: value, ratingCount: num(agg.ratingCount), reviewCount: num(agg.reviewCount),
    bestRating: best, worstRating: num(agg.worstRating),
  }) : undefined
  const review = (Array.isArray(doc?.reviews) ? doc.reviews : []).filter(isObj).slice(0, MAX_REVIEWS).map((r) => {
    const author = text(isObj(r.author) ? r.author.name : r.author, locale)
    const rating = num(first(r.rating, r.ratingValue, isObj(r.reviewRating) ? r.reviewRating.ratingValue : undefined))
    return clean({
      '@type': 'Review', name: text(first(r.title, r.name), locale), author: author ? { '@type': 'Person', name: author } : undefined,
      reviewRating: rating !== undefined ? clean({ '@type': 'Rating', ratingValue: rating, bestRating: num(first(r.bestRating, best)) }) : undefined,
      reviewBody: plain(localized(first(r.text, r.body, r.reviewBody), locale)), datePublished: text(first(r.date, r.datePublished), locale),
    })
  }).filter((r) => r.author || r.reviewRating || r.reviewBody)
  return clean({ aggregateRating, review })
}
/** schema.org ItemAvailability values of the `availability` field. */
export const AVAILABILITY = ['InStock', 'OutOfStock', 'PreOrder', 'Discontinued', 'LimitedAvailability', 'SoldOut']
/** schema.org types of the property a RealEstateListing is `about`. */
export const PROPERTY_TYPES = ['Apartment', 'House', 'SingleFamilyResidence', 'Room', 'Accommodation', 'Place']
/** schema.org job types of the `employmentType` field (Google's values). */
export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN', 'VOLUNTEER', 'PER_DIEM', 'OTHER']
const BUSINESS_FUNCTION = { sale: 'http://purl.org/goodrelations/v1#Sell', rent: 'http://purl.org/goodrelations/v1#LeaseOut' }

/** The property's schema.org type: the item's, else from the document's `propertyType` (apartment, house, land…). */
export function propertyTypeOf(item, doc) {
  if (PROPERTY_TYPES.includes(item?.propertyType)) return item.propertyType
  const v = String(doc?.propertyType ?? '').toLowerCase()
  if (/apartment|flat|condo/.test(v)) return 'Apartment'
  if (/house|villa|bungalow|cottage|home/.test(v)) return 'SingleFamilyResidence'
  if (/room/.test(v)) return 'Room'
  if (/land|plot|commercial|office|retail|garage|parking/.test(v)) return 'Place'
  return 'Accommodation'
}

/** A listing's status (the Real estate guide's values) as schema.org availability, or undefined. */
export function availabilityOf(status) {
  const v = typeof status === 'string' ? status.trim().toLowerCase() : ''
  if (!v) return undefined
  if (/^(available|active|for ?sale|for ?rent)$/.test(v)) return 'InStock'
  if (/reserved|under ?offer|pending/.test(v)) return 'LimitedAvailability'
  if (/sold|^let$|rented|withdrawn/.test(v)) return 'SoldOut'
  return undefined
}

/** Where each PostalAddress property comes from: the item's field, the document's `address` object, the document. */
const ADDRESS_KEYS = {
  streetAddress: { item: 'address', nested: ['streetAddress', 'street', 'line1'], top: [] },
  addressLocality: { item: 'locality', nested: ['addressLocality', 'locality', 'city', 'town'], top: ['locality', 'city'] },
  addressRegion: { item: null, nested: ['addressRegion', 'region'], top: [] },
  postalCode: { item: 'postalCode', nested: ['postalCode', 'zip', 'postcode'], top: ['postalCode'] },
  addressCountry: { item: 'country', nested: ['addressCountry', 'country', 'countryCode'], top: ['country'] },
}

/**
 * A PostalAddress from the item's `address` (the street), `locality`, `postalCode` and `country`. Each empty one falls
 * back to the document (`doc` null: the item only): its `address` (a text, or an object with street, city,
 * postalCode, country…), then its top-level `locality` or `city`, `postalCode` and `country`. Undefined when nothing
 * is known.
 */
export function postalAddress(item, doc, locale = 'en') {
  const raw = doc ? localized(doc.address, locale) : undefined
  const nested = isObj(raw) ? raw : {}
  const out = {}
  for (const [prop, k] of Object.entries(ADDRESS_KEYS)) {
    const own = k.item ? line(localized(item?.[k.item], locale)) : ''
    const fromDoc = !doc ? '' : k.nested.map((n) => line(localized(nested[n], locale))).find(Boolean)
      || (prop === 'streetAddress' && typeof raw === 'string' ? line(raw) : '')
      || k.top.map((n) => line(localized(doc[n], locale))).find(Boolean) || ''
    if (own || fromDoc) out[prop] = own || fromDoc
  }
  return Object.keys(out).length ? { '@type': 'PostalAddress', ...out } : undefined
}

/** GeoCoordinates of a geopoint value (`{ lat, lng }`), or undefined. */
function geoOf(v) {
  return isObj(v) && typeof v.lat === 'number' && typeof v.lng === 'number' ? { '@type': 'GeoCoordinates', latitude: v.lat, longitude: v.lng } : undefined
}

/** The document's body as plain text, paragraph by paragraph (a job's full description). */
const bodyText = (x) => x.paragraphs.map((p) => p.text).join('\n')
const filled = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)
const first = (...values) => values.find(filled)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const text = (v, locale) => str(localized(v, locale))
const line = (v) => (typeof v === 'string' ? v.replace(/\s*\n\s*/g, ', ').replace(/\s+/g, ' ').trim() : '')

/**
 * A BreadcrumbList for a page: home → the path's segments → the page. 0.44 (TES-424): with a primary category that has
 * a URL (`section: { title, url }`) the trail is home → the category → the page, the way WordPress SEO plugins build it.
 */
export function breadcrumbs(canonical, { home = '', name = '', section = null } = {}) {
  const u = new URL(canonical)
  const parts = u.pathname.split('/').filter(Boolean)
  // Google needs an `item` URL on every crumb but the last, so a category without a URL keeps the path trail.
  const crumbs = section?.title && section.url
    ? [{ name: home || u.host, item: `${u.origin}/` }, { name: section.title, item: section.url }, { name, item: canonical }]
    : [{ name: home || u.host, path: '' }, ...parts.map((p, i) => ({ name: i === parts.length - 1 ? name : decodeURIComponent(p).replace(/[-_]/g, ' '), path: '/' + parts.slice(0, i + 1).join('/') }))]
      .map((c) => ({ name: c.name, item: `${u.origin}${c.path || '/'}` }))
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, ...(c.item ? { item: c.item } : {}) })) }
}

/** JSON for a `<script type="application/ld+json">`: `<`, `>` and `&` are escaped so the JSON cannot close the tag. */
export function jsonLdString(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

function safeOrigin(u) { try { return new URL(u).origin } catch { return '' } }
function clean(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)))
}
const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
