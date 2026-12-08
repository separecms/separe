// 0.37 (K1, TES-375): page trees. `{ type: "document", tree: { maxDepth?, orderable? } }` gives the type a built-in
// `parent` reference (to the same type) and, when orderable (the default), a hidden `order` number, at schema load like
// the term fields of taxonomies (src/taxonomy/expand.ts). Pages stay ordinary documents: drafts, publish, history,
// references, GROQ (separe::ancestors / descendants / path) and exports work unchanged. Validation (cycles, maxDepth)
// is src/taxonomy/validate.ts (treeIssues); moving, listing and deleting with children is src/tree/service.ts.
import type { FieldDef, TypeDef } from '../schema/types.ts'

/** Field names a tree type has built in; its own fields may not reuse them. */
export const TREE_FIELD_NAMES = ['parent', 'order'] as const

/** A document type with the `tree` option. */
export const isTreeDef = (t: { type?: string; tree?: unknown; taxonomy?: unknown } | undefined): boolean =>
  t?.type === 'document' && typeof t.tree === 'object' && t.tree !== null && !t.taxonomy

/** The tree options with defaults applied (orderable true). */
export function treeOptions(t: Pick<TypeDef, 'tree'>): { maxDepth: number | null; orderable: boolean } {
  return { maxDepth: typeof t.tree?.maxDepth === 'number' ? t.tree.maxDepth : null, orderable: t.tree?.orderable !== false }
}

/** A tree type as the document type the rest of the system works with: its own fields, then parent (and order). */
export function expandTree(t: TypeDef): TypeDef {
  const { maxDepth, orderable } = treeOptions(t)
  // TES-412: a translatable tree has one tree per language. Translating and translation sync never copy the structure
  // field by field (the parent is a page in another language); the tree code places translations and syncs structure.
  const structure = t.i18n === 'document' ? { options: { translate: 'ignore' as const } } : {}
  const own = (t.fields ?? []).filter((f) => !(TREE_FIELD_NAMES as readonly string[]).includes(f?.name))
  const fields: FieldDef[] = [
    ...own,
    { name: 'parent', type: 'reference', title: 'Parent page', to: [{ type: t.name }],
      description: 'Leave empty for a top-level page. Moving a page moves its child pages with it.', ...structure },
    ...(orderable ? [{ name: 'order', type: 'number', title: 'Order', description: 'Sort position among sibling pages (lower first).', hidden: true, ...structure } as FieldDef] : []),
  ]
  return {
    ...t,
    tree: { ...(maxDepth ? { maxDepth } : {}), orderable },
    fields,
    ...(orderable && !t.orderings ? { orderings: [{ name: 'manual', title: 'Manual order', by: [{ field: 'order', direction: 'asc' as const }] }] } : {}),
  }
}
