// Internal (not a package entry point): the HTTP plumbing `createClient` (separe) and `createManagementClient`
// (separe/manage) share, so both throw the same SepareClientError, tag requests the same way and name themselves in
// `X-Separe-Client` (TES-361).
import { SDK_VERSION } from './version.js'

/** `X-Separe-Client` of the SDK: `separe-js/<version>`. Frameworks built on it set their own (`separe-next/<version>`). */
export const DEFAULT_CLIENT_NAME = `separe-js/${SDK_VERSION}`

/** TES-361: Sanity's request tag rule (`?tag=`): 1 to 75 letters, digits, `.`, `_` or `-`. */
export const REQUEST_TAG_RE = /^[A-Za-z0-9._-]{1,75}$/
const CLIENT_NAME_RE = /^[A-Za-z0-9._@-]{1,64}\/[A-Za-z0-9._+-]{1,32}$/

function tagError(tag, what) {
  return new Error(`${what} "${tag}" is not a valid request tag: use 1 to 75 letters, digits, ".", "_" or "-" (Sanity's rule), e.g. "website.blog.post"`)
}

/** A `requestTagPrefix` config value: trailing dots dropped, then checked (throws on an invalid one). */
export function normalizeTagPrefix(prefix) {
  if (prefix === undefined || prefix === null || prefix === '') return undefined
  const p = String(prefix).replace(/\.+$/, '')
  if (!REQUEST_TAG_RE.test(p)) throw tagError(prefix, '`requestTagPrefix`')
  return p
}

/** A `clientName` config value (`<name>/<version>`); throws on anything else. */
export function normalizeClientName(name) {
  if (name === undefined || name === null || name === '') return DEFAULT_CLIENT_NAME
  if (!CLIENT_NAME_RE.test(String(name))) throw new Error(`\`clientName\` "${name}" must be "<name>/<version>", e.g. "my-app/1.2.0"`)
  return String(name)
}

/**
 * The tag a request carries, like @sanity/client: `<prefix>.<tag>`, else the tag, else the prefix alone. `tag: null`
 * sends none even with a prefix. Throws when the result breaks the rule (so a bad tag never reaches the server).
 */
export function requestTag(prefix, tag) {
  if (tag === null) return undefined
  if (tag !== undefined && typeof tag !== 'string') throw tagError(String(tag), 'Tag')
  const t = tag && prefix ? `${prefix}.${tag}` : tag || prefix
  if (!t) return undefined
  if (!REQUEST_TAG_RE.test(t)) throw tagError(t, tag ? 'Tag' : '`requestTagPrefix`')
  return t
}

/** `url` with `?tag=` (or `&tag=`) added; unchanged without a tag. Tags travel in the query string on every method. */
export function withTag(url, tag) {
  return tag ? `${url}${url.includes('?') ? '&' : '?'}tag=${encodeURIComponent(tag)}` : url
}

const IN_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined'
const SAFE_HEADERS = new Set(['accept', 'accept-language', 'content-language', 'content-type'])
const SAFE_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain']

/** True when a browser sends a CORS preflight for this request anyway (a token, a JSON body, a non-simple method). */
export function needsPreflight(init = {}) {
  const method = (init.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return true
  for (const [k, v] of Object.entries(init.headers || {})) {
    const key = k.toLowerCase()
    if (!SAFE_HEADERS.has(key)) return true
    if (key === 'content-type' && !SAFE_TYPES.some((t) => String(v).toLowerCase().startsWith(t))) return true
  }
  return false
}

/**
 * `init` with `X-Separe-Client` (TES-361). In a browser only on requests that need a CORS preflight anyway, so an
 * anonymous read stays a simple request (no extra OPTIONS round trip); the server then names the browser instead.
 */
export function withClientHeader(init, clientName, inBrowser = IN_BROWSER) {
  if (!clientName || (inBrowser && !needsPreflight(init))) return init
  return { ...init, headers: { ...init.headers, 'X-Separe-Client': clientName } }
}

/** Error thrown for any non-2xx response. Mirrors the server's `{ error: { code, message, details, hint } }` envelope. */
export class SepareClientError extends Error {
  constructor(status, body, fallbackMessage) {
    const err = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : {}
    super(err.message || fallbackMessage || `Request failed with status ${status}`)
    this.name = 'SepareClientError'
    this.status = status
    this.code = err.code || 'http_error'
    this.details = err.details
    this.hint = err.hint
    this.responseBody = body
  }
}

/** Build `?a=1&b=2` from entries, skipping undefined and null values. encodeURIComponent, so `+` is never ambiguous. */
export function qs(entries) {
  const parts = []
  for (const [k, v] of entries) if (v !== undefined && v !== null) parts.push(`${k}=${encodeURIComponent(String(v))}`)
  return parts.length ? `?${parts.join('&')}` : ''
}

/** `Accept: application/json` plus a bearer token when there is one. */
export function headers(token, extra) {
  const h = { Accept: 'application/json', ...extra }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

/**
 * Perform a request and decode JSON, throwing SepareClientError on non-2xx. `ctx` (`{ clientName, prefix, tag }`) adds
 * `?tag=` (requestTag(prefix, tag); an invalid one rejects before anything is sent) and `X-Separe-Client`.
 */
export async function request(doFetch, url, init, ctx) {
  if (ctx) { url = withTag(url, requestTag(ctx.prefix, ctx.tag)); init = withClientHeader(init, ctx.clientName) }
  const res = await doFetch(url, init)
  const text = await res.text()
  let body = null
  if (text) {
    try { body = JSON.parse(text) } catch { body = text }
  }
  if (!res.ok) throw new SepareClientError(res.status, body, res.statusText || undefined)
  return body
}

/** A JSON request that is never cached; `options.token` overrides `token`, `options.tag` tags it (with `ctx.prefix`). */
export function sendJson(doFetch, url, method, payload, token, options = {}, ctx) {
  const t = options.token !== undefined ? options.token : token
  const init = { method, headers: headers(t, payload !== undefined ? { 'Content-Type': 'application/json' } : undefined), signal: options.signal, cache: 'no-store' }
  if (payload !== undefined) init.body = JSON.stringify(payload)
  return request(doFetch, url, init, ctx && { ...ctx, tag: options.tag })
}

/** Resolves after `ms`, or as soon as `signal` aborts. The abort listener goes with the timer, so a long-lived signal collects none. */
export const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve()
  const done = () => { clearTimeout(t); signal?.removeEventListener('abort', done); resolve() }
  const t = setTimeout(done, ms)
  signal?.addEventListener('abort', done, { once: true })
})
