// TES-779: the rules of the Studio's navigation that need no React: the pins of the project sidebar (stored on the
// server, kind `pin` of the saved views, src/views/pins.ts; this file maps their targets to Studio paths) and the word
// search of the settings and Server admin navigations. No imports: node's test runner loads it (test/nav-rules.test.ts).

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
const queryWords = (q: string) => fold(q).split(/\s+/).filter(Boolean)
/** Does the text have every word of the query (case and accents ignored)? The settings and Server admin searches. */
export const matchesWords = (text: string, q: string) => { const t = fold(text); const w = queryWords(q); return w.length > 0 && w.every((x) => t.includes(x)) }

/** What a settings search matches: a section, or one of its tabs. */
export interface SettingsHit { id: string; label: string; tab?: { id: string; label: string } }

/**
 * Settings search, in the navigation's order: a section whose label, hint or id has every word, then
 * its tabs that the words name (every word in "<section> <tab> <the tab's hint>", one of them in the tab's label or
 * hint). Case and accents are ignored.
 */
export function searchSettings(sections: { id: string; label: string; hint: string; pages?: { id: string; label: string; hint?: string }[] }[], q: string): SettingsHit[] {
  const words = queryWords(q)
  if (!words.length) return []
  const all = (text: string) => { const t = fold(text); return words.every((w) => t.includes(w)) }
  const some = (text: string) => { const t = fold(text); return words.some((w) => t.includes(w)) }
  const out: SettingsHit[] = []
  for (const s of sections) {
    if (all(`${s.label} ${s.hint} ${s.id}`)) out.push({ id: s.id, label: s.label })
    const tabs = (s.pages?.length ?? 0) > 1 ? s.pages! : []
    for (const t of tabs) if (t.label !== s.label && some(`${t.label} ${t.hint ?? ''}`) && all(`${s.label} ${t.label} ${t.hint ?? ''}`)) out.push({ id: s.id, label: s.label, tab: t })
  }
  return out
}
