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
  const items: StructureItem[] = [...start, ...singletons]
  if (singletons.length && lists.length) items.push({ kind: 'divider' })
  items.push(...lists)
  if (end.length && items.length) items.push({ kind: 'divider' })
  items.push(...end)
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
