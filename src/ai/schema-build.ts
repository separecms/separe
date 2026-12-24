// TES-945: what a proposed schema change builds from nothing: a document type of any kind of the type builder (a
// collection, one per site, a page tree, a page with a body), a taxonomy (flat or nested) with its first terms, and
// their fields. The operations live in ./schema-change.ts (applyOps); the pieces are the type builder's own
// (src/schema/type-editor.ts), so what the assistant builds is what a person builds in the Studio.
import { clone, isObj } from '../lib/json.ts'
import { contentSlugBase } from '../lib/text.ts'
import { kindPatch, proposalToType, targetNames, titleFromName, PROPOSAL_KINDS, type BuilderContext, type Json } from '../schema/type-editor.ts'
import type { TypeKind } from '../schema/builder.ts'
import { TERM_FIELD_NAMES } from '../taxonomy/expand.ts'

/** The kinds of document type the assistant makes (the builder's names; a website form has its own tools). */
export const BUILD_KINDS = ['standard', 'singleton', 'tree', 'notion'] as const satisfies readonly TypeKind[]
export type BuildKind = (typeof BUILD_KINDS)[number]
/** TES-1000: the options a new type takes besides its kind, as the Options step of the Studio's Add document type sets them. */
export interface TypeOptions { private?: unknown; translation?: unknown; dates?: unknown; featuredImage?: unknown }
/** The kinds of field of a proposal: the palette's, and `sections`: a page builder of reusable groups. */
export const BUILD_FIELD_KINDS = [...PROPOSAL_KINDS, 'sections'] as const
/** First terms of the taxonomies of one proposal. */
export const MAX_FIRST_TERMS = 200

/** One first term, as src/taxonomy/service.ts import() takes it: the parent by its slug. */
export interface TermRow { title: string | Record<string, string>; slug: string; code?: string; description?: string; parent?: string; order?: number }
/** The first terms of one new taxonomy: written once its type is saved. */
export interface FirstTerms { taxonomy: string; rows: TermRow[] }

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * One field from the model's shape, through the builder's palette. A reference (or a list of them) to a taxonomy is the
 * taxonomy field of the builder: one term or several. Answers the field, or why it cannot be built.
 */
export function builtField(spec: Json, list: Json[], ctx: BuilderContext): { field: Json } | { problem: string } {
  const to = targetNames(spec.to)
  if (spec.kind === 'sections') return sectionsField(spec, to, list, ctx)
  const taxonomy = to.length === 1 && ctx.taxonomies.some((t) => t.name === to[0]) ? to[0] : null
  const single = taxonomy !== null && spec.kind === 'reference'
  const shape = taxonomy !== null && (single || spec.kind === 'references') ? { ...spec, kind: 'taxonomy' } : spec
  const built = proposalToType({ fields: [shape] }, ctx, { fields: list })
  if (!built.added.length) return { problem: built.skipped[0] ?? 'the field could not be built' }
  const field = (built.type.fields as Json[]).find((f) => f.name === built.added[0])!
  if (!single) return { field }
  const { of: _of, ...rest } = field
  return { field: { ...rest, type: 'reference', to: [{ type: taxonomy }] } }
}
/** TES-1000: a page builder: a list whose items are reusable groups (a hero, a quote, a call to action), stacked in any order. */
function sectionsField(spec: Json, to: string[], list: Json[], ctx: BuilderContext): { field: Json } | { problem: string } {
  const unknown = to.filter((n) => !ctx.objectTypes.some((g) => g.name === n))
  if (!to.length || unknown.length) return { problem: unknown.length ? `no reusable group named ${unknown.join(', ')}; add_group makes one, in the same call too` : '"to" is missing: the names of the reusable groups editors stack (add_group makes them)' }
  const built = proposalToType({ fields: [{ ...spec, kind: 'tags' }] }, ctx, { fields: list }) // the name, title and description as every field gets them
  if (!built.added.length) return { problem: built.skipped[0] ?? 'the field could not be built' }
  const { of: _of, options: _options, ...rest } = (built.type.fields as Json[]).find((f) => f.name === built.added[0])!
  return { field: { ...rest, type: 'array', of: [...new Set(to)].map((type) => ({ type })), options: { visibility: true } } }
}
export const FIELD_HINT = `Kinds: ${BUILD_FIELD_KINDS.join(', ')}; names are camelCase and unique in their list. A reference to a type or taxonomy that does not exist yet: add it in the same call (changes: add_taxonomy or add_type, and this field); another proposal does not exist before it is applied`

/** Every field of a list, or the first problem: a field that cannot be built is never left out silently. */
function builtFields(specs: unknown, ctx: BuilderContext): { fields: Json[] } | { problem: string } {
  const fields: Json[] = []
  for (const s of Array.isArray(specs) ? specs.filter(isObj) : []) {
    const r = builtField(s, fields, ctx)
    if ('problem' in r) return r
    fields.push(r.field)
  }
  return { fields }
}

const described = (name: string, o: { title?: unknown; description?: unknown }): Json => ({
  name, type: 'document', title: (str(o.title) || titleFromName(name)).slice(0, 120), ...(str(o.description) ? { description: str(o.description).slice(0, 500) } : {}) })

const isText = (f: Json) => (f.type === 'string' && !(isObj(f.options) && (f.options.list || f.options.inputType))) || f.type === 'text'
  || (f.type === 'array' && Array.isArray(f.of) && f.of.some((m) => isObj(m) && m.type === 'block'))
/** Text fields with a value per language, also inside a group of fields: what the wizard's "Translation in the fields" does. */
const localized = (fields: Json[]): Json[] => fields.map((f) => (isText(f) ? { ...f, localized: true } : f.type === 'object' && Array.isArray(f.fields) ? { ...f, fields: localized(f.fields as Json[]) } : f))
const TRANSLATIONS = ['none', 'field', 'document']

/** TES-1000: a new type with its options, as the Studio's wizard writes them (src/schema/builder.ts buildType). */
function withOptions(type: Json, o: TypeOptions): { type: Json } | { problem: string } {
  const translation = str(o.translation) || 'none'
  if (!TRANSLATIONS.includes(translation)) return { problem: `translation must be one of ${TRANSLATIONS.join(', ')}` }
  if (translation === 'document' && type.singleton) return { problem: 'a type with a single document is translated in its fields (translation: "field")' }
  let fields = type.fields as Json[]
  const has = (n: string) => fields.some((f) => f.name === n)
  if (translation === 'field') fields = localized(fields)
  if (o.dates === true) fields = [...fields, ...([['publishedAt', 'Published at'], ['updatedAt', 'Updated at']] as const).filter(([n]) => !has(n)).map(([name, title]) => ({ name, title, type: 'datetime' }))]
  const image = fields.find((f) => f.type === 'image')
  return { type: { ...type, ...(o.private === true ? { visibility: 'private' } : {}), ...(translation === 'document' ? { i18n: 'document' } : {}),
    ...(o.featuredImage === true ? { featuredImage: image ? image.name : true } : {}), ...(o.dates === true ? { options: { ...(isObj(type.options) ? type.options : {}), dates: { published: 'publishedAt', updated: 'updatedAt' } } } : {}), fields } }
}

/** TES-1000: a reusable group of fields (an object type): a part several types share, or a section of a page builder. */
export function newGroup(name: string, o: { title?: unknown; description?: unknown; fields?: unknown } & TypeOptions, ctx: BuilderContext | null): { type: Json } | { problem: string } {
  const type: Json = { ...described(name, o), type: 'object', fields: [] }
  if (!ctx) return { type }
  const built = builtFields(o.fields, ctx)
  if ('problem' in built) return built
  if (!built.fields.length) return { problem: 'a reusable group needs at least one field' }
  if (o.translation === 'document') return { problem: 'a group is part of a document: translate it in its fields (translation: "field")' }
  return { type: { ...type, fields: o.translation === 'field' ? localized(built.fields) : built.fields } }
}

/** A new document type. `shell`: only its name and kind, so references to it resolve before it is built. */
export function newType(name: string, o: { title?: unknown; description?: unknown; kind?: unknown; maxDepth?: unknown; fields?: unknown } & TypeOptions, ctx: BuilderContext | null): { type: Json } | { problem: string } {
  const kind = str(o.kind) || 'standard'
  if (!(BUILD_KINDS as readonly string[]).includes(kind)) return { problem: `the kind "${kind}" is not a kind of type (${BUILD_KINDS.join(', ')})` }
  let type: Json = { ...described(name, o), fields: [] }
  const patch = kindPatch(type, kind as BuildKind)
  type = Object.fromEntries(Object.entries({ ...type, ...patch }).filter(([, v]) => v !== undefined))
  if (o.maxDepth !== undefined && o.maxDepth !== null) {
    if (!isObj(type.tree)) return { problem: 'maxDepth belongs to a page tree (kind tree or notion)' }
    type.tree = { ...type.tree, maxDepth: o.maxDepth }
  }
  if (!ctx) return { type }
  const built = builtFields(o.fields, ctx)
  if ('problem' in built) return built
  if (!built.fields.length) return { problem: 'a new type needs at least one field' }
  return withOptions({ ...type, fields: built.fields }, o)
}

/** A new taxonomy. Its title, slug, parent, order, code and description are built in: they are left out of `fields`. */
export function newTaxonomy(name: string, o: { title?: unknown; description?: unknown; hierarchical?: unknown; maxDepth?: unknown; fields?: unknown }, ctx: BuilderContext | null): { type: Json } | { problem: string } {
  const hierarchical = o.hierarchical === true
  if (!hierarchical && o.maxDepth !== undefined && o.maxDepth !== null) return { problem: 'maxDepth belongs to a nested taxonomy (hierarchical: true)' }
  const type: Json = { ...described(name, o), taxonomy: { hierarchical, ...(hierarchical && o.maxDepth ? { maxDepth: o.maxDepth } : {}) }, fields: [] }
  if (!ctx) return { type }
  const own = (Array.isArray(o.fields) ? o.fields.filter(isObj) : []).filter((f) => !(TERM_FIELD_NAMES as readonly string[]).includes(str(f.name)))
  const built = builtFields(own, ctx)
  return 'problem' in built ? built : { type: { ...type, fields: built.fields } }
}

/**
 * The first terms as flat rows, parents first. A term is a title, or { title, slug?, code?, description?, children? } or
 * with `parent` (the title or slug of another term of the list). Each row has a slug of its own: two terms with the same
 * title under different parents get their parent's slug in front.
 */
export function termRows(terms: unknown, hierarchical: boolean): { rows: TermRow[] } | { problem: string } {
  const rows: TermRow[] = []
  const asked: (string | undefined)[] = []
  const used = new Set<string>()
  const firstTitle = (t: TermRow['title']) => (typeof t === 'string' ? t : Object.values(t)[0] ?? '')
  const add = (raw: unknown, parent: string | undefined, depth: number): string | null => {
    const t = typeof raw === 'string' ? { title: raw } : isObj(raw) ? raw : null
    const title = t && (str(t.title) || (isObj(t.title) && Object.keys(t.title).length && Object.values(t.title).every((x) => str(x)) ? t.title as Record<string, string> : ''))
    if (!t || !title) return 'every term needs a title'
    if (rows.length >= MAX_FIRST_TERMS) return `at most ${MAX_FIRST_TERMS} first terms; add the rest with upsert_terms afterwards`
    if (depth > 20) return 'terms nest at most 20 levels'
    const own = contentSlugBase(str(t.slug) || firstTitle(title)) || `term-${rows.length + 1}`
    let slug = own
    if (used.has(slug) && parent) slug = `${parent}-${own}`
    for (let n = 2; used.has(slug); n++) slug = `${own}-${n}`
    used.add(slug)
    const kids = Array.isArray(t.children) ? t.children : []
    const under = str(t.parent)
    if (!hierarchical && (kids.length || parent || under)) return 'terms nest only in a nested taxonomy (hierarchical: true)'
    rows.push({ title, slug, ...(str(t.code) ? { code: str(t.code) } : {}), ...(str(t.description) ? { description: str(t.description) } : {}), ...(parent ? { parent } : {}) })
    asked.push(parent ? undefined : under || undefined)
    for (const k of kids) { const p = add(k, slug, depth + 1); if (p) return p }
    return null
  }
  for (const t of Array.isArray(terms) ? terms : []) { const p = add(t, undefined, 1); if (p) return { problem: p } }
  for (const [i, name] of asked.entries()) {
    if (!name) continue
    const at = rows.findIndex((r, n) => n !== i && (r.slug === contentSlugBase(name) || firstTitle(r.title).toLowerCase() === name.toLowerCase()))
    if (at < 0) return { problem: `the term "${firstTitle(rows[i].title)}" has the parent "${name}", which is not in the list` }
    rows[i].parent = rows[at].slug
  }
  const bySlug = new Map(rows.map((r) => [r.slug, r]))
  for (const r of rows) {
    const above = new Set([r.slug])
    for (let p = r.parent; p; p = bySlug.get(p)?.parent) { if (above.has(p)) return { problem: `the term "${firstTitle(r.title)}" is its own parent` }; above.add(p) }
  }
  return { rows: clone(rows) }
}
