// TES-551 (M5): pieces the eval screens share: the labels of variants and statuses, the status badges of an eval run
// and of one case's result, a check's pass / fail / not judged icon, the check kinds of a case as small badges, and
// the summary of a variant (computed from the results while the run goes on, as the server does at the end).
import { Ban, CircleCheck, CircleDashed, CircleMinus, CircleX, Hand, Loader2, TriangleAlert } from 'lucide-react'
import { CHECK_LABEL, type CaseResult, type EvalCheck, type EvalRun, type VariantSummary } from '@/lib/ai-memory'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

export type Variant = 'current' | 'draft'
/** What a variant is called: the saved instructions, or the edited instruction in place of the saved one. */
export const VARIANT_LABEL: Record<Variant, string> = { current: 'Saved', draft: 'Edited' }

const RUN_STATUS: Record<EvalRun['status'], { label: string; tone: Tone; icon: typeof CircleCheck }> = {
  running: { label: 'Running', tone: 'info', icon: Loader2 },
  succeeded: { label: 'Finished', tone: 'ok', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'bad', icon: CircleX },
  cancelled: { label: 'Cancelled', tone: 'plain', icon: Ban },
}

export function EvalRunStatusBadge({ status, className }: { status: EvalRun['status']; className?: string }) {
  const s = RUN_STATUS[status] ?? RUN_STATUS.running
  return (
    <ToneBadge tone={s.tone} className={cn('gap-1 font-normal', className)} data-testid="eval-run-status" data-status={status}>
      <s.icon className={cn('size-3', status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden />{s.label}
    </ToneBadge>
  )
}

const RESULT: Record<CaseResult['status'], { label: string; tone: Tone; icon: typeof CircleCheck }> = {
  passed: { label: 'Passed', tone: 'ok', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'bad', icon: CircleX },
  held: { label: 'Held', tone: 'warn', icon: Hand },
  error: { label: 'Error', tone: 'bad', icon: TriangleAlert },
  skipped: { label: 'Skipped', tone: 'plain', icon: CircleMinus },
}

export function ResultBadge({ status }: { status: CaseResult['status'] }) {
  const s = RESULT[status] ?? RESULT.skipped
  return <ToneBadge tone={s.tone} className="gap-1 font-normal" data-testid="eval-result-status" data-status={status}><s.icon className="size-3" aria-hidden />{s.label}</ToneBadge>
}

/** A case that has not run yet in a running eval. */
export function PendingBadge() {
  return <ToneBadge tone="plain" className="gap-1 font-normal" data-testid="eval-result-status" data-status="pending"><CircleDashed className="size-3" aria-hidden />Waiting</ToneBadge>
}

/** One check's outcome: passed, failed, or not judged (the LLM judge was off or could not answer). */
export function CheckIcon({ pass }: { pass: boolean | null }) {
  if (pass === true) return <CircleCheck className="mt-px size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Passed" />
  if (pass === false) return <CircleX className="mt-px size-3.5 shrink-0 text-red-600 dark:text-red-400" aria-label="Failed" />
  return <CircleMinus className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-label="Not judged" />
}

/** The checks of a case as small badges (one per kind, with a count when a kind repeats). */
export function CheckKindBadges({ checks, className }: { checks: EvalCheck[]; className?: string }) {
  const counts = new Map<string, number>()
  for (const c of checks) counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1)
  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {[...counts].map(([kind, n]) => (
        <Badge key={kind} variant="secondary" className="h-5 px-1.5 text-[11px] font-normal dark:bg-input/60" data-testid="eval-check-kind" data-kind={kind}>
          {CHECK_LABEL[kind as EvalCheck['kind']] ?? kind}{n > 1 && <span className="text-muted-foreground tabular-nums">×{n}</span>}
        </Badge>
      ))}
    </span>
  )
}

/** The summary of one variant, from its results (the server stores the same numbers when the run ends). */
export function summaryOf(results: CaseResult[], variant: Variant): VariantSummary {
  const rs = results.filter((r) => r.variant === variant)
  const passed = rs.filter((r) => r.status === 'passed').length
  const failed = rs.filter((r) => r.status === 'failed').length
  const judged = passed + failed
  return { passed, failed, held: rs.filter((r) => r.status === 'held').length, errors: rs.filter((r) => r.status === 'error' || r.status === 'skipped').length, total: rs.length, passRate: judged ? passed / judged : null }
}

