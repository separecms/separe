// TES-196: HTTP caching headers for read routes (query, documents, routes).
//
//   public:  anonymous GET of the published perspective of a public dataset. Shared caches may store it:
//            Cache-Control: public, max-age, s-maxage, stale-while-revalidate + Cache-Tag / Surrogate-Key.
//   private: everything else (tokens, sessions, drafts/raw, private datasets): Cache-Control: private, no-store
//            (security audit 0.3: nothing authenticated is stored by browsers or CDNs). The ETag is still sent, so
//            API clients that keep their own copy (SDK, servers) can revalidate with If-None-Match → 304.
// Responses always vary on Authorization and Cookie, so a cache never answers an authenticated request with an
// anonymous response or the other way round.
import type { Context } from 'hono'
import { httpCachePolicy, type CacheSettings } from './settings.ts'
import { projectTag, datasetTag, typeTag, untypedTag } from './tags.ts'

export const PRIVATE_CACHE_CONTROL = 'private, no-store'

export function publicCacheControl(settings: { cache?: CacheSettings }): string {
  const p = httpCachePolicy(settings)
  return `public, max-age=${p.maxAge}, s-maxage=${p.sMaxAge}, stale-while-revalidate=${p.staleWhileRevalidate}`
}

/**
 * CDN tags for a response (src/cache/tags.ts): the project's root tag `separe:<projectId>`, the dataset tag the purge
 * hook uses (`separe:<projectId>:ds:<dataset>`), `separe:<projectId>:untyped` when the query names no type (so a tag
 * purge also refreshes it), and the query's own `cacheTags` (`separe:<projectId>:type:<type>`, `…:doc:<id>`).
 */
export function surrogateKeys(projectId: string, dataset: string, cacheTags: string[]): string[] {
  const keys = [projectTag(projectId), datasetTag(projectId, dataset)]
  const typePrefix = typeTag(projectId, '')
  if (!cacheTags.some((t) => t.startsWith(typePrefix))) keys.push(untypedTag(projectId))
  for (const t of cacheTags) if (/^[\w.:-]+$/.test(t) && t.length <= 200 && !keys.includes(t)) keys.push(t)
  // Cloudflare limits the header to 16 KB and Fastly a key list to 16 KB; 64 tags of ≤ 200 bytes stay well below.
  return keys.slice(0, 66)
}
export { datasetTag, assetCacheTag, projectTag } from './tags.ts'

/** RFC 9110 If-None-Match: weak comparison, list of tags or `*`. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false
  if (header.trim() === '*') return true
  const bare = etag.replace(/^W\//, '')
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === bare)
}

interface CacheHeaderInput {
  /** Shared caching allowed (anonymous, published, public dataset, GET/HEAD). */
  shared: boolean
  settings: { cache?: CacheSettings }
  etag?: string
  tags?: string[]
  /** HIT | MISS | BYPASS of the in-process cache (X-Separe-Cache). */
  status?: string
}

/** Set caching headers; returns a 304 response when the request's If-None-Match matches. */
export function applyCacheHeaders(c: Context<any>, h: CacheHeaderInput): Response | null {
  c.header('Vary', 'Authorization, Cookie', { append: true })
  c.header('Cache-Control', h.shared ? publicCacheControl(h.settings) : PRIVATE_CACHE_CONTROL)
  if (h.status) c.header('X-Separe-Cache', h.status)
  if (h.shared && h.tags?.length) {
    c.header('Cache-Tag', h.tags.join(','))
    c.header('Surrogate-Key', h.tags.join(' '))
  }
  const method = c.req.method
  if (h.etag && (method === 'GET' || method === 'HEAD')) {
    c.header('ETag', h.etag)
    if (etagMatches(c.req.header('if-none-match'), h.etag)) return c.body(null, 304)
  }
  return null
}
