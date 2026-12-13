// 0.29: the date filter of a document list: a date of the type (published / updated date fields from options.dates,
// Created, Last edited) and a range (the shared single-choice DateChoice: Today, Last 7 days, Last 30 days, This year,
// Custom range; TES-824). The list keeps it in the URL (?date=…), so it survives a reload and is shareable; the server
// does the filtering (lib/datefilter.ts). TES-517 (A9): the controls are a part of the list's one Filter panel.
import { useState } from 'react'
import type { DateFieldOption, DateFilter } from '@/lib/datefilter'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DateChoice } from '@/components/app/filter-bar/DateChoice'

/**
 * The date part of the list's Filter panel (./ListFilter.tsx; TES-517: it was a button of its own). `onDone` closes
 * the panel after a range is chosen.
 */
export function DateFilterFields({ value, options, onChange, onDone }: { value: DateFilter | null; options: DateFieldOption[]; onChange: (f: DateFilter | null) => void; onDone: () => void }) {
  const [field, setField] = useState(value?.field && options.some((o) => o.field === value.field) ? value.field : options[0]?.field ?? '_updatedAt')
  return (
    <div className="space-y-3" data-testid="date-filter-panel">
      <div className="space-y-1.5">
        <Label htmlFor="date-filter-field" className="text-xs font-medium text-muted-foreground">Date</Label>
        <Select value={field} onValueChange={(f) => { setField(f); if (value) onChange({ ...value, field: f }) }}>
          <SelectTrigger id="date-filter-field" className="h-8 w-full" data-testid="date-filter-field"><SelectValue /></SelectTrigger>
          <SelectContent>{options.map((o) => <SelectItem key={o.field} value={o.field}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <DateChoice anyTime label="Range" value={value?.field === field ? value : null}
        onChange={(v) => { onChange(v ? { field, ...v } : null); onDone() }} />
    </div>
  )
}
