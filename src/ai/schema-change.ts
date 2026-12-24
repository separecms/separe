// TES-456: schema changes proposed by an AI (the Studio assistant, a custom agent's run). The model describes the change
// as a short list of operations (propose_schema_change); the server builds it on the stored schema through the type
// builder's own pieces (proposalToType and the palette of src/schema/type-editor.ts, the rename of src/dataops/migrate.ts)
// and turns it into a proposal: the schema diff, the impact on stored documents (the schema service's dry run), the
// meta-validation result, and the `defineType` code for a schema managed in code. The proposal lives in the one proposal
// store (ai_proposals, src/ai/proposals.ts) with the plan in `result.schemaPlan`; nothing is written until a person with
// schema:write applies it. Apply re-checks the permissions and the types it touches (409 schema_proposal_stale when one
// changed), runs each rename through rename_field's path (values move, a snapshot first), then saves the types like
// upsert_type (a dry run first; schema history and activity as the type builder records them).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { SchemaDefinition, TypeDef } from '../schema/types.ts'
import type { SchemaChange } from '../schema/diff.ts'
import type { SchemaSaveResult } from '../schema/service.ts'
import type { StoredProposal } from './proposals.ts'
import { can, limitsTypes, limitsTypeWrites } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { clone, isObj, stableStringify } from '../lib/json.ts'
import { checkSchema } from '../schema/meta.ts'
import { diffSchemas } from '../schema/diff.ts'
import { typeModule } from '../schema/code.ts'
import { kindOfType, TYPE_NAME_RE } from '../schema/builder.ts'
import { contextOf, dropFieldFromType, isRequired, kindInfo, paletteFor, titleFromName, withRule, PROPOSAL_KINDS, type BuilderContext, type Json } from '../schema/type-editor.ts'
import { builtField, FIELD_HINT, newGroup, newTaxonomy, newType, termRows, type BuildKind, type FirstTerms } from './schema-build.ts' // TES-945
import { schemaWords } from './schema-words.ts'
import { writeFirstTerms, type WrittenTerms } from './schema-terms.ts'
import { parseFieldPath, renameField, renameSchemaField, resolveList, type RenameStep } from '../dataops/migrate.ts'
import { freezeBy } from '../content/freeze.ts'

/** TES-456 review: how long a schema change sent to Tasks waits for a person. */
export const SCHEMA_REQUEST_TTL_MS = 7 * 86_400_000
/** Operations in one proposal. */
export const MAX_SCHEMA_OPS = 30
export const SCHEMA_OPS = ['add_type', 'add_group', 'add_taxonomy', 'update_type', 'add_field', 'update_field', 'remove_field', 'rename_field'] as const
export type SchemaOpName = (typeof SCHEMA_OPS)[number]
/** The deploy command a schema managed in code needs after the code changed. */
export const DEPLOY_COMMAND = 'npx separe schema deploy'
/** Field settings a kind change keeps (they decide who sees or edits the field, and where it shows). */
const KEPT_ON_KIND_CHANGE = ['audience', 'visibility', 'hidden', 'readOnly', 'group', 'fieldset', 'width', 'localized', 'deprecated'] as const
/** Field settings that decide who sees or edits a field: any change to them shows on the card, marked destructive. */
const ACCESS_SETTINGS: { key: string; label: string; get: (f: Json) => unknown }[] = [
  { key: 'audience', label: 'Who sees it (audience)', get: (f) => f.audience ?? 'members' },
  { key: 'visibility', label: 'Private field', get: (f) => f.visibility === 'private' }, // TES-858
  { key: 'hidden', label: 'Hidden', get: (f) => f.hidden ?? false },
  { key: 'readOnly', label: 'Read-only', get: (f) => f.readOnly ?? false },
  { key: 'allowPrivateRef', label: 'May point at private documents', get: (f) => f.allowPrivateRef ?? (Array.isArray(f.of) && isObj(f.of[0]) ? (f.of[0] as Json).allowPrivateRef : undefined) ?? false },
  { key: 'aiAssist', label: 'AI may read it', get: (f) => !(isObj(f.options) && isObj(f.options.aiAssist) && f.options.aiAssist.exclude === true) },
]
/** Diff kinds that remove data or change what a stored value is: destructive for the AI floor (a person decides). */
export const DESTRUCTIVE_KINDS = new Set(['field_removed', 'type_removed', 'field_type_changed', 'type_kind_changed', 'member_type_removed', 'list_options_removed', 'reference_target_removed'])

/** One operation as the model describes it (validated here; anything else is refused with 422 schema_change_invalid). */
export interface SchemaOp {
  op: SchemaOpName
  type: string
  /** update_field, remove_field, rename_field: the field path ("status", "seo.title", "steps[].title"); add_field: the parent ("" for the type). */
  path?: string
  /** add_field: one field in the builder's proposal shape (title, name, kind, description, required, options, to, fields). */
  field?: Json
  /** add_type, add_taxonomy: its fields in the same shape. */
  fields?: Json[]
  /** add_taxonomy: terms nest under each other. */
  hierarchical?: boolean
  /** TES-1000, add_type: never given to the website; how it is translated (add_group: "field"); publishing dates; one image that stands for the document. */
  private?: boolean
  translation?: 'none' | 'field' | 'document'
  dates?: boolean
  featuredImage?: boolean
  /** add_taxonomy (hierarchical), add_type (tree, notion): how deep they nest, 1 to 20. */
  maxDepth?: number
  /** add_taxonomy: its first terms: titles, or { title, slug?, code?, description?, children? }. */
  terms?: unknown[]
  title?: string
  description?: string
  required?: boolean
  /** update_field: the full new list of choices of a select or multi-select. */
  options?: string[]
  /** update_field: plain validation rules (min, max, length, regex, unique, integer); null removes one. */
  validation?: Json
  /** add_type: the kind of type (BUILD_KINDS). update_field: a new kind (from the palette), which changes the stored value: destructive. */
  kind?: string
  /** update_field: the document types a reference (or a list of references) points at. */
  targets?: string[]
  /** rename_field: the new name. */
  to?: string
}

/** What apply needs: stored in ai_proposals.result.schemaPlan. */
export interface SchemaPlan {
  /** The schema version the proposal was built on. */
  baseVersion: number
  /** Each touched type as stored then (stableStringify), null for a type the proposal adds. */
  base: Record<string, string | null>
  /** Renames, in order: run through rename_field's path before the save. */
  renames: { type: string; from: string; to: string }[]
  /** The touched types after the change, as stored JSON. */
  types: Json[]
  forceRequired: boolean
  destructive: boolean
  /** TES-945: the first terms of the new taxonomies, written once the types are saved. */
  terms?: FirstTerms[]
}

export interface SchemaCardChange {
  kind: string; path: string; label: string; text: string; breaking: boolean; destructive: boolean
  before?: string | null; after?: string | null
}
export interface SchemaCardType {
  name: string; title: string; created: boolean
  changes: SchemaCardChange[]
  /** documents: whose values move (null when the impact is hidden). */
  renames: { from: string; to: string; label: string; documents: number | null }[]
  impact: { documents: number; wouldFail: number; sample: string[] } | null
  /** Documents that hold a value of a removed field, per path. */
  removedWithData: { path: string; label: string; documents: number }[]
  /** The type as `defineType` code (schemas managed in code). */
  code?: string
  /** TES-945, a new type: its kind and its fields' titles. */
  kind?: BuildKind
  fields?: string[]
  /** TES-945: a taxonomy, and the first terms the change writes: how many, and their titles (nested ones with their depth). */
  taxonomy?: { hierarchical: boolean }
  /** TES-1000: a reusable group of fields, not a type with documents of its own. */
  group?: true
  /** TES-1000, a new type: what its options mean for the website and for translation, in plain sentences. */
  settings?: string[]
  terms?: { count: number; sample: { title: string; depth: number }[] }
}
/** The proposal card (the view the Studio renders; part of the stored proposal view). */
export interface SchemaCard {
  owner: 'code' | 'live'
  baseVersion: number
  types: SchemaCardType[]
  /** TES-945: what the change makes or changes, and what happens to stored content, in plain sentences (./schema-words.ts). */
  words: string[]
  /** Types whose documents the change affects without changing the type (they use a changed reusable group). */
  alsoAffects: { name: string; title: string; documents: number; wouldFail: number; sample: string[] }[]
  /** The server's check (meta-validation). `data`: a problem that comes from stored documents (a rename conflict), never passed to the model. */
  problems: { path: string; message: string; data?: true }[]
  breaking: boolean
  destructive: boolean
  forceRequired: boolean
  /** Documents the change touches (the affected types' documents, all datasets of the impact); null when hidden. */
  documents: number | null
  /**
   * TES-456 review: the impact (counts, sample ids, documents that would fail) is computed from every stored document,
   * so it is shown only to people who could apply the change (schema:write on every type and dataset, as upsert_type's
   * dry run); for everyone else, and for the model, it is left out and this is true.
   */
  impactHidden: boolean
  warnings: { code: string; message: string }[]
  /** Who may apply, for the person who asked (the server checks again on apply). */
  apply: { can: boolean; reason: string | null; who: string }
  command: string
  /** A schema managed in code with renames: the commands that move the values after the deploy (rename_field with schema: false). */
  moveValues?: string[]
}

const fail = (i: number, op: string, message: string, hint?: string) =>
  new SepareError(422, 'schema_change_invalid', `Change ${i + 1} (${op}): ${message}`, { details: { change: i + 1, op }, hint: hint ?? 'Read the type with get_schema { type } and describe the change again with names that exist' })

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const typesOf = (def: SchemaDefinition) => def.types as unknown as Json[]
export const typeTitle = (t: Json | undefined, name: string) => (t && typeof t.title === 'string' && t.title ? t.title : titleFromName(name))
/** The stored (own) types of a project: no plugin types. */
export const storedTypes = (app: App, pid: string): Json[] => clone((app.admin.schema(pid).definition?.types ?? []) as unknown as Json[]).filter((t) => !t.plugin)

/** Steps to the list of fields a path leads to ("" → the type's fields; "seo" → the group's; "steps[]" → the items'). */
function stepsOf(path: string): RenameStep[] {
  return path ? parseFieldPath(`${path}.x`).steps : []
}
/** A field in a few words: "Select: Draft, Review, Done · required" (`withTitle`: "Status · Select: …"). */
export function fieldSummary(f: Json | undefined, ctx: BuilderContext, withTitle = false): string | null {
  if (!f) return null
  const kind = kindInfo(f, ctx).title
  const list = (isObj(f.options) && Array.isArray(f.options.list) ? f.options.list : []).map((o) => (isObj(o) ? String(o.title ?? o.value) : String(o)))
  const rule = Array.isArray(f.validation) ? f.validation.find(isObj) : isObj(f.validation) ? f.validation : null
  const extras = [rule?.required === true ? 'required' : '', typeof f.description === 'string' && f.description ? `“${f.description.slice(0, 60)}”` : ''].filter(Boolean)
  return `${withTitle && typeof f.title === 'string' && f.title ? `${f.title} · ` : ''}${kind}${list.length ? `: ${list.slice(0, 8).join(', ')}${list.length > 8 ? ', …' : ''}` : ''}${extras.length ? ` · ${extras.join(' · ')}` : ''}`
}

/** The field at a diff path ("post.seo.title", "page.sections[hero].title"), or undefined. */
function fieldAt(types: Json[], path: string): Json | undefined {
  const parts = path.split('.')
  const t = types.find((x) => x.name === parts[0].split('[')[0])
  let list = (t && Array.isArray(t.fields) ? t.fields : []) as Json[]
  let f: Json | undefined
  for (const part of parts.slice(1)) {
    const m = /^([^[]+)(?:\[([^\]]*)\])?$/.exec(part)
    if (!m) return undefined
    f = list.find((x) => x.name === m[1])
    if (!f) return undefined
    if (m[2] !== undefined) {
      const of = (Array.isArray(f.of) ? f.of : []) as Json[]
      const member = m[2] ? of.find((x) => (x.name ?? x.type) === m[2]) : of.find((x) => Array.isArray(x.fields)) // "steps[]": the item type with fields
      if (!member) return undefined
      f = member
    }
    list = (Array.isArray(f.fields) ? f.fields : []) as Json[]
  }
  return f
}
/** "Projects › Status" for "project.status". */
function labelOf(types: Json[], path: string): string {
  const parts = path.split('.')
  const name = parts[0].split('[')[0]
  const out = [typeTitle(types.find((x) => x.name === name), name)]
  for (let i = 1; i < parts.length; i++) {
    // The list field's own title ("Steps"), not its item type's.
    const f = fieldAt(types, [...parts.slice(0, i), parts[i].replace(/\[.*$/, '')].join('.'))
    out.push(f && typeof f.title === 'string' && f.title ? f.title : titleFromName(parts[i].replace(/\[.*$/, '')))
  }
  return out.join(' › ')
}

const KIND_TEXT: Record<string, string> = {
  type_added: 'New type', type_removed: 'Type removed', type_kind_changed: 'Type kind changed', type_metadata_changed: 'Title or description changed',
  type_options_changed: 'Type options changed', type_locked: 'Locked', type_unlocked: 'Unlocked', field_added: 'Added', field_required_added: 'Required', field_required_removed: 'No longer required',
  field_removed: 'Removed', field_type_changed: 'Kind changed', metadata_changed: 'Title or description changed', field_settings_changed: 'Settings changed', fields_reordered: 'Fields reordered',
  list_options_added: 'Options added', list_options_removed: 'Options removed', min_tightened: 'Minimum raised', max_tightened: 'Maximum lowered',
  regex_changed: 'Pattern changed', unique_added: 'Must be unique', reference_target_added: 'Can point at more types', reference_target_removed: 'Points at fewer types',
  member_type_added: 'Item type added', member_type_removed: 'Item type removed', localized_toggled: 'Translation switched', custom_rules_changed: 'Rules changed',
}

/** One field from the model's shape, through the builder's palette; 422 when it cannot be built. */
function buildField(spec: Json, list: Json[], ctx: BuilderContext, i: number, op: string): Json {
  const r = builtField(spec, list, ctx)
  if ('problem' in r) throw fail(i, op, r.problem, FIELD_HINT)
  return r.field
}

/** The list of fields `steps` lead to inside a type of `types` (422 when it does not exist). */
function listAt(types: Json[], type: string, steps: RenameStep[], i: number, op: string): Json[] {
  try { return resolveList({ types } as unknown as SchemaDefinition, type, steps).list as unknown as Json[] } catch (e) {
    if (e instanceof SepareError) throw fail(i, op, e.message, e.hint)
    throw e
  }
}

const CREATES = new Set<string>(['add_type', 'add_group', 'add_taxonomy'])
/** A type an operation makes: whole, or (without a context) only its name and kind. */
const created = (o: SchemaOp, ctx: BuilderContext | null) => (o.op === 'add_taxonomy' ? newTaxonomy(str(o.type), o, ctx) : o.op === 'add_group' ? newGroup(str(o.type), o, ctx) : newType(str(o.type), o, ctx))

/**
 * Apply the operations to a copy of the stored types. Throws 422 schema_change_invalid with the operation's number.
 * TES-945: new types come first, whatever their place in the list, and all of them are known to every field, so a field
 * may point at a type the same proposal makes. `provided`: the types of plugins, which a field may use (the SEO fields: a
 * group "seo") and no operation changes.
 */
export function applyOps(own: Json[], ops: SchemaOp[], provided: Json[] = []): { types: Json[]; renames: SchemaPlan['renames']; terms: FirstTerms[] } {
  let types = clone(own)
  const renames: SchemaPlan['renames'] = []
  const terms: FirstTerms[] = []
  const added = new Set<string>()
  const shells = ops.filter((o) => CREATES.has(o.op)).flatMap((o) => { const r = created(o, null); return 'type' in r ? [r.type] : [] })
  const known = () => [...types, ...shells.filter((s) => !types.some((t) => t.name === s.name))]
  const inOrder = ops.map((o, i) => ({ o, i })).sort((a, b) => Number(CREATES.has(b.o.op)) - Number(CREATES.has(a.o.op)) || a.i - b.i)
  inOrder.forEach(({ o, i }) => {
    const op = o.op
    const typeName = str(o.type)
    const ctx = () => contextOf([...known(), ...provided], typeName)
    if (!typeName) throw fail(i, op, 'type is required')
    if (typeName.startsWith('separe.')) throw fail(i, op, `"${typeName}" is a built-in type`, 'Change a type of the project\'s own schema')
    const t = types.find((x) => x.name === typeName)
    if (CREATES.has(op)) {
      if (t) throw fail(i, op, `the type "${typeName}" exists already`, op === 'add_taxonomy' && t.taxonomy ? 'It is a taxonomy: add terms with upsert_terms' : 'Add fields to it with add_field instead')
      if (!TYPE_NAME_RE.test(typeName)) throw fail(i, op, `"${typeName}" is not a type name`, 'Type names are camelCase: a lowercase letter, then letters and digits, e.g. "caseStudy"')
      const r = created(o, ctx())
      if ('problem' in r) throw fail(i, op, r.problem, op !== 'add_taxonomy' && !(Array.isArray(o.fields) && o.fields.length) ? 'Give the type its fields, e.g. a "title" (text, required)' : FIELD_HINT)
      if (op === 'add_taxonomy') {
        const first = termRows(o.terms, o.hierarchical === true)
        if ('problem' in first) throw fail(i, op, first.problem, 'terms: ["Title"] or [{ "title": "Europe", "children": ["France"] }]')
        if (first.rows.length) terms.push({ taxonomy: typeName, rows: first.rows })
      } else if (Array.isArray(o.terms) && o.terms.length) throw fail(i, op, 'terms belong to a taxonomy', 'Use add_taxonomy for a list of terms')
      types.push(r.type)
      added.add(typeName)
      return
    }
    if (!t) throw fail(i, op, `the type "${typeName}" does not exist`, `Types: ${types.map((x) => x.name).join(', ') || 'none'}; add_type, add_group or add_taxonomy creates one`)
    if (op === 'update_type') {
      if (o.title !== undefined) { if (!str(o.title)) throw fail(i, op, 'title must not be empty'); t.title = str(o.title).slice(0, 120) }
      if (o.description !== undefined) { const d = str(o.description); if (d) t.description = d.slice(0, 500); else delete t.description }
      if (o.title === undefined && o.description === undefined) throw fail(i, op, 'nothing to change: pass title and/or description')
      return
    }
    if (op === 'add_field') {
      if (!isObj(o.field)) throw fail(i, op, 'field is required: { title, name, kind, … }')
      const list = listAt(types, typeName, stepsOf(str(o.path)), i, op)
      list.push(buildField(o.field, list, ctx(), i, op))
      return
    }
    const path = str(o.path)
    if (!path) throw fail(i, op, 'path is required: the field name, or a path such as "seo.title" or "steps[].title"')
    let parsed: { steps: RenameStep[]; leaf: string }
    try { parsed = parseFieldPath(path) } catch (e) { throw fail(i, op, (e as Error).message, (e as SepareError).hint) }
    const list = listAt(types, typeName, parsed.steps, i, op)
    const at = list.findIndex((f) => f.name === parsed.leaf)
    if (at < 0) throw fail(i, op, `"${path}" is not a field of ${typeName}`, `Fields here: ${list.map((f) => f.name).join(', ') || 'none'}`)
    if (op === 'remove_field') { list.splice(at, 1); if (list === t.fields) dropFieldFromType(t, parsed.leaf); return }
    if (op === 'rename_field') {
      const to = str(o.to)
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(to)) throw fail(i, op, `"${to}" is not a field name`, 'Pass to: the new name (letters, digits and "_", starting with a letter)')
      if (list.some((f) => f.name === to)) throw fail(i, op, `${typeName} already has a field "${to}" there`, 'Pick a name no field of that list uses')
      // A field this proposal adds is simply named differently; a stored one moves its values (rename_field).
      const stored = !added.has(typeName) && (() => { try { return resolveList({ types: own } as unknown as SchemaDefinition, typeName, parsed.steps).list.some((f) => f.name === parsed.leaf) } catch { return false } })()
      if (stored) {
        if (renames.some((r) => r.type === typeName && (r.to === parsed.leaf || r.from === path))) throw fail(i, op, 'a field is renamed once per proposal')
        types = typesOf(renameSchemaField({ types } as unknown as SchemaDefinition, typeName, parsed, to, false))
        renames.push({ type: typeName, from: path, to })
      } else list[at] = { ...list[at], name: to }
      return
    }
    if (op !== 'update_field') throw fail(i, op, `unknown operation`, `Operations: ${SCHEMA_OPS.join(', ')}`)
    let f = { ...list[at] }
    let changed = false
    if (typeof o.kind === 'string' && o.kind) {
      const kind = paletteFor(ctx()).find((k) => k.id === o.kind)
      if (!kind || !(PROPOSAL_KINDS as readonly string[]).includes(o.kind)) throw fail(i, op, `the kind "${o.kind}" is not offered`, `Kinds: ${PROPOSAL_KINDS.join(', ')}`)
      // A new kind starts from the palette's field JSON. The name, title, description and required stay, and so do the
      // settings that decide who sees or edits the field (audience, hidden, readOnly, the AI exclusion, a reference's
      // allowPrivateRef): a kind change never widens access. The card lists any change to them (accessChanges).
      const old = f
      f = { name: old.name, ...(old.title ? { title: old.title } : {}), ...(old.description ? { description: old.description } : {}), ...kind.make(ctx()), ...(isRequired(old) ? { validation: { required: true } } : {}) }
      for (const k of KEPT_ON_KIND_CHANGE) if (old[k] !== undefined) f[k] = old[k]
      const ai = isObj(old.options) ? old.options.aiAssist : undefined
      if (ai !== undefined) f.options = { ...(isObj(f.options) ? f.options : {}), aiAssist: ai }
      const privateRef = old.allowPrivateRef ?? (Array.isArray(old.of) && isObj(old.of[0]) ? (old.of[0] as Json).allowPrivateRef : undefined)
      if (privateRef !== undefined) {
        const ref = f.type === 'reference' ? f : f.type === 'array' && Array.isArray(f.of) && isObj(f.of[0]) && f.of[0].type === 'reference' ? f.of[0] as Json : null
        if (ref) ref.allowPrivateRef = privateRef
      }
      changed = true
    }
    if (o.title !== undefined) { if (!str(o.title)) throw fail(i, op, 'title must not be empty'); f.title = str(o.title).slice(0, 120); changed = true }
    if (o.description !== undefined) { const d = str(o.description); if (d) f.description = d.slice(0, 300); else delete f.description; changed = true }
    if (typeof o.required === 'boolean') { const v = withRule(f, 'required', o.required || undefined); if (v === undefined) delete f.validation; else f.validation = v; changed = true }
    if (isObj(o.validation)) {
      for (const [k, v] of Object.entries(o.validation)) {
        if (!['min', 'max', 'length', 'regex', 'unique', 'integer'].includes(k)) throw fail(i, op, `validation.${k} is not a plain rule`, 'Plain rules: min, max, length, regex, unique, integer (null removes one); required is its own key')
        const next = withRule(f, k, v === null ? undefined : v)
        if (next === undefined) delete f.validation; else f.validation = next
      }
      changed = true
    }
    if (Array.isArray(o.options)) {
      const opts = [...new Set(o.options.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()))]
      const isChoice = (f.type === 'string') || (f.type === 'array' && Array.isArray(f.of) && f.of.length === 1 && isObj(f.of[0]) && f.of[0].type === 'string')
      if (!isChoice) throw fail(i, op, `"${path}" is not a select or multi-select`, 'Change its kind to select (kind: "select") together with options')
      if (!opts.length) throw fail(i, op, 'options must not be empty')
      const old = isObj(f.options) && Array.isArray(f.options.list) ? f.options.list : []
      const objects = old.some(isObj)
      const list2 = opts.map((s) => old.find((x) => (isObj(x) ? x.value === s || x.title === s : x === s)) ?? (objects ? { title: s, value: s } : s))
      f.options = { ...(isObj(f.options) ? f.options : {}), list: list2 }
      changed = true
    }
    if (Array.isArray(o.targets)) {
      const docTypes = new Set(ctx().documentTypes.map((x) => x.name).concat(ctx().taxonomies.map((x) => x.name)))
      const to = o.targets.filter((x): x is string => typeof x === 'string')
      const unknown = to.filter((x) => !docTypes.has(x))
      if (!to.length || unknown.length) throw fail(i, op, unknown.length ? `no document type named ${unknown.join(', ')}` : 'targets must not be empty')
      const ref = f.type === 'reference' ? f : f.type === 'array' && Array.isArray(f.of) && isObj(f.of[0]) && f.of[0].type === 'reference' ? f.of[0] as Json : null
      if (!ref) throw fail(i, op, `"${path}" is not a reference`)
      ref.to = to.map((type) => ({ type }))
      changed = true
    }
    if (!changed) throw fail(i, op, 'nothing to change: pass title, description, required, options, validation, kind or targets')
    list[at] = f
  })
  return { types, renames, terms }
}

/** Undo the renames on the final types (values in stored documents still have the old names). */
function revertRenames(types: Json[], renames: SchemaPlan['renames']): Json[] {
  let def = { types } as unknown as SchemaDefinition
  for (const r of [...renames].reverse()) {
    const p = parseFieldPath(r.from)
    def = renameSchemaField(def, r.type, { steps: p.steps, leaf: r.to }, p.leaf, false)
  }
  return typesOf(def)
}

/** May this principal apply a schema proposal? null, or why not (code, message, hint). */
export function schemaApplyBlock(access: Access, plan: Pick<SchemaPlan, 'renames'>): SepareError | null {
  if (!can(access, 'schema:write')) return new SepareError(403, 'forbidden', 'Missing permission: schema:write', { details: { required: 'schema:write' }, hint: 'Project owners, admins and developers (or a custom role with schema:write) can apply a schema change' })
  if (limitsTypes(access) || limitsTypeWrites(access)) return new SepareError(403, 'type_not_allowed', 'A schema change needs access to every type: this role or token is limited to some types', { hint: 'Ask a person whose role covers every type (an owner, admin or developer) to apply it' })
  if (plan.renames.length && !can(access, 'admin')) return new SepareError(403, 'forbidden', 'Missing permission: admin (renaming a field moves values in every dataset)', { details: { required: 'admin' }, hint: 'A project owner or admin applies a proposal with a rename' })
  return null
}
const whoCanApply = (renames: number) => renames ? 'Project owners and admins can apply it (it renames a field, which moves values in every dataset).' : 'Project owners, admins and developers (or a custom role with schema:write) can apply it.'

/** Build a proposal: the changed types, the diff, the impact, the meta-validation and the code. Nothing is written. */
export async function buildSchemaProposal(app: App, access: Access, input: { ops: SchemaOp[] }): Promise<{ plan: SchemaPlan; card: SchemaCard }> {
  const pid = access.projectId
  const ops = input.ops
  if (!Array.isArray(ops) || !ops.length) throw new SepareError(400, 'bad_request', 'changes is required: a list of operations', { hint: `Operations: ${SCHEMA_OPS.join(', ')}` })
  if (ops.length > MAX_SCHEMA_OPS) throw new SepareError(400, 'bad_request', `At most ${MAX_SCHEMA_OPS} changes per proposal`, { hint: 'Split the change into several proposals' })
  for (const [i, o] of ops.entries()) if (!isObj(o) || !(SCHEMA_OPS as readonly string[]).includes(String(o.op))) throw fail(i, String((o as unknown as Json)?.op ?? '?'), 'unknown operation', `Operations: ${SCHEMA_OPS.join(', ')}`)
  const plugins = app.schemas.pluginTypeNames(pid)
  for (const [i, o] of ops.entries()) if (plugins.has(str(o.type))) throw fail(i, o.op, `"${o.type}" comes from the plugin ${plugins.get(str(o.type))} and cannot be changed`)
  const own = storedTypes(app, pid)
  const version = app.schemas.get(pid).version
  const owner = app.schemas.owner(pid)
  const plugin = app.schemas.get(pid).def.types.filter((t) => t.plugin)
  const { types: next, renames, terms } = applyOps(own, ops, plugin as unknown as Json[])
  const ownBy = new Map(own.map((t) => [String(t.name), t]))
  const touched = next.filter((t) => stableStringify(ownBy.get(String(t.name)) ?? null) !== stableStringify(t)).map((t) => String(t.name))
  if (!touched.length) throw new SepareError(422, 'schema_change_invalid', 'The changes leave the schema as it is', { hint: 'Read the type with get_schema { type } and describe what should be different' })
  const nextBy = new Map(next.map((t) => [String(t.name), t]))
  const problems = checkSchema({ types: [...next, ...plugin] }, { pluginValidators: app.schemas.pluginValidators?.(), typeOptions: app.schemas.pluginTypeOptions?.() }).map((x) => ({ path: x.path, message: x.message }))
  // The diff and the impact compare the stored documents with the change minus the renames (the values move first).
  const reverted = renames.length ? revertRenames(next, renames) : next
  let dry: SchemaSaveResult | null = null
  if (!problems.length) {
    try { dry = app.schemas.upsertTypes(pid, asDefs(reverted.filter((t) => touched.includes(String(t.name)))), { author: access.author, dryRun: true, via: owner === 'code' ? 'code' : 'live' }) } catch (e) {
      if (e instanceof SepareError && e.code === 'invalid_schema' && Array.isArray(e.details)) problems.push(...(e.details as { path: string; message: string }[]).map((x) => ({ path: x.path, message: x.message })))
      else throw e
    }
  }
  let changes: SchemaChange[] = dry?.changes ?? []
  if (!dry) try { changes = diffSchemas({ types: own } as unknown as SchemaDefinition, { types: reverted } as unknown as SchemaDefinition) } catch { changes = [] }
  const ctxNext = contextOf(next), ctxOwn = contextOf(own)
  const revertedBy = new Map(reverted.map((t) => [String(t.name), t]))
  const cardTypes: SchemaCardType[] = touched.map((name) => {
    // An editor with a layout finds a place for a new field by itself: that is no change of the editor anybody asked for.
    const placed = (c: SchemaChange) => c.kind === 'editor_changed' && stableStringify(ownBy.get(name)?.editor ?? null) === stableStringify(nextBy.get(name)?.editor ?? null)
    const cards = changes.filter((c) => typeOfPath(c.path) === name && !placed(c)).map((c): SchemaCardChange => {
      const field = c.path.includes('.')
      const was = field ? fieldAt(own, c.path) : undefined, now = field ? fieldAt(reverted, c.path) : undefined
      // The label names the field; the title shows in the summaries only when it changes.
      const titled = !!was && !!now && was.title !== now.title
      const before = field ? fieldSummary(was, ctxOwn, titled) : null
      const after = field ? fieldSummary(now, ctxNext, titled) : null
      return { kind: c.kind, path: c.path, label: labelOf(c.kind === 'field_removed' || c.kind === 'type_removed' ? own : reverted, c.path),
        text: changeText(c, was), breaking: c.breaking, destructive: DESTRUCTIVE_KINDS.has(c.kind), ...(field ? { before, after } : {}) }
    })
    // A new field that is required at once reads as "Added" (field_required_added covers both).
    for (const c of cards) if (c.kind === 'field_required_added' && !c.before) c.text = 'Added, required'
    cards.push(...accessChanges(ownBy.get(name), revertedBy.get(name), name, reverted))
    return {
      name, title: typeTitle(nextBy.get(name), name), created: !ownBy.has(name), changes: cards,
      renames: renames.filter((r) => r.type === name).map((r) => ({ from: r.from, to: r.to, label: labelOf(own, `${name}.${r.from}`), documents: null })),
      impact: null, removedWithData: [],
      ...(owner === 'code' ? { code: typeModule(nextBy.get(name) as never) } : {}),
      ...(ownBy.has(name) ? {} : { kind: (kindOfType(nextBy.get(name)!) ?? 'standard') as BuildKind, fields: ((nextBy.get(name)!.fields ?? []) as Json[]).map((f) => String(f.title || titleFromName(String(f.name)))) }),
      ...(ownBy.has(name) ? {} : optionsCard(nextBy.get(name)!)),
      ...taxonomyCard(nextBy.get(name)!, terms.find((x) => x.taxonomy === name)),
    }
  })
  // Destructive is decided by the diff alone (never by what documents hold, which the model must not learn).
  const destructive = cardTypes.some((t) => t.changes.some((c) => c.destructive))
  const card: SchemaCard = {
    owner, baseVersion: version, types: cardTypes, words: [], alsoAffects: [], problems, breaking: !!dry?.breaking || changes.some((c) => c.breaking), destructive,
    forceRequired: false, documents: null, impactHidden: true,
    warnings: (dry?.warnings ?? []).filter((w) => w.code !== 'fields_removed_with_data').map((w) => ({ code: w.code, message: w.message })),
    apply: { can: false, reason: null, who: whoCanApply(renames.length) },
    command: DEPLOY_COMMAND,
    ...(owner === 'code' && renames.length ? { moveValues: renames.map((r) => `npx separe-server migration rename-field --project ${pid} --type ${r.type} --from "${r.from}" --to ${r.to} --no-schema`) } : {}),
  }
  if (dry && seesImpact(access)) {
    fillImpact(card, dry, own, next)
    await countRenames(app, access, card, renames, owner)
  }
  card.problems = card.problems.slice(0, 20)
  const block = schemaApplyBlock(access, { renames })
  card.apply = owner === 'code' ? { can: false, reason: 'The schema is managed in code: change separe.config.ts and deploy it.', who: whoCanApply(renames.length) }
    : card.problems.length ? { can: false, reason: 'The server\'s check found problems: ask for a corrected change.', who: whoCanApply(renames.length) }
    : { can: !block, reason: block ? block.message : null, who: whoCanApply(renames.length) }
  const plan: SchemaPlan = {
    baseVersion: version, base: Object.fromEntries(touched.map((n) => [n, ownBy.has(n) ? stableStringify(ownBy.get(n)) : null])), renames,
    types: touched.map((n) => nextBy.get(n)!), forceRequired: !!dry?.forceRequired, destructive,
    ...(terms.length ? { terms } : {}),
  }
  card.words = schemaWords(card)
  return { plan, card }
}

const asDefs = (types: Json[]) => types as unknown as TypeDef[]
/** A taxonomy on the card: whether its terms nest, and the first ones. */
function taxonomyCard(t: Json, first: FirstTerms | undefined): Pick<SchemaCardType, 'taxonomy' | 'terms'> {
  if (!isObj(t.taxonomy)) return {}
  const rows = first?.rows ?? []
  const by = new Map(rows.map((r) => [r.slug, r]))
  const depth = (r: (typeof rows)[number]): number => (r.parent && by.has(r.parent) ? 1 + depth(by.get(r.parent)!) : 0)
  return { taxonomy: { hierarchical: t.taxonomy.hierarchical === true },
    ...(rows.length ? { terms: { count: rows.length, sample: rows.slice(0, 30).map((r) => ({ title: typeof r.title === 'string' ? r.title : Object.values(r.title)[0], depth: depth(r) })) } } : {}) }
}

/** TES-1000: what the options of a new type mean: who gets it, and how it is translated. */
function optionsCard(t: Json): Pick<SchemaCardType, 'group' | 'settings'> {
  const localized = (list: unknown): boolean => Array.isArray(list) && list.some((f) => isObj(f) && (f.localized === true || localized(f.fields)))
  const settings = [
    t.visibility === 'private' ? 'It is private: the website never gets its documents.' : '',
    t.i18n === 'document' ? 'Each language has a document of its own.' : localized(t.fields) ? 'Its texts have a value per language.' : '',
  ].filter(Boolean)
  return { ...(t.type === 'object' ? { group: true as const } : {}), ...(settings.length ? { settings } : {}) }
}

const typeOfPath = (path: string) => path.split('.')[0].split('[')[0]

/** What a diff change means, in a few words. */
function changeText(c: SchemaChange, was: Json | undefined): string {
  // The diff reports a free field that becomes a list of choices as "options removed" (values outside it fail).
  if (c.kind === 'list_options_removed' && !(was && isObj(was.options) && Array.isArray(was.options.list) && was.options.list.length)) return 'Now a list of choices'
  return KIND_TEXT[c.kind] ?? c.kind.replace(/_/g, ' ')
}

/** Every field of a type by its diff path ("post.seo.title", "page.steps[step].title"). */
function fieldsByPath(t: Json | undefined, name: string): Map<string, Json> {
  const out = new Map<string, Json>()
  const walk = (fields: unknown, prefix: string) => {
    for (const f of Array.isArray(fields) ? fields.filter(isObj) : []) {
      const p = `${prefix}.${String(f.name)}`
      out.set(p, f)
      walk(f.fields, p)
      for (const m of Array.isArray(f.of) ? f.of.filter(isObj) : []) if (Array.isArray(m.fields)) walk(m.fields, `${p}[${String(m.name ?? m.type)}]`)
    }
  }
  if (t) walk(t.fields, name)
  return out
}

/** Changes to who sees or edits a field (audience, hidden, read-only, private references, the AI exclusion): always on the card. */
function accessChanges(before: Json | undefined, after: Json | undefined, name: string, types: Json[]): SchemaCardChange[] {
  const was = fieldsByPath(before, name), now = fieldsByPath(after, name)
  const out: SchemaCardChange[] = []
  const show = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? 'yes' : 'no') : JSON.stringify(v))
  for (const [path, f] of now) {
    const old = was.get(path)
    if (!old) continue
    for (const s of ACCESS_SETTINGS) {
      const a = s.get(old), b = s.get(f)
      if (stableStringify(a) === stableStringify(b)) continue
      out.push({ kind: 'field_access_changed', path, label: labelOf(types, path), text: `${s.label} changed`, breaking: true, destructive: true, before: `${s.label}: ${show(a)}`, after: `${s.label}: ${show(b)}` })
    }
  }
  return out
}

/**
 * TES-456 review: may this principal see the impact of a schema change (document counts, sample ids, what would fail)?
 * Only who could apply it: schema:write on every type and every dataset, the people upsert_type's dry run answers too.
 */
export function seesImpact(access: Access): boolean {
  return !schemaApplyBlock(access, { renames: [] }) && !access.datasets
}

/** The impact of a dry run on the card (counts and samples per type, removed values, types that use a changed group). */
function fillImpact(card: SchemaCard, dry: SchemaSaveResult, own: Json[], next: Json[]) {
  const removed = Object.entries((dry.warnings.find((w) => w.code === 'fields_removed_with_data')?.counts) ?? {})
  for (const t of card.types) {
    const imp = dry.impact[t.name]
    t.impact = imp ? { documents: imp.documents, wouldFail: imp.wouldFail, sample: imp.sample.slice(0, 5) } : null
    t.removedWithData = removed.filter(([p]) => typeOfPath(p) === t.name).map(([p, n]) => ({ path: p, label: labelOf(own, p), documents: n }))
  }
  const names = new Set(card.types.map((t) => t.name))
  card.alsoAffects = Object.entries(dry.impact).filter(([n, i]) => !names.has(n) && i.documents > 0)
    .map(([n, i]) => ({ name: n, title: typeTitle(next.find((t) => t.name === n), n), documents: i.documents, wouldFail: i.wouldFail, sample: i.sample.slice(0, 5) }))
  card.documents = Object.values(dry.impact).reduce((n, i) => n + i.documents, 0)
  card.forceRequired = dry.forceRequired
  card.impactHidden = false
}

/** How many documents hold a value each rename moves (rename_field's dry run; on a schema in code only the values). */
async function countRenames(app: App, access: Access, card: SchemaCard, renames: SchemaPlan['renames'], owner: 'code' | 'live') {
  for (const r of renames) {
    const row = card.types.find((t) => t.name === r.type)?.renames.find((x) => x.from === r.from)
    try {
      const d = await renameField(app, access.projectId, { type: r.type, from: r.from, to: r.to, dryRun: true, author: access.author, ...(owner === 'code' ? { schema: false } : {}) })
      if (row) row.documents = d.datasets.reduce((n, x) => n + x.changed, 0)
    } catch (e) {
      if (e instanceof SepareError && e.status < 500) card.problems.push({ path: `${r.type}.${r.from}`, message: e.message, data: true }); else throw e
    }
  }
}

/** A card without the impact (for viewers who may not see it). */
export function withoutImpact(card: SchemaCard): SchemaCard {
  const c = clone(card) as SchemaCard
  for (const t of c.types) { t.impact = null; t.removedWithData = []; for (const r of t.renames) r.documents = null }
  const hidden = { ...c, alsoAffects: [], documents: null, forceRequired: false, impactHidden: true }
  return { ...hidden, words: schemaWords(hidden) }
}

/**
 * The card as `access` may see it now (Tasks): without the impact for viewers who could not apply the change; for the
 * others the impact on the documents as they are now (a dry run of the plan; rename counts are left out).
 */
export function cardFor(app: App, access: Access, plan: SchemaPlan, card: SchemaCard): SchemaCard {
  const hidden = withoutImpact(card)
  if (!seesImpact(access)) return hidden
  const pid = access.projectId
  const owner = app.schemas.owner(pid)
  const now = storedTypes(app, pid)
  const reverted = plan.renames.length ? revertRenames(plan.types, plan.renames) : plan.types
  try {
    const dry = app.schemas.upsertTypes(pid, asDefs(reverted), { author: access.author, dryRun: true, via: owner === 'code' ? 'code' : 'live' })
    fillImpact(hidden, dry, now, plan.types)
    hidden.words = schemaWords(hidden)
  } catch { /* the schema changed so that the plan no longer saves: Apply says why */ }
  return hidden
}

/** The plan of a stored proposal, or null for a document proposal. */
export function schemaPlanOf(p: Pick<StoredProposal, 'result'> | null | undefined): SchemaPlan | null {
  const r = p && isObj(p.result) ? p.result : null
  return r && isObj(r.schemaPlan) ? r.schemaPlan as unknown as SchemaPlan : null
}

/**
 * Apply a schema proposal as `access` (a person). Checks the permissions, the owner and that no touched type changed
 * since the proposal (409 schema_proposal_stale); a dry run of the final save first (422 invalid_schema, 409
 * schema_breaking_change without `force` when stored documents would fail), then the renames (rename_field's path:
 * snapshot, values moved, activity schema.rename_field) and the save (schema history, activity schema.saved).
 */
export function applySchemaProposal(app: App, access: Access, plan: SchemaPlan, o: ApplyOptions = {}) {
  // TES-456 review: the renames await, so two applies (or an apply and a rename) could interleave and one would save
  // over the other. Applies of a project run one after the other; a save by someone else during the renames is stale.
  return serialized(access.projectId, () => applyNow(app, access, plan, o))
}

export interface ApplyOptions {
  force?: boolean
  /** TES-945: where the first terms of a new taxonomy are written, and as whom (default: the project's default dataset, `access`). */
  terms?: { dataset: string; access: Access }
}
/** TES-945: what an applied change left behind, kept with the proposal: Undo compares the types with it (./schema-undo.ts). */
export interface SchemaApplied {
  version: number; dataset: string
  /** Each touched type as stored after the save (stableStringify). */
  after: Record<string, string>
  terms: WrittenTerms[]
}

const applying = new Map<string, Promise<unknown>>()
/** One schema change of a project after the other. */
export async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = applying.get(key) ?? Promise.resolve()
  let release!: () => void
  const mine = prev.then(() => new Promise<void>((r) => { release = r }))
  applying.set(key, mine)
  await prev
  try { return await fn() } finally {
    release()
    if (applying.get(key) === mine) applying.delete(key)
  }
}

const staleError = (app: App, pid: string, plan: SchemaPlan, types: string[], note = '') => {
  const version = app.schemas.get(pid).version
  return new SepareError(409, 'schema_proposal_stale', `The schema changed since this proposal (${types.join(', ')}; version ${plan.baseVersion} → ${version})${note}`, {
    details: { types, baseVersion: plan.baseVersion, version }, hint: 'Ask the assistant again: it proposes the change on the schema as it is now' })
}

async function applyNow(app: App, access: Access, plan: SchemaPlan, o: ApplyOptions) {
  const pid = access.projectId
  const block = schemaApplyBlock(access, plan)
  if (block) throw block
  if (app.schemas.owner(pid) === 'code') {
    throw new SepareError(409, 'schema_managed_in_code', 'The schema is managed in code: this change is not applied here', { hint: `Copy the code from the proposal into separe.config.ts and run \`${DEPLOY_COMMAND}\`` })
  }
  const now = storedTypes(app, pid)
  const nowBy = new Map(now.map((t) => [String(t.name), t]))
  const stale = Object.entries(plan.base).filter(([n, h]) => (nowBy.has(n) ? stableStringify(nowBy.get(n)) : null) !== h).map(([n]) => n)
  if (stale.length) throw staleError(app, pid, plan, stale)
  const names = new Set(plan.types.map((t) => String(t.name)))
  const reverted = plan.renames.length ? revertRenames(plan.types, plan.renames) : plan.types
  const dry = app.schemas.upsertTypes(pid, asDefs(reverted), { author: access.author, dryRun: true })
  if (dry.forceRequired && !o.force) {
    const failing = Object.values(dry.impact).reduce((n, i) => n + i.wouldFail, 0)
    throw new SepareError(409, 'schema_breaking_change', `Breaking change affects ${failing} document(s); apply again with force to save it anyway`, { details: dry,
      hint: 'Those documents stay readable and are reported as invalid until fixed. In the Studio: Apply anyway; over HTTP: { "force": true }' })
  }
  const renamed: { type: string; from: string; to: string; snapshot?: string }[] = []
  const versionBefore = app.admin.latestSchemaVersion(pid)
  for (const r of plan.renames) {
    const res = await renameField(app, pid, { type: r.type, from: r.from, to: r.to, author: access.author, by: freezeBy(access) })
    renamed.push({ ...r, snapshot: res.snapshot })
    app.activity.record({ action: 'schema.rename_field', projectId: pid, target: { type: 'type', id: r.type }, details: { from: r.from, to: r.to, snapshot: res.snapshot, via: 'ai_proposal' }, actor: access })
  }
  // Someone else saved the schema while the renames ran (another server process, a deploy): do not save over it.
  const others = plan.renames.length ? app.admin.schemaVersions(pid).filter((v) => v.version > versionBefore && v.author !== access.author) : []
  if (others.length) throw staleError(app, pid, plan, [...names], `; the renames were applied, the rest was not saved`)
  const saved = app.schemas.upsertTypes(pid, asDefs(plan.types), { author: access.author, force: dry.forceRequired })
  // TES-945: the types are saved whatever happens to the terms: a problem there is reported, and Undo knows what was written.
  const dataset = o.terms?.dataset ?? app.project(pid).settings.defaultDataset
  const terms = (plan.terms ?? []).map((t) => writeFirstTerms(app, o.terms?.access ?? access, dataset, t))
  const after = Object.fromEntries(storedTypes(app, pid).filter((t) => names.has(String(t.name))).map((t) => [String(t.name), stableStringify(t)]))
  return { saved, renamed, types: [...names], applied: { version: saved.version, dataset, after, terms } satisfies SchemaApplied }
}
