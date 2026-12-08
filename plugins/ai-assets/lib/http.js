// Outbound calls to image providers. Every request:
// - goes to an https URL whose host the adapter allows (provider URLs never come from users, prompts or responses
//   unless the adapter vouches for the host, e.g. Replicate's replicate.delivery);
// - runs through ctx.fetch (plugin API 2): the core outbound guard (private, loopback and link-local addresses are
//   refused at connect time, DNS rebinding included), pinned to the manifest's network hosts, with a time budget,
//   no redirects and a response size cap;
// - maps provider failures to stable error codes without echoing API keys, headers or full prompts.
import { fail, isCoded } from './core.js'

/** Tests replace the transport (no network); production always uses ctx.fetch (see providerEnv). */
let transport = null
export function setTransportForTests(fn) { transport = fn }

const MB = 1024 * 1024

/** Is `host` allowed by a list of exact hosts and "*.suffix" wildcards? */
export function hostAllowed(host, allowed) {
  const h = String(host).toLowerCase()
  return allowed.some((a) => (a.startsWith('*.') ? h.endsWith(a.slice(1)) && h.length > a.length - 1 : h === a.toLowerCase()))
}

/**
 * Check a URL before any request: https only (http only on an origin the admin set, `httpOrigins`: an
 * OpenAI-compatible gateway), no credentials in the URL, and a host from the adapter's list. Whether a private or
 * local address may be called is not decided here: ctx.fetch applies the server's outbound policy (TES-471).
 */
export function checkUrl(url, allowedHosts, httpOrigins = []) {
  let u
  try { u = new URL(url) } catch { throw fail(400, 'ai_assets_untrusted_url', 'The provider returned an invalid URL') }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && httpOrigins.includes(u.origin))) throw fail(400, 'ai_assets_untrusted_url', `Refusing ${u.protocol} URL from the provider: only https is allowed`)
  if (u.username || u.password) throw fail(400, 'ai_assets_untrusted_url', 'Refusing a URL with credentials')
  if (!hostAllowed(u.hostname, allowedHosts)) {
    throw fail(400, 'ai_assets_untrusted_url', `Refusing to fetch from ${u.hostname}: not a host of this provider`, { details: { host: u.hostname, allowed: allowedHosts } })
  }
  return u
}

/** Remove secrets (API keys, bearer tokens) from text that may reach the client or the log. */
export function scrub(text, secrets = []) {
  let s = String(text ?? '')
  for (const k of secrets) if (typeof k === 'string' && k.length >= 6) s = s.split(k).join('[redacted]')
  return s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]').replace(/\b(sk|r8|key)[-_][A-Za-z0-9_-]{12,}/g, '[redacted]').slice(0, 300)
}

/**
 * Send a request to a provider. `expect: 'json'` parses JSON (error on other content types), `'image'` returns bytes and
 * checks the content type and magic bytes. Returns `{ status, headers, json?, bytes? }`.
 */
export async function providerRequest(url, { method = 'GET', headers = {}, body, allowedHosts, httpOrigins = [], expect = 'json', maxBytes = 20 * MB, timeoutMs = 120_000, secrets = [], provider = 'provider', fetch: fetchFn }) {
  checkUrl(url, allowedHosts, httpOrigins)
  let res
  try {
    if (transport) res = await transport(url, { method, headers, body, timeoutMs, maxBytes, maxRedirects: 0 })
    else {
      if (typeof fetchFn !== 'function') throw fail(500, 'ai_assets_core_unavailable', 'No outbound fetch in this context', { hint: 'Run the plugin on Separe 0.18 or later (plugin API 2)' })
      const r = await fetchFn(url, { method, headers, body, timeoutMs, maxBytes, allowedHosts })
      res = { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) }
    }
  } catch (e) {
    if (isCoded(e)) {
      if (e.code === 'too_large') throw fail(413, 'ai_assets_result_too_large', `The ${provider} response is larger than ${Math.round(maxBytes / MB)} MB`, { hint: 'Lower the number of images or raise the plugin option maxDownloadMb' })
      if (e.code === 'plugin_fetch_timeout') throw fail(504, 'ai_assets_provider_timeout', `${provider} did not answer within ${Math.round(timeoutMs / 1000)} s`, { hint: 'Try again in a moment' })
      if (e.code === 'plugin_fetch_failed') throw fail(502, 'ai_assets_provider_unreachable', `${provider} is unreachable: ${scrub(e.message, secrets)}`, { hint: 'Try again in a moment' })
      throw e // private_address, invalid_url, plugin_host_not_allowed: the guard's own codes
    }
    const timeout = e?.name === 'TimeoutError' || e?.name === 'AbortError'
    throw fail(timeout ? 504 : 502, timeout ? 'ai_assets_provider_timeout' : 'ai_assets_provider_unreachable',
      timeout ? `${provider} did not answer within ${Math.round(timeoutMs / 1000)} s` : `${provider} is unreachable: ${scrub(e?.message, secrets)}`,
      { hint: 'Try again in a moment' })
  }
  const size = res.body?.byteLength ?? 0
  if (size > maxBytes) throw fail(413, 'ai_assets_result_too_large', `The ${provider} response is larger than ${Math.round(maxBytes / MB)} MB`)
  const type = String(res.headers?.['content-type'] ?? '').toLowerCase()
  if (res.status < 200 || res.status >= 300) throw providerError(provider, res, type, secrets)
  if (expect === 'json') {
    if (!type.includes('json')) throw fail(502, 'ai_assets_bad_response', `${provider} answered with ${type || 'no content type'} instead of JSON`)
    try { return { status: res.status, headers: res.headers, json: JSON.parse(Buffer.from(res.body).toString('utf8')) } } catch {
      throw fail(502, 'ai_assets_bad_response', `${provider} returned invalid JSON`)
    }
  }
  const bytes = new Uint8Array(res.body)
  checkImage(bytes, type, provider)
  return { status: res.status, headers: res.headers, bytes }
}

function providerError(provider, res, type, secrets) {
  let detail = ''
  try {
    const raw = Buffer.from(res.body ?? []).toString('utf8')
    if (type.includes('json')) {
      const j = JSON.parse(raw)
      detail = j?.error?.message ?? j?.message ?? j?.detail ?? (Array.isArray(j?.errors) ? j.errors.join('; ') : '') ?? ''
      if (typeof detail !== 'string') detail = JSON.stringify(detail)
    } else detail = raw
  } catch { /* unreadable body */ }
  detail = scrub(detail, secrets)
  const s = res.status
  if (s === 401 || s === 403) return fail(502, 'ai_assets_provider_auth', `${provider} rejected the API key (HTTP ${s})`, { hint: 'Check the key under Settings › Modules & plugins › AI Assets', details: { status: s } })
  if (s === 402) return fail(402, 'ai_assets_provider_quota', `${provider} says the account is out of credits`, { hint: 'Top up the provider account', details: { status: s } })
  if (s === 429) return fail(503, 'ai_assets_provider_rate_limited', `${provider} is rate limiting requests`, { hint: 'Try again in a minute', details: { status: s } })
  if (s === 400 || s === 422) {
    const policy = /safety|policy|moderat|content.?filter|nsfw|blocked/i.test(detail)
    return fail(422, policy ? 'ai_assets_rejected' : 'ai_assets_invalid_request', policy ? `${provider} refused the prompt (content policy)` : `${provider} rejected the request: ${detail || `HTTP ${s}`}`,
      { hint: policy ? 'Rephrase the prompt' : 'Check the options (model, size, aspect ratio)', details: { status: s, message: detail } })
  }
  if (s === 413) return fail(413, 'ai_assets_invalid_request', `${provider} says the input image is too large`, { hint: 'Use a smaller image' })
  return fail(502, 'ai_assets_provider_error', `${provider} returned HTTP ${s}`, { details: { status: s, message: detail }, hint: 'Try again; if it keeps failing, check the provider status page' })
}

const MAGIC = [
  { type: 'image/png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { type: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/webp', test: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
]

/** The raster type of the bytes (png, jpeg, webp), or null. SVG and anything else is refused. */
export function imageType(bytes) {
  return MAGIC.find((m) => bytes.byteLength > 12 && m.test(bytes))?.type ?? null
}

/** Check that downloaded or decoded bytes are an image we accept and that the declared type agrees. */
export function checkImage(bytes, declared, provider = 'provider') {
  const actual = imageType(bytes)
  if (!actual) throw fail(502, 'ai_assets_bad_response', `${provider} returned something that is not a PNG, JPEG or WebP image`)
  const d = String(declared ?? '').split(';')[0].trim().toLowerCase()
  if (d && d !== 'application/octet-stream' && d !== 'binary/octet-stream' && d !== actual && !(d === 'image/jpg' && actual === 'image/jpeg')) {
    throw fail(502, 'ai_assets_bad_response', `${provider} declared ${d} but sent ${actual}`)
  }
  return actual
}

/** Decode base64 image data with a size cap (checked before decoding) and a type check. */
export function decodeImage(b64, maxBytes, provider) {
  const s = String(b64 ?? '').replace(/^data:[^,]*,/, '')
  if (!s) throw fail(502, 'ai_assets_bad_response', `${provider} returned no image data`)
  if (Math.floor(s.length * 3 / 4) > maxBytes) throw fail(413, 'ai_assets_result_too_large', `An image from ${provider} is larger than ${Math.round(maxBytes / MB)} MB`)
  const bytes = new Uint8Array(Buffer.from(s, 'base64'))
  return { bytes, mimeType: checkImage(bytes, '', provider) }
}

/** multipart/form-data body (fetch-free, for outboundRequest). Values: strings, numbers, or { bytes, filename, type }. */
export function multipart(fields) {
  const boundary = `----separe-ai-${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
  const parts = []
  for (const [name, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === '') continue
    if (typeof v === 'object' && v.bytes) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${v.filename ?? 'image'}"\r\nContent-Type: ${v.type ?? 'application/octet-stream'}\r\n\r\n`))
      parts.push(Buffer.from(v.bytes))
      parts.push(Buffer.from('\r\n'))
    } else parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(v)}\r\n`))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}
