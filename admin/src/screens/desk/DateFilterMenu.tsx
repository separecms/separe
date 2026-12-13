// 0.29: the date filter of a document list: a date of the type (published / updated date fields from options.dates,
// Created, Last edited) and a range (Today, Last 7 days, Last 30 days, This year, Custom range). The list keeps it in
// the URL (?date=…), so it survives a reload and is shareable; the server does the filtering (lib/datefilter.ts).
// TES-517 (A9): the controls are a part of the list's one Filter panel (./ListFilter.tsx).
import { useState } from 'react'
import { Check } from 'lucide-react'
import { DATE_PRESETS, localDay, type DateFieldOption, type DateFilter } from '@/lib/datefilter'
import { Button } from '@/components/ui/button'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/**
 * The date part of the list's Filter panel (./ListFilter.tsx; TES-517: it was a button of its own). `onDone` closes
 * the panel after a range is chosen.
 */
export function DateFilterFields({ value, options, onChange, onDone }: { value: DateFilter | null; options: DateFieldOption[]; onChange: (f: DateFilter | null) => void; onDone: () => void }) {
  const [field, setField] = useState(value?.field && options.some((o) => o.field === value.field) ? value.field : options[0]?.field ?? '_updatedAt')
  const [custom, setCustom] = useState(value?.preset === 'custom')
  const [from, setFrom] = useState(value?.from ?? '')
  const [to, setTo] = useState(value?.to ?? '')
  const pick = (preset: DateFilter['preset']) => { onChange({ field, preset }); onDone() }
  const badRange = !!from && !!to && from > to
  const applyCustom = () => {
    if ((!from && !to) || badRange) return
    onChange({ field, preset: 'custom', ...(from ? { from } : {}), ...(to ? { to } : {}) })
    onDone()
  }
  return (
    <div className="space-y-3" data-testid="date-filter-panel">
        <div className="space-y-1.5">
          <Label htmlFor="date-filter-field" className="text-xs font-medium text-muted-foreground">Date</Label>
          <Select value={field} onValueChange={(f) => { setField(f); if (value) onChange({ ...value, field: f }) }}>
            <SelectTrigger id="date-filter-field" className="h-8 w-full" data-testid="date-filter-field"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.field} value={o.field}>{o.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div role="group" aria-label="Range" className="grid grid-cols-2 gap-1.5">
          {DATE_PRESETS.map((p) => {
            const on = value?.field === field && value.preset === p.id
            return (
              <Button key={p.id} type="button" size="sm" variant={on ? 'secondary' : 'outline'} aria-pressed={on} className="justify-start" onClick={() => pick(p.id)}>
                {on ? <Check /> : null}{p.label}
              </Button>
            )
          })}
          <Button type="button" size="sm" variant={custom ? 'secondary' : 'outline'} aria-pressed={custom} aria-expanded={custom} className="col-span-2 justify-start"
            onClick={() => { setCustom((c) => !c); if (!from && !to) setTo(localDay(new Date())) }} data-testid="date-filter-custom">
            {value?.preset === 'custom' ? <Check /> : null}Custom range…
          </Button>
        </div>
        {custom && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); applyCustom() }}>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label htmlFor="date-filter-from" className="text-xs">From</Label><DateTimeInput id="date-filter-from" dateClassName="w-full" inputClassName="h-8" value={from} max={to || undefined} onChange={setFrom} /></div>
              <div className="space-y-1"><Label htmlFor="date-filter-to" className="text-xs">To</Label><DateTimeInput id="date-filter-to" dateClassName="w-full" inputClassName="h-8" value={to} min={from || undefined} onChange={setTo} /></div>
            </div>
            {badRange && <p className="text-xs text-destructive" role="alert">“From” is after “To”.</p>}
            <Button type="submit" size="sm" className="w-full" disabled={(!from && !to) || badRange} data-testid="date-filter-apply">Apply range</Button>
          </form>
        )}
    </div>
  )
}
