// TES-772: the one view of an AI run's steps, in order: model calls (with their cost and tokens), tool calls (what they
// worked on, the one-line result, reads apart from changes, proposals), calls held for a person, compactions, errors,
// and the runs it delegated to as a tree (each opens to its own steps, loaded when opened). Each step has its time from
// the start of the run and its duration; the foot sums the run up (steps, time, cost, the tree's cost). Used by the run
// page (agent and assistant runs), the automation run page (its AI runs) and the assistant's answers (compact). The
// page that shows it refetches the run while it is active (useRunEvents), so the timeline grows in place.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Bot, ChevronRight, Cpu, Eye, FileDiff, Hand, Minimize2, ShieldAlert, StickyNote, Workflow, Wrench } from 'lucide-react'
import { useOptionalProject, useProject } from '@/lib/project'
import { fmtTokens, fmtUsd } from '@/lib/ai-governance'
import { fullDate } from '@/lib/time'
import { READ_BADGE, aiAgentKeys, aiRunsApi, fmtDuration, isActive, type RunChild, type RunDetail, type RunStepRow } from '@/lib/ai-agents'
import { STEP_STATUS, stepLabel } from '@/components/ai/StepCards'
import { ErrorState } from '@/components/app/common'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { RunStatusBadge } from '../agents/parts'

/** How deep delegated runs open inside the timeline (a delegation tree is at most a few levels). */
const MAX_DEPTH = 3
/** Consecutive reads that went well fold into one line from this many on. */
const FOLD_FROM = 3

export const runPath = (to: (...parts: string[]) => string, id: string) => to('settings', 'ai', 'calls', id)

/** What a step is called in the timeline: a model call, a tool in plain words, a compaction, a note. */
export function stepName(s: Pick<RunStepRow, 'kind' | 'name' | 'taint'>): { label: string; mono: boolean } {
  if (s.kind === 'model') return { label: 'Model call', mono: false }
  if (s.kind === 'compaction') return { label: s.name === 'clear_tool_results' ? 'Cleared old tool results' : 'Summarized earlier rounds', mono: false }
  if (s.kind === 'note') return { label: s.name === 'tainted' ? READ_BADGE[s.taint ?? 'outside'] : s.name === 'step_limit' ? 'Stopped at the step limit' : s.name, mono: false }
  const label = stepLabel({ tool: s.name })
  return { label, mono: label === s.name }
}

const isProposal = (s: RunStepRow) => s.kind === 'proposal' || (s.kind === 'tool' && s.name.startsWith('propose_'))
const isDelegation = (s: RunStepRow) => s.kind === 'tool' && !!s.childRunId
function stepIcon(s: RunStepRow) {
  if (s.kind === 'model') return Cpu
  if (s.kind === 'compaction') return Minimize2
  if (s.kind === 'note') return s.name === 'tainted' && s.taint !== 'team' ? ShieldAlert : StickyNote
  if (s.status === 'held') return Hand
  if (isDelegation(s)) return Workflow
  if (isProposal(s)) return FileDiff
  return s.read ? Eye : Wrench
}
const msOf = (s: { startedAt: string; finishedAt: string | null }) => (s.finishedAt ? Date.parse(s.finishedAt) - Date.parse(s.startedAt) : null)

type Item = { kind: 'step'; step: RunStepRow } | { kind: 'reads'; steps: RunStepRow[] }
function foldReads(steps: RunStepRow[]): Item[] {
  const out: Item[] = []
  let run: RunStepRow[] = []
  const flush = () => { if (run.length >= FOLD_FROM) out.push({ kind: 'reads', steps: run }); else for (const s of run) out.push({ kind: 'step', step: s }); run = [] }
  for (const s of steps) { if (s.kind === 'tool' && s.read && s.status === 'ok' && !s.childRunId) run.push(s); else { flush(); out.push({ kind: 'step', step: s }) } }
  flush()
  return out
}

export interface RunTimelineProps {
  d: RunDetail
  /** Nested in a parent's timeline (a delegated run): 0 for the run of the page. */
  depth?: number
  /** Narrow places (the assistant's answer): smaller rows, no foot. */
  compact?: boolean
  /** Test ids of the list and of each step (the assistant keeps its own). */
  testId?: string
  stepTestId?: string
  /** TES-772: "Revert this step" on a step that wrote documents (the run's page opens its revert dialog). Left out: no button. */
  onRevertStep?: (step: RunStepRow) => void
}

export function RunTimeline({ d, depth = 0, compact = false, testId = 'run-steps', stepTestId = 'run-step', onRevertStep }: RunTimelineProps) {
  // The assistant shows it outside a project too (the instance assistant): then without links to the AI log.
  const p = useOptionalProject()
  const canLog = !!p && (p.can('admin') || p.can('activity:read'))
  const start = Date.parse(d.run.startedAt ?? d.run.createdAt)
  const children = d.children ?? []
  // A delegation shows its run once, under the last step that names it; a run no step names (older runs) is listed at the end.
  const lastStepOf = new Map<string, number>()
  for (const s of d.steps) if (s.childRunId) lastStepOf.set(s.childRunId, s.seq)
  const unnamed = children.filter((c) => !lastStepOf.has(c.id))
  const childOf = (s: RunStepRow) => (s.childRunId && lastStepOf.get(s.childRunId) === s.seq ? children.find((c) => c.id === s.childRunId) ?? null : null)
  const row = (s: RunStepRow) => (
    <StepRow key={s.seq} s={s} start={start} compact={compact} testId={stepTestId} logTo={canLog && p && s.callId ? runPath(p.to, s.callId) : null}
      onRevert={onRevertStep && !isActive(d.run.status) && s.wrote && (s.reverted ?? 0) < s.wrote ? () => onRevertStep(s) : undefined}>
      {(() => { const c = childOf(s); return c ? <ChildRun c={c} depth={depth + 1} /> : null })()}
    </StepRow>
  )
  return (
    <div className="min-w-0" data-testid={depth === 0 ? 'run-timeline' : 'run-timeline-nested'} data-depth={depth}>
      {d.steps.length === 0
        ? <p className="px-1 py-2 text-sm text-muted-foreground" role="status">{isActive(d.run.status) ? 'No step yet: the run is about to start.' : 'This run has no steps.'}</p>
        : (
          <ol className={cn('relative min-w-0', compact ? 'space-y-1' : 'space-y-0.5')} aria-label="Run steps" data-testid={testId}>
            {foldReads(d.steps).map((it) => it.kind === 'step' ? row(it.step)
              : <ReadGroup key={`g${it.steps[0].seq}`} steps={it.steps} compact={compact}>{it.steps.map(row)}</ReadGroup>)}
          </ol>
        )}
      {unnamed.length > 0 && (
        <ul className="mt-2 space-y-1" aria-label="Delegated runs">{unnamed.map((c) => <li key={c.id}><ChildRun c={c} depth={depth + 1} /></li>)}</ul>
      )}
      {!compact && <Totals d={d} />}
    </div>
  )
}

function StepRow({ s, start, compact, testId, logTo, onRevert, children }: { s: RunStepRow; start: number; compact: boolean; testId: string; logTo: string | null; onRevert?: () => void; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const Icon = stepIcon(s)
  const st = STEP_STATUS[s.status] ?? STEP_STATUS.ok
  const name = stepName(s)
  const ms = msOf(s)
  const at = Date.parse(s.startedAt) - start
  const note = s.status === 'error' || s.status === 'held' || s.status === 'skipped' ? s.error : null
  const line = s.status === 'error' ? (s.summary && s.summary !== s.error ? s.summary : null) : s.summary
  const detail = !!(s.argsSummary || s.resultChars !== null || s.tokens || (s.error && s.status !== 'error'))
  const detailId = `run-step-${s.runId}-${s.seq}-detail`
  return (
    <li id={`run-step-${s.runId}-${s.seq}`} className="group/step relative flex min-w-0 gap-2.5 scroll-mt-20" data-testid={testId} data-kind={s.kind} data-status={s.status} data-name={s.name} data-seq={s.seq} data-read={s.read || undefined}>
      <span className="relative flex w-6 shrink-0 flex-col items-center" aria-hidden>
        <span className={cn('z-[1] mt-1 flex size-6 items-center justify-center rounded-md border bg-background',
          s.kind === 'model' ? 'text-violet-700 dark:text-violet-300' : s.status === 'error' ? 'border-red-500/40 text-red-700 dark:text-red-400' : s.status === 'held' ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
          <Icon className="size-3.5" />
        </span>
        <span className="absolute top-7 bottom-0 w-px bg-border group-last/step:hidden" />
      </span>
      <div className={cn('min-w-0 flex-1', compact ? 'pb-1' : 'pb-2.5')}>
        <div className="flex min-w-0 items-start gap-2">
          <button type="button" className="flex min-w-0 flex-1 items-baseline gap-x-2 rounded-sm pt-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default"
            onClick={() => detail && setOpen(!open)} disabled={!detail} aria-expanded={detail ? open : undefined} aria-controls={detail ? detailId : undefined}>
            <ChevronRight className={cn('size-3 shrink-0 self-center text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90', !detail && 'invisible')} aria-hidden />
            <span className={cn('shrink-0 text-sm font-medium', name.mono && 'font-mono text-[13px]', compact && 'text-xs')}>{name.label}</span>
            {s.kind === 'model' && s.name && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{s.name}</span>}
            {s.kind !== 'model' && s.target && <span className="min-w-0 truncate text-xs text-muted-foreground" title={s.targetId ?? s.target} data-testid="run-step-target">{s.target}</span>}
          </button>
          <span className={cn('inline-flex shrink-0 items-center gap-1 pt-1 text-xs', st.cls)} title={st.label}>
            <st.icon className={cn('size-3', s.status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden />
            <span className={s.status === 'ok' ? 'sr-only' : undefined}>{st.label}</span>
          </span>
        </div>
        {line && <p className="ml-5 text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="run-step-summary">{line}</p>}
        {note && <p className={cn('ml-5 text-xs [overflow-wrap:anywhere]', s.status === 'error' ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground')} data-testid="run-step-error">{s.status === 'held' && s.error?.startsWith('approval ') ? 'Waits for a person to decide in All tasks' : note}</p>}
        <p className="ml-5 flex flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground tabular-nums">
          <span title={fullDate(s.startedAt)}>+{fmtDuration(Math.max(0, at))}</span>
          {ms !== null ? <span>{fmtDuration(ms)}</span> : s.status === 'running' ? <span>working…</span> : null}
          {typeof s.costUsd === 'number' && <span data-testid="run-step-cost">{fmtUsd(s.costUsd)}</span>}
          {logTo && <Link to={logTo} className="underline-offset-4 hover:text-foreground hover:underline" data-testid="run-step-call">AI log entry</Link>}
          {!!s.wrote && !!s.reverted && s.reverted >= s.wrote && <span data-testid="run-step-reverted">Reverted</span>}
          {onRevert && (
            <button type="button" onClick={onRevert} className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="run-step-revert"
              aria-label={`Revert step ${s.seq}: put ${s.wrote === 1 ? 'the document it changed' : `the ${s.wrote} documents it changed`} back`}>Revert this step</button>
          )}
        </p>
        {open && detail && (
          <dl id={detailId} className="mt-1.5 ml-5 grid gap-x-4 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-xs sm:grid-cols-[auto_minmax(0,1fr)]" data-testid="run-step-detail">
            {s.argsSummary && <><dt className="text-muted-foreground">Arguments</dt><dd className="font-mono [overflow-wrap:anywhere]">{s.argsSummary}</dd></>}
            {s.resultChars !== null && <><dt className="text-muted-foreground">Result</dt><dd>{s.resultChars.toLocaleString('en')} characters back</dd></>}
            {s.tokens && <><dt className="text-muted-foreground">Tokens</dt><dd className="tabular-nums">{fmtTokens(s.tokens.in)} in · {fmtTokens(s.tokens.out)} out{s.tokens.cached ? ` · ${fmtTokens(s.tokens.cached)} cached` : ''}</dd></>}
            {s.error && s.status !== 'error' && <><dt className="text-muted-foreground">Note</dt><dd className="font-mono [overflow-wrap:anywhere]">{s.error}</dd></>}
          </dl>
        )}
        {children}
      </div>
    </li>
  )
}

/** Three or more reads in a row: one line that opens to them. */
function ReadGroup({ steps, compact, children }: { steps: RunStepRow[]; compact: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const names = [...new Set(steps.map((s) => stepName(s).label))]
  const ms = steps.reduce((n, s) => n + (msOf(s) ?? 0), 0)
  return (
    <li className="group/step relative flex min-w-0 flex-col" data-testid="run-step-group" data-count={steps.length}>
      <div className="flex min-w-0 gap-2.5">
        <span className="relative flex w-6 shrink-0 flex-col items-center" aria-hidden>
          <span className="z-[1] mt-1 flex size-6 items-center justify-center rounded-md border bg-background text-muted-foreground"><Eye className="size-3.5" /></span>
          {!open && <span className="absolute top-7 bottom-0 w-px bg-border group-last/step:hidden" />}
        </span>
        <button type="button" className={cn('flex min-w-0 flex-1 items-baseline gap-x-2 rounded-sm pt-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50', compact ? 'pb-1' : 'pb-2.5')} aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight className={cn('size-3 shrink-0 self-center text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
          <span className={cn('shrink-0 text-sm font-medium', compact && 'text-xs')}>{steps.length} reads</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{names.join(', ')}</span>
          <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground tabular-nums">{fmtDuration(ms)}</span>
        </button>
      </div>
      {open && <ol className="min-w-0" aria-label={`${steps.length} reads`}>{children}</ol>}
    </li>
  )
}

/** A run this run delegated to: its agent, status and what its tree cost; it opens to its own steps. */
function ChildRun({ c, depth }: { c: RunChild; depth: number }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const canOpen = depth <= MAX_DEPTH
  const q = useQuery({ queryKey: aiAgentKeys.run(p.pid, c.id), queryFn: () => aiRunsApi(p.pid).get(c.id), enabled: open && canOpen, retry: false, staleTime: isActive(c.status) ? 0 : 60_000 })
  return (
    <div className="mt-1.5 min-w-0 rounded-lg border bg-card" data-testid="run-child" data-id={c.id} data-status={c.status}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <Bot className="size-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden />
        <Link to={runPath(p.to, c.id)} className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline">{c.agent?.name ?? 'A deleted agent'}</Link>
        <RunStatusBadge status={c.status} stopped={c.stopped} />
        <span className="text-xs text-muted-foreground tabular-nums">{fmtUsd(c.treeCostUsd)} · {c.steps} step{c.steps === 1 ? '' : 's'} · {c.writes} write{c.writes === 1 ? '' : 's'}</span>
        {canOpen && (
          <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="run-child-toggle">
            <ChevronRight className={cn('size-3 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />{open ? 'Hide its steps' : 'Show its steps'}
          </button>
        )}
      </div>
      {c.error && <p className="border-t px-3 py-1.5 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-400">{c.error.message}</p>}
      {open && (
        <div className="border-t px-3 py-2">
          {q.error ? <ErrorState size="compact" framed={false} title="Its steps could not be loaded" error={q.error} onRetry={() => q.refetch()} />
            : !q.data ? <div className="space-y-1.5" aria-busy="true" aria-label="Loading its steps"><Skeleton className="h-6" /><Skeleton className="h-6 w-2/3" /></div>
            : <RunTimeline d={q.data} depth={depth} compact />}
        </div>
      )}
    </div>
  )
}

/** The foot: steps, time and cost of the run (and of its tree). */
function Totals({ d }: { d: RunDetail }) {
  const r = d.run
  const models = d.steps.filter((s) => s.kind === 'model').length
  const tools = d.steps.filter((s) => s.kind === 'tool').length
  const failed = d.steps.filter((s) => s.status === 'error').length
  const end = r.finishedAt ? Date.parse(r.finishedAt) : null
  const took = end !== null && r.startedAt ? end - Date.parse(r.startedAt) : null
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2.5 text-xs text-muted-foreground tabular-nums" data-testid="run-timeline-total">
      <span className="font-medium text-foreground">Total</span>
      <span>{models} model call{models === 1 ? '' : 's'}</span>
      <span>{tools} tool call{tools === 1 ? '' : 's'}</span>
      {failed > 0 && <span className="text-red-700 dark:text-red-400">{failed} failed</span>}
      {took !== null && <span>{fmtDuration(took)}{r.activeMs ? `, ${fmtDuration(r.activeMs)} working` : ''}</span>}
      <span>{fmtUsd(r.costUsd)}</span>
      {d.tree && (d.children?.length ?? 0) > 0 && <span>{fmtUsd(d.tree.treeCostUsd)} with its delegated runs</span>}
    </p>
  )
}

/** A loading timeline (a few rows), for a card that fetches the run itself. */
export function RunTimelineSkeleton() {
  return <div className="space-y-2" aria-busy="true" aria-label="Loading the run"><Skeleton className="h-7" /><Skeleton className="h-7 w-5/6" /><Skeleton className="h-7 w-2/3" /></div>
}
