// Sites, languages and URL structure for this app come from the CMS (Settings → Languages & URLs), as a static
// snapshot: `npm run routes:pull` writes separe.routing.json (see `separe routes pull`). The proxy reads it, so
// it never calls the CMS per request; documents are resolved in the page (`routes()` in lib/separe.ts).
// Edge-safe: no Node APIs, so proxy.ts can import it.
import { localePath as sdkLocalePath, routeRequest, type ProxyOptions } from 'separe/next'
import type { RoutingBundle, PublicRoutingConfig, RouteSwitcherEntry } from 'separe'
import snapshot from '@/separe.routing.json'

export const routing = snapshot as RoutingBundle
export const SITES: PublicRoutingConfig[] = routing.sites
export const SITE_PARAM = 'site'
export const siteById = (id: string | undefined | null) => SITES.find((s) => s.site === id)
export const languageOf = (site: string, lang: string) => siteById(site)?.languages.find((l) => l.id === lang)

/** Proxy options: host → site (or ?site=<id> locally, remembered in a cookie), /<lang>/… → /<site>/<lang>/…. */
export const proxyOptions: ProxyOptions = { config: routing, rewriteTo: '/[site]/[lang]', siteParam: SITE_PARAM }

/**
 * The site of a request, decided like proxy.ts (?site=, the remembered site, the host), for route handlers the proxy
 * does not rewrite (/llms.txt, /llms-full.txt, the Markdown pages, the sitemap and robots.txt).
 */
export function siteOfRequest(request: Request): string {
  const url = new URL(request.url)
  url.pathname = '/'
  return routeRequest(new Request(url, { headers: request.headers }), proxyOptions).site ?? SITES[0].site
}

/** The same for metadata routes (app/sitemap.ts, app/robots.ts), which get the request headers only. */
export const siteOfHeaders = (headers: Headers) => siteOfRequest(new Request('http://localhost/', { headers }))

/** Public path of a language-relative path (`/artikel`), with the prefix the URL strategy gives `lang`. */
export const localePath = (site: string, lang: string, path = '') => sdkLocalePath(routing, lang, path, site)

/**
 * Hrefs typed by editors (`/blog` in a call-to-action) are written for the default language. A type's archive base
 * maps to that archive in `lang` (`/blog` → `/de/artikel`); other relative paths only get the language prefix.
 */
export function localizeHref(site: string, lang: string, href: string): string {
  if (!href.startsWith('/') || href.startsWith('//')) return href
  const cfg = siteById(site)
  if (!cfg) return href
  for (const bases of Object.values(cfg.archives)) if (bases[cfg.defaultLanguage] === href && bases[lang]) return bases[lang]
  return localePath(site, lang, href)
}

/** Language switcher for app-defined routes (same path in every language), shaped like the resolver's `switcher`. */
export function appSwitcher(site: string, lang: string, path: string): RouteSwitcherEntry[] {
  return (siteById(site)?.languages ?? []).map((l) => ({ lang: l.id, tag: l.tag, nativeName: l.nativeName, ...(l.flag ? { flag: l.flag } : {}), dir: l.dir,
    url: localePath(site, l.id, path), current: l.id === lang, available: true }))
}

/** Static params for the root layout: every site × language it serves. */
export const siteLangParams = () => SITES.flatMap((s) => s.languages.map((l) => ({ site: s.site, lang: l.id })))
