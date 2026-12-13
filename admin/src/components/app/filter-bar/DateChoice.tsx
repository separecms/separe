// TES-824: the one date control of the lists' filters (a document list's date, the media library's upload date): a
// single choice of Any time, the presets of lib/datefilter.ts and Custom range (from and to, both optional, inclusive
// local days). Arrow keys move between the choices; a preset applies at once, a range with Apply.
import { useState } from 'react'
import { DATE_PRESETS, localDay, type DatePreset } from '@/lib/datefilter'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { cn } from '@/lib/utils'

export interface DateChoiceValue { preset: DatePreset; from?: string; to?: string }

/** `anyTime`: offer "Any time" (no filter) as the first choice; otherwise the chip's × removes the filter. */
export function DateChoice({ value, onChange, anyTime = false, label = 'Range', className }: {
  value: DateChoiceValue | null; onChange: (v: DateChoiceValue | null) => void; anyTime?: boolean; label?: string; className?: string
}) {
  const [custom, setCustom] = useState(value?.preset === 'custom')
  const [from, setFrom] = useState(value?.preset === 'custom' ? value.from ?? '' : '')
  const [to, setTo] = useState(value?.preset === 'custom' ? value.to ?? '' : '')
  const current = custom ? 'custom' : value?.preset ?? (anyTime ? 'any' : '')
  const badRange = !!from && !!to && from > to
  const choose = (v: string) => {
    if (!v) return
    if (v === 'custom') { setCustom(true); if (!from && !to) setTo(localDay(new Date())); return }
    setCustom(false)
    onChange(v === 'any' ? null : { preset: v as DatePreset })
  }
  const apply = () => { if ((from || to) && !badRange) onChange({ preset: 'custom', ...(from ? { from } : {}), ...(to ? { to } : {}) }) }
  const choices = [...(anyTime ? [{ id: 'any', label: 'Any time' }] : []), ...DATE_PRESETS, { id: 'custom', label: 'Custom range…' }]
  return (
    <div className={cn('space-y-2', className)} data-testid="date-choice">
      <ToggleGroup type="single" orientation="vertical" variant="outline" size="sm" value={current} onValueChange={choose} aria-label={label} className="w-full">
        {choices.map((c) => (
          <ToggleGroupItem key={c.id} value={c.id} className="justify-start" data-testid={c.id === 'custom' ? 'date-filter-custom' : undefined}>{c.label}</ToggleGroupItem>
        ))}
      </ToggleGroup>
      {custom && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); apply() }}>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label htmlFor="date-choice-from" className="text-xs">From</Label><DateTimeInput id="date-choice-from" dateClassName="w-full" inputClassName="h-8" value={from} max={to || undefined} onChange={setFrom} /></div>
            <div className="space-y-1"><Label htmlFor="date-choice-to" className="text-xs">To</Label><DateTimeInput id="date-choice-to" dateClassName="w-full" inputClassName="h-8" value={to} min={from || undefined} onChange={setTo} /></div>
          </div>
          {badRange && <p className="text-xs text-destructive" role="alert">“From” is after “To”.</p>}
          <Button type="submit" size="sm" className="w-full" disabled={(!from && !to) || badRange} data-testid="date-filter-apply">Apply range</Button>
        </form>
      )}
    </div>
  )
}
