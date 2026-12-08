// TES-357: the request browser and request detail: the period of a request log read and the GROQ query of a request.
// Reads only; the detail route is in src/server/routes/analytics-requests.ts. TES-517 (B17): every filter of the log
// (status, actor, firewall, ms, fingerprint, requestId, error, q, …) is a dimension of the one grammar (filters.ts).
import { parseRange } from './report.ts'
import type { RequestQuery } from './store.ts'

/** The period of a request log read: `range` (default 24h, like every other analytics view) or `from`/`to`. */
export function requestPeriod(q: Record<string, string | undefined>, now = Date.now()): RequestQuery {
  const r = parseRange(q, now)
  return { since: r.from, ...(q.to ? { until: r.to } : {}) }
}

/** The GROQ text and parameters a GET query request ran, from its (redacted) query string. POST queries keep only their fingerprint. */
export function queryOfRequest(r: { method: string; route: string; query: string | null }): { text: string; params: Record<string, unknown>; source: 'request' } | null {
  if (!r.route.includes('/data/query/') || r.method !== 'GET' || !r.query) return null
  const sp = new URLSearchParams(r.query)
  const text = sp.get('query')
  if (!text) return null
  const params: Record<string, unknown> = {}
  for (const [k, v] of sp) if (k.startsWith('$')) { try { params[k.slice(1)] = JSON.parse(v) } catch { params[k.slice(1)] = v } }
  return { text, params, source: 'request' }
}
