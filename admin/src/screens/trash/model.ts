// The Trash item page's model (owner request 2026-11-16): how a deleted document's fields are laid out read-only (the
// editor's groups as sections, fieldsets inside them, empty fields left out), which keys are "other data", who deleted
// it and what it was. Pure (one relative import of another pure model), so test/trash-detail.test.ts runs it under node.
import { isEmptyValue } from '../../fields/properties/model.ts'

export { isEmptyValue }

interface FieldLike { name: string; type: string; group?: string | string[]; fieldset?: string; hidden?: unknown }
interface FieldsetLike { name: string; title?: string; description?: string }
interface TypeLike<F extends FieldLike> { fields?: F[]; groups?: { name: string; title?: string }[]; fieldsets?: FieldsetLike[] }

export type ReadBlock<F> = { kind: 'field'; field: F } | { kind: 'set'; set: FieldsetLike; fields: F[] }
/** One section of the page: an editor group (tab), or `title: null` for the fields outside every group. */
export interface ReadSection<F> { name: string; title: string | null; blocks: ReadBlock<F>[] }
export interface ReadLayout<F> {
  sections: ReadSection<F>[]
  /** Fields of the type with no value (not shown). */
  empty: F[]
  /** Hidden fields that hold a value: shown with the other data. */
  hidden: F[]
}

const groupOf = (f: FieldLike): string | undefined => (Array.isArray(f.group) ? f.group[0] : f.group)

/**
 * The read-only layout of a value with fields (a document, an object): sections in the order of the type's groups
 * (fields outside a group last), a fieldset where its first field is, and only the fields that hold a value. Message
 * fields (callouts in the editor) hold none.
 */
export function readLayout<F extends FieldLike>(t: TypeLike<F> | undefined, value: Record<string, unknown> | null | undefined): ReadLayout<F> {
  const obj = value && typeof value === 'object' ? value : {}
  const fields = (t?.fields ?? []).filter((f) => f.type !== 'message' && f.type !== 'inverse')
  const empty: F[] = []
  const hidden: F[] = []
  const shown: F[] = []
  for (const f of fields) {
    if (isEmptyValue(obj[f.name])) empty.push(f)
    else if (f.hidden === true) hidden.push(f)
    else shown.push(f)
  }
  const groups = (t?.groups ?? []).filter((g) => g && g.name)
  const known = new Set(groups.map((g) => g.name))
  const sectionOf = (f: F) => { const g = groupOf(f); return g && known.has(g) ? g : '' }
  // Fields outside every group come last (the editor shows them on "All fields" only), or alone when there are no groups.
  const order = [...groups.map((g) => ({ name: g.name, title: (g.title || g.name) as string | null })), { name: '', title: null }]
  const sets = new Map((t?.fieldsets ?? []).map((s) => [s.name, s]))
  const sections: ReadSection<F>[] = []
  for (const s of order) {
    const members = shown.filter((f) => sectionOf(f) === s.name)
    if (!members.length) continue
    const blocks: ReadBlock<F>[] = []
    const placed = new Map<string, Extract<ReadBlock<F>, { kind: 'set' }>>()
    for (const f of members) {
      const set = f.fieldset ? sets.get(f.fieldset) : undefined
      if (!set) { blocks.push({ kind: 'field', field: f }); continue }
      const b = placed.get(set.name)
      if (b) b.fields.push(f)
      else { const nb = { kind: 'set' as const, set, fields: [f] }; placed.set(set.name, nb); blocks.push(nb) }
    }
    sections.push({ name: s.name, title: s.title, blocks })
  }
  return { sections, empty, hidden }
}

/** System keys the page shows as facts (or not at all), never as fields. */
export const SYSTEM_KEYS = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId', '_sites', '_lang'])

/** Keys of a document that its type does not define, with a value: the "Other data" section. */
export function otherKeys(doc: Record<string, unknown> | null | undefined, fieldNames: Iterable<string>): string[] {
  if (!doc) return []
  const names = new Set(fieldNames)
  return Object.keys(doc).filter((k) => !SYSTEM_KEYS.has(k) && !names.has(k) && !isEmptyValue(doc[k]))
}

/**
 * A localized value's languages that hold something, in the project's order (then any others), as [locale, value].
 * A plain value (not a language map) counts as the default language's.
 */
export function localeEntries(value: unknown, locales: string[], defaultLocale: string): [string, unknown][] {
  if (isEmptyValue(value)) return []
  const isMap = !!value && typeof value === 'object' && !Array.isArray(value) && !('_type' in value) && !('_key' in value)
  const map = isMap ? value as Record<string, unknown> : { [defaultLocale]: value }
  const keys = [...locales.filter((l) => l in map), ...Object.keys(map).filter((k) => !locales.includes(k))]
  return keys.filter((k) => !isEmptyValue(map[k])).map((k) => [k, map[k]])
}

export type DeleterKind = 'person' | 'agent' | 'automation' | 'plugin' | 'token' | 'ai'
/**
 * Who deleted it, from the item's `via` (the surface of the deleting write when an agent, a token, an automation or a
 * plugin made it; null for a person in the Studio): the kind (avatar and icon) and a short note.
 */
export function deleter(via: string | null | undefined): { kind: DeleterKind; note: string | null } {
  switch (via ?? null) {
    case null: return { kind: 'person', note: null }
    case 'automation': return { kind: 'automation', note: 'Automation' }
    case 'plugin': return { kind: 'plugin', note: 'Plugin' }
    case 'mcp': return { kind: 'agent', note: 'Agent over MCP' }
    case 'agent': return { kind: 'agent', note: 'Agent' }
    case 'studio': return { kind: 'ai', note: 'AI assistant' }
    case 'api': return { kind: 'token', note: 'API token' }
    case 'cli': return { kind: 'token', note: 'CLI' }
    default: return { kind: 'token', note: String(via).replace(/^./, (c) => c.toUpperCase()) }
  }
}

/** What the item was when it was deleted. */
export function wasLabel(it: { kind: 'document' | 'asset'; published: boolean; draft: boolean }): string {
  if (it.kind === 'asset') return 'Media file'
  if (it.published) return it.draft ? 'Published, with unpublished changes' : 'Published'
  return 'Draft only'
}
