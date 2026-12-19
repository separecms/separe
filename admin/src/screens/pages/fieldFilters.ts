// TES-863: the fields of a view as first-level entries of a Content list's Filter menu ("Categories", "Tags", "Status",
// "Free to read"), each with a value picker: "is any of" and "is none of" a set of values. They are no new filter model:
// an entry reads and writes the open view's own filter rows (the ones Advanced edits, screens/pages/fields.ts), so the
// server evaluates them as before, Save view keeps them and the URL's `filter` carries them.
//
//   any of [a]        { field, op: pos, value: a }              (pos: `in` for a list, `==` for one value)
//   any of [a, b]     { any: [{ field, op: pos, value: a }, …] } (an OR group, at most VIEW_LIMITS.group values)
//   none of [a, b]    { field, op: neg, value: a }, { field, op: neg, value: b }   (neg: `!in` or `!=`)
//   Not set           { field, op: '!defined' }                 (in "any of"; a boolean's "No" is `false`, "Yes" `true`)
//
// A row that has another shape (a `match`, a date comparison, an OR group across fields) stays with Advanced. Pure (type
// imports only), so test/content-filter-fields.test.ts runs it under node.

/** A view field as far as the entries go (screens/pages/fields.ts ViewField). */
export interface EntryField {
  id: string
  label: string
  builder: { kind: string; list?: { value: string; title: string }[]; refTypes?: string[]; localized?: boolean }
  ops: readonly string[]
  person?: 'one' | 'many'
  status?: true
}
export type EntryKind = 'ref' | 'refs' | 'list' | 'strings' | 'boolean' | 'person' | 'persons' | 'sites'
export interface FieldEntry {
  /** The view field id (the filter rows' `field`). */
  id: string
  label: string
  kind: EntryKind
  /** One line under the label in the Filter menu. */
  hint: string
  /** The operator of "is any of" (`in`, `==`; booleans: `true` / `false`). */
  pos: string
  /** The operator of "is none of" (null: the entry has none, a boolean). */
  neg: string | null
  /** "Not set" can be picked (`!defined`). */
  notSet: boolean
  /** A closed set of values (options, the status, a boolean, a list of strings with options). */
  values?: { value: string; label: string }[]
  /** Values are numbers (a number field with options). */
  numeric?: boolean
  /** Document types a reference points to. */
  refTypes?: string[]
}
/** The value "Not set" (`!defined`). */
export const NOT_SET = '__unset'
/** The OR group's limit (src/views/types.ts VIEW_LIMITS.group): "is any of" takes at most this many values. */
export const MAX_ANY = 10
/** The filter bar's dimension id of an entry. */
export const entryDimId = (id: string) => `field-${id}`

export interface DimValue { in: string[]; not: string[] }
type Cond = { field: string; op: string; value?: unknown }
export type FilterItem = Cond | { any: Cond[] }
const isGroup = (x: FilterItem): x is { any: Cond[] } => Array.isArray((x as { any?: unknown }).any)

const BOOL = [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]

/** The entry of a view field, or null when the field is not one (a text, a date, a computed value, the language). */
export function entryOf(f: EntryField): FieldEntry | null {
  const b = f.builder
  if (f.id === '_lang' || b.localized) return null // the language is the list's own Language entry
  const has = (op: string) => f.ops.includes(op)
  const base = { id: f.id, label: f.label, notSet: has('!defined') }
  const make = (kind: EntryKind, pos: string, neg: string | null, hint: string, extra: Partial<FieldEntry> = {}): FieldEntry | null =>
    has(pos) ? { ...base, kind, pos, neg: neg && has(neg) ? neg : null, hint, ...extra } : null
  const list = b.list?.length ? b.list.map((x) => ({ value: String(x.value), label: x.title || String(x.value) })) : undefined
  if (f.status) return make('list', '==', '!=', 'Draft, changed or published', { values: list, notSet: false })
  if (f.id === '_sites') return make('sites', 'in', '!in', 'The websites it shows on')
  if (f.person === 'one') return make('person', '==', '!=', 'Me or a member of the project')
  if (f.person === 'many') return make('persons', 'in', '!in', 'Me or a member of the project')
  switch (b.kind) {
    case 'references': case 'byline': return make('refs', 'in', '!in', 'Documents it links to', { refTypes: b.refTypes ?? [] })
    case 'reference': return make('ref', '==', '!=', 'The document it links to', { refTypes: b.refTypes ?? [] })
    case 'strings': return make('strings', 'in', '!in', list ? 'One of its options' : 'Its values, as people typed them', list ? { values: list } : {})
    case 'string': return list ? make('list', '==', '!=', 'One of its options', { values: list }) : null
    case 'number': return list ? make('list', '==', '!=', 'One of its options', { values: list, numeric: true }) : null
    case 'boolean': return has('true') && has('false') ? { ...base, kind: 'boolean', pos: 'true', neg: null, hint: 'Yes, no or not set', values: BOOL } : null
    default: return null
  }
}

/** The entries of a view's fields: the shown columns first (in their order), then the other fields. */
export function fieldEntries(fields: readonly EntryField[], shown: readonly string[]): FieldEntry[] {
  const all = fields.map(entryOf).filter((e): e is FieldEntry => !!e)
  const rank = (e: FieldEntry) => { const i = shown.indexOf(e.id); return i < 0 ? shown.length + all.indexOf(e) : i }
  return [...all].sort((a, b) => rank(a) - rank(b))
}

const present = (v: unknown) => v !== undefined && v !== null && v !== ''
/** The value a condition picks in "is any of", or null when it is not the entry's. */
function posValue(e: FieldEntry, c: Cond): string | null {
  if (c.field !== e.id) return null
  if (c.op === '!defined') return e.notSet ? NOT_SET : null
  if (e.kind === 'boolean') return c.op === 'true' || c.op === 'false' ? c.op : null
  return c.op === e.pos && present(c.value) ? String(c.value) : null
}
/** The value a condition leaves out in "is none of", or null. */
function negValue(e: FieldEntry, c: Cond): string | null {
  return c.field === e.id && e.neg && c.op === e.neg && present(c.value) ? String(c.value) : null
}

/**
 * The rows of `filter` an entry stands for (their indexes) and its value: the first "any of" row (one condition or an OR
 * group of the entry's conditions) and every "none of" row.
 */
export function readEntry(filter: readonly FilterItem[], e: FieldEntry): { value: DimValue | null; rows: number[] } {
  let pos: string[] | null = null
  const not: string[] = []
  const rows: number[] = []
  filter.forEach((it, i) => {
    if (isGroup(it)) {
      if (pos) return
      const vs = it.any.map((c) => posValue(e, c))
      if (vs.length && vs.every((v): v is string => v !== null)) { pos = [...new Set(vs)]; rows.push(i) }
      return
    }
    const v = posValue(e, it)
    if (v !== null && !pos) { pos = [v]; rows.push(i); return }
    const n = negValue(e, it)
    if (n !== null) { not.push(n); rows.push(i) }
  })
  const value = pos || not.length ? { in: pos ?? [], not } : null
  return { value, rows }
}

/** The condition of one "any of" value. */
function posCond(e: FieldEntry, v: string): Cond {
  if (v === NOT_SET) return { field: e.id, op: '!defined' }
  if (e.kind === 'boolean') return { field: e.id, op: v === 'true' ? 'true' : 'false' }
  return { field: e.id, op: e.pos, value: e.numeric && Number.isFinite(Number(v)) ? Number(v) : v }
}

/** The view's filter with the entry's rows replaced by `value` (null: removed); other rows keep their place. */
export function writeEntry<T extends FilterItem>(filter: readonly T[], e: FieldEntry, value: DimValue | null): T[] {
  const { rows } = readEntry(filter, e)
  const at = rows.length ? rows[0] : filter.length
  const out: FilterItem[] = []
  const pos = [...new Set(value?.in ?? [])].slice(0, MAX_ANY)
  if (pos.length === 1) out.push(posCond(e, pos[0]))
  else if (pos.length > 1) out.push({ any: pos.map((v) => posCond(e, v)) })
  if (e.neg) for (const v of new Set(value?.not ?? [])) if (v !== NOT_SET) out.push({ field: e.id, op: e.neg, value: e.numeric && Number.isFinite(Number(v)) ? Number(v) : v })
  const kept = filter.filter((_, i) => !rows.includes(i))
  const before = filter.slice(0, at).filter((_, i) => !rows.includes(i)).length
  return [...kept.slice(0, before), ...(out as T[]), ...kept.slice(before)]
}

/** The rows no entry stands for: what Advanced counts (and its chip's × removes). */
export function advancedRows(filter: readonly FilterItem[], entries: readonly FieldEntry[]): number[] {
  const taken = new Set(entries.flatMap((e) => readEntry(filter, e).rows))
  return filter.map((_, i) => i).filter((i) => !taken.has(i))
}

/**
 * TES-863: a chart group as an entry's value (a click on a bar opens the list filtered to it): null is "Not set", a
 * boolean "Yes" or "No", a reference its document id. Null when the group cannot be a filter ("Other").
 */
export function groupValue(e: FieldEntry, value: unknown): string | null {
  if (value === null || value === undefined) return e.notSet || e.kind === 'boolean' ? NOT_SET : null
  if (value === '__other') return null
  if (typeof value === 'boolean') return e.kind === 'boolean' ? String(value) : null
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null
}
