// Automations › <automation> › Runs › <run> (/automations/:id/runs/:runId): one run on a page of its own, replacing the
// run sheet. Status, trigger and its input, what the run waits for, each step with status, timing,
// input and output, errors and retries; cancel or retry in the header. Open runs poll (useRun). The back link returns to
// the list it came from with its filters: the automation's Runs tab, or the project's run history (?view=runs).
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { ArrowLeft, FlaskConical, Loader2, SearchX } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { fullDate, shortDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { TONE_TEXT } from '@/lib/tone'
import { autoKeys, durationLabel, isActive, runDuration, runTriggerWords, useAutomation, useRun, useStepTypes, type Run } from '@/lib/automations'
import { useQueryClient } from '@tanstack/react-query'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, CopyButton, EmptyState, ErrorState, Page, SectionCard } from '@/components/app/common'
import { JsonTree } from '@/components/app/JsonTree'
import { ConditionWhy, RunActions, RunStatusBadge, StepTimeline, WaitingNotice, retryFromStep, runHref, runWhy } from '@/components/automations/RunViews'
import { triggerIcon } from '@/components/automations/meta'
import { useDocType } from '@/components/structure/api'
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
      <Page data-testid="run-page" data-state={missing ? 'not-found' : 'error'}>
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
      <Page data-testid="run-page" data-state="loading" aria-busy="true" aria-label="Loading the run">
        <Skeleton className="h-4 w-32" />
        <div className="space-y-2"><Skeleton className="h-7 w-64" /><Skeleton className="h-4 w-80" /></div>
        <div className="grid gap-6 lg:grid-cols-2"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
        <Skeleton className="h-64 rounded-xl" />
      </Page>
    )
  }
  // A run of another automation (an edited link): show it under its own automation.
  if (q.data.automationId !== automationId) return <Navigate to={runHref(p.to, q.data, search)} replace />
  return <RunBody run={q.data} title={title} />
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="mt-1 text-sm [overflow-wrap:anywhere]">{children}</dd></div>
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
  const input = (run.trigger as { input?: unknown }).input
  const docType = useDocType(p, run.trigger.documentId, !!run.trigger.documentId)
  return (
    <Page data-testid="run-page" data-state="ready" data-run={run.id} data-status={run.status}>
      <header className="space-y-4">
        <BackLink automationId={run.automationId} title={title} />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xl font-semibold tracking-tight">
              Run of {shortDate(run.startedAt, { time: true })}
              <RunStatusBadge status={run.status} />
              {run.dryRun && <Badge variant="outline" className="gap-1 font-normal"><FlaskConical className="size-3" />Dry run</Badge>}
            </h1>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              <Link to={p.to('automations', run.automationId)} className="font-medium text-foreground underline-offset-4 hover:underline">{title ?? run.automationId}</Link>
              {' '}· version {run.version} · started <TimeAgo date={run.startedAt} />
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
          {run.error.stepId && <p className="text-xs text-muted-foreground">Step: {titles.get(run.error.stepId) || <code className="font-mono">{run.error.stepId}</code>}{titles.get(run.error.stepId) && <> <code className="font-mono">{run.error.stepId}</code></>}</p>}
          {why && <ConditionWhy explain={why} title="Why the trigger filter did not match" />}
        </ActionError>
      )}
      {run.waiting && run.status === 'waiting' && <WaitingNotice pid={p.pid} run={run} automation={automation.data} />}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="min-w-0" data-testid="run-facts">
          <SectionCard title="Run" description="Timing, the version that ran and its id.">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
              <Fact label="Version">v{run.version}</Fact>
              <Fact label="Started"><span title={fullDate(run.startedAt)}>{fullDate(run.startedAt)}</span></Fact>
              <Fact label="Finished">{run.finishedAt ? fullDate(run.finishedAt) : active ? 'Not yet' : '—'}</Fact>
              <Fact label="Duration">{active ? <span className={cn('inline-flex items-center gap-1.5', TONE_TEXT.info)}><Loader2 className="size-3.5 animate-spin" />In progress</span> : <span className="tabular-nums">{durationLabel(runDuration(run))}</span>}</Fact>
              <Fact label="Steps run"><span className="tabular-nums">{run.steps.length}</span></Fact>
              {run.depth > 0 && <Fact label="Chain depth">{run.depth}</Fact>}
              <Fact label="Run ID"><span className="inline-flex max-w-full items-center gap-1"><span className="min-w-0 truncate font-mono text-xs" title={run.id}>{run.id}</span><CopyButton text={run.id} size="icon-sm" variant="ghost" label="Copy the run ID" /></span></Fact>
            </dl>
          </SectionCard>
        </div>
        <div className="min-w-0" data-testid="run-trigger">
          <SectionCard title="Trigger" description="What started the run, and its input.">
            <div className="space-y-4">
              {run.retryOf ? (
                // TES-845: a retry names the run it retries (a link) and the step it started at; earlier steps are kept.
                <p className="flex items-start gap-2 text-sm" data-testid="run-retry-of"><TriggerIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 [overflow-wrap:anywhere]">A retry of <Link to={runHref(p.to, { id: run.retryOf.runId, automationId: run.automationId }, search)} className="font-mono text-xs underline-offset-4 hover:underline">{run.retryOf.runId}</Link> from the step {titles.get(run.retryOf.stepId) ? <>“{titles.get(run.retryOf.stepId)}” </> : null}<code className="font-mono text-xs">{run.retryOf.stepId}</code>. The steps before it kept their results from that run.</span></p>
              ) : <p className="flex items-start gap-2 text-sm"><TriggerIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]" title={run.trigger.summary}>{runTriggerWords(run.trigger.summary, p.schema)}</span></p>}
              {run.trigger.documentId && (
                <p className="text-sm"><span className="text-muted-foreground">Document </span>{docType.data
                  ? <Link to={p.to('content', docType.data, run.trigger.documentId)} className="font-mono text-xs underline-offset-4 hover:underline [overflow-wrap:anywhere]">{run.trigger.documentId}</Link>
                  : <span className="font-mono text-xs [overflow-wrap:anywhere]">{run.trigger.documentId}</span>}</p>
              )}
              {input !== undefined && <JsonBox label="Input" value={input} />}
              {run.scope !== undefined && <JsonBox label="Trigger data" value={run.scope} />}
            </div>
          </SectionCard>
        </div>
      </div>

      <div className="min-w-0" data-testid="run-steps">
        <SectionCard title="Steps" description={active ? 'The run is in progress; this page updates on its own.' : 'Open a step for its input, output, timing and error.'}>
          <StepTimeline run={run} metas={metas} titles={titles} detailed
            onRetryFromStep={canAct && !run.dryRun && !active ? (stepId) => void retryFromStep(p.pid, run, stepId, titles.get(stepId)).then((r) => {
              if (r) { void qc.invalidateQueries({ queryKey: autoKeys.all(p.pid) }); navigate(runHref(p.to, { id: r.id, automationId: run.automationId }, search)) }
            }) : undefined} />
        </SectionCard>
      </div>
      <AutomationAiRuns steps={run.steps} />
    </Page>
  )
}

function JsonBox({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="space-y-1">
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs font-medium text-muted-foreground">{label}<CopyButton text={JSON.stringify(value, null, 2)} size="xs" variant="ghost" label={`Copy ${label.toLowerCase()}`} /></div>
      <div className="max-h-80 overflow-auto rounded-md border bg-muted/30 py-1.5"><JsonTree value={value} openDepth={1} /></div>
    </div>
  )
}
