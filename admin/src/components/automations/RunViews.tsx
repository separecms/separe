// TES-281: run history and the steps of a run: a timeline with input, output, error, attempts and timing. A run opens on
// a page of its own (screens/automations/RunPage.tsx, /automations/<id>/runs/<runId>; 2026-11-16, it was a sheet): the
// list links to it and keeps its filters in the URL. Open runs poll every 1.5 s (lib/automations useRun).
// TES-774: a step's failed attempts and its next retry, the onError fallback that handled a failure, the why of a
// waitFor step (and of a wait that goes on), and "Retry from here" on the step where an ended run first failed for real
// (not a Stop or Fail step, which ends a run on purpose and would only fail again).
import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { AlertCircle, AlertTriangle, Ban, Check, ChevronRight, CircleDashed, Clock, CornerDownRight, FlaskConical, History, Loader2, MinusCircle, Radio, Repeat, RotateCcw, ShieldCheck, SkipForward, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { toast } from 'sonner'
import { ago, fullDate, timeOnly } from '@/lib/time'
import {
  RUN_STATUS, automationsApi, autoKeys, durationLabel, isActive, runDuration, runTriggerWords, useRuns, useTask, useTriggerTypes, waitingSummary,
  type Automation, type Run, type RunStatus, type StepRun, type StepStatus, type StepTypeMeta,
} from '@/lib/automations'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ActionError, EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList' // TES-517 (B14): the shared log list
import { ValueBox } from './ValueView'
import { spanOf } from './value-rows'
import { pluginFormSchema } from './form-hints'
import { cn } from '@/lib/utils'
import { groupOf, stepIcon } from './meta'
import { conditionWords } from './ConditionBuilder'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { ToneBadge, TONE_TEXT } from '@/components/app/ToneBadge'
import { confirmDialog } from '@/components/app/confirm'
import { taskTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox


export function RunStatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  const s = RUN_STATUS[status] ?? RUN_STATUS.queued
  return <ToneBadge tone={s.tone} className={cn('font-medium', className)} data-status={status}>{s.label}</ToneBadge>
}

export const STEP_STATUS: Record<StepStatus, { label: string; icon: typeof Check; cls: string }> = {
  pending: { label: 'Pending', icon: CircleDashed, cls: 'text-muted-foreground' },
  running: { label: 'Running', icon: Loader2, cls: 'text-sky-600 dark:text-sky-400 [&>svg]:animate-spin' },
  waiting: { label: 'Waiting', icon: Clock, cls: 'text-violet-600 dark:text-violet-400' },
  succeeded: { label: 'Succeeded', icon: Check, cls: 'text-emerald-600 dark:text-emerald-400' },
  failed: { label: 'Failed', icon: X, cls: 'text-destructive' },
  skipped: { label: 'Skipped', icon: SkipForward, cls: 'text-muted-foreground' },
  cancelled: { label: 'Cancelled', icon: MinusCircle, cls: 'text-muted-foreground' },
}
export function StepStatusIcon({ status, className }: { status: StepStatus; className?: string }) {
  const s = STEP_STATUS[status] ?? STEP_STATUS.pending
  return <span className={cn('inline-flex shrink-0', s.cls, className)} title={s.label}><s.icon className="size-4" aria-label={s.label} /></span>
}
const DRY_LABEL = { ran: 'ran', simulated: 'simulated', skipped: 'not sent' } as const

/** TES-551 (M2): an ai.agent step opens the AI run it started (Settings › AI › Calls › <run>). */
function AiRunLink({ s }: { s: StepRun }) {
  const p = useProject()
  const runId = s.type === 'ai.agent' && s.output && typeof s.output === 'object' ? (s.output as { runId?: unknown }).runId : undefined
  if (typeof runId !== 'string' || !p.moduleOn('ai')) return null
  return <Button size="xs" variant="outline" asChild><Link to={p.to('settings', 'ai', 'calls', runId)} data-testid="step-ai-run">Open the AI run</Link></Button>
}
const clock = (iso: string) => timeOnly(iso, { seconds: true })

/** Steps that end a run on purpose: running them again ends it again. */
const ENDS_RUN = new Set(['stop', 'fail'])
/** TES-774: the step a retry can start from: the first that failed for real (not a Stop or Fail step), at the top level. */
export const retryableStep = (run: Run): StepRun | undefined => run.steps.find((s) => s.status === 'failed' && s.iteration === undefined && !ENDS_RUN.has(s.type))

/** The steps of a run in order, each expandable to its input, output and error; `detailed` (the run page) adds timing and copy buttons.
 *  `onRetryFromStep` (TES-774, the run page of an ended run) adds "Retry from here" to the step that failed for real (retryableStep). */
export function StepTimeline({ run, metas, titles, onFocusStep, detailed, onRetryFromStep }: { run: Run; metas: Map<string, StepTypeMeta>; titles?: Map<string, string>; onFocusStep?: (id: string) => void; detailed?: boolean; onRetryFromStep?: (stepId: string) => void }) {
  if (!run.steps.length) return <p className="text-sm text-muted-foreground">No steps ran{isActive(run.status) ? ' yet' : ''}.</p>
  const retryable = onRetryFromStep ? retryableStep(run) : undefined
  // TES-857: on a run's page (detailed) the steps are a timeline: a rail of status marks, and a bar per step for when
  // it ran within the run and for how long. An open run's bars grow with the clock (the page polls).
  const runStart = Date.parse(run.startedAt)
  const runTotal = runDuration(run) ?? Date.now() - runStart
  return (
    <ol className={cn('relative', detailed ? 'space-y-0' : 'space-y-1.5')} aria-label="Steps" data-testid="run-timeline" data-layout={detailed ? 'rail' : 'list'}>
      {run.steps.map((s, i) => <TimelineItem key={`${s.stepId}-${s.iteration ?? ''}-${i}`} s={s} meta={metas.get(s.type)} title={titles?.get(s.stepId) || metas.get(s.type)?.title} onFocusStep={onFocusStep} defaultOpen={s.status === 'failed'} detailed={detailed}
        span={detailed ? spanOf(s, runStart, runTotal) : null} last={i === run.steps.length - 1}
        onRetry={onRetryFromStep && retryable === s ? () => onRetryFromStep(s.stepId) : undefined} />)}
    </ol>
  )
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const BAR_TONE: Partial<Record<StepStatus, string>> = { failed: 'bg-destructive', running: 'bg-sky-500 animate-pulse', waiting: 'bg-violet-500', skipped: 'bg-muted-foreground/40', cancelled: 'bg-muted-foreground/40' }
function TimelineItem({ s, meta, title, onFocusStep, defaultOpen, detailed, onRetry, span, last }: { s: StepRun; meta?: StepTypeMeta; title?: string; onFocusStep?: (id: string) => void; defaultOpen?: boolean; detailed?: boolean; onRetry?: () => void; span?: { left: number; width: number } | null; last?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen)
  const Icon = stepIcon(s.type, meta?.group)
  const g = groupOf(meta?.group)
  const timing = !!detailed && !!s.startedAt
  const hasDetail = s.input !== undefined || s.output !== undefined || !!s.error || timing || !!s.retries?.length || !!onRetry
  // A failure the run carried on from (onError) is a warning, not a failed run.
  const warned = !!s.fallback && s.status === 'failed'
  const failed = s.status === 'failed' && !warned
  const status = warned
    ? <span className={cn('inline-flex shrink-0', TONE_TEXT.warn)} title="Failed, and the run carried on"><AlertTriangle className="size-4" aria-label="Failed, and the run carried on" /></span>
    : <StepStatusIcon status={s.status} />
  const name = <span className={cn('block truncate text-sm font-medium', failed && detailed && 'text-destructive')}>{title || s.stepId}{s.iteration !== undefined && <span className="font-normal text-muted-foreground"> · item {s.iteration + 1}</span>}</span>
  const sub = [meta?.title !== title ? meta?.title ?? s.type : null, s.attempt > 1 ? `attempt ${s.attempt}` : null].filter(Boolean).join(' · ')
  const badges = <>
    {s.dryRun && s.dryRun !== 'ran' && <Badge variant="outline" className="hidden h-5 px-1.5 text-[10px] font-normal sm:inline-flex">{DRY_LABEL[s.dryRun]}</Badge>}
    {s.retry && <ToneBadge tone="violet" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title={`Attempt ${s.retry.next} of ${s.retry.of} starts ${fullDate(s.retry.at)}`} data-testid="step-retry"><Repeat className="size-3" aria-hidden />Retry {s.retry.next} of {s.retry.of} at {clock(s.retry.at)}</ToneBadge>}
    {!s.retry && !!s.retries?.length && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="Attempts that failed before this one" data-testid="step-retries"><Repeat className="size-3" aria-hidden />{plural(s.retries.length, 'failed attempt')}</Badge>}
    {s.kept && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground" title="It ran in the run this one retries and did not run again; its result is kept" data-testid="step-kept"><History className="size-3" aria-hidden />Kept</Badge>}
    {s.fallback && <ToneBadge tone="warn" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="The step failed; the automation is set to carry on" data-testid="step-fallback"><CornerDownRight className="size-3" aria-hidden />{s.fallback.onError === 'goto' ? `Went to ${s.fallback.to}` : 'Continued'}</ToneBadge>}
  </>
  const detail = (
    <>
      {timing && (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs" data-testid="step-timing">
          <div className="flex gap-1.5"><dt className="text-muted-foreground">Started</dt><dd className="tabular-nums" title={fullDate(s.startedAt!)}>{clock(s.startedAt!)}</dd></div>
          {s.finishedAt && <div className="flex gap-1.5"><dt className="text-muted-foreground">Finished</dt><dd className="tabular-nums" title={fullDate(s.finishedAt)}>{clock(s.finishedAt)}</dd></div>}
          {s.durationMs !== undefined && <div className="flex gap-1.5"><dt className="text-muted-foreground">Took</dt><dd className="tabular-nums">{durationLabel(s.durationMs)}</dd></div>}
          <div className="flex gap-1.5"><dt className="text-muted-foreground">Attempt</dt><dd className="tabular-nums">{s.attempt}{s.attempt > 1 ? ` (${s.attempt - 1} ${s.attempt === 2 ? 'retry' : 'retries'})` : ''}</dd></div>
          {s.dryRun && <div className="flex gap-1.5"><dt className="text-muted-foreground">Dry run</dt><dd>{DRY_LABEL[s.dryRun]}</dd></div>}
          {detailed && <div className="flex gap-1.5"><dt className="text-muted-foreground">Step</dt><dd className="font-mono">{s.stepId}</dd></div>}
        </dl>
      )}
      {s.error && <ActionError error={s.error} />}
      {s.fallback && <p className="text-xs text-muted-foreground">{s.fallback.onError === 'goto' ? <>The step failed; the automation is set to go on at <code className="font-mono text-foreground">{s.fallback.to}</code>.</> : 'The step failed; the automation is set to carry on.'}</p>}
      {(!!s.retries?.length || s.retry) && <Attempts s={s} />}
      <StepWhy output={s.output} />
      {detailed && s.input !== undefined && s.output !== undefined
        ? <div className="@container"><div className="grid gap-3 @3xl:grid-cols-2">{valueBoxes(s, meta, detailed)}</div></div>
        : valueBoxes(s, meta, detailed)}
      <AiRunLink s={s} />
      {(onFocusStep || onRetry) && (
        <div className="flex flex-wrap gap-2">
          {onFocusStep && <Button size="xs" variant="outline" onClick={() => onFocusStep(s.stepId)}>Show step</Button>}
          {onRetry && <Button size="xs" variant="outline" onClick={onRetry} data-testid="retry-from-step"><RotateCcw />Retry from here</Button>}
        </div>
      )}
    </>
  )
  if (detailed) {
    // The rail: the status mark sits on a line that joins the steps; the row is the button that opens the step.
    return (
      <li data-step={s.stepId} data-status={s.status} data-kept={s.kept || undefined} className="relative pl-9">
        {!last && <span className="absolute top-8 bottom-0 left-[13px] w-px bg-border" aria-hidden />}
        <span className={cn('absolute top-1.5 left-0 flex size-7 items-center justify-center rounded-full border bg-card', failed && 'border-destructive/50 bg-destructive/10', warned && 'border-amber-500/50')}>{status}</span>
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild disabled={!hasDetail}>
            <button type="button" className={cn('flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:bg-transparent', failed && 'bg-destructive/5 hover:bg-destructive/10', s.kept && 'opacity-70')}>
              <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', g.cls)}><Icon className="size-3.5" /></span>
              <span className="min-w-0 flex-1">
                {name}
                {failed && s.error ? <span className="line-clamp-2 text-xs text-destructive" data-testid="step-error-line">{s.error.message}</span>
                  : sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
              </span>
              <span className="hidden shrink-0 items-center gap-1.5 md:flex">{badges}</span>
              {span && (
                <span className="relative hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block 2xl:w-40" aria-hidden data-testid="step-bar">
                  <span className={cn('absolute inset-y-0 rounded-full bg-primary/70', BAR_TONE[s.status])} style={{ left: `${span.left}%`, width: `${span.width}%` }} />
                </span>
              )}
              <span className="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{durationLabel(s.durationMs)}</span>
              {hasDetail ? <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden /> : <span className="size-4 shrink-0" />}
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="space-y-3 px-2 pt-1 pb-4">{detail}</div>
          </CollapsibleContent>
        </Collapsible>
      </li>
    )
  }
  return (
    <li data-step={s.stepId} data-status={s.status} data-kept={s.kept || undefined} className={cn('rounded-lg border bg-card', s.kept && 'bg-muted/30 dark:bg-muted/20')}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-2 p-2 pr-3">
          {status}
          <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', g.cls)}><Icon className="size-3.5" /></span>
          <CollapsibleTrigger asChild disabled={!hasDetail}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default">
              <span className="min-w-0 flex-1">
                {name}
                {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
              </span>
              {badges}
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{durationLabel(s.durationMs)}</span>
              {hasDetail && <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />}
            </button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <div className="space-y-3 border-t px-3 py-3">{detail}</div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}
/** A step's input and output as readable values (labels from the step type: a plugin step's form hints, its output titles). */
function valueBoxes(s: StepRun, meta: StepTypeMeta | undefined, copy?: boolean) {
  return <>
    {s.input !== undefined && <ValueBox label="Input" value={s.input} schema={meta && s.type.startsWith('plugin:') ? pluginFormSchema(meta.withSchema) : meta?.withSchema} copy={copy} testId="step-input" />}
    {s.output !== undefined && <ValueBox label="Output" value={s.output} schema={meta?.outputSchema} copy={copy} testId="step-output" />}
  </>
}
/** TES-774: the attempts of a retried step that failed before the last one, and when the next one starts. */
function Attempts({ s }: { s: StepRun }) {
  return (
    <div className="space-y-1" data-testid="step-attempts">
      <p className="text-xs font-medium text-muted-foreground">Attempts</p>
      <ol className="space-y-1 text-xs">
        {(s.retries ?? []).map((a) => (
          <li key={a.attempt} className="flex min-w-0 items-start gap-2 rounded-md border bg-muted/30 px-2 py-1.5">
            <X className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-label="Failed" />
            <span className="shrink-0 tabular-nums">Attempt {a.attempt}</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{a.error ? <><code className="font-mono">{a.error.code}</code> {a.error.message}</> : 'Failed'}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{a.startedAt ? clock(a.startedAt) : ''}{a.durationMs !== null ? ` · ${durationLabel(a.durationMs)}` : ''}</span>
          </li>
        ))}
        {s.retry && (
          <li className="flex items-start gap-2 rounded-md border border-dashed px-2 py-1.5 text-muted-foreground">
            <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>Attempt {s.retry.next - 1} failed; attempt {s.retry.next} of {s.retry.of} starts <TimeAgo date={s.retry.at} /> ({fullDate(s.retry.at)}).</span>
          </li>
        )}
      </ol>
    </div>
  )
}

/** TES-774: an explanation of a condition (if, filter, the trigger filter): each check, its result and the values it read. */
export interface ConditionExplanation { expr: string; result: boolean; checks: { expr: string; result: unknown; values: { expr: string; value: unknown }[] }[]; truncated?: boolean }
const isExplanation = (v: unknown): v is ConditionExplanation => !!v && typeof v === 'object' && Array.isArray((v as ConditionExplanation).checks) && typeof (v as ConditionExplanation).expr === 'string'
const shown = (v: unknown) => (v === undefined ? 'null' : typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v) ?? 'null')

function CheckResult({ result }: { result: unknown }) {
  if (result === true) return <span className="inline-flex shrink-0 items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check className="size-3.5" aria-hidden />true</span>
  if (result === false) return <span className="inline-flex shrink-0 items-center gap-1 text-destructive"><X className="size-3.5" aria-hidden />false</span>
  const error = !!result && typeof result === 'object' && 'error' in result
  return <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground" title={error ? String((result as { error: unknown }).error) : 'Not true, so it counts as false'}><MinusCircle className="size-3.5" aria-hidden />{error ? 'error' : shown(result)}</span>
}

export function ConditionWhy({ explain, title }: { explain: ConditionExplanation; title?: string }) {
  return (
    <div className="space-y-1.5" data-testid="condition-why" data-result={String(explain.result)}>
      <p className="text-xs font-medium text-muted-foreground">{title ?? `Why: the condition was ${explain.result ? 'true' : 'false'}`}</p>
      <ul className="space-y-1">
        {explain.checks.map((c, i) => (
          <li key={i} className="rounded-md border bg-muted/30 px-2 py-1.5 text-xs" data-check={String(c.result)}>
            <div className="flex items-start gap-2"><code className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">{c.expr}</code><CheckResult result={c.result} /></div>
            {c.values.length > 0 && (
              <dl className="mt-1 space-y-0.5 border-t pt-1">
                {c.values.map((v, j) => <div key={j} className="flex min-w-0 gap-1.5 font-mono"><dt className="shrink-0 text-muted-foreground">{v.expr}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">= {shown(v.value)}</dd></div>)}
              </dl>
            )}
          </li>
        ))}
      </ul>
      {explain.truncated && <p className="text-xs text-muted-foreground">Only the first 20 checks are shown.</p>}
    </div>
  )
}

/** TES-774: the why of a waitFor step: what it waited for, and the event that woke it or why none did. */
interface WaitWhy { result: 'matched' | 'timed_out' | 'waiting' | 'no_sample' | 'filter_false'; message?: string; waitedFor?: { type: string; filter: string | null; timeout?: string }; explain?: unknown; misses?: { count: number } | null }
const WAIT_RESULT: Record<WaitWhy['result'], string> = { matched: 'An event matched', timed_out: 'Timed out', waiting: 'Waiting', no_sample: 'No sample event', filter_false: 'The filter turned the sample down' }
function WaitForWhy({ why }: { why: WaitWhy }) {
  return (
    <div className="space-y-1.5" data-testid="wait-why" data-result={why.result}>
      <p className="text-xs font-medium text-muted-foreground">Why: {WAIT_RESULT[why.result] ?? why.result}</p>
      {why.message && <p className="text-sm [overflow-wrap:anywhere]">{why.message}</p>}
      {why.waitedFor && <p className="text-xs text-muted-foreground">Waited for <code className="font-mono text-foreground">{why.waitedFor.type}</code>{why.waitedFor.filter ? <> where <code className="font-mono text-foreground [overflow-wrap:anywhere]">{why.waitedFor.filter}</code></> : null}{why.waitedFor.timeout ? <>, at most <span className="font-mono">{why.waitedFor.timeout}</span></> : null}.</p>}
      {isExplanation(why.explain) && <ConditionWhy explain={why.explain} title={why.result === 'matched' ? 'The filter on the event that matched' : 'The filter on the sample event'} />}
    </div>
  )
}

/** The why of a step's output: a condition's checks (if, filter), the cases a switch value was compared with, a wait's outcome. */
function StepWhy({ output }: { output: unknown }) {
  if (!output || typeof output !== 'object') return null
  const o = output as { explain?: unknown; case?: unknown; cases?: unknown; value?: unknown; why?: unknown }
  if (o.why && typeof o.why === 'object' && typeof (o.why as WaitWhy).result === 'string') return <WaitForWhy why={o.why as WaitWhy} />
  if (isExplanation(o.explain)) return <ConditionWhy explain={o.explain} />
  if (o.case === null && Array.isArray(o.cases)) return (
    <p className="text-xs text-muted-foreground" data-testid="switch-why">No case matched, so <span className="font-mono">default</span> ran: the value <code className="font-mono text-foreground">{shown(o.value)}</code> was compared with {o.cases.length ? o.cases.map((c, i) => <span key={i}>{i ? ', ' : ''}<code className="font-mono text-foreground">{shown(String(c))}</code></span>) : 'no cases'}.</p>
  )
  return null
}

/** The trigger filter's explanation on a run that did not start (dry runs). */
export const runWhy = (run: Run): ConditionExplanation | null => (isExplanation(run.error?.explain) ? run.error.explain : null)

/** Cancel an open run; retry an ended one from the start, the failed step or any step. A retry is a new run (onNewRun).
 *  TES-774: a dry run is tested again instead (the saved draft, with the same document or trigger data). */
export function RunActions({ pid, run, onNewRun }: { pid: string; run: Run; onNewRun: (id: string) => void }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<'cancel' | 'retry' | null>(null)
  const act = async (label: 'cancel' | 'retry', fn: () => Promise<Run>) => {
    setBusy(label)
    try {
      const r = await fn()
      qc.invalidateQueries({ queryKey: autoKeys.all(pid) })
      if (r.id !== run.id) { toast.success(r.dryRun ? 'Tested again' : 'Run started', { description: `Run ${r.id}` }); onNewRun(r.id) } else toast.success(label === 'cancel' ? 'Run cancelled' : 'Done')
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const failed = retryableStep(run)
  if (run.dryRun) {
    if (isActive(run.status)) return null
    // TES-774: the same test again: its trigger data, the steps it performed and, when it ran them, the AI steps on the model.
    const again = () => automationsApi(pid).dryRunSaved(run.automationId, { ...(run.trigger.documentId ? { documentId: run.trigger.documentId } : { sample: run.scope ?? undefined }),
      ...(run.perform?.length ? { perform: run.perform } : {}), ...(run.ai ? { ai: true } : {}) })
    return <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act('retry', again)} title={run.ai ? 'Test the saved draft again with the same trigger data, its AI steps on the model' : 'Test the saved draft again with the same trigger data'} data-testid="test-again">{busy === 'retry' ? <Loader2 className="animate-spin" /> : <FlaskConical />}Test again</Button>
  }
  if (isActive(run.status)) {
    return <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act('cancel', () => automationsApi(pid).cancel(run.id))} data-testid="cancel-run">{busy === 'cancel' ? <Loader2 className="animate-spin" /> : <Ban />}Cancel run</Button>
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="sm" variant="outline" disabled={!!busy} data-testid="retry-run">{busy === 'retry' ? <Loader2 className="animate-spin" /> : <RotateCcw />}{run.status === 'succeeded' ? 'Run again' : 'Retry the run'}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem onSelect={() => act('retry', () => automationsApi(pid).retry(run.id))}>From the start</DropdownMenuItem>
        {failed && <DropdownMenuItem onSelect={() => act('retry', () => automationsApi(pid).retry(run.id, failed.stepId))}>From the failed step <span className="ml-auto font-mono text-xs text-muted-foreground">{failed.stepId}</span></DropdownMenuItem>}
        {run.steps.length > 1 && <>
          <DropdownMenuSeparator /><DropdownMenuLabel className="text-xs text-muted-foreground">From a step</DropdownMenuLabel>
          {[...new Set(run.steps.map((s) => s.stepId))].map((id) => <DropdownMenuItem key={id} className="font-mono text-xs" onSelect={() => act('retry', () => automationsApi(pid).retry(run.id, id))}>{id}</DropdownMenuItem>)}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What a waiting run waits for (0.10): an approval task (with a link to it), an event until a time, or a delay. */
export function WaitingNotice({ pid, run, automation }: { pid: string; run: Run; automation?: Automation }) {
  const p = useProject()
  const w = run.waiting!
  const task = useTask(pid, w.kind === 'approval' ? w.taskId : null)
  const triggerTypes = useTriggerTypes(pid)
  const step = automation?.draft.steps.find((s) => s.id === w.stepId)
  const eventType = (step?.with as { event?: { type?: string } } | undefined)?.event?.type
  const eventTitle = eventType ? triggerTypes.data?.find((t) => t.type === eventType)?.title ?? eventType : undefined
  const text = waitingSummary(run, { taskTitle: task.data?.title, eventTitle })
  const Icon = w.kind === 'approval' ? ShieldCheck : w.kind === 'event' ? Radio : Clock
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-md border border-violet-500/30 bg-violet-500/10 p-2.5 text-sm" data-testid="run-waiting" data-kind={w.kind ?? 'delay'}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', TONE_TEXT.violet)} />
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{text}</p>
        <p className="text-xs text-muted-foreground">
          At the step “{automation?.draft?.steps.find((x) => x.id === w.stepId)?.title || automation?.draft?.steps.find((x) => x.id === w.stepId)?.type || w.stepId}”
          {w.kind === 'approval' && task.data?.dueAt ? <> · due {ago(task.data.dueAt)}</> : null}
          {w.kind !== 'event' && w.kind !== 'approval' && w.until ? <> · until {fullDate(w.until)}</> : null}
          {w.event?.filter ? <> · when <span className="[overflow-wrap:anywhere]">{conditionWords(w.event.filter, [])}</span></> : null}
        </p>
        {w.event && <WaitMisses misses={w.event.misses} />}
      </div>
      {w.kind === 'approval' && w.taskId && <Button size="xs" variant="outline" className="bg-background" asChild><Link to={taskTo(p.to, w.taskId)} data-testid="open-task">Open task</Link></Button>}
    </div>
  )
}

/** TES-774: why a wait goes on: the events of its type that its filter turned down, the last one's checks on request. */
function WaitMisses({ misses }: { misses: { count: number; last: { at: string; summary: string | null; explain?: unknown } | null } | null }) {
  const [open, setOpen] = useState(false)
  if (!misses?.count) return <p className="mt-1 text-xs text-muted-foreground" data-testid="wait-misses" data-count="0">No event of this type has arrived since the step started.</p>
  const last = misses.last
  return (
    <div className="mt-1 space-y-1.5 text-xs" data-testid="wait-misses" data-count={misses.count}>
      <p>{plural(misses.count, 'event')} of this type arrived, and the filter turned {misses.count === 1 ? 'it' : 'them'} down.{last ? <> The last one <TimeAgo date={last.at} />{last.summary ? <>: {last.summary}</> : null}.</> : null}</p>
      {last && isExplanation(last.explain) && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild><Button size="xs" variant="outline" className="bg-background"><ChevronRight className={cn('transition-transform', open && 'rotate-90')} />Why the last one did not match</Button></CollapsibleTrigger>
          <CollapsibleContent className="pt-2"><ConditionWhy explain={last.explain} title="The filter on the last event" /></CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

/** TES-774: "Retry from here": asks first (a new run of the active version from that step, earlier outputs kept). */
export async function retryFromStep(pid: string, run: Run, stepId: string, title?: string): Promise<Run | null> {
  const ok = await confirmDialog({
    title: `Retry from “${title || stepId}”?`,
    description: <>A new run starts at this step with the active version. The steps before it keep their outputs from this run and do not run again; this step and the ones after it run for real.</>,
    confirmLabel: 'Retry from here',
  })
  if (!ok) return null
  try {
    const r = await automationsApi(pid).retry(run.id, stepId)
    toast.success('Run started', { description: `Run ${r.id}, from ${stepId}` })
    return r
  } catch (e) { toastError(e); return null }
}

/** The page of one run: /automations/<automation>/runs/<run>, plus a query string (a list's filters, kept for the back link). */
export const runHref = (to: (...segs: string[]) => string, r: Pick<Run, 'id' | 'automationId'>, search = '') => `${to('automations', r.automationId, 'runs', r.id)}${search}`

const STATUSES: RunStatus[] = ['running', 'waiting', 'queued', 'succeeded', 'failed', 'cancelled', 'timed_out']
/**
 * Run history, for one automation (automationId) or the whole project, with status and document filters. The filters,
 * page and sort live in the URL (runs.status, runs.doc, runs.page, …); each row links to the run's page with that query
 * string, so its back link returns to the same list.
 */
export function RunList({ pid, automationId, automations, empty }: { pid: string; automationId: string | null; automations?: Automation[]; empty?: ReactNode }) {
  const p = useProject()
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  const raw = params.get('runs.status')
  const status: RunStatus | 'all' = STATUSES.includes(raw as RunStatus) ? raw as RunStatus : 'all'
  const doc = params.get('runs.doc') ?? ''
  const setFilter = (k: 'status' | 'doc', v: string) => setParams((cur) => { const n = new URLSearchParams(cur); if (v && v !== 'all') n.set(`runs.${k}`, v); else n.delete(`runs.${k}`); return n }, { replace: true })
  // TES-364: server paging (runs.page, runs.pageSize, runs.sort, runs.order in the URL).
  const t = useTableState({ key: 'runs.', defaultSort: 'time', defaultPageSize: 25, resetOn: [status, doc.trim()] })
  const filter = { status: status === 'all' ? undefined : [status], documentId: doc.trim() || undefined, ...t.query }
  const q = useRuns(pid, automationId, filter)
  const title = (id: string) => automations?.find((a) => a.id === id)?.title ?? id
  const columns: Column<Run>[] = [
    { id: 'status', header: 'Status', sortable: true, firstOrder: 'asc', cell: (r) => (
      <span className="flex items-center gap-1.5"><RunStatusBadge status={r.status} />{r.dryRun && <FlaskConical className="size-3.5 text-muted-foreground" aria-label="Dry run" />}
        {r.status === 'waiting' && r.waiting?.kind === 'approval' && <ShieldCheck className="size-3.5 text-violet-600 dark:text-violet-400" aria-label="Waiting for approval" />}</span>) },
    ...(!automationId ? [{ id: 'automation', header: 'Automation', sortable: true, firstOrder: 'asc', className: 'max-w-40 truncate', cell: (r) => <span title={title(r.automationId)}>{title(r.automationId)}</span> } satisfies Column<Run>] : []),
    { id: 'trigger', header: 'Trigger', showFrom: 'md', className: 'max-w-64 truncate text-muted-foreground', cell: (r) => <span title={r.trigger.summary}>{runTriggerWords(r.trigger.summary, p.schema)}</span> },
    { id: 'time', header: 'Started', sortable: true, className: 'whitespace-nowrap text-muted-foreground', cell: (r) => <TimeAgo date={r.startedAt} /> },
    { id: 'duration', header: 'Duration', align: 'right', showFrom: 'sm', className: 'tabular-nums text-muted-foreground', cell: (r) => (isActive(r.status) ? <Loader2 className="ml-auto size-3.5 animate-spin" /> : durationLabel(runDuration(r))) },
  ]
  const filtered = status !== 'all' || !!doc.trim()
  return (
    <div className="space-y-3" data-testid="run-list">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={(v) => setFilter('status', v)}>
          <SelectTrigger size="sm" className="w-40" aria-label="Filter by status"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">All statuses</SelectItem>{STATUSES.map((s) => <SelectItem key={s} value={s}>{RUN_STATUS[s].label}</SelectItem>)}</SelectContent>
        </Select>
        {/* TES-820: a document by its title, not a typed id */}
        <div className="flex min-w-0 items-center gap-1">
          <DocumentPicker value={doc} onChange={(id) => setFilter('doc', id)} label="Filter by document" emptyLabel="Any document" className="w-56" />
          {doc && <Button variant="ghost" size="icon-sm" aria-label="Show runs of every document" onClick={() => setFilter('doc', '')}><X /></Button>}
        </div>
        {q.isFetching && !q.isLoading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Refreshing" />}
      </div>
      <LogList label="Runs" columns={columns} rows={q.data?.runs} total={q.data?.total} rowKey={(r) => r.id} state={t} itemLabel="runs" maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()}
        rowHref={(r) => runHref(p.to, r, search)} rowLabel={(r) => `Open run ${r.id}: ${RUN_STATUS[r.status]?.label}`} rowProps={(r) => ({ 'data-run': r.id })}
        empty={filtered ? <EmptyState icon={History} title="No runs match">Change the filters to see more.</EmptyState>
          : empty ?? <EmptyState icon={History} title="No runs yet">Runs appear here when the trigger fires, when someone runs the automation, or when you test it.</EmptyState>} />
      {q.data?.runs.some((r) => r.status === 'failed') && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><AlertCircle className="size-3.5" />Open a failed run to see the error and retry it from the failed step.</p>}
    </div>
  )
}
