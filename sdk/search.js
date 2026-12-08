// separe/search (TES-432): helpers for a website's search page. Zero dependencies; runs in browsers, Node and edge runtimes.
//   client.search(q, options)          the search itself (separe's client): ranked hits, highlights, paging, facets
//   highlightParts(snippet)            a snippet as text parts, for rendering the marks without HTML
//   snippetText(snippet)               a snippet as plain text
//   readSearchParams(params)           a search page's URL (?q=&page=&type=&language=) as client.search options
//   searchHref(path, state)            the URL of a search page state (a facet link, the next page)
// Snippets come HTML escaped with the matched words in <mark>…</mark>: safe to insert as HTML, or split with
// highlightParts to render them as text.

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
const unescape = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)

/** A snippet as parts: `{ text, mark }`, `mark` true for the matched words. */
export function highlightParts(snippet) {
  const out = []
  String(snippet ?? '').split(/<\/?mark>/).forEach((part, i) => { if (part) out.push({ text: unescape(part), mark: i % 2 === 1 }) })
  return out
}

/** A snippet without its marks, as plain text. */
export function snippetText(snippet) {
  return highlightParts(snippet).map((p) => p.text).join('')
}

const first = (v) => (Array.isArray(v) ? v[0] : v)
const get = (params, key) => {
  if (!params) return undefined
  if (typeof params.get === 'function') return params.get(key) ?? undefined
  return first(params[key])
}

/**
 * A search page's URL as `client.search` options: `q`, `page` (from 1), `type` (one or comma-separated),
 * `language`, `site` and `term`. Accepts URLSearchParams or Next's `searchParams` object.
 */
export function readSearchParams(params, defaults = {}) {
  const q = String(get(params, 'q') ?? '').trim().slice(0, 200)
  const page = Math.max(1, Math.floor(Number(get(params, 'page')) || 1))
  const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : undefined)
  const types = csv(get(params, 'type'))
  const language = get(params, 'language') || undefined
  const site = get(params, 'site') || undefined
  const terms = csv(get(params, 'term'))
  return { ...defaults, q, page, ...(types ? { types } : {}), ...(language ? { languages: [String(language)] } : {}), ...(site ? { site: String(site) } : {}), ...(terms ? { terms } : {}) }
}

/** The URL of a search page state: `searchHref('/en/search', { q: 'tea', page: 2, type: 'post' })` → `/en/search?q=tea&type=post&page=2`. */
export function searchHref(path, state = {}) {
  const p = new URLSearchParams()
  if (state.q) p.set('q', state.q)
  for (const k of ['type', 'language', 'site', 'term']) {
    const v = state[k]
    if (Array.isArray(v) ? v.length : v) p.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  if (state.page && Number(state.page) > 1) p.set('page', String(state.page))
  const s = p.toString()
  return s ? `${path}?${s}` : path
}
