// WS-P (TES-224): library filters: search, kind chips with counts, upload date (presets + range calendar), type /
// tags / uploader / usage / alt text, sort and view (RR: grid, list or the Storage overview). State lives in the URL
// (see api.ts filtersToParams).
import { useEffect, useState } from 'react'
import { CalendarDays, ChartPie, Check, ChevronDown, LayoutGrid, List, ListFilter, SlidersHorizontal, X } from 'lucide-react'
import type { DateRange } from 'react-day-picker'
import { useDebounced, useMediaQuery } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ASSET_KINDS, DATE_PRESETS, NO_FILTERS, SORTS, activeFilterCount, type AssetKind, type DatePreset, type Facets, type MediaFilters } from './api'
import { KIND_ICONS, KIND_LABELS } from './shared'
import { SearchField } from '@/components/app/SearchField'
import { DATE_LOCALE } from '@/lib/time'

const KIND_PLURAL: Record<AssetKind, string> = { image: 'Images', vector: 'Vectors', pdf: 'PDFs', document: 'Documents', video: 'Video', audio: 'Audio', archive: 'Archives', other: 'Other' }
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

function MoreFilters({ value, facets, onChange }: { value: MediaFilters; facets?: Facets; onChange: (patch: Partial<MediaFilters>) => void }) {
  const n = value.mime.length + value.tags.length + value.uploader.length + (value.usage ? 1 : 0) + (value.alt ? 1 : 0) + (value.duplicates ? 1 : 0)
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const Opt = ({ on, onClick, children, count }: { on: boolean; onClick: () => void; children: React.ReactNode; count?: number }) => (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent">
      <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', on && 'border-primary bg-primary text-primary-foreground')}>{on && <Check className="size-3" />}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>{count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={cn('gap-1.5', n > 0 && 'border-primary/50 bg-primary/5')}><SlidersHorizontal />Filters{n > 0 && <Badge className="h-4 min-w-4 px-1 text-[10px]">{n}</Badge>}</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(70svh,520px)] w-72 overflow-y-auto p-2" role="menu">
        <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Usage</p>
        <Opt on={value.usage === 'used'} onClick={() => onChange({ usage: value.usage === 'used' ? '' : 'used' })} count={facets?.usage.used ?? 0}>Used in documents</Opt>
        <Opt on={value.usage === 'unused'} onClick={() => onChange({ usage: value.usage === 'unused' ? '' : 'unused' })} count={facets?.usage.unused ?? 0}>Not used anywhere</Opt>
        {(!!facets?.altText?.missing || value.alt) && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Alt text</p>
          <Opt on={value.alt === 'missing'} onClick={() => onChange({ alt: value.alt === 'missing' ? '' : 'missing' })} count={facets?.altText?.missing ?? 0}>Missing alt text</Opt>
        </>}
        <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Look-alikes</p>
        {/* TES-548: counted only while the filter is on (finding them costs a pass over every image hash). */}
        <Opt on={value.duplicates} onClick={() => onChange({ duplicates: !value.duplicates })} count={value.duplicates ? facets?.nearDuplicates : undefined}>Near-duplicates</Opt>
        {!!facets?.tags.length && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Tags</p>
          {facets.tags.slice(0, 40).map((t) => <Opt key={t.tag} on={value.tags.includes(t.tag)} onClick={() => onChange({ tags: toggle(value.tags, t.tag) })} count={t.count}>{t.tag}</Opt>)}
        </>}
        {!!facets?.uploaders.length && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Uploaded by</p>
          {facets.uploaders.map((u) => <Opt key={u.id} on={value.uploader.includes(u.id)} onClick={() => onChange({ uploader: toggle(value.uploader, u.id) })} count={u.count}>{u.name}{u.kind === 'token' ? ' (token)' : ''}</Opt>)}
        </>}
        {!!facets?.mimeTypes.length && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">File type</p>
          {facets.mimeTypes.slice(0, 30).map((m) => <Opt key={m.mime} on={value.mime.includes(m.mime)} onClick={() => onChange({ mime: toggle(value.mime, m.mime) })} count={m.count}><span className="font-mono text-xs">{m.mime}</span></Opt>)}
        </>}
      </PopoverContent>
    </Popover>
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

export function MediaToolbar({ value, facets, total, onChange, view, onView, lockedKinds }: {
  value: MediaFilters; facets?: Facets; total?: number; onChange: (patch: Partial<MediaFilters>) => void
  view?: MediaView; onView?: (v: MediaView) => void; lockedKinds?: AssetKind[]
}) {
  const [q, setQ] = useState(value.q)
  const dq = useDebounced(q, 250)
  useEffect(() => { if (dq !== value.q) onChange({ q: dq }) }, [dq]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setQ(value.q) }, [value.q])
  const kinds = (lockedKinds ?? ASSET_KINDS).filter((k) => (facets?.kinds[k] ?? 0) > 0 || value.kind.includes(k))
  const active = activeFilterCount(value)
  const chips: { label: string; clear: () => void }[] = [
    ...value.tags.map((t) => ({ label: `Tag: ${t}`, clear: () => onChange({ tags: value.tags.filter((x) => x !== t) }) })),
    ...value.uploader.map((u) => ({ label: `By ${facets?.uploaders.find((x) => x.id === u)?.name ?? u}`, clear: () => onChange({ uploader: value.uploader.filter((x) => x !== u) }) })),
    ...value.mime.map((m) => ({ label: m, clear: () => onChange({ mime: value.mime.filter((x) => x !== m) }) })),
    ...(value.usage ? [{ label: value.usage === 'used' ? 'Used' : 'Unused', clear: () => onChange({ usage: '' }) }] : []),
    ...(value.alt ? [{ label: 'Missing alt text', clear: () => onChange({ alt: '' }) }] : []),
    ...(value.duplicates ? [{ label: 'Near-duplicates', clear: () => onChange({ duplicates: false }) }] : []), // TES-548
    ...(value.similarTo ? [{ label: 'Similar to one image', clear: () => onChange({ similarTo: '' }) }] : []),
    ...(value.date ? [{ label: `Uploaded: ${dateLabel(value)}`, clear: () => onChange({ date: '', from: '', to: '' }) }] : []),
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField className="min-w-0 flex-1 basis-56" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, title, alt text, tags…" aria-label="Search assets" inputClassName="h-8" />
        {/* The controls wrap as one group: below the search when the row is too narrow, never one button alone. */}
        <div className="flex flex-wrap items-center gap-2">
          <DateFilter value={value} onChange={onChange} />
          <MoreFilters value={value} facets={facets} onChange={onChange} />
          <Select value={value.sort} onValueChange={(v) => onChange({ sort: v as MediaFilters['sort'] })}>
            <SelectTrigger size="sm" className="w-auto gap-1.5" aria-label="Sort"><ListFilter className="size-4 text-muted-foreground" /><SelectValue /></SelectTrigger>
            <SelectContent align="end">{SORTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
          {onView && view && <ViewToggle view={view} onView={onView} />}
        </div>
      </div>
      {kinds.length > 1 && (
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]" role="group" aria-label="Filter by kind">
          <KindChip on={!value.kind.length} onClick={() => onChange({ kind: [] })} label="All" count={facets ? Object.values(facets.kinds).reduce((a, b) => a + b, 0) : total} />
          {kinds.map((k) => {
            const Icon = KIND_ICONS[k]
            return <KindChip key={k} on={value.kind.includes(k)} icon={<Icon className="size-3.5" />} label={KIND_PLURAL[k]} count={facets?.kinds[k]} title={KIND_LABELS[k]}
              onClick={() => onChange({ kind: value.kind.includes(k) ? value.kind.filter((x) => x !== k) : [...value.kind, k] })} />
          })}
        </div>
      )}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
          {chips.map((c) => (
            <span key={c.label} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pr-1 pl-2.5 text-xs">
              {c.label}<button type="button" onClick={c.clear} className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground" aria-label={`Remove filter ${c.label}`}><X className="size-3" /></button>
            </span>
          ))}
          {active > 1 && <Button size="xs" variant="ghost" onClick={() => onChange(NO_FILTERS)}>Clear all</Button>}
        </div>
      )}
    </div>
  )
}

function KindChip({ on, onClick, label, count, icon, title }: { on: boolean; onClick: () => void; label: string; count?: number; icon?: React.ReactNode; title?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title}
      className={cn('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        on ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')}>
      {icon}{label}{count !== undefined && <span className={cn('tabular-nums', on ? 'opacity-80' : 'text-muted-foreground')}>{count}</span>}
    </button>
  )
}
