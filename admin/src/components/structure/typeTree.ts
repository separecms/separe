// Type tree: document types grouped by the project's Content structure, so the screens that list
// types (SEO › Content types, the sitemap settings, Share images › Types and templates, the plugins' Applies to
// settings) read like the navigation editors know. Pure (no React; at runtime only the dependency-free lib/slug.ts),
// so test/type-tree.test.ts runs it under Node.
//
// The walk mirrors src/structure/coverage.ts: `type` and `document` items place their type, `list` items their
// explicit `types`, `dynamic` items their child template, `documentTypes` every type it does not exclude. Roles, sites
// and badges do not matter here. A type shows once, in the first place the desk reaches it (depth first, in order); a
// fixed document of a non-singleton type (`documentId`) only counts when nothing else reaches the type. Types the
// structure does not reach go into a last "Other types" group.
import { slugify } from '../../lib/slug.ts'

// The parts of a structure item the walk reads (./api's StructureItem fits; kept here so Node runs the module in the
// unit tests).
export interface StructureItem {
  kind: string
  id?: string
  title?: string
  icon?: string
  type?: string
  types?: string[]
  documentId?: string
  children?: StructureItem[]
  child?: StructureItem
  display?: string
  exclude?: string[]
}
export interface Structure { title?: string; items: StructureItem[] }

/** A document type as the tree needs it (a schema TypeDef fits). */
export interface TypeTreeTypeInfo {
  name: string
  title?: string
  icon?: string
  singleton?: boolean | 'perSite'
  visibility?: 'public' | 'private' | string
  form?: { enabled?: boolean } | null
}

/** One document type, where the structure first shows it. */
export interface TypeTreeTypeNode {
  kind: 'type'
  key: string
  type: string
  /** The structure's title for the item ("Blog posts"), else the type's title. */
  title: string
  /** The type's own title ("Blog post"), else its name. */
  typeTitle: string
  icon?: string
  private: boolean
  /** Indent level (0 = top level). */
  depth: number
}
/** A folder of the structure (or the last "Other types" group, `other: true`). Collapsible. */
export interface TypeTreeGroupNode {
  kind: 'group'
  key: string
  title: string
  icon?: string
  depth: number
  children: TypeTreeNode[]
  /** Every type inside, at any depth, in order. */
  types: string[]
  /** Every type inside is private (the group shows the lock and starts collapsed). */
  private: boolean
  other?: true
}
/** A titled divider: a small sub-heading over the items that follow it, up to the next divider. Not collapsible. */
export interface TypeTreeSectionNode {
  kind: 'section'
  key: string
  title: string
  depth: number
  children: TypeTreeNode[]
  types: string[]
}
export type TypeTreeNode = TypeTreeTypeNode | TypeTreeGroupNode | TypeTreeSectionNode

export const OTHER_TYPES_KEY = 'other'
export const OTHER_TYPES_TITLE = 'Other types'
/** Groups and sections nest at most this deep (indent levels 0–2); anything deeper is flattened into its ancestor. */
export const MAX_CONTAINER_DEPTH = 3

export const isTypeInfoPrivate = (t: TypeTreeTypeInfo | undefined) => !!t && (t.visibility === 'private' || !!t.form?.enabled)
const titleOf = (t: TypeTreeTypeInfo) => (typeof t.title === 'string' && t.title.trim() ? t.title : t.name)
const byTitle = (a: TypeTreeTypeInfo, b: TypeTreeTypeInfo) => titleOf(a).localeCompare(titleOf(b), undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name)
const slug = (s: string) => slugify(s, 48)

/** Types reached by an item that is not a fixed document of a non-singleton type (those only count as a last resort). */
function strongReach(items: StructureItem[] | undefined, byName: Map<string, TypeTreeTypeInfo>, out: Set<string>, depth = 0) {
  if (!Array.isArray(items) || depth > 16) return out
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    switch (it.kind) {
      case 'type': if (it.type) out.add(it.type); break
      case 'document': if (it.type && (!it.documentId || byName.get(it.type)?.singleton)) out.add(it.type); break
      case 'list': for (const t of it.types ?? []) out.add(t); break
      case 'documentTypes': { const ex = new Set(it.exclude ?? []); for (const t of byName.keys()) if (!ex.has(t)) out.add(t); break }
      case 'group': strongReach(it.children, byName, out, depth + 1); break
      case 'dynamic': if (it.child) strongReach([it.child], byName, out, depth + 1); break
    }
  }
  return out
}

const typesOf = (nodes: TypeTreeNode[]): string[] => nodes.flatMap((n) => (n.kind === 'type' ? [n.type] : n.types))
const rowsOf = (nodes: TypeTreeNode[]): TypeTreeTypeNode[] => nodes.flatMap((n) => (n.kind === 'type' ? [n] : rowsOf(n.children)))

/** Indent levels, flattening, empty containers dropped, and each container's `types` and `private`. */
function finish(nodes: TypeTreeNode[], depth: number, byName: Map<string, TypeTreeTypeInfo>): TypeTreeNode[] {
  const out: TypeTreeNode[] = []
  for (const n of nodes) {
    if (n.kind === 'type') { out.push({ ...n, depth }); continue }
    const children = depth >= MAX_CONTAINER_DEPTH - 1
      ? rowsOf(n.children).map((r) => ({ ...r, depth: depth + 1 })) // deep folders: their types, without further nesting
      : finish(n.children, depth + 1, byName)
    if (!children.length) continue
    const types = typesOf(children)
    if (n.kind === 'section') out.push({ ...n, depth, children, types })
    else out.push({ ...n, depth, children, types, private: types.every((t) => isTypeInfoPrivate(byName.get(t))) })
  }
  return out
}

/**
 * Group `types` (the ones a screen lists, in schema order) by `structure` (the Content structure, custom or the
 * generated default). Without a structure, or when it reaches none of the types, the result is the flat list sorted by
 * title. Types the structure does not reach end up in a last "Other types" group, sorted by title.
 */
export function typeTree(structure: Structure | null | undefined, types: TypeTreeTypeInfo[]): TypeTreeNode[] {
  const list = (Array.isArray(types) ? types : []).filter((t) => t && typeof t.name === 'string')
  const byName = new Map(list.map((t) => [t.name, t]))
  const flat = (ts: TypeTreeTypeInfo[], depth: number, prefix: string): TypeTreeTypeNode[] => [...ts].sort(byTitle).map((t) => ({
    kind: 'type', key: `${prefix}t:${t.name}`, type: t.name, title: titleOf(t), typeTitle: titleOf(t), ...(t.icon ? { icon: t.icon } : {}), private: isTypeInfoPrivate(t), depth,
  }))
  const items = Array.isArray(structure?.items) ? structure!.items : null
  if (!items) return flat(list, 0, '')

  const strong = strongReach(items, byName, new Set())
  const placed = new Set<string>()
  const row = (type: string | undefined, title: string | undefined, icon: string | undefined, prefix: string): TypeTreeTypeNode | null => {
    const t = type ? byName.get(type) : undefined
    if (!t || placed.has(t.name)) return null
    placed.add(t.name)
    const typeTitle = titleOf(t)
    const ic = icon ?? t.icon
    return { kind: 'type', key: `${prefix}t:${t.name}`, type: t.name, title: title?.trim() ? title : typeTitle, typeTitle, ...(ic ? { icon: ic } : {}), private: isTypeInfoPrivate(t), depth: 0 }
  }

  const walk = (its: StructureItem[] | undefined, prefix: string, guard: number): TypeTreeNode[] => {
    const out: TypeTreeNode[] = []
    if (!Array.isArray(its) || guard > 16) return out
    let section: TypeTreeSectionNode | null = null
    const push = (n: TypeTreeNode | null) => { if (n) (section ? section.children : out).push(n) }
    its.forEach((it, i) => {
      if (!it || typeof it !== 'object') return
      switch (it.kind) {
        case 'divider':
          section = null
          if (it.title?.trim()) { section = { kind: 'section', key: `${prefix}s:${i}-${slug(it.title)}`, title: it.title, depth: 0, children: [], types: [] }; out.push(section) }
          break
        case 'type': push(row(it.type, it.title, it.icon, prefix)); break
        case 'document':
          // A fixed document ("Home") stands for its type only when nothing else lists the type.
          if (it.documentId && it.type && !byName.get(it.type)?.singleton && strong.has(it.type)) break
          push(row(it.type, it.documentId && !byName.get(it.type ?? '')?.singleton ? undefined : it.title, it.icon, prefix))
          break
        case 'list': for (const t of it.types ?? []) push(row(t, undefined, undefined, prefix)); break // a filtered list: its types under their own titles
        case 'documentTypes': { const ex = new Set(it.exclude ?? []); for (const t of list) if (!ex.has(t.name)) push(row(t.name, undefined, undefined, prefix)); break }
        case 'dynamic': {
          // Generated items share the template's type; their titles come from values, so the type's own title is used.
          const child = it.child ? { ...it.child, title: undefined } : undefined
          const kids = child ? walk([child], `${prefix}d:${it.id ?? i}/`, guard + 1) : []
          if (it.display === 'folder' && it.title?.trim()) push({ kind: 'group', key: `${prefix}g:${it.id ?? slug(it.title)}`, title: it.title, ...(it.icon ? { icon: it.icon } : {}), depth: 0, children: kids, types: [], private: false })
          else kids.forEach(push)
          break
        }
        case 'group': {
          const id = it.id || slug(it.title ?? '') || String(i)
          const key = `${prefix}g:${id}`
          push({ kind: 'group', key, title: it.title?.trim() ? it.title : id, ...(it.icon ? { icon: it.icon } : {}), depth: 0, children: walk(it.children, `${key}/`, guard + 1), types: [], private: false })
          break
        }
      }
    })
    return out
  }

  const tree = finish(walk(items, '', 0), 0, byName)
  const rest = list.filter((t) => !placed.has(t.name))
  if (!tree.length) return flat(rest, 0, '')
  if (rest.length) {
    const children = flat(rest, 1, `${OTHER_TYPES_KEY}/`)
    tree.push({ kind: 'group', key: OTHER_TYPES_KEY, title: OTHER_TYPES_TITLE, depth: 0, children, types: children.map((c) => c.type), private: children.every((c) => c.private), other: true })
  }
  return tree
}

/** Groups start collapsed when every type in them is private (form submissions, the handbook); everything else is open. */
export const startsCollapsed = (n: TypeTreeNode) => n.kind === 'group' && n.private

/** Whether a group is collapsed: the person's choice for this screen (by group key) wins over the default. */
export const isCollapsed = (n: TypeTreeGroupNode, saved: Record<string, boolean> | null | undefined) =>
  saved && typeof saved[n.key] === 'boolean' ? saved[n.key] : startsCollapsed(n)

/** Every type node of a tree, in order. */
export const treeRows = (nodes: TypeTreeNode[]): TypeTreeTypeNode[] => rowsOf(nodes)
