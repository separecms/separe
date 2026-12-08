// TES-009: website preview for visual editing. Preview origins (the allowlist the Studio may frame and post to),
// short-lived draft-mode tokens, and a document's preview targets (its page on every site).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ProjectSettings } from '../store/types.ts'
import { badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'

/** Seconds a draft-mode token stays valid. Long enough to load a slow preview, short enough to be useless in a log. */
export const PREVIEW_TOKEN_TTL = 300
const PREVIEW_TOKEN_PREFIX = 'tsp1'
const MAX_ORIGINS = 20

export function originOf(u: unknown): string | null {
  if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) return null
  try {
    // Templates may hold {tokens} in the host part only in theory; the origin is what is left of the URL.
    const url = new URL(u.replace(/\{[a-z_]+\}/gi, 'x'))
    return url.origin === 'null' ? null : url.origin
  } catch { return null }
}

/**
 * The origins the Studio may frame and exchange messages with: the project preview URL, every site's preview URL and
 * site URL (where the draft-mode route redirects to), plus `settings.preview.origins`. Nothing else is trusted.
 */
export function previewOrigins(s: Pick<ProjectSettings, 'preview' | 'sites'>): string[] {
  const out = new Set<string>()
  const add = (u: unknown) => { const o = originOf(u); if (o) out.add(o) }
  add(s.preview?.url)
  for (const o of s.preview?.origins ?? []) add(o)
  for (const site of s.sites ?? []) { add(site.previewUrl); add(site.url) }
  return [...out]
}

/**
 * Add preview origins to a Studio CSP's `frame-src` and `form-action` (the Presentation tool frames the website and
 * posts the draft-mode form to it). Only plain `scheme://host[:port]` tokens are added, so nothing can end the directive.
 */
export function addPreviewOriginsToCsp(csp: string, origins: string[]): string {
  const safe = [...new Set(origins)].filter((o) => /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(o) || /^https?:\/\/\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(o))
  if (!safe.length) return csp
  const extra = ' ' + safe.join(' ')
  return csp.replace(/(frame-src [^;]*)/, `$1${extra}`).replace(/(form-action [^;]*)/, `$1${extra}`)
}

/** `settings.preview`: null, or { url?, secret?, origins? }. Origins are normalized to `scheme://host[:port]`. */
export function checkPreviewSettings(v: unknown): ProjectSettings['preview'] | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (!isObj(v)) throw badRequest('settings.preview must be an object: { url?, secret?, origins? }')
  for (const k of Object.keys(v)) if (!['url', 'secret', 'origins'].includes(k)) throw badRequest(`Unknown settings.preview.${k}`, { allowed: ['url', 'secret', 'origins'] })
  const out: Record<string, unknown> = {}
  if (v.url !== undefined && v.url !== null && v.url !== '') {
    if (typeof v.url !== 'string' || !originOf(v.url)) throw badRequest('settings.preview.url must be an absolute http(s) URL template ({path}, {slug}, {lang}, {site}, {id}, {type})')
    out.url = v.url
  }
  if (v.secret !== undefined && v.secret !== null && v.secret !== '') {
    if (typeof v.secret !== 'string' || v.secret.length > 256 || /\s/.test(v.secret)) throw badRequest('settings.preview.secret must be a string without spaces (at most 256 characters)')
    out.secret = v.secret
  }
  if (v.origins !== undefined && v.origins !== null) {
    if (!Array.isArray(v.origins)) throw badRequest('settings.preview.origins must be an array of origins, e.g. ["https://preview.example.com"]')
    if (v.origins.length > MAX_ORIGINS) throw badRequest(`settings.preview.origins allows at most ${MAX_ORIGINS} origins`)
    const origins: string[] = []
    for (const o of v.origins) {
      const origin = originOf(o)
      if (!origin || (typeof o === 'string' && new URL(o).pathname.length > 1)) {
        throw badRequest(`settings.preview.origins: "${String(o)}" is not an origin`, { hint: 'An origin is scheme, host and port only, e.g. https://preview.example.com or http://127.0.0.1:3000' })
      }
      if (!origins.includes(origin)) origins.push(origin)
    }
    if (origins.length) out.origins = origins
  }
  return out as ProjectSettings['preview']
}

/** Fill a preview URL template. Same placeholders as the Studio's Preview button; values are URL-encoded. */
export function fillPreviewUrl(tpl: string, v: { path: string; slug?: string; lang?: string; site?: string; id?: string; type?: string }): string {
  return tpl.replace('{path}', encodeURIComponent(v.path)).replace('{slug}', encodeURIComponent(v.slug ?? ''))
    .replace('{lang}', encodeURIComponent(v.lang ?? '')).replace('{site}', encodeURIComponent(v.site ?? ''))
    .replace('{id}', encodeURIComponent(v.id ?? '')).replace('{type}', encodeURIComponent(v.type ?? ''))
}

// ---------------------------------------------------------------- draft-mode tokens

export interface PreviewTokenPayload { projectId: string; dataset: string; exp: number }

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const sign = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest()

/**
 * A short-lived draft-mode token: `tsp1.<payload>.<HMAC-SHA256(secret)>`. The website checks it with the preview
 * secret it already has (`separe/next` defineEnableDraftMode, or verifyPreviewToken); the Studio never needs
 * the secret itself, and the token is sent in a POST body, so it never lands in URLs, history or analytics.
 */
export function signPreviewToken(secret: string, p: { projectId: string; dataset: string; ttl?: number; now?: number }): { token: string; expiresAt: string } {
  const exp = Math.floor((p.now ?? Date.now()) / 1000) + (p.ttl ?? PREVIEW_TOKEN_TTL)
  const payload = b64(JSON.stringify({ p: p.projectId, d: p.dataset, exp, n: randomBytes(6).toString('base64url') }))
  const body = `${PREVIEW_TOKEN_PREFIX}.${payload}`
  return { token: `${body}.${b64(sign(secret, body))}`, expiresAt: new Date(exp * 1000).toISOString() }
}

/** Server-side check (tests, plain Node sites). Null when the signature, the format or the expiry is wrong. */
export function verifyPreviewToken(token: unknown, secret: string, now = Date.now()): PreviewTokenPayload | null {
  if (typeof token !== 'string' || !secret) return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== PREVIEW_TOKEN_PREFIX) return null
  const want = sign(secret, `${parts[0]}.${parts[1]}`)
  const got = Buffer.from(parts[2], 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (typeof p.exp !== 'number' || p.exp * 1000 < now) return null
    return { projectId: String(p.p), dataset: String(p.d), exp: p.exp }
  } catch { return null }
}

// ---------------------------------------------------------------- preview targets

export interface PreviewTargetConfig {
  /** Site id ('' for the project-level preview URL). */
  site: string
  label: string
  /** The draft-mode enable URL template ({path} …), or null when only the site URL is known. */
  url: string | null
  /** Where pages of this target live (the site URL's origin, else the preview URL's origin). */
  origin: string
}

/** One target per site with a preview or site URL, else the project preview URL. */
export function previewTargetConfigs(s: Pick<ProjectSettings, 'preview' | 'sites'>): PreviewTargetConfig[] {
  const sites = s.sites ?? []
  const fallback = s.preview?.url || null
  if (!sites.length) {
    const origin = originOf(fallback)
    return fallback && origin ? [{ site: '', label: 'Preview', url: fallback, origin }] : []
  }
  return sites.flatMap((site) => {
    const url = site.previewUrl || fallback
    const origin = originOf(site.url) ?? originOf(url)
    return origin ? [{ site: site.id, label: site.name || site.id, url, origin }] : []
  })
}
