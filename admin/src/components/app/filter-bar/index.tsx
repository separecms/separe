// 0.34 (TES-365): the filter bar's building blocks, shared by Analytics (0.32) and Activity. They hold no state of
// their own beyond an open popover: the page keeps its filters in the URL and passes values and setters in.
//
//   <PeriodPicker value={{ range, from, to, tz }} ranges={RANGES} onChange={(patch) => set(patch)} />
//   <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="…" label="Search activity" />
//   <AddFilter source={dims} active={(d) => !!f.dims[d]} value={(d) => f.dims[d]} onApply={setDim} />
//   <FilterChip source={dims} def={DEF} value={f.dims[id]} onChange={(v) => setDim(id, v)} />
//   <ExportMenu label="Activity" href={(fmt) => url(fmt)} />
//
// TES-766: a dimension with `range` (the request log's duration) is a number range instead of a value set: presets
// ("≥ 500 ms") and a custom minimum and maximum, one value in the API grammar (`500..`, `..50`, `100..500`).
//
// A DimSource describes the dimensions (label, hint, closed value sets, monospace, prefix matching), how values read
// and where suggestions come from (facets of the current filters, with counts).
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { browserZone, dateRange, fullDate } from '@/lib/time'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DateRange } from 'react-day-picker'
import { Check, ChevronDown, ChevronsUpDown, Clock, Download, Filter, Globe2, Plus, X } from 'lucide-react'
import { useDebounced, useShortcut } from '@/lib/hooks'
import { allZones, fmtCount, tzShort, utcToZoned, validTz, zonedToUtc, type DimFilter } from '@/lib/analytics-filters'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/app/SearchField'

export type { DimFilter }

// ------------------------------------------------------------------------------------------------ dimensions
export interface FilterDimDef {
  id: string; label: string; hint: string
  /** A closed set of values (no facet lookup needed). */
  values?: { value: string; label: string }[]
  /** Values are code (ids, routes, actions): monospace. */
  mono?: boolean
  /** A trailing * is a prefix match. */
  prefix?: boolean
  /** TES-766: a number range (one value `min..max`) with presets, instead of a set of values. */
  range?: RangeSpec
  /** TES-779: the list takes one value: picking one applies it at once, nothing is left out. */
  single?: boolean
  /** TES-779: values cannot be left out (no "Is not"). */
  noExclude?: boolean
  /** TES-824: its own editor instead of the value list (a date's DateChoice); `done` closes the menu. */
  editor?: (done: () => void) => ReactNode
  /** TES-863: the Filter menu's heading over this dimension and the ones after it with the same group. */
  group?: string
  /** TES-863: a chip of a dimension with its own editor names the dimension before its value. */
  labelled?: boolean
}
/** A number-range dimension: its unit, the presets (`{ value: '500..', label: '≥ 500 ms' }`) and how a value reads. */
export interface RangeSpec { unit: string; presets: { value: string; label: string }[]; format: (v: string) => string }
/** `min..max` from two typed bounds (either may be empty), or null when neither is a number or min > max. */
export function rangeValue(min: string, max: string): string | null {
  const a = min.trim(), b = max.trim()
  const num = (x: string) => x === '' || /^\d+(\.\d+)?$/.test(x)
  if ((!a && !b) || !num(a) || !num(b) || (a && b && Number(a) > Number(b))) return null
  return `${a}..${b}`
}
/** `group` heads the suggestions it belongs to (groups in the order they come); `note` is a line under the value. */
export interface FacetValue { value: string; label?: string; count: number; group?: string; note?: string }
export interface DimSource {
  dims: FilterDimDef[]
  /** Suggestions for one dimension with the other filters applied (React Query key and function). */
  facets: (dim: string) => { queryKey: readonly unknown[]; queryFn: () => Promise<FacetValue[]> }
  /** Values known without a lookup (datasets of the project). */
  known?: (dim: string) => string[]
  /** A value as people read it. */
  label: (dim: string, value: string) => string
}

/** A dimension filter as a chip: "Via is MCP, API", "Outcome is not Success"; click edits, × removes. */
export function FilterChip({ source, def, value, onChange, onOpenChange }: { source: DimSource; def: FilterDimDef; value: DimFilter; onChange: (v: DimFilter | null) => void; /** Its editor opened or closed. */ onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false)
  const setOpen = (o: boolean) => { setOpenState(o); onOpenChange?.(o) }
  const label = (v: string) => (def.range ? def.range.format(v) : source.label(def.id, v))
  const parts: ReactNode[] = []
  if (def.range) { // "Duration ≥ 500 ms", "Duration not 100–500 ms"
    if (value.in.length) parts.push(<span key="in" className="font-medium">{value.in.map(label).join(', ')}</span>)
    if (value.not.length) parts.push(<span key="not"><span className="text-muted-foreground">{value.in.length ? ', ' : ''}not </span><span className="font-medium">{value.not.map(label).join(', ')}</span></span>)
  } else {
    const list = (vals: string[]) => vals.slice(0, 2).map(label).join(', ') + (vals.length > 2 ? ` +${vals.length - 2}` : '')
    // Code values (ids, actions) are monospace; names the source knows for them are not.
    const mono = def.mono && [...value.in, ...value.not].every((v) => label(v) === v)
    if (value.in.length) parts.push(<span key="in"><span className="text-muted-foreground">is </span><span className={cn('font-medium', mono && 'font-mono')}>{list(value.in)}</span></span>)
    if (value.not.length) parts.push(<span key="not">{value.in.length ? <span className="text-muted-foreground">, </span> : null}<span className="text-muted-foreground">is not </span><span className={cn('font-medium line-through decoration-muted-foreground/60', mono && 'font-mono')}>{list(value.not)}</span></span>)
  }
  if (def.editor) parts.splice(0, parts.length, <span key="v" className="font-medium">{value.in.map(label).join(', ')}</span>) // TES-824: its own words ("Published date · Last 7 days")
  const named = !def.editor || def.labelled
  const text = def.range || def.editor ? `${def.label} ${[...value.in.map(label), ...value.not.map((v) => `not ${label(v)}`)].join(', ')}`
    : `${def.label} ${value.in.length ? `is ${value.in.join(', ')}` : ''}${value.in.length && value.not.length ? ', ' : ''}${value.not.length ? `is not ${value.not.join(', ')}` : ''}`
  return (
    <span role="listitem" className="inline-flex h-7 max-w-full min-w-0 items-center rounded-md border bg-secondary text-xs" data-testid={`filter-chip-${def.id}`}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className="flex h-full min-w-0 items-center gap-1 rounded-l-md pl-2 pr-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Edit filter: ${text}`}>
            {named && <span className="shrink-0 text-muted-foreground">{def.label}{def.editor ? ':' : ''}</span>}<span className="min-w-0 truncate">{parts}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={16} className="w-[min(22rem,calc(100vw-2rem))] p-0">
          {def.editor ? <div className="p-3">{def.editor(() => setOpen(false))}</div>
            : def.range ? <RangeEditor def={def} spec={def.range} value={value} onApply={(v) => { onChange(v); setOpen(false) }} />
            : <DimEditor source={source} def={def} value={value} onApply={(v) => { onChange(v); setOpen(false) }} />}
        </PopoverContent>
      </Popover>
      <button type="button" className="flex h-full items-center rounded-r-md px-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Remove filter ${def.label}`} onClick={() => onChange(null)}><X className="size-3" /></button>
    </span>
  )
}

/**
 * "Filter +": pick a dimension, then its values. TES-779: `count` shows how many filters are on (the list header), and
 * `shortcut` opens it with F (the page's main list).
 */
export function AddFilter({ source, value, onApply, count, shortcut = false, compact = false }: { source: DimSource; value: (dim: string) => DimFilter | undefined; onApply: (dim: string, v: DimFilter | null) => void; count?: number; shortcut?: boolean; /** An icon button (a narrow pane): no word, no plus. */ compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [dim, setDimSel] = useState<string | null>(null)
  useEffect(() => { if (!open) setDimSel(null) }, [open])
  useShortcut('list.filter', (e) => { e.preventDefault(); setOpen(true) }, shortcut)
  const def = source.dims.find((d) => d.id === dim)
  const name = count ? `Filter: ${count} filter${count === 1 ? '' : 's'} on` : 'Filter'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size={compact && !count ? 'icon-sm' : 'sm'} className={cn(!!count && 'border-primary/50 text-primary')} aria-label={name} aria-keyshortcuts={shortcut ? 'F' : undefined} title={shortcut ? `${name} (F)` : undefined} data-testid="add-filter" data-filters={count ?? undefined}>
          <Filter className="opacity-60" /><span className={compact ? 'sr-only' : undefined}>Filter</span>
          {count ? <span className="rounded-full bg-primary px-1.5 text-[10px] leading-4 font-medium text-primary-foreground tabular-nums" aria-hidden>{count}</span> : !compact && <Plus className="size-3.5 opacity-60" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-[min(22rem,calc(100vw-2rem))] p-0">
        {def?.editor ? (
          <div className="flex flex-col">
            <p className="border-b px-3 py-2 text-sm font-medium"><button type="button" className="mr-1 text-muted-foreground hover:text-foreground" onClick={() => setDimSel(null)} aria-label="Back to dimensions">‹</button>{def.label}</p>
            <div className="p-3">{def.editor(() => setOpen(false))}</div>
          </div>
        ) : def?.range ? <RangeEditor def={def} spec={def.range} value={value(def.id) ?? { in: [], not: [] }} onBack={() => setDimSel(null)} onApply={(v) => { onApply(def.id, v); setOpen(false) }} />
          : def ? <DimEditor source={source} def={def} value={value(def.id) ?? { in: [], not: [] }} onBack={() => setDimSel(null)} onApply={(v) => { onApply(def.id, v); setOpen(false) }} /> : (
          <Command>
            <CommandInput placeholder="Filter by…" />
            <CommandList className="max-h-[min(24rem,var(--radix-popover-content-available-height,24rem))]">
              <CommandEmpty>No dimension matches.</CommandEmpty>
              {/* TES-863: dimensions in a row with the same group share a heading ("Fields"); groups are separated. */}
              {dimGroups(source.dims).map((g, gi) => (
                <Fragment key={gi}>
                  {gi > 0 && <CommandSeparator />}
                  <CommandGroup heading={g.heading}>
                    {g.dims.map((d) => (
                      <CommandItem key={d.id} value={`${d.label} ${d.id}`} onSelect={() => setDimSel(d.id)} className="items-start" data-testid={`filter-dim-${d.id}`}>
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5">{d.label}{value(d.id) && <span className="size-1.5 rounded-full bg-primary" aria-label="active" />}</p>
                          <p className="text-xs text-muted-foreground">{d.hint}</p>
                        </div>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </Fragment>
              ))}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** Consecutive dimensions of one group, in order (a dimension without a group starts a group without a heading). */
function dimGroups(dims: FilterDimDef[]): { heading?: string; dims: FilterDimDef[] }[] {
  const out: { heading?: string; dims: FilterDimDef[] }[] = []
  for (const d of dims) {
    const last = out[out.length - 1]
    if (last && last.heading === d.group) last.dims.push(d)
    else out.push({ heading: d.group, dims: [d] })
  }
  return out
}

/** Pick values of one dimension: suggestions from the facets (with counts), any typed value, include or exclude. */
export function DimEditor({ source, def, value, onApply, onBack }: { source: DimSource; def: FilterDimDef; value: DimFilter; onApply: (v: DimFilter | null) => void; onBack?: () => void }) {
  const [mode, setMode] = useState<'in' | 'not'>(value.in.length || !value.not.length ? 'in' : 'not')
  const [sel, setSel] = useState<Set<string>>(new Set(mode === 'in' ? value.in : value.not))
  const [text, setText] = useState('')
  const fq = source.facets(def.id)
  const facets = useQuery({ queryKey: fq.queryKey, queryFn: fq.queryFn, staleTime: 30_000, retry: false })
  const counts = new Map((facets.data ?? []).map((x) => [x.value, x.count]))
  const names = new Map((facets.data ?? []).filter((x) => x.label).map((x) => [x.value, x.label!]))
  const known = def.values?.map((v) => v.value) ?? source.known?.(def.id) ?? []
  const values = [...new Set([...known, ...(facets.data ?? []).map((x) => x.value), ...sel])].filter((v) => v !== '' || counts.has(''))
  if (!def.values) values.sort((a, b) => (counts.get(b) ?? -1) - (counts.get(a) ?? -1))
  // Grouped suggestions (the activity's Who: people, then agents and tokens): one heading per group, in the facets' order.
  const groupOf = new Map((facets.data ?? []).filter((x) => x.group).map((x) => [x.value, x.group!]))
  const notes = new Map((facets.data ?? []).filter((x) => x.note).map((x) => [x.value, x.note!]))
  const groups = groupOf.size ? [...new Set([...(facets.data ?? []).map((x) => x.group ?? 'Other'), 'Other'])].map((g) => ({ g, vals: values.filter((v) => (groupOf.get(v) ?? 'Other') === g) })).filter((x) => x.vals.length) : null
  const switchMode = (m: 'in' | 'not') => { if (!m) return; setMode(m); setSel(new Set(m === 'in' ? value.in : value.not)) }
  // TES-779: a dimension the list takes one value of applies the value picked.
  const toggle = (v: string) => (def.single ? onApply({ in: [v], not: [] }) : setSel((s) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n }))
  const exclusion = !def.single && !def.noExclude
  /** A typed value that is no suggestion can be added, unless the list takes one of a closed set. */
  const free = !(def.values && (def.single || def.noExclude))
  const typed = text.trim()
  const item = (v: string) => {
    const name = v === '' ? '(none)' : names.get(v) ?? source.label(def.id, v)
    return (
      <CommandItem key={v} value={`${v} ${name}`} onSelect={() => toggle(v)} data-checked={sel.has(v)}>
        <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', sel.has(v) && 'border-primary bg-primary text-primary-foreground')} aria-hidden>{sel.has(v) && <Check className="size-3" />}</span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate', def.mono && !names.has(v) && name === v && 'font-mono text-xs')}>{name}</span>
          {notes.has(v) && <span className="block truncate text-xs text-muted-foreground">{notes.get(v)}</span>}
        </span>
        {counts.has(v) && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtCount(counts.get(v))}</span>}
      </CommandItem>
    )
  }
  const apply = () => {
    const chosen = [...sel, ...(typed && !sel.has(typed) && !values.includes(typed) && sel.size === 0 ? [typed] : [])]
    const other = mode === 'in' ? value.not.filter((v) => !chosen.includes(v)) : value.in.filter((v) => !chosen.includes(v))
    const next = mode === 'in' ? { in: chosen, not: other } : { in: other, not: chosen }
    onApply(next.in.length || next.not.length ? next : null)
  }
  return (
    <div className="flex flex-col">
      <div className="flex items-start justify-between gap-2 border-b px-3 py-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{onBack && <button type="button" className="mr-1 text-muted-foreground hover:text-foreground" onClick={onBack} aria-label="Back to dimensions">‹</button>}{def.label}</p>
          <p className="text-xs text-muted-foreground">{def.hint}</p>
        </div>
        {exclusion && (
          <ToggleGroup type="single" size="sm" variant="outline" value={mode} onValueChange={(m) => switchMode(m as 'in' | 'not')} aria-label="Match">
            <ToggleGroupItem value="in" className="px-2 text-xs">Is</ToggleGroupItem>
            <ToggleGroupItem value="not" className="px-2 text-xs">Is not</ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      <Command shouldFilter>
        <CommandInput placeholder={def.prefix ? 'Value, or a prefix ending in *' : free ? 'Search or type a value' : 'Search the values'} value={text} onValueChange={setText}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); apply() } }} />
        <CommandList className="max-h-64">
          <CommandEmpty>{facets.isLoading ? 'Loading values…' : typed ? (free ? 'No suggestion: press Add below.' : 'No value matches.') : 'No values to suggest.'}</CommandEmpty>
          {free && typed && !values.includes(typed) && (
            <CommandGroup>
              <CommandItem value={`__add ${typed}`} onSelect={() => { toggle(typed); setText('') }}><Plus className="size-3.5" />Add <span className="font-mono">{typed}</span>{def.prefix && typed.endsWith('*') && <span className="text-xs text-muted-foreground">(prefix)</span>}</CommandItem>
            </CommandGroup>
          )}
          {groups ? groups.map(({ g, vals }) => (
            <CommandGroup key={g} heading={g} data-testid={`facet-group-${g}`}>{vals.map(item)}</CommandGroup>
          )) : (
            <CommandGroup heading={facets.isError ? 'Suggestions are unavailable' : values.length ? (mode === 'in' ? 'Show only' : 'Hide') : undefined}>
              {values.map(item)}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => onApply(null)} disabled={!value.in.length && !value.not.length}>Remove</Button>
        {!def.single && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground tabular-nums">{sel.size ? `${sel.size} selected` : ''}</span>
            <Button size="sm" onClick={apply} disabled={!sel.size && !typed && !value.in.length && !value.not.length}>Apply</Button>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * TES-766: pick a number range: a preset (≥ 100 ms, ≥ 500 ms, ≥ 1 s) or a custom minimum and maximum. One range per
 * filter (the API takes a list, the editor keeps it simple); Remove clears it.
 */
export function RangeEditor({ def, spec, value, onApply, onBack }: { def: FilterDimDef; spec: RangeSpec; value: DimFilter; onApply: (v: DimFilter | null) => void; onBack?: () => void }) {
  const cur = value.in[0] ?? ''
  const [choice, setChoice] = useState(() => (!cur ? spec.presets[0]?.value ?? 'custom' : spec.presets.some((p) => p.value === cur) ? cur : 'custom'))
  const [lo, hi] = cur.includes('..') ? cur.split('..') : ['', '']
  const [min, setMin] = useState(lo)
  const [max, setMax] = useState(hi)
  const custom = choice === 'custom'
  const next = custom ? rangeValue(min, max) : choice
  const bad = custom && (min.trim() !== '' || max.trim() !== '') && next === null
  const apply = () => { if (next) onApply({ in: [next], not: [] }) }
  return (
    <form className="flex flex-col" onSubmit={(e) => { e.preventDefault(); apply() }} data-testid={`range-editor-${def.id}`}>
      <div className="border-b px-3 py-2">
        <p className="text-sm font-medium">{onBack && <button type="button" className="mr-1 text-muted-foreground hover:text-foreground" onClick={onBack} aria-label="Back to dimensions">‹</button>}{def.label}</p>
        <p className="text-xs text-muted-foreground">{def.hint}</p>
      </div>
      <RadioGroup value={choice} onValueChange={setChoice} className="gap-0.5 p-2" aria-label={def.label}>
        {[...spec.presets, { value: 'custom', label: 'Custom range' }].map((p) => (
          <label key={p.value} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted has-[[data-state=checked]]:bg-muted">
            <RadioGroupItem value={p.value} />{p.label}
          </label>
        ))}
      </RadioGroup>
      {custom && (
        <div className="grid grid-cols-2 gap-2 px-3 pb-2">
          <div className="grid gap-1"><Label htmlFor={`range-${def.id}-min`} className="text-xs">At least ({spec.unit})</Label>
            <Input id={`range-${def.id}-min`} value={min} onChange={(e) => setMin(e.target.value)} inputMode="decimal" placeholder="200" className="h-8 font-mono text-xs" aria-invalid={bad || undefined} autoFocus /></div>
          <div className="grid gap-1"><Label htmlFor={`range-${def.id}-max`} className="text-xs">At most ({spec.unit})</Label>
            <Input id={`range-${def.id}-max`} value={max} onChange={(e) => setMax(e.target.value)} inputMode="decimal" placeholder="Any" className="h-8 font-mono text-xs" aria-invalid={bad || undefined} /></div>
          <p className={cn('col-span-2 text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>{bad ? 'Numbers only, and the minimum not above the maximum.' : 'Leave one side empty for an open range.'}</p>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => onApply(null)} disabled={!value.in.length && !value.not.length}>Remove</Button>
        <Button type="submit" size="sm" disabled={!next}>Apply</Button>
      </div>
    </form>
  )
}

// ------------------------------------------------------------------------------------------------ search
/** A debounced search box (press / anywhere on the page to focus it). */
export function SearchInput({ value, onChange, placeholder, label, className, shortcut = true }: { value: string | undefined; onChange: (q: string | null) => void; placeholder: string; label: string; /** Sizes the box (default: a line of its own on phones, 12–20rem). */ className?: string; /** / focuses it (the page's main list). */ shortcut?: boolean }) {
  const [v, setV] = useState(value ?? '')
  const q = useDebounced(v.trim(), 350)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if ((value ?? '') !== q) onChange(q || null) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if ((value ?? '') !== v.trim() && (value ?? '') !== q) setV(value ?? '') }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  useShortcut('search', (e) => { e.preventDefault(); ref.current?.focus() }, shortcut) // TES-786
  return (
    <SearchField className={className ?? 'min-w-0 flex-1 basis-full sm:max-w-xs sm:basis-48'} ref={ref} value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} inputClassName="h-8 pr-8" aria-label={label} aria-keyshortcuts={shortcut ? "/" : undefined}>
      {v ? <button type="button" aria-label="Clear the search" onClick={() => { setV(''); onChange(null) }} className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm text-muted-foreground hover:text-foreground"><X className="size-3.5" /></button>
        : shortcut && <Kbd className="absolute top-1/2 right-2 hidden -translate-y-1/2 sm:inline-flex">/</Kbd>}
    </SearchField>
  )
}
/** The search as a chip next to the dimension chips. */
export function TextChip({ q, onClear }: { q: string; onClear: () => void }) {
  return (
    <span role="listitem" className="inline-flex h-7 items-center gap-1 rounded-md border bg-secondary pr-1 pl-2 text-xs">
      <span className="text-muted-foreground">Text</span><span className="max-w-48 truncate font-mono">{q}</span>
      <button type="button" className="rounded-sm p-0.5 hover:bg-muted" aria-label={`Remove filter text ${q}`} onClick={onClear}><X className="size-3" /></button>
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ period
export interface PeriodValue { range: string | null; from?: string; to?: string; tz: string }
export interface PeriodPreset { id: string; label: string; short: string; kind: 'relative' | 'calendar' }
export type PeriodPatch = { range?: string | null; from?: string | null; to?: string | null; tz?: string | null }

function rangeLabel(f: PeriodValue, ranges: PeriodPreset[], anyTime?: boolean): string {
  if (f.range) return ranges.find((r) => r.id === f.range)?.label ?? f.range
  const a = f.from ? Date.parse(f.from) : NaN, b = f.to ? Date.parse(f.to) : Date.now()
  if (anyTime && !f.from && !f.to) return 'Any time'
  if (Number.isNaN(a)) return 'Custom period'
  return f.to ? dateRange(a, b, { time: true, timeZone: f.tz }) : `${fullDate(a, { timeZone: f.tz })} – now`
}
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const fromYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }

/** The period: presets (last 15 minutes … 12 months, calendar days and months) or a custom from/to, in a time zone. */
export function PeriodPicker({ value: f, ranges, onChange, note, anyTime, compact }: { value: PeriodValue; ranges: PeriodPreset[]; onChange: (patch: PeriodPatch) => void; note?: string
  /** TES-798: a list's period can be Any time (no period: its default). */
  anyTime?: boolean
  /** A narrow list (Submissions): the clock alone while it is Any time, and no time zone next to a period. */
  compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [tz, setTz] = useState(f.tz)
  // The custom period as wall-clock dates and times in the chosen zone.
  const init = () => {
    const to = f.to ? Date.parse(f.to) : Date.now()
    const from = f.from ? Date.parse(f.from) : to - 7 * 86400_000
    const a = utcToZoned(from, f.tz), b = utcToZoned(to, f.tz)
    return { from: a.slice(0, 10), fromTime: a.slice(11), to: b.slice(0, 10), toTime: b.slice(11) }
  }
  const [c, setC] = useState(init)
  useEffect(() => { if (open) { setTz(f.tz); setC(init()) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const tzParam = (z: string) => (z === browserZone() ? null : z)
  const pick = (r: string) => { onChange({ range: r, from: null, to: null, tz: tzParam(tz) }); setOpen(false) }
  const fromMs = zonedToUtc(`${c.from}T${c.fromTime || '00:00'}`, tz), toMs = zonedToUtc(`${c.to}T${c.toTime || '23:59'}`, tz)
  const invalid = !c.from || !c.to || Number.isNaN(fromMs) || Number.isNaN(toMs) ? 'Pick a start and an end' : fromMs >= toMs ? 'The end is before the start' : null
  const apply = () => {
    if (invalid) return
    onChange({ range: null, from: new Date(fromMs).toISOString().replace('.000Z', 'Z'), to: new Date(toMs).toISOString().replace('.000Z', 'Z'), tz: tzParam(tz) })
    setOpen(false)
  }
  const selected: DateRange | undefined = c.from ? { from: fromYmd(c.from), to: c.to ? fromYmd(c.to) : undefined } : undefined
  const label = rangeLabel(f, ranges, anyTime)
  const any = !!anyTime && !f.range && !f.from && !f.to
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size={compact && any ? 'icon-sm' : 'sm'} className={cn('max-w-full min-w-0', !(compact && any) && 'justify-start')} aria-label={`Period: ${label}, time zone ${f.tz}`} title={compact ? `Period: ${label}` : undefined} data-testid="period-picker">
          <Clock className="opacity-60" />
          {!(compact && any) && <span className="truncate">{label}</span>}
          {!compact && <span className="shrink-0 text-xs font-normal text-muted-foreground" title={f.tz}>{tzShort(f.tz)}</span>}
          {!(compact && any) && <ChevronDown className="opacity-50" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-auto max-w-[calc(100vw-2rem)] p-0">
        <div className="flex max-h-[min(36rem,80svh)] flex-col overflow-y-auto sm:flex-row">
          <div className="border-b p-2 sm:w-44 sm:border-r sm:border-b-0" role="listbox" aria-label="Preset periods">
            {anyTime && (
              <button type="button" role="option" aria-selected={any} onClick={() => { onChange({ range: null, from: null, to: null }); setOpen(false) }} data-testid="period-any-time"
                className={cn('mb-1 flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', any && 'bg-accent font-medium')}>
                Any time{any && <Check className="size-3.5" />}
              </button>
            )}
            {(['relative', 'calendar'] as const).map((kind) => (
              <div key={kind} className="mb-1 last:mb-0">
                <p className="px-2 pt-1 pb-1 text-[11px] font-medium text-muted-foreground uppercase">{kind === 'relative' ? 'Last' : 'Calendar'}</p>
                <div className="grid grid-cols-2 gap-0.5 sm:grid-cols-1">
                  {ranges.filter((r) => r.kind === kind).map((r) => (
                    <button key={r.id} type="button" role="option" aria-selected={f.range === r.id} onClick={() => pick(r.id)}
                      className={cn('flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', f.range === r.id && 'bg-accent font-medium')}>
                      {r.label}{f.range === r.id && <Check className="size-3.5" />}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <form className="space-y-3 p-3" onSubmit={(e) => { e.preventDefault(); apply() }} aria-label="Custom period">
            <p className="text-xs font-medium text-muted-foreground">Custom period</p>
            <Calendar mode="range" numberOfMonths={1} selected={selected} defaultMonth={selected?.from} disabled={{ after: new Date() }} className="p-0"
              onSelect={(r) => setC({ ...c, from: r?.from ? ymdLocal(r.from) : '', to: r?.to ? ymdLocal(r.to) : r?.from ? ymdLocal(r.from) : '' })} />
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1">
                <Label htmlFor="period-from" className="text-xs">From</Label>
                <DateTimeInput id="period-from" value={c.from} onChange={(v) => setC({ ...c, from: v })} dateClassName="w-full" inputClassName="h-8 px-2 text-xs" />
                <DateTimeInput kind="time" aria-label="From time" value={c.fromTime} onChange={(v) => setC({ ...c, fromTime: v })} className="w-full" inputClassName="h-8 px-2 text-xs" />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="period-to" className="text-xs">To</Label>
                <DateTimeInput id="period-to" value={c.to} onChange={(v) => setC({ ...c, to: v })} dateClassName="w-full" inputClassName="h-8 px-2 text-xs" />
                <DateTimeInput kind="time" aria-label="To time" value={c.toTime} onChange={(v) => setC({ ...c, toTime: v })} className="w-full" inputClassName="h-8 px-2 text-xs" />
              </div>
            </div>
            <div className="grid gap-1">
              <Label className="text-xs">Time zone</Label>
              <TimeZonePicker value={tz} onChange={setTz} />
              <p className="text-[11px] text-muted-foreground">Presets, days, months and every time shown use this zone.</p>
            </div>
            {invalid && c.from && <p className="text-xs text-destructive">{invalid}</p>}
            <div className="flex items-center justify-end gap-2">
              {tz !== f.tz && f.range && <Button type="button" size="sm" variant="ghost" onClick={() => pick(f.range!)}>Use zone with {ranges.find((r) => r.id === f.range)?.short}</Button>}
              <Button type="submit" size="sm" disabled={!!invalid}>Apply</Button>
            </div>
            {note && <p className="max-w-72 text-xs text-muted-foreground">{note}</p>}
          </form>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** A searchable time zone (every IANA zone the browser knows); `id` lets a form label point at it. */
export function TimeZonePicker({ value, onChange, id, disabled, size = 'sm', testId }: { value: string; onChange: (tz: string) => void; id?: string; disabled?: boolean; size?: 'sm' | 'default'; testId?: string }) {
  const [open, setOpen] = useState(false)
  const zones = useMemo(() => (open ? allZones() : []), [open])
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size={size} role="combobox" aria-expanded={open} aria-label={id ? undefined : 'Time zone'} id={id} disabled={disabled} data-testid={testId} data-value={value} className="w-full min-w-0 justify-between font-normal">
          <span className="flex min-w-0 items-center gap-1.5"><Globe2 className="opacity-60" /><span className="truncate">{value}</span><span className="text-xs text-muted-foreground">{tzShort(value)}</span></span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(18rem,calc(100vw-2rem))] p-0">
        <Command>
          <CommandInput placeholder="Search time zones" />
          <CommandList className="max-h-64">
            <CommandEmpty>No time zone matches.</CommandEmpty>
            <CommandGroup>
              {zones.map((z) => (
                <CommandItem key={z} value={z} onSelect={() => { if (validTz(z)) onChange(z); setOpen(false) }}>
                  <Check className={cn('size-3.5', z === value ? 'opacity-100' : 'opacity-0')} /><span className="truncate">{z}</span><span className="ml-auto text-xs text-muted-foreground">{tzShort(z)}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

// ------------------------------------------------------------------------------------------------ export
export type ExportFormatId = 'csv' | 'ndjson' | 'json'
export const EXPORT_FORMATS: { id: ExportFormatId; label: string; hint: string }[] = [
  { id: 'csv', label: 'CSV', hint: 'Spreadsheets' },
  { id: 'ndjson', label: 'NDJSON', hint: 'One JSON object per line' },
  { id: 'json', label: 'JSON', hint: 'With the filters and the period' },
]
/** Export: every row that matches the filters (not only the page on screen), as a download. */
export function ExportMenu({ label, href, formats, disabled }: { label: string | null; href: (format: ExportFormatId) => string; formats?: ExportFormatId[]; disabled?: boolean }) {
  const off = disabled || label === null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" disabled={off} aria-label="Export" data-testid="export-menu"><Download /><span className="hidden sm:inline">Export</span><ChevronDown className="size-3.5 opacity-60" /></Button>
      </DropdownMenuTrigger>
      {!off && (
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{label}: every row that matches the filters, not only this page.</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {EXPORT_FORMATS.filter((x) => !formats || formats.includes(x.id)).map((x) => (
            <DropdownMenuItem key={x.id} asChild>
              <a href={href(x.id)} download data-testid={`export-${x.id}`}>
                <span className="font-medium">{x.label}</span><span className="ml-auto text-xs text-muted-foreground">{x.hint}</span>
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}
