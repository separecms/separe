// TES-779: the one list header's view in the URL. Every list screen (Submissions, Activity, the email logs, Trash, AI
// runs, Media, Tasks) declares its filter dimensions here once and reads and writes them with these helpers, so a reload
// or a shared link shows the same view. The search is `q`; a dimension is its id (`?status=sent,failed`), and a
// dimension that can leave values out also has `not.<id>` (the server's filter grammar, src/lib/filters.ts). The sort and
// the page are useTableState's (`sort`, `order`, `page`, `pageSize`): the header's Display menu and a table's sortable
// headers change the same parameters. Pure (no imports), so test/list-view.test.ts runs it under node; the header is
// components/app/list-header.
//
//   const SPEC = { dims: [{ id: 'status', label: 'Status', hint: '…', values: [...] }] } satisfies ListViewSpec
//   readListView(params, SPEC)              → { q, dims: { status: { in: ['failed'], not: [] } } }
//   writeListView(params, { q: 'x' }, SPEC) → new params, back to page 1
//   listViewQuery(state)                    → { q: 'x', status: 'failed' } (the API's parameters)

/** A dimension's values: `in` are OR, `not` are left out. */
export interface DimFilter { in: string[]; not: string[] }

export interface ListDim {
  /** The dimension's id and its URL parameter. */
  id: string
  label: string
  /** What it filters by: one line under the label in the Filter menu. */
  hint: string
  /** A closed set of values the menu lists (else the values come from the list's facets). */
  values?: { value: string; label: string }[]
  /** The list takes one value at a time: picking a value replaces the one before, nothing is left out. */
  single?: boolean
  /** Values can be left out (`not.<id>`). */
  exclude?: boolean
  /** Values are code (ids, actions): monospace. */
  mono?: boolean
}

export interface ListViewSpec {
  dims: readonly ListDim[]
  /** The search's URL parameter (default `q`); null when the list has no search. */
  search?: string | null
}

export interface ListViewState {
  q: string
  /** The active dimensions only. */
  dims: Record<string, DimFilter>
}

/** Parameters that hold the view but are not filters: a filter change keeps them, except the page. */
export const PAGING_PARAMS = ['page'] as const

const searchKey = (spec: ListViewSpec) => (spec.search === undefined ? 'q' : spec.search)

/** `a, b,a,,c` → `['a', 'b', 'c']`: comma-separated, trimmed, no empties or repeats. */
export function splitValues(v: string | null | undefined): string[] {
  return v ? v.split(',').map((x) => x.trim()).filter((x, i, a) => x !== '' && a.indexOf(x) === i) : []
}

/** The dimension filters of a URL (only the dimensions given; `not.` only where a dimension allows it). */
export function readDims(params: URLSearchParams, dims: readonly Pick<ListDim, 'id' | 'single' | 'exclude'>[]): Record<string, DimFilter> {
  const out: Record<string, DimFilter> = {}
  for (const d of dims) {
    let inc = splitValues(params.get(d.id))
    let exc = d.exclude && !d.single ? splitValues(params.get(`not.${d.id}`)) : []
    if (d.single) inc = inc.slice(0, 1)
    exc = exc.filter((v) => !inc.includes(v))
    if (inc.length || exc.length) out[d.id] = { in: inc, not: exc }
  }
  return out
}

/** The URL (and API) parameters of dimension filters: `id=a,b`, `not.id=c`. */
export function dimParams(dims: Partial<Record<string, DimFilter>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [id, v] of Object.entries(dims)) {
    if (!v) continue
    if (v.in.length) out[id] = v.in.join(',')
    if (v.not.length) out[`not.${id}`] = v.not.join(',')
  }
  return out
}

export function readListView(params: URLSearchParams, spec: ListViewSpec): ListViewState {
  const key = searchKey(spec)
  return { q: key ? (params.get(key) ?? '').trim() : '', dims: readDims(params, spec.dims) }
}

export interface ListViewPatch {
  /** The search (null or '' clears it). */
  q?: string | null
  /** Dimensions to set (null clears one). */
  dims?: Record<string, DimFilter | null>
}

/**
 * The URL with the patch applied: a new search or dimension filter, the rest kept. A change returns the list to page 1;
 * a dimension the list takes one value of keeps its first value.
 */
export function writeListView(params: URLSearchParams, patch: ListViewPatch, spec: ListViewSpec): URLSearchParams {
  const n = new URLSearchParams(params)
  const before = n.toString()
  const key = searchKey(spec)
  if (key && patch.q !== undefined) {
    const q = (patch.q ?? '').trim()
    if (q) n.set(key, q); else n.delete(key)
  }
  for (const [id, v] of Object.entries(patch.dims ?? {})) {
    const d = spec.dims.find((x) => x.id === id)
    if (!d) continue
    const inc = d.single ? (v?.in ?? []).slice(0, 1) : v?.in ?? []
    const exc = d.exclude && !d.single ? (v?.not ?? []).filter((x) => !inc.includes(x)) : []
    if (inc.length) n.set(id, inc.join(',')); else n.delete(id)
    if (exc.length) n.set(`not.${id}`, exc.join(',')); else n.delete(`not.${id}`)
  }
  if (n.toString() !== before) for (const k of PAGING_PARAMS) n.delete(k)
  return n
}

/** The URL without the search and every dimension filter (sort, paging size and other parameters kept). */
export function clearListView(params: URLSearchParams, spec: ListViewSpec): URLSearchParams {
  return writeListView(params, { q: null, dims: Object.fromEntries(spec.dims.map((d) => [d.id, null])) }, spec)
}

/** The API parameters of the view: the dimensions and the search. */
export function listViewQuery(state: ListViewState, spec?: ListViewSpec): Record<string, string> {
  const key = spec ? searchKey(spec) : 'q'
  return { ...dimParams(state.dims), ...(state.q && key ? { [key]: state.q } : {}) }
}

/** How many filters are on: each dimension once, and the search. */
export const activeFilterCount = (state: Pick<ListViewState, 'q' | 'dims'>) => Object.keys(state.dims).length + (state.q ? 1 : 0)

/** Show only this value of a dimension, or leave it out (`exclude`): what a click (Alt-click) on a value does. */
export function drillDim(cur: DimFilter | undefined, value: string, exclude = false): DimFilter {
  const c = cur ?? { in: [], not: [] }
  return exclude ? { in: c.in.filter((x) => x !== value), not: [...new Set([...c.not, value])] } : { in: [value], not: c.not.filter((x) => x !== value) }
}

/**
 * The link to share a view: the page's address with its filters, search and sort, without the page number (a shared
 * view starts at its first page) and the parameters named in `drop` (an open dialog).
 */
export function viewLink(href: string, drop: readonly string[] = []): string {
  const u = new URL(href)
  for (const k of [...PAGING_PARAMS, ...drop]) u.searchParams.delete(k)
  return u.toString()
}
