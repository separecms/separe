// Validates schema definitions themselves, so agents get precise feedback when editing the content model.
import type { FieldDef, Fieldset, MemberDef, Rule, SchemaDefinition, TypeDef } from './types.ts'
import { BUILTIN_TYPES } from './builtins.ts'
import { parse } from '../query/index.ts'
import { isObj } from '../lib/json.ts'
import { checkPrivacy } from '../forms/meta.ts' // WS-I
import { checkTaxonomyType } from '../taxonomy/meta.ts'
import { checkTreeType } from '../tree/meta.ts' // 0.37 (K1)
import { checkEditorType } from '../editor/meta.ts' // 0.54 (TES-443)
import { checkI18nTypeDef, checkTranslateOption } from './i18n.ts'
import { fieldTypeIn, fieldTypeNames, type MetaCtx, type MetaIssue } from './fields/index.ts' // WS-L
import { includeEntries, isTaxonomyDef } from '../taxonomy/expand.ts'
import { TREE_FIELD_NAMES, isTreeDef } from '../tree/expand.ts'
import { EDITOR_FIELD_NAMES } from '../editor/expand.ts'
import { checkFlag, conditionFields, isCondition } from './fields/shared/conditions.ts'
import { FIELD_WIDTHS } from './fields/shared/values.ts'
import { FIELD_NAME } from '../lib/names.ts'
import { checkTypeOptions } from './dates.ts' // 0.29: options.dates, options.schedule
import { checkAiOption } from '../ai/provenance.ts' // TES-560
import { checkFeaturedImage, featuredImageOption } from './featured.ts' // 0.43 (TES-413)
import { checkCorrections, correctionsOption } from './corrections.ts' // TES-567
import { checkPrimary } from './primary.ts' // 0.44 (TES-424)
import { checkTypeMeta } from './pagebuilder.ts' // 2026-11-22: section picker metadata on object types
import { checkInversePlace, checkInverses, inverseNames } from './inverse.ts' // TES-482
import { checkComputed, checkComputedPlace, isComputedType } from './computed.ts' // TES-482 (N2)
import { checkSearchOption } from '../search/option.ts' // TES-432
import { expandSchema } from '../taxonomy/expand.ts'
import { checkCustomFeedsSchema } from '../feeds/custom-config.ts' // 0.100 (TES-656): options.customFeeds
import { closestName } from './fields/check.ts' // TES-686: near misses
import { camelName } from './builder.ts' // TES-686: a name that fits the rule
import { checkFieldVisibility } from './private-fields.ts' // TES-858

export type { MetaIssue }

const TYPE_NAME = /^[a-z][a-zA-Z0-9]{0,63}$/
/**
 * Names every object inherits (constructor, toString, valueOf, hasOwnProperty…). A type or field of such a name reads
 * as "present" on every document (`doc.constructor` is a function) and cannot be addressed by a patch path.
 */
const inherited = (name: string) => name in Object.prototype
const FIELDSET_KEYS = new Set(['name', 'title', 'description', 'collapsible', 'collapsed', 'columns', 'visibility']) // TES-858: visibility
/** TES-517 C8: the keys that were replaced by conditions on `hidden`, `readOnly` and `validation.required`. */
const REMOVED_CONDITION_KEYS: Record<string, string> = {
  conditions: '"conditions" was removed: use "hidden" with the opposite condition, e.g. hidden: { "not": <the condition> } (or { "field": "hasCta", "op": "!=", "value": true })',
  requiredIf: '"requiredIf" was removed: put the condition on the rule, validation: { "required": <the condition> }',
  readOnlyIf: '"readOnlyIf" was removed: use readOnly: <the condition>',
}
const RULE_KEYS = new Set(['required', 'min', 'max', 'length', 'regex', 'regexName', 'invert', 'integer', 'unique', 'level', 'message'])
/** TES-876: the hint of a rule that is not an object. */
const RULE_HINT = 'A rule is an object, e.g. { "required": true }, { "min": 1, "max": 80 }, { "regex": "^[a-z-]+$", "message": "Lowercase and dashes" } or { "expr": "<GROQ-lite on @>", "message": "…" }; a list of them for several. ' +
  'Sanity rule functions (Rule => Rule.required()) are not supported: write the rule as the object'
// WS-A: { "plugin": "<plugin>.<validator>", "options"?, "level"?, "message"? }
const PLUGIN_RULE_KEYS = new Set(['plugin', 'options', 'level', 'message'])
const PLUGIN_REF = /^[a-z][a-z0-9-]{0,47}\.[a-zA-Z][a-zA-Z0-9_]{0,63}$/

export interface CheckOptions {
  /** WS-A: validators installed on this server ("<plugin>.<fn>"). When set, unknown references are errors. */
  pluginValidators?: Set<string>
  /** 0.44 (TES-414): checks of a type's `options.<key>` that plugins provide (definePlugin typeOptions). Paths are relative to the key. */
  typeOptions?: Map<string, TypeOptionCheck>
}

export type TypeOptionCheck = (value: unknown, info: { type: TypeDef; types: TypeDef[]; checkExpression: (expr: string) => string | null }) => MetaIssue[]

/** TES-686: the hint for a type or field name that breaks the naming rule: the name in camelCase, when it has letters. */
function nameHint(name: unknown, what: 'type' | 'field'): string {
  const fixed = typeof name === 'string' ? camelName(name.replace(/^separe/i, '')) : ''
  const rule = what === 'type' ? 'camelCase starting with a lowercase letter, letters and digits only' : 'letters, digits and "_", starting with a letter'
  return fixed && fixed !== name ? `Use ${rule}, e.g. "${fixed}"` : `Use ${rule}, e.g. "${what === 'type' ? 'blogPost' : 'publishedAt'}"`
}

/** A GROQ-lite parse error, or null when the expression parses. */
const exprError = (expr: string): string | null => { try { parse(expr); return null } catch (e) { return (e as Error).message } }

export function checkSchema(def: unknown, opts: CheckOptions = {}): MetaIssue[] {
  const issues: MetaIssue[] = []
  if (!isObj(def) || !Array.isArray(def.types)) return [{ path: '', message: 'Schema must be { "types": [...] }' }]
  const types = def.types as TypeDef[]
  const names = new Set<string>()
  types.forEach((t, i) => {
    if (isObj(t) && typeof t.name === 'string') {
      if (names.has(t.name)) issues.push({ path: `types[${i}].name`, code: 'duplicate_type_name', message: `Duplicate type name "${t.name}"`, hint: 'Each type name is used once: rename one of the types, or merge the two definitions' })
      names.add(t.name)
    }
  })
  // WS-H, 0.17: taxonomies are document types with the `taxonomy` option; references to them pick terms.
  const taxonomies = new Map(types.filter((t) => isObj(t) && isTaxonomyDef(t)).map((t) => [t.name, t]))
  const documentTypes = new Set(types.filter((t) => t?.type === 'document').map((t) => t.name))
  const objectTypes = new Set(types.filter((t) => t?.type === 'object').map((t) => t.name))
  const typeDefs = new Map(types.filter((t) => isObj(t)).map((t) => [t.name, t]))
  const ctx = { issues, documentTypes, objectTypes, typeDefs, pluginValidators: opts.pluginValidators, taxonomies, inverses: inverseNames(types) }
  types.forEach((t, i) => checkType(t, `types[${i}]`, ctx))
  // TES-482: two-way relations (`inverse` on reference fields): shape, place and name clashes on the target types.
  if (types.some((t) => isObj(t) && Array.isArray(t.fields) && t.fields.some((f) => isObj(f) && f.inverse !== undefined))) {
    let expanded: TypeDef[] = types
    try { expanded = expandSchema({ types }, { inverses: false }).types } catch { /* a malformed schema: its own issues are reported above */ }
    issues.push(...checkInverses(types, expanded))
  }
  // TES-482 (N2): rollups and formulas: relations, properties, calcs, where, expressions, cycles and `returns`.
  if (types.some((t) => isObj(t) && Array.isArray(t.fields) && t.fields.some((f) => isObj(f) && isComputedType(f.type)))) {
    let expanded: TypeDef[] = types
    try { expanded = expandSchema({ types }, { computed: false }).types } catch { /* a malformed schema: its own issues are reported above */ }
    issues.push(...checkComputed(types, expanded))
  }
  // 0.100 (TES-656): custom feeds (options.customFeeds): their paths are checked against every type, so after the types.
  if (types.some((t) => isObj(t) && isObj(t.options) && t.options.customFeeds !== undefined)) {
    let expanded: TypeDef[] = types
    try { expanded = expandSchema({ types }, { inverses: false }).types } catch { /* a malformed schema: its own issues are reported above */ }
    issues.push(...checkCustomFeedsSchema(types, expanded))
  }
  // 0.44 (TES-414): plugin-owned type options (e.g. options.og), checked by their plugin.
  if (opts.typeOptions?.size) types.forEach((t, i) => {
    if (!isObj(t) || !isObj(t.options)) return
    for (const [key, check] of opts.typeOptions!) {
      if (t.options[key] === undefined) continue
      const base = `types[${i}].options.${key}`
      for (const issue of check(t.options[key], { type: t, types, checkExpression: exprError })) issues.push({ path: issue.path ? `${base}${issue.path.startsWith('[') ? '' : '.'}${issue.path}` : base, message: issue.message })
    }
  })
  issues.push(...checkPrivacy(types)) // WS-I: visibility, forms, public→private references
  issues.push(...checkProfileType(types)) // TES-483
  issues.push(...checkPalette(types)) // TES-866
  issues.push(...checkFieldVisibility(types)) // TES-858: private fields, groups and fieldsets
  return issues
}

/** TES-866: `palette`: how the type builder offers an object type. */
function checkPalette(types: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  types.forEach((t, i) => {
    if (!isObj(t) || t.palette === undefined) return
    const path = `types[${i}].palette`
    const p = t.palette as unknown
    if (t.type !== 'object') { issues.push({ path, message: 'palette only applies to object types (reusable groups)' }); return }
    if (p === false) return
    if (!isObj(p)) { issues.push({ path, message: 'palette must be false or { description?, keywords?, tab?, singleton? }' }); return }
    for (const [k, v] of Object.entries(p)) {
      if (k === 'singleton') { if (typeof v !== 'boolean') issues.push({ path: `${path}.singleton`, message: 'singleton must be true or false' }) }
      else if (!['description', 'keywords', 'tab'].includes(k)) issues.push({ path: `${path}.${k}`, message: `Unknown key "${k}". Keys: description, keywords, tab, singleton` })
      else if (typeof v !== 'string' || !v.trim()) issues.push({ path: `${path}.${k}`, message: `${k} must be a text` })
    }
  })
  return issues
}

/** TES-483: the audiences of a profile field (docs/guides/profiles.md). */
const PROFILE_AUDIENCES = ['public', 'members', 'private']

/**
 * TES-483: the profile definition: an object type with `profile: true`, at most one per schema. Its top-level fields
 * may set `audience`; nothing else may (a value's audience is decided once, at the top of the profile).
 */
function checkProfileType(types: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  let first: string | undefined
  types.forEach((t, i) => {
    if (!isObj(t)) return
    const path = `types[${i}]`
    const fields = Array.isArray(t.fields) ? t.fields.filter(isObj) as unknown as FieldDef[] : []
    if (t.profile === undefined || t.profile === false) {
      fields.forEach((f, j) => { if (f.audience !== undefined) issues.push({ path: `${path}.fields[${j}].audience`, message: 'audience only applies to the fields of the profile type (the object type with "profile": true)' }) })
      return
    }
    if (t.profile !== true) issues.push({ path: `${path}.profile`, message: 'profile must be true (it marks the object type that holds the custom profile fields)' })
    if (t.type !== 'object') issues.push({ path: `${path}.profile`, message: 'Only an object type can be the profile type: { "type": "object", "profile": true, "fields": [...] }' })
    if (first !== undefined) issues.push({ path: `${path}.profile`, message: `A schema has one profile type; "${first}" already has "profile": true` })
    else first = t.name
    fields.forEach((f, j) => {
      if (f.audience !== undefined && !PROFILE_AUDIENCES.includes(f.audience)) issues.push({ path: `${path}.fields[${j}].audience`, message: `audience must be one of: ${PROFILE_AUDIENCES.join(', ')}` })
    })
  })
  return issues
}

interface Ctx { issues: MetaIssue[]; documentTypes: Set<string>; objectTypes: Set<string>; typeDefs: Map<string, TypeDef>; pluginValidators?: Set<string>; taxonomies: Map<string, TypeDef>; /** TES-482: inverse relation names per target type */ inverses?: Map<string, Set<string>> }

function checkPluginRule(r: Record<string, unknown>, path: string, ctx: Ctx) {
  for (const k of Object.keys(r)) if (!PLUGIN_RULE_KEYS.has(k)) ctx.issues.push({ path: `${path}.${k}`, message: `Unknown key "${k}" in a plugin rule (use plugin, options, level, message)` })
  if (typeof r.plugin !== 'string' || !PLUGIN_REF.test(r.plugin)) return ctx.issues.push({ path: `${path}.plugin`, message: 'Plugin rules reference "<plugin>.<validator>", e.g. "reading-time.length"' })
  if (r.options !== undefined && !isObj(r.options)) ctx.issues.push({ path: `${path}.options`, message: 'Plugin rule options must be an object' })
  if (ctx.pluginValidators && !ctx.pluginValidators.has(r.plugin)) {
    const known = [...ctx.pluginValidators]
    ctx.issues.push({ path: `${path}.plugin`, message: `Unknown plugin validator "${r.plugin}". Installed: ${known.length ? known.join(', ') : 'none'}` })
  }
}

function checkType(t: TypeDef, path: string, ctx: Ctx) {
  if (!isObj(t)) return ctx.issues.push({ path, message: 'Type must be an object' })
  if (typeof t.name !== 'string' || !TYPE_NAME.test(t.name)) {
    ctx.issues.push({ path: `${path}.name`, code: 'invalid_type_name', message: 'Type name must match ^[a-z][a-zA-Z0-9]{0,63}$ (camelCase, starting lowercase)', hint: nameHint(t.name, 'type') })
  }
  else if (inherited(t.name)) ctx.issues.push({ path: `${path}.name`, code: 'reserved_type_name', message: `"${t.name}" is reserved (every JavaScript object has a property of that name); choose another type name`, hint: `For example "${t.name}Item"` })
  if (BUILTIN_TYPES.some((b) => b.name === t.name) || String(t.name).startsWith('separe')) {
    ctx.issues.push({ path: `${path}.name`, code: 'reserved_type_name', message: 'Names starting with "separe" are reserved', hint: 'They belong to built-in types (assets, notes, forms); choose another name' })
  }
  if (t.type !== 'document' && t.type !== 'object') {
    ctx.issues.push({ path: `${path}.type`, message: (t.type as string) === 'taxonomy' ? 'A taxonomy is a document type with the taxonomy option: { "type": "document", "taxonomy": { "hierarchical": true } }' : 'Type kind must be "document" or "object"' })
  }
  if (t.taxonomy !== undefined) ctx.issues.push(...checkTaxonomyType(t, path)) // WS-H
  if (t.tree !== undefined) ctx.issues.push(...checkTreeType(t, path)) // 0.37 (K1): page trees
  if (t.editor !== undefined) ctx.issues.push(...checkEditorType(t, path, ctx.inverses?.get(t.name), ctx.documentTypes, extraFieldNames(t, ctx))) // 0.54 (TES-443): Notion-style pages; the article layout and its panels
  if (t.taxonomy === undefined && t.tree === undefined && t.singleton && t.type !== 'document') ctx.issues.push({ path: `${path}.singleton`, message: 'Only document types can be singletons' })
  ctx.issues.push(...checkI18nTypeDef(t, path)) // WS-C: siteScoped, singleton "perSite", i18n
  ctx.issues.push(...checkFeaturedImage(t, path)) // 0.43 (TES-413)
  ctx.issues.push(...checkPrimary(t, path)) // 0.44 (TES-424)
  ctx.issues.push(...checkCorrections(t, path)) // TES-567: options.corrections
  ctx.issues.push(...checkAiOption(t, path)) // TES-560: ai.requireHumanReview
  if ((t as { include?: unknown }).include !== undefined) checkInclude(t, path, ctx) // TES-480
  if (t.taxonomy !== undefined && t.fields === undefined) return // WS-H: extra term fields are optional
  if (!Array.isArray(t.fields)) return ctx.issues.push({ path: `${path}.fields`, message: 'fields must be an array' })
  const fieldsets = checkFieldsets(t.fieldsets, `${path}.fieldsets`, ctx)
  checkFields(t.fields, `${path}.fields`, ctx, false, fieldsets)
  ctx.issues.push(...checkTypeOptions(t, path))
  const groups = new Set((t.groups ?? []).map((g) => g.name))
  t.fields.forEach((f, i) => { if (isObj(f) && f.group !== undefined) checkGroupRef(f.group, `${path}.fields[${i}].group`, groups, ctx) })
  if (t.preview?.select) {
    for (const [k, expr] of Object.entries(t.preview.select)) checkExpr(expr, `${path}.preview.select.${k}`, ctx)
  }
  ctx.issues.push(...checkTypeMeta(t, path)) // 2026-11-22: section picker metadata on the type itself
  t.validation?.forEach((r, i) => {
    if (isObj(r) && 'plugin' in r) checkPluginRule(r, `${path}.validation[${i}]`, ctx)
    else checkExpr((r as { expr?: unknown }).expr, `${path}.validation[${i}].expr`, ctx)
  })
}

/** The top-level fields a type gets besides its own: built-in ones (tree, editor, featured image, corrections) and those of included groups. */
function extraFieldNames(t: TypeDef, ctx: Ctx): Set<string> {
  const out = new Set<string>()
  if (isTreeDef(t)) for (const n of TREE_FIELD_NAMES) out.add(n)
  if (isObj(t.editor)) for (const n of EDITOR_FIELD_NAMES) if ((t.editor as Record<string, unknown>)[n] === true) out.add(n)
  const featured = featuredImageOption(t)
  if (featured?.builtIn) out.add(featured.field)
  const corrections = correctionsOption(t)
  if (corrections) out.add(corrections.field)
  for (const e of includeEntries(t as never)) for (const f of ctx.typeDefs.get(e.type)?.fields ?? []) if (isObj(f) && typeof f.name === 'string') out.add(f.name)
  return out
}

/**
 * TES-480: `include` on a document type: reusable groups (object types) whose fields are spread into the type. Each
 * entry is a group's name or `{ type, group?, fieldset? }`; a field name may come from one place only.
 */
function checkInclude(t: TypeDef, path: string, ctx: Ctx) {
  const p = `${path}.include`
  const list = (t as { include?: unknown }).include
  const shape = 'include must be an array of reusable group names or { "type": "<object type>", "group"?: "<tab>", "fieldset"?: "<fieldset>" }'
  if (!Array.isArray(list)) return ctx.issues.push({ path: p, message: shape })
  if (t.type !== 'document') return ctx.issues.push({ path: p, message: 'include applies to document types only (a reusable group uses another group as a field)' })
  if (isTaxonomyDef(t)) return ctx.issues.push({ path: p, message: 'A taxonomy cannot include a reusable group; add the fields to the taxonomy itself' })
  const groups = new Set((t.groups ?? []).map((g) => g?.name))
  const fieldsets = new Set((Array.isArray(t.fieldsets) ? t.fieldsets : []).map((g) => g?.name))
  const own = new Map<string, string>((Array.isArray(t.fields) ? t.fields : []).filter(isObj).map((f) => [String((f as unknown as FieldDef).name), 'the type itself']))
  const builtIn = new Map<string, string>()
  if (isTreeDef(t)) for (const n of TREE_FIELD_NAMES) builtIn.set(n, 'the tree option')
  if (isObj(t.editor)) for (const n of EDITOR_FIELD_NAMES) if ((t.editor as Record<string, unknown>)[n] === true) builtIn.set(n, `editor.${n}`)
  const featured = featuredImageOption(t)
  if (featured?.builtIn) builtIn.set(featured.field, 'featuredImage')
  const corrections = correctionsOption(t) // TES-567
  if (corrections) builtIn.set(corrections.field, 'options.corrections')
  const seen = new Set<string>()
  list.forEach((e, i) => {
    const ep = `${p}[${i}]`
    if (!(typeof e === 'string' && e) && !(isObj(e) && typeof e.type === 'string' && e.type)) return ctx.issues.push({ path: ep, message: shape })
    if (isObj(e)) for (const k of Object.keys(e)) if (k !== 'type' && k !== 'group' && k !== 'fieldset') ctx.issues.push({ path: `${ep}.${k}`, message: `Unknown include key "${k}" (type, group, fieldset)` })
    const entry = includeEntries({ include: [e] })[0]
    if (seen.has(entry.type)) return ctx.issues.push({ path: ep, message: `"${entry.type}" is included twice` })
    seen.add(entry.type)
    const o = ctx.typeDefs.get(entry.type)
    if (!o || o.type !== 'object') {
      const known = [...ctx.objectTypes]
      return ctx.issues.push({ path: isObj(e) ? `${ep}.type` : ep, message: `include names "${entry.type}", which is not a reusable group (an object type) of this schema.${known.length ? ` Object types: ${known.join(', ')}` : ' Add one with { "type": "object", "fields": [...] }'}` })
    }
    if (isObj(e) && e.group !== undefined) checkGroupRef(e.group, `${ep}.group`, groups, ctx)
    if (isObj(e) && e.fieldset !== undefined && (typeof e.fieldset !== 'string' || !fieldsets.has(e.fieldset))) ctx.issues.push({ path: `${ep}.fieldset`, message: `Unknown fieldset "${String(e.fieldset)}"; declare it in "fieldsets" on the type` })
    for (const f of Array.isArray(o.fields) ? o.fields : []) {
      if (!isObj(f) || typeof f.name !== 'string') continue
      const clash = own.get(f.name) ?? builtIn.get(f.name)
      const why = clash === 'the type itself' ? 'the type already has' : clash?.startsWith('the included') ? `${clash} brings too` : `${clash} adds`
      if (clash) ctx.issues.push({ path: ep, message: `"${entry.type}" brings a field named "${f.name}", which ${why}; rename one of them, or use the group as a field (its values then nest under the field)` })
      else own.set(f.name, `the included group "${entry.type}"`)
    }
  })
}

/**
 * TES-859: a field's `group` (or an include entry's): one group name, or a list of them (as in Sanity: the field shows
 * on each of those tabs). Every name is declared in the type's `groups`, once.
 */
function checkGroupRef(g: unknown, path: string, groups: Set<string | undefined>, ctx: Ctx) {
  const list = typeof g === 'string' ? [g] : Array.isArray(g) ? g : null
  if (!list || !list.length || list.some((x) => typeof x !== 'string' || !x)) {
    return ctx.issues.push({ path, message: 'group must be the name of a group, or a list of group names: "seo" or ["content", "seo"]' })
  }
  const declared = [...groups].filter(Boolean)
  const seen = new Set<string>()
  list.forEach((name: string, i) => {
    const p = Array.isArray(g) ? `${path}[${i}]` : path
    if (seen.has(name)) ctx.issues.push({ path: p, message: `Group "${name}" is listed twice` })
    seen.add(name)
    if (!groups.has(name)) ctx.issues.push({ path: p, message: `Unknown group "${name}"; declare it in "groups" on the type${declared.length ? ` (declared: ${declared.join(', ')})` : ''}` })
  })
}

function checkExpr(expr: unknown, path: string, ctx: Ctx) {
  if (typeof expr !== 'string') return ctx.issues.push({ path, message: 'Expected a GROQ-lite expression string' })
  try { parse(expr) } catch (e) { ctx.issues.push({ path, message: `Invalid expression: ${(e as Error).message}` }) }
}

/** WS-L: fieldset declarations; returns the declared names (undefined when none are declared). */
function checkFieldsets(list: unknown, path: string, ctx: Ctx): Set<string> | undefined {
  if (list === undefined) return undefined
  const names = new Set<string>()
  if (!Array.isArray(list)) { ctx.issues.push({ path, message: 'fieldsets must be an array of { name, title, description?, collapsible?, collapsed?, columns? }' }); return names }
  list.forEach((fs: Fieldset, i) => {
    const p = `${path}[${i}]`
    if (!isObj(fs)) return ctx.issues.push({ path: p, message: 'A fieldset is { name, title, … }' })
    for (const k of Object.keys(fs)) if (!FIELDSET_KEYS.has(k)) ctx.issues.push({ path: `${p}.${k}`, message: `Unknown fieldset key "${k}"` })
    if (typeof fs.name !== 'string' || !FIELD_NAME.test(fs.name)) ctx.issues.push({ path: `${p}.name`, message: 'Fieldset name must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$' })
    else if (names.has(fs.name)) ctx.issues.push({ path: `${p}.name`, message: `Duplicate fieldset "${fs.name}"` })
    else names.add(fs.name)
    if (typeof fs.title !== 'string') ctx.issues.push({ path: `${p}.title`, message: 'Fieldset title is required' })
    for (const k of ['collapsible', 'collapsed'] as const) if (fs[k] !== undefined && typeof fs[k] !== 'boolean') ctx.issues.push({ path: `${p}.${k}`, message: `${k} must be true or false` })
    if (fs.columns !== undefined && (typeof fs.columns !== 'number' || !Number.isInteger(fs.columns) || fs.columns < 1 || fs.columns > 4)) ctx.issues.push({ path: `${p}.columns`, message: 'columns must be 1–4' })
  })
  return names
}

function checkFields(fields: unknown, path: string, ctx: Ctx, inLocalized: boolean, fieldsets?: Set<string>) {
  if (!Array.isArray(fields)) return ctx.issues.push({ path, message: 'fields must be an array' })
  const seen = new Set<string>()
  const names = new Set(fields.filter(isObj).map((f) => (f as unknown as FieldDef).name))
  ;(fields as FieldDef[]).forEach((f, i) => {
    const p = `${path}[${i}]`
    if (!isObj(f)) return ctx.issues.push({ path: p, message: 'Field must be an object' })
    if (typeof f.name !== 'string' || !FIELD_NAME.test(f.name)) {
      ctx.issues.push({ path: `${p}.name`, code: 'invalid_field_name', message: 'Field name must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$ (no leading underscore)', hint: nameHint(f.name, 'field') })
    } else if (inherited(f.name)) ctx.issues.push({ path: `${p}.name`, code: 'reserved_field_name', message: `"${f.name}" is reserved (every JavaScript object has a property of that name); choose another field name`, hint: `For example "${f.name}Value"` })
    else if (seen.has(f.name)) ctx.issues.push({ path: `${p}.name`, code: 'duplicate_field_name', message: `Duplicate field name "${f.name}"`, hint: `Field names are unique within a type or object: rename one of the two "${f.name}" fields, or remove the copy` })
    seen.add(f.name)
    checkField(f, p, ctx, inLocalized, false)
    checkLayoutKeys(f, p, ctx, names, fieldsets)
  })
}

/** WS-L: width, fieldset, placeholder and the conditional keys of a field. */
function checkLayoutKeys(f: FieldDef, p: string, ctx: Ctx, siblings: Set<string>, fieldsets?: Set<string>) {
  if (f.width !== undefined && !(FIELD_WIDTHS as readonly string[]).includes(f.width)) ctx.issues.push({ path: `${p}.width`, message: `width must be one of: ${FIELD_WIDTHS.join(', ')}` })
  if (f.fieldset !== undefined) {
    if (typeof f.fieldset !== 'string') ctx.issues.push({ path: `${p}.fieldset`, message: 'fieldset must be the name of a fieldset' })
    else if (!fieldsets?.has(f.fieldset)) ctx.issues.push({ path: `${p}.fieldset`, message: `Unknown fieldset "${f.fieldset}"${fieldsets?.size ? ` (declared: ${[...fieldsets].join(', ')})` : '; declare it in "fieldsets" on the type or object'}` })
  }
  if (f.placeholder !== undefined && typeof f.placeholder !== 'string') ctx.issues.push({ path: `${p}.placeholder`, message: 'placeholder must be a string' })
  if ((f as { defaultValue?: unknown }).defaultValue !== undefined) ctx.issues.push({ path: `${p}.defaultValue`, message: 'defaultValue is not a field key; the value of a new document\'s field is initialValue' })
  for (const [key, message] of Object.entries(REMOVED_CONDITION_KEYS)) {
    if ((f as unknown as Record<string, unknown>)[key] !== undefined) ctx.issues.push({ path: `${p}.${key}`, message })
  }
  // TES-517 C8: hidden, readOnly and validation.required are true / false or a condition on sibling fields.
  const v = f.validation
  const rules = (v == null ? [] : Array.isArray(v) ? v : [v]).map((r, i) => [Array.isArray(v) ? `validation[${i}].required` : 'validation.required', isObj(r) ? (r as Rule).required : undefined] as const)
  for (const [key, flag] of [['hidden', f.hidden], ['readOnly', f.readOnly], ...rules] as const) {
    const issues = checkFlag(flag, `${p}.${key}`)
    ctx.issues.push(...issues)
    if (issues.length || !isCondition(flag)) continue
    for (const ref of conditionFields(flag)) {
      if (ref.startsWith('/') || ref.startsWith('^.')) continue // resolved against the document / parent at runtime
      const head = ref.split('.')[0]
      if (head === f.name) ctx.issues.push({ path: `${p}.${key}`, message: `A field's ${key} condition cannot depend on the field itself` })
      else if (!siblings.has(head)) ctx.issues.push({ path: `${p}.${key}`, message: `Unknown field "${head}" in the ${key} condition; use a sibling field name, "^.name" for the parent object or "/path" from the document root` })
    }
  }
}

function checkField(f: FieldDef | MemberDef, p: string, ctx: Ctx, inLocalized: boolean, member: boolean) {
  if (typeof f.type !== 'string') return ctx.issues.push({ path: `${p}.type`, message: 'Field type is required' })
  const def = fieldTypeIn(f.type, (n) => ctx.objectTypes.has(n)) // a schema object type wins over a field type
  if (!def && !ctx.objectTypes.has(f.type)) {
    const isDoc = ctx.documentTypes.has(f.type)
    const hint = isDoc ? ` "${f.type}" is a document type: use { "type": "reference", "to": [{ "type": "${f.type}" }] }${ctx.taxonomies.has(f.type) ? ' (an array of them for several terms)' : ''}` : ''
    // TES-686: a code and a hint: the reference for a document type, the closest field type for a near miss ("strng").
    const close = isDoc ? undefined : closestName(f.type, [...fieldTypeNames(), ...ctx.objectTypes])
    ctx.issues.push({
      path: `${p}.type`, code: 'unknown_field_type', message: `Unknown field type "${f.type}". Use one of: ${fieldTypeNames().join(', ')} or an object type name.${hint}`,
      hint: isDoc ? `Use { "type": "reference", "to": [{ "type": "${f.type}" }] }` : `${close ? `Did you mean "${close}"? ` : ''}get_schema { format: "field-types" } (GET /v1/field-types) describes every field type`,
    })
  }
  if (f.localized && inLocalized) ctx.issues.push({ path: `${p}.localized`, message: 'Cannot nest localized fields inside a localized field' })
  ctx.issues.push(...checkInversePlace(f, p)) // TES-482
  ctx.issues.push(...checkComputedPlace(f, p, member)) // TES-482 (N2)
  ctx.issues.push(...checkTranslateOption(f as { options?: Record<string, unknown>; translatable?: unknown }, p)) // WS-K 0.5 (TES-247); TES-532: translatable
  ctx.issues.push(...checkSearchOption(f, p)) // TES-432: options.search
  const loc = inLocalized || !!f.localized
  if (def?.checkDef) {
    const mctx: MetaCtx = {
      path: p, member, documentTypes: ctx.documentTypes, objectTypes: ctx.objectTypes, taxonomies: ctx.taxonomies, typeDefs: ctx.typeDefs,
      checkFields: (fields, path, fieldsets) => { checkFields(fields, path, ctx, loc, fieldsets ?? checkFieldsets(f.fieldsets, `${p}.fieldsets`, ctx)) },
      checkMember: (m, path) => checkField(m, path, ctx, loc, true),
    }
    try { ctx.issues.push(...def.checkDef(f, mctx)) } catch (e) { ctx.issues.push({ path: p, message: `Field type "${f.type}" could not check this definition: ${(e as Error).message}` }) }
  }
  const v = f.validation
  const rules = v == null ? [] : Array.isArray(v) ? v : [v]
  rules.forEach((r, i) => {
    const rp = Array.isArray(v) ? `${p}.validation[${i}]` : `${p}.validation`
    // TES-876: what to send instead. A Sanity rule function (Rule => Rule.required()) arrives as a string or is lost in JSON.
    if (!isObj(r)) return ctx.issues.push({ path: rp, code: 'invalid_rule', message: 'Rule must be an object', hint: RULE_HINT })
    if ('expr' in r) return checkExpr(r.expr, `${rp}.expr`, ctx)
    if ('plugin' in r) return checkPluginRule(r, rp, ctx)
    for (const k of Object.keys(r)) if (!RULE_KEYS.has(k)) ctx.issues.push({ path: `${rp}.${k}`, code: 'unknown_rule', message: `Unknown rule "${k}"`, hint: `Rule keys: ${[...RULE_KEYS].join(', ')}; or { "expr": "<GROQ-lite on @>", "message": "…" }` })
    if ('regex' in r && typeof r.regex === 'string') {
      try { new RegExp(r.regex) } catch { ctx.issues.push({ path: `${rp}.regex`, message: 'Invalid regular expression' }) }
    }
  })
}

export function normalizeSchema(def: SchemaDefinition): SchemaDefinition {
  return { types: def.types.map((t) => ({ ...t, fields: t.fields ?? [] })) }
}
