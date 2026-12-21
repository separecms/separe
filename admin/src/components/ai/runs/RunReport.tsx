// TES-772: the short report of an AI run at the top of its page, from the server (GET …/ai/runs/:id report; no model
// call): how it ended in one line, then what it changed (the documents, linked), what waits for you (proposals and held
// calls, decided in Tasks › AI proposals and listed in the Inbox's Needs you; delegated runs still working) and what failed (a click on a failed step scrolls to it in the
// timeline; a call the assistant held in a chat links back to that conversation, TES-839). While the run works, the live bar beside it says what it is doing, for how long and at what cost, and
// holds its controls (open Needs you, open the delegated run it waits for, pause, resume, take over, cancel) in one place.
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Ban, CircleCheck, CircleDashed, CirclePause, CirclePlay, CircleX, FilePen, FilePlus2, Hand, HandHelping, Loader2, MoreHorizontal, OctagonMinus, OctagonX, SlidersHorizontal, Workflow, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { openAssistant } from '@/lib/assistant'
import { docPath } from '@/lib/links'
import { fmtUsd } from '@/lib/ai-governance'
import { fmtDuration, type ReportOutcome, type RunDetail } from '@/lib/ai-agents'
import { TONE_TEXT } from '@/lib/tone'
import { stepLabel } from '@/components/ai/StepCards'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { runPath } from './RunTimeline'
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

// The tones of lib/tone.ts: the icon in the tone's text colour, the card in its border and a light fill.
export const OUTCOME: Record<ReportOutcome, { title: string; icon: LucideIcon; cls: string; box: string }> = {
  working: { title: 'Working', icon: Loader2, cls: TONE_TEXT.info, box: 'border-sky-500/30 bg-sky-500/5' },
  done: { title: 'Done', icon: CircleCheck, cls: TONE_TEXT.ok, box: 'border-emerald-500/30 bg-emerald-500/5' },
  review: { title: 'Done: it waits for you', icon: Hand, cls: TONE_TEXT.warn, box: 'border-amber-500/40 bg-amber-500/5' },
  failed: { title: 'Failed', icon: CircleX, cls: TONE_TEXT.bad, box: 'border-destructive/40 bg-destructive/5' },
  nothing: { title: 'Done: nothing changed', icon: CircleDashed, cls: TONE_TEXT.muted, box: '' },
  // TES-932: it hit a limit before the work was done, or a person ended it: neither is "Done".
  stopped: { title: 'Stopped before it finished', icon: OctagonMinus, cls: TONE_TEXT.warn, box: 'border-amber-500/40 bg-amber-500/5' },
  cancelled: { title: 'Cancelled', icon: Ban, cls: TONE_TEXT.muted, box: '' },
}

/** The report's heading: for a run that waits, what waits ("2 proposals wait for your review"), not only that it does. */
function reportTitle(report: NonNullable<RunDetail['report']>): string {
  if (report.outcome !== 'review') return (OUTCOME[report.outcome] ?? OUTCOME.nothing).title
  const { drafts = 0, proposals, approvals } = report.waiting
  if (drafts && !proposals && !approvals) return `${drafts} ${drafts === 1 ? 'draft waits' : 'drafts wait'} for your review`
  if (drafts) { const n = drafts + proposals + approvals; return `${n} items wait for your decision` }
  if (proposals && !approvals) return `${proposals} ${proposals === 1 ? 'proposal waits' : 'proposals wait'} for your review`
  if (approvals && !proposals) return `${approvals} ${approvals === 1 ? 'call waits' : 'calls wait'} for your approval`
  const n = proposals + approvals
  return n ? `${n} ${n === 1 ? 'item waits' : 'items wait'} for your decision` : OUTCOME.review.title
}

/** The report line with its outcome icon (the agent page's recent runs). */
export function ReportLine({ outcome, line, className }: { outcome: ReportOutcome; line: string; className?: string }) {
  const o = OUTCOME[outcome] ?? OUTCOME.nothing
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)} data-testid="run-report-line" data-outcome={outcome}>
      <o.icon className={cn('size-3.5 shrink-0', o.cls, outcome === 'working' && 'animate-spin motion-reduce:animate-none')} aria-label={o.title} />
      <span className="min-w-0 truncate">{line}</span>
    </span>
  )
}

/** TES-839: whether the viewer started the run (an assistant turn's conversation opens only for its own person). */
export function useOwnRun(starter: string) {
  const { me } = useAuth()
  return !!me && starter === `user:${me.user.id}`
}

/** The controls of an active run (TES-844: pause, resume and take over beside cancel); each is left out when it does not apply. */
export interface RunControls { onContinue?: () => void; /** Continue was pressed */ continuing?: boolean; onCancel?: () => void; onPause?: () => void; onResume?: () => void; onTakeOver?: () => void }

export function RunReportCard({ d, onContinue, continuing, ...controls }: { d: RunDetail } & RunControls) {
  const p = useProject()
  const own = useOwnRun(d.run.starter)
  const report = d.report
  if (!report) return null
  const r = d.run
  // TES-844: a paused run is active but not working: no spinner, its own title.
  const paused = report.outcome === 'working' && r.status === 'waiting' && r.waiting?.kind === 'paused'
  const takenOver = r.status === 'cancelled' && r.error?.code === 'ai_run_taken_over'
  const o = paused ? { title: 'Paused', icon: CirclePause, cls: TONE_TEXT.muted, box: '' }
    : takenOver ? { title: 'Taken over', icon: HandHelping, cls: TONE_TEXT.muted, box: '' } : OUTCOME[report.outcome] ?? OUTCOME.nothing
  const tasks = tasksTo(p.to, 'review') // where a proposal or a held call is decided (All tasks › AI proposals)
  const scrollTo = (seq: string) => {
    const el = document.getElementById(`run-step-${r.id}-${seq}`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    el.querySelector('button')?.focus({ preventScroll: true })
  }
  const anyPart = report.changed.documents + report.changed.applied + report.waiting.items.length + report.failed.items.length > 0
  return (
    <section className={cn('min-w-0 rounded-xl border bg-card', o.box)} aria-labelledby="run-report-title" data-testid="run-report" data-outcome={paused ? 'paused' : takenOver ? 'taken_over' : report.outcome}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
        <o.icon className={cn('mt-0.5 size-5 shrink-0', o.cls, report.outcome === 'working' && !paused && 'animate-spin motion-reduce:animate-none')} aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 id="run-report-title" className="text-sm font-semibold">{paused || takenOver ? o.title : reportTitle(report)}</h2>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-testid="run-report-text">{report.outcome === 'nothing' && report.line === 'Nothing changed' ? 'No document changed, and nothing waits for you.' : r.stopped && r.error ? [r.error.message, ...report.line.split(' · ').slice(1)].join(' · ') : report.line}</p>
        </div>
        {report.outcome === 'working' && <LiveFacts d={d} {...controls} />}
      </div>
      {r.stopped && <StoppedPart d={d} onContinue={onContinue} continuing={continuing} />}
      {anyPart && (
        <div className="grid min-w-0 gap-x-6 gap-y-3 border-t px-4 py-3 sm:px-5 md:grid-cols-3">
          <Part title="Changed" empty={r.dryRun ? 'A dry run saves nothing' : 'Nothing'} testId="run-report-changed" count={report.changed.documents + report.changed.applied}>
            {report.changed.items.map((w) => (
              <li key={`${w.dataset}/${w.documentId}`} className="flex min-w-0 items-center gap-1.5">
                {w.created ? <FilePlus2 className="size-3.5 shrink-0 text-muted-foreground" aria-label="Created" /> : <FilePen className="size-3.5 shrink-0 text-muted-foreground" aria-label="Changed" />}
                {/* The title when the viewer may read the document; the id (monospace) otherwise, and in the tooltip. */}
                {w.type && w.dataset === p.ds
                  ? <Link to={docPath(p.to, w.type, w.documentId)} title={w.documentId} data-testid="run-report-changed-doc" className={cn('min-w-0 truncate text-xs underline-offset-4 hover:underline', !w.title && 'font-mono')}>{w.title || w.documentId}</Link>
                  : <span title={w.documentId} data-testid="run-report-changed-doc" className={cn('min-w-0 truncate text-xs', !w.title && 'font-mono')}>{w.title || w.documentId}{w.dataset !== p.ds && <span className="text-muted-foreground"> in {w.dataset}</span>}</span>}
              </li>
            ))}
            {report.changed.documents > report.changed.items.length && <li className="text-xs text-muted-foreground">and {report.changed.documents - report.changed.items.length} more</li>}
            {report.changed.applied > 0 && <li className="text-xs text-muted-foreground">{report.changed.applied} proposal{report.changed.applied === 1 ? '' : 's'} applied by a person</li>}
          </Part>
          <Part title="Waits for you" empty="Nothing" testId="run-report-waiting" count={report.waiting.items.length}>
            {report.waiting.items.map((w) => (
              <li key={`${w.kind}/${w.id}`} className="flex min-w-0 items-center gap-1.5">
                {w.kind === 'run' ? <Workflow className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Hand className={cn('size-3.5 shrink-0', TONE_TEXT.warn)} aria-hidden />}
                {w.conversationId
                  // TES-839: held on its card in the chat; only the person who asked may open the conversation.
                  ? own
                    ? <button type="button" onClick={() => openAssistant({ conversationId: w.conversationId })} title={w.label} data-testid="run-report-open-chat"
                        className="min-w-0 truncate rounded-sm text-left text-xs underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">Approve in the chat: {w.label}</button>
                    : <span className="min-w-0 truncate text-xs" title={w.label}>Waits in its chat: {w.label}</span>
                  : <Link to={w.kind === 'run' ? runPath(p.to, w.id) : w.kind === 'draft' ? tasksTo(p.to, 'drafts') : tasks} className="min-w-0 truncate text-xs underline-offset-4 hover:underline" title={w.label}>
                      {w.kind === 'proposal' || w.kind === 'draft' ? 'Review: ' : w.kind === 'approval' ? 'Approve: ' : 'Delegated: '}{w.title ? <><span className="font-medium">{w.title}</span><span className="text-muted-foreground">: {w.label}</span></> : w.label}
                    </Link>}
              </li>
            ))}
          </Part>
          <Part title="Failed" empty="Nothing" testId="run-report-failed" count={report.failed.items.length}>
            {report.failed.items.map((f) => (
              <li key={`${f.kind}/${f.id}`} className="min-w-0">
                {f.kind === 'step'
                  ? <button type="button" className="block w-full min-w-0 truncate rounded-sm text-left text-xs underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => scrollTo(f.id)} title={f.error ?? undefined}>
                      {(() => { const label = stepLabel({ tool: f.label }); return <span className={cn(label === f.label && 'font-mono')} title={f.label}>{label}</span> })()}{f.error ? <span className="text-muted-foreground">: {f.error}</span> : null}
                    </button>
                  : <Link to={runPath(p.to, f.id)} className="block min-w-0 truncate text-xs underline-offset-4 hover:underline" title={f.error ?? undefined}>Delegated: {f.label}</Link>}
              </li>
            ))}
          </Part>
        </div>
      )}
      {report.waiting.items.some((w) => w.kind !== 'run' && !w.conversationId) && (
        <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2.5 sm:px-5">
          <span className="mr-auto text-xs text-muted-foreground">They wait in your Inbox, under Needs you.</span>
          <Button size="sm" variant="outline" asChild><Link to={p.to('inbox')} data-testid="run-report-tasks">Open Needs you</Link></Button>
        </div>
      )}
    </section>
  )
}

/**
 * TES-932: a run that stopped at a limit: which one, what the agent said is left, and the way on: Continue (a new run that
 * goes on with it), the run that already does, and the agent's setting behind the limit for who may change it.
 */
function StoppedPart({ d, onContinue, continuing }: { d: RunDetail } & Pick<RunControls, 'onContinue' | 'continuing'>) {
  const p = useProject()
  const r = d.run
  const s = r.stopped!
  const next = d.continuation
  const setting = p.can('admin') && r.background && r.agent?.kind === 'custom' && s.setting ? s.setting : null
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 sm:px-5" data-testid="run-stopped" data-limit={s.limit}>
      <div className="min-w-0 flex-1 basis-72 space-y-1 text-sm [overflow-wrap:anywhere]">
        {s.left && <p data-testid="run-stopped-left"><span className="font-medium">Left to do:</span> {s.left}</p>}
        <p className="text-xs text-muted-foreground">
          {next ? 'Another run goes on with it.' : onContinue ? 'Continue starts a run that goes on from here, with the same task and a fresh allowance. It does not repeat what is done.'
            : r.parentRunId ? 'Another agent handed it this task and read this result. Continue the run at the top of the tree.'
            : !r.background ? 'Write "continue" in the conversation and it goes on.' : 'Its starter or a project admin can continue it.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {setting && <Button size="sm" variant="outline" asChild><Link to={`${p.to('settings', 'ai', 'agents', r.agent!.slug)}?limit=${encodeURIComponent(setting.replace(/^limits\./, ''))}`} data-testid="run-stopped-setting"><SlidersHorizontal />{setting === 'budget' ? 'Change the budget' : 'Change this limit'}</Link></Button>}
        {next ? <Button size="sm" variant="outline" asChild><Link to={runPath(p.to, next.id)} data-testid="run-continuation"><CirclePlay />Open that run</Link></Button>
          : onContinue && <Button size="sm" onClick={onContinue} disabled={continuing} data-testid="run-continue">{continuing ? <Loader2 className="animate-spin" /> : <CirclePlay />}Continue</Button>}
      </div>
    </div>
  )
}

function Part({ title, empty, count, testId, children }: { title: string; empty: string; count: number; testId: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1" data-testid={testId} data-count={count}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}{count > 0 && <span className="ml-1 tabular-nums">{count}</span>}</h3>
      {count > 0 ? <ul className="min-w-0 space-y-1">{children}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
  )
}

/** While the run works: how long, at what cost, and the controls that act on it. */
function LiveFacts({ d, onCancel, onPause, onResume, onTakeOver }: { d: RunDetail } & RunControls) {
  const p = useProject()
  const r = d.run
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const since = Date.parse(r.startedAt ?? r.createdAt)
  const child = r.status === 'waiting' && r.waiting?.kind === 'child_run' ? r.waiting.id : null
  const approval = r.status === 'waiting' && r.waiting?.kind === 'approval'
  // TES-844: paused (it waits for a person to resume or take it over), or asked to pause while it finishes a step.
  const paused = r.waiting?.kind === 'paused'
  // TES-853: four controls do not fit beside the report's title at 1280 px: then the two that end the run (Take over,
  // Cancel run) go in ⋯, and the way on (Open Needs you, Open its run) and Pause stay buttons.
  const shown = [approval, !!child && !paused, paused ? !!onResume : !!onPause, !!onTakeOver, !!onCancel].filter(Boolean).length
  const folded = shown > 3 && !!onTakeOver && !!onCancel
  return (
    <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 sm:w-auto" data-testid="run-live" data-status={paused ? (r.status === 'running' ? 'pausing' : 'paused') : r.status}>
      <span className="text-xs text-muted-foreground tabular-nums" role="timer" aria-live="off">{fmtDuration(Math.max(0, now - since))} · {fmtUsd(r.costUsd)}{r.reservedUsd > 0 ? ` of ${fmtUsd(r.reservedUsd)} held` : ''}</span>
      {approval && <Button size="sm" asChild><Link to={p.to('inbox')} data-testid="run-open-tasks"><Hand />Open Needs you</Link></Button>}
      {child && !paused && <Button size="sm" variant="outline" asChild><Link to={runPath(p.to, child)} data-testid="run-open-child"><Workflow />Open its run</Link></Button>}
      {paused && onResume && <Button size="sm" onClick={onResume} data-testid="run-resume"><CirclePlay />{r.status === 'running' ? 'Keep it working' : 'Resume'}</Button>}
      {!paused && onPause && <Button variant="outline" size="sm" onClick={onPause} data-testid="run-pause"><CirclePause />Pause</Button>}
      {folded ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="More controls" data-testid="run-controls-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onTakeOver && <DropdownMenuItem onSelect={onTakeOver} data-testid="run-take-over"><HandHelping />Take over</DropdownMenuItem>}
            {onCancel && <DropdownMenuItem variant="destructive" onSelect={onCancel} data-testid="run-cancel"><OctagonX />Cancel run</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : <>
        {onTakeOver && <Button variant="outline" size="sm" onClick={onTakeOver} data-testid="run-take-over"><HandHelping />Take over</Button>}
        {onCancel && <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={onCancel} data-testid="run-cancel"><OctagonX />Cancel run</Button>}
      </>}
    </div>
  )
}
