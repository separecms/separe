// Schema screen: what the screen shows, as pure functions (tested under node in
// test/schema-screen.test.ts).
//   - schemaSections: the list on the left. Document types are grouped like Content by the shared type tree
//     (components/structure/typeTree.ts, the grouping SEO and Share images use too), with "Other types" last;
//     taxonomies and object types (own, then per plugin) have their own sections.
//   - describeField / fieldFlags / childNodes / fieldLayout: one field as a readable row (the type in words, the rules
//     compact, nested members, fieldsets and groups as sections).
//   - builtinSources / typeTraits: fields the type's options add (page tree, Notion-style page, featured image…) and
//     the chips of the header.
// Only import-free relative imports: the shapes below are the parts of lib/types.ts (TypeDef, FieldDef, MemberDef) this
// file reads, so node loads it without the Studio's aliases.
import { fieldGroups, inGroup } from '../../../../src/schema/groups.ts' // TES-859 (Node runs this file in test/schema-screen.test.ts)
import { treeRows, typeTree, type Structure, type TypeTreeNode } from '../../components/structure/typeTree.ts'
import { sentenceCase } from '../../lib/labels.ts'

interface Rule { required?: unknown; min?: number | string; max?: number | string; length?: number; regex?: string; regexName?: string; integer?: boolean; unique?: boolean; level?: 'error' | 'warning' }
/** A field or an array member (lib/types.ts FieldDef / MemberDef). */
export interface FieldDef {
  name?: string; type: string; title?: string; description?: string; group?: string | string[]; fieldset?: string; visibility?: string
  options?: Record<string, any>; validation?: unknown; fields?: NamedField[]; of?: FieldDef[]; to?: { type: string }[]; taxonomy?: string
  localized?: boolean; hidden?: unknown; readOnly?: unknown; deprecated?: unknown
}
type MemberDef = FieldDef
/** A field of a type or an object (always named). */
export type NamedField = FieldDef & { name: string }
export interface Fieldset { name: string; title?: string; collapsed?: boolean; visibility?: string }
/** A schema type (lib/types.ts TypeDef). */
export interface TypeDef {
  name: string; type: 'document' | 'object'; title?: string; description?: string; icon?: string; fields: NamedField[]; plugin?: string
  taxonomy?: { hierarchical?: boolean; maxDepth?: number }; tree?: { maxDepth?: number }; editor?: { mode?: string; icon?: boolean; cover?: boolean }; singleton?: boolean | 'perSite'
  form?: { enabled?: boolean }; i18n?: 'field' | 'document'; siteScoped?: boolean; visibility?: string; perDocumentVisibility?: boolean
  featuredImage?: boolean | string | { field?: string }; options?: { dates?: { published?: string; updated?: string; planned?: string }; schedule?: boolean; comments?: boolean | { discussion?: boolean }; [key: string]: unknown }
  groups?: { name: string; title: string; default?: boolean; visibility?: string }[]; fieldsets?: Fieldset[]
}
export interface SchemaDef { types: TypeDef[] }

/** "publishedAt" → "Published at" (sentence case, like the Studio's copy; TES-472: lib/labels.ts). */
export { sentenceCase }
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const typeTitle = (t: Pick<TypeDef, 'title' | 'name'> | undefined, fallback = '') => (t ? t.title || sentenceCase(t.name) : fallback)

// ------------------------------------------------------------------------------------------------ the list

export type { TypeTreeNode }
export interface PluginSection { plugin: string; types: string[] }
export interface TypeSections {
  /** Document types grouped like Content (typeTree), "Other types" last; flat by title without a Structure. */
  content: TypeTreeNode[]
  taxonomies: string[]
  /** The schema's own object types. */
  objects: string[]
  /** Object types plugins add, per plugin. */
  plugins: PluginSection[]
}

const isTaxonomy = (t: TypeDef) => !!t.taxonomy
const listed = (t: TypeDef) => !t.name.startsWith('separe.')

/** The list of the Schema screen: document types grouped like Content, then taxonomies and object types. */
export function schemaSections(structure: Structure | null | undefined, types: readonly TypeDef[]): TypeSections {
  const docs = types.filter((t) => t.type === 'document' && listed(t) && !isTaxonomy(t))
  const objects = types.filter((t) => t.type === 'object' && listed(t))
  const plugins = new Map<string, string[]>()
  for (const t of objects) if (t.plugin) plugins.set(t.plugin, [...(plugins.get(t.plugin) ?? []), t.name])
  return {
    content: typeTree(structure, docs),
    taxonomies: types.filter((t) => t.type === 'document' && isTaxonomy(t) && listed(t)).map((t) => t.name),
    objects: objects.filter((t) => !t.plugin).map((t) => t.name),
    plugins: [...plugins].map(([plugin, list]) => ({ plugin, types: list })),
  }
}

/** Number of types in a list of nodes. */
export const count = (nodes: readonly TypeTreeNode[]): number => nodes.reduce((n, x) => n + (x.kind === 'type' ? 1 : x.types.length), 0)

/** Every type name of the sections, in the list's order. */
export const orderedNames = (s: TypeSections): string[] => [...treeRows(s.content).map((r) => r.type), ...s.taxonomies, ...s.objects, ...s.plugins.flatMap((p) => p.types)]

/** The sections with only the types whose title, name or description matches (a matching group keeps all its types). */
export function filterSections(s: TypeSections, query: string, byName: ReadonlyMap<string, TypeDef>): TypeSections {
  const q = query.trim().toLowerCase()
  if (!q) return s
  const has = (v: string | undefined) => !!v && v.toLowerCase().includes(q)
  const hit = (name: string, title?: string) => { const t = byName.get(name); return has(name) || has(title) || has(t?.title) || has(t?.description) }
  const nodes = (list: readonly TypeTreeNode[]): TypeTreeNode[] => list.flatMap((n): TypeTreeNode[] => {
    if (n.kind === 'type') return hit(n.type, n.title) ? [n] : []
    if (has(n.title)) return [n]
    const children = nodes(n.children)
    return children.length ? [{ ...n, children, types: treeRows(children).map((r) => r.type) }] : []
  })
  return {
    content: nodes(s.content), taxonomies: s.taxonomies.filter((n) => hit(n)), objects: s.objects.filter((n) => hit(n)),
    plugins: s.plugins.map((p) => ({ ...p, types: p.types.filter((n) => hit(n)) })).filter((p) => p.types.length),
  }
}

/** The keys of the groups on the way to a type (to open them when the type is selected). */
export function groupsOf(nodes: readonly TypeTreeNode[], name: string): string[] {
  for (const n of nodes) {
    if (n.kind === 'type' || !n.types.includes(name)) continue
    return [...(n.kind === 'group' ? [n.key] : []), ...groupsOf(n.children, name)]
  }
  return []
}

// ------------------------------------------------------------------------------------------------ fields

type AnyField = FieldDef | MemberDef
const listOf = (f: AnyField) => (Array.isArray(f.options?.list) ? (f.options!.list as unknown[]).map((o) => (isObj(o) ? String(o.title ?? o.value) : String(o))) : [])
const named = (schema: SchemaDef | undefined, name: string) => schema?.types.find((t) => t.name === name)

const TITLES: Record<string, string> = {
  string: 'Text', text: 'Long text', number: 'Number', boolean: 'Checkbox', date: 'Date', datetime: 'Date and time', time: 'Time', url: 'URL',
  email: 'Email', slug: 'Slug', image: 'Image', file: 'File', color: 'Colour', geopoint: 'Map', json: 'JSON', user: 'Person', link: 'Link',
  country: 'Country', video: 'Video', embed: 'Embed', gallery: 'Gallery', code: 'Code', table: 'Table', range: 'Range', message: 'Message',
  object: 'Object', reference: 'Reference', array: 'List', block: 'Paragraph', phone: 'Phone',
}

/**
 * A field's type in words. `kind` picks the icon: a field type name, or "portableText", "select", "selectMany",
 * "tags", "references", "images" and "object" (a named object type).
 */
export interface FieldTypeInfo {
  kind: string
  /** "Reference", "Rich text", "Select", "List of Nav item"… */
  label: string
  /** Where a reference points, as type names. */
  targets?: string[]
  /** The options of a choice (titles). */
  options?: string[]
  /** The kinds a list holds (titles), or the extra blocks of rich text. */
  members?: string[]
  /** The named object type the field uses. */
  objectType?: string
}

export function describeField(f: AnyField, schema?: SchemaDef): FieldTypeInfo {
  const list = listOf(f)
  const refTargets = (m: AnyField) => (m.to ?? []).map((t) => t.type).concat(m.taxonomy ? [m.taxonomy] : [])
  if (f.type === 'reference') return { kind: 'reference', label: f.taxonomy ? 'Term' : 'Reference', targets: [...new Set(refTargets(f))] }
  if ((f.type === 'string' || f.type === 'number') && list.length) return { kind: 'select', label: f.type === 'number' ? 'Select (number)' : 'Select', options: list }
  if (f.type === 'array') {
    const of = f.of ?? []
    if (of.some((m) => m.type === 'block')) {
      const extra = of.filter((m) => m.type !== 'block').map((m) => m.title || (m.name ? sentenceCase(m.name) : typeTitle(named(schema, m.type), TITLES[m.type] ?? sentenceCase(m.type))))
      return { kind: 'portableText', label: 'Rich text', ...(extra.length ? { members: extra } : {}) }
    }
    if (list.length) return { kind: 'selectMany', label: 'Select (several)', options: list }
    if (f.options?.layout === 'tags' && of.every((m) => m.type === 'string')) return { kind: 'tags', label: 'Tags' }
    if (of.length && of.every((m) => m.type === 'reference')) return { kind: 'references', label: f.taxonomy ? 'Terms' : 'References', targets: [...new Set(of.flatMap(refTargets).concat(f.taxonomy ? [f.taxonomy] : []))] }
    if (of.length && of.every((m) => m.type === 'image')) return { kind: 'images', label: f.options?.layout === 'grid' ? 'Images (grid)' : 'Images' }
    const members = of.map((m) => m.title || (m.name ? sentenceCase(m.name) : typeTitle(named(schema, m.type), TITLES[m.type] ?? sentenceCase(m.type))))
    return { kind: 'array', label: 'List', members }
  }
  const obj = named(schema, f.type)
  if (obj?.type === 'object') return { kind: 'object', label: typeTitle(obj), objectType: obj.name }
  if (f.type === 'string' && f.options?.inputType === 'tel') return { kind: 'phone', label: 'Phone' }
  return { kind: f.type, label: TITLES[f.type] ?? sentenceCase(f.type) }
}

/** The rules and flags of a field, compact: "required", "max 160", "unique", "pattern"… */
export interface FieldFlags { required: 'error' | 'warning' | null; rules: string[]; localized: boolean; hidden: boolean; readOnly: boolean; conditional: boolean; deprecated: boolean }

export function fieldFlags(f: AnyField): FieldFlags {
  const v = f.validation as unknown
  const list = (v == null ? [] : Array.isArray(v) ? v : [v]) as (Rule & { expr?: string; plugin?: string; regexName?: string })[]
  let required: FieldFlags['required'] = null
  let conditional = isObj(f.hidden) || isObj(f.readOnly) // TES-517 C8: true or a condition
  const rules: string[] = []
  for (const r of list) {
    if (!isObj(r)) continue
    if (r.expr) { rules.push('custom rule'); continue }
    if (r.plugin) { rules.push(r.plugin); continue }
    const warn = r.level === 'warning' ? ' (warning)' : ''
    if (r.required === true) required = r.level === 'warning' ? (required ?? 'warning') : 'error'
    else if (isObj(r.required)) conditional = true
    if (r.min !== undefined && r.max !== undefined) rules.push(`${r.min}–${r.max}${warn}`)
    else if (r.min !== undefined) rules.push(`min ${r.min}${warn}`)
    else if (r.max !== undefined) rules.push(`max ${r.max}${warn}`)
    if (r.length !== undefined) rules.push(`length ${r.length}${warn}`)
    if (r.integer) rules.push('whole number')
    if (r.unique) rules.push('unique')
    if (r.regex) rules.push(r.regexName ? `format: ${r.regexName}` : 'pattern')
  }
  return {
    required, rules, localized: !!f.localized, hidden: f.hidden === true, readOnly: f.readOnly === true,
    conditional, deprecated: !!(f as FieldDef).deprecated,
  }
}

/** A row of the field tree: a field, or an array member (a kind of item a list holds). */
export interface FieldNode { key: string; field: AnyField; member?: boolean; children: () => FieldNode[] }

/** The rows under a field: inline object fields, the kinds of items a list holds (and their fields), named object fields. */
export function childNodes(f: AnyField, schema: SchemaDef | undefined, path: string, seen: ReadonlySet<string> = new Set()): FieldNode[] {
  const nodesOf = (fields: readonly NamedField[] | undefined, base: string, s: ReadonlySet<string>) => (fields ?? []).map((c) => fieldNode(c, schema, `${base}.${c.name}`, s))
  if (f.type === 'array') {
    const of = f.of ?? []
    // Plain items (strings, references, images without fields, paragraphs) need no rows: the type line names them.
    const shown = of.filter((m) => m.type !== 'block' && hasChildren(m, schema, seen))
    return shown.map((m, i) => ({ key: `${path}[${m.name ?? m.type}#${i}]`, field: m, member: true, children: () => childNodes(m, schema, `${path}[${i}]`, seen) }))
  }
  if (f.fields?.length) return nodesOf(f.fields, path, seen)
  const obj = named(schema, f.type)
  if (obj?.type === 'object' && !seen.has(obj.name)) return nodesOf(obj.fields, path, new Set([...seen, obj.name]))
  return []
}

const hasChildren = (f: AnyField, schema: SchemaDef | undefined, seen: ReadonlySet<string>): boolean => {
  if (f.fields?.length) return true
  if (f.type === 'array') return (f.of ?? []).some((m) => m.type !== 'block' && hasChildren(m, schema, seen))
  const obj = named(schema, f.type)
  return obj?.type === 'object' && !seen.has(obj.name) && obj.fields.length > 0
}

export const fieldNode = (f: AnyField, schema: SchemaDef | undefined, key: string, seen: ReadonlySet<string> = new Set()): FieldNode =>
  ({ key, field: f, children: () => childNodes(f, schema, key, seen) })

/** Rows the editor groups: a fieldset holds its fields; groups (tabs in the editor) become sections. */
export type LayoutItem = { kind: 'field'; field: NamedField } | { kind: 'fieldset'; fieldset: Fieldset; fields: NamedField[] }
export interface LayoutSection { group?: { name: string; title: string; default?: boolean; visibility?: string }; items: LayoutItem[] }

export function fieldLayout(type: Pick<TypeDef, 'fields' | 'fieldsets' | 'groups'>, fields: readonly NamedField[] = type.fields): LayoutSection[] {
  const sets = new Map((type.fieldsets ?? []).map((f) => [f.name, f]))
  const items = (list: readonly NamedField[]): LayoutItem[] => {
    const out: LayoutItem[] = []
    const open = new Map<string, Extract<LayoutItem, { kind: 'fieldset' }>>()
    for (const f of list) {
      const fs = f.fieldset ? sets.get(f.fieldset) : undefined
      if (!fs) { out.push({ kind: 'field', field: f }); continue }
      let item = open.get(fs.name)
      if (!item) { item = { kind: 'fieldset', fieldset: fs, fields: [] }; open.set(fs.name, item); out.push(item) }
      item.fields.push(f)
    }
    return out
  }
  const groups = type.groups ?? []
  if (!groups.length) return [{ items: items(fields) }]
  const names = new Set(groups.map((g) => g.name))
  // TES-859: a field in several groups shows in each of them.
  const ungrouped = fields.filter((f) => !fieldGroups(f).some((g) => names.has(g)))
  const sections: LayoutSection[] = ungrouped.length ? [{ items: items(ungrouped) }] : []
  for (const g of groups) {
    const own = fields.filter((f) => inGroup(f, g.name))
    if (own.length) sections.push({ group: g, items: items(own) })
  }
  return sections
}

// ------------------------------------------------------------------------------------------------ the type

/** Why a field of the resolved type is not in the stored one: the option that adds it. */
export interface BuiltinSource { source: 'tree' | 'notion' | 'featured' | 'primary' | 'taxonomy' | 'builtin'; label: string; hint: string }

export function builtinSources(resolved: TypeDef, stored: TypeDef | undefined): Map<string, BuiltinSource> {
  const own = new Set((stored?.fields ?? []).map((f) => f.name))
  const out = new Map<string, BuiltinSource>()
  if (!stored) return out
  // Primary items (options.primary on a list of references): the field is named in the option, or "primary<Singular>".
  const primaryOf = new Map<string, string>()
  const lists = (stored.fields ?? []).filter((f) => f.type === 'array' && f.options?.primary)
  for (const f of lists) { const p = f.options!.primary; if (isObj(p) && typeof p.field === 'string') primaryOf.set(p.field, f.name) }
  const primaryFor = (name: string) => primaryOf.get(name) ?? (name.startsWith('primary') ? lists.find((l) => !(isObj(l.options!.primary) && l.options!.primary.field))?.name : undefined)
  for (const f of resolved.fields) {
    if (own.has(f.name)) continue
    if (resolved.taxonomy) out.set(f.name, { source: 'taxonomy', label: 'Taxonomy', hint: 'Every term has this field (the taxonomy option)' })
    else if (resolved.tree && (f.name === 'parent' || f.name === 'order')) out.set(f.name, { source: 'tree', label: 'Page tree', hint: f.name === 'parent' ? 'Added by the tree option: the page this page sits under' : 'Added by the tree option: the position among sibling pages' })
    else if (resolved.editor && ['icon', 'cover'].includes(f.name)) out.set(f.name, { source: 'notion', label: 'Notion-style', hint: `Added by editor.${f.name}: true (Notion-style pages)` })
    else if (f.name === 'featuredImage') out.set(f.name, { source: 'featured', label: 'Featured image', hint: 'Added by featuredImage: true' })
    else if (primaryFor(f.name)) out.set(f.name, { source: 'primary', label: 'Primary item', hint: `The primary item of ${primaryFor(f.name)} (options.primary)` })
    else out.set(f.name, { source: 'builtin', label: 'Built in', hint: 'Added by an option of the type' })
  }
  return out
}

/** The plugin whose object type a field uses ("seo"), or null. */
export function pluginOf(f: AnyField, schema?: SchemaDef): string | null {
  const t = named(schema, f.type)
  return t?.plugin ?? null
}

export interface Trait { key: string; label: string; detail?: string; hint: string }

/** The chips under a type's title: what the type is, in a few words each. Private and plugin types are shown apart. */
export function typeTraits(t: TypeDef, schema?: SchemaDef): Trait[] {
  const out: Trait[] = []
  if (t.type === 'object') {
    out.push({ key: 'object', label: 'Object type', hint: 'A shape used inside documents (a field, a list item or a page section), not a document of its own' })
    return out
  }
  if (t.taxonomy) out.push({ key: 'taxonomy', label: 'Taxonomy', detail: t.taxonomy.hierarchical ? `nested${t.taxonomy.maxDepth ? `, up to ${t.taxonomy.maxDepth} levels` : ''}` : undefined, hint: 'Terms with a title, slug and code; references pick terms' })
  if (isObj(t.editor) && t.editor.mode === 'document') out.push({ key: 'notion', label: 'Notion-style page', hint: 'Pages with an icon, a cover, properties and a full-width body (editor.mode "document")' })
  if (t.tree) out.push({ key: 'tree', label: 'Page tree', detail: t.tree.maxDepth ? `up to ${t.tree.maxDepth} levels` : undefined, hint: 'Pages nest under each other (built-in parent and order fields)' })
  if (t.singleton) out.push({ key: 'singleton', label: t.singleton === 'perSite' ? 'One per site' : 'Singleton', hint: t.singleton === 'perSite' ? 'One document for each website of the project' : 'Exactly one document; its id is the type name' })
  if (t.type === 'document' && t.perDocumentVisibility === true) out.push({ key: 'visibility', label: 'Visibility per document', detail: `${t.visibility === 'private' ? 'private' : 'public'} by default`, hint: 'Each document can be made public or private from its menu; the type sets the default' }) // TES-455
  if (t.form) out.push({ key: 'form', label: 'Website form', detail: t.form.enabled === false ? 'closed' : undefined, hint: 'Private submissions from a form on the website, read in Submissions' })
  if (t.i18n === 'document') out.push({ key: 'i18n', label: 'One document per language', hint: 'Each translation is its own document' })
  else if (hasLocalized(t.fields)) out.push({ key: 'i18n', label: 'Translated per field', hint: 'Localized fields hold a value per language in one document' })
  if (t.siteScoped) out.push({ key: 'sites', label: 'Per site', hint: 'Each document picks the websites it belongs to' })
  const fi = t.featuredImage
  if (fi) out.push({ key: 'featured', label: 'Featured image', detail: typeof fi === 'string' ? fi : isObj(fi) && fi.field ? String(fi.field) : undefined, hint: 'The image lists, references and share cards use' })
  const dates = t.options?.dates
  if (dates?.published || dates?.updated || dates?.planned) out.push({ key: 'dates', label: 'Publishing dates', detail: [dates.published, dates.updated, dates.planned].filter(Boolean).join(', '), hint: 'Publishing fills the published and updated fields (published once, updated on every publish); the planned date is when a draft is due' })
  if (t.options?.schedule === false) out.push({ key: 'schedule', label: 'No scheduling', hint: 'options.schedule is false: documents of this type cannot be scheduled one by one' })
  if (t.options?.comments === true || (typeof t.options?.comments === 'object' && t.options.comments)) out.push({ key: 'comments', label: 'Comments', hint: 'options.comments: people discuss documents of this type in private comment threads (the comments module)' }) // TES-521
  void schema
  return out
}

const hasLocalized = (fields: readonly AnyField[] | undefined): boolean => (fields ?? []).some((f) => f.localized || hasLocalized(f.fields) || hasLocalized(f.of as AnyField[] | undefined))

/** The document and object types whose fields use an object type (directly or inside lists and objects). */
export function usedBy(name: string, schema: SchemaDef | undefined): string[] {
  const uses = (fields: readonly AnyField[] | undefined): boolean => (fields ?? []).some((f) => f.type === name || uses(f.fields) || uses(f.of as AnyField[] | undefined))
  return (schema?.types ?? []).filter((t) => t.name !== name && uses(t.fields)).map((t) => t.name)
}
