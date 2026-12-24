// Schema-aware normalization applied on every write so agents can send "loose" values:
// - fills missing _key on array object items and _type on members / references / images / slugs
// - converts markdown strings into Portable Text for block arrays
// - wraps plain strings into references / slugs where the schema expects them
// - normalizes datetimes to UTC "Z" and localized shapes
import type { FieldDef, MemberDef } from '../schema/types.ts'
import { SchemaIndex, primitiveJsType } from '../schema/builtins.ts'
import { newKey } from '../lib/ids.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { contentSlug } from '../lib/text.ts' // TES-750: titles in any script
import { stegaClean } from '../../sdk/stega.js'
import { fieldTypeIn, type NormalizeCtx as FieldNormalizeCtx } from '../schema/fields/index.ts' // WS-L
import { normalizePrimary } from '../schema/primary.ts' // 0.44 (TES-424)
import { normalizeExtraProperties } from '../editor/properties.ts' // TES-482
import { getPath, parsePath, type Seg } from './paths.ts' // TES-609

export interface NormalizeCtx {
  schema: SchemaIndex; locales: string[]; defaultLocale: string
  /** WS-H: resolve a term id, slug or code to the term id (terms fields only). */
  resolveTerm?: (taxonomy: string, key: string) => string | undefined
  /**
   * 0.44 (TES-421): the document is in one language (a document-level i18n type), so `localized` has no effect: its
   * localized fields (also inside object types such as `seo`) hold one value. Set by normalizeDocument.
   */
  oneLanguage?: boolean
  /** The document's language (`_lang`) when `oneLanguage`: a locale map left in a field collapses to it. */
  lang?: string
}

/**
 * WS-Y (Y-16): stored content never carries stega. A pasted or forged block would otherwise tell the visual-editing
 * overlay which Studio to open (a phishing link) and which document a value belongs to. Values are rewritten in place.
 */
function stripStega(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return stegaClean(v) // TES-315 (S6): the SDK's block format, one regex
  if (depth > 64) return v
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = stripStega(v[i], depth + 1); return v }
  if (isObj(v)) { for (const k of Object.keys(v)) v[k] = stripStega(v[k], depth + 1); return v }
  return v
}

export function normalizeDocument(doc: Obj, ctx: NormalizeCtx): Obj {
  stripStega(doc)
  const type = ctx.schema.get(String(doc._type))
  if (!type) return ensureKeys(doc) as Obj
  normalizeFields(type.fields, doc, type.i18n === 'document' ? { ...ctx, oneLanguage: true, lang: typeof doc._lang === 'string' ? doc._lang : undefined } : ctx)
  normalizePrimary(type, doc) // 0.44 (TES-424): a missing primary item is the first one
  normalizeExtraProperties(type, doc) // TES-482: relation properties hold weak references
  return ensureKeys(doc) as Obj
}

function normalizeFields(fields: FieldDef[], obj: Obj, ctx: NormalizeCtx) {
  for (const f of fields) {
    if (!(f.name in obj)) continue
    // TES-482: an inverse relation is computed from the other type's reference field; a value sent for it is never stored.
    if (f.type === 'inverse' && f.from) { delete obj[f.name]; continue }
    // TES-482 (N2): rollups and formulas are computed at read time too.
    if (f.type === 'rollup' || f.type === 'formula') { delete obj[f.name]; continue }
    const v = obj[f.name]
    if (v === null) { delete obj[f.name]; continue }
    if (f.localized && !ctx.oneLanguage) {
      let map: Obj
      if (isObj(v) && (primitiveJsType(f.type) || Object.keys(v).every((k) => ctx.locales.includes(k)))) map = v
      else map = { [ctx.defaultLocale]: v }
      for (const k of Object.keys(map)) {
        const nv = normalizeValue(f, map[k], ctx)
        if (nv === undefined || nv === null) delete map[k]
        else map[k] = nv
      }
      obj[f.name] = map
    } else {
      // A non-localized primitive holding a locale map collapses to the default locale (the document's own language in a
      // document-level type).
      const key = ctx.oneLanguage && ctx.lang && isObj(v) && ctx.lang in v ? ctx.lang : ctx.defaultLocale
      const lv = isObj(v) && primitiveJsType(f.type) && key in v ? v[key] : v
      obj[f.name] = normalizeValue(f, lv, ctx)
    }
  }
}

function normalizeValue(f: FieldDef | MemberDef, v: unknown, ctx: NormalizeCtx): unknown {
  // WS-L: each field type normalizes its own loose input (src/schema/fields/types/*.ts).
  const def = fieldTypeIn(f.type, (n) => ctx.schema.get(n)?.type === 'object') // a schema object type wins
  if (def) {
    let out = v
    if (def.normalize) {
      try { out = def.normalize(v, f, fieldCtx(ctx)) } catch { out = v } // never fail a write here; validation reports the shape
    }
    return out
  }
  const named = ctx.schema.get(f.type)
  if (named && named.type === 'object' && isObj(v)) {
    v._type ??= named.name
    normalizeFields(named.fields, v, ctx)
  }
  return v
}

function fieldCtx(ctx: NormalizeCtx): FieldNormalizeCtx {
  return { schema: ctx.schema, resolveTerm: ctx.resolveTerm, value: (def, v) => normalizeValue(def, v, ctx), fields: (defs, obj) => normalizeFields(defs, obj, ctx) }
}

/**
 * TES-519: `set` of a whole localized field with a plain value ("title": "Hello") is the default-locale value, as on a
 * create. On a field that already holds its languages it used to replace the whole map, so the other languages were
 * lost. Such a `set` becomes `set` of `<path>.<defaultLocale>`; an object of locales still replaces the field with
 * exactly those locales. TES-609: the same for a localized field inside an object (`"seo.metaTitle"`) or an array item
 * (`"sections[_key==\"a\"].heading"`): the path is followed through the schema (object fields, named object types, the
 * fields of images and other assets, array members by `_type`). Field-level types only (a document-level type holds one
 * value per field).
 */
export function localizedSet<T extends { set?: unknown }>(patch: T, doc: Obj, ctx: NormalizeCtx): T {
  const set = patch.set
  const type = ctx.schema.get(String(doc._type))
  if (!isObj(set) || !type || type.i18n === 'document') return patch
  let out: Obj | undefined
  for (const [path, v] of Object.entries(set)) {
    if (v === null || v === undefined) continue
    const target = localizedAt(type.fields, doc, path, ctx)
    if (!target || target.rest.length || isLocaleMap(target.field, v, ctx) || !isLocaleMap(target.field, target.current, ctx) || !Object.keys(target.current as Obj).length) continue
    out ??= { ...set }
    delete out[path]
    out[`${path}.${ctx.defaultLocale}`] = v
  }
  return out ? { ...patch, set: out } : patch
}

/**
 * The localized field a patch path names or goes into, with its current value and the rest of the path behind it
 * (`title.en` → `[en]`), or null when the path meets no localized field.
 */
export function localizedAt(fields: FieldDef[], doc: Obj, path: string, ctx: NormalizeCtx): { field: FieldDef; current: unknown; rest: Seg[] } | null {
  let segs: Seg[]
  try { segs = parsePath(path) } catch { return null } // applyPatch reports the bad path
  let list: FieldDef[] | undefined = fields
  let cur: unknown = doc
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (seg.kind !== 'field' || !list) return null
    const f: FieldDef | undefined = list.find((x) => x.name === seg.name)
    if (!f) return null
    cur = getPath(cur, [seg])
    if (f.localized) return { field: f, current: cur, rest: segs.slice(i + 1) } // `title.en`: into the locale map
    if (i === segs.length - 1) return null
    let def: FieldDef | MemberDef = f
    if (f.type === 'array') {
      // An array item (`items[0]`, `items[_key=="a"]`): its member by `_type`, or the only object member.
      const next = segs[++i]
      if (next.kind === 'field' || i === segs.length - 1) return null
      cur = getPath(cur, [next])
      const members = f.of ?? []
      const item = cur
      const named = isObj(item) && typeof item._type === 'string' ? members.find((m) => (m.name ?? m.type) === item._type) : undefined
      const objects = members.filter((m) => !primitiveJsType(m.type))
      const member = named ?? (objects.length === 1 ? objects[0] : undefined)
      if (!member) return null
      def = member
    }
    list = subFields(def, ctx)
  }
  return null
}

/** The fields inside a value of this field or member: an inline object, a named object type, an asset with fields. */
export function subFields(f: FieldDef | MemberDef, ctx: Pick<NormalizeCtx, 'schema'>): FieldDef[] | undefined {
  if (f.type === 'object') return f.fields
  const named = ctx.schema.get(f.type)
  if (named?.type === 'object') return named.fields
  return f.fields
}

/** The stored shape of a localized field: an object keyed by locale (the rule normalizeFields applies). */
function isLocaleMap(f: FieldDef, v: unknown, ctx: NormalizeCtx): boolean {
  return isObj(v) && (!!primitiveJsType(f.type) || Object.keys(v).every((k) => ctx.locales.includes(k)))
}

/** Every object inside an array gets a unique _key. */
function ensureKeys(v: unknown): unknown {
  if (Array.isArray(v)) {
    const seen = new Set<string>()
    for (const el of v) {
      if (isObj(el)) {
        if (typeof el._key !== 'string' || !el._key || seen.has(el._key)) el._key = newKey()
        seen.add(el._key as string)
      }
      ensureKeys(el)
    }
  } else if (isObj(v)) {
    for (const k in v) ensureKeys(v[k])
  }
  return v
}

/** Fill empty slugs from options.source and apply initialValue for missing fields. */
export function applyDefaults(doc: Obj, ctx: NormalizeCtx, opts: { initialValues: boolean }) {
  const type = ctx.schema.get(String(doc._type))
  if (!type) return
  for (const f of type.fields) {
    const initial = f.initialValue
    if (opts.initialValues && doc[f.name] === undefined && initial !== undefined) doc[f.name] = structuredClone(initial)
    if (f.type === 'slug' && f.options?.source) {
      const src = doc[String(f.options.source)]
      const max = (f.options.maxLength as number | undefined) ?? 96
      if (f.localized) {
        const cur = isObj(doc[f.name]) ? (doc[f.name] as Obj) : {}
        if (isObj(src)) for (const [loc, text] of Object.entries(src)) {
          if (typeof text === 'string' && !isObj(cur[loc])) cur[loc] = { _type: 'slug', current: contentSlug(text, max) }
        }
        if (Object.keys(cur).length) doc[f.name] = cur
      } else if (doc[f.name] === undefined) {
        const text = isObj(src) ? src[ctx.defaultLocale] : src
        if (typeof text === 'string' && text) doc[f.name] = { _type: 'slug', current: contentSlug(text, max) }
      }
    }
  }
}
