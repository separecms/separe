// TES-950: the parts of a value that changed. An object or a list goes down to its leaves (the text, the picture, the
// reference a person edits), each named by the titles of the fields on the way ("SEO › Tagline › English"); parts that
// are the same are left out. The schema gives titles, languages and options; without a field (a value the type does not
// describe, a review that only has the values) the keys are read as labels. Rich text, references and pictures stay
// whole: they have views of their own. No React and only plain imports: test/value-diff.test.ts runs it under Node.
import { CREDIT_TYPE, bylineRoles } from './byline.ts'
import { sentenceCase } from './labels.ts'
import { dateOnly, fullDate } from './time.ts'
import type { ValueReader } from './value-text.ts'

/** What the walk reads of a field or a list member (lib/schema-types FieldDef and MemberDef fit). */
export interface DiffField {
  name?: string; title?: string; type: string; localized?: boolean
  fields?: DiffField[]; of?: DiffField[]
  options?: unknown
}
export interface DiffSchema {
  types?: readonly { name: string; title?: string; type: string; fields?: DiffField[] }[]
  locales?: readonly { id: string; title: string }[]
  defaultLocale?: string
}
/** One changed part: the titles that lead to it (none: the value itself). */
export interface ChangedPart {
  /** Keys on the way, unique in the value. */
  path: string[]
  titles: string[]
  before: unknown
  after: unknown
  field?: DiffField
  /** The items are the same, in another order (`before` and `after` are their names). */
  order?: boolean
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const none = (v: unknown) => v === null || v === undefined
const empty = (v: unknown) => none(v) || v === '' || (Array.isArray(v) && !v.length)
const plain = (v: unknown) => typeof v !== 'object' || v === null
const MAX_DEPTH = 10

/** Two JSON values are the same: missing and null are one, and the order of an object's keys does not count. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (none(a) && none(b))) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]))
  if (!isObj(a) || !isObj(b)) return false
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => sameValue(a[k], b[k]))
}

export const isRichText = (v: unknown): v is unknown[] => Array.isArray(v) && v.some((b) => isObj(b) && b._type === 'block')
/** What a reference or a picture points at; null for anything else. */
export const pointsAt = (v: unknown): string | null => {
  if (!isObj(v)) return null
  const id = isObj(v.asset) ? v.asset._ref : v._ref
  return typeof id === 'string' ? id.replace(/^drafts\./, '') : null
}
/** The ids a value refers to, at any depth (their titles are asked for at once). */
export function idsIn(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) idsIn(x, out)
  else if (isObj(v)) { const id = typeof v._ref === 'string' ? pointsAt(v) : null; if (id) out.add(id); for (const x of Object.values(v)) if (!plain(x)) idsIn(x, out) }
  return out
}

const titleOf = (f: DiffField | undefined, key: string) => f?.title || sentenceCase(key)
const named = (s: DiffSchema, name: string) => s.types?.find((t) => t.name === name)
const fieldsOf = (f: DiffField | undefined, s: DiffSchema): DiffField[] => {
  if (!f) return []
  if (f.fields) return f.fields
  const t = named(s, f.type)
  return t?.type === 'object' ? t.fields ?? [] : []
}
const memberOf = (f: DiffField | undefined, item: unknown): DiffField | undefined => {
  // A byline's credits are not in the schema (the field type defines them): a person and a role with its title.
  if (f?.type === 'byline') return { name: CREDIT_TYPE, title: 'Credit', type: 'object', fields: [{ name: 'person', title: 'Person', type: 'reference' }, { name: 'role', title: 'Role', type: 'string', options: { list: bylineRoles(f as Parameters<typeof bylineRoles>[0]) } }] }
  const of = f?.of ?? []
  const type = isObj(item) ? item._type : undefined
  return of.find((m) => (m.name || m.type) === type) ?? (of.length === 1 ? of[0] : undefined)
}
/** A value per language: `{ en, de }` of a localized field, or of any object whose keys are all languages here. */
function languages(v: unknown, f: DiffField | undefined, s: DiffSchema): Obj | null {
  if (!isObj(v) || '_type' in v || '_key' in v) return null
  if (f?.localized) return v
  const keys = Object.keys(v)
  return !f && keys.length > 0 && keys.every((k) => s.locales?.some((l) => l.id === k)) ? v : null
}

/** The option titles of a field with a list of choices. */
function optionTitle(f: DiffField | undefined, v: unknown): string | null {
  const list = isObj(f?.options) ? f.options.list : undefined
  if (!Array.isArray(list)) return null
  const o = list.find((x) => isObj(x) && x.value === v)
  return isObj(o) && typeof o.title === 'string' ? o.title : null
}
/** A value the editor shows in other words than it stores: an option's title, a date, Yes and No, a slug's text. Null: as it is. */
export function shownText(v: unknown, f?: DiffField): string | null {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'string' || typeof v === 'number') {
    const o = optionTitle(f, v)
    if (o) return o
    if (typeof v === 'string' && (f?.type === 'date' || f?.type === 'datetime') && !Number.isNaN(Date.parse(v))) return f.type === 'date' ? dateOnly(v) : fullDate(v)
    return null
  }
  if (Array.isArray(v) && v.length && v.every((x) => plain(x) && !none(x))) return v.map((x) => shownText(x, memberOf(f, x) && { ...memberOf(f, x)!, options: memberOf(f, x)!.options ?? f?.options }) ?? String(x)).join(', ')
  if (isObj(v) && typeof v.current === 'string' && Object.keys(v).every((k) => k === 'current' || k === '_type')) return v.current
  return null
}
/** A changed text is marked word by word only when it is prose; a date, a choice or a number is replaced as a whole. */
export const isProse = (v: unknown, f?: DiffField): boolean => none(v) || v === '' || Array.isArray(v) || (typeof v === 'string' && shownText(v, f) === null)

/** How `valueText` reads a value of `f`: field titles, languages, options, dates and the titles of references (`ref`). */
export function readerOf(f: DiffField | undefined, s: DiffSchema, ref?: ValueReader['ref']): ValueReader {
  return {
    ref,
    text: (v) => shownText(v, f),
    key: (k) => {
      if (f?.localized || !f) { const l = s.locales?.find((x) => x.id === k); if (l) return { title: l.title, reader: readerOf(f && { ...f, localized: false }, s, ref) } }
      const x = fieldsOf(f, s).find((y) => y.name === k)
      return { title: titleOf(x, k), reader: readerOf(x, s, ref) }
    },
    item: (v) => readerOf(memberOf(f, v), s, ref),
  }
}

/** An item of a list in words: its title (or name, label, heading …), else the title of its type, with its position. */
function itemTitle(item: unknown, index: number, f: DiffField | undefined, s: DiffSchema): string {
  const m = memberOf(f, item)
  const kind = m && (m.title || named(s, m.type)?.title || (m.name ? sentenceCase(m.name) : '')) || (isObj(item) && typeof item._type === 'string' && !['object', 'reference'].includes(item._type) ? sentenceCase(item._type) : '')
  let name = ''
  if (isObj(item)) for (const k of ['title', 'name', 'label', 'heading', 'question', 'text']) {
    const v = item[k], t = isObj(v) ? v[s.defaultLocale ?? ''] ?? Object.values(v).find((x) => typeof x === 'string') : v
    if (typeof t === 'string' && t.trim()) { name = t.trim(); break }
  }
  const at = `${kind || 'Item'} ${index + 1}`
  return name ? `${at} (${name.length > 60 ? `${name.slice(0, 60)}…` : name})` : at
}

/** The parts of a value that changed between `before` and `after`, in the order of the form. */
export function changedParts(before: unknown, after: unknown, field?: DiffField, schema: DiffSchema = {}): ChangedPart[] {
  const out: ChangedPart[] = []
  const walk = (a: unknown, b: unknown, f: DiffField | undefined, path: string[], titles: string[]) => {
    if (sameValue(a, b)) return
    const leaf = (x: unknown = a, y: unknown = b) => { out.push({ path, titles, before: x, after: y, field: f }) }
    if (f?.type === 'json' || path.length > MAX_DEPTH) return leaf()

    const la = languages(a, f, schema), lb = languages(b, f, schema)
    if ((la || lb) && (la || none(a) || f?.localized) && (lb || none(b) || f?.localized)) {
      // A plain value of a localized field counts as the default language's.
      const map = (v: unknown, l: Obj | null): Obj => l ?? (none(v) ? {} : { [schema.defaultLocale ?? 'en']: v })
      const A = map(a, la), B = map(b, lb)
      const known = (schema.locales ?? []).map((l) => l.id)
      for (const k of new Set([...known, ...Object.keys(A), ...Object.keys(B)])) walk(A[k], B[k], f && { ...f, localized: false }, [...path, k], [...titles, schema.locales?.find((l) => l.id === k)?.title ?? k])
      return
    }
    if (isRichText(a) || isRichText(b)) return leaf()

    if ((Array.isArray(a) || none(a)) && (Array.isArray(b) || none(b))) {
      const A = (a ?? []) as unknown[], B = (b ?? []) as unknown[]
      if (A.every(plain) && B.every(plain)) return leaf()
      const ref = [...A, ...B].every((x) => pointsAt(x) !== null)
      if (ref && !sameValue(A.map(pointsAt), B.map(pointsAt))) leaf()
      const keyed = [...A, ...B].every((x) => isObj(x) && typeof x._key === 'string')
      const keyOf = (x: unknown, i: number) => (keyed ? String((x as Obj)._key) : String(i))
      const am = new Map(A.map((x, i) => [keyOf(x, i), x])), bm = new Map(B.map((x, i) => [keyOf(x, i), x]))
      const title = (x: unknown, list: unknown[]) => itemTitle(x, list.indexOf(x), f, schema)
      // New and changed items where they are now, then the removed ones.
      for (const [k, y] of bm) {
        const x = am.get(k)
        if (x === undefined ? ref : false) continue
        const m = memberOf(f, y)
        if (x === undefined || (isObj(x) && isObj(y) && x._type !== y._type)) out.push({ path: [...path, k], titles: [...titles, title(y, B)], before: x, after: y, field: m })
        else if (ref) walk({ ...(x as Obj), asset: undefined, _ref: undefined }, { ...(y as Obj), asset: undefined, _ref: undefined }, m, [...path, k], [...titles, title(y, B)])
        else walk(x, y, m, [...path, k], [...titles, title(y, B)])
      }
      if (ref) return
      for (const [k, x] of am) if (!bm.has(k)) out.push({ path: [...path, k], titles: [...titles, title(x, A)], before: x, after: undefined, field: memberOf(f, x) })
      const stay = (m: Map<string, unknown>, other: Map<string, unknown>) => [...m.keys()].filter((k) => other.has(k))
      if (keyed && !sameValue(stay(am, bm), stay(bm, am))) {
        const names = (list: string[]) => list.map((k) => itemTitle(bm.get(k), B.indexOf(bm.get(k)), f, schema)).join(', ')
        out.push({ path: [...path, '#order'], titles: [...titles, 'Order'], before: names(stay(am, bm)), after: names(stay(bm, am)), order: true })
      }
      return
    }

    if ((isObj(a) || none(a)) && (isObj(b) || none(b))) {
      const A = (a ?? {}) as Obj, B = (b ?? {}) as Obj
      if (a && b && A._type && B._type && A._type !== B._type) return leaf()
      if ([A, B].some((x) => typeof x._ref === 'string' || typeof x.current === 'string')) return leaf()
      const fields = fieldsOf(f, schema)
      if (pointsAt(A) !== pointsAt(B)) out.push({ path: [...path, 'asset'], titles, before: A.asset ? { asset: A.asset } : undefined, after: B.asset ? { asset: B.asset } : undefined, field: f })
      const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => !k.startsWith('_') && k !== 'asset')
      const rank = (k: string) => { const i = fields.findIndex((x) => x.name === k); return i < 0 ? fields.length : i }
      for (const k of keys.sort((x, y) => rank(x) - rank(y))) { const x = fields.find((y) => y.name === k); walk(A[k], B[k], x, [...path, k], [...titles, titleOf(x, k)]) }
      return
    }
    leaf()
  }
  walk(before, after, field, [], [])
  // An empty text that became no value at all is not a change a person made.
  return out.filter((p) => !(empty(p.before) && empty(p.after)))
}
