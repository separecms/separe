// SPDX-License-Identifier: MIT
// Next.js helpers for the SEO plugin (App Router). Dependency-free: they call the plugin's HTTP routes and the core
// sitemap with the client's project, dataset and token, so they work with any `createClient(...)` from separe.
//
//   import { createSeo } from 'separe/next/seo'
//   const seo = createSeo(client)                                  // or createSeo({ apiHost, projectId, dataset, token })
//   app/[lang]/layout.tsx:  export const generateMetadata = ({ params }) => seo.siteMetadata({ lang: params.lang })
//   app/[lang]/[[...path]]/page.tsx: export const generateMetadata = ({ params }) => seo.metadata({ path: `/blog/${params.slug}` })
//   <JsonLd>: <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: seo.jsonLd(meta) }} />
//   app/robots.ts:  export default () => seo.robots()                 (includes the GEO plugin's AI crawler rules)
//   app/sitemap.ts: export default () => seo.sitemap()            (generateSitemaps: seo.sitemapPages())
//   app/news-sitemap.xml/route.ts: GET = async () => new Response(await seo.newsSitemap(), …)   (TES-558: Google News)
// It imports only the SDK's retry helper (sdk/retry.js), so the `separe` package ships it as `separe/next/seo`.
import { withRetries } from '../../sdk/retry.js'

/** JSON for a `<script type="application/ld+json">`: `<`, `>` and `&` are escaped so the JSON cannot close the tag. */
function jsonLdString(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/** Verification codes → Next's `verification` (google and yandex have keys; the rest go to `other`). */
const VERIFICATION_TAGS = { bing: 'msvalidate.01', pinterest: 'p:domain_verify', facebook: 'facebook-domain-verification' }
export function toNextVerification(v = {}) {
  const other = Object.fromEntries(Object.entries(VERIFICATION_TAGS).filter(([k]) => v[k]).map(([k, tag]) => [tag, v[k]]))
  const out = { ...(v.google ? { google: v.google } : {}), ...(v.yandex ? { yandex: v.yandex } : {}), ...(Object.keys(other).length ? { other } : {}) }
  return Object.keys(out).length ? out : undefined
}

const robotsOf = (r) => r ? {
  index: r.index !== false, follow: r.follow !== false,
  ...(r.noarchive ? { noarchive: true } : {}), ...(r.noimageindex ? { noimageindex: true } : {}),
  ...(r['max-snippet'] !== undefined || r['max-image-preview'] ? { googleBot: { ...(r['max-snippet'] !== undefined ? { 'max-snippet': r['max-snippet'] } : {}), ...(r['max-image-preview'] ? { 'max-image-preview': r['max-image-preview'] } : {}) } } : {}),
} : undefined

function configOf(source) {
  const c = typeof source?.config === 'function' ? source.config() : source ?? {}
  if (!c.apiHost || !c.projectId) throw new Error('createSeo: pass a separe client or { apiHost, projectId, dataset, token }')
  return { apiHost: String(c.apiHost).replace(/\/+$/, ''), projectId: c.projectId, dataset: c.dataset ?? 'production', token: c.token, fetch: c.fetch, maxRetries: c.maxRetries, retryDelay: c.retryDelay, apiVersion: String(c.apiVersion ?? '1').replace(/^v/, '') }
}

const qs = (o) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

/** Next `Metadata` from the plugin's resolved metadata (`GET /plugins/seo/:pid/meta`). */
export function toNextMetadata(meta) {
  if (!meta) return {}
  const og = meta.openGraph ?? {}
  return {
    title: meta.title ? { absolute: meta.title } : undefined,
    description: meta.description || undefined,
    alternates: { ...(meta.canonical ? { canonical: meta.canonical } : {}), ...(Object.keys(meta.alternates?.languages ?? {}).length ? { languages: meta.alternates.languages } : {}) },
    robots: robotsOf(meta.robots ?? {}),
    // TES-569: every author of the byline: <meta name="author"> and <link rel="author"> per person.
    ...(meta.authors?.length ? { authors: meta.authors.map((a) => ({ name: a.name, ...(a.url ? { url: a.url } : {}) })) } : {}),
    openGraph: {
      title: og.title, description: og.description, url: og.url, siteName: og.siteName, type: og.type, locale: og.locale,
      ...(og.alternateLocale?.length ? { alternateLocale: og.alternateLocale } : {}),
      images: og.images, ...(og.publishedTime ? { publishedTime: og.publishedTime } : {}), ...(og.modifiedTime ? { modifiedTime: og.modifiedTime } : {}),
      ...(og.section ? { section: og.section } : {}), // 0.44 (TES-424): article:section, the primary category
      ...(og.authors?.length ? { authors: og.authors } : {}), // TES-569: article:author, one per author
    },
    twitter: { card: meta.twitter?.card, title: meta.twitter?.title, description: meta.twitter?.description, images: meta.twitter?.images, ...(meta.twitter?.site ? { site: meta.twitter.site } : {}) },
  }
}

/**
 * Next `Metadata` for a root layout from `GET /plugins/seo/:pid/site`: `metadataBase`, `title.default` and
 * `title.template` (pages that call metadata() set absolute titles; app routes that do not still get the template),
 * the description, Open Graph and X defaults, robots defaults and the verification meta tags.
 */
export function toNextSiteMetadata(site) {
  if (!site) return {}
  let base
  try { base = site.metadataBase ? new URL(site.metadataBase) : undefined } catch { base = undefined }
  const og = site.openGraph ?? {}
  return {
    ...(base ? { metadataBase: base } : {}),
    ...(site.title?.default ? { title: { default: site.title.default, template: site.title.template || '%s' } } : site.title?.template ? { title: { default: '', template: site.title.template } } : {}),
    ...(site.description ? { description: site.description } : {}),
    ...(site.siteName ? { applicationName: site.siteName } : {}),
    openGraph: { type: 'website', ...(og.siteName ? { siteName: og.siteName } : {}), ...(og.locale ? { locale: og.locale } : {}), ...(og.alternateLocale?.length ? { alternateLocale: og.alternateLocale } : {}), ...(og.images?.length ? { images: og.images } : {}) },
    twitter: { card: site.twitter?.card ?? 'summary', ...(site.twitter?.site ? { site: site.twitter.site } : {}), ...(site.twitter?.images?.length ? { images: site.twitter.images } : {}) },
    robots: robotsOf(site.robots),
    ...(toNextVerification(site.verification) ? { verification: toNextVerification(site.verification) } : {}),
  }
}

/**
 * The JSON-LD of a page as a string for `<script type="application/ld+json">` (escaped so it cannot close the tag).
 * `meta.jsonLd` already holds the GEO plugin's Article, FAQPage and HowTo when that plugin is on.
 */
export function jsonLd(meta) {
  const list = meta?.jsonLd ?? []
  return list.length ? jsonLdString(list.length === 1 ? list[0] : list) : ''
}

export function createSeo(source, defaults = {}) {
  const cfg = configOf(source)
  // TES-704: a read that fails on the way is tried again (`maxRetries`, default 3; 0 turns it off).
  const doFetch = withRetries(cfg.fetch ?? ((u, i) => globalThis.fetch(u, i)), { maxRetries: cfg.maxRetries, retryDelay: cfg.retryDelay })
  const plugin = `${cfg.apiHost}/plugins/seo/${encodeURIComponent(cfg.projectId)}`
  const routes = `${cfg.apiHost}/p/${encodeURIComponent(cfg.projectId)}/v${cfg.apiVersion}/routes/${encodeURIComponent(cfg.dataset)}`
  const tags = [`separe:${cfg.projectId}`, `separe:${cfg.projectId}:seo`]
  // The caching of a read: `next` as given; `cache` (per call or createSeo's default; 'force-cache' for a static export)
  // with the cache tags and no time-based revalidation; else revalidated every 300 s.
  const caching = (next, cache) => (next ? { next, ...(cache ? { cache } : {}) } : cache ? { cache, next: { tags } } : { next: { revalidate: 300, tags } })
  async function get(url, { json = true, next, cache = defaults.cache, token = cfg.token, missing = json } = {}) {
    const res = await doFetch(url, { headers: { Accept: json ? 'application/json' : 'text/plain', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...caching(next, cache) })
    if (res.status === 404 && missing) return null
    if (!res.ok) throw new Error(`Separe SEO: ${url.replace(cfg.apiHost, '')} answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    return json ? res.json() : res.text()
  }
  const site = (o) => o.site ?? defaults.site
  /** The plugin's resolved metadata for a page (`{ id }` or `{ path }`, plus `lang`, `site`); null when not found. */
  const meta = (o = {}) => get(`${plugin}/meta${qs({ id: o.id, path: o.path, lang: o.lang, site: site(o), url: o.url, dataset: cfg.dataset, perspective: o.draft ? 'drafts' : undefined, explain: o.explain ? 1 : undefined })}`, o)
  /** The site defaults for a root layout (`GET /plugins/seo/:pid/site`); null for an unknown site. */
  const siteInfo = (o = {}) => get(`${plugin}/site${qs({ site: site(o), lang: o.lang, dataset: cfg.dataset })}`, o)
  return {
    meta,
    /**
     * `generateMetadata` of a page: `seo.metadata({ path })` for documents, the homepage, archives (/blog) and app
     * routes (/contact). Titles are absolute: the layout's template does not wrap them again.
     */
    metadata: async (o = {}) => toNextMetadata(await meta(o)),
    site: siteInfo,
    /** `generateMetadata` of a root layout: `export const generateMetadata = ({ params }) => seo.siteMetadata({ lang })`. */
    siteMetadata: async (o = {}) => toNextSiteMetadata(await siteInfo(o)),
    jsonLd,
    /**
     * `app/robots.ts`: Next `MetadataRoute.Robots`. When the GEO plugin is on, its AI crawler rules are already in
     * (the plugin composes them on the server).
     */
    robots: (o = {}) => get(`${plugin}/robots${qs({ site: site(o), host: o.host, dataset: cfg.dataset })}`, o),
    /**
     * `app/sitemap.ts`: Next `MetadataRoute.Sitemap` with hreflang alternates and images (SEO › Sitemap settings
     * applied). One file: `page` (or Next's `id`) picks it, else the first. `host`: only the URLs on that host.
     */
    sitemap: (o = {}) => get(`${routes}/sitemap${qs({ site: site(o), host: o.host, origin: o.origin, page: o.page ?? o.id })}`, o),
    /** `generateSitemaps()`: `[{ id: 1 }, …]`, one per file of the sitemap (the public `…/sitemap/pages`, no token needed). */
    async sitemapPages(o = {}) {
      const r = await get(`${routes}/sitemap/pages${qs({ site: site(o), host: o.host, origin: o.origin })}`, o)
      return Array.from({ length: r?.pages ?? 1 }, (_, i) => ({ id: i + 1 }))
    },
    /**
     * TES-558: `app/news-sitemap.xml/route.ts`: the Google News sitemap XML (the news types' pages of the last two
     * days). Next's sitemap types have no news tags, so a route handler serves it. Null when the site has no news types.
     */
    newsSitemap: (o = {}) => get(`${plugin}/news-sitemap.xml${qs({ site: site(o), lang: o.lang, dataset: cfg.dataset })}`, { ...o, json: false, missing: true }),
  }
}
