// 0.37 (TES-374): small pieces shared by Server admin › AI and Settings › AI: the call status, the budget meter and its fields.
// 0.38 (TES-383): budgets have a period (day, week, month; UTC) and a limit of 0 is unlimited; the meter says when the
// period resets. The model set editor is ModelSetEditor.tsx; the project form is ProjectAiForm.tsx.
import { useId } from 'react'
import { CircleAlert, CircleCheck, CircleSlash, Wallet } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { fmtUsd, PERIOD_LABEL, PERIOD_NOUN, PERIOD_RESET, resetAtText, STATUS_LABEL, untilText, type AiBudget, type AiCallStatus, type BudgetPeriod } from '@/lib/ai-governance'
import { cn } from '@/lib/utils'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

// ------------------------------------------------------------------------------------------------ status
const STATUS_TONE: Record<AiCallStatus, Tone> = { ok: 'ok', error: 'bad', refused: 'warn', budget: 'warn' }
const STATUS_ICON = { ok: CircleCheck, error: CircleAlert, refused: CircleSlash, budget: Wallet }

export function AiStatusBadge({ status, className }: { status: AiCallStatus; className?: string }) {
  const Icon = STATUS_ICON[status] ?? CircleAlert
  return <ToneBadge tone={STATUS_TONE[status] ?? 'none'} className={cn('gap-1 font-normal', className)} data-status={status}><Icon className="size-3" aria-hidden />{STATUS_LABEL[status] ?? status}</ToneBadge>
}

// ------------------------------------------------------------------------------------------------ budget
/**
 * Spend in the budget's period against its limit: a meter that turns amber at 80 % and red when spent, with when the
 * period resets. `limit` null (no budget, or 0) is unlimited: the spend alone.
 */
export function BudgetBar({ spent, limit, period = 'month', resetsAt, className, compact }: {
  spent: number; limit: number | null; period?: BudgetPeriod; resetsAt?: string; className?: string; compact?: boolean
}) {
  const reset = resetsAt && <span className="text-xs text-muted-foreground" title={resetAtText(resetsAt)} data-testid="ai-budget-reset">Resets {untilText(resetsAt)}</span>
  if (!limit) {
    return (
      <div className={cn('min-w-0 space-y-0.5', className)} data-testid="ai-budget-bar" data-unlimited="true">
        <div className="text-sm tabular-nums">{fmtUsd(spent)}<span className="text-muted-foreground"> {PERIOD_NOUN[period]} · Unlimited</span></div>
      </div>
    )
  }
  const ratio = spent / limit
  const pct = Math.min(100, Math.round(ratio * 100))
  const tone = ratio >= 1 ? 'bg-red-600 dark:bg-red-500' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-primary'
  return (
    <div className={cn('min-w-0 space-y-1', className)}>
      <div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
        <span className="min-w-0 truncate">{fmtUsd(spent)}<span className="text-muted-foreground"> of {fmtUsd(limit)}{compact ? ` / ${period}` : ` per ${period}`}</span></span>
        {!compact && <span className={cn('shrink-0 text-xs', ratio >= 1 ? 'font-medium text-red-700 dark:text-red-400' : 'text-muted-foreground')}>{ratio >= 1 ? 'Spent' : `${pct}%`}</span>}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(spent, limit)}
        aria-label={`Spent ${fmtUsd(spent)} of ${fmtUsd(limit)} ${PERIOD_NOUN[period]}`} data-testid="ai-budget-bar">
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${Math.max(pct, spent > 0 ? 2 : 0)}%` }} />
      </div>
      {!compact && reset}
    </div>
  )
}

/** The fields of PUT that differ between `prev` and `next`. */
export function changedFields<T extends object>(prev: T, next: T): Partial<T> {
  const out: Partial<T> = {}
  for (const k of Object.keys(next) as (keyof T)[]) if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) out[k] = next[k]
  return out
}

/** A budget as the form edits it: the limit as typed and the period. */
export interface BudgetDraft { limit: string; period: BudgetPeriod }
export const budgetDraftOf = (b: AiBudget | null): BudgetDraft => ({ limit: b ? String(b.limitUsd) : '', period: b?.period ?? 'month' })
/** '' = no budget (null); a number from 0 (unlimited) to 1,000,000; anything else is invalid. */
export function parseBudget(d: BudgetDraft): AiBudget | null | 'invalid' {
  const s = d.limit.trim().replace(/^\$/, '').replace(',', '.')
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? { limitUsd: Math.round(n * 100) / 100, period: d.period } : 'invalid'
}

/** Limit (USD) and period, with "0 = unlimited" and when the period resets. */
export function BudgetFields({ value, onChange, disabled, idPrefix }: { value: BudgetDraft; onChange: (d: BudgetDraft) => void; disabled?: boolean; idPrefix?: string }) {
  const uid = useId()
  const id = idPrefix ?? uid
  const parsed = parseBudget(value)
  const bad = parsed === 'invalid'
  const unlimited = parsed === null || (parsed !== 'invalid' && parsed.limitUsd === 0)
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-limit`}>Limit</Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>$</span>
            <Input id={`${id}-limit`} inputMode="decimal" value={value.limit} onChange={(e) => onChange({ ...value, limit: e.target.value })} placeholder="0" disabled={disabled}
              aria-invalid={bad || undefined} aria-describedby={`${id}-help`} className="h-8 w-32 pl-6 tabular-nums" data-testid="ai-budget-input" />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-period`}>Per</Label>
          <Select value={value.period} onValueChange={(v) => onChange({ ...value, period: v as BudgetPeriod })} disabled={disabled}>
            <SelectTrigger id={`${id}-period`} size="sm" className="w-28" data-testid="ai-budget-period"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">{(['day', 'week', 'month'] as const).map((p) => <SelectItem key={p} value={p}>{PERIOD_LABEL[p]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <p id={`${id}-help`} className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')} data-testid="ai-budget-help">
        {bad ? 'A number of US dollars from 0 to 1,000,000.' : `0 = unlimited. ${unlimited ? 'No limit now.' : `${PERIOD_RESET[value.period]}.`}`}
      </p>
    </div>
  )
}
