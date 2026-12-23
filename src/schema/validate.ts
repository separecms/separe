// Document validation (internal/ARCHITECTURE.md §5). Pure: all lookups go through ValidationContext.
import { templateSample, ME as ME_TOKEN, PARENT as PARENT_TOKEN } from '../content/templates.ts' // TES-482 (N1)
import type { FieldDef, MemberDef, Rule, CustomRule, PluginRule, TypeDef, ValidationIssue, ValidationResult } from './types.ts'
import { publishDates } from './dates.ts' // 0.29
import { SchemaIndex, memberTypeName, primitiveJsType, ASSET_TYPES } from './builtins.ts'
import { parse, evaluateIn, viewFromDocs } from '../query/index.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { termHierarchyIssues, treeIssues, isLeafTerm, type TermsLookup } from '../taxonomy/validate.ts'
import { VISIBILITY_KEYS } from './pagebuilder.ts'
import { isDocI18n, validateSystemFields, type I18nValidationContext } from './i18n.ts' // WS-C
import { fieldTypeIn, getFieldType, type FieldIssue, type FieldTypeDef, type ValueCtx } from './fields/index.ts' // WS-L
import { flagOn, isCondition, type ConditionScope } from './fields/shared/conditions.ts'
import { formatBytes, parseDate, uploadHint } from './fields/shared/values.ts'
import { resolveImageAlt, assetAlt } from '../query/image-alt.ts' // OO + QQ: the one alt text resolver
import { primaryIssues } from './primary.ts' // 0.44 (TES-424)
import { extraPropertyIssues } from '../editor/properties.ts' // 0.54 (TES-449)
import { isPrivateField } from './private-fields.ts'
import type { AltTextPolicy } from '../media/settings.ts' // QQ
import { safeRegexTest, REGEX_TIMEOUT_HINT } from '../lib/safe-regex.ts' // TES-463

export interface ValidationContext extends Omit<I18nValidationContext, 'locales' | 'defaultLocale'> {
  locales: string[]
  defaultLocale: string
  /** Resolve a referenced id (published or draft) to its type and mime type. */
  lookup(id: string): { _type: string; mimeType?: string; size?: number; /** audio-field: file assets */ duration?: number; /** OO: image assets */ altText?: string; altTextI18n?: Record<string, string>; /** TES-982: a private file of the media library */ privateFile?: boolean } | undefined
  /** True when no other document of `type` has `value` at `path` (`self` lets the store scope by _lang/_sites). */
  isUnique(type: string, path: string, value: unknown, selfBaseId: string, self?: Obj): boolean
  /** Publishing: stricter reference checks. */
  forPublish?: boolean
  /**
   * TES-566: every reference must resolve, weak ones too (a form submission: a weak reference keeps the submission from
   * blocking deletes later, but on submit the id must name a document the submitter may read). Without a draft hint.
   */
  strictReferences?: boolean
  /** WS-A plugins: runs a `{ plugin: "<name>.<fn>" }` rule. Unset = no plugin runtime (rules report plugin_unavailable). */
  runPluginRule?(rule: PluginRule, value: unknown, info: PluginRuleInfo): PluginRuleIssue[]
  /** WS-H: terms of a taxonomy (base ids) in the perspective being validated, for cycle/depth/leafOnly checks; 0.37: also the pages of a tree type. */
  terms?: TermsLookup
  /** WS-L: project membership of a user id (`user` fields). Unset = membership is not checked. */
  member?(id: string): { role: string } | undefined
  /** QQ: settings.media.altText (unset = images without alt text are not reported, except a required `alt` field). */
  altText?: AltTextPolicy
  /** Fallback chains of the project's locales (alt text inheritance follows them, like separe::imageAlt). */
  fallbacks?: Record<string, string[]>
  /** TES-482: does document `id` hold a block with this `_key`? Undefined when the document is not there. Unset = block links are not checked. */
  blockExists?(id: string, key: string): boolean | undefined
  /** TES-522: a saved view of the dataset by id (linked views); unset: not checked. */
  savedView?(id: string): { type: string; personal: boolean } | undefined
  /** TES-482 (N4): the synced blocks' originals in document `id` (current version); unset: cycles are not checked. */
  syncedRefs?(id: string): string[] | undefined
  /** TES-482 (N3): may this person be mentioned in `doc` (the document being validated)? Unset: not checked. */
  mentionable?(userId: string, doc: Obj): 'ok' | 'missing' | 'no_access' | undefined
  /** TES-514: collect only issues with these codes (the data integrity check); the issue limit then counts them alone. */
  onlyCodes?: ReadonlySet<string>
  /** TES-514: the most issues collected per document (default 100). */
  maxIssues?: number
  /** TES-709: `unknown_field` issues carry the field names of their level (`expected`), for the refusal of agent writes. */
  expectedFields?: boolean
}

/** WS-A plugins: what a plugin validator sees besides the value. */
export interface PluginRuleInfo { path: string; parent: unknown; document: Obj; forPublish: boolean; field: FieldDef | MemberDef | null }
export interface PluginRuleIssue { message: string; level: 'error' | 'warning'; code?: string; path?: string }

const MAX_ISSUES = 100
const SYSTEM_KEYS = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_key', '_originalId', '_weak', ...VISIBILITY_KEYS,
  '_sites', '_lang', '_translationOf', '_syncUnlinked', // WS-G visibility keys; WS-C system fields, validated by validateSystemFields; TES-247 sync opt-outs
  '_submission', // WS-I: form submission metadata
  '_visibility', // TES-455: per-document visibility (the write pipeline checks it)
  '_inheritedVisibility', // TES-477: what a page inherits from its parent pages (server-managed)
  '_template', '_templateDescription', // TES-482 (N1): templates (the write pipeline checks them)
  '_ai']) // TES-560: AI provenance (server-managed)

const MESSAGES: Record<string, string> = {
  required: 'Required',
  type_mismatch: 'Wrong value type',
  not_in_list: 'Value is not one of the allowed options',
  integer: 'Must be an integer',
  invalid_date: 'Invalid date',
  invalid_url: 'Invalid URL',
  invalid_email: 'Invalid email address',
  unique: 'Value must be unique',
  reference_type: 'Reference points to a document of the wrong type',
  reference_missing: 'Referenced document does not exist',
  reference_draft_id: 'References must point at published ids, never "drafts." ids',
  asset_missing: 'Asset does not exist',
  asset_type: 'Asset has a disallowed file type',
  asset_private: 'This file is private: the website does not show it',
  unknown_member_type: 'Array item has a type that is not allowed here',
  duplicate_key: 'Duplicate _key in array',
  unknown_locale: 'Unknown locale',
  unknown_field: 'Field is not defined in the schema (data is kept)',
  missing_translation: 'Missing translation',
  localization_shape: 'Value shape does not match the localized setting; it will be normalized on next write',
  deprecated_field: 'Field is deprecated',
  visibility_window: 'Visible-until must be later than visible-from',
  // WS-L field types
  choice_not_allowed: 'Value is not one of the choices',
  step: 'Value is not on the step grid',
  invalid_time: 'Invalid time',
  invalid_link: 'Invalid link',
  link_kind_not_allowed: 'This kind of link is not allowed here',
  invalid_embed: 'Invalid embed',
  embed_provider_not_allowed: 'Embeds from this provider are not allowed here',
  invalid_geopoint: 'Invalid location',
  invalid_geometry: 'Invalid map shape', // TES-385
  invalid_hotspot_crop: 'Invalid focal point or crop', // TES-685: an image's or a gallery image's hotspot and crop
  outside_bounds: 'Outside the map area of this field', // TES-385
  invalid_color: 'Invalid colour',
  layout_min: 'Too few items of this layout',
  layout_max: 'Too many items of this layout',
  user_missing: 'User is not a member of this project',
  user_role_not_allowed: 'User does not have an allowed role',
  mention_no_access: 'This person cannot read the document, so they are not notified', // TES-482 (N3)
  duplicate_reference: 'The same document is listed twice', // 0.44 (TES-423): arrays of references, unless unique: false
  empty_item: 'Pick a document or remove this row', // 0.44 (TES-423): a reference item without _ref
  block_missing: 'The linked block is not in the target document (the link opens the document)', // TES-482
  primary_not_in_list: 'The primary item must be one of the items of its list', // 0.44 (TES-424)
  field_type_error: 'Field type failed to validate',
}

class Collector {
  errors: ValidationIssue[] = []
  warnings: ValidationIssue[] = []
  /** WS-G: > 0 while validating inside a hidden array item; errors there are reported as warnings. */
  downgrade = 0
  /** TES-514: see ValidationContext.onlyCodes and maxIssues. */
  only?: ReadonlySet<string>
  max = MAX_ISSUES
  /** TES-514: an issue was dropped because the limit was reached. */
  truncated = false
  constructor(ctx?: { onlyCodes?: ReadonlySet<string>; maxIssues?: number }) {
    this.only = ctx?.onlyCodes
    if (ctx?.maxIssues) this.max = ctx.maxIssues
  }
  add(i: Omit<ValidationIssue, 'message'> & { message?: string }) {
    if (this.only && !this.only.has(i.code)) return
    if (this.errors.length + this.warnings.length >= this.max) { this.truncated = true; return }
    const issue: ValidationIssue = { ...i, message: i.message ?? MESSAGES[i.code] ?? i.code }
    if (this.downgrade > 0 && issue.level === 'error') {
      issue.level = 'warning'
      issue.downgraded = true
      issue.message += ' (in a hidden item, so it does not block publishing)'
    }
    ;(issue.level === 'error' ? this.errors : this.warnings).push(issue)
  }
}

interface Path { p: string; k: string }
const child = (path: Path, name: string): Path => ({ p: path.p ? `${path.p}.${name}` : name, k: path.k ? `${path.k}.${name}` : name })
const item = (path: Path, i: number, key?: string): Path => ({ p: `${path.p}[${i}]`, k: key ? `${path.k}[_key=="${key}"]` : `${path.k}[${i}]` })

function rulesOf(def: { validation?: FieldDef['validation'] }): { rules: Rule[]; custom: CustomRule[]; plugin: PluginRule[] } {
  const v = def.validation
  const list = v == null ? [] : Array.isArray(v) ? v : [v]
  const rules: Rule[] = []
  const custom: CustomRule[] = []
  const plugin: PluginRule[] = []
  for (const r of list) {
    if ('expr' in r && typeof r.expr === 'string') custom.push(r as CustomRule)
    else if ('plugin' in r && typeof r.plugin === 'string') plugin.push(r as PluginRule)
    else rules.push(r as Rule)
  }
  return { rules, custom, plugin }
}

const isEmpty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0)
/** An object as a comparable string: keys sorted, `_key` left out (duplicate items, `unique: true`). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (isObj(v)) return `{${Object.keys(v).filter((k) => k !== '_key').sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
/** WS-G (TES-179): the item-count minimum of a list field type (field-level `min`), or 0. */
function itemCountMin(f: FieldDef | MemberDef): number {
  const o = f as unknown as Record<string, unknown>
  const opts = (o.options ?? {}) as Record<string, unknown>
  // A multiple `user` field keeps its field-level `min`; arrays use validation rules ({ min }), like Sanity's Rule.min().
  if (o.type === 'user' && (o.multiple === true || opts.multiple === true)) { const n = o.min ?? opts.min; return typeof n === 'number' && n > 0 ? n : 0 }
  return 0
}

export function validateDocument(doc: Obj, schema: SchemaIndex, ctx: ValidationContext): ValidationResult {
  // TES-482 (N1): a template's placeholders are valid values, whoever validates it (the write, a dry run, the
  // background pass): dates hold today, "@me" and "$parent" stay and count as filled in (a required field is satisfied),
  // and the checks that would look them up (a member, a referenced document) say nothing about them.
  if (doc._template === true) {
    const r = validateOne(templateSample(doc as never, schema.get(String(doc._type)), schema, ME_TOKEN, 'UTC', PARENT_TOKEN), schema, { ...ctx, member: (id) => (id === ME_TOKEN ? null as never : ctx.member?.(id)) })
    const placeholder = (i: ValidationIssue) => i.received === PARENT_TOKEN || i.received === ME_TOKEN
    const errors = r.errors.filter((i) => !placeholder(i))
    return { ...r, errors, warnings: r.warnings.filter((i) => !placeholder(i)), valid: errors.length === 0 }
  }
  return validateOne(doc, schema, ctx)
}

function validateOne(doc: Obj, schema: SchemaIndex, ctx: ValidationContext): ValidationResult {
  const c = new Collector(ctx)
  const typeName = doc._type as string
  const type = schema.get(typeName)
  if (!type) {
    c.add({ path: '_type', keyedPath: '_type', code: 'type_mismatch', level: 'error', message: `Unknown document type "${typeName}"`,
      hint: 'List the document types with GET /v1/projects/<project>/schema (MCP get_schema)' })
    return result(c)
  }
  if (ASSET_TYPES.has(typeName)) return result(c) // asset docs are server-managed
  const baseId = String(doc._id ?? '').replace(/^drafts\./, '')
  const v = new Validator(schema, ctx, c, doc, typeName, baseId)
  // 0.44 (TES-421): a document-level i18n type is written in one language, so `localized` has no effect inside it (its
  // fields, and object types such as the SEO plugin's `seo`, hold one value): validated as if inside a localized field.
  v.fields(draftFields(type, doc), doc, { p: '', k: '' }, isDocI18n(type))
  for (const p of primaryIssues(type, doc)) { // 0.44 (TES-424)
    c.add({ path: p.field, keyedPath: p.field, code: 'primary_not_in_list', level: 'error', received: p.ref,
      message: `The primary item "${p.ref}" is not one of the items of ${p.array}`,
      hint: p.items.length ? `Set ${p.field} to one of ${p.items.map((x) => JSON.stringify(x)).join(', ')}, or add "${p.ref}" to ${p.array}` : `Add "${p.ref}" to ${p.array}, or unset ${p.field}` })
  }
  for (const i of extraPropertyIssues(type, doc, (id) => ctx.lookup(id))) c.add(i) // 0.54 (TES-449): a note's own properties; TES-482: relation targets
  for (const rule of type.validation ?? []) {
    if (isPluginRule(rule)) v.plugin(rule, doc, { p: '', k: '' }, null, null)
    else v.custom(rule, doc, { p: '', k: '' }, [])
  }
  if (type.taxonomy) for (const i of termHierarchyIssues(doc, type, baseId, ctx.terms)) c.add(i) // WS-H
  else if (type.tree) for (const i of treeIssues(doc, type, baseId, ctx.terms, ctx.defaultLocale)) c.add(i) // 0.37 (K1): page trees
  validateSystemFields(doc, type, ctx, (i) => c.add(i)) // WS-C
  // QQ: settings.media.altText. Not for a private document (a handbook page, a task, a note): no website shows its
  // images, so the project's rule for websites does not apply. A required `alt` field of the schema still does.
  if (onWebsite(type, doc)) v.altPolicy(doc)
  return result(c)
}

/** A website can show the document: it is not a private one. */
const onWebsite = (type: TypeDef | undefined, doc: Obj): boolean => !(doc._visibility === 'private' || doc._inheritedVisibility === 'private' || (type?.visibility === 'private' && doc._visibility !== 'public'))

/**
 * 0.29: a draft may leave the type's published date field (options.dates.published) empty even when it is required,
 * also when checked for publishing: the publish action fills it before the published document is validated.
 */
function draftFields(type: TypeDef, doc: Obj): FieldDef[] {
  const published = publishDates(type).published
  if (!published || !String(doc._id ?? '').startsWith('drafts.')) return type.fields
  const v = doc[published.name]
  if (v !== undefined && v !== null && v !== '') return type.fields
  const list = published.validation == null ? [] : Array.isArray(published.validation) ? published.validation : [published.validation]
  const relaxed = { ...published, validation: list.map((r) => ('required' in r ? { ...r, required: false } : r)) } as FieldDef
  return type.fields.map((f) => (f === published ? relaxed : f))
}

function result(c: Collector): ValidationResult {
  return { valid: c.errors.length === 0, errors: c.errors, warnings: c.warnings, ...(c.truncated ? { truncated: true } : {}) }
}

class Validator {
  schema: SchemaIndex
  ctx: ValidationContext
  c: Collector
  doc: Obj
  docType: string
  baseId: string
  /** WS-L: objects being validated, outermost first (the scope of field conditions). */
  stack: Obj[] = []
  constructor(schema: SchemaIndex, ctx: ValidationContext, c: Collector, doc: Obj, docType: string, baseId: string) {
    this.schema = schema
    this.ctx = ctx
    this.c = c
    this.doc = doc
    this.docType = docType
    this.baseId = baseId
  }

  fields(defs: FieldDef[], value: Obj, path: Path, inLocalized: boolean, extraKeys?: Set<string>) {
    const known = new Set(defs.map((f) => f.name))
    this.stack.push(value)
    try {
      for (const f of defs) this.field(f, value[f.name], child(path, f.name), inLocalized, value)
    } finally { this.stack.pop() }
    let expected: string[] | undefined
    for (const key of Object.keys(value)) {
      if (known.has(key) || SYSTEM_KEYS.has(key) || extraKeys?.has(key)) continue
      const p = child(path, key)
      if (this.ctx.expectedFields) expected ??= [...known, ...(extraKeys ?? [])].filter((k) => !k.startsWith('_'))
      this.c.add({ path: p.p, keyedPath: p.k, code: 'unknown_field', level: 'warning', ...(expected ? { expected } : {}) })
    }
  }

  /** WS-L: scope for the `hidden` and `required` conditions of the fields of the innermost object. */
  conditionScope(path: Path): ConditionScope {
    const loc = this.ctx.locales
    return {
      parents: [...this.stack].reverse(), root: this.doc,
      read: (v) => (isLocaleMap(v, loc) ? (v as Obj)[this.ctx.defaultLocale] : v),
      // TES-463: `matches` runs with a time limit; a timeout is an error at the field (the condition counts as false).
      match: (pattern, value) => {
        const r = safeRegexTest(pattern, value)
        if (r === 'timeout') this.regexTimeout(path, pattern, 'condition')
        return r === true
      },
    }
  }

  /** TES-463: a developer pattern took too long on this value. */
  regexTimeout(path: Path, pattern: string, where: 'rule' | 'condition') {
    this.c.add({ path: path.p, keyedPath: path.k, code: 'regex_timeout', level: 'error', hint: REGEX_TIMEOUT_HINT,
      message: `The ${where === 'rule' ? 'regex rule' : 'condition pattern'} /${pattern.slice(0, 100)}/ took too long on this value` })
  }

  field(f: FieldDef, value: unknown, path: Path, inLocalized: boolean, parent: Obj) {
    // WS-L, TES-517 C8: a field hidden by its condition is not validated at all (its value is kept); `hidden: true` is
    // only a Studio setting, and the field is still validated.
    if (isCondition(f.hidden) && flagOn(f.hidden, this.conditionScope(path))) return
    f = resolveRequired(f, () => this.conditionScope(path))
    if (this.typeDef(f.type)?.noValue) return
    if (f.deprecated && value != null) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'deprecated_field', level: 'warning', message: `Deprecated: ${f.deprecated.reason}` })
    }
    if (f.localized && !inLocalized) return this.localized(f, value, path, parent)
    // Lenient read: a non-localized primitive field holding a locale map.
    if (!f.localized && isLocaleMap(value, this.ctx.locales) && primitiveJsType(f.type)) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'localization_shape', level: 'warning' })
      value = (value as Obj)[this.ctx.defaultLocale]
    }
    this.value(f, value, path, inLocalized, parent)
  }

  /**
   * TES-439: does a site of the document serve `loc`? A document on sites that all restrict their languages expects
   * translations only in theirs (like the translation status matrix); without sites, or with one site that serves every
   * language, every project language counts.
   */
  #served?: Set<string> | null
  serves(loc: string): boolean {
    if (this.#served === undefined) {
      const sites = Array.isArray(this.doc._sites) ? (this.doc._sites as unknown[]).filter((x): x is string => typeof x === 'string') : []
      const per = this.ctx.siteLocales ?? {}
      this.#served = sites.length && sites.every((x) => per[x]?.length) ? new Set(sites.flatMap((x) => per[x])) : null
    }
    return !this.#served || this.#served.has(loc)
  }

  localized(f: FieldDef, value: unknown, path: Path, parent: Obj) {
    const { rules } = rulesOf(f)
    const required = rules.some((r) => r.required === true && (r.level ?? 'error') === 'error')
    // A locale map is any object for primitive fields, or an object whose keys are all locales otherwise.
    let map: Obj
    if (value == null) map = {}
    else if (isObj(value) && (primitiveJsType(f.type) || Object.keys(value).length === 0 || isLocaleMap(value, this.ctx.locales))) map = value
    else {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'localization_shape', level: 'warning' })
      map = { [this.ctx.defaultLocale]: value }
    }
    for (const key of Object.keys(map)) {
      if (key === '_type') continue
      if (!this.ctx.locales.includes(key)) {
        const p = child(path, key)
        this.c.add({ path: p.p, keyedPath: p.k, code: 'unknown_locale', level: 'error', message: `Unknown locale "${key}"`,
          hint: `Project locales: ${this.ctx.locales.join(', ')}` })
      }
    }
    const hasAny = Object.values(map).some((v) => !isEmpty(v))
    for (const loc of this.ctx.locales) {
      const p = child(path, loc)
      const v = map[loc]
      if (isEmpty(v)) {
        if (loc === this.ctx.defaultLocale && required && !this.inheritsAlt(f, parent, loc)) {
          this.c.add({ path: p.p, keyedPath: p.k, code: 'required', level: 'error', hint: `${f.name} is required in the default locale (${loc})` })
        } else if (hasAny && loc !== this.ctx.defaultLocale && this.serves(loc)) {
          this.c.add({ path: p.p, keyedPath: p.k, code: 'missing_translation', level: 'warning', message: `Missing ${loc} translation` })
        }
        continue
      }
      // Required already handled above; validate the rest of the rules per locale.
      this.value({ ...f, validation: [...rules.map((r) => ({ ...r, required: false })), ...rulesOf(f).plugin] }, v, p, true, parent)
    }
  }

  value(f: FieldDef | MemberDef, value: unknown, path: Path, inLocalized: boolean, parent: Obj) {
    const { rules, custom, plugin } = rulesOf(f)
    const def = this.typeDef(f.type)
    if (isEmpty(value) || (value != null && def?.isEmpty?.(value))) {
      let required = false
      // OO: an image's empty `alt` inherits the asset's alt text (the library default), so a required alt is met by it.
      // QQ: a required alt that is still missing is the one alt issue of that image (alt_text_missing, also what the
      // settings.media.altText policy reports), so the policy does not report the image a second time.
      const inherited = this.inheritsAlt(f, parent)
      const imageAltField = this.isImageAlt(f, parent)
      for (const r of rules) {
        if (r.required === true && !inherited) {
          required = true
          if (imageAltField) {
            const image = path.p.replace(/\.alt$/, '')
            if (!this.altReported.has(image)) {
              this.altReported.add(image)
              this.c.add({ ...altIssue(this.altLocale(path.p), this.ctx, r.level ?? 'error'), path: path.p, keyedPath: path.k, ...(r.message ? { message: r.message } : {}) })
            }
            continue
          }
          this.c.add({ path: path.p, keyedPath: path.k, code: 'required', level: r.level ?? 'error', message: r.message,
            hint: `${'name' in f && f.name ? f.name : f.type} is a required ${f.type} field` })
        }
      }
      // WS-G (TES-179): an item count `min` (a multiple `user` field) also applies to an
      // empty or missing list: "at least 2 rows" never accepts none. Generic `validation.min` rules keep applying to
      // non-empty values only, like string lengths. One issue per field: `required` wins when both apply.
      const countMin = itemCountMin(f)
      if (!required && countMin && (value == null || Array.isArray(value))) {
        this.c.add({ path: path.p, keyedPath: path.k, code: 'min', level: 'error', message: `Add at least ${countMin} item${countMin === 1 ? '' : 's'}`,
          hint: `${'name' in f && f.name ? f.name : f.type} has min: ${countMin}; set min to 0 (or remove it) to allow an empty list` })
      }
      // Plugin validators also see empty values (e.g. "add a meta description" warnings).
      // 0.44 (TES-423): an empty reference ({ _type: "reference" } without _ref) stops here too: no shape error after `required`.
      if (value == null || Array.isArray(value) || value === '' || f.type === 'reference') { for (const rule of plugin) this.plugin(rule, value, path, parent, f); return }
    }
    const ok = this.shape(f, value, path, inLocalized, rules, parent)
    if (!ok) return
    this.constraints(f, value, path, rules)
    for (const rule of custom) this.custom(rule, value, path, [parent, this.doc])
    for (const rule of plugin) this.plugin(rule, value, path, parent, f)
  }

  /** OO: `f` is the `alt` sub-field of an image value (an object with an asset reference). */
  isImageAlt(f: FieldDef | MemberDef, parent: Obj | undefined): boolean {
    return 'name' in f && f.name === 'alt' && isObj(parent) && isObj(parent.asset)
  }

  /**
   * OO: true when `f` is the `alt` sub-field of an image whose asset has alt text for `locale` (the document's
   * language by default, with its fallbacks) or a default alt text. The field stays empty and inherits it
   * (separe::imageAlt; one resolver, src/query/image-alt.ts).
   */
  inheritsAlt(f: FieldDef | MemberDef, parent: Obj | undefined, locale?: string): boolean {
    if (!this.isImageAlt(f, parent)) return false
    const ref = ((parent as Obj).asset as Obj)._ref
    const asset = typeof ref === 'string' ? this.ctx.lookup(ref) : undefined
    if (!asset || asset._type !== 'separe.imageAsset') return false
    const lang = locale ?? (typeof this.doc._lang === 'string' ? this.doc._lang : undefined)
    return assetAlt(asset as Obj, lang, { defaultLocale: this.ctx.defaultLocale, fallbacks: this.ctx.fallbacks }) !== null
  }

  /** QQ: image paths already reported as alt_text_missing (by a required `alt` field). */
  altReported = new Set<string>()

  /** The language an image at `path` is shown in: a locale key in the path (field-level i18n), else the document's. */
  altLocale(path: string): string {
    const seg = path.split(/[.[\]]/).filter(Boolean).reverse().find((x) => this.ctx.locales.includes(x))
    return seg ?? (typeof this.doc._lang === 'string' ? this.doc._lang : this.ctx.defaultLocale)
  }

  /**
   * QQ: settings.media.altText. Every image in the document (fields, arrays, Portable Text) without alt text, its own
   * or inherited from the asset (resolveImageAlt, the same resolver as separe::imageAlt), is alt_text_missing: a
   * warning for "warn", for "required" an error when validated as published (a warning on drafts). Images a required
   * `alt` field already reported are skipped: one issue per image.
   */
  altPolicy(doc: Obj) {
    const policy = this.ctx.altText
    if (!policy || policy === 'optional') return
    const level = policy === 'required' && (this.ctx.forPublish || !String(doc._id ?? '').startsWith('drafts.')) ? 'error' : 'warning'
    const env = { defaultLocale: this.ctx.defaultLocale, fallbacks: this.ctx.fallbacks }
    const lookup = (id: string) => this.ctx.lookup(id) as Obj | undefined
    let found = 0
    const walk = (v: unknown, p: Path, depth: number) => {
      if (depth > 24 || found >= 50 || !v || typeof v !== 'object') return
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, item(p, i, isObj(x) && typeof x._key === 'string' ? x._key : undefined), depth + 1)); return }
      const o = v as Obj
      const ref = isObj(o.asset) ? (o.asset as Obj)._ref : undefined
      if (typeof ref === 'string' && /^(private-)?image-/.test(ref) && !/-svg$/.test(ref)) {
        if (!this.altReported.has(p.p) && !resolveImageAlt(o, this.altLocale(p.p), env, lookup)) {
          this.altReported.add(p.p); found++
          this.c.add({ ...altIssue(this.altLocale(p.p), this.ctx, level), path: p.p, keyedPath: p.k })
        }
        return
      }
      // TES-386: a video's poster is a still of the video; the video's own alt describes it.
      // audio-field: an audio's cover is artwork; the audio's own title describes it.
      for (const [k, x] of Object.entries(o)) if (!k.startsWith('_') && k !== 'asset' && !(k === 'poster' && o._type === 'video') && !(k === 'cover' && o._type === 'audio')) walk(x, child(p, k), depth + 1)
    }
    walk(doc, { p: '', k: '' }, 0)
  }

  mismatch(path: Path, expected: string, value: unknown) {
    this.c.add({ path: path.p, keyedPath: path.k, code: 'type_mismatch', level: 'error',
      message: `Expected ${expected}, got ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}` })
    return false
  }

  /** WS-L: the services a field type's `validate` may use (src/schema/fields/registry.ts ValueCtx). */
  valueCtx(path: Path, rules: Rule[], parent: Obj, inLocalized: boolean): ValueCtx {
    const at = (sub?: string): Path => (sub ? sub.startsWith('[') ? { p: path.p + sub, k: path.k + sub } : child(path, sub) : path)
    return {
      path: path.p, keyedPath: path.k, rules, document: this.doc, parent, docType: this.docType, schema: this.schema,
      forPublish: !!this.ctx.forPublish, inLocalized,
      lookup: (id) => this.ctx.lookup(id),
      member: (id) => (this.ctx.member ? this.ctx.member(id) : null),
      isUnique: (value, sub) => this.ctx.isUnique(this.docType, stripIndexes(path.p) + (sub ? `.${sub}` : ''), value, this.baseId, this.doc),
      mismatch: (expected, value) => ({ code: 'type_mismatch', level: 'error', stop: true,
        message: `Expected ${expected}, got ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}` }),
      fields: (defs, value, extraKeys) => this.fields(defs, value, path, inLocalized, extraKeys),
      items: (members, value) => this.items(members, value, path, inLocalized),
      reference: (field, value, sub) => this.reference(field, value, at(sub)),
      asset: (kind, ref, accept, sub, maxSize) => this.asset(kind, ref, accept, at(sub), maxSize),
      value: (def, value, sub) => this.value(def, value, at(sub), inLocalized, parent),
      blockExists: (id, key) => this.ctx.blockExists?.(id, key),
      ...(this.ctx.mentionable ? { mentionable: (id: string) => this.ctx.mentionable!(id, this.doc) } : {}), // TES-482 (N3)
      ...(this.ctx.savedView ? { savedView: (id: string) => this.ctx.savedView!(id) } : {}),
      ...(this.ctx.syncedRefs ? { syncedRefs: (id: string) => this.ctx.syncedRefs!(id) } : {}), // TES-482 (N4)
    }
  }

  /** Runs a field type's `validate` and records its issues. False when the shape is wrong (skip constraints). */
  runType(def: FieldTypeDef, f: FieldDef | MemberDef, value: unknown, path: Path, inLocalized: boolean, rules: Rule[], parent: Obj): boolean {
    if (!def.validate) return true
    let issues: FieldIssue[] | void
    try { issues = def.validate(value, f, this.valueCtx(path, rules, parent, inLocalized)) } catch (e) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'field_type_error', level: 'warning', message: `Field type "${def.name}"${def.plugin ? ` (plugin ${def.plugin})` : ''} failed to validate: ${(e as Error).message}` })
      return true
    }
    let ok = true
    for (const i of issues ?? []) {
      if (i.stop) ok = false
      if (!i.code) continue
      const p = i.at ? (i.at.startsWith('[') ? { p: path.p + i.at, k: path.k + i.at } : child(path, i.at)) : path
      this.c.add({ path: p.p, keyedPath: p.k, code: i.code, level: i.level ?? 'error', ...(i.message ? { message: i.message } : {}),
        ...(i.hint ? { hint: i.hint } : {}), ...(i.received !== undefined ? { received: i.received } : {}), ...(i.expected && this.ctx.expectedFields ? { expected: i.expected } : {}), ...(i.suggestion ? { suggestion: i.suggestion } : {}) })
    }
    return ok
  }

  /** Type & shape checks; returns false when constraints should be skipped. */
  /** WS-L: the registry type of a field, unless the schema defines an object type of that name (it wins). */
  typeDef(name: string): FieldTypeDef | undefined {
    return fieldTypeIn(name, (n) => this.schema.get(n)?.type === 'object')
  }

  shape(f: FieldDef | MemberDef, value: unknown, path: Path, inLocalized: boolean, rules: Rule[], parent: Obj = {}): boolean {
    const def = this.typeDef(f.type)
    if (def) {
      return this.runType(def, f, value, path, inLocalized, rules, parent)
    }
    // Named object type
    const named = this.schema.get(f.type)
    if (named && named.type === 'object') {
      if (!isObj(value)) return this.mismatch(path, `object (${named.name})`, value)
      this.fields(named.fields, value, path, inLocalized)
      for (const rule of named.validation ?? []) {
        if (isPluginRule(rule)) this.plugin(rule, value, path, null, f)
        else this.custom(rule, value, path, [this.doc])
      }
      return true
    }
    this.c.add({ path: path.p, keyedPath: path.k, code: 'type_mismatch', level: 'error', message: `Schema uses unknown type "${f.type}"` })
    return false
  }

  reference(f: FieldDef | MemberDef, value: unknown, path: Path): boolean {
    if (!isObj(value) || typeof value._ref !== 'string') {
      return this.mismatch(path, '{"_type":"reference","_ref":"<id>"}', value)
    }
    const ref = value._ref
    if (ref.startsWith('drafts.')) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'reference_draft_id', level: 'error', received: ref,
        hint: `Use "_ref": "${ref.slice(7)}"` })
      return false
    }
    const allowed = (f.to ?? []).map((t) => t.type)
    const target = this.ctx.lookup(ref)
    if (!target) {
      const weak = (f.weak || value._weak === true) && !this.ctx.strictReferences
      // TES-482: a weak link (a mention, a link to a document) to a page that exists only as a draft is not broken: it
      // starts working when that page is published. Say so instead of "does not exist".
      const draftOnly = weak && this.ctx.forPublish && !!this.ctx.docByBase?.(ref)
      this.c.add({ path: path.p, keyedPath: path.k, code: 'reference_missing', level: weak ? 'warning' : this.ctx.forPublish || this.ctx.strictReferences ? 'error' : 'warning',
        received: ref, ...(weak ? { weak: true } : {}), ...(draftOnly ? { message: 'The linked document is not published yet (the link works once it is)' } : {}),
        hint: draftOnly ? `Publish ${ref}, or leave the link: it is a weak reference and never blocks publishing` : allowed.length ? `Find candidates with: *[_type in ${JSON.stringify(allowed)}]{_id, title, name}` : undefined })
      return true
    }
    if (allowed.length && !allowed.includes(target._type)) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'reference_type', level: 'error', received: target._type,
        message: `Reference must point to one of: ${allowed.join(', ')}`,
        hint: `Find candidates with: *[_type in ${JSON.stringify(allowed)}]{_id, title, name}` })
    } else if (f.leafOnly && f.taxonomy && !isLeafTerm(f.taxonomy, ref, this.ctx.terms)) { // WS-H
      this.c.add({ path: path.p, keyedPath: path.k, code: 'term_not_leaf', level: 'error', received: ref,
        message: `"${ref}" has child terms; pick one of its leaf terms`,
        hint: `Children: *[_type == ${JSON.stringify(f.taxonomy)} && parent._ref == ${JSON.stringify(ref)}]{_id, title}` })
    }
    return true
  }

  /** Is the path inside a private field of the document (TES-858)? The website gets nothing of it, its files included. */
  inPrivateField(at: Path): boolean {
    const type = this.schema.get(this.docType), top = at.p.split(/[.[]/, 1)[0]
    const field = type?.fields?.find((f) => f.name === top)
    return !!type && !!field && isPrivateField(type, field)
  }

  /** Asset reference checks: the asset exists, is of the right kind, matches `accept` and fits `maxSize` (bytes). */
  asset(kind: 'image' | 'file', ref: unknown, accept: string | undefined, ap: Path, maxSize?: number) {
    const target = typeof ref === 'string' ? this.ctx.lookup(ref) : undefined
    const want = kind === 'image' ? 'separe.imageAsset' : null
    if (!target || (want && target._type !== want) || !ASSET_TYPES.has(target._type)) {
      this.c.add({ path: ap.p, keyedPath: ap.k, code: 'asset_missing', level: 'error', received: ref,
        hint: uploadHint(kind, `then reference its _id: { "_type": "reference", "_ref": "<asset id>" } (upload_asset returns the whole value as ${kind === 'image' ? 'imageValue' : 'fileValue'})`) })
      return
    }
    // TES-982: a private file on a page of the website: the page works, its readers get no file. Never an error: the
    // file can be made public, or be private on purpose until a launch.
    if (target.privateFile && onWebsite(this.schema.get(this.docType), this.doc) && !this.inPrivateField(ap)) {
      this.c.add({ path: ap.p, keyedPath: ap.k, code: 'asset_private', level: 'warning', received: ref,
        hint: `Make it public in the media library (agents: update_assets { ids: [${JSON.stringify(ref)}], visibility: "public" }; a file in a private folder has to be moved out of it), or use another file` })
    }
    accept ??= kind === 'image' ? 'image/*' : undefined
    if (accept && target.mimeType && !mimeMatches(target.mimeType, accept)) {
      this.c.add({ path: ap.p, keyedPath: ap.k, code: 'asset_type', level: 'error', received: target.mimeType, hint: `Accepted: ${accept}` })
    }
    // TES-233: options.maxSize (bytes).
    if (typeof maxSize === 'number' && maxSize > 0 && typeof target.size === 'number' && target.size > maxSize) {
      this.c.add({ path: ap.p, keyedPath: ap.k, code: 'asset_too_large', level: 'error', received: target.size,
        message: `The file is ${formatBytes(target.size)}; at most ${formatBytes(maxSize)} is allowed`, hint: `Use a smaller file (options.maxSize is ${maxSize} bytes)` })
    }
  }

  items(members: MemberDef[], value: unknown[], path: Path, inLocalized: boolean) {
    const keys = new Set<string>()
    value.forEach((el, i) => {
      const key = isObj(el) && typeof el._key === 'string' ? el._key : undefined
      const p = item(path, i, key)
      if (key) {
        if (keys.has(key)) this.c.add({ path: p.p, keyedPath: p.k, code: 'duplicate_key', level: 'error', received: key })
        keys.add(key)
      }
      const member = this.memberFor(members, el)
      if (!member) {
        const got = isObj(el) ? String(el._type ?? 'object without _type') : typeof el
        this.c.add({ path: p.p, keyedPath: p.k, code: 'unknown_member_type', level: 'error', received: got,
          message: `Array item type "${got}" is not allowed`, hint: `Allowed item types: ${members.map(memberTypeName).join(', ')}` })
        return
      }
      if (!isObj(el)) return this.value(member, el, p, inLocalized, {})
      // 0.44 (TES-423): a reference item without a document (an "Add" that was never picked) gets a human message.
      if (member.type === 'reference' && !(typeof el._ref === 'string' && el._ref)) {
        this.c.add({ path: p.p, keyedPath: p.k, code: 'empty_item', level: 'error',
          hint: `Remove the item, or set "_ref" to the id of a ${(member.to ?? []).map((t) => t.type).join(' or ') || 'document'}` })
        return
      }
      this.visibility(el, p)
      const hidden = el._hidden === true
      if (hidden) this.c.downgrade++
      try { this.value(member, el, p, inLocalized, el) } finally { if (hidden) this.c.downgrade-- }
    })
  }

  /** WS-G: shape of the visibility system keys on an array item. These are never downgraded. */
  visibility(el: Obj, p: Path) {
    if ('_hidden' in el && typeof el._hidden !== 'boolean') {
      const hp = child(p, '_hidden')
      this.c.add({ path: hp.p, keyedPath: hp.k, code: 'type_mismatch', level: 'error', message: '_hidden must be true or false', received: el._hidden })
    }
    const times: Record<string, number> = {}
    for (const k of ['_visibleFrom', '_visibleUntil']) {
      if (!(k in el)) continue
      const v = el[k]
      const t = typeof v === 'string' ? parseDate(v) : NaN // TES-613: no impossible days
      if (Number.isNaN(t)) {
        const kp = child(p, k)
        this.c.add({ path: kp.p, keyedPath: kp.k, code: 'invalid_date', level: 'error', received: v, hint: 'Use ISO 8601, e.g. 2026-11-06T10:00:00Z' })
      } else times[k] = t
    }
    if (times._visibleFrom !== undefined && times._visibleUntil !== undefined && times._visibleUntil <= times._visibleFrom) {
      const kp = child(p, '_visibleUntil')
      this.c.add({ path: kp.p, keyedPath: kp.k, code: 'visibility_window', level: 'error', received: el._visibleUntil })
    }
  }

  memberFor(members: MemberDef[], el: unknown): MemberDef | undefined {
    if (isObj(el)) {
      const t = el._type
      return members.find((m) => memberTypeName(m) === t) ??
        (t === undefined && members.length === 1 && !primitiveJsType(members[0].type) ? members[0] : undefined)
    }
    return members.find((m) => primitiveJsType(m.type) === typeof el)
  }

  constraints(f: FieldDef | MemberDef, value: unknown, path: Path, rules: Rule[]) {
    if (Array.isArray(value)) this.duplicates(f, value, path, rules)
    for (const r of rules) {
      const level = r.level ?? 'error'
      const add = (code: string, message: string) => this.c.add({ path: path.p, keyedPath: path.k, code, level, message: r.message ?? message })
      const size = typeof value === 'string' ? value.length : Array.isArray(value) ? value.length : typeof value === 'number' ? value : null
      const unit = typeof value === 'string' ? ' characters' : Array.isArray(value) ? ' items' : ''
      const isDate = !!getFieldType(f.type)?.lexicalBounds
      if (r.min !== undefined) {
        if (isDate && typeof value === 'string' && value < String(r.min)) add('min', `Must be on or after ${r.min}`)
        else if (!isDate && size !== null && size < Number(r.min)) add('min', `Must be at least ${r.min}${unit}`)
      }
      if (r.max !== undefined) {
        if (isDate && typeof value === 'string' && value > String(r.max)) add('max', `Must be on or before ${r.max}`)
        else if (!isDate && size !== null && size > Number(r.max)) add('max', `Must be at most ${r.max}${unit}`)
      }
      if (r.length !== undefined && size !== null && typeof value !== 'number' && size !== r.length) add('length', `Must be exactly ${r.length}${unit}`)
      if (r.integer && typeof value === 'number' && !Number.isInteger(value)) add('integer', 'Must be an integer')
      if (r.regex && typeof value === 'string') {
        // TES-463: with a time limit (a catastrophic pattern cannot stall the server); an invalid pattern passes.
        const outcome = safeRegexTest(r.regex, value)
        if (outcome === 'timeout') this.regexTimeout(path, r.regex, 'rule')
        else {
          const ok = outcome === 'invalid' || outcome
          if (r.invert ? ok : !ok) add('regex', r.regexName ? `Must match ${r.regexName}` : `Must match /${r.regex}/`)
        }
      }
      if (r.unique && Array.isArray(value)) { // object items: duplicates()
        const seen = new Set<string>()
        for (const el of value) {
          if (isObj(el)) continue
          const k = JSON.stringify(el)
          if (seen.has(k)) { add('unique', `Duplicate value ${k}`); break }
          seen.add(k)
        }
      } else if (r.unique && (typeof value === 'string' || typeof value === 'number')) {
        if (!this.ctx.isUnique(this.docType, stripIndexes(path.p), value, this.baseId, this.doc)) add('unique', `Value ${JSON.stringify(value)} is already used`)
      }
    }
  }

  /**
   * 0.44 (TES-423): duplicate object items. An array of references holds each document once by default (turn it off
   * with `unique: false`); `unique: true` compares any object items without their `_key`, like Sanity's Rule.unique().
   * Each repeat is reported at its own item, so the Studio marks the row.
   */
  duplicates(f: FieldDef | MemberDef, value: unknown[], path: Path, rules: Rule[]) {
    if (rules.some((r) => r.unique === false)) return
    const on = rules.find((r) => r.unique === true)
    const of = f.of ?? []
    const refsOnly = of.length > 0 && of.every((m) => m.type === 'reference')
    if (!on && !refsOnly) return
    const seen = new Map<string, number>()
    value.forEach((el, i) => {
      if (!isObj(el)) return
      const ref = typeof el._ref === 'string' && el._ref ? el._ref : undefined
      if (!ref && (!on || el._ref !== undefined)) return
      const k = ref ? `ref:${ref}` : canonical(el)
      const first = seen.get(k)
      if (first === undefined) { seen.set(k, i); return }
      const p = item(path, i, typeof el._key === 'string' ? el._key : undefined)
      const level = on?.level ?? 'error'
      if (ref) {
        this.c.add({ path: p.p, keyedPath: p.k, code: 'duplicate_reference', level, received: ref,
          message: on?.message ?? `"${ref}" is already item ${first + 1} of this list`,
          hint: 'Remove this item: each document is listed once. To allow repeats, set validation { "unique": false } on the array' })
      } else {
        this.c.add({ path: p.p, keyedPath: p.k, code: 'unique', level, message: on?.message ?? `Same as item ${first + 1} of this list`, hint: 'Remove or change this item (unique: true)' })
      }
    })
  }

  custom(rule: CustomRule, value: unknown, path: Path, parents: unknown[]) {
    let ok: unknown
    try {
      ok = evaluateIn(parse(rule.expr), { data: viewFromDocs([]), params: {}, now: new Date().toISOString(), defaultLocale: this.ctx.defaultLocale }, value, parents)
    } catch (e) {
      ok = false
      rule = { ...rule, message: `${rule.message} (rule error: ${(e as Error).message})` }
    }
    if (ok !== true) this.c.add({ path: path.p, keyedPath: path.k, code: 'custom', level: rule.level ?? 'error', message: rule.message })
  }

  /** WS-A: `{ plugin: "<name>.<fn>" }` rules run through the plugin runtime (isolated there; never throws). */
  plugin(rule: PluginRule, value: unknown, path: Path, parent: unknown, field: FieldDef | MemberDef | null) {
    if (!this.ctx.runPluginRule) {
      this.c.add({ path: path.p, keyedPath: path.k, code: 'plugin_unavailable', level: 'warning', message: `Plugin validator ${rule.plugin} is not available here; the rule was skipped` })
      return
    }
    for (const i of this.ctx.runPluginRule(rule, value, { path: path.p, parent, document: this.doc, forPublish: !!this.ctx.forPublish, field })) {
      const p = i.path ? child(path, i.path) : path
      this.c.add({ path: p.p, keyedPath: p.k, code: i.code ?? 'plugin', level: i.level, message: i.message })
    }
  }
}

/** TES-517 C8: the field with each conditional `required` decided (true while its condition holds); other rules unchanged. */
function resolveRequired(f: FieldDef, scope: () => ConditionScope): FieldDef {
  const v = f.validation
  const list = v == null ? [] : Array.isArray(v) ? v : [v]
  if (!list.some((r) => isCondition((r as Rule).required))) return f
  return { ...f, validation: list.map((r) => (isCondition((r as Rule).required) ? { ...(r as Rule), required: flagOn((r as Rule).required, scope()) } : r)) }
}

const isPluginRule = (r: CustomRule | PluginRule): r is PluginRule => 'plugin' in r && typeof r.plugin === 'string'

function isLocaleMap(v: unknown, locales: string[]): boolean {
  if (!isObj(v)) return false
  const keys = Object.keys(v)
  return keys.length > 0 && keys.every((k) => locales.includes(k))
}

const stripIndexes = (p: string) => p.replace(/\[\d+\]/g, '')

function mimeMatches(mime: string, accept: string): boolean {
  return accept.split(',').map((s) => s.trim()).some((a) => a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))) || a === '*')
}


/** QQ: the one alt_text_missing issue (a required `alt` field and the settings.media.altText policy). */
function altIssue(locale: string, ctx: ValidationContext, level: 'error' | 'warning') {
  const other = locale !== ctx.defaultLocale
  return {
    code: 'alt_text_missing', level,
    message: `Image has no alt text${ctx.locales.length > 1 ? ` (${locale})` : ''}`,
    hint: `Write the alt text once on the image in the media library (agents: update_assets { ids: [id], set: { altText${other ? ` or altTextI18n.${locale}` : ''} } }); every image field that leaves its own alt empty inherits it. Set the field's alt only for different wording here. settings.media.altText decides whether a missing alt blocks publishing.`,
  }
}
