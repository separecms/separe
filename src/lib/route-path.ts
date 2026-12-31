// One spelling of a route path that an agent names (call_api). The router decodes percent-encoding, so `bul%6B` reaches
// the route `bulk`: whatever judges a call by its path (the policy groups, the approvals, the agent boundaries, the dry
// run, the redaction) and the call itself use this form, so none of them can read a path another way than the router.
import { SepareError } from './errors.ts'

/** Characters a path segment holds unencoded (RFC 3986 pchar), so ids such as `a@b` or `x:y` keep their usual spelling. */
const PLAIN = /%(?:3A|40|24|26|2B|2C|3B|3D)/g

/**
 * The path with every segment decoded once and encoded again. Refused with 400 invalid_path: what is no absolute path
 * without a query string, and what has two readings (an encoded slash, backslash or dot, an escape of an escape, a
 * broken escape, a control character, `..`, `//`).
 */
export function routePath(path: unknown): string {
  const raw = String(path ?? '')
  const refuse = (hint: string) => new SepareError(400, 'invalid_path', `Invalid path "${raw.slice(0, 200)}"`, { hint })
  if (!raw.startsWith('/') || /[?#]/.test(raw)) throw refuse('An absolute route path without query string, e.g. /v1/projects/<project>/members or /p/<project>/v1/data/query/production; pass query parameters in "query"')
  const once = 'Encode each id or name in the path once with encodeURIComponent; a path has no "..", "//" or backslash, and no encoded slash, backslash, dot or percent-escape'
  if (/\\|%2[ef]|%5c|\/\.\.?(\/|$)|\/\//i.test(raw)) throw refuse(once)
  return raw.split('/').map((segment) => {
    try {
      const text = decodeURIComponent(segment)
      if (/[\u0000-\u001f\u007f]|%[0-9a-f]{2}/i.test(text)) throw refuse(once)
      return encodeURIComponent(text).replace(PLAIN, (x) => decodeURIComponent(x))
    } catch (e) { throw e instanceof SepareError ? e : refuse(once) } // a broken escape, half of a surrogate pair
  }).join('/')
}

/** A path segment as text; one with a broken escape stays as sent. */
export const safeDecode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }

/** The same as routePath for a reader that only looks at the path: one that is refused stays as sent (the call itself fails). */
export function routePathOf(path: unknown): string {
  try { return routePath(path) } catch { return typeof path === 'string' ? path : '' }
}
