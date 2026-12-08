// SPDX-License-Identifier: MIT
// Next.js App Router helpers for the GEO plugin (import from 'separe/next/geo'). Dependency-free: they only call
// the plugin's HTTP routes with fetch, so they also work in other frameworks that use Request/Response.
// This file ships in the MIT separe package (LICENSING.md#file-headers), so it imports nothing from the plugin (AGPL):
// only the bot catalogue of the SDK. scripts/pack.mjs fails when it reaches another plugin file.
//
//   // lib/geo.ts
//   import { createGeo } from 'separe/next/geo'
//   export const geo = createGeo({ client, token: process.env.SEPARE_READ_TOKEN })
//   // multisite: pick the site per request (host, ?site=): createGeo({ client, site: (request) => siteOf(request) })
//   // app/llms.txt/route.ts            export const GET = geo.llmsTxt
//   // app/llms-full.txt/route.ts       export const GET = geo.llmsFullTxt
//   // app/geo-md/route.ts              export const GET = geo.markdown     (proxy.ts rewrites /page.md here)
//   // app/robots.ts                    rules: [...(await geo.robotsRules()), { userAgent: '*', allow: '/' }]
//   // page:                            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(await geo.jsonLd({ path })) }} />
import { AI_BOTS, classifyAiBot } from '../../sdk/ai-bots.js'
import { withRetries } from '../../sdk/retry.js'


/** The AI bot a user agent belongs to, or null: `{ token, vendor, category, group }`. */
export const classifyUserAgent = classifyAiBot

/** Render `MetadataRoute.Robots`-shaped JSON as robots.txt text (the same output as the plugin's own robots.txt). */
export function robotsTxt(robots) {
  const lines = []
  const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v])
  for (const r of list(robots.rules)) {
    for (const ua of list(r.userAgent ?? '*')) lines.push(`User-agent: ${ua}`)
    for (const p of list(r.allow)) lines.push(`Allow: ${p}`)
    for (const p of list(r.disallow)) lines.push(`Disallow: ${p}`)
    if (r.crawlDelay !== undefined) lines.push(`Crawl-delay: ${r.crawlDelay}`)
    lines.push('')
  }
  for (const s of list(robots.sitemap)) lines.push(`Sitemap: ${s}`)
  if (robots.host) lines.push(`Host: ${robots.host}`)
  return lines.join('\n').replace(/\n+$/, '') + '\n'
}

/** A JSON-LD value as text that is safe inside a <script type="application/ld+json"> tag. */
export function jsonLdScript(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

const FORWARD = ['content-type', 'link', 'x-robots-tag', 'etag']

/**
 * @param {{ client: { config(): { apiHost: string, projectId: string, dataset: string, token?: string, fetch?: typeof fetch } },
 *   token?: string, site?: string | ((request?: Request) => string | null | undefined), dataset?: string, revalidate?: number,
 *   cache?: RequestCache, countHits?: boolean, markdownRoute?: string }} options
 */
export function createGeo(options) {
  if (!options?.client?.config) throw new Error('createGeo: `client` (from createClient) is required')
  const cfg = options.client.config()
  // TES-704: a read that fails on the way is tried again (the client's `maxRetries`, default 3; 0 turns it off).
  const doFetch = withRetries(cfg.fetch || ((url, init) => globalThis.fetch(url, init)), { maxRetries: cfg.maxRetries, retryDelay: cfg.retryDelay })
  const base = `${cfg.apiHost}/plugins/geo/${encodeURIComponent(cfg.projectId)}`
  const token = options.token ?? cfg.token
  // Cache tags in the project's namespace, as the plugin route sends them (`separe:<projectId>`, `…:geo`).
  const tags = [`separe:${cfg.projectId}`, `separe:${cfg.projectId}:geo`]
  const revalidate = options.revalidate ?? 300
  const countHits = options.countHits !== false
  /** The site of a request: a fixed id, or `site(request)` for multisite websites (one deployment, a site per host). */
  const siteFor = (request) => (typeof options.site === 'function' ? options.site(request) ?? undefined : options.site)

  /** GET a plugin route. With a request, its origin and query (lang, site) are passed on and its user agent forwarded. */
  async function get(path, params = {}, request) {
    const url = new URL(`${base}${path}`)
    const reqUrl = request ? new URL(request.url) : null
    const q = { site: params.site ?? siteFor(request), dataset: options.dataset ?? cfg.dataset, origin: reqUrl?.origin, lang: reqUrl?.searchParams.get('lang') ?? undefined, ...params }
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    const headers = { accept: '*/*' }
    if (token) headers.authorization = `Bearer ${token}`
    const ua = request?.headers?.get?.('user-agent')
    const bot = ua && classifyUserAgent(ua)
    // Bot visits are forwarded uncached so the plugin can count them; everyone else gets the cached copy.
    if (bot && countHits) headers['x-geo-user-agent'] = ua
    // `cache` (e.g. 'force-cache' for a static export): that mode with the tags, no time-based revalidation.
    const init = bot && countHits ? { headers, cache: 'no-store' } : options.cache ? { headers, cache: options.cache, next: { tags } } : { headers, next: { revalidate, tags } }
    return doFetch(url.toString(), init)
  }

  /** Pass a plugin response on, with CDN caching for successful ones. */
  async function relay(res) {
    const headers = new Headers()
    for (const h of FORWARD) { const v = res.headers.get(h); if (v) headers.set(h, v) }
    headers.set('cache-control', res.ok ? `public, max-age=0, s-maxage=${revalidate}, stale-while-revalidate=86400` : 'no-store')
    if (!res.ok && !headers.get('content-type')?.startsWith('text/')) headers.set('content-type', 'text/plain; charset=utf-8')
    const body = res.ok ? await res.text() : res.status === 404 ? 'Not found\n' : 'Unavailable\n'
    return new Response(body, { status: res.ok ? 200 : res.status === 404 ? 404 : 502, headers })
  }

  /** The `.md` path of a request: `?path=` (set by the proxy rewrite) or the request path itself. */
  const mdPath = (request) => {
    const u = new URL(request.url)
    return u.searchParams.get('path') || u.pathname
  }

  const hits = []
  let timer = null
  async function flush() {
    timer = null
    const batch = hits.splice(0, 500)
    if (!batch.length) return
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    try { await doFetch(`${base}/hits`, { method: 'POST', headers, body: JSON.stringify({ hits: batch }), cache: 'no-store' }) } catch { /* best effort */ }
  }

  return {
    /** `app/llms.txt/route.ts`: `export const GET = geo.llmsTxt` */
    llmsTxt: async (request) => relay(await get('/llms.txt', {}, request)),
    /** `app/llms-full.txt/route.ts`: `export const GET = geo.llmsFullTxt` */
    llmsFullTxt: async (request) => relay(await get('/llms-full.txt', {}, request)),
    /** The Markdown version of a page (`?path=/blog/hello` or the request path without `.md`). */
    markdown: async (request) => relay(await get('/md', { path: mdPath(request) }, request)),
    /** AI crawler rules to merge into `app/robots.ts` (Next `MetadataRoute.Robots['rules']`). `site` overrides the option. */
    async robotsRules({ site } = {}) {
      const res = await get('/robots', site ? { site } : {})
      if (!res.ok) return []
      return (await res.json()).rules ?? []
    },
    /** JSON-LD array for a page, by `path` or `id`. Serialize it with `jsonLdScript`. `site` overrides the option. */
    async jsonLd({ path, id, lang, site } = {}) {
      const res = await get('/jsonld', { path, id, lang, ...(site ? { site } : {}) })
      if (!res.ok) return []
      return (await res.json()).jsonLd ?? []
    },
    /**
     * Count an AI crawler visit to an HTML page (call it from proxy.ts / middleware.ts). Hits are batched and posted
     * every few seconds; other visitors are ignored. Returns the bot, or null.
     */
    reportHit(request, kind = 'html') {
      const ua = request?.headers?.get?.('user-agent')
      const bot = classifyUserAgent(ua)
      if (!bot || !countHits) return bot
      hits.push({ token: bot.token, kind, count: 1 })
      if (hits.length >= 500) void flush()
      else if (!timer) { timer = setTimeout(() => void flush(), 5000); timer.unref?.() }
      return bot
    },
    flushHits: flush,
  }
}

/**
 * For proxy.ts / middleware.ts: the URL to rewrite a Markdown request to, or null. Matches `/page.md`, `/index.md`
 * and `Accept: text/markdown` (without text/html), and never `/llms.txt` or `/llms-full.txt`.
 *   const md = geoMarkdownRewrite(request); if (md) return NextResponse.rewrite(md)
 */
export function geoMarkdownRewrite(request, { route = '/geo-md' } = {}) {
  const url = new URL(request.url)
  if (url.pathname.startsWith(route)) return null
  const accept = request.headers?.get?.('accept') ?? ''
  const wantsMd = /\.md$/i.test(url.pathname) || (/text\/markdown/i.test(accept) && !/text\/html/i.test(accept))
  if (!wantsMd) return null
  const target = new URL(route, url)
  target.searchParams.set('path', url.pathname)
  for (const k of ['lang', 'site']) { const v = url.searchParams.get(k); if (v) target.searchParams.set(k, v) }
  return target
}
