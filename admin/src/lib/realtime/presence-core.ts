// TES-592: the shapes and pure helpers of presence in the Studio (no React, no requests; test/realtime-merge.test.ts
// covers them). Paths: the Studio's inputs name their place with index paths (`body[3].content`, the form's `data-path`),
// which differ between two people as soon as one of them inserts an item above. Presence goes on the wire
// with item keys instead (`body[_key=="a1"].content`), so two editors of the same document agree on where someone is
// while the list moves. People: one avatar per person or agent, wherever presence shows.

export interface PresenceEntry {
  session: string
  kind: 'user' | 'token' | 'agent'
  id: string
  name: string
  path: string | null
  state: 'viewing' | 'editing'
  at: string
  self?: boolean
  /** The caret or selection in the Portable Text field at `path`. */
  selection?: PresenceSelection
}
/** A point in Portable Text: block `_key`, span `_key` (none on a block object), offset in the span's text. */
export interface SelectionPoint { block: string; child?: string; offset: number }
export interface PresenceSelection { anchor: SelectionPoint; focus: SelectionPoint }
/** `scope: "dataset"`: who is in a document this tab is not in (no paths), for document lists. */
export interface PresenceEvent { type: 'presence'; scope?: 'dataset'; documentId: string; presence: PresenceEntry[]; at: string }

/** A key presence can carry in a path (the server's strict path grammar takes these; the Studio's keys are like this). */
const KEY = /^[A-Za-z0-9_-]{1,64}$/
const SEGMENT = /([^.[\]]+)|\[(-?\d+)\]|\[_key=="([^"\\]*)"\]/g

/**
 * `body[3].content` → `body[_key=="a1"].content`, reading the keys from `doc` (the form's value). An index whose item has
 * no usable key stays an index; a path the document does not hold (yet) keeps its remaining segments as they are.
 */
export function keyedPath(doc: unknown, path: string): string {
  let cur: unknown = doc
  let out = ''
  SEGMENT.lastIndex = 0
  for (let m = SEGMENT.exec(path); m; m = SEGMENT.exec(path)) {
    if (m[1] !== undefined) {
      out += out ? `.${m[1]}` : m[1]
      cur = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>)[m[1]] : undefined
    } else if (m[2] !== undefined) {
      const item = Array.isArray(cur) ? cur[Number(m[2])] : undefined
      const key = item && typeof item === 'object' ? (item as { _key?: unknown })._key : undefined
      out += typeof key === 'string' && KEY.test(key) ? `[_key=="${key}"]` : `[${m[2]}]`
      cur = item
    } else {
      const key = m[3]
      out += `[_key=="${key}"]`
      cur = Array.isArray(cur) ? cur.find((x) => !!x && typeof x === 'object' && (x as { _key?: unknown })._key === key) : undefined
    }
  }
  return out
}

/**
 * The top-level field of a field path (`seo.title` → `seo`, `body[_key=="a"]._key` → `body`): the field a presence
 * entry, a patch or a conflict belongs to.
 */
export function topField(path: string): string
export function topField(path: string | null | undefined): string | null
export function topField(path: string | null | undefined): string | null { return path ? path.split(/[.[]/)[0] : null }

/**
 * Whether someone at `at` is in the field at `path`: the same path, or one of its languages (`title.en` is in `title`
 * when `en` is one of `locales`; the form's field wrapper names the field, a rich text input its language).
 */
export function inField(at: string | null | undefined, path: string, locales: readonly string[] = []): boolean {
  if (!at) return false
  if (at === path) return true
  return at.startsWith(`${path}.`) && locales.includes(at.slice(path.length + 1))
}

/** Whether `at` lies inside the item at `item` (a keyed path such as `body[_key=="a1"]`): the item or anything in it. */
export const inItem = (at: string | null | undefined, item: string) => !!at && (at === item || at.startsWith(`${item}.`) || at.startsWith(`${item}[`))

/**
 * One entry per person or agent (several tabs of one person count once), in the order they come. `selfApart`: this
 * person's own other tabs ("You (another tab)") stay a separate entry instead of merging with nobody.
 */
export function onePerPerson<T extends Pick<PresenceEntry, 'kind' | 'id' | 'self'>>(entries: T[], selfApart = false): T[] {
  return [...new Map(entries.map((e) => [`${e.kind}:${e.id}${selfApart && e.self ? ':self' : ''}`, e])).values()]
}
