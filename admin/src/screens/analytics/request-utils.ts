// TES-357: helpers for the request browser and the request detail page: URL filters, copy as curl / fetch, and time
// with time zone.
import { fmtFull, requestExtras, type ApiQuery, type RequestDetail, type RequestRow } from '@/lib/analytics'

/** The API filter for the request log: the shared filters plus the request-only ones (TES-357; 0.32: every dimension). */
export function requestFilter(params: URLSearchParams, query: ApiQuery): ApiQuery {
  return { ...query, ...requestExtras(params) }
}

/** A moment in full, in the analytics time zone: "Nov 13, 2026, 14:03:22.481 CET". */
export const timeWithZone = (iso: string) => fmtFull(iso)

/** Query string pairs, decoded for display. */
export function queryPairs(qs: string | null | undefined): [string, string][] {
  if (!qs) return []
  const out: [string, string][] = []
  for (const part of qs.split('&')) {
    if (!part) continue
    const i = part.indexOf('=')
    const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }
    out.push(i < 0 ? [dec(part), ''] : [dec(part.slice(0, i)), dec(part.slice(i + 1))])
  }
  return out
}

/** The URL path with its query string. */
export const pathWithQuery = (r: Pick<RequestRow, 'path' | 'route' | 'query'>) => (r.path ?? r.route) + (r.query ? `?${r.query}` : '')

/** A write is copied with a JSON content type; its body is not stored, so the copy has a placeholder. */
const hasBody = (r: RequestRow) => r.method !== 'GET' && r.method !== 'HEAD'
const needsAuth = (r: RequestRow) => r.actorKind !== 'anonymous'
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** `curl` for a request, with the viewer's own token as an environment variable placeholder (never a stored secret). */
export function curlFor(d: RequestDetail, origin: string): string {
  const r = d.request
  const lines = [`curl${r.method === 'GET' ? '' : ` -X ${r.method}`} ${sq(origin + pathWithQuery(r))}`]
  if (needsAuth(r)) lines.push(`-H "Authorization: Bearer $SEPARE_TOKEN"`)
  if (hasBody(r)) lines.push(`-H 'content-type: application/json'`, `--data-raw '{}'`)
  return lines.join(' \\\n  ')
}

/** `fetch()` for a request (JavaScript), with the token read from the environment. */
export function fetchFor(d: RequestDetail, origin: string): string {
  const r = d.request
  const headers: string[] = []
  if (needsAuth(r)) headers.push('    Authorization: `Bearer ${process.env.SEPARE_TOKEN}`,')
  if (hasBody(r)) headers.push(`    'content-type': 'application/json',`)
  return [
    `const res = await fetch(${JSON.stringify(origin + pathWithQuery(r))}, {`,
    `  method: ${JSON.stringify(r.method)},`,
    ...(headers.length ? ['  headers: {', ...headers, '  },'] : []),
    ...(hasBody(r) ? ['  body: JSON.stringify({}), // the body is not stored: fill it in'] : []),
    '})',
    'const data = await res.json()',
  ].join('\n')
}

/** Pretty JSON when the text is JSON, else the text as is. */
export function pretty(text: string | null | undefined): { text: string; json: unknown; isJson: boolean } {
  if (!text) return { text: '', json: undefined, isJson: false }
  try { const json = JSON.parse(text); return { text: JSON.stringify(json, null, 2), json, isJson: true } } catch { return { text, json: undefined, isJson: false } }
}


/** Names of the timing waterfall's phases. */
export const PHASE_LABEL: Record<string, string> = {
  auth: 'Authentication', 'query.parse': 'Query: parse', 'query.evaluate': 'Query: evaluate', 'query.serialize': 'Query: serialize result', 'query.cache': 'Query: cache hit',
}
