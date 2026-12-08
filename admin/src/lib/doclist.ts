// TES-199: paginated document lists. The server filters, searches, counts, orders and slices
// (`*[…] | order(…)[from...to]{…}`), so a pane loads one page (50 rows) instead of every document of a type.
// Used by the desk's document lists (plain type lists and structure panes alike).
import { keepPreviousData, useInfiniteQuery, type QueryClient } from '@tanstack/react-query'
import type { ProjectCtxValue } from './project'
import type { TypeDef } from './types'
import { baseId, isDraftId } from './schema'
import { display, mediaRef, mediaSelectExpr, previewExprs, previewProjection, SAFE_PROJECTION, titleSelectExpr } from './preview'
import { qk, type DocRow } from './queries'
import { dateClause, formatDateFilter, type DateFilter } from './datefilter'
import { contextSnippet, isSearchIndexed, type SearchHighlight } from './search' // TES-432
import { embargoFieldOf } from './embargo' // TES-559

export const PAGE_SIZE = 50

/** What a list shows: the same shape as a structure pane's list spec (WS-J), for plain type lists too. */
export interface ListSpec {
  types: TypeDef[]
  /** Extra GROQ filter (structure lists); combined with `&&`. */
  filter: string | null
  params: Record<string, unknown>
  /** WS-C: site-scoped types narrowed to `$site` (needs `params.site`). */
  siteTypes: string[]
}
export interface OrderTerm { field: string; direction: 'asc' | 'desc' }
/** 'updated' (last edited first), 'title' (A–Z) or explicit terms (schema orderings, structure ordering). */
export type ListSort = 'updated' | 'title' | OrderTerm[]
export interface ListOptions {
  /** Display locale for titles ($lang). */
  lang: string
  sort: ListSort
  /** Free text, searched by the server's search engine (TES-432: ranked, typo tolerant, with highlights); form submissions by their title, slug and id. */
  search: string
  /** WS-C document-level i18n: only documents in this language ('all' or undefined: every language). */
  language?: string
  defaultLocale: string
  /** 0.29: only documents whose date lies in the filter's range (see lib/datefilter.ts). */
  date?: { filter: DateFilter; kind: 'date' | 'datetime' } | null
  /** TES-455: only public or only private documents (types with per-document visibility); 'all' or undefined: both. */
  visibility?: 'all' | 'public' | 'private'
}
export interface DocPage { rows: DocRow[]; total?: number; from: number }

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>

/** Words of the search box as `match` prefix terms: "Hello wör" → "hello* wör*" (null when empty). */
export function searchTerms(search: string): string | null {
  const words = search.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8)
  return words.length ? words.map((w) => `${w}*`).join(' ') : null
}

/** Fields that can be searched: the preview title, slug fields and the id. */
export function searchExprs(types: TypeDef[]): string[] {
  const out = new Set<string>([types.length === 1 ? previewExprs(types[0]).title : titleSelectExpr(types)])
  for (const t of types) for (const f of t.fields) if (f.type === 'slug') out.add(f.localized ? `separe::locale(${f.name}, $lang).current` : `${f.name}.current`)
  out.add('_id')
  return [...out]
}

/** The GROQ filter (inside `*[…]`) for a list and its options. */
/**
 * TES-455: GROQ for "this document is private" in a list of these types (own `_visibility`, else the type default).
 * TES-477: a page without its own inherits from its ancestors (`_inheritedVisibility`, kept by the server).
 */
export const EFFECTIVE_VISIBILITY = 'coalesce(_visibility, _inheritedVisibility)'
export function privateClause(types: TypeDef[]): string {
  const always = types.filter((t) => t.visibility === 'private' && t.perDocumentVisibility !== true).map((t) => t.name)
  const byDefault = types.filter((t) => t.perDocumentVisibility === true && t.visibility === 'private').map((t) => t.name)
  const parts = [`${EFFECTIVE_VISIBILITY} == "private"`]
  if (byDefault.length) parts.push(`(!defined(_visibility) && !defined(_inheritedVisibility) && _type in ${JSON.stringify(byDefault)})`)
  if (always.length) parts.push(`_type in ${JSON.stringify(always)}`)
  return `(${parts.join(' || ')})`
}

export function listFilter(spec: ListSpec, opts: Pick<ListOptions, 'search' | 'language' | 'date' | 'visibility'>, now?: Date): string {
  let f = '_type in $_types'
  if (spec.filter) f += ` && (${spec.filter})`
  if (spec.siteTypes.length) f += ' && (!(_type in $_siteTypes) || $site in _sites)'
  if (opts.language && opts.language !== 'all') f += ' && coalesce(_lang, $_defaultLocale) == $_language'
  if (searchTerms(opts.search)) f += ` && [${searchExprs(spec.types).join(', ')}] match $_q`
  const date = opts.date ? dateClause(opts.date.filter, opts.date.kind, now) : null
  if (date) f += ` && ${date.filter}`
  if (opts.visibility === 'private') f += ` && ${privateClause(spec.types)}`
  else if (opts.visibility === 'public') f += ` && !${privateClause(spec.types)}`
  return f
}

/**
 * C14: a one-type list's own filters (structure filter, site, language, search, date, visibility) as the `where` and
 * `params` of a view's rows (screens/pages/api.ts): the view supplies the type, its filters and the order. Null when
 * the list adds nothing. `$lang` is the view's own (the rows request's `lang`).
 */
export function listWhere(spec: ListSpec, opts: Pick<ListOptions, 'search' | 'language' | 'date' | 'visibility' | 'defaultLocale'>, now?: Date): { where: string; params: Record<string, unknown> } | null {
  const full = listFilter(spec, opts, now)
  const where = full.replace(/^_type in \$_types( && )?/, '')
  if (!where) return null
  const params: Record<string, unknown> = { ...spec.params }
  if (spec.siteTypes.length) params._siteTypes = spec.siteTypes
  if (opts.language && opts.language !== 'all') Object.assign(params, { _language: opts.language, _defaultLocale: opts.defaultLocale })
  const q = searchTerms(opts.search)
  if (q) params._q = q
  if (opts.date) Object.assign(params, dateClause(opts.date.filter, opts.date.kind, now)?.params)
  // Only the parameters the filter names (a structure pane's params may hold more, and $lang is the view's own).
  for (const k of Object.keys(params)) if (k === 'lang' || !new RegExp(`\\$${k}\\b`).test(where)) delete params[k]
  return { where, params }
}

/** `order(…)` terms; `_id` breaks ties so pages never overlap or skip rows. */
export function listOrder(spec: ListSpec, sort: ListSort): string {
  const title = spec.types.length === 1 ? previewExprs(spec.types[0]).title : titleSelectExpr(spec.types)
  const terms = sort === 'updated' ? ['_updatedAt desc'] : sort === 'title' ? [`lower(${title}) asc`]
    : sort.map((o) => `separe::locale(${o.field}, $lang) ${o.direction === 'desc' ? 'desc' : 'asc'}`)
  return [...terms, '_id asc'].join(', ')
}

function orderFieldsOf(spec: ListSpec, sort: ListSort): string[] {
  const fields = new Set<string>(Array.isArray(sort) ? sort.map((o) => o.field) : [])
  for (const t of spec.types) for (const o of t.orderings ?? []) for (const b of o.by) fields.add(b.field)
  return [...fields]
}

function projection(spec: ListSpec, orderFields: string[], safe: boolean): string {
  if (safe) return SAFE_PROJECTION.replace('{', `{_originalId, _lang, _sites, _translationOf, "_visibility": ${EFFECTIVE_VISIBILITY}, `)
  // TES-559: the embargo field of the types that have one (the row's Embargoed badge).
  const embargoes = spec.types.map((t) => [t.name, embargoFieldOf(t)?.name] as const).filter((x): x is readonly [string, string] => !!x[1])
  const embargo = embargoes.length ? [`"_embargo": ${spec.types.length === 1 ? embargoes[0][1] : `select(${embargoes.map(([t, f]) => `_type == ${JSON.stringify(t)} => ${f}`).join(', ')}, null)`}`] : []
  const extra = [...orderFields.map((f, i) => `"_o${i}": ${f}`), ...embargo]
  if (spec.types.length === 1) return previewProjection(spec.types[0], ['_originalId', '_lang', '_sites', '_translationOf', `"_visibility": ${EFFECTIVE_VISIBILITY}`, ...extra].join(', '))
  const subtitleArms = spec.types.map((t) => [t, previewExprs(t).subtitle] as const).filter(([, s]) => s).map(([t, s]) => `_type == ${JSON.stringify(t.name)} => (${s})`)
  const parts = ['_id', '_originalId', '_type', '_updatedAt', '_createdAt', '_lang', '_sites', '_translationOf', `"_visibility": ${EFFECTIVE_VISIBILITY}`, `"title": ${titleSelectExpr(spec.types)}`, `"media": ${mediaSelectExpr(spec.types)}`]
  if (subtitleArms.length) parts.push(`"subtitle": select(${subtitleArms.join(', ')}, null)`)
  return `{${[...parts, ...extra].join(', ')}}`
}

/** The query for one page; the first page also counts the matches. Exported for tests and the performance notes. */
export function pageQuery(spec: ListSpec, opts: ListOptions, from: number, safe = false): { query: string; params: Record<string, unknown> } {
  const now = new Date()
  const filter = listFilter(spec, opts, now)
  const items = `*[${filter}] | order(${listOrder(spec, opts.sort)})[$_from...$_to]${projection(spec, orderFieldsOf(spec, opts.sort), safe)}`
  const params: Record<string, unknown> = {
    ...spec.params, _types: spec.types.map((t) => t.name), lang: opts.lang, _from: from, _to: from + PAGE_SIZE,
    ...(spec.siteTypes.length ? { _siteTypes: spec.siteTypes } : {}),
    ...(opts.language && opts.language !== 'all' ? { _language: opts.language, _defaultLocale: opts.defaultLocale } : {}),
  }
  const q = searchTerms(opts.search)
  if (q) params._q = q
  if (opts.date) Object.assign(params, dateClause(opts.date.filter, opts.date.kind, now)?.params)
  return { query: from === 0 ? `{"total": count(*[${filter}]), "items": ${items}}` : items, params }
}

/**
 * TES-432: a page of a search: the search engine ranks the matches (typos, stems, words inside words), the list's own
 * filters (structure filter, site, language, date, visibility) narrow them as a GROQ-lite filter, and each row keeps
 * where the words matched.
 */
async function searchPage(p: P, spec: ListSpec, opts: ListOptions, from: number, safe: boolean): Promise<{ items: any[]; total: number | undefined }> {
  const w = listWhere(spec, { ...opts, search: '' })
  const r = await p.papi.search<Record<string, unknown>>(p.ds, {
    q: opts.search, types: spec.types.map((t) => t.name), perspective: 'drafts', ...(w ? { filter: w.where } : {}),
    params: { ...(w?.params ?? {}), lang: opts.lang }, projection: projection(spec, orderFieldsOf(spec, opts.sort), safe),
    page: Math.floor(from / PAGE_SIZE) + 1, pageSize: PAGE_SIZE,
  }, 'studio.desk.search')
  return { items: r.hits.map((h) => ({ ...(h.document ?? { _id: h.id, _type: h.type }), _highlights: h.highlights })), total: from === 0 ? r.total : undefined }
}

async function fetchPage(p: P, spec: ListSpec, opts: ListOptions, from: number, qc?: QueryClient): Promise<DocPage> {
  const run = async (safe: boolean) => {
    // Form submissions are not in the search index: a list of them keeps its GROQ search (title, slug, id).
    if (opts.search.trim() && spec.types.every(isSearchIndexed)) return searchPage(p, spec, opts, from, safe)
    const { query, params } = pageQuery(spec, opts, from, safe)
    const r = await p.papi.query<any>(p.ds, query, params, 'drafts', 'studio.desk.list')
    return from === 0 ? { items: r.items as any[], total: r.total as number } : { items: r as any[], total: undefined }
  }
  let res: { items: any[]; total: number | undefined }
  try { res = await run(false) } catch (e) {
    // A broken structure filter is the author's to fix; a broken preview expression falls back to a safe projection.
    if ((e as any)?.code === 'query_parse_error' && spec.filter) throw e
    res = await run(true)
  }
  const orderFields = orderFieldsOf(spec, opts.sort)
  // Draft rows: "changed" when a published version exists (one small query per page).
  const drafted = res.items.filter((d) => isDraftId(d._originalId ?? '')).map((d) => baseId(d._id))
  const published = new Set<string>()
  if (drafted.length) for (const id of await p.papi.query<string[]>(p.ds, '*[_id in $ids]._id', { ids: drafted }, 'raw', 'studio.desk.list.published-check')) published.add(id)
  const issues: Record<string, number> = {}
  const stray: Record<string, number> = {} // TES-514
  try {
    const report = qc ? await qc.fetchQuery({ queryKey: qk.issues(p.pid, p.ds), queryFn: () => p.papi.issues(p.ds), staleTime: 10_000 }) : await p.papi.issues(p.ds)
    for (const d of report.documents) issues[d.id] = d.errors
    for (const d of report.integrity ?? []) stray[d.id] = d.count
  } catch { /* optional */ }
  const rows = res.items.map((d): DocRow => {
    const id = baseId(d._id)
    const hasDraft = isDraftId(d._originalId ?? '')
    return {
      id, type: d._type,
      status: hasDraft ? (published.has(id) ? 'changed' : 'draft') : 'published',
      title: display(d.title, opts.lang), subtitle: display(d.subtitle, opts.lang), media: mediaRef(d.media),
      updatedAt: d._updatedAt, errors: (issues[id] ?? 0) + (issues['drafts.' + id] ?? 0),
      stray: Math.max(stray[id] ?? 0, stray['drafts.' + id] ?? 0),
      order: Object.fromEntries(orderFields.map((f, i) => [f, d['_o' + i]])),
      lang: d._lang ?? undefined, sites: d._sites ?? undefined, translationOf: d._translationOf ?? undefined,
      visibility: d._visibility === 'public' || d._visibility === 'private' ? d._visibility : undefined, // TES-455
      ...(typeof d._embargo === 'string' ? { embargo: d._embargo } : {}), // TES-559
      ...(Array.isArray(d._highlights) ? { snippet: contextSnippet(d._highlights as SearchHighlight[], display(d.title, opts.lang)) } : {}), // TES-432
    }
  })
  return { rows, total: res.total, from }
}

/**
 * Pages of a document list. The key starts with ['docs', pid, ds, <type or "__multi">], so every existing
 * invalidation of a type's documents (editor saves, creates, deletes) refreshes the loaded pages.
 */
export function useDocPages(p: P, spec: ListSpec, opts: ListOptions, qc?: QueryClient, enabled = true) {
  const keyType = spec.types.length === 1 ? spec.types[0].name : '__multi'
  return useInfiniteQuery({
    queryKey: ['docs', p.pid, p.ds, keyType, 'pages', JSON.stringify([spec.types.map((t) => t.name), spec.filter, spec.params, spec.siteTypes]), opts.lang, JSON.stringify(opts.sort), opts.search.trim(), opts.language ?? 'all', formatDateFilter(opts.date?.filter ?? null), opts.visibility ?? 'all'],
    enabled: enabled && spec.types.length > 0,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchPage(p, spec, opts, pageParam, qc),
    getNextPageParam: (last, pages) => {
      const total = pages[0]?.total ?? 0
      const next = last.from + PAGE_SIZE
      return last.rows.length === PAGE_SIZE && next < total ? next : undefined
    },
    placeholderData: keepPreviousData,
  })
}
