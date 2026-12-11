// TES-551 (M5): Run evals, in a dialog. Evals cost money (each case is a dry run of its agent on the real model), so
// the estimate comes first: the runs, what they may cost at most and typically, and the judge calls. "Use the LLM
// judge" (off by default) re-estimates. Run sends confirm: true; the dialog then follows the run (polled while it
// runs) with its results, and Cancel stops it. With input.compare (the instruction editor) every case runs twice and
// the results show Saved and Edited side by side. No cases: a friendly empty state with a link to the agents (each
// custom agent's page has its eval cases, TES-626).
//
// Mount: <RunEvalsDialog pid={pid} open={open} onOpenChange={setOpen} input={{ compare: { instructionId, level, draft } }} />
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { FlaskConical, Gavel, Loader2, Play, Square } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { fmtUsd } from '@/lib/ai-governance'
import { evalKeys, evalsApi, useEvalRun, type EvalRun, type EvalRunInput } from '@/lib/ai-memory'
import { useOptionalProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { cn } from '@/lib/utils'
import { EvalRunResults } from './EvalRunResults'

export interface RunEvalsDialogProps {
  pid: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Which cases (all enabled ones, one agent's, or named ones), and an edited instruction to compare with the saved one. */
  input: EvalRunInput
  title?: string
  /** Called with the run once it started. */
  onStarted?: (run: EvalRun) => void
}

export function RunEvalsDialog({ pid, open, onOpenChange, input, title, onStarted }: RunEvalsDialogProps) {
  const [runId, setRunId] = useState<string | null>(null)
  const [judge, setJudge] = useState(false)
  // Each opening starts again with the estimate.
  useEffect(() => { if (open) { setRunId(null); setJudge(input.judge ?? false) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const compare = !!input.compare
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('flex max-h-[calc(100svh-2rem)] flex-col gap-0 p-0', runId ? 'sm:max-w-3xl' : 'sm:max-w-lg')} data-testid="run-evals-dialog" data-stage={runId ? 'run' : 'estimate'}>
        <DialogHeader className="shrink-0 border-b px-4 py-4 pr-12 sm:px-6">
          <DialogTitle>{title ?? (compare ? 'Compare with evals' : 'Run evals')}</DialogTitle>
          <DialogDescription>
            {compare ? 'Each case runs twice as a dry run of its agent: with the saved instructions and with your edited one. Nothing is saved or changed.'
              : 'Each case runs as a dry run of its agent on the real model: nothing is changed. Then its checks look at what the run did.'}
          </DialogDescription>
        </DialogHeader>
        {open && (runId
          ? <RunStage pid={pid} id={runId} onClose={() => onOpenChange(false)} />
          : <EstimateStage pid={pid} input={input} judge={judge} setJudge={setJudge} onCancel={() => onOpenChange(false)}
              onStarted={(run) => { setRunId(run.id); onStarted?.(run) }} />)}
      </DialogContent>
    </Dialog>
  )
}

function EstimateStage({ pid, input, judge, setJudge, onCancel, onStarted }: {
  pid: string; input: EvalRunInput; judge: boolean; setJudge: (v: boolean) => void; onCancel: () => void; onStarted: (run: EvalRun) => void
}) {
  const qc = useQueryClient()
  const p = useOptionalProject()
  const body: EvalRunInput = { ...input, judge }
  const q = useQuery({ queryKey: ['ai-eval-estimate', pid, JSON.stringify(body)], queryFn: () => evalsApi(pid).estimate(body).then((r) => r.estimate), retry: false, placeholderData: keepPreviousData, staleTime: 0, gcTime: 0 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async () => {
    setBusy(true); setError(null)
    try {
      const r = await evalsApi(pid).run(body)
      qc.setQueryData(evalKeys.run(pid, r.run.id), r.run)
      void qc.invalidateQueries({ queryKey: evalKeys.runs(pid) })
      onStarted(r.run)
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const evalsHref = p ? p.to('settings', 'ai', 'agents', ...(input.agent ? [input.agent] : [])) : null
  const e = q.error
  if (e instanceof ApiError && e.code === 'module_disabled') return <div className="p-4 sm:p-6"><ModuleOff module="agents" /></div>
  if (e instanceof ApiError && e.code === 'ai_eval_no_cases') {
    return (
      <div className="p-4 sm:p-6">
        <EmptyState icon={FlaskConical} title="No eval cases to run" variant="card" data-testid="run-evals-no-cases"
          action={evalsHref ? <Button asChild onClick={onCancel}><Link to={evalsHref}>{input.agent ? 'Open the agent' : 'Open the agents'}</Link></Button> : undefined}>
          {input.compare ? 'An eval case is a task for a custom agent with checks of what it should do. Add cases to the agents this instruction reaches, then compare your edit here before you save it.'
            : 'An eval case is a task for a custom agent with checks of what it should do. Add one on the agent’s page in Settings › AI › Agents.'}
        </EmptyState>
      </div>
    )
  }
  const est = q.data
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6" data-testid="run-evals-estimate" data-state={q.isFetching ? 'checking' : est ? 'ok' : e ? 'error' : 'checking'}>
        {e && !est ? <ErrorState size="compact" error={e} onRetry={() => q.refetch()} />
          : !est ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-16 rounded-xl" /></div>
          : (
            <>
              <dl className={cn('grid grid-cols-2 gap-3 rounded-xl border bg-card px-4 py-3 text-sm sm:grid-cols-3', q.isFetching && 'opacity-60')} aria-busy={q.isFetching}>
                <Fact label="Cases" value={est.cases} testId="estimate-cases" />
                <Fact label="Dry runs" value={est.runs} hint={est.variants.length > 1 ? 'Each case twice' : undefined} testId="estimate-runs" />
                <Fact label="Judge calls" value={est.judgeCalls} testId="estimate-judge-calls" />
                <Fact label="Costs at most" value={fmtUsd(est.upToUsd)} hint="The agents' limit per run" testId="estimate-up-to" strong />
                <Fact label="Typically" value={est.typicalUsd === null ? 'Not known yet' : fmtUsd(est.typicalUsd)} hint={est.typicalUsd === null ? 'From recent runs, once there are some' : 'From the agents’ recent runs'} testId="estimate-typical" />
              </dl>
              <label htmlFor="eval-judge" className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5">
                <Switch id="eval-judge" checked={judge} onCheckedChange={setJudge} className="mt-0.5" data-testid="eval-judge" />
                <span className="min-w-0 space-y-0.5">
                  <span className="flex items-center gap-1.5 text-sm font-medium"><Gavel className="size-3.5 text-muted-foreground" aria-hidden />Use the LLM judge</span>
                  <span className="block text-xs text-muted-foreground">
                    The project&rsquo;s model grades each answer against the case&rsquo;s rubric. It costs one more model call per judge check and variant{est.judgeEachUsd !== null ? `, about ${fmtUsd(est.judgeEachUsd)} each` : ''}. Off: rubric checks show as not judged.
                  </span>
                </span>
              </label>
              <p className="text-xs text-muted-foreground">The runs count towards each agent&rsquo;s runs per day and its budget.</p>
            </>
          )}
        {error != null && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" data-testid="run-evals-error" data-code={error instanceof ApiError ? error.code : undefined}>
            <p className="font-medium text-destructive">{describeError(error).title}</p>
            {error instanceof ApiError && error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
          </div>
        )}
      </div>
      <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
        <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button onClick={run} disabled={busy || !est || q.isFetching} data-testid="run-evals-go">
          {busy ? <Loader2 className="animate-spin" /> : <Play />}{est ? `Run ${est.runs} dry run${est.runs === 1 ? '' : 's'}` : 'Run'}
        </Button>
      </DialogFooter>
    </>
  )
}

function Fact({ label, value, hint, testId, strong }: { label: string; value: string | number; hint?: string; testId: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('tabular-nums', strong ? 'text-base font-semibold' : 'font-medium')} data-testid={testId}>{value}</dd>
      {hint && <dd className="text-[11px] text-muted-foreground">{hint}</dd>}
    </div>
  )
}

function RunStage({ pid, id, onClose }: { pid: string; id: string; onClose: () => void }) {
  const q = useEvalRun(pid, id)
  const run = q.data
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {q.error && !run ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !run ? <Skeleton className="h-40 rounded-xl" />
          : <EvalRunResults run={run} />}
      </div>
      <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
        {run?.status === 'running' && <p className="mr-auto self-center text-xs text-muted-foreground">It goes on when you close this; the Evals of each agent’s page list it.</p>}
        {run?.status === 'running' && <CancelEvalButton pid={pid} id={id} />}
        <Button variant={run?.status === 'running' ? 'outline' : 'default'} onClick={onClose} data-testid="run-evals-close">Close</Button>
      </DialogFooter>
    </>
  )
}

/** Stop a running eval run: the case that runs now is stopped, the results so far stay. */
export function CancelEvalButton({ pid, id, size = 'default' }: { pid: string; id: string; size?: 'default' | 'sm' }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const cancel = async () => {
    setBusy(true)
    try {
      const r = await evalsApi(pid).cancelRun(id)
      qc.setQueryData(evalKeys.run(pid, id), r.run)
      void qc.invalidateQueries({ queryKey: evalKeys.runs(pid) })
      toast.success('Evals cancelled', { description: 'The results so far are kept.' })
    } catch (e) {
      // It ended meanwhile: show the end.
      if (e instanceof ApiError && e.code === 'ai_eval_run_finished') void qc.invalidateQueries({ queryKey: evalKeys.run(pid, id) })
      else toastError(e)
    } finally { setBusy(false) }
  }
  return <Button variant="outline" size={size} onClick={cancel} disabled={busy} data-testid="eval-run-cancel">{busy ? <Loader2 className="animate-spin" /> : <Square />}Cancel run</Button>
}
