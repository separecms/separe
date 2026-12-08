// Google Search Console API client: a service account key, a JWT signed with node:crypto (RS256), a cached access
// token, and searchAnalytics.query with paging. No SDK: plain fetch through the caller's `fetch` (ctx.fetch, pinned to
// the manifest's hosts). Errors become named InsightsErrors with the step that fixes them.
import { createHash, createPrivateKey, createSign } from 'node:crypto'
import { fail, SETUP } from './errors.js'

export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const API = 'https://www.googleapis.com/webmasters/v3'
export const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'
const ROW_LIMIT = 25_000

const b64url = (data) => Buffer.from(data).toString('base64url')

/** Parse and check a service account key (the JSON file from Google Cloud). Throws `seo_insights_invalid_key`. */
export function parseKey(text) {
  const bad = (why) => fail(422, 'seo_insights_invalid_key', `The Google service account key is not usable: ${why}`, {
    hint: `Paste the whole JSON key file of a service account (Google Cloud › IAM › Service accounts › Keys › Add key › JSON). Steps: ${SETUP}`,
  })
  let k
  try { k = typeof text === 'string' ? JSON.parse(text) : text } catch { throw bad('it is not valid JSON') }
  if (!k || typeof k !== 'object') throw bad('it is not a JSON object')
  if (k.type !== 'service_account') throw bad(`its "type" is ${JSON.stringify(k.type ?? null)}, not "service_account" (an OAuth client or API key does not work)`)
  if (typeof k.client_email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(k.client_email)) throw bad('"client_email" is missing')
  if (typeof k.private_key !== 'string' || !k.private_key.includes('PRIVATE KEY')) throw bad('"private_key" is missing')
  try { createPrivateKey(k.private_key) } catch { throw bad('"private_key" is not a valid PEM key') }
  return { clientEmail: k.client_email, privateKey: k.private_key, projectId: typeof k.project_id === 'string' ? k.project_id : null, keyId: typeof k.private_key_id === 'string' ? k.private_key_id : null }
}

/** The signed assertion for Google's token endpoint (RFC 7523), valid for an hour. */
export function signJwt(key, nowMs = Date.now()) {
  const iat = Math.floor(nowMs / 1000)
  const header = { alg: 'RS256', typ: 'JWT', ...(key.keyId ? { kid: key.keyId } : {}) }
  const claims = { iss: key.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`
  const signature = createSign('RSA-SHA256').update(input).sign(key.privateKey)
  return `${input}.${b64url(signature)}`
}

/** Access tokens by key: one token per service account for its hour, shared by every project that uses the key. */
const tokens = new Map()
export const clearTokens = () => tokens.clear()

async function readJson(res) {
  const text = await res.text()
  try { return text ? JSON.parse(text) : {} } catch { return { raw: text.slice(0, 300) } }
}

/** A Google error answer → a named InsightsError. */
export function googleError(status, body, { property, email } = {}) {
  const err = body?.error && typeof body.error === 'object' ? body.error : {}
  const message = String(err.message ?? body?.error_description ?? body?.error ?? body?.raw ?? `HTTP ${status}`).slice(0, 300)
  const reasons = (err.details ?? []).map((d) => d?.reason).concat((err.errors ?? []).map((e) => e?.reason)).filter(Boolean)
  if (status === 429 || reasons.includes('RATE_LIMIT_EXCEEDED') || reasons.includes('rateLimitExceeded') || reasons.includes('quotaExceeded')) {
    return fail(429, 'rate_limited', `Google Search Console quota exceeded: ${message}`, { hint: 'The data refreshes again later; Search Console allows 1,200 requests a minute per site' })
  }
  if (reasons.includes('SERVICE_DISABLED') || reasons.includes('accessNotConfigured') || /has not been used in project|is disabled/i.test(message)) {
    const url = (err.details ?? []).find((d) => d?.metadata?.activationUrl)?.metadata.activationUrl
    return fail(422, 'seo_insights_api_disabled', 'The Google Search Console API is not enabled in the service account\'s Google Cloud project', {
      hint: `Enable "Google Search Console API" in that project${url ? ` (${url})` : ' (Google Cloud › APIs & Services › Library)'}, wait a minute, then test the connection again`,
    })
  }
  if (status === 403 || status === 404) {
    return fail(422, 'seo_insights_no_access', property ? `The service account cannot read the Search Console property ${property}` : `Google refused the request: ${message}`, {
      hint: `In Search Console open the property › Settings › Users and permissions › Add user, and add ${email ?? 'the service account email'} (Restricted is enough). A domain property is written sc-domain:example.com`,
      details: { property: property ?? null, google: message },
    })
  }
  if (status >= 500) return fail(502, 'seo_insights_google_unavailable', `Google Search Console is unavailable (HTTP ${status})`, { hint: 'Try again in a few minutes' })
  return fail(502, 'seo_insights_google_error', `Google Search Console answered HTTP ${status}: ${message}`, { hint: 'Test the connection under Search insights; if it persists, check the property setting', details: { status } })
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * A client for one service account. `fetch(url, init)` must return a standard Response (ctx.fetch does).
 * `retryDelayMs` is the pause before the one retry of a 429 or 5xx answer.
 */
export function createClient({ key, fetch, now = Date.now, retryDelayMs = 2000 }) {
  const cacheKey = createHash('sha256').update(`${key.clientEmail}\n${key.privateKey}`).digest('hex')

  async function token() {
    const hit = tokens.get(cacheKey)
    if (hit && hit.expiresAt - 60_000 > now()) return hit.token
    let res
    try {
      res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(key, now()) }).toString(), timeoutMs: 20_000 })
    } catch (e) { throw unreachable(e) }
    const body = await readJson(res)
    if (!res.ok || typeof body.access_token !== 'string') {
      if (res.status >= 500) throw googleError(res.status, body)
      throw fail(422, 'seo_insights_auth_failed', `Google refused the service account key: ${String(body.error_description ?? body.error ?? `HTTP ${res.status}`).slice(0, 200)}`, {
        hint: 'The key may be deleted or disabled, or the server clock is off. Create a new JSON key for the service account and paste it again',
        details: { email: key.clientEmail },
      })
    }
    tokens.set(cacheKey, { token: body.access_token, expiresAt: now() + (Number(body.expires_in) || 3600) * 1000 })
    return body.access_token
  }

  async function call(method, path, body, ctx = {}) {
    for (let attempt = 0; ; attempt++) {
      const t = await token()
      let res
      try {
        res = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${t}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), timeoutMs: 60_000, maxBytes: 20 * 1024 * 1024 })
      } catch (e) {
        if (attempt === 0) { await wait(retryDelayMs); continue }
        throw unreachable(e)
      }
      const json = await readJson(res)
      if (res.ok) return json
      if (res.status === 401 && attempt === 0) { tokens.delete(cacheKey); continue }
      if ((res.status === 429 || res.status >= 500) && attempt === 0) { await wait(Math.min(10_000, Number(res.headers.get('retry-after')) * 1000 || retryDelayMs)); continue }
      throw googleError(res.status, json, { ...ctx, email: key.clientEmail })
    }
  }

  return {
    email: key.clientEmail,
    token,
    /** The properties the service account can read: `[{ siteUrl, permissionLevel }]`. */
    async listSites() {
      const r = await call('GET', '/sites')
      return Array.isArray(r.siteEntry) ? r.siteEntry.filter((s) => typeof s?.siteUrl === 'string') : []
    },
    /** searchAnalytics.query, every page of it up to `maxRows`. Rows: `{ keys, clicks, impressions, ctr, position }`. */
    async query(property, request, { maxRows = ROW_LIMIT } = {}) {
      const rows = []
      const rowLimit = Math.min(ROW_LIMIT, request.rowLimit ?? ROW_LIMIT, maxRows)
      for (let startRow = 0; rows.length < maxRows; startRow += rowLimit) {
        const r = await call('POST', `/sites/${encodeURIComponent(property)}/searchAnalytics/query`, { type: 'web', dataState: 'final', ...request, rowLimit, startRow }, { property })
        const page = Array.isArray(r.rows) ? r.rows : []
        rows.push(...page)
        if (page.length < rowLimit) break
      }
      return rows.slice(0, maxRows)
    },
  }
}

const unreachable = (e) => {
  if (e?.status && e?.code) return e.code === 'plugin_fetch_timeout' || e.code === 'plugin_fetch_failed'
    ? fail(502, 'seo_insights_google_unavailable', `Google Search Console could not be reached: ${e.message}`, { hint: 'Try again in a few minutes; check that the server can reach www.googleapis.com' })
    : e
  return fail(502, 'seo_insights_google_unavailable', `Google Search Console could not be reached: ${e?.message ?? e}`, { hint: 'Try again in a few minutes' })
}
