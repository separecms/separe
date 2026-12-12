// 0.18 (WS-O2): small shared pieces of the organization screens: the quota alert (409 quota_exceeded in words), the
// suspended notice, the role badge and a usage bar.
import { Ban, Gauge } from 'lucide-react'
import { ActionError } from '@/components/app/StateScreen'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { SUSPENDED_TEXT, quotaMessage } from '@/lib/organizations'
import { cn } from '@/lib/utils'

/** `409 quota_exceeded`: which quota, its limit and the usage, and who can raise it. */
export function QuotaAlert({ error, className }: { error: unknown; className?: string }) {
  const m = quotaMessage(error)
  if (!m) return null
  return (
    <Alert className={cn('border-warning/50 bg-warning/5', className)} data-testid="quota-alert">
      <Gauge className="text-warning" /><AlertTitle>{m.title}</AlertTitle><AlertDescription>{m.description}</AlertDescription>
    </Alert>
  )
}

/** TES-809: a failed action that may have hit a quota: the quota in words (amber), any other error as ActionError. */
export function QuotaOrActionError({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null
  return quotaMessage(error) ? <QuotaAlert error={error} className={className} /> : <ActionError error={error} className={className} />
}

export function SuspendedNotice({ className }: { className?: string }) {
  return (
    <Alert className={cn('border-warning/50 bg-warning/5', className)} data-testid="org-suspended-notice">
      <Ban className="text-warning" /><AlertTitle>{SUSPENDED_TEXT.title}</AlertTitle><AlertDescription>{SUSPENDED_TEXT.description}</AlertDescription>
    </Alert>
  )
}

/** A labelled usage bar. Without a limit it shows the usage only. */
export function UsageBar({ label, used, limit, format, compact }: { label: string; used: number; limit?: number | null; format: (v: number) => string; /** dashboard widget: a thin bar. Without a limit there is no bar (an empty track reads as 0 %). */ compact?: boolean }) {
  const has = limit !== undefined && limit !== null
  const pct = has ? Math.min(100, Math.round((used / Math.max(1, limit!)) * 100)) : 0
  const tone = !has ? '' : pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-primary'
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'} data-testid={`usage-${label}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">{format(used)}{has ? ` of ${format(limit!)}` : ''}{!has && <span className="ml-1.5">· no limit</span>}</span>
      </div>
      {has ? (
        <div className={cn('overflow-hidden rounded-full bg-muted', compact ? 'h-1.5' : 'h-2')} role="progressbar" aria-label={`${label} used`} aria-valuemin={0} aria-valuemax={limit!} aria-valuenow={used} aria-valuetext={`${format(used)} of ${format(limit!)}`}>
          <div className={cn('h-full rounded-full transition-[width]', tone)} style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  )
}
