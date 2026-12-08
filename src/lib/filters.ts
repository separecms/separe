// TES-517 (B17): the one filter grammar of analytics and the activity log. Their list, facets, explore, live and
// export routes, the MCP tools over them and the Studio's filter bars all speak it; each area only declares its
// dimensions (src/analytics/filters.ts, src/activity/filters.ts).
//
//   Dimensions  <dim>=a,b      comma-separated values are OR; different dimensions are AND
//               not.<dim>=a    excludes values
//               (none)         matches rows without a value of the dimension
//               a trailing *   is a prefix match on the dimensions that allow one (tag=website.*, ip=192.0.2.*, action=document.*)
//               a..b           a number range on the numeric dimensions, ends included: ms=200.. (at least 200),
//                              ms=..50 (at most 50), ms=100..500; not.ms=..200 leaves out the fast ones
//               q=<text>       free text: one value, never split on commas, cannot be excluded
//   Period      range=<preset> or from/to (ISO 8601 or epoch milliseconds), tz (IANA) for calendar ranges,
//               compare=previous|yearAgo or compareFrom/compareTo
//
// The same parsed filters run as SQL (lists, facets, exports) and as a predicate over rows (live streams, archive
// search), so the three always agree. Invalid values and unknown `not.` dimensions are 400 bad_request with a hint;
// nothing is silently ignored.
import { SepareError, badRequest } from './errors.ts'

export interface DimValues { in: string[]; not: string[] }
export type Filters<D extends string = string> = Partial<Record<D, DimValues>>
/** The value that matches rows without a value of a dimension (no tag, no origin, no actor, …). */
export const NONE = '(none)'
/** The free-text dimension. */
export const TEXT_DIM = 'q'
const MAX_VALUES = 50
const MAX_VALUE_LENGTH = 300

export interface FilterGrammar<D extends string> {
  dims: readonly D[]
  /** Checks and normalizes one value of a dimension; throws `invalidFilterValue` (or a more specific error). */
  check(dim: D, value: string): string
  /** A value that stands for several (a group of values under one name). */
  expand?(dim: D, value: string): string[]
}

/** 400 for a value a dimension does not take; `allowed` says what it takes. */
export function invalidFilterValue(dim: string, value: string, allowed: string): SepareError {
  return new SepareError(400, 'bad_request', `Invalid ${dim} filter value "${value.slice(0, 80)}"`, { details: { dimension: dim, value: value.slice(0, 80) }, hint: allowed })
}

/** The dimension filters of a query string. Parameters that are no dimension (paging, the period, …) are left alone. */
export function parseFilters<D extends string>(q: Record<string, string | undefined>, g: FilterGrammar<D>): Filters<D> {
  const out: Filters<D> = {}
  const known = (k: string): k is D => (g.dims as readonly string[]).includes(k)
  const add = (dim: D, raw: string, not: boolean) => {
    let values = (dim === TEXT_DIM ? [raw.trim()] : raw.split(',').map((s) => s.trim())).filter((s) => s !== '')
    if (g.expand) values = values.flatMap((v) => g.expand!(dim, v))
    if (!values.length) return
    if (values.length > MAX_VALUES) throw badRequest(`At most ${MAX_VALUES} values per filter (${dim})`, { dimension: dim })
    const d = (out[dim] ??= { in: [], not: [] })
    for (const v of values) {
      if (v.length > MAX_VALUE_LENGTH) throw invalidFilterValue(dim, v, `Filter values are at most ${MAX_VALUE_LENGTH} characters`)
      const n = g.check(dim, v)
      const list = not ? d.not : d.in
      if (!list.includes(n)) list.push(n)
    }
  }
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined) continue
    if (k.startsWith('not.')) {
      const dim = k.slice(4)
      if (!known(dim) || dim === TEXT_DIM) {
        throw new SepareError(400, 'bad_request', `Unknown filter dimension "${k}"`, { details: { parameter: k }, hint: `Filter on ${g.dims.join(', ')}; prefix a dimension with "not." to exclude values (not.${g.dims[0]}=…)` })
      }
      add(dim, v, true)
    } else if (known(k)) add(k, v, false)
  }
  return out
}

/**
 * The filters as agents pass them to tools, as query parameters: `filters.x` is `x`, `exclude.x` is `not.x`; a list (or
 * a comma-separated string) of values is OR.
 */
export function filterParams(a: { filters?: unknown; exclude?: unknown }, dims: readonly string[]): Record<string, string> {
  const q: Record<string, string> = {}
  const put = (o: unknown, prefix: string) => {
    if (!o || typeof o !== 'object') return
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (v === undefined || v === null || v === '') continue
      if (!dims.includes(k)) throw new SepareError(400, 'bad_request', `Unknown filter dimension "${k}"`, { hint: `Filter on ${dims.join(', ')}` })
      q[prefix + k] = Array.isArray(v) ? v.map(String).join(',') : String(v)
    }
  }
  put(a.filters, '')
  put(a.exclude, 'not.')
  return q
}

/** The filters as query parameters (`{ tag: ['website.*'], 'not.source': ['studio'] }`): what every answer echoes. */
export function filtersOut<D extends string>(f: Filters<D>, dims: readonly D[], show: (dim: D, value: string) => string = (_d, v) => v): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const dim of dims) {
    const v = f[dim]
    if (!v) continue
    if (v.in.length) out[dim] = v.in.map((x) => show(dim, x))
    if (v.not.length) out[`not.${dim}`] = v.not.map((x) => show(dim, x))
  }
  return out
}

/** Dimensions in use (included or excluded values). */
export const usedDims = <D extends string>(f: Filters<D>): D[] => (Object.keys(f) as D[]).filter((k) => f[k]!.in.length || f[k]!.not.length)

/** The prefix of a value that ends in `*` (null: an exact value). */
export const starPrefix = (v: string): string | null => (v.endsWith('*') ? v.slice(0, -1) : null)

/** A number range: `200..` (at least), `..50` (at most), `100..500` (both ends included). */
export interface NumRange { min: number | null; max: number | null }
const NUM = '(\\d+(?:\\.\\d+)?)'
const RANGE_RE = new RegExp(`^${NUM}?\\.\\.${NUM}?$`)
/** The range of a value of a numeric dimension, or null when it is no range (`a..b` with at least one end, min ≤ max). */
export function numRange(v: string): NumRange | null {
  const m = RANGE_RE.exec(v)
  if (!m || (m[1] === undefined && m[2] === undefined)) return null
  const r = { min: m[1] === undefined ? null : Number(m[1]), max: m[2] === undefined ? null : Number(m[2]) }
  return r.min !== null && r.max !== null && r.min > r.max ? null : r
}
/** What a numeric dimension takes, for the 400 hint. */
export const rangeHint = (dim: string, unit: string) => `${dim} takes a range of ${unit}: ${dim}=200.. (at least 200), ${dim}=..50 (at most 50) or ${dim}=100..500`
/** SQL of a range value (`col` is never NULL in the tables that have one). */
export function rangeSql(col: string, r: NumRange): SqlTerm {
  const w: string[] = [], args: number[] = []
  if (r.min !== null) { w.push(`${col} >= ?`); args.push(r.min) }
  if (r.max !== null) { w.push(`${col} <= ?`); args.push(r.max) }
  return { sql: `(${w.join(' AND ')})`, args, nullSafe: true }
}
/** The same test as a predicate. */
export const inRange = (n: unknown, r: NumRange): boolean => typeof n === 'number' && (r.min === null || n >= r.min) && (r.max === null || n <= r.max)

// ------------------------------------------------------------------------------------------------ SQL
/** The test of one value: `nullSafe` when it is true or false (never NULL) for a row whose column is NULL. */
export interface SqlTerm { sql: string; args?: unknown[]; nullSafe?: boolean }
export interface SqlDim {
  /** The column of the dimension. */
  col: string
  /** Values the dimension tests in its own way (ranges, prefixes, lists, other columns); undefined: `col = ?`. */
  term?(value: string): SqlTerm | undefined
}

/**
 * WHERE terms of the filters on a table. `dimOf` gives the column of a dimension there (undefined: the table cannot
 * apply it; the dimension comes back in `skipped`). `nullable` tables store a missing value as NULL or '', the others
 * as ''. An exclusion never drops a row because its column is NULL.
 */
export function filtersSql<D extends string>(f: Filters<D>, dims: readonly D[], dimOf: (dim: D) => SqlDim | undefined, o: { nullable: boolean }): { w: string[]; a: unknown[]; skipped: D[] } {
  const w: string[] = [], a: unknown[] = [], skipped: D[] = []
  for (const dim of dims) {
    const v = f[dim]
    if (!v || (!v.in.length && !v.not.length)) continue
    const d = dimOf(dim)
    if (!d) { skipped.push(dim); continue }
    const term = (x: string, exclude: boolean): string => {
      const t: SqlTerm = d.term?.(x) ?? (x === NONE ? { sql: o.nullable ? `(${d.col} IS NULL OR ${d.col} = '')` : `${d.col} = ''`, nullSafe: true } : { sql: `${d.col} = ?`, args: [x] })
      a.push(...(t.args ?? []))
      return exclude && o.nullable && !t.nullSafe ? `(${d.col} IS NOT NULL AND ${t.sql})` : t.sql
    }
    if (v.in.length) w.push(`(${v.in.map((x) => term(x, false)).join(' OR ')})`)
    if (v.not.length) w.push(`NOT (${v.not.map((x) => term(x, true)).join(' OR ')})`)
  }
  return { w, a, skipped }
}

/** The same filters as a predicate: `one` tests one value of a dimension against the row at hand. */
export function filtersMatch<D extends string>(f: Filters<D>, one: (dim: D, value: string) => boolean): boolean {
  for (const dim of usedDims(f)) {
    const v = f[dim]!
    if (v.in.length && !v.in.some((x) => one(dim, x))) return false
    if (v.not.some((x) => one(dim, x))) return false
  }
  return true
}

// ------------------------------------------------------------------------------------------------ period
/** A time parameter: ISO 8601 or epoch milliseconds. */
export function parseTime(v: string, name: string): number {
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v)
  if (!Number.isFinite(n)) throw badRequest(`Invalid time in ${name}: ${v.slice(0, 60)}`, { [name]: v.slice(0, 60) }, 'Use ISO 8601 (2026-05-01T00:00:00Z) or epoch milliseconds')
  return n
}

/**
 * The period to compare with: `compareFrom`/`compareTo`, or `compare=previous` (the same length before) or `yearAgo`.
 * `from` is null for a period without a start (the whole log), which has nothing to compare with.
 */
export function parseCompare(q: Record<string, string | undefined>, from: number | null, to: number): { from: number; to: number; label: string } | undefined {
  if (q.compareFrom || q.compareTo) {
    if (!q.compareFrom || !q.compareTo) throw badRequest('Pass both compareFrom and compareTo', undefined, 'Or compare=previous (the period before) or compare=yearAgo')
    const cf = parseTime(q.compareFrom, 'compareFrom'), ct = parseTime(q.compareTo, 'compareTo')
    if (!(cf < ct)) throw badRequest('compareFrom must be before compareTo')
    return { from: cf, to: ct, label: 'custom' }
  }
  if (!q.compare) return undefined
  if (q.compare !== 'previous' && q.compare !== 'yearAgo') throw badRequest('compare must be previous or yearAgo', { compare: q.compare }, 'Or pass compareFrom and compareTo')
  if (from === null) throw badRequest('compare needs a period', { compare: q.compare }, 'Pass range (e.g. 7d) or from/to together with compare')
  if (q.compare === 'previous') return { from: from - (to - from), to: from, label: 'previous' }
  const yearBefore = (t: number) => { const d = new Date(t); d.setUTCFullYear(d.getUTCFullYear() - 1); return d.getTime() }
  return { from: yearBefore(from), to: yearBefore(to), label: 'yearAgo' }
}
