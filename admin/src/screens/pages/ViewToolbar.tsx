// 0.54 (P, TES-448): a view's settings: filter (the Query builder's filter rows and operators), sort, group (board)
// and the columns (show, hide, drag to reorder). Every change edits the view's unsaved definition; the database shows
// it at once and "Save view" stores it for everyone (PUT …/views/:id).
// C14, TES-522: the layout (table, board, list, gallery), a gallery's cover and card size, and the view settings of the
// desk pane (ViewSettingsPanel: layout, group, cover, properties in one popover; the filter rows sit in the list's Filter).
// TES-527: the desk pane loads this module when its settings or Filter popover opens (ViewToolbarLazy.tsx).
import { useEffect, useMemo, useRef, useState } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Columns3, Eye, EyeOff, Filter, GripVertical, Group, Image as ImageIcon, ListTree, Plus, SlidersHorizontal, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { DocumentView } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { FilterRow } from '@/screens/query/QueryBuilder'
import type { Filter as BuilderFilter } from '@/screens/query/builder'
import type { ViewDef } from './api'
import { fieldById, fromBuilderFilter, toBuilderFilter, type ViewField } from './fields'
import { CARD_SIZES, LAYOUTS, NO_COVER, isFilterGroup, type CardSize, type ViewFilter, type ViewLayout } from './model'
import { viewFilterValue } from './FilterValue'
import { LAYOUT_ICON } from './ViewTabs'
import { Label } from '@/components/ui/label'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

type Change = (next: Partial<ViewDef>) => void
const LIMITS = { sort: 5, filter: 20 }

function ToolButton({ icon: Icon, label, count, active, testId, ...rest }: { icon: typeof Filter; label: string; count?: number; active?: boolean; testId: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size="sm" className={cn('h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground', active && 'text-primary hover:text-primary')} data-testid={testId} {...rest}>
      <Icon /><span className="max-sm:sr-only">{label}</span>{count ? <span className="tabular-nums">{count}</span> : null}
    </Button>
  )
}

// ---------------------------------------------------------------- sub-pages

/** Table views of a tree type: show the rows as the page tree (part of the view: Save view stores it). */
export function SubPagesToggle({ draft, onChange }: { draft: ViewDef; onChange: Change }) {
  const on = !!draft.nested
  return (
    <Tooltip><TooltipTrigger asChild>
      <ToolButton icon={ListTree} label="Sub-pages" active={on} aria-pressed={on} testId="view-subpages" onClick={() => onChange({ nested: !on })} />
    </TooltipTrigger><TooltipContent>{on ? 'Show every page as its own row' : 'Show sub-pages under their parent'}</TooltipContent></Tooltip>
  )
}

// ---------------------------------------------------------------- filter

/** A filter as the menu edits it: one row, or (TES-487) an OR group of rows. Incomplete rows live only in the menu. */
type Item = { row: BuilderFilter } | { any: BuilderFilter[] }
const itemsOf = (filter: ViewFilter[]): Item[] => filter.map((f) => (isFilterGroup(f) ? { any: f.any.map(toBuilderFilter) } : { row: toBuilderFilter(f) }))

export function FilterMenu({ draft, fields, lang, onChange }: { draft: ViewDef; fields: ViewField[]; lang: string; onChange: Change }) {
  const [open, setOpen] = useState(false)
  const count = draft.filter.length
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><ToolButton icon={Filter} label="Filter" count={count} active={count > 0} testId="view-filter" aria-label={`Filter${count ? ` (${count})` : ''}`} /></PopoverTrigger>
      <PopoverContent align="start" className="@container w-[min(40rem,calc(100vw-2rem))] p-3" data-testid="view-filter-menu">
        <p className="mb-2 text-xs text-muted-foreground">Pages match every filter. A group matches when any of its conditions does. “Me” and dates relative to today follow whoever views the page; “This page” is the page the view is linked in.</p>
        <FilterRows draft={draft} fields={fields} lang={lang} onChange={onChange} open={open} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * The filter rows of a view (C14: also inside the desk list's Filter panel). Incomplete rows live only while `open`;
 * closed, the rows follow the view (another tab, Reset).
 */
export function FilterRows({ draft, fields, lang, onChange, open }: { draft: ViewDef; fields: ViewField[]; lang: string; onChange: Change; open: boolean }) {
  const [items, setItems] = useState<Item[]>(() => itemsOf(draft.filter))
  // The rows follow the view (another tab, Reset) while the menu is closed; incomplete rows live only while it is open.
  const key = JSON.stringify(draft.filter)
  useEffect(() => { if (!open) setItems(itemsOf(draft.filter)) }, [key, open]) // eslint-disable-line react-hooks/exhaustive-deps
  const builders = useMemo(() => fields.map((f) => f.builder), [fields])
  const groupFields = useMemo(() => builders.filter((b) => !fieldById(fields, b.path).status), [builders, fields])
  // A removed row takes its focused button with it; the focus moves to "Add filter" first, so the menu stays open.
  const addRef = useRef<HTMLButtonElement>(null)
  const set = (next: Item[]) => {
    setItems(next)
    const complete: ViewFilter[] = []
    for (const it of next) {
      if ('row' in it) { const c = fromBuilderFilter(it.row, fields); if (c) complete.push(c); continue }
      const any = it.any.map((r) => fromBuilderFilter(r, fields)).filter((x): x is NonNullable<typeof x> => !!x)
      if (any.length) complete.push({ any })
    }
    if (JSON.stringify(complete) !== JSON.stringify(draft.filter)) onChange({ filter: complete as DocumentView['filter'] })
  }
  const blank = (): BuilderFilter => { const f = fields.find((x) => !x.status && x.ops.length) ?? fields[0]; return { field: f.id, op: f.ops[0], value: '' } }
  const value = (field: ViewField['builder'], op: BuilderFilter['op'], v: string, change: (v: string) => void, label: string) => viewFilterValue(fieldById(fields, field.path), op, v, change, label)
  const row = (r: BuilderFilter, n: number, onRow: (next: BuilderFilter) => void, onRemove: () => void, inGroup = false) => (
    <FilterRow key={n} n={n} row={r} fields={inGroup ? groupFields : builders} field={r.field ? fieldById(fields, r.field).builder : undefined} lang={lang} testId="view-filter-row"
      opsOf={(b) => fieldById(fields, b.path).ops} renderValue={value} onChange={onRow} onRemove={onRemove} />
  )
  let n = 0
  return (
    <>
        {items.length > 0 && (
          <ul className="mb-2 space-y-2">
            {items.map((it, i) => ('row' in it
              ? row(it.row, ++n, (next) => set(items.map((x, j) => (j === i ? { row: next } : x))), () => { addRef.current?.focus(); set(items.filter((_, j) => j !== i)) })
              : (
                <li key={`g${i}`} className="space-y-2 rounded-lg border border-dashed p-2" data-testid="view-filter-group">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                    <span>Any of</span>
                    <Button variant="ghost" size="xs" onClick={() => { addRef.current?.focus(); set(items.filter((_, j) => j !== i)) }} aria-label={`Remove group ${i + 1}`}><X />Remove group</Button>
                  </div>
                  <ul className="space-y-2">
                    {it.any.map((r, k) => row(r, ++n, (next) => set(items.map((x, j) => (j === i ? { any: it.any.map((y, m) => (m === k ? next : y)) } : x))),
                      () => set(items.map((x, j) => (j === i ? { any: it.any.filter((_, m) => m !== k) } : x)).filter((x) => !('any' in x) || x.any.length > 0)), true))}
                  </ul>
                  <Button variant="ghost" size="xs" disabled={it.any.length >= 10} onClick={() => set(items.map((x, j) => (j === i ? { any: [...it.any, blank()] } : x)))} data-testid="view-filter-group-add"><Plus />Or…</Button>
                </li>
              )))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button ref={addRef} variant="outline" size="sm" onClick={() => set([...items, { row: blank() }])} disabled={items.length >= LIMITS.filter} data-testid="view-filter-add"><Plus />Add filter</Button>
          <Button variant="ghost" size="sm" onClick={() => set([...items, { any: [blank(), blank()] }])} disabled={items.length >= LIMITS.filter} data-testid="view-filter-add-group"><Plus />Add OR group</Button>
        </div>
    </>
  )
}

// ---------------------------------------------------------------- sort

export function SortMenu({ draft, fields, onChange, testId = 'view-sort', emptyText }: { draft: ViewDef; fields: ViewField[]; onChange: Change
  /** TES-522: a linked view's own sort menu: its test id and what an empty sort means ("The view's sort."). */
  testId?: string; emptyText?: string }) {
  const sortable = fields.filter((f) => f.sortable)
  const set = (sort: ViewDef['sort']) => onChange({ sort })
  const addRef = useRef<HTMLButtonElement>(null)
  return (
    <Popover>
      <PopoverTrigger asChild><ToolButton icon={ArrowDownWideNarrow} label="Sort" count={draft.sort.length} active={draft.sort.length > 0} testId={testId} aria-label={`Sort${draft.sort.length ? ` (${draft.sort.length})` : ''}`} /></PopoverTrigger>
      <PopoverContent align="start" className="w-[min(26rem,calc(100vw-2rem))] p-3" data-testid={`${testId}-menu`}>
        {draft.sort.length === 0 && <p className="mb-2 text-xs text-muted-foreground">{emptyText ?? (draft.nested ? 'In the page tree\'s order.' : 'Last edited first.')}</p>}
        {draft.nested && draft.sort.length > 0 && <p className="mb-2 text-xs text-muted-foreground">Sub-pages sort within their parent.</p>}
        <ul className="mb-2 space-y-2">
          {draft.sort.map((s, i) => (
            <li key={i} className="flex items-center gap-2" data-testid="view-sort-row">
              <Select value={s.field} onValueChange={(field) => set(draft.sort.map((x, j) => (j === i ? { ...x, field } : x)))}>
                <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label={`Sort ${i + 1} field`}><SelectValue>{fieldById(fields, s.field).label}</SelectValue></SelectTrigger>
                <SelectContent>{sortable.map((f) => <SelectItem key={f.id} value={f.id}><f.icon className="text-muted-foreground" />{f.label}</SelectItem>)}</SelectContent>
              </Select>
              <Select value={s.dir} onValueChange={(dir) => set(draft.sort.map((x, j) => (j === i ? { ...x, dir: dir as 'asc' | 'desc' } : x)))}>
                <SelectTrigger size="sm" className="w-32 shrink-0" aria-label={`Sort ${i + 1} direction`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="asc"><ArrowUpNarrowWide />Ascending</SelectItem>
                  <SelectItem value="desc"><ArrowDownWideNarrow />Descending</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove sort ${i + 1}`} onClick={() => { addRef.current?.focus(); set(draft.sort.filter((_, j) => j !== i)) }}><X /></Button>
            </li>
          ))}
        </ul>
        <Button ref={addRef} variant="outline" size="sm" disabled={draft.sort.length >= LIMITS.sort || !sortable.length} data-testid="view-sort-add"
          onClick={() => { const f = sortable.find((x) => !draft.sort.some((s) => s.field === x.id)) ?? sortable[0]; set([...draft.sort, { field: f.id, dir: 'asc' }]) }}><Plus />Add sort</Button>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------- group (boards)

export function GroupMenu({ draft, fields, onChange }: { draft: ViewDef; fields: ViewField[]; onChange: Change }) {
  const groupable = fields.filter((f) => f.groupable)
  const current = draft.groupBy ? fieldById(fields, draft.groupBy) : undefined
  return (
    <Select value={draft.groupBy ?? undefined} onValueChange={(groupBy) => onChange({ groupBy, groupOrder: null, columns: draft.columns.filter((c) => c !== groupBy) })}>
      <SelectTrigger size="sm" className="h-8 w-auto max-w-56 gap-1.5 border-0 bg-transparent px-2 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:bg-transparent" aria-label="Group by" data-testid="view-group">
        <Group className="size-4" /><span className="max-sm:sr-only">Group:</span><SelectValue placeholder="Pick a field">{current?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent>{groupable.map((f) => <SelectItem key={f.id} value={f.id}><f.icon className="text-muted-foreground" />{f.label}</SelectItem>)}</SelectContent>
    </Select>
  )
}

// ---------------------------------------------------------------- columns

export function ColumnsMenu({ shown, fields, onChange, exclude, label = 'Properties' }: { shown: string[]; fields: ViewField[]; onChange: (columns: string[]) => void; exclude?: string | null; /** TES-522: "Form fields" in a form view. */ label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild><ToolButton icon={Columns3} label={label} testId="view-columns" aria-label={label === 'Properties' ? 'Properties shown' : label} /></PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1.5" data-testid="view-columns-menu"><ColumnsList shown={shown} fields={fields} onChange={onChange} exclude={exclude} /></PopoverContent>
    </Popover>
  )
}

/** The shown properties (drag to reorder, hide) and the hidden ones (show). */
export function ColumnsList({ shown, fields, onChange, exclude }: { shown: string[]; fields: ViewField[]; onChange: (columns: string[]) => void; exclude?: string | null }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const hidden = fields.filter((f) => f.column && f.id !== exclude && !shown.some((s) => s.toLowerCase() === f.id.toLowerCase()))
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    onChange(arrayMove(shown, shown.indexOf(String(e.active.id)), shown.indexOf(String(e.over.id))))
  }
  return (
      <>
        <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Shown · drag to reorder</p>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={shown} strategy={verticalListSortingStrategy}>
            <ul>{shown.map((id) => <ColumnItem key={id} f={fieldById(fields, id)} onToggle={() => onChange(shown.filter((x) => x !== id))} shown />)}</ul>
          </SortableContext>
        </DndContext>
        {shown.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">Only the title.</p>}
        {hidden.length > 0 && <>
          <p className="px-2 pt-2.5 pb-1.5 text-xs font-medium text-muted-foreground">Hidden</p>
          <ul>{hidden.map((f) => <ColumnItem key={f.id} f={f} onToggle={() => onChange([...shown, f.id])} />)}</ul>
        </>}
      </>
  )
}

// ---------------------------------------------------------------- layout, gallery cover and card size (TES-522)

/** Why a layout cannot be picked for the type (viewState `unavailable`): no field to group by, no date or location. */
export type Unavailable = Partial<Record<ViewLayout, string>>

/** The open view's layout (unsaved until Save view). TES-825: a layout the type has no field for is not listed (unless it is the view's own). */
export function LayoutMenu({ value, unavailable, onChange }: { value: ViewLayout; unavailable: Unavailable; onChange: (kind: ViewLayout) => void }) {
  const Icon = LAYOUT_ICON[value]
  const label = LAYOUTS.find((l) => l.id === value)?.label ?? 'Table'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><ToolButton icon={Icon} label={label} testId="view-layout" aria-label={`Layout: ${label}`} /></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Layout</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as ViewLayout)}>
          {LAYOUTS.filter((l) => !unavailable[l.id] || l.id === value).map((l) => { const I = LAYOUT_ICON[l.id]; const off = unavailable[l.id]; return (
            <DropdownMenuRadioItem key={l.id} value={l.id} disabled={!!off} data-testid={`view-layout-${l.id}`}>
              <I className="text-muted-foreground" /><span className="flex flex-col"><span>{l.label}</span><span className="text-xs text-muted-foreground">{off ?? l.hint}</span></span>
            </DropdownMenuRadioItem>
          ) })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** TES-522: the fields the later layouts can use (viewState: dates, calendarDates, geos, numbers, chartable). */
export interface LayoutFieldChoices { dates: ViewField[]; calendarDates: ViewField[]; geos: ViewField[]; numbers: ViewField[]; chartable: ViewField[] }
const LAYOUT_OPTIONS: Partial<Record<ViewLayout, string>> = { calendar: 'Date', timeline: 'Dates', map: 'Location', chart: 'Chart' }
export const hasLayoutOptions = (kind: ViewLayout) => kind in LAYOUT_OPTIONS

/** TES-522: a calendar's date, a timeline's start and end, a map's location field, a chart's group, measure and look. */
export function LayoutOptions({ draft, choices, fields, onChange }: { draft: ViewDef; choices: LayoutFieldChoices; fields: ViewField[]; onChange: Change }) {
  const label = LAYOUT_OPTIONS[draft.kind]
  if (!label) return null
  const named = draft.kind === 'chart' ? draft.chart?.by : draft.kind === 'map' ? draft.geo : draft.date
  return (
    <Popover>
      <PopoverTrigger asChild><ToolButton icon={SlidersHorizontal} label={`${label}: ${named ? fieldById(fields, named).label : 'pick a field'}`} testId="view-layout-options" aria-label={`${label} settings`} /></PopoverTrigger>
      <PopoverContent align="start" className="w-[min(18rem,calc(100vw-1.5rem))] p-3" data-testid="view-layout-options-menu"><LayoutFields draft={draft} choices={choices} onChange={onChange} /></PopoverContent>
    </Popover>
  )
}

const NONE = '__none'
function FieldSelect({ id, label, value, options, onChange, none, testId }: { id: string; label: string; value: string | null | undefined; options: ViewField[]; onChange: (v: string | null) => void; none?: string; testId: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</Label>
      <Select value={value || (none ? NONE : undefined)} onValueChange={(v) => onChange(v === NONE ? null : v)}>
        <SelectTrigger id={id} size="sm" className="w-full" data-testid={testId}><SelectValue placeholder="Pick a field" /></SelectTrigger>
        <SelectContent>
          {none && <SelectItem value={NONE}>{none}</SelectItem>}
          {options.map((f) => <SelectItem key={f.id} value={f.id}><f.icon className="text-muted-foreground" />{f.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

/** The fields of LayoutOptions, also in the desk pane's view settings. */
export function LayoutFields({ draft, choices, onChange }: { draft: ViewDef; choices: LayoutFieldChoices; onChange: Change }) {
  if (draft.kind === 'calendar') {
    return <FieldSelect id="view-calendar-date" label="Show documents on" value={draft.date} options={choices.calendarDates} onChange={(date) => date && onChange({ date })} testId="view-date-field" />
  }
  if (draft.kind === 'timeline') {
    return (
      <div className="space-y-3">
        <FieldSelect id="view-timeline-start" label="Start" value={draft.date} options={choices.dates} onChange={(date) => date && onChange({ date, endDate: draft.endDate === date ? null : draft.endDate })} testId="view-date-field" />
        <FieldSelect id="view-timeline-end" label="End" value={draft.endDate} options={choices.dates.filter((f) => f.id !== draft.date)} none="None: one-day bars" onChange={(endDate) => onChange({ endDate })} testId="view-end-field" />
      </div>
    )
  }
  if (draft.kind === 'map') {
    return <FieldSelect id="view-map-geo" label="Location" value={draft.geo} options={choices.geos} onChange={(geo) => geo && onChange({ geo })} testId="view-geo-field" />
  }
  if (draft.kind === 'chart') {
    const chart = draft.chart ?? { by: choices.chartable[0]?.id ?? 'status' }
    return (
      <div className="space-y-3">
        <FieldSelect id="view-chart-by" label="Group by" value={chart.by} options={choices.chartable} onChange={(by) => by && onChange({ chart: { ...chart, by } })} testId="view-chart-by" />
        <FieldSelect id="view-chart-sum" label="Measure" value={chart.sum} options={choices.numbers.map((f) => ({ ...f, label: `Sum of ${f.label}` }))} none="Count of documents" onChange={(sum) => onChange({ chart: { ...chart, sum: sum ?? undefined } })} testId="view-chart-sum" />
        <div className="space-y-1.5">
          <p id="view-chart-type" className="text-xs font-medium text-muted-foreground">Chart</p>
          <div role="group" aria-labelledby="view-chart-type" className="grid grid-cols-2 gap-1.5" data-testid="view-chart-type">
            {(['bar', 'line'] as const).map((k) => {
              const on = (chart.type ?? 'bar') === k
              return <Button key={k} type="button" size="sm" aria-pressed={on} variant={on ? 'secondary' : 'outline'} onClick={() => onChange({ chart: { ...chart, type: k } })} data-testid={`view-chart-type-${k}`}>{k === 'bar' ? 'Bars' : 'Line'}</Button>
            })}
          </div>
        </div>
      </div>
    )
  }
  return null
}

/** A gallery's cover image (an image field, the type's preview image, or none) and its card size. */
export function CoverMenu({ draft, images, onChange }: { draft: ViewDef; images: ViewField[]; onChange: Change }) {
  return (
    <Popover>
      <PopoverTrigger asChild><ToolButton icon={ImageIcon} label="Cards" testId="view-cover" aria-label="Card cover and size" /></PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3" data-testid="view-cover-menu"><CoverFields draft={draft} images={images} onChange={onChange} /></PopoverContent>
    </Popover>
  )
}

function CoverFields({ draft, images, onChange }: { draft: ViewDef; images: ViewField[]; onChange: Change }) {
  const cover = draft.cover || ''
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="view-cover-field" className="text-xs font-medium text-muted-foreground">Card image</Label>
        <Select value={cover || '__default'} onValueChange={(v) => onChange({ cover: v === '__default' ? null : v })}>
          <SelectTrigger id="view-cover-field" size="sm" className="w-full" data-testid="view-cover-field"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">The document's image</SelectItem>
            {images.map((f) => <SelectItem key={f.id} value={f.id}><f.icon className="text-muted-foreground" />{f.label}</SelectItem>)}
            <SelectItem value={NO_COVER}>No image</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <p id="view-card-size" className="text-xs font-medium text-muted-foreground">Card size</p>
        <div role="group" aria-labelledby="view-card-size" className="grid grid-cols-3 gap-1.5" data-testid="view-card-size">
          {CARD_SIZES.map((c) => {
            const on = (draft.cardSize ?? 'medium') === c.id
            return <Button key={c.id} type="button" size="sm" aria-pressed={on} variant={on ? 'secondary' : 'outline'} onClick={() => onChange({ cardSize: c.id as CardSize })} data-testid={`view-card-size-${c.id}`}>{c.label}</Button>
          })}
        </div>
      </div>
    </div>
  )
}

/**
 * C14: the desk pane's view settings in one popover: the layout, a board's group, a gallery's cards, (TES-522) the
 * fields of a calendar, timeline, map or chart, and the properties shown (a record view's fields). The filter rows and the sort
 * sit in the list's Filter panel.
 */
/** The desk pane's view settings (the popover and its button are in ViewToolbarLazy.tsx, so the pane loads this on open). */
export interface ViewSettingsProps {
  draft: ViewDef; fields: ViewField[]; images: ViewField[]; unavailable: Unavailable; choices: LayoutFieldChoices; recordFields: string[]; shown: string[]
  onLayout: (kind: ViewLayout) => void; onChange: Change; onColumns: (columns: string[]) => void
}
export function ViewSettingsPanel({ draft, fields, images, unavailable, choices, recordFields, shown, onLayout, onChange, onColumns }: ViewSettingsProps) {
  const record = draft.kind === 'record'
  return (
    <>
      <div className="space-y-1.5">
        <p id="view-settings-layout" className="text-xs font-medium text-muted-foreground">Layout</p>
        <div role="group" aria-labelledby="view-settings-layout" className="grid grid-cols-2 gap-1.5">
          {LAYOUTS.filter((l) => !unavailable[l.id] || l.id === draft.kind).map((l) => {
            const I = LAYOUT_ICON[l.id]
            const on = draft.kind === l.id
            const off = unavailable[l.id]
            return <Button key={l.id} type="button" size="sm" aria-pressed={on} variant={on ? 'secondary' : 'outline'} className="justify-start" disabled={!!off} title={off} onClick={() => onLayout(l.id)} data-testid={`view-layout-${l.id}`}><I />{l.label}</Button>
          })}
        </div>
      </div>
      {draft.kind === 'board' && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">Group by</p>
          <GroupMenu draft={draft} fields={fields} onChange={onChange} />
        </div>
      )}
      {draft.kind === 'gallery' && <CoverFields draft={draft} images={images} onChange={onChange} />}
      <LayoutFields draft={draft} choices={choices} onChange={onChange} />
      {draft.kind !== 'chart' && (
        <div className="-mx-1.5 border-t pt-1.5">
          {record && <p className="px-2 pt-1 text-xs text-muted-foreground">The form's fields, after the title.</p>}
          <ColumnsList shown={record ? shown.filter((c) => recordFields.includes(c)) : shown} fields={record ? fields.filter((f) => recordFields.includes(f.id)) : fields} onChange={onColumns} exclude={draft.kind === 'board' ? draft.groupBy : null} />
        </div>
      )}
    </>
  )
}

function ColumnItem({ f, shown, onToggle }: { f: ViewField; shown?: boolean; onToggle: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: f.id, disabled: !shown })
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn('flex h-8 items-center gap-1.5 rounded-md px-1 text-sm hover:bg-accent/60', isDragging && 'relative z-10 bg-background shadow-md')} data-testid="view-column-item" data-field={f.id}>
      {shown ? (
        <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${f.label}`} className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/60 hover:text-foreground active:cursor-grabbing">
          <GripVertical className="size-3.5" />
        </button>
      ) : <span className="w-6 shrink-0" />}
      <f.icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{f.label}</span>
      <Button variant="ghost" size="icon-xs" aria-label={shown ? `Hide ${f.label}` : `Show ${f.label}`} onClick={onToggle} className="pointer-coarse:size-8">{shown ? <Eye /> : <EyeOff className="text-muted-foreground" />}</Button>
    </li>
  )
}
