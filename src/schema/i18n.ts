// WS-C (multisite & document-level i18n): schema-level rules for the system fields
// `_sites`, `_lang` and `_translationOf`, per-site singleton ids and the "translatable" field policy.
// Pure functions only; the content service supplies the lookups (internal/ARCHITECTURE.md §18.1).
import type { FieldDef, MemberDef, TypeDef, ValidationIssue } from './types.ts'
import type { SchemaIndex } from './builtins.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { fieldTypeIn } from './fields/index.ts' // WS-L

/** Site ids: lowercase letters, digits and single dashes (`main`, `blog`, `shop-eu`). */
export const SITE_ID_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,31}$/

type TypeLike = Pick<TypeDef, 'name' | 'singleton' | 'siteScoped' | 'i18n'> | undefined

export const isPerSite = (t: TypeLike) => t?.singleton === 'perSite'
/** Per-site singletons are always site scoped (their one site comes from the id). */
export const isSiteScoped = (t: TypeLike) => !!t && (t.siteScoped === true || isPerSite(t))
export const isDocI18n = (t: TypeLike) => t?.i18n === 'document'

/** `siteSettings` + `blog` → `siteSettings--blog`. */
export const perSiteId = (type: string, site: string) => `${type}--${site}`
/** The site id encoded in a per-site singleton id, or undefined when the id does not belong to the type. */
export function siteOfPerSiteId(type: string, id: string): string | undefined {
  const base = id.replace(/^drafts\./, '')
  return base.startsWith(`${type}--`) ? base.slice(type.length + 2) || undefined : undefined
}

/** WS-K 0.5 (TES-247): what translation does with a field. */
export type TranslateMode = 'translate' | 'copy' | 'ignore'
const TRANSLATE_MODES: readonly TranslateMode[] = ['translate', 'copy', 'ignore']

/**
 * TES-247: `options.translate` of a field: `translate` (left for the translator, sent to translation jobs), `copy`
 * (copied from the source; kept in sync when the type has `translationSync`) or `ignore` (neither translated nor
 * copied). Without it the field type decides: text-like fields translate, the rest copy. Translation jobs (T) skip `copy` and `ignore` fields.
 */
export function translateMode(f: FieldDef | MemberDef, schema: SchemaIndex): TranslateMode {
  const o = f.options?.translate
  if (o === 'translate' || o === 'copy' || o === 'ignore') return o
  return isTranslatableField(f, schema) ? 'translate' : 'copy'
}

/** Top-level field name → translate mode, for every field of a type. */
export function translateModes(type: Pick<TypeDef, 'fields'>, schema: SchemaIndex): Record<string, TranslateMode> {
  return Object.fromEntries((type.fields ?? []).map((f) => [f.name, translateMode(f, schema)]))
}

/**
 * Whether a top-level field should be left empty (translated) when creating a document-level translation.
 * Explicit `options.translate` (TES-247) wins. By default text-like values are translatable and
 * everything else (numbers, dates, references, images, enums, urls, booleans…) is copied from the source.
 */
export function isTranslatableField(f: FieldDef | MemberDef, schema: SchemaIndex, depth = 0): boolean {
  const o = f.options?.translate
  if (o === 'translate') return true
  if (o === 'copy' || o === 'ignore') return false
  if (depth > 6) return false
  // WS-L: the field type decides (registry `translatable`, default false).
  const def = fieldTypeIn(f.type, (n) => schema.get(n)?.type === 'object')
  if (def) return def.translatable?.(f, { schema, isTranslatable: (x) => isTranslatableField(x, schema, depth + 1) }) ?? false
  const named = schema.get(f.type)
  if (named?.type === 'object') return named.fields.some((x) => isTranslatableField(x, schema, depth + 1))
  return false
}

/** Context for system-field validation (filled by the content service). */
export interface I18nValidationContext {
  locales: string[]
  defaultLocale: string
  /** Configured site ids, `undefined`/empty when the project has no sites (site scoping is then inert). */
  sites?: string[]
  /** Locales each site serves (only sites that restrict their locales are listed). */
  siteLocales?: Record<string, string[]>
  /** Current version (draft overlay) of a document by base id. */
  docByBase?(baseId: string): Obj | undefined
  /** Every document (draft overlay, base ids) whose `_translationOf` is `rootBaseId`. */
  translationsOf?(rootBaseId: string): Obj[]
}

type Add = (i: Omit<ValidationIssue, 'message'> & { message?: string }) => void

/**
 * Validates `_sites`, `_lang` and `_translationOf`. Problems on published documents are errors; on drafts most
 * are warnings so editors can save partial work (publishing re-validates as published).
 */
export function validateSystemFields(doc: Obj, type: TypeDef, ctx: I18nValidationContext, add: Add) {
  const id = String(doc._id ?? '')
  const isDraft = id.startsWith('drafts.')
  const baseId = id.replace(/^drafts\./, '')
  const soft = isDraft ? 'warning' : 'error'
  const sites = ctx.sites ?? []

  if (isSiteScoped(type) && sites.length) {
    const v = doc._sites
    const hint = `Project sites: ${sites.join(', ')}. Set e.g. {"_sites": ["${sites[0]}"]}`
    if (v === undefined) add({ path: '_sites', keyedPath: '_sites', code: 'sites_required', level: soft, message: 'Choose at least one site', hint })
    else if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) add({ path: '_sites', keyedPath: '_sites', code: 'type_mismatch', level: 'error', message: '_sites must be an array of site ids', hint })
    else {
      if (v.length === 0) add({ path: '_sites', keyedPath: '_sites', code: 'sites_required', level: soft, message: 'Choose at least one site', hint })
      const seen = new Set<string>()
      v.forEach((s: string, i: number) => {
        if (!sites.includes(s)) add({ path: `_sites[${i}]`, keyedPath: `_sites[${i}]`, code: 'unknown_site', level: 'error', message: `Unknown site "${s}"`, received: s, hint })
        if (seen.has(s)) add({ path: `_sites[${i}]`, keyedPath: `_sites[${i}]`, code: 'duplicate_site', level: 'error', message: `Site "${s}" is listed twice` })
        seen.add(s)
      })
    }
    if (isPerSite(type)) {
      const site = siteOfPerSiteId(type.name, baseId)
      if (!site || !sites.includes(site)) {
        add({ path: '_id', keyedPath: '_id', code: 'unknown_site', level: 'error', message: `Per-site singleton id must be "${type.name}--<site id>"`, hint })
      }
    }
  }

  if (!isDocI18n(type)) return
  const lang = doc._lang
  if (lang === undefined) {
    add({ path: '_lang', keyedPath: '_lang', code: 'lang_missing', level: soft, message: 'Document language (_lang) is missing',
      hint: `Set {"_lang": "${ctx.defaultLocale}"}; locales: ${ctx.locales.join(', ')}` })
  } else if (typeof lang !== 'string' || !ctx.locales.includes(lang)) {
    add({ path: '_lang', keyedPath: '_lang', code: 'unknown_locale', level: 'error', message: `Unknown locale ${JSON.stringify(lang)}`, received: lang, hint: `Project locales: ${ctx.locales.join(', ')}` })
  } else if (Array.isArray(doc._sites) && ctx.siteLocales && doc._sites.length) {
    const restricted = (doc._sites as string[]).filter((s) => ctx.siteLocales![s])
    if (restricted.length === doc._sites.length && !restricted.some((s) => ctx.siteLocales![s].includes(lang))) {
      add({ path: '_lang', keyedPath: '_lang', code: 'locale_not_on_site', level: 'warning', message: `None of the document's sites serves "${lang}"`,
        hint: restricted.map((s) => `${s}: ${ctx.siteLocales![s].join(', ')}`).join('; ') })
    }
  }

  const src = doc._translationOf
  if (src === undefined) return
  const p = { path: '_translationOf', keyedPath: '_translationOf' }
  if (typeof src !== 'string' || !src) return add({ ...p, code: 'type_mismatch', level: 'error', message: '_translationOf must be the base id of the source document' })
  if (src === baseId) return add({ ...p, code: 'translation_self', level: 'error', message: 'A document cannot be a translation of itself' })
  const source = ctx.docByBase?.(src)
  if (!source) {
    return add({ ...p, code: 'translation_source_missing', level: soft, received: src, message: `Source document "${src}" does not exist`,
      hint: `Find sources with: *[_type == "${type.name}" && !defined(_translationOf)]{_id, _lang}` })
  }
  if (source._type !== type.name) return add({ ...p, code: 'translation_type', level: 'error', received: source._type, message: `Source "${src}" is a ${String(source._type)}, not a ${type.name}` })
  if (typeof source._translationOf === 'string') {
    return add({ ...p, code: 'translation_chain', level: 'error', message: `"${src}" is itself a translation; point at its source "${source._translationOf}"`, hint: `Set {"_translationOf": "${source._translationOf}"}` })
  }
  if (typeof lang !== 'string') return
  if ((source._lang ?? ctx.defaultLocale) === lang) {
    return add({ ...p, code: 'translation_exists', level: 'error', message: `The source document is already in "${lang}"` })
  }
  const clash = (ctx.translationsOf?.(src) ?? []).find((d) => d._id !== baseId && d._lang === lang)
  if (clash) {
    add({ path: '_lang', keyedPath: '_lang', code: 'translation_exists', level: 'error', received: clash._id,
      message: `"${String(clash._id)}" is already the ${lang} translation of "${src}"`, hint: 'Each document has at most one translation per locale; edit that one instead' })
  }
}

/**
 * Uniqueness scope for slugs / `unique` values: translations in different languages may share a slug,
 * and documents on disjoint sites may share one too.
 */
export function sameUniquenessScope(type: TypeLike, a: Obj, b: Obj, defaultLocale: string): boolean {
  if (isDocI18n(type) && ((a._lang as string | undefined) ?? defaultLocale) !== ((b._lang as string | undefined) ?? defaultLocale)) return false
  if (isSiteScoped(type) && Array.isArray(a._sites) && Array.isArray(b._sites) && a._sites.length && b._sites.length) {
    const s = new Set(a._sites as string[])
    if (!(b._sites as string[]).some((x) => s.has(x))) return false
  }
  return true
}

/**
 * Server-managed normalization of the system fields on every write: strips them from types that do not use
 * them, fills `_lang` (default locale) and `_sites` (all sites) when missing, pins per-site singletons to
 * their site and cleans `_translationOf`.
 */
/** Meta-validation of the WS-C type options (called from checkSchema). */
export function checkI18nTypeDef(t: TypeDef, path: string): { path: string; message: string; code?: string; hint?: string }[] {
  const out: { path: string; message: string; code?: string; hint?: string }[] = []
  const doc = t.type === 'document'
  if (t.singleton !== undefined && t.singleton !== true && t.singleton !== false && t.singleton !== 'perSite') {
    out.push({ path: `${path}.singleton`, code: 'invalid_singleton', message: 'singleton must be true, false or "perSite"', hint: 'singleton: true keeps one document whose id is the type name; "perSite" keeps one per website (id "<type>--<site id>"); leave it out for a collection' })
  }
  if (t.siteScoped !== undefined) {
    if (typeof t.siteScoped !== 'boolean') out.push({ path: `${path}.siteScoped`, message: 'siteScoped must be a boolean' })
    else if (t.siteScoped && !doc) out.push({ path: `${path}.siteScoped`, message: 'Only document types can be site scoped' })
  }
  if (t.i18n !== undefined) {
    if (t.i18n !== 'field' && t.i18n !== 'document') out.push({ path: `${path}.i18n`, message: 'i18n must be "field" (localized fields) or "document" (one document per language)' })
    else if (t.i18n === 'document' && !doc) out.push({ path: `${path}.i18n`, message: 'Only document types can use document-level i18n' })
    else if (t.i18n === 'document' && t.singleton) out.push({ path: `${path}.i18n`, message: 'Singletons cannot use document-level i18n; use localized fields instead' })
  }
  if (t.translationSync !== undefined) {
    if (typeof t.translationSync !== 'boolean') out.push({ path: `${path}.translationSync`, message: 'translationSync must be a boolean' })
    else if (t.translationSync && t.i18n !== 'document') out.push({ path: `${path}.translationSync`, message: 'translationSync needs "i18n": "document" (it keeps copy fields of translations in sync with the source document)' })
  }
  return out
}

/**
 * TES-247: `options.translate` anywhere in a field tree (checked by checkSchema for every field and member).
 * TES-532: the older `translatable: true | false` is removed; a field that still has it is an error naming the
 * replacement.
 */
export function checkTranslateOption(f: { options?: Record<string, unknown>; translatable?: unknown }, path: string): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = []
  if (f.translatable !== undefined) {
    const now = f.translatable === true ? 'options.translate: "translate"' : f.translatable === false ? 'options.translate: "copy"' : 'options.translate ("translate", "copy" or "ignore")'
    out.push({ path: `${path}.translatable`, message: `The field option "translatable" was removed. Use ${now} instead (docs/guides/localization.md#field-translation-settings)` })
  }
  const v = f.options?.translate
  if (v !== undefined && !(TRANSLATE_MODES as readonly unknown[]).includes(v)) out.push({ path: `${path}.options.translate`, message: 'options.translate is "translate", "copy" or "ignore"' })
  return out
}

export function normalizeSystemFields(doc: Obj, type: TypeDef | undefined, ctx: { defaultLocale: string; sites?: string[] }) {
  if (!type) return
  const baseId = String(doc._id ?? '').replace(/^drafts\./, '')
  if (!isSiteScoped(type)) delete doc._sites
  else if (isPerSite(type)) {
    const site = siteOfPerSiteId(type.name, baseId)
    if (site) doc._sites = [site]
  } else if (doc._sites === undefined || doc._sites === null) {
    if (ctx.sites?.length) doc._sites = [...ctx.sites]
    else delete doc._sites
  } else if (typeof doc._sites === 'string') doc._sites = [doc._sites]
  else if (Array.isArray(doc._sites)) doc._sites = [...new Set(doc._sites)]

  if (!isDocI18n(type)) { delete doc._lang; delete doc._translationOf; delete doc._syncUnlinked; return }
  if (doc._lang === undefined || doc._lang === null || doc._lang === '') doc._lang = ctx.defaultLocale
  const t = doc._translationOf
  if (isObj(t) && typeof t._ref === 'string') doc._translationOf = t._ref
  if (typeof doc._translationOf === 'string') doc._translationOf = doc._translationOf.replace(/^drafts\./, '')
  if (doc._translationOf === null || doc._translationOf === '' || doc._translationOf === baseId) delete doc._translationOf
  // TES-247: fields a translation keeps its own value for (unlinked from translation sync).
  if (!type.translationSync || typeof doc._translationOf !== 'string' || !Array.isArray(doc._syncUnlinked)) delete doc._syncUnlinked
  else {
    const names = new Set(type.fields.map((f) => f.name))
    const list = [...new Set((doc._syncUnlinked as unknown[]).filter((x): x is string => typeof x === 'string' && names.has(x)))]
    if (list.length) doc._syncUnlinked = list
    else delete doc._syncUnlinked
  }
}
