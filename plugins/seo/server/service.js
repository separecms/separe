// What the routes, the MCP tools and the sitemap hook share. Every function takes the plugin context (`ctx`), so
// it runs with the caller's permissions.
import { createHash } from 'node:crypto'
import { SeoError } from './error.js'
import { analyze, authorFacts, ratingOf, effectiveTitle, effectiveDescription } from '../studio/lib/analyze.js'
import { extract, keyphraseOf, seoPerLanguage } from '../studio/lib/extract.js'
import { localized } from '../studio/lib/text.js'
import { ARTICLE_PRESETS, applyCard, featuredImageField, identityJsonLd, imageOf, imageRefs, ogLocale, ogLocales, primaryField, resolvePage, siteJsonLd, withAccess, withAiSource, withCorrections } from '../studio/lib/meta.js'
import { checkOptions, codeRulesOf, resolveSettings, sitemapOverrides } from '../studio/lib/settings.js'
import { REASONS, appliesOption, appliesRows, withTypes } from '../studio/lib/applies.js'
import { HOME_TEMPLATE, applyTemplate, checkSite, pageOf, siteImageRefs, sourceLabel } from '../studio/lib/site.js'
import { NEWS_LIMIT, NEWS_WINDOW_MS, applySitemap, exclusionReason, extractMemo, keptExtract, newsEntries, newsSitemapUrlsFor, publishedOf, robotsFor, sitemapUrlOf, sitemapUrlsFor } from '../studio/lib/sitemap.js'
import { coreRows, currentDoc, answerJsonLd, keyphraseUses, keyphrases, loadAssets, loadDocs, noPicture, originOf, pageCard, shareCard, sitesOf, typeCards } from './data.js'
import { sharePictures } from './picture.js'
import { markdownUrl } from '../ai/engine.js'
import { documentLinkIssues, linkIssues } from './links.js'
import { langsFor, loadSiteDefaults, settingsDocId, settingsTypeOf } from './site.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The applies-to answer of this project: which document types the SEO features cover, from the
 * schema (private types, options.seo), the plugin's appliesTo option and the routing (types with a URL). Every
 * feature reads it: `rows` (one per document type), `applies(type)`, `row(type)` and the schema's sitemap rules.
 */
export function appliesOf(ctx, options = ctx.options) {
  const types = ctx.schema?.types?.() ?? []
  const rows = appliesRows(types, { options: options ?? {}, settings: ctx.project.settings ?? {} })
  const on = new Set(rows.filter((r) => r.on).map((r) => r.type))
  return { rows, types, applies: (t) => on.has(t), row: (t) => rows.find((r) => r.type === t) ?? null, codeRules: codeRulesOf(types) }
}

/** The error for a document type SEO does not apply to (private, off in code, off in the settings, no URL). */
export function notApplicable(type, row) {
  const what = row ? `${row.title} (${type})` : `"${type}"`
  if (row?.reason === 'private_type') return new SeoError(422, 'seo_not_applicable', `SEO does not apply to ${what}: private types never get SEO`, 'Private documents are never public, so they have no search or share metadata')
  if (row?.reason === 'off_in_code') return new SeoError(422, 'seo_not_applicable', `SEO is turned off for ${what} in the schema (options.seo: false)`, 'Change options.seo on the type in code and deploy the schema')
  return new SeoError(422, 'seo_not_applicable', `SEO does not apply to ${what}${row ? `: ${REASONS[row.reason] ?? row.reason}` : ''}`,
    `Turn it on with seo_configure { "types": { "${type}": true } } (admin) or in Settings › Modules & plugins › SEO › Configure › Content types; seo_settings_check lists every type`)
}

/** The applies-to answer, or the seo_not_applicable error when SEO does not cover the type. */
function needApplies(ctx, type) {
  const a = appliesOf(ctx)
  if (!a.applies(type)) throw notApplicable(type, a.row(type))
  return a
}

/**
 * 0.44 (TES-421): how a document's per-language SEO texts are read (extract(), analyze(), resolvePage()): the project's
 * default language (a one-value text is its), the configured fallbacks, whether the type stores them per language, and
 * the field its documents are named by.
 */
export function textOpts(ctx, doc, settings) {
  const st = ctx.project.settings ?? {}
  return {
    defaultLocale: st.i18n?.defaultLanguage,
    fallbacks: isObj(st.i18n?.fallbacks) ? st.i18n.fallbacks : undefined,
    perLanguage: doc ? seoPerLanguage(ctx.schema?.type?.(doc._type), settings?.seoField ?? 'seo') : undefined,
    titleField: doc ? ctx.schema?.titleField?.(doc._type) ?? undefined : undefined,
  }
}

const hostsOf = (ctx) => sitesOf(ctx).map((s) => { try { return new URL(s.url).host } catch { return '' } }).filter(Boolean)
const pathOf = (u) => { try { return new URL(u).pathname.replace(/\/+$/, '') || '/' } catch { return String(u).replace(/\/+$/, '') || '/' } }
const originOfUrl = (u) => { try { return new URL(u).origin } catch { return '' } }

/**
 * URLs of app routes in the sitemap rows whose seoSite.pages[] entry is noindex (TES-359). Only rows without a
 * document are resolved, and only when the site defaults have such an entry.
 */
function appNoIndexUrls(ctx, sd, site, rows) {
  const out = new Set()
  const candidates = rows.filter((r) => !r.id && !r.type && r.kind !== 'root')
  if (!candidates.length || !ctx.routes) return out
  if (!sd.site.pages.some((p) => p.noIndex)) return out
  for (const r of candidates) {
    let u
    try { u = new URL(r.url) } catch { continue }
    let route = null
    try { route = ctx.routes.resolve({ path: u.pathname, host: u.host, ...(site ? { site } : {}) }, { perspective: 'published' }) } catch { route = null }
    if (route?.status !== 200 || route.kind !== 'app') continue
    if (pageOf(sd.site, { route: route.route, ...appPaths(route) })?.noIndex) out.add(r.url)
  }
  return out
}

/**
 * What the site defaults hide from search engines by content type (`seoSite.types[]`): `page(type, id)` for the pages of
 * a `noIndex` type and `archive(type)` for a `noIndexArchive` one. A document that is a homepage keeps its own setting,
 * like in resolvePage(). `sd` is loadSiteDefaults(); the homepages are only looked up when a type is hidden.
 */
export function hiddenTypes(ctx, sd, site) {
  const types = sd.site.types ?? {}
  let homes = null
  const isHome = (id) => {
    if (!homes) {
      let langs = []
      try { langs = ctx.routes?.site(site || undefined)?.languages ?? [] } catch { langs = [] }
      homes = new Set(langs.map((lang) => { try { return resolvePath(ctx, { path: '/', ...(site ? { site } : {}), lang }, 'published')?.id } catch { return null } }).filter(Boolean))
    }
    return homes.has(id)
  }
  return {
    page: (type, id) => types[type]?.noIndex === true && !isHome(id),
    archive: (type) => types[type]?.noIndexArchive === true,
  }
}

/** URLs of the sitemap rows whose content type the site defaults hide (hiddenTypes()). */
function hiddenTypeUrls(ctx, sd, site, rows) {
  const hidden = hiddenTypes(ctx, sd, site)
  return new Set(rows.filter((r) => r.type && (r.id ? hidden.page(r.type, r.id) : hidden.archive(r.type))).map((r) => r.url))
}

/**
 * TES-702: the core sitemap rows with what the site defaults know. A language root without a front page document
 * (`kind: "root"`) gets the settings document's `_updatedAt` as its lastmod, since its title and description come from
 * there (no site defaults: no lastmod, a wrong one is worse). The plain paths of seoSite.pages[] that the route index
 * does not know (`/search`; `pathnames` routes are core rows already) are added in each language of the site, under
 * the language root, with hreflang alternates: unless the entry is noIndex or the path has parameters. Returns the
 * rows, the URLs of noindex app routes and those of the types the site defaults hide, for applySitemap().
 */
export function withSiteDefaults(ctx, settings, site, rows) {
  if (!ctx.routes) return { rows, noIndexUrls: new Set(), typeNoIndexUrls: new Set() }
  const sd = loadSiteDefaults(ctx, settings, { site: site || undefined, perspective: 'published' })
  const noIndexUrls = appNoIndexUrls(ctx, sd, site, rows)
  const typeNoIndexUrls = hiddenTypeUrls(ctx, sd, site, rows)
  if (!sd.site.found) return { rows, noIndexUrls, typeNoIndexUrls }
  const updated = typeof sd.doc?._updatedAt === 'string' ? sd.doc._updatedAt : ''
  const stamp = (r) => (updated && !r.lastModified ? { ...r, lastModified: updated } : r)
  return { rows: [...rows.map((r) => (r.kind === 'root' ? stamp(r) : r)), ...sitePageRows(ctx, sd, site, rows).map(stamp)], noIndexUrls, typeNoIndexUrls }
}

/** The sitemap rows of seoSite.pages[] plain paths (withSiteDefaults()): URLs the route index answers with a 404. */
function sitePageRows(ctx, sd, site, rows) {
  const pages = sd.site.pages.filter((p) => !p.noIndex && !/[{}[\]:*]/.test(p.route))
  if (!pages.length) return []
  let info = null
  try { info = ctx.routes.site(site || undefined) } catch { info = null }
  const siteArg = site ? { site } : {}
  const roots = (info?.languages ?? []).map((lang) => resolvePath(ctx, { path: '/', ...siteArg, lang }, 'published')).filter(Boolean)
  if (!roots.length) return []
  const known = new Set(rows.map((r) => r.url))
  const fallback = originOfUrl(rows.find((r) => /^https?:\/\//.test(r.url))?.url ?? '') || originOf(ctx, site || undefined)
  const def = roots.find((r) => r.lang === info.defaultLanguage) ?? roots[0]
  const out = []
  for (const page of pages) {
    const urls = []
    for (const root of roots) {
      const absolute = /^https?:\/\//.test(root.url)
      const u = new URL(root.url, 'http://relative.invalid')
      const path = `${u.pathname.replace(/\/+$/, '')}${page.route}`
      let r = null
      try { r = ctx.routes.resolve({ path: `${path}${u.search}`, ...(absolute ? { host: u.host } : {}), ...siteArg }, { perspective: 'published' }) } catch { r = null }
      // Only a path no document, archive, root, app route or redirect owns (the meta route answers it from pages[]).
      if (r?.status !== 404) continue
      const url = `${absolute ? u.origin : fallback}${path}${u.search}`
      if (!known.has(url)) urls.push({ root, url })
    }
    if (!urls.length) continue
    const languages = Object.fromEntries(urls.map((x) => [x.root.tag, x.url]))
    const xDefault = def.xDefault ? languages[def.tag] : undefined
    if (xDefault) languages['x-default'] = xDefault
    for (const x of urls) {
      known.add(x.url)
      out.push({ url: x.url, alternates: { languages }, id: null, type: '', lang: x.root.lang, kind: 'app' })
    }
  }
  return out
}

/**
 * Separe's own sitemap route of a site, absolute (0.98): what search engines get when Separe serves the sitemap
 * (`sitemap.servedFrom: "separe"`), with `host` for one language domain.
 */
export function cmsSitemapUrl(ctx, site, host) {
  const q = new URLSearchParams()
  if (site) q.set('site', site)
  if (host) q.set('host', host)
  return `${ctx.publicUrl ?? ''}/p/${encodeURIComponent(ctx.project.id)}/v1/routes/${encodeURIComponent(ctx.dataset?.name ?? 'production')}/sitemap.xml${q.size ? `?${q}` : ''}`
}

/** Documents and images the sitemap hook reads in one step. */
const SITEMAP_STEP = 1000
/** A wait that lets other requests in, once the work since the last one took 20 ms. */
function pauses() {
  let t = performance.now()
  return async () => { if (performance.now() - t > 20) { await new Promise((r) => setImmediate(r)); t = performance.now() } }
}

/** The plugin's `sitemap` hook: SEO › Sitemap settings applied to the core sitemap rows. */
export async function sitemapHook({ ctx, site, entries }) {
  const settings = resolveSettings(ctx.options, site)
  const i18n = textOpts(ctx, null)
  // TES-1020: what the rules read of each document is kept with the caller's view of the content, so a publish reads the
  // changed documents again and not the whole site. A large site is read in steps: other requests go on in between.
  const key = createHash('sha1').update(JSON.stringify([settings.seoField, i18n.defaultLocale ?? null, i18n.fallbacks ?? null])).digest('base64url')
  const kept = ctx.content.memo(`sitemap:${key}`, (prev) => {
    for (const id of prev?.changed ?? []) prev.value.delete(id)
    return prev?.value ?? new Map()
  }, { perspective: 'published' })
  const extractOf = keptExtract(kept)
  const docs = new Map()
  const refs = new Set()
  const pause = pauses()
  const ids = [...new Set(entries.map((e) => e.id).filter(Boolean))]
  for (let i = 0; i < ids.length; i += SITEMAP_STEP) {
    for (const [id, d] of loadDocs(ctx, ids.slice(i, i + SITEMAP_STEP), 'published')) {
      docs.set(id, d)
      const x = extractOf(d, { seoField: settings.seoField })
      if (settings.sitemap.images) for (const im of x.images) refs.add(im.ref)
    }
    await pause()
  }
  for (const e of entries) {
    const d = e.id ? docs.get(e.id) : null
    if (d) extractOf(d, { seoField: settings.seoField, locale: e.lang, defaultLocale: i18n.defaultLocale, fallbacks: i18n.fallbacks })
    await pause()
  }
  const assetUrls = new Map()
  const images = [...refs]
  for (let i = 0; i < images.length; i += SITEMAP_STEP) {
    for (const [k, a] of Object.entries(loadAssets(ctx, images.slice(i, i + SITEMAP_STEP)))) assetUrls.set(k, a.url)
    await pause()
  }
  const { applies, codeRules } = appliesOf(ctx)
  const own = withSiteDefaults(ctx, settings, site, entries)
  const r = applySitemap(own.rows, { settings, docs, assetUrls, noIndexUrls: own.noIndexUrls, typeNoIndexUrls: own.typeNoIndexUrls, i18n, applies, codeRules, extractOf })
  return { entries: r.entries, pageSize: r.pageSize, servedFrom: r.servedFrom }
}

/** Preview and validation of a site's sitemap: listed URLs, excluded ones with the reason, and warnings. */
export function sitemapCheck(ctx, { site, offset = 0, limit = 200 } = {}) {
  // Without ?site=, the core sitemap is the first site's: its own sitemap settings apply.
  const effSite = site || sitesOf(ctx)[0]?.id
  const settings = resolveSettings(ctx.options, effSite)
  const extended = withSiteDefaults(ctx, settings, site, coreRows(ctx, { site, origin: originOf(ctx, site) }))
  const rows = extended.rows
  const docs = loadDocs(ctx, rows.map((r) => r.id), 'published')
  const extractOf = extractMemo()
  const refs = settings.sitemap.images ? [...docs.values()].flatMap((d) => extractOf(d, { seoField: settings.seoField }).images.map((i) => i.ref)) : []
  const assetUrls = new Map(Object.entries(loadAssets(ctx, refs)).map(([k, a]) => [k, a.url]))
  const { applies, codeRules } = appliesOf(ctx)
  const { entries, excluded, pageSize } = applySitemap(rows, { settings, docs, assetUrls, noIndexUrls: extended.noIndexUrls, typeNoIndexUrls: extended.typeNoIndexUrls, i18n: textOpts(ctx, null), applies, codeRules, extractOf })
  // The canonical URL a page names, from the reading exclusionReason() made already (the same options, one memo).
  const { defaultLocale, fallbacks } = textOpts(ctx, null)
  const canonicalOf = (doc, locale) => extractOf(doc, { seoField: settings.seoField, locale, defaultLocale, fallbacks }).canonical
  const listed = new Set(entries.map((e) => e.url.replace(/\/+$/, '')))
  // Incoming links per document id and per path, from the published documents in the sitemap.
  const linkedFrom = new Map()
  const note = (key, from) => { if (!linkedFrom.has(key)) linkedFrom.set(key, new Set()); linkedFrom.get(key).add(from) }
  for (const [id, d] of docs) for (const l of extractOf(d, { seoField: settings.seoField }).links) { if (l.ref) note(`id:${l.ref}`, id); else if (l.href) note(`path:${pathOf(l.href)}`, id) }
  for (const x of excluded) if (x.id && x.reason === 'noindex') for (const from of ctx.content.query('*[references($id)]{_id}', { id: x.id }, 'published') ?? []) if (from._id !== x.id) note(`id:${x.id}`, from._id)
  const warnings = []
  for (const x of excluded) {
    const from = [...new Set([...(linkedFrom.get(`id:${x.id}`) ?? []), ...(linkedFrom.get(`path:${pathOf(x.url)}`) ?? [])])].filter((f) => f !== x.id)
    if (x.reason === 'noindex' && from.length) warnings.push({ code: 'noindex_linked', severity: 'warning', url: x.url, id: x.id, linkedFrom: from, message: `${x.url} is noindex but ${from.length} page${from.length === 1 ? ' links' : 's link'} to it.`, fix: 'Remove the links, or index the page if people should find it.' })
    if (x.reason === 'canonical_elsewhere') {
      const doc = docs.get(x.id)
      const target = canonicalOf(doc, x.lang)
      const ok = listed.has(target.replace(/\/+$/, ''))
      warnings.push({ code: ok ? 'canonical_elsewhere' : 'canonical_mismatch', severity: ok ? 'info' : 'warning', url: x.url, id: x.id, canonical: target,
        message: ok ? `${x.url} names ${target} as canonical and is left out of the sitemap.` : `${x.url} names ${target} as canonical, but that URL is not in the sitemap (noindex, missing, or another site).`,
        fix: ok ? undefined : 'Point canonical at an indexable page of this site, or clear it.' })
    }
  }
  for (const e of entries) {
    const doc = e.id ? docs.get(e.id) : null
    if (!doc) continue
    const canonical = canonicalOf(doc, e.lang)
    if (canonical && !/^https?:\/\//.test(canonical)) warnings.push({ code: 'canonical_relative', severity: 'warning', url: e.url, id: e.id, canonical, message: `${e.url} has a relative canonical "${canonical}".`, fix: 'Use an absolute URL or clear it.' })
  }
  const pages = Math.max(1, Math.ceil(entries.length / pageSize))
  // The sitemap files: one per site (the selected one, or every site), each with the URL to submit to search engines
  // (on the website, or Separe's route when Separe serves it: `servedFrom`), the CMS route that renders it, and the page
  // files of a sitemap index (the same URLs as the index's <loc>s).
  const ds = ctx.dataset?.name ?? 'production'
  const cmsUrl = (id) => `/p/${ctx.project.id}/v1/routes/${ds}/sitemap.xml${id ? `?site=${encodeURIComponent(id)}` : ''}`
  const sites = sitesOf(ctx)
  const withPage = (u, n) => `${u}${u.includes('?') ? '&' : '?'}page=${n}`
  const fileOf = (x, count, sx = settings) => {
    const n = Math.max(1, Math.ceil(count / sx.sitemap.pageSize))
    const cms = cmsUrl(x?.id)
    const servedFrom = sx.sitemap.servedFrom
    const url = servedFrom === 'separe' ? cmsSitemapUrl(ctx, x?.id) : x?.url ? sitemapUrlOf(sx, { siteUrl: x.url, cmsUrl: cms }) : null
    return { site: x?.id ?? null, name: x?.name ?? null, servedFrom, url, cmsUrl: cms, urls: count, pages: n,
      pageUrls: n > 1 ? Array.from({ length: n }, (_, i) => withPage(url ?? cms, i + 1)) : [] }
  }
  // Every site's file, always (the selected site's count is already known): people compare them side by side.
  const current = site ?? sites[0]?.id
  const files = sites.length <= 1
    ? [fileOf(sites[0], entries.length)]
    : sites.map((x) => {
      if (x.id === current && site) return { ...fileOf(x, entries.length), current: true }
      const sr = resolveSettings(ctx.options, x.id)
      const ownX = withSiteDefaults(ctx, sr, x.id, coreRows(ctx, { site: x.id, origin: originOf(ctx, x.id) }))
      const docsX = loadDocs(ctx, ownX.rows.map((r) => r.id), 'published')
      return { ...fileOf(x, applySitemap(ownX.rows, { settings: sr, docs: docsX, assetUrls: new Map(), noIndexUrls: ownX.noIndexUrls, typeNoIndexUrls: ownX.typeNoIndexUrls, i18n: textOpts(ctx, null), applies, codeRules }).entries.length, sr), current: !!site && x.id === site }
    })
  // The sitemap settings in effect for this site, and which of them the site sets itself.
  const sm = settings.sitemap
  const overridden = sitemapOverrides(ctx.options, effSite)
  const sitemapSettings = {
    site: effSite ?? null, images: sm.images, pageSize: sm.pageSize, servedFrom: sm.servedFrom,
    types: sm.types.map((t) => ({ ...t, ...(codeRules.has(t.type) ? { lockedInCode: true } : {}) })),
    overridden,
  }
  const own = files.find((f) => f.current) ?? files.find((f) => f.site === (effSite ?? null)) ?? files[0]
  return {
    files, settings: sitemapSettings,
    // 0.98: who serves the sitemap, and the URL to submit in Search Console (robots.txt lists it too).
    servedFrom: sm.servedFrom, submitUrl: own?.url ?? null,
    site: site ?? sitesOf(ctx)[0]?.id ?? null, total: entries.length, pageSize, pages, index: pages > 1,
    urls: entries.slice(offset, offset + limit).map(({ alternates, ...e }) => ({ ...e, alternates: alternates?.languages ?? {} })),
    next: offset + limit < entries.length ? offset + limit : null,
    excluded, warnings,
    news: newsCheck(ctx, site, settings), // TES-558: the Google News sitemap, when the site lists news types
    sitemapUrl: `/p/${ctx.project.id}/v1/routes/${ctx.dataset?.name ?? 'production'}/sitemap.xml${site ? `?site=${encodeURIComponent(site)}` : ''}`,
  }
}

// ------------------------------------------------------------------ routes and site defaults

function needRoutes(ctx) {
  if (!ctx.routes || !ctx.content) throw new SeoError(400, 'seo_no_dataset', 'This call needs a dataset', 'Pass ?dataset=<name> or use the project default dataset')
}

/**
 * ctx.routes.resolve, following redirects (old slugs, "/" → "/en", a default prefix) for a few hops: the last answer
 * (200 or 404) and the request that got it, or null when the redirects go nowhere.
 */
function resolveFinal(ctx, req, perspective) {
  let r0 = { ...req }
  for (let hop = 0; hop < 4; hop++) {
    const r = ctx.routes.resolve(r0, { perspective })
    if (r?.status === 200 || r?.status === 404) return { result: r, request: r0 }
    if (!r || typeof r.redirect !== 'string') return null
    let u
    try { u = new URL(r.redirect, 'http://relative.invalid') } catch { return null }
    r0 = { path: u.pathname, ...(u.host !== 'relative.invalid' ? { host: u.host } : r0.host ? { host: r0.host } : {}), ...(r.site ? { site: r.site } : r0.site ? { site: r0.site } : {}) }
  }
  return null
}

/** The resolved route of a path (redirects followed), or null for a 404. */
function resolvePath(ctx, req, perspective) {
  const f = resolveFinal(ctx, req, perspective)
  return f?.result.status === 200 ? f.result : null
}

/** `{ [tag]: url }` with `x-default`, from a resolved route (hreflang alternates). */
function languagesOf(route) {
  if (!route) return {}
  const out = Object.fromEntries((route.alternates ?? []).map((a) => [a.tag, a.url]))
  if (route.xDefault) out['x-default'] = route.xDefault
  return out
}

const isHomeRoute = (route) => !!route && (route.kind === 'root' || (route.kind === 'document' && Array.isArray(route.segments) && route.segments.length === 0))

/**
 * The route of a page: by `path` (any public path; redirects are followed), by `home` (the language root of `lang`),
 * or by document `id` (its URL in `lang`). A document without a URL has no route (`route: null`); an unknown path is
 * a 404.
 */
export function routeFor(ctx, { id, path, home, lang, site, perspective = 'published' }) {
  needRoutes(ctx)
  if (home) return { route: resolvePath(ctx, { path: '/', ...(site ? { site } : {}), ...(lang ? { lang } : {}) }, perspective), id: null }
  if (path) {
    const p = pathOf(path)
    const route = resolvePath(ctx, { path: p, ...(site ? { site } : {}) }, perspective)
    if (!route) throw new SeoError(404, 'not_found', `No page at ${path}${site ? ` on site ${site}` : ''}`, 'Use the path the website serves, e.g. /blog/hello; pass ?id= for documents without a URL')
    return { route, id: route.id }
  }
  if (!id) throw new SeoError(400, 'bad_request', 'Pass ?id= or ?path=', 'e.g. /plugins/seo/<project>/meta?path=/blog/hello&site=main')
  const base = String(id).replace(/^drafts\./, '')
  let urls = {}
  try { urls = ctx.routes.docUrls(base, { ...(site ? { site } : {}), perspective })?.urls ?? {} } catch (e) { if (e?.status === 401 || e?.status === 403) throw e }
  const langs = Object.keys(urls).filter((l) => urls[l])
  const pick = (lang && urls[lang] ? lang : null) ?? langs.find((l) => !urls[l].fallback) ?? langs[0]
  const u = pick ? urls[pick] : null
  if (!u) return { route: null, id: base }
  const host = (() => { try { return new URL(u.url).host } catch { return undefined } })()
  const route = resolvePath(ctx, { path: u.path, ...(host ? { host } : {}), ...(site ? { site } : {}) }, perspective)
  return { route, id: base }
}

const typeTitleOf = (ctx, type) => (type ? ctx.schema?.type?.(type)?.title ?? type : '')
/** TES-558: the type's publishing date fields (`options.dates`: `{ published, updated }`), or undefined. */
function datesOf(ctx, type) {
  const d = type ? ctx.schema?.type?.(type)?.options?.dates : undefined
  if (!isObj(d)) return undefined
  return { ...(typeof d.published === 'string' && d.published ? { published: d.published } : {}), ...(typeof d.updated === 'string' && d.updated ? { updated: d.updated } : {}) }
}
/** 0.43 (TES-413): the type's featured image field (the share image after seo.ogImage), or null. */
const featuredOf = (ctx, type) => (type ? featuredImageField(ctx.schema?.type?.(type)) : null)

/**
 * 0.44 (TES-424): the document's section: its primary category (the primary item of an array with options.primary,
 * else that array's first item) as `{ id, title, url }`, or null. Feeds article:section, the Article's articleSection
 * and the BreadcrumbList.
 */
function sectionOf(ctx, doc, type, { locale, site, perspective }) {
  const def = type ? ctx.schema?.type?.(type) : null
  const field = primaryField(def)
  if (!doc || !field) return null
  const array = (def.fields ?? []).find((f) => f?.options?.primary?.field === field)?.name
  const refOf = (v) => (v && typeof v === 'object' && typeof v._ref === 'string' ? v._ref : null)
  const ref = refOf(doc[field]) ?? (Array.isArray(doc[array]) ? doc[array].map(refOf).find(Boolean) : null)
  if (!ref) return null
  const target = loadDocs(ctx, [ref], perspective).get(ref)
  const raw = target ? localized(target.title ?? target.name, locale) : null
  const title = typeof raw === 'string' ? raw.trim() : ''
  if (!title) return null
  let url = null
  try { url = ctx.routes?.docUrls(ref, { ...(site ? { site } : {}), perspective })?.urls?.[locale]?.url ?? null } catch { url = null }
  return { id: ref, title, ...(url ? { url } : {}) }
}

/**
 * TES-569: the authors of a page (role "author" of its byline, else its author field; ctx.schema.authorsOf) as
 * `[{ id, name, url? }]` in byline order: the people the caller may read, with their page URL when they have one.
 * Feeds the author meta tags (`authors`, `article:author`).
 */
function pageAuthors(ctx, doc, { locale, site, perspective }) {
  const ids = (ctx.schema?.authorsOf?.(doc) ?? []).filter((c) => c.role === 'author').map((c) => c.ref)
  if (!ids.length) return []
  const docs = loadDocs(ctx, [...new Set(ids)], perspective)
  const out = []
  for (const id of ids) {
    const target = docs.get(id)
    const raw = target ? localized(target.name ?? target.title, locale) : null
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (!name) continue
    let url = null
    try { url = ctx.routes?.docUrls(id, { ...(site ? { site } : {}), perspective })?.urls?.[locale]?.url ?? null } catch { url = null }
    out.push({ id, name, ...(url ? { url } : {}) })
  }
  return out
}

/** Sources with labels ("Site settings › SEO › Title template") for `explain` and the Studio. */
function explainSources(ctx, sources, info) {
  const opts = { settingsTitle: info?.title ?? 'Site settings', typeTitle: (t) => typeTitleOf(ctx, t) }
  const label = (s) => (s ? { ...s, label: sourceLabel(s, opts), ...(s.from ? { from: label(s.from) } : {}) } : null)
  return Object.fromEntries(Object.entries(sources).map(([k, s]) => [k, label(s)]))
}

/**
 * Resolved metadata for any page (TES-354): documents (the front page included), archives, app routes and language
 * roots without a front page document, through one cascade with sources. Sync; pageMeta() adds the answer markup.
 */
export function metaFor(ctx, { id, path, home, lang, site, url, perspective = 'published', explain = false }) {
  let found
  try { found = routeFor(ctx, { id, path, home, lang, site, perspective }) } catch (e) {
    // TES-359: a path the route index does not know is still a page when seoSite.pages[] lists it (/search).
    const listed = e instanceof SeoError && e.status === 404 && path ? listedAppRoute(ctx, { path, site, perspective }) : null
    if (!listed) throw e
    found = { route: listed, id: null }
  }
  const { route, id: docId } = found
  if (home && !route) throw new SeoError(404, 'not_found', `No homepage${site ? ` on site ${site}` : ''}${lang ? ` in ${lang}` : ''}`, 'Check the site id and its languages (Settings › Languages & URLs)')
  const siteId = route?.site || site || undefined
  const settings = resolveSettings(ctx.options, siteId)
  const kind = route?.kind ?? 'document'
  const isHome = isHomeRoute(route)
  let doc = null
  const base = kind === 'document' ? String(route?.id ?? docId).replace(/^drafts\./, '') : null
  if (base) {
    doc = perspective === 'drafts' ? currentDoc(ctx, base) : loadDocs(ctx, [base], 'published').get(base) ?? null
    if (!doc) throw new SeoError(404, 'not_found', `Document ${base} not found${perspective === 'published' ? ' (published)' : ''}`)
  }
  const type = route?.type ?? doc?._type ?? null
  // Private types never get SEO metadata, even for a caller who may read them; a type SEO is
  // turned off for still gets its page's head (the website renders it), from the document and the site defaults only:
  // its own seo fields are not used.
  const a = type ? appliesOf(ctx) : null
  const applies = !type || a.applies(type)
  if (type && a.row(type)?.reason === 'private_type') throw new SeoError(404, 'not_found', `Document ${base ?? id} not found`, 'Private types never get SEO metadata')
  if (doc && !applies && isObj(doc[settings.seoField])) doc = { ...doc, [settings.seoField]: undefined }
  const locale = route?.lang ?? lang ?? doc?._lang ?? langsFor(ctx, siteId).defaultLanguage
  const sd = loadSiteDefaults(ctx, settings, { site: siteId, lang: locale, perspective })
  const featuredImage = kind === 'document' ? featuredOf(ctx, doc?._type ?? type) : null
  const hidden = noPicture(ctx)
  const assets = hidden ? {} : loadAssets(ctx, [...(doc ? imageRefs(doc, settings.seoField, featuredImage) : []), ...siteImageRefs(sd.site)], locale)
  const pageUrl = url ?? route?.url ?? null
  const origin = originOfUrl(pageUrl ?? '') || originOf(ctx, siteId)
  const section = kind === 'document' && !isHome ? sectionOf(ctx, doc, doc?._type ?? type, { locale, site: siteId, perspective }) : null // 0.44 (TES-424)
  // TES-569: every author of the byline: the author meta tags and, on articles, article:author (their pages, else names).
  // TES-558: the NewsArticle and LiveBlogPosting presets name them too.
  const authors = kind === 'document' && !isHome && doc ? pageAuthors(ctx, doc, { locale, site: siteId, perspective }) : []
  const meta = resolvePage({
    kind, isHome, doc, type, typeTitle: typeTitleOf(ctx, type), route: route?.route, ...appPaths(route), site: sd.site, settings, locale, tag: route?.tag,
    url: pageUrl, canonical: url ?? route?.canonical ?? null, alternates: languagesOf(route), origin, assets, sharePicture: sharePictures(ctx), featuredImage, section, ...textOpts(ctx, doc, settings),
    authors: authors.map(({ name, url: u }) => ({ name, ...(u ? { url: u } : {}) })), dates: datesOf(ctx, doc?._type ?? type),
  })
  const { sources, ...rest } = meta
  if (authors.length && rest.openGraph?.type === 'article') rest.openGraph = { ...rest.openGraph, authors: authors.map((x) => x.url ?? x.name) }
  return {
    id: base, type, locale, tag: route?.tag ?? null, kind, isHome, site: siteId ?? null, url: pageUrl, applies, ...rest, ...(section ? { section } : {}), ...(authors.length ? { authors } : {}), ...(hidden ? { noPicture: hidden } : {}),
    ...(explain ? {
      sources: explainSources(ctx, sources, sd.info),
      siteSettings: { type: sd.info.type ?? null, field: sd.info.field ?? null, document: sd.id, found: sd.site.found, ...(sd.info.problem ? { problem: sd.info.problem.code } : {}) },
    } : {}),
    _identity: identityJsonLd(sd.site, { origin, assets, locale }),
    _page: kind === 'archive' ? `archive:${type}` : kind === 'app' ? `app:${route.route}` : kind === 'root' ? 'start' : null,
    // 0.44 (TES-414): what applyCard() needs to place a generated share card (pageMeta).
    _card: { ogSource: sources.ogImage ?? null, twitterOwn: sources.twitterImage?.level === 'document' && /twitterImage$/.test(String(sources.twitterImage.field)), twitterCardOwn: sources.twitterCard?.level === 'document' },
  }
}

/** An app page's language-relative path and public path, for its seoSite.pages[] entry (TES-359). */
function appPaths(route) {
  if (route?.kind !== 'app') return {}
  return { path: `/${(route.segments ?? []).join('/')}`, paths: [route.path] }
}

/**
 * A path the route index does not know (404) that the site's seoSite.pages[] lists: an app page such as /search,
 * as a synthetic `app` route (no alternates; the URL is the language root's origin plus the path). Null otherwise.
 */
function listedAppRoute(ctx, { path, site, perspective }) {
  let final
  try { final = resolveFinal(ctx, { path: pathOf(path), ...(site ? { site } : {}) }, perspective) } catch { return null }
  const miss = final?.result
  if (miss?.status !== 404) return null
  const p = pathOf(final.request.path)
  const root = resolvePath(ctx, { path: '/', ...(miss.site ? { site: miss.site } : {}), lang: miss.lang }, perspective)
  const rootPath = root ? pathOf(root.path) : '/'
  const inner = rootPath !== '/' && (p === rootPath || p.startsWith(`${rootPath}/`)) ? p.slice(rootPath.length) || '/' : p
  const settings = resolveSettings(ctx.options, miss.site || site || undefined)
  const sd = loadSiteDefaults(ctx, settings, { site: miss.site || site || undefined, lang: miss.lang, perspective })
  const page = pageOf(sd.site, { path: inner, paths: [p] })
  if (!page) return null
  const origin = originOfUrl(root?.url ?? '') || originOf(ctx, miss.site || site)
  const url = origin ? `${origin}${p}` : p
  return { status: 200, kind: 'app', site: miss.site, lang: miss.lang, tag: miss.tag, type: null, id: null, path: p, url, canonical: url, route: page.route,
    segments: inner.split('/').filter(Boolean), alternates: [], xDefault: null }
}

const ARTICLE_TYPES = new Set(['Article', 'BlogPosting', 'NewsArticle', 'TechArticle', 'LiveBlogPosting'])
const OWN_ARTICLES = new Set(ARTICLE_PRESETS)

/**
 * TES-558: the article's dates from the type's publishing dates (`options.dates`): `datePublished` from its published
 * field and `dateModified` from its updated field (the last significant update: minor changes leave it), on the GEO
 * plugin's Article, which otherwise reads publishedAt and the last save.
 */
function withDates(nodes, dates, doc) {
  const pub = dates?.published && typeof doc?.[dates.published] === 'string' ? doc[dates.published] : undefined
  const upd = dates?.updated && typeof doc?.[dates.updated] === 'string' ? doc[dates.updated] : undefined
  if (!pub && !upd) return nodes
  return nodes.map((n) => (isObj(n) && ARTICLE_TYPES.has(n['@type']) ? { ...n, ...(pub ? { datePublished: pub } : {}), ...(upd ? { dateModified: upd } : {}) } : n))
}

/**
 * TES-558: a page with a NewsArticle or LiveBlogPosting preset has one article node: the preset's, with the
 * generated Article's people (author, editor and contributor carry job titles and profiles there); the generated Article is dropped.
 * Returns `[own, answers]`, the page's nodes and the other answer nodes (FAQPage, HowTo).
 */
function mergeArticle(own, answers) {
  const i = own.findIndex((n) => isObj(n) && OWN_ARTICLES.has(n['@type']))
  if (i < 0) return [own, answers]
  const g = answers.find((n) => isObj(n) && ARTICLE_TYPES.has(n['@type']))
  const people = g ? Object.fromEntries(['author', 'editor', 'contributor'].filter((k) => g[k] !== undefined).map((k) => [k, g[k]])) : {}
  return [own.map((n, j) => (j === i ? { ...n, ...people } : n)), answers.filter((n) => !(isObj(n) && ARTICLE_TYPES.has(n['@type'])))]
}

/**
 * metaFor() with the generated share card in its place (0.44, TES-414): after the document's own seo.ogImage. A draft
 * names the card it gets once it is published, so the Studio's previews and seo_meta show what networks will get.
 * `{ meta, who }`: `who` is the site's publisher node.
 */
function metaWithCard(ctx, args) {
  const { _identity: who, _card: placing, _page: page, ...found } = metaFor(ctx, args)
  const card = found.id && found.kind === 'document' ? shareCard(ctx, { id: found.id, lang: found.locale, site: found.site ?? args.site, perspective: args.perspective ?? 'published' }) : page ? pageCard(ctx, page, found) : null
  return { meta: card ? applyCard(found, card, placing) : found, who }
}

/**
 * metaFor() plus the answer markup of the AI visibility part (Article, FAQPage, HowTo) for published documents, so a
 * website renders one `jsonLd` array in one script. The Article points at the site identity's `@id` (TES-354).
 */
export async function pageMeta(ctx, args) {
  const { meta, who } = metaWithCard(ctx, args)
  if (!meta.id || (args.perspective ?? 'published') !== 'published') return meta
  const answers = answerJsonLd(ctx, { id: meta.id, lang: meta.locale, site: meta.site ?? args.site })
  const publisher = who ? { '@type': who['@type'], ...(who['@id'] ? { '@id': who['@id'] } : {}), name: who.name, ...(who.url ? { url: who.url } : {}), ...(who.logo ? { logo: who.logo } : {}) } : null
  const withPublisher = answers.map((n) => (publisher && n && ARTICLE_TYPES.has(n['@type']) && !n.publisher ? { ...n, publisher } : n))
    // 0.44 (TES-424): the primary category is the Article's section.
    .map((n) => (meta.section?.title && n && ARTICLE_TYPES.has(n['@type']) && !n.articleSection ? { ...n, articleSection: meta.section.title } : n))
  // TES-560: the Article, FAQPage and HowTo say where the text came from too (digitalSourceType).
  const published = loadDocs(ctx, [meta.id], 'published').get(meta.id)
  const ai = published?._ai
  const typeDef = published ? ctx.schema?.type?.(published._type) : null
  // TES-558: one article node (a NewsArticle or LiveBlogPosting preset wins over the generated Article), the type's
  // dates on it, and the paywalled-content markup from the document's isAccessibleForFree.
  const [own, rest] = mergeArticle(meta.jsonLd, withDates(withPublisher, datesOf(ctx, published?._type), published))
  const selectors = resolveSettings(ctx.options, meta.site ?? undefined).paywallSelectors
  // TES-567: the corrections log (options.corrections): CorrectionComment nodes, and dateModified when the type keeps no updated date.
  const fix = (list, types) => withAccess(withCorrections(list, typeDef, published, types), published, selectors, types)
  // Where agents find the page as Markdown (rel="alternate" in the page's head).
  const markdown = ctx.parts.ai && ctx.options?.markdown !== false && published && meta.url ? markdownUrl(meta.url) : null
  return { ...meta, ...(markdown ? { alternates: { ...meta.alternates, markdown } } : {}), jsonLd: withAiSource([...fix(own, OWN_ARTICLES), ...fix(rest, ARTICLE_TYPES)], ai) }
}

/**
 * What a website's root layout needs (`GET /plugins/seo/:pid/site`, `seo.siteMetadata()`): the site name, the title
 * default and template (Next's `%s` form), the description, Open Graph and X defaults, robots defaults, verification
 * codes, `metadataBase`, and the WebSite + Organization/Person JSON-LD with `@id`s (`identity` is the publisher node
 * other plugins reference).
 */
export function siteMeta(ctx, { site, lang, perspective = 'published' } = {}) {
  needRoutes(ctx)
  const known = (() => { try { return ctx.routes.sites() } catch (e) { if (e?.status) throw e; return [] } })()
  const s = site ? known.find((x) => x.id === site) : known[0]
  if (site && !s) throw new SeoError(404, 'seo_unknown_site', `Unknown site "${site}"`, `Sites of this project: ${known.map((x) => x.id).filter(Boolean).join(', ') || 'none (omit ?site=)'}`)
  const siteId = s?.id || undefined
  const settings = resolveSettings(ctx.options, siteId)
  const l = lang && (!s?.languages?.length || s.languages.includes(lang)) ? lang : s?.defaultLanguage
  const root = resolvePath(ctx, { path: '/', ...(siteId ? { site: siteId } : {}), ...(l ? { lang: l } : {}) }, perspective)
  const locale = root?.lang ?? l ?? langsFor(ctx, siteId).defaultLanguage
  const sd = loadSiteDefaults(ctx, settings, { site: siteId, lang: locale, perspective })
  const hidden = noPicture(ctx)
  const assets = hidden ? {} : loadAssets(ctx, siteImageRefs(sd.site))
  const origin = originOfUrl(root?.url ?? '') || originOfUrl(s?.url ?? '') || originOf(ctx, siteId)
  const tag = root?.tag ?? locale
  const x = sd.site
  const vars = { siteName: x.siteName, sep: x.separator, tagline: x.tagline }
  const whole = imageOf(x.image, assets, locale)
  const image = whole && sharePictures(ctx)(x.image, whole, assets[x.image.asset._ref ?? x.image.asset._id])
  const alternates = languagesOf(root)
  const others = Object.keys(alternates).filter((k) => k !== 'x-default' && k !== tag)
  return {
    site: siteId ?? null, lang: locale, tag, metadataBase: origin || null, siteName: x.siteName, tagline: x.tagline,
    title: { default: x.siteName ? applyTemplate(HOME_TEMPLATE, vars) : '', template: applyTemplate(x.titleTemplate, { ...vars, title: '%s' }) },
    description: x.description,
    openGraph: { type: 'website', ...(x.siteName ? { siteName: x.siteName } : {}), ...(ogLocale(tag) ? { locale: ogLocale(tag) } : {}), ...(ogLocales(others).length ? { alternateLocale: ogLocales(others) } : {}), images: image ? [image] : [] },
    twitter: { card: image ? 'summary_large_image' : 'summary', ...(x.xHandle ? { site: x.xHandle } : {}), images: image ? [image.url] : [] },
    robots: { index: true, follow: true, 'max-image-preview': x.robots.maxImagePreview, ...(x.robots.maxSnippet !== undefined ? { 'max-snippet': x.robots.maxSnippet } : {}) },
    verification: settings.verification,
    jsonLd: siteJsonLd(x, { origin, assets, tag, locale }),
    identity: identityJsonLd(x, { origin, assets, locale }),
    siteSettings: { type: sd.info.type ?? null, field: sd.info.field ?? null, document: sd.id, found: x.found },
    ...(hidden ? { noPicture: hidden } : {}),
  }
}

/** robots rules for a site (Next `MetadataRoute.Robots` shape). */
export function robotsOf(ctx, { site, host } = {}) {
  const settings = resolveSettings(ctx.options, site)
  const sites = sitesOf(ctx)
  const origins = site ? [originOf(ctx, site)] : sites.length ? [sites[0].url] : []
  // 0.98: when Separe serves the sitemap, robots.txt cross-submits Separe's URL (with the request's host, if given).
  // TES-558: the Google News sitemap joins it when the site lists news types.
  return robotsFor(settings, { sitemapUrls: [...sitemapUrlsFor(settings, origins, { cmsUrl: cmsSitemapUrl(ctx, site, host) }), ...newsSitemapUrlsFor(settings, origins, { cmsUrl: cmsNewsSitemapUrl(ctx, site) })] })
}

// ------------------------------------------------------------------ the Google News sitemap (TES-558)

/** Separe's own news sitemap route of a site, absolute (`?dataset=` when it is not production). */
export function cmsNewsSitemapUrl(ctx, site, lang) {
  const q = new URLSearchParams()
  if (site) q.set('site', site)
  if (lang) q.set('lang', lang)
  const ds = ctx.dataset?.name
  if (ds && ds !== 'production') q.set('dataset', ds)
  return `${ctx.publicUrl ?? ''}/plugins/seo/${encodeURIComponent(ctx.project.id)}/news-sitemap.xml${q.size ? `?${q}` : ''}`
}

/**
 * A site's Google News sitemap (TES-558): the published pages of the news types (SEO › Structured data › Google News)
 * that the caller may read, published in the last two days, newest first, at most 1,000, in every language of the
 * site or in `lang`. Pages the sitemap leaves out (noindex, left out, canonical elsewhere) are left out here too; the
 * types SEO does not apply to (private ones never) are skipped. The publication name is the setting, else the site
 * name in the page's language. Throws seo_news_sitemap_off without news types, seo_news_no_publication_name when a
 * listed page's language has no name.
 */
export function newsSitemap(ctx, { site, lang, now = Date.now() } = {}) {
  needRoutes(ctx)
  const effSite = site || sitesOf(ctx)[0]?.id
  const settings = resolveSettings(ctx.options, effSite)
  const news = settings.news
  if (!news.types.length) {
    throw new SeoError(404, 'seo_news_sitemap_off', `There is no Google News sitemap${effSite ? ` for the site ${effSite}` : ''}: no document type is listed for it`,
      'An admin lists the news types: update_plugin_settings { plugin: "seo", section: "structured", values: { news: { types: ["post"] } } } (one site: values: { sites: [{ site, news }] }), or Settings › Modules & plugins › SEO › Structured data')
  }
  const { applies } = appliesOf(ctx)
  const types = news.types.filter((t) => applies(t))
  const extractOf = extractMemo()
  const i18n = textOpts(ctx, null)
  const dates = new Map(types.map((t) => [t, datesOf(ctx, t)?.published]))
  const rows = types.length ? coreRows(ctx, { site, origin: originOf(ctx, site) }).filter((r) => r.id && types.includes(r.type) && (!lang || r.lang === lang)) : []
  const docs = loadDocs(ctx, rows.map((r) => r.id), 'published')
  const hidden = hiddenTypes(ctx, loadSiteDefaults(ctx, settings, { site: effSite, perspective: 'published' }), effSite)
  // The date first: an archive has many pages and few of the last two days, and only those are read in full.
  const recent = (r) => { const at = Date.parse(publishedOf(docs.get(r.id), dates.get(r.type), r.lang) ?? ''); return at >= now - NEWS_WINDOW_MS && at <= now }
  const kept = rows.filter((r) => { if (!recent(r) || hidden.page(r.type, r.id)) return false; const why = exclusionReason(r, docs.get(r.id), settings, i18n, { extractOf }); return !why || why === 'type_excluded' })
  const entries = newsEntries(kept, {
    types, docs, now,
    info: (r, doc) => ({ title: extract(doc, { seoField: settings.seoField, locale: r.lang, ...textOpts(ctx, doc, settings) }).title.value, published: publishedOf(doc, dates.get(r.type), r.lang) }),
  })
  const names = new Map()
  const nameOf = (l) => {
    if (news.publicationName) return news.publicationName
    if (!names.has(l)) names.set(l, loadSiteDefaults(ctx, settings, { site: effSite, lang: l ?? undefined, perspective: 'published' }).site.siteName || '')
    return names.get(l)
  }
  const nameless = [...new Set(entries.filter((e) => !nameOf(e.lang)).map((e) => e.lang ?? 'the default language'))]
  if (nameless.length) {
    throw new SeoError(422, 'seo_news_no_publication_name', `The Google News sitemap has no publication name for ${nameless.join(', ')}`,
      'Set the publication name as Google News shows it: update_plugin_settings { plugin: "seo", section: "structured", values: { news: { publicationName: "…" } } } (admin), or a site name in the site settings (seoSite.siteName)')
  }
  return {
    site: effSite ?? null, lang: lang ?? null, types, publicationName: news.publicationName || null,
    window: { from: new Date(now - NEWS_WINDOW_MS).toISOString(), to: new Date(now).toISOString() }, limit: NEWS_LIMIT, total: entries.length,
    urls: entries.map((e) => ({ ...e, publicationName: nameOf(e.lang) })),
  }
}

/** The news sitemap in seo_sitemap_check (TES-558): settings, the URL to submit and the first listed pages, or null. */
function newsCheck(ctx, site, settings) {
  if (!settings.news.types.length) return null
  const sites = sitesOf(ctx)
  const origin = site ? originOf(ctx, site) : sites[0]?.url ?? ''
  const cmsUrl = cmsNewsSitemapUrl(ctx, site)
  const submitUrl = settings.sitemap.servedFrom === 'separe' || !origin ? cmsUrl : `${origin}/news-sitemap.xml`
  const out = { types: settings.news.types, publicationName: settings.news.publicationName || null, submitUrl, cmsUrl }
  try {
    const n = newsSitemap(ctx, { site })
    return { ...out, total: n.total, urls: n.urls.slice(0, 20).map(({ url, id, type, lang, title, publicationDate }) => ({ url, id, type, lang, title, publicationDate })) }
  } catch (e) {
    if (!(e instanceof SeoError)) throw e
    return { ...out, total: 0, urls: [], error: { code: e.code, message: e.message, hint: e.hint } }
  }
}

/** Problems of the news settings (TES-558): unknown types, types SEO does not apply to, types without a publication date. */
function newsIssues(ctx, settings, applied, siteName) {
  const out = []
  for (const t of settings.news.types) {
    const r = applied.row(t)
    if (!r) { out.push({ code: 'news_unknown_type', severity: 'warning', path: 'options.news.types', message: `"${t}" is not a document type of this schema.`, fix: 'Remove it from the news types.' }); continue }
    if (!applied.applies(t)) { out.push({ code: 'news_type_not_applicable', severity: 'warning', path: 'options.news.types', message: `${r.title} (${t}) is in the news types, but SEO does not apply to it: ${REASONS[r.reason] ?? r.reason}. Its pages are not in the news sitemap.`, fix: r.reason === 'private_type' ? 'Remove it: private types are never public.' : `Turn SEO on for it (seo_configure { "types": { "${t}": true } }), or remove it.` }); continue }
    const def = ctx.schema?.type?.(t)
    const field = datesOf(ctx, t)?.published
    if (!field && !(def?.fields ?? []).some((f) => f?.name === 'publishedAt')) out.push({ code: 'news_type_without_date', severity: 'warning', path: 'options.news.types', message: `${r.title} (${t}) has no published date (options.dates.published or a publishedAt field), so none of its pages enter the news sitemap.`, fix: 'Turn on publishing dates for the type (options.dates: { published: "publishedAt" }).' })
  }
  if (settings.news.types.length && !settings.news.publicationName && !siteName) out.push({ code: 'news_no_publication_name', severity: 'warning', path: 'options.news.publicationName', message: 'The Google News sitemap has no publication name: the setting is empty and the site has no site name.', fix: 'Set the publication name exactly as Google News shows it (update_plugin_settings { plugin: "seo", section: "structured", values: { news: { publicationName } } }).' })
  return out
}

/** The schema snippet that adds site defaults to a project (the empty state and the `no_site_settings` fix). */
export const SITE_SNIPPET = `defineType({
  name: 'siteSettings', type: 'document', singleton: 'perSite', title: 'Site settings',
  groups: [{ name: 'seo', title: 'SEO' }],
  fields: [
    defineField({ name: 'siteName', type: 'string', localized: true }),
    defineField({ name: 'seo', type: 'seoSite', group: 'seo' }),
  ],
})`

const SEVERITY = { no_site_settings: 'warning', ambiguous_site_settings: 'error', settings_type_not_found: 'error', settings_type_not_singleton: 'error', settings_field_not_seo_site: 'error' }

/**
 * The SEO settings in effect for a site and language and their problems: plugin options (cross-field rules, removed
 * keys) and the site defaults (where they live, whether the website can read them, and the values). `issues[]` carry
 * `code`, `severity` (error | warning | info), `path`, `message` and `fix`; `valid` is false when one is an error.
 */
export function settingsCheck(ctx, { site, lang } = {}) {
  const issues = checkOptions(ctx.options).map((i) => ({ code: i.code ?? 'invalid_option', severity: i.code === 'removed_option' ? 'warning' : 'error', path: `options.${i.path}`, message: i.message,
    fix: i.code === 'removed_option' ? (/appliesTo|sitemap/.test(i.message) ? 'Set the types with seo_configure { "types": { … } } (or Settings › Modules & plugins › SEO › Configure › Content types), then remove the old option.' : 'Move the value into the site settings, then remove the option (update_plugin_settings { plugin: "seo", section, values: { <option>: null } }).') : 'Fix the option under Settings › Modules & plugins › SEO.' }))
  const applied = appliesOf(ctx)
  issues.push(...appliesIssues(ctx, applied))
  const known = ctx.routes ? (() => { try { return ctx.routes.sites() } catch { return [] } })() : []
  const siteId = site ?? (known[0]?.id || undefined)
  if (site && known.length && !known.some((x) => x.id === site)) throw new SeoError(404, 'seo_unknown_site', `Unknown site "${site}"`, `Sites of this project: ${known.map((x) => x.id).filter(Boolean).join(', ')}`)
  const settings = resolveSettings(ctx.options, siteId)
  const info = settingsTypeOf(ctx, settings)
  const docId = settingsDocId(info, siteId)
  const where = { type: info.type ?? null, field: info.field ?? null, title: info.title ?? null, singleton: info.singleton ?? null, private: !!info.private, candidates: info.candidates, document: docId, exists: false, hasDraft: false }
  let siteDefaults = null
  let homepage = null
  let pages = []
  if (info.problem) {
    issues.push({ code: info.problem.code, severity: SEVERITY[info.problem.code] ?? 'error', path: info.problem.code === 'no_site_settings' ? null : 'options.settingsType', message: info.problem.message,
      fix: info.problem.code === 'no_site_settings' ? `Add a seoSite field to the site settings singleton (one per site with singleton: "perSite"):\n${SITE_SNIPPET}` : 'Pick the settings type and field with the settingsType option (admin).' })
  } else if (ctx.content) {
    if (info.private) issues.push({ code: 'settings_type_private', severity: 'warning', path: null, message: `"${info.type}" is private: anonymous website calls (/meta, /site) cannot read it and get the built-in defaults.`, fix: 'Make the settings type public, or have the website call the SEO routes with a content:read token.' })
    const { lang: l } = langsFor(ctx, siteId, lang)
    const sd = loadSiteDefaults(ctx, settings, { site: siteId, lang: l, perspective: 'published' })
    where.exists = !!sd.doc
    where.hasDraft = !!(docId && ctx.content.getDocument(`drafts.${docId}`))
    if (!sd.doc) issues.push({ code: 'no_settings_document', severity: 'warning', path: null, message: `There is no published "${docId}" document${siteId ? ` for the site ${siteId}` : ''}.`, fix: info.singleton === 'perSite' ? `Create it: create_document { type: "${info.type}", site: "${siteId}" }, fill seo, then publish.` : `Create it: create_document { type: "${info.type}" }, fill seo, then publish.` })
    else if (!sd.site.found) issues.push({ code: 'no_site_defaults', severity: 'warning', path: info.field, message: `"${docId}" has an empty ${info.field} field.`, fix: 'Fill the site name, tagline, description and share image.' })
    if (where.hasDraft) issues.push({ code: 'unpublished_changes', severity: 'info', path: null, message: `"${docId}" has unpublished changes; the website uses the published version.`, fix: 'Publish the settings document.' })
    if (sd.doc) issues.push(...checkSite(sd.site, { raw: sd.doc?.[info.field] ?? null, descriptionMin: settings.descriptionMin, descriptionMax: settings.descriptionMax }))
    const assets = loadAssets(ctx, siteImageRefs(sd.site))
    siteDefaults = { ...sd.site, lang: l, image: imageOf(sd.site.image, assets, l), logo: imageOf(sd.site.logo, assets, l), types: Object.fromEntries(Object.entries(sd.site.types).map(([k, v]) => [k, { ...v, image: imageOf(v.image, assets, l) }])),
      pages: sd.site.pages.map((p) => ({ ...p, image: imageOf(p.image, assets, l) })) }
    // The homepage preview is a bonus: a project without routes (no languages or permalinks yet) has none.
    try { homepage = metaWithCard(ctx, { home: true, lang: l, site: siteId, explain: true }).meta } catch (e) { if (!(e instanceof SeoError)) ctx.log?.warn?.(`The homepage preview failed: ${e?.message ?? e}`) }
    pages = appPagesCheck(ctx, { site: siteId, lang: l, sd, issues, field: info.field })
    // Per-type defaults for a type SEO does not apply to are kept but never used.
    for (const [t] of Object.entries(sd.site.types ?? {})) {
      const r = applied.row(t)
      if (!applied.applies(t)) issues.push({ code: 'site_type_not_applicable', severity: 'info', path: `${info.field}.types`, message: `The content type defaults for ${r ? `${r.title} (${t})` : `"${t}"`} are not used: ${r ? REASONS[r.reason] ?? r.reason : 'there is no such document type'}.`, fix: r && !r.locked ? `Turn SEO on for it (seo_configure { "types": { "${t}": true } }), or remove the entry.` : 'Remove the entry.' })
    }
  }
  issues.push(...newsIssues(ctx, settings, applied, siteDefaults?.siteName)) // TES-558
  return { valid: !issues.some((i) => i.severity === 'error'), site: siteId ?? null, issues, settings, types: applied.rows, siteSettings: where, siteDefaults, homepage, appRoutes: appRoutesOf(ctx), pages, snippet: SITE_SNIPPET }
}

/** Problems in the applies-to list: unknown types, private types and types the schema decides, listed in the option. */
function appliesIssues(ctx, applied) {
  const out = []
  const list = appliesOption(ctx.options)
  const field = resolveSettings(ctx.options).seoField
  for (const [key, names] of [['on', list.on], ['off', list.off]]) {
    for (const t of names) {
      const r = applied.row(t)
      if (!r) out.push({ code: 'applies_to_unknown_type', severity: 'warning', path: `options.appliesTo.${key}`, message: `"${t}" is not a document type of this schema.`, fix: `Remove it: seo_configure { "types": { "${t}": null } }.` })
      else if (r.source === 'private') out.push({ code: 'applies_to_private_type', severity: 'warning', path: `options.appliesTo.${key}`, message: `${r.title} (${t}) is private: private types never get SEO, whatever the list says.`, fix: 'Remove it from the list.' })
      else if (r.source === 'code') out.push({ code: 'applies_to_set_in_code', severity: 'info', path: `options.appliesTo.${key}`, message: `The schema decides for ${r.title} (${t}) (options.seo), so this entry has no effect.`, fix: 'Remove it, or change options.seo in code.' })
    }
  }
  // A seo field on a private type is never used (no tab, no audit, no metadata): it only confuses editors.
  for (const t of applied.types) {
    if (t?.type !== 'document' || t.plugin || t.visibility !== 'private' || t.perDocumentVisibility === true) continue
    if ((t.fields ?? []).some((f) => f?.type === 'seo' || f?.name === field)) out.push({ code: 'seo_field_on_private_type', severity: 'warning', path: null, message: `${t.title ?? t.name} (${t.name}) is private but has a ${field} field: private types never get SEO, so the field is never used.`, fix: `Remove the ${field} field from ${t.name} in code and deploy the schema.` })
  }
  return out
}

/**
 * Switch document types on or off for SEO (admin; seo_configure): `types` is `{ post: true, tag: false, author: null }`
 * (null goes back to the default) and is saved as `appliesTo`. Private types and types the schema decides cannot be
 * switched. `dryRun` returns the result without saving. Every other option is written through the settings pages.
 */
export async function configure(ctx, { types, dryRun = false } = {}) {
  if (!isObj(types) || !Object.keys(types).length || Object.values(types).some((v) => v !== true && v !== false && v !== null)) throw new SeoError(400, 'bad_request', 'types maps document type names to true (on), false (off) or null (the default)', 'e.g. { "types": { "tag": false, "landing": true } }; other options: update_plugin_settings { plugin: "seo", section }')
  const before = ctx.options ?? {}
  let appliesTo
  try { appliesTo = withTypes(before, ctx.schema?.types?.() ?? [], types, { settings: ctx.project.settings ?? {} }) } catch (e) {
    if (e?.code === 'private_type') throw new SeoError(422, 'seo_private_type', e.message, 'Private types never get SEO; nothing can turn it on')
    if (e?.code === 'type_locked') throw new SeoError(409, 'seo_type_locked', e.message, 'The schema\'s options.seo wins over the settings')
    if (e?.code === 'unknown_type') throw new SeoError(404, 'seo_unknown_type', e.message, 'seo_settings_check lists the document types (types[])')
    throw e
  }
  const changed = JSON.stringify(before.appliesTo ?? null) !== JSON.stringify(appliesTo) ? ['appliesTo'] : []
  const options = dryRun ? { ...before, appliesTo } : changed.length ? (await ctx.configure({ options: { appliesTo } })).options : before
  if (!dryRun && changed.length) ctx.audit('configure', { changed })
  return { dryRun: !!dryRun, changed, appliesTo: appliesOption(options), types: appliesOf(ctx, options).rows }
}

/** The app routes of the project: the keys of Settings › Languages & URLs › pathnames, with their localized paths. */
export function appRoutesOf(ctx) {
  const p = ctx.project.settings?.i18n?.pathnames
  if (!p || typeof p !== 'object' || Array.isArray(p)) return []
  return Object.entries(p).map(([route, byLang]) => ({ route, paths: byLang && typeof byLang === 'object' ? byLang : {}, params: /\{[^}]+\}/.test(route) }))
}

/**
 * The seoSite.pages[] entries of a site (TES-359), resolved: which page each route is (`app`: a pathnames route or
 * a path the app serves; another kind means a document or archive owns the URL and the entry is ignored), its URL and
 * its metadata with sources. Adds `page_route_not_app` to `issues`.
 */
function appPagesCheck(ctx, { site, lang, sd, issues, field }) {
  const raw = Array.isArray(sd.doc?.[field]?.pages) ? sd.doc[field].pages : []
  return sd.site.pages.map((page) => {
    const path = `${field}.pages[${page.index}]`
    let final = null
    try { final = /\{[^}]+\}/.test(page.route) ? null : resolveFinal(ctx, { path: page.route, ...(site ? { site } : {}), lang }, 'published') } catch { final = null }
    const r = final?.result
    const kind = r?.status === 200 ? r.kind : /\{[^}]+\}/.test(page.route) ? 'app' : 'path'
    const out = { index: page.index, key: raw[page.index]?._key ?? null, route: page.route, path, kind, url: r?.status === 200 ? r.url : null, meta: null }
    if (r?.status === 200 && r.kind !== 'app') {
      const what = r.kind === 'document' ? `the ${r.type} document ${r.id}` : r.kind === 'archive' ? `the ${r.type} archive` : 'the language root'
      issues.push({ code: 'page_route_not_app', severity: 'warning', path: `${path}.route`, message: `${page.route} is ${what}; its own SEO fields${r.kind === 'archive' ? ' (Content types)' : ''} apply and this entry is ignored.`, fix: 'Remove the entry, or point it at a route the app renders itself.' })
      return out
    }
    // A path the route index does not know: the public path in this language is the language root plus the route.
    const rootPath = r?.status === 200 ? null : (() => { try { return pathOf(resolvePath(ctx, { path: '/', ...(site ? { site } : {}), lang }, 'published')?.path ?? '/') } catch { return '/' } })()
    const at = r?.status === 200 ? r.path : final ? (rootPath === '/' ? page.route : `${rootPath}${page.route}`) : null
    if (at) {
      try { const { _identity, _card, _page, id: _id, ...m } = metaFor(ctx, { path: at, site, explain: true }); out.meta = { title: m.title, description: m.description, robots: m.robots, canonical: m.canonical, image: m.openGraph?.images?.[0] ?? null, sources: m.sources } } catch (e) { if (!(e instanceof SeoError)) throw e }
    }
    return out
  })
}

/**
 * What the Studio panel and the `seo` field need besides the document they already have: its route (kind, homepage,
 * language tag, URL, alternates), the site defaults (raw, resolved in the browser as the editor types), other
 * keyphrases and asset alt texts. Drafts perspective: what the editor sees.
 */
export async function panelContext(ctx, { id, locale, site }) {
  const base = String(id).replace(/^drafts\./, '')
  const doc = currentDoc(ctx, base)
  if (doc) needApplies(ctx, doc._type)
  let route = null
  try { route = routeFor(ctx, { id: base, lang: locale, site, perspective: 'drafts' }).route } catch (e) { if (!(e instanceof SeoError)) throw e }
  const siteId = route?.site || site || undefined
  const settings = resolveSettings(ctx.options, siteId)
  const lang = route?.lang ?? locale
  const sd = loadSiteDefaults(ctx, settings, { site: siteId, lang, perspective: 'drafts' })
  const refs = doc ? extract(doc, { seoField: settings.seoField }).images.map((i) => i.ref) : []
  const assets = loadAssets(ctx, [...refs, ...siteImageRefs(sd.site)], lang)
  const field = sd.info.field
  const type = doc?._type ?? route?.type ?? null
  const own = doc ? keyphraseOf(doc, { seoField: settings.seoField, locale, ...textOpts(ctx, null) }) : ''
  return {
    url: route?.url ?? null, alternates: languagesOf(route), siteHosts: hostsOf(ctx), sites: sitesOf(ctx),
    route: route ? { kind: route.kind, isHome: isHomeRoute(route), site: route.site, lang: route.lang, tag: route.tag, url: route.url, canonical: route.canonical } : null,
    siteSettings: {
      type: sd.info.type ?? null, field: field ?? null, title: sd.info.title ?? null, document: sd.id, exists: !!sd.doc, ...(sd.info.problem ? { problem: sd.info.problem.code } : {}),
      // Only what the resolver reads: the seoSite value and the document's own name and tagline fields.
      value: sd.doc ? { _id: sd.doc._id, ...(field ? { [field]: sd.doc[field] } : {}), siteName: sd.doc.siteName, title: sd.doc.title, name: sd.doc.name, tagline: sd.doc.tagline } : null,
      langs: sd.langs,
    },
    typeTitle: typeTitleOf(ctx, type),
    // 0.44 (TES-421): how the Studio reads the per-language SEO texts (as on the website).
    i18n: { defaultLocale: textOpts(ctx, null).defaultLocale ?? null, fallbacks: textOpts(ctx, null).fallbacks ?? {}, titleField: (type && ctx.schema?.titleField?.(type)) || null },
    // TES-1020: only the documents that compete with this one; the Studio asks for a keyphrase typed since (GET /keyphrases?keyphrase=).
    keyphrase: own, otherKeyphrases: settings.keyphrase && own ? keyphraseUses(ctx, settings.seoField, appliesOf(ctx).applies, { id: base, wanted: [own] }) : [],
    // TES-563: what is wrong with the links of the stored document; the analysis counts those the editor still shows.
    linkIssues: documentLinkIssues(ctx, doc, { site: siteId, settings }),
    // TES-742: the Share images card for the type ({ prefer, template }), or null: the analysis counts it.
    card: doc ? typeCards(ctx, [doc]).get(doc._type) ?? null : null,
    ...(noPicture(ctx) ? { noPicture: noPicture(ctx) } : {}),
    assets, settings,
  }
}

/** Site defaults and homepage flags of the documents an analysis covers, cached per language. */
function siteContext(ctx, settings, site) {
  const cache = new Map()
  return (lang) => {
    const key = lang ?? ''
    if (!cache.has(key)) {
      const sd = loadSiteDefaults(ctx, settings, { site, lang, perspective: 'drafts' })
      let homeId = null
      try { homeId = routeFor(ctx, { home: true, lang, site }).route?.id ?? null } catch { homeId = null }
      cache.set(key, { site: sd.site, homeId })
    }
    return cache.get(key)
  }
}

/**
 * TES-688: the facts of the `author` check (analyze.js authorFacts) through the core: ctx.schema.authorship names the
 * field, ctx.schema.authorsOf reads the people. Null for a type without authors and on servers without ctx.schema.authorship.
 * One reader per request: the field's title is looked up once per type.
 */
export function authorshipReader(ctx) {
  const fields = new Map()
  return (doc) => {
    const type = String(doc?._type ?? '')
    if (!fields.has(type)) {
      const a = ctx.schema?.authorship?.(type) ?? null
      const title = a ? ctx.schema.type?.(type)?.fields?.find((f) => f?.name === a.field)?.title : undefined
      fields.set(type, a ? { field: a.field, ...(typeof title === 'string' && title ? { title } : {}) } : null)
    }
    const at = fields.get(type)
    return at ? authorFacts(at, ctx.schema.authorsOf?.(doc)) : null
  }
}

/** Analysis of one document (its draft when there is one), with the site defaults, the homepage rules and the share card. */
export async function analyzeDocument(ctx, { id, locale, site }) {
  const doc = currentDoc(ctx, id)
  if (!doc) throw new SeoError(404, 'not_found', `Document ${String(id).replace(/^drafts\./, '')} not found`, 'Pass a document id (find it with query or search_documents)')
  const { applies } = needApplies(ctx, doc._type)
  const settings = resolveSettings(ctx.options, site)
  const lang = locale ?? doc._lang ?? ctx.project.settings?.i18n?.defaultLanguage ?? 'en'
  const lo = textOpts(ctx, doc, settings)
  const x = extract(doc, { seoField: settings.seoField, locale: lang, ...lo })
  const row = coreRows(ctx, { site, origin: originOf(ctx, site) }).find((r) => r.id === x.id && (!locale || r.lang === lang))
  const assets = loadAssets(ctx, x.images.map((i) => i.ref), lang)
  const assetAlts = Object.fromEntries(Object.entries(assets).map(([k, a]) => [k, a.alt]))
  const sc = siteContext(ctx, settings, site)(lang)
  const card = typeCards(ctx, [doc]).get(doc._type) ?? null // TES-742: the generated share card counts
  return {
    ...analyze(doc, { settings, locale: lang, ...lo, url: row?.url, otherKeyphrases: settings.keyphrase ? keyphrases(ctx, settings.seoField, applies) : undefined, linkIssues: documentLinkIssues(ctx, doc, { site: row?.site ?? site, settings }), siteHosts: hostsOf(ctx), assetAlts, site: sc.site, isHome: sc.homeId === x.id, featuredImage: featuredOf(ctx, doc._type), card, noPicture: !!noPicture(ctx), authorship: authorshipReader(ctx)(doc), dates: datesOf(ctx, doc._type) }),
    url: row?.url ?? null, isDraft: String(doc._id).startsWith('drafts.'), isHome: sc.homeId === x.id,
  }
}

/** Site audit: analyses every routable document of the covered types (up to `limit`) and groups the issues. */
export async function auditSite(ctx, { type, site, lang, limit = 200 } = {}) {
  const settings = resolveSettings(ctx.options, site)
  const { applies } = type ? needApplies(ctx, type) : appliesOf(ctx)
  // 0.44 (TES-421): `lang` audits the pages of one language (SEO texts are per language in field-level types).
  const rows = coreRows(ctx, { site, origin: originOf(ctx, site) }).filter((r) => r.id && (!type || r.type === type) && (!lang || r.lang === lang) && applies(r.type))
  const byId = new Map()
  for (const r of rows) if (!byId.has(r.id)) byId.set(r.id, r)
  const ids = [...byId.keys()].slice(0, Math.min(Math.max(1, limit), 1000))
  const docs = loadDocs(ctx, ids, 'drafts')
  const assets = loadAssets(ctx, [...docs.values()].flatMap((d) => extract(d, { seoField: settings.seoField }).images.map((i) => i.ref)))
  const assetAlts = Object.fromEntries(Object.entries(assets).map(([k, a]) => [k, a.alt]))
  const kps = settings.keyphrase ? keyphrases(ctx, settings.seoField, applies) : undefined
  const siteOf = siteContext(ctx, settings, site)
  const authorshipOf = authorshipReader(ctx) // TES-688
  const cards = typeCards(ctx, [...docs.values()]) // TES-742: the generated share card per type
  const results = []
  const titles = new Map()
  const descs = new Map()
  for (const id of ids) {
    const doc = docs.get(id)
    if (!doc) continue
    const r = byId.get(id)
    const sc = siteOf(r.lang)
    const home = { site: sc.site, isHome: sc.homeId === id }
    const lo = textOpts(ctx, doc, settings)
    const a = analyze(doc, { settings, locale: r.lang, ...lo, url: r.url, otherKeyphrases: kps, siteHosts: hostsOf(ctx), assetAlts, featuredImage: featuredOf(ctx, doc._type), card: cards.get(doc._type) ?? null, noPicture: !!noPicture(ctx), authorship: authorshipOf(doc), dates: datesOf(ctx, doc._type), ...home })
    const x = extract(doc, { seoField: settings.seoField, locale: r.lang, ...lo })
    const t = effectiveTitle(x, settings, home).text.toLowerCase()
    const dsc = effectiveDescription(x, settings, home).text.toLowerCase()
    if (t) titles.set(t, [...(titles.get(t) ?? []), id])
    if (dsc) descs.set(dsc, [...(descs.get(dsc) ?? []), id])
    results.push({ id, type: r.type, lang: r.lang ?? null, url: r.url, title: a.title.text, hasMetaTitle: !!x.metaTitle, hasMetaDescription: !!x.metaDescription, score: a.score, rating: a.rating, readabilityScore: a.readabilityScore, noIndex: a.robots.noIndex,
      problems: a.checks.filter((c) => c.status === 'problem').map((c) => ({ id: c.id, message: c.message, fix: c.fix, path: c.path })),
      improvements: a.checks.filter((c) => c.status === 'improve').length, missingAuthor: a.checks.some((c) => c.id === 'author' && c.status !== 'good'), suggestions: a.suggestions })
  }
  const issues = []
  const group = (code, severity, message, fix, documents) => documents.length && issues.push({ code, severity, message, fix, count: documents.length, documents: documents.slice(0, 50) })
  group('missing_meta_title', 'warning', 'Documents without an SEO title (the title template is used).', 'Write titles, or run seo_audit { id } and apply its suggestions.', results.filter((r) => !r.hasMetaTitle).map((r) => r.id))
  group('missing_meta_description', 'warning', 'Documents without a meta description.', 'Write descriptions, or run seo_audit { id } and apply its suggestions.', results.filter((r) => !r.hasMetaDescription).map((r) => r.id))
  for (const [t, list] of titles) if (list.length > 1) group('duplicate_title', 'warning', `${list.length} documents share the title "${t}".`, 'Make each title unique.', list)
  for (const [d, list] of descs) if (list.length > 1) group('duplicate_description', 'warning', `${list.length} documents share a description ("${d.slice(0, 50)}…").`, 'Make each description unique.', list)
  group('missing_alt_text', 'error', 'Documents with images that have no alt text.', 'Describe each image (run_agent_action "altText" drafts them).', results.filter((r) => r.problems.some((p) => p.id === 'image-alt')).map((r) => r.id))
  group('structured_data', 'error', 'Documents whose structured data (JSON-LD) is not valid JSON, lacks properties Google requires, or is an expired job posting.', 'Run seo_audit on each and fix its jsonld checks (each names the seoJsonLd field to set).', results.filter((r) => r.problems.some((p) => p.id === 'jsonld')).map((r) => r.id))
  // TES-688: E-E-A-T. Only types with authors (a byline or an author reference); each document's `author` check names the field.
  group('missing_author', 'warning', 'Documents that name no author (types with a byline or an author field).', 'Add a person with the role Author to each one; seo_audit names the field in the author check\'s path.', results.filter((r) => r.missingAuthor).map((r) => r.id))
  group('low_score', 'warning', `Documents with an SEO score below ${settings.scoreThreshold}.`, 'Open the SEO analysis tab or run seo_audit on each.', results.filter((r) => r.score < settings.scoreThreshold).map((r) => r.id))
  // TES-563: links that lead nowhere, on the pages of this audit (the whole list is GET …/links and seo_links).
  const audited = new Set(results.map((r) => r.id))
  const dead = (await linkIssues(ctx, { site })).issues.filter((i) => i.severity !== 'info')
  group('broken_links', 'error', 'Documents with links that lead nowhere.', 'Open SEO › Links (agents: seo_links): it names each link, the pages it is on and, for a page that moved, the redirect to add.', [...new Set(dead.flatMap((i) => i.pages.map((p) => p.id)))].filter((id) => audited.has(id)))
  const sm = sitemapCheck(ctx, { site, limit: 0 })
  for (const w of sm.warnings.filter((x) => x.severity !== 'info')) issues.push({ code: w.code, severity: 'warning', message: w.message, fix: w.fix, count: 1, documents: [w.id] })
  results.sort((a, b) => a.score - b.score)
  const avg = results.length ? Math.round(results.reduce((n, r) => n + r.score, 0) / results.length) : null
  return {
    site: site ?? sitesOf(ctx)[0]?.id ?? null, lang: lang ?? null, documents: results.length, truncated: byId.size > ids.length, averageScore: avg, rating: avg === null ? null : ratingOf(avg),
    byRating: { good: results.filter((r) => r.rating === 'good').length, ok: results.filter((r) => r.rating === 'ok').length, bad: results.filter((r) => r.rating === 'bad').length },
    issues, results,
  }
}
