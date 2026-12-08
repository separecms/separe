// TES-364: the paging contract of every list endpoint (internal/PLAN-0.32.md § Paging): `page` (1-based),
// `pageSize` (default 50, max 500), `sort` and `order=asc|desc`; the answer carries `page`, `pageSize`, `total`,
// `pages`, `sort` and `order` next to the list. TES-517: every list answers a page (there is no unpaged answer, and no
// `limit` / `offset` next to it); lists that are small by nature (members, tokens, snapshots) default to the maximum
// page size, so one request still reads them whole. A cursor is only for lists that cannot count (live tails).
import { badRequest } from './errors.ts'

export type SortOrder = 'asc' | 'desc'

export interface Paging {
  page: number
  pageSize: number
  sort: string
  order: SortOrder
  /** Rows to skip: (page - 1) * pageSize. */
  offset: number
}

export interface PageInfo { page: number; pageSize: number; total: number; pages: number; sort: string; order: SortOrder }

export interface PagingOptions<S extends string> {
  /** The sort keys this list accepts (the first is the default unless `defaultSort` is set). */
  sorts: readonly S[]
  defaultSort?: S
  defaultOrder?: SortOrder
  defaultPageSize?: number
  maxPageSize?: number
}

export const MAX_PAGE_SIZE = 500

function int(raw: string, name: string, min: number, max: number | undefined, hint: string): number {
  if (!/^\s*\d+\s*$/.test(raw) || Number(raw) < min) throw badRequest(`${name} must be an integer of at least ${min}`, { [name]: raw, min, ...(max ? { max } : {}) }, hint)
  return max ? Math.min(Number(raw), max) : Number(raw)
}

/**
 * The paging of a list request: always a page (page 1 of the default size when the request names none). Bad values are
 * `400 bad_request` with a hint naming what is allowed; a too large `pageSize` is capped at the maximum. Values may be
 * numbers (MCP tool arguments) or strings (query parameters).
 */
export function readPaging<S extends string>(input: Record<string, unknown>, o: PagingOptions<S>): Paging & { sort: S } {
  const q: Record<string, string | undefined> = {}
  for (const k of ['page', 'pageSize', 'sort', 'order']) { const v = input[k]; if (v !== undefined && v !== null && v !== '') q[k] = String(v) }
  const max = o.maxPageSize ?? MAX_PAGE_SIZE
  const page = q.page ? int(q.page, 'page', 1, undefined, 'Pass page=<n>, 1 for the first page') : 1
  const pageSize = q.pageSize ? int(q.pageSize, 'pageSize', 1, max, `Pass pageSize from 1 to ${max} (default ${o.defaultPageSize ?? 50})`) : (o.defaultPageSize ?? 50)
  const sort = (q.sort || o.defaultSort || o.sorts[0]) as S
  if (!o.sorts.includes(sort)) throw badRequest(`Unknown sort "${q.sort}"`, { sort: q.sort, allowed: o.sorts }, `Sort by one of: ${o.sorts.join(', ')}`)
  const order = (q.order || o.defaultOrder || 'desc') as SortOrder
  if (order !== 'asc' && order !== 'desc') throw badRequest(`order must be asc or desc`, { order: q.order }, 'Pass order=asc or order=desc')
  // Review of 0.79: a page so far out that its offset is no safe integer would overflow the database (500).
  if ((page - 1) * pageSize > Number.MAX_SAFE_INTEGER) throw badRequest(`page ${q.page} is out of range`, { page: q.page, pageSize }, 'Pass a page from 1 to the answer\'s pages')
  return { page, pageSize, sort, order, offset: (page - 1) * pageSize }
}

/**
 * Review of 0.79 (TES-539): the lists that paged with `limit` / `offset` before refuse them (400 with a hint), as MCP
 * refuses unknown arguments, instead of ignoring them and answering page 1.
 */
export function refuseOffsetPaging(input: Record<string, unknown>): void {
  const old = ['limit', 'offset'].filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== '')
  if (old.length) throw badRequest(`${old.join(' and ')} ${old.length > 1 ? 'are' : 'is'} not a paging parameter here`, { parameters: old }, 'Page with page (from 1) and pageSize; the answer has total and pages')
}

/** The paging fields of an answer. */
export function pageInfo(p: Paging, total: number): PageInfo {
  return { page: p.page, pageSize: p.pageSize, total, pages: Math.max(1, Math.ceil(total / p.pageSize)), sort: p.sort, order: p.order }
}

type SortValue = string | number | boolean | null | undefined

/**
 * Sort and cut a list the store returns whole (members, tokens, webhooks: small lists): `by[sort](row)` gives the value
 * to sort on; ties keep the store's order. Empty values sort last in both orders.
 */
export function pageArray<T, S extends string>(rows: T[], p: Paging & { sort: S }, by: Record<S, (row: T) => SortValue>): { rows: T[] } & PageInfo {
  const value = by[p.sort]
  const dir = p.order === 'asc' ? 1 : -1
  const sorted = rows.map((row, i) => ({ row, i, v: value(row) })).sort((a, b) => {
    const x = a.v, y = b.v
    const xe = x === null || x === undefined || x === '', ye = y === null || y === undefined || y === ''
    if (xe || ye) return xe && ye ? a.i - b.i : xe ? 1 : -1
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { sensitivity: 'base', numeric: true })
    return c !== 0 ? c * dir : a.i - b.i
  }).map((x) => x.row)
  return { rows: sorted.slice(p.offset, p.offset + p.pageSize), ...pageInfo(p, rows.length) }
}

