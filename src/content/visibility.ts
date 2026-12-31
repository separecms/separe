// WS-I: privacy rules shared by the query layer, webhooks, schema self-description and the CDN.
// The single source of truth for "is this document private?" lives here, so every read path asks the same question.
import type { Doc } from '../query/index.ts'
import { filterView, type DatasetView } from '../query/index.ts'
import { mappedView } from '../query/views.ts' // TES-735
import { SchemaIndex, ASSET_TYPES } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import { inverseDecls } from '../schema/inverse.ts' // TES-482
import { computedFields, computedReads } from '../schema/computed.ts' // TES-482 (N2)
import { can, scopeReads, isMediaType, isSystemType, type Access } from '../auth/permissions.ts'
import { DEFAULT_STATUSES, type FormStatus, type Visibility } from '../forms/types.ts'
import { isTemplate } from './templates.ts' // TES-482 (N1)
import { NOTE_TYPES } from '../notes/model.ts' // TES-586
import { withoutPrivateFields, hasPrivateFields, isPrivateField } from './private-fields.ts' // TES-858
import { fieldGroups } from '../schema/groups.ts' // TES-859
import { isFormType } from '../schema/type-options.ts' // TES-865
import { SepareError } from '../lib/errors.ts'

/**
 * TES-455: the privacy of a schema's document types.
 *  - `types`: every document is private (`visibility: 'private'` without `perDocumentVisibility`); the type itself is
 *    not public (its name, fields and URLs never reach anonymous readers).
 *  - `perDocument`: types whose documents choose (`perDocumentVisibility: true`), with the default of their documents.
 *  - `any`: types that can hold private documents (both): grants, filters and fast paths use it.
 */
export interface Privacy { types: Set<string>; perDocument: Map<string, Visibility>; any: Set<string>
  /** TES-477: page trees among `perDocument`: their pages inherit the visibility of the nearest ancestor that has its own. */
  inheriting: Set<string>
  /**
   * TES-865: form types (fully private types with a `form` option, open or closed): their documents are submissions,
   * visitors' personal data. Reading or writing them needs `content:private-fields` as well (scopeReadsIn).
   */
  forms: Set<string>
  /**
   * TES-914: the types this schema knows (its own, the built-in types, the notes part's). A stored document of a type
   * the schema does not know (a type deleted from the schema, or a snapshot restored with an older schema) is treated
   * as a document of a fully private type: only principals who read private content see it. See unknownType().
   */
  known: ReadonlySet<string> }

const cache = new WeakMap<SchemaIndex, Privacy>()

/** The privacy of a schema (memoized per schema version object). */
export function privacyOf(schema: SchemaIndex): Privacy {
  let p = cache.get(schema)
  if (!p) {
    const types = new Set<string>()
    const perDocument = new Map<string, Visibility>()
    const inheriting = new Set<string>()
    const forms = new Set<string>()
    for (const t of schema.def.types) {
      if (t.type === 'document' && t.perDocumentVisibility === true) {
        perDocument.set(t.name, t.visibility === 'private' ? 'private' : 'public')
        if (inheritsVisibility(t)) inheriting.add(t.name)
      } else if (t.visibility === 'private') {
        types.add(t.name)
        if (t.type === 'document' && isFormType(t)) forms.add(t.name)
      }
    }
    for (const t of NOTE_TYPES) types.add(t) // TES-586: notes and notebooks are private in every schema
    p = { types, perDocument, any: new Set([...types, ...perDocument.keys()]), inheriting, forms, known: new Set(schema.types.keys()) }
    cache.set(schema, p)
  }
  return p
}

/** TES-914: a document type the schema does not know (not an asset or a system type): its documents are private. */
export const unknownType = (p: Privacy, type: string): boolean => !p.known.has(type) && !ASSET_TYPES.has(type) && !isSystemType(type)

/** Names of the types that can hold private documents: private types and types with per-document visibility. */
export function privateTypes(schema: SchemaIndex): Set<string> {
  return privacyOf(schema).any
}

/** Names of the types whose every document is private; their names and fields are never public. */
export function fullyPrivateTypes(schema: SchemaIndex): Set<string> {
  return privacyOf(schema).types
}

/** Every document of this type is private (form types, a private handbook without per-document visibility). */
export const isPrivateType = (t: TypeDef | undefined): boolean => t?.visibility === 'private' && t.perDocumentVisibility !== true

/** TES-455: documents of this type choose their own visibility. */
export const hasDocumentVisibility = (t: TypeDef | undefined): boolean => t?.type === 'document' && t.perDocumentVisibility === true

/** TES-477: pages of this type inherit visibility down the page tree (a tree type with per-document visibility). */
export const inheritsVisibility = (t: TypeDef | undefined): boolean => hasDocumentVisibility(t) && typeof t!.tree === 'object' && t!.tree !== null && !t!.taxonomy

/** Private asset documents carry `private: true` (server-managed; clients cannot set it). */
export const isPrivateAsset = (d: { _type: string; private?: unknown }): boolean => ASSET_TYPES.has(d._type) && d.private === true

/**
 * TES-982: a file of the media library that is private: itself (`_visibility`) or through a folder above it
 * (`_inheritedVisibility`, kept current by every commit: src/media/visibility.ts). Private wins: a private folder has no
 * public exceptions, and a file in a public folder keeps its own state. The one rule for files; isPrivateDoc asks it, so
 * every read path does. Not to be confused with isPrivateAsset (files kept in private storage: form uploads, files of
 * private documents), which are not part of the library.
 */
export const isPrivateLibraryFile = (d: object): boolean =>
  ASSET_TYPES.has((d as { _type?: string })._type ?? '') && (d as { private?: unknown }).private !== true && (ownVisibility(d) === 'private' || inheritedVisibility(d) === 'private')

/** TES-455: a document's own `_visibility` when it is valid, else undefined (the type default applies). */
export function ownVisibility(d: object): Visibility | undefined {
  const v = (d as { _visibility?: unknown })._visibility
  return v === 'public' || v === 'private' ? v : undefined
}

/**
 * TES-477: the visibility a page inherits from the nearest ancestor that has its own, as the write pipeline stored it
 * in the server-managed system field `_inheritedVisibility` (src/tree/visibility.ts keeps it current on every write
 * that changes the tree or a visibility). Absent: no ancestor chose, the type default applies. Keeping the resolved
 * value in the document is what lets every read path, and every before/after comparison, ask one pure question.
 */
export function inheritedVisibility(d: object): Visibility | undefined {
  const v = (d as { _inheritedVisibility?: unknown })._inheritedVisibility
  return v === 'public' || v === 'private' ? v : undefined
}

/** TES-477: where a document's visibility comes from: its own switch, an ancestor page, or the type's default. */
export type VisibilitySource = 'explicit' | 'inherited' | 'type'

/**
 * True when the document must never reach a principal without `content:read` (or a token without the grant for its
 * type): a document of a private type, a private document of a type with per-document visibility, a private asset.
 * The one rule every read path asks (TES-455).
 */
export function isPrivateDoc(d: Doc | { _type: string; private?: unknown; _visibility?: unknown; _inheritedVisibility?: unknown; _template?: unknown }, p: Privacy): boolean {
  if (p.types.has(d._type) || unknownType(p, d._type)) return true // TES-914: an unknown type is private
  if (isTemplate(d)) return true // TES-482 (N1): a template is always private, whatever its type and its own switch
  const def = p.perDocument.get(d._type)
  // TES-477: its own choice, else what it inherits down the page tree, else the type default.
  if (def) return (ownVisibility(d) ?? (p.inheriting.has(d._type) ? inheritedVisibility(d) : undefined) ?? def) === 'private'
  return isPrivateAsset(d) || isPrivateLibraryFile(d)
}

/** TES-455: the effective visibility of a document of type `t` (the API and the Studio show it). */
export function documentVisibility(d: object, t: TypeDef | undefined): Visibility {
  return visibilityOf(d, t).effectiveVisibility
}

/** TES-477: the effective visibility of a document of type `t` and where it comes from. */
export function visibilityOf(d: object, t: TypeDef | undefined): { effectiveVisibility: Visibility; visibilitySource: VisibilitySource } {
  const def: Visibility = t?.visibility === 'private' ? 'private' : 'public'
  if (!hasDocumentVisibility(t)) return { effectiveVisibility: def, visibilitySource: 'type' }
  const own = ownVisibility(d)
  if (own) return { effectiveVisibility: own, visibilitySource: 'explicit' }
  const inherited = inheritsVisibility(t) ? inheritedVisibility(d) : undefined
  return inherited ? { effectiveVisibility: inherited, visibilitySource: 'inherited' } : { effectiveVisibility: def, visibilitySource: 'type' }
}

/** May this principal see private documents of this dataset? (WS-B type-scoped roles may narrow further.) */
export function canReadPrivate(a: Access, dataset: string): boolean {
  // Permission-based only: resolveAccess() gives real anonymous principals an empty permission set, while
  // server-internal contexts (WS-E systemAccess, migrations) carry admin permissions on a principal-less access.
  return can(a, 'content:read', dataset)
}

/**
 * TES-865: may the principal read form submissions (the documents of form types) in this dataset? They hold visitors'
 * personal data, so they need `content:private-fields` (the permission of private fields, TES-858) besides content:read.
 * Without `dataset`, the permission anywhere in the project counts.
 */
export function readsSubmissions(a: Access, dataset?: string): boolean {
  return dataset !== undefined ? can(a, 'content:private-fields', dataset) : a.perms.has('content:private-fields')
}

/**
 * The type scope with the schema's rules (C15 scopeReads, and TES-865: a form type only for readers of submissions). A
 * form type a principal may not read is treated as a type its scope does not name, so every path that honours type
 * scopes (views, search, the activity log, the Trash, exports, counts) leaves its documents out.
 */
export function scopeReadsIn(a: Access, p: Privacy, type: string, privateContent = false, dataset?: string): boolean {
  if (p.forms.has(type) && !readsSubmissions(a, dataset)) return false
  return scopeReads(a, type, privateContent)
}

/**
 * TES-865: 403 form_submissions_forbidden, for a caller with content:read but without content:private-fields that asks
 * for the submissions of a form (or writes one). It reads the schema, so naming the type tells it nothing new; callers
 * without content:read keep getting "not found".
 */
export function formSubmissionsForbidden(type: string, write = false): SepareError {
  return new SepareError(403, 'form_submissions_forbidden', write ? `Changing the submissions of "${type}" needs the permission content:private-fields: they hold visitors' personal data` : `Reading the form "${type}" and its submissions needs the permission content:private-fields: submissions hold visitors' personal data`, {
    details: { type, required: 'content:private-fields' },
    hint: 'The roles owner, admin, developer, editor and contributor read submissions; a viewer does not. Ask a project admin for one of those roles, or for a custom role or token that grants content:private-fields (Settings › Members › Roles, Settings › API › Tokens)',
  })
}

/** TES-865: does the principal miss form types of this schema (there are some, and it may not read submissions)? */
export const hidesForms = (a: Access, p: Privacy, dataset?: string): boolean => p.forms.size > 0 && !readsSubmissions(a, dataset)

/**
 * C15: the type-level read rule (ContentService.canReadType is this with the project's schema): may the principal read
 * documents of `type` at all (`'any'`), or its private content (`'private'`)? A private type has nothing else. Without
 * `dataset`, content:read anywhere in the project counts. TES-865: form types also need content:private-fields.
 */
export function canReadTypeIn(a: Access, p: Privacy, type: string, dataset?: string, content: 'any' | 'private' = 'any'): boolean {
  if (isSystemType(type) && (content === 'any' || !isMediaType(type))) return true
  const privateOnly = content === 'private' || p.types.has(type) || unknownType(p, type) // TES-914
  if (!(dataset !== undefined ? canReadPrivate(a, dataset) : a.perms.has('content:read'))) return !privateOnly
  return scopeReadsIn(a, p, type, privateOnly, dataset)
}

/**
 * The anonymous / public view: published documents minus everything private. Because the GROQ evaluator only
 * reaches data through `DatasetView` (`*`, byType, byId → `->`, references(), count(), sub-queries), filtering
 * here closes every query path at once: private documents and their ids simply do not exist for the caller.
 */
export function publicView(published: DatasetView, schema: SchemaIndex, templateTypes: ReadonlySet<string> = NONE): DatasetView {
  const p = privacyOf(schema)
  // TES-192: lazy; types that cannot hold private documents are shared with the published view without copying.
  // TES-482: nor templates (`templateTypes`: the types that have one in this dataset, see ContentViews.templateTypes).
  // TES-735: pure (the document alone decides), so the view follows a commit instead of being built again.
  const view = filterView(published, (d) => !isPrivateDoc(d, p), (t) => p.any.has(t) || ASSET_TYPES.has(t) || templateTypes.has(t) || unknownType(p, t), { pure: true })
  // TES-522: without linked views; TES-482 (N3): person mentions without the user id, in every type (by the value's shape);
  // TES-858: without private fields.
  return publicValues(view, linkedViewTypes(schema), schema)
}

const NONE: ReadonlySet<string> = new Set()

/**
 * TES-482 (N1): `view` without templates. `types` are the types that have templates (others are shared as they are).
 * Every caller's view is this by default (ContentViews.viewFor): templates are listed only where a caller asks for them.
 */
export function withoutTemplates(view: DatasetView, types: ReadonlySet<string>): DatasetView {
  return types.size ? filterView(view, (d) => !isTemplate(d), (t) => types.has(t), { pure: true }) : view
}

/**
 * TES-522 (0.77): linked views (`databaseView` blocks of rich text) are a Studio and agent concept. Websites do not
 * render them, and a view id can name a type or a person's view: the public view of a document leaves them out.
 * `linked`: the document types whose fields (at any depth, named object types included) take a `databaseView` member.
 */
export function linkedViewTypes(schema: SchemaIndex): Set<string> {
  let out = linkedCache.get(schema)
  if (out) return out
  out = new Set()
  const objects = new Map(schema.def.types.filter((t) => t.type === 'object').map((t) => [t.name, t]))
  const has = (fields: unknown, seen: Set<string>): boolean => Array.isArray(fields) && fields.some((f) => {
    if (!f || typeof f !== 'object') return false
    const def = f as { type?: string; name?: string; fields?: unknown; of?: unknown[] }
    if (def.type === 'databaseView' && !objects.has('databaseView')) return true
    if (has(def.fields, seen) || has(def.of, seen)) return true
    const named = def.type ? objects.get(def.type) : undefined
    if (named && !seen.has(named.name)) { seen.add(named.name); return has(named.fields, seen) }
    return false
  })
  for (const t of schema.def.types) if (t.type === 'document' && has(t.fields, new Set())) out.add(t.name)
  linkedCache.set(schema, out)
  return out
}
const linkedCache = new WeakMap<SchemaIndex, Set<string>>()

/** A copy of a value without `databaseView` items in its arrays (the same object when it has none). */
function dropLinkedViews(v: unknown): unknown {
  if (Array.isArray(v)) {
    let changed = false
    const out: unknown[] = []
    for (const x of v) {
      if (x && typeof x === 'object' && (x as { _type?: unknown })._type === 'databaseView') { changed = true; continue }
      const y = dropLinkedViews(x)
      if (y !== x) changed = true
      out.push(y)
    }
    return changed ? out : v
  }
  if (v && typeof v === 'object') {
    let copy: Record<string, unknown> | null = null
    for (const [k, x] of Object.entries(v)) {
      const y = dropLinkedViews(x)
      if (y !== x) (copy ??= { ...(v as Record<string, unknown>) })[k] = y
    }
    return copy ?? v
  }
  return v
}

/**
 * TES-482 (N3): a copy of a value whose person mentions keep no user id: { _type: "mention", _key, user: null } (the
 * same object when it has none). Decided by the shape of the stored value, whatever the schema says now (review: a
 * forced schema change that stops a field taking people leaves the stored ids in place). Who works on a page is not
 * public, and a user id is not either.
 */
function stripPersonIds(v: unknown, depth = 0): unknown {
  if (depth > 32 || v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) {
    let out: unknown[] | null = null
    v.forEach((x, i) => { const y = stripPersonIds(x, depth + 1); if (y !== x) (out ??= [...v])[i] = y })
    return out ?? v
  }
  const o = v as Record<string, unknown>
  if (o._type === 'mention' && o._ref === undefined && 'user' in o) return o.user === null ? v : { _type: 'mention', ...(typeof o._key === 'string' ? { _key: o._key } : {}), user: null }
  let copy: Record<string, unknown> | null = null
  for (const [k, x] of Object.entries(o)) {
    const y = stripPersonIds(x, depth + 1)
    if (y !== x) (copy ??= { ...o })[k] = y
  }
  return copy ?? v
}
/** Stored documents keep their identity across content generations: each is stripped once. */
const personFree = new WeakMap<Doc, Doc>()
const withoutPersonIds = (d: Doc): Doc => {
  let m = personFree.get(d)
  if (!m) { m = stripPersonIds(d) as Doc; personFree.set(d, m) }
  return m
}

/** TES-1012: publicValues of a reader's own view, one per view: what a custom MCP server of published content shows of its documents. */
export function publicValuesView(base: DatasetView, schema: SchemaIndex): DatasetView {
  const hit = publicValueViews.get(base)
  if (hit?.schema === schema) return hit.view
  const view = publicValues(base, linkedViewTypes(schema), schema)
  publicValueViews.set(base, { schema, view })
  return view
}
const publicValueViews = new WeakMap<DatasetView, { schema: SchemaIndex; view: DatasetView }>()

/**
 * The public values of `base`: every document without person ids and without private fields (TES-858), and the
 * `linked` types without linked views.
 */
function publicValues(base: DatasetView, linked: Set<string>, schema: SchemaIndex): DatasetView {
  const memo = new WeakMap<Doc, Doc>()
  const map = (d: Doc): Doc => {
    const x = withoutPersonIds(withoutPrivateFields(d, schema))
    if (!linked.has(d._type)) return x
    let m = memo.get(x)
    if (!m) { m = dropLinkedViews(x) as Doc; memo.set(x, m) }
    return m
  }
  return mappedView(base, map) // TES-735: follows a commit with its base
}

/**
 * Schema as seen by anonymous readers (exposeSchema): private types and their field definitions are removed.
 * TES-455: types with per-document visibility stay (they have public documents); their private documents do not.
 */
export function publicSchema(schema: SchemaIndex): SchemaIndex {
  return schemaWithout(schema, fullyPrivateTypes(schema), { privateFields: false })
}

/**
 * The schema without the document types in `priv` and everything that names them (reference targets, relations,
 * rollups and formulas that read them); without the private fields too unless `privateFields`. The GraphQL schema of a
 * caller is built from it (src/graphql/). `multiLocale`: expand the built-in fields as a project with several languages.
 */
export function schemaWithout(schema: SchemaIndex, priv: ReadonlySet<string>, opts: { privateFields: boolean; multiLocale?: boolean }): SchemaIndex {
  if (!priv.size && (opts.privateFields || !hasPrivateFields(schema))) return schema
  // TES-482: the relations private types show on public ones (`inverse` on their reference fields), per target type.
  const hidden = new Map<string, Set<string>>()
  for (const d of inverseDecls({ types: schema.def.types.filter((t) => priv.has(t.name)) })) {
    for (const target of d.targets) {
      let names = hidden.get(target)
      if (!names) hidden.set(target, (names = new Set()))
      names.add(d.name)
    }
  }
  // TES-482 (N2): what each computed field of a public type can read, from the full (expanded) schema.
  const byName = new Map(schema.expanded.types.map((t) => [t.name, t]))
  const reads = new Map(schema.expanded.types.filter((t) => !priv.has(t.name) && computedFields(t).length).map((t) => [t.name, computedReads(t, byName)]))
  return new SchemaIndex({ types: schema.def.types.filter((t) => !priv.has(t.name)).map(stripPrivateRefs(priv, hidden, reads, opts.privateFields)) }, schema.version, { multiLocale: opts.multiLocale })
}

/**
 * Remove reference targets that point at private types (the name of a private type is itself not public). TES-482:
 * also the targets of mentions (`to` of the inline member) and of links to documents (`options.links.internal.to`),
 * and what a relation from a private type leaves on its target: the computed inverse field (its `from`, `groq` and
 * description name the private type) and its name in `editor.properties`.
 */
function stripPrivateRefs(priv: ReadonlySet<string>, hidden: Map<string, Set<string>>, computedReads: Map<string, Map<string, Set<string> | null>>, privateFields = false) {
  const walk = (f: any): any => {
    const out = { ...f }
    if (Array.isArray(f.to)) out.to = f.to.filter((t: { type: string }) => !priv.has(t.type))
    const links = f.options?.links
    const internal = links && typeof links === 'object' ? links.internal : undefined
    if (internal && typeof internal === 'object' && Array.isArray(internal.to) && internal.to.some((t: { type: string }) => priv.has(t?.type))) {
      const to = internal.to.filter((t: { type: string }) => !priv.has(t?.type))
      // No public target left: the field links no document a public reader could name.
      const { internal: _internal, ...rest } = links
      out.options = { ...f.options, links: to.length ? { ...links, internal: { ...internal, to } } : rest }
    }
    if (Array.isArray(f.fields)) out.fields = f.fields.map(walk)
    if (Array.isArray(f.of)) out.of = f.of.map(walk)
    return out
  }
  return (t: TypeDef): TypeDef => {
    const names = hidden.get(t.name)
    const gone = (f: any): boolean => f?.type === 'inverse' && ((typeof f.from?.type === 'string' && priv.has(f.from.type)) || !!names?.has(f.name))
    // TES-482 (N2): a rollup or formula that can read a private type (its relation, a dereference in `where` or in the
    // expression, an inverse relation or another computed field it names) names that type's fields and values, so it
    // goes, and so does everything that names it. computedReads works on the full schema; unknown reads count as private.
    const hiddenComputed = new Set([...(computedReads.get(t.name) ?? new Map()).entries()].filter(([, reads]) => !reads || [...reads].some((x) => priv.has(x))).map(([n]) => n))
    // TES-858: private fields (their names and definitions) and private groups and fieldsets are not public either.
    const fields = t.fields.filter((f) => !gone(f) && !hiddenComputed.has(f.name) && !(!privateFields && t.type === 'document' && isPrivateField(t, f))).map(walk)
    if (privateFields) return { ...t, fields }
    const hiddenGroups = new Set((t.groups ?? []).filter((g) => g.visibility === 'private').map((g) => g.name))
    const hiddenFieldsets = new Set((t.fieldsets ?? []).filter((g) => g.visibility === 'private').map((g) => g.name))
    if (hiddenGroups.size || hiddenFieldsets.size) {
      // Reusable groups included into a private tab or fieldset bring private fields.
      const include = t.include?.filter((e) => typeof e === 'string' || !(fieldGroups(e).some((g) => hiddenGroups.has(g)) || (e.fieldset && hiddenFieldsets.has(e.fieldset))))
      t = { ...t, ...(t.groups ? { groups: t.groups.filter((g) => !hiddenGroups.has(g.name)) } : {}), ...(t.fieldsets ? { fieldsets: t.fieldsets.filter((g) => !hiddenFieldsets.has(g.name)) } : {}), ...(include ? { include } : {}) }
    }
    const ed = t.editor as { properties?: unknown } | undefined
    const out = new Set([...(names ?? []), ...hiddenComputed])
    if (!out.size || !ed || typeof ed !== 'object' || !Array.isArray(ed.properties)) return { ...t, fields }
    return { ...t, editor: { ...ed, properties: ed.properties.filter((p) => !out.has(p as string)) } as TypeDef['editor'], fields }
  }
}

/** The public input contract of form-enabled types (no stored data, no system fields): safe to show with exposeSchema. */
export function publicForms(schema: SchemaIndex, endpointBase: string) {
  return schema.documentTypes().filter((t) => t.form?.enabled).map((t) => ({
    type: t.name,
    endpoint: `${endpointBase}/forms/<dataset>/${t.name}`,
    requireToken: !!t.form!.requireToken,
    fields: formFields(t).map((f) => ({ name: f.name, type: f.type, required: isRequired(f) })),
    captcha: t.form!.captcha?.provider ?? null,
    siteScoped: !!t.siteScoped,
  })).filter((f) => !f.requireToken)
}

/** Allow-listed input fields of a form type. */
export function formFields(t: TypeDef) {
  const allow = t.form?.fields
  return t.fields.filter((f) => (allow ? allow.includes(f.name) : f.readOnly !== true && f.hidden !== true))
}

export function formStatuses(t: TypeDef | undefined): FormStatus[] {
  return t?.form?.statuses?.length ? t.form.statuses : DEFAULT_STATUSES
}

/** Minimal `_submission` for form-type documents created outside the forms endpoint (API, Studio, write-only tokens). */
export function defaultSubmission(t: TypeDef, via: 'token' | 'api', receivedAt: string) {
  return { status: formStatuses(t)[0].value, receivedAt, formTitle: null, page: null, origin: null, userAgent: null, ip: null, via }
}

const isRequired = (f: { validation?: unknown }) => {
  const v = f.validation as any
  return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r: any) => r?.required === true && (r.level ?? 'error') === 'error')
}
