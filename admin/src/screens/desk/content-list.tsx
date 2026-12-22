// TES-794: the parts of a Content list that its two widths share: the desk pane (DocumentList.tsx) and the wide list
// (screens/pages/Database.tsx). The sorts a list offers, the list's view in the URL and its one toolbar (TES-822: in
// both looks): the shared list header (components/app/list-header) with Search, Filter (TES-824: the filter bar's menu
// and chips, like every other list: the language, the visibility, a date in the shared DateChoice and the view's
// filter rows), Display (the sort, then the view's layout and properties), the count, Copy link to this view and ⋯
// (How to get, Select, Add view, CSV, Import).
import { useCallback, useMemo, type ReactNode } from 'react'
import { useSearchParams } from '@/lib/search-params'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { readContentList, writeContentList, type ContentListUrl, type ListFilterTerm, type SortTerm } from '@/lib/content-screens'
import { ListHeader, type ListDim, type ListViewApi, type DimFilter } from '@/components/app/list-header'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { presetOf, sortPresets, type SortPreset } from '@/screens/pages/model'
import { ViewSettingsBody, preloadViewToolbar } from '@/screens/pages/ViewToolbarLazy'
import type { ViewState } from '@/screens/pages/viewState'
import type { ViewFilter } from '@/screens/pages/model'
import { advancedRows, entryDimId, fieldEntries, readEntry, writeEntry, type FilterItem } from '@/screens/pages/fieldFilters'
import { FieldFilterPicker, entryChipText, useEntryLabels } from './FieldFilterPicker'
import { describeDateFilter, formatDateFilter, type DateFieldOption, type DateFilter } from '@/lib/datefilter'
import { useProject } from '@/lib/project'
import { siteLocales } from '@/lib/sites'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DateFilterFields } from './DateFilterMenu'

export type Visibility = 'all' | 'public' | 'private'

/** The languages a list can be narrowed to: the current site's, or the project's. */
export function useListLocales() {
  const p = useProject()
  const site = p.sites.find((s) => s.id === p.site)
  return siteLocales(p.locales, site)
}

/** The filters of a Content list, as the list header's filter bar shows them. */
export interface ContentListFilters {
  /** Set for types with document-level translations. */
  language?: { value: string; onChange: (v: string) => void }
  /** Set for types with per-document visibility. */
  visibility?: { value: Visibility; onChange: (v: Visibility) => void }
  /** Set for lists that can be narrowed by a date. */
  date?: { value: DateFilter | null; options: DateFieldOption[]; onChange: (f: DateFilter | null) => void }
  /**
   * C14: the open view's filter rows (they belong to the view, Save view keeps them), edited in Advanced. TES-863: the
   * rows a field's own entry stands for ("Categories is any of News") show as that entry's chip; Advanced counts the rest.
   */
  advanced?: { render: (open: boolean) => ReactNode }
}

/** Sort by: one of the list's sorts, in the list's Display. */
export function SortSelect({ value, sorts, onChange, id }: { value: string; sorts: { id: string; label: string }[]; onChange: (id: string) => void; id: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">Sort by</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-8 w-full" data-testid={id}><SelectValue /></SelectTrigger>
        <SelectContent>{sorts.map((s) => <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  )
}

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

/** TES-794: the list's search, language and visibility in the URL, with setters that keep the rest of the URL. */
export function useContentListUrl() {
  const [params, setParams] = useSearchParams()
  const v: ContentListUrl = useMemo(() => readContentList(params), [params])
  const write = useCallback((patch: Parameters<typeof writeContentList>[1]) => setParams((cur) => writeContentList(cur, patch), { replace: true }), [setParams])
  /**
   * Every filter of the list's Filter button off at once: the language, the visibility, the date and (TES-869) the open
   * view's filter rows (the field chips and Advanced), `filter` in the URL form the view gives. One write: two writes of
   * the URL in one event would each start from the same URL and the second would undo the first.
   */
  const clearFilters = useCallback((filter?: ListFilterTerm[] | null) => write({ language: null, visibility: null, date: null, ...(filter !== undefined ? { filter } : {}) }), [write])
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
  /** Removes every filter of the list (not the view or the sort); `filter`: the open view's filter rows in the URL's form, when it has any. */
  clearAll: (filter?: ListFilterTerm[] | null) => void
  className?: string
}

/** The one toolbar of a Content list, in the pane and wide. */
export function ContentListToolbar({ compact = false, search, filters, sort, view, count, countShort, menu, clearAll, className }: ContentListToolbarProps) {
  const { dims, active, setDim, valueLabel } = useContentListDims(filters, view?.s.draft ? view : null)
  // TES-869: Clear all takes the view's filter rows (the field chips and Advanced) away too.
  const viewRows = view?.s.draft?.filter.length ? view.s : null
  const api: ListViewApi = { q: search?.value ?? '', dims: active, setQ: (q) => search?.onChange(q), setDim, clearAll: () => clearAll(viewRows ? viewRows.filterParam([]) : undefined) }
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
 * TES-824: a Content list's filters as the filter bar's dimensions: Status (TES-883), Language and Visibility take one value, Date has its
 * own editor (the field and the shared DateChoice). TES-863: then each field of the open view (its shown columns first)
 * with its value picker, under "Fields", and Advanced (the view's filter rows: AND / OR groups and every operator) last.
 */
function useContentListDims(f: ContentListFilters | null, view: { s: ViewState; shown: string[] } | null) {
  const locales = useListLocales()
  const dims: ListDim[] = []
  const active: Partial<Record<string, DimFilter>> = {}
  const one = (v: string): DimFilter => ({ in: [v], not: [] })
  // The view's own filter rows: Status, and below the fields.
  const adv = f?.advanced
  const draft = adv && view ? view.s.draft : undefined
  const filter = useMemo(() => (draft?.filter ?? []) as FilterItem[], [draft?.filter])
  const entries = useMemo(() => (draft && view ? fieldEntries(view.s.fields, view.shown) : []), [draft, view?.s.fields, view?.shown.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const values = useMemo(() => new Map(entries.flatMap((e) => { const v = readEntry(filter, e).value; return v ? [[e.id, v] as const] : [] })), [entries, filter])
  const labelOf = useEntryLabels(entries, values)
  const setFilter = (next: FilterItem[]) => view?.s.change({ filter: next as ViewFilter[] })
  // TES-883: the status is no field of the type: it stands first, beside Language and Visibility, and one pick applies
  // it. It reads and writes the same filter row as before, so saved views and `filter=` addresses keep working.
  const statusId = view?.s.fields.find((x) => x.status)?.id
  const status = entries.find((e) => e.id === statusId)
  if (status) {
    dims.push({ id: entryDimId(status.id), label: status.label, hint: status.hint, single: true, values: status.values })
    const v = values.get(status.id)
    if (v) active[entryDimId(status.id)] = v
  }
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
  // TES-863: the view's fields, read from and written to the view's own filter rows.
  for (const e of entries) {
    if (e === status) continue
    const id = entryDimId(e.id)
    const label = (v: string) => labelOf(e, v)
    dims.push({ id, label: e.label, hint: e.hint, group: 'Fields', labelled: true,
      editor: (done) => <FieldFilterPicker entry={e} type={view!.s.typeDef.name} value={values.get(e.id) ?? null} label={label} onApply={(v) => setFilter(writeEntry(filter, e, v))} onDone={done} /> })
    const v = values.get(e.id)
    if (v) active[id] = one(entryChipText(v, label))
  }
  const rest = adv ? advancedRows(filter, entries) : []
  if (adv) {
    dims.push({ id: 'properties', label: 'Advanced', hint: 'AND / OR groups and operators', editor: () => <div className="w-[min(34rem,calc(100vw-3rem))]" data-testid="doc-filter-properties">{adv.render(true)}</div> })
    if (rest.length) active.properties = one(String(rest.length))
  }
  const setDim = (id: string, v: DimFilter | null) => {
    const x = v?.in[0]
    if (id === 'language') f?.language?.onChange(x ?? 'all')
    else if (id === 'visibility') f?.visibility?.onChange((x ?? 'all') as Visibility)
    else if (status && id === entryDimId(status.id)) setFilter(writeEntry(filter, status, v))
    else if (id === 'date' && !v) date?.onChange(null)
    else if (id === 'properties' && !v) setFilter(filter.filter((_, i) => !rest.includes(i)))
    else if (!v) { const e = entries.find((x) => entryDimId(x.id) === id); if (e) setFilter(writeEntry(filter, e, null)) }
  }
  const valueLabel = (dim: string, v: string) => dim === 'date' && date?.value ? describeDateFilter(date.value, date.options)
    : dim === 'properties' ? `${v} advanced filter${v === '1' ? '' : 's'}`
    : status && dim === entryDimId(status.id) ? status.values?.find((x) => x.value === v)?.label ?? v
    : dim === 'language' ? locales.find((l) => l.id === v)?.title ?? v.toUpperCase()
    : dim === 'visibility' ? (v === 'private' ? 'Private' : 'Public')
    : v
  return { dims, active, setDim, valueLabel }
}
