// Next.js App Router helpers (§13.3). `next` is a peer dependency of the host app; `next/headers` is
// imported lazily inside functions so this module also loads in plain Node (tests, scripts).
// Data fetching, live content and draft-mode reads: `defineLive()` from `separe/next/live`.

import { verifyPreviewSecret } from '../preview.js' // TES-009
import { PREVIEW_PERSPECTIVE_COOKIE, draftModeInput, cookieFlags, redirectWithCookies, invalidSecret, safeRedirect, normalizePreviewPerspective } from '../internal/draft-mode.js' // TES-315 S3
import { loadDraftMode } from './fetch.js'
export { inferTypes, isTypedQuery, previewPerspective } from './fetch.js'
export { createSepareProxy, routeRequest, detectLanguage, buildAlternates, htmlLang, localePath, createRouteHelpers } from './routing.js' // WS-K
export { withSepareFirewall } from './firewall.js' // WS-W; the engine (firewallDecision, compileSnapshot, …) is separe/firewall/site

async function nextDraftMode(override, name) {
  const fn = override || (await loadDraftMode())
  if (!fn) throw new Error(`${name}: next/headers is not available`)
  return fn()
}

/**
 * Like next-sanity's `defineEnableDraftMode`: `export const { GET, POST } = defineEnableDraftMode({ client, secret })`
 * in `app/api/draft-mode/enable/route.ts`. Checks `secret` (POST body or `?secret=`: a short-lived token from the
 * Studio, or the preview secret itself; tokens of another project or dataset are refused), turns on Next's draft mode,
 * stores the preview perspective in the `separe-preview-perspective` cookie and redirects to `redirect` (same-site
 * paths only) or `redirectTo`. The checks, the 401 body and the cookie flags are the same as `enableDraftMode` from
 * `separe/preview` (one implementation).
 */
export function defineEnableDraftMode({ client, secret, projectId, dataset, redirectTo = '/', draftMode } = {}) {
  const cfg = client?.config?.() ?? {}
  const scope = { projectId: projectId ?? cfg.projectId, dataset: dataset ?? cfg.dataset }
  async function enable(request) {
    const input = await draftModeInput(request)
    if (!secret || !(await verifyPreviewSecret(input.secret, secret, scope))) return invalidSecret()
    ;(await nextDraftMode(draftMode, 'defineEnableDraftMode')).enable()
    const perspective = normalizePreviewPerspective(input.perspective)
    return redirectWithCookies(request, safeRedirect(input.redirect, redirectTo), [`${PREVIEW_PERSPECTIVE_COOKIE}=${encodeURIComponent(perspective)}; ${cookieFlags(request)}`])
  }
  return { GET: enable, POST: enable }
}

/**
 * `export const { GET, POST } = defineDisableDraftMode()` in `app/api/draft-mode/disable/route.ts`: turns Next's draft
 * mode off, clears the perspective cookie and redirects to `redirect` (same-site paths only) or `redirectTo`.
 */
export function defineDisableDraftMode({ redirectTo = '/', draftMode } = {}) {
  async function disable(request) {
    const input = await draftModeInput(request)
    ;(await nextDraftMode(draftMode, 'defineDisableDraftMode')).disable()
    return redirectWithCookies(request, safeRedirect(input.redirect, redirectTo), [`${PREVIEW_PERSPECTIVE_COOKIE}=; Max-Age=0; ${cookieFlags(request)}`])
  }
  return { GET: disable, POST: disable }
}

/**
 * WS-I 0.15: a route handler (`app/api/separe/missing-keys/route.ts`: `export const POST = createMissingKeysHandler(…)`)
 * that browser code's `createMissingKeyReporter({ endpoint: '/api/separe/missing-keys', enabled })` posts to. It adds
 * the `dictionary:register` token on the server, so the token never reaches the browser. Answers 404 unless `enabled`.
 */
export function createMissingKeysHandler({ client, token, enabled = false, lang, rateLimit } = {}) {
  if (!client) throw new Error('createMissingKeysHandler: `client` is required')
  const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } })
  // TES-473: the route is public and spends the server's token, so it is rate-limited in memory (per server instance):
  // `perClient` requests a minute per client address and `total` a minute in all. `rateLimit: false` turns it off.
  const limits = rateLimit === false ? null : { perClient: rateLimit?.perClient ?? 20, total: rateLimit?.total ?? 200 }
  const windows = new Map()
  let all = { start: 0, n: 0 }
  const allowed = (request, now = Date.now()) => {
    if (!limits) return true
    const h = request.headers
    const ip = h?.get?.('x-real-ip') || h?.get?.('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    if (now - all.start >= 60_000) all = { start: now, n: 0 }
    let w = windows.get(ip)
    if (!w || now - w.start >= 60_000) {
      if (windows.size >= 10_000) for (const [k, v] of windows) if (now - v.start >= 60_000 || windows.size >= 10_000) windows.delete(k)
      w = { start: now, n: 0 }
      windows.set(ip, w)
    }
    if (w.n >= limits.perClient || all.n >= limits.total) return false
    w.n++
    all.n++
    return true
  }
  return async function POST(request) {
    if (!enabled) return json({ error: { code: 'not_found', message: 'Missing-key registration is disabled' } }, 404)
    if (!allowed(request)) return json({ error: { code: 'rate_limited', message: 'Too many missing-key reports', hint: 'The reporter retries later; raise rateLimit in createMissingKeysHandler for busy sites' } }, 429, { 'retry-after': '60' })
    let body
    try { body = await request.json() } catch { return json({ error: { code: 'bad_request', message: 'Body must be JSON { keys: [...] }' } }, 400) }
    const keys = Array.isArray(body?.keys) ? body.keys.slice(0, 100) : []
    if (!keys.length) return json({ error: { code: 'bad_request', message: 'Body must be { keys: [{ key, defaultValue? }] }' } }, 400)
    try {
      return json(await client.registerDictionaryKeys(keys, { token, source: 'auto', lang: body?.lang ?? lang }))
    } catch (err) {
      return json({ error: { code: err?.code ?? 'error', message: err?.message ?? 'Registration failed', details: err?.details, hint: err?.hint } }, err?.status ?? 502)
    }
  }
}
