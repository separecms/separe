// TES-332: the website firewall for any Fetch API runtime (Request in, a blocking Response or null out). Zero
// dependencies. One helper for every framework: Astro middleware, SvelteKit `handle`, Nuxt/Nitro server middleware,
// a Cloudflare Worker, Hono, Bun, Deno (docs/self-hosting/firewall.md has the snippets). separe/next
// `withSepareFirewall` is built on it.
//
// The website evaluates the project's website rules locally (no round trip per request): it pulls a compiled snapshot
// from the CMS (`GET /v1/projects/:pid/firewall/snapshot`, cached and revalidated with ETag) or takes a static one,
// and reports aggregated counters back in batches (`POST …/firewall/report`).

import { compileFirewall, evaluateFirewall, TokenBuckets } from '../firewall.js'
import { DEFAULT_CLIENT_NAME } from '../internal/http.js' // TES-361: X-Separe-Client

/** Client address from headers: `x-real-ip`, else the first `x-forwarded-for` entry (Vercel, Netlify, most proxies). */
export function defaultClientIp(request) {
  const h = request.headers
  const real = h.get('x-real-ip')
  if (real) return real.trim()
  const xff = h.get('x-forwarded-for')
  if (xff) return xff.split(',')[0].trim()
  return request.ip || ''
}

/** Country from the platform: Vercel and Cloudflare headers, or `request.cf.country` in a Cloudflare Worker. */
export function defaultCountry(request) {
  const h = request.headers
  return (h.get('x-vercel-ip-country') || h.get('cf-ipcountry') || request.cf?.country || '').toUpperCase()
}

/** Compile a snapshot (`{ mode, rules }`) for the website layer. */
export function compileSnapshot(snapshot) {
  return compileFirewall({ mode: snapshot?.mode, rules: snapshot?.rules || [] }, { layer: 'site' })
}

/**
 * Pure decision for a request against a compiled snapshot: null (pass) or `{ action, ruleId, retryAfter?, monitor }`.
 * `buckets` keeps rate-limit state between calls (one TokenBuckets per process or isolate). `ip` and `country`
 * override `getIp` / `getCountry` (adapters pass what the framework knows).
 */
export function firewallDecision(request, program, { buckets, getIp = defaultClientIp, getCountry = defaultCountry, ip, country, now } = {}) {
  if (!program || program.mode === 'off') return null
  const url = new URL(request.url)
  const d = evaluateFirewall(program, {
    ip: ip ?? getIp(request), ua: request.headers.get('user-agent') || '', path: url.pathname, method: request.method, principal: 'anonymous',
    country: country ? String(country).toUpperCase() : () => getCountry(request), headers: request.headers,
  }, { buckets, prefix: 'site', now })
  return d ? { ...d, monitor: program.mode === 'monitor' } : null
}

/** The default answer to a blocked request: plain-text 403, or 429 with Retry-After. */
export function blockedResponse(d) {
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-separe-firewall': d.ruleId }
  if (d.action === 'rate_limit') return new Response('Too Many Requests\n', { status: 429, headers: { ...headers, 'retry-after': String(d.retryAfter || 1) } })
  return new Response('Forbidden\n', { status: 403, headers })
}

/**
 * The website firewall for one site: `check(request, { ip?, country?, waitUntil? })` resolves to a Response (blocked
 * or rate limited) or null (let the request through). Options: `snapshot` (static) or `apiUrl` + `projectId` + `token`
 * (a read token of the project), `fallbackSnapshot`, `revalidate` (s, default 60), `timeoutMs` (default 1500),
 * `report` (default true), `reportInterval` (s, default 30), `getIp`, `getCountry`, `skip(pathname)`,
 * `onDecision(decision, request)`, `blockedResponse(decision, request)`, `fetch`. `name` prefixes error messages.
 */
export function createSiteFirewall(o = {}) {
  const name = o.name || 'createSiteFirewall'
  const fetchFn = o.fetch || ((...a) => globalThis.fetch(...a))
  const base = o.apiUrl ? String(o.apiUrl).replace(/\/+$/, '') : ''
  if (!o.snapshot && !(base && o.projectId && o.token)) throw new Error(`${name}: pass \`snapshot\`, or \`apiUrl\`, \`projectId\` and \`token\` (a read token of the project)`)
  const revalidateMs = (o.revalidate ?? 60) * 1000
  const reportMs = (o.reportInterval ?? 30) * 1000
  const reportOn = o.report !== false && !!(base && o.projectId && o.token)
  const s = { program: null, version: null, fetchedAt: 0, etag: null, inflight: null, warned: false, counters: new Map(), lastReport: Date.now(), from: new Date().toISOString() }
  const buckets = new TokenBuckets(20_000)
  const use = (snap) => { s.program = compileSnapshot(snap); s.version = snap.version ?? null }
  if (o.snapshot) use(o.snapshot)
  else if (o.fallbackSnapshot) use(o.fallbackSnapshot) // TES-269: bundled rules until (and whenever) the CMS cannot be reached

  async function refresh() {
    try {
      const init = { headers: { authorization: `Bearer ${o.token}`, accept: 'application/json', 'x-separe-client': DEFAULT_CLIENT_NAME, ...(s.etag ? { 'if-none-match': s.etag } : {}) } }
      if (o.noStore) init.cache = 'no-store' // Next.js: keep the snapshot out of the data cache
      const res = await fetchFn(`${base}/v1/projects/${encodeURIComponent(o.projectId)}/firewall/snapshot`, init)
      if (res.status !== 304) {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        use(await res.json())
        s.etag = res.headers.get('etag')
      }
      s.fetchedAt = Date.now()
    } catch (e) {
      s.fetchedAt = Date.now() - revalidateMs + 10_000 // retry in 10 s; keep the last good snapshot meanwhile
      if (!s.warned) { s.warned = true; console.warn(`[separe] firewall snapshot unavailable (${e?.message ?? e}); ${s.program ? `using the ${o.fallbackSnapshot && s.version === (o.fallbackSnapshot.version ?? null) ? 'bundled' : 'last good'} snapshot` : 'requests pass until it loads'}`) }
    } finally { s.inflight = null }
  }
  async function program() {
    if (o.snapshot) return s.program
    if (Date.now() - s.fetchedAt > revalidateMs && !s.inflight) s.inflight = refresh()
    if (!s.program && s.inflight) await Promise.race([s.inflight, new Promise((r) => setTimeout(r, o.timeoutMs ?? 1500))])
    return s.program
  }
  function count(ruleId, action, monitor) {
    const k = `${ruleId}|${action}|${monitor ? 1 : 0}`
    s.counters.set(k, (s.counters.get(k) || 0) + 1)
    if (s.counters.size > 1000) s.counters.clear()
  }
  function flush(waitUntil) {
    if (!reportOn || !s.counters.size || Date.now() - s.lastReport < reportMs) return
    const counters = [...s.counters].map(([k, count]) => { const [ruleId, action, m] = k.split('|'); return { ruleId, action, count, monitor: m === '1' } })
    const body = JSON.stringify({ counters, from: s.from, to: new Date().toISOString(), version: s.version })
    s.counters.clear(); s.lastReport = Date.now(); s.from = new Date().toISOString()
    const p = Promise.resolve()
      .then(() => fetchFn(`${base}/v1/projects/${encodeURIComponent(o.projectId)}/firewall/report`, { method: 'POST', headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'x-separe-client': DEFAULT_CLIENT_NAME }, body }))
      .then(() => undefined, () => undefined)
    if (typeof waitUntil === 'function') { try { waitUntil(p) } catch { /* the platform refused: the report still runs */ } }
  }

  async function check(request, ctx = {}) {
    const path = new URL(request.url).pathname
    if (o.skip && o.skip(path)) return null
    const d = firewallDecision(request, await program(), { buckets, getIp: o.getIp, getCountry: o.getCountry, ip: o.getIp ? undefined : ctx.ip || undefined, country: o.getCountry ? undefined : ctx.country || undefined })
    if (d) {
      for (const id of d.logs || []) count(id, 'log', false)
      if (d.action === 'block' || d.action === 'rate_limit') count(d.ruleId, d.action, d.monitor)
      if (o.onDecision) o.onDecision(d, request)
    }
    flush(ctx.waitUntil)
    if (d && !d.monitor && (d.action === 'block' || d.action === 'rate_limit')) return o.blockedResponse ? o.blockedResponse(d, request) : blockedResponse(d)
    return null
  }
  return { check, program }
}
