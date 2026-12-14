// TES-551: the budget and per-run limit fields of an agent, shared by the agent page (AgentEditorPage) and the
// organization's template dialog (AgentTemplates), so both edit them the same way and with the same checks.
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { PERIOD_LABEL, type BudgetPeriod } from '@/lib/ai-governance'
import { LIMIT_FIELDS, type AgentLimits } from '@/lib/ai-agents'
import { cn } from '@/lib/utils'

/** The limits as the inputs hold them (text, so a half-typed number stays). */
export type LimitsText = Record<keyof AgentLimits, string>
export interface BudgetDraft { ownBudget: boolean; budgetLimit: string; budgetPeriod: BudgetPeriod }

export const limitsText = (l: AgentLimits): LimitsText => Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, String(l[f.key])])) as LimitsText
export const limitsOf = (t: LimitsText): AgentLimits => Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, Number(t[f.key].replace(',', '.'))])) as unknown as AgentLimits
export const budgetText = (b: { limitUsd: number; period: BudgetPeriod } | null | undefined): BudgetDraft => ({ ownBudget: !!b, budgetLimit: b ? String(b.limitUsd) : '5', budgetPeriod: b?.period ?? 'day' })
export const budgetOf = (d: BudgetDraft): { limitUsd: number; period: BudgetPeriod } | null => (d.ownBudget ? { limitUsd: Math.round(Number(d.budgetLimit.replace(',', '.')) * 100) / 100, period: d.budgetPeriod } : null)

/** Out-of-range values, by field (`budget`, `limits.<key>`), as the server would refuse them. */
export function budgetLimitProblems(d: BudgetDraft & { limits: LimitsText }): Record<string, string> {
  const out: Record<string, string> = {}
  if (d.ownBudget) { const n = Number(d.budgetLimit.replace(',', '.')); if (!Number.isFinite(n) || n <= 0 || n > 100_000) out.budget = 'A number of US dollars above 0.' }
  for (const f of LIMIT_FIELDS) {
    const n = Number(d.limits[f.key].replace(',', '.'))
    if (!d.limits[f.key].trim() || !Number.isFinite(n) || n < f.min || n > f.max || (!f.money && !Number.isInteger(n))) out[`limits.${f.key}`] = `${f.money ? 'A number' : 'A whole number'} from ${f.min.toLocaleString('en')} to ${f.max.toLocaleString('en')}.`
  }
  return out
}

/** "A budget of its own": the switch, the amount in US dollars and the period. */
export function BudgetControl({ id, value, onChange, disabled, error, testId }: {
  id: string; value: BudgetDraft; onChange: (patch: Partial<BudgetDraft>) => void; disabled?: boolean; error?: string; testId: string
}) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
      <label htmlFor={`${id}-own`} className="flex cursor-pointer items-center gap-3">
        <Switch id={`${id}-own`} checked={value.ownBudget} onCheckedChange={(v) => onChange({ ownBudget: v })} disabled={disabled} data-testid={`${testId}-own`} />
        <span className="text-sm font-medium">A budget of its own</span>
      </label>
      {value.ownBudget ? (
        <div className="flex items-center gap-2">
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>$</span>
            <Input id={id} aria-label="Budget limit in US dollars" inputMode="decimal" value={value.budgetLimit} onChange={(e) => onChange({ budgetLimit: e.target.value })} disabled={disabled} className="h-8 w-24 pl-6 tabular-nums" aria-invalid={!!error || undefined} data-testid={testId} />
          </div>
          <span className="text-sm text-muted-foreground">per</span>
          <Select value={value.budgetPeriod} onValueChange={(v) => onChange({ budgetPeriod: v as BudgetPeriod })} disabled={disabled}>
            <SelectTrigger id={`${id}-period`} aria-label="Budget period" size="sm" className="w-24"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">{(['day', 'week', 'month'] as const).map((x) => <SelectItem key={x} value={x}>{PERIOD_LABEL[x]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      ) : <span className="text-xs text-muted-foreground">Only the project’s budget limits it.</span>}
      {error && <p className="w-full text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** The per-run limits, one number each, with its range (or its error) under it. */
export function LimitsGrid({ idPrefix, values, onChange, disabled, errorOf, testIdPrefix, className }: {
  idPrefix: string; values: LimitsText; onChange: (next: LimitsText) => void; disabled?: boolean; errorOf: (field: string) => string | undefined; testIdPrefix: string; className?: string
}) {
  return (
    <div className={cn('grid grid-cols-1 gap-x-4 gap-y-3 min-[420px]:grid-cols-2 lg:grid-cols-4', className)}>
      {LIMIT_FIELDS.map((f) => {
        const id = `${idPrefix}-${f.key}`
        const error = errorOf(`limits.${f.key}`)
        return (
          <div key={f.key} className="grid content-start gap-1" data-field={`limits.${f.key}`}>
            <Label htmlFor={id} className="text-xs">{f.label}</Label>
            <Input id={id} inputMode={f.money ? 'decimal' : 'numeric'} value={values[f.key]} disabled={disabled} className="h-8 tabular-nums"
              onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} aria-invalid={!!error || undefined} aria-describedby={`${id}-h`} data-testid={`${testIdPrefix}-${f.key}`} />
            <p id={`${id}-h`} className={cn('text-[11px]', error ? 'text-destructive' : 'text-muted-foreground')}>{error ?? f.hint}</p>
          </div>
        )
      })}
    </div>
  )
}
