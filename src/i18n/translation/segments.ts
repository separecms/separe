// WS-T (TES-246): translation units and segments of a document.
//
// A *unit* is the smallest value Separe writes back as a whole:
//  - field-level types: one localized field (its value in the target locale), wherever it sits (nested objects, page
//    builder sections);
//  - document-level types: one top-level translatable field of the translation document.
// A *segment* is one string inside a unit: a string or text value, or one Portable Text block (as inline Markdown when
// it carries marks or links). Segment ids are stable paths: `title`, `seo.description`, `body/[_key=="k1"]`
// (unit path, then the path inside the unit's value).
//
// Fields are skipped when they are not translatable (`options.translate` "copy" or "ignore", enums, numbers, references, slugs…) or when
// their translate setting (`options.translate`, workstream K) is `copy` or `ignore`.
import type { FieldDef, MemberDef, TypeDef } from '../../schema/types.ts'
import { memberTypeName, type SchemaIndex } from '../../schema/builtins.ts'
import { isTranslatableField } from '../../schema/i18n.ts'
import { blockToInlineMarkdown, inlineBlock, type Block } from '../../content/markdown.ts'
import { formatPath, getPath, parsePath, setPath, type Seg } from '../../content/paths.ts'
import { newKey } from '../../lib/ids.ts'
import { clone, isObj, type Obj } from '../../lib/json.ts'

type SegmentFormat = 'text' | 'markdown'
export interface Segment { id: string; unit: string; sub: Seg[]; text: string; format: SegmentFormat }
export interface Unit {
  /** Path string of the unit (`title`, `sections[_key=="a"].heading`). */
  id: string
  /** Path from the document root to the localized field (field mode) or the top-level field (document mode). */
  path: Seg[]
  /** The value in the source locale. */
  source: unknown
  /** The current value in the target locale (field mode: `field[target]`; document mode: the translation's field). */
  target: unknown
  segments: Segment[]
}
export type Mode = 'field' | 'document'

/** K's per-field translate setting (`options.translate`), read defensively until it lands on main. */
export function translateMode(f: FieldDef | MemberDef): 'translate' | 'copy' | 'ignore' | undefined {
  const v = (f.options as Record<string, unknown> | undefined)?.translate
  return v === 'translate' || v === 'copy' || v === 'ignore' ? v : undefined
}

function wantsTranslation(f: FieldDef | MemberDef, schema: SchemaIndex): boolean {
  if (f.type === 'slug') return false
  const mode = translateMode(f)
  if (mode === 'copy' || mode === 'ignore') return false
  if (mode === 'translate') return true
  return isTranslatableField(f, schema)
}

const fieldsOf = (def: FieldDef | MemberDef, schema: SchemaIndex): FieldDef[] | undefined => {
  if (def.fields?.length) return def.fields
  const named = schema.get(def.type)
  return named && named.type === 'object' ? named.fields : undefined
}
const membersOf = (def: FieldDef | MemberDef, schema: SchemaIndex): MemberDef[] | undefined => {
  if (def.of?.length) return def.of
  const named = schema.get(def.type) as { of?: MemberDef[] } | undefined
  return named?.of
}

const isBlock = (v: unknown): v is Block => isObj(v) && v._type === 'block' && Array.isArray(v.children)
// TES-482: a block with an inline object (a mention) is translated as Markdown too, so the object survives the round trip.
const hasMarks = (b: Block) => (b.markDefs?.length ?? 0) > 0 || b.children.some((s) => (s.marks?.length ?? 0) > 0 || (s._type as string) !== 'span')
const isEmpty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0)

/** Strings and blocks inside one value, with their path relative to the value. */
function collect(def: FieldDef | MemberDef, value: unknown, schema: SchemaIndex, sub: Seg[], unit: string, out: Segment[], depth = 0) {
  if (depth > 16 || value == null) return
  const push = (text: string, format: SegmentFormat) => {
    if (!text.trim()) return
    out.push({ id: sub.length ? `${unit}/${formatPath(sub)}` : unit, unit, sub: [...sub], text, format })
  }
  if (typeof value === 'string') return push(value, 'text')
  if (isBlock(value)) return push(hasMarks(value) ? blockToInlineMarkdown(value) : value.children.map((s) => s.text ?? '').join(''), hasMarks(value) ? 'markdown' : 'text')
  if (Array.isArray(value)) {
    const of = membersOf(def, schema) ?? []
    value.forEach((item, i) => {
      const seg: Seg = isObj(item) && typeof item._key === 'string' ? { kind: 'key', key: item._key } : { kind: 'index', index: i }
      if (isBlock(item)) return collect(def, item, schema, [...sub, seg], unit, out, depth + 1)
      const m = isObj(item)
        ? of.find((x) => memberTypeName(x) === item._type) ?? (of.length === 1 ? of[0] : undefined)
        : of.find((x) => x.type === typeof item) ?? (of.length === 1 ? of[0] : undefined)
      if (m && wantsTranslation(m, schema)) collect(m, item, schema, [...sub, seg], unit, out, depth + 1)
    })
    return
  }
  if (isObj(value)) {
    // Images and files can carry translatable sub-fields (alt, caption); references and slugs never.
    if (value._type === 'slug' || value._type === 'reference') return
    const fields = fieldsOf(def, schema) ?? (typeof value._type === 'string' ? fieldsOf({ name: '', type: value._type }, schema) : undefined)
    // `localized` fields inside are plain values here: field mode collects inside one locale's value (where nothing is
    // localized), and a document-level type is in one language (0.44, TES-421: the `seo` texts of a post).
    for (const f of fields ?? []) {
      if (value[f.name] === undefined || !wantsTranslation(f, schema)) continue
      collect(f, value[f.name], schema, [...sub, { kind: 'field', name: f.name }], unit, out, depth + 1)
    }
  }
}

/**
 * Units of a document.
 *  - field mode (`localized: true` fields): source = `value[sourceLocale]`, target = `value[targetLocale]`.
 *  - document mode (`i18n: "document"` types): source = the source document's fields; `targetDoc` is the existing
 *    translation, if any.
 */
export function unitsOf(opts: { doc: Obj; type: TypeDef; schema: SchemaIndex; mode: Mode; sourceLocale: string; targetLocale: string; targetDoc?: Obj | null }): Unit[] {
  const { doc, type, schema, mode, sourceLocale, targetLocale } = opts
  const out: Unit[] = []
  if (mode === 'document') {
    for (const f of type.fields) {
      if (f.name.startsWith('_') || doc[f.name] === undefined || f.localized || !wantsTranslation(f, schema)) continue
      const segments: Segment[] = []
      collect(f, doc[f.name], schema, [], f.name, segments)
      if (segments.length) out.push({ id: f.name, path: [{ kind: 'field', name: f.name }], source: doc[f.name], target: opts.targetDoc?.[f.name], segments })
    }
    return out
  }
  const walk = (fields: FieldDef[], value: Obj, path: Seg[], depth: number) => {
    if (depth > 12) return
    for (const f of fields) {
      const v = value[f.name]
      if (v === undefined || v === null) continue
      const mode = translateMode(f)
      if (mode === 'copy' || mode === 'ignore') continue
      const here: Seg[] = [...path, { kind: 'field', name: f.name }]
      if (f.localized) {
        if (!isObj(v) || !wantsTranslation({ ...f, localized: false }, schema)) continue
        const id = formatPath(here)
        const segments: Segment[] = []
        collect({ ...f, localized: false }, v[sourceLocale], schema, [], id, segments)
        if (segments.length) out.push({ id, path: here, source: v[sourceLocale], target: v[targetLocale], segments })
        continue
      }
      if (Array.isArray(v)) {
        const of = membersOf(f, schema) ?? []
        v.forEach((item, i) => {
          if (!isObj(item)) return
          const m = of.find((x) => memberTypeName(x) === item._type) ?? (of.length === 1 ? of[0] : undefined)
          const sub = m && fieldsOf(m, schema)
          if (sub) walk(sub, item, [...here, typeof item._key === 'string' ? { kind: 'key', key: item._key } : { kind: 'index', index: i }], depth + 1)
        })
      } else if (isObj(v)) {
        const sub = fieldsOf(f, schema)
        if (sub) walk(sub, v, here, depth + 1)
      }
    }
  }
  walk(type.fields, doc, [], 0)
  return out
}

/** Does this unit still need a translation (its target value is empty)? */
export const unitMissing = (u: Unit) => isEmpty(u.target)

/** A copy of the unit's source value with every segment replaced. Returns undefined when a segment has no translation. */
export function translateUnit(u: Unit, lookup: (s: Segment) => string | undefined): unknown {
  const holder: Obj = { v: clone(u.source) }
  for (const s of u.segments) {
    const t = lookup(s)
    if (t === undefined) return undefined
    const path: Seg[] = [{ kind: 'field', name: 'v' }, ...s.sub]
    const cur = getPath(holder, path)
    if (isBlock(cur)) {
      const rebuilt: Block = s.format === 'markdown' ? inlineBlock(t, cur.style ?? 'normal') : { ...cur, markDefs: [], children: [{ _type: 'span', _key: newKey(), text: t, marks: [] }] }
      const next: Obj = { ...cur, markDefs: rebuilt.markDefs, children: rebuilt.children, _key: cur._key }
      setPath(holder, path, next)
    } else setPath(holder, path, t)
  }
  return holder.v
}

/**
 * Apply translated units to a document: returns the top-level fields to `set` (whole values, so the write is one
 * patch). Field mode writes `value[targetLocale]` inside a copy of the document's field; document mode writes the
 * translated value as the field of the translation.
 */
export function applyUnits(doc: Obj, units: { unit: Unit; value: unknown }[], mode: Mode, targetLocale: string): Obj {
  const out: Obj = {}
  for (const { unit, value } of units) {
    const top = (unit.path[0] as { name: string }).name
    if (mode === 'document') { out[top] = value; continue }
    if (!(top in out)) out[top] = clone(doc[top])
    const root: Obj = { [top]: out[top] }
    const holder = getPath(root, unit.path)
    if (isObj(holder)) holder[targetLocale] = value
    else setPath(root, unit.path, { [targetLocale]: value })
    out[top] = root[top]
  }
  return out
}

/** Field mode: restore the target-locale values of units (`value: null` removes the locale). Returns the top-level fields to set. */
export function revertLocalized(doc: Obj, list: { path: string; value: unknown }[], targetLocale: string): Obj {
  const out: Obj = {}
  for (const r of list) {
    const segs = parsePath(r.path)
    const top = (segs[0] as { name: string }).name
    if (!(top in out)) out[top] = clone(doc[top])
    const holder = getPath({ [top]: out[top] }, segs)
    if (!isObj(holder)) continue
    if (r.value === null || r.value === undefined) delete holder[targetLocale]
    else holder[targetLocale] = clone(r.value)
  }
  return out
}

