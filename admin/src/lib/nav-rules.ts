// TES-779: the rules of the Studio's navigation that need no React: the pins of the project sidebar (stored on the
// server, kind `pin` of the saved views, src/views/pins.ts; this file maps their targets to Studio paths) and the word
// search of ⌘K, Settings and Server admin. No imports: node's test runner loads it (test/nav-rules.test.ts).

/** At most this many pins per person and project (src/views/pins.ts PIN_LIMIT). */
export const PIN_LIMIT = 7

export type PinKind = 'doc' | 'view' | 'place' | 'tool'
/** A pin as /v1/views/pin answers it. */
export interface Pin { id: string; target: string; kind: PinKind; label: string; dataset?: string; position: number; available: boolean }

/** The target keys the server takes. */
export const pinTarget = {
  doc: (type: string, id: string) => `doc:${type}/${id.replace(/^drafts\./, '')}`,
  view: (type: string, view: string) => `view:${type}/${view}`,
  place: (path: string[]) => `place:${path.join('/')}`,
  tool: (id: string) => `tool:${id}`,
}

/**
 * Where a pin opens, as path segments under /p/<project>/<dataset> and a query string: a document and a view open in
 * Content by their type (the desk finds where the type lives in the structure), a place by its structure path, a tool
 * by its id (a plugin's tool under plugins/<plugin>/<tool>). null for a target the Studio does not know.
 */
export function pinPath(target: string): { segs: string[]; search: string } | null {
  const i = target.indexOf(':')
  if (i < 0) return null
  const kind = target.slice(0, i), rest = target.slice(i + 1)
  const parts = rest.split('/').filter(Boolean)
  if (!parts.length) return null
  if (kind === 'doc' && parts.length === 2) return { segs: ['content', parts[0], parts[1]], search: '' }
  if (kind === 'view' && parts.length === 2) return { segs: ['content', parts[0]], search: `?view=${encodeURIComponent(parts[1])}` }
  if (kind === 'place') return { segs: ['content', ...parts], search: '' }
  if (kind === 'tool' && parts.length === 1) return { segs: [parts[0]], search: '' }
  if (kind === 'tool' && parts.length === 2) return { segs: ['plugins', parts[0], parts[1]], search: '' }
  return null
}

/** The tool id of a tool pin ("media", "seo/seo"), or null. */
export const pinnedTool = (target: string) => (target.startsWith('tool:') ? target.slice(5) : null)

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Lower-cased words of a search (letters and digits). */
export function words(search: string): string[] {
  return search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8)
}

/** Is a typed word in the text? A plural finds the singular too ("tokens" → "New API token"), as a word: "cors" is not "score". */
const has = (text: string, w: string) => text.includes(w) || (w.length > 3 && w.endsWith('s') && words(text).some((x) => x.endsWith(w.slice(0, -1))))

/**
 * How well a destination matches the typed words: 0 = no match. Every word must appear in the label or the
 * keywords (case and accents ignored); a label that starts with the search ranks first, then labels with a word
 * starting with it.
 */
export function matchScore(search: string, label: string, keywords = ''): number {
  const ws = words(fold(search))
  if (!ws.length) return 0
  const l = fold(label)
  const hay = `${l} ${fold(keywords)}`
  if (!ws.every((w) => has(hay, w))) return 0
  if (l.startsWith(fold(search).trim())) return 4
  const lw = words(l)
  if (ws.every((w) => lw.some((x) => x.startsWith(w)))) return 3
  if (ws.every((w) => l.includes(w))) return 2
  return 1
}

/** What a search ranks: a place, an action or a result with the words around it. */
export interface Findable { label: string; /** Where it sits ("Settings › API") */ trail?: string; hint?: string; keywords?: string }

/**
 * The rows that match the search, best first: by the label, then by the label with its trail ("api tokens"), then by
 * the hint and the keywords. The trail alone is no match, so "api" does not list every page of API. One ranking for ⌘K
 * and the searches of Settings and Server admin.
 */
export function rank<T extends Findable>(rows: T[], q: string, limit = Infinity): T[] {
  const ws = words(fold(q))
  const score = (r: T) => {
    const more = `${r.hint ?? ''} ${r.keywords ?? ''}`
    const own = matchScore(q, r.label, more)
    if (own > 1) return own + 3
    const mine = fold(`${r.label} ${more}`)
    if (!ws.some((w) => has(mine, w))) return 0
    return Math.max(own, matchScore(q, `${r.trail ?? ''} ${r.label}`, more))
  }
  return rows.map((r) => ({ r, s: score(r) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.r)
}
