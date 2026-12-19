// Automations › <automation> › Runs › <run> (/automations/:id/runs/:runId): one run on a page of its own. Open runs poll
// (useRun). The back link returns to the list it came from with its filters: the automation's Runs tab, or the
// project's run history (?view=runs).
// TES-857 layout: a header with the status and the run in one sentence (trigger, document, when, how long, how many
// steps) and its actions; the run's error under it; then the steps as the main column (a timeline with a bar per step,
// each step opening in place to its input, output, timing and error) and a side column with the trigger (the document
// once, what changed, the input, the rest of its data with JSON a click away) and the technical details.
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { ArrowLeft, ArrowRight, FlaskConical, Loader2, SearchX } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { fullDate, shortDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { autoKeys, durationLabel, isActive, runDuration, runTriggerWords, useAutomation, useRun, useStepTypes, useTriggerTypes, type Run } from '@/lib/automations'
import { useQueryClient } from '@tanstack/react-query'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, CopyButton, EmptyState, ErrorState, Page, SectionCard } from '@/components/app/common'
import { DocumentValue, ShownValue, ValueBox } from '@/components/automations/ValueView'
import { changedFields, describeValue, labelOf } from '@/components/automations/value-rows'
import { ConditionWhy, RunActions, RunStatusBadge, StepTimeline, WaitingNotice, retryFromStep, runHref, runWhy } from '@/components/automations/RunViews'
import { triggerIcon } from '@/components/automations/meta'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ContinueInChatButton } from '@/components/assistant/ContinueInChat' // TES-770
import { AutomationAiRuns } from '@/components/ai/runs/AutomationAiRuns' // TES-772: its AI runs as the run timeline

/** Where the back link goes: the project's run history when the run was opened from it (?view=runs), else the automation's Runs tab. */
function useBack(automationId: string, title?: string) {
  const p = useProject()
  const { search } = useLocation()
  const all = new URLSearchParams(search).get('view') === 'runs'
  return all ? { to: `${p.to('automations')}${search}`, label: 'All runs' } : { to: `${p.to('automations', automationId, 'runs')}${search}`, label: title ? `${title} · Runs` : 'Runs' }
}

function BackLink({ automationId, title }: { automationId: string; title?: string }) {
  const back = useBack(automationId, title)
  return (
    <Link to={back.to} className="inline-flex max-w-full items-center gap-1 rounded-sm text-sm text-muted-foreground outline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" data-testid="run-back">
      <ArrowLeft className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{back.label}</span>
    </Link>
  )
}

export function RunPage({ automationId, runId }: { automationId: string; runId: string }) {
  const p = useProject()
  const { search } = useLocation()
  const q = useRun(p.pid, runId)
  const automation = useAutomation(p.pid, automationId)
  const title = automation.data?.title
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <Page className="max-w-[96rem]" data-testid="run-page" data-state={missing ? 'not-found' : 'error'}>
        <BackLink automationId={automationId} title={title} />
        {missing ? (
          <EmptyState variant="card" icon={SearchX} title="Run not found" action={<Button variant="outline" asChild><Link to={p.to('automations', automationId, 'runs')}>Back to the runs</Link></Button>}>
            No run has this ID. Runs are deleted after the automation's retention period, or with the automation.
          </EmptyState>
        ) : <><h1 className="text-xl font-semibold tracking-tight">Run</h1><ErrorState error={q.error} onRetry={() => q.refetch()} /></>}
      </Page>
    )
  }
  if (!q.data) {
    return (
      <Page className="max-w-[96rem]" data-testid="run-page" data-state="loading" aria-busy="true" aria-label="Loading the run">
        <Skeleton className="h-4 w-32" />
        <div className="space-y-2"><Skeleton className="h-7 w-64" /><Skeleton className="h-4 w-80" /></div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_24rem]"><Skeleton className="h-80 rounded-xl" /><div className="space-y-6"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div></div>
      </Page>
    )
  }
  // A run of another automation (an edited link): show it under its own automation.
  if (q.data.automationId !== automationId) return <Navigate to={runHref(p.to, q.data, search)} replace />
  return <RunBody run={q.data} title={title} />
}

/** A line of the details card: a label and its value side by side. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/** The trigger in words: "Blog post published", "Run by Demo Admin"; a test run says what it stands in for. */
function triggerWords(run: Run, schema: Parameters<typeof runTriggerWords>[1]) {
  const scope = (run.scope ?? {}) as { event?: unknown; documentType?: unknown }
  if (/^dry run\b/.test(run.trigger.summary) && typeof scope.event === 'string' && typeof scope.documentType === 'string') {
    return runTriggerWords(`${scope.event} ${scope.documentType} ${run.trigger.documentId ?? '-'}`, schema)
  }
  return runTriggerWords(run.trigger.summary, schema)
}

// The keys of the trigger's data the page shows on its own (the document once, what changed, the input); the readable
// list leaves them out, JSON keeps everything.
const SHOWN_APART = ['type', 'documentId', 'documentType', 'document', 'before', 'after', 'input']

/** TES-857: what a content change changed, field by field (before → after), from the trigger's two copies of the document. */
function WhatChanged({ run }: { run: Run }) {
  const p = useProject()
  const scope = (run.scope ?? {}) as { before?: unknown; after?: unknown; documentType?: unknown }
  if (!('before' in scope) && !('after' in scope)) return null
  const changes = changedFields(scope.before, scope.after)
  if (!changes) return null
  const fields = p.schema.types.find((t) => t.name === scope.documentType)?.fields ?? []
  const label = (k: string) => labelOf(k, { title: fields.find((f) => f.name === k)?.title })
  const kind = scope.before == null ? 'Created' : scope.after == null ? 'Deleted' : null
  return (
    <div className="space-y-2" data-testid="run-changes">
      <h3 className="text-xs font-medium text-muted-foreground">What changed</h3>
      {kind ? <p className="text-sm">{kind === 'Created' ? 'The document was created.' : 'The document was deleted.'}</p>
        : !changes.length ? <p className="text-sm text-muted-foreground">No field changed{run.dryRun ? ': a test run uses the document as it is.' : '.'}</p>
        : (
          <ul className="space-y-2 text-sm">
            {changes.map((c) => (
              <li key={c.key} className="min-w-0" data-key={c.key}>
                <p className="text-xs text-muted-foreground">{label(c.key)}</p>
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 [overflow-wrap:anywhere]">
                  {c.before === undefined ? <span className="text-muted-foreground">Not set</span> : <span className="text-muted-foreground line-through decoration-muted-foreground/50"><ShownValue s={describeValue(c.before, undefined, c.key, 1)} /></span>}
                  <ArrowRight className="size-3 shrink-0 self-center text-muted-foreground" aria-label="changed to" />
                  {c.after === undefined ? <span className="text-muted-foreground">Removed</span> : <ShownValue s={describeValue(c.after, undefined, c.key, 1)} />}
                </p>
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

function RunBody({ run, title }: { run: Run; title?: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { search } = useLocation()
  const automation = useAutomation(p.pid, run.automationId)
  const stepTypes = useStepTypes(p.pid)
  const metas = new Map((stepTypes.data ?? []).map((m) => [m.type, m]))
  const titles = new Map((automation.data?.draft.steps ?? []).map((s) => [s.id, s.title ?? '']))
  // TES-774: a dry run is tested again (automations:write); a real run is retried (automations:run).
  const canAct = run.dryRun ? p.can('automations:write') : p.can('automations:run')
  const why = runWhy(run)
  const TriggerIcon = triggerIcon(run.trigger.type)
  const active = isActive(run.status)
  const input = (run.trigger as { input?: unknown }).input ?? (run.scope as { input?: unknown } | undefined)?.input
  // TES-857: labels for the trigger's data and input (the trigger type's scope, the input form of a manual or MCP trigger).
  const triggerTypes = useTriggerTypes(p.pid)
  const scopeSchema = triggerTypes.data?.find((t) => t.type === run.trigger.type)?.scopeSchema
  const inputSchema = (automation.data?.draft.trigger as { input?: unknown } | undefined)?.input
  const scope = (run.scope ?? {}) as Record<string, unknown>
  // The document once: the whole one from the trigger's data when it has it (title, fields), else its id.
  const doc = scope.document ?? scope.after ?? run.trigger.documentId
  const shownDoc = doc != null ? describeValue(doc, { 'x-ui': 'document' }, 'document') : null
  const duration = runDuration(run)
  // A manual run on one document lists it in `documents` and `documentIds` too: shown once is enough.
  const single = Array.isArray(scope.documentIds) && scope.documentIds.length <= 1
  const skip = single ? [...SHOWN_APART, 'documents', 'documentIds'] : 'documents' in scope ? [...SHOWN_APART, 'documentIds'] : SHOWN_APART
  return (
    <Page className="max-w-[96rem]" data-testid="run-page" data-state="ready" data-run={run.id} data-status={run.status}>
      <header className="space-y-3">
        <BackLink automationId={run.automationId} title={title} />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xl font-semibold tracking-tight">
              Run of {shortDate(run.startedAt, { time: true })}
              <RunStatusBadge status={run.status} />
              {run.dryRun && <Badge variant="outline" className="gap-1 font-normal"><FlaskConical className="size-3" />Dry run</Badge>}
            </h1>
            {/* The run in one sentence: what started it, on what, when, how long, how many steps. */}
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground" data-testid="run-summary">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground"><TriggerIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span title={run.trigger.summary}>{triggerWords(run, p.schema)}</span></span>
              {shownDoc?.kind === 'document' && <><span aria-hidden>·</span><span className="text-foreground"><DocumentValue s={shownDoc} compact /></span></>}
              <span aria-hidden>·</span><span title={fullDate(run.startedAt)}><TimeAgo date={run.startedAt} /></span>
              <span aria-hidden>·</span>
              {active ? <span className={cn('inline-flex items-center gap-1.5', TONE_TEXT.info)}><Loader2 className="size-3.5 animate-spin" aria-hidden />In progress</span> : <span className="tabular-nums">{durationLabel(duration)}</span>}
              <span aria-hidden>·</span><span className="tabular-nums">{run.steps.length} {run.steps.length === 1 ? 'step' : 'steps'}</span>
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <ContinueInChatButton run={{ kind: 'automation', id: run.id, label: `${title ?? run.automationId} run` }} />
            {canAct && <RunActions pid={p.pid} run={run} onNewRun={(id) => navigate(runHref(p.to, { id, automationId: run.automationId }, search))} />}
          </div>
        </div>
      </header>

      {run.error && (
        <ActionError error={run.error} data-testid="run-error">
          {run.error.stepId && (
            // The failed step, one click (or Enter) away in the timeline below.
            <p className="text-xs text-muted-foreground">In the step{' '}
              <button type="button" className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="run-error-step"
                onClick={() => { const row = document.querySelector<HTMLElement>(`[data-testid="run-timeline"] [data-step="${CSS.escape(run.error!.stepId!)}"]`); row?.scrollIntoView({ block: 'center', behavior: 'smooth' }); row?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }) }}>
                {titles.get(run.error.stepId) || run.error.stepId}
              </button>
            </p>
          )}
          {why && <ConditionWhy explain={why} title="Why the trigger filter did not match" />}
        </ActionError>
      )}
      {run.waiting && run.status === 'waiting' && <WaitingNotice pid={p.pid} run={run} automation={automation.data} />}

      {/* The steps are the run: the main column. The trigger and the technical details sit beside them. */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_24rem] 2xl:grid-cols-[minmax(0,1fr)_28rem]">
        <div className="min-w-0 space-y-6">
          <div className="min-w-0" data-testid="run-steps">
            <SectionCard title="Steps" description={active ? 'The run is in progress; this page updates on its own.' : 'Open a step for its input, output and timing. Each bar shows when the step ran within the run.'} bodyClassName="px-2 sm:px-3">
              <StepTimeline run={run} metas={metas} titles={titles} detailed
                onRetryFromStep={canAct && !run.dryRun && !active ? (stepId) => void retryFromStep(p.pid, run, stepId, titles.get(stepId)).then((r) => {
                  if (r) { void qc.invalidateQueries({ queryKey: autoKeys.all(p.pid) }); navigate(runHref(p.to, { id: r.id, automationId: run.automationId }, search)) }
                }) : undefined} />
            </SectionCard>
          </div>
          <AutomationAiRuns steps={run.steps} />
        </div>

        <aside className="min-w-0 space-y-6" aria-label="About the run">
          <div className="min-w-0" data-testid="run-trigger">
            <SectionCard title="Trigger" description="What started the run.">
              <div className="space-y-5">
                {run.retryOf && (
                  // TES-845: a retry names the run it retries (a link) and the step it started at; earlier steps are kept.
                  <p className="text-sm [overflow-wrap:anywhere]" data-testid="run-retry-of">A retry of <Link to={runHref(p.to, { id: run.retryOf.runId, automationId: run.automationId }, search)} className="font-mono text-xs underline-offset-4 hover:underline">{run.retryOf.runId}</Link> from the step {titles.get(run.retryOf.stepId) ? <>“{titles.get(run.retryOf.stepId)}” </> : null}<code className="font-mono text-xs">{run.retryOf.stepId}</code>. The steps before it kept their results from that run.</p>
                )}
                {shownDoc?.kind === 'document' && (
                  <div className="space-y-1" data-testid="run-document">
                    <h3 className="text-xs font-medium text-muted-foreground">Document</h3>
                    <div className="text-sm"><DocumentValue s={shownDoc} /></div>
                  </div>
                )}
                <WhatChanged run={run} />
                {input != null && <ValueBox label="Input" value={input} schema={inputSchema} copy testId="run-input" scroll={false} />}
                {run.scope !== undefined && <ValueBox label="Trigger data" value={run.scope} schema={scopeSchema} copy testId="run-trigger-data" skip={skip} scroll={false} />}
              </div>
            </SectionCard>
          </div>
          <div className="min-w-0" data-testid="run-facts">
            <SectionCard title="Details">
              <dl className="-my-1.5 divide-y text-sm">
                <Fact label="Version"><Link to={p.to('automations', run.automationId, 'versions')} className="underline-offset-4 hover:underline">v{run.version}</Link></Fact>
                <Fact label="Started"><span className="tabular-nums">{fullDate(run.startedAt)}</span></Fact>
                <Fact label="Finished"><span className="tabular-nums">{run.finishedAt ? fullDate(run.finishedAt) : active ? 'Not yet' : '—'}</span></Fact>
                <Fact label="Duration"><span className="tabular-nums">{active ? 'In progress' : durationLabel(duration)}</span></Fact>
                {run.depth > 0 && <Fact label="Chain depth"><span title="An automation's write started this run">{run.depth}</span></Fact>}
                <Fact label="Run ID"><span className="inline-flex max-w-full items-center gap-1"><span className="min-w-0 truncate font-mono text-xs" title={run.id}>{run.id}</span><CopyButton text={run.id} size="icon-sm" variant="ghost" label="Copy the run ID" className="size-6" /></span></Fact>
              </dl>
            </SectionCard>
          </div>
        </aside>
      </div>
    </Page>
  )
}
