// TES-551 (M5): one eval run's results: the state and progress, a summary per variant (passed, failed, held, errors,
// pass rate) and per case the checks with pass / fail / not judged and their detail, the agent run it made (a dry run,
// on settings/ai/activity/<id>) and its cost. A comparison (the instruction editor's Run evals) shows the two variants side
// by side: Saved (the saved instructions) and Edited (the edited instruction in place of the saved one).
import { Link } from 'react-router'
import { ArrowUpRight, Gavel, ScrollText } from 'lucide-react'
import { fmtUsd } from '@/lib/ai-governance'
import { CHECK_LABEL, type CaseResult, type EvalRun } from '@/lib/ai-memory'
import { useOptionalProject } from '@/lib/project'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import { CheckIcon, EvalRunStatusBadge, PendingBadge, ResultBadge, VARIANT_LABEL, summaryOf, type Variant } from './parts'
import { pct } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

export function EvalRunResults({ run, className }: { run: EvalRun; className?: string }) {
  const variants = run.variants as Variant[]
  const compare = variants.length > 1
  const total = run.caseIds.length * variants.length
  const done = run.results.length
  const running = run.status === 'running'
  // Cases in the order the run takes them; a case's title comes from its first result (cases may be renamed later).
  const byCase = new Map<string, CaseResult[]>()
  for (const r of run.results) byCase.set(r.caseId, [...(byCase.get(r.caseId) ?? []), r])
  return (
    <div className={cn('space-y-5', className)} data-testid="eval-run" data-status={run.status} data-run={run.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <EvalRunStatusBadge status={run.status} />
        <TimeAgo date={run.createdAt} prefix="Started " />
        <span className="tabular-nums" data-testid="eval-run-cost">Cost {fmtUsd(run.costUsd)}{run.estimateUsd !== null ? ` of up to ${fmtUsd(run.estimateUsd)}` : ''}</span>
        {run.judge && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><Gavel className="size-3" aria-hidden />LLM judge</Badge>}
        {run.model && <span className="font-mono">{run.model}</span>}
      </div>
      {run.draft && (
        <p className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid="eval-run-draft">
          <ScrollText className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>Edited instruction <span className="font-mono text-foreground">{run.draft.slug}</span> ({run.draft.level} level, {run.draft.chars.toLocaleString('en')} characters) compared with the saved instructions. The edited text is not stored.</span>
        </p>
      )}
      {running && (
        <div className="space-y-1.5" role="status" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Running dry runs of the agents…</span>
            <span className="tabular-nums" data-testid="eval-run-progress">{done} of {total}</span>
          </div>
          <Progress value={total ? (done / total) * 100 : 0} aria-label="Progress" />
        </div>
      )}
      {run.error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{run.error}</p>}

      <div className={cn('grid gap-3', compare && 'sm:grid-cols-2')} data-testid="eval-run-summary">
        {variants.map((v) => {
          const s = run.summary?.[v] ?? summaryOf(run.results, v)
          return (
            <section key={v} className="rounded-xl border bg-card px-4 py-3" aria-label={compare ? `${VARIANT_LABEL[v]} instructions` : 'Summary'} data-testid="eval-variant-summary" data-variant={v}>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">{compare ? VARIANT_LABEL[v] : 'Pass rate'}</h3>
                <span className="text-2xl font-semibold tabular-nums" data-testid="eval-pass-rate">{pct(s.passRate)}</span>
              </div>
              <dl className="mt-2 grid grid-cols-4 gap-2 text-xs">
                <Stat label="Passed" value={s.passed} cls="text-emerald-700 dark:text-emerald-400" />
                <Stat label="Failed" value={s.failed} cls={s.failed ? 'text-red-700 dark:text-red-400' : undefined} />
                <Stat label="Held" value={s.held} cls={s.held ? 'text-amber-700 dark:text-amber-400' : undefined} />
                <Stat label="Errors" value={s.errors} cls={s.errors ? 'text-red-700 dark:text-red-400' : undefined} />
              </dl>
            </section>
          )
        })}
      </div>

      <ol className="space-y-3" aria-label="Cases">
        {run.caseIds.map((id) => {
          const rs = byCase.get(id) ?? []
          const title = rs[0]?.title ?? 'A case'
          return (
            <li key={id} className="min-w-0 rounded-xl border bg-card" data-testid="eval-case-result" data-case={id}>
              <h4 className="border-b px-4 py-2.5 text-sm font-medium [overflow-wrap:anywhere]">{rs.length ? title : <span className="text-muted-foreground">{running ? 'Not run yet' : 'Not run'}</span>}</h4>
              <div className={cn('grid', compare && 'sm:grid-cols-2 sm:divide-x')}>
                {variants.map((v) => <VariantResult key={v} result={rs.find((r) => r.variant === v)} variant={v} compare={compare} running={running} />)}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function Stat({ label, value, cls }: { label: string; value: number; cls?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('text-sm font-medium tabular-nums', cls)}>{value}</dd>
    </div>
  )
}

function VariantResult({ result: r, variant, compare, running }: { result?: CaseResult; variant: Variant; compare: boolean; running: boolean }) {
  const p = useOptionalProject()
  return (
    <div className="min-w-0 space-y-2 px-4 py-3 not-first:border-t sm:not-first:border-t-0" data-testid="eval-variant-result" data-variant={variant} data-status={r?.status ?? 'pending'}>
      <div className="flex flex-wrap items-center gap-2">
        {compare && <span className="text-xs font-medium text-muted-foreground">{VARIANT_LABEL[variant]}</span>}
        {r ? <ResultBadge status={r.status} /> : running ? <PendingBadge /> : <span className="text-xs text-muted-foreground">Not run</span>}
        <span className="flex-1" />
        {r && <span className="text-xs text-muted-foreground tabular-nums">{fmtUsd(r.costUsd)}</span>}
        {r?.runId && p && (
          <Link to={p.to('settings', 'ai', 'activity', r.runId)} className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="eval-agent-run-link">
            Agent run<ArrowUpRight className="size-3" aria-hidden />
          </Link>
        )}
      </div>
      {r?.error && <p className="text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-400" data-testid="eval-result-error">{r.error}</p>}
      {r && r.checks.length > 0 && (
        <ul className="space-y-1.5" aria-label="Checks">
          {r.checks.map((c, n) => (
            <li key={n} className="flex min-w-0 items-start gap-2 text-xs" data-testid="eval-check-result" data-kind={c.kind} data-pass={c.pass === null ? 'null' : String(c.pass)}>
              <CheckIcon pass={c.pass} />
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{CHECK_LABEL[c.kind] ?? c.kind}</span> <span className="text-muted-foreground">{c.detail}</span></span>
            </li>
          ))}
        </ul>
      )}
      {r?.answer && (
        <details className="group/answer text-xs" data-testid="eval-result-answer">
          <summary className="cursor-pointer rounded-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">The answer</summary>
          <p className="mt-1.5 max-h-48 overflow-auto rounded-md border bg-muted/40 px-2.5 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.answer}</p>
        </details>
      )}
    </div>
  )
}
