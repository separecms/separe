// The media library's upload-date filter (the shared DateChoice; the list header's Uploaded chip) and the
// grid, list and Storage switch. The rest of the library's filters are the list header (./MediaListHeader). State
// lives in the URL (see api.ts filtersToParams).
import { useState } from 'react'
import { CalendarDays, ChartPie, ChevronDown, LayoutGrid, List, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { datePresetLabel } from '@/lib/datefilter'
import { DateChoice } from '@/components/app/filter-bar/DateChoice'
import type { MediaFilters } from './api'

export function dateLabel(f: MediaFilters): string {
  return f.date ? datePresetLabel({ preset: f.date, from: f.from || undefined, to: f.to || undefined }) : 'Any time'
}

/** The upload date: the shared single-choice DateChoice (TES-824). `chip`: as the date's chip of the media list header (TES-779). */
export function DateFilter({ value, onChange, chip }: { value: MediaFilters; onChange: (patch: Partial<MediaFilters>) => void; chip?: boolean }) {
  const [open, setOpen] = useState(false)
  const trigger = chip
    ? <button type="button" className="flex h-full min-w-0 items-center gap-1 rounded-l-md pr-1 pl-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Edit filter: Uploaded ${dateLabel(value)}`} data-testid="date-filter">
        <span className="shrink-0 text-muted-foreground">Uploaded</span><span className="min-w-0 truncate font-medium">{dateLabel(value)}</span>
      </button>
    : <Button size="sm" variant="outline" className={cn('gap-1.5', value.date && 'border-primary/50 bg-primary/5')} aria-label={`Uploaded: ${dateLabel(value)}`} data-testid="date-filter">
        <CalendarDays />{value.date ? dateLabel(value) : 'Uploaded'}<ChevronDown className="opacity-50" />
      </Button>
  const popover = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-[min(18rem,calc(100vw-2rem))] p-3">
        <DateChoice key={open ? 'open' : 'closed'} anyTime label="Upload date" value={value.date ? { preset: value.date, from: value.from || undefined, to: value.to || undefined } : null}
          onChange={(v) => { onChange({ date: v?.preset ?? '', from: v?.from ?? '', to: v?.to ?? '' }); setOpen(false) }} />
      </PopoverContent>
    </Popover>
  )
  if (!chip) return popover
  return (
    <span role="listitem" className="inline-flex h-7 max-w-full min-w-0 items-center rounded-md border bg-secondary text-xs" data-testid="filter-chip-date">
      {popover}
      <button type="button" className="flex h-full items-center rounded-r-md px-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label="Remove filter Uploaded" onClick={() => onChange({ date: '', from: '', to: '' })}><X className="size-3" /></button>
    </span>
  )
}

export type MediaView = 'grid' | 'list' | 'storage'

/** Grid, list, and (RR) the Storage overview of the library. */
export function ViewToggle({ view, onView }: { view: MediaView; onView: (v: MediaView) => void }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => v && onView(v as MediaView)} aria-label="View">
      <ToggleGroupItem value="grid" aria-label="Grid view" title="Grid"><LayoutGrid /></ToggleGroupItem>
      <ToggleGroupItem value="list" aria-label="List view" title="List"><List /></ToggleGroupItem>
      <ToggleGroupItem value="storage" aria-label="Storage overview" title="Storage" data-testid="media-view-storage"><ChartPie /></ToggleGroupItem>
    </ToggleGroup>
  )
}
