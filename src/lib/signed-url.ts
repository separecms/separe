// Signed, expiring URLs (TES-678): private form files (src/forms/signed.ts), library media of private datasets
// (src/media/private.ts), comment attachments (src/workspace/attachments.ts) and other files (src/files/service.ts).
//
//   <url>?exp=<unix seconds>&sig=<base64url HMAC-SHA256(subKey(purpose), "<resource>\n<exp>")>
//
// Each caller names its purpose and its resource (what the URL grants: project, dataset, file …). The key is the
// purpose's sub-key of the instance secret (src/lib/keys.ts), so a signature made for one purpose never verifies for
// another, even for the same resource text. The signed bytes are the same as before this module, so links already
// handed out keep working. Unsubscribe links (src/email/unsubscribe.ts) are tokens that do not expire, not this shape.
import { subKey, hmacHex } from './keys.ts'
import { safeEqual } from '../auth/crypto.ts'

export type SignatureCheck = 'ok' | 'missing' | 'expired' | 'invalid'

export interface UrlSigning {
  /** The sub-key purpose ("media-url", "signed-url", "comment-attachment", "other-files"). */
  purpose: string
  /** `<data>/secret.key` (secretKeyFile(config)): the root secret when SEPARE_SECRET_KEY is unset. */
  keyFile?: string
  /** The latest expiry accepted, in seconds from now (plus a minute of clock skew), whatever TTL a link was made with. */
  maxTtlS: number
}

const message = (resource: string, exp: number | string) => `${resource}\n${exp}`

/** The `sig` of `resource` until `exp` (unix seconds). */
export function urlSignature(s: UrlSigning, resource: string, exp: number): string {
  return hmacHex(subKey(s.purpose, s.keyFile), message(resource, exp))
}

/**
 * Does `sig` sign `resource` until `exp`? `missing`: neither parameter is there; `invalid`: only one, a malformed one,
 * a signature that does not match, or an expiry further ahead than `maxTtlS`; `expired`: a valid signature whose time
 * is over. The MAC is compared (constant time) before the time is looked at, so unauthenticated input reveals nothing.
 */
export function checkUrlSignature(s: UrlSigning, resource: string, exp: string | undefined, sig: string | undefined, now = Date.now()): SignatureCheck {
  if (!exp && !sig) return 'missing'
  if (!exp || !sig || !/^\d{1,12}$/.test(exp) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return 'invalid'
  if (!safeEqual(sig, hmacHex(subKey(s.purpose, s.keyFile), message(resource, exp)))) return 'invalid'
  const nowS = Math.floor(now / 1000)
  if (Number(exp) < nowS) return 'expired'
  if (Number(exp) > nowS + s.maxTtlS + 60) return 'invalid'
  return 'ok'
}

/**
 * The expiry of URLs signed in API responses now. It is rounded up to a window of half the TTL, so the same resource
 * gets the same URL for a while (browser caches and Studio re-renders keep working); a URL is valid for TTL/2 to TTL.
 */
export function windowExpiry(ttl: number, now = Date.now()): number {
  const w = Math.max(30, Math.floor(ttl / 2))
  return (Math.floor(now / 1000 / w) + 2) * w
}

/** `url` with `exp` and `sig` set (any earlier ones replaced; other parameters kept in order, commas unescaped). */
export function withSignature(url: string, exp: number, sig: string): string {
  const q = url.indexOf('?')
  const base = q < 0 ? url : url.slice(0, q)
  const rest = q < 0 ? [] : url.slice(q + 1).split('&').filter((p) => p && !/^(exp|sig)(=|$)/.test(p))
  return `${base}?${[...rest, `exp=${exp}`, `sig=${sig}`].join('&')}`
}
