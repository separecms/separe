// The media library's upload-date filter (presets and a range calendar; the list header's Uploaded chip) and the
// grid, list and Storage switch. The rest of the library's filters are the list header (./MediaListHeader). State
// lives in the URL (see api.ts filtersToParams).
import { useState } from 'react'
import { CalendarDays, ChartPie, Check, ChevronDown, LayoutGrid, List, X } from 'lucide-react'
import type { DateRange } from 'react-day-picker'
import { useMediaQuery } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DATE_PRESETS, type DatePreset, type MediaFilters } from './api'
import { DATE_LOCALE } from '@/lib/time'

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return y && m && d ? new Date(y, m - 1, d) : undefined }
const fmt = (s: string) => parseYmd(s)?.toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) ?? s

export function dateLabel(f: MediaFilters): string {
  if (f.date === 'custom') return f.from && f.to ? (f.from === f.to ? fmt(f.from) : `${fmt(f.from)} – ${fmt(f.to)}`) : f.from ? `From ${fmt(f.from)}` : f.to ? `Until ${fmt(f.to)}` : 'Custom range'
  return DATE_PRESETS.find((d) => d.value === f.date)?.label ?? 'Any time'
}

/** The upload date: presets and a calendar range. `chip`: as the date's chip of the media list header (TES-779). */
export function DateFilter({ value, onChange, chip }: { value: MediaFilters; onChange: (patch: Partial<MediaFilters>) => void; chip?: boolean }) {
  const [open, setOpen] = useState(false)
  const wide = useMediaQuery('(min-width: 768px)')
  const range: DateRange | undefined = value.date === 'custom' ? { from: parseYmd(value.from), to: parseYmd(value.to) } : undefined
  const pick = (d: '' | DatePreset) => { onChange({ date: d, from: '', to: '' }); if (d !== 'custom') setOpen(false) }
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
      <PopoverContent align="end" collisionPadding={16} className="w-auto max-w-[calc(100vw-2rem)] p-0">
        <div className="flex flex-col sm:flex-row">
          <div className="flex flex-row flex-wrap gap-1 border-b p-2 sm:w-40 sm:flex-col sm:flex-nowrap sm:border-r sm:border-b-0" role="listbox" aria-label="Upload date">
            {([['', 'Any time'], ...DATE_PRESETS.map((d) => [d.value, d.label]), ['custom', 'Custom range']] as [string, string][]).map(([v, l]) => (
              <button key={v} type="button" role="option" aria-selected={value.date === v} onClick={() => pick(v as '' | DatePreset)}
                className={cn('flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', value.date === v && 'bg-accent font-medium')}>
                {l}{value.date === v && <Check className="size-3.5" />}
              </button>
            ))}
          </div>
          <div className={cn(value.date !== 'custom' && 'hidden sm:block sm:opacity-60')}>
            <Calendar mode="range" numberOfMonths={wide ? 2 : 1} selected={range} defaultMonth={range?.from ?? new Date(new Date().getFullYear(), new Date().getMonth() - (wide ? 1 : 0), 1)}
              disabled={{ after: new Date() }}
              onSelect={(r) => onChange({ date: 'custom', from: r?.from ? ymd(r.from) : '', to: r?.to ? ymd(r.to) : r?.from ? ymd(r.from) : '' })} />
            {value.date === 'custom' && (
              <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
                <span>{dateLabel(value)}</span>
                <Button size="xs" onClick={() => setOpen(false)}>Done</Button>
              </div>
            )}
          </div>
        </div>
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
