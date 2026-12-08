// TES-551 (M2): one AI run on its own page, Settings › AI › Activity › <run> (settings/ai/activity/<id>, TES-626): the task and its
// input, the agent's answer (Markdown; images are never loaded), the steps in order (model and tool calls, held calls,
// proposals, with the AI log entry of each model call), the calls that wait for a person (they are decided in Tasks),
// the documents it wrote, and its cost, tokens and budget. Cancel stops an active run; Revert undoes its writes after a
// dry run shows the plan (restore, delete, conflict, needs confirmation, skipped). The page follows an active run.
// TES-551 (M5): thumbs up / down on the run's answer (AnswerFeedback); project admins turn a background run of a custom
// agent into an eval case (the Evals of its agent's page, settings/ai/agents/<slug>?fromRun=<run>).
// TES-551 (M6): a run another agent delegated to links its parent; a run that delegated lists its delegated runs, what
// the whole tree cost, and opens the runs list filtered to the tree. A parent waiting for its delegated run says so.
import { useEffect, useState, type ReactNode } from 'react'
import { feedbackApi } from '@/lib/ai-memory'
import { Link, useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bot, ChevronRight, CircleAlert, CircleCheck, CircleX, CornerLeftUp, Cpu, FileDiff, FilePen, FilePlus2, FlaskConical, Hand, History, Loader2, Minimize2, OctagonX, SearchX, SkipForward, StickyNote, Undo2, Workflow, Wrench,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { fmtUsd, fmtTokens } from '@/lib/ai-governance'
import { fmtFull, displayTz } from '@/lib/analytics-filters'
import { aiActivityList } from '@/lib/detail-pages'
import { docPath } from '@/lib/links'
import { fullDate, DATE_LOCALE } from '@/lib/time'
import {
  HOLD_REASON, RUN_TRIGGER_LABEL, aiAgentKeys, aiRunsApi, fmtDuration, isActive, starterLabel, useRunEvents,
  type RevertPlan, type RunApprovalRow, type RunChild, type RunDetail, type RunStepRow, type RunWriteRow,
} from '@/lib/ai-agents'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { CodeBlock, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, FactList, FactRow, IdRow } from '@/components/app/detail-page'
import { confirmDialog } from '@/components/app/confirm'
import { AssistantMarkdown } from '@/components/assistant/AssistantMarkdown'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { RunStatusBadge } from './parts'
import { AnswerFeedback, type FeedbackValue } from '../AnswerFeedback'
import { useMemberNames } from './RunsView'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { ApprovalBadge } from '@/components/agent/ApprovalQueue'

export function RunPage({ id, activityPath }: { id: string; activityPath: string }) {
  const p = useProject()
  const { search } = useLocation()
  const listTo = aiActivityList(activityPath, search, 'runs')
  const back = <BackLink to={listTo} testId="run-back">Runs</BackLink>
  const q = useQuery({ queryKey: aiAgentKeys.run(p.pid, id), queryFn: () => aiRunsApi(p.pid).get(id), retry: false })
  // TES-551: an active run's progress arrives over SSE (GET …/runs/:id/events); each change refetches the page once.
  useRunEvents(p.pid, q.data && isActive(q.data.run.status) ? [id] : [], () => { void q.refetch() })
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="run-page" missing={missing} icon={SearchX} title="Run not found" heading="AI run" backTo={listTo} backLabel="Back to the runs" error={q.error} onRetry={() => q.refetch()}>
        No run of this project has this ID, or it is not yours: people see the runs they started, project admins every run.
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the run" testId="run-page" cards={3} />
  return <RunBody d={q.data} back={back} activityPath={activityPath} />
}

function RunBody({ d, back, activityPath }: { d: RunDetail; back: ReactNode; activityPath: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const members = useMemberNames()
  const r = d.run
  const [revert, setRevert] = useState(false)
  const active = isActive(r.status)
  const canLog = p.can('admin') || p.can('activity:read')
  const refresh = () => { void qc.invalidateQueries({ queryKey: aiAgentKeys.runs(p.pid) }) }
  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this run?', description: 'It stops before its next step. What it wrote so far stays; revert it afterwards if you need to.', confirmLabel: 'Cancel run', destructive: true }))) return
    try { await aiRunsApi(p.pid).cancel(r.id); toast.success('Run cancelled'); refresh() } catch (e) { toastError(e) }
  }
  const pending = (d.approvals ?? []).filter((a) => a.status === 'pending')
  // TES-551 (M6): a run whose delegated runs wrote reverts them too.
  // TES-730: Revert needs something to undo: the run's own writes, a delegated run's, or runs below those (their
  // counts are not in this response, so a deeper tree keeps the button).
  const kids = d.children ?? []
  const deeper = !!d.tree && d.tree.depth === 0 && d.tree.runs > kids.length + 1
  const canRevert = r.background && !r.dryRun && !active && ((d.writes?.length ?? 0) > 0 || kids.some((c) => c.writes > 0) || deeper) && p.can('content:write')
  const answer = r.result?.answer?.trim()
  const took = r.finishedAt && r.startedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null
  // Your earlier rating of this run (GET …/ai/feedback?run=<id>), then what you click.
  const [rated, setRated] = useState<FeedbackValue | null>(null)
  useEffect(() => {
    let gone = false
    feedbackApi(p.pid).mineForRun(r.id).then((x) => { const f = x.feedback[0]; if (!gone && f) setRated((cur) => cur ?? { rating: f.rating, comment: f.comment }) }).catch(() => {})
    return () => { gone = true }
  }, [p.pid, r.id])
  const toEval = p.can('admin') && r.background && r.agent?.kind === 'custom' && !active
  const runTo = (id: string) => p.to('settings', 'ai', 'activity', id)
  const children = d.children ?? []
  const waitsFor = r.status === 'waiting' && r.waiting?.kind === 'child_run' ? children.find((c) => c.id === r.waiting!.id) ?? null : null
  const inTree = !!r.parentRunId || children.length > 0
  const treeTo = d.tree ? `${aiActivityList(activityPath, '', 'runs')}&tree=${encodeURIComponent(d.tree.rootRunId)}` : null
  return (
    <div className="@container space-y-6" data-testid="run-page" data-state="ready" data-id={r.id} data-status={r.status}>
      <DetailHeader back={back}
        leading={<span className="flex size-10 items-center justify-center rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300" aria-hidden><Bot className="size-5" /></span>}
        title={<>{r.agent?.name ?? 'A deleted agent'} <span className="font-normal text-muted-foreground">run</span></>}
        badges={<>
          <RunStatusBadge status={r.status} />
          {r.dryRun && <Badge variant="outline" className="font-normal">Dry run</Badge>}
          {r.tainted && <Badge variant="outline" className="border-amber-500/40 font-normal text-amber-700 dark:text-amber-400" title="It read untrusted input (a form submission, a fetched page); sending data out now waits for a person">Read untrusted input</Badge>}
          {!r.background && <Badge variant="secondary" className="font-normal">Assistant turn</Badge>}
        </>}
        subtitle={<>{RUN_TRIGGER_LABEL[r.trigger] ?? r.trigger} · {starterLabel(r.starter, members)} · <TimeAgo date={r.createdAt} title={`${fmtFull(r.createdAt)} (${displayTz()})`} /></>}
        actions={<>
          {r.agent?.kind === 'custom' && <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'ai', 'agents', r.agent.slug)}>Open agent</Link></Button>}
          {toEval && <Button variant="outline" size="sm" asChild><Link to={`${p.to('settings', 'ai', 'agents', r.agent!.slug)}?fromRun=${encodeURIComponent(r.id)}`} data-testid="run-to-eval"><FlaskConical />Turn into an eval case</Link></Button>}
          {active && r.background && <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={cancel} data-testid="run-cancel"><OctagonX />Cancel run</Button>}
          {canRevert && <Button variant="outline" size="sm" onClick={() => setRevert(true)} data-testid="run-revert"><Undo2 />Revert</Button>}
        </>} />

      {r.error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/5 px-4 py-3 text-sm" role="alert" data-testid="run-error">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden />
          <div className="min-w-0 space-y-0.5"><p className="font-medium [overflow-wrap:anywhere]">{r.error.message}</p><p className="font-mono text-xs text-muted-foreground">{r.error.code}</p>{r.error.hint && <p className="text-muted-foreground">{r.error.hint}</p>}</div>
        </div>
      )}
      {r.status === 'waiting' && r.waiting?.kind === 'child_run' && (
        <div className="flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center" role="status" data-testid="run-waiting-child">
          <Workflow className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1"><span className="font-medium">Waiting for {waitsFor?.agent ? `the ${waitsFor.agent.name} agent` : 'another agent'}.</span> It handed that agent a task and goes on with its report.</p>
          <Button size="sm" variant="outline" asChild><Link to={runTo(r.waiting.id)} data-testid="run-open-child">Open its run</Link></Button>
        </div>
      )}
      {pending.length > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm sm:flex-row sm:items-center" role="status" data-testid="run-waiting">
          <Hand className="size-4 shrink-0 text-amber-600" aria-hidden />
          <p className="min-w-0 flex-1"><span className="font-medium">Waiting for a person.</span> {pending.length === 1 ? <>The call <code className="font-mono text-xs">{pending[0].tool}</code> needs an approval in Tasks.</> : <>{pending.length} calls need an approval in Tasks.</>} The run goes on once it is decided.</p>
          <Button size="sm" asChild><Link to={`${p.to('tasks')}?tab=agents`} data-testid="run-open-tasks">Open Tasks</Link></Button>
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <SectionCard title="Task" description={r.background ? 'What it was asked to do.' : 'The assistant turn this run answered.'}>
            <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="run-task">{r.task || <span className="text-muted-foreground">No task text</span>}</p>
            {r.input !== null && r.input !== undefined && (
              <div className="mt-4 space-y-1.5"><h3 className="text-xs font-medium text-muted-foreground">Input (read as data, never as instructions)</h3><CodeBlock code={JSON.stringify(r.input, null, 2)} lang="json" wrap /></div>
            )}
          </SectionCard>

          <SectionCard title="Answer" description="The agent's report." actions={r.result?.model ? <span className="font-mono text-xs text-muted-foreground">{r.result.model}</span> : undefined}
            footer={answer && !active ? <><span className="mr-auto text-xs text-muted-foreground">Was this answer helpful?</span><AnswerFeedback pid={p.pid} target={{ runId: r.id }} value={rated} onChange={setRated} /></> : undefined}>
            {answer ? <div data-testid="run-answer"><AssistantMarkdown text={answer} pid={p.pid} ds={r.dataset ?? p.ds} citations={[]} /></div>
              : active ? <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" aria-hidden />It is still working.</p>
              : <p className="text-sm text-muted-foreground">No answer.</p>}
            {(r.result?.proposals?.length ?? 0) > 0 && <p className="mt-3 text-xs text-muted-foreground">{r.result!.proposals!.length} proposal{r.result!.proposals!.length === 1 ? '' : 's'} wait{r.result!.proposals!.length === 1 ? 's' : ''} in <Link className="underline underline-offset-4" to={`${p.to('tasks')}?tab=agents`}>Tasks</Link>.</p>}
          </SectionCard>

          <SectionCard title={<>Steps <span className="font-normal text-muted-foreground tabular-nums">{d.steps.length}</span></>} description="Every model call and tool call, in order. Saved as they happen, so a run resumes where it stopped." bodyClassName="px-0 py-0 sm:px-0">
            {d.steps.length === 0 ? <EmptyState size="compact" title={active ? 'No step yet' : 'No steps'} /> : (
              <ol className="divide-y" data-testid="run-steps">{d.steps.map((s) => <StepRow key={s.seq} s={s} logTo={canLog && s.callId ? p.to('settings', 'ai', 'activity', s.callId) : null} />)}</ol>
            )}
          </SectionCard>

          {children.length > 0 && (
            <SectionCard title={<>Delegated runs <span className="font-normal text-muted-foreground tabular-nums">{children.length}</span></>} description="Tasks this run handed to other agents. Each works in its own run, within this run's access and budget."
              actions={treeTo ? <Button variant="ghost" size="sm" asChild><Link to={treeTo} data-testid="run-tree-link"><Workflow />Whole tree</Link></Button> : undefined} bodyClassName="px-0 py-0 sm:px-0">
              <ul className="divide-y" data-testid="run-children">{children.map((c) => <ChildRow key={c.id} c={c} to={runTo(c.id)} />)}</ul>
            </SectionCard>
          )}

          {r.background && (
            <SectionCard title={<>Calls held for a person <span className="font-normal text-muted-foreground tabular-nums">{d.approvals?.length ?? 0}</span></>} description="Calls its autonomy or the fixed floor held. Each is decided once, in Tasks, for exactly these arguments." bodyClassName="px-0 py-0 sm:px-0">
              {!d.approvals?.length ? <EmptyState size="compact" title="None: nothing had to wait" /> : (
                <ul className="divide-y" data-testid="run-approvals">{d.approvals.map((a) => <ApprovalRow key={a.id} a={a} members={members} />)}</ul>
              )}
            </SectionCard>
          )}

          {r.background && (
            <SectionCard title={<>Documents it wrote <span className="font-normal text-muted-foreground tabular-nums">{d.writes?.length ?? 0}</span></>} description="Each with the state before its first write, which Revert brings back." bodyClassName="px-0 py-0 sm:px-0">
              {!d.writes?.length ? <EmptyState size="compact" title={r.dryRun ? 'A dry run writes nothing' : 'Nothing written'} /> : (
                <ul className="divide-y" data-testid="run-writes">{d.writes.map((w) => <WriteRow key={`${w.dataset}/${w.documentId}`} w={w} />)}</ul>
              )}
            </SectionCard>
          )}
        </div>

        <aside className="min-w-0 space-y-4 lg:sticky lg:top-4" aria-label="Run facts">
          <FactList label="Run" testId="run-facts" ids={<><IdRow label="Run id" value={r.id} />{r.automationRunId && <IdRow label="Automation" value={r.automationRunId} />}</>}>
            {r.parentRunId && (
              <FactRow label="Delegated by">
                <Link to={runTo(r.parentRunId)} className="inline-flex items-center gap-1 underline-offset-4 hover:underline" data-testid="run-parent"><CornerLeftUp className="size-3.5" aria-hidden />The run that handed it this task</Link>
                <span className="block text-xs text-muted-foreground">Level {r.depth ?? 1} of a delegation tree</span>
              </FactRow>
            )}
            {inTree && d.tree && <FactRow label="Tree">{fmtUsd(d.tree.treeCostUsd)} <span className="text-xs text-muted-foreground">with the runs below it</span>{treeTo && <Link to={treeTo} className="block text-xs underline-offset-4 hover:underline">{d.tree.runs} runs in the tree</Link>}</FactRow>}
            <FactRow label="Cost">{fmtUsd(r.costUsd)}{r.budgetUsd !== null && <span className="block text-xs text-muted-foreground">of {fmtUsd(r.budgetUsd)} reserved for it</span>}{active && r.reservedUsd > 0 && <span className="block text-xs text-muted-foreground">{fmtUsd(r.reservedUsd)} held now</span>}</FactRow>
            <FactRow label="Tokens">{fmtTokens(r.tokensIn)} in · {fmtTokens(r.tokensOut)} out{r.tokensCached > 0 && <span className="block text-xs text-muted-foreground">{fmtTokens(r.tokensCached)} cached</span>}</FactRow>
            <FactRow label="Work">{r.steps} step{r.steps === 1 ? '' : 's'} · {r.toolCalls} tool call{r.toolCalls === 1 ? '' : 's'} · {r.writes} write{r.writes === 1 ? '' : 's'}</FactRow>
            {r.dataset && <FactRow label="Dataset" mono>{r.dataset}</FactRow>}
            <FactRow label="Started"><TimeAgo date={r.startedAt ?? r.createdAt} /></FactRow>
            {r.finishedAt && <FactRow label="Finished"><TimeAgo date={r.finishedAt} />{took !== null && <span className="block text-xs text-muted-foreground">took {fmtDuration(took)}{r.activeMs ? `, ${fmtDuration(r.activeMs)} working` : ''}</span>}</FactRow>}
            {r.attempts > 1 && <FactRow label="Picked up">{r.attempts} times <span className="block text-xs text-muted-foreground">It resumed after waiting or after a restart</span></FactRow>}
          </FactList>
        </aside>
      </div>
      {revert && <RevertDialog runId={r.id} onClose={() => setRevert(false)} />}
    </div>
  )
}

const STEP_ICON = { model: Cpu, tool: Wrench, approval: Hand, proposal: FileDiff, compaction: Minimize2, note: StickyNote }
const STEP_STATUS: Record<RunStepRow['status'], { label: string; cls: string; icon: typeof CircleCheck }> = {
  running: { label: 'Running', cls: 'text-sky-700 dark:text-sky-300', icon: Loader2 },
  ok: { label: 'Done', cls: 'text-emerald-700 dark:text-emerald-400', icon: CircleCheck },
  error: { label: 'Failed', cls: 'text-red-700 dark:text-red-400', icon: CircleX },
  skipped: { label: 'Skipped', cls: 'text-muted-foreground', icon: SkipForward },
  held: { label: 'Held for a person', cls: 'text-amber-700 dark:text-amber-400', icon: Hand },
}
const KIND_LABEL = { model: 'Model call', tool: 'Tool call', approval: 'Approval', proposal: 'Proposal', compaction: 'Context compacted', note: 'Note' }

function StepRow({ s, logTo }: { s: RunStepRow; logTo: string | null }) {
  const Icon = STEP_ICON[s.kind] ?? Wrench
  const st = STEP_STATUS[s.status] ?? STEP_STATUS.ok
  const ms = s.finishedAt ? new Date(s.finishedAt).getTime() - new Date(s.startedAt).getTime() : null
  return (
    <li className="flex min-w-0 gap-3 px-4 py-3 sm:px-5" data-testid="run-step" data-kind={s.kind} data-status={s.status} data-name={s.name}>
      <span className="flex w-6 shrink-0 flex-col items-center gap-1 pt-0.5">
        <span className={cn('flex size-6 items-center justify-center rounded-md border bg-background', s.kind === 'model' ? 'text-violet-700 dark:text-violet-300' : 'text-muted-foreground')} aria-hidden><Icon className="size-3.5" /></span>
        <span className="text-[10px] text-muted-foreground tabular-nums">{s.seq}</span>
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-xs text-muted-foreground">{KIND_LABEL[s.kind] ?? s.kind}</span>
          <code className="min-w-0 font-mono text-sm font-medium [overflow-wrap:anywhere]">{s.name}</code>
          <span className={cn('inline-flex items-center gap-1 text-xs', st.cls)}><st.icon className={cn('size-3', s.status === 'running' && 'animate-spin motion-reduce:animate-none')} aria-hidden />{st.label}</span>
        </div>
        {s.argsSummary && <p className="line-clamp-2 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]" title={s.argsSummary}>{s.argsSummary}</p>}
        {s.error && <p className={cn('text-xs [overflow-wrap:anywhere]', s.status === 'held' || s.status === 'skipped' ? 'text-muted-foreground' : 'text-red-700 dark:text-red-400')}>{s.error}</p>}
        <p className="flex flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground tabular-nums">
          <span title={fullDate(s.startedAt)}>{new Date(s.startedAt).toLocaleTimeString(DATE_LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          {ms !== null && <span>{fmtDuration(ms)}</span>}
          {s.resultChars !== null && <span>{s.resultChars.toLocaleString('en')} characters back</span>}
          {logTo && <Link to={logTo} className="underline-offset-4 hover:text-foreground hover:underline" data-testid="run-step-call">AI log entry</Link>}
        </p>
      </div>
    </li>
  )
}


function ChildRow({ c, to }: { c: RunChild; to: string }) {
  return (
    <li data-testid="run-child" data-id={c.id} data-status={c.status}>
      <Link to={to} className="flex min-w-0 items-center gap-3 px-4 py-2.5 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none sm:px-5">
        <Bot className="size-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{c.agent?.name ?? 'A deleted agent'}</span>
          <span className="block text-xs text-muted-foreground tabular-nums">{fmtUsd(c.treeCostUsd)} · {c.writes} write{c.writes === 1 ? '' : 's'}{c.error ? ` · ${c.error.code}` : ''}</span>
        </div>
        <RunStatusBadge status={c.status} />
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  )
}

function ApprovalRow({ a, members }: { a: RunApprovalRow; members?: Map<string, string> }) {
  const p = useProject()
  return (
    <li className="flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:px-5" data-testid="run-approval" data-status={a.status}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <code className="font-mono text-sm font-medium">{a.tool}</code>
          <ApprovalBadge status={a.status} />
        </div>
        <p className="text-xs text-muted-foreground">{HOLD_REASON[a.reason] ?? a.reason}.</p>
        {a.decidedBy && <p className="text-xs text-muted-foreground">{a.status === 'rejected' ? 'Rejected' : 'Decided'} by {starterLabel(a.decidedBy, members)}{a.decidedAt && <> <TimeAgo date={a.decidedAt} /></>}{a.comment && <>: “{a.comment}”</>}</p>}
        {a.status === 'pending' && <p className="text-xs text-muted-foreground">Expires <TimeAgo date={a.expiresAt} /></p>}
      </div>
      {a.status === 'pending' && <Button size="sm" variant="outline" asChild><Link to={`${p.to('tasks')}?tab=agents`}>Decide in Tasks</Link></Button>}
    </li>
  )
}

function WriteRow({ w }: { w: RunWriteRow }) {
  const p = useProject()
  const Icon = w.created ? FilePlus2 : FilePen
  const id = w.documentId.replace(/^drafts\./, '')
  return (
    <li className="flex min-w-0 items-center gap-3 px-4 py-2.5 sm:px-5" data-testid="run-write" data-doc={w.documentId}>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        {w.type && w.dataset === p.ds ? <Link to={docPath(p.to, w.type, id)} className="block truncate font-mono text-sm hover:underline">{w.documentId}</Link> : <span className="block truncate font-mono text-sm">{w.documentId}</span>}
        <span className="block text-xs text-muted-foreground">{w.type ?? 'Document'} · {w.created ? 'created' : 'changed'}{w.dataset !== p.ds ? ` · ${w.dataset}` : ''}</span>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{w.writes} write{w.writes === 1 ? '' : 's'}</span>
    </li>
  )
}

const ACTION: Record<RevertPlan['documents'][number]['action'], { label: string; tone: Tone; hint: string }> = {
  restore: { label: 'Restore', tone: 'ok', hint: 'Back to how it was before the run.' },
  delete: { label: 'Delete', tone: 'bad', hint: 'The run created it.' },
  conflict: { label: 'Conflict', tone: 'warn', hint: 'Someone changed it after the run; left as it is.' },
  needs_confirm: { label: 'Needs confirmation', tone: 'warn', hint: 'Published: reverted only when you confirm.' },
  skipped: { label: 'Skipped', tone: 'plain', hint: 'Nothing to undo.' },
}

/** Revert: a dry run plans it first; published documents need the confirm box. */
function RevertDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const plan = useQuery({ queryKey: ['ai-run-revert', p.pid, runId, confirm], queryFn: () => aiRunsApi(p.pid).revert(runId, { dryRun: true, confirm }), retry: false, staleTime: 0 })
  const s = plan.data?.summary
  const will = s ? s.restore + s.delete : 0
  const go = async () => {
    setBusy(true)
    try {
      const r = await aiRunsApi(p.pid).revert(runId, { confirm })
      toast.success('Run reverted', { description: `${r.summary.restore} restored, ${r.summary.delete} deleted${r.summary.conflict ? `, ${r.summary.conflict} left because of conflicts` : ''}.` })
      void qc.invalidateQueries({ queryKey: aiAgentKeys.run(p.pid, runId) })
      void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
      onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-xl" data-testid="revert-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History className="size-4" aria-hidden />Revert this run?</DialogTitle>
          <DialogDescription>Undo what the run wrote, through the revision history. This is the plan; nothing changes until you revert.</DialogDescription>
        </DialogHeader>
        {plan.error ? <ErrorState error={plan.error} onRetry={() => plan.refetch()} />
          : !plan.data ? <div className="space-y-2" aria-busy="true" aria-label="Planning the revert"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
          : (
            <div className="space-y-3">
              {(plan.data.runs?.length ?? 0) > 1 && <p className="text-sm text-muted-foreground" data-testid="revert-tree">It also undoes what the {plan.data.runs!.length - 1} run{plan.data.runs!.length === 2 ? '' : 's'} it delegated to wrote.</p>}
              <div className="flex flex-wrap gap-1.5" data-testid="revert-summary">
                {(['restore', 'delete', 'conflict', 'needs_confirm', 'skipped'] as const).map((k) => {
                  const n = k === 'needs_confirm' ? s!.needsConfirm : s![k]
                  return n ? <ToneBadge key={k} tone={ACTION[k].tone} className="font-normal" data-action={k}>{ACTION[k].label} {n}</ToneBadge> : null
                })}
              </div>
              <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border" data-testid="revert-plan">
                {plan.data.documents.map((x) => (
                  <li key={`${x.dataset}/${x.documentId}`} className="flex min-w-0 items-start gap-3 px-3 py-2" data-action={x.action}>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-xs">{x.documentId}</span>
                      <span className="block text-xs text-muted-foreground">{x.type ?? 'Document'} · {x.reason ?? ACTION[x.action].hint}</span>
                    </div>
                    <ToneBadge tone={ACTION[x.action].tone} className="shrink-0 font-normal">{ACTION[x.action].label}</ToneBadge>
                  </li>
                ))}
              </ul>
              {(s!.needsConfirm > 0 || confirm) && (
                <div className="flex items-start gap-2.5 rounded-lg border px-3 py-2.5">
                  <Checkbox id="revert-confirm" checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} className="mt-0.5" data-testid="revert-confirm" />
                  <Label htmlFor="revert-confirm" className="block space-y-0.5 font-normal"><span className="block text-sm font-medium">Also published documents</span><span className="block text-xs text-muted-foreground">The run published them: reverting changes the live website.</span></Label>
                </div>
              )}
            </div>
          )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={go} disabled={busy || !plan.data || will === 0} data-testid="revert-go">{busy ? <Loader2 className="animate-spin" /> : <Undo2 />}{will ? `Revert ${will} document${will === 1 ? '' : 's'}` : 'Nothing to revert'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
