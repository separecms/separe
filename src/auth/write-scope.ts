// TES-583: the write scope of a role or a credential: which documents (`filter`), fields (`fields`) and languages
// (`locales`) its holder may change. This module is the model: the shape, its stored and API forms, the filter language, and what one scope says
// about one document. src/content/write-scope.ts applies it to writes.
//
// A write scope limits changes only. What its holder reads is decided by the type scope, private types and restrictions.
//
// Rules that keep it a boundary:
//  - A stored value that cannot be read allows nothing (unlike the type scope, which has a default to fall back to).
//  - A filter reads only the document it is asked about: no `->`, no sub-query. Otherwise whoever edits the other
//    document would decide who may edit this one.
//  - An evaluation error, or a spent budget, does not match.
import { parse, evaluateIn, QueryError, type DatasetView } from '../query/index.ts'
import type { Node } from '../query/parser.ts'
import { SepareError } from '../lib/errors.ts'
import { stableStringify } from '../lib/json.ts'
import { LOCALE_ID } from '../lib/names.ts'
import type { Permission, WriteScope } from '../store/types.ts'

export type { WriteScope }

/**
 * A write scope as an access carries it. `identity` is who identity() is in its filter: the person the scope belongs
 * to, bound when the access is resolved, so a scope keeps its own person when a credential adds up several.
 */
export interface BoundWriteScope extends WriteScope { identity: string | null; /** TES-1012: the limit is about documents of this type only; the others are left to the other scopes */ type?: string; /** The stored value could not be read: nothing may be written. */ unreadable?: true }

/** An access without a write limit. */
export const NO_WRITE_SCOPES: readonly BoundWriteScope[] = Object.freeze([])

/** The stored scope that allows nothing: what a value that cannot be read stands for. */
export const UNREADABLE_WRITE_SCOPE: Readonly<WriteScope & { unreadable: true }> = Object.freeze({ filter: 'false', fields: Object.freeze([]) as unknown as string[], locales: null, unreadable: true })

/**
 * Permissions that cannot go together with a write scope: with them its holder could change the scope (`admin`), what
 * its fields mean (`schema:write`), or write through a credential without it (`automations:write`). `content:create`
 * is for write-only form tokens, which have their own rules.
 */
export const WRITE_SCOPE_EXCLUDES: readonly Permission[] = ['admin', 'schema:write', 'automations:write', 'content:create']

export const MAX_WRITE_FILTER = 1000
export const MAX_WRITE_FIELDS = 200
const MAX_WRITE_LOCALES = 200
/** `references()` walks the whole document: a filter asks for it at most this often. */
const MAX_REFERENCES = 5
/** Evaluation steps for one document. */
const FILTER_BUDGET = 200_000
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

// ---------------------------------------------------------------- the filter language
const COMPARE = new Set(['==', '!=', '<', '<=', '>', '>=', 'in', '&&', '||'])
/** Function name → how many arguments it takes. */
const CALLS: Record<string, [min: number, max: number]> = { defined: [1, 1], coalesce: [1, 20], count: [1, 1], length: [1, 1], lower: [1, 1], upper: [1, 1], references: [1, 20], identity: [0, 0] }
/** System fields that change with every write, or that the server works out: a limit cannot depend on them. */
const NOT_FILTERABLE = new Set(['_rev', '_updatedAt', '_ai', '_originalId', '_inheritedVisibility'])

export interface CompiledFilter {
  node: Node
  /** The top-level fields it reads: its holder may not change them on an existing document. */
  fields: string[]
  /** It asks references(), which reads the whole document: no field stands for it. */
  usesReferences: boolean
  usesIdentity: boolean
}

const invalidFilter = (message: string, pos?: number): SepareError => new SepareError(422, 'invalid_write_filter', message, {
  details: { ...(pos !== undefined && pos >= 0 ? { position: pos } : {}), allowed: { operators: [...COMPARE, '!'], functions: Object.keys(CALLS) } },
  hint: 'A write filter is a condition on the document\'s own fields, for example office._ref == "office-north", owner.id == identity() or _sites[0] == "brand-a" && count(_sites) == 1',
})

function compile(filter: string): CompiledFilter {
  if (filter.length > MAX_WRITE_FILTER) throw invalidFilter(`The filter is longer than ${MAX_WRITE_FILTER.toLocaleString('en')} characters`)
  let node: Node
  try { node = parse(filter) } catch (e) {
    if (e instanceof QueryError) throw invalidFilter(`The filter cannot be read: ${e.message}`, e.pos)
    throw e
  }
  const fields = new Set<string>()
  let calls = 0
  let usesIdentity = false
  const no = (what: string): never => { throw invalidFilter(`A write filter cannot use ${what}`) }
  const walk = (n: Node): void => {
    switch (n.t) {
      case 'lit': return
      case 'attr':
        if (n.base === null) {
          if (NOT_FILTERABLE.has(n.name)) no(`${n.name}: it changes with every write`)
          fields.add(n.name)
        } else path(n.base)
        return
      case 'element': case 'flat': return path(n)
      case 'array':
        for (const it of n.items) { if (it.spread) no('"..."'); walk(it.e) }
        return
      case 'bin':
        if (!COMPARE.has(n.op)) no(`"${n.op}"`)
        walk(n.l); walk(n.r)
        return
      case 'not': return walk(n.e)
      case 'neg': if (n.e.t !== 'lit' || typeof n.e.v !== 'number') no('arithmetic'); return
      case 'call': {
        const arity = Object.hasOwn(CALLS, n.name) ? CALLS[n.name] : undefined
        if (!arity) return no(`${n.name}()`)
        if (n.args.length < arity[0] || n.args.length > arity[1]) throw invalidFilter(`${n.name}() takes ${arity[0] === arity[1] ? arity[0] : `${arity[0]} to ${arity[1]}`} argument${arity[1] === 1 ? '' : 's'}`)
        if (n.name === 'identity') { usesIdentity = true; return }
        if (n.name === 'references') {
          if (++calls > MAX_REFERENCES) throw invalidFilter(`A write filter can use references() at most ${MAX_REFERENCES} times`)
          if (n.args.some((a) => a.t !== 'lit' || typeof a.v !== 'string')) throw invalidFilter('references() in a write filter takes document ids, for example references("office-north")')
          return
        }
        n.args.forEach(walk)
        return
      }
      case 'deref': return no('"->": it would let whoever edits the other document decide who may edit this one')
      case 'everything': return no('"*[…]": it reads other documents')
      case 'param': return no(`the parameter $${n.name}${n.name === 'identity' ? ' (write identity())' : ''}`)
      case 'this': case 'parent': return no('"@" or "^"')
      case 'filter': return no('a condition inside "[…]"')
      default: return no('projections, slices, sorting or scoring')
    }
  }
  /** What stands before `.name`, `[0]` or `[]`: a path from a field of the document. */
  const path = (n: Node): void => {
    if (n.t === 'element' || n.t === 'flat') path(n.base)
    else if (n.t === 'attr' || n.t === 'deref' || n.t === 'filter') walk(n)
    else no('a path that does not start with a field')
  }
  walk(node)
  return { node, fields: [...fields], usesReferences: calls > 0, usesIdentity }
}

const CACHE_MAX = 500
const compiled = new Map<string, CompiledFilter | SepareError>()
/** The parsed filter; 422 `invalid_write_filter` when it is not one. Parsed once per text. */
export function compileWriteFilter(filter: string): CompiledFilter {
  let c = compiled.get(filter)
  if (!c) {
    try { c = compile(filter) } catch (e) { if (!(e instanceof SepareError)) throw e; c = e }
    if (compiled.size >= CACHE_MAX) compiled.delete(compiled.keys().next().value as string)
    compiled.set(filter, c)
  }
  if (c instanceof SepareError) throw c
  return c
}
/** The same, or null for a stored filter that is no longer one (it then matches nothing). */
const compiledOrNull = (filter: string): CompiledFilter | null => { try { return compileWriteFilter(filter) } catch (e) { if (e instanceof SepareError) return null; throw e } }

const NO_DOCUMENTS: DatasetView = { all: () => [], byType: () => [], byId: () => undefined }
const baseId = (id: unknown) => (typeof id === 'string' ? id.replace(/^drafts\./, '') : id)

/** Does the filter of `s` match this version of a document? No filter matches every document; an error matches none. */
export function matchesWriteFilter(s: Pick<BoundWriteScope, 'filter' | 'identity' | 'type'>, doc: Record<string, unknown>): boolean {
  if (s.filter === null || (s.type !== undefined && s.type !== doc._type)) return true
  const c = compiledOrNull(s.filter)
  if (!c) return false
  // Nobody is identity(): it would equal every missing field.
  if (c.usesIdentity && !s.identity) return false
  try {
    return evaluateIn(c.node, { data: NO_DOCUMENTS, params: {}, now: '', identity: s.identity, budget: { left: FILTER_BUDGET, limit: FILTER_BUDGET } }, { ...doc, _id: baseId(doc._id) }) === true
  } catch { return false }
}

/** The fields a scope's filter reads: frozen on an existing document (of `type`, when the limit is about one type). */
export const filterReads = (s: Pick<BoundWriteScope, 'filter' | 'type'>, type?: string): string[] => (s.filter === null || (s.type !== undefined && s.type !== type) ? [] : compiledOrNull(s.filter)?.fields ?? [])

// ---------------------------------------------------------------- the plain parts of a filter
/** A path of a document field: `office._ref`, `_sites[0]`, `authors[].id` ("[]": any item). */
export type FieldPath = (string | number)[]
/** What a part compares with: a literal, or the person (`identity()`). */
export type FilterValue = { value: string | number | boolean | null } | { identity: true }
/** One plain condition of a filter; `other` is anything that is not one. */
export type FilterPart =
  | { is: 'equal' | 'notEqual' | 'includes'; path: FieldPath; to: FilterValue }
  | { is: 'oneOf'; path: FieldPath; values: FilterValue[] }
  | { is: 'filled' | 'empty'; path: FieldPath }
  | { is: 'count'; path: FieldPath; n: number }
  | { is: 'other' }

function pathOf(n: Node): FieldPath | null {
  if (n.t === 'attr') { const b = n.base === null ? [] : pathOf(n.base); return b && [...b, n.name] }
  if (n.t === 'flat') { const b = pathOf(n.base); return b && [...b, '[]'] }
  if (n.t === 'element' && n.index.t === 'lit' && typeof n.index.v === 'number') { const b = pathOf(n.base); return b && [...b, n.index.v] }
  return null
}
function valueOf(n: Node): FilterValue | null {
  if (n.t === 'lit') return { value: n.v as string | number | boolean | null }
  if (n.t === 'neg' && n.e.t === 'lit') return { value: -(n.e.v as number) }
  return n.t === 'call' && n.name === 'identity' ? { identity: true } : null
}
const split = (n: Node, op: string): Node[] => (n.t === 'bin' && n.op === op ? [...split(n.l, op), ...split(n.r, op)] : [n])

function partOf(n: Node): FilterPart {
  if (n.t === 'call' && n.name === 'defined') { const path = pathOf(n.args[0]); return path ? { is: 'filled', path } : { is: 'other' } }
  if (n.t === 'not') { const p = partOf(n.e); return p.is === 'filled' ? { is: 'empty', path: p.path } : { is: 'other' } }
  if (n.t === 'attr' || n.t === 'element') { const path = pathOf(n); return path ? { is: 'equal', path, to: { value: true } } : { is: 'other' } }
  if (n.t !== 'bin') return { is: 'other' }
  if (n.op === '==' || n.op === '!=') {
    const [l, r] = valueOf(n.l) ? [n.r, n.l] : [n.l, n.r]
    const to = valueOf(r)
    if (!to) return { is: 'other' }
    if (n.op === '==' && l.t === 'call' && l.name === 'count' && 'value' in to && typeof to.value === 'number') { const path = pathOf(l.args[0]); return path ? { is: 'count', path, n: to.value } : { is: 'other' } }
    const path = pathOf(l)
    return path ? { is: n.op === '==' ? 'equal' : 'notEqual', path, to } : { is: 'other' }
  }
  if (n.op === 'in') {
    const v = valueOf(n.l), list = pathOf(n.r)
    if (v && list) return { is: 'includes', path: list, to: v }
    const path = pathOf(n.l)
    const values = n.r.t === 'array' ? n.r.items.map((it) => valueOf(it.e)) : []
    if (path && values.length && values.every((x): x is FilterValue => !!x)) return { is: 'oneOf', path, values }
  }
  return { is: 'other' }
}

/** The filter as alternatives (`||`) of conditions (`&&`), for start values and for saying it in words. */
export function filterParts(filter: string): FilterPart[][] {
  const c = compiledOrNull(filter)
  return c ? split(c.node, '||').map((alt) => split(alt, '&&').map(partOf)) : []
}

const typeFits = (parts: FilterPart[], type: string): boolean => parts.every((p) => {
  if (p.is === 'other' || p.path.length !== 1 || p.path[0] !== '_type') return true
  if (p.is === 'equal') return 'value' in p.to && p.to.value === type
  if (p.is === 'notEqual') return !('value' in p.to) || p.to.value !== type
  return p.is !== 'oneOf' || p.values.some((v) => 'value' in v && v.value === type)
})

/**
 * The values a new document of `type` starts with to be inside the filter, from its plain `field == value` and
 * `value in field` parts; null when no alternative of the filter is about the type.
 */
export function filterStart(s: Pick<BoundWriteScope, 'filter' | 'identity' | 'type'>, type: string): Record<string, unknown> | null {
  if (s.filter === null || (s.type !== undefined && s.type !== type)) return {}
  const parts = filterParts(s.filter).find((alt) => typeFits(alt, type))
  if (!parts) return null
  const out: Record<string, unknown> = {}
  for (const p of parts) {
    if ((p.is !== 'equal' && p.is !== 'includes') || p.path[0] === '_type' || p.path[0] === '_id') continue
    const value = 'identity' in p.to ? s.identity : p.to.value
    if (value === null) continue
    // `"a" in _sites` is a list that holds it, `x in authors[].id` a list of items.
    setStart(out, p.is === 'includes' && !p.path.includes('[]') ? [...p.path, 0] : p.path, value, 'identity' in p.to)
  }
  return out
}

function setStart(out: Record<string, unknown>, path: FieldPath, value: unknown, person: boolean) {
  const steps = path.map((x) => (x === '[]' ? 0 : x))
  let at = out as Record<string | number, unknown>
  for (let i = 0; i < steps.length - 1; i++) {
    const next = at[steps[i]]
    if (next === null || typeof next !== 'object') at[steps[i]] = typeof steps[i + 1] === 'number' ? [] : {}
    at = at[steps[i]] as Record<string | number, unknown>
  }
  const last = steps[steps.length - 1]
  if (typeof last === 'number' && last > 0) return // `tags[2] == "x"` says nothing about the items before it
  at[last] = value
  if (last === '_ref') at._type = 'reference'
  if (last === 'id' && person) at._type = 'userRef'
}

// ---------------------------------------------------------------- stored and API forms
const isNoLimit = (s: WriteScope): boolean => s.filter === null && s.fields === null && s.locales === null
const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
/** The stored form: null without a limit. One that could not be read stays unreadable. */
export const writeScopeJson = (s: WriteScope | null | undefined): string | null => (s && 'unreadable' in s ? 'unreadable' : !s || isNoLimit(s) ? null : JSON.stringify({ filter: s.filter, fields: s.fields, ...(s.locales ? { locales: s.locales } : {}) }))

/**
 * A stored write scope (the write_scope column of roles, tokens and personal credentials). NULL is no limit; anything that cannot be read
 * allows nothing, a query that did not select the column (undefined) included.
 */
export function writeScopeFromJson(raw: unknown): WriteScope | null {
  if (raw === null) return null
  try {
    const v = JSON.parse(String(raw)) as Record<string, unknown>
    const ok = v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === ('locales' in v ? 3 : 2) // a key this version does not know is a limit it cannot keep
      && (v.filter === null || typeof v.filter === 'string') && (v.fields === null || isNames(v.fields)) && (!('locales' in v) || isNames(v.locales))
    const s = ok ? { filter: v.filter as string | null, fields: v.fields as string[] | null, locales: (v.locales ?? null) as string[] | null } : null
    if (s && !isNoLimit(s) && (s.filter === null || compiledOrNull(s.filter))) return s
  } catch { /* below */ }
  return UNREADABLE_WRITE_SCOPE
}

/** A stored scope of a principal: bound to who identity() is. */
export const bindWriteScope = (s: WriteScope | null | undefined, identity: string | null): readonly BoundWriteScope[] => (s ? [{ ...s, identity }] : NO_WRITE_SCOPES)

/**
 * Read a `writeScope` input of the HTTP API: `{ filter?, fields?, locales? }` or null (no limit). A key left out is no
 * limit of that kind. The filter is checked here (422 `invalid_write_filter`).
 */
export function parseWriteScope(value: unknown): WriteScope | null {
  if (value === null || value === undefined) return null
  const bad = (message: string): never => {
    throw new SepareError(400, 'bad_request', `writeScope: ${message}`, { hint: 'Send writeScope: { "filter": "office._ref == \\"office-north\\"" | null, "fields": ["title", "body"] | null, "locales": ["de"] | null }, or null for no limit' })
  }
  if (typeof value !== 'object' || Array.isArray(value)) return bad('must be an object { filter, fields, locales } or null')
  const v = value as Record<string, unknown>
  const unknown = Object.keys(v).filter((k) => k !== 'filter' && k !== 'fields' && k !== 'locales')
  if (unknown.length) bad(`unknown key ${unknown.join(', ')} (only filter, fields and locales)`)
  let filter: string | null = null
  if (v.filter !== null && v.filter !== undefined) {
    if (typeof v.filter !== 'string') return bad('filter must be text or null')
    filter = v.filter.trim() || null
    if (filter) compileWriteFilter(filter)
  }
  let fields: string[] | null = null
  if (v.fields !== null && v.fields !== undefined) {
    if (!Array.isArray(v.fields) || v.fields.some((f) => typeof f !== 'string')) return bad('fields must be a list of field names or null')
    fields = [...new Set((v.fields as string[]).map((f) => f.trim()))]
    if (fields.length > MAX_WRITE_FIELDS) bad(`fields names more than ${MAX_WRITE_FIELDS} fields`)
    const wrong = fields.find((f) => !FIELD_NAME.test(f))
    if (wrong !== undefined) bad(`${JSON.stringify(wrong)} is not a top-level field name${/[.[]/.test(wrong) ? ' (a name covers everything inside the field)' : wrong.startsWith('_') ? ' (system fields are never in the list)' : ''}`)
  }
  let locales: string[] | null = null
  if (v.locales !== null && v.locales !== undefined) {
    if (!isNames(v.locales)) return bad('locales must be a list of language ids or null')
    locales = [...new Set(v.locales.map((l) => l.trim()))]
    if (locales.length > MAX_WRITE_LOCALES) bad(`locales names more than ${MAX_WRITE_LOCALES} languages`)
    const wrong = locales.find((l) => !LOCALE_ID.test(l))
    if (wrong !== undefined) bad(`${JSON.stringify(wrong)} is not a language id (such as de or pt_BR)`)
  }
  const scope = { filter, fields, locales }
  return isNoLimit(scope) ? null : scope
}

/** 422 `write_scope_not_available`: the permissions that cannot go together with a write scope. */
export function assertWriteScopeAvailable(scope: WriteScope | null, permissions: Iterable<Permission>): void {
  if (!scope) return
  const has = new Set(permissions)
  const remove = WRITE_SCOPE_EXCLUDES.filter((p) => has.has(p))
  if (remove.length) {
    throw new SepareError(422, 'write_scope_not_available', `A write limit cannot go together with ${remove.join(', ')}`, {
      details: { permissions: remove }, hint: `Remove ${remove.join(', ')}, or the write limit: with ${remove.length > 1 ? 'these permissions' : 'this permission'} the limit could be changed or avoided`,
    })
  }
}

/** 422 `invalid_write_filter`: identity() in the limit of a credential nobody is behind (a project token, an AI agent) matches nothing. */
export function assertNoIdentity(scope: WriteScope | null, holder: string): void {
  if (!scope?.filter || !compileWriteFilter(scope.filter).usesIdentity) return
  throw new SepareError(422, 'invalid_write_filter', `identity() is nobody for ${holder}, so this limit would allow no change`, {
    hint: 'Name the person or the value, for example owner.id == "usr_…", or use a role or a personal agent token: there identity() is the person' })
}

export interface ReportedWriteScope extends WriteScope { /** Who identity() is, when the filter asks. */ identity?: { id: string; name: string | null }; /** The stored limit cannot be read: nothing may be written until somebody sets it again. */ unreadable?: true }
/** Write scopes as callers read them. Every one in the list applies; an empty list is no limit. */
export const reportedWriteScopesOf = (scopes: readonly BoundWriteScope[], nameOf?: (id: string) => string | null | undefined): ReportedWriteScope[] =>
  scopes.map((s) => (s.unreadable ? { filter: null, fields: [], locales: null, unreadable: true as const } : {
    filter: s.filter, fields: s.fields, locales: s.locales,
    ...(s.identity && s.filter !== null && compiledOrNull(s.filter)?.usesIdentity ? { identity: { id: s.identity, name: nameOf?.(s.identity) ?? null } } : {}),
  }))

/** Advice on a filter that is valid but may not mean what its author wants. */
export function writeScopeNotes(scope: WriteScope | null): string[] {
  const out: string[] = []
  if (!scope?.filter) return out
  const c = compileWriteFilter(scope.filter)
  if (/\bin\s+_sites\b/.test(scope.filter) && !/\bcount\s*\(\s*_sites\s*\)/.test(scope.filter)) {
    out.push('"in _sites" also matches documents that are on more websites, so a change to them shows there too. For documents of one website only, use _sites[0] == "<website>" && count(_sites) == 1')
  }
  if (c.usesReferences) out.push('references() matches a document that names the other document anywhere in it. A comparison with one field, such as office._ref == "office-north", is stricter')
  return out
}

// ---------------------------------------------------------------- comparing scopes
const inEvery = (lists: (readonly string[] | null)[]): string[] | null =>
  lists.reduce<string[] | null>((out, l) => (!l ? out : out ? out.filter((x) => l.includes(x)) : [...l]), null)
/** The fields every scope allows (null = every field). */
export const writableFields = (scopes: readonly WriteScope[]): string[] | null => inEvery(scopes.map((s) => s.fields))
/** The languages every scope allows (null = every language). */
export const writableLocales = (scopes: readonly WriteScope[]): string[] | null => inEvery(scopes.map((s) => s.locales))

/**
 * Is everything `inner` allows also allowed by `outer`? Filters are not compared by what they mean: only the same text
 * (for the same person, when it asks who that is) is within; anything else is not.
 */
export function writeScopesWithin(inner: readonly BoundWriteScope[], outer: readonly BoundWriteScope[]): boolean {
  if (inner.some((s) => (s.filter === 'false' && s.type === undefined) || s.fields?.length === 0 || s.locales?.length === 0)) return true
  const fields = writableFields(inner), locales = writableLocales(inner)
  const within = (mine: string[] | null, theirs: string[] | null) => !theirs || (!!mine && mine.every((x) => theirs.includes(x)))
  return outer.every((o) => {
    if (!within(fields, o.fields) || !within(locales, o.locales)) return false
    return o.filter === null || inner.some((i) => i.filter === o.filter && (i.type === undefined || i.type === o.type) && (i.identity === o.identity || !compiledOrNull(o.filter!)?.usesIdentity))
  })
}

/** The same limits once: a credential and its person can carry one scope twice. */
export function joinWriteScopes(...lists: (readonly BoundWriteScope[])[]): readonly BoundWriteScope[] {
  const all = lists.flat()
  if (all.length < 2) return all.length ? all : NO_WRITE_SCOPES
  return [...new Map(all.map((s) => [stableStringify(s), s])).values()]
}
