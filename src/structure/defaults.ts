// Default desk structure, generated from the schema when a project defines none.
// Feature modules add entries through registerDefaultStructureContributor() (taxonomies, form submissions, plugins…).
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import type { Project } from '../store/types.ts'
import type { Structure, StructureItem } from './types.ts'

interface DefaultStructureContext { schema: SchemaIndex; project: Project; /** 0.54: the forms module is off: no Submissions screen, so form types are listed in the desk. */ formsOff?: boolean }
interface DefaultStructureContribution {
  /** Items to add (usually one group). */
  items: StructureItem[]
  /** Types these items already show; they are left out of the generic type list. */
  claimTypes?: string[]
  /** "end" (default) appends after the type list; "start" goes before the singletons. */
  position?: 'start' | 'end'
}
type DefaultStructureContributor = (ctx: DefaultStructureContext) => DefaultStructureContribution | null | undefined

interface Registered { name: string; order: number; fn: DefaultStructureContributor }
const contributors: Registered[] = []

/**
 * Add entries to the default structure. Registering the same `name` again replaces the earlier contributor,
 * so a feature module can take over a built-in one (e.g. WS-H "taxonomies").
 * Lower `order` runs first (built-ins use 100 and 200).
 */
export function registerDefaultStructureContributor(name: string, fn: DefaultStructureContributor, opts: { order?: number } = {}) {
  const i = contributors.findIndex((c) => c.name === name)
  const entry = { name, order: opts.order ?? 500, fn }
  if (i >= 0) contributors[i] = entry
  else contributors.push(entry)
  contributors.sort((a, b) => a.order - b.order)
}
export function unregisterDefaultStructureContributor(name: string) {
  const i = contributors.findIndex((c) => c.name === name)
  if (i >= 0) contributors.splice(i, 1)
}

/** WS-H taxonomies are expanded into document types that carry `taxonomy`. */
const isTaxonomy = (t: TypeDef) => !!(t as any).taxonomy

/** One default item for a document type: singletons (incl. WS-C per-site ones) open their editor, other types list their documents. */
export function defaultItemFor(t: TypeDef): StructureItem {
  if (t.singleton) return { kind: 'document', type: t.name, ...(t.title ? { title: t.title } : {}) }
  return { kind: 'type', type: t.name, ...(t.title ? { title: t.title } : {}) }
}

/**
 * TES-883: with up to this many document types the generated structure has no folders: every type is a row of the root.
 * Twelve rows (and a heading) fit the pane of a small laptop without scrolling and are read at a glance; more types keep
 * the folders, and a project admin pins the important ones to the top (`settings.content.pinned`). The project's types
 * count, not the reader's, so an address is the same for everyone.
 */
export const FLAT_ROOT_TYPES = 12

/** Folders the built-in contributors make: an address through one still opens its type when the root is flat (resolve.ts). */
export const DEFAULT_FOLDERS: ReadonlySet<string> = new Set(['taxonomies', 'form-submissions'])

type TypeRow = StructureItem & { kind: 'type' | 'document' }
/** A folder that holds only plain types: its rows under a heading. Any other item stays as the contributor made it. */
function flatten(items: StructureItem[]): StructureItem[] {
  return items.flatMap((g): StructureItem[] => {
    if (g.kind !== 'group' || !g.children.length || !g.children.every((c): c is TypeRow => c.kind === 'type' || c.kind === 'document')) return [g]
    return [{ kind: 'divider', title: g.title }, ...g.children.map((c) => (g.description && !c.description ? { ...c, description: g.description } : c))]
  })
}
/** How many document types the items show. */
const typesIn = (items: StructureItem[]): number =>
  items.reduce((n, i) => n + (i.kind === 'type' || i.kind === 'document' ? 1 : i.kind === 'group' ? typesIn(i.children) : 0), 0)

export function defaultStructure(schema: SchemaIndex, project: Project, opts: { formsOff?: boolean } = {}): Structure {
  const ctx: DefaultStructureContext = { schema, project, formsOff: !!opts.formsOff }
  const start: StructureItem[] = []
  const end: StructureItem[] = []
  const claimed = new Set<string>()
  for (const c of contributors) {
    let r: DefaultStructureContribution | null | undefined
    try { r = c.fn(ctx) } catch (e) { console.warn(`[separe] structure contributor "${c.name}" failed: ${(e as Error).message}`); continue }
    for (const t of r?.claimTypes ?? []) claimed.add(t) // WS-G (0.15): a contributor may claim types without listing them
    if (!r?.items?.length) continue
    ;(r.position === 'start' ? start : end).push(...r.items)
  }
  const types = schema.documentTypes().filter((t) => !claimed.has(t.name))
  const singletons = types.filter((t) => t.singleton).map(defaultItemFor)
  const lists = types.filter((t) => !t.singleton).map(defaultItemFor)
  const flat = typesIn([...start, ...singletons, ...lists, ...end]) <= FLAT_ROOT_TYPES
  const first = flat ? flatten(start) : start
  const last = flat ? flatten(end) : end
  const items: StructureItem[] = [...first, ...singletons]
  if (singletons.length && lists.length) items.push({ kind: 'divider' })
  items.push(...lists)
  if (last.length && items.length && last[0].kind !== 'divider') items.push({ kind: 'divider' })
  items.push(...last)
  return { title: 'Content', items }
}

// ------------------------------------------------------------------ built-in contributors
// Form types are claimed by the forms module's contributor "submissions" (src/forms/structure.ts, loaded with the app).

registerDefaultStructureContributor('taxonomies', ({ schema }) => {
  const taxonomies = schema.documentTypes().filter(isTaxonomy)
  if (!taxonomies.length) return null
  return {
    claimTypes: taxonomies.map((t) => t.name),
    items: [{ kind: 'group', id: 'taxonomies', title: 'Taxonomies', icon: 'tags', children: taxonomies.map((t) => ({ kind: 'type', type: t.name, ...(t.title ? { title: t.title } : {}), icon: t.icon ?? 'tag' })) }],
  }
}, { order: 100 })
