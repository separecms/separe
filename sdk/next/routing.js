// WS-K (TES-133): routing helpers for Next.js App Router. Zero dependencies; `next/server` and `next/navigation`
// are imported lazily so this module also loads in plain Node (tests, scripts).
//
// The proxy reads a STATIC routing snapshot (`separe pull routes` writes separe.routing.json, or
// `await client.routes.config()`), so it never calls the CMS per request. It only decides the language:
// documents are resolved in the page with `resolveRoute()` (cached with the `separe:<projectId>:routes` tag).

import { compileRedirects, matchRedirect, matchPathname, fillPathname } from '../i18n.js' // WS-K 0.5
import { optionalPrefixFor } from '../internal/tags.js' // R-07: tags start with separe:<projectId>

const FILE_RE = /\.[a-zA-Z0-9]{1,8}$/

function hostOf(origin) {
  try { return new URL(origin).host.toLowerCase() } catch { return '' }
}
function matchHost(origin, host) {
  if (!origin || !host) return false
  const h = hostOf(origin)
  return h === host || (!/:\d+$/.test(h) && host.replace(/:\d+$/, '') === h)
}

/**
 * TES-494: the host a request was made to. `Host` by default: a visitor can send any `X-Forwarded-Host`, so trusting it
 * would let them pick the site. `trustForwardedHost` (behind a proxy you run that sets the header) reads the last entry
 * of `X-Forwarded-Host`, the one the nearest proxy added, and falls back to `Host`.
 */
function requestHost(headers, url, trustForwardedHost) {
  if (trustForwardedHost) {
    const fwd = String(headers.get('x-forwarded-host') || '').split(',').map((h) => h.trim()).filter(Boolean).pop()
    if (fwd) return fwd.toLowerCase()
  }
  return String(headers.get('host') || url.host).trim().toLowerCase()
}

/** Accepts the `/config` bundle `{ sites: [...] }` or a single site config. */
function sitesOf(config) {
  if (!config) throw new Error('createSepareProxy: `config` is required (separe pull routes writes separe.routing.json)')
  const sites = Array.isArray(config.sites) ? config.sites : [config]
  if (!sites.length || !sites[0].languages) throw new Error('createSepareProxy: `config` has no sites/languages')
  return sites
}

const prefixed = (cfg, lang) => !lang.origin && (cfg.strategy === 'prefix' || (cfg.strategy === 'prefix-except-default' && lang.id !== cfg.defaultLanguage))
/** TES-248 strategy "query": the `?lang=` value of a language ('' for the default language and language domains). */
const queryValue = (cfg, lang) => (cfg.strategy === 'query' && !lang.origin && lang.id !== cfg.defaultLanguage ? lang.prefix : '')
const queryParam = (cfg) => cfg.queryParam || 'lang'

const compiledCache = new WeakMap()
function compiled(list) {
  if (!Array.isArray(list) || !list.length) return null
  let c = compiledCache.get(list)
  if (!c) compiledCache.set(list, (c = compileRedirects(list)))
  return c
}

/** TES-248: the public (language-relative) path of an app-defined route: `/contact` → `/kontakt` in sk. */
function localizePathname(cfg, lang, inner) {
  for (const [key, byLang] of Object.entries(cfg.pathnames || {})) {
    const params = matchPathname(key, inner)
    if (params) return fillPathname(byLang[lang] || key, params)
  }
  return inner
}

function finish(path, trailingSlash) {
  let p = ('/' + path).replace(/\/{2,}/g, '/')
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  if (trailingSlash === 'always' && p !== '/') p += '/'
  return p
}

/** `cookie` (e.g. NEXT_LOCALE), then `Accept-Language`, then the default language. */
export function detectLanguage(cfg, { cookie, acceptLanguage } = {}) {
  const ids = cfg.languages
  const byTag = (t) => {
    const tag = String(t || '').trim().toLowerCase()
    if (!tag) return undefined
    return ids.find((l) => l.id.toLowerCase() === tag || l.tag.toLowerCase() === tag || l.prefix === tag)
      ?? ids.find((l) => l.tag.toLowerCase().split('-')[0] === tag.split('-')[0])
  }
  if (cookie) { const l = byTag(cookie); if (l) return l }
  const ranked = String(acceptLanguage || '').split(',').map((part, i) => {
    const [tag, ...params] = part.trim().split(';')
    const q = params.map((x) => x.trim()).find((x) => x.startsWith('q='))
    return { tag, q: q ? Number(q.slice(2)) || 0 : 1, i }
  }).filter((x) => x.tag && x.tag !== '*' && x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i)
  for (const r of ranked) { const l = byTag(r.tag); if (l) return l }
  return ids.find((l) => l.id === cfg.defaultLanguage) ?? ids[0]
}

const safeDecode = (v) => { try { return decodeURIComponent(v) } catch { return v } }

/**
 * Pure routing decision for a request: `{ action: 'rewrite' | 'redirect' | 'next', url?, status?, lang?, site? }`.
 * Exposed for tests and custom middleware; `createSepareProxy()` turns it into a NextResponse.
 */
export function routeRequest(request, options) {
  const { config, rewriteTo = '/[lang]', cookieName = 'NEXT_LOCALE', siteParam, siteCookie = 'separe-site', skip, trustForwardedHost = false } = options
  const sites = sitesOf(config)
  const url = new URL(request.url)
  const headers = request.headers
  const host = requestHost(headers, url, trustForwardedHost)
  const cookies = Object.fromEntries(String(headers.get('cookie') || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, safeDecode(v.join('='))])) // 0.12: a malformed %-escape no longer throws in the proxy
  const path = url.pathname
  if (path.startsWith('/_next') || path.startsWith('/api/') || FILE_RE.test(path) || (skip && skip(path))) return { action: 'next' }

  // Site: ?<siteParam>= (remembered in a cookie), the cookie, a host match, then the first site.
  const param = siteParam ? url.searchParams.get(siteParam) : null
  const pick = (id) => (id ? sites.find((s) => s.site === id) : undefined)
  const cfg = pick(param) ?? (siteParam ? pick(cookies[siteCookie]) : undefined)
    ?? sites.find((s) => matchHost(s.primaryOrigin, host) || s.languages.some((l) => matchHost(l.origin, host))) ?? sites[0]
  const setSite = param && param === cfg.site ? cfg.site : undefined
  const out = (d) => ({ ...d, site: cfg.site, ...(setSite ? { setSiteCookie: setSite } : {}) })
  const redirect = (to, status = 308, lang) => {
    const target = /^https?:\/\//.test(to) ? new URL(to) : new URL(to, url)
    if (!/^https?:\/\//.test(to)) { target.search = url.search; if (siteParam) target.searchParams.delete(siteParam) }
    return out({ action: 'redirect', url: target.toString(), status, lang: lang?.id })
  }

  const defaultLang = cfg.languages.find((l) => l.id === cfg.defaultLanguage) ?? cfg.languages[0]
  const domainLang = cfg.languages.find((l) => matchHost(l.origin, host))
  const segs = path.split('/')
  const first = segs[1] ?? ''
  const byPrefix = first && cfg.strategy !== 'none' && cfg.strategy !== 'query' ? cfg.languages.find((l) => l.prefix === first.toLowerCase()) : undefined
  // TES-248 strategy "query": /blog/ahoj?lang=sk
  const qv = cfg.strategy === 'query' && !domainLang ? (url.searchParams.get(queryParam(cfg)) || '').toLowerCase() : ''
  const qLang = qv ? cfg.languages.find((l) => l.prefix === qv) : undefined

  // Managed redirects (TES-248) come first: the snapshot's `redirects`, or `options.redirects` (e.g. refreshed live).
  const list = typeof options.redirects === 'function' ? options.redirects(cfg.site) : options.redirects ?? cfg.redirects
  const hit = matchRedirect(compiled(list), { path: path + url.search, site: cfg.site, lang: (domainLang ?? qLang ?? byPrefix ?? defaultLang).id })
  if (hit) return out({ action: 'redirect', url: new URL(hit.to, url).toString(), status: hit.status, redirectId: hit.id })

  if (qv && (!qLang || queryValue(cfg, qLang) === '')) {
    // ?lang=<default>, an unknown value, or a language on its own domain: drop the parameter (or go to the domain).
    const target = new URL((qLang?.origin || '') + path, url)
    target.search = url.search
    target.searchParams.delete(queryParam(cfg))
    if (siteParam) target.searchParams.delete(siteParam)
    return out({ action: 'redirect', url: target.toString(), status: 308, lang: qLang?.id })
  }
  let lang = domainLang ?? (qLang && queryValue(cfg, qLang) ? qLang : defaultLang)
  let inner = path
  if (byPrefix && !domainLang) {
    const rest = '/' + segs.slice(2).join('/')
    if (byPrefix.origin) return redirect(byPrefix.origin + finish(rest, cfg.trailingSlash), 308, byPrefix)
    if (!prefixed(cfg, byPrefix)) return redirect(finish(rest, cfg.trailingSlash), 308, byPrefix) // default prefix under prefix-except-default
    if (first !== byPrefix.prefix) return redirect(finish('/' + byPrefix.prefix + rest, cfg.trailingSlash), 308, byPrefix)
    lang = byPrefix
    inner = rest
  } else if (domainLang && byPrefix && byPrefix.id === domainLang.id) {
    return redirect(finish('/' + segs.slice(2).join('/'), cfg.trailingSlash), 308, domainLang)
  } else if (!domainLang && prefixed(cfg, defaultLang)) {
    // Strategy "prefix": nothing is served without a language. Only "/" detects the language (never crawlable pages).
    if (path === '/') {
      if (cfg.detectLanguage) {
        const l = detectLanguage(cfg, { cookie: cookies[cookieName], acceptLanguage: headers.get('accept-language') })
        return { ...redirect((l.origin || '') + l.root, 307, l), vary: 'Accept-Language, Cookie' }
      }
      return redirect((defaultLang.origin || '') + defaultLang.root, 308, defaultLang)
    }
    return redirect(finish('/' + defaultLang.prefix + path, cfg.trailingSlash), 308, defaultLang)
  }
  const canonical = finish(lang === byPrefix ? '/' + lang.prefix + inner : inner, cfg.trailingSlash)
  const asked = lang === byPrefix ? path : inner
  if (canonical !== asked && !(asked === '' && canonical === '/')) return redirect(canonical, 308, lang)
  // TES-248 pathnames: the localized path rewrites to the app's internal route; the internal path of a language that
  // localizes it redirects to the localized one (/sk/contact → /sk/kontakt).
  let internal = finish(inner, 'never')
  let route
  for (const [key, byLang] of Object.entries(cfg.pathnames || {})) {
    const pattern = byLang[lang.id] || key
    const params = matchPathname(pattern, internal)
    if (params) { route = key; internal = fillPathname(key, params); break }
    if (pattern !== key) {
      const own = matchPathname(key, internal)
      if (own) return redirect(localePath(config, lang.id, fillPathname(key, own), cfg.site), 308, lang)
    }
  }
  const search = new URLSearchParams(url.search)
  if (cfg.strategy === 'query') search.delete(queryParam(cfg))
  const qs = search.toString() ? '?' + search.toString() : ''
  const target = (rewriteTo.replace('[lang]', encodeURIComponent(lang.id)).replace('[site]', encodeURIComponent(cfg.site)) + internal).replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/'
  return out({ action: 'rewrite', url: new URL(target + qs, url).toString(), lang: lang.id, tag: lang.tag, dir: lang.dir, ...(route ? { route } : {}) })
}

/**
 * `proxy.ts` (Next 16) / `middleware.ts` (Next 15):
 *   export const proxy = createSepareProxy({ config: routing, rewriteTo: '/[lang]' })
 * Rewrites `/blog/hello` → `/en/blog/hello` internally (so the app is `app/[lang]/[[...path]]`), 308s
 * non-canonical forms, and sets `x-separe-lang` / `x-separe-site` request headers.
 */
export function createSepareProxy(options) {
  sitesOf(options.config)
  // TES-248: `loadRedirects(site)` refreshes the managed redirects without a new snapshot (cached for `redirectsTtl` s).
  const live = new Map()
  const ttl = (options.redirectsTtl ?? 60) * 1000
  async function redirectsFor(site) {
    const hit = live.get(site)
    if (hit && Date.now() - hit.at < ttl) return hit.list
    if (hit?.pending) return hit.list
    const entry = { at: hit?.at ?? 0, list: hit?.list, pending: true }
    live.set(site, entry)
    try { entry.list = await options.loadRedirects(site); entry.at = Date.now() } catch { entry.at = Date.now() - ttl / 2 } finally { entry.pending = false }
    return entry.list
  }
  return async function proxy(request) {
    const { NextResponse } = await import('next/server')
    let opts = options
    if (options.loadRedirects) {
      const sites = sitesOf(options.config)
      const loaded = new Map(await Promise.all(sites.map(async (s) => [s.site, await redirectsFor(s.site)])))
      opts = { ...options, redirects: (site) => loaded.get(site) ?? sites.find((s) => s.site === site)?.redirects }
    }
    const d = routeRequest(request, opts)
    const remember = (res) => {
      if (d.setSiteCookie) res.cookies.set(options.siteCookie || 'separe-site', d.setSiteCookie, { path: '/', sameSite: 'lax' })
      if (d.vary) res.headers.set('Vary', d.vary)
      return res
    }
    if (d.action === 'next') return NextResponse.next()
    if (d.action === 'redirect') return remember(NextResponse.redirect(d.url, d.status))
    const reqHeaders = new Headers(request.headers)
    reqHeaders.set('x-separe-lang', d.lang)
    reqHeaders.set('x-separe-site', d.site)
    return remember(NextResponse.rewrite(d.url, { request: { headers: reqHeaders } }))
  }
}

/** `generateMetadata`: `{ canonical, languages: { 'sk-SK': url, 'x-default': url } }` from a resolved route. */
export function buildAlternates(route) {
  if (!route || route.status !== 200) return {}
  const languages = Object.fromEntries((route.alternates ?? []).map((a) => [a.tag, a.url]))
  if (route.xDefault) languages['x-default'] = route.xDefault
  return { canonical: route.canonical, languages }
}

/** `<html lang dir>` attributes for a resolved (or 404) route. */
export function htmlLang(route) {
  return { lang: route?.tag || route?.lang || 'en', dir: route?.dir || 'ltr' }
}

/** The public path of a language-relative path, from the static routing snapshot (links in app-defined pages). */
export function localePath(config, lang, path = '', site) {
  const sites = sitesOf(config)
  const cfg = (site && sites.find((s) => s.site === site)) || sites[0]
  const l = cfg.languages.find((x) => x.id === lang) ?? cfg.languages.find((x) => x.id === cfg.defaultLanguage)
  const [rawPath, query = ''] = String(path).split('?')
  const inner = localizePathname(cfg, l.id, rawPath === '/' ? '' : rawPath) // TES-248: app-defined routes
  const p = finish((prefixed(cfg, l) ? '/' + l.prefix : '') + (inner === '/' ? '' : inner), cfg.trailingSlash)
  const q = new URLSearchParams(query)
  const qv = queryValue(cfg, l)
  if (qv) q.set(queryParam(cfg), qv)
  const full = p + (q.toString() ? '?' + q.toString() : '')
  return l.origin ? l.origin + full : full
}

async function loadNavigation() {
  return import('next/navigation')
}

/**
 * Route helpers bound to a client (returned by `defineLive()` from `separe/next/live` as well):
 *   const { route, doc } = await resolveRoute({ lang, path, site }, { queries: { post: POST, page: PAGE } })
 * Calls `notFound()` / `permanentRedirect()` itself. Docs are fetched with `$id`, `$lang`, `$contentLang` and `$site`.
 */
export function createRouteHelpers({ client, separeFetch, isDraftMode, serverToken, tagPrefix: customPrefix }) {
  // A client without a project id (a test double) has no Next cache tags to revalidate.
  const tagPrefix = optionalPrefixFor(client, customPrefix)
  const tags = (extra = []) => (tagPrefix ? [tagPrefix, `${tagPrefix}:routes`, ...extra] : extra)
  // TES-361: `requestTag` is the request tag (`?tag=`, after the client's `requestTagPrefix`).
  async function opts(extraTags, requestTag) {
    if (isDraftMode && (await isDraftMode())) return { perspective: 'drafts', token: serverToken, cache: 'no-store', tag: requestTag }
    return { next: { tags: tags(extraTags) }, cache: 'force-cache', tag: requestTag }
  }

  /**
   * `requestTag` (TES-361): a string tags the resolver call and the document query (`blog.post`); a function of the
   * resolved route tags the document query only (`(route) => route.type === 'post' ? 'blog.post' : route.type`).
   */
  async function resolveRoute(params, { queries = {}, host, navigation, requestTag } = {}) {
    const nav = navigation || (await loadNavigation())
    const segments = Array.isArray(params.path) ? params.path : typeof params.path === 'string' ? params.path.split('/').filter(Boolean) : []
    const path = '/' + segments.map((s) => encodeURIComponent(safeDecode(s))).join('/') // a malformed %-escape is a 404, not a URIError
    const route = await client.routes.resolve(path, { lang: params.lang, site: params.site, host, ...(await opts(undefined, typeof requestTag === 'string' ? requestTag : undefined)) })
    if (route.status === 308 || route.status === 301) nav.permanentRedirect(route.redirect)
    if (route.status === 302 || route.status === 307) nav.redirect(route.redirect) // TES-248: temporary managed redirects
    if (route.status !== 200) nav.notFound()
    let doc = null
    const q = route.type ? queries[route.type] : undefined
    if (q && route.id) {
      // $lang is the page language (links, separe::locale fallbacks); $contentLang the language whose content is served.
      const fetchParams = { id: route.id, lang: route.lang, contentLang: route.sourceLang || route.lang, site: route.site || params.site || '' }
      const tag = typeof requestTag === 'function' ? requestTag(route) : requestTag
      doc = separeFetch
        ? await separeFetch({ query: q, params: fetchParams, tags: tagPrefix ? [`${tagPrefix}:routes`, `${tagPrefix}:doc:${route.id}`] : [], requestTag: tag })
        : await client.fetch(q, fetchParams, { tag })
      if (!doc) nav.notFound()
    }
    return { route, doc }
  }

  /** `generateStaticParams`: `[{ lang, path: string[] }]` (plus `site` with `withSite`). */
  async function separeStaticParams({ types, langs, site, withSite = false, requestTag } = {}) {
    const items = await client.routes.list({ site, ...(await opts(undefined, requestTag)) })
    return items
      .filter((r) => (!types || types.includes(r.type)) && (!langs || langs.includes(r.lang)))
      .map((r) => ({ ...(withSite ? { site: site ?? '' } : {}), lang: r.lang, path: r.segments }))
  }

  /**
   * `app/sitemap.ts`: one file of the sitemap as MetadataRoute.Sitemap (hreflang alternates, images). `id` (Next's
   * generateSitemaps id) or `page` picks the file, else the first. A file past the site's last is empty (one
   * generateSitemaps list serves every site). `host`: only the URLs on that host (domain per language).
   */
  async function separeSitemap({ site, host, origin, page, id, requestTag } = {}) {
    let entries
    try {
      entries = await client.routes.sitemap({ site, host, origin, page: page ?? id, ...(await opts(undefined, requestTag)) })
    } catch (err) {
      if ((page ?? id) !== undefined && err?.status === 404) return []
      throw err
    }
    return entries.map((e) => ({ url: e.url, ...(e.lastModified ? { lastModified: e.lastModified } : {}),
      ...(e.changeFrequency ? { changeFrequency: e.changeFrequency } : {}), ...(e.priority !== undefined ? { priority: e.priority } : {}), alternates: e.alternates,
      ...(e.images?.length ? { images: e.images } : {}) })) // 0.18: image entries (SEO plugin)
  }

  /**
   * 0.98: `generateSitemaps()`: `[{ id: 1 }, …]`, one per file of the largest of these sites' sitemaps (the public
   * `…/sitemap/pages`, no token). generateSitemaps runs without a request, so it cannot know the host.
   */
  async function separeSitemapPages({ site, sites, requestTag } = {}) {
    const list = sites?.length ? sites : [site]
    const o = await opts(undefined, requestTag)
    const counts = await Promise.all(list.map(async (s) => (await client.routes.sitemapPages({ site: s, ...o }))?.pages ?? 1))
    return Array.from({ length: Math.max(1, ...counts) }, (_, i) => ({ id: i + 1 }))
  }

  /**
   * 0.98: the sitemap XML for the route `/sitemap.xml` rewrites to: one `<urlset>`, or the `<sitemapindex>` of its files on
   * the request's host (`base: '/sitemap'` points at app/sitemap.ts's `/sitemap/<id>.xml`).
   */
  async function separeSitemapXml({ site, host, origin, base, page, requestTag } = {}) {
    return client.routes.sitemapXml({ site, host, origin, base, page, ...(await opts(undefined, requestTag)) })
  }

  /**
   * 0.99 (TES-557): a route handler's answer for a feed (`app/api/feed/route.ts`, which `/feed.xml`, `/blog/feed.xml`,
   * `/topics/x/feed.atom`, … rewrite to): the feed at the website `path` (the format from its extension), or `format`
   * with `type`, `term` or `author`, or `custom` (0.100: a custom feed, `/feeds/<name>.csv`). The body comes from Separe with its self links on the website; a path without a
   * feed is a 404 Response.
   */
  async function separeFeed({ path, format, site, host, lang, type, term, author, custom, origin, requestTag } = {}) {
    try {
      const r = await client.feeds.fetch({ path, format, site, host, lang, type, term, author, custom, origin, ...(await opts(['feeds'], requestTag)) })
      const headers = { 'content-type': r.contentType || 'application/xml; charset=utf-8', ...(r.lastModified ? { 'last-modified': r.lastModified } : {}) }
      return new Response(r.body, { status: 200, headers })
    } catch (err) {
      if (err?.status === 404) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
      throw err
    }
  }

  /**
   * 0.99 (TES-557): autodiscovery for `generateMetadata`: `{ types: { 'application/rss+xml': [{ url, title }], … } }`
   * for `alternates`, the feeds to advertise on the page at `path` (the site's feed, the type's on its items and archive,
   * a term's or author's on their page). `{}` while the module is off.
   */
  async function separeFeedAlternates({ path, site, host, formats, requestTag } = {}) {
    let list
    try {
      list = await client.feeds.list({ path: path || '/', site, host, ...(await opts(['feeds'], requestTag)) })
    } catch (err) {
      if (err?.status === 404) return {}
      throw err
    }
    const types = {}
    for (const f of list?.feeds ?? []) {
      for (const [fmt, u] of Object.entries(f.urls ?? {})) {
        if (formats && !formats.includes(fmt)) continue
        ;(types[u.type] ??= []).push({ url: u.url, title: f.title })
      }
    }
    return Object.keys(types).length ? { types } : {}
  }

  return { resolveRoute, separeStaticParams, separeSitemap, separeSitemapPages, separeSitemapXml, separeFeed, separeFeedAlternates }
}
