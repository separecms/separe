// 0.54 (N, TES-449): a note's own properties (`extraProperties`, added by the note type's `editor: { noteProperties: true }`; TES-650).
// Each item is { _key, name, kind, value, options? }: kind is one of PROPERTY_KINDS and value matches it (null or
// missing = empty). Names are unique per document, case-insensitively; at most MAX_EXTRA_PROPERTIES items. The field's
// structure (name, kind from the list) is validated like any array of objects; this adds the checks across items and
// the value per kind. Called from validateDocument (src/schema/validate.ts).
// GROQ reads one with: extraProperties[name == "Owner"][0].value
import type { TypeDef, ValidationIssue } from '../schema/types.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { MAX_EXTRA_PROPERTIES, PROPERTY_KINDS, editorOptions, type PropertyKind } from './expand.ts'

const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/

/** What a value of each kind looks like (messages and hints). */
export const KIND_SHAPES: Record<PropertyKind, string> = {
  text: 'a string', number: 'a number', checkbox: 'true or false', date: 'a date "YYYY-MM-DD" or an ISO date-time',
  url: 'an absolute http(s) or mailto URL (https://…, mailto:…)', select: 'one string (one of options when options are set)',
  multiSelect: 'a list of strings (each one of options when options are set)', person: 'a user id (string)',
  relation: 'a list of weak references [{ "_type": "reference", "_ref": "<document id>", "_weak": true }] (plain ids are accepted on write)',
}

// Security review (notes-pages): web and mail links only (no javascript:, data: or other schemes a link would run).
const URL_SCHEMES = new Set(['http:', 'https:', 'mailto:'])
const isUrl = (v: string) => { try { return URL_SCHEMES.has(new URL(v).protocol) } catch { return false } }

/** null when the value fits the kind, else why not. */
export function propertyValueError(kind: PropertyKind, value: unknown, options?: unknown): string | null {
  if (value === null || value === undefined) return null
  const opts = Array.isArray(options) ? options.filter((o): o is string => typeof o === 'string') : []
  switch (kind) {
    case 'text': case 'person': return typeof value === 'string' ? null : KIND_SHAPES[kind]
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : KIND_SHAPES.number
    case 'checkbox': return typeof value === 'boolean' ? null : KIND_SHAPES.checkbox
    case 'date': return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(value)) ? null : KIND_SHAPES.date
    case 'url': return typeof value === 'string' && isUrl(value) ? null : KIND_SHAPES.url
    case 'select':
      if (typeof value !== 'string') return KIND_SHAPES.select
      return opts.length && !opts.includes(value) ? `one of options (${opts.join(', ')})` : null
    case 'multiSelect': {
      if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return KIND_SHAPES.multiSelect
      const bad = opts.length ? (value as string[]).filter((x) => !opts.includes(x)) : []
      return bad.length ? `values from options (${opts.join(', ')}); not: ${bad.join(', ')}` : null
    }
    case 'relation':
      return Array.isArray(value) && value.every((x) => isObj(x) && typeof x._ref === 'string' && !!x._ref && !x._ref.startsWith('drafts.')) ? null : KIND_SHAPES.relation
  }
}

/**
 * TES-482: relation properties on write: a plain id, a list of ids or of references becomes
 * [{ _type: "reference", _ref, _weak: true }] ("drafts." stripped, each document once). Other kinds are left alone.
 */
export function normalizeExtraProperties(t: TypeDef | undefined, doc: Obj): void {
  if (!editorOptions(t)?.noteProperties || !Array.isArray(doc.extraProperties)) return
  for (const it of doc.extraProperties) {
    if (!isObj(it) || it.kind !== 'relation' || it.value === null || it.value === undefined) continue
    const list = Array.isArray(it.value) ? it.value : [it.value]
    const seen = new Set<string>()
    const out: unknown[] = []
    for (const x of list) {
      const raw = typeof x === 'string' ? x : isObj(x) && typeof x._ref === 'string' ? x._ref : isObj(x) && typeof x._id === 'string' ? x._id : null
      if (raw === null) { out.push(x); continue } // validation reports the shape
      const id = raw.replace(/^doc:/, '').replace(/^drafts\./, '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ ...(isObj(x) && typeof x._key === 'string' ? { _key: x._key } : {}), _type: 'reference', _ref: id, _weak: true })
    }
    it.value = out
  }
}

/** TES-482: the type of a referenced document, for relation properties (unset: targets are not checked). */
export type PropertyLookup = (id: string) => { _type: string } | undefined

/** Validation issues of a note's own properties (none for other types). */
export function extraPropertyIssues(t: TypeDef | undefined, doc: Obj, lookup?: PropertyLookup): ValidationIssue[] {
  if (!editorOptions(t)?.noteProperties) return []
  const list = doc.extraProperties
  if (list === undefined || list === null || !Array.isArray(list)) return [] // the array shape is the field validator's job
  const out: ValidationIssue[] = []
  if (list.length > MAX_EXTRA_PROPERTIES) {
    out.push({ path: 'extraProperties', keyedPath: 'extraProperties', code: 'max', level: 'error', received: list.length,
      message: `At most ${MAX_EXTRA_PROPERTIES} page properties (this document has ${list.length})`,
      hint: 'Remove properties you do not need, or add a schema field to the type for values every page has' })
  }
  const seen = new Map<string, number>()
  list.forEach((it, i) => {
    if (!isObj(it)) return
    const key = typeof it._key === 'string' ? it._key : undefined
    const at = (sub: string) => ({ path: `extraProperties[${i}].${sub}`, keyedPath: key ? `extraProperties[_key=="${key}"].${sub}` : `extraProperties[${i}].${sub}` })
    const name = typeof it.name === 'string' ? it.name.trim() : ''
    if (name) {
      const low = name.toLowerCase()
      const first = seen.get(low)
      if (first !== undefined) {
        out.push({ ...at('name'), code: 'duplicate_property', level: 'error', received: it.name,
          message: `Another property is named "${(list[first] as Obj).name}" (names are unique, ignoring case)`, hint: 'Rename one of them or merge their values' })
      } else seen.set(low, i)
    }
    const kind = it.kind as PropertyKind
    if (!(PROPERTY_KINDS as readonly unknown[]).includes(kind)) return // reported by the field's list rule
    const err = propertyValueError(kind, it.value, it.options)
    if (err) {
      out.push({ ...at('value'), code: 'property_value', level: 'error', received: it.value,
        message: `A ${kind} property holds ${KIND_SHAPES[kind]}`, hint: `Set value to ${err}, null to clear it, or change kind` })
    }
    // TES-482: a relation's targets: of an allowed type (`to`, when set); a missing target is a warning (weak references).
    if (kind === 'relation' && !err && Array.isArray(it.value)) {
      const to = Array.isArray(it.to) ? it.to.filter((x): x is string => typeof x === 'string') : []
      it.value.forEach((r, j) => {
        const ref = (r as Obj)._ref as string
        const rk = typeof (r as Obj)._key === 'string' ? `[_key=="${(r as Obj)._key}"]` : `[${j}]`
        const target = lookup?.(ref)
        const where = { path: `extraProperties[${i}].value[${j}]`, keyedPath: `${at('value').keyedPath}${rk}` }
        if (lookup && !target) out.push({ ...where, code: 'reference_missing', level: 'warning', received: ref, message: 'Referenced document does not exist' })
        else if (target && to.length && !to.includes(target._type)) {
          out.push({ ...where, code: 'reference_type', level: 'error', received: target._type, message: `This relation must point to one of: ${to.join(', ')}`,
            hint: `Find candidates with: *[_type in ${JSON.stringify(to)}]{_id, title, name}` })
        }
      })
    }
    if (it.to !== undefined && it.to !== null && kind !== 'relation') {
      out.push({ ...at('to'), code: 'property_value', level: 'warning', received: it.to, message: `to is used by relation properties only; this one is ${kind}`, hint: 'Remove to, or change kind to relation' })
    }
    if (it.options !== undefined && it.options !== null && kind !== 'select' && kind !== 'multiSelect') {
      out.push({ ...at('options'), code: 'property_value', level: 'warning', received: it.options,
        message: `options are used by select and multiSelect properties only; this one is ${kind}`, hint: 'Remove options, or change kind to select' })
    }
  })
  return out
}
