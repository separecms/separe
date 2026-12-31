// VV: the Query page's visual builder. A form state (type, filters, order, slice, projection) that writes GROQ-lite;
// the GROQ text stays the source of truth that runs. Pure functions over the resolved schema: no React, no network,
// so test/query-builder.test.ts runs this file under plain Node (structural types only; the one import is relative).
// 0.54: the operators and the conditions they write live in src/query/filter-ops.ts, shared with saved database views.
import { filterCondition, filterOpsFor, opNeedsValue, sortableKind, type FilterKind, type FilterOp } from '../../../../src/query/filter-ops.ts' // relative: test/ imports this file under Node
import { sentenceCase } from '../../lib/labels.ts' // TES-472
import { TITLE_FIELDS } from '../../lib/title-field.ts'

/** The parts of a schema field the builder reads (admin/src/lib/types.ts FieldDef / MemberDef). */
export interface FieldLike {
  name?: string; type: string; title?: string; localized?: boolean; hidden?: unknown
  options?: { list?: unknown[] } & Record<string, unknown>
  fields?: FieldLike[]; of?: FieldLike[]; to?: { type: string }[]
}
export interface TypeLike { name: string; type: string; title?: string; i18n?: string; fields?: FieldLike[] }
export interface SchemaLike { types: TypeLike[] }
export interface LocaleLike { id: string; title?: string }

export type Kind = FilterKind
/** FilterOp, plus `within` (a date in a period), which only saved database views offer (TES-487). */
export type Op = FilterOp | 'within'
export interface Choice { value: string; title: string }
/** A field the builder can filter, sort or project on. `path` is the GROQ path without a language. */
export interface BuilderField {
  path: string; label: string; kind: Kind
  /** Field-level localization: the value is a `{ en, sk }` map. */
  localized?: boolean
  /** options.list (or the project's locales for `_lang`, the document types for `_type`). */
  list?: Choice[]
  /** Reference targets. */
  refTypes?: string[]
  /** A top-level field (or a system field): the projection offers it. */
  top: boolean
  system?: boolean
}

export interface Filter { field: string; op: Op; value: string }
export interface Sort { field: string; dir: 'asc' | 'desc' }
/** A projected field. `expand` dereferences a reference (→) with these fields of the target; `image: 'url'` gives URL and alt. */
export interface Shown { field: string; expand?: string[]; image?: 'url' }
export interface BuilderState {
  /** Document type, '' = any type. */
  type: string
  filters: Filter[]
  order: Sort[]
  /** null = no slice (every match). */
  limit: number | null
  offset: number
  /** Spread every attribute (`...`). */
  all: boolean
  pick: Shown[]
  /** Language for localized fields and alt text. */
  lang: string
  /** Emit values as $params (cacheable) instead of literals. */
  params: boolean
}

export interface BuilderContext { schema: SchemaLike; locales: LocaleLike[]; defaultLocale: string; /** readable document types */ types: string[] }

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const STRINGY = new Set(['string', 'text', 'url', 'email', 'color', 'country', 'time'])
const titleOf = (f: FieldLike) => f.title || sentenceCase(f.name || f.type)
const namedType = (schema: SchemaLike, name: string) => schema.types.find((t) => t.name === name)

/** A string literal the GROQ-lite lexer reads back exactly (it knows \" \\ \n \t \r \uXXXX). */
export function str(s: string): string {
  let out = '"'
  for (const ch of s) {
    const c = ch.charCodeAt(0)
    if (ch === '"' || ch === '\\') out += '\\' + ch
    else if (ch === '\n') out += '\\n'
    else if (ch === '\t') out += '\\t'
    else if (ch === '\r') out += '\\r'
    else if (c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029) out += '\\u' + c.toString(16).padStart(4, '0')
    else out += ch
  }
  return out + '"'
}

function choices(list: unknown): Choice[] | undefined {
  if (!Array.isArray(list) || !list.length) return undefined
  const out = list.map((x): Choice | null => {
    if (typeof x === 'string' || typeof x === 'number') return { value: String(x), title: String(x) }
    if (x && typeof x === 'object' && 'value' in x) { const v = String((x as { value: unknown }).value); return { value: v, title: String((x as { title?: unknown }).title ?? v) } }
    return null
  }).filter((x): x is Choice => !!x)
  return out.length ? out : undefined
}

function kindOf(f: FieldLike): Kind {
  if (STRINGY.has(f.type)) return 'string'
  if (f.type === 'number' || f.type === 'range') return 'number'
  if (f.type === 'boolean') return 'boolean'
  if (f.type === 'date') return 'date'
  if (f.type === 'datetime') return 'datetime'
  if (f.type === 'reference') return 'reference'
  if (f.type === 'byline') return 'byline' // TES-569
  if (f.type === 'image') return 'image'
  if (f.type === 'array' && Array.isArray(f.of) && f.of.length) {
    if (f.of.every((m) => m.type === 'string')) return 'strings'
    if (f.of.every((m) => m.type === 'reference')) return 'references'
  }
  return 'other'
}
const objectFields = (f: FieldLike, schema: SchemaLike): FieldLike[] | null => {
  if (f.type === 'object' && Array.isArray(f.fields)) return f.fields
  const named = namedType(schema, f.type)
  return named?.type === 'object' ? named.fields ?? [] : null
}

/** System fields that lead the list: the ID, `_type` for "any type", `_lang` for one-document-per-language types (when the project has more than one language). */
function systemFields(type: TypeLike | undefined, ctx: BuilderContext): BuilderField[] {
  const out: BuilderField[] = [{ path: '_id', label: 'ID', kind: 'string', top: true, system: true }]
  if (!type) out.push({ path: '_type', label: 'Type', kind: 'string', top: true, system: true, list: ctx.types.map((t) => ({ value: t, title: namedType(ctx.schema, t)?.title || sentenceCase(t) })) })
  if (type?.i18n === 'document' && ctx.locales.length > 1) out.push({ path: '_lang', label: 'Language', kind: 'string', top: true, system: true, list: ctx.locales.map((l) => ({ value: l.id, title: l.title || l.id })) })
  return out
}
const timestamps = (): BuilderField[] => [{ path: '_createdAt', label: 'Created', kind: 'datetime', top: true, system: true }, { path: '_updatedAt', label: 'Updated', kind: 'datetime', top: true, system: true }]

/** Every field of a document type the builder offers: the ID, the type's fields with nested object fields (two levels), then the timestamps. */
export function fieldsOf(typeName: string, ctx: BuilderContext): BuilderField[] {
  const type = typeName ? namedType(ctx.schema, typeName) : undefined
  const out = systemFields(type, ctx)
  if (!type) return [...out, ...timestamps()]
  const walk = (fields: FieldLike[] | undefined, prefix: string, label: string, depth: number) => {
    for (const f of Array.isArray(fields) ? fields : []) {
      if (!f || typeof f !== 'object' || !f.name || !IDENT.test(f.name) || f.type === 'message' || f.type === 'inverse') continue
      const path = prefix + f.name
      const lbl = label + titleOf(f)
      const top = depth === 0
      if (f.type === 'slug') { out.push({ path: `${path}.current`, label: lbl, kind: 'string', top }); continue }
      const sub = !f.localized ? objectFields(f, ctx.schema) : null
      if (sub) {
        out.push({ path, label: lbl, kind: 'other', top })
        if (depth < 2) walk(sub, `${path}.`, `${lbl} › `, depth + 1)
        continue
      }
      const kind = kindOf(f)
      const localized = !!f.localized && (kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'date' || kind === 'datetime')
      const field: BuilderField = { path, label: lbl, kind: f.localized && !localized ? 'other' : kind, top }
      if (localized) field.localized = true
      const list = choices(kind === 'strings' ? f.of?.[0]?.options?.list ?? f.options?.list : f.options?.list)
      if (list && (kind === 'string' || kind === 'strings' || kind === 'number')) field.list = list
      if (kind === 'reference' || kind === 'byline') field.refTypes = (f.to ?? []).map((t) => t.type)
      if (kind === 'references') field.refTypes = [...new Set((f.of ?? []).flatMap((m) => (m.to ?? []).map((t) => t.type)))]
      out.push(field)
    }
  }
  walk(type.fields, '', '', 0)
  return [...out, ...timestamps()]
}

/** The field a document is usually named by (the first title-like one: lib/title-field.ts), else its first text field. */
export function titleField(fields: BuilderField[]): BuilderField | undefined {
  const top = fields.filter((f) => f.top && !f.system && f.kind === 'string')
  return TITLE_FIELDS.map((n) => top.find((f) => f.path === n)).find(Boolean) ?? top[0]
}

/** Operators for a field kind, in menu order. */
export function opsFor(f: Pick<BuilderField, 'kind' | 'list'>): Op[] {
  return filterOpsFor(f)
}
export function opLabel(op: Op, kind: Kind): string {
  const dates = kind === 'date' || kind === 'datetime'
  switch (op) {
    case '==': return kind === 'number' ? '=' : 'is'
    case '!=': return kind === 'number' ? '≠' : 'is not'
    case '<': return dates ? 'before' : 'less than'
    case '<=': return dates ? 'on or before' : 'at most'
    case '>': return dates ? 'after' : 'more than'
    case '>=': return dates ? 'on or after' : 'at least'
    case 'match': return 'contains'
    case 'in': return 'includes'
    case '!in': return 'does not include'
    case 'defined': return 'is set'
    case '!defined': return 'is not set'
    case 'true': return 'is true'
    case 'false': return 'is false'
    case 'within': return 'is within'
  }
}
export const needsValue = (op: Op) => opNeedsValue(op as FilterOp)
/** Fields the order menu offers. */
export const sortable = (f: BuilderField) => sortableKind(f.kind)

/** The builder's starting point for a type: sorted by last update, ten results, ID and title (or type). TES-350: the sort field is not added to the fields. */
export function defaultState(type: string, ctx: BuilderContext, keep?: Partial<BuilderState>): BuilderState {
  const fields = fieldsOf(type, ctx)
  const title = titleField(fields)
  return {
    type, filters: [], order: [{ field: '_updatedAt', dir: 'desc' }], limit: keep?.limit === undefined ? 10 : keep.limit, offset: keep?.offset ?? 0,
    all: false, pick: ['_id', type ? '' : '_type', title?.path].filter((p): p is string => !!p).map((field) => ({ field })),
    lang: keep?.lang ?? ctx.defaultLocale, params: keep?.params ?? true,
  }
}

/** A filter row's value as the typed literal it stands for, or undefined when the row is incomplete. */
function typedValue(f: BuilderField, value: string): string | number | undefined {
  const v = value ?? ''
  if (f.kind === 'number') { const n = v.trim() === '' ? NaN : Number(v); return Number.isFinite(n) ? n : undefined }
  if (f.kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined
  if (f.kind === 'datetime') return /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v) ? v : undefined
  return v.trim() === '' ? undefined : v
}

/** `title.en` for a localized field (or `separe::locale(title, "pt-BR")` when the language is not an identifier). */
function langPath(path: string, lang: string): string {
  return IDENT.test(lang) ? `${path}.${lang}` : `separe::locale(${path}, ${str(lang)})`
}

function paramName(path: string, used: Set<string>): string {
  const parts = path.replace(/\.current$/, '').split('.').map((s) => s.replace(/^_+/, '').replace(/[^A-Za-z0-9_]/g, '')).filter(Boolean)
  let base = parts.map((s, i) => (i ? s[0].toUpperCase() + s.slice(1) : s)).join('') || 'value'
  if (!/^[A-Za-z_]/.test(base)) base = `v${base}`
  let name = base
  for (let n = 2; used.has(name) || name === 'lang' || name === 'identity'; n++) name = `${base}${n}`
  used.add(name)
  return name
}

export interface Generated { query: string; params: Record<string, unknown>; /** the Parameters editor text ('' without params) */ paramsText: string }

/** GROQ-lite for a builder state, formatted, with its parameters. Incomplete filter rows and unknown fields are left out. */
export function generate(s: BuilderState, ctx: BuilderContext): Generated {
  const fields = fieldsOf(s.type, ctx)
  const byPath = new Map(fields.map((f) => [f.path, f]))
  const params: Record<string, unknown> = {}
  const used = new Set<string>()
  const L = s.lang || ctx.defaultLocale
  let langUsed = false
  const lang = () => { if (!s.params) return str(L); langUsed = true; return '$lang' }
  const lit = (f: BuilderField, v: string | number) => {
    if (!s.params) return typeof v === 'number' ? String(v) : str(v)
    const name = paramName(f.path, used)
    params[name] = v
    return `$${name}`
  }

  // Filter
  const conds: string[] = []
  if (s.type) conds.push(`_type == ${str(s.type)}`)
  for (const row of s.filters) {
    const f = byPath.get(row.field)
    if (!f || !opsFor(f).includes(row.op)) continue
    const p = f.localized ? langPath(f.path, L) : f.path
    if (!needsValue(row.op)) { conds.push(filterCondition(f.kind, f.path, p, row.op as FilterOp)); continue }
    const v = typedValue(f, row.value)
    if (v === undefined) continue
    conds.push(filterCondition(f.kind, f.path, p, row.op as FilterOp, lit(f, v)))
  }

  // Order and slice
  const order = s.order.map((o) => { const f = byPath.get(o.field); return f && sortable(f) ? `${f.localized ? langPath(f.path, L) : f.path} ${o.dir === 'asc' ? 'asc' : 'desc'}` : null }).filter(Boolean)
  const limit = s.limit != null && Number.isInteger(s.limit) && s.limit > 0 ? s.limit : null
  const offset = Number.isInteger(s.offset) && s.offset > 0 ? s.offset : 0

  // Projection, in field order (stable output whatever the order of clicks)
  const picks = new Map(s.pick.map((p) => [p.field, p]))
  const entry = (f: BuilderField, pick: Shown | undefined, nested: boolean): string => {
    const key = f.path.split('.')[0]
    if (f.localized) return `${str(key)}: separe::locale(${f.path}, ${lang()})`
    if (f.path.endsWith('.current')) return `${str(key)}: ${f.path}`
    if (!nested && pick?.expand && (f.kind === 'reference' || f.kind === 'references' || f.kind === 'byline')) {
      const sub = refFields(f.refTypes ?? [], ctx)
      const want = new Set(pick.expand)
      const inner = sub.filter((x) => want.has(x.path)).map((x) => entry(x, undefined, true))
      // TES-569: a byline keeps each credit's role next to the person.
      if (f.kind === 'byline') return `${str(f.path)}: ${f.path}[]{role, "person": person->${inner.length ? `{${inner.join(', ')}}` : ''}}`
      return `${f.path}${f.kind === 'references' ? '[]' : ''}->${inner.length ? `{${inner.join(', ')}}` : ''}`
    }
    if (!nested && pick?.image === 'url' && f.kind === 'image') return `${f.path}{"url": asset->url, "alt": separe::imageAlt(@, ${lang()})}`
    return f.path
  }
  const proj = [...(s.all ? ['...'] : []), ...fields.filter((f) => f.top && picks.has(f.path)).map((f) => entry(f, picks.get(f.path), false))]

  const head = conds.length ? `*[${conds.join(' && ')}]` : '*'
  let query = conds.length > 1 && head.length > 80 ? `*[\n  ${conds.join('\n  && ')}\n]` : head
  if (order.length) query += ` | order(${order.join(', ')})`
  if (limit) query += ` [${offset}...${offset + limit}]`
  if (proj.length) query += ` {\n  ${proj.join(',\n  ')}\n}`

  if (langUsed) params.lang = L
  return { query, params, paramsText: Object.keys(params).length ? JSON.stringify(params, null, 2) : '' }
}

/** Top-level fields of the referenced types (the union for references to several types), for "Expand →". */
export function refFields(types: string[], ctx: BuilderContext): BuilderField[] {
  const seen = new Map<string, BuilderField>()
  for (const t of types.length ? types : []) for (const f of fieldsOf(t, ctx)) if (f.top && !seen.has(f.path)) seen.set(f.path, f)
  if (types.length > 1 && !seen.has('_type')) seen.set('_type', { path: '_type', label: 'Type', kind: 'string', top: true, system: true })
  return [...seen.values()]
}
/** Fields "Expand →" starts with: the ID and the target's title field. */
export function defaultExpand(types: string[], ctx: BuilderContext): string[] {
  const sub = refFields(types, ctx)
  return ['_id', titleField(sub)?.path].filter((p): p is string => !!p)
}

// ---------------------------------------------------------------- URL state

const OPS = new Set<Op>(['==', '!=', '<', '<=', '>', '>=', 'match', 'in', '!in', 'defined', '!defined', 'true', 'false'])
const isStr = (v: unknown): v is string => typeof v === 'string'

/** Compact JSON for the `builder` URL parameter. */
export const encodeState = (s: BuilderState): string => JSON.stringify(s)

/** Reads the `builder` URL parameter back; anything malformed is dropped (null when it is not a builder state at all). */
export function decodeState(text: string | null | undefined): BuilderState | null {
  if (!text) return null
  let v: any
  try { v = JSON.parse(text) } catch { return null }
  if (!v || typeof v !== 'object' || Array.isArray(v) || !isStr(v.type)) return null
  const arr = (x: unknown): any[] => (Array.isArray(x) ? x.slice(0, 50) : [])
  return {
    type: v.type,
    filters: arr(v.filters).filter((f) => f && isStr(f.field) && OPS.has(f.op)).map((f) => ({ field: f.field, op: f.op, value: isStr(f.value) ? f.value : f.value == null ? '' : String(f.value) })),
    order: arr(v.order).filter((o) => o && isStr(o.field)).map((o) => ({ field: o.field, dir: o.dir === 'asc' ? 'asc' : 'desc' })),
    limit: v.limit === null ? null : Number.isInteger(v.limit) && v.limit > 0 ? Math.min(v.limit, 10_000) : 10,
    offset: Number.isInteger(v.offset) && v.offset > 0 ? v.offset : 0,
    all: v.all === true,
    pick: arr(v.pick).filter((p) => p && isStr(p.field)).map((p) => ({ field: p.field, ...(Array.isArray(p.expand) ? { expand: p.expand.filter(isStr) } : {}), ...(p.image === 'url' ? { image: 'url' as const } : {}) })),
    lang: isStr(v.lang) ? v.lang : '',
    params: v.params !== false,
  }
}
