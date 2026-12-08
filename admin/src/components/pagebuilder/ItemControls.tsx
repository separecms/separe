// WS-G: per-item controls on page-builder array cards: eye toggle, schedule popover with a status badge,
// and a thumbnail variant switcher shown at the top of the item body.
import { useState } from 'react'
import { CalendarClock, Eye, EyeOff, X } from 'lucide-react'
import type { MemberDef, SchemaDef } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isoToLocal } from '@/fields/primitives'
import { cn } from '@/lib/utils'
import { PreviewThumb } from './Schematic'
import { currentVariant, previewSrc, variantTitle, visibilityOf, withVisibility, type VisibilityState, memberVariants } from './model'

const short = (iso: string) => {
  const d = new Date(iso)
  const midnight = d.getHours() === 0 && d.getMinutes() === 0
  return d.toLocaleString(undefined, midnight ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const long = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** "Hidden", "Scheduled · Dec 1", "Live until Jan 1", "Expired" (nothing for plain visible items). */
export function VisibilityBadge({ item, className }: { item: any; className?: string }) {
  const state = visibilityOf(item)
  if (state === 'visible') return null
  const label: Record<Exclude<VisibilityState, 'visible'>, string> = {
    hidden: 'Hidden',
    scheduled: `Scheduled · ${item._visibleFrom ? short(item._visibleFrom) : ''}`,
    live: item._visibleUntil ? `Live until ${short(item._visibleUntil)}` : 'Live',
    expired: 'Expired',
  }
  const tip: Record<Exclude<VisibilityState, 'visible'>, string> = {
    hidden: 'Hidden from the site. separe::visible() skips it; errors inside it do not block publishing.',
    scheduled: `Appears on the site from ${item._visibleFrom ? long(item._visibleFrom) : '…'}${item._visibleUntil ? ` until ${long(item._visibleUntil)}` : ''}.`,
    live: `On the site now${item._visibleUntil ? `, until ${long(item._visibleUntil)}` : ''}.`,
    expired: `Was on the site until ${item._visibleUntil ? long(item._visibleUntil) : '…'}.`,
  }
  const tone: Record<Exclude<VisibilityState, 'visible'>, string> = {
    hidden: 'border-foreground/15 bg-muted text-muted-foreground',
    scheduled: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    live: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    expired: 'border-foreground/15 bg-muted text-muted-foreground line-through decoration-foreground/30',
  }
  return (
    <Tooltip><TooltipTrigger asChild>
      <Badge variant="outline" className={cn('h-5 shrink-0 px-1.5 text-[10px] font-medium', tone[state], className)}>{label[state]}</Badge>
    </TooltipTrigger><TooltipContent className="max-w-64">{tip[state]}</TooltipContent></Tooltip>
  )
}

/** Eye toggle: hide / show without deleting. */
export function VisibilityToggle({ item, onChange, label }: { item: any; onChange: (v: any) => void; label: string }) {
  const hidden = item?._hidden === true
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button type="button" variant="ghost" size="icon-sm" aria-pressed={hidden} aria-label={hidden ? `Show ${label}` : `Hide ${label}`}
        onClick={() => onChange(withVisibility(item, { _hidden: !hidden }))}
        className={cn(hidden ? 'text-foreground' : 'text-muted-foreground opacity-70 group-hover/item:opacity-100 focus-visible:opacity-100')}>
        {hidden ? <EyeOff /> : <Eye />}
      </Button>
    </TooltipTrigger><TooltipContent>{hidden ? 'Hidden · click to show on the site' : 'Visible · click to hide from the site'}</TooltipContent></Tooltip>
  )
}

/** Schedule popover: "Visible from" / "Visible until" in local time, stored as UTC ISO strings. */
export function SchedulePopover({ item, onChange, label }: { item: any; onChange: (v: any) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const state = visibilityOf(item)
  const has = !!(item?._visibleFrom || item?._visibleUntil)
  const set = (k: '_visibleFrom' | '_visibleUntil', local: string) => {
    const d = local ? new Date(local) : null
    onChange(withVisibility(item, { [k]: d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined }))
  }
  const invalid = item?._visibleFrom && item?._visibleUntil && Date.parse(item._visibleUntil) <= Date.parse(item._visibleFrom)
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const quick = (days: number) => {
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() + 1)
    const until = new Date(from); until.setDate(until.getDate() + days)
    onChange(withVisibility(item, { _visibleFrom: from.toISOString(), _visibleUntil: until.toISOString() }))
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Schedule ${label}`}
            className={cn(has ? (state === 'expired' ? 'text-muted-foreground' : 'text-sky-600 dark:text-sky-400') : 'text-muted-foreground opacity-70 group-hover/item:opacity-100 focus-visible:opacity-100')}>
            <CalendarClock />
          </Button>
        </PopoverTrigger>
      </TooltipTrigger><TooltipContent>{has ? 'Edit schedule' : 'Schedule visibility'}</TooltipContent></Tooltip>
      <PopoverContent align="end" className="w-80 space-y-3">
        <div>
          <p className="text-sm font-medium">Schedule visibility</p>
          <p className="text-xs text-muted-foreground">Show this section only within a time window. Leave a side empty for no limit.</p>
        </div>
        <div className="grid gap-2.5">
          <div className="grid gap-1.5">
            <Label htmlFor="pb-from" className="text-xs">Visible from</Label>
            <div className="flex gap-1.5">
              <Input id="pb-from" type="datetime-local" value={isoToLocal(item?._visibleFrom)} onChange={(e) => set('_visibleFrom', e.target.value)} />
              {item?._visibleFrom && <Button type="button" variant="ghost" size="icon" aria-label="Clear start" onClick={() => set('_visibleFrom', '')}><X /></Button>}
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="pb-until" className="text-xs">Visible until</Label>
            <div className="flex gap-1.5">
              <Input id="pb-until" type="datetime-local" value={isoToLocal(item?._visibleUntil)} aria-invalid={!!invalid || undefined} onChange={(e) => set('_visibleUntil', e.target.value)} />
              {item?._visibleUntil && <Button type="button" variant="ghost" size="icon" aria-label="Clear end" onClick={() => set('_visibleUntil', '')}><X /></Button>}
            </div>
            {invalid && <p className="text-xs text-destructive">“Until” must be later than “from”.</p>}
          </div>
        </div>
        {!has && (
          <div className="flex flex-wrap gap-1.5">
            <span className="w-full text-[11px] text-muted-foreground">Quick: from tomorrow for…</span>
            {[[1, '1 day'], [7, '1 week'], [30, '30 days']].map(([d, l]) => <Button key={d} type="button" variant="outline" size="xs" onClick={() => quick(d as number)}>{l}</Button>)}
          </div>
        )}
        <div className="flex items-center justify-between gap-2 border-t pt-2.5">
          <span className="text-[11px] text-muted-foreground">Times in {tz}</span>
          {has && <Button type="button" variant="ghost" size="xs" onClick={() => onChange(withVisibility(item, { _visibleFrom: undefined, _visibleUntil: undefined }))}>Clear schedule</Button>}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Thumbnail radio group for the item's variant (replaces the plain `variant` field). */
export function VariantSwitcher({ member, item, schema, pid, ds, onChange, readOnly }: {
  member: MemberDef; item: any; schema?: SchemaDef; pid: string; ds: string; onChange: (value: string) => void; readOnly?: boolean
}) {
  const current = currentVariant(member, item, schema)
  const variants = memberVariants(member, schema)
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Variant</span>
        {current?.description && <span className="truncate text-xs text-muted-foreground">{current.description}</span>}
      </div>
      <div role="radiogroup" aria-label="Variant" className="grid grid-cols-3 gap-2 sm:grid-cols-4"
        onKeyDown={(e) => {
          if (readOnly || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
          e.preventDefault()
          const i = variants.findIndex((v) => v.value === current?.value)
          const next = variants[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + variants.length) % variants.length]
          onChange(next.value)
          requestAnimationFrame(() => (e.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus())
        }}>
        {variants.map((v) => {
          const on = v.value === current?.value
          return (
            <button key={v.value} type="button" role="radio" aria-checked={on} data-value={v.value} tabIndex={on ? 0 : -1} disabled={readOnly}
              onClick={() => onChange(v.value)}
              className={cn('flex min-w-0 flex-col gap-1 rounded-lg border p-1 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed',
                on ? 'border-foreground/40 bg-accent/60 ring-1 ring-foreground/10' : 'hover:border-foreground/20 hover:bg-accent/40')}>
              <PreviewThumb src={previewSrc(v.image, pid, ds, 320)} member={member} schema={schema} variant={v} className="rounded" />
              <span className={cn('truncate px-0.5 text-xs', on ? 'font-medium' : 'text-muted-foreground')}>{variantTitle(v)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
