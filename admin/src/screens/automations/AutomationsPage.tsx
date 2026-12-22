// TES-281: Operate → Automations. The list (state, trigger, last run, 24 h runs and failures, unsaved draft changes, an
// enable switch), project-wide run history and the secrets tab; /automations/:id opens the builder (Builder.tsx).
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQueryClient } from '@tanstack/react-query'
import { BellOff, BellRing, BookOpen, ChevronRight, Clock, GitCompareArrows, LayoutTemplate, ListChecks, Loader2, Lock, PauseCircle, Plus, ShieldAlert, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { docSlug } from '@/lib/docs'
import { ago, fullDate } from '@/lib/time'
import { automationsApi, autoKeys, invalidateAutomations, summarizeTrigger, triggerCron, useAutomations, useOpenTaskCount, type AutomationRecord as Automation } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, Page, PageHeader } from '@/components/app/common'
import { NewAutomationDialog } from '@/components/automations/NewAutomationDialog'
import { AutomationTemplates } from '@/components/automations/AutomationTemplates' // TES-774
import { RunList, RunStatusBadge } from '@/components/automations/RunViews'
import { SecretsTab } from '@/components/automations/SecretsTab'
import { triggerIcon } from '@/components/automations/meta'
import { HookKeyDialog, takeHookKey, type OnceSecrets } from '@/components/automations/HookKeyDialog'
import { cn } from '@/lib/utils'
import { Builder } from './Builder'
import { RunPage } from './RunPage'
import { toastError } from '@/lib/toast'
import { ToneBadge } from '@/components/app/ToneBadge'
import { tasksTo } from '@/lib/inbox' // TES-879: All tasks is a tab of the Inbox

type View = 'automations' | 'runs' | 'secrets'

export function AutomationsPage() {
  const { id, runId } = useParams()
  const p = useProject()
  if (!p.can('automations:read')) return (
    <div className="mx-auto max-w-lg p-8">
      <EmptyState icon={Lock} title="Automations need the automations:read permission">Owners and admins have it; editors can read and run. Ask a project admin for access.</EmptyState>
    </div>
  )
  if (id && runId) return <RunPage key={runId} automationId={id} runId={runId} />
  return id ? <Builder key={id} id={id} /> : <AutomationList />
}

function AutomationList() {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const view = (['runs', 'secrets'].includes(params.get('view') ?? '') ? params.get('view') : 'automations') as View
  const setView = (v: View) => setParams((cur) => { const n = new URLSearchParams(cur); if (v === 'automations') n.delete('view'); else n.set('view', v); return n }, { replace: true })
  const q = useAutomations(p.pid)
  const [creating, setCreating] = useState(false)
  const [templates, setTemplates] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [hookKey, setHookKey] = useState<OnceSecrets | null>(null)
  const canWrite = p.can('automations:write')
  const tasks = useOpenTaskCount(p.pid).data ?? 0

  const toggle = async (a: Automation, on: boolean) => {
    setBusy(a.id)
    // Optimistic: flip the switch, then reconcile with the server's answer.
    qc.setQueryData<Automation[]>(autoKeys.list(p.pid), (list) => list?.map((x) => (x.id === a.id ? { ...x, enabled: on } : x)))
    try {
      const next = on ? await automationsApi(p.pid).enable(a.id) : await automationsApi(p.pid).disable(a.id)
      const hook = takeHookKey(next)
      if (hook) setHookKey(hook)
      if (next.approval?.state === 'pending') toast.info(`“${a.title}” waits for approval`, { description: 'It has external or destructive steps; an admin approves enabling it.' })
      else toast.success(on ? `“${a.title}” enabled` : `“${a.title}” disabled`)
    } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description, action: { label: 'Open', onClick: () => navigate(p.to('automations', a.id)) } })
    } finally { setBusy(null); invalidateAutomations(qc, p.pid) }
  }

  return (
    <Page>
        <PageHeader title="Automations"
          description="When something happens to content, run steps: patch and publish documents, ask AI, send email, call webhooks. Every automation is JSON that agents can read, test and edit too."
          actions={<>
            {tasks > 0 && <Button variant="outline" size="sm" asChild><Link to={tasksTo(p.to, 'automations')} data-testid="tasks-link"><ListChecks />Tasks<Badge className="h-4 px-1 text-[10px] tabular-nums">{tasks}</Badge></Link></Button>}
            <Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('guides/studio.md')}#automations`}><BookOpen />Guide</Link></Button>
            {canWrite && <Button variant="outline" onClick={() => setTemplates(true)} data-testid="automation-templates-button"><LayoutTemplate />From a template</Button>}
            {canWrite && <Button onClick={() => setCreating(true)} data-testid="new-automation-button"><Plus />New automation</Button>}
          </>} />
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList>
            <TabsTrigger value="automations">Automations{q.data?.length ? <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px] tabular-nums">{q.data.length}</Badge> : null}</TabsTrigger>
            <TabsTrigger value="runs">Runs</TabsTrigger>
            {canWrite && <TabsTrigger value="secrets">Secrets</TabsTrigger>}
          </TabsList>
        </Tabs>
        {view === 'runs' ? <RunList pid={p.pid} automationId={null} automations={q.data} />
          : view === 'secrets' ? <SecretsTab pid={p.pid} canWrite={canWrite} canAdmin={p.can('admin')} automations={q.data} />
          : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[76px] rounded-xl" />)}</div>
          : !q.data?.length ? (
            <EmptyState icon={Workflow} title="No automations yet" variant="card"
              action={canWrite && <Button onClick={() => setCreating(true)}><Plus />Create an automation</Button>}>
              Pick a trigger, then add the steps on the canvas. Agents build one from a description with <code className="text-xs">upsert_automation</code>.
            </EmptyState>
          ) : (
            <>
            <AlertsBanner automations={q.data} canWrite={canWrite} />
            <ul className="space-y-2" data-testid="automation-list">
              {q.data.map((a) => <AutomationRow key={a.id} a={a} canWrite={canWrite} busy={busy === a.id} onToggle={(on) => toggle(a, on)} />)}
            </ul>
            </>
          )}

      <HookKeyDialog hook={hookKey} onClose={() => setHookKey(null)} />
      <NewAutomationDialog pid={p.pid} open={creating} onOpenChange={setCreating} existing={q.data ?? []} onTemplates={() => setTemplates(true)}
        onCreated={(a) => { invalidateAutomations(qc, p.pid); navigate(p.to('automations', a.id)) }} />
      <AutomationTemplates pid={p.pid} open={templates} onOpenChange={setTemplates} onCreated={(id) => { invalidateAutomations(qc, p.pid); navigate(p.to('automations', id)) }} />
    </Page>
  )
}

function AutomationRow({ a, canWrite, busy, onToggle }: { a: Automation; canWrite: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const p = useProject()
  const Icon = triggerIcon(a.draft?.trigger?.type)
  const stats = a.stats ?? { runs24h: 0, failed24h: 0 }
  const pending = a.approval?.state === 'pending'
  return (
    <li className="relative flex items-center gap-3 rounded-xl border bg-card p-3 transition-colors focus-within:ring-3 focus-within:ring-ring/50 hover:bg-accent/40 sm:p-4" data-automation={a.id}>
      <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg border', a.enabled ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-muted-foreground')}><Icon className="size-4" /></div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link to={p.to('automations', a.id)} className="truncate font-medium outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']">{a.title}</Link>
          {a.hasChanges && <ToneBadge tone="info" title="The saved draft differs from the active version; enable it to make the changes live" className="h-5 gap-1 px-1.5 text-[10px] font-normal"><GitCompareArrows className="size-3" />Draft changes</ToneBadge>}
          {pending && <ToneBadge tone="warn" className="h-5 gap-1 px-1.5 text-[10px] font-normal"><ShieldAlert className="size-3" />Approval pending</ToneBadge>}
          {a.paused && <ToneBadge tone="warn" title={a.paused.message} className="h-5 gap-1 px-1.5 text-[10px] font-normal" data-testid="paused-badge"><PauseCircle className="size-3" />Paused</ToneBadge>}
          {a.alert?.state === 'open' && !a.paused && <Badge variant="outline" className="h-5 gap-1 border-destructive/40 px-1.5 text-[10px] font-normal text-destructive" data-testid="alert-badge"><BellRing className="size-3" />Failing</Badge>}
          {a.alert?.state === 'acknowledged' && <Badge variant="outline" title="Acknowledged; resolves with the next successful run" className="h-5 gap-1 px-1.5 text-[10px] font-normal text-muted-foreground"><BellOff className="size-3" />Acknowledged</Badge>}
        </div>
        <div className="truncate text-xs text-muted-foreground" title={triggerCron(a.draft?.trigger)}>{summarizeTrigger(a.draft?.trigger, undefined, p.schema)} · {a.draft?.steps.length ?? 0} step{a.draft?.steps.length === 1 ? '' : 's'}{a.enabled && a.nextFireAt ? ` · next run ${ago(a.nextFireAt)}` : ''}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:hidden">
          {a.lastRun ? <span className="flex items-center gap-1.5"><RunStatusBadge status={a.lastRun.status} className="h-5 text-[10px]" /><TimeAgo date={a.lastRun.startedAt} /></span> : <span>Never ran</span>}
          {a.lastRun && <span className="tabular-nums">{stats.runs24h} runs · {stats.failed24h} failed (24 h)</span>}
        </div>
      </div>
      <div className="hidden shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground sm:flex">
        {a.lastRun ? <span className="flex items-center gap-1.5" title={fullDate(a.lastRun.startedAt)}><Clock className="size-3" /><TimeAgo date={a.lastRun.startedAt} /><RunStatusBadge status={a.lastRun.status} className="h-5 text-[10px]" /></span> : <span>Never ran</span>}
        {/* TES-825: no run counts on an automation that never ran */}
        {a.lastRun && <span className={cn('tabular-nums', stats.failed24h > 0 && 'text-destructive')} data-testid="run-stats">{stats.runs24h} run{stats.runs24h === 1 ? '' : 's'} · {stats.failed24h} failed <span className="text-muted-foreground">(24 h)</span></span>}
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="relative z-10 flex items-center">
            <Switch checked={a.enabled} disabled={!canWrite || busy} onCheckedChange={onToggle} aria-label={`${a.enabled ? 'Disable' : 'Enable'} ${a.title}`} data-testid="automation-enabled" />
          </span>
        </TooltipTrigger>
        <TooltipContent>{!canWrite ? 'Needs automations:write' : a.enabled ? 'Enabled: the trigger starts runs' : 'Disabled'}</TooltipContent>
      </Tooltip>
      <ChevronRight className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
    </li>
  )
}

/** 0.10 failure alerts: automations whose runs keep failing, with Acknowledge (automations:write) and a link to their runs. */
function AlertsBanner({ automations, canWrite }: { automations: Automation[]; canWrite: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const open = automations.filter((a) => a.alert?.state === 'open')
  if (!open.length) return null
  const ack = async (a: Automation) => {
    setBusy(a.id)
    try { await automationsApi(p.pid).acknowledgeAlert(a.id); toast.success(`Acknowledged “${a.title}”`, { description: 'It resolves with the next successful run.' }) }
    catch (e) {
      // 409 no_open_alert: someone acknowledged it already, or a successful run resolved it; the refresh shows that.
      if ((e as { code?: string }).code === 'no_open_alert') toast.info('This alert is no longer open')
      else { toastError(e) }
    }
    finally { setBusy(null); invalidateAutomations(qc, p.pid) }
  }
  return (
    <section role="status" aria-label="Failing automations" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 sm:p-4" data-testid="alerts-banner">
      <div className="flex items-center gap-2 text-sm font-medium text-destructive"><BellRing className="size-4" />{open.length === 1 ? 'An automation keeps failing' : `${open.length} automations keep failing`}</div>
      <ul className="mt-2 space-y-2">
        {open.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" data-alert={a.id}>
            <div className="min-w-0 flex-1">
              <Link to={`${p.to('automations', a.id, 'runs')}`} className="font-medium hover:underline">{a.title}</Link>
              <p className="text-xs text-muted-foreground"><span title={fullDate(a.alert!.since)}>{a.alert!.failures} failed run{a.alert!.failures === 1 ? '' : 's'} in a row since {ago(a.alert!.since)}</span>{a.alert!.error?.message ? <> · <span className="break-words">{a.alert!.error.message}</span></> : null}</p>
            </div>
            <div className="flex gap-2">
              <Button size="xs" variant="outline" className="bg-background" asChild><Link to={p.to('automations', a.id, 'runs', a.alert!.lastRunId ?? undefined)}>{a.alert!.lastRunId ? 'Last run' : 'Runs'}</Link></Button>
              {canWrite && <Button size="xs" variant="outline" className="bg-background" disabled={busy === a.id} onClick={() => void ack(a)} data-testid="acknowledge-alert">{busy === a.id && <Loader2 className="animate-spin" />}Acknowledge</Button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
