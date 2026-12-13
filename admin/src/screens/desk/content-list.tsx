// TES-794: the parts of a Content list that its two widths share: the desk pane (DocumentList.tsx) and the wide list
// (screens/pages/Database.tsx). The sorts a list offers, the list's view in the URL (Calm) and, in the Calm look, its one
// toolbar: the shared list header (components/app/list-header) with Search, Filter (TES-824: the filter bar's menu and
// chips, like every other list: the language, the visibility, a date in the shared DateChoice and the view's filter
// rows), Display (the sort, then the view's layout and properties), the count, Copy link to this view and ⋯ (How to
// get, Select, Add view, CSV, Import). Classic keeps each width's own toolbar (ListFilter.tsx).
import { useCallback, useMemo, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { readContentList, writeContentList, type ContentListUrl, type SortTerm } from '@/lib/content-calm'
import { ListHeader, type ListDim, type ListViewApi, type DimFilter } from '@/components/app/list-header'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { presetOf, sortPresets, type SortPreset } from '@/screens/pages/model'
import { ViewSettingsBody, preloadViewToolbar } from '@/screens/pages/ViewToolbarLazy'
import type { ViewState } from '@/screens/pages/viewState'
import { describeDateFilter, formatDateFilter, type DateFieldOption } from '@/lib/datefilter'
import { SortSelect, useListLocales, type ContentListFilters, type Visibility } from './ListFilter'
import { DateFilterFields } from './DateFilterMenu'

/** Field names that hold a title (lib/preview.ts TITLE_FIELDS), for the "Title" sort. */
const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'siteName', 'headline']
/** The field a type's "Title" sort orders by (the server's titleField): the editor's title, the preview's, a title-like field. */
export function titleSortField(t: TypeDef): string | null {
  const ed = t.editor?.title
  if (typeof ed === 'string' && ed) return ed
  const sel = t.preview?.select?.title
  if (sel && /^[A-Za-z_]\w*$/.test(sel) && t.fields.some((f) => f.name === sel)) return sel
  return TITLE_FIELDS.find((n) => t.fields.some((f) => f.name === n)) ?? null
}
/** A field a view can sort by: a top-level field of the type or a system date. */
export const sortableField = (t: TypeDef, field: string) => ['_createdAt', '_updatedAt', '_id'].includes(field) || t.fields.some((f) => f.name === field)

/** The sorts of a list: the structure's order, Last edited, Title, the date fields and the type's orderings. */
export function useSortPresets(typeDef: TypeDef, { viewsMode, dates, paneOrdering }: { viewsMode: boolean; dates: DateFieldOption[]; paneOrdering: { field: string; direction: 'asc' | 'desc' }[] | null }): SortPreset[] {
  return useMemo<SortPreset[]>(() => sortPresets({
    titleField: viewsMode ? titleSortField(typeDef) : 'title', dates,
    orderings: (viewsMode ? typeDef.orderings ?? [] : []).filter((o) => o.by.every((x) => sortableField(typeDef, x.field))).map((o) => ({ name: o.name, title: o.title, by: o.by })),
    structure: paneOrdering && (!viewsMode || paneOrdering.every((o) => sortableField(typeDef, o.field))) ? paneOrdering : null,
  }), [typeDef, dates, viewsMode, JSON.stringify(paneOrdering)]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** TES-794: the list's search, language and visibility in the URL (Calm), with setters that keep the rest of the URL. */
export function useContentListUrl() {
  const [params, setParams] = useSearchParams()
  const v: ContentListUrl = useMemo(() => readContentList(params), [params])
  const write = useCallback((patch: Parameters<typeof writeContentList>[1]) => setParams((cur) => writeContentList(cur, patch), { replace: true }), [setParams])
  /** Every filter of the list's Filter button off at once (the language, the visibility and the date). */
  const clearFilters = useCallback(() => write({ language: null, visibility: null, date: null }), [write])
  return { ...v, params, write, clearFilters }
}

/** A sort preset's terms in the URL's form (null for the list's own order). */
export const presetSort = (presets: SortPreset[], id: string, own: string): SortTerm[] | null => (id === own ? null : presets.find((x) => x.id === id)?.sort ?? null)
export { presetOf }

export interface ContentListToolbarProps {
  /** The desk pane: Filter and Display as icons. */
  compact?: boolean
  /** The search (`q` in the URL); null: none (a record view). */
  search: { value: string; onChange: (q: string | null) => void } | null
  /** The list's filters, as the filter bar's dimensions (null: none, a record view). */
  filters: ContentListFilters | null
  /** Sort by: the list's sorts, the current one and the list's own order. */
  sort: { value: string; sorts: { id: string; label: string }[]; own: string; onChange: (id: string) => void }
  /** The open view (one type): its layout and properties in Display. */
  view?: { s: ViewState; shown: string[] } | null
  /** How many documents match ("21 documents"). */
  count?: string
  /** TES-803: the count in the pane, the number alone ("21"); `count` stays its tooltip and what screen readers hear. */
  countShort?: string
  /** The items of ⋯ (Copy link is added). */
  menu: ReactNode
  /** Removes every filter of the list (not the view or the sort). */
  clearAll: () => void
  className?: string
}

/** The Calm look's one toolbar of a Content list, in the pane and wide. */
export function ContentListToolbar({ compact = false, search, filters, sort, view, count, countShort, menu, clearAll, className }: ContentListToolbarProps) {
  const { dims, active, setDim, valueLabel } = useContentListDims(filters)
  const api: ListViewApi = { q: search?.value ?? '', dims: active, setQ: (q) => search?.onChange(q), setDim, clearAll }
  const s = view?.s
  const d = s?.draft
  return (
    <div className={cn('@container/doctools shrink-0 border-b', compact ? 'p-2' : 'px-3 py-2 sm:px-4', className)} data-testid="content-list-toolbar">
      <ListHeader id="content-list" compact={compact} view={api} search={search ? { placeholder: 'Search…', label: 'Search documents' } : null}
        dims={dims} valueLabel={valueLabel} count={count} countShort={countShort} menu={menu} onDisplayIntent={preloadViewToolbar} displayChanged={sort.value !== sort.own}
        displayStart={<>
          <SortSelect id="content-list-sort" value={sort.value} sorts={sort.sorts} onChange={sort.onChange} />
          {s && d && view && (
            <ViewSettingsBody draft={d} fields={s.fields} images={s.images} unavailable={s.unavailable} choices={s} recordFields={s.recordFields} shown={view.shown}
              onLayout={s.setLayout} onChange={s.change} onColumns={(columns) => s.change({ columns })} />
          )}
          {s && d && s.typeDef.tree && d.kind === 'table' && (
            <div className="flex items-start justify-between gap-3 border-t pt-3 text-sm">
              <div className="space-y-0.5"><Label htmlFor="content-list-subpages" className="font-medium">Sub-pages</Label><p className="text-xs text-muted-foreground">Show sub-pages under their parent.</p></div>
              <Switch id="content-list-subpages" checked={!!d.nested} onCheckedChange={(on) => s.change({ nested: on })} data-testid="view-subpages" />
            </div>
          )}
        </>} />
    </div>
  )
}

/**
 * TES-824: a Content list's filters as the filter bar's dimensions: Language and Visibility take one value, Date and
 * the view's Properties have their own editors (the field and the shared DateChoice; the view's filter rows).
 */
function useContentListDims(f: ContentListFilters | null) {
  const locales = useListLocales()
  const dims: ListDim[] = []
  const active: Partial<Record<string, DimFilter>> = {}
  const one = (v: string): DimFilter => ({ in: [v], not: [] })
  if (f?.language) {
    dims.push({ id: 'language', label: 'Language', hint: 'Documents in one language', single: true, values: locales.map((l) => ({ value: l.id, label: l.title })) })
    if (f.language.value !== 'all') active.language = one(f.language.value)
  }
  if (f?.visibility) {
    dims.push({ id: 'visibility', label: 'Visibility', hint: 'Public or private documents', single: true, values: [{ value: 'public', label: 'Public' }, { value: 'private', label: 'Private' }] })
    if (f.visibility.value !== 'all') active.visibility = one(f.visibility.value)
  }
  const date = f?.date
  if (date) {
    dims.push({ id: 'date', label: 'Date', hint: 'Published, updated, created or last edited: a preset or a range', single: true,
      editor: (done) => <DateFilterFields value={date.value} options={date.options} onChange={date.onChange} onDone={done} /> })
    if (date.value) active.date = one(formatDateFilter(date.value)!)
  }
  const props = f?.properties
  if (props) {
    dims.push({ id: 'properties', label: 'Properties', hint: 'Filter rows of the open view (Save view keeps them)', editor: () => <div className="w-[min(34rem,calc(100vw-3rem))]" data-testid="doc-filter-properties">{props.render(true)}</div> })
    if (props.count) active.properties = one(String(props.count))
  }
  const setDim = (id: string, v: DimFilter | null) => {
    const x = v?.in[0]
    if (id === 'language') f?.language?.onChange(x ?? 'all')
    else if (id === 'visibility') f?.visibility?.onChange((x ?? 'all') as Visibility)
    else if (id === 'date' && !v) date?.onChange(null)
    else if (id === 'properties' && !v) props?.onClear?.()
  }
  const valueLabel = (dim: string, v: string) => dim === 'date' && date?.value ? describeDateFilter(date.value, date.options)
    : dim === 'properties' ? `${v} property filter${v === '1' ? '' : 's'}`
    : dim === 'language' ? locales.find((l) => l.id === v)?.title ?? v.toUpperCase()
    : v === 'private' ? 'Private' : v === 'public' ? 'Public' : v
  return { dims, active, setDim, valueLabel }
}
