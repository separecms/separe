// Term-specific validation (called from src/schema/validate.ts): parent cycles, maxDepth and leafOnly picks; the same
// parent-chain checks for pages of `tree` types (0.37, K1).
import type { TypeDef, ValidationIssue } from '../schema/types.ts'
import { buildIndex, ancestorIds, subtreeHeight, parentOf, type TermIndex } from './hierarchy.ts'

type Obj = Record<string, unknown>
type TermIssue = Omit<ValidationIssue, 'message'> & { message: string }

/**
 * Validation-context hook: the terms of one taxonomy in the perspective being validated
 * (published for publish, drafts overlaid on published otherwise), with base ids.
 */
export type TermsLookup = (taxonomy: string) => Obj[]

const indexes = new WeakMap<Obj[], TermIndex>()
const byIdCache = new WeakMap<Obj[], Map<string, Obj>>()
function indexFor(type: string, terms: Obj[]): TermIndex {
  let idx = indexes.get(terms)
  if (!idx) indexes.set(terms, (idx = buildIndex(type, terms)))
  return idx
}

/** Cycle and depth checks for a term document. Issues are reported at `parent` so editors land on the picker. */
export function termHierarchyIssues(doc: Obj, type: TypeDef, baseId: string, terms: TermsLookup | undefined): TermIssue[] {
  if (!type.taxonomy?.hierarchical) return []
  return parentChainIssues(doc, type.name, baseId, terms, type.taxonomy.maxDepth ?? null, { noun: 'term', cycle: 'term_cycle', depth: 'max_depth' })
}

/**
 * 0.37 (K1, TES-375): the same checks for pages of a `tree` type (src/tree/expand.ts): `tree_cycle` and `tree_max_depth`.
 * `pages` is the validation context's per-type lookup (the same one taxonomies use).
 */
export function treeIssues(doc: Obj, type: TypeDef, baseId: string, pages: TermsLookup | undefined, defaultLocale?: string): TermIssue[] {
  if (!type.tree) return []
  // TES-412: a translatable tree type has one tree per language, so the parent is a page in the same language.
  const parent = parentOf(doc)
  if (type.i18n === 'document' && parent && pages && defaultLocale) {
    const list = pages(type.name)
    let byId = byIdCache.get(list)
    if (!byId) byIdCache.set(list, (byId = new Map(list.map((x) => [String(x._id), x]))))
    const p = byId.get(parent)
    const langOf = (x: Obj) => (typeof x._lang === 'string' && x._lang ? x._lang : defaultLocale)
    if (p && langOf(p) !== langOf(doc)) {
      return [{ path: 'parent', keyedPath: 'parent', level: 'error', code: 'tree_parent_language', received: parent,
        message: `Parent "${parent}" is a page in "${langOf(p)}"; this page is in "${langOf(doc)}". Each language has its own page tree`,
        hint: `Pick a parent in "${langOf(doc)}" (the translation of "${parent}", if it exists), or leave the parent empty for the top level` }]
    }
  }
  return parentChainIssues(doc, type.name, baseId, pages, type.tree.maxDepth ?? null, { noun: 'page', cycle: 'tree_cycle', depth: 'tree_max_depth' })
}

/** Shared by terms and pages: the parent may not be the node itself or inside its subtree, and the subtree must fit maxDepth. */
function parentChainIssues(doc: Obj, typeName: string, baseId: string, lookup: TermsLookup | undefined, max: number | null,
  w: { noun: string; cycle: string; depth: string }): TermIssue[] {
  const parent = parentOf(doc)
  const at = { path: 'parent', keyedPath: 'parent', level: 'error' as const }
  if (parent === baseId) {
    return [{ ...at, code: w.cycle, message: `A ${w.noun} cannot be its own parent`, received: parent, hint: 'Pick another parent or clear the field' }]
  }
  if (!lookup) return []
  // The lookup's index (built once per validation context) holds this node's stored parent. Only the walk up from the
  // new parent and the depth depend on the proposed parent, and the walk stops at this node, so the stored index serves
  // as is (TES-411: no copy of a 20,000-page list per validated page).
  const idx = indexFor(typeName, lookup(typeName))
  if (parent) {
    // Walk up from the new parent: reaching this node again means the move would close a loop.
    const chain = [parent]
    const seen = new Set<string>()
    let cur: string | null = idx.parent.get(parent) ?? null
    while (cur && !seen.has(cur)) {
      chain.push(cur)
      if (cur === baseId) {
        return [{ ...at, code: w.cycle, received: parent,
          message: `Parent "${parent}" is inside this ${w.noun}'s own subtree (${chain.reverse().join(' → ')})`,
          hint: 'Move the descendant out first, or pick a parent outside this branch' }]
      }
      seen.add(cur)
      cur = idx.parent.get(cur) ?? null
    }
  }
  if (max) {
    const depth = parent ? ancestorIds(idx, parent).length + 2 : 1
    const total = depth + subtreeHeight(idx, baseId) - 1
    if (total > max) {
      const noun = w.noun === 'term' ? 'Term' : 'Page'
      return [{ ...at, code: w.depth, received: parent ?? undefined,
        message: depth > max ? `${noun} is nested ${depth} levels deep; ${typeName} allows at most ${max}` : `This move puts descendants ${total} levels deep; ${typeName} allows at most ${max}`,
        hint: `Pick a parent at most ${Math.max(0, max - (total - depth) - 1)} level(s) deep` }]
    }
  }
  return []
}

/** leafOnly: the referenced term must have no children. */
export function isLeafTerm(taxonomy: string, id: string, terms: TermsLookup | undefined): boolean {
  if (!terms) return true
  const idx = indexFor(taxonomy, terms(taxonomy))
  return !(idx.children.get(id)?.length)
}
