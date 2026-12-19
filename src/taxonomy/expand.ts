// Taxonomies (WS-H; 0.17: a document-type option, not a type kind). `{ type: "document", taxonomy: { hierarchical,
// maxDepth } }` gets its built-in term fields here, at schema load; references to it are plain references with term
// markers. Everything downstream (drafts, publish, history, references, webhooks, export, GROQ) sees ordinary
// documents and references and works unchanged.
import { fieldGroups } from '../schema/groups.ts' // TES-859
import type { FieldDef, MemberDef, SchemaDefinition, TypeDef } from '../schema/types.ts'
import { expandTree, isTreeDef } from '../tree/expand.ts' // 0.37 (K1): page trees
import { expandFeaturedImage } from '../schema/featured.ts' // 0.43 (TES-413)
import { expandPrimary } from '../schema/primary.ts' // 0.44 (TES-424)
import { expandEditor } from '../editor/expand.ts' // 0.54 (TES-443)
import { expandInverses } from '../schema/inverse.ts' // TES-482
import { expandComputed } from '../schema/computed.ts' // TES-482 (N2)
import { expandCorrections } from '../schema/corrections.ts' // TES-567
import { withContainerBodies } from '../schema/fields/types/notion-blocks.ts' // TES-722

const NO_OBJECTS = new Set<string>()

/** Field names every term has; custom taxonomy fields may not reuse them. */
export const TERM_FIELD_NAMES = ['title', 'slug', 'code', 'description', 'parent', 'order', 'mergedInto'] as const

export interface ExpandOptions {
  /** Term titles and descriptions are localized when the project has more than one locale. */
  multiLocale?: boolean
  /** TES-482: false leaves the computed inverse fields out (meta-validation looks for name clashes without them). */
  inverses?: boolean
  /** TES-482 (N2): false leaves the computed fields (rollups, formulas) uncompiled (meta-validation compiles them itself). */
  computed?: boolean
}

/** 0.17: a taxonomy is a document type with the `taxonomy` option ({ hierarchical?, maxDepth? }). */
export const isTaxonomyDef = (t: { type?: string; taxonomy?: unknown } | undefined): boolean =>
  t?.type === 'document' && typeof t.taxonomy === 'object' && t.taxonomy !== null

/** The built-in term fields of a taxonomy, followed by its own fields. */
function termFields(t: TypeDef, opts: ExpandOptions = {}): FieldDef[] {
  const loc = opts.multiLocale ? { localized: true } : {}
  // A taxonomy with tabs (groups, e.g. Content and SEO for terms with a page): the built-in fields are on its default
  // tab (the one marked default, else the first). Fields outside every group would show on "All fields" only.
  const groups = Array.isArray(t.groups) ? t.groups.filter((g) => g && typeof g.name === 'string' && g.name) : []
  const home = (groups.find((g) => g.default) ?? groups[0])?.name
  const tab = home ? { group: home } : {}
  const fields: FieldDef[] = [
    { name: 'title', type: 'string', title: 'Title', ...loc, ...tab, validation: { required: true, max: 200 } },
    { name: 'slug', type: 'slug', title: 'Slug', description: 'Unique within the taxonomy; generated from the title.',
      options: { source: 'title', maxLength: 96 }, ...tab, validation: { required: true } },
    { name: 'code', type: 'string', title: 'Code', description: 'Optional stable key, e.g. an ISO country code or a status value. Unique within the taxonomy.',
      ...tab, validation: { unique: true, max: 64 } },
    { name: 'description', type: 'text', title: 'Description', ...loc, ...tab, options: { rows: 2 } },
  ]
  if (t.taxonomy?.hierarchical) {
    fields.push({ name: 'parent', type: 'reference', title: 'Parent', to: [{ type: t.name }], taxonomy: t.name,
      description: 'Leave empty for a top-level term.', ...tab })
  }
  fields.push(
    { name: 'order', type: 'number', title: 'Order', description: 'Sort position among siblings (lower first).', hidden: true },
    { name: 'mergedInto', type: 'reference', title: 'Merged into', to: [{ type: t.name }], taxonomy: t.name, weak: true, hidden: true, readOnly: true,
      description: 'Set when this term was merged into another one and kept as a redirect alias.' },
  )
  return [...fields, ...(t.fields ?? [])]
}

/** A taxonomy type as the document type the rest of the system works with (built-in term fields, preview, ordering). */
function expandTaxonomy(t: TypeDef, opts: ExpandOptions = {}): TypeDef {
  const hierarchical = !!t.taxonomy?.hierarchical
  return {
    ...t,
    icon: t.icon ?? 'tag',
    taxonomy: { hierarchical, ...(hierarchical && t.taxonomy?.maxDepth ? { maxDepth: t.taxonomy.maxDepth } : {}) },
    fields: termFields(t, opts),
    preview: t.preview ?? { select: { title: 'separe::locale(title, $lang)', subtitle: hierarchical ? 'separe::path(parent, $lang)' : 'code' } },
    orderings: t.orderings ?? [{ name: 'manual', title: 'Manual order', by: [{ field: 'order', direction: 'asc' }] }],
  }
}

/**
 * 0.17: a reference to one taxonomy gets the term markers (`taxonomy`, and `leafOnly` / `allowCreate` from its options),
 * so normalization (ids, slugs or codes → refs), validation (leafOnly) and the Studio's term picker recognise it.
 */
function markTermRef<T extends FieldDef | MemberDef>(f: T, taxonomies: Set<string>): T {
  if (f.type !== 'reference' || !Array.isArray(f.to) || f.to.length !== 1 || !taxonomies.has(f.to[0]?.type)) return f
  const o = f.options ?? {}
  return { ...f, taxonomy: f.to[0].type, ...(o.leafOnly ? { leafOnly: true } : {}), ...(o.allowCreate ? { allowCreate: true } : {}) }
}

function expandField<T extends FieldDef | MemberDef>(f: T, taxonomies: Set<string>, objects: Set<string> = NO_OBJECTS): T {
  if (!f || typeof f !== 'object') return f
  let out = markTermRef(f, taxonomies)
  if (Array.isArray(f.fields)) out = { ...out, fields: f.fields.map((x) => expandField(x, taxonomies, objects)) }
  if (Array.isArray(f.of)) {
    // TES-722: a toggle in rich text holds what the text around it holds (its siblings, without toggles).
    const of = withContainerBodies(f.of.map((m) => expandField(m, taxonomies, objects)), (n) => objects.has(n))
    out = { ...out, of }
    // An array of term references is a terms field (each term once; the Studio shows a multi-select).
    const term = of.length === 1 ? of[0].taxonomy : undefined
    if (term) out = { ...out, taxonomy: term, multiple: true, ...(of[0].leafOnly ? { leafOnly: true } : {}), ...(of[0].allowCreate ? { allowCreate: true } : {}) }
  }
  return out
}

// TES-480: `include` on a document type spreads the fields of reusable groups (object types) into the type. The values
// are the type's own top-level fields (`metaTitle`, not `seo.metaTitle`), and a change to the group reaches every type
// that includes it. An entry is the group's name, or `{ type, group?, fieldset? }` to put its fields in a tab or a
// fieldset of the including type. The stored type keeps `include` and its own `fields`; the expanded schema carries the
// group's fields after the type's own. Meta-validation: checkInclude (src/schema/meta.ts). Docs: docs/reference/schema/types.md#include.
export interface IncludeEntry { type: string; group?: string | string[]; fieldset?: string }

/** The `include` entries of a type in one shape (entries that are not a name or `{ type }` are left out). */
export function includeEntries(t: { include?: unknown } | undefined): IncludeEntry[] {
  const list = t?.include
  if (!Array.isArray(list)) return []
  const out: IncludeEntry[] = []
  for (const e of list) {
    if (typeof e === 'string' && e) out.push({ type: e })
    else if (e && typeof e === 'object' && typeof (e as IncludeEntry).type === 'string') {
      const x = e as IncludeEntry
      out.push({ type: x.type, ...(fieldGroups(x).length ? { group: fieldGroups(x).length > 1 ? fieldGroups(x) : fieldGroups(x)[0] } : {}), // TES-859: one tab or several
         ...(typeof x.fieldset === 'string' ? { fieldset: x.fieldset } : {}) })
    }
  }
  return out
}

/** The fields a type's `include` adds, in order: each group's fields with the entry's tab and fieldset (the group's own are dropped). */
export function includedFields(t: TypeDef, objectTypes: ReadonlyMap<string, TypeDef>): { from: string; field: FieldDef }[] {
  const out: { from: string; field: FieldDef }[] = []
  if (t?.type !== 'document') return out
  for (const e of includeEntries(t)) {
    const o = objectTypes.get(e.type)
    for (const f of Array.isArray(o?.fields) ? o!.fields : []) {
      if (!f || typeof f !== 'object') continue
      const { group: _g, fieldset: _f, ...rest } = f
      out.push({ from: e.type, field: { ...rest, ...(e.group ? { group: e.group } : {}), ...(e.fieldset ? { fieldset: e.fieldset } : {}) } as FieldDef })
    }
  }
  return out
}

/** A type with its included groups' fields after its own (a name the type already has is not added twice; meta-validation refuses the clash). */
function expandIncludes(t: TypeDef, objectTypes: ReadonlyMap<string, TypeDef>): TypeDef {
  const added = includedFields(t, objectTypes)
  if (!added.length) return t
  const names = new Set((Array.isArray(t.fields) ? t.fields : []).map((f) => f?.name))
  const fields = [...(Array.isArray(t.fields) ? t.fields : [])]
  for (const a of added) if (!names.has(a.field.name)) { names.add(a.field.name); fields.push(a.field) }
  return { ...t, fields }
}

/** Expanded schema (TES-482: plus the computed inverse fields of two-way relations, and mentions in Notion-style bodies): taxonomies (and 0.37 tree types, 0.43 featured images, 0.44 primary items, 0.54 the editor option) get their built-in fields, references to taxonomies the term markers; TES-480: included groups' fields join the type. Input is not modified. */
export function expandSchema(def: SchemaDefinition, opts: ExpandOptions = {}): SchemaDefinition {
  if (!def?.types) return def
  const taxonomies = new Set(def.types.filter(isTaxonomyDef).map((t) => t.name))
  const objectTypes = new Map(def.types.filter((t) => t?.type === 'object').map((t) => [t.name, t]))
  const objectNames = new Set(objectTypes.keys())
  // TES-482: what `editor.mentions: true` may mention: every document type except form submission types and singletons.
  const mentionTargets = def.types.filter((t) => t?.type === 'document' && !t.singleton && !(t.form && typeof t.form === 'object' && (t.form as { enabled?: unknown }).enabled !== false)).map((t) => t.name)
  const types = def.types.map((t0) => {
    const t = t0 && Array.isArray((t0 as { include?: unknown }).include) ? expandIncludes(t0, objectTypes) : t0
    const base = expandCorrections(expandPrimary(expandFeaturedImage(isTaxonomyDef(t) ? expandTaxonomy(t, opts) : expandEditor(isTreeDef(t) ? expandTree(t) : t, mentionTargets)))) // 0.43 (TES-413); 0.44 (TES-424) primary items; 0.54 (TES-443) Notion-style pages; TES-567 the corrections log
    return Array.isArray(base.fields) ? { ...base, fields: base.fields.map((f) => expandField(f, taxonomies, objectNames)) } : base
  })
  if (opts.inverses === false) return { types }
  // TES-482: two-way relations: each target type of a reference field with `inverse` gets the computed field.
  const explicit = new Set(def.types.filter((t) => t && typeof t.editor === 'object' && t.editor !== null && Array.isArray((t.editor as { properties?: unknown }).properties)).map((t) => t.name))
  const withInverses = expandInverses(types, explicit)
  // TES-482 (N2): rollups and formulas compiled once per schema version (their `groq` and `returns`).
  return { types: opts.computed === false ? withInverses : expandComputed(withInverses) }
}
