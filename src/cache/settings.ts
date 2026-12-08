// TES-196: per-project cache settings (`settings.cache`) over built-in defaults.
import { SepareError } from '../lib/errors.ts'
import { processEnvironment } from '../config.ts'

export interface PurgeSettings {
  /** `generic`: POST JSON to `url`. `cloudflare` / `fastly`: their purge-by-tag APIs. */
  provider: 'generic' | 'cloudflare' | 'fastly'
  url?: string
  /** Extra request headers (generic). Values may be `env:NAME`; secret-looking headers must be. */
  headers?: Record<string, string>
  zoneId?: string
  serviceId?: string
  /** API token for Cloudflare / Fastly. Must be an `env:NAME` reference (settings are readable by project members). */
  apiToken?: string
  /** `dataset` (default): purge everything of the dataset on every publish. `tags`: only the types and documents that changed. */
  scope?: 'dataset' | 'tags'
}

export interface CacheSettings {
  /** In-process query result cache for this project (default true; SEPARE_QUERY_CACHE_MAX_MB=0 turns it off for the server). */
  query?: boolean
  /** Upper bound for the in-process TTL in seconds (default 300). */
  ttl?: number
  /** Browser cache lifetime of public responses (Cache-Control max-age), seconds. */
  maxAge?: number
  /** Shared (CDN) cache lifetime of public responses (s-maxage), seconds. */
  sMaxAge?: number
  /** stale-while-revalidate, seconds. */
  staleWhileRevalidate?: number
  /** Optional CDN purge on publish. */
  purge?: PurgeSettings | null
}

const DEFAULT_HINT = 'Example: { "maxAge": 60, "sMaxAge": 300, "staleWhileRevalidate": 600, "purge": { "provider": "cloudflare", "zoneId": "…", "apiToken": "env:CF_PURGE_TOKEN" } }. See docs/self-hosting/performance-and-caching.md'
/** 400 invalid_cache_settings with a hint. */
const badRequest = (message: string, extra: { hint?: string; example?: unknown } = {}) =>
  new SepareError(400, 'invalid_cache_settings', message, { hint: extra.hint ?? DEFAULT_HINT })

interface HttpCachePolicy { maxAge: number; sMaxAge: number; staleWhileRevalidate: number }

/**
 * Effective HTTP caching for public responses of a project: settings.cache, else the defaults (60 / max-age / 600).
 */
export function httpCachePolicy(settings: { cache?: CacheSettings }): HttpCachePolicy {
  const c = settings.cache ?? {}
  const maxAge = c.maxAge ?? 60
  return {
    maxAge,
    sMaxAge: c.sMaxAge ?? maxAge,
    staleWhileRevalidate: c.staleWhileRevalidate ?? 600,
  }
}

const SECRET_HEADER = /auth|key|token|secret|signature|password/i
const ENV_REF = /^env:[A-Z_][A-Z0-9_]*$/
/**
 * The environment variables CDN purge settings may name: purge-like names (CDN_…, PURGE_…, SEPARE_PURGE_…, CF_…,
 * CLOUDFLARE_…, FASTLY_…, or …_PURGE…). Never Separe's own (SEPARE_ otherwise): a purge request sends the value to a
 * URL the project chooses.
 */
const PURGE_ENV = /^(?:(?:CDN|PURGE|SEPARE_PURGE|CF|CLOUDFLARE|FASTLY)_[A-Z0-9_]*|[A-Z0-9_]*_PURGE(?:_[A-Z0-9_]*)?)$/
export const purgeEnvAllowed = (name: string): boolean => PURGE_ENV.test(name) && (!name.startsWith('SEPARE_') || name.startsWith('SEPARE_PURGE_'))
const envHint = 'Name a purge variable: CDN_…, PURGE_…, SEPARE_PURGE_…, CF_…, CLOUDFLARE_…, FASTLY_… or one with _PURGE in it (e.g. "env:CF_PURGE_TOKEN"). Separe\'s own variables are never sent'
const checkEnvName = (v: string, where: string) => {
  if (ENV_REF.test(v) && !purgeEnvAllowed(v.slice(4))) throw badRequest(`${where} names ${v.slice(4)}, which a purge request may not send`, { hint: envHint })
}

/** Validate and normalize a `settings.cache` patch. Throws 400 with a hint. */
export function normalizeCacheSettings(input: unknown): CacheSettings | null {
  if (input === null) return null
  if (typeof input !== 'object' || Array.isArray(input)) throw badRequest('settings.cache must be an object', { example: { maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 } })
  const i = input as Record<string, unknown>
  const out: CacheSettings = {}
  const secs = (k: 'ttl' | 'maxAge' | 'sMaxAge' | 'staleWhileRevalidate') => {
    if (i[k] === undefined) return
    const v = i[k]
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 31_536_000) throw badRequest(`settings.cache.${k} must be whole seconds between 0 and 31536000`)
    out[k] = v
  }
  for (const k of ['ttl', 'maxAge', 'sMaxAge', 'staleWhileRevalidate'] as const) secs(k)
  if (i.query !== undefined) {
    if (typeof i.query !== 'boolean') throw badRequest('settings.cache.query must be true or false')
    out.query = i.query
  }
  for (const k of Object.keys(i)) if (!['query', 'ttl', 'maxAge', 'sMaxAge', 'staleWhileRevalidate', 'purge'].includes(k)) throw badRequest(`Unknown setting settings.cache.${k}`, { hint: 'Allowed: query, ttl, maxAge, sMaxAge, staleWhileRevalidate, purge' })
  if (i.purge !== undefined) out.purge = i.purge === null ? null : normalizePurge(i.purge)
  return out
}

function normalizePurge(input: unknown): PurgeSettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw badRequest('settings.cache.purge must be an object')
  const p = input as Record<string, unknown>
  const provider = p.provider ?? 'generic'
  if (provider !== 'generic' && provider !== 'cloudflare' && provider !== 'fastly') throw badRequest('settings.cache.purge.provider must be generic, cloudflare or fastly')
  const scope = p.scope ?? 'dataset'
  if (scope !== 'dataset' && scope !== 'tags') throw badRequest('settings.cache.purge.scope must be dataset or tags')
  const str = (k: string) => (p[k] === undefined ? undefined : typeof p[k] === 'string' && p[k] ? (p[k] as string) : (() => { throw badRequest(`settings.cache.purge.${k} must be a non-empty string`) })())
  const out: PurgeSettings = { provider, scope }
  if (provider === 'generic') {
    const url = str('url')
    if (!url || !/^https?:\/\//.test(url)) throw badRequest('settings.cache.purge.url must be an http(s) URL for the generic provider')
    out.url = url
  }
  if (provider === 'cloudflare') { out.zoneId = str('zoneId'); if (!out.zoneId) throw badRequest('settings.cache.purge.zoneId is required for Cloudflare') }
  if (provider === 'fastly') { out.serviceId = str('serviceId'); if (!out.serviceId) throw badRequest('settings.cache.purge.serviceId is required for Fastly') }
  const token = str('apiToken')
  if (provider !== 'generic' && !token) throw badRequest(`settings.cache.purge.apiToken is required for ${provider}`, { hint: 'Use an environment reference such as "env:CF_PURGE_TOKEN"' })
  if (token !== undefined) {
    if (!ENV_REF.test(token)) throw badRequest('settings.cache.purge.apiToken must be an environment reference like "env:CDN_TOKEN"', { hint: 'Project settings are readable by project members; keep the secret in the server environment.' })
    checkEnvName(token, 'settings.cache.purge.apiToken')
    out.apiToken = token
  }
  if (p.headers !== undefined) {
    if (typeof p.headers !== 'object' || p.headers === null || Array.isArray(p.headers)) throw badRequest('settings.cache.purge.headers must be an object')
    out.headers = {}
    for (const [k, v] of Object.entries(p.headers as Record<string, unknown>)) {
      if (typeof v !== 'string' || !/^[A-Za-z0-9-]+$/.test(k)) throw badRequest(`settings.cache.purge.headers.${k} must be a string header value`)
      if (SECRET_HEADER.test(k) && !ENV_REF.test(v)) throw badRequest(`settings.cache.purge.headers.${k} looks secret: use an environment reference like "env:PURGE_KEY"`)
      checkEnvName(v, `settings.cache.purge.headers.${k}`)
      out.headers[k] = v
    }
  }
  for (const k of Object.keys(p)) if (!['provider', 'url', 'headers', 'zoneId', 'serviceId', 'apiToken', 'scope'].includes(k)) throw badRequest(`Unknown setting settings.cache.purge.${k}`)
  return out
}

/** Resolve `env:NAME` references (undefined when the variable is not set). */
export function resolveSecret(v: string | undefined): string | undefined {
  if (v === undefined) return undefined
  if (!ENV_REF.test(v)) return v
  return purgeEnvAllowed(v.slice(4)) ? processEnvironment()[v.slice(4)] || undefined : undefined // never Separe's own secrets
}
