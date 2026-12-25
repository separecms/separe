// SPDX-License-Identifier: MIT
// Next.js helpers for the SEO plugin (App Router). Dependency-free: they call the plugin's HTTP routes and the core
// sitemap with the client's project, dataset and token, so they work with any `createClient(...)` from separe.
//
//   import { createSeo } from 'separe/next/seo'
//   const seo = createSeo(client)                                  // or createSeo({ apiHost, projectId, dataset, token })
//   app/[lang]/layout.tsx:  export const generateMetadata = ({ params }) => seo.siteMetadata({ lang: params.lang })
//   app/[lang]/[[...path]]/page.tsx: export const generateMetadata = ({ params }) => seo.metadata({ path: `/blog/${params.slug}` })
//   <JsonLd>: <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: seo.jsonLd(meta) }} />
//   app/robots.ts:  export default () => seo.robots()                 (your rules and the AI crawler rules)
//   app/sitemap.ts: export default () => seo.sitemap()            (generateSitemaps: seo.sitemapPages())
//   app/news-sitemap.xml/route.ts: GET = async () => new Response(await seo.newsSitemap(), …)   (TES-558: Google News)
//   app/llms.txt/route.ts:       export const GET = seo.llmsTxt        (AI visibility; app/llms-full.txt: seo.llmsFullTxt)
//   app/page-md/route.ts:        export const GET = seo.markdown       (proxy.ts rewrites /page.md here: markdownRewrite)
//   proxy.ts:                    const md = await seo.negotiateMarkdown(request); if (md) return md   (Accept: text/markdown)
// This file ships in the MIT separe package (LICENSING.md#file-headers) as `separe/next/seo`, so it imports nothing from
// the plugin (AGPL): only the SDK's retry helper and bot catalogue. scripts/pack.mjs fails when it reaches another file.
import { classifyAiBot } from '../../sdk/ai-bots.js'
import { withRetries } from '../../sdk/retry.js'

/** The AI bot a user agent belongs to, or null: `{ token, vendor, category, group }`. */
export const classifyUserAgent = classifyAiBot

/** JSON for a `<script type="application/ld+json">`: `<`, `>` and `&` are escaped so the JSON cannot close the tag. */
export function jsonLdScript(data) {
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
    alternates: { ...(meta.canonical ? { canonical: meta.canonical } : {}), ...(Object.keys(meta.alternates?.languages ?? {}).length ? { languages: meta.alternates.languages } : {}),
      // <link rel="alternate" type="text/markdown">: how an agent that reads the HTML finds the page as Markdown.
      ...(meta.alternates?.markdown ? { types: { 'text/markdown': meta.alternates.markdown } } : {}) },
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
 * `meta.jsonLd` holds the page's Article, FAQPage and HowTo too while the AI visibility part of the plugin is on.
 */
export function jsonLd(meta) {
  const list = meta?.jsonLd ?? []
  return list.length ? jsonLdScript(list.length === 1 ? list[0] : list) : ''
}

export function createSeo(source, defaults = {}) {
  const cfg = configOf(source)
  // TES-704: a read that fails on the way is tried again (`maxRetries`, default 3; 0 turns it off).
  const doFetch = withRetries(cfg.fetch ?? ((u, i) => globalThis.fetch(u, i)), { maxRetries: cfg.maxRetries, retryDelay: cfg.retryDelay })
  const plugin = `${cfg.apiHost}/plugins/seo/${encodeURIComponent(cfg.projectId)}`
  const routes = `${cfg.apiHost}/p/${encodeURIComponent(cfg.projectId)}/v${cfg.apiVersion}/routes/${encodeURIComponent(cfg.dataset)}`
  const tags = [`separe:${cfg.projectId}`, `separe:${cfg.projectId}:seo`]
  // The caching of a read: `next` as given; `cache` (per call or createSeo's default; 'force-cache' for a static export)
  // with the cache tags and no time-based revalidation; else revalidated every `revalidate` seconds (300).
  const caching = (next, cache) => (next ? { next, ...(cache ? { cache } : {}) } : cache ? { cache, next: { tags } } : { next: { revalidate, tags } })
  async function get(url, { json = true, next, cache = defaults.cache, token = cfg.token, missing = json } = {}) {
    const res = await doFetch(url, { headers: { Accept: json ? 'application/json' : 'text/plain', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...caching(next, cache) })
    if (res.status === 404 && missing) return null
    if (!res.ok) throw new Error(`Separe SEO: ${url.replace(cfg.apiHost, '')} answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    return json ? res.json() : res.text()
  }
  const revalidate = defaults.revalidate ?? 300
  const countHits = defaults.countHits !== false
  /** The site of a call: its own, a fixed default, or `site(request)` for one deployment that serves several sites. */
  const site = (o, request) => o.site ?? (typeof defaults.site === 'function' ? defaults.site(request) ?? undefined : defaults.site)
  /** The plugin's resolved metadata for a page (`{ id }` or `{ path }`, plus `lang`, `site`); null when not found. */
  const meta = (o = {}) => get(`${plugin}/meta${qs({ id: o.id, path: o.path, lang: o.lang, site: site(o), url: o.url, dataset: cfg.dataset, perspective: o.draft ? 'drafts' : undefined, explain: o.explain ? 1 : undefined })}`, o)
  /** The site defaults for a root layout (`GET /plugins/seo/:pid/site`); null for an unknown site. */
  const siteInfo = (o = {}) => get(`${plugin}/site${qs({ site: site(o), lang: o.lang, dataset: cfg.dataset })}`, o)

  // ---- AI visibility: the routes a website serves on its own host (llms.txt, llms-full.txt, Markdown pages)
  const authorization = cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}
  /** A plugin answer passed on: the request's origin and query (lang) go along, with CDN caching for successful ones. */
  async function relay(path, request, params = {}) {
    const from = new URL(request.url)
    const ua = request.headers?.get?.('user-agent')
    // Bot visits are forwarded uncached so the plugin can count them; everyone else gets the cached copy.
    const bot = countHits && classifyUserAgent(ua)
    const url = `${plugin}${path}${qs({ site: site({}, request), dataset: cfg.dataset, origin: from.origin, lang: from.searchParams.get('lang'), ...params })}`
    const res = await doFetch(url, { headers: { accept: '*/*', ...authorization, ...(bot ? { 'x-geo-user-agent': ua } : {}) }, ...(bot ? { cache: 'no-store' } : caching(undefined, defaults.cache)) })
    const headers = new Headers()
    for (const h of FORWARD) { const v = res.headers.get(h); if (v) headers.set(h, v) }
    headers.set('cache-control', res.ok ? `public, max-age=0, s-maxage=${revalidate}, stale-while-revalidate=86400` : 'no-store')
    if (!res.ok && !headers.get('content-type')?.startsWith('text/')) headers.set('content-type', 'text/plain; charset=utf-8')
    return new Response(res.ok ? await res.text() : res.status === 404 ? 'Not found\n' : 'Unavailable\n', { status: res.ok ? 200 : res.status === 404 ? 404 : 502, headers })
  }
  const hits = []
  let timer = null
  async function flushHits() {
    timer = null
    const batch = hits.splice(0, 500)
    if (!batch.length) return
    try { await doFetch(`${plugin}/hits`, { method: 'POST', headers: { 'content-type': 'application/json', ...authorization }, body: JSON.stringify({ hits: batch }), cache: 'no-store' }) } catch { /* best effort */ }
  }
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
     * `app/robots.ts`: Next `MetadataRoute.Robots`: the site's own rules and the AI crawler rules, composed on the server.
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
    /** `app/llms.txt/route.ts`: `export const GET = seo.llmsTxt` */
    llmsTxt: (request) => relay('/llms.txt', request),
    /** `app/llms-full.txt/route.ts`: `export const GET = seo.llmsFullTxt` */
    llmsFullTxt: (request) => relay('/llms-full.txt', request),
    /** `app/page-md/route.ts`: the Markdown version of a page (`?path=`, set by markdownRewrite(), or the request path). */
    markdown: (request) => { const u = new URL(request.url); return relay('/md', request, { path: u.searchParams.get('path') || u.pathname }) },
    /**
     * For proxy.ts: the page as Markdown for a client that prefers it (`Accept: text/markdown`, alone or ranked before
     * HTML, as coding agents send), at the page's own URL. Null for everybody else, and when the page has no Markdown
     * (an app route, an archive) or Separe does not answer: carry on, and the client gets the HTML.
     * No shared cache may keep the answer: one that ignores `Vary` would hand Markdown to the next person.
     * Call it after your own access checks: it answers instead of the page.
     */
    async negotiateMarkdown(request) {
      if (!['GET', 'HEAD'].includes(request.method) || !prefersMarkdown(request.headers?.get?.('accept'))) return null
      const { pathname } = new URL(request.url)
      let res
      try { res = await relay('/md', request, { path: pathname }) } catch { return null }
      if (res.status !== 200) return null
      res.headers.set('vary', 'Accept')
      res.headers.set('cache-control', 'private, no-store')
      return request.method === 'HEAD' ? new Response(null, { headers: res.headers }) : res
    },
    /**
     * Count an AI crawler visit to an HTML page (call it from proxy.ts / middleware.ts). Hits are batched and posted
     * every few seconds; other visitors are ignored. Returns the bot, or null.
     */
    reportHit(request, kind = 'html') {
      const bot = classifyUserAgent(request?.headers?.get?.('user-agent'))
      if (!bot || !countHits) return bot
      hits.push({ token: bot.token, kind, count: 1 })
      if (hits.length >= 500) void flushHits()
      else if (!timer) { timer = setTimeout(() => void flushHits(), 5000); timer.unref?.() }
      return bot
    },
    flushHits,
  }
}

const FORWARD = ['content-type', 'link', 'x-robots-tag', 'etag']

/**
 * Does a client want Markdown rather than HTML? It must name `text/markdown` (a wildcard is no wish for it) and not rank
 * HTML higher: by the q-values, and by the order when they are equal. Browsers never name it.
 */
export function prefersMarkdown(accept) {
  const list = String(accept ?? '').toLowerCase().split(',').map((x) => {
    const [type, ...params] = x.split(';').map((p) => p.trim())
    const q = params.find((p) => /^q\s*=/.test(p))
    const n = q === undefined ? 1 : Number(q.split('=')[1])
    return { type, q: Number.isFinite(n) ? n : 0 }
  })
  const md = list.findIndex((x) => x.type === 'text/markdown' && x.q > 0)
  if (md < 0) return false
  return list.every((x, i) => (x.type !== 'text/html' && x.type !== 'application/xhtml+xml') || x.q < list[md].q || (x.q === list[md].q && i > md))
}

/**
 * For proxy.ts / middleware.ts: the URL to rewrite the Markdown address of a page to (`/page.md`, `/index.md`), or null.
 * `Accept: text/markdown` at the page's own address is seo.negotiateMarkdown().
 *   const md = markdownRewrite(request); if (md) return NextResponse.rewrite(md)
 */
export function markdownRewrite(request, { route = '/page-md' } = {}) {
  const url = new URL(request.url)
  if (url.pathname === route) return null
  if (!/\.md$/i.test(url.pathname)) return null
  const target = new URL(route, url)
  target.searchParams.set('path', url.pathname)
  for (const k of ['lang', 'site']) { const v = url.searchParams.get(k); if (v) target.searchParams.set(k, v) }
  return target
}
