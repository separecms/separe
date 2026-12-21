// TES-487: the value inputs saved views add to the Query builder's filter rows: a period for `within`, "Me" or a
// member for people, and a day relative to today (or an exact date) for date comparisons.
// TES-522: references offer "This page" ("@page": the page a linked view sits in) before the documents.
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { YouMarker } from '@/components/app/UserAvatar'
import { useAuth } from '@/lib/auth'
import { useProject } from '@/lib/project'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { Op } from '@/screens/query/builder'
import { PAGE, PERIODS, periodLabel, relativeDayLabel } from './model'
import type { ViewField } from './fields'
import { isoToLocal, localToIso } from '@/fields/primitives'
import { useProjectMembers } from '@/lib/queries'

const RELATIVE = ['@today', '@today-1d', '@today-7d', '@today-30d', '@today+1d', '@today+7d', '@today+30d']
const EXACT = '__exact__'

/** The value input of a view filter row, or undefined for the Query builder's own. */
export function viewFilterValue(f: ViewField | undefined, op: Op, value: string, onChange: (v: string) => void, label: string) {
  if (!f) return undefined
  if (op === 'within') return <PeriodInput value={value} onChange={onChange} label={label} />
  if (f.person) return <PersonInput value={value} onChange={onChange} label={label} />
  if ((f.builder.kind === 'reference' || f.builder.kind === 'references' || f.builder.kind === 'byline') && (op === '==' || op === '!=' || op === 'in' || op === '!in')) return <ReferenceInput types={f.builder.refTypes ?? []} value={value} onChange={onChange} label={label} />
  if ((f.builder.kind === 'date' || f.builder.kind === 'datetime') && ['==', '!=', '<', '<=', '>', '>='].includes(op)) return <DayInput kind={f.builder.kind} value={value} onChange={onChange} label={label} />
  return undefined
}

function PeriodInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const known = PERIODS.some((p) => p.value === value)
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label} data-testid="view-filter-period"><SelectValue placeholder="Period">{value ? periodLabel(value) : undefined}</SelectValue></SelectTrigger>
      <SelectContent>
        {!known && value && <SelectItem value={value}>{periodLabel(value)}</SelectItem>}
        {PERIODS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** TES-522: a document, or "This page" (the page a linked view sits in, for whoever opens it). */
function ReferenceInput({ types, value, onChange, label }: { types: string[]; value: string; onChange: (v: string) => void; label: string }) {
  const p = useProject()
  return <DocumentPicker types={types} value={value} lang={p.defaultLocale} onChange={onChange} label={label} special={{ value: PAGE, label: 'This page', hint: 'the page it is linked in' }} />
}

function PersonInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const p = useProject()
  const { me } = useAuth()
  const members = useProjectMembers(p.pid)
  const name = (id: string) => (id === '@me' ? 'Me' : members.data?.find((m) => m.id === id)?.name || members.data?.find((m) => m.id === id)?.email || id)
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label} data-testid="view-filter-person"><SelectValue placeholder="Person">{value ? name(value) : undefined}</SelectValue></SelectTrigger>
      <SelectContent>
        <SelectItem value="@me">Me <span className="text-xs text-muted-foreground">whoever views it</span></SelectItem>
        {(members.data?.length ?? 0) > 0 && <SelectSeparator />}
        {(members.data ?? []).map((m) => <SelectItem key={m.id} value={m.id}>{m.name || m.email}{m.id === me?.user.id && <> <YouMarker /></>}</SelectItem>)}
        {value && value !== '@me' && !members.data?.some((m) => m.id === value) && <SelectItem value={value}>{value}</SelectItem>}
      </SelectContent>
    </Select>
  )
}


function DayInput({ kind, value, onChange, label }: { kind: 'date' | 'datetime'; value: string; onChange: (v: string) => void; label: string }) {
  const relative = relativeDayLabel(value) ? value : null
  const mode = relative ?? EXACT
  return (
    <div className="flex min-w-0 gap-1.5">
      <Select value={mode} onValueChange={(v) => onChange(v === EXACT ? '' : v)}>
        <SelectTrigger size="sm" className="w-auto min-w-0 shrink-0" aria-label={`${label.replace(/ value$/, '')} date: relative or exact`} data-testid="view-filter-day"><SelectValue>{relative ? relativeDayLabel(relative) : 'Exact date'}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectItem value={EXACT}>Exact date</SelectItem>
          <SelectSeparator />
          {RELATIVE.map((r) => <SelectItem key={r} value={r}>{relativeDayLabel(r)}</SelectItem>)}
          {relative && !RELATIVE.includes(relative) && <SelectItem value={relative}>{relativeDayLabel(relative)}</SelectItem>}
        </SelectContent>
      </Select>
      {!relative && (kind === 'datetime'
        ? <DateTimeInput kind="datetime" className="min-w-0 flex-1" dateClassName="w-auto flex-1" timeClassName="w-24" inputClassName="h-8" aria-label={label} timeLabel={`${label}, time`} value={isoToLocal(value)} onChange={(v) => onChange(localToIso(v))} />
        : <DateTimeInput className="min-w-0 flex-1" dateClassName="w-auto flex-1" inputClassName="h-8" aria-label={label} value={value} onChange={onChange} />)}
    </div>
  )
}
