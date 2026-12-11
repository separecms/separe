// TES-779: the calm Studio's sidebar. A person sees Dashboard, the tools of their role, their pins and "More" (every
// other tool, searchable, with a pin button); Settings sits at the bottom. Everything stays in ⌘K. The defaults are
// fixed by permissions (no admin setting): an editor gets Content, Media and Tasks; a developer (schema:write) also
// Schema and Query; an admin Content, Media, Releases, Tasks and Activity. The usual rules still apply inside a set
// (permissions, modules), which ProjectNav checks with lib/nav.ts. Pins are stored on the server (kind `pin` of the
// saved views, src/views/pins.ts); this file maps their targets to Studio paths. No imports: node's test runner loads
// it (test/calm-nav.test.ts).

/** The tool ids a role sees in the calm sidebar, in order (Dashboard above them and Settings below are always there). */
export function roleDefaults(who: { admin: boolean; can: (perm: string) => boolean }): string[] {
  if (who.admin) return ['content', 'media', 'releases', 'tasks', 'activity']
  if (who.can('schema:write')) return ['content', 'media', 'tasks', 'schema', 'query']
  return ['content', 'media', 'tasks']
}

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

/**
 * The calm look groups the project settings by task (Classic keeps Project, Access and Operations). Every section of
 * SETTINGS_SECTIONS (lib/nav.ts) is in exactly one group (test/calm-nav.test.ts).
 */
export const CALM_SETTINGS_GROUPS: { label: string; ids: string[] }[] = [
  { label: 'Project', ids: ['general', 'websites', 'languages', 'structure'] },
  { label: 'Content and AI', ids: ['media', 'feeds', 'ai'] },
  { label: 'People and access', ids: ['members', 'preview-links', 'api'] },
  { label: 'Data and safety', ids: ['data', 'retention', 'client-details', 'firewall'] },
  { label: 'Delivery and extensions', ids: ['email', 'plugins'] },
]

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const queryWords = (q: string) => fold(q).split(/\s+/).filter(Boolean)
/** Does the text have every word of the query (case and accents ignored)? The settings and Server admin searches. */
export const matchesWords = (text: string, q: string) => { const t = fold(text); const w = queryWords(q); return w.length > 0 && w.every((x) => t.includes(x)) }

/** What a settings search matches: a section, or one of its tabs. */
export interface SettingsHit { id: string; label: string; tab?: { id: string; label: string } }

/**
 * Settings search (the calm look), in the navigation's order: a section whose label, hint or id has every word, then
 * its tabs that the words name (every word in "<section> <tab>", one of them in the tab's label). Case and accents are
 * ignored.
 */
export function searchSettings(sections: { id: string; label: string; hint: string; tabs?: { id: string; label: string }[] }[], q: string): SettingsHit[] {
  const words = queryWords(q)
  if (!words.length) return []
  const all = (text: string) => { const t = fold(text); return words.every((w) => t.includes(w)) }
  const some = (text: string) => { const t = fold(text); return words.some((w) => t.includes(w)) }
  const out: SettingsHit[] = []
  for (const s of sections) {
    if (all(`${s.label} ${s.hint} ${s.id}`)) out.push({ id: s.id, label: s.label })
    const tabs = (s.tabs?.length ?? 0) > 1 ? s.tabs! : []
    for (const t of tabs) if (t.label !== s.label && some(t.label) && all(`${s.label} ${t.label}`)) out.push({ id: s.id, label: s.label, tab: t })
  }
  return out
}
