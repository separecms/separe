// Settings › Structure inspector: pure helpers. JSON paths are the validator's (`items[2].children[0].filter`), so a
// problem, a resolved row's `source` and a node of the JSON tree all name the same place.
import type { ItemKind, ResolvedItem, Structure, StructureItem } from '@/components/structure/api'
import { itemPathId } from '@/components/structure/model'
import { slugify } from '@/lib/slug'

export type PathSeg = string | number

/** "items[2].children[0]" → ["items", 2, "children", 0]. */
export function parsePath(path: string): PathSeg[] {
  const out: PathSeg[] = []
  for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) out.push(m[2] !== undefined ? Number(m[2]) : m[1])
  return out
}
/** Child path of `parent` (object key or array index), in the same notation. */
export const childPath = (parent: string, key: PathSeg) => (typeof key === 'number' ? `${parent}[${key}]` : parent ? `${parent}.${key}` : key)

export function getAtPath(root: unknown, path: string): unknown {
  let cur: any = root
  for (const seg of parsePath(path)) { if (cur === null || typeof cur !== 'object') return undefined; cur = cur[seg as any] }
  return cur
}

/** Every ancestor path of `path`, outermost first, including `path` itself. */
export function ancestorPaths(path: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const seg of parsePath(path)) { cur = childPath(cur, seg); out.push(cur) }
  return out
}

/** Paths of objects that are Structure items (`items[i]`, `….children[j]`, `….child`). */
export const ITEM_PATH = /^items\[\d+\](?:\.children\[\d+\]|\.child)*$/
export const isItemPath = (path: string) => ITEM_PATH.test(path)

/**
 * Where a JSON item shows up in the desk: the pane path to open, plus `leaf` for an item that opens nothing (link, tool)
 * and is only selected. A dynamic item's child template maps to the dynamic item (its rows depend on the data), a
 * divider or `documentTypes` item to the list that holds it. Null when the path is not an item.
 */
export function deskPathFor(structure: Structure, jsonPath: string): { path: string[]; leaf?: string; note?: string } | null {
  if (!isItemPath(jsonPath)) return null
  const segs = parsePath(jsonPath)
  const path: string[] = []
  let list: StructureItem[] | undefined = structure.items
  let i = 0
  while (i < segs.length) {
    const seg = segs[i]
    if (seg === 'items' || seg === 'children') {
      const item: StructureItem | undefined = list?.[segs[i + 1] as number]
      if (!item) return null
      const last = i + 2 >= segs.length
      if (last) return place(item, path)
      if (segs[i + 2] === 'child') {
        // A dynamic item's template: open the dynamic item itself (a folder), or show its list for inline rows.
        const at = place(item, path)
        return { ...at, note: 'Rows generated from this template depend on the data; the dynamic item is selected instead.' }
      }
      if (item.kind !== 'group') return null
      path.push(itemPathId(item))
      list = item.children
      i += 2
      continue
    }
    return null
  }
  return { path }
}

function place(item: StructureItem, parent: string[]): { path: string[]; leaf?: string } {
  const id = itemPathId(item)
  if (item.kind === 'divider' || item.kind === 'documentTypes' || !id) return { path: parent }
  if (item.kind === 'dynamic' && item.display !== 'folder') return { path: parent }
  if (item.kind === 'link' || item.kind === 'tool') return { path: parent, leaf: id }
  return { path: [...parent, id] }
}

// ------------------------------------------------------------------ labels

export const KIND_LABEL: Record<ItemKind, string> = {
  group: 'Folder (nested list)',
  type: 'Document type list',
  list: 'Filtered document list',
  document: 'Single document',
  dynamic: 'Dynamic items',
  divider: 'Divider',
  link: 'External link',
  tool: 'Plugin tool',
  documentTypes: 'All document types',
}

/** The kind as an editor sees it, refined by what the row opens (a type item of a singleton opens its document). */
export function rowKindLabel(row: Pick<ResolvedItem, 'kind' | 'opens' | 'dynamic'>, fragment?: StructureItem): string {
  if (fragment?.kind === 'documentTypes') return 'Document type list (from all document types)'
  if (row.dynamic) return row.kind === 'group' ? 'Generated folder' : row.kind === 'list' ? 'Generated filtered list' : row.kind === 'document' ? 'Generated document' : 'Generated document type list'
  if (row.kind === 'document') return row.opens === 'documents' ? 'Per-site singleton (one row per site)' : 'Singleton / single document'
  if (row.kind === 'dynamic') return 'Dynamic folder'
  return KIND_LABEL[row.kind]
}

/** One-line summary of a dynamic source. */
export function dynamicSourceLabel(source: StructureItem['source']): string {
  if (!source) return '—'
  if (source.distinct) return `distinct ${source.distinct.type}.${source.distinct.field}${source.distinct.titleField ? ` (titles from ${source.distinct.titleField})` : ''}`
  if (source.taxonomy) return `terms of the taxonomy ${source.taxonomy}`
  if (source.sites) return 'one per website'
  if (source.query) return `query ${source.query}`
  return '—'
}

// ------------------------------------------------------------------ builder code (separe/structure)

/** A JavaScript literal: single-quoted strings, unquoted identifier keys, everything on one line. */
export function js(v: unknown): string {
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`
  if (Array.isArray(v)) return `[${v.map(js).join(', ')}]`
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined)
    if (!entries.length) return '{}'
    return `{ ${entries.map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : js(k)}: ${js(x)}`).join(', ')} }`
  }
  return String(v)
}

const IND = '  '
type Call = string
/** `head` followed by `.calls`, on one line when short, else one call per line. */
function chain(head: string, calls: Call[], indent: string): string {
  const one = head + calls.map((c) => `.${c}`).join('')
  if (one.length + indent.length <= 100 && !one.includes('\n')) return one
  return head + calls.map((c) => `\n${indent}${IND}.${c}`).join('')
}

function commonCalls(it: StructureItem, { id = true, title = true } = {}): Call[] {
  const out: Call[] = []
  if (id && it.id) out.push(`id(${js(it.id)})`)
  if (title && it.title) out.push(`title(${js(it.title)})`)
  if (it.icon) out.push(`icon(${js(it.icon)})`)
  if (it.description) out.push(`description(${js(it.description)})`)
  if (it.badge !== undefined) out.push(`badge(${js(it.badge)})`)
  if (it.roles?.length) out.push(`roles(${js(it.roles)})`)
  if (it.hiddenFor?.length) out.push(`hiddenFor(${js(it.hiddenFor)})`)
  if (it.sites?.length) out.push(`sites(${js(it.sites)})`)
  return out
}
function listCalls(it: StructureItem): Call[] {
  const out: Call[] = []
  if (it.filter) out.push(`filter(${js(it.filter)})`)
  if (it.params && Object.keys(it.params).length) out.push(`params(${js(it.params)})`)
  if (it.ordering?.length) out.push(`defaultOrdering(${js(it.ordering.map((o) => ({ field: o.field, direction: o.direction ?? 'asc' })))})`)
  if (it.initialValues && Object.keys(it.initialValues).length) out.push(`initialValues(${js(it.initialValues)})`)
  return out
}

/**
 * The `S` builder expression that compiles to this JSON item (separe/structure). Ids are only written when they differ
 * from the default the builder derives (type name, slug of the title).
 */
export function builderCode(it: StructureItem, indent = ''): string {
  const titleSlug = it.title ? slugify(it.title, 64) : ''
  const needsId = (fallback: string) => !!it.id && it.id !== fallback
  switch (it.kind) {
    case 'type':
      return chain(`S.documentTypeListItem(${js(it.type ?? '')})`, [...commonCalls(it, { id: needsId(it.type ?? '') }), ...listCalls(it)], indent)
    case 'list':
      return chain('S.documentList()', [...commonCalls(it, { id: needsId(titleSlug) }), ...(it.types?.length ? [`types(${js(it.types)})`] : []), ...listCalls(it)], indent)
    case 'document':
      return chain('S.document()', [`schemaType(${js(it.type ?? '')})`, ...(it.documentId ? [`documentId(${js(it.documentId)})`] : []), ...commonCalls(it, { id: needsId(it.documentId ?? it.type ?? '') })], indent)
    case 'group': {
      const inner = indent + IND
      const children = (it.children ?? []).map((c) => `${inner}${IND}${builderCode(c, inner + IND)},`).join('\n')
      const list = `S.list().items([${children ? `\n${children}\n${inner}` : ''}])`
      return chain('S.listItem()', [...commonCalls(it, { id: needsId(titleSlug) }), `child(${list})`], indent)
    }
    case 'dynamic': {
      const s = it.source
      const src = !s ? [] : s.distinct ? [`distinct(${js(s.distinct.type)}, ${js(s.distinct.field)}${s.distinct.titleField ? `, { titleField: ${js(s.distinct.titleField)} }` : ''})`]
        : s.query ? [`fromQuery(${js(s.query)}${s.params ? `, ${js(s.params)}` : ''})`] : s.taxonomy ? [`fromTaxonomy(${js(s.taxonomy)})`] : s.sites ? ['fromSites()'] : []
      const child = it.child ? [`child(${builderCode(it.child, indent + IND)})`] : []
      return chain('S.dynamic()', [...commonCalls(it, { id: needsId(titleSlug) }), ...src, ...child, ...(it.display ? [`display(${js(it.display)})`] : []), ...(it.limit ? [`limit(${it.limit})`] : [])], indent)
    }
    case 'divider':
      return chain('S.divider()', [...(it.title ? [`title(${js(it.title)})`] : []), ...(it.roles?.length ? [`roles(${js(it.roles)})`] : []), ...(it.hiddenFor?.length ? [`hiddenFor(${js(it.hiddenFor)})`] : []), ...(it.sites?.length ? [`sites(${js(it.sites)})`] : [])], indent)
    case 'link':
      return chain('S.link()', [...commonCalls(it, { id: needsId(titleSlug) }), `url(${js(it.url ?? '')})`], indent)
    case 'tool':
      return chain(`S.tool(${js(it.plugin ?? '')}, ${js(it.tool ?? '')})`, commonCalls(it, { id: needsId(`${it.plugin}-${it.tool}`) }), indent)
    case 'documentTypes':
      return `...S.documentTypeListItems(${it.exclude?.length ? `{ exclude: ${js(it.exclude)} }` : ''})`
  }
}

/** The whole Structure as `defineStructure((S) => …)`, ready for separe.config.ts. */
export function structureBuilderCode(structure: Structure): string {
  const items = structure.items.map((it) => `${IND}${IND}${builderCode(it, IND + IND)},`).join('\n')
  const title = structure.title && structure.title !== 'Content' ? `.title(${js(structure.title)})` : `.title('Content')`
  return `import { defineStructure } from 'separe/structure'\n\nexport const structure = defineStructure((S) =>\n${IND}S.list()${title}.items([\n${items}\n${IND}]),\n)\n`
}

/** Short human text for a badge definition. */
export function badgeLabel(b: StructureItem['badge']): string {
  if (b === undefined) return ''
  if (b === 'count') return 'Count of the listed documents'
  const parts: string[] = []
  if (b.query) parts.push(`query ${b.query}`)
  if (b.filter) parts.push(`listed documents where ${b.filter}`)
  if (b.from) parts.push(`sum of ${Array.isArray(b.from) ? b.from.join(', ') : b.from}`)
  if (!parts.length) parts.push('count of the listed documents')
  return parts.join(' · ') + (b.tone && b.tone !== 'default' ? ` (${b.tone})` : '')
}
