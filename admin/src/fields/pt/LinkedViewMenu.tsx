// TES-522: the own filters and sort of a linked view (the `databaseView` block of rich text), as Notion's linked
// database: Filter and Sort in the block's header change the block, not the saved view. The filters add to the view's
// (or, with "Also the view's filters" off, replace them); "This page" in a reference filter is the page the block sits
// in. The sort, when set, replaces the view's. Loaded with the first editable linked view (LinkedView.tsx), so readers
// of a page do not load the filter rows.
import { useState } from 'react'
import { Filter } from 'lucide-react'
import type { DocumentView } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { FilterRows, SortMenu } from '@/screens/pages/ViewToolbar'
import { defOf, type LinkedDef, type ViewDef } from '@/screens/pages/model'
import type { ViewField } from '@/screens/pages/fields'

export interface LinkedViewMenuProps {
  view: DocumentView
  own: LinkedDef
  fields: ViewField[]
  lang: string
  /** Change the block's own filters, sort or filter mode (undefined removes one). */
  onChange: (patch: Partial<LinkedDef>) => void
}

export default function LinkedViewMenu({ view, own, fields, lang, onChange }: LinkedViewMenuProps) {
  const base = defOf(view)
  const filter = own.filter ?? []
  const sort = own.sort ?? []
  return (
    <div className="flex items-center gap-0.5" data-testid="linked-view-menu">
      <OwnFilters view={view} filter={filter} mode={own.filterMode ?? 'and'} fields={fields} lang={lang} base={base} onChange={onChange} />
      <SortMenu draft={{ ...base, sort }} fields={fields} testId="linked-view-sort" emptyText={view.sort.length ? 'The view\'s sort.' : 'Last edited first.'}
        onChange={(next) => next.sort !== undefined && onChange({ sort: next.sort.length ? next.sort : undefined })} />
    </div>
  )
}

function OwnFilters({ view, filter, mode, fields, lang, base, onChange }: { view: DocumentView; filter: NonNullable<LinkedDef['filter']>; mode: 'and' | 'replace'; fields: ViewField[]; lang: string; base: ViewDef; onChange: (patch: Partial<LinkedDef>) => void }) {
  const [open, setOpen] = useState(false)
  const count = filter.length
  const inherited = view.filter.length
  const id = `linked-mode-${view.id}`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('h-7 gap-1.5 px-2 text-muted-foreground hover:text-foreground', count > 0 && 'text-primary hover:text-primary')} data-testid="linked-view-filter"
          aria-label={`Filter this block${count ? ` (${count})` : ''}`}>
          <Filter /><span className="max-sm:sr-only">Filter</span>{count ? <span className="tabular-nums">{count}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="@container w-[min(40rem,calc(100vw-2rem))] p-3" data-testid="linked-view-filter-menu">
        <p className="mb-2 text-xs text-muted-foreground">Filters of this block only: the view stays as it is. “This page” is the page this block sits in.</p>
        {inherited > 0 && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-md border bg-muted/30 px-2.5 py-2">
            <Label htmlFor={id} className="min-w-0 text-sm font-normal">Also the view’s filters <span className="text-muted-foreground">({inherited})</span></Label>
            <Switch id={id} checked={mode !== 'replace'} onCheckedChange={(on) => onChange({ filterMode: on ? undefined : 'replace' })} data-testid="linked-view-mode" />
          </div>
        )}
        <FilterRows draft={{ ...base, filter }} fields={fields} lang={lang} open={open} onChange={(next) => next.filter !== undefined && onChange({ filter: next.filter.length ? next.filter : undefined })} />
      </PopoverContent>
    </Popover>
  )
}
