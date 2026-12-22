// TES-551 (M2): one AI run on its own page, Settings › AI › Calls › <run> (settings/ai/calls/<id>): the task and its
// input, the agent's answer (Markdown; images are never loaded), the steps in order (model and tool calls, held calls,
// proposals, with the AI log entry of each model call), the calls that wait for a person (they are decided in Tasks),
// the documents it wrote, and its cost, tokens and budget. Cancel stops an active run; Revert undoes its writes after a
// dry run shows the plan (restore, delete, conflict, needs confirmation, skipped). The page follows an active run.
// TES-551 (M5): thumbs up / down on the run's answer (AnswerFeedback); project admins turn a background run of a custom
// agent into an eval case (the Evals of its agent's page, settings/ai/agents/<slug>?fromRun=<run>; TES-551: your own
// assistant turn into a case of the assistant, settings/ai/agents?fromRun=<run>).
// TES-551 (M6): a run another agent delegated to links its parent; a run that delegated lists its delegated runs, what
// the whole tree cost, and opens the runs list filtered to the tree. A parent waiting for its delegated run says so.
// TES-772: the report at the top (what changed, what waits, what failed; while it works, its live facts with the
// controls: Open Tasks, the delegated run it waits for, Cancel), and the steps as the shared RunTimeline (the runs it
// delegated to open inside it as a tree).
// TES-772: "Revert this step" on a timeline step that wrote (the same plan-first dialog, for that step only); Replay
// runs it again as a new linked run with another model or other instructions (a dry run by default), and the page
// lists its replays; a replay names the run it replays.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { feedbackApi } from '@/lib/ai-memory'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bot, CornerLeftUp, FilePen, FilePlus2, FlaskConical, Hand, HandHelping, History, ListTodo, Loader2, MessageSquare, MoreHorizontal, Repeat, SearchX, Undo2, Workflow,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { fmtUsd, fmtTokens } from '@/lib/ai-governance'
import { fmtFull, displayTz } from '@/lib/analytics-filters'
import { aiActivityList } from '@/lib/detail-pages'
import { docPath } from '@/lib/links'
import {
  READ_BADGE, holdReason, readBadgeHint, REPLAY_MODE_HINT, REPLAY_MODE_LABEL, RUN_TRIGGER_LABEL, aiAgentKeys, aiRunsApi, fmtDuration, isActive, starterLabel, useRunEvents,
  type ReplayMode, type RevertPlan, type RunApprovalRow, type RunDetail, type RunHandover, type RunWriteRow,
} from '@/lib/ai-agents'
import { stepLabel } from '@/components/ai/StepCards'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { CodeBlock, EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, FactList, FactRow, IdRow } from '@/components/app/detail-page'
import { confirmDialog } from '@/components/app/confirm'
import { AssistantMarkdown } from '@/components/assistant/AssistantMarkdown'
import { ContinueInChatButton } from '@/components/assistant/ContinueInChat' // TES-770
import { RunTimeline } from '@/components/ai/runs/RunTimeline' // TES-772
import { RunReportCard, useOwnRun } from '@/components/ai/runs/RunReport' // TES-772
import { openAssistant } from '@/lib/assistant' // TES-839
import { toastError } from '@/lib/toast'
import { RunStatusBadge } from './parts'
import { AnswerFeedback, type FeedbackValue } from '../AnswerFeedback'
import { useMemberNames } from './RunsView'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { ApprovalBadge, CallArgs } from '@/components/agent/ApprovalQueue'
import { CallPreview, EffectBadges, callHeadline } from '@/components/agent/CallPreview'
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

export function RunPage({ id, listPath }: { id: string; listPath: string }) {
  const p = useProject()
  const { search } = useLocation()
  const listTo = aiActivityList(listPath, search, 'runs')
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
  return <RunBody d={q.data} back={back} listPath={listPath} />
}

function RunBody({ d, back, listPath }: { d: RunDetail; back: ReactNode; listPath: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const members = useMemberNames()
  const r = d.run
  const [revert, setRevert] = useState<false | { step?: number }>(false)
  const [replay, setReplay] = useState(false)
  const active = isActive(r.status)
  const navigate = useNavigate()
  const [continuing, setContinuing] = useState(false)
  const refresh = () => { void qc.invalidateQueries({ queryKey: aiAgentKeys.runs(p.pid) }) }
  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this run?', description: 'It stops before its next step. What it wrote so far stays; revert it afterwards if you need to.', confirmLabel: 'Cancel run', destructive: true }))) return
    try { await aiRunsApi(p.pid).cancel(r.id); toast.success('Run cancelled'); refresh() } catch (e) { toastError(e) }
  }
  // TES-844: pause and resume act at once (both are undone by the other); take over ends the run, so it asks first.
  const pause = async () => {
    try { const x = await aiRunsApi(p.pid).pause(r.id); toast.success(x.status === 'running' ? 'It pauses after the step it is on' : 'Run paused'); refresh() } catch (e) { toastError(e) }
  }
  const resume = async () => {
    try { await aiRunsApi(p.pid).resume(r.id); toast.success('Run resumed'); refresh() } catch (e) { toastError(e) }
  }
  // TES-932: a new run goes on with this one: open it.
  const goOn = async () => {
    setContinuing(true)
    try { const x = await aiRunsApi(p.pid).continueRun(r.id); toast.success('The run goes on'); refresh(); navigate(runTo(x.id)) } catch (e) { toastError(e) } finally { setContinuing(false) }
  }
  const takeOver = async () => {
    if (!(await confirmDialog({ title: 'Take over this run?', confirmLabel: 'Take over',
      description: 'The run ends, and you go on by hand. The drafts it wrote stay as drafts, its proposals stay in All tasks, and the page lists the steps it had not done yet. The calls it held for approval end with it.' }))) return
    try { await aiRunsApi(p.pid).takeOver(r.id); toast.success('The run is yours now', { description: 'Its drafts and next steps are on this page.' }); refresh() } catch (e) { toastError(e) }
  }

  // TES-551 (M6): a run whose delegated runs wrote reverts them too.
  // TES-730: Revert needs something to undo: the run's own writes, a delegated run's, or runs below those (their
  // counts are not in this response, so a deeper tree keeps the button).
  const kids = d.children ?? []
  const deeper = !!d.tree && d.tree.depth === 0 && d.tree.runs > kids.length + 1
  const canRevert = r.background && !r.dryRun && !active && ((d.writes?.length ?? 0) > 0 || kids.some((c) => c.writes > 0) || deeper) && p.can('content:write')
  const stepRevert = r.background && !r.dryRun && p.can('content:write') ? (s: { seq: number }) => setRevert({ step: s.seq }) : undefined
  const answer = r.result?.answer?.trim()
  const ownRun = useOwnRun(r.starter) // TES-839
  // TES-844: who may act on an active run: its starter or a project admin (the server checks again); taking over needs content:write.
  const controlled = active && r.background && (ownRun || p.can('admin'))
  // TES-772: a finished run of a custom agent replays (its starter or a project admin; the server checks again).
  const canReplay = r.background && !active && r.agent?.kind === 'custom' && (ownRun || p.can('admin')) && p.can('content:read')
  const took = r.finishedAt && r.startedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : null
  // Your earlier rating of this run (GET …/ai/feedback?run=<id>), then what you click.
  const [rated, setRated] = useState<FeedbackValue | null>(null)
  useEffect(() => {
    let gone = false
    feedbackApi(p.pid).mineForRun(r.id).then((x) => { const f = x.feedback[0]; if (!gone && f) setRated((cur) => cur ?? { rating: f.rating, comment: f.comment }) }).catch(() => {})
    return () => { gone = true }
  }, [p.pid, r.id])
  // A custom agent's run, or (TES-551) your own assistant turn: a draft eval case on its agent's Evals.
  const assistantTurn = !r.background && r.agent?.kind === 'assistant' && ownRun && p.moduleOn('agents')
  const toEval = p.can('admin') && !active && ((r.background && r.agent?.kind === 'custom') || assistantTurn)
  const evalTo = assistantTurn ? `${p.to('settings', 'ai', 'agents')}?fromRun=${encodeURIComponent(r.id)}` : r.agent ? `${p.to('settings', 'ai', 'agents', r.agent.slug)}?fromRun=${encodeURIComponent(r.id)}` : ''
  const runTo = (id: string) => p.to('settings', 'ai', 'calls', id)
  const children = d.children ?? []
  const inTree = !!r.parentRunId || children.length > 0
  const treeTo = d.tree ? `${aiActivityList(listPath, '', 'runs')}&tree=${encodeURIComponent(d.tree.rootRunId)}` : null
  return (
    <div className="@container space-y-6" data-testid="run-page" data-state="ready" data-id={r.id} data-status={r.status}>
      <DetailHeader back={back}
        title={<>{r.agent?.name ?? 'A deleted agent'} <span className="font-normal text-muted-foreground">run</span></>}
        badges={<>
          <RunStatusBadge status={r.status} waiting={r.waiting} stopped={r.stopped} />
          {r.dryRun && <Badge variant="outline" className="font-normal">Dry run</Badge>}
          {/* TES-935: text from outside is a warning; the team's own private content is only a fact. */}
          {r.taintSource?.level === 'team' ? <Badge variant="outline" className="font-normal" title={readBadgeHint(r.taintSource)} data-testid="run-read" data-level="team">{READ_BADGE.team}</Badge>
            : (r.taintSource || r.tainted) && <ToneBadge tone="warn" className="font-normal" title={r.taintSource ? readBadgeHint(r.taintSource) : undefined} data-testid="run-read" data-level="outside">{READ_BADGE.outside}</ToneBadge>}
          {!r.background && <Badge variant="secondary" className="font-normal">Assistant turn</Badge>}
        </>}
        subtitle={<>{RUN_TRIGGER_LABEL[r.trigger] ?? r.trigger} · {starterLabel(r.starter, members)} · <TimeAgo date={r.createdAt} title={`${fmtFull(r.createdAt)} (${displayTz()})`} /></>}
        actions={<>
          {r.background && <ContinueInChatButton run={{ kind: 'agent', id: r.id, label: `${r.agent?.name ?? 'A deleted agent'} run` }} />}
          {canReplay && <Button variant="outline" size="sm" onClick={() => setReplay(true)} data-testid="run-replay"><Repeat />Replay</Button>}
          {canRevert && <Button variant="outline" size="sm" onClick={() => setRevert({})} data-testid="run-revert"><Undo2 />Revert</Button>}
          {/* TES-853: a background run's header has up to five actions; the ones that lead elsewhere go in ⋯ so the header
              keeps one row at 1280 px. An assistant turn has only "Turn into an eval case", which stays a button. */}
          {r.background && (r.agent?.kind === 'custom' || toEval) ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="More actions" data-testid="run-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {r.agent?.kind === 'custom' && <DropdownMenuItem asChild><Link to={p.to('settings', 'ai', 'agents', r.agent.slug)} data-testid="run-open-agent"><Bot />Open agent</Link></DropdownMenuItem>}
                {toEval && <DropdownMenuItem asChild><Link to={evalTo} data-testid="run-to-eval"><FlaskConical />Turn into an eval case</Link></DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : toEval && <Button variant="outline" size="sm" asChild><Link to={evalTo} data-testid="run-to-eval"><FlaskConical />Turn into an eval case</Link></Button>}
        </>} />

      {/* TES-772: the report first: how it ended, what changed, what waits, what failed; while it works, its live facts and controls. */}
      <RunReportCard d={d} onContinue={d.canContinue && (ownRun || p.can('admin')) ? goOn : undefined} continuing={continuing} onCancel={active && r.background ? cancel : undefined}
        onPause={controlled ? pause : undefined} onResume={controlled ? resume : undefined} onTakeOver={controlled && p.can('content:write') ? takeOver : undefined} />
      {r.result?.handover && <HandoverCard h={r.result.handover} />}

      {/* TES-844: a run taken over ends with ai_run_taken_over; the Taken over card above says it, not an error box; TES-932: nor one stopped at a limit. */}
      {r.error && r.error.code !== 'ai_run_taken_over' && !r.stopped && (
        r.error.code === 'llm_not_configured' ? (
          // TES-772: a plain sentence and the next step instead of the server's message.
          <Notice tone="bad" title="The agent could not start: no AI model is set up for this project." data-testid="run-error" data-code={r.error.code}
            actions={p.can('admin') && <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'ai')} data-testid="run-error-settings">Open Settings › AI</Link></Button>}>
            {p.can('admin') ? 'Pick a model in Settings › AI, then replay the run.' : 'Ask a project admin to pick a model in Settings › AI.'}
          </Notice>
        ) : (
          <Notice tone="bad" title={r.error.message} data-testid="run-error" data-code={r.error.code}><p className="font-mono text-xs">{r.error.code}</p>{r.error.hint && <p>{r.error.hint}</p>}</Notice>
        )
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
              : active && r.status === 'waiting' && r.waiting?.kind === 'paused' ? <p className="text-sm text-muted-foreground" role="status">Paused: it answers after someone resumes it.</p>
              : active ? <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" aria-hidden />It is still working.</p>
              : !r.background && r.threadId
                // TES-839: an assistant turn answers in its conversation; the run keeps only the link to it.
                ? <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><p className="mr-auto text-sm text-muted-foreground">The answer is in the conversation{ownRun ? '' : ' of the person who asked'}.</p>
                    {ownRun && <Button variant="outline" size="sm" onClick={() => openAssistant({ conversationId: r.threadId })} data-testid="run-open-chat"><MessageSquare />Open the conversation</Button>}</div>
                : <p className="text-sm text-muted-foreground">{r.stopped ? 'It stopped before it wrote an answer.' : r.status === 'cancelled' ? 'It was cancelled before it wrote an answer.' : 'No answer.'}</p>}
            {(r.result?.proposals?.length ?? 0) > 0 && <p className="mt-3 text-xs text-muted-foreground">{r.result!.proposals!.length} proposal{r.result!.proposals!.length === 1 ? '' : 's'} wait{r.result!.proposals!.length === 1 ? 's' : ''} in <Link className="underline underline-offset-4" to={tasksTo(p.to, 'review')}>All tasks</Link>.</p>}
          </SectionCard>

          <SectionCard title="Timeline" description={<>Every model call and tool call in order, with its time and cost{children.length ? ', and the runs it delegated to' : ''}.{active ? ' It grows while the run works.' : ''}</>}
            actions={treeTo && inTree ? <Button variant="ghost" size="sm" asChild><Link to={treeTo} data-testid="run-tree-link"><Workflow />Whole tree</Link></Button> : undefined}>
            <RunTimeline d={d} onRevertStep={stepRevert} />
          </SectionCard>

          {(d.replays?.length ?? 0) > 0 && (
            <SectionCard title={<>Replays <span className="font-normal text-muted-foreground tabular-nums">{d.replays!.length}</span></>} description="The same task run again with another model or other instructions." bodyClassName="px-0 py-0 sm:px-0">
              <ul className="divide-y" data-testid="run-replays">
                {d.replays!.map((x) => (
                  <li key={x.id} className="flex min-w-0 items-center gap-3 px-4 py-3 sm:px-5" data-testid="run-replay-row" data-id={x.id}>
                    <div className="min-w-0 flex-1">
                      <Link to={runTo(x.id)} className="block truncate text-sm font-medium hover:underline">{replayLabel(x.origin)}</Link>
                      <span className="block truncate text-xs text-muted-foreground">{x.report?.line ?? ''}</span>
                    </div>
                    <RunStatusBadge status={x.status} stopped={x.stopped} />
                    <span className="shrink-0 text-xs text-muted-foreground"><TimeAgo date={x.createdAt} /></span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}

          {r.background && (
            <SectionCard title={<>Calls held for a person <span className="font-normal text-muted-foreground tabular-nums">{d.approvals?.length ?? 0}</span></>} description="Calls it may not make alone. Each is decided once, in All tasks, for exactly these arguments." bodyClassName="px-0 py-0 sm:px-0">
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
            {r.replayOf && (
              <FactRow label="Replay of">
                <Link to={runTo(r.replayOf)} className="inline-flex items-center gap-1 underline-offset-4 hover:underline" data-testid="run-replay-of"><Repeat className="size-3.5" aria-hidden />The original run</Link>
                <span className="block text-xs text-muted-foreground">{replayLabel(r.origin)}</span>
              </FactRow>
            )}
            {r.continues && <FactRow label="Continues"><Link to={runTo(r.continues)} className="inline-flex items-center gap-1 underline-offset-4 hover:underline" data-testid="run-continues"><CornerLeftUp className="size-3.5" aria-hidden />The run that stopped at a limit</Link></FactRow>}
            {inTree && d.tree && <FactRow label="Tree">{fmtUsd(d.tree.treeCostUsd)} <span className="text-xs text-muted-foreground">with the runs below it</span>{treeTo && <Link to={treeTo} className="block text-xs underline-offset-4 hover:underline">{d.tree.runs} runs in the tree</Link>}</FactRow>}
            {/* TES-844: the budget is the run's cap; only an active run holds (reserves) money, so "held" shows only then. */}
            <FactRow label="Cost"><span data-testid="run-cost">{fmtUsd(r.costUsd)}</span>{r.budgetUsd !== null && r.budgetUsd > 0 && <span className="block text-xs text-muted-foreground" data-testid="run-budget">of its {fmtUsd(r.budgetUsd)} budget</span>}{active && r.reservedUsd > 0 && <span className="block text-xs text-muted-foreground" data-testid="run-held">{fmtUsd(r.reservedUsd)} held while it works</span>}</FactRow>
            <FactRow label="Tokens">{fmtTokens(r.tokensIn)} in · {fmtTokens(r.tokensOut)} out{r.tokensCached > 0 && <span className="block text-xs text-muted-foreground">{fmtTokens(r.tokensCached)} cached</span>}</FactRow>
            <FactRow label="Work">{r.steps} step{r.steps === 1 ? '' : 's'} · {r.toolCalls} tool call{r.toolCalls === 1 ? '' : 's'} · {r.writes} write{r.writes === 1 ? '' : 's'}</FactRow>
            {r.dataset && <FactRow label="Dataset" mono>{r.dataset}</FactRow>}
            <FactRow label="Started"><TimeAgo date={r.startedAt ?? r.createdAt} /></FactRow>
            {r.finishedAt && <FactRow label="Finished"><TimeAgo date={r.finishedAt} />{took !== null && <span className="block text-xs text-muted-foreground">took {fmtDuration(took)}{r.activeMs ? `, ${fmtDuration(r.activeMs)} working` : ''}</span>}</FactRow>}
            {r.attempts > 1 && <FactRow label="Picked up">{r.attempts} times <span className="block text-xs text-muted-foreground">It resumed after waiting or after a restart</span></FactRow>}
          </FactList>
        </aside>
      </div>
      {revert && <RevertDialog runId={r.id} step={revert.step} onClose={() => setRevert(false)} />}
      {replay && <ReplayDialog runId={r.id} onClose={() => setReplay(false)} />}
    </div>
  )
}

function ApprovalRow({ a, members }: { a: RunApprovalRow; members?: Map<string, string> }) {
  const p = useProject()
  return (
    <li className="flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:px-5" data-testid="run-approval" data-status={a.status}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 text-sm font-medium break-words" data-testid="approval-headline">{a.reason === 'escalation' ? 'Asked a person a question' : callHeadline(a.preview, a.tool)}</span>
          {a.preview && <EffectBadges preview={a.preview} />}
          <ApprovalBadge status={a.status} />
        </div>
        <p className="text-xs text-muted-foreground">{holdReason(a.reason, a.because)}.</p>
        {a.preview && <CallPreview preview={a.preview} to={p.to} dataset={p.ds} />}
        {a.decidedBy && <p className="text-xs text-muted-foreground">{a.status === 'rejected' ? 'Rejected' : 'Decided'} by {starterLabel(a.decidedBy, members)}{a.decidedAt && <> <TimeAgo date={a.decidedAt} /></>}{a.comment && <>: “{a.comment}”</>}</p>}
        {a.status === 'pending' && <p className="text-xs text-muted-foreground">Expires <TimeAgo date={a.expiresAt} /></p>}
        <CallArgs label="The whole call" values={[a.args]} />
      </div>
      {a.status === 'pending' && <Button size="sm" variant="outline" asChild><Link to={tasksTo(p.to, 'review')}>Decide in All tasks</Link></Button>}
    </li>
  )
}

/**
 * TES-844: a run a person took over: what is now theirs. The drafts it wrote (still drafts), its proposals that wait in
 * Tasks, and the steps it had not done: the calls it held for approval (they ended with the run) and the calls it planned
 * next, each with its arguments, to do by hand.
 */
function HandoverCard({ h }: { h: RunHandover }) {
  const p = useProject()
  const empty = !h.drafts.length && !h.proposals.length && !h.next.length
  return (
    <div data-testid="run-handover">
    <SectionCard title={<span className="inline-flex items-center gap-2"><HandHelping className="size-4 text-muted-foreground" aria-hidden />Left to finish by hand</span>}
      description={<>{h.byName} took the run over <TimeAgo date={h.at} />. {empty ? 'It had left nothing to finish.' : 'What it wrote and what it had not done yet.'}</>}
      bodyClassName={empty ? undefined : 'px-0 py-0 sm:px-0'}>
      {!empty && (
        <div className="grid min-w-0 divide-y md:grid-cols-3 md:divide-x md:divide-y-0">
          <HandoverPart title="Drafts it wrote" empty="None" count={h.drafts.length} testId="run-handover-drafts">
            {h.drafts.map((d) => {
              const id = d.documentId.replace(/^drafts\./, '')
              return (
                <li key={`${d.dataset}/${d.documentId}`} className="flex min-w-0 items-center gap-1.5 text-xs">
                  <FilePen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  {d.type && d.dataset === p.ds ? <Link to={docPath(p.to, d.type, id)} className="min-w-0 truncate font-mono underline-offset-4 hover:underline">{id}</Link> : <span className="min-w-0 truncate font-mono">{id}</span>}
                  {d.type && <span className="shrink-0 text-muted-foreground">{d.type}</span>}
                </li>
              )
            })}
          </HandoverPart>
          <HandoverPart title="Proposals in All tasks" empty="None" count={h.proposals.length} testId="run-handover-proposals">
            {h.proposals.map((x) => (
              <li key={x.id} className="flex min-w-0 items-center gap-1.5 text-xs">
                <Hand className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <Link to={tasksTo(p.to, 'review')} className="min-w-0 truncate underline-offset-4 hover:underline" title={x.summary}>{x.summary || x.documentId}</Link>
              </li>
            ))}
          </HandoverPart>
          <HandoverPart title="Next steps it had planned" empty="None" count={h.next.length} testId="run-handover-next">
            {h.next.map((n, i) => (
              <li key={`${n.tool}-${i}`} className="min-w-0 text-xs" data-why={n.why}>
                <span className="flex min-w-0 items-center gap-1.5"><ListTodo className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 truncate font-medium">{stepLabel({ tool: n.tool })}</span>
                  <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal">{n.why === 'held' ? 'was held for approval' : 'not started'}</Badge></span>
                {n.summary && <span className="block truncate pl-5 font-mono text-muted-foreground" title={n.summary}>{n.summary}</span>}
              </li>
            ))}
          </HandoverPart>
        </div>
      )}
    </SectionCard>
    </div>
  )
}

function HandoverPart({ title, empty, count, testId, children }: { title: string; empty: string; count: number; testId: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5 px-4 py-3 sm:px-5" data-testid={testId} data-count={count}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}{count > 0 && <span className="ml-1 tabular-nums">{count}</span>}</h3>
      {count > 0 ? <ul className="min-w-0 space-y-1.5">{children}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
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
function RevertDialog({ runId, step, onClose }: { runId: string; /** TES-772: only this step */ step?: number; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const plan = useQuery({ queryKey: ['ai-run-revert', p.pid, runId, step ?? null, confirm], queryFn: () => aiRunsApi(p.pid).revert(runId, { dryRun: true, confirm, ...(step ? { step } : {}) }), retry: false, staleTime: 0 })
  const s = plan.data?.summary
  const will = s ? s.restore + s.delete : 0
  const go = async () => {
    setBusy(true)
    try {
      const r = await aiRunsApi(p.pid).revert(runId, { confirm, ...(step ? { step } : {}) })
      toast.success(step ? `Step ${step} reverted` : 'Run reverted', { description: `${r.summary.restore} restored, ${r.summary.delete} deleted${r.summary.conflict ? `, ${r.summary.conflict} left because of conflicts` : ''}.` })
      void qc.invalidateQueries({ queryKey: aiAgentKeys.run(p.pid, runId) })
      void qc.invalidateQueries({ queryKey: ['docs', p.pid] })
      onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-xl" data-testid="revert-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History className="size-4" aria-hidden />{step ? `Revert step ${step}?` : 'Revert this run?'}</DialogTitle>
          <DialogDescription>{step ? 'Put the documents this step changed back to how they were before it. A document changed again since is left as it is.' : 'Undo what the run wrote, through the revision history.'} This is the plan; nothing changes until you revert.</DialogDescription>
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

/** TES-772: how a replay differs from its run, in a few words. */
function replayLabel(o: RunDetail['run']['origin']): string {
  if (!o || o.kind !== 'replay') return 'Replay'
  const bits = [REPLAY_MODE_LABEL[o.mode] ?? o.mode]
  if (o.model) bits.push(o.model.model)
  if (typeof o.instructions === 'string') bits.push('other instructions')
  return `Replay · ${bits.join(' · ')}`
}

/**
 * TES-772: replay a run: the same agent, task and documents as a new run linked to it, with another model or other
 * instructions (for this run only). A dry run by default.
 */
function ReplayDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const opts = useQuery({ queryKey: ['ai-run-replay', p.pid, runId], queryFn: () => aiRunsApi(p.pid).replayOptions(runId), retry: false, staleTime: 0 })
  const [mode, setMode] = useState<ReplayMode>('dry_run')
  const [model, setModel] = useState('')
  const [instructions, setInstructions] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The focus goes to Start replay once the choices are in (a dry run is the safe default), not to Cancel.
  const start = useRef<HTMLButtonElement>(null)
  const ready = !!opts.data
  useEffect(() => { if (ready) start.current?.focus() }, [ready])
  const own = opts.data?.instructions ?? ''
  const text = instructions ?? own
  const changed = instructions !== null && instructions !== own
  const go = async () => {
    setBusy(true)
    try {
      const run = await aiRunsApi(p.pid).replay(runId, { mode, ...(model ? { model } : {}), ...(changed ? { instructions: text } : {}) })
      void qc.invalidateQueries({ queryKey: aiAgentKeys.runs(p.pid) })
      toast.success('Replay started', { description: REPLAY_MODE_HINT[mode] })
      onClose()
      navigate(p.to('settings', 'ai', 'calls', run.id))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="sm:max-w-xl" data-testid="replay-dialog">
        <DialogHeader>
          <DialogTitle>Replay this run</DialogTitle>
          <DialogDescription>The same task as a new run, to compare another model or other instructions. The agent keeps its own settings.</DialogDescription>
        </DialogHeader>
        {opts.error ? <ErrorState error={opts.error} onRetry={() => opts.refetch()} />
          : !opts.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading the choices"><Skeleton className="h-16" /><Skeleton className="h-9" /><Skeleton className="h-24" /></div>
          : (
            <form id="replay-form" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void go() }}>
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">How it works</legend>
                <RadioGroup value={mode} onValueChange={(v) => setMode(v as ReplayMode)} className="grid gap-1.5" data-testid="replay-mode">
                  {opts.data.modes.map((m) => (
                    <label key={m} htmlFor={`replay-${m}`} className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 has-[[data-state=checked]]:border-primary/50">
                      <RadioGroupItem value={m} id={`replay-${m}`} className="mt-0.5" />
                      <span className="space-y-0.5"><span className="block text-sm font-medium">{REPLAY_MODE_LABEL[m]}</span><span className="block text-xs text-muted-foreground">{REPLAY_MODE_HINT[m]}</span></span>
                    </label>
                  ))}
                </RadioGroup>
              </fieldset>
              <div className="grid gap-1.5">
                <Label htmlFor="replay-model">Model</Label>
                <Select value={model || '__same'} onValueChange={(v) => setModel(v === '__same' ? '' : v)}>
                  <SelectTrigger id="replay-model" className="w-full" data-testid="replay-model"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="__same">The agent's model{opts.data.run.model ? ` (${opts.data.run.model})` : ''}</SelectItem>
                    {opts.data.models.map((m) => <SelectItem key={m.key} value={m.key}>{m.model} <span className="text-muted-foreground">· {m.provider}</span></SelectItem>)}
                  </SelectContent>
                </Select>
                {opts.data.models.length === 0 && <p className="text-xs text-muted-foreground">No other model is set up for this project.</p>}
              </div>
              <div className="grid gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="replay-instructions">Instructions for this replay</Label>
                  {changed && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setInstructions(null)}>Use the agent's own</Button>}
                </div>
                <Textarea id="replay-instructions" value={text} onChange={(e) => setInstructions(e.target.value)} rows={6} maxLength={8000} className="max-h-64 font-mono text-xs" data-testid="replay-instructions" />
                <p className="text-xs text-muted-foreground">{changed ? 'Only this replay uses them. Nothing is saved to the agent.' : 'The agent\'s instructions now. Change them to try other ones.'}</p>
              </div>
            </form>
          )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button ref={start} type="submit" form="replay-form" disabled={busy || !opts.data} data-testid="replay-go">{busy ? <Loader2 className="animate-spin" /> : <Repeat />}Start replay</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
