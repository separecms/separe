// WS-K (TES-132): the route resolver. Pure functions over a RouteIndex (src/i18n/permalinks.ts) plus an optional
// lookup for previous paths, so the server and the Studio answer identically.
//   resolve()   path + host (+ site) → 200 document / archive / language root, 308 redirect, or 404 (localized)
//   docUrls()   reverse lookup for any member of a translation group
//   listRoutes()  generateStaticParams input;  sitemapEntries() / sitemapXml()  hreflang sitemaps
import {
  type RouteIndex, type RouteRow, type RoutingConfig, type ResolvedLanguage,
  absoluteUrl, fillPathname, finishPath, hasPrefix, matchPathname, pathnameParams, placePath, queryParamOf, routeKey,
} from './permalinks.ts'
import { sitemapFiles, sitemapIndexXml, sitemapUrlsetXml } from './sitemap.ts'

/** TES-248: a managed redirect that matched (src/i18n/redirects.ts, sdk/i18n.js `matchRedirect`). */
interface RedirectHit { to: string; status: 301 | 302 | 307 | 308; id: string }
/** Managed redirect lookup: the request's site, language and path (with its query string). */
export type RedirectLookup = (req: { site: string; lang: string; path: string; host: string }) => RedirectHit | undefined

export interface PreviousRow { site: string; origin: string; path: string; lang: string; docId: string; groupId: string; type: string }
export type PreviousLookup = (site: string, origin: string, path: string) => PreviousRow | undefined

interface ResolveRequest {
  path: string
  host?: string | null
  site?: string | null
  /** With `lang`, `path` is language-relative (`/clanky/ahoj`): the internal path a proxy rewrote to `/[lang]/…`. */
  lang?: string | null
}

interface SwitcherEntry { lang: string; tag: string; nativeName: string; flag?: string; dir: 'ltr' | 'rtl'; url: string; current: boolean; available: boolean; fallback?: boolean }
interface Alternate { lang: string; tag: string; url: string }

export interface ResolvedRoute {
  status: 200
  /** `app`: TES-248 an app-defined route (`pathnames`); `route` is its internal path and `params` its `{param}` values. */
  kind: 'document' | 'archive' | 'root' | 'app'
  site: string
  lang: string
  tag: string
  dir: 'ltr' | 'rtl'
  type: string | null
  id: string | null
  groupId: string | null
  path: string
  url: string
  canonical: string
  /** The URL renders content from another language (`untranslated: "fallback"`); `canonical` points at the source. */
  fallback: boolean
  sourceLang?: string
  /** Path segments without the language prefix: `["clanky", "ahoj"]` (for `app/[lang]/[[...path]]`). */
  segments: string[]
  alternates: Alternate[]
  xDefault: string | null
  switcher: SwitcherEntry[]
  route?: string
  params?: Record<string, string>
}
/** 301/302/307 only come from managed redirects (`reason: "redirect"`); everything Separe derives itself is a 308. */
export interface RedirectRoute { status: 301 | 302 | 307 | 308; redirect: string; site: string; lang?: string; reason: 'default-prefix' | 'canonical' | 'previous' | 'language-root' | 'domain' | 'redirect'; redirectId?: string }
export interface MissingRoute { status: 404; site: string; lang: string; tag: string; dir: 'ltr' | 'rtl'; switcher: SwitcherEntry[] }
export type RouteResult = ResolvedRoute | RedirectRoute | MissingRoute

const hostOf = (origin: string) => { try { return new URL(origin).host.toLowerCase() } catch { return '' } }
const hostname = (host: string) => host.replace(/:\d+$/, '')

/** Is `host` (`example.com`, `localhost:3000`) the host of `origin`? A host without a port matches an origin without one. */
export function matchHost(origin: string, host: string): boolean {
  if (!origin || !host) return false
  const h = hostOf(origin)
  return h === host || (!/:\d+$/.test(h) && hostname(host) === h)
}

/** The site of a request: explicit `site`, then a host match (site URL or a language domain), then the first site. */
function selectSite(index: RouteIndex, req: Pick<ResolveRequest, 'site' | 'host'>): RoutingConfig | undefined {
  if (req.site && index.configs.has(req.site)) return index.configs.get(req.site)
  const host = (req.host ?? '').toLowerCase()
  if (host) for (const cfg of index.configs.values()) {
    if (matchHost(cfg.primaryOrigin, host) || cfg.languages.some((l) => matchHost(l.origin, host))) return cfg
  }
  return index.config()
}

/** Inner path segments (no language prefix) of a placed path. */
function segmentsOf(cfg: RoutingConfig, lang: ResolvedLanguage, path: string): string[] {
  let p = path.replace(/\?.*$/, '')
  if (hasPrefix(cfg, lang) && (p === '/' + lang.prefix || p.startsWith('/' + lang.prefix + '/'))) p = p.slice(lang.prefix.length + 1)
  return p.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s) } catch { return s } })
}

const langOf = (cfg: RoutingConfig, id: string) => cfg.languages.find((l) => l.id === id)
const defaultLang = (cfg: RoutingConfig) => langOf(cfg, cfg.defaultLanguage) ?? cfg.languages[0]

/** A URL as seen from the request origin: relative on the same origin, absolute on another domain. */
function linkFrom(cfg: RoutingConfig, fromOrigin: string, origin: string, path: string) {
  return origin === fromOrigin || (!origin && !fromOrigin) ? path : absoluteUrl(cfg, origin, path)
}

function bestRow(rows: RouteRow[], lang: string): RouteRow | undefined {
  return rows.find((r) => r.lang === lang && r.kind === 'current') ?? rows.find((r) => r.lang === lang && r.kind !== 'current')
}

function switcherFor(cfg: RoutingConfig, group: RouteRow[], currentLang: string, fromOrigin: string): SwitcherEntry[] {
  return cfg.languages.map((l) => {
    const row = bestRow(group, l.id)
    const base = { lang: l.id, tag: l.tag, nativeName: l.nativeName, ...(l.flag ? { flag: l.flag } : {}), dir: l.dir, current: l.id === currentLang }
    if (row && row.kind !== 'fallback') return { ...base, url: linkFrom(cfg, fromOrigin, row.origin, row.path), available: true }
    if (row) return { ...base, url: linkFrom(cfg, fromOrigin, row.origin, row.path), available: false, fallback: true }
    const root = placePath(cfg, l, '')
    return { ...base, url: linkFrom(cfg, fromOrigin, root.origin, root.path), available: false }
  })
}

function rootsGroup(cfg: RoutingConfig): RouteRow[] {
  return cfg.languages.map((l) => ({ site: cfg.site, ...placePath(cfg, l, ''), lang: l.id, docId: '', groupId: 'root', type: '', kind: 'archive' as const }))
}

function found(index: RouteIndex, cfg: RoutingConfig, row: RouteRow, app?: { route: string; params: Record<string, string>; group: RouteRow[] }): ResolvedRoute {
  const lang = langOf(cfg, row.lang) ?? defaultLang(cfg)
  const root = row.kind === 'archive' && row.groupId === 'root'
  const group = app ? app.group : root ? rootsGroup(cfg) : index.group(cfg.site, row.groupId)
  const order = (r: RouteRow) => cfg.languages.findIndex((l) => l.id === r.lang)
  const alternateRows = group.filter((r) => r.kind !== 'fallback').sort((a, b) => order(a) - order(b))
  const seen = new Set<string>()
  const alternates: Alternate[] = []
  for (const r of alternateRows) {
    if (seen.has(r.lang)) continue
    seen.add(r.lang)
    const l = langOf(cfg, r.lang)
    if (l) alternates.push({ lang: r.lang, tag: l.tag, url: absoluteUrl(cfg, r.origin, r.path) })
  }
  const url = absoluteUrl(cfg, row.origin, row.path)
  const source = row.kind === 'fallback' ? group.find((r) => r.kind === 'current' && r.lang === row.sourceLang) : undefined
  const xDefault = cfg.routing.xDefault === 'none' ? null : alternates.find((a) => a.lang === cfg.defaultLanguage)?.url ?? null
  return {
    status: 200, kind: root ? 'root' : row.kind === 'app' ? 'app' : row.kind === 'archive' ? 'archive' : 'document', site: cfg.site, lang: lang.id, tag: lang.tag, dir: lang.dir,
    type: row.type || null, id: row.docId || null, groupId: root ? null : row.groupId, path: row.path, url,
    canonical: source ? absoluteUrl(cfg, source.origin, source.path) : url,
    fallback: row.kind === 'fallback', ...(row.sourceLang ? { sourceLang: row.sourceLang } : {}),
    segments: segmentsOf(cfg, lang, row.path), alternates, xDefault, switcher: switcherFor(cfg, group, lang.id, row.origin),
    ...(row.kind === 'app' ? { route: app?.route ?? row.groupId.slice(4), params: app?.params ?? {} } : {}),
  }
}

/** TES-248: rows of a parameterized app route in every language, for alternates and the switcher. */
function appGroup(cfg: RoutingConfig, key: string, params: Record<string, string>): RouteRow[] {
  return cfg.languages.map((l) => ({ site: cfg.site, ...placePath(cfg, l, fillPathname(cfg.pathnames[key][l.id] ?? key, params)), lang: l.id, docId: '', groupId: `app:${key}`, type: '', kind: 'app' as const }))
}

function missing(cfg: RoutingConfig, lang: ResolvedLanguage, fromOrigin: string): MissingRoute {
  return { status: 404, site: cfg.site, lang: lang.id, tag: lang.tag, dir: lang.dir, switcher: switcherFor(cfg, [], lang.id, fromOrigin).map((s) => ({ ...s, available: true })) }
}

/** TES-248: the `?lang=` value of a request path (strategy `query`), lowercased; '' when absent. */
function queryLang(cfg: RoutingConfig, raw: string): string {
  if (cfg.routing.strategy !== 'query') return ''
  const q = String(raw ?? '').replace(/#.*$/, '').split('?')[1]
  if (!q) return ''
  try { return (new URLSearchParams(q).get(queryParamOf(cfg)) ?? '').toLowerCase() } catch { return '' }
}

function cleanPath(raw: string): string {
  let p = String(raw ?? '/').replace(/[?#].*$/, '')
  if (!p.startsWith('/')) p = '/' + p
  try { p = encodeURI(decodeURI(p).normalize('NFC')) } catch { /* keep as sent */ } // TES-744: one spelling of each letter
  return p
}

/**
 * Resolve a request path. Order: language from the host (a language domain), then the prefix, then the default
 * language. Non-canonical forms (default prefix under `prefix-except-default`, trailing slash, case, double
 * slashes) and previous paths answer 308 with the canonical path (absolute when it lives on another domain).
 */
export function resolve(index: RouteIndex, req: ResolveRequest, previous?: PreviousLookup, redirects?: RedirectLookup): RouteResult {
  const cfg = selectSite(index, req)
  if (!cfg || !cfg.languages.length) {
    return { status: 404, site: cfg?.site ?? '', lang: cfg?.defaultLanguage ?? '', tag: cfg?.defaultLanguage ?? '', dir: 'ltr', switcher: [] }
  }
  if (req.lang) {
    const l = cfg.languages.find((x) => x.id === req.lang)
    if (l) {
      const placed = placePath(cfg, l, cleanPath(req.path) === '/' ? '' : cleanPath(req.path))
      return resolve(index, { path: placed.path, host: placed.origin ? hostOf(placed.origin) : req.host, site: cfg.site }, previous, redirects)
    }
  }
  const host = (req.host ?? '').toLowerCase()
  const domainLang = host ? cfg.languages.find((l) => matchHost(l.origin, host)) : undefined
  const origin = domainLang?.origin ?? ''
  const path = cleanPath(req.path)
  const canonical = finishPath(path, cfg.routing.trailingSlash)
  const redirect = (to: string, reason: RedirectRoute['reason'], lang?: string): RedirectRoute => ({ status: 308, redirect: to, site: cfg.site, ...(lang ? { lang } : {}), reason })
  const target = (row: RouteRow) => linkFrom(cfg, origin, row.origin, row.path)
  // TES-248 strategy "query": `?lang=sk` is part of the URL. The default language (or a language on its own domain)
  // never carries it, and an unknown value is dropped.
  const qv = queryLang(cfg, req.path)
  const qLang = qv && !domainLang ? cfg.languages.find((l) => l.prefix === qv) : undefined
  const qs = qLang && !qLang.origin && qLang.id !== cfg.defaultLanguage ? `?${queryParamOf(cfg)}=${qLang.prefix}` : ''

  // 0. Managed redirects (TES-248) win over everything, like they do in the Next proxy.
  if (redirects) {
    const first0 = canonical.split('/')[1]?.toLowerCase() ?? ''
    const guess = domainLang ?? qLang ?? (cfg.routing.strategy !== 'none' && cfg.routing.strategy !== 'query' ? cfg.languages.find((l) => l.prefix === first0) : undefined) ?? defaultLang(cfg)
    const search = String(req.path ?? '').replace(/#.*$/, '').split('?').slice(1).join('?')
    const hit = redirects({ site: cfg.site, lang: guess.id, path: path + (search ? `?${search}` : ''), host })
    if (hit) return { status: hit.status, redirect: hit.to, site: cfg.site, lang: guess.id, reason: 'redirect', redirectId: hit.id }
  }
  if (qv && !qs) {
    // ?lang=<default>, ?lang=<unknown> or a domain language: the URL without the parameter (or on the language's domain).
    if (qLang?.origin) return redirect(absoluteUrl(cfg, qLang.origin, canonical), 'domain', qLang.id)
    return redirect(canonical, 'canonical', (qLang ?? domainLang ?? defaultLang(cfg)).id)
  }

  // 1. A route at exactly this path on this origin; then its canonical / case-insensitive form.
  const exact = index.get(cfg.site, origin, path + qs)
  if (exact) return found(index, cfg, exact)
  const loose = index.get(cfg.site, origin, canonical + qs) ?? index.getLoose(cfg.site, origin, canonical + qs)
  if (loose) return redirect(target(loose), 'canonical', loose.lang)

  // 2. Which language is this? The domain decides; else the first segment if it is a language prefix.
  const first = canonical.split('/')[1]?.toLowerCase() ?? ''
  let lang: ResolvedLanguage = domainLang ?? (qs ? qLang! : defaultLang(cfg))
  let inner = canonical
  const byPrefix = first && cfg.routing.strategy !== 'none' && cfg.routing.strategy !== 'query' ? cfg.languages.find((l) => l.prefix === first) : undefined
  if (byPrefix && !domainLang) {
    inner = canonical.slice(first.length + 1) || '/'
    if (byPrefix.origin) {
      // The language lives on its own domain: send /sk/... on the primary origin there.
      const there = resolve(index, { path: inner, host: hostOf(byPrefix.origin), site: cfg.site }, previous)
      return there.status === 404 ? missing(cfg, byPrefix, origin) : redirect('redirect' in there ? there.redirect : absoluteUrl(cfg, byPrefix.origin, there.path), 'domain', byPrefix.id)
    }
    if (!hasPrefix(cfg, byPrefix)) {
      // "/en/blog/hello" under prefix-except-default → "/blog/hello" (only when that resolves).
      const there = resolve(index, { path: inner, host: req.host, site: cfg.site }, previous)
      return there.status === 404 ? missing(cfg, byPrefix, origin) : redirect('redirect' in there ? there.redirect : there.path, 'default-prefix', byPrefix.id)
    }
    lang = byPrefix
  } else if (domainLang && byPrefix?.id === domainLang.id) {
    const there = resolve(index, { path: canonical.slice(first.length + 1) || '/', host: req.host, site: cfg.site }, previous)
    if (there.status !== 404) return redirect('redirect' in there ? there.redirect : there.path, 'default-prefix', domainLang.id)
  } else if (!domainLang && hasPrefix(cfg, lang)) {
    // Strategy "prefix" and no language in the URL: "/" → the default language root; "/x" → "/en/x" when it exists.
    const root = placePath(cfg, lang, '')
    if (canonical === '/') return redirect(root.path, 'language-root', lang.id)
    const there = resolve(index, { path: root.path.replace(/\/$/, '') + canonical, host: req.host, site: cfg.site }, previous)
    if (there.status !== 404) return redirect('redirect' in there ? there.redirect : there.path, 'language-root', lang.id)
    return missing(cfg, lang, origin)
  }

  // 3. A language root without a front page document is still a page (the site's home in that language).
  const root = placePath(cfg, lang, '')
  if (root.origin === origin && (canonical + qs === root.path || finishPath(canonical, 'never') + qs === finishPath(root.path.replace(/\?.*$/, ''), 'never') + qs)) {
    const row: RouteRow = { site: cfg.site, ...root, lang: lang.id, docId: '', groupId: 'root', type: '', kind: 'archive' }
    return canonical === path && path + qs === root.path ? found(index, cfg, row) : redirect(root.path, 'canonical', lang.id)
  }

  // 3b. App-defined routes (TES-248 `pathnames`): parameterized patterns of this language, and the internal path in a
  // language that localizes it (→ 308 to the localized path).
  const innerRel = inner
  for (const [key, byLang] of Object.entries(cfg.pathnames)) {
    const pattern = byLang[lang.id] ?? key
    if (pathnameParams(key).length) {
      const params = matchPathname(pattern, innerRel)
      if (params) {
        const group = appGroup(cfg, key, params)
        const row = group.find((r) => r.lang === lang.id)!
        if (row.path !== path + qs) return redirect(target(row), 'canonical', lang.id)
        return found(index, cfg, row, { route: key, params, group })
      }
    }
    if (pattern !== key) {
      const params = matchPathname(key, innerRel)
      if (params) return redirect(target(appGroup(cfg, key, params).find((r) => r.lang === lang.id)!), 'canonical', lang.id)
    }
  }

  // 4. Previous paths of documents → their current URL in the same language.
  const prev = previous?.(cfg.site, origin, canonical + qs) ?? (canonical !== path ? previous?.(cfg.site, origin, path + qs) : undefined)
  if (prev) {
    let docId = prev.docId
    for (let i = 0; i < 8 && index.aliases.has(docId); i++) docId = index.aliases.get(docId)! // merged taxonomy terms
    const rows = docId === prev.docId ? index.group(cfg.site, prev.groupId) : index.groupRowsOf(cfg.site, docId)
    const to = rows.find((r) => r.docId === docId && r.lang === prev.lang && r.kind === 'current') ?? bestRow(rows, prev.lang)
    if (to && routeKey(to.site, to.origin, to.path) !== routeKey(cfg.site, origin, canonical + qs)) return redirect(target(to), 'previous', to.lang)
  }
  return missing(cfg, lang, origin)
}

// ---------------------------------------------------------------- reverse lookups and lists

export interface DocUrl { url: string; path: string; fallback?: boolean; sourceLang?: string }

/** URLs of a document's translation group per language (current first, fallback rows flagged). */
export function docUrls(index: RouteIndex, id: string, site?: string | null): { id: string; groupId: string | null; type: string | null; site: string; urls: Record<string, DocUrl> } {
  const cfg = (site && index.configs.get(site)) || index.config()
  const s = cfg?.site ?? ''
  const rows = index.groupRowsOf(s, id)
  const urls: Record<string, DocUrl> = {}
  for (const l of cfg?.languages ?? []) {
    const r = bestRow(rows, l.id)
    if (!r) continue
    urls[l.id] = { url: index.url(r), path: r.path, ...(r.kind === 'fallback' ? { fallback: true, sourceLang: r.sourceLang } : {}) }
  }
  return { id: id.replace(/^drafts\./, ''), groupId: index.groupOfDoc.get(id.replace(/^drafts\./, '')) ?? null, type: rows[0]?.type ?? null, site: s, urls }
}

/** Batch form for menus and link lists: each id's URL in `lang` (its group's member in that language). */
export function urlsFor(index: RouteIndex, ids: string[], lang?: string | null, site?: string | null): Record<string, DocUrl | null> {
  const cfg = (site && index.configs.get(site)) || index.config()
  const l = lang && cfg?.languages.some((x) => x.id === lang) ? lang : cfg?.defaultLanguage ?? ''
  const out: Record<string, DocUrl | null> = {}
  for (const id of ids) {
    const r = bestRow(index.groupRowsOf(cfg?.site ?? '', id), l)
    out[id] = r ? { url: index.url(r), path: r.path, ...(r.kind === 'fallback' ? { fallback: true, sourceLang: r.sourceLang } : {}) } : null
  }
  return out
}

/**
 * `separe::url(ref, $lang, $site?)`: the current path of a document's group member in `lang` (absolute when it lives on
 * another origin than the site's primary one); null when it has no URL in that language.
 */
export function linkFor(index: RouteIndex, ref: unknown, lang: unknown, site?: unknown): string | null {
  const o = ref && typeof ref === 'object' ? ref as Record<string, unknown> : null
  const id = typeof ref === 'string' ? ref : typeof o?._ref === 'string' ? o._ref : typeof o?._id === 'string' ? o._id : undefined
  if (!id) return null
  const cfg = (typeof site === 'string' && index.configs.get(site)) || index.config()
  if (!cfg) return null
  const l = typeof lang === 'string' && cfg.languages.some((x) => x.id === lang) ? lang : cfg.defaultLanguage
  const row = bestRow(index.groupRowsOf(cfg.site, id), l)
  if (!row) return null
  return row.origin && row.origin !== cfg.primaryOrigin ? row.origin + row.path : row.path
}

export interface ListedRoute { lang: string; path: string; url: string; segments: string[]; type: string; id: string | null; kind: RouteRow['kind'] }

/** Every renderable URL (current, fallback and archive rows), for `generateStaticParams`. */
export function listRoutes(index: RouteIndex, opts: { site?: string | null; lang?: string | null; type?: string | null; offset?: number; limit?: number; includeApp?: boolean } = {}) {
  const cfg = (opts.site && index.configs.get(opts.site)) || index.config()
  // App-defined routes (TES-248) are pages the app renders itself, so they are not static params of the catch-all route.
  const rows = index.rows.filter((r) => r.site === (cfg?.site ?? '') && (opts.includeApp || r.kind !== 'app') && (!opts.lang || r.lang === opts.lang) && (!opts.type || r.type === opts.type))
  const offset = Math.max(0, opts.offset ?? 0)
  const limit = Math.min(Math.max(1, opts.limit ?? 1000), 10_000)
  const items: ListedRoute[] = rows.slice(offset, offset + limit).map((r) => ({
    lang: r.lang, path: r.path, url: index.url(r), segments: cfg ? segmentsOf(cfg, langOf(cfg, r.lang) ?? defaultLang(cfg), r.path) : [], type: r.type, id: r.docId || null, kind: r.kind,
  }))
  return { site: cfg?.site ?? '', total: rows.length, offset, limit, items, next: offset + limit < rows.length ? offset + limit : null }
}

// ---------------------------------------------------------------- sitemaps (files and XML: ./sitemap.ts)

export { SITEMAP_LIMIT, sitemapPageSize } from './sitemap.ts'

export interface SitemapEntry { url: string; lastModified?: string; changeFrequency?: string; priority?: number; alternates: { languages: Record<string, string> }; images?: string[] }
/**
 * 0.18: an entry with the document behind it, for plugins (`sitemap` extension point) before it is published. `kind`
 * (TES-702): `root` is a language root without a front page document, `app` an app route (`pathnames`); a plugin's own
 * entries may leave it out.
 */
export interface SitemapRow extends SitemapEntry { id: string | null; type: string; lang: string; kind?: 'document' | 'archive' | 'root' | 'app' }

/**
 * Sitemap entries: current documents, archives, app routes without params, and (TES-702) each language root that no
 * document provides, so the homepage is never missing and never doubled. Never fallback rows, previous paths or
 * disabled languages.
 */
export function sitemapEntries(index: RouteIndex, opts: { site?: string | null; fallbackOrigin?: string } = {}): SitemapEntry[] {
  return sitemapRows(index, opts).map(publicEntry)
}

/** Drop the plugin-facing keys (`id`, `type`, `lang`) so responses keep the Next `MetadataRoute.Sitemap` shape. */
export function publicEntry(r: SitemapRow): SitemapEntry {
  const { id: _id, type: _type, lang: _lang, kind: _kind, ...entry } = r
  return entry
}

/** `sitemapEntries` with the document id, type and language of every URL (the input of plugin `sitemap` hooks). */
export function sitemapRows(index: RouteIndex, opts: { site?: string | null; fallbackOrigin?: string } = {}): SitemapRow[] {
  const cfg = (opts.site && index.configs.get(opts.site)) || index.config()
  if (!cfg) return []
  const abs = (origin: string, path: string) => (origin || cfg.primaryOrigin || (opts.fallbackOrigin ?? '').replace(/\/$/, '')) + path
  const def = langOf(cfg, cfg.defaultLanguage)
  const alternatesOf = (group: RouteRow[]) => {
    const languages: Record<string, string> = {}
    for (const a of group) {
      if (a.kind === 'fallback') continue
      const l = langOf(cfg, a.lang)
      if (l && !languages[l.tag]) languages[l.tag] = abs(a.origin, a.path)
    }
    if (cfg.routing.xDefault !== 'none' && def && languages[def.tag]) languages['x-default'] = languages[def.tag]
    return languages
  }
  const out: SitemapRow[] = []
  // TES-702: the language roots no row owns (no front page document; a fallback row keeps it out, like other fallbacks).
  const roots = rootsGroup(cfg)
  for (const r of roots) {
    if (index.get(cfg.site, r.origin, r.path)) continue
    out.push({ url: abs(r.origin, r.path), alternates: { languages: alternatesOf(roots) }, id: null, type: '', lang: r.lang, kind: 'root' })
  }
  for (const r of index.rows) {
    if (r.site !== cfg.site || r.kind === 'fallback') continue
    const p = cfg.permalinks[r.type]
    if (p?.sitemap?.include === false) continue
    out.push({ url: abs(r.origin, r.path), ...(r.updatedAt ? { lastModified: r.updatedAt } : {}),
      ...(p?.sitemap?.changefreq ? { changeFrequency: p.sitemap.changefreq } : {}), ...(typeof p?.sitemap?.priority === 'number' ? { priority: p.sitemap.priority } : {}),
      alternates: { languages: alternatesOf(index.group(cfg.site, r.groupId)) }, id: r.docId || null, type: r.type, lang: r.lang,
      kind: r.kind === 'current' ? 'document' : r.kind === 'app' ? 'app' : 'archive' })
  }
  return out
}

/**
 * A whole sitemap as XML (tests and tools; the server pages with sitemapFiles()). Over `pageSize` URLs (default
 * SITEMAP_LIMIT) or 50 MB, without `page` it returns a `<sitemapindex>` pointing at `selfUrl?page=1..n`.
 */
export function sitemapXml(entries: SitemapEntry[], opts: { page?: number; selfUrl?: string; pageSize?: number } = {}): string {
  const files = sitemapFiles(entries, { pageSize: opts.pageSize })
  if (files.length > 1 && !opts.page) {
    const self = opts.selfUrl ?? 'sitemap.xml'
    return sitemapIndexXml(files.map((f) => ({ url: `${self}${self.includes('?') ? '&' : '?'}page=${f.page}`, lastModified: f.lastModified })))
  }
  const f = files[Math.min(Math.max(1, opts.page ?? 1), files.length) - 1]
  return sitemapUrlsetXml(entries.slice(f.start, f.end))
}
