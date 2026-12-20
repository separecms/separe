// 0.32 (TES-362, TES-364): paging and sort state of a DataTable, in the URL (shareable, survives reload and back) or in
// memory. See index.ts for the whole API.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'

export type SortOrder = 'asc' | 'desc'

export interface TableStateOptions {
  /**
   * Prefix of the URL parameters, for pages with more than one table: `tools.` gives `tools.page`, `tools.sort`, ….
   * Default '' (`page`, `pageSize`, `sort`, `order`).
   */
  key?: string
  /** Keep the state in memory instead of the URL (tables inside dialogs, sheets or cards that are not the page's list). */
  local?: boolean
  defaultSort?: string
  defaultOrder?: SortOrder
  defaultPageSize?: number
  /** Allowed page sizes; a URL value outside them falls back to the default. */
  pageSizes?: number[]
  /** When this value changes (compared as JSON), the table goes back to page 1: pass the filters and the search. */
  resetOn?: unknown
}

export interface TableState {
  page: number
  pageSize: number
  sort: string | undefined
  order: SortOrder
  pageSizes: number[]
  setPage: (page: number) => void
  setPageSize: (size: number) => void
  /** Sort by a column; `order` defaults to the column's first order (desc). Goes back to page 1. */
  setSort: (sort: string | undefined, order?: SortOrder) => void
  /** Header click: a new column sorts in `first` order, the active column flips. */
  toggleSort: (sort: string, first?: SortOrder) => void
  /** The paging part of an API query: `{ page, pageSize, sort, order }` (sort omitted when unset). */
  query: { page: number; pageSize: number; sort?: string; order: SortOrder }
}

export const DEFAULT_PAGE_SIZES = [25, 50, 100, 250, 500]

/** Paging and sort state for one table. Defaults are left out of the URL, so plain links stay clean. */
export function useTableState(opts: TableStateOptions = {}): TableState {
  const { key = '', local = false, defaultSort, defaultOrder = 'desc', defaultPageSize = 50 } = opts
  const sizes = opts.pageSizes ?? DEFAULT_PAGE_SIZES
  const [params, setParams] = useSearchParams()
  const [mem, setMem] = useState<Record<string, string>>({})
  const read = (k: string) => (local ? mem[k] : params.get(key + k)) ?? null
  const write = useCallback((patch: Record<string, string | null>) => {
    if (local) {
      setMem((m) => {
        const n = { ...m }
        for (const [k, v] of Object.entries(patch)) { if (v === null) delete n[k]; else n[k] = v }
        return n
      })
      return
    }
    setParams((p) => {
      const n = new URLSearchParams(p)
      for (const [k, v] of Object.entries(patch)) { if (v === null) n.delete(key + k); else n.set(key + k, v) }
      return n
    }, { replace: true })
  }, [local, key, setParams])

  const rawPage = Number(read('page'))
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1
  const rawSize = Number(read('pageSize'))
  const pageSize = sizes.includes(rawSize) ? rawSize : defaultPageSize
  const sort = read('sort') || defaultSort
  const order: SortOrder = read('order') === 'asc' ? 'asc' : read('order') === 'desc' ? 'desc' : defaultOrder

  const setPage = useCallback((p: number) => write({ page: p > 1 ? String(Math.floor(p)) : null }), [write])
  const setPageSize = useCallback((s: number) => write({ pageSize: s === defaultPageSize ? null : String(s), page: null }), [write, defaultPageSize])
  const setSort = useCallback((s: string | undefined, o: SortOrder = 'desc') => write({
    sort: !s || s === defaultSort ? null : s, order: o === defaultOrder && (!s || s === defaultSort) ? null : o, page: null,
  }), [write, defaultSort, defaultOrder])
  const toggleSort = useCallback((s: string, first: SortOrder = 'desc') => {
    if (s === sort) setSort(s, order === 'desc' ? 'asc' : 'desc')
    else setSort(s, first)
  }, [sort, order, setSort])

  // Filters changed: back to page 1 (not on the first render, so a shared link keeps its page).
  const resetKey = JSON.stringify(opts.resetOn ?? null)
  const prev = useRef(resetKey)
  useEffect(() => {
    if (prev.current !== resetKey) { prev.current = resetKey; if (page !== 1) setPage(1) }
  }, [resetKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const query = useMemo(() => ({ page, pageSize, order, ...(sort ? { sort } : {}) }), [page, pageSize, sort, order])
  return { page, pageSize, sort, order, pageSizes: sizes, setPage, setPageSize, setSort, toggleSort, query }
}

/**
 * Client-side paging and sorting for lists the server returns whole (small reports): sorts by the accessor of the
 * active column and cuts the current page. Returns the rows to show and the total.
 */
export function pageRows<T>(rows: T[] | undefined, state: Pick<TableState, 'page' | 'pageSize' | 'sort' | 'order'>, sortValue?: (row: T, sort: string) => unknown): { rows: T[] | undefined; total: number | undefined } {
  if (!rows) return { rows: undefined, total: undefined }
  let out = rows
  if (state.sort && sortValue) {
    const dir = state.order === 'asc' ? 1 : -1
    out = [...rows].sort((a, b) => {
      const x = sortValue(a, state.sort!), y = sortValue(b, state.sort!)
      if (x == null && y == null) return 0
      if (x == null) return 1
      if (y == null) return -1
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir
    })
  }
  const start = (state.page - 1) * state.pageSize
  return { rows: out.slice(start, start + state.pageSize), total: rows.length }
}
