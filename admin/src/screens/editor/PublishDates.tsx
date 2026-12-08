// 0.29: publishing dates in the editor.
//  - DocumentInfoButton (footer, next to the save state): Created, Last edited, First published (from the history, when it is known) and the
//    type's published / updated date fields (options.dates).
//  - PublishDateControl (footer, next to Publish): the type's published date. Empty = publish immediately (the server
//    fills it); a future date turns Publish into Schedule; a past date back-dates the publish.
import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Info } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ago, fullDate, DATE_LOCALE } from '@/lib/time'
import { localDay } from '@/lib/datefilter'
import type { DocInfo, FieldDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** The type's maintained date fields (options.dates), when they exist with the right field type. */
export function publishDatesOf(t: TypeDef): { published?: FieldDef; updated?: FieldDef } {
  const d = t.options?.dates
  const pick = (name: string | undefined, kinds: string[]) => (name ? t.fields.find((f) => f.name === name && kinds.includes(f.type) && !f.localized) : undefined)
  return { published: pick(d?.published, ['date', 'datetime']), updated: pick(d?.updated, ['datetime']) }
}

/** Single-document scheduling is offered unless the type sets options.schedule to false. */
export const canSchedule = (t: TypeDef) => t.options?.schedule !== false

/** The instant a published date stands for (a date field: local midnight), or null when empty or invalid. */
export function publishedInstant(field: FieldDef, value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  const t = field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? (() => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d).getTime() })() : Date.parse(value)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

const shortDate = (iso: string, withTime: boolean) => new Date(iso).toLocaleString(DATE_LOCALE, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' })
/** Footer label: "Dec 1, 9:00 AM" this year, "Jan 15, 2020" otherwise. */
const compactDate = (iso: string, withTime: boolean) => {
  const d = new Date(iso)
  const thisYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleString(DATE_LOCALE, { month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }), ...(withTime && thisYear ? { hour: 'numeric', minute: '2-digit' } : {}) })
}
const pad = (n: number) => String(n).padStart(2, '0')
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

export function PublishDateControl({ field, value, onChange, disabled }: { field: FieldDef; value: unknown; onChange: (v: string | undefined) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const at = publishedInstant(field, value)
  const isDate = field.type === 'date'
  const [mode, setMode] = useState<'now' | 'at'>(at ? 'at' : 'now')
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  useEffect(() => {
    if (!open) return
    const d = at ? new Date(at) : new Date(Math.ceil((Date.now() + 3600e3) / 900e3) * 900e3)
    setMode(at ? 'at' : 'now'); setDate(localDay(d)); setTime(localTime(d))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const write = (d: string, t: string) => {
    if (!d) return
    if (isDate) { onChange(d); return }
    const parsed = new Date(`${d}T${t || '00:00'}`)
    if (!Number.isNaN(parsed.getTime())) onChange(parsed.toISOString())
  }
  const future = !!at && Date.parse(at) > Date.now()
  // The accessible name avoids "Publish", so the Publish button keeps a unique name next to it.
  const label = !at ? 'Immediately' : compactDate(at, !isDate)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button size="sm" variant="ghost" disabled={disabled} data-testid="publish-date" data-state-date={!at ? 'now' : future ? 'future' : 'past'}
          aria-label={`Date: ${label}${future ? ' (future)' : ''}`}
          className={cn('max-w-44 gap-1.5 px-2 text-xs font-normal text-muted-foreground', future && 'text-violet-700 dark:text-violet-300')}>
          <CalendarClock className="size-3.5" /><span className="hidden truncate @3xl/editor-footer:inline">{label}</span>{/* icon only in a narrow footer */}
        </Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>{field.title ?? 'Published date'}: {future ? 'publishing becomes scheduling' : at ? 'back-dated' : 'set when you publish'}</TooltipContent></Tooltip>
      <PopoverContent align="end" side="top" className="w-80 gap-3 p-3" data-testid="publish-date-panel">
        <div>
          <p className="text-sm font-medium">{field.title ?? 'Published date'}</p>
          {/* TES-748: what it means for the editor; the field's name only on hover */}
          <p className="text-xs text-muted-foreground" title={`Field: ${field.name}`}>Your website shows it as the date of the article. Later publishes keep it.</p>
        </div>
        <RadioGroup value={mode} aria-label="When" className="gap-2" onValueChange={(v) => {
          setMode(v as 'now' | 'at')
          if (v === 'now') onChange(undefined)
          else write(date, time)
        }}>
          <Label htmlFor="pubdate-now" className="flex cursor-pointer items-center gap-2 text-sm font-normal"><RadioGroupItem id="pubdate-now" value="now" />Publish immediately</Label>
          <Label htmlFor="pubdate-at" className="flex cursor-pointer items-center gap-2 text-sm font-normal"><RadioGroupItem id="pubdate-at" value="at" />{isDate ? 'Pick a date' : 'Pick a date and time'}</Label>
        </RadioGroup>
        {mode === 'at' && (
          <div className={cn('grid gap-2', isDate ? 'grid-cols-1' : 'grid-cols-2')}>
            <div className="space-y-1"><Label htmlFor="pubdate-date" className="text-xs">Date</Label>
              <Input id="pubdate-date" type="date" className="h-8" value={date} data-testid="publish-date-day" onChange={(e) => { setDate(e.target.value); write(e.target.value, time) }} /></div>
            {!isDate && <div className="space-y-1"><Label htmlFor="pubdate-time" className="text-xs">Time</Label>
              <Input id="pubdate-time" type="time" className="h-8" value={time} data-testid="publish-date-time" onChange={(e) => { setTime(e.target.value); write(date, e.target.value) }} /></div>}
          </div>
        )}
        <p className="text-xs text-muted-foreground" aria-live="polite" data-testid="publish-date-hint">
          {mode === 'now' || !at ? 'The publish time is filled in when you publish.'
            : future ? <>In the future: <strong className="font-medium text-foreground">Publish becomes Schedule</strong> and the document goes live {shortDate(at, !isDate)} (your time).</>
            : <>In the past: the document is published now, back-dated to {shortDate(at, !isDate)}.</>}
        </p>
        <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Done</Button>
      </PopoverContent>
    </Popover>
  )
}

function Row({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] items-baseline gap-2 py-1" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  )
}
function When({ iso, withTime = true }: { iso: string | null | undefined; withTime?: boolean }) {
  if (!iso) return <span className="text-muted-foreground">—</span>
  return <time dateTime={iso} title={fullDate(iso)}>{shortDate(iso, withTime)} <span className="text-xs text-muted-foreground">· {ago(iso)}</span></time>
}

export function DocumentInfoButton({ id, info, typeDef, doc }: { id: string; info: DocInfo; typeDef: TypeDef; doc: Record<string, unknown> | null }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const dates = publishDatesOf(typeDef)
  const versions = [info.draft, info.published].filter((d): d is NonNullable<typeof d> => !!d)
  const created = versions.map((d) => d._createdAt).filter(Boolean).sort()[0]
  const edited = versions.map((d) => d._updatedAt).filter(Boolean).sort().at(-1)
  // First published: the oldest publish in the history the server still keeps (retention may have pruned it).
  const hist = useQuery({ queryKey: ['first-published', p.pid, p.ds, id, info.published?._rev ?? null], enabled: open && !!info.published, staleTime: 60_000, retry: false,
    queryFn: () => p.papi.history(p.ds, id) })
  const firstPublished = hist.data?.filter((r) => r.kind === 'publish').map((r) => r.createdAt).sort()[0]
  const fieldValue = (f?: FieldDef) => (f ? (typeof doc?.[f.name] === 'string' ? publishedInstant(f, doc[f.name]) : null) : null)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="-mx-1.5 text-muted-foreground" aria-label="Document info" data-testid="doc-info"><Info /></Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>Document info</TooltipContent></Tooltip>
      <PopoverContent align="start" side="top" className="w-80 max-w-[calc(100vw-2rem)] gap-2 p-3" data-testid="doc-info-panel">
        <p className="text-sm font-medium">Document info</p>
        <dl className="divide-y">
          <Row label="Created" testId="doc-info-created"><When iso={created} /></Row>
          <Row label="Last edited" testId="doc-info-edited"><When iso={edited} /></Row>
          <Row label="First published" testId="doc-info-first-published">
            {!info.published ? <span className="text-muted-foreground">Not published</span>
              : hist.isLoading ? <Skeleton className="h-4 w-32" />
              : hist.isError || !firstPublished ? <span className="text-muted-foreground">Not known</span>
              : <When iso={firstPublished} />}
          </Row>
          {dates.published && <Row label={dates.published.title ?? 'Published date'} testId="doc-info-published">
            {fieldValue(dates.published) ? <When iso={fieldValue(dates.published)} withTime={dates.published.type !== 'date'} /> : <span className="text-muted-foreground">Set on the first publish</span>}
          </Row>}
          {dates.updated && <Row label={dates.updated.title ?? 'Updated date'} testId="doc-info-updated">
            {fieldValue(dates.updated) ? <When iso={fieldValue(dates.updated)} /> : <span className="text-muted-foreground">Set on publish</span>}
          </Row>}
        </dl>
        <p className="text-xs text-muted-foreground"><code className="font-mono">{id}</code></p>
      </PopoverContent>
    </Popover>
  )
}
