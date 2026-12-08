// TES-009: draft-mode secrets and tokens, for website routes that turn on draft mode (any framework, any runtime).
// The Studio sends a short-lived token `tsp1.<payload>.<HMAC-SHA256(secret)>` in a POST body; the static secret
// itself is still accepted for scripts and links you build yourself. Web Crypto only, so it runs on the edge too.

import { hmacSha256, base64UrlEncode, base64UrlDecode, constantTimeEqual, bytes } from './internal/crypto.js' // TES-315 S5
import { PREVIEW_PERSPECTIVE_COOKIE, draftModeInput, cookieFlags, redirectWithCookies, invalidSecret, safeRedirect, normalizePreviewPerspective } from './internal/draft-mode.js'

export { PREVIEW_PERSPECTIVE_RE, PREVIEW_PERSPECTIVE_COOKIE, safeRedirect, normalizePreviewPerspective } from './internal/draft-mode.js'

const PREFIX = 'tsp1'

/**
 * Check a draft-mode token from the Studio. Resolves to `{ projectId, dataset, exp }`, or null when the signature,
 * format or expiry is wrong. Pass `projectId` and `dataset` to also require the token to be for that project and dataset.
 */
export async function verifyPreviewToken(token, secret, options = {}) {
  if (typeof token !== 'string' || typeof secret !== 'string' || !secret) return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== PREFIX) return null
  try {
    const want = await hmacSha256(secret, `${parts[0]}.${parts[1]}`)
    if (!constantTimeEqual(want, base64UrlDecode(parts[2]))) return null
    const p = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])))
    const now = options.now ?? Date.now()
    if (typeof p.exp !== 'number' || p.exp * 1000 < now) return null
    if (options.projectId && p.p !== options.projectId) return null
    if (options.dataset && p.d !== options.dataset) return null // WS-Y: a token for another dataset (staging) does not open this site
    return { projectId: String(p.p), dataset: String(p.d), exp: p.exp }
  } catch {
    return null
  }
}

/** True when `given` is the preview secret itself (constant time) or a valid draft-mode token signed with it. */
export async function verifyPreviewSecret(given, secret, options = {}) {
  if (typeof given !== 'string' || !given || typeof secret !== 'string' || !secret) return false
  if (given.startsWith(`${PREFIX}.`)) return !!(await verifyPreviewToken(given, secret, options))
  return constantTimeEqual(bytes(given), bytes(secret))
}

// ---------------------------------------------------------------------------------------------------------------------
// TES-294: draft mode for frameworks that work with Web `Request` and `Response` (Astro, SvelteKit, Nuxt through h3's
// `toWebRequest`, React Router, Hono, plain Node with a fetch adapter). Next.js has its own `draftMode()`; use
// `defineEnableDraftMode` from `separe/next` there (the same checks, from the same code).
//
//   POST|GET /api/draft-mode/enable   checks the Studio's short-lived token (or the preview secret itself), sets a
//                                     signed draft cookie and the preview perspective, redirects to `redirect`
//   GET|POST /api/draft-mode/disable  clears both cookies
//
// The draft cookie is `<exp>.<HMAC-SHA256(secret, "separe-draft.<exp>")>`: a visitor cannot switch draft mode on by
// setting a cookie, and it stops working at `exp` (or when the preview secret changes). Only the server reads it.

export const DRAFT_COOKIE = 'separe-draft'
export const DRAFT_MAX_AGE = 8 * 3600

const draftMac = async (secret, exp) => base64UrlEncode(await hmacSha256(secret, `${DRAFT_COOKIE}.${exp}`))

/** A cookie from a `Cookie` header (a `Request`, anything with `headers`, or the header string itself). */
function readCookie(source, name) {
  const header = typeof source === 'string' ? source : source?.headers?.get?.('cookie') ?? ''
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1)) } catch { return undefined }
    }
  }
  return undefined
}

/**
 * The enable route. Checks `secret` (POST body or `?secret=`: a short-lived token from the Studio, or the preview
 * secret itself), sets the signed draft cookie and the perspective cookie, and redirects to `redirect` (relative
 * paths only) or `fallback`. Answers 401 when the secret is wrong.
 */
export async function enableDraftMode(request, options = {}) {
  const { secret, projectId, dataset, fallback = '/', maxAge = DRAFT_MAX_AGE } = options
  const input = await draftModeInput(request)
  if (!secret || !(await verifyPreviewSecret(input.secret, secret, { projectId, dataset }))) return invalidSecret()
  const exp = Math.floor((options.now ?? Date.now()) / 1000) + maxAge
  const value = `${exp}.${await draftMac(secret, exp)}`
  const perspective = normalizePreviewPerspective(input.perspective)
  const flags = cookieFlags(request)
  return redirectWithCookies(request, safeRedirect(input.redirect, fallback), [
    `${DRAFT_COOKIE}=${value}; Max-Age=${maxAge}; ${flags}`,
    `${PREVIEW_PERSPECTIVE_COOKIE}=${encodeURIComponent(perspective)}; Max-Age=${maxAge}; ${flags}`,
  ])
}

/** The disable route: clear both cookies and redirect to `redirect` (relative paths only) or `fallback`. */
export async function disableDraftMode(request, options = {}) {
  const input = await draftModeInput(request)
  const flags = cookieFlags(request)
  return redirectWithCookies(request, safeRedirect(input.redirect, options.fallback ?? '/'), [
    `${DRAFT_COOKIE}=; Max-Age=0; ${flags}`,
    `${PREVIEW_PERSPECTIVE_COOKIE}=; Max-Age=0; ${flags}`,
  ])
}

/**
 * Is this request in draft mode, and with which perspective? Reads only the `Cookie` header, so a `Request`, anything
 * with `headers` (an h3 event) or the header string works. Pass the preview secret, or `{ secret, now? }`.
 * Resolves to `{ enabled: false, perspective: 'published' }` unless the draft cookie is genuine and not expired.
 */
export async function readDraftMode(request, secretOrOptions) {
  const o = typeof secretOrOptions === 'object' && secretOrOptions !== null ? secretOrOptions : { secret: secretOrOptions }
  const off = { enabled: false, perspective: 'published' }
  const cookie = readCookie(request, DRAFT_COOKIE)
  if (!cookie || typeof o.secret !== 'string' || !o.secret) return off
  const [exp, mac, extra] = cookie.split('.')
  if (extra !== undefined || !/^\d{1,12}$/.test(exp ?? '') || !mac) return off
  if (Number(exp) * 1000 <= (o.now ?? Date.now())) return off
  if (!constantTimeEqual(bytes(mac), bytes(await draftMac(o.secret, exp)))) return off
  return { enabled: true, perspective: normalizePreviewPerspective(readCookie(request, PREVIEW_PERSPECTIVE_COOKIE)) }
}
