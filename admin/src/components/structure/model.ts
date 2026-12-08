// Structure tree helpers shared by the desk palette and the structure editor (mirror src/structure/validate.ts itemId).
import type { ItemKind, StructureItem } from './api'
import { slugify } from '@/lib/slug'


/** URL segment of an item: explicit id, or a default from its kind. */
export function itemPathId(it: StructureItem): string {
  if (it.id) return it.id
  switch (it.kind) {
    case 'type': return it.type ?? ''
    case 'document': return it.documentId ?? it.type ?? ''
    case 'tool': return `${it.plugin}-${it.tool}`
    case 'divider': case 'documentTypes': return ''
    default: return slugify(it.title ?? '', 64)
  }
}

export const KINDS: { kind: ItemKind; label: string; hint: string; icon: string }[] = [
  { kind: 'type', label: 'Document type', hint: 'All documents of one type, optionally filtered', icon: 'file-text' },
  { kind: 'list', label: 'Filtered list', hint: 'A GROQ filter across one or more types', icon: 'list-filter' },
  { kind: 'group', label: 'Folder', hint: 'A nested list of items', icon: 'folder' },
  { kind: 'document', label: 'Single document', hint: 'Opens one document (singletons, fixed pages)', icon: 'settings' },
  { kind: 'dynamic', label: 'Dynamic items', hint: 'One item per value: distinct field, query, taxonomy or site', icon: 'sparkles' },
  { kind: 'link', label: 'Link', hint: 'An external URL', icon: 'external-link' },
  { kind: 'divider', label: 'Divider', hint: 'A separator line, optionally labelled', icon: 'minus' },
  { kind: 'documentTypes', label: 'All other types', hint: 'Expands to one item per document type', icon: 'layers' },
  { kind: 'tool', label: 'Plugin tool', hint: 'Opens a tool from a plugin', icon: 'puzzle' },
]

// ------------------------------------------------------------------ tree addressing (index paths like [2, 0, 1])

export type Addr = number[]
export const addrKey = (a: Addr) => a.join('.')

export function getAt(items: StructureItem[], a: Addr): StructureItem | undefined {
  let list = items
  let cur: StructureItem | undefined
  for (const i of a) { cur = list[i]; if (!cur) return undefined; list = cur.children ?? [] }
  return cur
}

/** Immutable update of the list that contains `a` (or the root list for []). */
function updateList(items: StructureItem[], parent: Addr, fn: (list: StructureItem[]) => StructureItem[]): StructureItem[] {
  if (!parent.length) return fn(items)
  const [h, ...t] = parent
  return items.map((it, i) => (i === h ? { ...it, children: updateList(it.children ?? [], t, fn) } : it))
}
export function setAt(items: StructureItem[], a: Addr, item: StructureItem): StructureItem[] {
  return updateList(items, a.slice(0, -1), (l) => l.map((x, i) => (i === a[a.length - 1] ? item : x)))
}
export function removeAt(items: StructureItem[], a: Addr): StructureItem[] {
  return updateList(items, a.slice(0, -1), (l) => l.filter((_, i) => i !== a[a.length - 1]))
}
export function insertAt(items: StructureItem[], parent: Addr, index: number, item: StructureItem): StructureItem[] {
  return updateList(items, parent, (l) => [...l.slice(0, index), item, ...l.slice(index)])
}

/** Visible rows of the tree (children of collapsed folders are skipped). */
export interface FlatRow { addr: Addr; item: StructureItem; depth: number; parent: Addr }
export function flattenTree(items: StructureItem[], collapsed: Set<string>, parent: Addr = [], out: FlatRow[] = []): FlatRow[] {
  items.forEach((item, i) => {
    const addr = [...parent, i]
    out.push({ addr, item, depth: parent.length, parent })
    if (item.kind === 'group' && item.children && !collapsed.has(addrKey(addr))) flattenTree(item.children, collapsed, addr, out)
  })
  return out
}

/** Move an item to `toParent[toIndex]` (indexes refer to the list before removal). Refuses moving a folder into itself. */
export function moveItem(items: StructureItem[], from: Addr, toParent: Addr, toIndex: number): StructureItem[] {
  if (toParent.length >= from.length && from.every((x, i) => toParent[i] === x)) return items
  const item = getAt(items, from)
  if (!item) return items
  const sameParent = addrKey(from.slice(0, -1)) === addrKey(toParent)
  let idx = toIndex
  if (sameParent && from[from.length - 1] < toIndex) idx--
  // If the target parent path runs through the old position's later siblings, shift it.
  const adjusted = [...toParent]
  const fp = from.slice(0, -1)
  if (adjusted.length > fp.length && fp.every((x, i) => adjusted[i] === x) && adjusted[fp.length] > from[from.length - 1]) adjusted[fp.length]--
  return insertAt(removeAt(items, from), adjusted, Math.max(0, idx), item)
}
