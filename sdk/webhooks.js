// TES-293: signed Separe webhooks for any framework with Web `Request`/`Response` (Astro, SvelteKit, Nuxt through
// h3's `toWebRequest`, React Router, Hono, Next.js, plain Node with a fetch adapter). No framework import, Web Crypto
// only, so it runs in Node, Deno, Bun and edge runtimes.
//
//   const hook = await readWebhook(request, process.env.SEPARE_WEBHOOK_SECRET)
//   if (!hook.ok) return hook.response
//   cache.invalidate(hook.tags)
//
// `separe-signature` is `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>` (docs/guides/webhooks.md).

import { hmacSha256, toHex, timingSafeEqualString } from './internal/crypto.js' // TES-315 S5: shared HMAC helpers
import { projectRoot } from './internal/tags.js'

export { timingSafeEqualString } from './internal/crypto.js'

/**
 * Verify `t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>`. Rejects timestamps more than
 * `toleranceSec` away from now (either direction). Several `v1=` entries are accepted (secret rotation).
 */
export async function verifySepareSignature(rawBody, header, secret, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false
  let t = null
  const sigs = []
  for (const part of String(header).split(',')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim()
    if (k === 't') t = v
    else if (k === 'v1') sigs.push(v.toLowerCase())
  }
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false
  const prefix = new TextEncoder().encode(`${t}.`)
  const body = typeof rawBody === 'string' ? new TextEncoder().encode(rawBody) : new Uint8Array(rawBody)
  const msg = new Uint8Array(prefix.length + body.length)
  msg.set(prefix, 0)
  msg.set(body, prefix.length)
  const expected = toHex(await hmacSha256(secret, msg))
  let ok = false
  for (const s of sigs) ok = timingSafeEqualString(expected, s) || ok // no early exit
  return ok
}

/**
 * The cache tags a webhook body touches, as the query API tags results (`cacheTags`) and live events name them.
 * `tagPrefix` is the project's root tag, `separe:<projectId>` (or your own prefix): `<prefix>:untyped` (queries that
 * name no type) always, `<prefix>:type:<_type>`, `<prefix>:doc:<_id>` (without `drafts.`), `<prefix>:routes` when URLs
 * changed, `<prefix>:dictionary` and `<prefix>:redirects` for those synthetic documents. Needs a webhook projection
 * that includes `_id` and `_type`.
 */
export function webhookTags(body, tagPrefix) {
  if (!tagPrefix || typeof tagPrefix !== 'string') throw new TypeError('webhookTags: pass the tag prefix, `separe:<projectId>` (the separe-project-id header of the delivery)')
  const out = new Set([`${tagPrefix}:untyped`])
  if (!body || typeof body !== 'object') return [...out]
  if (typeof body._type === 'string') out.add(`${tagPrefix}:type:${body._type}`)
  if (typeof body._id === 'string') out.add(`${tagPrefix}:doc:${body._id.replace(/^drafts\./, '')}`)
  // WS-K: routed documents carry `urls` / `previousUrls`; resolver responses are tagged `separe:<projectId>:routes`.
  if (body.urls || body.previousUrls) out.add(`${tagPrefix}:routes`)
  // WS-K 0.5: dictionary and redirect changes arrive as synthetic documents (`separe.dictionary`, `separe.redirects`).
  if (body._type === 'separe.dictionary') out.add(`${tagPrefix}:dictionary`)
  if (body._type === 'separe.redirects') { out.add(`${tagPrefix}:redirects`); out.add(`${tagPrefix}:routes`) }
  return [...out]
}

const fail = (status, code, message, hint) => ({
  ok: false, status, code,
  response: Response.json({ error: { code, message, hint } }, { status, headers: { 'Cache-Control': 'no-store' } }),
})

/**
 * Verify a webhook delivery (signature over the raw bytes, before parsing) and work out the cache tags it touches.
 * Resolves to `{ ok: true, body, projectId, tags }`, or `{ ok: false, status, code, response }` with a JSON error
 * response to return as is: 500 `missing_secret`, 401 `invalid_signature`, 400 `invalid_json`, 400
 * `missing_project_id`. `secret` is the webhook's secret, or `{ secret, projectId?, tagPrefix?, toleranceSec?, tags?(body) }`.
 * Tags start with `separe:<projectId>`: the project id comes from `projectId`, else the delivery's
 * `separe-project-id` header; `tagPrefix` replaces the whole `separe:<projectId>` part.
 */
export async function readWebhook(request, secretOrOptions) {
  const o = typeof secretOrOptions === 'object' && secretOrOptions !== null ? secretOrOptions : { secret: secretOrOptions }
  const secret = typeof o.secret === 'function' ? o.secret() : o.secret
  if (!secret) return fail(500, 'missing_secret', 'Webhook secret is not configured', 'Set the secret of the Separe webhook (Settings › API › Webhooks) in the site\'s environment, e.g. SEPARE_WEBHOOK_SECRET.')
  const raw = new Uint8Array(await request.arrayBuffer())
  if (!(await verifySepareSignature(raw, request.headers.get('separe-signature'), secret, o.toleranceSec ?? 300))) {
    return fail(401, 'invalid_signature', 'Invalid or expired separe-signature', 'Check that the site and the webhook use the same secret, and that both clocks are within 5 minutes.')
  }
  let body
  try { body = JSON.parse(new TextDecoder().decode(raw)) } catch {
    return fail(400, 'invalid_json', 'Body is not JSON', 'Leave the webhook body as JSON (its projection decides the fields).')
  }
  const named = o.projectId || request.headers.get('separe-project-id') || ''
  const projectId = /^[\w-]{1,100}$/.test(named) ? named : null
  if (!o.tagPrefix && !projectId) {
    return fail(400, 'missing_project_id', 'Cannot tell which project the webhook is for', 'Separe sends the separe-project-id header; keep it when proxying, or pass `projectId` (or `tagPrefix`) to readWebhook / createRevalidateHandler.')
  }
  const tags = new Set(webhookTags(body, o.tagPrefix || projectRoot(projectId)))
  if (o.tags) for (const t of (await o.tags(body)) || []) if (t) tags.add(String(t))
  return { ok: true, body, projectId, tags: [...tags] }
}
