// TES-517 (A9): the one Filter button of a document list. It holds what were four controls of the list header: the
// sort, the language filter (types with document-level translations), the visibility filter (types with per-document
// visibility) and the date filter. The button shows how many filters are on; the active ones are also chips under the
// toolbar (FilterChips), each with its own clear button, so nothing is hidden while the panel is closed.
// TES-794 (the Calm look): the sort is in the list's Display instead; without `sorts` the panel has no Sort by.
import { siteLocales } from '@/lib/sites'
import { useState, type ReactNode } from 'react'
import { useShortcut } from '@/lib/hooks'
import { CalendarRange, Eye, Languages, ListFilter as ListFilterIcon, Lock, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { describeDateFilter, type DateFieldOption, type DateFilter } from '@/lib/datefilter'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { DateFilterFields } from './DateFilterMenu'

export type Visibility = 'all' | 'public' | 'private'
const VISIBILITY: { id: Visibility; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'public', label: 'Public' }, { id: 'private', label: 'Private' }]

/** The languages a list can be narrowed to: the current site's, or the project's. */
export function useListLocales() {
  const p = useProject()
  const site = p.sites.find((s) => s.id === p.site)
  return siteLocales(p.locales, site)
}

/** The filters of a Content list (Classic: ListFilter's panel; Calm: the list header's filter bar, content-list.tsx). */
export type ContentListFilters = Pick<Parameters<typeof ListFilter>[0], 'language' | 'visibility' | 'date' | 'properties'>

export function ListFilter({ sort = '', sorts, onSort = () => {}, defaultSort = '', language, visibility, date, properties, shortcut = false, onClear, compact = false }: {
  sort?: string
  /** The sorts of Sort by (none: the list sorts in its Display). */
  sorts?: { id: string; label: string }[]
  onSort?: (id: string) => void
  /** The list's own order: another sort counts as a change the button shows. */
  defaultSort?: string
  /** Set for types with document-level translations. */
  language?: { value: string; onChange: (v: string) => void }
  /** Set for types with per-document visibility. */
  visibility?: { value: Visibility; onChange: (v: Visibility) => void }
  /** Set for lists that can be narrowed by a date. */
  date?: { value: DateFilter | null; options: DateFieldOption[]; onChange: (f: DateFilter | null) => void }
  /** C14: the open view's property filters (the view's filter rows; they belong to the view, Save view keeps them). */
  properties?: { count: number; render: (open: boolean) => ReactNode; /** Removes every row (the Calm chip's ×). */ onClear?: () => void }
  /** TES-786: F opens it (the page's main list). */
  shortcut?: boolean
  /** Clears every filter at once (a list that keeps them in the URL writes it once). */
  onClear?: () => void
  /** TES-803: the icon alone at every width (the Calm pane's toolbar, which holds the count too). */
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  useShortcut('list.filter', (e) => { e.preventDefault(); setOpen(true) }, shortcut)
  const locales = useListLocales()
  const filters = (language && language.value !== 'all' ? 1 : 0) + (visibility && visibility.value !== 'all' ? 1 : 0) + (date?.value ? 1 : 0) + (properties?.count ?? 0)
  const changed = filters - (properties?.count ?? 0) + (sorts && sort !== defaultSort ? 1 : 0)
  const clear = () => { if (onClear) { onClear(); return } language?.onChange('all'); visibility?.onChange('all'); date?.onChange(null); if (sorts) onSort(defaultSort) }
  const what = sorts ? 'Filter and sort' : 'Filter'
  const name = filters ? `${what}: ${filters} filter${filters === 1 ? '' : 's'} on` : what
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn('relative h-8 shrink-0 gap-1.5', compact ? 'w-8 px-0' : 'px-2.5 @max-[18rem]/doctools:w-8 @max-[18rem]/doctools:px-0', filters > 0 && 'border-primary/50 text-primary')} aria-label={name} aria-keyshortcuts={shortcut ? 'F' : undefined} title={shortcut ? `${name} (F)` : undefined} data-testid="doc-filter" data-filters={filters}>
          <ListFilterIcon /><span className={compact ? 'sr-only' : '@max-[18rem]/doctools:sr-only'}>Filter</span>
          {filters > 0 && <span className={cn('rounded-full bg-primary px-1.5 text-[10px] leading-4 font-medium text-primary-foreground tabular-nums', compact ? 'absolute -top-1.5 -right-1.5' : '@max-[18rem]/doctools:absolute @max-[18rem]/doctools:-top-1.5 @max-[18rem]/doctools:-right-1.5')} aria-hidden>{filters}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className={cn('max-h-[min(34rem,var(--radix-popover-content-available-height))] space-y-4 overflow-y-auto p-3', properties ? '@container w-[min(36rem,calc(100vw-1.5rem))]' : 'w-[min(18rem,calc(100vw-1.5rem))]')} data-testid="doc-filter-panel">
        {sorts && <SortSelect value={sort} sorts={sorts} onChange={onSort} />}
        {language && (
          <div className="space-y-1.5">
            <Label htmlFor="doc-filter-language" className="text-xs font-medium text-muted-foreground">Language</Label>
            <Select value={language.value} onValueChange={language.onChange}>
              <SelectTrigger id="doc-filter-language" className="h-8 w-full" data-testid="doc-filter-language"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All languages</SelectItem>
                {locales.map((l) => <SelectItem key={l.id} value={l.id}><span className="w-7 font-mono text-xs uppercase">{l.id}</span>{l.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        {visibility && (
          <div className="space-y-1.5">
            <p id="doc-filter-visibility" className="text-xs font-medium text-muted-foreground">Visibility</p>
            <div role="group" aria-labelledby="doc-filter-visibility" className="grid grid-cols-3 gap-1.5" data-testid="visibility-filter" data-value={visibility.value}>
              {VISIBILITY.map((v) => (
                <Button key={v.id} type="button" size="sm" variant={visibility.value === v.id ? 'secondary' : 'outline'} aria-pressed={visibility.value === v.id} onClick={() => visibility.onChange(v.id)} data-testid={`visibility-${v.id}`}>{v.label}</Button>
              ))}
            </div>
          </div>
        )}
        {date && <DateFilterFields key={open ? 'open' : 'closed'} value={date.value} options={date.options} onChange={date.onChange} onDone={() => setOpen(false)} />}
        {properties && (
          <section className="space-y-2 border-t pt-3" aria-labelledby="doc-filter-properties" data-testid="doc-filter-properties">
            <p id="doc-filter-properties" className="text-xs font-medium text-muted-foreground">Properties <span className="font-normal">(part of the view)</span></p>
            {properties.render(open)}
          </section>
        )}
        {changed > 0 && <Button type="button" size="sm" variant="ghost" className="w-full justify-start text-muted-foreground" onClick={() => { clear(); setOpen(false) }} data-testid="doc-filter-clear"><X />{sorts ? 'Clear filters and sort' : 'Clear filters'}</Button>}
      </PopoverContent>
    </Popover>
  )
}

/** Sort by: one of the list's sorts (the Filter panel in Classic, Display in Calm). */
export function SortSelect({ value, sorts, onChange, id = 'doc-filter-sort' }: { value: string; sorts: { id: string; label: string }[]; onChange: (id: string) => void; id?: string }) {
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

/** The active filters under the toolbar, each with a clear button. */
export function FilterChips({ language, visibility, date }: {
  language?: { value: string; onClear: () => void }
  visibility?: { value: Visibility; onClear: () => void }
  date?: { value: DateFilter; options: DateFieldOption[]; onClear: () => void }
}) {
  const locales = useListLocales()
  if (!language && !visibility && !date) return null
  const chip = (key: string, icon: React.ReactNode, text: string, clearLabel: string, onClear: () => void, testId: string) => (
    <li key={key} className="flex min-w-0 items-center gap-1.5 rounded-md border bg-muted/40 py-0.5 pr-0.5 pl-2" data-testid={testId}>
      {icon}<span className="min-w-0 truncate">{text}</span>
      <Button variant="ghost" size="icon-sm" className="size-5 shrink-0" aria-label={clearLabel} onClick={onClear}><X className="size-3" /></Button>
    </li>
  )
  return (
    <ul aria-label="Active filters" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1.5 text-xs" data-testid="doc-filter-chips">
      {language && chip('language', <Languages className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />, locales.find((l) => l.id === language.value)?.title ?? language.value.toUpperCase(), 'Clear language filter', language.onClear, 'language-filter-chip')}
      {visibility && chip('visibility', visibility.value === 'private' ? <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Eye className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />, visibility.value === 'private' ? 'Private' : 'Public', 'Clear visibility filter', visibility.onClear, 'visibility-filter-chip')}
      {date && chip('date', <CalendarRange className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />, describeDateFilter(date.value, date.options), 'Clear date filter', date.onClear, 'date-filter-chip')}
    </ul>
  )
}
