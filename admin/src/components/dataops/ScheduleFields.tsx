// The schedule and retention controls of project snapshots: a project's schedule (Settings › Data › Backups) and the
// organization's backup policy (TES-925) are the same two fields.
import { CRON_PRESETS, type Retention } from '@/lib/dataops'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const RET_FIELDS = [['keepLast', 'Last'], ['keepDaily', 'Daily'], ['keepWeekly', 'Weekly'], ['keepMonthly', 'Monthly']] as const

/** The retention as the form holds it (texts; empty: that rule is not used), and back. */
export type RetentionForm = Record<string, string>
export const retentionForm = (r: Retention): RetentionForm => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)]))
export const retentionOf = (f: RetentionForm): Retention => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]))

export const retentionText = (r: Retention) => {
  const parts = [r.keepLast && `last ${r.keepLast}`, r.keepHourly && `${r.keepHourly} hourly`, r.keepDaily && `${r.keepDaily} daily`, r.keepWeekly && `${r.keepWeekly} weekly`, r.keepMonthly && `${r.keepMonthly} monthly`].filter(Boolean)
  return parts.length ? `keeps ${parts.join(', ')}` : 'keeps everything'
}

export function CronField({ cron, onChange, label = 'When', help, disabled }: { cron: string; onChange: (cron: string) => void; label?: string; help?: string; disabled?: boolean }) {
  const preset = CRON_PRESETS.some((c) => c.value === cron) ? cron : 'custom'
  return (
    <div className="space-y-2"><Label>{label}</Label>
      <Select value={preset} disabled={disabled} onValueChange={(v) => v !== 'custom' && onChange(v)}><SelectTrigger className="w-full" aria-label="Frequency"><SelectValue /></SelectTrigger>
        <SelectContent>{CRON_PRESETS.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}<SelectItem value="custom">Custom (cron)</SelectItem></SelectContent></Select>
      <Input aria-label="Cron expression" className="font-mono" disabled={disabled} value={cron} onChange={(e) => onChange(e.target.value)} placeholder="0 3 * * *  or  @every 6h" />
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
    </div>
  )
}

export function RetentionFields({ value, onChange, help, disabled }: { value: RetentionForm; onChange: (r: RetentionForm) => void; help: string; disabled?: boolean }) {
  return (
    <fieldset className="space-y-2" disabled={disabled}><legend className="text-sm font-medium">Retention</legend>
      <div className="grid grid-cols-4 gap-2">{RET_FIELDS.map(([k, l]) => (
        <div key={k} className="space-y-1"><Label htmlFor={`ret-${k}`} className="text-xs text-muted-foreground">{l}</Label><Input id={`ret-${k}`} type="number" min={0} value={value[k] ?? ''} onChange={(e) => onChange({ ...value, [k]: e.target.value })} /></div>
      ))}</div>
      <p className="text-xs text-muted-foreground">{help}</p>
    </fieldset>
  )
}
