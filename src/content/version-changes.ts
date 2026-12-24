// TES-583: what differs between two versions of a document, for write scopes (src/content/write-scope.ts): the changed
// top-level fields, and with a list of languages the changes outside them. Values are compared as they are stored, so
// loose input (a plain value of a localized field, Markdown, a date without a zone) is no difference of its own.
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { memberTypeName, type SchemaIndex } from '../schema/builtins.ts'
import { clone, isObj, stableStringify, type Obj } from '../lib/json.ts'
import { normalizeDocument, subFields, type NormalizeCtx } from './normalize.ts'

/** Set by the server, or not content. */
const NOT_COMPARED = new Set(['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_originalId', '_ai', '_inheritedVisibility'])
const KEYLESS = '\u0000'
/** Array items without a usable `_key` get a stand-in, so the normalization makes no random one and the comparison knows. */
function markKeys(v: unknown): void {
  if (Array.isArray(v)) {
    const seen = new Set<string>()
    v.forEach((x, i) => {
      if (isObj(x)) {
        if (typeof x._key !== 'string' || !x._key || seen.has(x._key)) x._key = KEYLESS + i
        seen.add(x._key as string)
      }
      markKeys(x)
    })
  } else if (isObj(v)) for (const k in v) markKeys(v[k])
}
const normalized = (d: Obj, ctx: NormalizeCtx): Obj => { const c = clone(d); markKeys(c); return normalizeDocument(c, ctx) }

const keyless = (x: Obj): boolean => typeof x._key === 'string' && x._key.startsWith(KEYLESS)
const keysOf = (...l: unknown[]): string[] => [...new Set(l.flatMap((x) => (isObj(x) ? Object.keys(x) : [])))]
/** The same value; a `_key` that an item without one received is no difference. */
function sameValue(before: unknown, after: unknown): boolean {
  if (before === after) return true
  if (Array.isArray(before)) return Array.isArray(after) && before.length === after.length && before.every((x, i) => sameValue(x, after[i]))
  if (!isObj(before) || !isObj(after)) return false
  return keysOf(before, after).every((k) => (k === '_key' && keyless(before)) || sameValue(before[k], after[k]))
}

interface Change { field: string; from: unknown; to: unknown }
/** The top-level fields (system fields included) that differ, of those `ask` names, with their stored values. */
function changes(ctx: NormalizeCtx, before: Obj, after: Obj, ask: (field: string) => boolean): Change[] {
  const maybe = keysOf(before, after).filter((k) => !NOT_COMPARED.has(k) && ask(k) && before[k] !== after[k] && stableStringify(before[k]) !== stableStringify(after[k]))
  if (!maybe.length) return []
  const type = after._type ?? before._type
  const a = normalized({ ...before, _type: type }, ctx), b = normalized({ ...after, _type: type }, ctx)
  return maybe.filter((k) => !sameValue(a[k], b[k])).map((field) => ({ field, from: a[field], to: b[field] }))
}

/** The names of the top-level fields (system fields included) that differ, of those `ask` names. */
export const changedFields = (ctx: NormalizeCtx, before: Obj, after: Obj, ask: (field: string) => boolean): string[] => changes(ctx, before, after, ask).map((c) => c.field)

// ---------------------------------------------------------------- languages (types with localized fields)
/**
 * What differs outside `allowed` languages, as paths by top-level field: `title.en`, `facts[_key=="a"].label.en`,
 * `price`. Only the value of a localized field under an allowed language may differ. Everything around it stays: an
 * array keeps its items and their order, an object its other fields. Whatever this walk does not know differs.
 */
export function changesOutsideLocales(ctx: NormalizeCtx, type: TypeDef | undefined, before: Obj, after: Obj, allowed: readonly string[]): { field: string; paths: string[] }[] {
  const out: { field: string; paths: string[] }[] = []
  for (const c of changes(ctx, before, after, () => true)) {
    const def = type?.fields.find((f) => f.name === c.field)
    const paths: string[] = []
    if (def) inField(def, c.from, c.to, c.field)
    else paths.push(c.field)
    if (paths.length) out.push({ field: c.field, paths })

    function inField(f: FieldDef, x: unknown, y: unknown, path: string): void {
      if (sameValue(x, y)) return
      if (f.localized) {
        if (!objOrNone(x) || !objOrNone(y)) return void paths.push(path)
        for (const l of keysOf(x, y)) if (!sameValue(x?.[l], y?.[l]) && (!allowed.includes(l) || holdsLanguages(f, x?.[l], ctx) || holdsLanguages(f, y?.[l], ctx))) paths.push(`${path}.${l}`)
        return
      }
      if (f.type === 'array') return inItems(f.of ?? [], x, y, path)
      const fields = subFields(f, ctx)
      if (!fields || !objOrNone(x) || !objOrNone(y)) return void paths.push(path)
      inFields(fields, x, y, path)
    }
    function inFields(fields: FieldDef[], x: Obj | undefined, y: Obj | undefined, path: string): void {
      for (const k of keysOf(x, y)) {
        if (k === '_type' && !(x && y)) continue // the object comes with its first text, or goes with its last
        if (k === '_key' && x && keyless(x)) continue
        const def = fields.find((f) => f.name === k)
        if (def) inField(def, x?.[k], y?.[k], `${path}.${k}`)
        else if (!sameValue(x?.[k], y?.[k])) paths.push(`${path}.${k}`)
      }
    }
    function inItems(members: MemberDef[], x: unknown, y: unknown, path: string): void {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return void paths.push(path)
      x.forEach((a, i) => {
        const b = y[i] as unknown
        if (sameValue(a, b)) return
        const at = isObj(a) && !keyless(a) ? `${path}[_key==${JSON.stringify(a._key)}]` : `${path}[${i}]`
        const member = isObj(a) && isObj(b) && a._type === b._type && (keyless(a) || a._key === b._key) ? members.find((m) => memberTypeName(m) === a._type) : undefined
        const fields = member && subFields(member, ctx)
        // Text blocks included: only a whole localized text is a translator's to change.
        if (fields) inFields(fields, a as Obj, b as Obj, at)
        else paths.push(at)
      })
    }
  }
  return out
}
const objOrNone = (v: unknown): v is Obj | undefined => v === undefined || isObj(v)

/**
 * A value under one language that holds languages itself: a stored field with a language the project no longer has is
 * read as one value of the default language, so a change inside could be one of any language.
 */
function holdsLanguages(f: FieldDef, v: unknown, ctx: NormalizeCtx): boolean {
  return isObj(v) && ctx.locales.some((l) => l in v && !(subFields(f, ctx) ?? []).some((x) => x.name === l))
}

/** Can a value of this field hold texts per language: it is localized, or has a localized field inside? */
export function holdsLocalized(f: FieldDef | MemberDef, schema: SchemaIndex, seen = new Set<string>()): boolean {
  if ((f as FieldDef).localized) return true
  if (schema.get(f.type)?.type === 'object') {
    if (seen.has(f.type)) return false // object types can hold each other
    seen.add(f.type)
  }
  const inside: readonly (FieldDef | MemberDef)[] = f.type === 'array' ? f.of ?? [] : subFields(f, { schema }) ?? []
  return inside.some((x) => holdsLocalized(x, schema, seen))
}
